// The job handlers. Each is a plain function (deps, payload) so tests call it directly without pg-boss.
// Later work replaces the stubs below one line at a time; keep the keys and signatures.
import type { Deps } from '../deps.js';
import { runAnalyseReference, runDraftBatch, runResearch, runRewrite } from '../services/ai-jobs.js';
import { pruneSystemRuns } from '../services/activity.js';
import { renderPost } from '../services/render.js';
import { runRedesign } from '../services/ai-design.js';
import { refreshDeliveries, sendBatch } from '../services/schedule.js';
import type { JobName, JobPayloads } from './types.js';
import { dbFor, scopeOf } from '../scope.js';

export type JobHandler<N extends JobName> = (deps: Deps, payload: JobPayloads[N]) => Promise<void>;
export type Handlers = { [N in JobName as CamelName<N>]: JobHandler<N> };

type CamelName<S extends string> = S extends `${infer A}-${infer B}` ? `${A}${Capitalize<CamelName<B>>}` : S;

// refresh-sweep: for each active company, look for batches with live or draft deliveries and queue a status refresh for each.
// The timer belongs to no company, so it keeps no run of its own; each check makes its own run, in its company, when its job
// starts, so the list only shows checks that really ran.
async function refreshSweep(deps: Deps, _payload: { activityId?: string } = {}): Promise<void> {
  const companies = await deps.prisma.company.findMany({ where: { status: 'active' }, select: { id: true } });
  for (const c of companies) {
    const scope = scopeOf(c.id);
    const batches = await dbFor(deps, scope).batch.findMany({ where: { status: { in: ['scheduled'] } }, select: { id: true } });
    for (const b of batches) await deps.jobs.enqueue('refresh-delivery', { companyId: c.id, batchId: b.id }, { singletonKey: b.id });
    await pruneSystemRuns(scope, deps).catch(() => undefined);
  }
}

export const handlers: Handlers = {
  renderPost,
  refreshDelivery: async (deps, payload) => { await refreshDeliveries(deps, payload); },
  refreshSweep,
  draftBatch: async (deps, payload) => { await runDraftBatch(deps, payload); },
  researchRun: async (deps, payload) => { await runResearch(deps, payload); },
  rewritePost: async (deps, payload) => { await runRewrite(deps, payload); },
  sendBatch,
  analyseReference: async (deps, payload) => { await runAnalyseReference(deps, payload); },
  redesignBatch: async (deps, payload) => { await runRedesign(deps, payload); },
};

const KEYS: Record<JobName, keyof Handlers> = {
  'render-post': 'renderPost',
  'refresh-delivery': 'refreshDelivery',
  'refresh-sweep': 'refreshSweep',
  'draft-batch': 'draftBatch',
  'research-run': 'researchRun',
  'rewrite-post': 'rewritePost',
  'send-batch': 'sendBatch',
  'analyse-reference': 'analyseReference',
  'redesign-batch': 'redesignBatch',
};

export const handlerFor = (name: JobName): JobHandler<JobName> => handlers[KEYS[name]] as JobHandler<JobName>;
