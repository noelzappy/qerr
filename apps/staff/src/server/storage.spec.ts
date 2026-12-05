// The staff app builds its storage from the same variables as the company app's, and keeps the S3 secret out of logs.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestApp, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import { logSecretsOf } from './config.js';
import { describeError } from './log.js';
import { createStorage } from './storage/index.js';
import { createStaffTestApp, staffTestConfig } from './testing.js';

const SECRET = 'test-s3-secret-AAAAAAAAAAAAAAAA';
const S3 = {
  STORAGE_DRIVER: 's3', S3_ENDPOINT: 'https://objects.example.test', S3_REGION: 'fsn1', S3_BUCKET: 'bucket',
  S3_ACCESS_KEY_ID: 'AKIATESTTESTTEST', S3_SECRET_ACCESS_KEY: SECRET, S3_PUBLIC_BASE_URL: 'https://cdn.example.test/bucket', S3_PREFIX: 'public/',
};

describe('the staff storage', () => {

  it('reads the storage variables like the company app: local by default, the S3_* values apart', () => {
    const local = staffTestConfig('postgres://x', {});
    expect(local.storageDriver).toBe('local');
    expect(local.localStorageDir).toBe('.data/storage');
    expect(local.s3Env).toEqual({});
    const s3 = staffTestConfig('postgres://x', S3);
    expect(s3.storageDriver).toBe('s3');
    expect(s3.s3Env.S3_BUCKET).toBe('bucket');
  });

  it('refuses an unknown driver', () => {
    expect(() => staffTestConfig('postgres://x', { STORAGE_DRIVER: 'ftp' })).toThrow(/STORAGE_DRIVER/);
  });

  it('builds an S3 storage whose public URLs sit under the public prefix, and refuses an empty prefix', async () => {
    const storage = await createStorage(staffTestConfig('postgres://x', S3));
    expect(storage.kind).toBe('s3');
    expect(storage.publicConfig.prefix).toBe('public/');
    expect(storage.publicUrl('public/co/x.png')).toContain('/public/co/x.png');
    await expect(createStorage(staffTestConfig('postgres://x', { ...S3, S3_PREFIX: '/' }))).rejects.toThrow(/S3_PREFIX/);
  });

  it('builds a local storage in a directory', async () => {
    const storage = await createStorage(staffTestConfig('postgres://x', { LOCAL_STORAGE_DIR: '.data/staff-spec-never-written' }));
    expect(storage.kind).toBe('local');
  });

  it('lists the S3 secret among the values the log must hide, and describeError hides it', () => {
    const config = staffTestConfig('postgres://x', S3);
    const secrets = logSecretsOf(config);
    expect(secrets).toContain(SECRET);
    const shown = describeError(new Error(`request failed for key ${SECRET}`), secrets);
    expect(JSON.stringify(shown)).not.toContain(SECRET);
    expect(shown.message).toContain('[hidden]');
  });
});

describe('the staff test helpers', () => {
  let web: TestApp;
  let s: Awaited<ReturnType<typeof createStaffTestApp>>;
  beforeAll(async () => {
    web = await createTestApp();
    s = await createStaffTestApp({ databaseUrl: testDatabaseUrl() });
  });
  afterAll(async () => { await s?.close(); await web?.close(); });

  it('give the app an in-memory storage that reset empties', async () => {
    expect(s.deps.storage).toBe(s.storage);
    expect(s.storage.kind).toBe('memory');
    await s.storage.putObject('packs/p/1/previews/a.png', Buffer.from('x'), 'image/png');
    expect((await s.storage.headObject('packs/p/1/previews/a.png')).exists).toBe(true);
    s.reset();
    expect((await s.storage.headObject('packs/p/1/previews/a.png')).exists).toBe(false);
  });

  it('masks the S3 secret and key id in the request.failed log line', async () => {
    const own = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), config: S3 });
    try {
      const cookies = await own.signIn(await own.createStaff());
      vi.spyOn(own.prisma.company, 'findMany').mockRejectedValueOnce(new Error(`bucket refused ${SECRET} for ${S3.S3_ACCESS_KEY_ID}`));
      const written: string[] = [];
      const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => { written.push(String(chunk)); return true; }) as typeof process.stderr.write);
      const res = await own.api(cookies).get('/api/companies');
      spy.mockRestore();
      expect(res.status).toBe(500);
      const line = written.find((l) => l.includes('request.failed'));
      expect(line).toBeDefined();
      expect(line).not.toContain(SECRET);
      expect(line).not.toContain(S3.S3_ACCESS_KEY_ID);
      expect(line).toContain('[hidden]');
    } finally {
      vi.restoreAllMocks();
      await own.close();
    }
  });
});
