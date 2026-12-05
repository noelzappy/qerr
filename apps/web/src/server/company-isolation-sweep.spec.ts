// The isolation sweep. Two active companies, A and B, each with one of everything, made through the API where the API makes it.
// The sweep reads the app's own route table, so a route added later is swept too (or fails the sweep until it says how):
//   - every route with a path id, called by B's owner with A's id, answers 404 with the same body as a missing id, and changes
//     nothing of A's;
//   - every list route (a GET with no path parameter), read by B's owner, holds no id of A's anywhere in its body;
//   - every company model (COMPANY_MODELS) has a row in A and in B, so the sweep has something of each model to look for.
// A failure here is a leak: fix the owning service (with a focused test there), never this file.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { aiImport, appRoot } from './engine/root.js';
import { handlerFor } from './jobs/handlers.js';
import { COMPANY_MODELS, dbFor, forCompany } from './scope.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { setLookRenderer } from './services/looks.js';
import type { MediaEntry } from './services/post-model.js';
import { privateKey, storageForCompany } from './storage/types.js';
import { inviteAs } from './testing-team.js';
import { createTestApp, type TestApp, type TestCompany, type TestUser } from './testing.js';

let t: TestApp;
let a: Side;
let b: Side;
let aIds: Set<string>;

type Api = ReturnType<TestApp['api']>;
interface Side {
  company: TestCompany;
  owner: TestUser;
  member: TestUser;
  api: Api;
  tag: string;
  ids: Record<string, string>;
}

const MISSING = '00000000-0000-4000-8000-0000000000ff';
const DEMO_LOGO = () => fs.readFileSync(path.join(appRoot()!, '..', '..', 'brands', 'demo', 'logos', 'logo-mark.png'));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const form = (name: string, bytes: Buffer, type: string) => { const f = new FormData(); f.set('file', new File([new Uint8Array(bytes)], name, { type })); return f; };
const noRequestId = (body: unknown) => { const { requestId: _r, ...rest } = (body ?? {}) as Record<string, unknown>; return rest; };
const ok = (res: { status: number; body: unknown }, what: string) => { expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBeLessThan(300); return res.body as any; };

// The real AI library, talking to a fake provider: every call answers with a style brief (enough for the design-reference
// analysis). Nothing leaves the process.
const fake = vi.hoisted(() => ({
  fetch: async () => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input: { summary: 'Calm pages.', palette: [{ hex: '#f3f7f2', role: 'background' }], typography: 'Sans.', layout: 'Left.', imagery: 'Plants.', mood: 'Calm', avoid: 'Clutter.' } }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: 'tool_use' }), { status: 200, headers: { 'content-type': 'application/json' } }),
}));
const realCreateAI = (await aiImport<{ createAI: (options: unknown) => unknown }>()).createAI;
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({ createAI: (options: CreateAiOptions) => realCreateAI({ ...options, fetch: fake.fetch, sleep: async () => {} } as never) as never }),
}));

// One of everything in one company, made through its owner's API where the API makes it.
async function fill(company: TestCompany, tag: string): Promise<Side> {
  const owner = company.owner!;
  const cookies = await t.asMember(owner, company);
  const api = t.api(cookies);
  const member = await t.createUser('editor', { company, name: `Member ${tag}` });
  const ids: Record<string, string> = { member: member.id };

  // invite (pending)
  const invite = await inviteAs(t, cookies, `invitee-${tag}@example.test`, 'editor');
  expect(invite.res.status).toBe(201);
  ids.invite = (await forCompany(t.prisma, company.id).invite.findFirstOrThrow()).id;
  // brand, look (with its compositions), series
  ok(await api.put('/api/settings/brand', { ...currentSettings(null), name: `Brand ${tag}` }), 'brand');
  const look = ok(await api.post('/api/settings/looks/duplicate', { source: 'shipped:retail', slug: `look-${tag}`, name: `Look ${tag}` }), 'look').look;
  ids.lookSlug = look.slug;
  ids.composition = look.compositions[0].id;
  ids.series = ok(await api.post('/api/settings/series', { name: `Series ${tag}`, kind: 'statement', cadence: 'weekly' }), 'series').series.id;
  // Buffer account and route (keys made at run time, never written here)
  const key = `buf-${tag}-${Math.random().toString(36).slice(2, 14)}`;
  ids.bufferAccount = ok(await api.post('/api/buffer-accounts', { name: `account-${tag}`, apiKey: key }), 'buffer account').account.id;
  ok(await api.put('/api/routing', { network: 'linkedin', accountId: ids.bufferAccount, channelId: `ch-${tag}` }), 'route');
  // AI provider, budget (a company setting), search, a design reference the AI analyses (an AI call)
  ids.aiProvider = ok(await api.post('/api/settings/ai/providers', { name: `Claude ${tag}`, kind: 'anthropic', model: 'm', apiKey: `sk-ant-${tag}-${Math.random().toString(36).slice(2, 14)}`, tasks: ['draft', 'research', 'rewrite'] }), 'provider').provider.id;
  ok(await api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 10 }), 'budget');
  ok(await api.put('/api/settings/ai/search', { kind: 'brave', apiKey: `brave-${tag}-${Math.random().toString(36).slice(2, 14)}` }), 'search');
  const reference = new FormData();
  reference.set('file', new File([new Uint8Array(DEMO_LOGO())], `ref-${tag}.png`, { type: 'image/png' }));
  ids.reference = ok(await api.post('/api/settings/brand/references', reference), 'reference').reference.id;
  // the queued analysis runs now, as the worker would: the AI describes the picture (an AI call)
  const job = t.jobs.enqueued.findIndex((j) => j.name === 'analyse-reference');
  const [analyse] = t.jobs.enqueued.splice(job, 1);
  await handlerFor('analyse-reference')(t.deps, analyse!.payload as never);
  // a vault item with a file
  ids.vault = ok(await api.post('/api/vault', { kind: 'photo', title: `Photo ${tag}`, licence: 'own', sourceNotes: 'taken by us' }), 'vault').item.id;
  ok(await api.post(`/api/vault/${ids.vault}/file`, form('photo.png', PNG, 'image/png')), 'vault file');
  // a batch with a post, and the post's image
  const imported = ok(await api.post('/api/batches/import', { json: { name: `batch-${tag}`, timezone: 'UTC', defaultTime: '09:00', posts: [{ id: `p-${tag}`, date: '2027-06-03', caption: `Caption ${tag}` }] } }), 'batch');
  ids.batch = imported.batch.id;
  const db = dbFor(t.deps, { companyId: company.id });
  const post = await db.post.findFirstOrThrow({ where: { batchId: ids.batch } });
  ids.post = post.id;
  // A render: the image a render would have written, under the company's private prefix (no Chrome in this sweep).
  const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`render-${tag}`.padEnd(64, '.'))]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const mediaKey = privateKey({ companyId: company.id }, 'renders', ids.batch, post.postKey, `${sha256.slice(0, 16)}-image-1.jpg`);
  await storageForCompany(t.storage, { companyId: company.id }).putObject(mediaKey, bytes, 'image/jpeg');
  const media: MediaEntry[] = [{ rel: 'image-1.jpg', key: mediaKey, sha256, size: bytes.length, contentType: 'image/jpeg', kind: 'image', source: 'render' } as MediaEntry];
  await db.post.update({ where: { id: post.id }, data: { media: media as never, renderStatus: 'ok' } });
  ids.rel = 'image-1.jpg';
  // A delivery: a send needs Buffer, so the row a draft send leaves is written through the company scope.
  ids.delivery = (await db.delivery.create({
    data: { companyId: company.id, postId: post.id, network: 'linkedin', account: `Account ${tag}`, channelId: `ch-${tag}`, bufferId: `buf_${tag}`, mode: 'draft', status: 'created', bufferStatus: 'draft', hash: 'h', dueAt: new Date('2027-06-03T09:00:00Z') },
  })).id;
  // an activity run (a queued research run)
  ids.run = ok(await api.post('/api/settings/research/run'), 'research run').activityId;
  return { company, owner, member, api, tag, ids };
}

beforeAll(async () => {
  t = await createTestApp();
  resetBrandState();
  const companyA = t.company as TestCompany;
  companyA.owner = await t.createUser('owner', { name: 'Owner A' });
  const companyB = await t.makeCompany({ ownerEmail: 'owner-b@example.test', name: 'Company B' });
  a = await fill(companyA, 'zebrafinch');
  b = await fill(companyB, 'kingfisher');
  // Every id A holds: each company row's own id and every id it names (its company, its people, its other rows).
  aIds = new Set([a.company.id, a.owner.id, a.member.id]);
  const scoped = forCompany(t.prisma, a.company.id) as unknown as Record<string, { findMany(): Promise<Array<Record<string, unknown>>> }>;
  for (const model of COMPANY_MODELS) {
    for (const row of await scoped[model[0]!.toLowerCase() + model.slice(1)]!.findMany()) {
      for (const [k, v] of Object.entries(row)) if ((k === 'id' || k.endsWith('Id')) && typeof v === 'string' && v.length >= 20) aIds.add(v);
    }
  }
  t.setFetch(async (url) => { throw new Error(`Unexpected outbound request in the sweep: ${String(url)}`); });
}, 120_000);
afterAll(() => { setLookRenderer(null); resetBrandState(); return t.close(); });

// What each path parameter means. An id-like parameter names one of the company's rows; the sweep fills it with A's and with a
// missing one. A parameter that is not a row id (a fixed list, a token found by its secret) is listed with why it is not swept.
const ROW_PARAMS: Record<string, (s: Side) => string> = {
  'activity/:id': (s) => s.ids.run!,
  'batches/:id': (s) => s.ids.batch!,
  'batches/:batchId': (s) => s.ids.batch!,
  'buffer-accounts/:id': (s) => s.ids.bufferAccount!,
  'posts/:id': (s) => s.ids.post!,
  'deliveries/:id': (s) => s.ids.delivery!,
  'providers/:id': (s) => s.ids.aiProvider!,
  'references/:id': (s) => s.ids.reference!,
  'compositions/:id': (s) => s.ids.composition!,
  'series/:id': (s) => s.ids.series!,
  'invites/:id': (s) => s.ids.invite!,
  'members/:userId': (s) => s.ids.member!,
  'vault/:id': (s) => s.ids.vault!,
  'looks/:slug': (s) => s.ids.lookSlug!,
  'looks/:ref': (s) => `own:${s.ids.lookSlug}`,
  'media/:rel': (s) => s.ids.rel!,
};
// The missing value of each parameter; a media name stays the same, under a missing post.
const MISSING_PARAMS: Record<string, string> = { 'looks/:slug': 'no-such-look', 'looks/:ref': 'own:no-such-look', 'media/:rel': 'image-1.jpg' };
const NOT_ROW_IDS: Record<string, string> = {
  '/api/invites/:token': 'an invitation is found by its secret token, by anyone holding the link (invites.spec.ts)',
  '/api/looks/designs/:kind': 'a design kind from a fixed list; it draws the company\'s own look (looks-isolation.spec.ts)',
  '/api/routing/:network': 'a network from a fixed list; it removes the company\'s own route',
  '/api/settings/brand/font/:role': 'a font role from a fixed list, read from the company\'s own brand',
  '/api/settings/brand/logo/:which': 'a logo slot from a fixed list, in the company\'s own brand',
  '/api/settings/looks/fonts/:family/:file': 'a bundled font file by name, read from the company\'s own brand folder',
};
// A body that gets each route past its input checks, so the lookup of the id is what answers.
const BODIES: Record<string, unknown> = {
  'PATCH /api/batches/:id': { title: 'Taken' },
  'POST /api/batches/:id/posts': { posts: [{ title: 'Extra', date: '2027-06-05', caption: 'Extra' }] },
  'PATCH /api/posts/:id': { caption: 'Changed by B' },
  'POST /api/posts/:id/own-design/check': { definition: {} },
  'POST /api/posts/:id/own-design/preview': { definition: {} },
  'PUT /api/posts/:id/own-design': { definition: {} },
  'POST /api/posts/:id/rewrite': { instruction: 'Shorter' },
  'POST /api/posts/:id/media': 'upload',
  'POST /api/schedule/batches/:id/send': { mode: 'draft', confirm: { postsXChannels: 1, token: 'x'.repeat(32) } },
  'POST /api/schedule/deliveries/:id/resolve': { action: 'mark-absent' },
  'POST /api/schedule/deliveries/:id/delete-from-buffer': { confirm: true },
  'PATCH /api/buffer-accounts/:id': { name: 'Taken' },
  'PATCH /api/settings/ai/providers/:id': { name: 'Taken' },
  'PATCH /api/settings/brand/references/:id': { note: 'Taken' },
  'PUT /api/settings/looks/:slug/settings': { definition: { name: 'Taken' } },
  'POST /api/settings/looks/:slug/compositions': { source: 'shipped:retail', kind: 'statement', index: 0 },
  'POST /api/settings/looks/:slug/compositions/blank': { kind: 'statement' },
  'POST /api/settings/looks/:slug/compositions/:id/validate': { definition: { kind: 'statement' } },
  'PUT /api/settings/looks/:slug/compositions/:id/draft': { definition: { kind: 'statement' } },
  'PATCH /api/settings/looks/:slug/compositions/:id': { enabled: false },
  'PATCH /api/settings/series/:id': { name: 'Taken' },
  'PATCH /api/team/members/:userId': { role: 'admin' },
  'PATCH /api/vault/:id': { title: 'Taken' },
  'POST /api/vault/:id/file': 'upload',
};
const SCHEDULE_QUERY: Record<string, string> = { 'GET /api/schedule/batches/:id/plan': '?mode=draft' };

const routeTable = () => {
  const seen = new Set<string>();
  const out: Array<{ method: string; path: string }> = [];
  for (const r of t.app.routes) {
    if (r.method === 'ALL' || !r.path.startsWith('/api/')) continue;
    const k = `${r.method} ${r.path}`;
    if (!seen.has(k)) { seen.add(k); out.push({ method: r.method, path: r.path }); }
  }
  return out;
};

function fillPath(p: string, side: Side | null): string {
  return p.replace(/:([A-Za-z]+)/g, (param, _name: string, offset: number) => {
    const key = `${p.slice(0, offset).split('/').filter(Boolean).pop() ?? ''}/${param}`;
    if (!Object.hasOwn(ROW_PARAMS, key)) throw new Error(`${p}: the sweep does not know what ${param} names; add it to ROW_PARAMS or NOT_ROW_IDS`);
    return encodeURIComponent(side ? ROW_PARAMS[key]!(side) : MISSING_PARAMS[key] ?? MISSING);
  });
}

function send(api: Api, method: string, url: string, body: unknown) {
  const payload = body === 'upload' ? form('x.png', PNG, 'image/png') : body;
  switch (method) {
    case 'GET': return api.get(url);
    case 'DELETE': return api.delete(url);
    case 'PATCH': return api.patch(url, payload);
    case 'PUT': return api.put(url, payload);
    default: return api.post(url, payload);
  }
}

// Every company row of A, to show that nothing B did changed one.
async function snapshotOfA() {
  const scoped = forCompany(t.prisma, a.company.id) as unknown as Record<string, { findMany(): Promise<unknown[]> }>;
  const out: Record<string, unknown[]> = {};
  for (const model of COMPANY_MODELS) {
    if (model === 'AuditLog' || model === 'ActivityRun') continue; // A's own requests in the sweep add these; B's never do (checked below)
    out[model] = (await scoped[model[0]!.toLowerCase() + model.slice(1)]!.findMany()).map((r) => JSON.stringify(r)).sort();
  }
  return out;
}

describe('the company isolation sweep', () => {
  it('every company model has a row in A and in B', async () => {
    expect(COMPANY_MODELS.length).toBeGreaterThan(0);
    for (const company of [a.company, b.company]) {
      const scoped = forCompany(t.prisma, company.id) as unknown as Record<string, { count(): Promise<number> }>;
      for (const model of COMPANY_MODELS) expect(await scoped[model[0]!.toLowerCase() + model.slice(1)]!.count(), `${model} in ${company.name}`).toBeGreaterThan(0);
    }
  });

  it("every route with a path id answers B's owner with A's id as it answers a missing id: 404, and nothing of A's changes", async () => {
    const routes = routeTable().filter((r) => r.path.includes('/:'));
    expect(routes.length).toBeGreaterThan(40);
    const before = await snapshotOfA();
    const bAuditBefore = await dbFor(t.deps, { companyId: b.company.id }).auditLog.count();
    const swept: string[] = [];
    for (const { method, path: p } of routes) {
      if (Object.hasOwn(NOT_ROW_IDS, p)) continue;
      const k = `${method} ${p}`;
      const query = SCHEDULE_QUERY[k] ?? '';
      const theirs = await send(b.api, method, fillPath(p, a) + query, BODIES[k]);
      const missing = await send(b.api, method, fillPath(p, null) + query, BODIES[k]);
      expect(theirs.status, `${k} with A's id: ${JSON.stringify(theirs.body)}`).toBe(404);
      expect(noRequestId(theirs.body), `${k}: A's id must read as a missing one`).toEqual(noRequestId(missing.body));
      swept.push(k);
    }
    expect(swept.length).toBeGreaterThan(40);
    expect(await snapshotOfA()).toEqual(before);
    expect(await dbFor(t.deps, { companyId: b.company.id }).auditLog.count()).toBe(bAuditBefore);
    for (const p of Object.keys(NOT_ROW_IDS)) expect(routes.some((r) => r.path === p), `${p} is still a route`).toBe(true);
  }, 120_000);

  it("a route that takes a row of the company in its body answers A's row as a missing one", async () => {
    const ref = (s: Side | null) => (s ? `own:${s.ids.lookSlug}` : 'own:no-such-look');
    const calls: Array<[string, string, (s: Side | null) => unknown]> = [
      ['PUT', '/api/routing', (s) => ({ network: 'x', accountId: s ? s.ids.bufferAccount : MISSING, channelId: 'ch-taken' })],
      ['POST', '/api/settings/looks/duplicate', (s) => ({ source: ref(s), slug: 'taken' })],
      ['PUT', '/api/settings/looks/active', (s) => ({ ref: ref(s) })],
      ['POST', '/api/settings/looks/add-design/plan', (s) => ({ source: ref(s), kind: 'statement', index: 0 })],
      ['POST', '/api/settings/looks/add-design', (s) => ({ source: ref(s), kind: 'statement', index: 0, copy: true })],
      ['POST', '/api/settings/looks/preview', (s) => ({ ref: ref(s) })],
      ['POST', '/api/settings/looks/preview-design', (s) => ({ ref: ref(s), kind: 'statement', index: 0 })],
      ['POST', '/api/suggest/picture-description', (s) => ({ vaultItemId: s ? s.ids.vault : MISSING })],
    ];
    const drawn: unknown[] = [];
    setLookRenderer({
      preview: async (req) => { drawn.push(req); return { samples: [] }; },
      previewComposition: async (req) => { drawn.push(req); return { rects: [] }; },
      designSamples: async (req) => { drawn.push(req); return { designs: [] }; },
    });
    const before = await snapshotOfA();
    for (const [method, url, body] of calls) {
      const theirs = await send(b.api, method, url, body(a));
      const missing = await send(b.api, method, url, body(null));
      expect(theirs.status, `${method} ${url} with A's row: ${JSON.stringify(theirs.body)}`).toBe(404);
      expect(noRequestId(theirs.body), `${method} ${url}`).toEqual(noRequestId(missing.body));
    }
    expect(await snapshotOfA()).toEqual(before);
    expect(drawn).toEqual([]);
    setLookRenderer(null);
  });

  it("no list route shows B's owner any id of A's", async () => {
    const lists = routeTable().filter((r) => r.method === 'GET' && !r.path.includes(':') && !r.path.includes('*'));
    expect(lists.length).toBeGreaterThan(20);
    expect(aIds.size).toBeGreaterThan(20);
    for (const { path: p } of lists) {
      const res = await b.api.get(p);
      const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
      for (const id of aIds) expect(text.includes(id), `GET ${p} (${res.status}) shows A's ${id}`).toBe(false);
      expect(text.includes('zebrafinch'), `GET ${p} shows one of A's names`).toBe(false);
    }
    // and the same for B's own member, who is no admin
    const memberApi = t.api(await t.asMember(b.member, b.company));
    for (const { path: p } of lists) {
      const text = JSON.stringify((await memberApi.get(p)).body);
      for (const id of aIds) expect(text.includes(id), `GET ${p} as B's member shows A's ${id}`).toBe(false);
    }
  }, 120_000);
});
