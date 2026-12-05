// "This period" in Draft with AI: the brand's country, the period's occasions from the company's calendar (its marked entries, then the
// calendar's unmarked suggestions), the marked entries and the ticked web finds reaching the draft (a post naming an entry keeps it),
// "Look for events this month", and a fact the AI found on the web while drafting: saved unconfirmed, linked to its post, and blocking
// approval until a person confirms it. The real @qerr/ai library runs against a fake fetch; nothing leaves the machine.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { aiImport } from './engine/root.js';
import { runDraftBatch } from './services/ai-jobs.js';
import { approvalProblems } from './services/approval.js';
import { brandSettingsSchema } from './services/brand-settings.js';
import { forCompany } from './scope.js';
import { createTestApp, type TestApp } from './testing.js';

const fake = vi.hoisted(() => ({ fetch: null as null | ((url: string, init?: RequestInit) => Promise<Response>) }));
const realCreateAI = (await aiImport<{ createAI: (options: unknown) => unknown }>()).createAI;
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({ createAI: (options: CreateAiOptions) => realCreateAI({ ...options, fetch: fake.fetch, now: () => new Date('2026-11-20T10:00:00Z'), sleep: async () => {} } as never) as never }),
}));

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(async () => { await t.reset(); fake.fetch = null; });

const KEY = 'sk-ant-PERIODSPEC-1234567';
const SEARCH_KEY = 'BRAVE-PERIODSPEC-7654321';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const USAGE = { input_tokens: 1000, output_tokens: 500 };
const answer = (input: unknown) => json({ content: [{ type: 'tool_use', id: 'r', name: 'respond', input }], usage: USAGE, stop_reason: 'tool_use' });
const toolUse = (name: string, input: unknown) => json({ content: [{ type: 'tool_use', id: 't1', name, input }], usage: USAGE, stop_reason: 'tool_use' });

async function setup({ search = false } = {}) {
  const admin = t.api(await t.signIn(await t.createUser('admin')));
  expect((await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'claude-test-1', apiKey: KEY, tasks: ['draft'], inputPricePerMTok: 3, outputPricePerMTok: 15 })).status).toBe(201);
  expect((await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 })).status).toBe(200);
  if (search) expect((await admin.put('/api/settings/ai/search', { kind: 'brave', apiKey: SEARCH_KEY })).status).toBe(200);
  const editor = await t.createUser('editor');
  const fact = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Field agents', body: 'Agents record each deposit on their phone.', status: 'confirmed', rule: { create: { minGapDays: 30 } } } });
  return { admin, editor, fact };
}

const BRIEF = { count: 1, periodStart: '2026-12-01', periodEnd: '2026-12-31', channels: ['instagram'] as Array<'instagram'> };
const post = (sources: string[], caption: string) => ({
  id: '01-xmas', date: '2026-12-24', title: 'Christmas', caption, occasion: 'Christmas Day',
  design: { template: 'post', kind: 'statement', label: 'Over Christmas', headline: 'Agents record *each deposit*', sub: 'On their phone, every day, holidays included.' },
  sources,
});

describe('brand country', () => {
  const SETTINGS = brandSettingsSchema.parse({
    name: 'Globex Garden', website: 'globex.example', tagline: 'Grow with us.', timezone: 'Europe/Dublin', colours: { primary: '#2E7D32', accent: '#F9A825', dark: '#1B2A1E', light: '#F3F7F2' },
    headlineWeight: 500, logo: { wordmarkFrom: 0, markGap: 0 },
  });

  it('is saved with the brand, reaches brand.json and the calendar, and must be a real code', async () => {
    const { admin, editor } = await setup();
    expect(SETTINGS.country).toBeNull();
    expect((await admin.put('/api/settings/brand', { ...SETTINGS, country: 'XX' })).status).toBe(400);
    const saved = await admin.put('/api/settings/brand', { ...SETTINGS, country: 'IE' });
    expect(saved.status).toBe(200);
    expect((await admin.get('/api/settings/brand')).body.settings.country).toBe('IE');
    const api = t.api(await t.signIn(editor));
    const res = await api.get('/api/batches/ai-draft/occasions?from=2026-12-01&to=2026-12-31');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ country: 'IE', covered: true });
    const names = res.body.occasions.map((o: { name: string }) => o.name);
    expect(names).toEqual(expect.arrayContaining(['Christmas Day', "St Stephen's Day", "New Year's Eve"]));
    // nothing is marked by default: the calendar's occasions are suggestions
    expect(res.body.occasions.every((o: { marked: boolean; entryId: string | null }) => !o.marked && o.entryId === null)).toBe(true);
    const xmas = res.body.occasions.find((o: { name: string }) => o.name === 'Christmas Day');
    expect(xmas).toMatchObject({ date: '2026-12-25', kind: 'holiday', catalogueId: expect.any(String) });

    // the period's marked entries come first, marked, with their entry; an entry of another month and the marked suggestion are not repeated
    const marked = (await admin.post('/api/calendar/mark', { catalogueId: xmas.catalogueId })).body.entry;
    const fair = (await admin.post('/api/calendar', { origin: 'own', name: 'Our winter fair', startDate: '2026-12-12', note: 'In the square.' })).body.entry;
    expect((await admin.post('/api/calendar', { origin: 'own', name: 'Summer day', startDate: '2027-06-01' })).status).toBe(201);
    const after = (await api.get('/api/batches/ai-draft/occasions?from=2026-12-01&to=2026-12-31')).body.occasions;
    expect(after.filter((o: { marked: boolean }) => o.marked)).toEqual([
      { marked: true, entryId: fair.id, origin: 'own', name: 'Our winter fair', kind: 'own', note: 'In the square.', date: '2026-12-12' },
      { marked: true, entryId: marked.id, origin: 'catalogue', name: 'Christmas Day', kind: 'holiday', note: marked.note, date: '2026-12-25' },
    ]);
    expect(after.findIndex((o: { marked: boolean }) => !o.marked)).toBe(2);
    expect(after.filter((o: { name: string }) => o.name === 'Christmas Day')).toHaveLength(1);
    expect(after.map((o: { name: string }) => o.name)).not.toContain('Summer day');
    expect(after.find((o: { name: string }) => o.name === "St Stephen's Day")).toMatchObject({ marked: false, entryId: null });
    // another company's marked entries never show
    const other = await t.makeCompany({ ownerEmail: 'owner-b@example.test', name: 'Company B' });
    await forCompany(t.prisma, other.id).calendarEntry.create({ data: { companyId: other.id, origin: 'own', name: 'Their fair', kind: 'own', startDate: '2026-12-12' } });
    expect((await api.get('/api/batches/ai-draft/occasions?from=2026-12-01&to=2026-12-31')).body.occasions.map((o: { name: string }) => o.name)).not.toContain('Their fair');
    expect((await api.get('/api/batches/ai-draft/occasions?from=2026-12-31&to=2026-12-01')).status).toBe(422);
    expect((await api.get('/api/batches/ai-draft/occasions?from=x&to=y')).status).toBe(422);
    // without a country only the global occasions come back
    expect((await admin.put('/api/settings/brand', { ...SETTINGS, country: null })).status).toBe(200);
    const plain = await api.get('/api/batches/ai-draft/occasions?from=2026-12-01&to=2026-12-31');
    expect(plain.body).toMatchObject({ country: null, covered: false });
    expect(plain.body.occasions.filter((o: { marked: boolean }) => !o.marked).every((o: { kind: string }) => o.kind !== 'holiday')).toBe(true);
  });
});

describe('draft with the period\'s occasions', () => {
  it('sends the period\'s marked calendar entries and the ticked web finds to the AI, and a post that names an entry keeps it', async () => {
    const { editor, fact } = await setup();
    const fair = await t.db.calendarEntry.create({ data: { companyId: t.company.id, origin: 'own', name: 'Our winter fair', kind: 'own', startDate: '2026-12-24', note: 'In the square.' } });
    const seen: any[] = [];
    fake.fetch = async (_url, init) => { seen.push(JSON.parse(String(init?.body))); return answer({ posts: [{ ...post([fact.id], 'See you at our winter fair on 24 December. Agents record each deposit on their phone.\n\n#AcmeSavings'), occasion: 'Our winter fair', calendarEntryId: fair.id }] }); };
    const lights = { name: 'Winter Lights', date: '2026-12-04', kind: 'observance' as const, note: 'Lights across the city.', source: 'https://visit.example/lights' };
    const result = await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: { ...BRIEF, occasions: [lights] } });
    const asked = JSON.parse(seen[0].messages[0].content.slice(seen[0].messages[0].content.indexOf('{')));
    expect(asked.occasions).toEqual([
      { calendarEntryId: fair.id, name: 'Our winter fair', kind: 'own', note: 'In the square.', date: '2026-12-24' },
      { name: 'Winter Lights', date: '2026-12-04', kind: 'observance', note: 'Lights across the city.', source: 'https://visit.example/lights' },
    ]);
    const saved = await t.prisma.post.findFirstOrThrow({ where: { batchId: result.batchId } });
    expect(saved.calendarEntryId).toBe(fair.id);
    const batch = await t.prisma.batch.findUniqueOrThrow({ where: { id: result.batchId } });
    expect((batch.aiDraft as any).seasonal).toEqual({
      occasions: [{ name: 'Our winter fair', date: '2026-12-24', kind: 'own', calendarEntryId: fair.id }, { name: 'Winter Lights', date: '2026-12-04', kind: 'observance', source: 'https://visit.example/lights' }],
      used: [{ postId: '01-xmas', occasion: 'Our winter fair', date: '2026-12-24', calendarEntryId: fair.id }],
    });
  });

  it('a fact found on the web while drafting is saved unconfirmed, linked to its post, flagged, and blocks approval', async () => {
    const { editor, fact } = await setup({ search: true });
    const url = 'https://news.example/markets';
    let turn = 0;
    fake.fetch = async (u) => {
      if (u.includes('search.brave.com')) return json({ web: { results: [{ title: 'Markets', url, description: 'The Christmas market runs for 5 weeks this year.' }] } });
      turn += 1;
      if (turn === 1) return toolUse('search_web', { query: 'Christmas markets December 2026' });
      return answer({
        found: [{ id: 'found-market', kind: 'event', title: 'Christmas market', body: 'The Christmas market runs for 5 weeks this year.', sourceUrl: url }],
        posts: [post([fact.id, 'found-market'], 'The Christmas market runs for 5 weeks this year. Agents record each deposit on their phone.\n\n#AcmeSavings')],
      });
    };
    const xmas = await t.db.calendarEntry.create({ data: { companyId: t.company.id, origin: 'own', name: 'Christmas Day', kind: 'own', startDate: '2026-12-25' } });
    const result = await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: { ...BRIEF, calendarEntryIds: [xmas.id] } });
    const found = await t.prisma.vaultItem.findFirstOrThrow({ where: { tags: { has: 'found-while-drafting' } } });
    expect(found).toMatchObject({ kind: 'event', title: 'Christmas market', status: 'unconfirmed', sourceUrl: url, confirmedById: null });
    expect(found.sourceNotes).toMatch(/Found on the web while drafting/);
    const p = await t.prisma.post.findFirstOrThrow({ where: { batchId: result.batchId }, include: { batch: true } });
    expect(p.sources).toEqual([fact.id, found.id]);
    expect(p.warnings).toContain('Uses a fact found on the web: confirm it in Facts first');
    expect((await approvalProblems(t.scope, t.deps, p)).join(' ')).toMatch(/"Christmas market" has not been confirmed by a person/);
    // the search and the tool call are logged with the AI calls; no key is stored anywhere
    const calls = await t.prisma.aiCall.findMany({ orderBy: { at: 'asc' } });
    expect(calls.map((c) => c.kind).sort()).toEqual(['llm', 'llm', 'search', 'tool']);
    expect(JSON.stringify(await t.prisma.batch.findMany())).not.toContain(SEARCH_KEY);
  });
});

describe('look for events this month', () => {
  it('needs a search provider and a country, then returns proposals with their sources and logs the calls', async () => {
    await setup();
    const api = t.api(await t.signIn(await t.createUser('editor')));
    const body = { periodStart: '2026-12-01', periodEnd: '2026-12-31', known: ['Christmas Day'] };
    expect((await api.get('/api/batches/ai-draft')).body).toMatchObject({ ready: true, search: false });
    expect((await api.post('/api/batches/ai-draft/occasions/web', body)).status).toBe(409);
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    expect((await admin.put('/api/settings/ai/search', { kind: 'brave', apiKey: SEARCH_KEY })).status).toBe(200);
    expect((await api.get('/api/batches/ai-draft')).body.search).toBe(true);
    // the demo brand names no country
    const noCountry = await api.post('/api/batches/ai-draft/occasions/web', body);
    expect(noCountry.status).toBe(409);
    expect(noCountry.body.message ?? noCountry.body.error).toMatch(/country/);
    const settings = (await admin.get('/api/settings/brand')).body.settings;
    expect((await admin.put('/api/settings/brand', { ...settings, country: 'IE' })).status).toBe(200);
    const url = 'https://visit.example/dublin';
    fake.fetch = async (u) => (u.includes('search.brave.com')
      ? json({ web: { results: [{ title: 'Dublin', url, description: 'Winter Lights runs from 4 December.' }] } })
      : answer({ occasions: [{ name: 'Winter Lights', date: '2026-12-04', kind: 'observance', note: 'Lights across the city from 4 December.', sourceUrl: url }] }));
    const res = await api.post('/api/batches/ai-draft/occasions/web', body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ country: 'IE', occasions: [{ name: 'Winter Lights', date: '2026-12-04', kind: 'observance', note: 'Lights across the city from 4 December.', source: url }] });
    expect((await t.prisma.aiCall.findMany()).map((c) => c.kind).sort()).toEqual(['llm', 'search']);
    expect(await t.prisma.auditLog.count({ where: { action: 'ai.find_occasions' } })).toBe(1);
  });
});
