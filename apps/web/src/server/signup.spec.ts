// Sign-up (the emailed link confirms the address and chooses the password), creating a company (owner, waiting or active) and the waiting page's status.
import { createEmailVerificationToken } from 'better-auth/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const PASSWORD = 'a long enough password';
const ATTACKER_PASSWORD = 'the attacker chose this one';
const signUp = (email: string, name = 'Sam Example') => t.api().post('/api/auth/sign-up/email', { name, email });
const signIn = (email: string, password: string) => t.api().post('/api/auth/sign-in/email', { email, password });

// The token of the last "finish signing up" (or reset) link sent to `email`.
function linkToken(email: string): string {
  const mail = [...t.mailer.sent].reverse().find((m) => m.to === email);
  const token = mail?.text.match(/\/reset-password\?token=([^&\s]+)/)?.[1];
  if (!token) throw new Error(`no password link for ${email}`);
  return decodeURIComponent(token);
}

const choosePassword = (email: string, password = PASSWORD) => t.api().post('/api/auth/reset-password', { token: linkToken(email), newPassword: password });
const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

// Signs up, follows the emailed link to choose a password, signs in: the cookies of that session.
async function signUpAndVerify(email: string): Promise<string> {
  expect((await signUp(email)).status).toBe(200);
  expect((await choosePassword(email)).status).toBe(200);
  const res = await signIn(email, PASSWORD);
  expect(res.status).toBe(200);
  const cookies = cookiesOf(res.res);
  expect(cookies).toContain('session_token');
  return cookies;
}

describe('sign-up', () => {
  it('confirms the account when the first password is chosen with the token in the query string', async () => {
    const email = 'query@example.test';
    expect((await signUp(email)).status).toBe(200);
    const token = linkToken(email);
    expect((await t.api().post(`/api/auth/reset-password?token=${encodeURIComponent(token)}`, { newPassword: PASSWORD })).status).toBe(200);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { email } })).emailVerified).toBe(true);
    expect((await signIn(email, PASSWORD)).status).toBe(200);
  });

  it('never confirms an account by the old verify-email link: that route and its resend answer 404', async () => {
    const email = 'old-link@example.test';
    expect((await signUp(email)).status).toBe(200);
    const token = await createEmailVerificationToken(t.config.authSecret, email);
    const res = await t.api().get(`/api/auth/verify-email?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(404);
    expect(res.headers.getSetCookie().join(';')).not.toContain('session_token=');
    expect((await t.prisma.user.findUniqueOrThrow({ where: { email } })).emailVerified).toBe(false);
    expect((await t.api().post('/api/auth/send-verification-email', { email })).status).toBe(404);
  });

  it('answers 404 for the Better Auth endpoints the app does not use, signed in or not, and changes nothing', async () => {
    const user = await t.createUser('editor', { name: 'Kept Name' });
    const cookies = await t.signIn(user);
    const a = t.api(cookies);
    // session tokens never reach page script
    for (const path of ['/api/auth/list-sessions', '/api/auth/get-session', '/api/auth/list-accounts', '/api/auth/account-info']) {
      const res = await a.get(path);
      expect(res.status, path).toBe(404);
      expect(JSON.stringify(res.body), path).not.toMatch(/token/i);
    }
    expect((await a.post('/api/auth/update-user', { name: 'x'.repeat(5000) })).status).toBe(404);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name).toBe('Kept Name');
    for (const path of ['/api/auth/update-session', '/api/auth/change-email', '/api/auth/delete-user', '/api/auth/change-password', '/api/auth/revoke-sessions', '/api/auth/unlink-account']) {
      expect((await a.post(path, {})).status, path).toBe(404);
    }
    expect((await a.get('/api/auth/reset-password/some-token?callbackURL=/')).status).toBe(404);
    expect(await t.prisma.user.count({ where: { id: user.id } })).toBe(1);
    // the session still works, and sign-out, which the app does use, still reaches Better Auth
    expect((await a.get('/api/me')).status).toBe(200);
    expect((await a.post('/api/auth/sign-out', {})).status).toBe(200);
    expect((await a.get('/api/me')).status).toBe(401);
  });

  it('emails a link to confirm the address and choose a password, and answers a new and a known email alike', async () => {
    const fresh = await signUp('new.person@example.test');
    expect(fresh).toMatchObject({ status: 200, body: { ok: true } });
    expect(fresh.res.headers.getSetCookie().join(';')).not.toContain('session_token=');
    expect(t.mailer.sent).toHaveLength(1);
    expect(t.mailer.sent[0]!.to).toBe('new.person@example.test');
    expect(t.mailer.sent[0]!.text).toMatch(/\/reset-password\?token=\S+&welcome=1/);
    // The name the sign-up typed is not put into the email (anyone can sign up with any address).
    expect(t.mailer.sent[0]!.text).not.toContain('Sam Example');

    const known = await t.createUser('editor', { email: 'known@example.test', name: 'Known Person' });
    const again = await signUp(known.email, 'Someone Else');
    expect(again.status).toBe(fresh.status);
    expect(again.body).toEqual(fresh.body);
    // The known person is told, and nothing about their account changed.
    expect(t.mailer.sent).toHaveLength(2);
    expect(t.mailer.sent[1]!.to).toBe(known.email);
    expect(t.mailer.sent[1]!.text).not.toContain('reset-password');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: known.email } });
    expect(row.name).toBe('Known Person');
    expect((await signIn(known.email, known.password)).status).toBe(200);
  });

  it('sends a fresh link when an unconfirmed address signs up again', async () => {
    await signUp('again@example.test');
    const first = linkToken('again@example.test');
    expect((await signUp('again@example.test')).status).toBe(200);
    expect(linkToken('again@example.test')).not.toBe(first);
    expect(await t.prisma.user.count({ where: { email: 'again@example.test' } })).toBe(1);
  });

  it('refuses a bad email or a missing name, and makes no account', async () => {
    expect((await t.api().post('/api/auth/sign-up/email', { name: 'Sam', email: 'not-an-email' })).status).toBe(400);
    expect((await t.api().post('/api/auth/sign-up/email', { name: ' ', email: 'noname@example.test' })).status).toBe(400);
    expect(await t.prisma.user.count({ where: { email: 'noname@example.test' } })).toBe(0);
  });

  it('is refused while the server has no way to send email', async () => {
    t.mailer.enabled = false;
    try {
      expect((await signUp('nomail@example.test')).status).toBe(503);
      expect(await t.prisma.user.count({ where: { email: 'nomail@example.test' } })).toBe(0);
    } finally {
      t.mailer.enabled = true;
    }
  });

  it('lets nobody sign in until the address\'s owner has chosen a password from the link', async () => {
    await t.api().post('/api/auth/sign-up/email', { name: 'Sam', email: 'unverified@example.test', password: ATTACKER_PASSWORD });
    for (const password of [ATTACKER_PASSWORD, PASSWORD]) {
      const before = await signIn('unverified@example.test', password);
      expect(before.status).toBeGreaterThanOrEqual(400);
      expect(before.res.headers.getSetCookie().join(';')).not.toContain('session_token=');
    }
    expect((await choosePassword('unverified@example.test')).status).toBe(200);
    expect((await t.prisma.user.findUniqueOrThrow({ where: { email: 'unverified@example.test' } })).emailVerified).toBe(true);
    expect((await signIn('unverified@example.test', PASSWORD)).status).toBe(200);
  });

  it('gives someone who signed up with another person\'s address no way in once that person confirms it', async () => {
    // A signs up with E's address (and tries to set a password of their own); E opens the link and chooses a password.
    await t.api().post('/api/auth/sign-up/email', { name: 'Not E', email: 'e@example.test', password: ATTACKER_PASSWORD });
    expect((await choosePassword('e@example.test')).status).toBe(200);
    expect((await signIn('e@example.test', ATTACKER_PASSWORD)).status).toBe(401);
    expect(await t.prisma.session.count()).toBe(0);
    const e = await signIn('e@example.test', PASSWORD);
    expect(e.status).toBe(200);
    // A signing up again changes nothing for E: E is told, and keeps the password.
    await t.api().post('/api/auth/sign-up/email', { name: 'Not E', email: 'e@example.test', password: ATTACKER_PASSWORD });
    expect((await signIn('e@example.test', ATTACKER_PASSWORD)).status).toBe(401);
    expect((await t.api(cookiesOf(e.res)).get('/api/me')).status).toBe(200);
  });

  it('writes an account audit row (no company) for the new account', async () => {
    await signUpAndVerify('audited@example.test');
    const rows = await t.prisma.auditLog.findMany({ where: { action: 'user.signup' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.companyId).toBeNull();
    expect(await t.prisma.auditLog.count({ where: { action: 'user.password_reset' } })).toBe(0);
  });
});

describe('password reset', () => {
  it('ends every session of the account', async () => {
    const user = await t.createUser('editor');
    const one = await t.signIn(user);
    const two = await t.signIn(user, '203.0.113.9');
    expect((await t.api(one).get('/api/me')).status).toBe(200);
    expect((await t.api().post('/api/auth/request-password-reset', { email: user.email, redirectTo: '/reset-password' })).status).toBe(200);
    expect(t.mailer.sent.at(-1)!.text).not.toContain('welcome=1');
    expect((await choosePassword(user.email, 'a brand new password')).status).toBe(200);
    expect((await t.api(one).get('/api/me')).status).toBe(401);
    expect((await t.api(two).get('/api/me')).status).toBe(401);
    expect(await t.prisma.session.count({ where: { userId: user.id } })).toBe(0);
    expect((await signIn(user.email, user.password)).status).toBe(401);
    expect((await signIn(user.email, 'a brand new password')).status).toBe(200);
  });
});

describe('POST /api/companies', () => {
  it('creates a waiting company owned by the verified person and makes it the session\'s company', async () => {
    const cookies = await signUpAndVerify('owner@example.test');
    const api = t.api(cookies);
    const res = await api.post('/api/companies', { name: 'Acme Bakery', website: 'acme.example' });
    expect(res.status).toBe(201);
    expect(res.body.company).toMatchObject({ name: 'Acme Bakery', slug: 'acme-bakery', role: 'owner', status: 'waiting' });
    const row = await t.prisma.company.findUniqueOrThrow({ where: { id: res.body.company.id } });
    expect(row.website).toBe('https://acme.example');
    expect((await api.get('/api/me')).body.active).toMatchObject({ id: row.id, role: 'owner', status: 'waiting' });
    expect(await api.get('/api/waitlist')).toMatchObject({ status: 200, body: { status: 'waiting' } });
    // The owner hears that the request arrived.
    expect(t.mailer.sent.at(-1)).toMatchObject({ to: 'owner@example.test' });
    expect(t.mailer.sent.at(-1)!.text).toContain('Acme Bakery');
    // A waiting company gets nothing else.
    expect(await api.get('/api/batches')).toMatchObject({ status: 403, body: { waitlist: true } });
    // The creation is in the company's own audit log.
    expect(await t.prisma.auditLog.count({ where: { companyId: row.id, action: 'company.create' } })).toBe(1);
  });

  it('starts the company active when the platform waitlist is off', async () => {
    await t.prisma.platformSetting.create({ data: { key: 'waitlist', value: false } });
    const api = t.api(await signUpAndVerify('open@example.test'));
    const res = await api.post('/api/companies', { name: 'Open Co' });
    expect(res.body.company).toMatchObject({ status: 'active', role: 'owner' });
    expect((await api.get('/api/batches')).status).toBe(200);
    expect(await api.get('/api/waitlist')).toMatchObject({ status: 200, body: { status: 'active' } });
  });

  it('lets a person create a second company and switch between them', async () => {
    const api = t.api(await signUpAndVerify('two@example.test'));
    const first = (await api.post('/api/companies', { name: 'First' })).body.company;
    const second = (await api.post('/api/companies', { name: 'Second' })).body.company;
    expect((await api.get('/api/me')).body.active.id).toBe(second.id);
    expect((await api.get('/api/companies')).body.companies.map((c: { id: string }) => c.id).sort()).toEqual([first.id, second.id].sort());
    expect((await api.post('/api/session/company', { companyId: first.id })).status).toBe(200);
    expect((await api.get('/api/me')).body.active.id).toBe(first.id);
  });

  it('makes the slug unique with a suffix', async () => {
    const a = t.api(await signUpAndVerify('a@example.test'));
    const b = t.api(await signUpAndVerify('b@example.test'));
    expect((await a.post('/api/companies', { name: 'Same Name' })).body.company.slug).toBe('same-name');
    expect((await b.post('/api/companies', { name: 'Same Name' })).body.company.slug).toBe('same-name-2');
  });

  it('allows at most three companies per person per day', async () => {
    const api = t.api(await signUpAndVerify('busy@example.test'));
    for (const name of ['One', 'Two', 'Three']) expect((await api.post('/api/companies', { name })).status).toBe(201);
    const fourth = await api.post('/api/companies', { name: 'Four' });
    expect(fourth.status).toBe(429);
    expect(Number(fourth.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await t.prisma.company.count({ where: { name: 'Four' } })).toBe(0);
    t.setNow(new Date(Date.now() + 25 * 60 * 60 * 1000));
    try {
      expect((await api.post('/api/companies', { name: 'Four' })).status).toBe(201);
    } finally {
      t.setNow(null);
    }
  });

  it('needs a session, a verified email and a name', async () => {
    expect((await t.api().post('/api/companies', { name: 'Nobody' })).status).toBe(401);
    const user = await t.createUser('editor', { company: null });
    const api = t.api(await t.signIn(user));
    expect((await api.post('/api/companies', { name: '  ' })).status).toBe(400);
    expect((await api.post('/api/companies', { name: 'Ok', website: 'javascript:alert(1)' })).status).toBe(400);
    await t.prisma.user.update({ where: { id: user.id }, data: { emailVerified: false } });
    expect((await api.post('/api/companies', { name: 'Unverified Co' })).status).toBe(403);
    expect(await t.prisma.company.count({ where: { name: 'Unverified Co' } })).toBe(0);
  });
});

describe('GET /api/waitlist', () => {
  it('answers 404 without a company, and for another company the session was pointed at', async () => {
    const user = await t.createUser('editor', { company: null });
    const cookies = await t.signIn(user);
    expect(await t.api(cookies).get('/api/waitlist')).toMatchObject({ status: 404, body: { error: 'Not found' } });
    const other = await t.makeCompany({ status: 'waiting', ownerEmail: 'other-owner@example.test' });
    await t.prisma.session.updateMany({ where: { userId: user.id }, data: { activeCompanyId: other.id } });
    expect(await t.api(cookies).get('/api/waitlist')).toMatchObject({ status: 404, body: { error: 'Not found' } });
  });

  it('shows each status to its own members', async () => {
    for (const status of ['waiting', 'declined', 'disabled'] as const) {
      const company = await t.makeCompany({ status });
      const user = await t.createUser('editor', { company: null });
      await t.addMember(company, user, 'owner');
      expect((await t.api(await t.asMember(user, company)).get('/api/waitlist')).body).toEqual({ status });
    }
  });
});
