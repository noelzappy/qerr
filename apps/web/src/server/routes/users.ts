// Owners and admins: the people of the active company, their roles, and invites to it. A person's account (password, disabled)
// belongs to them, not to any one company, so nothing here resets or disables an account. (Task 8 rebuilds the team page.)
import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { AppEnv, Deps, Role } from '../deps.js';
import { conflict, notFound, readJson } from '../http.js';
import { linkEmail } from '../mail.js';
import { requireCompany } from '../middleware.js';
import { companyScope, dbFor } from '../scope.js';
import { createInvite, publicInvite } from './invite-tokens.js';

const inviteRole = z.enum(['admin', 'editor']);
const inviteBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: inviteRole });
const roleBody = z.object({ role: inviteRole });

export function userRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps, 'owner', 'admin'));

  app.get('/', async (c) => {
    const rows = await dbFor(deps, companyScope(c)).membership.findMany({
      include: { user: { select: { id: true, email: true, name: true, disabled: true, createdAt: true } } },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    return c.json({ users: rows.map((m) => ({ ...m.user, role: m.role as Role })) });
  });

  // ---- invites (declared before /:id so the literal path wins) ----
  app.get('/invites', async (c) => {
    const invites = await dbFor(deps, companyScope(c)).invite.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
    const now = deps.now();
    return c.json({ invites: invites.map((i) => publicInvite(i, now)) });
  });

  app.post('/invites', async (c) => {
    const scope = companyScope(c);
    const db = dbFor(deps, scope);
    const actor = c.get('user');
    const body = await readJson(c, inviteBody);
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
    let emailed = false;
    let emailFailed = false;
    if (deps.mailer.enabled) {
      try {
        await deps.mailer.send({
          to: body.email,
          subject: `You are invited to the ${deps.config.appName}`,
          ...linkEmail({
            intro: `You have been invited to the ${deps.config.appName} as ${body.role === 'admin' ? 'an admin' : 'an editor'}. Set your password within 7 days.`,
            link,
            linkLabel: 'Set up your account',
          }),
        });
        emailed = true;
      } catch {
        // The invite still exists and the admin gets the link; the page shows "email not sent".
        emailFailed = true;
      }
    }
    // emailed: false with emailFailed: true means mail is set up but the send failed; emailed: false alone means no mail is set up.
    await audit(scope, deps, actor, 'invite.create', 'invite', invite.id, { email: body.email, role: body.role, emailed, emailFailed, replaced: older.count });
    return c.json({ invite: publicInvite(invite, deps.now()), link, emailed, emailFailed }, 201);
  });

  app.delete('/invites/:id', async (c) => {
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
  // An owner's role is not changed here, and nobody is made an owner here (Task 8 adds ownership with its own checks).
  app.patch('/:id/role', async (c) => {
    const scope = companyScope(c);
    const db = dbFor(deps, scope);
    const actor = c.get('user');
    const { role } = await readJson(c, roleBody);
    const target = await db.membership.findUnique({
      where: { userId_companyId: { userId: c.req.param('id'), companyId: scope.companyId } },
      include: { user: { select: { id: true, email: true, name: true, disabled: true, createdAt: true } } },
    });
    if (!target) throw notFound('User not found');
    if (target.role === 'owner') throw conflict('An owner keeps their role here');
    const updated = await db.membership.update({ where: { id: target.id }, data: { role } });
    await audit(scope, deps, actor, 'member.role_change', 'user', target.userId, { email: target.user.email, from: target.role, to: role });
    return c.json({ user: { ...target.user, role: updated.role as Role } });
  });

  return app;
}
