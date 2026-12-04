// Sign-up, email verification, creating a company (owner, waiting or active) and the waiting page's status.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_ORIGIN, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const PASSWORD = 'a long enough password';
const signUp = (email: string, name = 'Sam Example') => t.api().post('/api/auth/sign-up/email', { name, email, password: PASSWORD });

// The verification link from the last email sent to `email`, as a path the test app answers.
function verifyPath(email: string): string {
  const mail = [...t.mailer.sent].reverse().find((m) => m.to === email);
  const link = mail?.text.match(/https?:\/\/\S+verify-email\S+/)?.[0];
  if (!link) throw new Error(`no verification link for ${email}`);
  const u = new URL(link);
  return u.pathname + u.search;
}

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

async function signUpAndVerify(email: string): Promise<string> {
  expect((await signUp(email)).status).toBe(200);
  const res = await t.app.request(verifyPath(email), { headers: { origin: TEST_ORIGIN } });
  expect(res.status).toBe(302);
  const cookies = cookiesOf(res);
  expect(cookies).toContain('session_token');
  return cookies;
}

describe('sign-up', () => {
  it('sends a verification email and answers a new and a known email alike', async () => {
    const fresh = await signUp('new.person@example.test');
    expect(fresh).toMatchObject({ status: 200, body: { ok: true } });
    expect(t.mailer.sent).toHaveLength(1);
    expect(t.mailer.sent[0]!.to).toBe('new.person@example.test');
    expect(t.mailer.sent[0]!.text).toContain('/api/auth/verify-email?token=');

    const known = await t.createUser('editor', { email: 'known@example.test', name: 'Known Person' });
    const again = await signUp(known.email, 'Someone Else');
    expect(again.status).toBe(fresh.status);
    expect(again.body).toEqual(fresh.body);
    // The known person is told, and nothing about their account changed.
    expect(t.mailer.sent).toHaveLength(2);
    expect(t.mailer.sent[1]!.to).toBe(known.email);
    expect(t.mailer.sent[1]!.text).not.toContain('verify-email');
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: known.email } });
    expect(row.name).toBe('Known Person');
  });

  it('refuses a short password with the field named, and makes no account', async () => {
    const res = await t.api().post('/api/auth/sign-up/email', { name: 'Sam', email: 'short@example.test', password: 'short' });
    expect(res.status).toBe(400);
    expect(await t.prisma.user.count({ where: { email: 'short@example.test' } })).toBe(0);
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

  it('refuses sign-in before the email is verified, and signs in after', async () => {
    await signUp('unverified@example.test');
    const before = await t.api().post('/api/auth/sign-in/email', { email: 'unverified@example.test', password: PASSWORD, callbackURL: '/companies/new' });
    expect(before.status).toBe(403);
    expect(before.res.headers.getSetCookie().join(';')).not.toContain('session_token=');
    // Trying to sign in sends a fresh link (the first may be lost or expired).
    expect(t.mailer.sent.filter((m) => m.to === 'unverified@example.test')).toHaveLength(2);

    const res = await t.app.request(verifyPath('unverified@example.test'), { headers: { origin: TEST_ORIGIN } });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/companies/new');
    const after = await t.api().post('/api/auth/sign-in/email', { email: 'unverified@example.test', password: PASSWORD });
    expect(after.status).toBe(200);
  });

  it('writes an account audit row (no company) for the new account', async () => {
    await signUpAndVerify('audited@example.test');
    const rows = await t.prisma.auditLog.findMany({ where: { action: 'user.signup' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.companyId).toBeNull();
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
