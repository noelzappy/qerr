import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_ORIGIN, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

describe('account routes', () => {
  it('keeps the audit log from editors', async () => {
    expect((await t.api().get('/api/audit')).status).toBe(401);
    const editor = await t.createUser('editor');
    expect((await t.api(await t.signIn(editor)).get('/api/audit')).status).toBe(403);
  });

  it('has no account-wide disable, enable or reset-link routes (the team lives at /api/team)', async () => {
    const owner = await t.createUser('owner');
    const editor = await t.createUser('editor');
    const a = t.api(await t.signIn(owner));
    for (const path of ['disable', 'enable', 'reset-link']) expect((await a.post(`/api/users/${editor.id}/${path}`, {})).status).toBe(404);
    expect((await a.get('/api/users')).status).toBe(404);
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
