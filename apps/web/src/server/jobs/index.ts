// pg-boss on the app's own Postgres. Queue names and payloads are in types.ts; handlers in handlers.ts.
import { PgBoss } from 'pg-boss';
import type { Deps } from '../deps.js';
import { describeError, logger } from '../log.js';
import { handlerFor } from './handlers.js';
import { assertCompanyPayload, JOB_NAMES, queueKey, type EnqueueOptions, type JobName, type JobPayloads, type Jobs } from './types.js';

export * from './types.js';
export { handlers } from './handlers.js';

interface QueueSetting {
  // pg-boss queue policy: 'short' keeps at most one waiting job per singletonKey
  policy: 'standard' | 'short';
  retryLimit: number;
  expireInSeconds: number;
  localConcurrency: number;
  // pg-boss fails a job whose worker has not beaten for this long (its worker beats on its own while the handler runs), so a send
  // whose process died is no longer `active` within minutes, not at its expiry.
  heartbeatSeconds?: number;
}

// How long a send-batch job may run before pg-boss expires it: 4 hours.
export const SEND_EXPIRE_SECONDS = 4 * 3600;

// send-batch never retries on its own: an uncertain create must be looked at by a person, not repeated.
const SETTINGS: Record<JobName, QueueSetting> = {
  'render-post': { policy: 'short', retryLimit: 1, expireInSeconds: 600, localConcurrency: 1 },
  'refresh-delivery': { policy: 'short', retryLimit: 1, expireInSeconds: 300, localConcurrency: 1 },
  'refresh-sweep': { policy: 'short', retryLimit: 0, expireInSeconds: 300, localConcurrency: 1 },
  'draft-batch': { policy: 'short', retryLimit: 0, expireInSeconds: 1800, localConcurrency: 1 },
  'research-run': { policy: 'short', retryLimit: 0, expireInSeconds: 1800, localConcurrency: 1 },
  'rewrite-post': { policy: 'standard', retryLimit: 0, expireInSeconds: 600, localConcurrency: 1 },
  // Expires long after any send can end (Buffer's request budget, 140 per account per 15 minutes, can make a large batch take an
  // hour or more); a send that runs past it keeps its claim by its heartbeat (services/schedule.ts).
  'send-batch': { policy: 'short', retryLimit: 0, expireInSeconds: SEND_EXPIRE_SECONDS, localConcurrency: 1, heartbeatSeconds: 120 },
  'analyse-reference': { policy: 'short', retryLimit: 0, expireInSeconds: 600, localConcurrency: 1 },
  'redesign-batch': { policy: 'short', retryLimit: 0, expireInSeconds: 3600, localConcurrency: 1 },
  'draft-template-set': { policy: 'short', retryLimit: 0, expireInSeconds: 3600, localConcurrency: 1 },
  // Up to 40 posts, each with several long model answers.
  'write-pages': { policy: 'short', retryLimit: 0, expireInSeconds: 4 * 3600, localConcurrency: 1 },
};

// How many companies' render-post jobs this process holds at once, per render slot. Each company's jobs are taken RENDER_CONCURRENCY at a
// time (a pg-boss group per company, localGroupConcurrency), so the others wait in the database and the job runner takes another
// company's job meanwhile; the render queue then hands the held jobs out company by company (render-queue.ts). A held job waits at most
// POST_WAIT_MS (services/render.ts) for its turn, well inside the job's expiry.
// The limit: past 8 companies per slot with a backlog at once, a ninth company's job waits in the database until one of them drains
// (pg-boss fetches the oldest job of a company with room, which is usually that company's own next one). Fairness is per process.
export const RENDER_POST_COMPANIES_PER_SLOT = 8;

// The queues worked per company: each job is sent in its company's pg-boss group, and this process takes at most one job of a company
// at a time from each, while other companies' jobs run beside it (JOB_COMPANIES_AT_ONCE). So one company's long redesigns or sends
// never hold another company's. In this process two jobs of one company, so two sends of one batch, never run at once. Across
// processes the send's claim (services/schedule.ts claimSend) refuses a second send of a batch for as long as the first one's job is
// active in pg-boss (or cannot be told).
export const PER_COMPANY: ReadonlySet<JobName> = new Set<JobName>(['send-batch', 'draft-batch', 'research-run', 'rewrite-post', 'analyse-reference', 'redesign-batch', 'draft-template-set', 'write-pages']);
export const JOB_COMPANIES_AT_ONCE = 4;

// The pg-boss options of a queue's worker. render-post: RENDER_POST_COMPANIES_PER_SLOT times RENDER_CONCURRENCY jobs at once in this
// process, at most RENDER_CONCURRENCY of them of one company. The PER_COMPANY queues: JOB_COMPANIES_AT_ONCE at once, one per company.
export function workOptions(name: JobName, renderConcurrency = 1): { localConcurrency: number; batchSize: 1; localGroupConcurrency?: number } {
  if (PER_COMPANY.has(name)) return { localConcurrency: JOB_COMPANIES_AT_ONCE, batchSize: 1, localGroupConcurrency: 1 };
  if (name !== 'render-post') return { localConcurrency: SETTINGS[name].localConcurrency, batchSize: 1 };
  const slots = Math.max(1, renderConcurrency);
  return { localConcurrency: slots * RENDER_POST_COMPANIES_PER_SLOT, batchSize: 1, localGroupConcurrency: slots };
}

// The pg-boss group a job is sent in: render-post and the PER_COMPANY jobs are grouped by company, so workOptions can hold each
// company to its share.
export function groupOf(name: JobName, payload: unknown): { id: string } | undefined {
  const companyId = (payload as { companyId?: unknown } | null)?.companyId;
  return (name === 'render-post' || PER_COMPANY.has(name)) && typeof companyId === 'string' && companyId ? { id: companyId } : undefined;
}

// How long stopping waits for the jobs in hand: longer than one Buffer call (the engine's client gives up after 30 s), so a send that is
// waiting for Buffer's answer stores it before the process ends. deploy/docker-compose.yml gives the container longer still to stop.
export const STOP_TIMEOUT_MS = 45_000;

// renderConcurrency: RENDER_CONCURRENCY (see workOptions).
export function createBossJobs(options: { databaseUrl: string; schema?: string; renderConcurrency?: number }): Jobs {
  const boss = new PgBoss({ connectionString: options.databaseUrl, schema: options.schema ?? 'pgboss' });
  let started = false;
  let startPromise: Promise<void> | null = null;

  boss.on('error', (err: unknown) => logger.error('jobs.error', describeError(err)));

  // The queues exist as soon as enqueue is first used, so a request never fails because the workers have not started.
  async function ensureStarted(): Promise<void> {
    if (started) return;
    startPromise ??= (async () => {
      await boss.start();
      for (const name of JOB_NAMES) {
        const s = SETTINGS[name];
        await boss.createQueue(name, { policy: s.policy, retryLimit: s.retryLimit, expireInSeconds: s.expireInSeconds, ...(s.heartbeatSeconds ? { heartbeatSeconds: s.heartbeatSeconds } : {}) });
        // A queue made by an earlier version keeps its old settings: these are applied every start.
        await boss.updateQueue(name, { retryLimit: s.retryLimit, expireInSeconds: s.expireInSeconds, heartbeatSeconds: s.heartbeatSeconds ?? null });
      }
      started = true;
    })();
    await startPromise;
  }

  return {
    async enqueue<N extends JobName>(name: N, payload: JobPayloads[N], opts: EnqueueOptions = {}) {
      assertCompanyPayload(name, payload);
      await ensureStarted();
      const group = groupOf(name, payload);
      return boss.send(name, payload as object, { singletonKey: queueKey(payload, opts.singletonKey), startAfter: opts.startAfter, ...(group ? { group } : {}) });
    },

    async start(deps: Deps) {
      await ensureStarted();
      for (const name of JOB_NAMES) {
        await boss.work<JobPayloads[typeof name]>(name, workOptions(name, options.renderConcurrency), async (jobs) => {
          for (const job of jobs) {
            try {
              await handlerFor(name)(deps, job.data as never);
            } catch (err) {
              // The job id and queue only: payloads and messages stay out of the log.
              logger.error('jobs.failed', { queue: name, jobId: job.id, ...describeError(err, [deps.config.authSecret]) });
              throw err;
            }
          }
        });
      }
      // Every 15 minutes check the status of what has been sent.
      await boss.schedule('refresh-sweep', '*/15 * * * *', {});
    },

    async jobStates(jobs) {
      await ensureStarted();
      const states = new Map<string, string>();
      for (const j of jobs) {
        // An error is thrown, never read as "gone": a caller that cannot tell keeps what it guards (a send's claim).
        const found = await boss.getJobById(j.kind, j.jobId);
        if (found) states.set(j.jobId, found.state);
      }
      return states;
    },

    async stop() {
      if (!started && !startPromise) return;
      await boss.stop({ graceful: true, timeout: STOP_TIMEOUT_MS });
      started = false;
      startPromise = null;
    },
  };
}
