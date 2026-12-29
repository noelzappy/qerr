// Batches, posts, review, scheduling and delivery stay inside their company. Company A is the file's company (t.company) with a
// batch, posts, a delivery whose last send got no clear answer, a series, an activity run and audit rows; company B is another
// active company whose owner (an admin of B) tries every route with A's ids and reads every list.
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { brandSettingsSchema, resetBrandState } from './services/brand-settings.js';
import { createFakeBuffer, seedBatch, seedBufferAccounts } from './testing-batches.js';
import { dbFor } from './scope.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

let t: TestApp;
let fake: ReturnType<typeof createFakeBuffer>;
beforeAll(async () => { t = await createTestApp(); fake = createFakeBuffer(t); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); fake.reset(); t.setFetch(fake.fetch); });

type Api = ReturnType<TestApp['api']>;
const MISSING = '00000000-0000-4000-8000-0000000000ff';

// Company A's things, made the way the app makes them.
async function companyA() {
  const owner = await t.createUser('admin');
  const ownerApi = t.api(await t.signIn(owner));
  await t.createUser('editor');
  await seedBufferAccounts(t);
  const { batch, posts } = await seedBatch(t, owner, {
    name: 'week-a',
    posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }, { key: 'p2', date: '2027-06-02' }, { key: 'p3', status: 'removed', date: '2027-06-03' }],
  });
  const delivery = await t.db.delivery.create({
    data: {
      companyId: t.company.id, postId: posts[0]!.id, network: 'linkedin', account: 'account-A', channelId: 'ch-A-linkedin', mode: 'draft',
      status: 'unknown', bufferStatus: 'unknown', hash: 'h', dueAt: new Date('2027-06-01T09:00:00Z'), error: 'unknown, check Buffer',
    },
  });
  const created = await t.db.delivery.create({
    data: {
      companyId: t.company.id, postId: posts[0]!.id, network: 'x', account: 'account-A', channelId: 'ch-A-x', bufferId: 'buf_a1', mode: 'draft',
      status: 'created', bufferStatus: 'draft', hash: 'h', dueAt: new Date('2027-06-01T09:00:00Z'),
    },
  });
  const series = await t.db.brandSeries.create({ data: { companyId: t.company.id, slug: 'tips', name: 'Tips', kind: 'statement', variants: [], cadence: 'weekly' } });
  const run = await t.db.activityRun.create({ data: { companyId: t.company.id, kind: 'send-batch', status: 'done', title: 'Send batch A', actorId: owner.id, batchId: batch.id } });
  await t.db.auditLog.create({ data: { companyId: t.company.id, actorId: owner.id, actorEmail: owner.email, action: 'batch.create', entity: 'batch', entityId: batch.id, detail: {} } });
  return { owner, ownerApi, batch, posts, delivery, created, series, run };
}

// Company B and its owner, signed in and working in B.
async function companyB(): Promise<{ company: TestCompany; api: Api; db: ReturnType<typeof dbFor> }> {
  const company = await t.makeCompany({ ownerEmail: `owner-b-${Math.random().toString(36).slice(2, 8)}@example.test` });
  const api = t.api(await t.asMember(company.owner!, company));
  return { company, api, db: dbFor(t.deps, { companyId: company.id }) };
}

// A batch of B's own with one approved post that has an image, written straight to B's rows.
async function seedInB(b: Awaited<ReturnType<typeof companyB>>, name = 'week-b') {
  const batch = await b.db.batch.create({ data: { companyId: b.company.id, name, title: 'B batch', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['linkedin'], status: 'draft', ownerId: b.company.owner!.id } });
  const post = await b.db.post.create({
    data: {
      companyId: b.company.id, batchId: batch.id, postKey: 'b1', position: 0, title: 'Post b1', date: '2027-06-01', time: '09:00', caption: 'Caption for b1',
      networks: {} as Prisma.InputJsonValue, media: [] as Prisma.InputJsonValue, sources: [], warnings: [], status: 'approved', approvedById: b.company.owner!.id, approvedAt: new Date(),
    },
  });
  return { batch, post };
}

const call = (api: Api, method: string, url: string, body?: unknown) => {
  switch (method) {
    case 'GET': return api.get(url);
    case 'DELETE': return api.delete(url);
    case 'PATCH': return api.patch(url, body);
    case 'PUT': return api.put(url, body);
    default: return api.post(url, body);
  }
};

// Every error body carries its own request id; the rest must be the same.
const withoutRequestId = (body: unknown) => { const { requestId: _r, ...rest } = (body ?? {}) as Record<string, unknown>; return rest; };

const upload = () => { const f = new FormData(); f.append('file', new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], 'x.jpg', { type: 'image/jpeg' })); return f; };

describe("another company's batches, posts and deliveries answer 404, the same as a missing id", () => {
  it('every batch, review, schedule, plan, send, refresh and resolve route', async () => {
    const a = await companyA();
    const b = await companyB();
    const before = {
      batch: await t.db.batch.findUniqueOrThrow({ where: { id: a.batch.id } }),
      posts: await t.db.post.findMany({ orderBy: { position: 'asc' } }),
      deliveries: await t.db.delivery.findMany({ orderBy: { network: 'asc' } }),
    };
    const confirm = { postsXChannels: 4, token: 'x'.repeat(32) };
    // [method, url with :batch / :post / :delivery / :run, body]
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/batches/:batch'], ['PATCH', '/api/batches/:batch', { title: 'Taken' }], ['DELETE', '/api/batches/:batch'],
      ['POST', '/api/batches/:batch/posts', { posts: [{ title: 'Extra', date: '2027-06-05', caption: 'Extra' }] }],
      ['POST', '/api/batches/:batch/redesign', {}],
      ['POST', '/api/batches/:batch/pages', {}],
      ['GET', '/api/posts/:post'], ['PATCH', '/api/posts/:post', { caption: 'Changed by B' }],
      ['POST', '/api/posts/:post/design/switch'], ['GET', '/api/posts/:post/own-design'],
      ['POST', '/api/posts/:post/own-design/check', { definition: {} }], ['POST', '/api/posts/:post/own-design/preview', { definition: {} }],
      ['PUT', '/api/posts/:post/own-design', { definition: {} }],
      ['POST', '/api/posts/:post/render'], ['POST', '/api/posts/:post/rewrite', { instruction: 'Shorter' }],
      ['POST', '/api/posts/:post/approve'], ['POST', '/api/posts/:post/unapprove'], ['DELETE', '/api/posts/:post'], ['POST', '/api/posts/:post/restore'],
      ['POST', '/api/posts/:post/media', 'upload'], ['DELETE', '/api/posts/:post/media/image-1.jpg'],
      ['POST', '/api/posts/batches/:batch/approve-all'],
      ['GET', '/api/schedule/batches/:batch/plan?mode=draft'], ['GET', '/api/schedule/batches/:batch/plan?mode=live'],
      ['POST', '/api/schedule/batches/:batch/send', { mode: 'draft', confirm }], ['POST', '/api/schedule/batches/:batch/send', { mode: 'live', confirm }],
      ['GET', '/api/schedule/batches/:batch/deliveries'], ['POST', '/api/schedule/batches/:batch/refresh'],
      ['POST', '/api/schedule/deliveries/:delivery/resolve', { action: 'mark-absent' }],
      ['POST', '/api/schedule/deliveries/:delivery/resolve', { action: 'mark-sent', bufferId: 'buf_a1' }],
      ['POST', '/api/schedule/deliveries/:created/delete-from-buffer', { confirm: true }],
      ['GET', '/api/activity/:run'],
    ];
    const fill = (url: string, ids: Record<string, string>) => url.replace(/:(batch|post|delivery|created|run)\b/g, (_, k: string) => ids[k]!);
    const theirs = { batch: a.batch.id, post: a.posts[0]!.id, delivery: a.delivery.id, created: a.created.id, run: a.run.id };
    const none = { batch: MISSING, post: MISSING, delivery: MISSING, created: MISSING, run: MISSING };
    for (const [method, url, body] of routes) {
      const theirRes = await call(b.api, method, fill(url, theirs), body === 'upload' ? upload() : body);
      const noneRes = await call(b.api, method, fill(url, none), body === 'upload' ? upload() : body);
      expect(theirRes.status, `${method} ${url}: ${JSON.stringify(theirRes.body)}`).toBe(404);
      expect(withoutRequestId(theirRes.body), `${method} ${url}`).toEqual(withoutRequestId(noneRes.body));
    }
    // Nothing of A's changed, nothing was queued and nothing reached Buffer.
    expect(await t.db.batch.findUniqueOrThrow({ where: { id: a.batch.id } })).toEqual(before.batch);
    expect(await t.db.post.findMany({ orderBy: { position: 'asc' } })).toEqual(before.posts);
    expect(await t.db.delivery.findMany({ orderBy: { network: 'asc' } })).toEqual(before.deliveries);
    expect(t.jobs.enqueued).toHaveLength(0);
    expect(fake.requests).toHaveLength(0);
    expect(await b.db.activityRun.count()).toBe(0);
    expect(await b.db.auditLog.count()).toBe(0);
  });
});

describe("B's lists hold nothing of A's", () => {
  it('batches, overview (home, calendar, channels), activity and audit', async () => {
    const a = await companyA();
    const b = await companyB();
    expect((await b.api.get('/api/batches')).body.batches).toEqual([]);

    const home = await b.api.get('/api/overview/home');
    expect(home.status).toBe(200);
    expect(home.body.counts).toEqual({ thisWeek: 0, awaitingApproval: 0, upcoming: 0, deliveryProblems: 0 });
    expect(home.body.upNext).toEqual([]);
    const steps = Object.fromEntries(home.body.setup.map((s: { key: string; done: boolean }) => [s.key, s.done]));
    // A has three people, Buffer accounts and channels; B has one person and nothing set up.
    expect(steps).toMatchObject({ brand: false, channels: false, team: false, batch: false });

    const calendar = await b.api.get('/api/overview/calendar?from=2027-06-01&to=2027-06-30');
    expect(calendar.body.posts).toEqual([]);
    const channels = await b.api.get('/api/overview/channels');
    expect(channels.body.upcoming).toBe(0);
    expect(channels.body.channels.every((c: { connected: boolean }) => !c.connected)).toBe(true);

    const activity = await b.api.get('/api/activity?status=all');
    expect(activity.body).toMatchObject({ items: [], total: 0 });
    expect((await b.api.get(`/api/activity?batchId=${a.batch.id}`)).body.total).toBe(0);

    const audit = await b.api.get('/api/audit');
    expect(audit.status).toBe(200);
    expect(JSON.stringify(audit.body.items)).not.toContain(a.batch.id);
    expect(audit.body.items.every((r: { companyId: string }) => r.companyId === b.company.id)).toBe(true);

    // A, for contrast, sees its own.
    expect((await a.ownerApi.get('/api/batches')).body.batches.map((x: { id: string }) => x.id)).toEqual([a.batch.id]);
    expect((await a.ownerApi.get('/api/activity')).body.total).toBe(1);
  });
});

describe("A's settings do not reach B's sends", () => {
  it('allowDirectLive turned on in A leaves B\'s live sends refused until the drafts are in Buffer', async () => {
    await companyA();
    await t.db.companySetting.create({ data: { companyId: t.company.id, key: 'allowDirectLive', value: true } });
    const b = await companyB();
    const { batch } = await seedInB(b);
    const plan = (await b.api.get(`/api/schedule/batches/${batch.id}/plan?mode=live`)).body.plan;
    expect(plan.allowDirectLive).toBe(false);
    expect(plan.rows.length).toBe(1);
    expect(plan.rows.every((r: { needsDraftFirst: boolean }) => r.needsDraftFirst)).toBe(true);
    const res = await b.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'live', confirm: { postsXChannels: plan.count, token: plan.token } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Every post must be in Buffer as a draft before it goes live. Send the drafts first');
    expect(t.jobs.enqueued).toHaveLength(0);
    expect(fake.requests).toHaveLength(0);
  });
});

describe("A's series and brand do not reach B's posts", () => {
  it("a series id of A's named in B's post is refused when the batch is made, when posts are added and when a post is edited", async () => {
    const a = await companyA();
    const b = await companyB();
    const series = { id: a.series.id, number: 1 };
    const made = await b.api.post('/api/batches', { title: 'B', timezone: 'UTC', defaultTime: '09:00', posts: [{ title: 'One', date: '2027-06-01', caption: 'Hi', series }] });
    expect(made.status).toBe(422);
    expect(made.body.details.join(' ')).toMatch(/the series is not one of the brand's series/);

    const { batch, post } = await seedInB(b);
    const added = await b.api.post(`/api/batches/${batch.id}/posts`, { posts: [{ title: 'Two', date: '2027-06-02', caption: 'Hi', series }] });
    expect(added.status).toBe(422);
    expect(added.body.details.join(' ')).toMatch(/the series is not one of the brand's series/);

    const patched = await b.api.patch(`/api/posts/${post.id}`, { series });
    expect(patched.status).toBe(422);
    expect(patched.body.details.join(' ')).toMatch(/The series is not one of the brand's series/);

    // An import naming A's series by its slug links nothing and says so.
    const imported = await b.api.post('/api/batches/import', { json: { name: 'imp', timezone: 'UTC', defaultTime: '09:00', posts: [{ id: 'i1', date: '2027-06-03', caption: 'Hi', series: { slug: 'tips', number: 1 } }] } });
    expect(imported.status).toBe(201);
    expect(imported.body.warnings.join(' ')).toMatch(/names the series "tips", which this brand does not have/);
    expect(await t.prisma.post.count({ where: { seriesId: a.series.id } })).toBe(0);
  });

  it("the post kinds B sees come from B's brand, not from the look A chose", async () => {
    const a = await companyA();
    const brand = {
      name: 'Globex Garden', website: 'globex.example', tagline: 'Grow with us.', descriptor: '', timezone: 'Europe/London', language: 'British English', money: null,
      colours: { primary: '#2E7D32', accent: '#F9A825', dark: '#1B2A1E', light: '#F3F7F2' }, headlineWeight: 500,
      spellings: [], voice: '', visualDirection: '', logo: { wordmarkFrom: 0, markGap: 0 },
    };
    expect((await a.ownerApi.put('/api/settings/brand', brandSettingsSchema.parse(brand))).status).toBe(200);
    expect((await a.ownerApi.put('/api/settings/looks/active', { ref: 'shipped:soft' })).status).toBe(200);
    const b = await companyB();
    expect((await a.ownerApi.get('/api/posts/post-kinds')).body.direction).toBe('soft');
    expect((await b.api.get('/api/posts/post-kinds')).body.direction).toBe('clean');
    expect((await a.ownerApi.get('/api/posts/post-kinds')).body.direction).toBe('soft');
  });

  it("another currency is judged by the post's own company's brand", async () => {
    const a = await companyA();
    // A's saved brand has no other currencies; B has none saved, so it works with the demo pack's, which warns about dollars.
    const brand = {
      name: 'Globex Garden', website: 'globex.example', tagline: 'Grow with us.', descriptor: '', timezone: 'Europe/London', language: 'British English', money: null,
      colours: { primary: '#2E7D32', accent: '#F9A825', dark: '#1B2A1E', light: '#F3F7F2' }, headlineWeight: 500,
      spellings: [], voice: '', visualDirection: '', logo: { wordmarkFrom: 0, markGap: 0 },
    };
    expect((await a.ownerApi.put('/api/settings/brand', brandSettingsSchema.parse(brand))).status).toBe(200);
    const b = await companyB();
    const { post } = await seedInB(b);
    await b.db.post.update({ where: { id: post.id }, data: { caption: 'Premium is 9 dollars a month' } });
    await t.db.post.update({ where: { id: a.posts[1]!.id }, data: { caption: 'Premium is 9 dollars a month' } });
    expect((await a.ownerApi.get(`/api/posts/${a.posts[1]!.id}`)).body.warnings.join(' ')).not.toMatch(/another currency/);
    expect((await b.api.get(`/api/posts/${post.id}`)).body.warnings.join(' ')).toMatch(/caption: mentions another currency \("dollars"\)/);
    expect((await a.ownerApi.get(`/api/posts/${a.posts[1]!.id}`)).body.warnings.join(' ')).not.toMatch(/another currency/);
  });
});

describe("B's overview days are B's", () => {
  it("today on B's home page is in B's brand's time zone, not in the one A saved", async () => {
    const a = await companyA();
    const brand = {
      name: 'Globex Garden', website: 'globex.example', tagline: 'Grow with us.', descriptor: '', timezone: 'Pacific/Kiritimati', language: 'British English', money: null,
      colours: { primary: '#2E7D32', accent: '#F9A825', dark: '#1B2A1E', light: '#F3F7F2' }, headlineWeight: 500,
      spellings: [], voice: '', visualDirection: '', logo: { wordmarkFrom: 0, markGap: 0 },
    };
    expect((await a.ownerApi.put('/api/settings/brand', brandSettingsSchema.parse(brand))).status).toBe(200);
    const b = await companyB();
    // 12:00 UTC is already the next day on Kiritimati (UTC+14); B works with the demo pack's Europe/London.
    t.setNow(new Date('2027-06-01T12:00:00Z'));
    try {
      expect((await a.ownerApi.get('/api/overview/home')).body.today).toBe('2027-06-02');
      expect((await b.api.get('/api/overview/home')).body.today).toBe('2027-06-01');
      expect((await a.ownerApi.get('/api/overview/home')).body.today).toBe('2027-06-02');
    } finally {
      t.setNow(null);
    }
  });
});

describe('batch names are unique within a company only', () => {
  it('two companies may each have a batch named "Week 1"', async () => {
    const { api } = await t.signedIn('editor');
    const b = await companyB();
    const body = { name: 'Week 1', title: 'Week 1', timezone: 'UTC', defaultTime: '09:00' };
    const inA = await api.post('/api/batches', body);
    const inB = await b.api.post('/api/batches', body);
    expect(inA.status).toBe(201);
    expect(inB.status).toBe(201);
    expect(inA.body.batch.name).toBe('Week-1');
    expect(inB.body.batch.name).toBe('Week-1');
    // a second one in the same company still gets a new name
    expect((await b.api.post('/api/batches', body)).body.batch.name).toBe('Week-1-2');
  });
});
