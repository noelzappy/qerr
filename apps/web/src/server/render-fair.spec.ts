// Every render takes its turn in the one render queue, company by company (render-queue.ts): the render-post job (in this process and
// as the job runner takes it from the database), the post editor's preview, and nothing that skips the queue. Chrome is never started:
// the engine's renderer is replaced by a stand-in that writes a small file and notes what it drew, in order.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pipelineEngine, type PipelineEngine, type RenderResult } from './engine/pipeline.js';
import { createBossJobs } from './jobs/index.js';
import { forCompany } from './scope.js';
import { previewDesign } from './services/design-preview.js';
import { rendersWaiting } from './services/render-limit.js';
import { pendingRenders, submit } from './services/render-queue.js';
import { REPLACED_NOTE, REQUEUED_NOTE, renderPost } from './services/render.js';
import { jpegBytes } from './testing-batches.js';
import { createTestApp, testDatabaseUrl, type TestApp } from './testing.js';

let t: TestApp;
let engine: PipelineEngine;
let real: PipelineEngine['renderDesignBlock'];
beforeAll(async () => {
  t = await createTestApp();
  engine = await pipelineEngine();
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  real = engine.renderDesignBlock;
});
afterEach(() => { engine.renderDesignBlock = real; });

const DESIGN = { template: 'post', kind: 'statement', variant: 0, headline: 'Fresh bread, *every morning*' };
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
// Waits until cond() holds, at most ms; never throws (the assertions after it say what went wrong).
async function waitFor(cond: () => boolean | Promise<boolean>, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until && !(await cond())) await new Promise((r) => setTimeout(r, 20));
}
// Every job that waits for a render, whichever way it waits: in the render queue or for the render limit.
const waiting = () => pendingRenders() + rendersWaiting();

// The stand-in for the engine's renderer: notes the post key (the preview's is 'preview') and writes one picture where the real one would.
// `hold(name)` runs before the picture is made, so a test can keep a drawing going while it queues more.
function fakeDrawer(order: string[], hold: (name: string) => Promise<void> = async () => {}) {
  return async (options: Record<string, unknown>): Promise<RenderResult> => {
    const name = String(options.postId);
    order.push(name);
    await hold(name);
    const dir = path.resolve(String(options.root), String(options.outDir));
    fs.mkdirSync(dir, { recursive: true });
    const abs = path.join(dir, `${name}-feed.jpg`);
    fs.writeFileSync(abs, jpegBytes(name));
    return { ok: true, files: [{ size: 'feed', slide: null, file: `${name}-feed.jpg`, abs, w: 1080, h: 1350 }], warnings: [], notes: [] };
  };
}

// A batch of one company with posts waiting for their images (renderStatus `queued`).
async function postsOf(companyId: string, keys: string[]) {
  const db = forCompany(t.prisma, companyId);
  const owner = await t.createUser('editor', { company: { id: companyId } });
  const batch = await db.batch.create({ data: { companyId, name: `b-${keys[0]}`, title: 'Batch', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['instagram'], status: 'draft', ownerId: owner.id } });
  const posts = [];
  for (const [i, key] of keys.entries()) {
    posts.push(await db.post.create({ data: { companyId, batchId: batch.id, postKey: key, position: i, title: `Post ${key}`, date: '2027-06-01', time: '09:00', caption: `Caption ${key}`, networks: {}, design: DESIGN, media: [], renderStatus: 'queued', sources: [], warnings: [], status: 'draft' } }));
  }
  return posts;
}
const statusOf = async (companyId: string, id: string) => (await forCompany(t.prisma, companyId).post.findUniqueOrThrow({ where: { id } })).renderStatus;

// A job of another company that holds the one render slot until released.
function blocker() {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const done = submit({ companyId: 'someone-else', class: 'post' }, () => held);
  return { release, done };
}

describe('render-post jobs in this process', () => {
  it("draws B's one post second when A queued ten before it, not eleventh", async () => {
    const b = await t.makeCompany({ status: 'active' });
    const as = await postsOf(t.company.id, Array.from({ length: 10 }, (_, i) => `a${i + 1}`));
    const [bPost] = await postsOf(b.id, ['b1']);
    const order: string[] = [];
    let first = true;
    engine.renderDesignBlock = fakeDrawer(order, async () => {
      if (!first) return;
      first = false;
      // a1 is drawing: let the other nine of A, then B's, queue up behind it.
      await waitFor(() => waiting() >= 10);
    });
    const runs = [renderPost(t.deps, { companyId: t.company.id, postId: as[0]!.id })];
    await waitFor(() => order.length === 1);
    for (const p of as.slice(1)) runs.push(renderPost(t.deps, { companyId: t.company.id, postId: p.id }));
    await waitFor(() => waiting() >= 9);
    runs.push(renderPost(t.deps, { companyId: b.id, postId: bPost!.id }));
    await Promise.all(runs);

    expect(order[0]).toBe('a1');
    expect(order[1]).toBe('b1');
    expect([...order.slice(2)].sort()).toEqual(as.slice(1).map((p) => p.postKey).sort());
    expect(await statusOf(b.id, bPost!.id)).toBe('ok');
    for (const p of as) expect(await statusOf(t.company.id, p.id)).toBe('ok');
  });

  it('leaves a render that a newer one of the same post replaced as not rendered yet, never failed; the newer one draws it', async () => {
    const [post] = await postsOf(t.company.id, ['p1']);
    const order: string[] = [];
    engine.renderDesignBlock = fakeDrawer(order);
    const slot = blocker();
    await waitFor(() => pendingRenders() === 0);
    const older = renderPost(t.deps, { companyId: t.company.id, postId: post!.id });
    await waitFor(() => pendingRenders() === 1);
    const newer = renderPost(t.deps, { companyId: t.company.id, postId: post!.id });
    await older;
    // The older one ended without drawing or touching the post: it still waits for its images.
    expect(order).toEqual([]);
    const row = await t.db.post.findUniqueOrThrow({ where: { id: post!.id } });
    expect([row.renderStatus, row.renderError]).toEqual(['queued', null]);
    expect(await t.db.auditLog.count({ where: { action: 'post.render.failed' } })).toBe(0);
    const replaced = await t.db.activityRun.findFirst({ where: { kind: 'render-post', postId: post!.id, status: 'done' } });
    expect(replaced?.result).toEqual({ skipped: REPLACED_NOTE });

    slot.release();
    await Promise.all([slot.done, newer]);
    expect(order).toEqual(['p1']);
    expect(await statusOf(t.company.id, post!.id)).toBe('ok');
    expect(await t.db.activityRun.count({ where: { kind: 'render-post', status: 'failed' } })).toBe(0);
  });

  it('leaves a render that waited too long as not rendered yet, never failed, and puts the post back in line', async () => {
    const [post] = await postsOf(t.company.id, ['p1']);
    const order: string[] = [];
    engine.renderDesignBlock = fakeDrawer(order);
    const slot = blocker();
    const late = renderPost(t.deps, { companyId: t.company.id, postId: post!.id }, { waitMs: 0 });
    await waitFor(() => pendingRenders() === 1);
    await tick();
    slot.release();
    await Promise.all([slot.done, late]);
    expect(order).toEqual([]);
    const row = await t.db.post.findUniqueOrThrow({ where: { id: post!.id } });
    expect([row.renderStatus, row.renderError]).toEqual(['queued', null]);
    expect(await t.db.auditLog.count({ where: { action: 'post.render.failed' } })).toBe(0);
    expect((await t.db.activityRun.findFirst({ where: { kind: 'render-post', postId: post!.id, status: 'done' } }))?.result).toEqual({ skipped: REQUEUED_NOTE });
    // The next request is already queued; running it draws the post.
    expect(t.jobs.enqueued.map((j) => [j.name, (j.payload as { postId: string }).postId])).toEqual([['render-post', post!.id]]);
    await t.jobs.drain(t.deps);
    expect(order).toEqual(['p1']);
    expect(await statusOf(t.company.id, post!.id)).toBe('ok');
  });
});

describe('render-post jobs taken from the database (pg-boss)', () => {
  it("takes B's job while A's ten wait, draws it first or second, and draws B's preview after at most one more of A's", async () => {
    const b = await t.makeCompany({ status: 'active' });
    const as = await postsOf(t.company.id, Array.from({ length: 10 }, (_, i) => `a${i + 1}`));
    const [bPost] = await postsOf(b.id, ['b1']);
    const order: string[] = [];
    let previewAt = -1;
    engine.renderDesignBlock = fakeDrawer(order, async () => {
      if (order.length !== 1) return;
      // The first job taken (a1 or b1, whichever the job runner handed over first) is drawing: the other must reach this process while
      // A's other nine wait in the database.
      await waitFor(() => pendingRenders() >= 1, 15_000);
    });
    const jobs = createBossJobs({ databaseUrl: testDatabaseUrl(), schema: 'pgboss_render_fair_test', renderConcurrency: 1 });
    try {
      for (const p of as) await jobs.enqueue('render-post', { companyId: t.company.id, postId: p.id }, { singletonKey: p.id });
      await jobs.enqueue('render-post', { companyId: b.id, postId: bPost!.id }, { singletonKey: bPost!.id });
      await jobs.start(t.deps);
      await waitFor(() => order.length >= 2, 20_000);
      // While A's posts still wait, a member of B asks for a preview.
      previewAt = order.length;
      const preview = await previewDesign({ companyId: b.id }, t.deps, DESIGN, { userId: 'someone-of-b' });
      expect(preview.ok).toBe(true);
      await waitFor(async () => (await t.prisma.post.count({ where: { renderStatus: 'ok' } })) === 11, 60_000);
    } finally {
      await jobs.stop();
    }
    // B's one job is drawn first or second, next to one of A's, never behind A's batch. (Which of A's jobs the job runner takes first is
    // pg-boss's to decide when its workers fetch at the same moment.)
    expect(order.slice(0, 2)).toContain('b1');
    expect(order.slice(0, 2).filter((n) => n.startsWith('a'))).toHaveLength(1);
    const drawnBeforePreview = order.slice(previewAt, order.indexOf('preview')).filter((n) => n.startsWith('a'));
    expect(drawnBeforePreview.length).toBeLessThanOrEqual(1);
    expect(await t.prisma.post.count({ where: { renderStatus: 'ok' } })).toBe(11);
  }, 120_000);
});

describe('previews while two companies have batches (pg-boss)', () => {
  it("draws a preview of a third company, and one of a backlogged company, within one round of turns", async () => {
    const c = await t.makeCompany({ status: 'active' });
    const b = await t.makeCompany({ status: 'active' });
    const as = await postsOf(t.company.id, Array.from({ length: 5 }, (_, i) => `a${i + 1}`));
    const cs = await postsOf(c.id, Array.from({ length: 5 }, (_, i) => `c${i + 1}`));
    const order: string[] = [];
    const companyOf = (name: string) => (name.startsWith('a') ? 'A' : name.startsWith('c') ? 'C' : name);
    let previewsAsked = -1;
    // Previews are told apart by their headline; posts by their key.
    engine.renderDesignBlock = fakeDrawer(order, async () => {
      // A post takes longer than the job runner's 2 s poll, as a real one does, so it takes the company's next job at once when one ends.
      if (order.length !== 1) return new Promise((r) => setTimeout(r, 2100));
      // The first post is drawing: wait until the other company's post is held in this process too.
      await waitFor(() => pendingRenders() >= 1, 15_000);
    });
    const jobs = createBossJobs({ databaseUrl: testDatabaseUrl(), schema: 'pgboss_render_fair_test', renderConcurrency: 1 });
    try {
      for (let i = 0; i < 5; i++) {
        await jobs.enqueue('render-post', { companyId: t.company.id, postId: as[i]!.id }, { singletonKey: as[i]!.id });
        await jobs.enqueue('render-post', { companyId: c.id, postId: cs[i]!.id }, { singletonKey: cs[i]!.id });
      }
      await jobs.start(t.deps);
      await waitFor(() => order.length >= 1 && pendingRenders() >= 1, 20_000);
      // Both batches are backlogged; B (no batch) and A (its own batch waiting) ask for a preview.
      previewsAsked = order.length;
      const previews = [
        previewDesign({ companyId: b.id }, t.deps, DESIGN, { userId: 'someone-of-b', render: fakeDrawer(order) as never }),
        previewDesign(t.scope, t.deps, DESIGN, { userId: 'someone-of-a', render: async (o) => fakeDrawer(order)({ ...o, postId: 'A-preview' }) }),
      ];
      const done = await Promise.all(previews);
      expect(done.map((d) => d.ok)).toEqual([true, true]);
      await waitFor(async () => (await t.prisma.post.count({ where: { renderStatus: 'ok' } })) === 10, 60_000);
    } finally {
      await jobs.stop();
    }
    // Between the moment the previews were asked for and each preview's drawing, no company had more than one turn.
    for (const name of ['preview', 'A-preview']) {
      const at = order.indexOf(name);
      expect(at, `${name} drawn`).toBeGreaterThan(previewsAsked - 1);
      const between = order.slice(previewsAsked, at).map(companyOf);
      expect(between.length, `${name} after ${between.join(', ')}`).toBe(new Set(between).size);
    }
    expect(await t.prisma.post.count({ where: { renderStatus: 'ok' } })).toBe(10);
  }, 120_000);
});

describe('the preview routes', () => {
  it("answers 404 to a member of B asking for a preview of A's post, and draws nothing", async () => {
    const [post] = await postsOf(t.company.id, ['p1']);
    const order: string[] = [];
    engine.renderDesignBlock = fakeDrawer(order);
    const b = await t.makeCompany({ status: 'active' });
    const outsider = await t.createUser('admin', { company: b });
    const api = t.api(await t.asMember(outsider, b));
    const res = await api.post(`/api/posts/${post!.id}/own-design/preview`, { definition: { kind: 'statement' } });
    const missing = await api.post('/api/posts/00000000-0000-4000-8000-000000000000/own-design/preview', { definition: { kind: 'statement' } });
    expect([res.status, res.body.error]).toEqual([404, missing.body.error]);
    expect(missing.status).toBe(404);
    expect(order).toEqual([]);
    expect(pendingRenders()).toBe(0);
  });
});

describe('the one way to a render slot', () => {
  it('no code outside the render queue takes a render slot', () => {
    const src = path.dirname(fileURLToPath(import.meta.url));
    const appSrc = path.resolve(src, '..');
    const files = (fs.readdirSync(appSrc, { recursive: true }) as string[])
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.spec\.tsx?$/.test(f) && !f.includes('node_modules'));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter((f) => {
      const text = fs.readFileSync(path.join(appSrc, f), 'utf8');
      if (/\bwithPreviewSlot\b/.test(text)) return true;
      if (!/\bwithRenderSlot\b/.test(text)) return false;
      const base = path.basename(f);
      return base !== 'render-queue.ts' && base !== 'render-limit.ts';
    });
    expect(offenders).toEqual([]);
    // render-limit.ts only defines it; the queue is its one caller.
    const limit = fs.readFileSync(path.join(src, 'services', 'render-limit.ts'), 'utf8');
    expect(limit.match(/\bwithRenderSlot\s*[<(]/g)).toHaveLength(1);
  });
});
