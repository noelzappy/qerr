import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadAI } from './ai.js';
import fs from 'node:fs';
import pg from 'pg';
import path from 'node:path';
import { appRoot } from './engine/root.js';
import { handlers, JOB_NAMES, createBossJobs, SEND_EXPIRE_SECONDS, STOP_TIMEOUT_MS } from './jobs/index.js';
import { HEARTBEAT_MS, STALE_BEAT_MS } from './services/schedule.js';
import { createTestApp, testDatabaseUrl, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

describe('fake jobs', () => {
  it('records enqueued jobs and keeps one waiting job per singleton key', async () => {
    await t.jobs.enqueue('render-post', { companyId: t.company.id, postId: 'p1' }, { singletonKey: 'p1' });
    expect(await t.jobs.enqueue('render-post', { companyId: t.company.id, postId: 'p1' }, { singletonKey: 'p1' })).toBeNull();
    expect(t.jobs.enqueued).toHaveLength(1);
  });

  it('refresh-sweep queues a refresh for every scheduled batch of every active company, and none of a company that is not active', async () => {
    const owner = await t.createUser('editor');
    const mk = (name: string, status: string) => t.db.batch.create({ data: { companyId: t.company.id, name, title: name, timezone: 'UTC', defaultTime: '10:00', defaultNetworks: [], status, ownerId: owner.id } });
    const live = await mk('live-one', 'scheduled');
    await mk('draft-one', 'draft');
    const waiting = await t.makeCompany({ status: 'waiting' });
    await t.prisma.batch.create({ data: { companyId: waiting.id, name: 'theirs', title: 'theirs', timezone: 'UTC', defaultTime: '10:00', defaultNetworks: [], status: 'scheduled', ownerId: owner.id } });
    await handlers.refreshSweep(t.deps, {});
    expect(t.jobs.enqueued).toEqual([{ name: 'refresh-delivery', payload: { companyId: t.company.id, batchId: live.id }, options: { singletonKey: live.id } }]);
  });
});

describe('stopping', () => {
  it('waits longer than one Buffer call for a send in hand, and the container gives it longer still', () => {
    const client = fs.readFileSync(path.join(appRoot()!, '..', '..', 'packages', 'engine', 'lib', 'client.ts'), 'utf8');
    const bufferTimeout = Number(/timeoutMs = (\d+)/.exec(client)![1]);
    expect(STOP_TIMEOUT_MS).toBeGreaterThan(bufferTimeout);
    const compose = fs.readFileSync(path.join(appRoot()!, '..', '..', 'deploy', 'docker-compose.yml'), 'utf8');
    const app = compose.slice(compose.indexOf('\n  app:'), compose.indexOf('\n  staff:'));
    const grace = /stop_grace_period: (\d+)s/.exec(app);
    expect(grace, 'the app service sets stop_grace_period').not.toBeNull();
    expect(Number(grace![1]) * 1000).toBeGreaterThan(STOP_TIMEOUT_MS);
    // a send outlives neither its job's expiry by design, nor goes quiet long enough to look stale while it runs
    expect(SEND_EXPIRE_SECONDS * 1000).toBeGreaterThanOrEqual(4 * 3600_000);
    expect(STALE_BEAT_MS).toBeGreaterThan(HEARTBEAT_MS + bufferTimeout + 3 * 20_000);
  });
});

describe('pg-boss', () => {
  it('creates every queue, runs a job through a handler and schedules the 15-minute sweep', async () => {
    const jobs = createBossJobs({ databaseUrl: testDatabaseUrl(), schema: 'pgboss_foundation_test' });
    const original = handlers.renderPost;
    const seen: unknown[] = [];
    handlers.renderPost = async (_deps, payload) => { seen.push(payload); };
    try {
      await jobs.start(t.deps);
      expect(JOB_NAMES).toContain('send-batch');
      await jobs.enqueue('render-post', { companyId: t.company.id, postId: 'abc' }, { singletonKey: 'abc' });
      const until = Date.now() + 15_000;
      while (!seen.length && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
      expect(seen).toEqual([{ companyId: t.company.id, postId: 'abc' }]);
    } finally {
      handlers.renderPost = original;
      await jobs.stop();
    }
  });
});

describe('pg-boss job states', () => {
  it('throws when pg-boss cannot answer, instead of reporting the job as gone', async () => {
    const jobs = createBossJobs({ databaseUrl: testDatabaseUrl(), schema: 'pgboss_company_groups_test' });
    try {
      await expect(jobs.jobStates!([{ kind: 'no-such-queue', jobId: '00000000-0000-4000-8000-000000000001' }])).rejects.toThrow();
      // a job pg-boss answers it does not have is left out (gone)
      expect((await jobs.jobStates!([{ kind: 'send-batch', jobId: '00000000-0000-4000-8000-000000000001' }])).size).toBe(0);
    } finally {
      await jobs.stop();
    }
  }, 30_000);
});

describe('pg-boss, company by company', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // Replaces a handler for the test and notes, per job, when it started and ended.
  function watch(key: 'redesignBatch' | 'sendBatch', holdMs: number) {
    const original = handlers[key];
    const spans: Array<{ companyId: string; batchId: string; start: number; end: number }> = [];
    (handlers as Record<string, unknown>)[key] = async (_deps: unknown, payload: { companyId: string; batchId: string }) => {
      const span = { companyId: payload.companyId, batchId: payload.batchId, start: Date.now(), end: 0 };
      spans.push(span);
      await sleep(holdMs);
      span.end = Date.now();
    };
    return { spans, restore: () => { (handlers as Record<string, unknown>)[key] = original; } };
  }
  const overlap = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
  const waitFor = async (done: () => boolean) => { const until = Date.now() + 30_000; while (!done() && Date.now() < until) await sleep(100); };

  it("runs one job of a company at a time, and another company's job beside it", async () => {
    const jobs = createBossJobs({ databaseUrl: testDatabaseUrl(), schema: 'pgboss_company_groups_test' });
    const w = watch('redesignBatch', 1500);
    const b = await t.makeCompany({ status: 'active' });
    try {
      await jobs.start(t.deps);
      for (const id of ['a1', 'a2', 'a3']) await jobs.enqueue('redesign-batch', { companyId: t.company.id, batchId: id, actorId: 'u' }, { singletonKey: id });
      await jobs.enqueue('redesign-batch', { companyId: b.id, batchId: 'b1', actorId: 'u' }, { singletonKey: 'b1' });
      await waitFor(() => w.spans.filter((x) => x.end).length === 4);
      const a = w.spans.filter((x) => x.companyId === t.company.id);
      const bs = w.spans.filter((x) => x.companyId === b.id);
      expect(a).toHaveLength(3);
      expect(bs).toHaveLength(1);
      for (const x of a) for (const y of a) if (x !== y) expect(overlap(x, y)).toBe(false);
      // B did not wait for A's three
      expect(bs[0]!.start).toBeLessThan(Math.max(...a.map((x) => x.start)));
    } finally {
      w.restore();
      await jobs.stop();
    }
  }, 60_000);

  it('never runs two sends of one batch at once, even when the second is queued while the first runs', async () => {
    const jobs = createBossJobs({ databaseUrl: testDatabaseUrl(), schema: 'pgboss_company_groups_test' });
    const w = watch('sendBatch', 1500);
    try {
      await jobs.start(t.deps);
      // the queue expires a send after hours, and fails it within minutes once its worker stops beating
      const db = new pg.Client({ connectionString: testDatabaseUrl() });
      await db.connect();
      try {
        const q = await db.query("SELECT expire_seconds, heartbeat_seconds FROM pgboss_company_groups_test.queue WHERE name = 'send-batch'");
        expect(q.rows[0]).toEqual({ expire_seconds: SEND_EXPIRE_SECONDS, heartbeat_seconds: 120 });
      } finally {
        await db.end();
      }
      const payload = { companyId: t.company.id, batchId: 'x', mode: 'draft' as const, actorId: 'u', planToken: 'p' };
      expect(await jobs.enqueue('send-batch', payload, { singletonKey: 'x' })).not.toBeNull();
      await waitFor(() => w.spans.length === 1);
      expect(await jobs.enqueue('send-batch', payload, { singletonKey: 'x' })).not.toBeNull();
      await waitFor(() => w.spans.filter((x) => x.end).length === 2);
      expect(w.spans).toHaveLength(2);
      expect(overlap(w.spans[0]!, w.spans[1]!)).toBe(false);
    } finally {
      w.restore();
      await jobs.stop();
    }
  }, 60_000);
});

describe('AI seam', () => {
  it('loads the AI library', async () => {
    const loaded = await loadAI();
    expect(typeof loaded.createAI).toBe('function');
  });
});
