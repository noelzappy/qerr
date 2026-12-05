// The render queue (LOOKS.md, section 4): who gets the one Chrome next. Three classes, in this order of importance: `post` (a
// post's finished image, someone is waiting on a batch), `preview` (the editor's picture, someone is watching), `gate` (the
// checks before a look or composition is published, slow and can wait). Within a class, companies take turns:
// the company whose last job was handed out longest ago goes first (one never served counts as oldest); within a company, first come
// first served. So one company's 200-post batch cannot starve another company's single preview.
//
//   const r = await submit({ companyId, class: 'preview', supersedeKey: `composition:${id}`, deadline: Date.now() + 30_000 }, () => draw());
//   r.status === 'done' ? r.value : r.status   // 'superseded' | 'expired'
//
// - A job still waiting when a newer one with the same (companyId, supersedeKey) arrives is replaced by it: the older one's promise
//   resolves with { status: 'superseded' } and its function never runs. A job already running is never cancelled.
// - A job whose deadline (epoch ms) has passed when its turn comes is dropped: { status: 'expired' }, never run.
// - A job that throws rejects its own promise; the queue goes on with the next.
// - Every Chrome run of the app comes through here: the render-post job (class `post`, services/render.ts), the AI designer's trial
//   drawings (`post`, ai-design.ts), the post editor's and the design editor's previews and the Looks pages' pictures (`preview`), and
//   the look checks (`gate`, look-render.ts). This file is the only caller of the render limit (withRenderSlot in render-limit.ts), and
//   only as many queued jobs as RENDER_CONCURRENCY are handed to it at a time, so a post that arrives while a gate job waits goes first.
// - A preview or gate job submitted while RENDER_QUEUE_MAX of them already wait, or while RENDER_QUEUE_MAX_PER_COMPANY (default
//   ceil(max / 2)) of its own company's already wait, is not queued: { status: 'busy' } at once, never run. A post is never refused and
//   does not count against those limits: the job runner holds how many reach the queue (jobs/index.ts: each company's render-post jobs
//   are taken RENDER_CONCURRENCY at a time, so the others wait in the database and another company's job is taken meanwhile).
import { renderConcurrency, defaultQueueMaxPerCompany, renderQueueMax, renderQueueMaxPerCompany, withRenderSlot } from './render-limit.js';

export type RenderClass = 'post' | 'preview' | 'gate';
export interface RenderTicket { companyId: string; class: RenderClass; supersedeKey?: string; deadline?: number }
export type RenderResult<T> = { status: 'done'; value: T } | { status: 'superseded' } | { status: 'expired' } | { status: 'busy' };

const RANK: Record<RenderClass, number> = { post: 0, preview: 1, gate: 2 };

interface Entry {
  ticket: RenderTicket;
  job: () => Promise<unknown>;
  settle: (r: RenderResult<unknown>) => void;
  fail: (e: unknown) => void;
  seq: number;
}

export function createRenderQueue(opts: { run?: <T>(fn: () => Promise<T>) => Promise<T>; now?: () => number; concurrency?: () => number; queueMax?: () => number; queueMaxPerCompany?: () => number } = {}) {
  const run = opts.run ?? withRenderSlot;
  const now = opts.now ?? Date.now;
  const concurrency = opts.concurrency ?? renderConcurrency;
  const queueMax = opts.queueMax ?? renderQueueMax;
  // The per-company cap: an explicit option wins; else, when a test injects its own global cap, half of that one; else the process-wide
  // setting (RENDER_QUEUE_MAX_PER_COMPANY, or half of RENDER_QUEUE_MAX).
  const queueMaxPerCompany = opts.queueMaxPerCompany ?? (opts.queueMax ? () => defaultQueueMaxPerCompany(queueMax()) : renderQueueMaxPerCompany);
  const waiting: Entry[] = [];
  // The sequence number at which each company's last job was handed out; a company not in the map was never served.
  const lastServed = new Map<string, number>();
  let served = 0;
  let active = 0;
  let seq = 0;

  // The best class first; then the company served longest ago (never served is oldest); then first come first served. One pass.
  const next = (): Entry | undefined => {
    let best = -1, bestServed = 0;
    for (let i = 0; i < waiting.length; i++) {
      const e = waiting[i]!, rank = RANK[e.ticket.class], served_ = lastServed.get(e.ticket.companyId) ?? -1;
      if (best >= 0) {
        const b = waiting[best]!, bRank = RANK[b.ticket.class];
        if (rank > bRank) continue;
        if (rank === bRank && (served_ > bestServed || (served_ === bestServed && e.seq > b.seq))) continue;
      }
      best = i; bestServed = served_;
    }
    if (best < 0) return undefined;
    const e = waiting.splice(best, 1)[0]!;
    lastServed.set(e.ticket.companyId, served++);
    return e;
  };

  // Hands out jobs while fewer than `concurrency` of them are running; each finished job hands out the next.
  function pump(): void {
    while (active < Math.max(1, concurrency())) {
      const e = next();
      if (!e) return;
      if (e.ticket.deadline !== undefined && now() > e.ticket.deadline) { e.settle({ status: 'expired' }); continue; }
      active++;
      run(e.job).then((value) => e.settle({ status: 'done', value }), (err) => e.fail(err)).finally(() => { active--; pump(); });
    }
  }

  function submit<T>(ticket: RenderTicket, job: () => Promise<T>): Promise<RenderResult<T>> {
    return new Promise<RenderResult<T>>((resolve, reject) => {
      if (ticket.supersedeKey !== undefined) {
        const i = waiting.findIndex((w) => w.ticket.companyId === ticket.companyId && w.ticket.supersedeKey === ticket.supersedeKey);
        if (i >= 0) waiting.splice(i, 1)[0]!.settle({ status: 'superseded' });
      }
      if (ticket.class !== 'post') {
        const capped = waiting.filter((w) => w.ticket.class !== 'post');
        if (capped.length >= queueMax() || capped.filter((w) => w.ticket.companyId === ticket.companyId).length >= queueMaxPerCompany()) { resolve({ status: 'busy' }); return; }
      }
      waiting.push({ ticket, job, settle: resolve as (r: RenderResult<unknown>) => void, fail: reject, seq: seq++ });
      // Started on the next tick, so jobs submitted together are ordered by class, not by arrival.
      queueMicrotask(pump);
    });
  }

  return { submit, pending: () => waiting.length };
}

const queue = createRenderQueue();
export const submit = queue.submit;
export const pendingRenders = queue.pending;
