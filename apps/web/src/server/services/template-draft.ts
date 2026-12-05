// Drafting a company's template set from its website (the draft-template-set job): the AI library's template drafter (packages/ai
// src/template-set.ts) picks one of the candidate looks (services/template-candidates.ts) for the website, adapts its colour and font settings
// to the brand, and recomposes the first composition of each kind, each held to this company's gate; the job saves the result as the
// company's own look, a draft named "<Company> draft", and never makes it the look in use.
//
//   requestTemplateDraft(scope, deps, actor, website)  refuses before anything is queued (no provider or budget, MAX_LOOKS), then queues the
//                                                      job as an ActivityRun: { queued, alreadyQueued, activityId }
//   runDraftTemplateSet(deps, payload)                 the job (jobs/handlers.ts runs jobScope first)
//   templateDraftStatus(scope, deps, activityId)       the run: status and, when done, the new look's slug and the report per kind
//
// Checks. The drafter's `check` is the gate of services/looks.ts (gateCompositions: the look validates, then each composition is drawn with
// sample, stress and minimal copy under the engine's page checks) for that one composition. A kind whose composition fails keeps the look's own,
// and the report says why. Then the WHOLE look as it is stored is gated again, every composition, and those very records go to createOwnLook
// (which keeps only the gate's own objects); an AI composition that fails there is put back to the look's own. A draft with no AI composition
// left is refused with the reasons, and nothing is saved. No allowance (overlap, backdrop, levels) is ever set here: the drafter refuses one
// the start did not have, and the engine and the gate judge the rest. No check is weakened.
//
// Choices recorded (Task 8): the suggested colours are not saved to the brand before drafting; the model sees the company's saved palette
// (the brand folder) and the saved primary and accent colours as data. A look drafted from a pack carries the pack's rule for each slot
// (`<kind>/<index>`) but no pack provenance (it is the company's own design, not an unedited import, so no pack update is offered for it).
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { loadAI, type DraftTemplateSetInput, type TemplateKindResult, type TemplateSetDraft } from '../ai.js';
import { audit } from '../audit.js';
import type { Deps } from '../deps.js';
import { conflict, HttpError, notFound } from '../http.js';
import { engineImport } from '../engine/root.js';
import { dbFor, isCompanyAdmin, membershipOf, scopeOf, type CompanyScope } from '../scope.js';
import { activityView, enqueueTracked, readableError, trackRun, type RunHandle } from './activity.js';
import { aiReadiness, getAiConfig } from './ai-config.js';
import { brandDirFor, currentSettings, loadSnapshot } from './brand-settings.js';
import { fontFamilies, lookEngine, looksFor, type GateRecord, type Json } from './looks.js';
import { candidateLooks } from './template-candidates.js';

export const TEMPLATE_DRAFT_TITLE = 'Draft templates from the website';
const DRAFT_SUFFIX = ' draft';
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
type Actor = { id: string; email?: string | null };

export const websiteInput = z.string().trim().min(1, 'Give the website address').max(300, 'Keep the address to 300 characters').regex(/^\S+$/, 'Give the website as an address such as example.com');
export const templateDraftPayload = z.object({ companyId: z.string().min(1), actorId: z.string().min(1), website: websiteInput, activityId: z.string().optional() });

// "<Company> draft", the company's name cut so the whole name fits a look's name (LIMITS.name, 40 characters).
export function draftName(company: string, max: number): string {
  const base = company.replace(/\s+/g, ' ').trim().slice(0, Math.max(1, max - DRAFT_SUFFIX.length)).trim();
  return `${base || 'Templates'}${DRAFT_SUFFIX}`;
}
// The look's id (as SLUG in looks.ts); createOwnLook makes the stored slug free (it may add -2) and writes it as the id.
const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34).replace(/-+$/g, '') || 'templates-draft';

const NO_PROVIDER = 'No AI provider is set up for drafting. Ask an admin to add one in Settings, AI and search';
const NO_BUDGET = 'No monthly AI budget is set, so the AI cannot run. Ask an admin to set one in Settings, AI and search';
// Until a company saves its brand, the brand it reads is the example pack's (its name, website and words): a draft would be made, and paid
// for, for that example. The request and the job both refuse it.
export const NO_SAVED_BRAND = 'Save your brand first, in the setup or Settings, Brand: templates are drafted for your own brand and website, never for the example brand';
// Refusals that come before any AI call: the route answers them as 409, the job fails with them.
async function readyOrWhy(scope: CompanyScope, deps: Deps): Promise<string | null> {
  if (!(await dbFor(deps, scope).brandProfile.findUnique({ where: { companyId: scope.companyId }, select: { companyId: true } }))) return NO_SAVED_BRAND;
  const { missing } = await aiReadiness(scope, deps, 'draft');
  if (missing === 'provider') return NO_PROVIDER;
  if (missing === 'budget') return NO_BUDGET;
  const eng = await lookEngine();
  if (await dbFor(deps, scope).brandLook.count({ where: { companyId: scope.companyId } }) >= eng.MAX_LOOKS) return `Keep at most ${eng.MAX_LOOKS} looks; remove one before drafting templates`;
  return null;
}

// ---- the request ----

export async function requestTemplateDraft(scope: CompanyScope, deps: Deps, actor: Actor, website: string) {
  const why = await readyOrWhy(scope, deps);
  if (why) throw conflict(why);
  // A draft already running: the request is pointed at it, and no second job is queued (it would save a second draft). A waiting one is
  // found by the queue itself (singletonKey) below.
  const running = await runningDraft(scope, deps);
  if (running) {
    await audit(scope, deps, actor, 'ai.template_draft_requested', 'look', null, { queued: false });
    return { queued: false, alreadyQueued: true, activityId: running.id };
  }
  const { jobId, activityId } = await enqueueTracked(scope, deps, 'draft-template-set', { actorId: actor.id, website }, { singletonKey: 'draft-template-set' }, { title: TEMPLATE_DRAFT_TITLE, actorId: actor.id });
  // the queue keeps one waiting draft per company (singletonKey): a second request is pointed at the run already waiting
  await audit(scope, deps, actor, 'ai.template_draft_requested', 'look', null, { queued: jobId !== null });
  return { queued: jobId !== null, alreadyQueued: jobId === null, activityId };
}

// A queued run younger than this may be a job already handed to a worker whose run row has not yet turned `running` (an older one is
// a job that was lost; reconcileActivity fails those).
const QUEUED_MAY_RUN_MS = 60 * 60_000;
// The company's draft that is being worked on now. Asked by a run (`self`): only one asked for before it, running or queued within the
// last hour, so of two jobs that start at once the earlier goes on and the later stops, even before the earlier's row says `running`.
async function runningDraft(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'now'>, self?: string | null) {
  const db = dbFor(deps, scope).activityRun;
  const own = self ? await db.findUnique({ where: { id: self }, select: { createdAt: true } }) : null;
  const status = own
    ? { OR: [{ status: 'running' }, { status: 'queued', createdAt: { gt: new Date(deps.now().getTime() - QUEUED_MAY_RUN_MS) } }] }
    : { status: 'running' };
  return db.findFirst({
    where: { kind: 'draft-template-set', ...status, ...(self ? { id: { not: self } } : {}), ...(own ? { createdAt: { lt: own.createdAt } } : {}) },
    orderBy: { createdAt: 'asc' }, select: { id: true },
  });
}
export const TEMPLATE_DRAFT_RUNNING = 'Another template draft for this company is being made: this one was not run, so no second draft is saved';

// ---- the status ----

// A run of this company's drafts, by id; any other id (another company's run, another kind of run, none) is the same 404.
export async function templateDraftStatus(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, activityId: string) {
  const row = z.string().uuid().safeParse(activityId).success
    ? await dbFor(deps, scope).activityRun.findFirst({ where: { id: activityId, kind: 'draft-template-set' } })
    : null;
  if (!row) throw notFound('Template draft not found');
  const v = activityView(row, { result: true });
  return { activityId: v.id, status: v.status, progress: v.progress, error: v.error, createdAt: v.createdAt, finishedAt: v.finishedAt, ...(v.status === 'done' ? { result: v.result } : {}) };
}

// ---- the job ----

export function runDraftTemplateSet(deps: Deps, rawPayload: unknown) {
  const payload = templateDraftPayload.parse(rawPayload);
  const scope = scopeOf(payload.companyId);
  return trackRun(scope, deps, 'draft-template-set', payload, () => ({ title: TEMPLATE_DRAFT_TITLE, actorId: payload.actorId }), (handle) => draftNow(scope, deps, payload, handle));
}

// What a kind's report says: why the AI's composition was not kept (the drafter's reasons, or the final gate's).
const failedChecks = (g: GateRecord): string[] => g.checks.filter((k) => !k.passed).map((k) => `${k.name}: ${k.message ?? 'did not pass'}`.slice(0, 300));
const firstOfKind = (comps: Json[], kind: string): number => comps.findIndex((c) => c.kind === kind);

// Why nothing was saved: the drafter's own stop reasons (the settings step, then each kind), in words a person can read.
export function stopReasons(draft: Pick<TemplateSetDraft, 'notes' | 'kinds'>): string[] {
  const out = [...(draft.notes?.settings?.reasons ?? []).map((r) => `settings: ${r}`)];
  for (const k of draft.kinds ?? []) if (k.index === 0) for (const r of k.reasons) out.push(`${k.kind}: ${r}`);
  return [...new Set(out.map((r) => r.slice(0, 300)))].slice(0, 12);
}

async function draftNow(scope: CompanyScope, deps: Deps, payload: z.infer<typeof templateDraftPayload>, handle: RunHandle) {
  handle.progress({ step: 'Getting ready' });
  const actor = await deps.prisma.user.findUnique({ where: { id: payload.actorId }, select: { id: true, email: true, disabled: true } });
  if (!actor || actor.disabled) throw new Error('The person who asked for this draft no longer has access');
  // drafting templates is for owners and admins: someone demoted since asking gets nothing drafted in their name
  const member = await membershipOf(deps.prisma, actor.id, scope.companyId);
  if (!member || !isCompanyAdmin(member.role)) throw new Error('The person who asked for this draft is no longer an owner or admin of this company');
  const why = await readyOrWhy(scope, deps);
  if (why) throw new Error(why);
  // Two drafts never run side by side (a second job queued while one ran): the later one stops before any AI call.
  if (await runningDraft(scope, deps, handle.id)) throw new Error(TEMPLATE_DRAFT_RUNNING);
  const runId = randomUUID();
  const who = { id: actor.id, email: actor.email };
  const looks = looksFor(deps);
  const eng = await lookEngine();
  const brand = await brandDirFor(deps, scope);
  const settingsNow = currentSettings((await loadSnapshot(scope, deps)).profile);
  const company = await deps.prisma.company.findUniqueOrThrow({ where: { id: scope.companyId }, select: { name: true } });
  const candidates = await candidateLooks(deps, scope);
  // The pack version whose files a trial look of the drafter draws: the candidate whose version carries every pack file the look names (the
  // drafter's trial looks are adaptations of one candidate; a file is named by its sha, so any version carrying it carries the same bytes).
  const packVersionFor = async (look: Json): Promise<string | null> => {
    const used = (await engineImport<{ lookPackFiles(l: unknown): string[] }>('design/look')).lookPackFiles(look);
    if (!used.length) return null;
    return candidates.find((c) => c.packFiles && used.every((sha) => c.packFiles!.some((f) => f.sha256 === sha)))?.packVersionId ?? null;
  };
  const fonts = (await fontFamilies()).map((f) => ({ family: f.family, minWeight: f.minWeight, maxWeight: f.maxWeight, italic: f.italic }));
  const config = await getAiConfig(scope, deps, { runId, actorId: actor.id });
  const secrets = [...config.providers.map((p) => p.apiKey), ...(config.search ? [config.search.apiKey] : [])].filter(Boolean);
  handle.hide(...secrets);
  try {
    const { createAI } = await loadAI();
    const ai = createAI(config);
    // the gate of one composition of `look` (the drafter's trial look), by kind and index among the look's compositions of that kind
    const check: DraftTemplateSetInput['check'] = async (look, kind, index) => {
      const ofKind = (Array.isArray(look.compositions) ? (look.compositions as unknown[]) : []).filter((c): c is Json => isObj(c) && c.kind === kind);
      const target = ofKind[index];
      if (!target) return { passed: false, reasons: [`the look has no ${kind} composition ${index + 1}`] };
      const [record] = await looks.gateCompositions(scope, look as Json, [{ kind, definition: target }], actor.id, { packVersionId: await packVersionFor(look as Json) });
      return record!.passed ? { passed: true, reasons: [] } : { passed: false, reasons: failedChecks(record!) };
    };
    let draft: TemplateSetDraft;
    try {
      draft = await ai.draftTemplateSet({
        brandDir: brand.dir, website: payload.website,
        brand: { name: settingsNow.name, descriptor: settingsNow.descriptor, voice: settingsNow.voice, visualDirection: settingsNow.visualDirection, colours: { primary: settingsNow.colours.primary, accent: settingsNow.colours.accent } },
        candidates: candidates.map((c) => ({ ref: c.ref, look: c.look, ...(c.packFiles ? { packFiles: c.packFiles } : {}) })), fonts, check,
        onProgress: (p) => handle.progress(p),
      });
    } finally {
      await config.flush();
    }
    const picked = candidates.find((c) => c.ref === draft.ref);
    if (!picked || !isObj(draft.look) || !Array.isArray(draft.look.compositions)) throw new Error('The AI\'s draft could not be used, so nothing was saved');
    const kinds: TemplateKindResult[] = draft.kinds.map((k) => ({ ...k, reasons: [...k.reasons] }));
    if (!kinds.some((k) => k.source === 'ai')) throw new Error(`The AI drafted no template that passed its checks, so nothing was saved. ${stopReasons(draft).join('; ')}`.slice(0, 1500));

    handle.progress({ step: 'Checking the whole set' });
    const name = draftName(company.name, eng.LIMITS.name);
    const { compositions: drafted, ...rest } = clone(draft.look) as Json & { compositions: Json[] };
    const settings: Json = { ...rest, id: slugOf(name), name };
    const comps = drafted;
    // the picked pack look's version: its files are what the set's pack: refs name (copied into the gate's run, kept by the saved look)
    const packVersionId = picked.packVersionId ?? null;
    let records = await looks.gateCompositions(scope, { ...settings, compositions: comps }, comps.map((c) => ({ kind: String(c.kind), definition: c })), actor.id, { packVersionId });
    // an AI composition that fails the whole look's gate goes back to the look's own (the candidate's first of its kind), and the set is gated again
    let reverted = false;
    for (const k of kinds) {
      if (k.source !== 'ai') continue;
      const at = firstOfKind(comps, k.kind);
      if (at < 0 || records[at]!.passed) continue;
      const own = (picked.look.compositions as Json[]).find((c) => isObj(c) && c.kind === k.kind);
      if (!own) continue;
      comps[at] = clone(own);
      k.source = 'original';
      k.reasons = failedChecks(records[at]!).map((r) => `the check of the whole set: ${r}`);
      reverted = true;
    }
    if (reverted) records = await looks.gateCompositions(scope, { ...settings, compositions: comps }, comps.map((c) => ({ kind: String(c.kind), definition: c })), actor.id, { packVersionId });
    if (!kinds.some((k) => k.source === 'ai')) throw new Error(`The AI drafted no template that passed its checks, so nothing was saved. ${stopReasons({ notes: draft.notes, kinds }).join('; ')}`.slice(0, 1500));

    // rules follow the slot (<kind>/<index>): a pack look's rule for it, else none (createOwnLook writes defaultRule('template'))
    const seen: Record<string, number> = {};
    const compositions = comps.map((c, i) => {
      const kind = String(c.kind);
      const slot = `${kind}/${(seen[kind] = (seen[kind] ?? -1) + 1)}`;
      const rule = picked.ref.startsWith('pack:') && isObj(picked.rules) && isObj(picked.rules[slot]) ? picked.rules[slot] : undefined;
      return { kind, definition: c, enabled: true, ...(rule ? { rule } : {}), gate: records[i] };
    });
    handle.progress({ step: 'Saving the templates' });
    const saved = await looks.createOwnLook(scope, { id: actor.id, email: actor.email }, { settings, compositions, rowOrigin: `ai-draft:${picked.label}`, ...(packVersionId ? { packVersionId } : {}) });
    const failed = records.map((r, i) => ({ r, c: comps[i]! })).filter((x) => !x.r.passed).map((x) => ({ kind: String(x.c.kind), name: String(x.c.name ?? ''), reasons: failedChecks(x.r).slice(0, 3) }));
    const report = {
      look: { slug: saved.slug, name: saved.name }, picked: { from: picked.label, name: String(picked.look.name ?? '') }, why: draft.why,
      settings: draft.notes.settings, kinds, aiCompositions: kinds.filter((k) => k.source === 'ai').length,
      // compositions that did not pass the gate of the whole set (kept from the look): the look's publish refuses until they are fixed
      notPassed: failed.slice(0, 21),
      model: draft.notes.model ?? null, promptVersions: draft.notes.promptVersions, usage: draft.notes.usage ?? null,
    };
    await audit(scope, deps, who, 'ai.draft_template_set', 'look', saved.id, { runId, look: saved.slug, from: picked.label, ai: report.aiCompositions, kinds: kinds.length });
    handle.result(report);
    return report;
  } catch (e) {
    const err = e as { code?: unknown };
    await audit(scope, deps, who, 'ai.draft_template_set.failed', 'look', null, { runId, code: typeof err.code === 'string' ? err.code : null, error: readableError(e, secrets).slice(0, 1500) }).catch(() => undefined);
    if (e instanceof HttpError) throw new Error(readableError(e, secrets));
    throw e;
  }
}
