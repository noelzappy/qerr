// The files of a template pack in every place the app draws a look (services/pack-files.ts): the company's folder carries the active look's
// pack files (state/brands/<companyId>/<hash>/pack-files/<sha>.<ext>, listed in brand.json packFiles, verified by sha), a look preview or a
// pack `try` copies the drawn look's files into its own run, and render-post draws from the company folder. Every copy is read from storage
// through packStorage and checked against its sha; nothing is written to storage, and a refusal names the pack, never the storage key.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { engineImport } from './engine/root.js';
import { pipelineEngine } from './engine/pipeline.js';
import type { CompanyScope } from './scope.js';
import { brandDirFor, brandSettingsSchema, BrandUnavailable, currentSettings, resetBrandState, STATE_BRANDS_DIR, type BrandSettings } from './services/brand-settings.js';
import { connectLookRenderer } from './services/look-render.js';
import { setLookRenderer } from './services/looks.js';
import { renderPost } from './services/render.js';
import { seedBatch } from './testing-batches.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

type Json = Record<string, any>; // any: pack documents and looks are data
type Api = ReturnType<TestApp['api']>;
const pe = await engineImport<{ shippedPack(): Json; packHash(doc: Json): string }>('design/pack');

let t: TestApp;
let root: string;
let PICTURE: Buffer;
let SHA: string;
const made: string[] = [];
// Pictures the Chrome tests drew, kept for a person to look at (out/ is ignored by git).
const LOOK_AT = () => path.join(root, 'out', 'pack-files-spec');
beforeAll(async () => {
  t = await createTestApp();
  root = (await pipelineEngine()).root;
  const png = await import(pathToFileURL(path.join(root, 'packages/engine/testlib/png.ts')).href);
  // a transparent picture drawn by code: a deep teal disc on nothing
  PICTURE = png.pngBytes(240, 240, (x: number, y: number) => ((x - 120) ** 2 + (y - 120) ** 2 < 100 ** 2 ? [20, 90, 100, 255] : [0, 0, 0, 0]), { alpha: true });
  SHA = createHash('sha256').update(PICTURE).digest('hex');
});
afterAll(async () => {
  resetBrandState();
  for (const id of made) fs.rmSync(path.join(root, STATE_BRANDS_DIR, id), { recursive: true, force: true });
  await t.close();
});
beforeEach(async () => { await t.reset(); resetBrandState(); });
afterEach(() => setLookRenderer(null));

// ---- a pack whose Clean look places its own picture on every statement design ----

const PACK_NAME = 'Dots pack';
function packDoc(): Json {
  const d = structuredClone(pe.shippedPack());
  d.slug = 'dots-pack';
  d.name = PACK_NAME;
  d.description = 'A look that places a picture the pack carries';
  d.looks = d.looks.filter((l: Json) => l.id === 'clean');
  delete d.rules;
  for (const c of d.looks[0].compositions) if (c.kind === 'statement') c.elements.push({ type: 'graphic', ref: `pack:${SHA}`, at: 'bottom-right', size: 's' });
  d.files = [{ sha256: SHA, kind: 'picture', name: 'disc.png', mediaType: 'image/png', licence: 'own-drawn', source: 'Drawn by code for the tests', credit: '', data: PICTURE.toString('base64') }];
  return d;
}
// What the staff app publishes, written here: the pack row, the version (manifest without bytes) and the file in storage.
async function publishPack(): Promise<{ key: string }> {
  const doc = packDoc();
  const pack = await t.prisma.pack.create({ data: { slug: doc.slug, name: doc.name, description: doc.description, status: 'listed' } });
  const manifest = { ...doc, files: doc.files.map(({ data: _d, ...f }: Json) => f) };
  const v = await t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash: pe.packHash(doc), manifest, previews: [] } });
  const key = `packs/${pack.id}/1/files/${SHA}.png`;
  await t.storage.putObject(key, PICTURE, 'image/png');
  const f = doc.files[0];
  await t.prisma.packFile.create({ data: { versionId: v.id, sha256: SHA, kind: 'picture', name: f.name, mediaType: f.mediaType, size: PICTURE.length, licence: f.licence, source: f.source, credit: f.credit, storageKey: key } });
  return { key };
}

// ---- companies ----

const LOGO = (f: string) => fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', f));
const SETTINGS = (name: string): BrandSettings => brandSettingsSchema.parse({ ...currentSettings(null), name, website: `${name.toLowerCase().replace(/[^a-z]/g, '')}.example`, timezone: 'Europe/Berlin' });
function upload(api: Api, url: string, name: string, body: Buffer) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(body)], name));
  return api.post(url, form);
}
// A company with an admin signed in to it and its brand saved (with logos).
async function company(name: string): Promise<{ c: TestCompany; scope: CompanyScope; api: Api }> {
  const c = await t.makeCompany({ name });
  made.push(c.id);
  const admin = await t.createUser('admin', { company: c });
  const api = t.api(await t.asMember(admin, c));
  expect((await api.put('/api/settings/brand', SETTINGS(name))).status).toBe(200);
  expect((await upload(api, '/api/settings/brand/logo/full?wordmarkFrom=360&markGap=39', 'logo.png', LOGO('logo-full.png'))).status).toBe(200);
  expect((await upload(api, '/api/settings/brand/logo/mark', 'mark.png', LOGO('logo-mark.png'))).status).toBe(200);
  return { c, scope: { companyId: c.id }, api };
}

// The gate as validation alone (the stand-in draws nothing): an imported look is published through the app's own checks.
const standIn = () => setLookRenderer({
  preview: async (req) => ({ samples: req.kinds.map((kind) => ({ kind, ok: true, image: 'data:image/jpeg;base64,/9j/4AAQ', warnings: [] })) }),
  previewComposition: async () => ({ image: 'data:image/jpeg;base64,/9j/4AAQ', rects: [], warnings: [] }),
  gate: async (req) => req.targets.map(() => [{ name: 'render:sample', passed: true }]),
});
// Imports the pack's look as a draft of the company's own and publishes it; makes it the look in use when asked.
async function importLook(api: Api, opts: { activate: boolean }): Promise<string> {
  standIn();
  const res = await api.post('/api/packs/dots-pack/versions/1/import', { lookId: 'clean' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const slug = res.body.look.slug as string;
  const pub = await api.post(`/api/settings/looks/${slug}/publish`);
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  if (opts.activate) expect((await api.put('/api/settings/looks/active', { ref: `own:${slug}` })).status).toBe(200);
  setLookRenderer(null);
  return slug;
}
const brandJson = (dir: string): Json => JSON.parse(fs.readFileSync(path.join(root, dir, 'brand.json'), 'utf8'));
const storageKeys = () => [...t.storage.objects.keys()].sort();

describe('the company folder', () => {
  it('writes the active look\'s pack picture into pack-files/, lists it in brand.json, and writes nothing to storage', async () => {
    await publishPack();
    const a = await company('Globex Garden');
    const before = (await brandDirFor(t.deps, a.scope)).dir;
    expect(fs.existsSync(path.join(root, before, 'pack-files'))).toBe(false);
    const slug = await importLook(a.api, { activate: true });
    const keys = storageKeys();
    resetBrandState();
    const { dir } = await brandDirFor(t.deps, a.scope);
    expect(dir).not.toBe(before);
    expect(dir.startsWith(`${STATE_BRANDS_DIR}/${a.c.id}/`)).toBe(true);
    const file = `${dir}/pack-files/${SHA}.png`;
    expect(Buffer.compare(fs.readFileSync(path.join(root, file)), PICTURE)).toBe(0);
    expect(brandJson(dir).packFiles).toEqual([{ sha256: SHA, kind: 'picture', file }]);
    // the engine reads it through the brand's list alone, by its sha
    const pf = await engineImport<{ readPackFile(b: Json, sha: string, kind: string): { buf: Buffer } }>('design/pack-files');
    expect(Buffer.compare(pf.readPackFile({ ...brandJson(dir), root }, SHA, 'picture').buf, PICTURE)).toBe(0);
    // read only: nothing new in storage, nothing under the company's prefix or the vault
    expect(storageKeys()).toEqual(keys);
    expect(await t.prisma.vaultItem.count()).toBe(0);
    // the imported look reads as sound in the looks list (validated with its pack version's files)
    const list = await a.api.get('/api/settings/looks');
    expect(list.body.own.map((l: Json) => [l.slug, l.needsAttention])).toEqual([[slug, false]]);
    expect(list.body.activeRef).toBe(`own:${slug}`);
  });

  it('keeps one company\'s pack files out of another\'s folder', async () => {
    await publishPack();
    const a = await company('Globex Garden');
    const b = await company('Initech Bakery');
    await importLook(a.api, { activate: true });
    await importLook(b.api, { activate: false });
    resetBrandState();
    const da = (await brandDirFor(t.deps, a.scope)).dir;
    const db = (await brandDirFor(t.deps, b.scope)).dir;
    expect(brandJson(da).packFiles).toHaveLength(1);
    // B imported the look but uses its own (shipped) look: no pack file in its folder, and nothing of A's folder in B's brand
    expect(brandJson(db).packFiles).toBeUndefined();
    expect(fs.existsSync(path.join(root, db, 'pack-files'))).toBe(false);
    expect(JSON.stringify(brandJson(db))).not.toContain(a.c.id);
  });

  it('refuses a stored file whose bytes no longer match its sha, naming the pack and not the key; nothing is drawn with another brand', async () => {
    const { key } = await publishPack();
    const a = await company('Globex Garden');
    await importLook(a.api, { activate: true });
    resetBrandState();
    await t.storage.putObject(key, Buffer.concat([PICTURE, Buffer.from([0])]), 'image/png');
    const err = await brandDirFor(t.deps, a.scope).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(BrandUnavailable);
    const text = `${(err as Error).message} ${JSON.stringify((err as BrandUnavailable).details ?? null)}`;
    expect(text).toContain(PACK_NAME);
    expect(text).toContain(SHA.slice(0, 12));
    expect(text).not.toContain(key);
    expect(text).not.toContain('packs/');
    // the render job says the same and draws nothing
    const editor = await t.createUser('editor', { company: a.c });
    const { posts } = await seedBatch({ ...t, company: a.c, scope: a.scope, db: t.prisma } as never, editor, { posts: [{ key: 'p1', design: { template: 'post', kind: 'statement', headline: 'Fresh bread' }, renderStatus: 'queued', images: [] }] });
    await renderPost(t.deps, { companyId: a.c.id, postId: posts[0]!.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: posts[0]!.id } });
    expect(row.renderStatus).toBe('failed');
    expect(row.renderError).toContain(PACK_NAME);
    expect(row.renderError).not.toContain(key);
  });
});

describe('a copy of an imported look', () => {
  it('keeps drawing the pack version\'s files, but is not an import and is offered no update', async () => {
    await publishPack();
    const a = await company('Globex Garden');
    const slug = await importLook(a.api, { activate: false });
    const copy = await a.api.post('/api/settings/looks/duplicate', { source: `own:${slug}`, slug: 'my-dots', name: 'My dots' });
    expect(copy.status, JSON.stringify(copy.body)).toBe(201);
    expect(copy.body.look.needsAttention).toBe(false);
    const row = await t.prisma.brandLook.findFirstOrThrow({ where: { companyId: a.c.id, slug: 'my-dots' } });
    expect(row.packVersionId).not.toBeNull();
    expect(row.packLookId).toBeNull();
    expect((await a.api.get('/api/packs/imports')).body.imports.map((i: Json) => i.slug)).toEqual([slug]);
  });
});

describe('a look drawn outside the company folder (preview, try)', () => {
  it('refuses a preview whose pack file was changed in storage before any Chrome starts, naming the pack', async () => {
    const { key } = await publishPack();
    const a = await company('Globex Garden');
    const slug = await importLook(a.api, { activate: false });
    await t.storage.putObject(key, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png');
    connectLookRenderer(t.deps);
    const res = await a.api.post('/api/settings/looks/preview', { ref: `own:${slug}`, kinds: ['statement'] });
    expect(res.status).toBe(200);
    expect(res.body.samples[0]).toMatchObject({ kind: 'statement', ok: false });
    expect(res.body.samples[0].error).toContain(PACK_NAME);
    expect(JSON.stringify(res.body)).not.toContain(key);
    const tried = await a.api.post('/api/packs/dots-pack/versions/1/try', { lookId: 'clean', kinds: ['statement'] });
    expect(tried.body.samples[0].ok).toBe(false);
    expect(tried.body.samples[0].error).toContain(PACK_NAME);
  });

  it('does not keep a preview that failed because storage did not answer: the next preview reads the file again', async () => {
    const { key } = await publishPack();
    const a = await company('Globex Garden');
    const slug = await importLook(a.api, { activate: false });
    connectLookRenderer(t.deps);
    const get = t.storage.getObject.bind(t.storage);
    let failed = 0;
    const spy = vi.spyOn(t.storage, 'getObject').mockImplementation(async (k: string) => {
      if (k === key && !failed++) throw new Error('storage is down');
      return get(k);
    });
    let first;
    try {
      first = await a.api.post('/api/settings/looks/preview', { ref: `own:${slug}`, kinds: ['statement'] });
    } finally {
      spy.mockRestore();
    }
    expect(failed).toBe(1);
    expect(first!.body.samples[0]).toMatchObject({ kind: 'statement', ok: false });
    expect(first!.body.samples[0].error).toContain('cannot be read from storage');
    // The file changes in storage: a second preview reads it again (it is refused for its bytes now, not served from the cache).
    await t.storage.putObject(key, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png');
    const second = await a.api.post('/api/settings/looks/preview', { ref: `own:${slug}`, kinds: ['statement'] });
    expect(second.body.samples[0].ok).toBe(false);
    expect(second.body.samples[0].error).not.toContain('cannot be read from storage');
    expect(second.body.samples[0].error).toContain(PACK_NAME);
  });
});

// Real Chrome: a non-active imported look previewed, the pack look tried, and a post drawn with the active pack look. Each picture is
// kept under out/pack-files-spec/ so a person can look at it. Skipped without Chrome.
let chromeAvailable = false;
try { chromeAvailable = !!(await pipelineEngine()).findChrome(); } catch { chromeAvailable = false; }
describe.skipIf(!chromeAvailable)('drawn with real Chrome', () => {
  const keep = (name: string, dataUri: string) => {
    fs.mkdirSync(LOOK_AT(), { recursive: true });
    fs.writeFileSync(path.join(LOOK_AT(), name), Buffer.from(dataUri.replace(/^data:image\/jpeg;base64,/, ''), 'base64'));
  };
  const runsLeft = () => (fs.existsSync(path.join(root, 'out', 'look-render')) ? fs.readdirSync(path.join(root, 'out', 'look-render')) : []);

  it('previews a non-active imported look and tries the pack look with the company\'s brand, the picture copied into the run only', async () => {
    await publishPack();
    const a = await company('Globex Garden');
    const slug = await importLook(a.api, { activate: false });
    const dir = (await brandDirFor(t.deps, a.scope)).dir;
    expect(brandJson(dir).packFiles).toBeUndefined();
    connectLookRenderer(t.deps);
    const res = await a.api.post('/api/settings/looks/preview', { ref: `own:${slug}`, kinds: ['statement'] });
    expect(res.status).toBe(200);
    expect(res.body.samples[0].error ?? null).toBeNull();
    expect(res.body.samples[0].ok).toBe(true);
    keep('preview-statement.jpg', res.body.samples[0].image);
    const tried = await a.api.post('/api/packs/dots-pack/versions/1/try', { lookId: 'clean', kinds: ['statement'] });
    expect(tried.status).toBe(200);
    expect(tried.body.samples[0].ok).toBe(true);
    keep('try-statement.jpg', tried.body.samples[0].image);
    // the company folder is unchanged (the look is not active) and the run copies are gone
    expect(brandJson((await brandDirFor(t.deps, a.scope)).dir).packFiles).toBeUndefined();
    expect(runsLeft()).toEqual([]);
  }, 240_000);

  it('draws a post with the active pack look from the company folder', async () => {
    await publishPack();
    const a = await company('Globex Garden');
    await importLook(a.api, { activate: true });
    const editor = await t.createUser('editor', { company: a.c });
    const { posts } = await seedBatch({ ...t, company: a.c, scope: a.scope, db: t.prisma } as never, editor, { posts: [{ key: 'p1', design: { template: 'post', kind: 'statement', variant: 0, label: 'Workshop', headline: 'Bring your own *mugs* this week', sizes: ['feed'] }, renderStatus: 'queued', images: [] }] });
    await renderPost(t.deps, { companyId: a.c.id, postId: posts[0]!.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: posts[0]!.id } });
    expect(row.renderError).toBeNull();
    expect(row.renderStatus).toBe('ok');
    const media = row.media as unknown as Array<{ key: string; source: string }>;
    const rendered = media.filter((m) => m.source === 'render');
    expect(rendered.length).toBeGreaterThan(0);
    fs.mkdirSync(LOOK_AT(), { recursive: true });
    fs.writeFileSync(path.join(LOOK_AT(), 'post-statement.jpg'), await t.storage.getObject(rendered[0]!.key));
  }, 240_000);
});
