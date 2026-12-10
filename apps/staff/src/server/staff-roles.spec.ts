// Staff roles: the first staff account is an admin and every later one a member; only an admin saves or tests the storage, a member
// sees it masked and gets 403; a role is read from the table on every request; the last enabled admin can be neither made a member
// nor disabled, by the scripts or on the Staff page, even when two changes race; a member sees the Staff page and gets 403 on every
// change; an admin cannot disable their own account; every change is audited; migration 0002_staff_roles makes every existing account
// an admin and a new one a member.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import { setStaffDisabled } from '../../scripts/disable-staff.js';
import { setStaffRole } from '../../scripts/set-staff-role.js';
import { encrypt } from './crypto.js';
import { STORAGE_ADMIN_ONLY } from './routes/storage.js';
import { LAST_ADMIN, NOT_YOURSELF, setStaffDisabled as setDisabled, setStaffRole as setRole, STAFF_ADMIN_ONLY } from './services/staff-accounts.js';
import { PLATFORM_STORAGE_ID } from './storage/settings.js';
import { createStaffTestApp } from './testing.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Made-up keys for a bucket that is never reached.
const KEY_ID = `TESTKEYID${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
const SECRET = `test-storage-secret-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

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

const role = async (id: string) => (await s.prisma.staffUser.findUniqueOrThrow({ where: { id }, select: { role: true } })).role;

describe('who is a staff admin', () => {
  it('makes the first staff account an admin and every later one a member', async () => {
    const first = await s.createStaff();
    const second = await s.createStaff();
    expect(await role(first.id)).toBe('admin');
    expect(await role(second.id)).toBe('member');
    expect((await s.api(await s.signIn(second)).get('/api/me')).body.staff.role).toBe('member');
  });

  it('makes a new account an admin when no enabled admin is left', async () => {
    const first = await s.createStaff();
    // disabled by hand (disable-staff refuses the last admin)
    await s.prisma.staffUser.update({ where: { id: first.id }, data: { disabled: true } });
    const next = await s.createStaff();
    expect(await role(next.id)).toBe('admin');
    expect(await role((await s.createStaff()).id)).toBe('member');
  });

  it('reads the role from the table on every request', async () => {
    await s.createStaff();
    const member = await s.createStaff();
    const cookies = await s.signIn(member);
    expect((await s.api(cookies).put('/api/storage', { driver: 'local', publicPrefix: 'media/' })).status).toBe(403);
    await setStaffRole(s.prisma, member.email, 'admin');
    expect((await s.api(cookies).get('/api/me')).body.staff.role).toBe('admin');
    expect((await s.api(cookies).put('/api/storage', { driver: 'local', publicPrefix: 'media/' })).status).toBe(200);
  });
});

describe('the storage settings', () => {
  it('a member sees them masked but cannot save or test them: 403 with a plain message, and nothing changes', async () => {
    const admin = await s.createStaff({ name: 'Admin' });
    await s.prisma.platformStorage.create({
      data: {
        id: PLATFORM_STORAGE_ID, driver: 's3', endpoint: 'https://fsn1.objects.example.test', region: 'fsn1', bucket: 'first-bucket', forcePathStyle: true,
        publicPrefix: 'media/', publicBaseUrl: 'https://cdn.example.test/first-bucket', accessKeyIdEnc: encrypt(KEY_ID, s.config.keyring),
        secretAccessKeyEnc: encrypt(SECRET, s.config.keyring), keyIdLast4: KEY_ID.slice(-4), secretLast4: SECRET.slice(-4), updatedByStaffId: admin.id,
      },
    });
    const member = await s.createStaff();
    const cookies = await s.signIn(member);
    const seen = await s.api(cookies).get('/api/storage');
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ configured: true, driver: 's3', bucket: 'first-bucket', keyIdLast4: KEY_ID.slice(-4), secretLast4: SECRET.slice(-4) });
    expect(JSON.stringify(seen.body)).not.toContain(KEY_ID);
    expect(JSON.stringify(seen.body)).not.toContain(SECRET);

    const save = await s.api(cookies).put('/api/storage', { driver: 'local', publicPrefix: 'other/' });
    expect(save.status).toBe(403);
    expect(save.body.error).toBe(STORAGE_ADMIN_ONLY);
    const test = await s.api(cookies).post('/api/storage/test');
    expect(test.status).toBe(403);
    expect(test.body.error).toBe(STORAGE_ADMIN_ONLY);
    expect(await s.prisma.platformStorage.findUniqueOrThrow({ where: { id: PLATFORM_STORAGE_ID } })).toMatchObject({ driver: 's3', publicPrefix: 'media/', updatedByStaffId: admin.id });
    expect(await s.prisma.staffAuditLog.count({ where: { action: { startsWith: 'platform.storage' } } })).toBe(0);
  });

  it('an admin saves them', async () => {
    const admin = await s.createStaff();
    const res = await s.api(await s.signIn(admin)).put('/api/storage', { driver: 'local', publicPrefix: 'media/' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ configured: true, driver: 'local', publicPrefix: 'media/', updatedBy: { id: admin.id } });
  });
});

describe('set-staff-role and disable-staff', () => {
  it('never takes away the last enabled admin', async () => {
    const admin = await s.createStaff();
    const member = await s.createStaff();
    await expect(setStaffRole(s.prisma, admin.email, 'member')).rejects.toThrow(LAST_ADMIN);
    await expect(setStaffDisabled(s.prisma, admin.email, true)).rejects.toThrow(LAST_ADMIN);
    expect(await role(admin.id)).toBe('admin');
    // a disabled admin does not count: it cannot sign in
    await setStaffRole(s.prisma, member.email, 'admin');
    await setStaffDisabled(s.prisma, member.email, true);
    await expect(setStaffRole(s.prisma, admin.email, 'member')).rejects.toThrow(LAST_ADMIN);
    // with a second enabled admin, either may become a member
    await setStaffDisabled(s.prisma, member.email, false);
    expect(await setStaffRole(s.prisma, admin.email, 'member')).toEqual({ email: admin.email, from: 'admin', to: 'member' });
    expect(await role(admin.id)).toBe('member');
    const audit = await s.prisma.staffAuditLog.findMany({ where: { action: 'staff.role' }, orderBy: { at: 'asc' } });
    expect(audit.map((a) => [a.staffId, a.detail])).toEqual([[member.id, { from: 'member', to: 'admin', by: 'script' }], [admin.id, { from: 'admin', to: 'member', by: 'script' }]]);
  });

  it('refuses a role it does not know and an unknown account', async () => {
    const admin = await s.createStaff();
    await expect(setStaffRole(s.prisma, admin.email, 'owner')).rejects.toThrow(/--role admin or --role member/);
    await expect(setStaffRole(s.prisma, 'nobody@qerr.test', 'admin')).rejects.toThrow(/no staff account/);
  });
});

describe('the Staff page', () => {
  const audits = () => s.prisma.staffAuditLog.findMany({ where: { action: { startsWith: 'staff.' } }, orderBy: { at: 'asc' } });
  const enabledAdmins = () => s.prisma.staffUser.count({ where: { role: 'admin', disabled: false } });

  it('lists every staff account, to a member too, with its name, email, role and whether it is enabled, and nothing else', async () => {
    const admin = await s.createStaff({ name: 'Ada' });
    const member = await s.createStaff({ name: 'Bo' });
    await s.prisma.staffUser.update({ where: { id: member.id }, data: { disabled: true } });
    const other = await s.createStaff({ name: 'Cy' });
    const res = await s.api(await s.signIn(other)).get('/api/staff');
    expect(res.status).toBe(200);
    expect(res.body.map((r: any) => [r.name, r.email, r.role, r.disabled])).toEqual([
      ['Ada', admin.email, 'admin', false], ['Cy', other.email, 'member', false], ['Bo', member.email, 'member', true],
    ]);
    expect(Object.keys(res.body[0]).sort()).toEqual(['createdAt', 'disabled', 'email', 'id', 'name', 'role']);
    expect((await s.api().get('/api/staff')).status).toBe(401);
  });

  it('a member gets 403 on every change, and nothing changes or is audited', async () => {
    const admin = await s.createStaff();
    const member = await s.createStaff();
    const other = await s.createStaff();
    const as = s.api(await s.signIn(member));
    for (const [url, body] of [
      [`/api/staff/${other.id}/role`, { role: 'admin' }], [`/api/staff/${member.id}/role`, { role: 'admin' }], [`/api/staff/${admin.id}/role`, { role: 'member' }],
      [`/api/staff/${admin.id}/disable`, {}], [`/api/staff/${other.id}/disable`, {}], [`/api/staff/${other.id}/enable`, {}],
    ] as const) {
      const res = await as.post(url, body);
      expect(res.status, url).toBe(403);
      expect(res.body.error).toBe(STAFF_ADMIN_ONLY);
    }
    expect(await role(admin.id)).toBe('admin');
    expect(await role(member.id)).toBe('member');
    expect(await role(other.id)).toBe('member');
    expect(await s.prisma.staffUser.count({ where: { disabled: true } })).toBe(0);
    expect(await audits()).toEqual([]);
  });

  it('an admin changes a role, and each change writes an audit row naming the admin and the account', async () => {
    const admin = await s.createStaff();
    const member = await s.createStaff();
    const as = s.api(await s.signIn(admin));
    const up = await as.post(`/api/staff/${member.id}/role`, { role: 'admin' });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ id: member.id, role: 'admin', disabled: false });
    // the same role again changes nothing and writes nothing
    expect((await as.post(`/api/staff/${member.id}/role`, { role: 'admin' })).status).toBe(200);
    expect((await as.post(`/api/staff/${member.id}/role`, { role: 'member' })).body).toMatchObject({ role: 'member' });
    expect((await audits()).map((a) => [a.staffId, a.action, a.companyId, a.detail])).toEqual([
      [admin.id, 'staff.role', null, { from: 'member', to: 'admin', account: member.id, by: 'staff' }],
      [admin.id, 'staff.role', null, { from: 'admin', to: 'member', account: member.id, by: 'staff' }],
    ]);
    expect((await as.post(`/api/staff/${member.id}/role`, { role: 'owner' })).status).toBe(400);
    expect((await as.post('/api/staff/no-such-account/role', { role: 'admin' })).status).toBe(404);
  });

  it('an admin disables an account, which ends its sessions at once, and enables it again; both are audited', async () => {
    const admin = await s.createStaff();
    const member = await s.createStaff();
    const memberCookies = await s.signIn(member);
    const as = s.api(await s.signIn(admin));
    const off = await as.post(`/api/staff/${member.id}/disable`);
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ id: member.id, disabled: true });
    expect(await s.prisma.staffSession.count({ where: { userId: member.id } })).toBe(0);
    expect((await s.api(memberCookies).get('/api/me')).status).toBe(401);
    expect((await as.post(`/api/staff/${member.id}/enable`)).body).toMatchObject({ disabled: false });
    expect((await audits()).map((a) => [a.staffId, a.action, a.detail])).toEqual([
      [admin.id, 'staff.disable', { from: 'enabled', to: 'disabled', account: member.id, by: 'staff' }],
      [admin.id, 'staff.enable', { from: 'disabled', to: 'enabled', account: member.id, by: 'staff' }],
    ]);
  });

  it('an admin cannot disable their own account, even with another admin there', async () => {
    const admin = await s.createStaff();
    const second = await s.createStaff();
    await setStaffRole(s.prisma, second.email, 'admin');
    const as = s.api(await s.signIn(admin));
    const res = await as.post(`/api/staff/${admin.id}/disable`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(NOT_YOURSELF);
    expect((await s.prisma.staffUser.findUniqueOrThrow({ where: { id: admin.id } })).disabled).toBe(false);
    expect((await as.get('/api/me')).status).toBe(200);
    await expect(setDisabled(s.prisma, { id: admin.id }, true, { kind: 'staff', staffId: admin.id })).rejects.toThrow(NOT_YOURSELF);
  });

  it('never makes the last enabled admin a member', async () => {
    const admin = await s.createStaff();
    await s.createStaff();
    const res = await s.api(await s.signIn(admin)).post(`/api/staff/${admin.id}/role`, { role: 'member' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(LAST_ADMIN);
    expect(await role(admin.id)).toBe('admin');
    expect(await audits()).toEqual([]);
  });

  it('keeps one enabled admin when two admins take each other\'s role or account away at the same moment', async () => {
    for (const [first, second] of [['role', 'role'], ['disable', 'disable'], ['role', 'disable']] as const) {
      await web.reset();
      const a = await s.createStaff();
      const b = await s.createStaff();
      await setStaffRole(s.prisma, b.email, 'admin');
      const [asA, asB] = [s.api(await s.signIn(a)), s.api(await s.signIn(b))];
      const send = (as: typeof asA, kind: 'role' | 'disable', id: string) => (kind === 'role' ? as.post(`/api/staff/${id}/role`, { role: 'member' }) : as.post(`/api/staff/${id}/disable`));
      const answers = await Promise.all([send(asA, first, b.id), send(asB, second, a.id)]);
      expect(answers.map((r) => r.status).sort(), `${first} and ${second}`).toEqual([200, expect.any(Number)]);
      expect(answers.filter((r) => r.status === 200)).toHaveLength(1);
      // the loser is refused: no longer an admin (403), or the other is the last admin (409)
      expect([403, 409]).toContain(answers.find((r) => r.status !== 200)!.status);
      expect(await enabledAdmins()).toBe(1);
    }
  });

  it('keeps one enabled admin when two changes from the server race (the scripts\' lock)', async () => {
    for (let round = 0; round < 5; round++) {
      await web.reset();
      const a = await s.createStaff();
      const b = await s.createStaff();
      await setStaffRole(s.prisma, b.email, 'admin');
      const results = await Promise.allSettled(round % 2
        ? [setRole(s.prisma, { id: a.id }, 'member', { kind: 'script' }), setRole(s.prisma, { id: b.id }, 'member', { kind: 'script' })]
        : [setRole(s.prisma, { id: a.id }, 'member', { kind: 'script' }), setDisabled(s.prisma, { id: b.id }, true, { kind: 'script' })]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toBe(LAST_ADMIN);
      expect(await enabledAdmins()).toBe(1);
    }
  });
});

describe('migration 0002_staff_roles', () => {
  it('makes every existing staff account an admin, a new one a member, and allows no other role', async () => {
    const sql = fs.readFileSync(path.resolve(here, '../../../web/prisma/migrations/0002_staff_roles/migration.sql'), 'utf8');
    const db = new pg.Client({ connectionString: testDatabaseUrl() });
    await db.connect();
    try {
      // In a transaction that is rolled back: the table as it was before the migration, one account in it, then the migration.
      await db.query('BEGIN');
      await db.query('ALTER TABLE "staff_users" DROP COLUMN "role"');
      await db.query(`INSERT INTO "staff_users" ("id", "name", "email") VALUES ('before', 'Before', 'before@qerr.test')`);
      await db.query(sql);
      await db.query(`INSERT INTO "staff_users" ("id", "name", "email") VALUES ('after', 'After', 'after@qerr.test')`);
      const rows = await db.query('SELECT "id", "role" FROM "staff_users" ORDER BY "id"');
      expect(rows.rows).toEqual([{ id: 'after', role: 'member' }, { id: 'before', role: 'admin' }]);
      await expect(db.query(`UPDATE "staff_users" SET "role" = 'owner' WHERE "id" = 'after'`)).rejects.toThrow(/staff_users_role_check/);
    } finally {
      await db.query('ROLLBACK').catch(() => undefined);
      await db.end();
    }
  });
});
