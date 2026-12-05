import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { brandInfoFor } from './brand.js';
import { aiImport } from './engine/root.js';
import { handlers } from './jobs/handlers.js';
import { runDraftBatch, runResearch, runRewrite } from './services/ai-jobs.js';
import { monthRange, spentThisMonth } from './services/ai-config.js';
import { pipelineEngine } from './engine/pipeline.js';
import { forCompany } from './scope.js';
import { brandDirFor, currentSettings, resetBrandState } from './services/brand-settings.js';
import { setLookRenderer } from './services/looks.js';
import { createTestApp, type TestApp } from './testing.js';

// The AI library is built elsewhere; this stands in for it. Tests set `ai` to what the fake should answer.
const fake = vi.hoisted(() => ({
  calls: [] as Array<{ task: string; input: any }>,
  options: null as null | CreateAiOptions,
  research: null as any,
  draft: null as any,
  rewrite: null as any,
  // When set, createAI is the real @qerr/ai library talking to this fetch, so the draft tests cover the library's own checks.
  fetch: null as null | ((url: string, init?: RequestInit) => Promise<Response>),
}));
const realCreateAI = (await aiImport<{ createAI: (options: unknown) => unknown }>()).createAI;
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({
    createAI: (options: CreateAiOptions) => {
      fake.options = options;
      if (fake.fetch) return realCreateAI({ ...options, fetch: fake.fetch, now: () => new Date() /* the app's clock is the real one here, so the month its spend reports covers is the month the calls are stamped in */, sleep: async () => {} } as never) as never;
      return {
        research: async (input: unknown) => { fake.calls.push({ task: 'research', input }); options.log?.({ costUsd: 0.1 }); if (fake.research instanceof Error) throw fake.research; return fake.research; },
        draftBatch: async (input: unknown) => { fake.calls.push({ task: 'draft', input }); if (fake.draft instanceof Error) throw fake.draft; return fake.draft; },
        rewrite: async (input: unknown) => { fake.calls.push({ task: 'rewrite', input }); if (fake.rewrite instanceof Error) throw fake.rewrite; return fake.rewrite; },
      };
    },
  }),
}));

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  fake.calls.length = 0;
  fake.options = null;
  fake.fetch = null;
});

const KEY = 'sk-ant-SECRETAIKEY-9876';
// Every vault item is made with its usage rule (services/rules.ts); a fact's default, and a photo's placements and default rule.
const RULED = { rule: { create: { minGapDays: 30 } } };
const PICTURE = { placements: ['main', 'background'], ...RULED };
async function addProvider(tasks: string[]) {
  const admin = t.api(await t.signIn(await t.createUser('admin')));
  const res = await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'm', apiKey: KEY, tasks });
  expect(res.status).toBe(201);
  return admin;
}

describe('research-run', () => {
  it('turns results into unconfirmed vault items with their sources, and appends checks as notes only', async () => {
    const admin = await addProvider(['research']);
    await admin.put('/api/settings/research/topics', { topics: ['mobile money rules'] });
    const person = await t.createUser('editor');
    const existing = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Rate is 1%', body: 'x', status: 'confirmed', confirmedById: person.id, confirmedAt: new Date(), sourceNotes: 'from the rate card' } });
    fake.research = {
      items: [
        { kind: 'news', title: 'New e-levy rule', body: 'Details', sourceUrls: ['https://example.com/a', 'https://example.com/b'], foundAt: '2026-11-18T00:00:00Z' },
        { kind: 'photo', title: 'A photo?', body: '', sourceUrls: [], foundAt: '2026-11-18' },
        { title: '', body: 'no title' },
      ],
      checks: [{ vaultItemId: existing.id, verdict: 'outdated', sourceUrls: ['https://example.com/c'], note: 'The rate changed to 1.5%' }, { vaultItemId: 'missing', verdict: 'ok', sourceUrls: [], note: '' }],
    };
    await t.jobs.enqueue('research-run', { companyId: t.company.id, actorId: person.id });
    await t.jobs.drain(t.deps);

    expect(fake.calls[0]!.input.topics).toEqual(['mobile money rules']);
    expect(fake.calls[0]!.input.vault.map((v: any) => v.title)).toContain('Rate is 1%');
    expect(fake.options!.providers[0]).toMatchObject({ kind: 'anthropic', apiKey: KEY, tasks: ['research'] });
    const items = await t.prisma.vaultItem.findMany({ where: { id: { not: existing.id } }, orderBy: { title: 'asc' } });
    expect(items.map((i) => i.title)).toEqual(['A photo?', 'New e-levy rule']);
    expect(items.every((i) => i.status === 'unconfirmed' && i.confirmedById === null)).toBe(true);
    const news = items.find((i) => i.title === 'New e-levy rule')!;
    expect(news).toMatchObject({ kind: 'news', sourceUrl: 'https://example.com/a', tags: ['ai-research'] });
    expect(news.sourceNotes).toContain('https://example.com/b');
    expect(items.find((i) => i.title === 'A photo?')!.kind).toBe('news');

    const checked = await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: existing.id } });
    expect(checked.status).toBe('confirmed');
    expect(checked.sourceNotes).toContain('from the rate card');
    expect(checked.sourceNotes).toContain('outdated: The rate changed to 1.5%');
    expect(await t.db.companySetting.findUnique({ where: { companyId_key: { companyId: t.company.id, key: 'researchLastRunAt' } } })).not.toBeNull();
    expect((await admin.get('/api/settings/ai')).body.budget.spentUsd).toBeCloseTo(0.1);
    expect(JSON.stringify(await t.prisma.auditLog.findMany())).not.toContain('SECRETAIKEY');

    // The next run passes `since`.
    await handlers.researchRun(t.deps, { companyId: t.company.id });
    expect(fake.calls[1]!.input.since).toBeTruthy();
  });

  it('stops with a clear message without topics or a research provider', async () => {
    await expect(runResearch(t.deps, { companyId: t.company.id })).rejects.toThrow('no research topics');
    await expect(runResearch(t.deps, { companyId: t.company.id, topics: ['x'] })).rejects.toThrow('No AI provider is set up for research');
    await addProvider(['draft']);
    await expect(runResearch(t.deps, { companyId: t.company.id, topics: ['x'] })).rejects.toThrow('No AI provider is set up for research');
    expect(fake.calls).toHaveLength(0);
  });
});

describe('rewrite-post and draft-batch', () => {
  async function batchWithPost() {
    const owner = await t.createUser('editor');
    const batch = await t.db.batch.create({ data: { companyId: t.company.id, name: 'dec', title: 'December', timezone: 'UTC', defaultTime: '10:00', defaultNetworks: ['x', 'instagram'], periodStart: '2026-12-01', periodEnd: '2026-12-31', ownerId: owner.id } });
    const source = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Fact', body: 'b', status: 'confirmed' , ...RULED } });
    const post = await t.db.post.create({ data: { companyId: t.company.id, batchId: batch.id, postKey: 'p1', position: 1, title: 'T', date: '2026-12-02', time: '10:00', caption: 'Old words', sources: [source.id] } });
    return { batch, post, source };
  }

  it('rewrite calls the AI with the post and its sources and returns the result without changing the post', async () => {
    await addProvider(['rewrite']);
    const { post, source } = await batchWithPost();
    fake.rewrite = { caption: 'New words' };
    const result = await runRewrite(t.deps, { companyId: t.company.id, postId: post.id, instruction: 'Shorter' });
    expect(result).toEqual({ caption: 'New words' });
    expect(fake.calls[0]!.input.post).toMatchObject({ postKey: 'p1', caption: 'Old words' });
    expect(fake.calls[0]!.input.vault.map((v: any) => v.id)).toEqual([source.id]);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).caption).toBe('Old words');
    expect((await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'ai.rewrite_post' } })).entityId).toBe(post.id);
    await expect(runRewrite(t.deps, { companyId: t.company.id, postId: 'nope', instruction: 'x' })).rejects.toThrow('not found');
    await expect(runRewrite(t.deps, { companyId: t.company.id, postId: post.id, instruction: '' })).rejects.toThrow();
  });
});

// ---- the usage rules the draft and rewrite jobs send (services/ai-rules.ts), seen by the fake library ----

describe('usage rules sent to the AI', () => {
  beforeEach(() => resetBrandState());
  afterEach(() => setLookRenderer(null));
  afterAll(() => resetBrandState());

  const fact = (title: string, extra: Record<string, unknown> = {}) =>
    t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title, body: `${title}.`, status: 'confirmed', ...RULED, ...extra } as never });
  const entry = (name: string, startDate: string, companyId = t.company.id) =>
    forCompany(t.prisma, companyId).calendarEntry.create({ data: { companyId, origin: 'own', name, kind: 'own', startDate } });
  async function approvedPost(sources: string[], date = '2026-11-02', key = 'old') {
    const owner = await t.createUser('editor');
    const batch = await t.db.batch.create({ data: { companyId: t.company.id, name: `b-${key}`, title: 'B', timezone: 'UTC', defaultTime: '10:00', defaultNetworks: ['instagram'], ownerId: owner.id } });
    return t.db.post.create({ data: { companyId: t.company.id, batchId: batch.id, postKey: key, position: 0, title: 'Old', date, time: '10:00', caption: 'c', sources, status: 'approved' } });
  }
  const draftInput = () => fake.calls.find((c) => c.task === 'draft')!.input;
  const BRIEF = { count: 1, periodStart: '2026-12-01', periodEnd: '2026-12-31', channels: ['instagram'] as Array<'instagram'> };

  it('draft: rules cover every item sent and the graphics a design places, count the uses, and offer the period\'s marked entries', async () => {
    await addProvider(['draft']);
    const editor = await t.createUser('editor');
    const open = await fact('Open fact');
    const usedUp = await fact('Used once', { rule: { create: { maxUses: 1, minGapDays: 0 } } });
    const bare = await fact('No rule', { rule: undefined });
    const graphic = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', role: 'graphic', title: 'Swirl', body: '', status: 'confirmed', placements: ['element'], ...RULED } });
    const used = await approvedPost([usedUp.id]);
    const inDecember = await entry('Winter fair', '2026-12-12');
    const leadsIn = await entry('New year sale', '2027-01-03');
    await entry('Summer day', '2027-06-01');
    const other = await t.makeCompany({ ownerEmail: 'owner-b@example.test', name: 'Company B' });
    await entry('Their fair', '2026-12-12', other.id);
    fake.draft = { batch: { posts: [] } };
    await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF })).rejects.toThrow(/no posts/);

    const input = draftInput();
    const sent = input.vault.map((v: { id: string }) => v.id);
    expect(sent).toEqual(expect.arrayContaining([open.id, usedUp.id]));
    // an item without a rule row is never offered, and named in no rule
    expect(sent).not.toContain(bare.id);
    expect(input.rules.facts.map((f: { id: string }) => f.id).sort()).toEqual(sent.filter((id: string) => id !== graphic.id).sort());
    expect(input.rules.facts.find((f: { id: string }) => f.id === usedUp.id).rule).toMatchObject({ maxUses: 1 });
    expect(input.rules.pictures.map((p: { id: string }) => p.id)).toEqual([graphic.id]);
    expect(input.rules.uses).toEqual([{ postId: used.id, batchId: used.batchId, date: '2026-11-02', factIds: [usedUp.id], pictureIds: [], templateRefs: [] }]);
    // the marked entries of December (and the one whose lead days reach it), never another company's or one months away
    expect(input.rules.calendarEntries.map((e: { name: string }) => e.name).sort()).toEqual(['New year sale', 'Winter fair']);
    expect(input.rules.calendarEntries.find((e: { id: string }) => e.id === inDecember.id)).toEqual({ id: inDecember.id, name: 'Winter fair', kind: 'own', note: '' });
    expect(input.rules.calendar.map((d: { name: string }) => d.name).sort()).toEqual(['New year sale', 'Summer day', 'Winter fair']);
    expect(input.rules.calendar.find((d: { id: string }) => d.id === leadsIn.id)).toMatchObject({ occurrences: [{ start: '2027-01-03', end: null }], leadDays: 7 });
    expect(input.rules).toMatchObject({ templates: [], lookIsOwn: false, batchId: null });
    expect(input.occasions).toBeUndefined();

    // only the entries the person kept ticked; web finds go as occasions with their source
    fake.calls.length = 0;
    const found = { name: 'Winter Lights', date: '2026-12-04', kind: 'observance' as const, source: 'https://visit.example/lights' };
    await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: { ...BRIEF, calendarEntryIds: [leadsIn.id], occasions: [found] } })).rejects.toThrow(/no posts/);
    expect(draftInput().rules.calendarEntries.map((e: { id: string }) => e.id)).toEqual([leadsIn.id]);
    expect(draftInput().occasions).toEqual([found]);
  });

  it('draft: the brief takes only the company\'s own calendar entries, and only web finds with a source as occasions', async () => {
    await addProvider(['draft']);
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 });
    const api = t.api(await t.signIn(await t.createUser('editor')));
    const ours = await entry('Winter fair', '2026-12-12');
    const other = await t.makeCompany({ ownerEmail: 'owner-b@example.test', name: 'Company B' });
    const theirs = await entry('Their fair', '2026-12-12', other.id);
    const missing = '00000000-0000-4000-8000-000000000000';
    const refused = await api.post('/api/batches/ai-draft', { ...BRIEF, calendarEntryIds: [ours.id, theirs.id] });
    expect(refused.status).toBe(404);
    expect(refused.body.error).toBe((await api.post('/api/batches/ai-draft', { ...BRIEF, calendarEntryIds: [missing] })).body.error);
    // the person's own occasions are calendar entries now: an occasion without a source, or with an origin, is refused
    expect((await api.post('/api/batches/ai-draft', { ...BRIEF, occasions: [{ name: 'Our fair', date: '2026-12-12', kind: 'observance' }] })).status).toBe(400);
    expect((await api.post('/api/batches/ai-draft', { ...BRIEF, occasions: [{ name: 'Our fair', date: '2026-12-12', kind: 'observance', source: 'https://x.example/', origin: 'own' }] })).status).toBe(400);
    // a web find's name is one line of at most 80 characters, and its kind one of the calendar's
    const find = { name: 'Winter Lights', date: '2026-12-04', kind: 'observance', source: 'https://visit.example/lights' };
    expect((await api.post('/api/batches/ai-draft', { ...BRIEF, occasions: [{ ...find, name: 'x'.repeat(81) }] })).status).toBe(400);
    expect((await api.post('/api/batches/ai-draft', { ...BRIEF, occasions: [{ ...find, kind: 'party' }] })).status).toBe(400);
    expect(t.jobs.enqueued.some((j) => j.name === 'draft-batch')).toBe(false);
    expect((await api.post('/api/batches/ai-draft', { ...BRIEF, calendarEntryIds: [ours.id], occasions: [{ ...find, name: 'x'.repeat(80) }] })).status).toBe(202);
  });

  it('draft: a post keeps its occasion when the entry is the company\'s; another company\'s or a missing one is saved as null, with a warning', async () => {
    await addProvider(['draft']);
    const editor = await t.createUser('editor');
    const f = await fact('Open fact');
    const ours = await entry('Winter fair', '2026-12-12');
    const other = await t.makeCompany({ ownerEmail: 'owner-b@example.test', name: 'Company B' });
    const theirs = await entry('Their fair', '2026-12-12', other.id);
    const post = (id: string, calendarEntryId: string | null) => ({ id, date: '2026-12-12', title: id, caption: 'Words #AcmeSavings', sources: [f.id], calendarEntryId });
    fake.draft = { batch: { name: 'x', timezone: 'UTC', defaultTime: '09:00', posts: [post('ours', ours.id), post('theirs', theirs.id), post('gone', '00000000-0000-4000-8000-000000000000'), post('none', null)] }, notes: {} };
    const { batchId } = await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF });
    const saved = Object.fromEntries((await t.db.post.findMany({ where: { batchId } })).map((p) => [p.postKey, p]));
    expect(saved.ours!.calendarEntryId).toBe(ours.id);
    expect(saved.ours!.warnings).toEqual([]);
    for (const key of ['theirs', 'gone']) {
      expect(saved[key]!.calendarEntryId).toBeNull();
      expect(saved[key]!.warnings).toContain(`Post ${key} names an occasion that is not on your calendar, so it is not linked to one`);
    }
    expect(saved.none).toMatchObject({ calendarEntryId: null, warnings: [] });
    expect(await forCompany(t.prisma, other.id).post.count()).toBe(0);
  });

  it('rewrite: sends the post\'s batch, its occasion and the entries of its day, and leaves its own uses out (excludePostId)', async () => {
    await addProvider(['rewrite']);
    const source = await fact('Seed round', { rule: { create: { maxUses: 1, minGapDays: 0 } } });
    const elsewhere = await approvedPost([source.id], '2026-10-01', 'elsewhere');
    const onItsDay = await entry('Open day', '2026-12-02');
    const named = await entry('Summer day', '2027-06-01');
    const mine = await approvedPost([source.id], '2026-12-02', 'mine');
    await t.db.post.update({ where: { id: mine.id }, data: { calendarEntryId: named.id } });
    fake.rewrite = { caption: 'New words' };
    await runRewrite(t.deps, { companyId: t.company.id, postId: mine.id, instruction: 'Shorter' });
    const input = fake.calls[0]!.input;
    expect(input.post).toMatchObject({ postKey: 'mine', calendarEntryId: named.id });
    expect(input.rules.facts.map((x: { id: string }) => x.id)).toEqual([source.id]);
    expect(input.rules.uses.map((u: { postId: string }) => u.postId)).toEqual([elsewhere.id]);
    expect(input.rules.batchId).toBe(mine.batchId);
    expect(input.rules.calendarEntries.map((e: { id: string }) => e.id).sort()).toEqual([named.id, onItsDay.id].sort());
    expect(input.rules.lookIsOwn).toBe(false);
  });

  // The look in force decides lookIsOwn, never the pack's origin: an own look copied from a shipped one is written into the pack as
  // `copy:shipped:<id>` too.
  async function brandWithLogos(admin: ReturnType<TestApp['api']>) {
    setLookRenderer({
      preview: async (req) => ({ samples: req.kinds.map((kind) => ({ kind, ok: true, image: 'data:image/jpeg;base64,/9j/4AAQ', warnings: [] })) }),
      previewComposition: async () => ({ image: 'data:image/jpeg;base64,/9j/4AAQ', rects: [], warnings: [] }),
      gate: async (req) => req.targets.map(() => [{ name: 'render:sample', passed: true }]),
    });
    await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: currentSettings(null) as object } });
    const root = (await pipelineEngine()).root;
    for (const [which, file] of [['full', 'logo-full.png'], ['mark', 'logo-mark.png']] as const) {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', file)))], file));
      expect((await admin.post(`/api/settings/brand/logo/${which}`, form)).status).toBe(200);
    }
  }

  it('lookIsOwn: false for a shipped look in force, true for an own look copied from a shipped one, with its compositions as templates', async () => {
    const admin = await addProvider(['draft']);
    const editor = await t.createUser('editor');
    await fact('Open fact');
    await brandWithLogos(admin);
    const draft = async () => {
      fake.calls.length = 0;
      fake.draft = { batch: { posts: [] } };
      await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF })).rejects.toThrow(/no posts/);
      return draftInput().rules;
    };
    expect((await admin.put('/api/settings/looks/active', { ref: 'shipped:retail' })).status).toBe(200);
    expect(await draft()).toMatchObject({ lookIsOwn: false, templates: [] });

    expect((await admin.post('/api/settings/looks/duplicate', { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).status).toBe(201);
    expect((await admin.post('/api/settings/looks/mine/publish')).status).toBe(200);
    expect((await admin.put('/api/settings/looks/active', { ref: 'own:mine' })).status).toBe(200);
    const comps = (await admin.get('/api/settings/looks/own:mine')).body.look.compositions as Array<{ id: string }>;
    const own = await draft();
    expect(own.lookIsOwn).toBe(true);
    expect(own.templates.map((x: { ref: string }) => x.ref).sort()).toEqual(comps.map((c) => c.id).sort());

    // back on the shipped look, its copy is not judged as an own look
    expect((await admin.put('/api/settings/looks/active', { ref: 'shipped:retail' })).status).toBe(200);
    expect(await draft()).toMatchObject({ lookIsOwn: false, templates: [] });
  });
});

// ---- draft-batch, with the real AI library over a fake fetch ----

const anthropicReply = (input: unknown, usage = { input_tokens: 1000, output_tokens: 500 }) =>
  new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input }], usage, stop_reason: 'tool_use' }), { status: 200, headers: { 'content-type': 'application/json' } });

describe('draft-batch', () => {
  const MODEL = 'claude-test-1';
  const BRIEF = { count: 1, periodStart: '2026-12-01', periodEnd: '2026-12-31', channels: ['instagram', 'x'] as Array<'instagram' | 'x'> };

  async function setup(options: { budget?: number; priced?: boolean } = {}) {
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    const res = await admin.post('/api/settings/ai/providers', {
      name: 'Claude', kind: 'anthropic', model: MODEL, apiKey: KEY, tasks: ['draft'],
      ...(options.priced === false ? {} : { inputPricePerMTok: 3, outputPricePerMTok: 15 }),
    });
    expect(res.status).toBe(201);
    expect((await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: options.budget ?? 5 })).status).toBe(200);
    const editor = await t.createUser('editor');
    const figure = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'figure', title: 'Processed volume', body: 'Acme Savings has processed over € 14.8 million.', status: 'confirmed', recordedAt: new Date('2026-11-01') , ...RULED } });
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Market', body: 'A street market.', status: 'confirmed', licence: 'own', fileKey: 'vault/market.jpg', fileName: 'market.jpg', contentType: 'image/jpeg', size: 10 , ...PICTURE } });
    const unconfirmed = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'news', title: 'A notice', body: 'A regulator notice mentions 12 new rules.', status: 'unconfirmed' , ...RULED } });
    return { admin, editor, figure, photo, unconfirmed };
  }

  const goodPost = (figureId: string, photoId: string) => ({
    id: '01-numbers', date: '2026-12-02', title: 'The numbers',
    caption: 'Trusted with real money, every day.\n\nOver € 14.8 million processed through Acme Savings.\n\n#AcmeSavings #Savings #the region',
    design: { template: 'post', kind: 'photo', image: `vault:${photoId}`, headline: 'Trusted with *real money*' },
    sources: [figureId], imageReason: 'Hands counting notes, matching the message about real money moving daily.', imageSuggestion: 'Hands counting notes, no faces',
  });

  it('turns the answer into a draft batch with sources, warnings and notes, queues the render and logs every call', async () => {
    const { editor, figure, photo, unconfirmed } = await setup();
    const seen: any[] = [];
    fake.fetch = async (_url, init) => { seen.push(JSON.parse(String(init?.body))); return anthropicReply({ plan: 'Numbers first.', posts: [goodPost(figure.id, photo.id)] }); };

    const result = await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF });

    const batch = await t.prisma.batch.findUniqueOrThrow({ where: { id: result.batchId }, include: { posts: true } });
    expect(batch).toMatchObject({ status: 'draft', ownerId: editor.id, periodStart: '2026-12-01', periodEnd: '2026-12-31', timezone: brandInfoFor(await brandDirFor(t.deps, t.scope)).timezone, defaultNetworks: ['instagram', 'x'] });
    expect(batch.title).toBe('AI draft for December 2026');
    expect(batch.aiDraft).toMatchObject({ promptVersion: expect.any(String), model: MODEL, delivered: 1, requested: 1, requestedById: editor.id });
    expect((batch.aiDraft as any).imageSuggestions).toEqual([{ postId: '01-numbers', suggestion: 'Hands counting notes, no faces' }]);
    expect((batch.aiDraft as any).imageReasons).toEqual([{ postId: '01-numbers', reason: expect.stringContaining('Hands counting notes') }]);
    expect(batch.posts).toHaveLength(1);
    const post = batch.posts[0]!;
    expect(post.postKey).toBe('01-numbers');
    expect(post.sources).toEqual(expect.arrayContaining([figure.id]));
    expect(post.sources).not.toContain(unconfirmed.id);
    // The design points at the vault photo, and nothing about it needs a warning: it is confirmed and cleared.
    expect(post.warnings).toEqual([]);
    expect((post.design as any).vaultItemId).toBe(photo.id);
    expect(post.renderStatus).toBe('queued');
    expect(t.jobs.enqueued.filter((j) => j.name === 'render-post').map((j) => (j.payload as any).postId)).toEqual([post.id]);

    // The model saw confirmed items only, and photos by id with the made-up path, never the bucket key.
    const sent = JSON.stringify(seen[0]);
    expect(sent).toContain(figure.id);
    expect(sent).not.toContain(unconfirmed.id);
    expect(sent).not.toContain('vault/market.jpg');

    // One row per call, tied to the batch, with a cost; month-to-date spend is their sum and shows on the settings page.
    const calls = await t.prisma.aiCall.findMany();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: 'llm', task: 'draft', model: MODEL, tokensIn: 1000, tokensOut: 500, ok: true, batchId: batch.id, actorId: editor.id });
    expect(calls[0]!.costUsd).toBeCloseTo((1000 * 3 + 500 * 15) / 1_000_000);
    expect(await spentThisMonth(t.scope, t.deps)).toBeCloseTo(0.0105);
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    expect((await admin.get('/api/settings/ai')).body.budget).toMatchObject({ monthlyBudgetUsd: 5, unpricedCalls: 0 });
    expect((await admin.get('/api/settings/ai')).body.budget.spentUsd).toBeCloseTo(0.0105);
    expect((await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'ai.draft_batch' } })).entityId).toBe(batch.id);

    // The list marks it, and the batch answer carries the notes.
    const list = await t.api(await t.signIn(editor)).get('/api/batches');
    expect(list.body.batches[0]).toMatchObject({ id: batch.id, aiDrafted: true });
    const one = await t.api(await t.signIn(editor)).get(`/api/batches/${batch.id}`);
    expect(one.body.batch.aiDraft.model).toBe(MODEL);
    expect(await handlers.draftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF }).then(() => 'ok')).toBe('ok');
    expect(await t.prisma.batch.count()).toBe(2);
  });

  it('offers only usable items to the model (no unconfirmed or rights-unsettled picture, no unconfirmed fact), and refuses a post that uses one', async () => {
    const { editor, figure, photo, unconfirmed } = await setup();
    const make = (data: Record<string, unknown>) => t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', body: 'x', fileKey: 'vault/c.jpg', fileName: 'c.jpg', contentType: 'image/jpeg', size: 10, ...PICTURE, ...data } as never });
    const draft = await make({ title: 'Calculator', status: 'unconfirmed', licence: 'licensed', licenceNotes: 'Pexels License' });
    const open = await make({ title: 'Rights open', status: 'confirmed', licence: 'rights_to_confirm' });
    const noLicence = await make({ title: 'No licence', status: 'confirmed' });
    const noFile = await make({ title: 'Missing', status: 'unconfirmed', fileKey: null });
    const seen: any[] = [];
    fake.fetch = async (_url, init) => { seen.push(JSON.parse(String(init?.body))); return anthropicReply({ plan: 'One post.', posts: [goodPost(figure.id, draft.id)] }); };

    await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF })).rejects.toThrow();

    const sent = JSON.stringify(seen[0]);
    expect(sent).toContain(photo.id);
    for (const hidden of [draft, open, noLicence, noFile, unconfirmed]) expect(sent).not.toContain(hidden.id);
    expect(await t.prisma.batch.count()).toBe(0);
  });

  it('sends the model only the facts its usage rules leave open in the period, and keeps the post\'s occasion', async () => {
    const { editor, figure, photo } = await setup();
    const usedUp = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Seed round', body: 'Acme Savings raised a seed round.', status: 'confirmed', rule: { create: { maxUses: 1, minGapDays: 0 } } } });
    const ended = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Spring offer', body: 'No fees in spring.', status: 'confirmed', rule: { create: { when: 'window', windowFrom: '2027-03-01', windowUntil: '2027-05-31', minGapDays: 30 } } } });
    const batch = await t.db.batch.create({ data: { companyId: t.company.id, name: 'old', title: 'Old', timezone: 'UTC', defaultTime: '10:00', defaultNetworks: ['instagram'], ownerId: editor.id } });
    await t.db.post.create({ data: { companyId: t.company.id, batchId: batch.id, postKey: 'old', position: 0, title: 'Old', date: '2026-11-02', time: '10:00', caption: 'c', sources: [usedUp.id], status: 'approved' } });
    const fair = await t.db.calendarEntry.create({ data: { companyId: t.company.id, origin: 'own', name: 'Winter fair', kind: 'own', startDate: '2026-12-02' } });
    const seen: any[] = [];
    fake.fetch = async (_url, init) => { seen.push(JSON.parse(String(init?.body))); return anthropicReply({ plan: 'One post.', posts: [{ ...goodPost(figure.id, photo.id), calendarEntryId: fair.id }] }); };
    const { batchId } = await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF });
    const sent = JSON.stringify(seen[0]);
    expect(sent).toContain(figure.id);
    expect(sent).toContain(fair.id);
    expect(sent).not.toContain(usedUp.id);
    expect(sent).not.toContain(ended.id);
    expect((await t.prisma.post.findFirstOrThrow({ where: { batchId } })).calendarEntryId).toBe(fair.id);
    expect(((await t.prisma.batch.findUniqueOrThrow({ where: { id: batchId } })).aiDraft as any).rules).toMatchObject({ factsNotOffered: 2 });
  });

  it('is requested through the API for editors, and refused when no provider can draft', async () => {
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    const none = await editor.post('/api/batches/ai-draft', BRIEF);
    expect(none.status).toBe(409);
    expect(none.body.message ?? none.body.error).toContain('No AI provider is set up for drafting');
    await setup();
    const ok = await editor.post('/api/batches/ai-draft', BRIEF);
    expect(ok.status).toBe(202);
    expect(t.jobs.enqueued.find((j) => j.name === 'draft-batch')?.payload).toMatchObject({ brief: { count: 1 } });
    expect((await editor.post('/api/batches/ai-draft', { count: 99 })).status).toBe(400);
  });

  it('says what drafting is missing, and refuses to queue a draft without a monthly budget', async () => {
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    expect((await editor.get('/api/batches/ai-draft')).body).toEqual({ ready: false, missing: 'provider', search: false });
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    expect((await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: MODEL, apiKey: KEY, tasks: ['draft'] })).status).toBe(201);
    expect((await editor.get('/api/batches/ai-draft')).body).toEqual({ ready: false, missing: 'budget', search: false });
    const refused = await editor.post('/api/batches/ai-draft', BRIEF);
    expect(refused.status).toBe(409);
    expect(refused.body.message ?? refused.body.error).toContain('No monthly AI budget is set');
    expect(t.jobs.enqueued.some((j) => j.name === 'draft-batch')).toBe(false);
    await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 });
    expect((await editor.get('/api/batches/ai-draft')).body).toEqual({ ready: true, missing: null, search: false });
  });

  it('stops with a clear error and makes nothing when the monthly budget is used up', async () => {
    const { editor, figure, photo } = await setup({ budget: 0.01 });
    // Spend already logged this month reaches the limit.
    await t.db.aiCall.create({ data: { companyId: t.company.id, at: monthRange(t.deps.now()).start, kind: 'llm', task: 'draft', model: MODEL, costUsd: 0.02 } });
    let called = 0;
    fake.fetch = async () => { called += 1; return anthropicReply({ posts: [goodPost(figure.id, photo.id)] }); };
    await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF })).rejects.toThrow(/monthly AI budget is used up/);
    expect(called).toBe(0);
    expect(await t.prisma.batch.count()).toBe(0);
    const failed = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'ai.draft_batch.failed' } });
    expect(failed.actorId).toBe(editor.id);
    expect((failed.detail as any)).toMatchObject({ code: 'budget' });
    expect(JSON.stringify(failed.detail)).not.toContain('SECRETAIKEY');
  });

  it('fails visibly and makes nothing when the AI answer is not valid', async () => {
    const { editor, figure, photo } = await setup();
    // Not the shape asked for (twice: the library asks once more before it gives up).
    fake.fetch = async () => anthropicReply({ notes: 'no posts here' });
    await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF })).rejects.toThrow();
    expect(await t.prisma.batch.count()).toBe(0);
    expect(await t.prisma.post.count()).toBe(0);
    const failed = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'ai.draft_batch.failed' } });
    expect((failed.detail as any).code).toBe('invalid_output');
    // The calls that were made are still on record, with no batch.
    expect((await t.prisma.aiCall.findMany()).every((c) => c.batchId === null)).toBe(true);
    expect(t.jobs.enqueued.filter((j) => j.name === 'render-post')).toHaveLength(0);

    // A post whose figure is not in its cited source is thrown away by the library's checks: no valid posts, nothing made.
    fake.fetch = async () => anthropicReply({ posts: [{ ...goodPost(figure.id, photo.id), caption: 'Over € 99 million processed. #AcmeSavings #Savings #the region' }] });
    await expect(runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF })).rejects.toThrow(/None of the drafted posts passed/);
    expect(await t.prisma.batch.count()).toBe(0);
    expect(await t.prisma.auditLog.count({ where: { action: 'ai.draft_batch.failed' } })).toBe(2);
  });

  it('counts calls without a price separately, so the settings page can say the budget cannot see them', async () => {
    const { editor, figure, photo } = await setup({ priced: false });
    fake.fetch = async () => anthropicReply({ posts: [goodPost(figure.id, photo.id)] });
    await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: BRIEF });
    expect((await t.prisma.aiCall.findFirstOrThrow()).costUsd).toBeNull();
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    expect((await admin.get('/api/settings/ai')).body.budget).toMatchObject({ spentUsd: 0, unpricedCalls: 1 });
  });
});

// ---- what people see: the activity run of each job ----

describe('activity of the AI jobs', () => {
  const NOTES = {
    windowStart: '2025-11-20', model: 'm',
    topics: [{ topic: 'savings groups', results: 4, pagesRead: 1, skipped: ['https://old.example/a: published 2017-03-01, before 2025-11-20', 'https://x.example/b: almost no text'] }],
    dropped: [{ title: 'A claim', reason: 'cites no page that was read' }],
  };

  it('research: a person starts it, it is queued with its job, then done with the notes: topics, skipped pages and dropped items', async () => {
    const admin = await addProvider(['research']);
    await admin.put('/api/settings/research/topics', { topics: ['savings groups'] });
    fake.research = { items: [{ kind: 'news', title: 'Notice', body: 'Details', sourceUrls: ['https://example.com/a'], foundAt: '2026-11-18' }], checks: [], notes: NOTES };
    const res = await admin.post('/api/settings/research/run');
    expect(res.status).toBe(202);
    const queued = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: res.body.activityId } });
    expect(queued).toMatchObject({ kind: 'research-run', status: 'queued', title: 'Research run', jobId: 'fake-1' });

    await t.jobs.drain(t.deps);
    const run = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: queued.id } });
    expect(run.status).toBe('done');
    const result = run.result as any;
    expect(result).toMatchObject({ created: 1, checked: 0, windowStart: '2025-11-20' });
    expect(result.topics[0].skipped[0]).toMatch(/published 2017-03-01, before 2025-11-20/);
    expect(result.dropped).toEqual([{ title: 'A claim', reason: 'cites no page that was read' }]);
    expect(await t.prisma.activityRun.count()).toBe(1);
  });

  it('research: a second request while one is waiting points at the run that is waiting, and makes no new one', async () => {
    const admin = await addProvider(['research']);
    const first = await admin.post('/api/settings/research/run');
    const second = await admin.post('/api/settings/research/run');
    expect(second.body).toMatchObject({ queued: false, alreadyQueued: true, activityId: first.body.activityId });
    expect(await t.prisma.activityRun.count()).toBe(1);
  });

  it('research: a failure ends the run as failed with a readable reason that holds no key', async () => {
    const admin = await addProvider(['draft']);
    await admin.put('/api/settings/research/topics', { topics: ['x'] });
    const res = await admin.post('/api/settings/research/run');
    await expect(t.jobs.drain(t.deps)).rejects.toThrow('No AI provider is set up for research');
    const run = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: res.body.activityId } });
    expect(run).toMatchObject({ status: 'failed', error: 'No AI provider is set up for research. Add one in Settings, AI and search.' });
    expect(run.finishedAt).not.toBeNull();
    expect(JSON.stringify(run)).not.toContain('SECRETAIKEY');
  });

  it('research: a run called without a queued run (the settings page, a test) makes its own', async () => {
    const admin = await addProvider(['research']);
    await admin.put('/api/settings/research/topics', { topics: ['t'] });
    fake.research = { items: [], checks: [] };
    await handlers.researchRun(t.deps, { companyId: t.company.id });
    const run = await t.prisma.activityRun.findFirstOrThrow();
    expect(run).toMatchObject({ kind: 'research-run', status: 'done', actorId: null });
    expect(run.startedAt).not.toBeNull();
  });

  it('draft: the request answers with the run, which reports its steps and ends with the batch, delivered and requested', async () => {
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'claude-test-1', apiKey: KEY, tasks: ['draft'], inputPricePerMTok: 3, outputPricePerMTok: 15 });
    await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 });
    const figure = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'figure', title: 'Processed volume', body: 'Acme Savings has processed over € 14.8 million.', status: 'confirmed', recordedAt: new Date('2026-11-01') , ...RULED } });
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Market', body: 'A street market.', status: 'confirmed', licence: 'own', fileKey: 'vault/market.jpg', fileName: 'market.jpg', contentType: 'image/jpeg', size: 10 , ...PICTURE } });
    fake.fetch = async () => anthropicReply({
      plan: 'p',
      posts: [{ id: '01-numbers', date: '2026-12-02', title: 'The numbers', caption: 'Trusted with real money, every day.\n\nOver € 14.8 million processed through Acme Savings.\n\n#AcmeSavings #Savings #the region', design: { template: 'post', kind: 'photo', image: `vault:${photo.id}`, headline: 'Trusted with *real money*' }, imageReason: 'A photo of real money, matching the message.', sources: [figure.id] }],
    });
    const editor = await t.createUser('editor');
    const api = t.api(await t.signIn(editor));
    const res = await api.post('/api/batches/ai-draft', { count: 1, periodStart: '2026-12-01', periodEnd: '2026-12-31', channels: ['instagram', 'x'] });
    expect(res.status).toBe(202);
    const queued = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: res.body.activityId } });
    expect(queued).toMatchObject({ kind: 'draft-batch', status: 'queued', actorId: editor.id, title: 'AI draft for December 2026' });

    // Not drain: that would also start Chrome for the render the import queues.
    const job = t.jobs.enqueued.find((j) => j.name === 'draft-batch')!;
    await handlers.draftBatch(t.deps, job.payload as never);

    const run = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: queued.id } });
    const batch = await t.prisma.batch.findFirstOrThrow();
    expect(run.status).toBe('done');
    expect(run.result).toMatchObject({ batchId: batch.id, delivered: 1, requested: 1 });
    expect((run.progress as any).step).toBe('Images queued for rendering');
    // The render the import queued has its own run, tied to the batch and the post, started by the same person.
    const render = await t.prisma.activityRun.findFirstOrThrow({ where: { kind: 'render-post' } });
    expect(render).toMatchObject({ status: 'queued', batchId: batch.id, actorId: editor.id, title: 'Render: The numbers' });
    expect(await t.prisma.activityRun.count({ where: { kind: 'draft-batch' } })).toBe(1);
  });

  it('draft: when the AI fails the run is failed with the reason and no batch exists', async () => {
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'm', apiKey: KEY, tasks: ['draft'] });
    await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 0.01 });
    await t.db.aiCall.create({ data: { companyId: t.company.id, at: monthRange(t.deps.now()).start, kind: 'llm', task: 'draft', model: 'm', costUsd: 0.02 } });
    await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'figure', title: 'F', body: 'x', status: 'confirmed' , ...RULED } });
    fake.fetch = async () => anthropicReply({ posts: [] });
    const editor = await t.createUser('editor');
    const res = await t.api(await t.signIn(editor)).post('/api/batches/ai-draft', { count: 1 });
    await expect(t.jobs.drain(t.deps)).rejects.toThrow(/monthly AI budget/);
    const run = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: res.body.activityId } });
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/monthly AI budget/);
    expect(JSON.stringify(run)).not.toContain('SECRETAIKEY');
    expect(await t.prisma.batch.count()).toBe(0);
  });

  it('keeps the provider and search keys out of a stored error and result, even when a provider error quotes them', async () => {
    const admin = await addProvider(['research', 'draft', 'rewrite']);
    await admin.put('/api/settings/research/topics', { topics: ['t'] });
    const searchKey = 'srch-SEARCHKEY-55555';
    await admin.put('/api/settings/ai/search', { kind: 'brave', apiKey: searchKey });

    fake.research = new Error(`401 from provider: invalid x-api-key ${KEY} (search key ${searchKey})`);
    await expect(handlers.researchRun(t.deps, { companyId: t.company.id })).rejects.toThrow('401');
    let run = await t.prisma.activityRun.findFirstOrThrow({ where: { kind: 'research-run' } });
    expect(run.status).toBe('failed');
    expect(JSON.stringify(run)).not.toContain(KEY);
    expect(JSON.stringify(run)).not.toContain(searchKey);
    expect(run.error).toContain('[hidden]');

    // a key quoted in the notes of a good run is taken out of the stored result
    await t.prisma.activityRun.deleteMany();
    fake.research = { items: [], checks: [], notes: { topics: [{ topic: 't', results: 1, pagesRead: 0, skipped: [`https://x.example/?k=${KEY}: failed`] }], dropped: [] } };
    await handlers.researchRun(t.deps, { companyId: t.company.id });
    run = await t.prisma.activityRun.findFirstOrThrow();
    expect(run.status).toBe('done');
    expect(JSON.stringify(run.result)).not.toContain(KEY);
    expect(JSON.stringify(run.result)).toContain('[hidden]');

    // the draft and rewrite jobs hide them too
    await t.prisma.activityRun.deleteMany();
    const editor = await t.createUser('editor');
    await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'figure', title: 'F', body: 'x', status: 'confirmed' , ...RULED } });
    fake.draft = new Error(`provider said ${KEY}`);
    await expect(handlers.draftBatch(t.deps, { companyId: t.company.id, actorId: editor.id })).rejects.toThrow();
    const batch = await t.db.batch.create({ data: { companyId: t.company.id, name: 'b', title: 'b', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: [], ownerId: editor.id } });
    const post = await t.db.post.create({ data: { companyId: t.company.id, batchId: batch.id, postKey: 'p', position: 0, title: 'P', date: '2027-01-01', time: '09:00', caption: 'c' } });
    fake.rewrite = new Error(`provider said ${KEY}`);
    await expect(handlers.rewritePost(t.deps, { companyId: t.company.id, postId: post.id, instruction: 'Shorter' })).rejects.toThrow();
    const all = await t.prisma.activityRun.findMany();
    expect(all.map((r) => r.status)).toEqual(['failed', 'failed']);
    expect(JSON.stringify(all)).not.toContain(KEY);
  });
});
