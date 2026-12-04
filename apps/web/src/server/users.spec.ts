import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_ORIGIN, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const ID = '00000000-0000-0000-0000-000000000000';
const ADMIN_ROUTES: Array<[string, string, unknown?]> = [
  ['GET', '/api/users'],
  ['PATCH', `/api/users/${ID}/role`, { role: 'editor' }],
  ['GET', '/api/users/invites'],
  ['POST', '/api/users/invites', { email: 'x@example.test', role: 'editor' }],
  ['DELETE', `/api/users/invites/${ID}`],
  ['GET', '/api/audit'],
];

async function call(cookies: string | undefined, method: string, url: string, body?: unknown) {
  const a = t.api(cookies);
  return method === 'GET' ? a.get(url) : method === 'DELETE' ? a.delete(url) : method === 'PATCH' ? a.patch(url, body) : a.post(url, body);
}

describe('roles on every admin route', () => {
  it.each(ADMIN_ROUTES)('%s %s: anonymous 401, editor 403', async (method, url, body) => {
    expect((await call(undefined, method, url, body)).status).toBe(401);
    const editor = await t.createUser('editor');
    const res = await call(await t.signIn(editor), method, url, body);
    expect(res.status).toBe(403);
    expect(await t.prisma.invite.count()).toBe(0);
  });

  it('lets an admin list the members of the active company only, without exposing secrets', async () => {
    const admin = await t.createUser('admin');
    await t.createUser('editor');
    const other = await t.makeCompany();
    await t.createUser('editor', { company: other });
    const res = await t.api(await t.signIn(admin)).get('/api/users');
    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(2);
    expect(Object.keys(res.body.users[0]).sort()).toEqual(['createdAt', 'disabled', 'email', 'id', 'name', 'role']);
  });

  it('has no account-wide disable, enable or reset-link routes any more', async () => {
    const admin = await t.createUser('admin');
    const editor = await t.createUser('editor');
    const a = t.api(await t.signIn(admin));
    for (const path of ['disable', 'enable', 'reset-link']) expect((await a.post(`/api/users/${editor.id}/${path}`, {})).status).toBe(404);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: editor.id } })).disabled).toBe(false);
  });
});

describe('disabled users', () => {
  it('cannot sign in, and an existing session stops working at once', async () => {
    const editor = await t.createUser('editor');
    const editorCookies = await t.signIn(editor, '203.0.113.9');
    expect((await t.api(editorCookies).get('/api/me')).status).toBe(200);

    await t.prisma.user.update({ where: { id: editor.id }, data: { disabled: true } });
    expect((await t.api(editorCookies).get('/api/me')).status).toBe(401);

    const attempt = await t.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({ email: editor.email, password: editor.password }),
    });
    expect(attempt.status).toBe(403);
    expect(attempt.headers.getSetCookie().join(';')).not.toContain('session_token');
  });
});

describe('member roles', () => {
  const roleOf = async (userId: string) => (await t.prisma.membership.findFirstOrThrow({ where: { userId, companyId: t.company.id } })).role;

  it('never changes an owner\'s role here', async () => {
    const owner = await t.createUser('owner');
    const admin = await t.createUser('admin');
    expect((await t.api(await t.signIn(admin)).patch(`/api/users/${owner.id}/role`, { role: 'editor' })).status).toBe(409);
    expect((await t.api(await t.signIn(owner)).patch(`/api/users/${owner.id}/role`, { role: 'admin' })).status).toBe(409);
    expect(await roleOf(owner.id)).toBe('owner');
  });

  it('lets an owner or admin change an admin or editor, and writes it to the company audit', async () => {
    const owner = await t.createUser('owner');
    const editor = await t.createUser('editor');
    const res = await t.api(await t.signIn(owner)).patch(`/api/users/${editor.id}/role`, { role: 'admin' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: editor.id, role: 'admin' });
    expect(await roleOf(editor.id)).toBe('admin');
    expect(await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'member.role_change' } })).toMatchObject({ companyId: t.company.id, entityId: editor.id });
  });

  it('answers 404 for someone outside the company, and 400 for a bad role or for making an owner', async () => {
    const admin = await t.createUser('admin');
    const other = await t.makeCompany();
    const stranger = await t.createUser('editor', { company: other });
    const a = t.api(await t.signIn(admin));
    expect((await a.patch(`/api/users/${ID}/role`, { role: 'editor' })).status).toBe(404);
    expect((await a.patch(`/api/users/${stranger.id}/role`, { role: 'admin' })).status).toBe(404);
    expect((await t.prisma.membership.findFirstOrThrow({ where: { userId: stranger.id } })).role).toBe('editor');
    expect((await a.patch(`/api/users/${admin.id}/role`, { role: 'owner' })).status).toBe(400);
  });
});

describe('password reset', () => {
  async function resetThroughLink(token: string, newPassword: string) {
    return t.api().post('/api/auth/reset-password', { token, newPassword });
  }

  it('sends a reset email on request and answers the same for unknown addresses', async () => {
    const editor = await t.createUser('editor');
    const known = await t.api().post('/api/auth/request-password-reset', { email: editor.email });
    const unknown = await t.api().post('/api/auth/request-password-reset', { email: 'nobody@example.test' });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    await new Promise((r) => setTimeout(r, 100));
    expect(t.mailer.sent).toHaveLength(1);
    expect(t.mailer.sent[0]!.to).toBe(editor.email);
    const token = new URL(/https?:\/\/\S+/.exec(t.mailer.sent[0]!.text)![0]).searchParams.get('token')!;
    expect((await resetThroughLink(token, 'a brand new password')).status).toBe(200);
  });

  it('never returns a reset link to an anonymous caller', async () => {
    const editor = await t.createUser('editor');
    const res = await t.api().post('/api/auth/request-password-reset', { email: editor.email });
    expect(JSON.stringify(res.body)).not.toMatch(/token|reset-password\//);
  });
});
