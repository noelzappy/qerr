// Storage is configured once, by a staff member in the staff panel (the PlatformStorage row): the app reads the row, decrypts the keys
// and builds its driver. No row: a local directory in development and tests, a clear refusal in production.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { logSecretsOf, loadConfig } from './config.js';
import { createKeyring, decrypt, encrypt } from './crypto.js';
import { describeError } from './log.js';
import { createAppAndDeps } from './app.js';
import { createSettingsStorage, defaultLocalDir, PLATFORM_STORAGE_ID, StorageNotConfiguredError, STORAGE_NOT_SET_UP, STORAGE_RECHECK_MS } from './storage/settings.js';
import { createTestApp, type TestApp } from './testing.js';
import { appRoot } from './engine/root.js';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

// Made-up values for a bucket that is never reached: every request goes to the fake fetch below.
const KEY_ID = `TESTKEYID${Math.random().toString(36).slice(2, 12).toUpperCase()}`;
const SECRET = `test-storage-secret-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
beforeEach(async () => { await t.reset(); });
afterAll(async () => { await t?.close(); });

function fakeBucket() {
  const calls: Array<{ method: string; url: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input) });
    return new Response(init?.method === 'HEAD' ? null : '', { status: 200, headers: { 'content-length': '3', 'content-type': 'image/png' } });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

async function saveS3(over: Partial<{ endpoint: string; bucket: string; publicPrefix: string }> = {}) {
  const data = {
    driver: 's3', endpoint: over.endpoint ?? 'https://fsn1.objects.example.test', region: 'fsn1', bucket: over.bucket ?? 'first-bucket', forcePathStyle: true,
    publicPrefix: over.publicPrefix ?? 'media/', publicBaseUrl: 'https://cdn.example.test/first-bucket',
    accessKeyIdEnc: encrypt(KEY_ID, t.config.keyring), secretAccessKeyEnc: encrypt(SECRET, t.config.keyring), keyIdLast4: KEY_ID.slice(-4), secretLast4: SECRET.slice(-4),
  };
  await t.prisma.platformStorage.upsert({ where: { id: PLATFORM_STORAGE_ID }, create: { id: PLATFORM_STORAGE_ID, ...data }, update: data });
}

const settings = (o: { isProduction?: boolean; fetchImpl?: typeof fetch; now?: () => Date; localDir?: string } = {}) => createSettingsStorage({
  prisma: t.prisma, keyring: t.config.keyring, isProduction: o.isProduction ?? false, appUrl: t.config.appUrl, authSecret: t.config.authSecret,
  fetchImpl: o.fetchImpl ?? (async () => { throw new Error('no request may leave this test'); }), now: o.now, localDir: o.localDir,
});

describe('the storage a staff member saved', () => {
  it('in production with no saved settings, every storage call refuses with "Storage is not set up yet"', async () => {
    const s = settings({ isProduction: true });
    for (const call of [() => s.putObject('a/b.png', Buffer.from('x'), 'image/png'), () => s.headObject('a/b.png'), () => s.getObject('a/b.png'), () => s.deleteObject('a/b.png'), () => s.presignGet('a/b.png', 60)]) {
      const err = await call().then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(StorageNotConfiguredError);
      expect((err as Error).message).toBe(STORAGE_NOT_SET_UP);
      expect((err as StorageNotConfiguredError).status).toBe(503);
    }
    expect(() => s.publicConfig).toThrow(STORAGE_NOT_SET_UP);
    expect(() => s.publicUrl('media/x.png')).toThrow(StorageNotConfiguredError);
  });

  it('in production, a company route that needs storage answers 503 with the message, never a 500', async () => {
    const owner = await t.createUser('owner');
    const api = t.api(await t.signIn(owner));
    const item = (await api.post('/api/vault', { kind: 'photo', title: 'A photo', licence: 'own', sourceNotes: 'taken by us' })).body.item;
    await t.prisma.vaultItem.update({ where: { id: item.id }, data: { fileKey: `${t.company.id}/vault/abc/photo.png` } });
    const app = createAppAndDeps({ ...t.deps, storage: settings({ isProduction: true }) }).app;
    const res = await app.request(`/api/vault/${item.id}/file-url`, { headers: { cookie: await t.signIn(owner), origin: t.config.appOrigin } });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe(STORAGE_NOT_SET_UP);
  });

  it('in production with nothing saved, the unsigned public file route answers 404 as on S3, not the deployment state', async () => {
    const app = createAppAndDeps({ ...t.deps, storage: settings({ isProduction: true }) }).app;
    const res = await app.request('/_local-public/public/x.png');
    expect(res.status).toBe(404);
  });

  it('keeps the driver it holds when the database does not answer a re-check, and does not refuse every call', async () => {
    await saveS3();
    const bucket = fakeBucket();
    let at = Date.parse('2026-12-05T10:00:00Z');
    const s = settings({ fetchImpl: bucket.fetchImpl, now: () => new Date(at) });
    await s.headObject('co/a.png');
    at += STORAGE_RECHECK_MS + 1;
    const spy = vi.spyOn(t.prisma.platformStorage, 'findUnique').mockRejectedValueOnce(new Error('connection lost'));
    try {
      await s.headObject('co/b.png');
    } finally {
      spy.mockRestore();
    }
    expect(bucket.calls.at(-1)!.url).toBe('https://fsn1.objects.example.test/first-bucket/co/b.png');
  });

  it('reload (after a save) throws a database read error instead of answering with the driver held before the save', async () => {
    await saveS3();
    const bucket = fakeBucket();
    const s = settings({ fetchImpl: bucket.fetchImpl });
    await s.headObject('co/a.png');
    const spy = vi.spyOn(t.prisma.platformStorage, 'findUnique').mockRejectedValueOnce(new Error('connection lost'));
    try {
      await expect(s.reload()).rejects.toThrow('connection lost');
    } finally {
      spy.mockRestore();
    }
    // The next ordinary call reads the row again.
    await saveS3({ bucket: 'second-bucket' });
    await s.headObject('co/b.png');
    expect(bucket.calls.at(-1)!.url).toBe('https://fsn1.objects.example.test/second-bucket/co/b.png');
  });

  it('follows a second save even when it has the same updatedAt as the first', async () => {
    await saveS3();
    const bucket = fakeBucket();
    let at = Date.parse('2026-12-05T10:00:00Z');
    const s = settings({ fetchImpl: bucket.fetchImpl, now: () => new Date(at) });
    await s.headObject('co/a.png');
    const { updatedAt } = await t.prisma.platformStorage.findUniqueOrThrow({ where: { id: PLATFORM_STORAGE_ID } });
    await saveS3({ bucket: 'second-bucket' });
    await t.prisma.$executeRaw`UPDATE "platform_storage" SET "updatedAt" = ${updatedAt}`;
    at += STORAGE_RECHECK_MS + 1;
    await s.headObject('co/a.png');
    expect(bucket.calls.at(-1)!.url).toContain('/second-bucket/');
  });

  it('in development and tests with no saved settings, a local directory under the web app with the public prefix "public/"', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-settings-'));
    const s = settings({ localDir: dir });
    await s.putObject('co/vault/x/a.txt', Buffer.from('abc'), 'text/plain');
    expect(fs.readFileSync(path.join(dir, 'co/vault/x/a.txt'), 'utf8')).toBe('abc');
    expect(s.kind).toBe('local');
    expect(s.publicConfig.prefix).toBe('public/');
    expect(defaultLocalDir()).toBe(path.resolve(appRoot()!, '.data/storage'));
  });

  it('uses the saved S3 settings, and follows a new save once the row is looked at again', async () => {
    await saveS3();
    const bucket = fakeBucket();
    let at = Date.parse('2026-12-05T10:00:00Z');
    const s = settings({ fetchImpl: bucket.fetchImpl, now: () => new Date(at) });
    await s.putObject('co/renders/x/a.png', Buffer.from('png'), 'image/png');
    expect(bucket.calls.at(-1)).toEqual({ method: 'PUT', url: 'https://fsn1.objects.example.test/first-bucket/co/renders/x/a.png' });
    expect(s.kind).toBe('s3');
    expect(s.publicConfig).toEqual({ prefix: 'media/', publicBaseUrl: 'https://cdn.example.test/first-bucket' });

    await saveS3({ endpoint: 'https://nbg1.objects.example.test', bucket: 'second-bucket', publicPrefix: 'posted/' });
    // within the re-check interval the driver already read is kept
    await s.headObject('co/renders/x/a.png');
    expect(bucket.calls.at(-1)!.url).toContain('first-bucket');
    at += STORAGE_RECHECK_MS + 1;
    await s.headObject('co/renders/x/a.png');
    expect(bucket.calls.at(-1)).toEqual({ method: 'HEAD', url: 'https://nbg1.objects.example.test/second-bucket/co/renders/x/a.png' });
    expect(s.publicConfig.prefix).toBe('posted/');
    // reload reads the row at once
    await t.prisma.platformStorage.delete({ where: { id: PLATFORM_STORAGE_ID } });
    expect((await s.reload()).kind).toBe('local');
  });

  it('masks the decrypted key id and secret in every log line once they are read', async () => {
    await saveS3();
    const s = settings({ fetchImpl: fakeBucket().fetchImpl });
    await s.current();
    expect(logSecretsOf(t.config)).toEqual(expect.arrayContaining([KEY_ID, SECRET]));
    const shown = describeError(new Error(`bucket refused ${SECRET} for ${KEY_ID}`));
    expect(shown.message).not.toContain(SECRET);
    expect(shown.message).not.toContain(KEY_ID);
    expect(shown.message).toBe('bucket refused [hidden] for [hidden]');
  });

  it('refuses settings it cannot decrypt with the "check them in the staff panel" message, not a 500', async () => {
    await saveS3();
    const otherKey = createKeyring({ version: 1, key: Buffer.alloc(32, 7) });
    const s = createSettingsStorage({ prisma: t.prisma, keyring: otherKey, isProduction: true, appUrl: t.config.appUrl, authSecret: t.config.authSecret });
    const err = await s.headObject('a/b').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(StorageNotConfiguredError);
    expect((err as Error).message).toMatch(/staff panel, Storage/);
  });

  it('the single-row and driver checks hold in the database', async () => {
    await expect(t.prisma.platformStorage.create({ data: { id: 'second', driver: 'local', publicPrefix: 'public/' } })).rejects.toThrow(/platform_storage_single_row_check/);
    await expect(t.prisma.platformStorage.create({ data: { driver: 'ftp', publicPrefix: 'public/' } })).rejects.toThrow(/platform_storage_driver_check/);
    await expect(t.prisma.platformStorage.create({ data: { driver: 's3', publicPrefix: 'public/' } })).rejects.toThrow(/platform_storage_s3_check/);
    await expect(t.prisma.platformStorage.create({ data: { driver: 'local', publicPrefix: 'packs/' } })).rejects.toThrow(/platform_storage_prefix_check/);
  });
});

// The staff app holds a copy of the cipher (apps/staff/src/server/crypto.ts); its spec decrypts this same vector.
describe('the stored-secret cipher', () => {
  it('reads the shared test vector, made with the test key', () => {
    const keyring = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://x', APP_URL: 'http://localhost:3000', BETTER_AUTH_SECRET: 'x'.repeat(32), APP_ENCRYPTION_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64') }).keyring;
    expect(decrypt('v1.HWO+uiIrLXhgLyKi.pUbHyksFMS/d9UOpIkHDhy8NnFRUdP71ws+Z5JDjl11Is9fYD0oYuwYeOlw=', keyring)).toBe('shared-test-vector-not-a-key');
  });
});
