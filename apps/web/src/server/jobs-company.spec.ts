// Jobs carry their company and check it again when they run: a job whose company is no longer active, or whose row is not
// (or no longer) that company's, does nothing, ends its run with the reason and is never retried.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { handlers, queueKey } from './jobs/index.js';
import { enqueueTracked } from './services/activity.js';
import { dbFor, scopeOf } from './scope.js';
import { createFakeBuffer, seedBatch, seedBufferAccounts } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

// The AI library stands in: every call reports one usage record, then gives up (the record is what these tests look at).
const fake = vi.hoisted(() => ({ calls: 0 }));
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({
    createAI: (options: CreateAiOptions) => ({
      draftBatch: async () => {
        fake.calls++;
        options.log?.({ kind: 'llm', task: 'draft', model: 'm', tokensIn: 1, tokensOut: 1, costUsd: 0.001 });
        throw new Error('The AI answer was not usable');
      },
    }),
  }),
}));

let t: TestApp;
const buffer = (() => {
  let f: ReturnType<typeof createFakeBuffer> | null = null;
  return { get: () => (f ??= createFakeBuffer(t)) };
})();
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(async () => {
  await t.reset();
  fake.calls = 0;
  buffer.get().reset();
  t.setFetch(buffer.get().fetch);
});

const runsOf = (companyId: string) => dbFor(t.deps, scopeOf(companyId)).activityRun.findMany({ orderBy: { createdAt: 'asc' } });

async function postOfA() {
  const owner = await t.createUser('editor');
  const { batch, posts } = await seedBatch(t, owner, { name: 'a-batch', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
  const post = posts[0]!;
  await t.db.post.update({ where: { id: post.id }, data: { renderStatus: 'queued' } });
  return { owner, batch, post };
}

describe('a payload naming another company', () => {
  it("render-post with A's post and B's company does nothing and records not found, in B", async () => {
    const { post } = await postOfA();
    const b = await t.makeCompany({ status: 'active' });
    const before = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });

    await expect(handlers.renderPost(t.deps, { companyId: b.id, postId: post.id })).resolves.toBeUndefined();

    expect(await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).toEqual(before);
    expect(await runsOf(t.company.id)).toEqual([]);
    const [run, ...rest] = await runsOf(b.id);
    expect(rest).toEqual([]);
    expect(run).toMatchObject({ kind: 'render-post', status: 'failed', postId: null, batchId: null });
    expect(run!.error).toMatch(/not found/i);
    expect(run!.finishedAt).not.toBeNull();
  });

  it('ends the run the enqueue made, and every job that names a row refuses the same way', async () => {
    const { owner, batch, post } = await postOfA();
    const b = await t.makeCompany({ status: 'active' });
    const sb = scopeOf(b.id);
    const ref = await t.db.designReference.create({ data: { companyId: t.company.id, fileKey: `${t.company.id}/brand/r/a.png`, fileName: 'a.png', contentType: 'image/png', size: 1 } });
    const cases: Array<[string, () => Promise<{ activityId: string | null }>]> = [
      ['render-post', () => enqueueTracked(sb, t.deps, 'render-post', { postId: post.id }, undefined, { title: 'Render' })],
      ['rewrite-post', () => enqueueTracked(sb, t.deps, 'rewrite-post', { postId: post.id, instruction: 'Shorter', actorId: owner.id }, undefined, { title: 'Rewrite' })],
      ['refresh-delivery', () => enqueueTracked(sb, t.deps, 'refresh-delivery', { batchId: batch.id }, undefined, { title: 'Check' })],
      ['send-batch', () => enqueueTracked(sb, t.deps, 'send-batch', { batchId: batch.id, mode: 'draft', actorId: owner.id }, undefined, { title: 'Send' })],
      ['redesign-batch', () => enqueueTracked(sb, t.deps, 'redesign-batch', { batchId: batch.id, actorId: owner.id }, undefined, { title: 'Redesign' })],
      ['analyse-reference', () => enqueueTracked(sb, t.deps, 'analyse-reference', { referenceId: ref.id }, undefined, { title: 'Describe' })],
    ];
    for (const [kind, enqueue] of cases) {
      const { activityId } = await enqueue();
      await t.jobs.drain(t.deps);
      const run = await t.prisma.activityRun.findUniqueOrThrow({ where: { id: activityId! } });
      expect(run, kind).toMatchObject({ companyId: b.id, kind, status: 'failed' });
      expect(run.error, kind).toMatch(/not found/i);
    }
    expect(await t.prisma.activityRun.count()).toBe(cases.length);
    expect(buffer.get().requests).toHaveLength(0);
    expect(await t.prisma.delivery.count()).toBe(0);
  });
});

describe('a company that is no longer active', () => {
  it('a send-batch enqueued for A, then A disabled, sends nothing when it runs', async () => {
    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
    const res = await owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(t.jobs.enqueued.map((j) => j.name)).toEqual(['send-batch']);

    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'disabled' } });
    await t.jobs.drain(t.deps);

    expect(buffer.get().requests.filter((r) => r.kind === 'create')).toHaveLength(0);
    expect(buffer.get().requests).toHaveLength(0);
    expect(await t.prisma.delivery.count()).toBe(0);
    const [run] = await runsOf(t.company.id);
    expect(run).toMatchObject({ kind: 'send-batch', status: 'failed' });
    expect(run!.error).toMatch(/not active/i);
  });

  it.each(['waiting', 'declined', 'disabled'] as const)('a %s company runs no job of any kind', async (status) => {
    const { owner, batch, post } = await postOfA();
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status } });
    const id = t.company.id;
    await handlers.renderPost(t.deps, { companyId: id, postId: post.id });
    await handlers.refreshDelivery(t.deps, { companyId: id, batchId: batch.id });
    await handlers.draftBatch(t.deps, { companyId: id, actorId: owner.id });
    await handlers.researchRun(t.deps, { companyId: id, topics: ['x'] });
    await handlers.rewritePost(t.deps, { companyId: id, postId: post.id, instruction: 'Shorter' });
    await handlers.sendBatch(t.deps, { companyId: id, batchId: batch.id, mode: 'draft', actorId: owner.id });
    await handlers.redesignBatch(t.deps, { companyId: id, batchId: batch.id, actorId: owner.id });
    expect(fake.calls).toBe(0);
    expect(buffer.get().requests).toHaveLength(0);
    const runs = await runsOf(id);
    expect(runs).toHaveLength(7);
    for (const r of runs) {
      expect(r.status, r.kind).toBe('failed');
      expect(r.error, r.kind).toMatch(/not active/i);
    }
  });
});

describe('refresh-sweep', () => {
  it('queues refreshes only for active companies, each with its own company', async () => {
    const owner = await t.createUser('editor');
    const batchIn = (companyId: string, name: string) =>
      dbFor(t.deps, scopeOf(companyId)).batch.create({ data: { companyId, name, title: name, timezone: 'UTC', defaultTime: '10:00', defaultNetworks: [], status: 'scheduled', ownerId: owner.id } });
    const mine = await batchIn(t.company.id, 'mine');
    const other = await t.makeCompany({ status: 'active' });
    const theirs = await batchIn(other.id, 'theirs');
    for (const status of ['waiting', 'declined', 'disabled'] as const) {
      const c = await t.makeCompany({ status });
      await batchIn(c.id, `of-${status}`);
    }
    await handlers.refreshSweep(t.deps, {});
    const queued = t.jobs.enqueued.map((j) => j.payload);
    expect(queued).toHaveLength(2);
    expect(queued).toEqual(expect.arrayContaining([{ companyId: t.company.id, batchId: mine.id }, { companyId: other.id, batchId: theirs.id }]));
  });
});

describe('the AI calls a job makes', () => {
  it('an AiCall written by a draft-batch job carries the job’s company', async () => {
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    const key = ['test', 'only', 'not', 'a', 'key', String(Date.now())].join('-');
    expect((await admin.post('/api/settings/ai/providers', { name: 'P', kind: 'anthropic', model: 'm', apiKey: key, tasks: ['draft'] })).status).toBe(201);
    await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 });
    const editor = await t.createUser('editor');
    const other = await t.makeCompany({ status: 'active' });

    await handlers.draftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: { count: 1, periodStart: '2026-12-01', periodEnd: '2026-12-31' } }).catch(() => undefined);

    expect(fake.calls).toBe(1);
    const calls = await t.prisma.aiCall.findMany();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ companyId: t.company.id, task: 'draft' });
    expect(await dbFor(t.deps, scopeOf(other.id)).aiCall.count()).toBe(0);
  });
});

describe('a payload without a company', () => {
  it('is a type error at enqueue', () => {
    // Never called: the point is that it does not type-check.
    const enqueue = () => {
      // @ts-expect-error companyId is required
      void t.jobs.enqueue('render-post', { postId: 'p' });
      // @ts-expect-error companyId is required
      void t.jobs.enqueue('send-batch', { batchId: 'b', mode: 'draft', actorId: 'u' });
    };
    expect(typeof enqueue).toBe('function');
  });

  it('is refused at enqueue and at run, and nothing is done', async () => {
    const { post } = await postOfA();
    await expect(t.jobs.enqueue('render-post', { postId: post.id } as never)).rejects.toThrow(/company/i);
    expect(t.jobs.enqueued).toHaveLength(0);
    for (const payload of [{ postId: post.id }, { companyId: '', postId: post.id }, { companyId: 42, postId: post.id }, { companyId: '00000000-0000-4000-8000-0000000000ff', postId: post.id }]) {
      await expect(handlers.renderPost(t.deps, payload as never)).resolves.toBeUndefined();
    }
    expect(await t.prisma.activityRun.count()).toBe(0);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } })).renderStatus).toBe('queued');
  });
});

describe('one waiting job per key, per company', () => {
  it('two companies each get their own job for the same key', async () => {
    const other = await t.makeCompany({ status: 'active' });
    expect(await t.jobs.enqueue('research-run', { companyId: t.company.id }, { singletonKey: 'research-run' })).not.toBeNull();
    expect(await t.jobs.enqueue('research-run', { companyId: other.id }, { singletonKey: 'research-run' })).not.toBeNull();
    expect(await t.jobs.enqueue('research-run', { companyId: other.id }, { singletonKey: 'research-run' })).toBeNull();
    expect(queueKey({ companyId: 'c1' }, 'k')).toBe('c1:k');
    expect(queueKey({}, 'k')).toBe('k');
    expect(queueKey({ companyId: 'c1' }, undefined)).toBeUndefined();
  });
});
