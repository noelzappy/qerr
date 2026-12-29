// Job names and payloads. Payloads never contain secrets: they carry ids, and the handler reads the rest from the database.
export const JOB_NAMES = ['render-post', 'refresh-delivery', 'refresh-sweep', 'draft-batch', 'research-run', 'rewrite-post', 'send-batch', 'analyse-reference', 'redesign-batch', 'draft-template-set', 'write-pages'] as const;
export type JobName = (typeof JOB_NAMES)[number];
// The jobs that belong to one company (all but the timer).
export type CompanyJobName = Exclude<JobName, 'refresh-sweep'>;

// Every payload but the timer's carries `companyId`: the company the work belongs to (the handler works through that company's
// scope only). Every payload may carry `activityId`: the ActivityRun that shows this job's progress (see services/activity.ts). Without
// one (the timer, a test calling a handler) the handler makes its own run.
export interface JobPayloads {
  'render-post': { companyId: string; postId: string; activityId?: string };
  'refresh-delivery': { companyId: string; batchId: string; activityId?: string };
  // The 15-minute timer. Finds batches that have deliveries to check and enqueues refresh-delivery for each.
  'refresh-sweep': { activityId?: string };
  // actorId owns the batch the AI drafts; the brief says what to draft (see draftBriefSchema in services/ai-jobs.ts)
  'draft-batch': { companyId: string; actorId: string; brief?: import('../services/ai-jobs.js').DraftBrief; activityId?: string };
  'research-run': { companyId: string; actorId?: string; topics?: string[]; activityId?: string };
  'rewrite-post': { companyId: string; postId: string; instruction: string; apply?: boolean; actorId?: string; activityId?: string };
  // planToken: the plan fingerprint the person confirmed; the job sends nothing if the plan has changed since, or without one.
  'send-batch': { companyId: string; batchId: string; mode: 'draft' | 'live'; actorId: string; planToken: string; activityId?: string };
  // The AI describes one design reference picture (services/ai-jobs.ts)
  'analyse-reference': { companyId: string; referenceId: string; actorId?: string; activityId?: string };
  // The AI composes a new design for the batch's single posts, keeping their words (services/ai-design.ts); postIds narrows it.
  'redesign-batch': { companyId: string; batchId: string; actorId: string; postIds?: string[]; activityId?: string };
  // The AI writes the image of the batch's single posts as pages (services/ai-pages.ts); postIds narrows it.
  'write-pages': { companyId: string; batchId: string; actorId: string; postIds?: string[]; activityId?: string };
  // The AI drafts a template set (an own look, as a draft) from the company's website (services/template-draft.ts).
  'draft-template-set': { companyId: string; actorId: string; website: string; activityId?: string };
}

// Refuses a company job whose payload names no company (the type already requires one; this catches a cast or a stale caller).
export function assertCompanyPayload(name: JobName, payload: unknown): void {
  if (name === 'refresh-sweep') return;
  const companyId = (payload as { companyId?: unknown } | null)?.companyId;
  if (typeof companyId !== 'string' || !companyId) throw new Error(`A ${name} job must name its company`);
}

// The key pg-boss keeps one waiting job per: the caller's key inside the payload's company, so one company's waiting job
// (a research run, a draft) never stands in for, or reveals, another company's.
export function queueKey(payload: unknown, key: string | undefined): string | undefined {
  if (key === undefined) return undefined;
  const companyId = (payload as { companyId?: unknown } | null)?.companyId;
  return typeof companyId === 'string' && companyId ? `${companyId}:${key}` : key;
}

export interface EnqueueOptions {
  // At most one waiting job per key and company (render-post uses the post id).
  singletonKey?: string;
  // Seconds from now.
  startAfter?: number;
}

export interface Jobs {
  enqueue<N extends JobName>(name: N, payload: JobPayloads[N], options?: EnqueueOptions): Promise<string | null>;
  // Starts the workers. Handlers run with these deps. Safe to skip in tests, which call the handlers directly.
  start(deps: import('../deps.js').Deps): Promise<void>;
  stop(): Promise<void>;
  // The pg-boss state of each job ('created', 'retry', 'active', 'completed', 'cancelled', 'failed'); a job that no longer
  // exists is left out. Used after a restart to end runs whose job is gone.
  jobStates?(jobs: Array<{ kind: string; jobId: string }>): Promise<Map<string, string>>;
}
