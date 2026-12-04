// A disabled staff account cannot go on using a session it already has: not the staff routes, and not Better Auth's own
// endpoints (change-password, list-sessions, get-session). Disabling ends every session of the account.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import { setStaffDisabled } from '../../scripts/disable-staff.js';
import { createStaffTestApp } from './testing.js';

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

describe('a staff account disabled while signed in', () => {
  it('a working session can change its password (the control case)', async () => {
    const staff = await s.createStaff();
    const cookies = await s.signIn(staff);
    const res = await s.api(cookies).post('/api/auth/change-password', { currentPassword: staff.password, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);
  });

  it('is refused by Better Auth’s own endpoints, and every session of the account is ended', async () => {
    const staff = await s.createStaff();
    const other = await s.createStaff();
    const cookies = await s.signIn(staff);
    await s.signIn(staff); // a second session, elsewhere
    const otherCookies = await s.signIn(other);
    // disabled directly in the table, as any way of disabling might
    await s.prisma.staffUser.update({ where: { id: staff.id }, data: { disabled: true } });

    const change = await s.api(cookies).post('/api/auth/change-password', { currentPassword: staff.password, newPassword: NEW_PASSWORD });
    expect(change.status).toBe(401);
    expect(await s.prisma.staffSession.count({ where: { userId: staff.id } })).toBe(0);
    // the password did not change
    const account = await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } });
    expect((await s.signInRaw({ email: staff.email, password: NEW_PASSWORD })).status).toBeGreaterThanOrEqual(400);
    expect(await s.prisma.staffAccount.findFirstOrThrow({ where: { userId: staff.id } })).toEqual(account);

    // the sessions are gone: get-session answers "no session", as for anyone signed out
    expect((await s.api(cookies).get('/api/auth/get-session')).body).toBeNull();
    for (const path of ['/api/auth/list-sessions', '/api/me', '/api/companies']) {
      expect((await s.api(cookies).get(path)).status, path).toBe(401);
    }
    // another staff member is untouched
    expect((await s.api(otherCookies).get('/api/me')).status).toBe(200);
  });

  it('disable-staff ends every session at once and re-enabling lets the person sign in again', async () => {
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
