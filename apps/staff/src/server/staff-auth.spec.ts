// Staff and company accounts, sessions, cookies and origins never cross (plan Review Focus 6).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, testDatabaseUrl, TEST_ORIGIN, type TestApp } from '../../../web/src/server/testing.js';
import { MIN_STAFF_PASSWORD_LENGTH } from '../../scripts/create-staff.js';
import { loadConfig } from './config.js';
import { createStaffTestApp, staffTestConfig, STAFF_TEST_ORIGIN } from './testing.js';

let web: TestApp;
let s: Awaited<ReturnType<typeof createStaffTestApp>>;

beforeAll(async () => {
  web = await createTestApp();
  s = await createStaffTestApp({ databaseUrl: testDatabaseUrl() });
});
beforeEach(async () => {
  await web.reset();
  s.reset();
});
afterAll(async () => {
  await s?.close();
  await web?.close();
});

// The session token inside a cookie header, whatever the cookie is called.
const tokenOf = (cookies: string, suffix: string) => cookies.split('; ').find((c) => c.split('=')[0]!.endsWith(suffix))!.split('=').slice(1).join('=');

describe('staff sign-in', () => {
  it('signs in a staff user made by the create-staff function, with the staff cookie and a staff session row', async () => {
    const staff = await s.createStaff({ email: 'Ops@Qerr.Test', name: 'Ops' });
    const res = await s.signInRaw({ email: 'ops@qerr.test', password: staff.password });
    expect(res.status).toBe(200);
    const cookies = await s.signIn({ email: 'ops@qerr.test', password: staff.password });
    expect(cookies).toMatch(/^qerr-staff\.session_token=/);
    const me = await s.api(cookies).get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ staff: { id: staff.id, email: 'ops@qerr.test', name: 'Ops', role: 'admin' } });
    expect(await s.prisma.staffSession.count({ where: { userId: staff.id } })).toBe(2);
    // nothing landed in the company app's tables
    expect(await s.prisma.user.count()).toBe(0);
    expect(await s.prisma.session.count()).toBe(0);
  });

  it('refuses a wrong password', async () => {
    const staff = await s.createStaff();
    const res = await s.signInRaw({ email: staff.email, password: `${staff.password}x` });
    expect(res.status).toBe(401);
  });

  it('refuses a disabled staff user', async () => {
    const staff = await s.createStaff();
    await s.prisma.staffUser.update({ where: { id: staff.id }, data: { disabled: true } });
    const res = await s.signInRaw(staff);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await s.prisma.staffSession.count()).toBe(0);
  });

  it('answers 401 without a session', async () => {
    const res = await s.api().get('/api/me');
    expect(res.status).toBe(401);
  });

  it('does not sign in a company user with their email and password', async () => {
    const user = await web.createUser('owner');
    // the account works in the company app
    await web.signIn(user);
    const res = await s.signInRaw({ email: user.email, password: user.password });
    expect(res.status).toBe(401);
    expect(await s.prisma.staffSession.count()).toBe(0);
  });

  it('does not sign a staff user in to the company app', async () => {
    const staff = await s.createStaff();
    const res = await web.app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ email: staff.email, password: staff.password }),
    });
    expect(res.status).toBe(401);
    expect(await s.prisma.session.count()).toBe(0);
  });

  it('refuses sign-up', async () => {
    const res = await s.api().post('/api/auth/sign-up/email', { email: 'new@qerr.test', name: 'New', password: 'a long enough password' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await s.prisma.staffUser.count()).toBe(0);
  });
});

describe('sessions never cross', () => {
  it('answers 401 to a company session cookie, under its own name or renamed to the staff cookie', async () => {
    const user = await web.createUser('owner');
    const cookies = await web.signIn(user);
    expect(cookies).toMatch(/better-auth\.session_token=/);
    expect((await s.api(cookies).get('/api/me')).status).toBe(401);
    const renamed = `qerr-staff.session_token=${tokenOf(cookies, 'session_token')}`;
    expect((await s.api(renamed).get('/api/me')).status).toBe(401);
  });

  it('answers 401 in the company app to a staff session cookie, under its own name or renamed to the company cookie', async () => {
    const staff = await s.createStaff();
    const cookies = await s.signIn(staff);
    expect((await web.api(cookies).get('/api/me')).status).toBe(401);
    const renamed = `better-auth.session_token=${tokenOf(cookies, 'session_token')}`;
    expect((await web.api(renamed).get('/api/me')).status).toBe(401);
    expect((await web.api(renamed).get('/api/companies')).status).toBe(401);
  });

  it('a company cookie that comes back from the company app still works there (the crossing test is not vacuous)', async () => {
    const user = await web.createUser('owner');
    const cookies = await web.signIn(user);
    expect((await web.api(cookies).get('/api/me')).status).toBe(200);
  });
});

describe('origin check', () => {
  it('refuses a sign-in from the company app origin', async () => {
    const staff = await s.createStaff();
    const res = await s.signInRaw(staff, TEST_ORIGIN);
    expect(res.status).toBe(403);
    expect(await s.prisma.staffSession.count()).toBe(0);
  });

  it('refuses a state-changing request without an origin, and one from the company origin even with a staff session', async () => {
    const staff = await s.createStaff();
    const cookies = await s.signIn(staff);
    const noOrigin = await s.app.request('/api/auth/sign-out', { method: 'POST', headers: { cookie: cookies } });
    expect(noOrigin.status).toBe(403);
    const company = await s.api(cookies, { origin: TEST_ORIGIN }).post('/api/auth/sign-out');
    expect(company.status).toBe(403);
    // still signed in
    expect((await s.api(cookies).get('/api/me')).status).toBe(200);
  });

  it('sets the security headers', async () => {
    const res = await s.api().get('/healthz');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('rate limits', () => {
  it('throttles repeated failed sign-ins for one email and address', async () => {
    const r = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), config: { RATE_LIMIT: 'on' } });
    try {
      const staff = await s.createStaff();
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) statuses.push((await r.signInRaw({ email: staff.email, password: 'wrong password here' })).status);
      expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
      expect(statuses[5]).toBe(429);
    } finally {
      await r.close();
    }
  });
});

describe('configuration', () => {
  const url = 'postgresql://x:y@127.0.0.1:5432/z';

  it('refuses to start when the staff secret equals the company secret, without printing it', () => {
    const secret = 'the-same-secret-for-both-apps-0123456789abcdef';
    let message = '';
    try {
      loadConfig({ DATABASE_URL: url, STAFF_URL: STAFF_TEST_ORIGIN, STAFF_AUTH_SECRET: secret, BETTER_AUTH_SECRET: secret, APP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/STAFF_AUTH_SECRET must differ from BETTER_AUTH_SECRET/);
    expect(message).not.toContain(secret);
  });

  it('refuses to start without the company secret to compare with, and with a short staff secret', () => {
    expect(() => loadConfig({ DATABASE_URL: url, STAFF_URL: STAFF_TEST_ORIGIN, STAFF_AUTH_SECRET: 'x'.repeat(40) })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => loadConfig({ DATABASE_URL: url, STAFF_URL: STAFF_TEST_ORIGIN, STAFF_AUTH_SECRET: 'short', BETTER_AUTH_SECRET: 'y'.repeat(40) })).toThrow(/STAFF_AUTH_SECRET/);
  });

  it('names the app from QERR_APP_NAME and ignores the APP_NAME a host sets', () => {
    expect(staffTestConfig(url, { APP_NAME: 'qerr-cc-abcdef' }).appName).toBe('Qerr');
    expect(staffTestConfig(url, { QERR_APP_NAME: 'Studio hub' }).appName).toBe('Studio hub');
  });

  it('refuses to start on the company app origin', () => {
    expect(() => staffTestConfig(url, { STAFF_URL: 'http://localhost:3000/staff', APP_URL: 'http://localhost:3000' })).toThrow(/STAFF_URL must be another origin than APP_URL/);
  });

  it('trusts only the staff origin', () => {
    expect(staffTestConfig(url).trustedOrigins).toEqual([STAFF_TEST_ORIGIN]);
  });
});

describe('create-staff', () => {
  it(`refuses a password shorter than ${MIN_STAFF_PASSWORD_LENGTH} characters and an email that already has a staff account`, async () => {
    await expect(s.createStaff({ password: 'x'.repeat(MIN_STAFF_PASSWORD_LENGTH - 1) })).rejects.toThrow(/at least 12 characters/);
    expect(await s.prisma.staffUser.count()).toBe(0);
    const staff = await s.createStaff();
    await expect(s.createStaff({ email: staff.email.toUpperCase() })).rejects.toThrow(/already has a staff account/);
  });

  it('stores only a hash of the password', async () => {
    const staff = await s.createStaff();
    const account = await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } });
    expect(account.providerId).toBe('credential');
    expect(account.password).toBeTruthy();
    expect(account.password).not.toContain(staff.password);
  });
});
