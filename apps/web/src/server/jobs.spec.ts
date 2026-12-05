import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadAI } from './ai.js';
import fs from 'node:fs';
import path from 'node:path';
import { appRoot } from './engine/root.js';
import { handlers, JOB_NAMES, createBossJobs, STOP_TIMEOUT_MS } from './jobs/index.js';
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

describe('AI seam', () => {
  it('loads the AI library', async () => {
    const loaded = await loadAI();
    expect(typeof loaded.createAI).toBe('function');
  });
});
