// Publishing template packs (the Qerr library every company can import from). The only place a pack version is written: the company app
// never publishes (it seeds its starter pack, `qerr-starter`, which is reserved here).
//
// A check or a publish is a run (a PackPublishRun row): the request validates the document (validatePackWithRules, with the files'
// bytes, and the reserved slugs), records the run and answers 202 with its id at once; the run then goes on in the background in this
// process, one at a time (one Chrome), and staff read its status and progress (looks checked out of the total, and the current look's
// name) from GET /api/packs/runs/:id until it is done or failed. A repeat of the same document joins the run still going for it, and a
// check whose gate answer is still kept is done at once. Runs left queued or running by a staff process that stopped are marked failed
// when the next one starts (failInterruptedRuns).
//
//   check            the gate: every composition of every look drawn over the fictional demo brand (brands/demo) with sample, stress
//                    and minimal copy. Stores nothing. The answer of the gate is kept in memory for a while by the document's packHash,
//                    so publishing right after a check draws nothing again.
//   publish          the gate again (or its kept answer); refuses unless every composition passed. Files first, rows last: the pack's
//                    files go to one pinned storage under packs/<packId>/<version>/files/<sha256>.<ext> and the sample pictures under
//                    .../previews/<sha256>.jpg (named by their bytes, so a publish that loses a race can only write the same bytes over a
//                    file), then, in one transaction, the Pack (for a new slug), the PackVersion (version = max + 1), its PackFile rows
//                    and the staff audit row. Publishing the same document again (same packHash) is a conflict; two publishes racing for
//                    one version number meet the [packId, version] unique key and the loser fails. A publish of a new pack that fails
//                    after writing files (the slug taken meanwhile, a time cap, storage) waits for its uploads still in flight, then
//                    deletes the files it wrote under packs/<its new id>/ and nothing else, unless the database shows a row for that
//                    pack (a commit whose answer was lost) or cannot be read.
//   time caps        a whole run (RUN_LIMITS.runMs) and each look (RUN_LIMITS.lookMs). A run over either fails with a message that says
//                    so; the gate is stopped and its Chrome closed.
//   setStatus        listed (offered to companies; refused for a pack with no version) or hidden; audited.
//
// A pack is untrusted data (AGENTS rule 11): it reaches the renderer only through validatePack/validateLook and the interpreter, and
// nothing here writes markup. Each file's bytes are checked against its sha256 and sniffed (validatePack, then again before they are
// copied into a render run); a stored preview is sniffed again when it is read back. A run's error is a message fit to show: a refusal's
// own words, a time cap's, or a general sentence (the details, masked, go to the log).
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { logSecretsOf } from '../config.js';
import type { StaffDeps, StaffMember } from '../deps.js';
import { aiImport, engineImport } from '../engine.js';
import { describeError, logger } from '../log.js';
import { HttpError } from '../middleware.js';
import { gatePack, type CompositionGate, type GateFile, type GateRequest } from '../render.js';
import { pinStorage } from '../storage/index.js';
import type { Storage } from '../storage/types.js';

type Json = Record<string, unknown>;

// Slugs staff never publish to: `qerr-starter`, the company app's seeded starter pack (the engine's shippedPack()), and `imports`, a
// segment of the company app's own pack routes (/api/packs/imports/...), which a pack's slug would collide with.
export const RESERVED_SLUGS: readonly string[] = Object.freeze(['qerr-starter', 'imports']);
export const PACK_STATUSES = ['listed', 'hidden'] as const;
export type PackStatus = (typeof PACK_STATUSES)[number];
// How long, and how many, gate answers are kept for a publish that follows an upload.
export const GATE_CACHE_MS = 60 * 60_000;
export const GATE_CACHE_MAX = 4;
// The time caps of one run: the whole run (from when it starts, Chrome's start and the files' upload included) and each look.
export const RUN_LIMITS: Readonly<RunLimits> = Object.freeze({ runMs: 60 * 60_000, lookMs: 10 * 60_000, putSettleMs: 60_000 });
// How many runs may wait behind the one running (each holds its document, up to 24 MB, in memory).
export const MAX_WAITING_RUNS = 4;
// How long, and for how many runs, the sample pictures of a finished run are kept for its status (memory only).
export const RUN_PREVIEWS_KEEP_MS = GATE_CACHE_MS;
export const RUN_PREVIEWS_MAX = 8;
export const RESTARTED = 'The staff app restarted during the check; upload the pack again';
export const SHUTTING_DOWN = 'The staff app stopped during the check; upload the pack again';
// How long a stop waits, by default, for the run in progress and its gate (deploy/docker-compose.yml gives the staff container longer).
export const SHUTDOWN_MS = 10_000;
// The answer (503) to an upload or a publish that arrives after the staff app has begun to stop.
export const STOPPING = 'The staff app is stopping; upload the pack again in a minute, once it has restarted';
export const RUN_KINDS = ['check', 'publish'] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export type RunStatus = 'queued' | 'running' | 'done' | 'failed';

// putSettleMs: how long a stopped publish waits for an upload already sent to storage to end before it deletes what it wrote, so a
// late upload does not land after the delete.
export interface RunLimits { runMs: number; lookMs: number; putSettleMs?: number }
export type PackGate = (req: GateRequest) => Promise<CompositionGate[]>;
// Gate answers by packHash (created with the app: StaffDeps.packGateCache).
export type PackGateCache = Map<string, { at: number; gates: CompositionGate[] }>;

export interface PackFileDoc {
  sha256: string;
  kind: 'picture' | 'font';
  name: string;
  mediaType: string;
  licence: string;
  source: string;
  credit: string;
  weights?: [number, number];
  style?: 'normal' | 'italic';
  data?: string;
}
export interface PackDoc {
  format: string;
  slug: string;
  name: string;
  description: string;
  looks: Json[];
  rules?: Json;
  files: PackFileDoc[];
}

// What staff see of one composition after the gate: the sample picture (a data: URI, JPEG) and each check.
export interface PreviewView {
  lookId: string;
  kind: string;
  index: number;
  name: string;
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; message?: string }>;
  image?: string;
}

// What GET /api/packs/runs/:id answers.
export interface RunView {
  id: string;
  kind: RunKind;
  status: RunStatus;
  slug: string;
  progress: { looksDone: number; looksTotal: number; currentLook: string | null };
  problems: string[];
  // The sample pictures of the gate, while this process keeps them (a check, or a publish the gate refused).
  previews: PreviewView[];
  // A publish that is done: the version it made.
  result: { version: number; pack: { slug: string; status: string } } | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

// A run over one of its time caps: its message is shown as it is.
export class RunStopped extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunStopped';
  }
}

interface AiMod { validatePackWithRules(doc: unknown, opts?: { withData?: boolean }): string[] }
interface PackMod { packHash(doc: unknown): string }
interface AssetsMod { sniff(buf: Buffer): string | null }

const EXT: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/webp': 'webp', 'font/woff2': 'woff2' };
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const isUniqueViolation = (e: unknown) => (e as { code?: unknown })?.code === 'P2002';
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const minutes = (ms: number) => (ms >= 60_000 ? plural(Math.round(ms / 60_000), 'minute') : plural(Math.max(1, Math.round(ms / 1000)), 'second'));

export const packKey = (packId: string, version: number, area: 'files' | 'previews', name: string) => `packs/${packId}/${version}/${area}/${name}`;

// The problem sentence of a composition that failed the gate.
const gateProblem = (g: CompositionGate) =>
  `looks[${JSON.stringify(g.lookId)}] ${g.kind} ${g.index + 1} ("${g.name}"): ${g.checks.filter((c) => !c.passed).map((c) => c.message ?? c.name).join('; ')}`.slice(0, 600);

const view = (g: CompositionGate): PreviewView => ({
  lookId: g.lookId, kind: g.kind, index: g.index, name: g.name, passed: g.passed, checks: g.checks,
  ...(g.preview ? { image: `data:image/jpeg;base64,${g.preview.toString('base64')}` } : {}),
});

// At start-up: every run a stopped staff process left queued or running is failed, with RESTARTED. -> how many.
export async function failInterruptedRuns(prisma: Pick<PrismaClient, 'packPublishRun'>, now: Date = new Date()): Promise<number> {
  const r = await prisma.packPublishRun.updateMany({ where: { status: { in: ['queued', 'running'] } }, data: { status: 'failed', error: RESTARTED, finishedAt: now } });
  return r.count;
}

// A promise that rejects with the signal's reason when it is aborted (the work it races is left to stop on its own).
function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

type StartResult = { ok: true; runId: string; status: RunStatus; joined: boolean } | { ok: false; status: 409 | 422 | 429 | 503; problems: string[] };
// Waits for every promise to settle, or for ms, whichever is first.
async function settle(list: Array<Promise<unknown>>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled(list), new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
  clearTimeout(timer);
}

interface Job { id: string; kind: RunKind; key: string; hash: string; doc: PackDoc; staff: StaffMember }
interface Outcome { status: 'done' | 'failed'; problems?: string[]; result?: Json; error?: string; previews?: PreviewView[] }
interface RunContext { signal: AbortSignal; onLook: (done: number, total: number, name: string) => void; lookEnded: () => void }

export function createPackPublisher(deps: Pick<StaffDeps, 'prisma' | 'storage' | 'now' | 'packGate' | 'packGateCache' | 'config' | 'packRunLimits'>) {
  const runGate: PackGate = deps.packGate ?? gatePack;
  const cache = deps.packGateCache;
  const limits = deps.packRunLimits ?? RUN_LIMITS;

  // Runs waiting their turn, the run keys (kind and packHash) of runs queued or running here, and the sample pictures of finished runs.
  const waiting: Job[] = [];
  const active = new Map<string, string>();
  const kept = new Map<string, { at: number; previews: PreviewView[] }>();
  // Starts of a run key still being recorded (between the check and the queue), so two at once make one run.
  const starting = new Map<string, Promise<StartResult>>();
  // The stop of the run in progress, for a shutdown.
  let current: AbortController | null = null;
  let pumping: Promise<void> | null = null;
  // Set by shutdown(): from then on start() refuses (503) and nothing is queued or launched.
  let stopping = false;
  // The gate calls not yet settled, themselves rather than their race with the run's stop: a gate stopped while its Chrome is still
  // launching settles only once that Chrome is up and closed again, and shutdown() waits for that before the process exits.
  const gatesInFlight = new Set<Promise<unknown>>();
  const refusedStopping = (): StartResult => ({ ok: false, status: 503, problems: [STOPPING] });

  function keep(id: string, previews: PreviewView[]) {
    const now = deps.now().getTime();
    for (const [k, v] of kept) if (now - v.at > RUN_PREVIEWS_KEEP_MS) kept.delete(k);
    if (!previews.length) return;
    while (kept.size >= RUN_PREVIEWS_MAX) kept.delete(kept.keys().next().value!);
    kept.set(id, { at: now, previews });
  }

  function cached(hash: string): CompositionGate[] | null {
    const now = deps.now().getTime();
    for (const [k, v] of cache) if (now - v.at > GATE_CACHE_MS) cache.delete(k);
    return cache.get(hash)?.gates ?? null;
  }

  async function gateOf(hash: string, doc: PackDoc, ctx: RunContext): Promise<CompositionGate[]> {
    const hit = cached(hash);
    if (hit) return hit;
    const files: GateFile[] = doc.files.map((f) => ({
      sha256: f.sha256, kind: f.kind, mediaType: f.mediaType, bytes: Buffer.from(f.data ?? '', 'base64'),
      ...(f.weights ? { weights: f.weights } : {}), ...(f.style ? { style: f.style } : {}),
    }));
    // The Chrome CHROME_PATH names (config.chromePath), else the one the engine finds. The gate is raced with the run's stop signal, so
    // a run over its cap ends even if the gate were slow to stop; the real gate closes its Chrome on the signal.
    // A run stopped before its gate starts launches nothing.
    if (ctx.signal.aborted) throw ctx.signal.reason;
    const work = runGate({ looks: doc.looks, files, chromePath: deps.config.chromePath ?? null, onLook: ctx.onLook, signal: ctx.signal });
    const settled = work.then(() => undefined, () => undefined);
    gatesInFlight.add(settled);
    void settled.then(() => gatesInFlight.delete(settled));
    const gates = await raceAbort(work, ctx.signal);
    ctx.lookEnded();
    // Only a whole answer is kept; a run the renderer could not finish (no Chrome, a file that lies) is drawn again next time.
    if (gates.length && !gates.some((g) => g.incomplete)) {
      if (cache.size >= GATE_CACHE_MAX) cache.delete(cache.keys().next().value!);
      cache.set(hash, { at: deps.now().getTime(), gates });
    }
    return gates;
  }

  // validatePackWithRules (with the files' bytes) and the reserved slug. -> the problems, and the packHash when there are none.
  async function validate(doc: unknown): Promise<{ problems: string[]; hash: string | null }> {
    const ai = await aiImport<AiMod>();
    const problems = ai.validatePackWithRules(doc, { withData: true });
    const d = doc as PackDoc;
    if (d && typeof d === 'object' && RESERVED_SLUGS.includes(d.slug)) problems.push(`slug: "${d.slug}" is reserved (${d.slug === 'qerr-starter' ? 'the pack the app seeds from its own looks' : 'a word of the company app\'s own routes'}); choose another slug`);
    if (problems.length) return { problems, hash: null };
    return { problems, hash: (await engineImport<PackMod>('design/pack')).packHash(d) };
  }

  // The problems of a gate answer: one for every composition that failed (none when all passed).
  function problemsOf(d: PackDoc, gates: CompositionGate[]): string[] {
    if (gates.length !== d.looks.reduce((n, l) => n + (Array.isArray(l.compositions) ? l.compositions.length : 0), 0)) {
      return ['gate: not every composition was drawn; upload the pack again'];
    }
    return gates.filter((g) => !g.passed).map(gateProblem);
  }

  const raced = (slug: string) => `Another publish of "${slug}" got there first; reload and check the versions before publishing again`;

  async function alreadyPublished(d: PackDoc, hash: string) {
    const existing = await deps.prisma.pack.findUnique({ where: { slug: d.slug } });
    const same = existing ? await deps.prisma.packVersion.findUnique({ where: { packId_hash: { packId: existing.id, hash } }, select: { version: true } }) : null;
    return { existing, same: same ? `This document is already published as version ${same.version} of "${d.slug}"` : null };
  }

  // Starts a check or a publish of a document. -> 422 (with the problems) for a document that does not validate, 409 for one already
  // published, 429 when too many runs wait, 503 once the staff app is stopping (nothing is then queued or launched); otherwise the run's
  // id (a run already going for the same document is joined).
  async function start(staff: StaffMember, kind: RunKind, doc: unknown): Promise<StartResult> {
    if (stopping) return refusedStopping();
    const valid = await validate(doc);
    if (stopping) return refusedStopping();
    if (!valid.hash) return { ok: false, status: 422, problems: valid.problems };
    const d = doc as PackDoc;
    const hash = valid.hash;
    const key = `${kind}:${hash}`;
    const joined = active.get(key);
    if (joined) return { ok: true, runId: joined, status: (await deps.prisma.packPublishRun.findUnique({ where: { id: joined }, select: { status: true } }))?.status as RunStatus ?? 'queued', joined: true };
    // The same document a moment ago, still being recorded: its answer is this one's (a double click makes one run).
    const opening = starting.get(key);
    if (opening) {
      const r = await opening;
      return r.ok ? { ...r, joined: true } : r;
    }
    const opened = open(staff, kind, d, hash, key);
    starting.set(key, opened);
    try {
      return await opened;
    } finally {
      starting.delete(key);
    }
  }

  async function open(staff: StaffMember, kind: RunKind, d: PackDoc, hash: string, key: string): Promise<StartResult> {
    // The same document again is answered before anything is drawn.
    if (kind === 'publish') {
      const { same } = await alreadyPublished(d, hash);
      if (same) return { ok: false, status: 409, problems: [same] };
    }
    const base = { kind, slug: d.slug, hash, staffId: staff.id, looksTotal: d.looks.length };
    // A check whose gate answer is still kept is answered at once.
    const hit = kind === 'check' ? cached(hash) : null;
    if (hit) {
      const at = deps.now();
      const row = await deps.prisma.packPublishRun.create({
        data: { ...base, status: 'done', looksDone: d.looks.length, problems: problemsOf(d, hit), startedAt: at, finishedAt: at },
      });
      keep(row.id, hit.map(view));
      return { ok: true, runId: row.id, status: 'done', joined: false };
    }
    if (stopping) return refusedStopping();
    if (waiting.length >= MAX_WAITING_RUNS) return { ok: false, status: 429, problems: [`${waiting.length} packs are already waiting to be checked; try again when one has finished`] };
    const row = await deps.prisma.packPublishRun.create({ data: { ...base, status: 'queued' } });
    // A shutdown that began while the row was being written: the run is failed at once, never queued.
    if (stopping) {
      await deps.prisma.packPublishRun.update({ where: { id: row.id }, data: { status: 'failed', error: SHUTTING_DOWN, finishedAt: deps.now() } }).catch(() => undefined);
      return refusedStopping();
    }
    active.set(key, row.id);
    waiting.push({ id: row.id, kind, key, hash, doc: d, staff });
    pump();
    return { ok: true, runId: row.id, status: 'queued', joined: false };
  }

  // Runs the waiting runs one after another (one Chrome).
  function pump() {
    if (pumping || stopping) return;
    pumping = (async () => {
      try {
        for (let job = stopping ? undefined : waiting.shift(); job; job = stopping ? undefined : waiting.shift()) await execute(job);
      } finally {
        pumping = null;
      }
    })();
  }

  async function execute(job: Job) {
    const runs = deps.prisma.packPublishRun;
    const ac = new AbortController();
    const stop = (message: string) => { if (!ac.signal.aborted) ac.abort(new RunStopped(message)); };
    let lookTimer: NodeJS.Timeout | undefined;
    // Progress is written in order, one write after another; the run's end waits for the last one.
    let progress: Promise<unknown> = Promise.resolve();
    const ctx: RunContext = {
      signal: ac.signal,
      onLook: (done, total, name) => {
        // A gate that starts a look as the run is stopped: no new timer, no progress after the run's end.
        if (ac.signal.aborted) return;
        clearTimeout(lookTimer);
        lookTimer = setTimeout(() => stop(`Checking the look "${name}" took longer than ${minutes(limits.lookMs)}, so the check was stopped and its Chrome closed. Make that look simpler or split the pack, then upload it again.`), limits.lookMs);
        const looksTotal = Math.max(0, total);
        progress = progress.then(() => runs.update({ where: { id: job.id }, data: { looksDone: Math.min(Math.max(0, done), looksTotal), looksTotal, currentLook: name.slice(0, 120) } }))
          .catch((err: unknown) => logger.warn('pack.run_progress_failed', { runId: job.id, ...describeError(err, logSecretsOf(deps.config)) }));
      },
      lookEnded: () => clearTimeout(lookTimer),
    };
    const whole = setTimeout(() => stop(`The ${job.kind} took longer than ${minutes(limits.runMs)}, so it was stopped. Split the pack into smaller ones and upload them again.`), limits.runMs);
    current = ac;
    let outcome: Outcome;
    try {
      await runs.update({ where: { id: job.id }, data: { status: 'running', startedAt: deps.now() } });
      outcome = job.kind === 'check' ? await runCheck(job, ctx) : await runPublish(job, ctx);
    } catch (err) {
      outcome = { status: 'failed', error: messageOf(err, job) };
    } finally {
      clearTimeout(whole);
      clearTimeout(lookTimer);
      active.delete(job.key);
      current = null;
    }
    await progress;
    if (outcome.previews) keep(job.id, outcome.previews);
    try {
      await runs.update({
        where: { id: job.id },
        data: {
          status: outcome.status, finishedAt: deps.now(), problems: outcome.problems ?? [], error: outcome.error ?? null,
          ...(outcome.result ? { result: outcome.result as Prisma.InputJsonValue } : {}),
          // A finished run's looks are all done (the gate does not say so after its last look).
          ...(outcome.status === 'done' ? { currentLook: null, looksDone: job.doc.looks.length, looksTotal: job.doc.looks.length } : {}),
        },
      });
    } catch (err) {
      logger.error('pack.run_finish_failed', { runId: job.id, ...describeError(err, logSecretsOf(deps.config)) });
    }
    logger.info('pack.run_finished', { runId: job.id, kind: job.kind, staffId: job.staff.id, slug: job.doc.slug, status: outcome.status, ...(outcome.result ? { version: outcome.result.version } : {}) });
  }

  // A failed run's error as staff see it: a time cap's or a refusal's own words, else a general sentence (the details, masked, to the log).
  function messageOf(err: unknown, job: Job): string {
    if (err instanceof RunStopped || err instanceof HttpError) return err.message;
    logger.error('pack.run_failed', { runId: job.id, kind: job.kind, ...describeError(err, logSecretsOf(deps.config)) });
    return `The ${job.kind === 'check' ? 'check' : 'publish'} failed on our side. Upload the pack again; if it fails again, the staff app's log has the details (run ${job.id}).`;
  }

  async function runCheck(job: Job, ctx: RunContext): Promise<Outcome> {
    const gates = await gateOf(job.hash, job.doc, ctx);
    return { status: 'done', problems: problemsOf(job.doc, gates), previews: gates.map(view) };
  }

  async function runPublish(job: Job, ctx: RunContext): Promise<Outcome> {
    const { doc: d, hash, staff } = job;
    const { existing, same } = await alreadyPublished(d, hash);
    if (same) return { status: 'failed', error: same, problems: [same] };
    const gates = await gateOf(hash, d, ctx);
    const problems = problemsOf(d, gates);
    if (problems.length) {
      return { status: 'failed', error: `The pack was not published: ${problems.length} problem${problems.length === 1 ? '' : 's'}`, problems, previews: gates.map(view) };
    }
    // A new pack's id is chosen here and its row written last, with the version: a publish that fails while writing files leaves no Pack.
    const packId = existing?.id ?? randomUUID();
    const top = existing ? await deps.prisma.packVersion.aggregate({ where: { packId }, _max: { version: true } }) : null;
    const version = (top?._max.version ?? 0) + 1;
    const stopped = () => { if (ctx.signal.aborted) throw ctx.signal.reason; };

    // Files first: the pack's files and the sample pictures, each named by the sha256 of its bytes, all to one storage (a storage
    // save during the publish cannot split the version across two buckets).
    const storage = await pinStorage(deps.storage);
    const written: string[] = [];
    // Uploads sent and not yet answered: a stopped run waits for them (up to putSettleMs) before it deletes what it wrote.
    const inFlight = new Set<Promise<unknown>>();
    const put = async (key: string, bytes: Buffer, type: string) => {
      stopped();
      written.push(key);
      const sent = storage.putObject(key, bytes, type);
      const settled = sent.then(() => undefined, () => undefined);
      inFlight.add(settled);
      void settled.then(() => inFlight.delete(settled));
      await raceAbort(sent, ctx.signal);
    };
    try {
      const files: Prisma.PackFileCreateManyVersionInput[] = [];
      for (const f of d.files) {
        const bytes = Buffer.from(f.data!, 'base64');
        if (sha256(bytes) !== f.sha256) throw new HttpError(400, 'A pack file does not match its sha256');
        const storageKey = packKey(packId, version, 'files', `${f.sha256}.${EXT[f.mediaType]}`);
        await put(storageKey, bytes, f.mediaType);
        files.push({ sha256: f.sha256, kind: f.kind, name: f.name, mediaType: f.mediaType, size: bytes.length, licence: f.licence, source: f.source, credit: f.credit, storageKey });
      }
      const previews: Array<{ lookId: string; kind: string; index: number; key: string }> = [];
      for (const g of gates) {
        if (!g.preview) continue;
        const key = packKey(packId, version, 'previews', `${sha256(g.preview)}.jpg`);
        await put(key, g.preview, 'image/jpeg');
        previews.push({ lookId: g.lookId, kind: g.kind, index: g.index, key });
      }
      stopped();

      // Rows last, in one transaction: the Pack (made, or its name and description brought up to date), the version, its files, the audit.
      const manifest = { ...d, files: d.files.map(({ data: _data, ...rest }) => rest) };
      const { pack, row } = await deps.prisma.$transaction(async (tx) => {
        const pack = existing
          ? await tx.pack.update({ where: { id: packId }, data: { name: d.name, description: d.description } })
          : await tx.pack.create({ data: { id: packId, slug: d.slug, name: d.name, description: d.description } });
        const row = await tx.packVersion.create({
          data: {
            packId, version, hash, manifest: manifest as unknown as Prisma.InputJsonValue, previews: previews as unknown as Prisma.InputJsonValue,
            publishedByStaffId: staff.id, publishedAt: deps.now(), files: { createMany: { data: files } },
          },
        });
        await tx.staffAuditLog.create({ data: { staffId: staff.id, action: 'pack.publish', detail: { slug: d.slug, packId, version, hash } } });
        return { pack, row };
      });
      return { status: 'done', result: { version: row.version, pack: { slug: pack.slug, status: pack.status } } };
    } catch (e) {
      // Only a new pack's files: its folder is this run's own (a random id nobody else wrote under). A version of an existing pack that
      // lost its race may share file names with the winner's, so its files are left.
      if (!existing) {
        if (inFlight.size) await settle([...inFlight], limits.putSettleMs ?? RUN_LIMITS.putSettleMs!);
        if (await nothingPublished(packId, job.id)) await removeWritten(storage, packId, written, job.id);
      }
      // the slug taken by a pack made meanwhile, or the version number by another publish
      if (isUniqueViolation(e)) return { status: 'failed', error: raced(d.slug), problems: [raced(d.slug)] };
      throw e;
    }
  }

  // True only when the database shows no Pack and no version for packId. A transaction can fail on the client after the database
  // committed it (the answer to COMMIT lost); then the version is published and its files must stay. When this read fails too, the
  // files stay as well: a stray file is harmless, a published version without its files is not.
  async function nothingPublished(packId: string, runId: string): Promise<boolean> {
    try {
      const [pack, version] = await Promise.all([
        deps.prisma.pack.findUnique({ where: { id: packId }, select: { id: true } }),
        deps.prisma.packVersion.findFirst({ where: { packId }, select: { id: true } }),
      ]);
      if (!pack && !version) return true;
      logger.warn('pack.run_cleanup_skipped', { runId, packId, reason: 'rows exist for the pack' });
    } catch (err) {
      logger.warn('pack.run_cleanup_skipped', { runId, packId, reason: 'the rows could not be read', ...describeError(err, logSecretsOf(deps.config)) });
    }
    return false;
  }

  // Deletes what a failed publish wrote under packs/<packId>/ (a new pack's own folder), and nothing else.
  async function removeWritten(storage: Storage, packId: string, keys: string[], runId: string) {
    const prefix = `packs/${packId}/`;
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue;
      await storage.deleteObject(key).catch((err: unknown) => logger.warn('pack.run_cleanup_failed', { runId, ...describeError(err, logSecretsOf(deps.config)) }));
    }
  }

  // A run as staff see it, or null when there is none.
  async function run(id: string): Promise<RunView | null> {
    const r = await deps.prisma.packPublishRun.findUnique({ where: { id } });
    if (!r) return null;
    const result = r.result && typeof r.result === 'object' && !Array.isArray(r.result) ? (r.result as RunView['result']) : null;
    return {
      id: r.id, kind: r.kind as RunKind, status: r.status as RunStatus, slug: r.slug,
      progress: { looksDone: r.looksDone, looksTotal: r.looksTotal, currentLook: r.currentLook },
      problems: Array.isArray(r.problems) ? r.problems.map(String) : [],
      previews: r.status === 'done' || r.status === 'failed' ? kept.get(r.id)?.previews ?? [] : [],
      result, error: r.error, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt,
    };
  }

  // Resolves when no run is waiting or running in this process (tests, and a clean stop).
  async function idle(): Promise<void> {
    while (pumping) await pumping;
  }

  // On SIGTERM: new runs are refused (503), the waiting runs and the one in progress fail with SHUTTING_DOWN, and the gate is stopped.
  // Waits, up to `ms` in all, for the run to end and for the gate itself to settle: a gate stopped while its Chrome is still launching
  // closes that Chrome only once the launch returns, so the process must not exit before then. The bound keeps a stop from hanging.
  async function shutdown(ms = SHUTDOWN_MS): Promise<void> {
    stopping = true;
    const end = Date.now() + ms;
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      active.delete(job.key);
      await deps.prisma.packPublishRun.update({ where: { id: job.id }, data: { status: 'failed', error: SHUTTING_DOWN, finishedAt: deps.now() } }).catch(() => undefined);
    }
    if (current && !current.signal.aborted) current.abort(new RunStopped(SHUTTING_DOWN));
    const quiet = async () => {
      await idle();
      while (gatesInFlight.size) await Promise.allSettled([...gatesInFlight]);
    };
    await settle([quiet()], Math.max(0, end - Date.now()));
  }

  // -> the pack, null when there is none, or 'empty' when it would be listed with no version to import.
  async function setStatus(staff: StaffMember, slug: string, status: PackStatus) {
    return deps.prisma.$transaction(async (tx) => {
      const pack = await tx.pack.findUnique({ where: { slug }, include: { _count: { select: { versions: true } } } });
      if (!pack) return null;
      if (status === 'listed' && pack._count.versions === 0) return 'empty' as const;
      const changed = await tx.pack.update({ where: { id: pack.id }, data: { status } });
      await tx.staffAuditLog.create({ data: { staffId: staff.id, action: 'pack.status', detail: { slug, packId: pack.id, from: pack.status, to: status } } });
      return changed;
    });
  }

  // Every pack with its versions (newest first) and links to each version's stored sample pictures.
  async function list() {
    const packs = await deps.prisma.pack.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        slug: true, name: true, description: true, status: true, createdAt: true,
        versions: { orderBy: { version: 'desc' }, select: { version: true, hash: true, publishedAt: true, publishedByStaffId: true, previews: true, _count: { select: { files: true } } } },
      },
    });
    return packs.map((p) => ({
      slug: p.slug, name: p.name, description: p.description, status: p.status, createdAt: p.createdAt,
      versions: p.versions.map((v) => ({
        version: v.version, hash: v.hash, publishedAt: v.publishedAt, publishedByStaffId: v.publishedByStaffId, files: v._count.files,
        previews: (Array.isArray(v.previews) ? (v.previews as Json[]) : []).map((x, n) => ({
          lookId: String(x.lookId), kind: String(x.kind), index: Number(x.index), url: `/api/packs/${p.slug}/versions/${v.version}/previews/${n}`,
        })),
      })),
    }));
  }

  // One stored sample picture, found by its place in the version's preview list (the storage key comes from the row, never the URL),
  // sniffed again before it is served. null when there is no such picture.
  async function preview(slug: string, version: number, n: number): Promise<Buffer | null> {
    const row = await deps.prisma.packVersion.findFirst({ where: { pack: { slug }, version }, select: { previews: true } });
    const list = Array.isArray(row?.previews) ? (row.previews as Json[]) : [];
    const key = list[n]?.key;
    if (typeof key !== 'string' || !key.startsWith('packs/')) return null;
    const bytes = await deps.storage.getObject(key).catch(() => null);
    if (!bytes) return null;
    const assets = await engineImport<AssetsMod>('design/assets');
    if (assets.sniff(bytes) !== 'image/jpeg') throw new HttpError(500, 'A stored preview is not a JPEG picture');
    return bytes;
  }

  return { start, run, idle, shutdown, setStatus, list, preview };
}
export type PackPublisher = ReturnType<typeof createPackPublisher>;
