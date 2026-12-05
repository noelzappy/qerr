// Storage that is not set up, or set up with settings that cannot be used, refuses each storage call; it never stops the work around
// it. A clean-up that deletes a file after a database write must not throw before its `.catch()` exists, so the audit row, the dropped
// approval and the queued render still happen, and Home still answers (with no thumbnails).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from './storage/types.js';
import { createSettingsStorage } from './storage/settings.js';
import { seedBatch } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
let memory: Storage;
beforeAll(async () => { t = await createTestApp(); memory = t.deps.storage; });
beforeEach(async () => {
  await t.reset();
  // The production storage with no platform_storage row: no driver is held, so every storage call refuses.
  (t.deps as { storage: Storage }).storage = createSettingsStorage({
    prisma: t.prisma, keyring: t.config.keyring, isProduction: true, appUrl: t.config.appUrl, authSecret: t.config.authSecret,
    fetchImpl: (async () => { throw new Error('no network in this test'); }) as typeof fetch,
  });
});
afterEach(() => { (t.deps as { storage: Storage }).storage = memory; });
afterAll(async () => { await t?.close(); });

const renderMedia = (batchId: string) => [
  { rel: 'r.jpg', key: `${t.company.id}/renders/${batchId}/a/feed-r.jpg`, sha256: 'a'.repeat(64), size: 3, contentType: 'image/jpeg', kind: 'image', source: 'render', renderSize: 'feed', slide: null },
];

describe('with no usable storage', () => {
  it('a design taken off a rendered, approved post still writes the audit row and drops the approval', async () => {
    const editor = await t.signedIn('editor');
    const { batch, posts } = await seedBatch(t, editor.user, { posts: [{ key: 'a', status: 'approved' }] });
    const id = posts[0]!.id;
    await t.prisma.post.update({ where: { id }, data: { media: renderMedia(batch.id), renderStatus: 'ok', design: { template: 'post', kind: 'statement', headline: 'Words' } } });

    const res = await editor.api.patch(`/api/posts/${id}`, { design: null });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id } });
    expect(row.renderStatus).toBe('none');
    expect(row.status).not.toBe('approved');
    expect(await t.prisma.auditLog.count({ where: { action: 'post.update', entityId: id } })).toBe(1);
  });

  it('a new design on a post still queues its render', async () => {
    const editor = await t.signedIn('editor');
    const { posts } = await seedBatch(t, editor.user, { posts: [{ key: 'a' }] });
    const id = posts[0]!.id;
    const design = { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/cocoa-pods.jpg' };
    const res = await editor.api.patch(`/api/posts/${id}`, { design });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(t.jobs.enqueued.filter((j) => j.name === 'render-post')).toHaveLength(1);
    expect(await t.prisma.auditLog.count({ where: { action: 'post.update', entityId: id } })).toBe(1);
  });

  it('a batch with files is deleted and the deletion is audited', async () => {
    const owner = await t.signedIn('owner');
    const { batch } = await seedBatch(t, owner.user, { posts: [{ key: 'a' }] });
    const res = await owner.api.delete(`/api/batches/${batch.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await t.prisma.batch.count({ where: { id: batch.id } })).toBe(0);
    expect(await t.prisma.auditLog.count({ where: { action: 'batch.delete', entityId: batch.id } })).toBe(1);
  });

  it('Home answers, with no thumbnail for an upcoming post', async () => {
    const owner = await t.signedIn('owner');
    await seedBatch(t, owner.user, { status: 'scheduled', posts: [{ key: 'a', status: 'approved', date: '2099-06-01' }] });
    const res = await owner.api.get('/api/overview/home');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.upNext.length).toBeGreaterThan(0);
    for (const p of res.body.upNext) expect(p.thumbnailUrl).toBeNull();
  });
});
