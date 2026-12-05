import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';
import { dbFor } from './scope.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { newVaultItemRules } from './services/rules.js';
import { setLookRenderer } from './services/looks.js';
import { renderPost } from './services/render.js';
import { withRenderSlot } from './services/render-limit.js';
import { addImage, seedBatch } from './testing-batches.js';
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

// The example batch the repository ships in batches/, so the file and the renderer cannot drift apart.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
// design/assets/... lives in the engine package.
const ENGINE_PACKAGE = path.join(REPO_ROOT, 'packages', 'engine');
const example = () => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'batches', 'example-editorial.json'), 'utf8'));
const runDirs = () => {
  const dir = path.join(root, 'out', 'app-render');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};
const PHOTO_DESIGN = { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/cocoa-pods.jpg' };

async function postWith(design: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) {
  const editor = await t.createUser('editor');
  const { batch, posts } = await seedBatch(t, editor, { posts: [{ key: 'p1', design, renderStatus: 'queued', images: [] }] });
  if (Object.keys(extra).length) await t.prisma.post.update({ where: { id: posts[0]!.id }, data: extra });
  return { editor, batch, post: posts[0]! };
}

describe('render job without Chrome', () => {
  afterEach(() => {
    delete process.env.CHROME_PATH;
  });

  it('marks a post with no design as not needing a render', async () => {
    const { post } = await postWith(undefined);
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderStatus).toBe('none');
  });

  it('ignores a removed post and an unknown id', async () => {
    const { post } = await postWith(PHOTO_DESIGN, { status: 'removed' });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    await renderPost(t.deps, { companyId: t.company.id, postId: '00000000-0000-4000-8000-000000000000' });
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderStatus).toBe('queued');
  });

  it('fails clearly for a design the engine rejects', async () => {
    const { post } = await postWith({ template: 'nonsense' });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderStatus).toBe('failed');
    expect(row.renderError).toContain('The design is not valid');
    expect(row.renderError).toContain('template must be post');
    expect(await t.prisma.auditLog.count({ where: { action: 'post.render.failed' } })).toBe(1);
  });

  it('refuses a design picture outside design/assets before Chrome is touched', async () => {
    const { post } = await postWith({ ...PHOTO_DESIGN, image: '../../etc/photo.jpg' });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderError).toContain('must be a file under design/assets/');
  });

  it('fails when a vault photo is missing or was deleted, and leaves no temporary files', async () => {
    const editor = await t.createUser('editor');
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Gone', body: '', status: 'confirmed', fileKey: 'vault/gone.jpg', fileName: 'gone.jpg', contentType: 'image/jpeg', size: 1, licence: 'own', deletedAt: new Date(), createdById: editor.id } });
    const { post } = await postWith({ ...PHOTO_DESIGN, vaultItemId: photo.id });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderError).toContain('was deleted or has no file');
    await t.prisma.post.update({ where: { id: post.id }, data: { design: { ...PHOTO_DESIGN, vaultItemId: '33333333-3333-4333-8333-333333333333' }, renderStatus: 'queued' } });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderError).toContain('that is not in the vault');
    expect(runDirs()).toEqual([]);
  });

  it('reports a missing Chrome as a failed render and cleans up after itself', async () => {
    process.env.CHROME_PATH = '/nonexistent/chrome';
    const { post } = await postWith(PHOTO_DESIGN);
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderStatus).toBe('failed');
    expect(row.renderError).toContain('Neither Google Chrome nor Chromium was found');
    expect(runDirs()).toEqual([]);
  });
});

describe('usage rules the design decides, before anything is drawn', () => {
  afterEach(() => { setLookRenderer(null); vi.restoreAllMocks(); resetBrandState(); });

  // The engine's drawing is watched: a design that breaks a rule must never reach it (no Chrome, no run folder).
  const watchDrawing = async () => vi.spyOn(await pipelineEngine(), 'renderDesignBlock');

  it('refuses a background-only picture drawn as the main picture, with the reason, and draws nothing', async () => {
    resetBrandState();
    const editor = await t.createUser('editor');
    await t.storage.putObject(`${t.company.id}/vault/t.jpg`, Buffer.from('x'), 'image/jpeg'); // never drawn: the rule refuses first
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Texture', body: '', status: 'confirmed', fileKey: `${t.company.id}/vault/t.jpg`, fileName: 't.jpg', contentType: 'image/jpeg', size: 1, licence: 'own', createdById: editor.id, placements: ['background'], rule: { create: { minGapDays: 30 } } } });
    const drawing = await watchDrawing();
    const { post } = await postWith({ ...PHOTO_DESIGN, vaultItemId: photo.id });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderStatus).toBe('failed');
    expect(row.renderError).toBe('The design breaks a usage rule: picture "Texture" may only be used as a background, not as the post\'s main picture');
    expect(drawing).not.toHaveBeenCalled();
    expect(runDirs()).toEqual([]);
  });

  // A copy of the shipped retail look made the brand's active look, its first statement design ("Stack") kept for holidays only. Its second
  // ("Mantra") does not take long words, so a post that names it with long words is drawn by Stack.
  async function holidayStack() {
    resetBrandState();
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    setLookRenderer({
      preview: async (req) => ({ samples: req.kinds.map((kind) => ({ kind, ok: true, image: 'data:image/jpeg;base64,/9j/4AAQ', warnings: [] })) }),
      previewComposition: async () => ({ image: 'data:image/jpeg;base64,/9j/4AAQ', rects: [], warnings: [] }),
      gate: async (req) => req.targets.map(() => [{ name: 'render:sample', passed: true }]),
    });
    await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: currentSettings(null) as object } });
    for (const [which, file] of [['full', 'logo-full.png'], ['mark', 'logo-mark.png']] as const) {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', file)))], file));
      expect((await admin.post(`/api/settings/brand/logo/${which}`, form)).status).toBe(200);
    }
    const look = (await admin.post('/api/settings/looks/duplicate', { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).body.look;
    expect((await admin.post('/api/settings/looks/mine/publish')).status).toBe(200);
    expect((await admin.put('/api/settings/looks/active', { ref: 'own:mine' })).status).toBe(200);
    setLookRenderer(null);
    const comps = look.compositions as Array<{ id: string; kind: string; name: string; definition: unknown }>;
    const stack = comps.find((c) => c.kind === 'statement' && c.name === 'Stack')!;
    const rule = await admin.patch(`/api/settings/looks/mine/compositions/${stack.id}/rule`, { when: 'occasions', occasionKinds: ['holiday'] });
    expect(rule.status, JSON.stringify(rule.body)).toBe(200);
    return { comps };
  }
  const HOLIDAY_ONLY = 'The design breaks a usage rule: template "Stack" is only for occasions you mark (any holiday), and this post names none';

  it('refuses a holiday-only design reached by falling back from the design the post names', async () => {
    await holidayStack();
    const drawing = await watchDrawing();
    const named = { template: 'post', kind: 'statement', variant: 1, headline: 'Fresh bread every single morning of the week for you all' };
    const { post } = await postWith(named);
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderError).toBe(HOLIDAY_ONLY);
    expect(drawing).not.toHaveBeenCalled();
    // the same post with words Mantra takes is drawn by Mantra, which has no such rule: the rule check lets it through to the drawing
    await t.prisma.post.update({ where: { id: post.id }, data: { design: { ...named, headline: 'Fresh bread, *every morning*' }, renderStatus: 'queued', renderError: null } });
    drawing.mockResolvedValue({ ok: false, files: [], warnings: [], notes: [], error: 'stand-in: not drawn' });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    expect(drawing).toHaveBeenCalledTimes(1);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderError).toBe('stand-in: not drawn');
  });

  it("refuses a post's own design whose fallback is a holiday-only design, though its own design could draw it", async () => {
    const { comps } = await holidayStack();
    const drawing = await watchDrawing();
    const mantra = comps.find((c) => c.kind === 'statement' && c.name === 'Mantra')!;
    const { post } = await postWith({ template: 'post', kind: 'statement', variant: 0, headline: 'Fresh bread, *every morning*', composition: mantra.definition });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderError).toBe(HOLIDAY_ONLY);
    expect(drawing).not.toHaveBeenCalled();
  });
});

// The render's final write is conditional on the post as it read it (its status and updatedAt): an approval or an upload that lands between
// that read and the write is never overwritten, and this render's own files are removed (nothing else). The drawing is a stand-in that
// writes one JPEG into the run; the person's change is made just before the render's write reaches the database.
describe('a post that changes while its images are written', () => {
  afterEach(() => { vi.restoreAllMocks(); resetBrandState(); });
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
  const STATEMENT = { template: 'post', kind: 'statement', headline: 'Fresh bread, *every morning*' };

  async function raced(change: (postId: string) => Promise<void>) {
    resetBrandState();
    const engine = await pipelineEngine();
    vi.spyOn(engine, 'renderDesignBlock').mockImplementation(async (o) => {
      const dir = path.join(root, String(o.outDir));
      fs.mkdirSync(dir, { recursive: true });
      const abs = path.join(dir, 'p1.jpg');
      fs.writeFileSync(abs, JPEG);
      return { ok: true, files: [{ abs, file: 'p1.jpg', size: 'feed', slide: 0 }], warnings: [], notes: [] } as never;
    });
    const { post } = await postWith(STATEMENT, { renderStatus: 'queued' });
    // the person's change lands right before the render's write: the first write to the post after the drawing
    const posts = dbFor(t.deps, t.scope).post;
    let fired = false;
    for (const method of ['update', 'updateMany'] as const) {
      const original = posts[method].bind(posts) as (a: never) => Promise<unknown>;
      vi.spyOn(posts, method).mockImplementation((async (args: never) => {
        if (!fired && (args as { data?: { renderStatus?: string } }).data?.renderStatus === 'ok') { fired = true; await change(post.id); }
        return original(args);
      }) as never);
    }
    const keysBefore = new Set(t.storage.objects.keys());
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    expect(fired).toBe(true);
    const made = [...t.storage.objects.keys()].filter((k) => !keysBefore.has(k));
    return { post, made, row: await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } }) };
  }

  it('keeps an approval made while the render wrote, drops the render\'s pictures and puts the post back in line', async () => {
    const approver = await t.createUser('owner');
    const { row, made } = await raced(async (id) => { await t.prisma.post.update({ where: { id }, data: { status: 'approved', approvedById: approver.id, approvedAt: new Date() } }); });
    expect(row.status).toBe('approved');
    expect(row.approvedById).toBe(approver.id);
    expect((row.media as unknown as Array<{ source: string }>).some((m) => m.source === 'render')).toBe(false);
    // the render's own file is gone from storage; nothing else was removed
    expect(made).toEqual([]);
    expect(row.renderStatus).toBe('queued');
    // and a new render of what the post holds now is in line
    expect(await t.prisma.activityRun.count({ where: { kind: 'render-post', postId: row.id, status: 'queued' } })).toBe(1);
    expect(await t.prisma.auditLog.count({ where: { action: 'post.render.done' } })).toBe(0);
    expect(runDirs()).toEqual([]);
  });

  it('keeps a picture uploaded while the render wrote, and its file', async () => {
    let uploaded: { key: string } | null = null;
    const { row, made } = await raced(async (id) => {
      const p = await t.prisma.post.findUniqueOrThrow({ where: { id } });
      uploaded = await addImage(t, p.batchId, p.postKey, 'hand.jpg');
      await t.prisma.post.update({ where: { id }, data: { media: [...(p.media as unknown as object[]), { ...uploaded, source: 'upload' }] as never } });
    });
    const media = row.media as unknown as Array<{ key: string; source: string }>;
    expect(media.map((m) => m.key)).toContain(uploaded!.key);
    expect(media.some((m) => m.source === 'render')).toBe(false);
    expect(t.storage.objects.has(uploaded!.key)).toBe(true);
    expect(made).toEqual([uploaded!.key]);
  });
});

describe('a render with no storage set up', () => {
  afterEach(() => { vi.restoreAllMocks(); resetBrandState(); });

  it('fails with "Storage is not set up yet", not as an unexpected error', async () => {
    resetBrandState();
    const engine = await pipelineEngine();
    vi.spyOn(engine, 'renderDesignBlock').mockImplementation(async (o) => {
      const dir = path.join(root, String(o.outDir));
      fs.mkdirSync(dir, { recursive: true });
      const abs = path.join(dir, 'p1.jpg');
      fs.writeFileSync(abs, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return { ok: true, files: [{ abs, file: 'p1.jpg', size: 'feed', slide: 0 }], warnings: [], notes: [] } as never;
    });
    vi.spyOn(t.storage, 'putObject').mockRejectedValue(new StorageNotConfiguredError());
    const { post } = await postWith({ template: 'post', kind: 'statement', headline: 'Fresh bread, *every morning*' });
    await renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderStatus).toBe('failed');
    expect(row.renderError).toBe(STORAGE_NOT_SET_UP);
    expect(runDirs()).toEqual([]);
  });
});

describe('one render at a time', () => {
  it('runs queued jobs one after another, even when one of them fails', async () => {
    const order: string[] = [];
    const job = (name: string, ms: number, fail = false) => withRenderSlot(async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
      if (fail) throw new Error('boom');
    });
    const results = await Promise.allSettled([job('a', 30), job('b', 5, true), job('c', 1)]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });
});

// The one test that drives real Chrome: the first post of the example batch (a seven-page carousel), with its cover
// picture taken from a vault photo so the copy-from-the-bucket step is exercised too. Skipped without Chrome or without
// the (git-ignored) pictures the design names.
const needsFiles = () => {
  const post = example().posts[0];
  const pictures = [...JSON.stringify(post.design).matchAll(/"image":\s*"([^"]+)"/g)].map((m) => m[1]!);
  return pictures.every((p) => fs.existsSync(path.join(ENGINE_PACKAGE, p)));
};
let chromeAvailable = false;
try {
  const e = await pipelineEngine();
  chromeAvailable = !!e.findChrome() && needsFiles();
} catch {
  chromeAvailable = false;
}

describe.skipIf(!chromeAvailable)('render job with real Chrome', () => {
  it('renders the example carousel into the private bucket, keeps hand uploads and replaces old renders', async () => {
    const design = structuredClone(example().posts[0].design);
    const coverFile = path.join(ENGINE_PACKAGE, design.pages[0].image);
    const photoBytes = fs.readFileSync(coverFile);
    const ext = path.extname(coverFile).toLowerCase(), coverType = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg';
    const editor = await t.createUser('editor');
    const photo = await t.db.vaultItem.create({
      data: { companyId: t.company.id, kind: 'photo', title: 'Cover', body: '', status: 'confirmed', fileKey: `${t.company.id}/vault/cover${ext}`, fileName: `cover${ext}`, contentType: coverType, size: photoBytes.length, licence: 'own', createdById: editor.id, ...(await newVaultItemRules('photo', 'photo')) },
    });
    await t.storage.putObject(`${t.company.id}/vault/cover${ext}`, photoBytes, coverType);
    design.pages[0].vaultItemId = photo.id;

    const { batch, posts } = await seedBatch(t, editor, { posts: [{ key: '01-savings-sense', design, renderStatus: 'queued', status: 'approved', images: ['hand.jpg'] }] });
    const old = await addImage(t, batch.id, '01-savings-sense', 'old.jpg');
    const kept = (posts[0]!.media as unknown as Array<Record<string, unknown>>)[0]!;
    await t.prisma.post.update({ where: { id: posts[0]!.id }, data: { media: [{ ...old, source: 'render', renderSize: 'feed', slide: 0 }, kept] as never } });

    await renderPost(t.deps, { companyId: t.company.id, postId: posts[0]!.id });

    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: posts[0]!.id } });
    expect(row.renderError).toBeNull();
    expect(row.renderStatus).toBe('ok');
    const media = row.media as unknown as Array<{ rel: string; key: string; sha256: string; size: number; source: string; renderSize?: string; slide?: number; contentType: string }>;
    const rendered = media.filter((m) => m.source === 'render');
    expect(rendered).toHaveLength(7);
    expect(rendered.map((m) => m.slide)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (const m of rendered) {
      expect(m.key).toMatch(new RegExp(`^${t.company.id}/renders/[A-Za-z0-9_-]{43}/${batch.id}/01-savings-sense/feed-${m.rel.replace(/\./g, '\\.')}$`));
      expect(m.contentType).toBe('image/jpeg');
      const bytes = await t.storage.getObject(m.key);
      expect(bytes[0]).toBe(0xff);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(m.sha256);
      expect(bytes.length).toBe(m.size);
    }
    expect(new Set(rendered.map((m) => m.key.split('/')[2])).size).toBe(rendered.length);
    // The hand upload stays; the old render is gone from the post and from the bucket.
    expect(media.filter((m) => m.source === 'upload').map((m) => m.rel)).toEqual(['hand.jpg']);
    expect(t.storage.objects.has(old.key)).toBe(false);
    expect([...t.storage.objects.keys()].every((k) => k.startsWith(`${t.company.id}/renders/`) || k.startsWith(`${t.company.id}/vault/`))).toBe(true);
    // New pictures are new content: the earlier approval no longer stands.
    expect(row.status).toBe('draft');
    expect(await t.prisma.auditLog.count({ where: { action: 'post.unapprove' } })).toBe(1);
    expect(await t.prisma.auditLog.count({ where: { action: 'post.render.done' } })).toBe(1);
    expect(runDirs()).toEqual([]);
  }, 240_000);
});
