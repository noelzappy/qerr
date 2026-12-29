// The startup from end to end: a company that staff approve sets itself up and drafts its first batch. The AI library is the real one,
// talking to a fake provider (it answers by the tool schema each step asks for) and reading a fake website through its own safe page reader;
// storage is the test app's memory storage; there is no Buffer call at all. Pictures are drawn by the engine with real Chrome, one at a
// time (the gate and every render run one after another). A second company sees none of it.
//
// The path: approved -> a provider and a budget -> a brand suggested from the website and saved -> a template set drafted from the website
// -> a look imported from the starter pack -> one occasion marked -> a fact and a picture added -> the drafted look published (the gate)
// and put in use -> a first batch drafted, drawn with the drafted look, and every post approved.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { aiImport } from './engine/root.js';
import { pipelineEngine } from './engine/pipeline.js';
import { handlerFor } from './jobs/handlers.js';
import { dbFor, forCompany } from './scope.js';
import { brandDirFor, resetBrandState, STATE_BRANDS_DIR } from './services/brand-settings.js';
import { connectLookRenderer } from './services/look-render.js';
import { setLookRenderer } from './services/looks.js';
import { seedStarterPack, STARTER_SLUG } from './services/packs.js';
import { createTestApp, type TestApp } from './testing.js';

type Json = Record<string, any>; // any: AI requests and answers are data

const fake = vi.hoisted(() => ({ steps: [] as string[], siteCalls: [] as string[], answerBatch: null as null | ((req: Json) => unknown) }));
const realCreateAI = (await aiImport<{ createAI: (options: unknown) => unknown }>()).createAI;
const reply = (input: unknown) => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input }], usage: { input_tokens: 2000, output_tokens: 400 }, stop_reason: 'tool_use' }), { status: 200, headers: { 'content-type': 'application/json' } });
const HOME = '<html><head><title>Kettle and Co</title><meta name="description" content="Tea blended by hand for slow mornings."><meta name="theme-color" content="#2F5BB7"><style>h1{color:#F0805F}</style></head><body><h1>Tea for slow mornings</h1><p>We blend tea by hand.</p></body></html>';
const SUGGESTION = { descriptor: 'A small tea shop that blends tea by hand.', tagline: 'Tea for slow mornings', voice: 'Warm and unhurried.', visualDirection: 'Calm blues, lots of space.', colours: { primary: '#2F5BB7', accent: '#F0805F' } };
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({
    createAI: (options: CreateAiOptions) => realCreateAI({
      ...options,
      sleep: async () => {},
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      pageTransport: async (u: URL) => { fake.siteCalls.push(u.href); return { status: 200, headers: new Headers({ 'content-type': 'text/html' }), body: new Response(HOME).body }; },
      fetch: async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        const c = body.messages[0].content;
        const text: string = Array.isArray(c) ? c.filter((p: Json) => p.type === 'text').map((p: Json) => p.text).join('\n') : c;
        const props = Object.keys(body.tools?.[0]?.input_schema?.properties ?? {});
        const drafter = /^(Pick|Adapt|Compose the (\w+) template)/.exec(text);
        if (drafter) {
          const step = drafter[1]!.startsWith('Compose') ? 'compose' : drafter[1]!.toLowerCase();
          fake.steps.push(`template:${step}`);
          if (step === 'pick') return reply({ ref: 'shipped:retail', why: 'Calm, like the shop.' });
          if (step === 'adapt') return reply({ why: 'The look already fits.' });
          const req = JSON.parse(text.split('\nREQUEST\n')[1]!);
          return reply({ why: `A calmer ${req.kind}.`, composition: { ...req.start, name: `AI ${req.kind}` } });
        }
        if (props.includes('descriptor')) { fake.steps.push('brand'); return reply(SUGGESTION); }
        if (props.includes('posts')) { fake.steps.push('batch'); return reply(fake.answerBatch!(body)); }
        throw new Error(`The fake provider got a request it does not know: ${props.join(',')}`);
      },
    } as never) as never,
  }),
}));

const KEY = 'sk-ant-SECRET-STARTUP-2468';
let t: TestApp;
let root: string;
const companies: string[] = [];
beforeAll(async () => {
  t = await createTestApp();
  await t.reset();
  resetBrandState();
  root = (await pipelineEngine()).root;
});
afterAll(async () => {
  setLookRenderer(null);
  resetBrandState();
  for (const id of companies) fs.rmSync(path.join(root, STATE_BRANDS_DIR, id), { recursive: true, force: true });
  await t?.close();
});

const LOGO = (f: string) => fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', f));
function upload(api: ReturnType<TestApp['api']>, url: string, name: string, body: Buffer) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(body)], name));
  return api.post(url, form);
}
// Runs the one queued job of `name` (the first one), as the worker would, and answers its payload.
async function runJob(name: string, match: (p: Json) => boolean = () => true): Promise<Json> {
  const at = t.jobs.enqueued.findIndex((j) => j.name === name && match(j.payload as Json));
  expect(at, `a queued ${name} job`).toBeGreaterThanOrEqual(0);
  const [job] = t.jobs.enqueued.splice(at, 1);
  await handlerFor(name as never)(t.deps, job!.payload as never);
  return job!.payload as Json;
}

let chromeAvailable = false;
try { chromeAvailable = !!(await pipelineEngine()).findChrome(); } catch { chromeAvailable = false; }

describe.skipIf(!chromeAvailable)('a new company, from approval to its first approved batch', () => {
  it('sets itself up with AI, drafts a batch drawn with its drafted look, and another company sees none of it', async () => {
    // ---- approved by staff ----
    const a = await t.makeCompany({ status: 'waiting', name: 'Kettle and Co' });
    companies.push(a.id);
    const owner = await t.createUser('owner', { company: a });
    const api = t.api(await t.asMember(owner, a));
    expect((await api.post('/api/templates/draft', { website: 'kettle.example' })).status).toBe(403);
    // what the staff panel's approval does: the company becomes active
    await t.prisma.company.update({ where: { id: a.id }, data: { status: 'active' } });
    const scope = { companyId: a.id };
    const db = dbFor(t.deps, scope);

    // ---- an AI provider and a budget ----
    expect((await api.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'claude-test-1', apiKey: KEY, tasks: ['draft'], inputPricePerMTok: 3, outputPricePerMTok: 15 })).status).toBe(201);
    expect((await api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 })).status).toBe(200);

    // ---- a brand suggested from the website, then saved with its logos ----
    const suggested = await api.post('/api/suggest/brand-from-site', { website: 'kettle.example' });
    expect(suggested.status, JSON.stringify(suggested.body)).toBe(200);
    expect(suggested.body).toMatchObject(SUGGESTION);
    const settings = (await api.get('/api/settings/brand')).body.settings as Json;
    const saved = await api.put('/api/settings/brand', {
      ...settings, name: 'Kettle and Co', website: 'kettle.example', timezone: 'Europe/London', country: 'GB',
      tagline: suggested.body.tagline, descriptor: suggested.body.descriptor, voice: suggested.body.voice, visualDirection: suggested.body.visualDirection,
      colours: { ...settings.colours, ...suggested.body.colours },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await upload(api, '/api/settings/brand/logo/full?wordmarkFrom=360&markGap=39', 'logo.png', LOGO('logo-full.png'))).status).toBe(200);
    expect((await upload(api, '/api/settings/brand/logo/mark', 'mark.png', LOGO('logo-mark.png'))).status).toBe(200);

    // ---- a template set drafted from the website (the gate with real Chrome, inside the job) ----
    connectLookRenderer(t.deps);
    const asked = await api.post('/api/templates/draft', { website: 'kettle.example' });
    expect(asked.status, JSON.stringify(asked.body)).toBe(202);
    await runJob('draft-template-set');
    const run = (await api.get(`/api/templates/draft/${asked.body.activityId}`)).body;
    expect(run.status, run.error).toBe('done');
    const drafted = run.result.look as { slug: string; name: string };
    expect(run.result.picked).toMatchObject({ from: 'shipped:retail' });
    expect(run.result.aiCompositions).toBeGreaterThan(0);
    const draftRow = await db.brandLook.findFirstOrThrow({ where: { slug: drafted.slug }, include: { compositions: true } });
    expect(draftRow.status).toBe('draft');
    expect(draftRow.compositions.some((c) => String((c.definition as Json).name).startsWith('AI '))).toBe(true);

    // ---- a look imported from the starter pack (a draft of the company's own, not in use) ----
    await seedStarterPack(t.deps);
    const starter = (await api.get('/api/packs')).body.packs.find((p: Json) => p.slug === STARTER_SLUG);
    expect(starter, 'the starter pack is listed').toBeTruthy();
    const version = (await api.get(`/api/packs/${STARTER_SLUG}/versions/${starter.version}`)).body.pack;
    const lookId = version.looks[0].id as string;
    const imported = await api.post(`/api/packs/${STARTER_SLUG}/versions/${version.version}/import`, { lookId });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect((await api.get('/api/packs/imports')).body.imports).toHaveLength(1);

    // ---- one occasion marked ----
    const year = new Date().getUTCFullYear() + 1;
    const marked = await api.post('/api/calendar/mark', { catalogueId: 'christmas' });
    expect(marked.status, JSON.stringify(marked.body)).toBe(201);
    const occasion = marked.body.entry as { id: string };

    // ---- a fact and a picture, confirmed ----
    const fact = (await api.post('/api/vault', { kind: 'fact', title: 'Blended by hand', body: 'Every blend is mixed by hand in small batches.', sourceNotes: 'Our own process' })).body.item as { id: string };
    expect((await api.post(`/api/vault/${fact.id}/confirm`)).status).toBe(200);
    // two more facts, so each post has one of its own (a fact's default rule wants 30 days between uses)
    const facts = [fact];
    for (const [title, body] of [['Loose leaf only', 'We sell loose leaf tea only, never bags.'], ['Open on Christmas Eve', 'The shop is open until noon on Christmas Eve.']]) {
      const item = (await api.post('/api/vault', { kind: 'fact', title, body, sourceNotes: 'Our own shop' })).body.item as { id: string };
      expect((await api.post(`/api/vault/${item.id}/confirm`)).status).toBe(200);
      facts.push(item);
    }
    const photo = (await api.post('/api/vault', { kind: 'photo', title: 'Tea leaves', body: 'Loose tea leaves in soft light.', licence: 'own', sourceNotes: 'Drawn by code for this test' })).body.item as { id: string };
    const png = await import(pathToFileURL(path.join(root, 'packages/engine/testlib/png.ts')).href);
    // a soft diagonal gradient drawn by code: no person, place or amount
    const picture: Buffer = png.pngBytes(1200, 1500, (x: number, y: number) => [60 + Math.round((x / 1200) * 80), 110 + Math.round((y / 1500) * 60), 90]);
    const filed = await upload(api, `/api/vault/${photo.id}/file`, 'leaves.png', picture);
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    expect((await api.post(`/api/vault/${photo.id}/confirm`)).status).toBe(200);

    // ---- the drafted look published (its gate) and put in use ----
    const published = await api.post(`/api/settings/looks/${drafted.slug}/publish`);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body.look.status).toBe('ready');
    expect((await api.put('/api/settings/looks/active', { ref: `own:${drafted.slug}` })).status).toBe(200);
    expect((await api.get('/api/setup')).body.steps.templates).toMatchObject({ done: true, ownActive: true });
    // the Templates page: "In use" names the drafted look and what it was based on, for every role; "Library" lists the starter pack
    // and the company's one import
    const editorApi = t.api(await t.asMember(await t.createUser('editor', { company: a }), a));
    const inUse = await editorApi.get('/api/looks/in-use');
    expect(inUse.status).toBe(200);
    expect(inUse.body.look).toMatchObject({ ref: `own:${drafted.slug}`, source: 'own', name: drafted.name, status: 'ready', pack: null, basedOn: { ref: 'shipped:retail' } });
    expect((inUse.body.look.compositions as Json[]).some((c) => String(c.name).startsWith('AI '))).toBe(true);
    expect(JSON.stringify(inUse.body)).not.toContain('"definition"');
    const library = (await editorApi.get('/api/packs')).body.packs as Json[];
    expect(library.some((p) => p.slug === STARTER_SLUG && p.starter === true)).toBe(true);
    const imports = (await editorApi.get('/api/packs/imports')).body.imports as Json[];
    expect(imports).toHaveLength(1);
    expect(imports[0]).toMatchObject({ pack: { slug: STARTER_SLUG } });
    // an editor sees the page but cannot import or draft
    expect((await editorApi.post(`/api/packs/${STARTER_SLUG}/versions/${version.version}/import`, { lookId })).status).toBe(403);
    expect((await editorApi.post('/api/templates/draft', { website: 'kettle.example' })).status).toBe(403);

    // ---- a first batch drafted, drawn with the drafted look, and approved ----
    fake.answerBatch = () => ({
      plan: 'One post about how the tea is made, one with the picture, one for Christmas.',
      posts: [
        { id: '01-by-hand', date: `${year}-12-03`, title: 'Blended by hand', caption: 'We mix each tea ourselves, a small batch at a time.\n\n#KettleAndCo', design: { template: 'post', kind: 'statement', headline: 'Blended *by hand*' }, sources: [fact.id] },
        { id: '02-leaves', date: `${year}-12-10`, title: 'Loose leaves', caption: 'Loose leaf tea only, never bags.\n\n#KettleAndCo', design: { template: 'post', kind: 'photo', image: `vault:${photo.id}`, headline: 'Loose leaves, *slow mornings*' }, sources: [facts[1]!.id], imageReason: 'Loose tea leaves, matching a post about how the tea is made.' },
        { id: '03-christmas', date: `${year}-12-22`, title: 'A slow Christmas', caption: 'A pot of tea for a slow Christmas morning. The shop is open until noon on Christmas Eve.\n\n#KettleAndCo', design: { template: 'post', kind: 'statement', headline: 'A slow *Christmas* morning' }, sources: [facts[2]!.id], calendarEntryId: occasion.id },
      ],
    });
    const brief = await api.post('/api/batches/ai-draft', { count: 3, periodStart: `${year}-12-01`, periodEnd: `${year}-12-31`, channels: ['instagram'], calendarEntryIds: [occasion.id] });
    expect(brief.status, JSON.stringify(brief.body)).toBe(202);
    await runJob('draft-batch');
    const draftRun = await db.activityRun.findUniqueOrThrow({ where: { id: brief.body.activityId } });
    expect(draftRun.status, draftRun.error ?? '').toBe('done');
    const batch = await db.batch.findFirstOrThrow({ include: { posts: { orderBy: { position: 'asc' } } } });
    expect(batch.posts.map((p) => p.postKey)).toEqual(['01-by-hand', '02-leaves', '03-christmas']);
    expect(batch.posts.find((p) => p.postKey === '03-christmas')!.calendarEntryId).toBe(occasion.id);

    // every render with real Chrome, one after another; the brand folder each one draws with names the drafted look
    const engine = await pipelineEngine();
    const drawnWith: string[] = [];
    const real = engine.renderDesignBlock.bind(engine);
    const spy = vi.spyOn(engine, 'renderDesignBlock').mockImplementation(async (o) => { drawnWith.push(String(o.brandDir)); return real(o); });
    try {
      for (const p of batch.posts) await runJob('render-post', (payload) => payload.postId === p.id);
    } finally {
      spy.mockRestore();
    }
    expect(drawnWith).toHaveLength(3);
    for (const dir of new Set(drawnWith)) {
      const brandJson = JSON.parse(fs.readFileSync(path.join(root, dir, 'brand.json'), 'utf8')) as Json;
      const active = (brandJson.looks as Json[]).find((l) => l.id === brandJson.style.direction)!;
      expect(active.name).toBe(drafted.name);
      expect((active.compositions as Json[]).some((c) => String(c.name).startsWith('AI '))).toBe(true);
    }
    const out = path.join(root, 'out', 'startup-e2e');
    fs.mkdirSync(out, { recursive: true });
    for (const p of await db.post.findMany({ where: { batchId: batch.id }, orderBy: { position: 'asc' } })) {
      expect(p.renderStatus, p.renderError ?? '').toBe('ok');
      const media = (p.media as unknown as Array<{ key: string; source: string; rel: string }>).filter((m) => m.source === 'render');
      expect(media.length).toBeGreaterThan(0);
      // kept for a person to look at (out/ is ignored by git)
      for (const m of media) fs.writeFileSync(path.join(out, `${p.postKey}-${path.basename(m.rel)}`), await t.storage.getObject(m.key));
      const approved = await api.post(`/api/posts/${p.id}/approve`);
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    }
    expect(await db.post.count({ where: { batchId: batch.id, status: 'approved' } })).toBe(3);
    expect(fake.steps).toEqual(expect.arrayContaining(['brand', 'template:pick', 'template:compose', 'batch']));
    expect(fake.siteCalls.every((u) => u === 'https://kettle.example/')).toBe(true);
    // every AI call is the company's, and no key is stored anywhere a person reads
    const calls = await db.aiCall.findMany();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.companyId === a.id)).toBe(true);
    expect(JSON.stringify(await db.activityRun.findMany()) + JSON.stringify(await db.auditLog.findMany())).not.toContain(KEY);

    // ---- a second company sees none of it ----
    const b = await t.makeCompany({ name: 'Globex Garden' });
    companies.push(b.id);
    const bApi = t.api(await t.asMember(await t.createUser('owner', { company: b }), b));
    const theirInUse = (await bApi.get('/api/looks/in-use')).body;
    expect(JSON.stringify(theirInUse)).not.toContain(drafted.slug);
    expect(JSON.stringify(theirInUse)).not.toContain(drafted.name);
    const theirLooks = (await bApi.get('/api/settings/looks')).body;
    expect(JSON.stringify(theirLooks)).not.toContain(drafted.slug);
    expect((await bApi.get(`/api/settings/looks/own:${drafted.slug}`)).status).toBe(404);
    expect((await bApi.post(`/api/settings/looks/${drafted.slug}/publish`)).status).toBe(404);
    expect((await bApi.get(`/api/templates/draft/${asked.body.activityId}`)).status).toBe(404);
    expect((await bApi.get('/api/packs/imports')).body.imports).toEqual([]);
    expect((await bApi.get('/api/vault')).body.items).toEqual([]);
    expect((await bApi.get(`/api/vault/${photo.id}`)).status).toBe(404);
    expect((await bApi.get(`/api/vault/${photo.id}/file-url`)).status).toBe(404);
    expect((await bApi.get(`/api/calendar/${occasion.id}`)).status).toBe(404);
    expect((await bApi.get('/api/batches')).body.batches).toEqual([]);
    expect((await bApi.get(`/api/batches/${batch.id}`)).status).toBe(404);
    expect((await bApi.post(`/api/posts/${batch.posts[0]!.id}/approve`)).status).toBe(404);
    for (const model of ['brandLook', 'vaultItem', 'calendarEntry', 'batch', 'post', 'aiCall', 'activityRun'] as const) {
      expect(await (forCompany(t.prisma, b.id)[model] as unknown as { count(): Promise<number> }).count(), model).toBe(0);
    }
    // B saves a brand of its own: its folder is its own (under state/brands/<B>/), never A's, and neither holds the other's brand or look
    const bSettings = (await bApi.get('/api/settings/brand')).body.settings as Json;
    expect((await bApi.put('/api/settings/brand', { ...bSettings, name: 'Globex Garden', website: 'globex.example', timezone: 'Europe/London' })).status).toBe(200);
    const aDir = (await brandDirFor(t.deps, scope)).dir;
    const bDir = (await brandDirFor(t.deps, { companyId: b.id })).dir;
    expect(bDir.startsWith(path.join(STATE_BRANDS_DIR, b.id))).toBe(true);
    expect(aDir.startsWith(path.join(STATE_BRANDS_DIR, a.id))).toBe(true);
    const aBrand = fs.readFileSync(path.join(root, aDir, 'brand.json'), 'utf8');
    const bBrand = fs.readFileSync(path.join(root, bDir, 'brand.json'), 'utf8');
    expect(bBrand).toContain('Globex Garden');
    expect(bBrand).not.toContain('Kettle and Co');
    expect(bBrand).not.toContain(drafted.name);
    expect(aBrand).not.toContain('Globex Garden');
  }, 900_000);
});
