// Drafting a template set from the company's website (services/template-draft.ts, routes/templates.ts, the draft-template-set job). The AI
// library is the real one, talking to a fake provider (answers by step: pick, adapt, compose) and reading a fake website through its own
// safe page reader; nothing leaves the process. The gate is the looks service's own (validation, then the renderer's checks), with a fake
// renderer whose checks fail the kinds a test names, so no Chrome is needed.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { aiImport, engineImport } from './engine/root.js';
import { handlerFor } from './jobs/handlers.js';
import { dbFor } from './scope.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { setLookRenderer, type GateCheck, type LookRenderer } from './services/looks.js';
import { seedStarterPack, STARTER_SLUG } from './services/packs.js';
import { candidateLooks } from './services/template-candidates.js';
import { draftName } from './services/template-draft.js';
import { createTestApp, type TestApp } from './testing.js';

type Json = Record<string, any>;
const fake = vi.hoisted(() => ({
  aiCalls: [] as Array<{ step: string; kind?: string; body: any }>,
  siteCalls: [] as string[],
  pick: 'shipped:clean',
  // the kinds whose AI composition the fake renderer fails (the look's own always passes)
  failKinds: new Set<string>(),
  // every kind fails, the look's own included
  failAll: false,
}));
const realCreateAI = (await aiImport<{ createAI: (options: unknown) => unknown }>()).createAI;
const answer = (input: unknown) => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input }], usage: { input_tokens: 2000, output_tokens: 400 }, stop_reason: 'tool_use' }), { status: 200, headers: { 'content-type': 'application/json' } });
const HOME = '<html><head><title>Kettle &amp; Co</title><meta name="description" content="Tea for slow mornings."><meta name="theme-color" content="#2E5E4E"></head><body><p>We blend tea by hand.</p></body></html>';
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
        const text: string = Array.isArray(c) ? c.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n') : c;
        const m = /^(Pick|Adapt|Compose the (\w+) template)/.exec(text);
        const step = m?.[1]!.startsWith('Compose') ? 'compose' : (m?.[1] ?? '?').toLowerCase();
        fake.aiCalls.push({ step, kind: m?.[2], body });
        if (step === 'pick') return answer({ ref: fake.pick, why: 'Calm, like the shop.' });
        if (step === 'adapt') return answer({ why: 'The look already fits.' });
        const req = JSON.parse(text.split('\nREQUEST\n')[1]!);
        return answer({ why: `A calmer ${req.kind}.`, composition: { ...req.start, name: `AI ${req.kind}` } });
      },
    } as never) as never,
  }),
}));

const KEY = 'sk-ant-SECRET-TEMPLATES-5150';
const LOOKS = (await engineImport<{ shippedLooks(): Record<string, Json> }>('design/directions/index')).shippedLooks();
const pe = await engineImport<{ shippedPack(): Json; packHash(doc: Json): string }>('design/pack');
const CLEAN = LOOKS.clean!;
const kindsOf = (look: Json): string[] => [...new Set<string>(look.compositions.map((c: Json) => c.kind))];
const firstOf = (look: Json, kind: string) => look.compositions.find((c: Json) => c.kind === kind);

// The renderer's checks: a target fails when its kind is named and its composition is the AI's (or every target, with failAll).
const renderer: LookRenderer = {
  preview: async () => ({ samples: [] }),
  gate: async ({ look, targets }) => targets.map((t): GateCheck[] => {
    const c = (look.compositions as Json[]).filter((x) => x.kind === t.kind)[t.index]!;
    const fail = fake.failAll || (fake.failKinds.has(t.kind) && String(c.name).startsWith('AI '));
    return [{ name: 'render', passed: !fail, ...(fail ? { message: 'stress copy: the words run off the page' } : {}) }];
  }),
};

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => {
  await t.reset();
  resetBrandState();
  setLookRenderer(renderer);
  fake.aiCalls.length = 0; fake.siteCalls.length = 0; fake.pick = 'shipped:clean'; fake.failKinds = new Set(); fake.failAll = false;
});
afterEach(() => setLookRenderer(null));

type Api = ReturnType<TestApp['api']>;
async function setup(opts: { provider?: boolean; budget?: number | null; brand?: boolean } = {}) {
  const admin = t.api(await t.signIn(await t.createUser('admin')));
  // Templates are drafted for the company's own saved brand, never for the example pack's.
  if (opts.brand !== false) expect((await admin.put('/api/settings/brand', { ...currentSettings(null), name: 'Kettle and Co', website: 'kettle.example' })).status).toBe(200);
  if (opts.provider !== false) expect((await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'm', apiKey: KEY, tasks: ['draft'], inputPricePerMTok: 3, outputPricePerMTok: 15 })).status).toBe(201);
  if (opts.budget !== null) await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: opts.budget ?? 5 });
  return admin;
}
// Asks for a draft and runs the queued job as the worker would; answers the run's status.
async function draft(api: Api, website = 'kettle.example') {
  const res = await api.post('/api/templates/draft', { website });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const at = t.jobs.enqueued.findIndex((j) => j.name === 'draft-template-set');
  const [job] = t.jobs.enqueued.splice(at, 1);
  await handlerFor('draft-template-set')(t.deps, job!.payload as never).catch(() => undefined);
  const status = await api.get(`/api/templates/draft/${res.body.activityId}`);
  expect(status.status).toBe(200);
  return status.body;
}

describe('drafting a template set from the website', () => {
  it('saves one own look, a draft named "<Company> draft" and not in use, each composition with its gate record; a failing kind keeps the look\'s own', async () => {
    const admin = await setup();
    fake.failKinds = new Set(['figure']);
    const activeBefore = (await admin.get('/api/settings/looks')).body.activeRef;
    const run = await draft(admin);
    expect(run.status, run.error).toBe('done');
    expect(fake.siteCalls).toEqual(['https://kettle.example/']);
    const looks = await dbFor(t.deps, t.scope).brandLook.findMany({ include: { compositions: { include: { rule: true } } } });
    expect(looks).toHaveLength(1);
    const look = looks[0]!;
    expect(look.name).toBe('Test company draft');
    expect(look.status).toBe('draft');
    expect(look.origin).toBe('ai-draft:shipped:clean');
    expect(look.packVersionId).toBeNull();
    expect((await admin.get('/api/settings/looks')).body.activeRef).toBe(activeBefore);
    expect(run.result.look).toEqual({ slug: look.slug, name: 'Test company draft' });
    // every composition carries the gate record of the whole set (createOwnLook keeps only the gate's own objects)
    expect(look.compositions).toHaveLength(CLEAN.compositions.length);
    for (const c of look.compositions) expect(c.gate, `${c.kind}/${c.position}`).not.toBeNull();
    for (const c of look.compositions) expect(c.rule).not.toBeNull();
    for (const kind of kindsOf(CLEAN)) {
      const first = look.compositions.find((c) => c.kind === kind && c.position === 0)!;
      const entry = run.result.kinds.find((k: Json) => k.kind === kind && k.index === 0);
      if (kind === 'figure') {
        // the look's own composition, unchanged, with the reason it was kept
        expect(first.definition).toEqual(firstOf(CLEAN, 'figure'));
        expect(entry.source).toBe('original');
        expect(entry.reasons.join(' ')).toMatch(/words run off the page/);
        expect((first.gate as Json).passed).toBe(true);
      } else {
        expect((first.definition as Json).name).toBe(`AI ${kind}`);
        expect(entry.source).toBe('ai');
        expect((first.gate as Json).passed).toBe(true);
      }
    }
    expect(run.result.aiCompositions).toBe(kindsOf(CLEAN).length - 1);
    expect(run.result.picked).toEqual({ from: 'shipped:clean', name: CLEAN.name });
    // the AI calls are the company's, with the run's id and the person who asked; no key anywhere in the run
    const calls = await dbFor(t.deps, t.scope).aiCall.findMany();
    expect(calls.filter((c) => c.kind === 'llm').length).toBe(fake.aiCalls.length);
    expect(calls.every((c) => c.companyId === t.company.id && c.runId && c.actorId)).toBe(true);
    expect(calls.some((c) => c.kind === 'fetch' && c.task === 'template-site')).toBe(true);
    const stored = await dbFor(t.deps, t.scope).activityRun.findFirstOrThrow({ where: { kind: 'draft-template-set' } });
    expect(JSON.stringify(stored)).not.toContain(KEY);
    expect(JSON.stringify(run)).not.toContain(KEY);
    expect(await dbFor(t.deps, t.scope).auditLog.count({ where: { action: 'ai.draft_template_set' } })).toBe(1);
  });

  it('saves nothing when no AI composition passes, and says why (the drafter\'s reasons)', async () => {
    const admin = await setup();
    fake.failKinds = new Set(kindsOf(CLEAN));
    const run = await draft(admin);
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/no template that passed its checks/);
    expect(run.error).toMatch(/statement: .*words run off the page/);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(0);
    expect(await dbFor(t.deps, t.scope).auditLog.count({ where: { action: 'ai.draft_template_set.failed' } })).toBe(1);
  });

  it('puts an AI composition back to the look\'s own when the gate of the whole set fails it', async () => {
    const admin = await setup();
    // the drafter's own check passes everything; the gate of the whole set (the second time each kind is drawn) fails quote
    let quoteChecks = 0;
    setLookRenderer({
      ...renderer,
      gate: async ({ look, targets }) => targets.map((tg): GateCheck[] => {
        const c = (look.compositions as Json[]).filter((x) => x.kind === tg.kind)[tg.index]!;
        const fail = tg.kind === 'quote' && String(c.name).startsWith('AI ') && ++quoteChecks > 1;
        return [{ name: 'render', passed: !fail, ...(fail ? { message: 'minimal copy: the page is too empty' } : {}) }];
      }),
    });
    const run = await draft(admin);
    expect(run.status, run.error).toBe('done');
    const entry = run.result.kinds.find((k: Json) => k.kind === 'quote' && k.index === 0);
    expect(entry.source).toBe('original');
    expect(entry.reasons.join(' ')).toMatch(/whole set.*too empty/);
    const quote = (await dbFor(t.deps, t.scope).brandLookComposition.findFirstOrThrow({ where: { kind: 'quote', position: 0 } }));
    expect(quote.definition).toEqual(firstOf(CLEAN, 'quote'));
    expect((quote.gate as Json).passed).toBe(true);
  });

  it('takes a pack look\'s rule for each slot when it picks one', async () => {
    const admin = await setup();
    const doc = structuredClone(pe.shippedPack());
    Object.assign(doc, { slug: 'test-pack', name: 'Test pack', description: 'One look for the tests' });
    doc.looks = doc.looks.filter((l: Json) => l.id === 'clean');
    doc.rules = { clean: { 'statement/1': { when: 'occasions', occasionKinds: ['holiday'] } } };
    const pack = await t.prisma.pack.create({ data: { slug: 'test-pack', name: 'Test pack', description: 'One look', status: 'listed' } });
    const v = await t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash: pe.packHash(doc), manifest: { ...doc, files: [] } as object, previews: [] } });
    fake.pick = `pack:${v.id}:clean`;
    const run = await draft(admin);
    expect(run.status, run.error).toBe('done');
    expect(run.result.picked.from).toBe('pack:test-pack@1');
    expect(JSON.stringify(run.result)).not.toContain(v.id);
    const comps = await dbFor(t.deps, t.scope).brandLookComposition.findMany({ include: { rule: true } });
    const s1 = comps.find((c) => c.kind === 'statement' && c.position === 1)!;
    expect(s1.rule!.when).toBe('occasions');
    expect(s1.rule!.occasionKinds).toEqual(['holiday']);
    expect(comps.filter((c) => c !== s1).every((c) => c.rule!.when === 'always')).toBe(true);
  });
});

describe('a pack candidate that places a picture the pack carries', () => {
  it('is gated with the pack version\'s files and can be picked; the saved look keeps drawing them but is not an import', async () => {
    const admin = await setup();
    const png = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../../packages/engine/testlib/png.ts')).href);
    const bytes: Buffer = png.pngBytes(240, 240, (x: number, y: number) => ((x - 120) ** 2 + (y - 120) ** 2 < 100 ** 2 ? [20, 90, 100, 255] : [0, 0, 0, 0]), { alpha: true });
    const sha = createHash('sha256').update(bytes).digest('hex');
    const doc = structuredClone(pe.shippedPack());
    Object.assign(doc, { slug: 'dots-pack', name: 'Dots pack', description: 'A look with its own picture' });
    doc.looks = doc.looks.filter((l: Json) => l.id === 'clean');
    delete doc.rules;
    for (const c of doc.looks[0].compositions) if (c.kind === 'statement') c.elements.push({ type: 'graphic', ref: `pack:${sha}`, at: 'bottom-right', size: 's' });
    doc.files = [{ sha256: sha, kind: 'picture', name: 'disc.png', mediaType: 'image/png', licence: 'own-drawn', source: 'Drawn by code for the tests', credit: '', data: bytes.toString('base64') }];
    const pack = await t.prisma.pack.create({ data: { slug: 'dots-pack', name: 'Dots pack', description: 'One look', status: 'listed' } });
    const manifest = { ...doc, files: doc.files.map(({ data: _d, ...f }: Json) => f) };
    const v = await t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash: pe.packHash(doc), manifest, previews: [] } });
    const key = `packs/${pack.id}/1/files/${sha}.png`;
    await t.storage.putObject(key, bytes, 'image/png');
    await t.prisma.packFile.create({ data: { versionId: v.id, sha256: sha, kind: 'picture', name: 'disc.png', mediaType: 'image/png', size: bytes.length, licence: 'own-drawn', source: 'Drawn by code', credit: '', storageKey: key } });
    // offered as a candidate with its files
    const cand = (await candidateLooks(t.deps, t.scope)).find((c) => c.ref === `pack:${v.id}:clean`);
    expect(cand?.packFiles).toEqual([{ sha256: sha, kind: 'picture' }]);
    // the gate is asked with the pack version, so the renderer copies its files into the run
    const gated: Array<string | null | undefined> = [];
    setLookRenderer({ ...renderer, gate: async (req) => { gated.push(req.packVersionId); return renderer.gate!(req); } });
    fake.pick = `pack:${v.id}:clean`;
    const run = await draft(admin);
    expect(run.status, run.error).toBe('done');
    expect(run.result.picked.from).toBe('pack:dots-pack@1');
    expect(gated.length).toBeGreaterThan(0);
    expect(gated.every((g) => g === v.id || g === null)).toBe(true);
    expect(gated).toContain(v.id);
    const look = await dbFor(t.deps, t.scope).brandLook.findFirstOrThrow({ include: { compositions: true } });
    expect(look.packVersionId).toBe(v.id);
    expect(look.packLookId).toBeNull();
    expect(look.importedHash).toBeNull();
    expect(look.compositions.some((c) => JSON.stringify(c.definition).includes(`pack:${sha}`))).toBe(true);
    expect(look.compositions.every((c) => (c.gate as Json | null)?.passed === true)).toBe(true);
    // it reads as sound (validated with the version's files) and is not listed as an import
    const own = (await admin.get('/api/settings/looks')).body.own.find((l: Json) => l.slug === look.slug);
    expect(own.needsAttention).toBe(false);
    expect((await admin.get('/api/packs/imports')).body.imports).toEqual([]);
  });
});

describe('who may draft, and refusals before any AI call', () => {
  it('refuses an editor (403) and a company that is not active (403), with no job and no AI call', async () => {
    await setup();
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    expect((await editor.post('/api/templates/draft', { website: 'kettle.example' })).status).toBe(403);
    const waiting = await t.makeCompany({ status: 'waiting', name: 'Waiting Co' });
    const owner = t.api(await t.asMember(await t.createUser('owner', { company: waiting }), waiting));
    expect((await owner.post('/api/templates/draft', { website: 'kettle.example' })).status).toBe(403);
    expect(t.jobs.enqueued.filter((j) => j.name === 'draft-template-set')).toEqual([]);
    expect(fake.aiCalls).toEqual([]);
    expect(fake.siteCalls).toEqual([]);
  });

  it('refuses with 409 when no provider or budget is ready, or the company holds the most looks it may', async () => {
    const none = await setup({ provider: false });
    expect((await none.post('/api/templates/draft', { website: 'kettle.example' })).body.error).toMatch(/No AI provider/);
    await t.reset();
    const noBudget = await setup({ budget: null });
    const res = await noBudget.post('/api/templates/draft', { website: 'kettle.example' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/budget/);
    await t.reset();
    const full = await setup();
    const { MAX_LOOKS } = await engineImport<{ MAX_LOOKS: number }>('design/look');
    for (let i = 0; i < MAX_LOOKS; i++) expect((await full.post('/api/settings/looks/duplicate', { source: 'shipped:clean', slug: `look-${i}`, name: `Look ${i}` })).status).toBe(201);
    const many = await full.post('/api/templates/draft', { website: 'kettle.example' });
    expect(many.status).toBe(409);
    expect(many.body.error).toMatch(/at most/);
    expect(t.jobs.enqueued.filter((j) => j.name === 'draft-template-set')).toEqual([]);
    expect(fake.aiCalls).toEqual([]);
  });

  it('refuses with 409 while the company has no saved brand: nothing is drafted for the example pack\'s brand or its website', async () => {
    const unsaved = await setup({ brand: false });
    const res = await unsaved.post('/api/templates/draft', { website: 'acmesavings.example' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Save your brand first/);
    expect(t.jobs.enqueued.filter((j) => j.name === 'draft-template-set')).toEqual([]);
    expect(fake.aiCalls).toEqual([]);
    expect(fake.siteCalls).toEqual([]);
  });

  it('the job itself refuses a company no longer active and a person no longer an admin, before any AI call', async () => {
    const admin = await setup();
    const res = await admin.post('/api/templates/draft', { website: 'kettle.example' });
    const job = t.jobs.enqueued.find((j) => j.name === 'draft-template-set')!;
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'disabled' } });
    await handlerFor('draft-template-set')(t.deps, job.payload as never);
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'active' } });
    expect((await dbFor(t.deps, t.scope).activityRun.findUniqueOrThrow({ where: { id: res.body.activityId } })).status).toBe('failed');
    const actorId = (job.payload as Json).actorId;
    await t.prisma.membership.update({ where: { userId_companyId: { userId: actorId, companyId: t.company.id } }, data: { role: 'editor' } });
    await expect(handlerFor('draft-template-set')(t.deps, { ...(job.payload as Json), activityId: undefined } as never)).rejects.toThrow(/no longer an owner or admin/);
    expect(fake.aiCalls).toEqual([]);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(0);
  });
});

describe('one draft at a time', () => {
  it('a second request while a draft runs is pointed at the running one: no second job, no second draft', async () => {
    const admin = await setup();
    const first = await admin.post('/api/templates/draft', { website: 'kettle.example' });
    expect(first.status).toBe(202);
    const [job] = t.jobs.enqueued.splice(t.jobs.enqueued.findIndex((j) => j.name === 'draft-template-set'), 1);
    // the worker has taken the first job: its run is running, and the queue holds nothing waiting
    await dbFor(t.deps, t.scope).activityRun.update({ where: { id: first.body.activityId }, data: { status: 'running', startedAt: new Date() } });
    const second = await admin.post('/api/templates/draft', { website: 'kettle.example' });
    expect(second.status).toBe(202);
    expect(second.body).toEqual({ queued: false, alreadyQueued: true, activityId: first.body.activityId });
    expect(t.jobs.enqueued.filter((j) => j.name === 'draft-template-set')).toEqual([]);
    expect(await dbFor(t.deps, t.scope).activityRun.count({ where: { kind: 'draft-template-set' } })).toBe(1);
    await handlerFor('draft-template-set')(t.deps, job!.payload as never);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(1);
  });

  it('a second job that starts while a draft runs stops before any AI call and saves nothing', async () => {
    const admin = await setup();
    const first = await admin.post('/api/templates/draft', { website: 'kettle.example' });
    const job = t.jobs.enqueued.find((j) => j.name === 'draft-template-set')!;
    await dbFor(t.deps, t.scope).activityRun.update({ where: { id: first.body.activityId }, data: { status: 'running', startedAt: new Date() } });
    await expect(handlerFor('draft-template-set')(t.deps, { ...(job.payload as Json), activityId: undefined } as never)).rejects.toThrow(/Another template draft/);
    expect(fake.aiCalls).toEqual([]);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(0);
    // the running one goes on
    await handlerFor('draft-template-set')(t.deps, job.payload as never);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(1);
  });
});

describe('one draft at a time, before the earlier run says running', () => {
  it('a later job stops while an earlier one was handed out but its run is still queued; one queued over an hour ago blocks nothing', async () => {
    const admin = await setup();
    const first = await admin.post('/api/templates/draft', { website: 'kettle.example' });
    const job = t.jobs.enqueued.find((j) => j.name === 'draft-template-set')!;
    expect((await dbFor(t.deps, t.scope).activityRun.findUniqueOrThrow({ where: { id: first.body.activityId } })).status).toBe('queued');
    // a second job, asked for later, reaches a worker first
    await expect(handlerFor('draft-template-set')(t.deps, { ...(job.payload as Json), activityId: undefined } as never)).rejects.toThrow(/Another template draft/);
    expect(fake.aiCalls).toEqual([]);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(0);
    // a run left queued for over an hour is a lost job: it does not stop a later one
    await dbFor(t.deps, t.scope).activityRun.update({ where: { id: first.body.activityId }, data: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
    await handlerFor('draft-template-set')(t.deps, { ...(job.payload as Json), activityId: undefined } as never);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(1);
  });
});

describe('the company boundary', () => {
  it('B cannot read A\'s draft run: 404, the same as a missing one; B reads its own', async () => {
    const admin = await setup();
    const mine = await admin.post('/api/templates/draft', { website: 'kettle.example' });
    const b = await t.makeCompany({ name: 'Company B' });
    const bApi = t.api(await t.asMember(await t.createUser('owner', { company: b }), b));
    const theirs = await bApi.get(`/api/templates/draft/${mine.body.activityId}`);
    const missing = await bApi.get('/api/templates/draft/00000000-0000-4000-8000-0000000000ff');
    expect(theirs.status).toBe(404);
    expect({ ...theirs.body, requestId: null }).toEqual({ ...missing.body, requestId: null });
    // another kind of run of A's own is not a draft either
    const research = await dbFor(t.deps, t.scope).activityRun.create({ data: { companyId: t.company.id, kind: 'research-run', status: 'done', title: 'Research run' } });
    expect((await admin.get(`/api/templates/draft/${research.id}`)).status).toBe(404);
    expect((await admin.get(`/api/templates/draft/${mine.body.activityId}`)).body.status).toBe('queued');
  });
});

describe('the candidates', () => {
  it('are the shipped looks and the listed packs\' latest looks: never the starter pack, a hidden pack, or a look naming a pack file its version does not carry', async () => {
    await seedStarterPack(t.deps);
    const make = async (slug: string, status: 'listed' | 'hidden', change: (d: Json) => void = () => {}) => {
      const doc = structuredClone(pe.shippedPack());
      Object.assign(doc, { slug, name: slug, description: slug });
      doc.looks = doc.looks.filter((l: Json) => l.id === 'loud' || l.id === 'swiss');
      change(doc);
      const pack = await t.prisma.pack.create({ data: { slug, name: slug, description: slug, status } });
      return t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash: pe.packHash(doc), manifest: { ...doc, files: [] } as object, previews: [] } });
    };
    const listed = await make('listed-pack', 'listed', (d) => { d.looks[1].compositions[0].pictureFile = `pack:${'a'.repeat(64)}`; });
    await make('hidden-pack', 'hidden');
    const list = await candidateLooks(t.deps, t.scope);
    const refs = list.map((c) => c.ref);
    expect(refs.filter((r) => r.startsWith('shipped:'))).toEqual(Object.keys(LOOKS).map((id) => `shipped:${id}`));
    const packs = list.filter((c) => c.ref.startsWith('pack:'));
    expect(packs.map((c) => c.label)).toEqual(['pack:listed-pack@1']);
    expect(packs.map((c) => c.ref)).toEqual([`pack:${listed.id}:${(listed.manifest as Json).looks[0].id}`]);
    expect(list.some((c) => c.label.includes(STARTER_SLUG))).toBe(false);
  });

  it('a long company name is cut so the look\'s name fits 40 characters', () => {
    expect(draftName('A company with a rather long name, really', 40)).toBe('A company with a rather long name, draft');
    expect(draftName('A company with a rather long name, really', 40).length).toBeLessThanOrEqual(40);
    expect(draftName('Kettle & Co', 40)).toBe('Kettle & Co draft');
  });
});
