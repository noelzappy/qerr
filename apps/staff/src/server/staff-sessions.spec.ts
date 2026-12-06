// A disabled staff account cannot go on using a session it already has: not the staff routes, and not the Better Auth endpoint
// the staff app still mounts (sign-out). Disabling ends every session of the account. The rest of Better Auth's endpoints
// (change-password, get-session, list-sessions, update-user, ...) are not mounted at all: 404 for everyone.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import { setStaffDisabled } from '../../scripts/disable-staff.js';
import { createStaffTestApp, STAFF_TEST_ORIGIN } from './testing.js';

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

const NEW_PASSWORD = 'another long staff password';
// The session behind the cookies as Better Auth itself reads it, in-process (no HTTP route hands it out).
const sessionOf = (cookies: string) => s.deps.auth.api.getSession({ headers: new Headers({ cookie: cookies }) });
// POST to the staff app with the staff origin, so only the session decides the answer.
const post = (cookies: string, path: string, body: unknown = {}) =>
  s.app.request(path, { method: 'POST', headers: { cookie: cookies, origin: STAFF_TEST_ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('Better Auth endpoints the staff app does not use', () => {
  it('answer 404 even with a working session, and change nothing', async () => {
    const staff = await s.createStaff({ name: 'Kept Name' });
    const cookies = await s.signIn(staff);
    const account = await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } });
    for (const path of ['/api/auth/list-sessions', '/api/auth/get-session', '/api/auth/list-accounts']) {
      const res = await s.api(cookies).get(path);
      expect(res.status, path).toBe(404);
      expect(JSON.stringify(res.body), path).not.toMatch(/token/i);
    }
    expect((await s.api(cookies).post('/api/auth/update-user', { name: 'x'.repeat(5000) })).status).toBe(404);
    expect((await s.api(cookies).post('/api/auth/change-password', { currentPassword: staff.password, newPassword: NEW_PASSWORD })).status).toBe(404);
    for (const path of ['/api/auth/revoke-sessions', '/api/auth/update-session', '/api/auth/change-email', '/api/auth/delete-user', '/api/auth/request-password-reset']) {
      expect((await s.api(cookies).post(path, {})).status, path).toBe(404);
    }
    expect((await s.prisma.staffUser.findUniqueOrThrow({ where: { id: staff.id } })).name).toBe('Kept Name');
    expect(await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } })).toEqual(account);
    expect((await s.signInRaw({ email: staff.email, password: NEW_PASSWORD })).status).toBeGreaterThanOrEqual(400);
    // the session still works, and sign-out, which the staff front end uses, still reaches Better Auth
    expect((await s.api(cookies).get('/api/me')).status).toBe(200);
    expect((await post(cookies, '/api/auth/sign-out')).status).toBe(200);
    expect((await s.api(cookies).get('/api/me')).status).toBe(401);
  });
});

describe('a staff account disabled while signed in', () => {
  it('a working session is served (the control case)', async () => {
    const staff = await s.createStaff();
    const cookies = await s.signIn(staff);
    expect((await sessionOf(cookies))?.user.id).toBe(staff.id);
    expect((await s.api(cookies).get('/api/me')).status).toBe(200);
    expect((await s.api(cookies).get('/api/companies')).status).toBe(200);
  });

  it('is refused by Better Auth’s own endpoint and by the staff routes, and every session of the account is ended', async () => {
    const staff = await s.createStaff();
    const other = await s.createStaff();
    const cookies = await s.signIn(staff);
    const second = await s.signIn(staff); // a second session, elsewhere
    const otherCookies = await s.signIn(other);
    const account = await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } });
    // disabled directly in the table, as any way of disabling might
    await s.prisma.staffUser.update({ where: { id: staff.id }, data: { disabled: true } });

    // Better Auth's sign-out, reached with the old session, is refused before Better Auth runs, and that ends every session
    const out = await post(cookies, '/api/auth/sign-out');
    expect(out.status).toBe(401);
    expect(await s.prisma.staffSession.count({ where: { userId: staff.id } })).toBe(0);
    // the account itself is unchanged
    expect(await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } })).toEqual(account);

    // the sessions are gone: Better Auth finds none for either cookie, and every staff route answers 401
    expect(await sessionOf(cookies)).toBeNull();
    expect(await sessionOf(second)).toBeNull();
    for (const path of ['/api/me', '/api/companies', '/api/platform/waitlist']) {
      expect((await s.api(cookies).get(path)).status, path).toBe(401);
      expect((await s.api(second).get(path)).status, path).toBe(401);
    }
    expect((await s.signInRaw(staff)).status).toBeGreaterThanOrEqual(400);
    // another staff member is untouched
    expect((await s.api(otherCookies).get('/api/me')).status).toBe(200);
    expect((await sessionOf(otherCookies))?.user.id).toBe(other.id);
  });

  it('is refused on a staff route with the old session first, which ends every session too', async () => {
    const staff = await s.createStaff();
    const cookies = await s.signIn(staff);
    const second = await s.signIn(staff);
    await s.prisma.staffUser.update({ where: { id: staff.id }, data: { disabled: true } });
    expect((await s.api(cookies).get('/api/me')).status).toBe(401);
    expect(await s.prisma.staffSession.count({ where: { userId: staff.id } })).toBe(0);
    expect(await sessionOf(second)).toBeNull();
  });

  it('disable-staff ends every session at once and re-enabling lets the person sign in again', async () => {
    // the first account is the admin, which is not the one disabled here
    await s.createStaff({ name: 'First admin' });
    const staff = await s.createStaff({ email: 'Ops2@Qerr.Test' });
    const cookies = await s.signIn(staff);
    await s.signIn(staff);
    expect(await s.prisma.staffSession.count({ where: { userId: staff.id } })).toBe(2);

    const done = await setStaffDisabled(s.prisma, 'ops2@qerr.test', true);
    expect(done).toEqual({ email: 'ops2@qerr.test', sessionsEnded: 2 });
    expect(await s.prisma.staffSession.count({ where: { userId: staff.id } })).toBe(0);
    expect((await s.api(cookies).get('/api/me')).status).toBe(401);
    expect((await s.signInRaw(staff)).status).toBeGreaterThanOrEqual(400);

    await setStaffDisabled(s.prisma, 'ops2@qerr.test', false);
    expect((await s.signInRaw(staff)).status).toBe(200);
    await expect(setStaffDisabled(s.prisma, 'nobody@qerr.test', true)).rejects.toThrow(/no staff account/);
  });
});
