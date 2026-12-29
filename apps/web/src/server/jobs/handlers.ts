// The job handlers. Each is a plain function (deps, payload) so tests call it directly without pg-boss.
// Later work replaces the stubs below one line at a time; keep the keys and signatures.
import type { Deps } from '../deps.js';
import { runAnalyseReference, runDraftBatch, runResearch, runRewrite } from '../services/ai-jobs.js';
import { pruneSystemRuns, refuseRun } from '../services/activity.js';
import { renderPost } from '../services/render.js';
import { runRedesign } from '../services/ai-design.js';
import { runWritePages } from '../services/ai-pages.js';
import { runDraftTemplateSet } from '../services/template-draft.js';
import { endInterruptedSends, endRefusedSend, refreshDeliveries, sendBatch } from '../services/schedule.js';
import type { CompanyJobName, JobName, JobPayloads } from './types.js';
import { dbFor, isCompanyAdmin, membershipOf, scopeOf, type CompanyScope, type Member } from '../scope.js';
import { describeError, logger } from '../log.js';

export type JobHandler<N extends JobName> = (deps: Deps, payload: JobPayloads[N]) => Promise<void>;
export type Handlers = { [N in JobName as CamelName<N>]: JobHandler<N> };

type CamelName<S extends string> = S extends `${infer A}-${infer B}` ? `${A}${Capitalize<CamelName<B>>}` : S;

// ---- the company check every company job makes first ----

// The row a job works on, by job: the payload field holding its id and the model it lives in. Jobs that name no row (a draft,
// a research run) only check the company.
type NamedRow = { field: 'postId' | 'batchId' | 'referenceId'; model: 'post' | 'batch' | 'designReference'; what: string };
const NAMED: Record<CompanyJobName, NamedRow | null> = {
  'render-post': { field: 'postId', model: 'post', what: 'post' },
  'rewrite-post': { field: 'postId', model: 'post', what: 'post' },
  'refresh-delivery': { field: 'batchId', model: 'batch', what: 'batch' },
  'send-batch': { field: 'batchId', model: 'batch', what: 'batch' },
  'redesign-batch': { field: 'batchId', model: 'batch', what: 'batch' },
  'write-pages': { field: 'batchId', model: 'batch', what: 'batch' },
  'analyse-reference': { field: 'referenceId', model: 'designReference', what: 'design reference' },
  'draft-batch': null,
  'research-run': null,
  'draft-template-set': null,
};

// Who started a job, by job. 'required': the payload must name a person (a send, a draft, a redesign); 'optional': checked when
// named; 'none': the job has no actor (render-post, refresh-delivery; refresh-sweep is the timer and has no company either).
const ACTOR: Record<CompanyJobName, 'required' | 'optional' | 'none'> = {
  'send-batch': 'required', 'draft-batch': 'required', 'redesign-batch': 'required', 'draft-template-set': 'required', 'write-pages': 'required',
  'rewrite-post': 'optional', 'research-run': 'optional', 'analyse-reference': 'optional',
  'render-post': 'none', 'refresh-delivery': 'none',
};

// What the refused run is called in the activity list (it never names the row: that may be another company's).
const REFUSED_TITLE: Record<CompanyJobName, string> = {
  'render-post': 'Render', 'rewrite-post': 'Rewrite', 'refresh-delivery': 'Buffer status check', 'send-batch': 'Send batch to Buffer',
  'redesign-batch': 'Redesign with AI', 'analyse-reference': 'Describe design reference', 'draft-batch': 'AI draft', 'research-run': 'Research run',
  'draft-template-set': 'Draft templates from the website', 'write-pages': 'AI images',
};

export const REFUSED_NO_COMPANY = 'Refused: the job names no company';
export const refusedNotActive = (status: string) => `Refused: the company is not active (${status})`;
export const REFUSED_NO_ACTOR = 'Refused: the job names no person who started it';
export const REFUSED_NOT_MEMBER = 'Refused: the person who started this is no longer a member of this company';
export const refusedNotFound = (what: string) => `Refused: the ${what} was not found in this company`;
export const REFUSED_NO_PLAN = 'Refused: the send names no confirmed plan';
export const REFUSED_NOT_LIVE = 'Refused: the person who started this is no longer allowed to send this batch live';

// A refused job also ends what was left waiting for it, in the job's company only, so no page waits forever: a send's record
// (requestSend writes it `queued`) ends refused; a post queued for a render ends failed. A row the company does not hold is not
// touched (scoped), so a refusal never writes into another company. Bookkeeping: a failure is logged, never thrown, so the job
// is still not retried.
async function endWaitingRecord(deps: Deps, scope: CompanyScope, name: CompanyJobName, raw: Record<string, unknown>, reason: string): Promise<void> {
  try {
    if (name === 'send-batch' && typeof raw.batchId === 'string' && raw.batchId) await endRefusedSend(scope, deps, raw.batchId, reason, typeof raw.activityId === 'string' ? raw.activityId : null);
    if (name === 'render-post' && typeof raw.postId === 'string' && raw.postId) {
      await dbFor(deps, scope).post.updateMany({ where: { id: raw.postId, renderStatus: 'queued' }, data: { renderStatus: 'failed', renderError: reason } });
    }
  } catch (err) {
    logger.warn('jobs.refusal_cleanup_failed', { queue: name, companyId: scope.companyId, ...describeError(err, [deps.config.authSecret]) });
  }
}

// Checks a company job before it does anything, from the database, never from the payload alone: the company must exist and
// be active, the person who started it (when the job has one) must still be a member (and, for a live send, still allowed to send
// it live), a send must quote the plan that was confirmed, and the row the job names must be that company's (a job queued for a row that has since gone, been moved, or that
// was never the company's, does nothing). A refusal ends the job's run with the reason and returns null: the handler returns
// without throwing, so the queue never retries it (a send that may reach Buffer is never repeated on its own).
export async function jobScope<N extends CompanyJobName>(deps: Deps, name: N, payload: JobPayloads[N]): Promise<CompanyScope | null> {
  const raw = (payload ?? {}) as unknown as Record<string, unknown>;
  const companyId = raw.companyId;
  const refuse = async (scope: CompanyScope | null, reason: string) => {
    logger.warn('jobs.refused', { queue: name, ...(scope ? { companyId: scope.companyId } : {}), reason });
    if (scope) {
      await refuseRun(scope, deps, name, raw, `${REFUSED_TITLE[name]} (refused)`, reason);
      await endWaitingRecord(deps, scope, name, raw, reason);
    }
    return null;
  };
  if (typeof companyId !== 'string' || !companyId) return refuse(null, REFUSED_NO_COMPANY);
  const company = await deps.prisma.company.findUnique({ where: { id: companyId }, select: { id: true, status: true } });
  if (!company) return refuse(null, 'Refused: the company does not exist');
  const scope = scopeOf(company.id);
  if (company.status !== 'active') return refuse(scope, refusedNotActive(company.status));
  // The person who started it must still be a member of this company, with an account that is not disabled: a member removed
  // (or disabled) after queueing a send, a draft or a redesign gets nothing done in their name.
  const actorId = raw.actorId;
  if (ACTOR[name] === 'required' && (typeof actorId !== 'string' || !actorId)) return refuse(scope, REFUSED_NO_ACTOR);
  let member: Member | null = null;
  if (ACTOR[name] !== 'none' && actorId !== undefined && actorId !== null) {
    member = typeof actorId === 'string' && actorId ? await membershipOf(deps.prisma, actorId, scope.companyId) : null;
    const account = member ? await deps.prisma.user.findUnique({ where: { id: actorId as string }, select: { disabled: true } }) : null;
    if (!member || !account || account.disabled) return refuse(scope, REFUSED_NOT_MEMBER);
  }
  const named = NAMED[name];
  if (named) {
    const id = raw[named.field];
    const db = dbFor(deps, scope) as unknown as Record<string, { findFirst(args: unknown): Promise<unknown> }>;
    const row = typeof id === 'string' && id ? await db[named.model]!.findFirst({ where: { id }, select: { id: true } }) : null;
    if (!row) return refuse(scope, refusedNotFound(named.what));
  }
  if (name === 'send-batch') {
    // A send quotes the plan the person confirmed (requestSend puts it in): a job without one would send whatever the plan is
    // when it runs.
    if (typeof raw.planToken !== 'string' || !raw.planToken || (raw.mode !== 'draft' && raw.mode !== 'live')) return refuse(scope, REFUSED_NO_PLAN);
    // Going live is checked again as the job runs, as requestSend checked it (an admin or owner, or the batch's own author): a person
    // demoted while the send waited sends nothing live in their name.
    if (raw.mode === 'live') {
      const batch = await dbFor(deps, scope).batch.findFirst({ where: { id: raw.batchId as string }, select: { ownerId: true } });
      if (!member || !batch || !(isCompanyAdmin(member.role) || batch.ownerId === actorId)) return refuse(scope, REFUSED_NOT_LIVE);
    }
  }
  return scope;
}

// refresh-sweep: for each active company, look for batches with live or draft deliveries and queue a status refresh for each.
// The timer belongs to no company, so it keeps no run of its own; each check makes its own run, in its company, when its job
// starts, so the list only shows checks that really ran.
async function refreshSweep(deps: Deps, _payload: { activityId?: string } = {}): Promise<void> {
  const companies = await deps.prisma.company.findMany({ where: { status: 'active' }, select: { id: true } });
  for (const c of companies) {
    const scope = scopeOf(c.id);
    const batches = await dbFor(deps, scope).batch.findMany({ where: { status: { in: ['scheduled'] } }, select: { id: true } });
    for (const b of batches) await deps.jobs.enqueue('refresh-delivery', { companyId: scope.companyId, batchId: b.id }, { singletonKey: b.id });
    await pruneSystemRuns(scope, deps).catch(() => undefined);
    // Sends a stopped or crashed server left claimed or running end once pg-boss shows their job is no longer active.
    await endInterruptedSends(deps, [scope.companyId]).catch((err) => logger.warn('send.settle_failed', { companyId: scope.companyId, ...describeError(err, [deps.config.authSecret]) }));
  }
}

// Every company job starts with jobScope and hands the service the company it checked.
export const handlers: Handlers = {
  renderPost: async (deps, payload) => {
    const scope = await jobScope(deps, 'render-post', payload);
    if (scope) await renderPost(deps, { ...payload, companyId: scope.companyId });
  },
  refreshDelivery: async (deps, payload) => {
    const scope = await jobScope(deps, 'refresh-delivery', payload);
    if (scope) await refreshDeliveries(deps, { ...payload, companyId: scope.companyId });
  },
  refreshSweep,
  draftBatch: async (deps, payload) => {
    const scope = await jobScope(deps, 'draft-batch', payload);
    if (scope) await runDraftBatch(deps, { ...payload, companyId: scope.companyId });
  },
  researchRun: async (deps, payload) => {
    const scope = await jobScope(deps, 'research-run', payload);
    if (scope) await runResearch(deps, { ...payload, companyId: scope.companyId });
  },
  rewritePost: async (deps, payload) => {
    const scope = await jobScope(deps, 'rewrite-post', payload);
    if (scope) await runRewrite(deps, { ...payload, companyId: scope.companyId });
  },
  // retryLimit 0 (jobs/index.ts) and a refusal that never throws: a send is never repeated on its own.
  sendBatch: async (deps, payload) => {
    const scope = await jobScope(deps, 'send-batch', payload);
    if (scope) await sendBatch(deps, { ...payload, companyId: scope.companyId });
  },
  analyseReference: async (deps, payload) => {
    const scope = await jobScope(deps, 'analyse-reference', payload);
    if (scope) await runAnalyseReference(deps, { ...payload, companyId: scope.companyId });
  },
  redesignBatch: async (deps, payload) => {
    const scope = await jobScope(deps, 'redesign-batch', payload);
    if (scope) await runRedesign(deps, { ...payload, companyId: scope.companyId });
  },
  writePages: async (deps, payload) => {
    const scope = await jobScope(deps, 'write-pages', payload);
    if (scope) await runWritePages(deps, { ...payload, companyId: scope.companyId });
  },
  draftTemplateSet: async (deps, payload) => {
    const scope = await jobScope(deps, 'draft-template-set', payload);
    if (scope) await runDraftTemplateSet(deps, { ...payload, companyId: scope.companyId });
  },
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
  'draft-template-set': 'draftTemplateSet',
  'write-pages': 'writePages',
};

export const handlerFor = (name: JobName): JobHandler<JobName> => handlers[KEYS[name]] as JobHandler<JobName>;
