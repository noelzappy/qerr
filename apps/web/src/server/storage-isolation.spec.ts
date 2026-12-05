import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLocalStorage } from './storage/local.js';
import { createMemoryStorage } from './storage/memory.js';
import { assertCompanyKey, assertSafeKey, privateKey, publicKeyFor, StorageError, storageForCompany, type Storage } from './storage/types.js';
import { createFakeBuffer, seedBatch, seedBufferAccounts } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

const A = { companyId: '00000000-0000-4000-8000-00000000000a' };
const B = { companyId: '00000000-0000-4000-8000-00000000000b' };

describe.each([
  ['memory', () => createMemoryStorage()],
  ['local', () => createLocalStorage({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-iso-')), appUrl: 'http://localhost:3000', secret: 'a-secret' })],
])('%s storage, one company at a time', (_name, make) => {
  let raw: Storage, forA: Storage, forB: Storage, keyA: string;
  beforeEach(async () => {
    raw = make();
    forA = storageForCompany(raw, A);
    forB = storageForCompany(raw, B);
    keyA = privateKey(A, 'vault', 'item-1', 'photo.png');
    await forA.putObject(keyA, Buffer.from('a-body'), 'image/png');
  });

  it('keys start with the company id', () => {
    expect(keyA.startsWith(`${A.companyId}/vault/`)).toBe(true);
    expect(privateKey(B, 'renders', 'x').startsWith(`${B.companyId}/renders/`)).toBe(true);
  });

  it('serves the owner its own key', async () => {
    expect((await forA.getObject(keyA)).toString()).toBe('a-body');
    expect((await forA.headObject(keyA)).exists).toBe(true);
    expect(await forA.presignGet(keyA, 60)).toContain(keyA.split('/').map(encodeURIComponent).join('/'));
  });

  it('B cannot presign, read, head, delete or overwrite A\'s key even knowing it', async () => {
    for (const call of [
      () => forB.presignGet(keyA, 60),
      () => forB.getObject(keyA),
      () => forB.headObject(keyA),
      () => forB.deleteObject(keyA),
      () => forB.putObject(keyA, Buffer.from('b-body'), 'image/png'),
    ]) {
      await expect(call()).rejects.toMatchObject({ name: 'StorageError', code: 'not_found' });
    }
    expect((await raw.getObject(keyA)).toString()).toBe('a-body');
  });

  it('refuses a key that only looks like the company id', async () => {
    await expect(forA.getObject(`${A.companyId}x/vault/a`)).rejects.toBeInstanceOf(StorageError);
    await expect(forA.getObject('vault/a')).rejects.toBeInstanceOf(StorageError);
  });

  it('still refuses keys that climb out', async () => {
    for (const bad of [`${A.companyId}/../${B.companyId}/vault/x`, '../x', `/${A.companyId}/a`, `${A.companyId}//a`]) {
      await expect(forA.getObject(bad)).rejects.toBeInstanceOf(StorageError);
      await expect(forA.putObject(bad, Buffer.from('x'), 'text/plain')).rejects.toBeInstanceOf(StorageError);
    }
  });

  it('writes, heads and deletes under its own public prefix only', async () => {
    const own = publicKeyFor(A, raw.publicConfig, 'june', 'a.jpg');
    await forA.putObject(own, Buffer.from('pub'), 'image/jpeg');
    expect((await forA.headObject(own)).exists).toBe(true);
    expect((await raw.getObject(own)).toString()).toBe('pub');
    await expect(forA.getObject(own)).rejects.toMatchObject({ code: 'not_found' }); // no reads or signed links of public keys
    for (const bad of [publicKeyFor(B, raw.publicConfig, 'june', 'a.jpg'), `${raw.publicConfig.prefix}june/a.jpg`, `${raw.publicConfig.prefix}${A.companyId}x/a.jpg`]) {
      await expect(forA.putObject(bad, Buffer.from('x'), 'image/jpeg')).rejects.toMatchObject({ code: 'not_found' });
      await expect(forA.headObject(bad)).rejects.toMatchObject({ code: 'not_found' });
      await expect(forA.deleteObject(bad)).rejects.toMatchObject({ code: 'not_found' });
    }
    await forA.deleteObject(own);
    expect((await forA.headObject(own)).exists).toBe(false);
  });

  it('names a public url only under the company\'s own public prefix', () => {
    const own = publicKeyFor(A, raw.publicConfig, 'june', 'a.jpg');
    expect(own).toBe(`${raw.publicConfig.prefix}${A.companyId}/june/a.jpg`);
    expect(forA.publicUrl(own)).toContain(own);
    expect(() => forB.publicUrl(own)).toThrow(StorageError);
    expect(() => forA.publicUrl(`${raw.publicConfig.prefix}other.jpg`)).toThrow(StorageError);
  });
});

describe('assertCompanyKey and assertSafeKey', () => {
  it('answers not_found for another company and invalid_key for a bad key', () => {
    expect(() => assertCompanyKey(A, privateKey(B, 'vault', 'x'))).toThrowError(expect.objectContaining({ code: 'not_found' }));
    expect(() => assertCompanyKey(A, `${A.companyId}/../x`)).toThrowError(expect.objectContaining({ code: 'invalid_key' }));
    expect(() => assertCompanyKey(A, privateKey(A, 'renders', 'b', 'p'))).not.toThrow();
    expect(() => assertSafeKey('a/../b')).toThrow(StorageError);
  });
});

describe('the app', () => {
  let t: TestApp;
  beforeAll(async () => { t = await createTestApp(); });
  afterAll(() => t.close());
  beforeEach(() => t.reset());

  it('the local-storage route answers 404 to B for A\'s key, and 200 to A', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-iso-'));
    const local = createLocalStorage({ dir, appUrl: 'http://localhost:3000', secret: 'k', now: t.now });
    const app = (await import('./app.js')).createAppAndDeps({ ...t.deps, storage: local }).app;
    const other = await t.makeCompany({ status: 'active' });
    const a = await t.signIn(await t.createUser('editor'));
    const b = await t.asMember(await t.createUser('editor', { company: other }), other);

    const key = privateKey(t.scope, 'vault', 'item', 'secret.txt');
    await local.putObject(key, Buffer.from('a-private'), 'text/plain');
    const url = new URL(await local.presignGet(key, 60));
    const path_ = url.pathname + url.search;

    const asA = await app.request(path_, { headers: { cookie: a } });
    expect(asA.status).toBe(200);
    expect(await asA.text()).toBe('a-private');
    const asB = await app.request(path_, { headers: { cookie: b } });
    expect(asB.status).toBe(404);
    expect(await asB.json()).toEqual({ error: 'Not found' });
    // the public route never serves a private key
    expect((await app.request(`/_local-public/${key}`)).status).toBe(404);
  });

  it('the local-storage routes answer 404, not 500, to a malformed percent-encoding', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-iso-'));
    const local = createLocalStorage({ dir, appUrl: 'http://localhost:3000', secret: 'k', now: t.now });
    const app = (await import('./app.js')).createAppAndDeps({ ...t.deps, storage: local }).app;
    const a = await t.signIn(await t.createUser('editor'));
    const pub = await app.request('/_local-public/public/%E0.png');
    expect(pub.status).toBe(404);
    const priv = await app.request(`/api/_local-storage/${t.company.id}/vault/%E0?exp=1&sig=x`, { headers: { cookie: a } });
    expect(priv.status).toBe(404);
    expect(await priv.json()).toEqual({ error: 'Not found' });
  });

  it('sending A\'s post copies media only under <prefix><companyId>/, and nothing else is public', async () => {
    const fake = createFakeBuffer(t);
    t.setFetch(fake.fetch);
    const other = await t.makeCompany({ status: 'active' });
    const bKey = privateKey({ companyId: other.id }, 'renders', 'batch', 'post', 'b.jpg');
    await t.storage.putObject(bKey, Buffer.from('b-body'), 'image/jpeg');

    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }, { key: 'p2', date: '2027-06-02' }] });
    const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
    const res = await owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
    expect(res.status).toBe(202);
    await t.jobs.drain(t.deps);

    const prefix = t.storage.publicConfig.prefix;
    const publicKeys = [...t.storage.objects.keys()].filter((k) => k.startsWith(prefix));
    expect(publicKeys.length).toBeGreaterThan(0);
    expect(publicKeys.every((k) => k.startsWith(`${prefix}${t.company.id}/june/`))).toBe(true);
    expect(publicKeys.some((k) => k.includes(other.id))).toBe(false);
    // the draft post's picture and B's file stay private
    expect(publicKeys).toHaveLength(1);
    expect(t.storage.objects.has(bKey)).toBe(true);
    for (const k of t.storage.objects.keys()) if (!k.startsWith(prefix)) expect(k.startsWith(`${t.company.id}/`) || k.startsWith(`${other.id}/`)).toBe(true);
  });

  it('a full draft send through the company-scoped storage uploads under the company\'s public prefix', async () => {
    const fake = createFakeBuffer(t);
    t.setFetch(fake.fetch);
    const scoped = storageForCompany(t.storage, t.scope);
    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const { createAppAndDeps } = await import('./app.js');
    const app = createAppAndDeps({ ...t.deps, storage: scoped });
    const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
    expect(plan.willSend).toBeGreaterThan(0);
    expect((await owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } })).status).toBe(202);
    await t.jobs.drain(app.deps);
    const publicKeys = [...t.storage.objects.keys()].filter((k) => k.startsWith(t.storage.publicConfig.prefix));
    expect(publicKeys.length).toBeGreaterThan(0);
    expect(publicKeys.every((k) => k.startsWith(`${t.storage.publicConfig.prefix}${t.company.id}/june/`))).toBe(true);
    expect(fake.creates().length).toBeGreaterThan(0);
    await expect(scoped.putObject(`${t.storage.publicConfig.prefix}00000000-0000-4000-8000-00000000000b/x.jpg`, Buffer.from('x'), 'image/jpeg')).rejects.toBeInstanceOf(StorageError);
  });

  it('a post whose media names another company\'s key publishes nothing and sends nothing', async () => {
    const fake = createFakeBuffer(t);
    t.setFetch(fake.fetch);
    const other = await t.makeCompany({ status: 'active' });
    const bKey = privateKey({ companyId: other.id }, 'renders', 'batch', 'post', 'b.jpg');
    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch, posts } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: posts[0]!.id } });
    const media = row.media as unknown as Array<{ key: string; sha256: string }>;
    await t.storage.putObject(bKey, await t.storage.getObject(media[0]!.key), 'image/jpeg');
    await t.prisma.post.update({ where: { id: row.id }, data: { media: media.map((m) => ({ ...m, key: bKey })) as never } });

    const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
    expect(plan.willSend).toBe(0);
    expect(plan.rows[0].problems.join(' ')).toContain('does not belong to this company');
    const res = await owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
    expect(res.status).toBe(409);
    await t.jobs.drain(t.deps);
    expect([...t.storage.objects.keys()].filter((k) => k.startsWith(t.storage.publicConfig.prefix))).toEqual([]);
    expect(fake.creates()).toHaveLength(0);
  });
});
