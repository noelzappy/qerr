// A send holds one storage driver for its whole run: a staff save of new storage settings in the middle of the upload must not move
// the copies Buffer fetches to another bucket than the URLs Buffer is given.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encrypt } from './crypto.js';
import { createSettingsStorage, PLATFORM_STORAGE_ID, STORAGE_RECHECK_MS } from './storage/settings.js';
import { createFakeBuffer, seedBatch, seedBufferAccounts } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

// Made-up buckets that are never reached: the fake below answers every storage request.
const A = { endpoint: 'https://s3-a.example.test', bucket: 'first-bucket', publicPrefix: 'media/' };
const B = { endpoint: 'https://s3-b.example.test', bucket: 'second-bucket', publicPrefix: 'posted/' };

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
beforeEach(async () => { await t.reset(); });
afterAll(async () => { await t?.close(); });

async function save(s: typeof A) {
  const data = {
    driver: 's3', endpoint: s.endpoint, region: 'fsn1', bucket: s.bucket, forcePathStyle: true, publicPrefix: s.publicPrefix,
    publicBaseUrl: `${s.endpoint}/${s.bucket}`,
    accessKeyIdEnc: encrypt('TESTKEYIDPINNING01', t.config.keyring), secretAccessKeyEnc: encrypt('test-pinning-secret-0123456789', t.config.keyring),
  };
  await t.prisma.platformStorage.upsert({ where: { id: PLATFORM_STORAGE_ID }, create: { id: PLATFORM_STORAGE_ID, ...data }, update: data });
}

// Two buckets in memory behind one fake fetch (path-style URLs, which are also the public URLs here). `onPublic` runs once, on the first
// request for a key under a public prefix: the moment the upload starts, after the send has read the public prefix.
function fakeBuckets(onPublic: () => Promise<void>) {
  const objects = new Map<string, Buffer>();
  const calls: Array<{ method: string; url: string }> = [];
  let fired = false;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    calls.push({ method, url });
    if (!fired && /\/(media|posted)\//.test(url)) {
      fired = true;
      await onPublic();
    }
    if (method === 'PUT') {
      objects.set(url, Buffer.from(init!.body as Uint8Array));
      return new Response('', { status: 200 });
    }
    const body = objects.get(url);
    if (method === 'DELETE') { objects.delete(url); return new Response(null, { status: 204 }); }
    if (!body) return new Response(null, { status: 404 });
    return new Response(method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers: { 'content-length': String(body.length), 'content-type': 'image/jpeg' } });
  }) as typeof fetch;
  return { objects, calls, fetchImpl };
}

describe('a send and a storage save at the same time', () => {
  it('uploads every copy to the bucket its URLs name, though the settings changed between reading the prefix and the upload', async () => {
    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }, { key: 'p2', status: 'approved', date: '2027-06-02' }] });
    await save(A);

    let at = Date.parse('2026-12-05T10:00:00Z');
    // Staff save other storage while the send runs, and the re-check interval passes.
    const buckets = fakeBuckets(async () => {
      await save(B);
      at += STORAGE_RECHECK_MS + 1;
    });
    const storage = createSettingsStorage({
      prisma: t.prisma, keyring: t.config.keyring, isProduction: false, appUrl: t.config.appUrl, authSecret: t.config.authSecret,
      fetchImpl: buckets.fetchImpl, now: () => new Date(at),
    });
    // The post images were made into bucket A (the seed wrote them to the test app's memory storage).
    for (const [key, o] of t.storage.objects) buckets.objects.set(`${A.endpoint}/${A.bucket}/${key}`, o.body);
    await storage.current(); // the server reads the settings once at start

    const buffer = createFakeBuffer(t);
    t.setFetch((async (url: string | URL | Request, init?: RequestInit) => (String(url).startsWith('https://s3-') ? buckets.fetchImpl(url, init) : buffer.fetch(url, init))) as typeof fetch);
    const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
    const res = await owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await t.jobs.drain({ ...t.deps, storage });

    const puts = buckets.calls.filter((c) => c.method === 'PUT');
    expect(puts.length).toBeGreaterThan(0);
    for (const p of puts) expect(p.url.startsWith(`${A.endpoint}/${A.bucket}/${A.publicPrefix}${t.company.id}/`), p.url).toBe(true);
    expect(buckets.calls.some((c) => c.url.startsWith(B.endpoint))).toBe(false);
    // Buffer was given URLs of bucket A, where the copies are.
    const creates = buffer.creates();
    expect(creates.length).toBeGreaterThan(0);
    const urls = JSON.stringify(creates.map((c) => c.input)).match(/https:\/\/s3-[ab]\.example\.test\/[^"]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(buckets.objects.has(u), u).toBe(true);
    // The save itself took effect for what came after the send.
    expect((await storage.current()).publicConfig.prefix).toBe(B.publicPrefix);
  });
});
