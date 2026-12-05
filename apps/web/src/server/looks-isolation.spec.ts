// Looks, their designs, series, design references and previews stay inside their company. Company A has its own look (and a series and a
// design reference); a member of company B may not read, copy, change, publish, activate or preview any of it by slug or by id: each answers
// 404, the same as a look that does not exist. The AI (the designer and the suggestions) is handed B's own brand pack, never A's.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { pipelineEngine } from './engine/pipeline.js';
import { forCompany, scopeOf } from './scope.js';
import { brandDirFor, currentSettings, resetBrandState } from './services/brand-settings.js';
import { runRedesign } from './services/ai-design.js';
import { resetLookLogs, setLookRenderer } from './services/looks.js';
import { seedBatch } from './testing-batches.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

const fake = vi.hoisted(() => ({ calls: [] as Array<{ task: string; input: any }>, meanwhile: null as null | (() => Promise<unknown>) }));
// Another company's request that runs while B's AI call is being set up (here: while B's AI settings are read), as on a busy server.
vi.mock('./services/ai-config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/ai-config.js')>();
  return { ...real, getAiConfig: async (...args: Parameters<typeof real.getAiConfig>) => { await fake.meanwhile?.(); return real.getAiConfig(...args); } };
});
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({
    createAI: (_options: CreateAiOptions) => ({
      designBatch: async (input: any) => { fake.calls.push({ task: 'design', input }); return { results: input.posts.map((p: any) => ({ id: p.id, composition: null, reasons: ['kept'], tries: 1 })), notes: {} }; },
      suggestBrandFromSite: async (input: any) => { fake.calls.push({ task: 'site', input }); return { suggestion: { tagline: 'A line' }, source: { url: 'https://example.test/' }, notes: {} }; },
    }),
  }),
}));

let t: TestApp;
let root: string;
beforeAll(async () => { t = await createTestApp(); root = (await pipelineEngine()).root; });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); resetLookLogs(); fake.calls.length = 0; fake.meanwhile = null; });
afterEach(() => { setLookRenderer(null); vi.restoreAllMocks(); });

const BASE = '/api/settings/looks';
type Api = ReturnType<TestApp['api']>;
// A saved brand with its logos in storage (the demo pack's pictures), so it can be drawn and designed with.
async function saveBrand(company: Pick<TestCompany, 'id'>) {
  const full = `${company.id}/brand/full.png`, mark = `${company.id}/brand/mark.png`;
  await t.storage.putObject(full, fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', 'logo-full.png')), 'image/png');
  await t.storage.putObject(mark, fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', 'logo-mark.png')), 'image/png');
  return forCompany(t.prisma, company.id).brandProfile.create({ data: {
    companyId: company.id, settings: currentSettings(null) as object, logoFullKey: full, logoFullWidth: 720, logoFullHeight: 160, logoMarkKey: mark,
  } });
}

// Company A (t.company) with its own published look "house", in use, and company B with a saved brand of its own.
async function twoCompanies() {
  const aApi = t.api(await t.signIn(await t.createUser('admin')));
  await saveBrand(t.company);
  const made = await aApi.post(`${BASE}/duplicate`, { source: 'shipped:retail', slug: 'house', name: 'A house look' });
  expect(made.status).toBe(201);
  expect((await aApi.post(`${BASE}/house/publish`)).status).toBe(200);
  expect((await aApi.put(`${BASE}/active`, { ref: 'own:house' })).status).toBe(200);
  const look = (await aApi.get(`${BASE}/own:house`)).body.look;
  const b = await t.makeCompany({ name: 'Company B' });
  const bAdmin = await t.createUser('admin', { company: b });
  const bApi = t.api(await t.asMember(bAdmin, b));
  await saveBrand(b);
  return { aApi, bApi, b, bAdmin, look: look as { id: string; slug: string; compositions: Array<{ id: string; kind: string }> } };
}
const expectMissing = (res: { status: number; body: any }) => {
  expect(res.status).toBe(404);
  expect(JSON.stringify(res.body)).not.toContain('A house look');
};

describe('another company\'s own look', () => {
  it('is invisible to B by slug: read, copy, change, publish, gate, remove and activate answer 404', async () => {
    const { bApi } = await twoCompanies();
    const list = (await bApi.get(BASE)).body;
    expect(list.own).toEqual([]);
    expect(list.activeRef).toBe('shipped:clean');
    expectMissing(await bApi.get(`${BASE}/own:house`));
    expectMissing(await bApi.post(`${BASE}/duplicate`, { source: 'own:house', slug: 'stolen' }));
    expectMissing(await bApi.put(`${BASE}/house/settings`, { definition: { name: 'Taken' } }));
    expectMissing(await bApi.post(`${BASE}/house/publish`));
    expectMissing(await bApi.post(`${BASE}/house/gate`));
    expectMissing(await bApi.post(`${BASE}/house/compositions/blank`, { kind: 'statement' }));
    expectMissing(await bApi.put(`${BASE}/active`, { ref: 'own:house' }));
    expectMissing(await bApi.post(`${BASE}/add-design/plan`, { source: 'own:house', kind: 'statement', index: 0 }));
    expectMissing(await bApi.post(`${BASE}/add-design`, { source: 'own:house', kind: 'statement', index: 0, copy: true }));
    expectMissing(await bApi.delete(`${BASE}/house`));
    // B's look stays the shipped one, and A's look is untouched
    expect((await forCompany(t.prisma, (await t.prisma.company.findFirstOrThrow({ where: { name: 'Company B' } })).id).brandProfile.findFirstOrThrow()).activeLookRef).toBe('shipped:clean');
    const a = await t.db.brandLook.findFirstOrThrow({ where: { slug: 'house' } });
    expect(a).toMatchObject({ name: 'A house look', status: 'ready' });
    expect(await t.prisma.brandLook.count()).toBe(1);
  });

  it('is invisible to B by composition id, even under a look of B\'s own', async () => {
    const { bApi, look } = await twoCompanies();
    const theirs = look.compositions.find((c) => c.kind === 'statement')!.id;
    expect((await bApi.post(`${BASE}/duplicate`, { source: 'shipped:clean', slug: 'mine' })).status).toBe(201);
    for (const slug of ['house', 'mine']) {
      expectMissing(await bApi.post(`${BASE}/${slug}/compositions/${theirs}/validate`, { definition: { kind: 'statement' } }));
      expectMissing(await bApi.put(`${BASE}/${slug}/compositions/${theirs}/draft`, { definition: { kind: 'statement' } }));
      expectMissing(await bApi.delete(`${BASE}/${slug}/compositions/${theirs}/draft`));
      expectMissing(await bApi.post(`${BASE}/${slug}/compositions/${theirs}/publish`));
      expectMissing(await bApi.patch(`${BASE}/${slug}/compositions/${theirs}`, { enabled: false }));
      expectMissing(await bApi.delete(`${BASE}/${slug}/compositions/${theirs}`));
    }
    const row = await t.db.brandLookComposition.findUniqueOrThrow({ where: { id: theirs } });
    expect(row).toMatchObject({ enabled: true, draft: null });
  });

  it('is never drawn for B: previews of it answer 404 and the renderer is not called', async () => {
    const { bApi } = await twoCompanies();
    const drawn: unknown[] = [];
    setLookRenderer({
      preview: async (req) => { drawn.push(req); return { samples: [] }; },
      previewComposition: async (req) => { drawn.push(req); return { rects: [] }; },
      designSamples: async (req) => { drawn.push(req); return { designs: [] }; },
    });
    expectMissing(await bApi.post(`${BASE}/preview`, { ref: 'own:house' }));
    expectMissing(await bApi.post(`${BASE}/preview-design`, { ref: 'own:house', kind: 'statement', index: 0 }));
    expect(drawn).toEqual([]);
    // B's own design samples draw B's look in use, never A's
    const samples = await bApi.get('/api/looks/designs/statement');
    expect(samples.body.ref).toBe('shipped:clean');
    expect(drawn).toHaveLength(1);
    expect((drawn[0] as { scope: { companyId: string }; look: { id: string } })).toMatchObject({ look: { id: 'clean' } });
    expect((drawn[0] as { scope: { companyId: string } }).scope.companyId).not.toBe(t.company.id);
  });

  it('leaves B free to make a look with the same slug, and each company keeps its own', async () => {
    const { aApi, bApi } = await twoCompanies();
    const res = await bApi.post(`${BASE}/duplicate`, { source: 'shipped:clean', slug: 'house', name: 'B house look' });
    expect(res.status).toBe(201);
    expect(res.body.look.slug).toBe('house');
    expect((await bApi.get(`${BASE}/own:house`)).body.look.name).toBe('B house look');
    expect((await aApi.get(`${BASE}/own:house`)).body.look.name).toBe('A house look');
    expect((await bApi.post(`${BASE}/house/publish`)).status).toBe(200);
    expect((await bApi.put(`${BASE}/active`, { ref: 'own:house' })).status).toBe(200);
    expect((await bApi.get('/api/looks/brief')).body.look).toMatchObject({ ref: 'own:house', name: 'B house look' });
    expect((await aApi.get('/api/looks/brief')).body.look).toMatchObject({ ref: 'own:house', name: 'A house look' });
  });

  it('is not drawn for B even when B\'s stored active reference names A\'s slug', async () => {
    const { bApi, b } = await twoCompanies();
    await forCompany(t.prisma, b.id).brandProfile.update({ where: { companyId: b.id }, data: { activeLookRef: 'own:house' } });
    expect((await bApi.get('/api/looks/brief')).body.look).toBeNull();
    expect((await bApi.get('/api/settings/series')).body.look).toBeNull();
  });
});

describe('another company\'s series and design references', () => {
  it('are invisible to B: lists hold none of A\'s, and changing or removing one by id answers 404', async () => {
    const { aApi, bApi } = await twoCompanies();
    const series = await aApi.post('/api/settings/series', { name: 'Tip of the week', kind: 'statement', cadence: 'weekly' });
    expect(series.status).toBe(201);
    const ref = await t.db.designReference.create({ data: { companyId: t.company.id, fileKey: `${t.company.id}/brand/references/a.png`, fileName: 'a.png', contentType: 'image/png', size: 10, note: 'A likes this', status: 'ready', brief: 'A brief of A' } });

    expect((await bApi.get('/api/settings/series')).body.series).toEqual([]);
    expect((await bApi.get('/api/series')).body.series).toEqual([]);
    for (const res of [await bApi.patch(`/api/settings/series/${series.body.series.id}`, { name: 'Taken' }), await bApi.delete(`/api/settings/series/${series.body.series.id}`)]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('Tip of the week');
    }
    // B may name a series the same
    expect((await bApi.post('/api/settings/series', { name: 'Tip of the week', kind: 'statement', cadence: 'weekly' })).status).toBe(201);

    expect((await bApi.get('/api/settings/brand/references')).body.references).toEqual([]);
    for (const res of [
      await bApi.patch(`/api/settings/brand/references/${ref.id}`, { note: 'Taken' }),
      await bApi.post(`/api/settings/brand/references/${ref.id}/analyse`),
      await bApi.get(`/api/settings/brand/references/${ref.id}/proposal`),
      await bApi.post(`/api/settings/brand/references/${ref.id}/apply`),
      await bApi.delete(`/api/settings/brand/references/${ref.id}`),
    ]) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('A likes this');
    }
    expect(await t.db.designReference.findUniqueOrThrow({ where: { id: ref.id } })).toMatchObject({ note: 'A likes this', status: 'ready' });
    expect((await t.db.brandSeries.findFirstOrThrow()).name).toBe('Tip of the week');
  });
});

describe('the AI for B', () => {
  const brandIn = (dir: string) => JSON.parse(fs.readFileSync(path.join(root, dir, 'brand.json'), 'utf8')) as { looks?: Array<{ id: string; name: string }>; style?: { direction?: string } };
  // B, with an AI provider and a budget, is the test company here; A (another company) has its own look in use, and A's brand is written
  // while B's AI call is being set up.
  async function bWithAi() {
    const bAdmin = await t.createUser('admin');
    const bApi = t.api(await t.signIn(bAdmin));
    await saveBrand(t.company);
    expect((await bApi.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'm', apiKey: `sk-ant-${'FAKE'.repeat(6)}`, tasks: ['draft'], inputPricePerMTok: 3, outputPricePerMTok: 15 })).status).toBe(201);
    expect((await bApi.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 })).status).toBe(200);
    const a = await t.makeCompany({ name: 'Company A' });
    const aApi = t.api(await t.asMember(await t.createUser('admin', { company: a }), a));
    await saveBrand(a);
    expect((await aApi.post(`${BASE}/duplicate`, { source: 'shipped:retail', slug: 'house', name: 'A house look' })).status).toBe(201);
    expect((await aApi.post(`${BASE}/house/publish`)).status).toBe(200);
    expect((await aApi.put(`${BASE}/active`, { ref: 'own:house' })).status).toBe(200);
    expect((await aApi.get('/api/looks/brief')).body.look).toMatchObject({ ref: 'own:house' });
    // A's brand is written again while B's AI call is being set up
    fake.meanwhile = () => brandDirFor(t.deps, scopeOf(a.id));
    return { bAdmin, bApi };
  }
  const notA = (dir: string) => {
    const brand = brandIn(dir);
    expect(JSON.stringify(brand)).not.toContain('A house look');
    expect(brand.style?.direction).toBe('clean');
    expect((brand.looks ?? []).map((l) => l.id)).toEqual(['clean']);
  };

  it('the designer is given B\'s brand and look, never A\'s', async () => {
    const { bAdmin } = await bWithAi();
    const { batch } = await seedBatch(t, bAdmin, { posts: [{ key: 'one', design: { template: 'post', kind: 'statement', headline: 'Save a *little*', sub: 'One line.' } }] });
    await runRedesign(t.deps, { companyId: t.company.id, batchId: batch.id, actorId: bAdmin.id });
    const call = fake.calls.find((c) => c.task === 'design');
    expect(call).toBeDefined();
    notA(call!.input.brandDir);
  });

  it('the brand suggestions read B\'s brand, never A\'s', async () => {
    const { bApi } = await bWithAi();
    const res = await bApi.post('/api/suggest/brand-from-site', { website: 'https://example.test/' });
    expect(res.status).toBe(200);
    notA(fake.calls.find((c) => c.task === 'site')!.input.brandDir);
  });
});
