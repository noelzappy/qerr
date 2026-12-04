// Keys, routes and AI usage belong to one company: another company's member sees none of them, cannot touch them by id,
// and neither their spend nor their budget counts for anyone else. Fake keys are made at run time, never written here.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiFor } from './services/ai-jobs.js';
import { getAiConfig, spentThisMonth } from './services/ai-config.js';
import { clientsFor, loadAccountsConfig } from './services/buffer-accounts.js';
import { runResearch } from './services/ai-jobs.js';
import { createTestApp, type TestApp, type TestCompany, type TestUser } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());
afterEach(() => vi.restoreAllMocks());

const fakeKey = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`;
const noId = (body: any) => { const { requestId: _r, ...rest } = body ?? {}; return rest; };
const ID = '00000000-0000-4000-8000-000000000000';

interface Side { company: Pick<TestCompany, 'id'>; user: TestUser; api: ReturnType<TestApp['api']> }
async function sideOf(company: Pick<TestCompany, 'id'>): Promise<Side> {
  const user = await t.createUser('owner', { company });
  return { company, user, api: t.api(await t.asMember(user, company)) };
}
async function twoCompanies(): Promise<{ a: Side; b: Side }> {
  const other = await t.makeCompany();
  return { a: await sideOf(t.company), b: await sideOf(other) };
}

const provider = (apiKey: string, extra: Record<string, unknown> = {}) => ({ name: 'Claude', kind: 'anthropic', model: 'claude-x', apiKey, tasks: ['draft', 'research', 'rewrite'], ...extra });

describe('Buffer accounts and routes per company', () => {
  it('B lists none of A\'s accounts or routes and cannot check, edit or delete A\'s by id (404)', async () => {
    const { a, b } = await twoCompanies();
    const key = fakeKey('buf');
    const made = await a.api.post('/api/buffer-accounts', { name: 'Main', apiKey: key });
    expect(made.status).toBe(201);
    const id = made.body.account.id as string;
    expect((await a.api.put('/api/routing', { network: 'linkedin', accountId: id, channelId: 'ch-a' })).status).toBe(200);

    expect((await b.api.get('/api/buffer-accounts')).body.accounts).toEqual([]);
    const routing = (await b.api.get('/api/routing')).body.routing as Array<{ route: unknown }>;
    expect(routing.every((r) => r.route === null)).toBe(true);
    expect((await b.api.get('/api/routing/channels')).body.accounts).toEqual([]);

    const missing = noId((await b.api.patch(`/api/buffer-accounts/${ID}`, { name: 'Zed' })).body);
    for (const res of [
      await b.api.patch(`/api/buffer-accounts/${id}`, { name: 'Other' }),
      await b.api.delete(`/api/buffer-accounts/${id}`),
      await b.api.post(`/api/buffer-accounts/${id}/check`),
    ]) {
      expect(res.status).toBe(404);
      expect(noId(res.body)).toEqual(missing);
    }
    const route = await b.api.put('/api/routing', { network: 'linkedin', accountId: id, channelId: 'ch-b' });
    expect(route.status).toBe(404);
    expect(t.fetchCalls).toHaveLength(0);
    expect(await t.prisma.bufferAccount.count({ where: { companyId: a.company.id } })).toBe(1);
    expect((await a.api.get('/api/routing')).body.routing.find((r: any) => r.network === 'linkedin').route.channelId).toBe('ch-a');
  });

  it('B may name an account "Main" when A has one, and a linkedin route in each coexists; B\'s send config holds B\'s account only', async () => {
    const { a, b } = await twoCompanies();
    const keyA = fakeKey('buf');
    const keyB = fakeKey('buf');
    const idA = (await a.api.post('/api/buffer-accounts', { name: 'Main', apiKey: keyA })).body.account.id as string;
    const made = await b.api.post('/api/buffer-accounts', { name: 'Main', apiKey: keyB });
    expect(made.status).toBe(201);
    expect((await b.api.post('/api/buffer-accounts', { name: 'Main', apiKey: keyB })).status).toBe(409);
    const idB = made.body.account.id as string;
    expect((await a.api.put('/api/routing', { network: 'linkedin', accountId: idA, channelId: 'ch-a' })).status).toBe(200);
    expect((await b.api.put('/api/routing', { network: 'linkedin', accountId: idB, channelId: 'ch-b' })).status).toBe(200);

    const cfgB = await loadAccountsConfig({ companyId: b.company.id }, t.deps);
    expect(cfgB.accounts.map((x) => [x.name, x.apiKey])).toEqual([['Main', keyB]]);
    expect(cfgB.routing.linkedin).toEqual({ account: 'Main', channelId: 'ch-b' });
    const cfgA = await loadAccountsConfig({ companyId: a.company.id }, t.deps);
    expect(cfgA.accounts.map((x) => x.apiKey)).toEqual([keyA]);
    expect(cfgA.routing.linkedin).toEqual({ account: 'Main', channelId: 'ch-a' });

    // A client made from B's config calls Buffer with B's key and nothing of A's.
    const seen: string[] = [];
    t.setFetch((async (_u: string, init?: RequestInit) => { seen.push(String((init?.headers as Record<string, string>)?.authorization ?? (init?.headers as Record<string, string>)?.Authorization ?? '')); return new Response(JSON.stringify({ data: { account: { organizations: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } }); }) as unknown as typeof fetch);
    await (await clientsFor(t.deps, cfgB)).get('Main')!.gql('query { account { organizations { id name } } }');
    expect(seen.join(' ')).toContain(keyB);
    expect(seen.join(' ')).not.toContain(keyA);
  });
});

describe('AI providers, search and budget per company', () => {
  it('B sees none of A\'s providers, search setting, budget or topics, and cannot edit or delete a provider by id (404)', async () => {
    const { a, b } = await twoCompanies();
    const made = await a.api.post('/api/settings/ai/providers', provider(fakeKey('sk-ant')));
    expect(made.status).toBe(201);
    const id = made.body.provider.id as string;
    expect((await a.api.put('/api/settings/ai/search', { kind: 'brave', apiKey: fakeKey('brave') })).status).toBe(200);
    expect((await a.api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 50 })).status).toBe(200);
    expect((await a.api.put('/api/settings/research/topics', { topics: ['mobile money'] })).status).toBe(200);

    const seenByB = (await b.api.get('/api/settings/ai')).body;
    expect(seenByB.providers).toEqual([]);
    expect(seenByB.search).toBeNull();
    expect(seenByB.budget.monthlyBudgetUsd).toBeNull();
    expect(seenByB.topics).toEqual([]);

    const missing = noId((await b.api.patch(`/api/settings/ai/providers/${ID}`, { model: 'm' })).body);
    for (const res of [await b.api.patch(`/api/settings/ai/providers/${id}`, { model: 'hijack' }), await b.api.delete(`/api/settings/ai/providers/${id}`)]) {
      expect(res.status).toBe(404);
      expect(noId(res.body)).toEqual(missing);
    }
    expect((await t.prisma.aiProvider.findUniqueOrThrow({ where: { id } })).model).toBe('claude-x');
    // B saving its own budget leaves A's alone.
    await b.api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 1 });
    expect((await a.api.get('/api/settings/ai')).body.budget.monthlyBudgetUsd).toBe(50);
  });

  it('B with no provider cannot draft or research though A has one, and the message hints at nothing of A\'s', async () => {
    const { a, b } = await twoCompanies();
    await a.api.post('/api/settings/ai/providers', provider(fakeKey('sk-ant'), { name: 'AlphaOnlyName' }));
    await a.api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 50 });
    await b.api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 50 });

    const asked = await b.api.post('/api/batches/ai-draft', { count: 1, periodStart: '2026-12-01', periodEnd: '2026-12-31', channels: ['instagram'] });
    expect(asked.status).toBe(409);
    const text = String(asked.body.message ?? asked.body.error);
    expect(text).toContain('No AI provider is set up');
    expect(text).not.toContain('AlphaOnlyName');
    expect((await b.api.get('/api/batches/ai-draft')).body).toMatchObject({ ready: false, missing: 'provider' });
    expect(t.jobs.enqueued.some((j) => j.name === 'draft-batch')).toBe(false);

    await expect(aiFor({ companyId: b.company.id }, t.deps, 'draft')).rejects.toThrow('No AI provider is set up for draft. Add one in Settings, AI and search.');
    await expect(runResearch(t.deps, { companyId: b.company.id, topics: ['x'] })).rejects.toThrow('No AI provider is set up for research');
    expect((await getAiConfig({ companyId: b.company.id }, t.deps)).providers).toEqual([]);
  });

  it('A\'s spend does not count against B, and every call written records its company', async () => {
    const { a, b } = await twoCompanies();
    const scopeA = { companyId: a.company.id };
    const scopeB = { companyId: b.company.id };
    await a.api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 10 });
    await b.api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 10 });
    await t.prisma.aiCall.create({ data: { companyId: a.company.id, at: t.now(), kind: 'llm', task: 'draft', costUsd: 9.5 } });
    await t.prisma.aiCall.create({ data: { companyId: a.company.id, at: t.now(), kind: 'llm', task: 'draft', costUsd: null } });

    expect(await spentThisMonth(scopeA, t.deps)).toBeCloseTo(9.5);
    expect(await spentThisMonth(scopeB, t.deps)).toBe(0);
    const budgetA = (await a.api.get('/api/settings/ai')).body.budget;
    const budgetB = (await b.api.get('/api/settings/ai')).body.budget;
    expect(budgetA).toMatchObject({ monthlyBudgetUsd: 10, unpricedCalls: 1 });
    expect(budgetA.spentUsd).toBeCloseTo(9.5);
    expect(budgetB).toMatchObject({ monthlyBudgetUsd: 10, spentUsd: 0, unpricedCalls: 0 });
    expect((await getAiConfig(scopeB, t.deps)).budget).toEqual({ monthlyLimitUsd: 10, spentUsd: 0 });
    expect((await getAiConfig(scopeA, t.deps)).budget.spentUsd).toBeCloseTo(9.5);

    // A call the library reports through B's config is stored with B's company and counts for B only.
    const config = await getAiConfig(scopeB, t.deps, { runId: 'run-b' });
    config.log!({ kind: 'llm', task: 'draft', provider: 'p', model: 'm', tokensIn: 1, tokensOut: 1, costUsd: 0.25, ok: true });
    await config.flush();
    const row = await t.prisma.aiCall.findFirstOrThrow({ where: { runId: 'run-b' } });
    expect(row.companyId).toBe(b.company.id);
    expect(await spentThisMonth(scopeB, t.deps)).toBeCloseTo(0.25);
    expect(await spentThisMonth(scopeA, t.deps)).toBeCloseTo(9.5);
  });
});

describe('no key beyond its last four', () => {
  it('appears in no JSON body or log line', async () => {
    const { a, b } = await twoCompanies();
    const bufKey = fakeKey('buf');
    const aiKey = fakeKey('sk-ant');
    const searchKey = fakeKey('brave');
    const lines: string[] = [];
    const grab = (chunk: unknown) => { lines.push(String(chunk)); return true; };
    vi.spyOn(process.stdout, 'write').mockImplementation(grab as typeof process.stdout.write);
    vi.spyOn(process.stderr, 'write').mockImplementation(grab as typeof process.stderr.write);

    const bodies: unknown[] = [];
    const keep = <T extends { body: unknown }>(r: T): T => { bodies.push(r.body); return r; };
    const acct = keep(await a.api.post('/api/buffer-accounts', { name: 'Main', apiKey: bufKey })).body.account;
    keep(await a.api.put('/api/routing', { network: 'x', accountId: acct.id, channelId: 'c1' }));
    keep(await a.api.get('/api/buffer-accounts'));
    keep(await a.api.get('/api/routing'));
    keep(await a.api.patch(`/api/buffer-accounts/${acct.id}`, { apiKey: bufKey }));
    t.setFetch((async () => new Response('boom', { status: 500 })) as unknown as typeof fetch);
    keep(await a.api.post(`/api/buffer-accounts/${acct.id}/check`));
    keep(await a.api.get('/api/routing/channels?refresh=1'));
    keep(await a.api.post('/api/settings/ai/providers', provider(aiKey)));
    keep(await a.api.put('/api/settings/ai/search', { kind: 'brave', apiKey: searchKey }));
    keep(await a.api.get('/api/settings/ai'));
    keep(await b.api.get('/api/settings/ai'));
    keep(await b.api.get('/api/buffer-accounts'));
    keep(await a.api.get('/api/activity'));
    keep(await a.api.get('/api/audit'));

    const everything = JSON.stringify(bodies) + lines.join('');
    for (const key of [bufKey, aiKey, searchKey]) {
      expect(everything).not.toContain(key);
      expect(everything).not.toContain(key.slice(0, -4));
    }
    expect(JSON.stringify(bodies)).toContain(bufKey.slice(-4));
    expect(JSON.stringify(await t.prisma.auditLog.findMany())).not.toContain(bufKey);
  });
});
