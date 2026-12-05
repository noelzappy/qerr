import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeMembers } from './routes/team.js';
import { dbFor, forCompany } from './scope.js';
import { createTestApp, TEST_ORIGIN, type TestApp } from './testing.js';
import { inviteAs, inviteTokenOf, roleIn, sessionsOf } from './testing-team.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const ID = '00000000-0000-0000-0000-000000000000';

async function call(cookies: string | undefined, method: string, url: string, body?: unknown) {
  const a = t.api(cookies);
  return method === 'GET' ? a.get(url) : method === 'DELETE' ? a.delete(url) : method === 'PATCH' ? a.patch(url, body) : a.post(url, body);
}

describe('who may use the team routes', () => {
  const MANAGE: Array<[string, string, unknown?]> = [
    ['GET', '/api/team'],
    ['GET', '/api/team/invites'],
    ['POST', '/api/team/invites', { email: 'x@example.test', role: 'editor' }],
    ['DELETE', `/api/team/invites/${ID}`],
    ['PATCH', `/api/team/members/${ID}`, { role: 'editor' }],
    ['POST', `/api/team/members/${ID}/reset-link`],
  ];

  it.each(MANAGE)('%s %s: anonymous 401, editor 403', async (method, url, body) => {
    expect((await call(undefined, method, url, body)).status).toBe(401);
    const editor = await t.createUser('editor');
    expect((await call(await t.signIn(editor), method, url, body)).status).toBe(403);
    expect(await t.db.invite.count()).toBe(0);
  });

  it('is gone from /api/users', async () => {
    const owner = await t.createUser('owner');
    expect((await t.api(await t.signIn(owner)).get('/api/users')).status).toBe(404);
  });

  it('lists the members of the active company only: name, email, role and when they joined', async () => {
    const owner = await t.createUser('owner');
    await t.createUser('editor');
    const other = await t.makeCompany();
    await t.createUser('editor', { company: other });
    const res = await t.api(await t.signIn(owner)).get('/api/team');
    expect(res.status).toBe(200);
    expect(res.body.members).toHaveLength(2);
    expect(Object.keys(res.body.members[0]).sort()).toEqual(['email', 'id', 'joined', 'name', 'role']);
    expect(res.body.members[0]).toMatchObject({ id: owner.id, email: owner.email, role: 'owner' });
  });

  it('answers 403 to a company that is waiting, and makes no invite for it', async () => {
    const waiting = await t.makeCompany({ status: 'waiting', ownerEmail: 'wait-owner@example.test' });
    const cookies = await t.asMember(waiting.owner!, waiting);
    const res = await t.api(cookies).post('/api/team/invites', { email: 'x@example.test', role: 'editor' });
    expect(res.status).toBe(403);
    expect(await forCompany(t.prisma, waiting.id).invite.count()).toBe(0);
  });
});

describe('inviting', () => {
  it('lets an owner invite an admin or an editor', async () => {
    const owner = await t.createUser('owner');
    const cookies = await t.signIn(owner);
    expect((await inviteAs(t, cookies, 'a@example.test', 'admin')).res.status).toBe(201);
    expect((await inviteAs(t, cookies, 'e@example.test', 'editor')).res.status).toBe(201);
  });

  it('lets an admin invite an editor but not an admin', async () => {
    const admin = await t.createUser('admin');
    const cookies = await t.signIn(admin);
    expect((await inviteAs(t, cookies, 'e@example.test', 'editor')).res.status).toBe(201);
    const refused = await inviteAs(t, cookies, 'a@example.test', 'admin');
    expect(refused.res.status).toBe(403);
    expect(await t.db.invite.count({ where: { email: 'a@example.test' } })).toBe(0);
  });

  it('never invites an owner', async () => {
    const owner = await t.createUser('owner');
    const res = await t.api(await t.signIn(owner)).post('/api/team/invites', { email: 'o@example.test', role: 'owner' });
    expect(res.status).toBe(400);
  });

  it('invites someone who already has an account elsewhere, but not someone already in the company', async () => {
    const owner = await t.createUser('owner');
    const cookies = await t.signIn(owner);
    const other = await t.makeCompany();
    const elsewhere = await t.createUser('editor', { company: other });
    expect((await inviteAs(t, cookies, elsewhere.email)).res.status).toBe(201);
    const member = await t.createUser('editor');
    expect((await inviteAs(t, cookies, member.email)).res.status).toBe(409);
  });

  it('emails an invite that names the company and the role and carries no key', async () => {
    const owner = await t.createUser('owner', { name: 'Olu Owner' });
    const { res, token } = await inviteAs(t, await t.signIn(owner), 'new@example.test', 'admin');
    // Once the email is sent, only the invitee's inbox holds the link: the inviter's answer carries neither the link nor the token.
    expect(res.body).toMatchObject({ emailed: true, emailFailed: false });
    expect(res.body.link).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(token!);
    expect(t.mailer.sent).toHaveLength(1);
    const mail = t.mailer.sent[0]!;
    expect(mail.to).toBe('new@example.test');
    for (const body of [mail.subject + mail.text, mail.html!]) {
      expect(body).toContain(t.company.name);
      expect(body.toLowerCase()).toContain('admin');
    }
    expect(mail.text).toContain(token!);
    const row = await t.db.invite.findFirstOrThrow();
    const keys = [...t.config.keyring.keys.values()].flatMap((k) => [k.toString('base64'), k.toString('hex')]);
    for (const secret of [row.tokenHash, t.config.authSecret, ...keys]) {
      expect(mail.text + mail.html + mail.subject).not.toContain(String(secret));
    }
  });
});

describe('changing roles', () => {
  it('lets nobody change their own role', async () => {
    const owner = await t.createUser('owner');
    await t.createUser('owner');
    const admin = await t.createUser('admin');
    expect((await t.api(await t.signIn(owner)).patch(`/api/team/members/${owner.id}`, { role: 'admin' })).status).toBe(403);
    expect((await t.api(await t.signIn(admin)).patch(`/api/team/members/${admin.id}`, { role: 'owner' })).status).toBe(403);
    expect(await roleIn(t, owner.id)).toBe('owner');
    expect(await roleIn(t, admin.id)).toBe('admin');
  });

  it('lets only an owner grant or remove admin or owner', async () => {
    const owner = await t.createUser('owner');
    const admin = await t.createUser('admin');
    const otherAdmin = await t.createUser('admin');
    const editor = await t.createUser('editor');
    const a = t.api(await t.signIn(admin));
    expect((await a.patch(`/api/team/members/${editor.id}`, { role: 'admin' })).status).toBe(403);
    expect((await a.patch(`/api/team/members/${editor.id}`, { role: 'owner' })).status).toBe(403);
    expect((await a.patch(`/api/team/members/${otherAdmin.id}`, { role: 'editor' })).status).toBe(403);
    expect((await a.patch(`/api/team/members/${owner.id}`, { role: 'editor' })).status).toBe(403);
    expect(await roleIn(t, editor.id)).toBe('editor');
    expect(await roleIn(t, otherAdmin.id)).toBe('admin');
    expect(await roleIn(t, owner.id)).toBe('owner');

    const o = t.api(await t.signIn(owner));
    const res = await o.patch(`/api/team/members/${editor.id}`, { role: 'admin' });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ id: editor.id, role: 'admin' });
    expect((await o.patch(`/api/team/members/${otherAdmin.id}`, { role: 'editor' })).status).toBe(200);
    expect(await roleIn(t, editor.id)).toBe('admin');
    expect(await roleIn(t, otherAdmin.id)).toBe('editor');
    expect(await t.prisma.auditLog.count({ where: { action: 'member.role_change', companyId: t.company.id } })).toBe(2);
  });

  it('passes ownership: an owner promotes another member to owner, who then lets the first step down', async () => {
    const first = await t.createUser('owner');
    const next = await t.createUser('admin');
    expect((await t.api(await t.signIn(first)).patch(`/api/team/members/${next.id}`, { role: 'owner' })).status).toBe(200);
    expect((await t.api(await t.signIn(next)).patch(`/api/team/members/${first.id}`, { role: 'admin' })).status).toBe(200);
    expect(await roleIn(t, first.id)).toBe('admin');
    expect(await roleIn(t, next.id)).toBe('owner');
  });

  it('keeps at least one owner when two owners demote each other at the same moment', async () => {
    const a = await t.createUser('owner');
    const b = await t.createUser('owner');
    const [ca, cb] = [await t.signIn(a), await t.signIn(b)];
    const results = await Promise.all([
      t.api(ca).patch(`/api/team/members/${b.id}`, { role: 'editor' }),
      t.api(cb).patch(`/api/team/members/${a.id}`, { role: 'editor' }),
    ]);
    // The loser is refused either by the lock (409) or, when it starts after the winner committed, by its new role (403).
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([403, 409]).toContain(statuses[1]);
    expect(await t.db.membership.count({ where: { role: 'owner' } })).toBe(1);
  });

  it('holds a second change to the members until the first commits, then refuses one that would leave no owner', async () => {
    const a = await t.createUser('owner');
    const b = await t.createUser('owner');
    const member = (u: { id: string }) => ({ userId: u.id, companyId: t.company.id, role: 'owner' as const, status: 'active' as const });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let firstChanged!: () => void;
    const changed = new Promise<void>((r) => { firstChanged = r; });
    const first = changeMembers(t.db, member(a), async (tx) => {
      await tx.membership.updateMany({ where: { userId: b.id }, data: { role: 'editor' } });
      firstChanged();
      await gate;
    });
    await changed;
    let secondDone = false;
    const second = changeMembers(t.db, member(b), (tx) => tx.membership.updateMany({ where: { userId: a.id }, data: { role: 'editor' } }))
      .finally(() => { secondDone = true; });
    await new Promise((r) => setTimeout(r, 300));
    expect(secondDone).toBe(false);
    release();
    await first;
    await expect(second).rejects.toMatchObject({ status: 409 });
    expect(await roleIn(t, a.id)).toBe('owner');
    expect(await roleIn(t, b.id)).toBe('editor');
  });

  it('answers 404 for someone outside the company and 400 for an unknown role', async () => {
    const owner = await t.createUser('owner');
    const other = await t.makeCompany();
    const stranger = await t.createUser('editor', { company: other });
    const o = t.api(await t.signIn(owner));
    const missing = await o.patch(`/api/team/members/${ID}`, { role: 'editor' });
    const foreign = await o.patch(`/api/team/members/${stranger.id}`, { role: 'admin' });
    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error).toBe(missing.body.error);
    expect(await roleIn(t, stranger.id, other.id)).toBe('editor');
    const editor = await t.createUser('editor');
    expect((await o.patch(`/api/team/members/${editor.id}`, { role: 'boss' })).status).toBe(400);
  });
});

describe('removing members and leaving', () => {
  it('lets an admin remove editors only', async () => {
    const owner = await t.createUser('owner');
    const admin = await t.createUser('admin');
    const otherAdmin = await t.createUser('admin');
    const editor = await t.createUser('editor');
    const a = t.api(await t.signIn(admin));
    expect((await a.delete(`/api/team/members/${otherAdmin.id}`)).status).toBe(403);
    expect((await a.delete(`/api/team/members/${owner.id}`)).status).toBe(403);
    expect((await a.delete(`/api/team/members/${editor.id}`)).status).toBe(200);
    expect(await roleIn(t, editor.id)).toBeNull();
    expect(await roleIn(t, otherAdmin.id)).toBe('admin');
    expect(await roleIn(t, owner.id)).toBe('owner');
  });

  it('lets an owner remove an admin or another owner', async () => {
    const owner = await t.createUser('owner');
    const admin = await t.createUser('admin');
    const second = await t.createUser('owner');
    const o = t.api(await t.signIn(owner));
    expect((await o.delete(`/api/team/members/${admin.id}`)).status).toBe(200);
    expect((await o.delete(`/api/team/members/${second.id}`)).status).toBe(200);
    expect(await t.db.membership.count()).toBe(1);
  });

  it('refuses an editor removing anyone else, and lets an editor leave', async () => {
    await t.createUser('owner');
    const editor = await t.createUser('editor');
    const other = await t.createUser('editor');
    const e = t.api(await t.signIn(editor));
    expect((await e.delete(`/api/team/members/${other.id}`)).status).toBe(403);
    expect((await e.delete(`/api/team/members/${editor.id}`)).status).toBe(200);
    expect(await roleIn(t, editor.id)).toBeNull();
    expect(await roleIn(t, other.id)).toBe('editor');
  });

  it('refuses the last owner leaving, and lets an owner leave when another owner stays', async () => {
    const owner = await t.createUser('owner');
    const o = t.api(await t.signIn(owner));
    const refused = await o.delete(`/api/team/members/${owner.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/owner/);
    expect(await roleIn(t, owner.id)).toBe('owner');
    const second = await t.createUser('owner');
    expect((await o.delete(`/api/team/members/${owner.id}`)).status).toBe(200);
    expect(await roleIn(t, owner.id)).toBeNull();
    expect(await roleIn(t, second.id)).toBe('owner');
  });

  it('takes the company off the removed member\'s sessions and leaves their other companies alone', async () => {
    const owner = await t.createUser('owner');
    const editor = await t.createUser('editor');
    const other = await t.makeCompany();
    await t.addMember(other, editor, 'editor');
    const here = await t.signIn(editor);
    const there = await t.asMember(editor, other);
    expect((await t.api(await t.signIn(owner)).delete(`/api/team/members/${editor.id}`)).status).toBe(200);
    const sessions = await sessionsOf(t, editor.id);
    expect(sessions.map((s) => s.activeCompanyId).sort()).toEqual([null, other.id].sort());
    expect((await t.api(here).get('/api/me')).body.active).toBeNull();
    expect((await t.api(here).get('/api/team/invites')).status).toBe(404);
    expect((await t.api(there).get('/api/me')).body.active).toMatchObject({ id: other.id });
    expect(await roleIn(t, editor.id, other.id)).toBe('editor');
    expect(await t.prisma.auditLog.count({ where: { action: 'member.remove', companyId: t.company.id } })).toBe(1);
  });
});

describe('password reset links for members', () => {
  const resetThrough = (token: string, newPassword: string) => t.api().post('/api/auth/reset-password', { token, newPassword });
  const signInStatus = async (email: string, password: string) => (await t.app.request('/api/auth/sign-in/email', {
    method: 'POST', headers: { origin: TEST_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.8' },
    body: JSON.stringify({ email, password }),
  })).status;

  it('lets an admin make a link for an editor that sets a new password once and ends old sessions', async () => {
    const admin = await t.createUser('admin');
    const editor = await t.createUser('editor');
    const oldCookies = await t.signIn(editor);
    const res = await t.api(await t.signIn(admin)).post(`/api/team/members/${editor.id}/reset-link`, {});
    expect(res.status).toBe(200);
    expect(res.body.link).toContain('/reset-password?token=');
    expect(res.body.emailed).toBe(false);
    const token = new URL(res.body.link).searchParams.get('token')!;
    expect((await resetThrough(token, 'short')).status).toBe(400);
    expect((await resetThrough(token, 'a brand new password')).status).toBe(200);
    expect((await resetThrough(token, 'another new password')).status).toBeGreaterThanOrEqual(400);
    expect((await t.api(oldCookies).get('/api/me')).status).toBe(401);
    expect(await signInStatus(editor.email, editor.password)).toBe(401);
    expect(await signInStatus(editor.email, 'a brand new password')).toBe(200);
    expect(await t.prisma.auditLog.count({ where: { action: 'member.reset_link', companyId: t.company.id, entityId: editor.id } })).toBe(1);
  });

  it('mails the link when asked and mail is set up', async () => {
    const owner = await t.createUser('owner');
    const editor = await t.createUser('editor');
    const res = await t.api(await t.signIn(owner)).post(`/api/team/members/${editor.id}/reset-link`, { send: true });
    expect(res.body.emailed).toBe(true);
    expect(t.mailer.sent.at(-1)!.to).toBe(editor.email);
  });

  it('follows the role rules: an admin for editors only, an owner for admins and editors, nobody for themself or an owner', async () => {
    const owner = await t.createUser('owner');
    const second = await t.createUser('owner');
    const admin = await t.createUser('admin');
    const otherAdmin = await t.createUser('admin');
    const a = t.api(await t.signIn(admin));
    expect((await a.post(`/api/team/members/${otherAdmin.id}/reset-link`, {})).status).toBe(403);
    expect((await a.post(`/api/team/members/${owner.id}/reset-link`, {})).status).toBe(403);
    expect((await a.post(`/api/team/members/${admin.id}/reset-link`, {})).status).toBe(403);
    const o = t.api(await t.signIn(owner));
    expect((await o.post(`/api/team/members/${admin.id}/reset-link`, {})).status).toBe(200);
    expect((await o.post(`/api/team/members/${second.id}/reset-link`, {})).status).toBe(403);
    expect((await o.post(`/api/team/members/${owner.id}/reset-link`, {})).status).toBe(403);
  });

  it('refuses a link for someone who also belongs to another company, whose account is not this company\'s to reset', async () => {
    const owner = await t.createUser('owner');
    const editor = await t.createUser('editor');
    await t.addMember(await t.makeCompany(), editor, 'editor');
    const res = await t.api(await t.signIn(owner)).post(`/api/team/members/${editor.id}/reset-link`, {});
    expect(res.status).toBe(409);
    expect(res.body.link).toBeUndefined();
  });

  // A link for an editor of t.company who is in no other company, made by its owner without emailing it.
  async function keptLink() {
    const owner = await t.createUser('owner');
    const editor = await t.createUser('editor');
    const ownerCookies = await t.signIn(owner);
    const res = await t.api(ownerCookies).post(`/api/team/members/${editor.id}/reset-link`, {});
    expect(res.status).toBe(200);
    return { owner, ownerCookies, editor, token: new URL(res.body.link).searchParams.get('token')! };
  }
  // Deleted at the moment the membership changed, not only refused later.
  const expectDropped = async (userId: string) =>
    expect(await t.prisma.verification.count({ where: { OR: [{ value: userId }, { value: { startsWith: `${userId}|` } }] } })).toBe(0);
  const expectLinkDead = async (token: string, editor: { email: string; password: string }) => {
    expect((await resetThrough(token, 'taken over password')).status).toBeGreaterThanOrEqual(400);
    expect(await signInStatus(editor.email, 'taken over password')).toBe(401);
    expect(await signInStatus(editor.email, editor.password)).toBe(200);
  };

  it('stops working once the person accepts an invitation to another company', async () => {
    const { editor, token } = await keptLink();
    const b = await t.makeCompany({ ownerEmail: 'owner-b@example.test' });
    const inv = await t.api(await t.asMember(b.owner!, b)).post('/api/team/invites', { email: editor.email, role: 'admin' });
    const cookies = await t.signIn(editor);
    expect((await t.api(cookies).post('/api/invites/accept', { token: inviteTokenOf(t, inv, editor.email) })).status).toBe(200);
    await expectDropped(editor.id);
    await expectLinkDead(token, editor);
  });

  it('stops working once the person is removed from the company', async () => {
    const { ownerCookies, editor, token } = await keptLink();
    expect((await t.api(ownerCookies).delete(`/api/team/members/${editor.id}`)).status).toBe(200);
    await expectDropped(editor.id);
    await expectLinkDead(token, editor);
  });

  it('stops working once the person leaves the company', async () => {
    const { editor, token } = await keptLink();
    expect((await t.api(await t.signIn(editor)).delete(`/api/team/members/${editor.id}`)).status).toBe(200);
    await expectDropped(editor.id);
    await expectLinkDead(token, editor);
  });

  it('stops working once the person creates a company of their own', async () => {
    const { editor, token } = await keptLink();
    expect((await t.api(await t.signIn(editor)).post('/api/companies', { name: 'Side project' })).status).toBe(201);
    await expectDropped(editor.id);
    await expectLinkDead(token, editor);
  });

  // A reset link made while the membership is being written (after the first drop, before the row lands) is dropped too.
  const linkMadeMeanwhile = (userId: string) =>
    t.prisma.verification.create({ data: { id: crypto.randomUUID(), identifier: `reset-password:meanwhile-${userId}`, value: userId, expiresAt: new Date(Date.now() + 3600_000) } });

  it('drops a reset link made while an accepted invitation\'s membership was being written', async () => {
    const editor = await t.createUser('editor');
    const b = await t.makeCompany({ ownerEmail: 'owner-b@example.test' });
    const inv = await t.api(await t.asMember(b.owner!, b)).post('/api/team/invites', { email: editor.email, role: 'editor' });
    const memberships = dbFor(t.deps, { companyId: b.id }).membership;
    const real = memberships.create.bind(memberships);
    const spy = vi.spyOn(memberships, 'create').mockImplementation((async (args: Parameters<typeof real>[0]) => { await linkMadeMeanwhile(editor.id); return real(args); }) as never);
    try {
      expect((await t.api(await t.signIn(editor)).post('/api/invites/accept', { token: inviteTokenOf(t, inv, editor.email) })).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    await expectDropped(editor.id);
  });

  it('drops a reset link made while a new company\'s owner membership was being written', async () => {
    const editor = await t.createUser('editor');
    const real = t.prisma.company.create.bind(t.prisma.company);
    const spy = vi.spyOn(t.prisma.company, 'create').mockImplementation((async (args: Parameters<typeof real>[0]) => { await linkMadeMeanwhile(editor.id); return real(args); }) as never);
    try {
      expect((await t.api(await t.signIn(editor)).post('/api/companies', { name: 'Side project' })).status).toBe(201);
    } finally {
      spy.mockRestore();
    }
    await expectDropped(editor.id);
  });

  it('is checked again when used: refused if the person has joined another company by any route', async () => {
    const { editor, token } = await keptLink();
    await t.addMember(await t.makeCompany(), editor, 'editor'); // straight into the database, past every route
    const res = await resetThrough(token, 'taken over password');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no longer valid/);
    await expectLinkDead(token, editor);
  });

  it('is checked again when used: refused once staff disable or decline the company, and the link is deleted', async () => {
    for (const status of ['disabled', 'declined'] as const) {
      const { editor, token } = await keptLink();
      await t.prisma.company.update({ where: { id: t.company.id }, data: { status } });
      try {
        const res = await resetThrough(token, 'taken over password');
        expect(res.status, status).toBe(400);
        expect(res.body.error).toMatch(/no longer valid/);
        expect(await t.prisma.verification.count({ where: { value: { startsWith: `${editor.id}|` } } })).toBe(0);
        expect(await signInStatus(editor.email, 'taken over password')).toBe(401);
        expect(await signInStatus(editor.email, editor.password)).toBe(200);
      } finally {
        await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'active' } });
      }
    }
  });

  it('is checked when the token comes in the query string too', async () => {
    const { editor, token } = await keptLink();
    await t.addMember(await t.makeCompany(), editor, 'editor');
    const res = await t.api().post(`/api/auth/reset-password?token=${encodeURIComponent(token)}`, { newPassword: 'taken over password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/no longer valid/);
    await expectLinkDead(token, editor);
  });

  it('refuses a body token and a query token that differ', async () => {
    const { editor, token } = await keptLink();
    const res = await t.api().post('/api/auth/reset-password?token=something-else-entirely', { token, newPassword: 'a brand new password' });
    expect(res.status).toBe(400);
    expect(await signInStatus(editor.email, editor.password)).toBe(200);
  });

  it('still works from the query string while the person is in that company alone', async () => {
    const { editor, token } = await keptLink();
    const res = await t.api().post(`/api/auth/reset-password?token=${encodeURIComponent(token)}`, { newPassword: 'a brand new password' });
    expect(res.status).toBe(200);
    expect(await signInStatus(editor.email, 'a brand new password')).toBe(200);
    expect(await t.prisma.verification.count({ where: { value: { startsWith: `${editor.id}|` } } })).toBe(0);
  });

  it('answers 404 for a member of another company', async () => {
    const owner = await t.createUser('owner');
    const stranger = await t.createUser('editor', { company: await t.makeCompany() });
    const res = await t.api(await t.signIn(owner)).post(`/api/team/members/${stranger.id}/reset-link`, {});
    expect(res.status).toBe(404);
    expect(res.body.link).toBeUndefined();
  });
});

describe('the target as it is under the lock', () => {
  // The first read (outside the transaction) sees the row as it was; the change then happens before the lock is taken.
  async function staleFirstRead(userId: string) {
    const scoped = dbFor(t.deps, t.scope);
    const before = await scoped.membership.findUnique({ where: { userId_companyId: { userId, companyId: t.company.id } }, include: { user: { select: { id: true, email: true, name: true } } } });
    const spy = vi.spyOn(scoped.membership, 'findUnique').mockResolvedValueOnce(before as never);
    return () => spy.mockRestore();
  }

  it('refuses an admin removing someone an owner promoted to admin in the meantime', async () => {
    await t.createUser('owner');
    const admin = await t.createUser('admin');
    const x = await t.createUser('editor');
    const cookies = await t.signIn(admin);
    const restore = await staleFirstRead(x.id);
    await t.db.membership.updateMany({ where: { userId: x.id }, data: { role: 'admin' } });
    try {
      expect((await t.api(cookies).delete(`/api/team/members/${x.id}`)).status).toBe(403);
    } finally {
      restore();
    }
    expect(await roleIn(t, x.id)).toBe('admin');
  });

  it('answers 404, not 500, for a member removed while the request ran', async () => {
    const owner = await t.createUser('owner');
    const x = await t.createUser('editor');
    const cookies = await t.signIn(owner);
    for (const call of [
      () => t.api(cookies).patch(`/api/team/members/${x.id}`, { role: 'admin' }),
      () => t.api(cookies).delete(`/api/team/members/${x.id}`),
    ]) {
      await t.addMember(t.company, x, 'editor').catch(() => {});
      const restore = await staleFirstRead(x.id);
      await t.db.membership.deleteMany({ where: { userId: x.id } });
      try {
        expect((await call()).status).toBe(404);
      } finally {
        restore();
      }
    }
  });
});

describe('another company', () => {
  it('cannot list, revoke, re-role or remove company A\'s invites and members', async () => {
    const ownerA = await t.createUser('owner');
    const editorA = await t.createUser('editor');
    await inviteAs(t, await t.signIn(ownerA), 'invited@example.test');
    const inviteA = await t.db.invite.findFirstOrThrow();

    const b = await t.makeCompany({ ownerEmail: 'owner-b@example.test' });
    const ownerB = t.api(await t.asMember(b.owner!, b));
    expect((await ownerB.get('/api/team/invites')).body.invites).toEqual([]);
    expect((await ownerB.get('/api/team')).body.members.map((m: { id: string }) => m.id)).toEqual([b.owner!.id]);
    const missing = await ownerB.delete(`/api/team/invites/${ID}`);
    const revoke = await ownerB.delete(`/api/team/invites/${inviteA.id}`);
    expect(revoke.status).toBe(404);
    expect(revoke.body.error).toBe(missing.body.error);
    expect((await ownerB.patch(`/api/team/members/${editorA.id}`, { role: 'admin' })).status).toBe(404);
    expect((await ownerB.delete(`/api/team/members/${editorA.id}`)).status).toBe(404);
    expect((await t.db.invite.findUniqueOrThrow({ where: { id: inviteA.id } })).revokedAt).toBeNull();
    expect(await roleIn(t, editorA.id)).toBe('editor');
  });
});
