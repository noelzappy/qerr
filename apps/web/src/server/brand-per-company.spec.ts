// Each company has its own brand, written out under state/brands/<companyId>/<hash>/ and handed to the engine per call. Two companies
// rendering one after the other each draw with their own brand; BRAND_DIR is never written; one company never sees another's logo.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { brandInfoFor } from './brand.js';
import { pipelineEngine, type PipelineEngine } from './engine/pipeline.js';
import { dbFor, forCompany, type CompanyScope } from './scope.js';
import { seedCompany } from './seed.js';
import { BRAND_FOLDER_GRACE_MS, BrandUnavailable, brandDirFor, brandSettingsSchema, currentSettings, resetBrandState, STATE_BRANDS_DIR, type BrandSettings } from './services/brand-settings.js';
import { renderPost } from './services/render.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

let t: TestApp;
let root: string;
const made: string[] = [];
beforeAll(async () => {
  t = await createTestApp();
  root = (await pipelineEngine()).root;
});
afterAll(async () => {
  resetBrandState();
  for (const id of made) fs.rmSync(path.join(root, STATE_BRANDS_DIR, id), { recursive: true, force: true });
  await t.close();
});
beforeEach(async () => {
  await t.reset();
  resetBrandState();
});

const LOGO = (pack: string, f: string) => fs.readFileSync(path.join(root, 'brands', pack, 'logos', f));
const settings = (name: string, primary: string, accent: string): BrandSettings => brandSettingsSchema.parse({
  ...currentSettings(null), name, website: `${name.toLowerCase().replace(/[^a-z]/g, '')}.example`, timezone: 'Europe/Berlin',
  colours: { ...currentSettings(null).colours, primary, accent },
});
const A_SETTINGS = settings('Globex Garden', '#2E7D32', '#F9A825');
const B_SETTINGS = settings('Initech Bakery', '#8E2A1A', '#2A4D8E');

function upload(api: ReturnType<TestApp['api']>, url: string, name: string, body: Buffer) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(body)], name));
  return api.post(url, form);
}

// A company with an admin signed in to it.
async function company(name: string): Promise<{ c: TestCompany; scope: CompanyScope; api: ReturnType<TestApp['api']>; bytes: (url: string) => Promise<Buffer> }> {
  const c = await t.makeCompany({ name });
  made.push(c.id);
  const admin = await t.createUser('admin', { company: c });
  const cookie = await t.asMember(admin, c);
  const bytes = async (url: string) => Buffer.from(await (await t.app.request(url, { headers: { cookie } })).arrayBuffer());
  return { c, scope: { companyId: c.id }, api: t.api(cookie), bytes };
}

async function saveBrand(api: ReturnType<TestApp['api']>, s: BrandSettings, logos: string) {
  expect((await api.put('/api/settings/brand', s)).status).toBe(200);
  expect((await upload(api, '/api/settings/brand/logo/full?wordmarkFrom=360&markGap=39', 'logo.png', LOGO(logos, 'logo-full.png'))).status).toBe(200);
  expect((await upload(api, '/api/settings/brand/logo/mark', 'mark.png', LOGO(logos, 'logo-mark.png'))).status).toBe(200);
}

// A post of the company's own, in a batch of its own, ready to render.
async function postOf(c: TestCompany, design: Record<string, unknown>) {
  const db = forCompany(t.prisma, c.id);
  const owner = await t.createUser('editor', { company: c });
  const batch = await db.batch.create({ data: { companyId: c.id, name: `b-${c.id.slice(0, 6)}`, title: 'Batch', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['instagram'], status: 'draft', ownerId: owner.id } });
  return db.post.create({ data: { companyId: c.id, batchId: batch.id, postKey: 'p1', position: 0, title: 'Post', date: '2027-06-01', time: '09:00', caption: 'Hello', networks: {}, design: design as object, media: [], renderStatus: 'queued', sources: [], warnings: [], status: 'draft' } });
}

const brandJson = (dir: string) => JSON.parse(fs.readFileSync(path.join(root, dir, 'brand.json'), 'utf8'));

describe('the brand per company', () => {
  it('writes each company its own folder under state/brands/<companyId>/, and never touches BRAND_DIR', async () => {
    const before = process.env.BRAND_DIR;
    const a = await company('A'), b = await company('B');
    await saveBrand(a.api, A_SETTINGS, 'demo');
    await saveBrand(b.api, B_SETTINGS, 'pennyhive');
    const sa = await brandDirFor(t.deps, a.scope), sb = await brandDirFor(t.deps, b.scope);
    expect(sa.dir).toMatch(new RegExp(`^state/brands/${a.c.id}/[0-9a-f]{16}$`));
    expect(sb.dir).toMatch(new RegExp(`^state/brands/${b.c.id}/[0-9a-f]{16}$`));
    expect(brandJson(sa.dir).name).toBe('Globex Garden');
    expect(brandJson(sb.dir).name).toBe('Initech Bakery');
    expect(brandJson(sa.dir).logos.mark).toBe(`${sa.dir}/logos/logo-mark.png`);
    expect(brandInfoFor(sb).name).toBe('Initech Bakery');
    expect(process.env.BRAND_DIR).toBe(before);
  });

  it('draws a company with no saved brand with the configured pack, read-only, and says so in Settings, Brand', async () => {
    const a = await company('A');
    const state = await brandDirFor(t.deps, a.scope);
    expect(state).toMatchObject({ dir: 'brands/demo', source: 'pack' });
    const view = (await a.api.get('/api/settings/brand')).body;
    expect(view.saved).toBe(false);
    expect(view.drawnWith).toEqual({ source: 'pack', pack: 'brands/demo' });
    await a.api.put('/api/settings/brand', A_SETTINGS);
    expect((await a.api.get('/api/settings/brand')).body.drawnWith).toEqual({ source: 'database', pack: null });
    // nothing was written into the pack itself
    expect(fs.existsSync(path.join(root, 'brands', 'demo', 'logos', 'logo-full.png'))).toBe(true);
    expect(brandJson('brands/demo').name).toBe('Acme Savings');
  });

  it('reuses the folder for a save that changes nothing, and removes an older folder only after the grace period', async () => {
    const a = await company('A');
    await a.api.put('/api/settings/brand', A_SETTINGS);
    const first = (await brandDirFor(t.deps, a.scope)).dir;
    await a.api.put('/api/settings/brand', { ...A_SETTINGS, tagline: 'A new line.' });
    const second = (await brandDirFor(t.deps, a.scope)).dir;
    expect(second).not.toBe(first);
    // within the grace period the older folder stays (a render may still be drawing with it)
    expect(fs.existsSync(path.join(root, first))).toBe(true);
    const old = new Date(Date.now() - BRAND_FOLDER_GRACE_MS - 60_000);
    fs.utimesSync(path.join(root, first), old, old);
    // the same settings saved again: the same folder, and the aged one is gone
    await a.api.put('/api/settings/brand', { ...A_SETTINGS, tagline: 'A new line.' });
    expect((await brandDirFor(t.deps, a.scope)).dir).toBe(second);
    expect(fs.existsSync(path.join(root, first))).toBe(false);
    expect(fs.existsSync(path.join(root, second, 'brand.json'))).toBe(true);
  });

  it('gives two companies asking at the same moment each its own brand', async () => {
    const a = await company('A'), b = await company('B');
    await a.api.put('/api/settings/brand', A_SETTINGS);
    await b.api.put('/api/settings/brand', B_SETTINGS);
    resetBrandState();
    for (let round = 0; round < 3; round += 1) {
      const [sa, sb, sa2, sb2] = await Promise.all([brandDirFor(t.deps, a.scope), brandDirFor(t.deps, b.scope), brandDirFor(t.deps, a.scope), brandDirFor(t.deps, b.scope)]);
      for (const s of [sa, sa2]) expect(brandJson(s.dir).name).toBe('Globex Garden');
      for (const s of [sb, sb2]) expect(brandJson(s.dir).name).toBe('Initech Bakery');
      expect(sa.dir.startsWith(`state/brands/${a.c.id}/`)).toBe(true);
      expect(sb.dir.startsWith(`state/brands/${b.c.id}/`)).toBe(true);
      resetBrandState();
    }
  });

  it('keeps another company\'s folders when one company writes its own', async () => {
    const a = await company('A'), b = await company('B');
    await b.api.put('/api/settings/brand', B_SETTINGS);
    const bDir = (await brandDirFor(t.deps, b.scope)).dir;
    const old = new Date(Date.now() - BRAND_FOLDER_GRACE_MS - 60_000);
    fs.utimesSync(path.join(root, bDir), old, old);
    await a.api.put('/api/settings/brand', A_SETTINGS);
    await brandDirFor(t.deps, a.scope);
    expect(fs.existsSync(path.join(root, bDir, 'brand.json'))).toBe(true);
  });
});

describe('a brand that cannot be written', () => {
  it('leaves the company its own last good folder, or the configured pack, never another company\'s', async () => {
    const a = await company('A'), b = await company('B');
    await saveBrand(a.api, A_SETTINGS, 'tallyho');
    await saveBrand(b.api, B_SETTINGS, 'pennyhive');
    const aDir = (await brandDirFor(t.deps, a.scope)).dir;
    const bDir = (await brandDirFor(t.deps, b.scope)).dir;
    // B's stored logos cannot be read any more, and B's brand changed: its new folder cannot be written
    const real = t.storage.getObject.bind(t.storage);
    const spy = vi.spyOn(t.storage, 'getObject').mockImplementation(async (key: string) => {
      if (key.startsWith(`${b.c.id}/`)) throw new Error('storage is down');
      return real(key);
    });
    try {
      await forCompany(t.prisma, b.c.id).brandProfile.update({ where: { companyId: b.c.id }, data: { settings: { ...B_SETTINGS, tagline: 'Changed.' } as object } });
      // A writes first (the last to write, before B fails)
      await a.api.put('/api/settings/brand', { ...A_SETTINGS, tagline: 'A changed too.' });
      const aNow = (await brandDirFor(t.deps, a.scope)).dir;
      expect(aNow).not.toBe(aDir);
      const failed = await brandDirFor(t.deps, b.scope);
      expect(failed.dir).toBe(bDir);
      expect(brandInfoFor(failed).name).toBe('Initech Bakery');
      // B's frame, post kinds and time zone are B's own
      expect((await b.api.get('/api/brand')).body).toMatchObject({ name: 'Initech Bakery' });
      // with no last good folder (a fresh process), B is refused: a company with a saved brand is never drawn, drafted or approved
      // with another brand, A's or the demo pack (deliberate change, review I1: this used to answer brands/demo)
      resetBrandState();
      await brandDirFor(t.deps, a.scope);
      await expect(brandDirFor(t.deps, b.scope)).rejects.toThrow(/This company's saved brand could not be read or written out/);
      await expect(brandDirFor(t.deps, b.scope)).rejects.toBeInstanceOf(BrandUnavailable);
      // a render of B's post fails with that reason, and nothing is drawn
      const post = await postOf(b.c, { template: 'post', kind: 'statement', headline: 'Hello' });
      await renderPost(t.deps, { companyId: b.c.id, postId: post.id });
      const row = await forCompany(t.prisma, b.c.id).post.findUnique({ where: { id: post.id } });
      expect(row).toMatchObject({ renderStatus: 'failed', media: [] });
      expect(row!.renderError).toMatch(/saved brand could not be read or written out/);
      // approval refuses, and the frame and the logo show no brand rather than another
      const approve = await b.api.post(`/api/posts/${post.id}/approve`, {});
      expect(approve.status).toBe(409);
      expect(approve.body.error).toMatch(/This company's saved brand could not be read or written out/);
      expect((await b.api.get('/api/brand')).status).toBe(409);
      expect((await b.api.get('/api/brand/logo-mark.png')).status).toBe(404);
      // Settings, Brand still opens, so the brand can be fixed there, and says why nothing is drawn
      const view = await b.api.get('/api/settings/brand');
      expect(view.status).toBe(200);
      expect(view.body.drawnWith).toMatchObject({ source: 'unavailable' });
      // A is untouched
      expect((await brandDirFor(t.deps, a.scope)).dir).toBe(aNow);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a last good folder that is gone', () => {
  it('is not handed out when the brand cannot be written: the company is refused instead', async () => {
    const b = await company('B');
    await saveBrand(b.api, B_SETTINGS, 'pennyhive');
    const bDir = (await brandDirFor(t.deps, b.scope)).dir;
    // another process removed the folder (after the grace period), then storage went down and the brand changed
    fs.rmSync(path.join(root, bDir), { recursive: true, force: true });
    const real = t.storage.getObject.bind(t.storage);
    const spy = vi.spyOn(t.storage, 'getObject').mockImplementation(async (key: string) => {
      if (key.startsWith(`${b.c.id}/`)) throw new Error('storage is down');
      return real(key);
    });
    try {
      await forCompany(t.prisma, b.c.id).brandProfile.update({ where: { companyId: b.c.id }, data: { settings: { ...B_SETTINGS, tagline: 'Changed.' } as object } });
      await expect(brandDirFor(t.deps, b.scope)).rejects.toBeInstanceOf(BrandUnavailable);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a company saving its first brand', () => {
  it('is refused, not drawn with the demo pack it drew with before, when that brand cannot be written out', async () => {
    const b = await company('B');
    // never saved: the demo pack, now cached for B
    expect(await brandDirFor(t.deps, b.scope)).toMatchObject({ dir: 'brands/demo', source: 'pack' });
    expect((await b.api.get('/api/brand')).body).toMatchObject({ name: 'Acme Savings', source: 'pack' });
    // B's stored files cannot be read back while it saves its first brand (no restart in between)
    const real = t.storage.getObject.bind(t.storage);
    const spy = vi.spyOn(t.storage, 'getObject').mockImplementation(async (key: string) => {
      if (key.startsWith(`${b.c.id}/`)) throw new Error('storage is down');
      return real(key);
    });
    try {
      // its first saved brand, logos included (as an import writes it in one go), lands without the cached demo state being touched
      await forCompany(t.prisma, b.c.id).brandProfile.create({ data: {
        companyId: b.c.id, settings: B_SETTINGS as object, logoFullKey: `${b.c.id}/brand/full.png`, logoFullWidth: 720, logoFullHeight: 160, logoMarkKey: `${b.c.id}/brand/mark.png`,
      } });
      await expect(brandDirFor(t.deps, b.scope)).rejects.toBeInstanceOf(BrandUnavailable);
      expect((await b.api.get('/api/brand')).status).toBe(409);
      expect((await b.api.get('/api/settings/brand')).body.drawnWith).toMatchObject({ source: 'unavailable' });
    } finally {
      spy.mockRestore();
    }
    // once storage answers (here: the logos are really there), B draws with its own brand
    await t.storage.putObject(`${b.c.id}/brand/full.png`, LOGO('pennyhive', 'logo-full.png'), 'image/png');
    await t.storage.putObject(`${b.c.id}/brand/mark.png`, LOGO('pennyhive', 'logo-mark.png'), 'image/png');
    expect(brandInfoFor(await brandDirFor(t.deps, b.scope)).name).toBe('Initech Bakery');
  });
});

describe('a request made just after a save, while a write from before it is still running', () => {
  it('gets the saved brand, not the folder the earlier write was making', async () => {
    const a = await company('A');
    await saveBrand(a.api, A_SETTINGS, 'pennyhive');
    resetBrandState();
    // The first write stalls reading the logos (a slow store), after it has read the brand as it was.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let stalled!: () => void;
    const reading = new Promise<void>((r) => { stalled = r; });
    const real = t.storage.getObject.bind(t.storage);
    const spy = vi.spyOn(t.storage, 'getObject').mockImplementation(async (key: string) => {
      stalled();
      await gate;
      return real(key);
    });
    try {
      const before = brandDirFor(t.deps, a.scope);
      await reading;
      // the save lands while that write is still running
      await forCompany(t.prisma, a.c.id).brandProfile.update({ where: { companyId: a.c.id }, data: { settings: { ...A_SETTINGS, name: 'Globex Saved' } as object } });
      const after = brandDirFor(t.deps, a.scope);
      release();
      expect(brandJson((await before).dir).name).toBe('Globex Garden');
      expect(brandJson((await after).dir).name).toBe('Globex Saved');
      expect(brandJson((await brandDirFor(t.deps, a.scope)).dir).name).toBe('Globex Saved');
    } finally {
      release();
      spy.mockRestore();
    }
  });
});

describe('a request made just after a first save, while a read of the unsaved brand is still running', () => {
  it('gets the saved brand, not the demo pack the earlier read chose', async () => {
    const a = await company('A');
    resetBrandState();
    // The first read stalls just after it found no saved brand (a slow database).
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let stalled!: () => void;
    const reading = new Promise<void>((r) => { stalled = r; });
    const profiles = dbFor(t.deps, a.scope).brandProfile;
    const read = profiles.findUnique.bind(profiles);
    const spy = vi.spyOn(profiles, 'findUnique').mockImplementationOnce((async (args: never) => {
      const row = await read(args);
      stalled();
      await gate;
      return row;
    }) as never);
    try {
      const before = brandDirFor(t.deps, a.scope);
      await reading;
      // the company's first save lands while that read is still running
      await forCompany(t.prisma, a.c.id).brandProfile.create({ data: { companyId: a.c.id, settings: { ...A_SETTINGS, name: 'Globex First' } as object } });
      const after = brandDirFor(t.deps, a.scope);
      release();
      expect((await before).source).toBe('pack');
      const state = await after;
      expect(state.source).toBe('database');
      expect(brandJson(state.dir).name).toBe('Globex First');
    } finally {
      release();
      spy.mockRestore();
    }
  });
});

describe('post kinds per company', () => {
  it('answers each company with its own look, interleaved with the other company\'s brand writes', async () => {
    const a = await company('A'), b = await company('B');
    await a.api.put('/api/settings/brand', A_SETTINGS);
    await b.api.put('/api/settings/brand', B_SETTINGS);
    expect((await a.api.post('/api/settings/looks/duplicate', { source: 'shipped:retail', slug: 'house', name: 'A house look' })).status).toBe(201);
    expect((await a.api.post('/api/settings/looks/house/publish')).status).toBe(200);
    expect((await a.api.put('/api/settings/looks/active', { ref: 'own:house' })).status).toBe(200);
    for (let i = 0; i < 2; i += 1) {
      const [ka, kb] = await Promise.all([a.api.get('/api/posts/post-kinds'), b.api.get('/api/posts/post-kinds')]);
      expect(ka.body.direction).toBe('house');
      expect(kb.body.direction).not.toBe('house');
      expect(JSON.stringify(kb.body)).not.toContain('A house look');
      resetBrandState();
    }
  });
});

describe('what the web app shows', () => {
  it('/api/app holds the app name and no brand', async () => {
    const a = await company('A');
    await saveBrand(a.api, A_SETTINGS, 'demo');
    for (const res of [await t.api().get('/api/app'), await a.api.get('/api/app')]) {
      expect(res.status).toBe(200);
      expect(Object.keys(res.body)).toEqual(['appName']);
      expect(JSON.stringify(res.body)).not.toContain('Globex');
    }
  });

  it('serves the company brand and its logo to its members only; signed out there is none', async () => {
    const a = await company('A'), b = await company('B');
    await saveBrand(a.api, A_SETTINGS, 'tallyho');
    const brand = await a.api.get('/api/brand');
    expect(brand.body).toMatchObject({ name: 'Globex Garden', timezone: 'Europe/Berlin', source: 'database' });
    expect(brand.body.logo).toMatch(/^\/api\/brand\/logo-mark\.png\?v=[0-9a-f]{16}$/);
    const mark = await a.api.get('/api/brand/logo-mark.png');
    expect(mark.status).toBe(200);
    expect(mark.headers.get('content-type')).toBe('image/png');
    expect((await a.bytes('/api/brand/logo-mark.png')).equals(LOGO('tallyho', 'logo-mark.png'))).toBe(true);

    // B has saved no brand: it gets the example pack's name and mark, never A's
    expect((await b.api.get('/api/brand')).body).toMatchObject({ name: 'Acme Savings', source: 'pack' });
    const bPack = await b.bytes('/api/brand/logo-mark.png');
    expect(bPack.equals(LOGO('demo', 'logo-mark.png'))).toBe(true);
    expect(bPack.equals(LOGO('tallyho', 'logo-mark.png'))).toBe(false);
    // B with a saved brand and no logo yet: no logo at all
    await b.api.put('/api/settings/brand', B_SETTINGS);
    expect((await b.api.get('/api/brand')).body).toMatchObject({ name: 'Initech Bakery', logo: null });
    expect((await b.api.get('/api/brand/logo-mark.png')).status).toBe(404);
    // B with its own logo gets its own
    await saveBrand(b.api, B_SETTINGS, 'pennyhive');
    expect((await b.bytes('/api/brand/logo-mark.png')).equals(LOGO('pennyhive', 'logo-mark.png'))).toBe(true);

    // signed out: no company's brand or logo at all
    expect((await t.api().get('/api/brand')).status).toBe(401);
    expect((await t.api().get('/api/brand/logo-mark.png')).status).toBe(401);
    const oldPath = await t.app.request('/brand/logo-mark.png');
    expect(oldPath.headers.get('content-type') ?? '').not.toContain('image/png');
    // a waiting company gets nothing either
    const waiting = await t.makeCompany({ status: 'waiting' });
    const w = await t.createUser('editor', { company: waiting });
    expect((await t.api(await t.asMember(w, waiting)).get('/api/brand')).status).toBe(403);
  });
});

describe('seeding one company', () => {
  it('imports the pack into the named company only', async () => {
    const a = await company('A'), b = await company('B');
    const lines: string[] = [];
    const counts = await seedCompany(t.deps, a.scope, 'brands/pennyhive', {}, (event) => { lines.push(event); });
    expect(counts).toMatchObject({ brand: 1 });
    expect(counts!.vault).toBeGreaterThan(0);
    expect(await forCompany(t.prisma, a.c.id).vaultItem.count()).toBe(counts!.vault);
    expect(brandInfoFor(await brandDirFor(t.deps, a.scope)).name).toBe('Pennyhive');
    expect(await forCompany(t.prisma, b.c.id).vaultItem.count()).toBe(0);
    expect(await forCompany(t.prisma, b.c.id).brandProfile.count()).toBe(0);
    expect((await brandDirFor(t.deps, b.scope)).source).toBe('pack');
    // a second run changes nothing
    expect(await seedCompany(t.deps, a.scope, 'brands/pennyhive', {}, () => {})).toMatchObject({ brand: 0, vault: 0 });
    await expect(seedCompany(t.deps, a.scope, '../etc', {}, () => {})).rejects.toThrow(/brands\/<name>/);
  });
});

let chrome = false;
try { chrome = !!(await pipelineEngine()).findChrome(); } catch { chrome = false; }

describe.skipIf(!chrome)('two companies rendering, one at a time', () => {
  it('draws each post with its own company\'s brand, interleaved, and leaves BRAND_DIR alone', async () => {
    expect(process.env.RENDER_CONCURRENCY ?? '1').toBe('1');
    const before = process.env.BRAND_DIR;
    const a = await company('A'), b = await company('B');
    await saveBrand(a.api, A_SETTINGS, 'demo');
    await saveBrand(b.api, B_SETTINGS, 'pennyhive');
    const design = { template: 'post', kind: 'figure', big: '1,200+', unit: 'loaves baked', sub: 'Every one of them by hand this year.' };
    const pa = await postOf(a.c, design), pb = await postOf(b.c, design);

    // what each render was drawn with: the name in the brand folder the engine was given
    const engine = await pipelineEngine() as PipelineEngine;
    const real = engine.renderDesignBlock;
    const drawn: string[] = [];
    engine.renderDesignBlock = async (o) => { drawn.push(brandJson(o.brandDir).name); return real(o); };
    try {
      await renderPost(t.deps, { companyId: a.c.id, postId: pa.id });
      await renderPost(t.deps, { companyId: b.c.id, postId: pb.id });
      await renderPost(t.deps, { companyId: a.c.id, postId: pa.id });
    } finally {
      engine.renderDesignBlock = real;
    }
    expect(drawn).toEqual(['Globex Garden', 'Initech Bakery', 'Globex Garden']);
    for (const [c, p] of [[a.c, pa], [b.c, pb]] as const) {
      const row = await forCompany(t.prisma, c.id).post.findUnique({ where: { id: p.id } });
      expect(row?.renderStatus, row?.renderError ?? '').toBe('ok');
      expect((row!.media as Array<{ key: string }>).every((m) => m.key.startsWith(`${c.id}/`))).toBe(true);
    }
    expect(process.env.BRAND_DIR).toBe(before);
  }, 180_000);
});
