// The post editor's preview: a design drawn without being saved. Chrome is never started here: invalid designs are refused
// before any drawing, and the drawing itself is replaced by a stand-in that writes a small file.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pipelineEngine, type RenderResult } from './engine/pipeline.js';
import { PREVIEW_REPLACED, PREVIEW_WAITED, previewDesign } from './services/design-preview.js';
import { BUSY_MESSAGE, setRenderLimits } from './services/render-limit.js';
import { pendingRenders, submit } from './services/render-queue.js';
import { jpegBytes, seedBatch } from './testing-batches.js';
import { StorageNotConfiguredError, STORAGE_NOT_SET_UP } from './storage/settings.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
let root: string;
beforeAll(async () => {
  t = await createTestApp();
  root = (await pipelineEngine()).root;
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const DESIGN = { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/cocoa-pods.jpg' };
const editor = async () => t.api(await t.signIn(await t.createUser('editor')));

// Stands in for the renderer: writes one picture where the real one would, and remembers what it was asked for.
function fakeRender(calls: Array<Record<string, unknown>>, result: Partial<RenderResult> = {}) {
  return async (options: Record<string, unknown>): Promise<RenderResult> => {
    calls.push(options);
    const dir = path.resolve(String(options.root), String(options.outDir));
    fs.mkdirSync(dir, { recursive: true });
    const abs = path.join(dir, 'preview-feed.jpg');
    fs.writeFileSync(abs, jpegBytes('preview'));
    return { ok: true, files: [{ size: 'feed', slide: null, file: 'preview-feed.jpg', abs, w: 1080, h: 1350 }], warnings: ['one warning', 'one warning'], notes: [], ...result };
  };
}

describe('POST /api/posts/preview-design', () => {
  it('needs a signed-in editor or admin', async () => {
    expect((await t.api().post('/api/posts/preview-design', { design: DESIGN })).status).toBe(401);
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    // A bad design is refused before any drawing, so this never reaches Chrome.
    expect((await admin.post('/api/posts/preview-design', { design: { template: 'nonsense' } })).status).toBe(422);
  });

  it('refuses a body that is not a design', async () => {
    const api = await editor();
    expect((await api.post('/api/posts/preview-design', {})).status).toBe(400);
    expect((await api.post('/api/posts/preview-design', { design: [] })).status).toBe(400);
    expect((await api.post('/api/posts/preview-design', { design: DESIGN, size: 'huge' })).status).toBe(400);
  });

  it('refuses an invalid design with the words saving a post uses', async () => {
    const api = await editor();
    const res = await api.post('/api/posts/preview-design', { design: { template: 'nonsense' } });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('The post is not valid');
    expect(res.body.details.join(' ')).toContain('template must be post');

    const noHeadline = await api.post('/api/posts/preview-design', { design: { template: 'post', kind: 'photo', image: DESIGN.image } });
    expect(noHeadline.status).toBe(422);
    expect(noHeadline.body.details.join(' ')).toContain('headline');

    // The same design, saved on a post, gives the same problems.
    const { posts } = await seedBatch(t, await t.createUser('editor'), { posts: [{ key: 'p1', images: [] }] });
    const saved = await api.patch(`/api/posts/${posts[0]!.id}`, { design: { template: 'post', kind: 'photo', image: DESIGN.image } });
    expect(saved.status).toBe(422);
    expect(saved.body.details.map((d: string) => d.replace(/^post p1: /, ''))).toEqual(noHeadline.body.details);
  });

  it('refuses a picture outside design/assets', async () => {
    const api = await editor();
    const res = await api.post('/api/posts/preview-design', { design: { ...DESIGN, image: '../../etc/photo.jpg' } });
    expect(res.status).toBe(422);
    expect(res.body.details.join(' ')).toContain('must be a file under design/assets/');
  });

  it('leaves no files behind when refusing', async () => {
    const api = await editor();
    await api.post('/api/posts/preview-design', { design: { template: 'nonsense' } });
    const dir = path.join(root, 'out', 'design-preview');
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
  });
});

describe('previewDesign', () => {
  it('draws one image and the design-check warnings, and stores nothing', async () => {
    const editorUser = await t.createUser('editor');
    const { post } = await seedBatch(t, editorUser, { posts: [{ key: 'p1', design: DESIGN, renderStatus: 'ok', images: [] }] }).then((s) => ({ post: s.posts[0]! }));
    const before = {
      posts: JSON.stringify(await t.prisma.post.findMany({ orderBy: { id: 'asc' } })),
      batches: await t.prisma.batch.count(),
      activity: await t.prisma.auditLog.count(),
    };
    const calls: Array<Record<string, unknown>> = [];
    const edited = { ...DESIGN, headline: 'A different headline' };
    const r = await previewDesign(t.scope, t.deps, edited, { userId: 'tester', render: fakeRender(calls) });
    expect(r.ok).toBe(true);
    expect(r.size).toBe('feed');
    expect(r.image).toMatch(/^data:image\/jpeg;base64,/);
    expect(r.images).toHaveLength(1);
    expect(r.warnings).toEqual(['one warning']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ only: ['feed'], postId: 'preview' });

    // Nothing was stored: the post, its media, the batch and the log are as they were, and the work folder is gone.
    expect(JSON.stringify(await t.prisma.post.findMany({ orderBy: { id: 'asc' } }))).toBe(before.posts);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).design).toEqual(DESIGN);
    expect(await t.prisma.batch.count()).toBe(before.batches);
    expect(await t.prisma.auditLog.count()).toBe(before.activity);
    expect(fs.readdirSync(path.join(root, 'out', 'design-preview'))).toEqual([]);
  });

  it('draws the size asked for when the design makes it, else its first size (a post makes feed only)', async () => {
    const calls: Array<Record<string, unknown>> = [];
    await previewDesign(t.scope, t.deps, { ...DESIGN, sizes: ['feed'] }, { userId: 'tester', size: 'feed', render: fakeRender(calls) });
    await previewDesign(t.scope, t.deps, DESIGN, { userId: 'tester', size: 'story', render: fakeRender(calls) });
    expect(calls.map((c) => c.only)).toEqual([['feed'], ['feed']]);
    await expect(previewDesign(t.scope, t.deps, { ...DESIGN, sizes: ['wide', 'story'] }, { userId: 'tester', size: 'story', render: fakeRender(calls) })).rejects.toThrow(/not valid/);
  });

  it('reports a design that cannot be drawn as an answer, not an error', async () => {
    const r = await previewDesign(t.scope, t.deps, DESIGN, { userId: 'tester', render: fakeRender([], { ok: false, files: [], error: 'headline does not fit' }) });
    expect(r).toMatchObject({ ok: false, error: 'headline does not fit' });
    expect(r.image).toBeUndefined();
  });

  it('copies a vault photo for the drawing and removes the copy afterwards', async () => {
    const user = await t.createUser('editor');
    const key = `${t.company.id}/vault/preview-test.jpg`;
    await t.storage.putObject(key, jpegBytes('vault'), 'image/jpeg');
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Team', body: '', status: 'confirmed', fileKey: key, fileName: 'team.jpg', contentType: 'image/jpeg', size: 80, licence: 'own', createdById: user.id } });
    const calls: Array<Record<string, unknown>> = [];
    const r = await previewDesign(t.scope, t.deps, { ...DESIGN, image: `design/assets/photos/vault-${photo.id}.jpg`, vaultItemId: photo.id }, {
      userId: 'tester',
      render: async (o) => {
        const used = (o.design as Record<string, unknown>).image as string;
        calls.push({ used, exists: fs.existsSync(path.join(root, used)), hasVaultId: 'vaultItemId' in (o.design as object) });
        return fakeRender([])(o);
      },
    });
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatchObject({ exists: true, hasVaultId: false });
    expect(String(calls[0]!.used)).toContain('out/design-preview/');
    expect(fs.readdirSync(path.join(root, 'out', 'design-preview'))).toEqual([]);
  });

  it('says "Storage is not set up yet" when the vault photo cannot be read for that reason, not an unexpected error', async () => {
    const user = await t.createUser('editor');
    const key = `${t.company.id}/vault/preview-test.jpg`;
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Team', body: '', status: 'confirmed', fileKey: key, fileName: 'team.jpg', contentType: 'image/jpeg', size: 80, licence: 'own', createdById: user.id } });
    const spy = vi.spyOn(t.storage, 'getObject').mockRejectedValue(new StorageNotConfiguredError());
    try {
      const r = await previewDesign(t.scope, t.deps, { ...DESIGN, image: `design/assets/photos/vault-${photo.id}.jpg`, vaultItemId: photo.id }, { userId: 'tester', render: fakeRender([]) });
      expect(r).toMatchObject({ ok: false, error: STORAGE_NOT_SET_UP });
    } finally {
      spy.mockRestore();
    }
  });

  it('says so when the vault photo is gone', async () => {
    const r = await previewDesign(t.scope, t.deps, { ...DESIGN, image: 'design/assets/photos/vault-33333333-3333-4333-8333-333333333333.jpg', vaultItemId: '33333333-3333-4333-8333-333333333333' }, { userId: 'tester', render: fakeRender([]) });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('no longer in Facts');
  });

  it('still refuses with 422 a design that has another problem besides a vault photo that is gone', async () => {
    const gone = { template: 'post', kind: 'photo', image: 'design/assets/photos/vault-33333333-3333-4333-8333-333333333333.jpg', vaultItemId: '33333333-3333-4333-8333-333333333333' };
    const calls: Array<Record<string, unknown>> = [];
    const refused = previewDesign(t.scope, t.deps, gone, { userId: 'tester', render: fakeRender(calls) });
    await expect(refused).rejects.toMatchObject({ status: 422, message: 'The post is not valid' });
    const details = await refused.then(() => [] as string[], (e: { details: string[] }) => e.details);
    expect(details.join(' ')).toContain('headline');
    expect(calls).toEqual([]);
  });
});

// The preview takes its turn in the render queue (class `preview`).
describe('previewDesign in the render queue', () => {
  const waitFor = async (cond: () => boolean) => { const until = Date.now() + 5000; while (Date.now() < until && !cond()) await new Promise((r) => setTimeout(r, 10)); };
  // A job of another company that holds the one render slot until released.
  function blocker() {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    return { release, done: submit({ companyId: 'someone-else', class: 'post' }, () => held) };
  }
  afterEach(() => { vi.restoreAllMocks(); setRenderLimits({ concurrency: 1, queueMax: 50 }); });

  it('answers 503 at once when the queue is full, through the route', async () => {
    const slot = blocker();
    try {
      setRenderLimits({ concurrency: 1, queueMax: 0 });
      const res = await (await editor()).post('/api/posts/preview-design', { design: DESIGN });
      expect(res.status).toBe(503);
      expect(res.body.error).toBe(BUSY_MESSAGE);
    } finally {
      slot.release();
      await slot.done;
    }
  });

  it("replaces a person's waiting preview with their newer one, and never another person's", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const slot = blocker();
    const mine = previewDesign(t.scope, t.deps, { ...DESIGN, headline: 'First *try*' }, { userId: 'me', render: fakeRender(calls) });
    await waitFor(() => pendingRenders() === 1);
    const theirs = previewDesign(t.scope, t.deps, { ...DESIGN, headline: 'Their *try*' }, { userId: 'them', render: fakeRender(calls) });
    await waitFor(() => pendingRenders() === 2);
    const newer = previewDesign(t.scope, t.deps, { ...DESIGN, headline: 'Second *try*' }, { userId: 'me', render: fakeRender(calls) });
    expect(await mine).toMatchObject({ ok: false, superseded: true, error: PREVIEW_REPLACED });
    expect(calls).toEqual([]);
    slot.release();
    await slot.done;
    expect((await theirs).ok).toBe(true);
    expect((await newer).ok).toBe(true);
    expect(calls.map((c) => (c.design as { headline: string }).headline)).toEqual(['Their *try*', 'Second *try*']);
  });

  it('drops a preview that waited past its deadline without drawing it', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const realNow = Date.now.bind(Date);
    // The preview reads the clock when it asks for its turn: an hour ago, so its deadline has passed when its turn comes.
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() - 3_600_000);
    const r = await previewDesign(t.scope, t.deps, DESIGN, { userId: 'me', render: fakeRender(calls) });
    expect(r).toMatchObject({ ok: false, error: PREVIEW_WAITED });
    expect(calls).toEqual([]);
  });
});
