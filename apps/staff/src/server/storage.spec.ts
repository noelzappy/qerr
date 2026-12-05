// Storage is configured once, here: a staff member saves it in the Storage page, it is stored encrypted in the one PlatformStorage
// row, and both apps build their driver from that row. No storage environment variable is read.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decrypt as webDecrypt, encrypt as webEncrypt } from '../../../web/src/server/crypto.js';
import { createPlatformStorage as webPlatformStorage } from '../../../web/src/server/storage/index.js';
import { createTestApp, testConfig, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import { logSecretsOf } from './config.js';
import { decrypt, encrypt } from './crypto.js';
import { describeError } from './log.js';
import { pageNames, storageProblems, type StorageInput } from './routes/storage.js';
import { createPlatformStorage } from './storage/index.js';
import { PLATFORM_STORAGE_ID } from './storage/settings.js';
import { createStaffTestApp, staffTestConfig } from './testing.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Made-up keys for buckets that are never reached: every request goes to the fake bucket below.
const KEY_ID = `TESTKEYID${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
const SECRET = `test-storage-secret-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
const S3: StorageInput = {
  driver: 's3', endpoint: 'https://fsn1.objects.example.test', region: 'fsn1', bucket: 'first-bucket', forcePathStyle: true,
  publicPrefix: 'media/', publicBaseUrl: 'https://cdn.example.test/first-bucket', accessKeyId: KEY_ID, secretAccessKey: SECRET,
};

// A bucket in memory behind a fake fetch: PUT, GET, HEAD and DELETE, every call recorded.
function fakeBucket() {
  const objects = new Map<string, Buffer>();
  const calls: Array<{ method: string; url: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    calls.push({ method, url });
    if (method === 'PUT') { objects.set(url, Buffer.from(init!.body as Uint8Array)); return new Response('', { status: 200 }); }
    const body = objects.get(url);
    if (method === 'DELETE') { objects.delete(url); return new Response(null, { status: 204 }); }
    if (!body) return new Response(null, { status: 404 });
    return new Response(method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length) } });
  }) as typeof fetch;
  return { objects, calls, fetchImpl };
}

describe('the staff config', () => {
  it('needs the company app\'s APP_ENCRYPTION_KEY and reads no storage variable', () => {
    expect(() => staffTestConfig('postgres://x', { APP_ENCRYPTION_KEY: undefined })).toThrow(/APP_ENCRYPTION_KEY/);
    const config = staffTestConfig('postgres://x', { STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_SECRET_ACCESS_KEY: SECRET });
    expect(JSON.stringify(Object.keys(config))).not.toMatch(/storage|s3/i);
    expect(JSON.stringify(config)).not.toContain(SECRET);
    expect(config.keyring.keys.size).toBe(1);
  });
});

describe('the stored-secret cipher, shared with the company app', () => {
  const staffKeys = staffTestConfig('postgres://x').keyring;
  const webKeys = testConfig().keyring;
  it('reads the shared test vector (the company app\'s spec reads the same one)', () => {
    expect(decrypt('v1.HWO+uiIrLXhgLyKi.pUbHyksFMS/d9UOpIkHDhy8NnFRUdP71ws+Z5JDjl11Is9fYD0oYuwYeOlw=', staffKeys)).toBe('shared-test-vector-not-a-key');
  });
  it('decrypts what the company app encrypted, and the company app decrypts what it encrypted', () => {
    expect(decrypt(webEncrypt('from the company app', webKeys), staffKeys)).toBe('from the company app');
    expect(webDecrypt(encrypt('from the staff app', staffKeys), webKeys)).toBe('from the staff app');
  });
});

// crypto.ts and storage/settings.ts are copies of the company app's (the staff app imports nothing from apps/web). The shared vector
// catches a format break; this catches any other drift.
describe('the copies of the company app\'s files', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(here, rel), 'utf8');
  it('crypto.ts is the company app\'s below its two-line header', () => {
    expect(read('crypto.ts').split('\n').slice(2).join('\n')).toBe(read('../../../web/src/server/crypto.ts'));
  });
  it('createSettingsStorage is the company app\'s, line for line', () => {
    const body = (s: string) => s.slice(s.indexOf('export function createSettingsStorage'), s.indexOf('\n}\n', s.indexOf('export function createSettingsStorage')));
    const staff = body(read('storage/settings.ts'));
    expect(staff.length).toBeGreaterThan(1000);
    expect(staff).toBe(body(read('../../../web/src/server/storage/settings.ts')));
  });
});

describe('save validation', () => {
  const check = (over: Partial<StorageInput>, o: { isProduction?: boolean; hasKeys?: boolean } = {}) =>
    storageProblems({ ...S3, ...over }, { isProduction: o.isProduction ?? false, hasKeys: o.hasKeys ?? false }).problems.map((p) => p.field);

  it('takes good S3 settings and a local directory outside production', () => {
    expect(check({})).toEqual([]);
    expect(check({ driver: 'local', publicPrefix: 'public/' })).toEqual([]);
    expect(storageProblems({ ...S3, publicPrefix: '/media/' }, { isProduction: true, hasKeys: false }).fields.publicPrefix).toBe('media/');
  });
  it('refuses a public prefix that is empty, lacks its slash, or starts with packs/, _probe/ or an id', () => {
    // packs/ is where the template library keeps its shared files (it was a start-up check on S3_PREFIX before storage moved here).
    for (const publicPrefix of ['', '/', '///', '  ', '/ ', 'media', 'packs', 'packs/', '/packs/media/', 'packs/public/', '_probe/', '0b4f5f3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b/', 'a/../b/', 'a b/']) {
      expect(check({ publicPrefix }), JSON.stringify(publicPrefix)).toEqual(['publicPrefix']);
    }
    for (const publicPrefix of ['public/', 'media/', 'packshots/', 'xpfh/app/public/']) expect(check({ publicPrefix }), publicPrefix).toEqual([]);
  });
  it('refuses a local directory in production', () => {
    expect(check({ driver: 'local', publicPrefix: 'public/' }, { isProduction: true })).toEqual(['driver']);
  });
  it('refuses a bad endpoint, bucket, region or public base URL', () => {
    expect(check({ endpoint: 'http://objects.example.test' })).toEqual(['endpoint']);
    expect(check({ endpoint: 'https://objects.example.test/bucket' })).toEqual(['endpoint']);
    expect(check({ endpoint: 'not a url' })).toContain('endpoint');
    expect(check({ bucket: 'Has_Caps' })).toEqual(['bucket']);
    expect(check({ region: '' })).toEqual(['region']);
    expect(check({ region: '', endpoint: 'https://fsn1.your-objectstorage.com' })).toEqual([]);
    expect(check({ publicBaseUrl: 'ftp://cdn.example.test' })).toEqual(['publicBaseUrl']);
  });
  it('names the engine\'s refusals by the page\'s labels, not by variable names', () => {
    expect(pageNames('The storage settings are not usable:\n  - S3_ENDPOINT must use https\n  - S3_REGION is not set')).toBe('- Endpoint must use https\n  - Region is not set');
  });
  it('needs both keys on the first S3 save, and neither once they are saved', () => {
    expect(check({ accessKeyId: undefined, secretAccessKey: undefined })).toEqual(['accessKeyId', 'secretAccessKey']);
    expect(check({ accessKeyId: undefined, secretAccessKey: undefined }, { hasKeys: true })).toEqual([]);
    expect(check({ secretAccessKey: 'has space in it' }, { hasKeys: true })).toEqual(['secretAccessKey']);
  });
});

describe('the Storage page\'s routes', () => {
  let web: TestApp;
  let s: Awaited<ReturnType<typeof createStaffTestApp>>;
  let bucket: ReturnType<typeof fakeBucket>;
  let cookies: string;
  let staffId: string;
  beforeAll(async () => {
    web = await createTestApp();
    bucket = fakeBucket();
    s = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), storage: (prisma, config) => createPlatformStorage({ prisma, config, fetchImpl: (...a) => bucket.fetchImpl(...a) }) });
  });
  beforeEach(async () => {
    await web.reset();
    s.reset();
    bucket = fakeBucket();
    const staff = await s.createStaff({ name: 'Ops' });
    staffId = staff.id;
    cookies = await s.signIn(staff);
  });
  afterAll(async () => { await s?.close(); await web?.close(); });
  const api = () => s.api(cookies);

  it('saves S3 settings encrypted, and GET and PUT never return the key id or the secret', async () => {
    expect((await api().get('/api/storage')).body).toMatchObject({ configured: false, driver: null, keyIdLast4: null });
    const saved = await api().put('/api/storage', S3);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ configured: true, driver: 's3', bucket: 'first-bucket', publicPrefix: 'media/', keyIdLast4: KEY_ID.slice(-4), secretLast4: SECRET.slice(-4), updatedBy: { id: staffId, name: 'Ops' } });
    const got = await api().get('/api/storage');
    for (const res of [saved, got]) {
      expect(JSON.stringify(res.body)).not.toContain(SECRET);
      expect(JSON.stringify(res.body)).not.toContain(KEY_ID);
    }
    const row = await s.prisma.platformStorage.findUniqueOrThrow({ where: { id: PLATFORM_STORAGE_ID } });
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(JSON.stringify(row)).not.toContain(KEY_ID);
    expect(decrypt(row.secretAccessKeyEnc!, s.config.keyring)).toBe(SECRET);
    expect(row.updatedByStaffId).toBe(staffId);
    const audit = await s.prisma.staffAuditLog.findFirstOrThrow({ where: { action: 'platform.storage.save' } });
    expect(audit.staffId).toBe(staffId);
    expect(JSON.stringify(audit.detail)).not.toMatch(new RegExp(`${SECRET}|${KEY_ID}|first-bucket|fsn1\\.objects`));
  });

  it('keeps the saved secret when a save leaves it out', async () => {
    await api().put('/api/storage', S3);
    const before = await s.prisma.platformStorage.findUniqueOrThrow({ where: { id: PLATFORM_STORAGE_ID } });
    const res = await api().put('/api/storage', { ...S3, bucket: 'second-bucket', accessKeyId: undefined, secretAccessKey: undefined });
    expect(res.status).toBe(200);
    const after = await s.prisma.platformStorage.findUniqueOrThrow({ where: { id: PLATFORM_STORAGE_ID } });
    expect(after.bucket).toBe('second-bucket');
    expect(after.secretAccessKeyEnc).toBe(before.secretAccessKeyEnc);
    expect(after.accessKeyIdEnc).toBe(before.accessKeyIdEnc);
    expect(res.body.secretLast4).toBe(SECRET.slice(-4));
  });

  it('refuses invalid settings with the fields at fault and saves nothing', async () => {
    const res = await api().put('/api/storage', { ...S3, publicPrefix: 'packs/' });
    expect(res.status).toBe(400);
    expect(res.body.problems.map((p: { field: string }) => p.field)).toEqual(['publicPrefix']);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(await s.prisma.platformStorage.count()).toBe(0);
    expect((await api().put('/api/storage', { ...S3, extra: 1 })).status).toBe(400);
  });

  it('a save is used at once by this app (the connection test) and by the company app', async () => {
    await api().put('/api/storage', S3);
    const test = await api().post('/api/storage/test');
    expect(test.body).toEqual({ ok: true });
    const probe = bucket.calls.filter((c) => c.url.includes('/_probe/'));
    expect(probe.map((c) => c.method)).toEqual(['PUT', 'GET', 'DELETE']);
    expect(probe[0]!.url).toMatch(/^https:\/\/fsn1\.objects\.example\.test\/first-bucket\/_probe\/[A-Za-z0-9_-]{32}$/);
    expect(bucket.objects.size).toBe(0);

    // The company app reads the same row and builds the same driver.
    const companyStorage = webPlatformStorage({ prisma: web.prisma, config: web.config, fetchImpl: bucket.fetchImpl });
    await companyStorage.headObject('co/renders/x/a.png');
    expect(bucket.calls.at(-1)).toEqual({ method: 'HEAD', url: 'https://fsn1.objects.example.test/first-bucket/co/renders/x/a.png' });
    expect(companyStorage.publicConfig).toEqual({ prefix: 'media/', publicBaseUrl: 'https://cdn.example.test/first-bucket' });

    // A second save is used by this app's very next call, without waiting for the re-check.
    await api().put('/api/storage', { ...S3, endpoint: 'https://nbg1.objects.example.test', bucket: 'second-bucket', accessKeyId: undefined, secretAccessKey: undefined });
    expect((await api().post('/api/storage/test')).body).toEqual({ ok: true });
    expect(bucket.calls.at(-1)!.url).toMatch(/^https:\/\/nbg1\.objects\.example\.test\/second-bucket\/_probe\//);
    const audits = await s.prisma.staffAuditLog.findMany({ where: { action: 'platform.storage.test' } });
    expect(audits.map((a) => a.detail)).toEqual([{ ok: true }, { ok: true }]);
  });

  it('a connection test that cannot read the saved settings says so and probes no bucket', async () => {
    await api().put('/api/storage', S3);
    expect((await api().post('/api/storage/test')).body).toEqual({ ok: true });
    const before = bucket.calls.length;
    const spy = vi.spyOn(s.prisma.platformStorage, 'findUnique').mockRejectedValueOnce(new Error('connection lost'));
    try {
      const res = await api().post('/api/storage/test');
      expect(res.body).toEqual({ ok: false, error: 'Could not read the saved storage settings. Try the test again.' });
    } finally {
      spy.mockRestore();
    }
    expect(bucket.calls.length).toBe(before);
  });

  it('a connection test with saved settings that cannot be used says so, with the storage error\'s own words', async () => {
    await api().put('/api/storage', S3);
    const before = bucket.calls.length;
    // a secret this deployment's APP_ENCRYPTION_KEY cannot decrypt (as after a key change)
    await s.prisma.platformStorage.update({ where: { id: PLATFORM_STORAGE_ID }, data: { secretAccessKeyEnc: 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AAAA' } });
    const res = await api().post('/api/storage/test');
    expect(res.body).toEqual({ ok: false, error: 'The storage settings cannot be used. A staff member checks them in the staff panel, Storage.' });
    expect(bucket.calls.length).toBe(before);
  });

  it('reports a failed connection test with the keys masked', async () => {
    await api().put('/api/storage', S3);
    bucket.fetchImpl = (async () => { throw new Error(`connection refused for ${KEY_ID} ${SECRET}`); }) as typeof fetch;
    const res = await api().post('/api/storage/test');
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/failed before an answer/);
    expect(JSON.stringify(res.body)).not.toContain(SECRET);
    expect(JSON.stringify(res.body)).not.toContain(KEY_ID);
  });

  it('masks the decrypted key id and secret in the request.failed log line', async () => {
    await api().put('/api/storage', S3);
    expect(logSecretsOf(s.config)).toEqual(expect.arrayContaining([KEY_ID, SECRET]));
    expect(describeError(new Error(`x ${SECRET} y`)).message).toBe('x [hidden] y');
    vi.spyOn(s.prisma.company, 'findMany').mockRejectedValueOnce(new Error(`bucket refused ${SECRET} for ${KEY_ID}`));
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => { written.push(String(chunk)); return true; }) as typeof process.stderr.write);
    try {
      const res = await api().get('/api/companies');
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
      vi.restoreAllMocks();
    }
    const line = written.find((l) => l.includes('request.failed'));
    expect(line).toBeDefined();
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain(KEY_ID);
    expect(line).toContain('[hidden]');
  });

  it('answers 401 to a company user\'s session and to no session', async () => {
    const companyCookies = await web.signIn(await web.createUser('owner'));
    for (const c of [companyCookies, undefined]) {
      const as = s.api(c);
      expect((await as.get('/api/storage')).status).toBe(401);
      expect((await as.put('/api/storage', S3)).status).toBe(401);
      expect((await as.post('/api/storage/test')).status).toBe(401);
    }
    expect(await s.prisma.platformStorage.count()).toBe(0);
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
});
