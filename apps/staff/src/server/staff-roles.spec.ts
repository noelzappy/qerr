// Staff roles: the first staff account is an admin and every later one a member; only an admin saves or tests the storage, a member
// sees it masked and gets 403; a role is read from the table on every request; the last enabled admin can be neither made a member
// nor disabled; migration 0002_staff_roles makes every existing account an admin and a new one a member.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import { setStaffDisabled } from '../../scripts/disable-staff.js';
import { LAST_ADMIN, setStaffRole } from '../../scripts/set-staff-role.js';
import { encrypt } from './crypto.js';
import { STORAGE_ADMIN_ONLY } from './routes/storage.js';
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
