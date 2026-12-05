// The people of the active company: members, their roles, invitations and password reset links.
//
// Rules (checked here, on the server, for every request):
// - owners and admins see the team and invite; only an owner invites an admin;
// - only an owner grants or removes `admin` or `owner`; an admin may remove editors and nobody else;
// - nobody changes their own role; anyone may leave (remove themself);
// - the company always keeps at least one owner: demoting or removing the last owner, or the last owner leaving, is refused.
//   Ownership passes by an owner promoting another member to owner, who can then change the first owner's role.
// - removing a member takes the company off every session of theirs that works in it.
// A person's account belongs to them, not to any one company: a reset link is made only for someone who is in no other company,
// and stops working once that changes (member-reset.ts).
import { randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { audit } from '../audit.js';
import { resetLink } from '../auth.js';
import type { AppEnv, Deps, Member, Role } from '../deps.js';
import { conflict, HttpError, notFound, readJson } from '../http.js';
import { inviteEmail, linkEmail } from '../mail.js';
import { dropResetLinks, markCompanyReset } from '../member-reset.js';
import { requireCompany, requireRole } from '../middleware.js';
import { companyScope, dbFor, membershipsOf, type CompanyScope, type ScopedDb } from '../scope.js';
import { createInvite, publicInvite } from './invite-tokens.js';

const inviteBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(['admin', 'editor']) });
const roleBody = z.object({ role: z.enum(['owner', 'admin', 'editor']) });
const resetBody = z.object({ send: z.boolean().optional() });

// A reset link made by an owner or admin works for 24 hours.
const MEMBER_RESET_TTL_SECONDS = 24 * 60 * 60;

const LAST_OWNER = 'A company always keeps at least one owner. Make someone else an owner first.';
const ROLE_CHANGED = 'Your role in this company changed. Reload the page and try again.';
const forbidden = (message: string) => new HttpError(403, message);

type Tx = Parameters<Parameters<ScopedDb['$transaction']>[0]>[0];

// Runs a change to the company's members with every owner row locked, then refuses it (rolling back) if it leaves no owner or
// the actor's own role is no longer the one this request was checked against. Two owners demoting each other at once: the
// second waits for the first and then finds itself no longer an owner.
export async function changeMembers<T>(db: ScopedDb, actor: Member, change: (tx: Tx) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    const owners = await tx.membership.updateMany({ where: { role: 'owner' }, data: { role: 'owner' } });
    const me = await tx.membership.findFirst({ where: { userId: actor.userId }, select: { role: true } });
    if (!me || me.role !== actor.role) throw conflict(ROLE_CHANGED);
    const result = await change(tx);
    if (owners.count > 0 && (await tx.membership.count({ where: { role: 'owner' } })) < 1) throw conflict(LAST_OWNER);
    return result;
  });
}

function memberOf(c: Context<AppEnv>): Member {
  const member = c.get('member');
  if (!member) throw new HttpError(500, 'This request has no company: the route is missing requireMember');
  return member;
}

async function findMember(db: ScopedDb, scope: CompanyScope, userId: string) {
  const row = await db.membership.findUnique({
    where: { userId_companyId: { userId, companyId: scope.companyId } },
    include: { user: { select: { id: true, email: true, name: true } } },
  });
  if (!row) throw notFound('Member not found');
  return row;
}

// The role rules, checked before the transaction (to answer at once) and again inside it, on the rows as they are under the lock.
function mayChangeRole(actor: Member, targetRole: string, role: Role): void {
  if (actor.role !== 'owner' && (targetRole !== 'editor' || role !== 'editor')) throw forbidden('Only an owner can grant or remove admin or owner');
}
function mayRemove(actor: Member, targetRole: string, leaving: boolean): void {
  if (leaving) return;
  if (actor.role === 'editor') throw forbidden('You do not have permission to do this');
  if (actor.role === 'admin' && targetRole !== 'editor') throw forbidden('An admin can remove editors only');
}
// The target's membership read again inside the transaction; gone since the request began: 404.
async function lockedTarget(tx: Tx, userId: string) {
  const row = await tx.membership.findFirst({ where: { userId } });
  if (!row) throw notFound('Member not found');
  return row;
}

const publicMember = (m: { role: string; createdAt: Date; user: { id: string; email: string; name: string } }) =>
  ({ id: m.user.id, name: m.user.name, email: m.user.email, role: m.role as Role, joined: m.createdAt });

export function teamRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));
  const manage = requireRole('owner', 'admin');

  app.get('/', manage, async (c) => {
    const rows = await dbFor(deps, companyScope(c)).membership.findMany({
      include: { user: { select: { id: true, email: true, name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    return c.json({ members: rows.map(publicMember) });
  });

  // ---- invites ----
  app.get('/invites', manage, async (c) => {
    const invites = await dbFor(deps, companyScope(c)).invite.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    const now = deps.now();
    return c.json({ invites: invites.map((i) => publicInvite(i, now)) });
  });

  app.post('/invites', manage, async (c) => {
    const scope = companyScope(c);
    const db = dbFor(deps, scope);
    const actor = c.get('user');
    const body = await readJson(c, inviteBody);
    if (body.role === 'admin' && memberOf(c).role !== 'owner') throw forbidden('Only an owner can invite an admin');
    const existing = await deps.prisma.user.findUnique({ where: { email: body.email }, select: { id: true } });
    if (existing && (await db.membership.findUnique({ where: { userId_companyId: { userId: existing.id, companyId: scope.companyId } } }))) {
      throw conflict('This person is already in the company');
    }
    // One live link per email: an older open invite is withdrawn.
    const older = await db.invite.updateMany({
      where: { email: body.email, acceptedAt: null, revokedAt: null, expiresAt: { gt: deps.now() } },
      data: { revokedAt: deps.now() },
    });
    const { invite, link } = await createInvite(scope, deps, { email: body.email, role: body.role, createdById: actor.id });
    const company = await deps.prisma.company.findUniqueOrThrow({ where: { id: scope.companyId }, select: { name: true } });
    let emailed = false;
    let emailFailed = false;
    if (deps.mailer.enabled) {
      try {
        await deps.mailer.send({ to: body.email, ...inviteEmail(company, body.role, link, actor) });
        emailed = true;
      } catch {
        // The invite still exists and the inviter gets the link; the page shows "email not sent".
        emailFailed = true;
      }
    }
    // emailed: false with emailFailed: true means mail is set up but the send failed; emailed: false alone means no mail is set up.
    await audit(scope, deps, actor, 'invite.create', 'invite', invite.id, { email: body.email, role: body.role, emailed, emailFailed, replaced: older.count });
    // The link goes back to the inviter only when no email carried it. Once it is in the invitee's inbox, the inviter must not hold
    // it too: accepting it as a new account proves the inbox, so an inviter with the link could make a verified account for any
    // address (auth review I1).
    const answer = { invite: publicInvite(invite, deps.now()), emailed, emailFailed };
    return c.json(emailed ? answer : { ...answer, link }, 201);
  });

  app.delete('/invites/:id', manage, async (c) => {
    const scope = companyScope(c);
    const actor = c.get('user');
    const invite = await dbFor(deps, scope).invite.findUnique({ where: { id: c.req.param('id') } });
    if (!invite) throw notFound('Invite not found');
    if (invite.acceptedAt) throw conflict('This invite has already been used');
    if (!invite.revokedAt) {
      await dbFor(deps, scope).invite.update({ where: { id: invite.id }, data: { revokedAt: deps.now() } });
      await audit(scope, deps, actor, 'invite.revoke', 'invite', invite.id, { email: invite.email });
    }
    return c.json({ ok: true });
  });

  // ---- members ----
  app.patch('/members/:userId', manage, async (c) => {
    const scope = companyScope(c);
    const db = dbFor(deps, scope);
    const actor = memberOf(c);
    const userId = c.req.param('userId');
    const { role } = await readJson(c, roleBody);
    const target = await findMember(db, scope, userId);
    if (userId === actor.userId) throw forbidden('You cannot change your own role');
    mayChangeRole(actor, target.role, role);
    if (target.role === role) return c.json({ member: publicMember(target) });
    let from = target.role;
    const updated = await changeMembers(db, actor, async (tx) => {
      const now = await lockedTarget(tx, userId);
      mayChangeRole(actor, now.role, role);
      from = now.role;
      return tx.membership.update({ where: { id: now.id }, data: { role } });
    });
    await audit(scope, deps, c.get('user'), 'member.role_change', 'user', userId, { email: target.user.email, from, to: role });
    return c.json({ member: publicMember({ ...target, role: updated.role }) });
  });

  // Removing someone, or leaving (your own id). Any member may leave; the last owner may not.
  app.delete('/members/:userId', async (c) => {
    const scope = companyScope(c);
    const db = dbFor(deps, scope);
    const actor = memberOf(c);
    const userId = c.req.param('userId');
    const target = await findMember(db, scope, userId);
    const leaving = userId === actor.userId;
    mayRemove(actor, target.role, leaving);
    const role = await changeMembers(db, actor, async (tx) => {
      const now = await lockedTarget(tx, userId);
      mayRemove(actor, now.role, leaving);
      await tx.membership.delete({ where: { id: now.id } });
      // Their sessions that work in this company now work in none, and no reset link made for them stays usable.
      await tx.session.updateMany({ where: { userId, activeCompanyId: scope.companyId }, data: { activeCompanyId: null } });
      await dropResetLinks(tx, userId);
      return now.role;
    });
    await audit(scope, deps, c.get('user'), leaving ? 'member.leave' : 'member.remove', 'user', userId, { email: target.user.email, role });
    return c.json({ ok: true });
  });

  // A one-time link to set a new password, for a member whose account is in this company only. An admin makes one for an
  // editor; an owner for an admin or an editor; nobody for themself (the sign-in page's "forgot password") or for an owner.
  // It is a Better Auth reset token, so the normal reset page works and every older session of theirs ends.
  app.post('/members/:userId/reset-link', manage, async (c) => {
    const scope = companyScope(c);
    const db = dbFor(deps, scope);
    const actor = memberOf(c);
    const userId = c.req.param('userId');
    const body = await readJson(c, resetBody);
    const target = await findMember(db, scope, userId);
    if (userId === actor.userId) throw forbidden('Use "Forgot your password?" on the sign-in page to reset your own password');
    if (target.role === 'owner') throw forbidden('An owner resets their own password');
    if (actor.role === 'admin' && target.role !== 'editor') throw forbidden('An admin can make reset links for editors only');
    if ((await membershipsOf(deps.prisma, userId)).some((m) => m.id !== scope.companyId)) {
      throw conflict('This person also belongs to another company, so they reset their own password from the sign-in page');
    }
    const ctx = await deps.auth.$context;
    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(deps.now().getTime() + MEMBER_RESET_TTL_SECONDS * 1000);
    await ctx.internalAdapter.createVerificationValue({ value: userId, identifier: `reset-password:${token}`, expiresAt });
    await markCompanyReset(deps.prisma, token, userId, scope.companyId, expiresAt);
    const link = resetLink(deps.config, token);
    let emailed = false;
    let emailFailed = false;
    if (body.send && deps.mailer.enabled) {
      try {
        await deps.mailer.send({
          to: target.user.email,
          toName: target.user.name,
          subject: `Reset your ${deps.config.appName} password`,
          ...linkEmail({
            greeting: `Hello ${target.user.name},`,
            intro: 'Someone who runs your company made a password reset link for you. It works once, for 24 hours.',
            link,
            linkLabel: 'Choose a new password',
          }),
        });
        emailed = true;
      } catch {
        emailFailed = true;
      }
    }
    await audit(scope, deps, c.get('user'), 'member.reset_link', 'user', userId, { email: target.user.email, emailed, emailFailed });
    return c.json({ link, expiresAt, emailed, emailFailed });
  });

  return app;
}
