// Jobs carry their company and check it again when they run: a job whose company is no longer active, or whose row is not
// (or no longer) that company's, does nothing, ends its run with the reason and is never retried.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { handlers, queueKey } from './jobs/index.js';
import { enqueueTracked } from './services/activity.js';
import { endRefusedSend } from './services/schedule.js';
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
    // A member of both, so what refuses is the row, not the person.
    await t.addMember(b, owner, 'editor');
    const ref = await t.db.designReference.create({ data: { companyId: t.company.id, fileKey: `${t.company.id}/brand/r/a.png`, fileName: 'a.png', contentType: 'image/png', size: 1 } });
    const cases: Array<[string, () => Promise<{ activityId: string | null }>]> = [
      ['render-post', () => enqueueTracked(sb, t.deps, 'render-post', { postId: post.id }, undefined, { title: 'Render' })],
      ['rewrite-post', () => enqueueTracked(sb, t.deps, 'rewrite-post', { postId: post.id, instruction: 'Shorter', actorId: owner.id }, undefined, { title: 'Rewrite' })],
      ['refresh-delivery', () => enqueueTracked(sb, t.deps, 'refresh-delivery', { batchId: batch.id }, undefined, { title: 'Check' })],
      ['send-batch', () => enqueueTracked(sb, t.deps, 'send-batch', { batchId: batch.id, mode: 'draft', actorId: owner.id, planToken: 'x' }, undefined, { title: 'Send' })],
      ['redesign-batch', () => enqueueTracked(sb, t.deps, 'redesign-batch', { batchId: batch.id, actorId: owner.id }, undefined, { title: 'Redesign' })],
      ['write-pages', () => enqueueTracked(sb, t.deps, 'write-pages', { batchId: batch.id, actorId: owner.id }, undefined, { title: 'AI images' })],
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

  it('a refused send-batch ends the batch send record too, so a new send can be queued once the company is active again', async () => {
    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const sendDraft = async () => {
      const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
      return owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
    };
    expect((await sendDraft()).status).toBe(202);
    expect((await owner.api.get(`/api/schedule/batches/${batch.id}/deliveries`)).body.lastRun).toMatchObject({ state: 'queued' });

    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'disabled' } });
    await t.jobs.drain(t.deps);
    expect(buffer.get().requests).toHaveLength(0);
    // No other company holds a record for this batch.
    expect(await t.prisma.companySetting.count({ where: { key: `send:${batch.id}`, NOT: { companyId: t.company.id } } })).toBe(0);

    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'active' } });
    const last = (await owner.api.get(`/api/schedule/batches/${batch.id}/deliveries`)).body.lastRun;
    expect(last).toMatchObject({ state: 'refused', mode: 'draft', actorId: owner.user.id });
    expect(last.message).toMatch(/not active/i);

    expect((await sendDraft()).status).toBe(202);
    expect(t.jobs.enqueued.map((j) => j.name)).toEqual(['send-batch']);
    expect((await owner.api.get(`/api/schedule/batches/${batch.id}/deliveries`)).body.lastRun).toMatchObject({ state: 'queued' });
    await t.jobs.drain(t.deps);
    expect(buffer.get().requests.filter((r) => r.kind === 'create').length).toBeGreaterThan(0);
  });

  it('a stale refused send-batch leaves a newer queued send of the batch alone', async () => {
    const owner = await t.signedIn('editor');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const sendDraft = async () => {
      const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
      return owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
    };
    expect((await sendDraft()).status).toBe(202);
    // The first job is taken off the queue (a worker has it), and a second send is queued meanwhile.
    const stale = t.jobs.enqueued.shift()!;
    expect(stale.name).toBe('send-batch');
    expect((await sendDraft()).status).toBe(202);
    const queued = (await owner.api.get(`/api/schedule/batches/${batch.id}/deliveries`)).body.lastRun;
    expect(queued).toMatchObject({ state: 'queued' });
    // The first job is refused late (the company was disabled for a moment): the newer send's record stays queued.
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'disabled' } });
    await handlers.sendBatch(t.deps, stale.payload as never);
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'active' } });
    expect((await owner.api.get(`/api/schedule/batches/${batch.id}/deliveries`)).body.lastRun).toEqual(queued);
    expect(buffer.get().requests).toHaveLength(0);
  });

  it('a refusal ends only the record it read: a send queued between its read and its write stays queued', async () => {
    const owner = await t.signedIn('editor');
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const key = `send:${batch.id}`;
    const where = { companyId_key: { companyId: t.company.id, key } };
    // A record with no activityId (written before runs were tracked, or by a send without tracking): the refusal cannot tell
    // by its run whether it is its own, so only the conditional write keeps it from ending a newer one.
    const old = { state: 'queued', mode: 'draft', at: '2027-05-01T08:00:00.000Z', actorId: owner.user.id };
    const newer = { state: 'queued', mode: 'live', at: '2027-05-01T08:00:05.000Z', actorId: owner.user.id };
    await t.db.companySetting.create({ data: { companyId: t.company.id, key, value: old } });
    // The refusal reads the old record; before it writes, a newer send is queued (requestSend writes its record).
    let raced = 0;
    const racing = t.prisma.$extends({
      query: {
        companySetting: {
          async findUnique({ args, query }) {
            const row = await query(args);
            if (raced++ === 0) await t.prisma.companySetting.update({ where, data: { value: newer } });
            return row;
          },
        },
      },
    }) as unknown as typeof t.prisma;
    await endRefusedSend(scopeOf(t.company.id), { ...t.deps, prisma: racing }, batch.id, 'The company is not active', 'an-older-run');
    expect(raced).toBe(1);
    expect((await t.prisma.companySetting.findUniqueOrThrow({ where })).value).toEqual(newer);
    // and with nothing in between, the same refusal ends the record it read
    await endRefusedSend(scopeOf(t.company.id), t.deps, batch.id, 'The company is not active', 'an-older-run');
    expect((await t.prisma.companySetting.findUniqueOrThrow({ where })).value).toMatchObject({ state: 'refused', mode: 'live' });
  });

  it("a refused send-batch of a removed member ends the send record; a refusal for a batch not the company's writes none", async () => {
    const owner = await t.signedIn('admin');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const plan = (await owner.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
    expect((await owner.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } })).status).toBe(202);
    await t.prisma.membership.delete({ where: { userId_companyId: { userId: owner.user.id, companyId: t.company.id } } });
    await t.jobs.drain(t.deps);
    const record = await t.db.companySetting.findUniqueOrThrow({ where: { companyId_key: { companyId: t.company.id, key: `send:${batch.id}` } } });
    expect(record.value).toMatchObject({ state: 'refused' });
    expect((record.value as { message: string }).message).toMatch(/no longer a member/i);

    // B names A's batch: B gets no record for it, and A's record is not touched.
    const b = await t.makeCompany({ status: 'active' });
    const bMember = await t.createUser('admin', { company: null });
    await t.addMember(b, bMember, 'admin');
    await handlers.sendBatch(t.deps, { companyId: b.id, batchId: batch.id, mode: 'draft', actorId: bMember.id, planToken: 'x' });
    expect(await t.prisma.companySetting.count({ where: { companyId: b.id } })).toBe(0);
    expect((await t.db.companySetting.findUniqueOrThrow({ where: { companyId_key: { companyId: t.company.id, key: `send:${batch.id}` } } })).value).toEqual(record.value);
    expect(buffer.get().requests).toHaveLength(0);
  });

  it('a refused render-post does not leave its post waiting for a render forever', async () => {
    const { post } = await postOfA();
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'disabled' } });
    await handlers.renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    const row = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(row.renderStatus).toBe('failed');
    expect(row.renderError).toMatch(/not active/i);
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
    await handlers.sendBatch(t.deps, { companyId: id, batchId: batch.id, mode: 'draft', actorId: owner.id, planToken: 'x' });
    await handlers.redesignBatch(t.deps, { companyId: id, batchId: batch.id, actorId: owner.id });
    await handlers.writePages(t.deps, { companyId: id, batchId: batch.id, actorId: owner.id });
    expect(fake.calls).toBe(0);
    expect(buffer.get().requests).toHaveLength(0);
    const runs = await runsOf(id);
    expect(runs).toHaveLength(8);
    for (const r of runs) {
      expect(r.status, r.kind).toBe('failed');
      expect(r.error, r.kind).toMatch(/not active/i);
    }
  });
});

describe('the person who started the job', () => {
  const removeFromCompany = (userId: string) => t.prisma.membership.delete({ where: { userId_companyId: { userId, companyId: t.company.id } } });

  it("a removed member's queued send-batch is refused: nothing reaches Buffer, the run says why", async () => {
    for (const mode of ['draft', 'live'] as const) {
      await t.reset();
      buffer.get().reset();
      t.setFetch(buffer.get().fetch);
      const sender = await t.signedIn('admin');
      await seedBufferAccounts(t);
      const { batch } = await seedBatch(t, sender.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
      const plan = (await sender.api.get(`/api/schedule/batches/${batch.id}/plan?mode=draft`)).body.plan;
      const res = await sender.api.post(`/api/schedule/batches/${batch.id}/send`, { mode: 'draft', confirm: { postsXChannels: plan.count, token: plan.token } });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      // The live case: the same queued job, as the live send would carry it.
      if (mode === 'live') (t.jobs.enqueued[0]!.payload as { mode: string }).mode = 'live';

      await removeFromCompany(sender.user.id);
      await t.jobs.drain(t.deps);

      expect(buffer.get().requests, mode).toHaveLength(0);
      expect(await t.prisma.delivery.count()).toBe(0);
      const [run, ...rest] = await runsOf(t.company.id);
      expect(rest).toEqual([]);
      expect(run).toMatchObject({ kind: 'send-batch', status: 'failed', actorId: sender.user.id });
      expect(run!.error).toMatch(/no longer a member/i);
    }
  });

  it('refuses every job naming an actor who is not a member: removed, of another company only, unknown, or disabled', async () => {
    const { batch, post } = await postOfA();
    const removed = await t.createUser('editor');
    await removeFromCompany(removed.id);
    const elsewhere = await t.createUser('editor', { company: null });
    const other = await t.makeCompany({ status: 'active' });
    await t.addMember(other, elsewhere, 'admin');
    const disabled = await t.createUser('admin');
    await t.prisma.user.update({ where: { id: disabled.id }, data: { disabled: true } });
    const id = t.company.id;
    for (const actorId of [removed.id, elsewhere.id, '00000000-0000-4000-8000-0000000000aa', disabled.id]) {
      await handlers.draftBatch(t.deps, { companyId: id, actorId });
      await handlers.researchRun(t.deps, { companyId: id, actorId, topics: ['x'] });
      await handlers.rewritePost(t.deps, { companyId: id, postId: post.id, instruction: 'Shorter', actorId });
      await handlers.sendBatch(t.deps, { companyId: id, batchId: batch.id, mode: 'live', actorId, planToken: 'x' });
      await handlers.redesignBatch(t.deps, { companyId: id, batchId: batch.id, actorId });
      await handlers.writePages(t.deps, { companyId: id, batchId: batch.id, actorId });
      await handlers.analyseReference(t.deps, { companyId: id, referenceId: (await t.db.designReference.create({ data: { companyId: id, fileKey: `${id}/brand/r/a.png`, fileName: 'a.png', contentType: 'image/png', size: 1 } })).id, actorId });
    }
    expect(fake.calls).toBe(0);
    expect(buffer.get().requests).toHaveLength(0);
    const runs = await runsOf(id);
    expect(runs).toHaveLength(28);
    for (const r of runs) {
      expect(r.status, r.kind).toBe('failed');
      expect(r.error, r.kind).toMatch(/no longer a member/i);
      // The refused run names no row and no person of another company.
      expect(r).toMatchObject({ actorId: null, batchId: null, postId: null });
    }
  });

  it("a live send queued by an admin of a colleague's batch is refused when the admin is demoted before it runs", async () => {
    const author = await t.signedIn('editor');
    const admin = await t.signedIn('admin');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, author.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    const send = async (mode: 'draft' | 'live') => {
      const plan = (await admin.api.get(`/api/schedule/batches/${batch.id}/plan?mode=${mode}`)).body.plan;
      return admin.api.post(`/api/schedule/batches/${batch.id}/send`, { mode, confirm: { postsXChannels: plan.count, token: plan.token } });
    };
    expect((await send('draft')).status).toBe(202);
    await t.jobs.drain(t.deps);
    const drafts = buffer.get().requests.filter((r) => r.kind === 'create').length;
    expect(drafts).toBeGreaterThan(0);
    const queued = await send('live');
    expect(queued.status, JSON.stringify(queued.body)).toBe(202);

    await t.prisma.membership.update({ where: { userId_companyId: { userId: admin.user.id, companyId: t.company.id } }, data: { role: 'editor' } });
    await t.jobs.drain(t.deps);

    expect(buffer.get().requests.filter((r) => r.kind === 'create')).toHaveLength(drafts);
    expect((await t.prisma.delivery.findMany()).every((d) => d.mode === 'draft')).toBe(true);
    const run = (await runsOf(t.company.id)).at(-1)!;
    expect(run).toMatchObject({ kind: 'send-batch', status: 'failed' });
    expect(run.error).toMatch(/no longer allowed to send this batch live/);
    const record = (await author.api.get(`/api/schedule/batches/${batch.id}/deliveries`)).body.lastRun;
    expect(record).toMatchObject({ state: 'refused', mode: 'live' });
    expect(record.message).toMatch(/no longer allowed/);
  });

  it('a send-batch job that quotes no confirmed plan is refused and sends nothing', async () => {
    const owner = await t.signedIn('admin');
    await seedBufferAccounts(t);
    const { batch } = await seedBatch(t, owner.user, { name: 'june', posts: [{ key: 'p1', status: 'approved', date: '2027-06-01' }] });
    for (const planToken of [undefined, '']) {
      await handlers.sendBatch(t.deps, { companyId: t.company.id, batchId: batch.id, mode: 'draft', actorId: owner.user.id, planToken } as never);
    }
    expect(buffer.get().requests).toHaveLength(0);
    const runs = await runsOf(t.company.id);
    expect(runs.map((r) => [r.kind, r.status])).toEqual([['send-batch', 'failed'], ['send-batch', 'failed']]);
    for (const r of runs) expect(r.error).toMatch(/names no confirmed plan/);
  });

  it('a job that requires an actor is refused without one', async () => {
    const { batch } = await postOfA();
    await handlers.sendBatch(t.deps, { companyId: t.company.id, batchId: batch.id, mode: 'draft' } as never);
    await handlers.draftBatch(t.deps, { companyId: t.company.id } as never);
    await handlers.redesignBatch(t.deps, { companyId: t.company.id, batchId: batch.id } as never);
    await handlers.writePages(t.deps, { companyId: t.company.id, batchId: batch.id } as never);
    const runs = await runsOf(t.company.id);
    expect(runs.map((r) => [r.kind, r.status])).toEqual([['send-batch', 'failed'], ['draft-batch', 'failed'], ['redesign-batch', 'failed'], ['write-pages', 'failed']]);
    for (const r of runs) expect(r.error).toMatch(/names no person/i);
    expect(buffer.get().requests).toHaveLength(0);
  });

  it('jobs with no actor (render-post, refresh-delivery, refresh-sweep) skip the check', async () => {
    const { batch, post } = await postOfA();
    await handlers.renderPost(t.deps, { companyId: t.company.id, postId: post.id });
    await handlers.refreshDelivery(t.deps, { companyId: t.company.id, batchId: batch.id });
    const runs = await runsOf(t.company.id);
    expect(runs.map((r) => r.kind).sort()).toEqual(['refresh-delivery', 'render-post']);
    for (const r of runs) expect(r.error ?? '').not.toMatch(/Refused/);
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
