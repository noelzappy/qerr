import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger, redactPath } from './log.js';
import { cookieHeader, createTestApp, TEST_ORIGIN, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const tokenOf = (link: string) => new URL(link).searchParams.get('token')!;

// A revoked, expired or used token, or one for a company that is not active, answers exactly as an unknown one.
async function expectSameAsUnknown(res: { status: number; body: any }) {
  const unknown = await t.api().get(`/api/invites/${'u'.repeat(43)}`);
  expect(unknown.status).toBe(404);
  expect(res.status).toBe(404);
  expect(res.body.error).toBe(unknown.body.error);
}

async function invite(email = 'new@example.test', role: 'admin' | 'editor' = 'editor') {
  const owner = await t.createUser('owner', { name: 'Olu Owner' });
  const cookies = await t.signIn(owner);
  const res = await t.api(cookies).post('/api/team/invites', { email, role });
  return { owner, cookies, res, token: tokenOf(res.body.link) };
}

describe('invite flow', () => {
  it('lets an admin invite, the person accept, and then sign in', async () => {
    const { res, token } = await invite();
    expect(res.status).toBe(201);
    expect(res.body.link).toContain('/accept-invite?token=');
    expect(res.body.emailed).toBe(true);
    expect(t.mailer.sent[0]!.to).toBe('new@example.test');
    expect(t.mailer.sent[0]!.text).toContain(token);

    const info = await t.api().get(`/api/invites/${token}`);
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ email: 'new@example.test', role: 'editor', companyName: t.company.name, inviterName: 'Olu Owner', hasAccount: false });

    const accepted = await t.api().post('/api/invites/accept', { token, name: 'Ama Mensah', password: 'a long enough password' });
    expect(accepted.status).toBe(201);

    const cookies = await t.signIn({ email: 'new@example.test', password: 'a long enough password' });
    const me = await t.api(cookies).get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: 'new@example.test', name: 'Ama Mensah' });
    expect(me.body.active).toMatchObject({ id: t.company.id, role: 'editor' });
  });

  it('creates an admin when the invite says admin', async () => {
    const { token } = await invite('boss@example.test', 'admin');
    await t.api().post('/api/invites/accept', { token, name: 'Boss', password: 'a long enough password' });
    const cookies = await t.signIn({ email: 'boss@example.test', password: 'a long enough password' });
    expect((await t.api(cookies).get('/api/me')).body.active).toMatchObject({ id: t.company.id, role: 'admin' });
  });

  it('stores only a hash of the token and never returns it in lists', async () => {
    const { cookies, token } = await invite();
    const row = await t.prisma.invite.findFirstOrThrow();
    expect(row.tokenHash).not.toContain(token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    const list = await t.api(cookies).get('/api/team/invites');
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(JSON.stringify(list.body)).not.toContain(row.tokenHash);
    expect(list.body.invites[0].state).toBe('open');
  });

  it('refuses a token it does not know', async () => {
    expect((await t.api().get('/api/invites/not-a-real-token-at-all-0000')).status).toBe(404);
    const res = await t.api().post('/api/invites/accept', { token: 'x'.repeat(43), name: 'A', password: 'a long enough password' });
    expect(res.status).toBe(404);
  });

  it('refuses a used token', async () => {
    const { token } = await invite();
    await t.api().post('/api/invites/accept', { token, name: 'A', password: 'a long enough password' });
    const again = await t.api().post('/api/invites/accept', { token, name: 'B', password: 'another long password' });
    await expectSameAsUnknown(again);
    await expectSameAsUnknown(await t.api().get(`/api/invites/${token}`));
    expect(await t.prisma.user.count({ where: { email: 'new@example.test' } })).toBe(1);
  });

  it('refuses an expired token', async () => {
    const { token } = await invite();
    await t.prisma.invite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await t.api().post('/api/invites/accept', { token, name: 'A', password: 'a long enough password' });
    await expectSameAsUnknown(res);
    await expectSameAsUnknown(await t.api().get(`/api/invites/${token}`));
    expect(await t.prisma.user.count({ where: { email: 'new@example.test' } })).toBe(0);
  });

  it('refuses a revoked token', async () => {
    const { cookies, token } = await invite();
    const row = await t.prisma.invite.findFirstOrThrow();
    expect((await t.api(cookies).delete(`/api/team/invites/${row.id}`)).status).toBe(200);
    const res = await t.api().post('/api/invites/accept', { token, name: 'A', password: 'a long enough password' });
    await expectSameAsUnknown(res);
    await expectSameAsUnknown(await t.api().get(`/api/invites/${token}`));
  });

  it('withdraws an older open invite when the same email is invited again', async () => {
    const { cookies, token } = await invite();
    const second = await t.api(cookies).post('/api/team/invites', { email: 'new@example.test', role: 'editor' });
    await expectSameAsUnknown(await t.api().get(`/api/invites/${token}`));
    expect((await t.api().get(`/api/invites/${tokenOf(second.body.link)}`)).status).toBe(200);
  });

  it('enforces the password policy', async () => {
    const { token } = await invite();
    const short = await t.api().post('/api/invites/accept', { token, name: 'A', password: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.details[0].path).toBe('password');
    expect(JSON.stringify(short.body)).not.toContain('short"');
    const nine = await t.api().post('/api/invites/accept', { token, name: 'A', password: '123456789' });
    expect(nine.status).toBe(400);
    // a rejected attempt leaves the invite usable
    const ok = await t.api().post('/api/invites/accept', { token, name: 'A', password: '1234567890' });
    expect(ok.status).toBe(201);
  });

  it('returns the link even when no mail is set up', async () => {
    t.mailer.enabled = false;
    try {
      const { res } = await invite();
      expect(res.body.link).toContain('token=');
      expect(res.body.emailed).toBe(false);
      expect(t.mailer.sent).toHaveLength(0);
    } finally {
      t.mailer.enabled = true;
    }
  });

  // Public sign-up is open (signup.spec.ts), but it signs nobody in and makes no member of any company.
  it('public sign-up gives no session and no membership', async () => {
    const res = await t.app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'sneaky@example.test', password: 'a long enough password', name: 'Sneaky' }),
    });
    expect(res.status).toBe(200);
    expect(cookieHeader(res)).toBe('');
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: 'sneaky@example.test' } });
    expect(user.emailVerified).toBe(false);
    expect(await t.prisma.membership.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe('accepting as someone who already has an account', () => {
  async function existingWithInvite() {
    const other = await t.makeCompany();
    const person = await t.createUser('editor', { company: other, email: 'known@example.test' });
    const { token } = await invite('known@example.test', 'admin');
    return { other, person, token };
  }

  it('says the email has an account, and asks them to sign in rather than make a second one', async () => {
    const { person, token } = await existingWithInvite();
    expect((await t.api().get(`/api/invites/${token}`)).body.hasAccount).toBe(true);
    const res = await t.api().post('/api/invites/accept', { token, name: 'X', password: 'a long enough password' });
    expect(res.status).toBe(401);
    expect(await t.db.membership.count({ where: { userId: person.id } })).toBe(0);
    expect((await t.db.invite.findFirstOrThrow()).acceptedAt).toBeNull();
  });

  it('adds the membership, keeps their other companies and works in the new one', async () => {
    const { other, person, token } = await existingWithInvite();
    const cookies = await t.signIn(person, '203.0.113.1', { company: other });
    const res = await t.api(cookies).post('/api/invites/accept', { token });
    expect(res.status).toBe(200);
    const me = await t.api(cookies).get('/api/me');
    expect(me.body.companies.map((c: { id: string }) => c.id).sort()).toEqual([t.company.id, other.id].sort());
    expect(me.body.active).toMatchObject({ id: t.company.id, role: 'admin' });
    expect((await t.db.invite.findFirstOrThrow()).acceptedAt).not.toBeNull();
    await expectSameAsUnknown(await t.api(cookies).post('/api/invites/accept', { token }));
  });

  it('refuses someone signed in as a different email, including another company\'s owner', async () => {
    const { token } = await existingWithInvite();
    const b = await t.makeCompany({ ownerEmail: 'owner-b@example.test' });
    const cookies = await t.asMember(b.owner!, b);
    const res = await t.api(cookies).post('/api/invites/accept', { token });
    expect(res.status).toBe(403);
    expect(await t.db.membership.count({ where: { userId: b.owner!.id } })).toBe(0);
    expect((await t.db.invite.findFirstOrThrow({ where: { email: 'known@example.test' } })).acceptedAt).toBeNull();
  });

  it('refuses a new account for an invite while signed in as someone else', async () => {
    const { token } = await invite('fresh@example.test');
    const stranger = await t.createUser('editor', { company: null });
    const res = await t.api(await t.signIn(stranger, '203.0.113.1', { company: null })).post('/api/invites/accept', { token, name: 'F', password: 'a long enough password' });
    expect(res.status).toBe(403);
    expect(await t.prisma.user.count({ where: { email: 'fresh@example.test' } })).toBe(0);
  });
});

describe('the company behind an invite', () => {
  it('cannot be joined once it is no longer active', async () => {
    const { token } = await invite();
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'disabled' } });
    await expectSameAsUnknown(await t.api().get(`/api/invites/${token}`));
    await expectSameAsUnknown(await t.api().post('/api/invites/accept', { token, name: 'A', password: 'a long enough password' }));
    expect(await t.prisma.user.count({ where: { email: 'new@example.test' } })).toBe(0);
  });
});

describe('tokens in the error log', () => {
  it('logs an invite lookup that fails unexpectedly without its token', async () => {
    const { token } = await invite();
    const lines: string[] = [];
    const error = vi.spyOn(logger, 'error').mockImplementation((event, fields) => { lines.push(JSON.stringify({ event, ...fields })); });
    const find = vi.spyOn(t.prisma.invite, 'findUnique').mockRejectedValueOnce(new Error('database went away'));
    try {
      expect((await t.api().get(`/api/invites/${token}`)).status).toBe(500);
    } finally {
      find.mockRestore();
      error.mockRestore();
    }
    expect(lines.join('\n')).toContain('/api/invites/[token]');
    expect(lines.join('\n')).not.toContain(token);
  });

  it('redacts invite and reset tokens from any logged path', () => {
    expect(redactPath('/api/invites/abc123')).toBe('/api/invites/[token]');
    expect(redactPath('/api/invites/accept')).toBe('/api/invites/accept');
    expect(redactPath('/api/auth/reset-password/abc123')).toBe('/api/auth/reset-password/[token]');
    expect(redactPath('/reset-password/abc123')).toBe('/reset-password/[token]');
    expect(redactPath('/accept-invite/abc123')).toBe('/accept-invite/[token]');
    expect(redactPath('/api/team/invites')).toBe('/api/team/invites');
  });
});
