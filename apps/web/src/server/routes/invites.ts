// Public: look up an invite by its token and accept it. An invite joins one company (the one that made it, and only while that
// company is active). For an email with no account, accepting creates one (with Better Auth's own user and password-hash code);
// for an email that has one, the person must be signed in as that email, and accepting adds the membership to their account.
// The invite itself confirms the address, so an account made here is verified; public sign-up is in routes/signup.ts.
// An unknown, used, withdrawn or expired token, or one for a company that is not active, all answer the same 404.
import type { Invite } from '@prisma/client';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { audit } from '../audit.js';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../auth.js';
import type { AppEnv, Deps, SessionUser } from '../deps.js';
import { conflict, HttpError, readJson, validate } from '../http.js';
import { dropResetLinks } from '../member-reset.js';
import { requireUser } from '../middleware.js';
import { hashToken, inviteState } from './invite-tokens.js';
import { dbFor, inviteByTokenHash, scopeOf } from '../scope.js';

const nameField = z.string({ message: 'Enter a name' }).trim().min(1, 'Enter a name').max(100);
const passwordField = z.string({ message: `Use at least ${MIN_PASSWORD_LENGTH} characters` })
  .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters`).max(MAX_PASSWORD_LENGTH);
// name and password make a new account; someone who already has one sends neither.
const acceptBody = z.object({ token: z.string().min(20).max(200), name: nameField.optional(), password: passwordField.optional() });
const newAccount = z.object({ name: nameField, password: passwordField });

const NOT_VALID = 'This invitation link is not valid. It may have been used, withdrawn or expired. Ask for a new one.';
const OTHER_EMAIL = 'This invitation is for a different email address. Sign out, then sign in with the address it was sent to.';

export function inviteRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  async function find(token: string): Promise<{ invite: Invite; company: { id: string; name: string } }> {
    const invite = await inviteByTokenHash(deps.prisma, hashToken(token));
    const company = invite && (await deps.prisma.company.findUnique({ where: { id: invite.companyId }, select: { id: true, name: true, status: true } }));
    if (!invite || !company || company.status !== 'active' || inviteState(invite, deps.now()) !== 'open') throw new HttpError(404, NOT_VALID);
    return { invite, company };
  }

  // The signed-in person, or undefined when nobody is signed in.
  async function signedIn(c: Context<AppEnv>): Promise<SessionUser | undefined> {
    let user: SessionUser | undefined;
    try {
      await requireUser(deps)(c, async () => { user = c.get('user'); });
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) return undefined;
      throw e;
    }
    return user;
  }

  const accountFor = (email: string) => deps.prisma.user.findUnique({ where: { email }, select: { id: true, email: true } });

  app.get('/:token', async (c) => {
    const { invite, company } = await find(c.req.param('token'));
    const inviter = invite.createdById ? await deps.prisma.user.findUnique({ where: { id: invite.createdById }, select: { name: true } }) : null;
    return c.json({
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
      companyName: company.name,
      inviterName: inviter?.name ?? null,
      hasAccount: !!(await accountFor(invite.email)),
    });
  });

  app.post('/accept', async (c) => {
    const body = await readJson(c, acceptBody);
    const { invite } = await find(body.token);
    const scope = scopeOf(invite.companyId);
    const db = dbFor(deps, scope);
    const me = await signedIn(c);
    if (me && me.email.toLowerCase() !== invite.email) throw new HttpError(403, OTHER_EMAIL);
    const existing = await accountFor(invite.email);
    if (existing && !me) throw new HttpError(401, 'Sign in with this email address to accept the invitation');
    const fresh = existing ? null : validate(newAccount, { name: body.name, password: body.password });

    // Claim the invite first: of two simultaneous accepts only one updates a row.
    const claim = await db.invite.updateMany({
      where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: deps.now() } },
      data: { acceptedAt: deps.now() },
    });
    if (claim.count !== 1) throw new HttpError(404, NOT_VALID);
    try {
      if (existing) {
        if (await db.membership.findUnique({ where: { userId_companyId: { userId: existing.id, companyId: scope.companyId } } })) {
          throw conflict('You are already in this company');
        }
        // The account is about to be in another company too: a reset link some company made for it stops working. Done first,
        // so a failure here leaves no membership behind (and the catch below hands the invite back).
        await dropResetLinks(deps.prisma, existing.id);
        await db.membership.create({ data: { companyId: scope.companyId, userId: existing.id, role: invite.role } });
        // And again now that the membership is there: a link made in between (by the company the person was in alone) goes too.
        await dropResetLinks(deps.prisma, existing.id);
        // This session now works in the company just joined.
        await deps.prisma.session.update({ where: { id: c.get('session').id }, data: { activeCompanyId: scope.companyId } });
        await audit(scope, deps, existing, 'invite.accept', 'invite', invite.id, { role: invite.role, account: 'existing' });
        return c.json({ ok: true, email: existing.email, companyId: scope.companyId }, 200);
      }
      const ctx = await deps.auth.$context;
      const hash = await ctx.password.hash(fresh!.password);
      // The invite reached this address, so the email counts as verified.
      const user = await ctx.internalAdapter.createUser({ email: invite.email, name: fresh!.name, emailVerified: true, disabled: false }, { method: 'email-password' });
      await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash });
      await db.membership.create({ data: { companyId: scope.companyId, userId: user.id, role: invite.role } });
      await audit(scope, deps, { id: user.id, email: user.email }, 'invite.accept', 'invite', invite.id, { role: invite.role, account: 'new' });
      return c.json({ ok: true, email: user.email, companyId: scope.companyId }, 201);
    } catch (err) {
      // Hand the invite back so the person can try again.
      await db.invite.update({ where: { id: invite.id }, data: { acceptedAt: null } }).catch(() => {});
      throw err;
    }
  });

  return app;
}
