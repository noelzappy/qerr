// The work behind the draft-batch, research-run and rewrite-post jobs. Each loads the stored AI settings, calls the
// AI seam (ai.ts) and saves what came back. Anything the AI returns is untrusted text: research results go into the
// vault as unconfirmed items, and nothing here confirms, approves or sends.
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { loadAI, loadOccasions, loadPageRules, type DraftBatchResult, type FoundFact, type ResearchResult } from '../ai.js';
import { audit } from '../audit.js';
import { noHandle, readableError, trackRun, type RunHandle } from './activity.js';
import type { Deps } from '../deps.js';
import { HttpError } from '../http.js';
import { getAiConfig, getSetting, SETTING_RESEARCH_LAST_RUN, SETTING_TOPICS, setSetting, type AiRunContext } from './ai-config.js';
import { linkVaultPhotos, vaultForAi, vaultListForAi, kindFromAi } from './ai-vault.js';
import { ensureScreenFraming } from './screen-framing.js';
import { importEngineBatch, NETWORK_NAMES } from './batches.js';
import { createVaultItemFromSystem, VAULT_KINDS } from './vault.js';
import { brandInfoFor } from '../brand.js';
import { brandDirFor, proposalOf, refreshBrandDir } from './brand-settings.js';
import { loadPost, patchPost, patchPostInput } from './posts.js';
import { splitNetworks, joinNetworks, type NetworkOverride } from './post-model.js';
import { seriesFor } from './series.js';
import { redesignNow } from './ai-design.js';
import { queuePages } from './ai-pages.js';
import { aiRulesFor, entriesFor, missingRuleMessage, withRules, yearsOf, type AiRules } from './ai-rules.js';
import { CALENDAR_ENTRY_ID, CALENDAR_MAX_ENTRIES, calendarFor } from './calendar.js';
import { dbFor, storageOf, scopeOf, type CompanyScope } from '../scope.js';

const isKind = (k: string): k is (typeof VAULT_KINDS)[number] => (VAULT_KINDS as readonly string[]).includes(k);
const SOURCE_NOTES_MAX = 20_000;
// Photos and screens need a file, which research cannot supply.
const RESEARCH_KINDS = VAULT_KINDS.filter((k) => k !== 'photo' && k !== 'screen');

// Every decrypted key in the config, so a run can keep them out of what it stores if a provider error quotes one.
const keysOf = (config: Awaited<ReturnType<typeof getAiConfig>>): string[] => [...config.providers.map((p) => p.apiKey), ...(config.search ? [config.search.apiKey] : [])].filter(Boolean);

export async function aiFor(scope: CompanyScope, deps: Deps, task: 'draft' | 'research' | 'rewrite', run: AiRunContext = {}, handle: RunHandle = noHandle) {
  // The company's own brand folder (written from Settings, Brand when it changed), handed to the library with every call.
  const brand = await brandDirFor(deps, scope);
  const config = await getAiConfig(scope, deps, run);
  handle.hide(...keysOf(config));
  if (!config.providers.some((p) => p.tasks.includes(task))) {
    throw new Error(`No AI provider is set up for ${task}. Add one in Settings, AI and search.`);
  }
  const { createAI } = await loadAI();
  return { ai: createAI(config), config, brand };
}

const vaultView = (i: { id: string; kind: string; title: string; body: string; status: string; sourceUrl: string | null; recordedAt: Date | null }) => ({
  id: i.id, kind: i.kind.replace(/_/g, '-'), title: i.title, body: i.body, status: i.status, sourceUrl: i.sourceUrl,
  recordedAt: i.recordedAt?.toISOString() ?? null,
});

// ---- research ----

export function runResearch(deps: Deps, payload: { companyId: string; actorId?: string; topics?: string[]; activityId?: string }): Promise<{ created: number; checked: number }> {
  const scope = scopeOf(payload.companyId);
  return trackRun(scope, deps, 'research-run', payload, () => ({ title: 'Research run', actorId: payload.actorId ?? null }), (handle) => researchNow(scope, deps, payload, handle));
}

const cap = (text: unknown, n: number) => String(text ?? '').slice(0, n);

// The AI library's notes for a research run, cut to a size that is safe to keep: what it searched, read and skipped
// (pages dropped as too old included) and what it dropped, with no keys and no page text.
function researchNotes(notes: unknown): Record<string, unknown> {
  const n = (notes ?? {}) as Record<string, unknown>;
  const topics = Array.isArray(n.topics) ? n.topics : [];
  const dropped = Array.isArray(n.dropped) ? n.dropped : [];
  return {
    windowStart: typeof n.windowStart === 'string' ? n.windowStart : null,
    model: typeof n.model === 'string' ? n.model : null,
    ...(typeof n.stoppedEarly === 'string' ? { stoppedEarly: cap(n.stoppedEarly, 300) } : {}),
    topics: topics.slice(0, 12).map((t) => {
      const x = (t ?? {}) as Record<string, unknown>;
      return {
        topic: cap(x.topic, 200), results: Number(x.results) || 0, pagesRead: Number(x.pagesRead) || 0,
        skipped: (Array.isArray(x.skipped) ? x.skipped : []).slice(0, 20).map((r) => cap(r, 300)),
      };
    }),
    dropped: dropped.slice(0, 40).map((d) => {
      const x = (d ?? {}) as Record<string, unknown>;
      return { title: cap(x.title, 200), reason: cap(x.reason, 300) };
    }),
  };
}

async function researchNow(scope: CompanyScope, deps: Deps, payload: { actorId?: string; topics?: string[] }, handle: RunHandle): Promise<{ created: number; checked: number }> {
  handle.progress({ step: 'Reading the vault' });
  const stored = await getSetting<unknown>(scope, deps, SETTING_TOPICS, []);
  const topics = (payload.topics?.length ? payload.topics : Array.isArray(stored) ? (stored as string[]) : []).filter((t) => typeof t === 'string' && t.trim());
  if (!topics.length) throw new Error('There are no research topics. Add some in Settings, AI and search.');
  const { ai, config, brand } = await aiFor(scope, deps, 'research', {}, handle);
  const since = await getSetting<string | null>(scope, deps, SETTING_RESEARCH_LAST_RUN, null);
  const startedAt = deps.now();
  const vault = (await dbFor(deps, scope).vaultItem.findMany({ where: { deletedAt: null }, orderBy: { updatedAt: 'desc' }, take: 300 })).map(vaultView);

  let result: ResearchResult;
  try {
    result = await ai.research({ brandDir: brand.dir, topics, vault, ...(since ? { since } : {}), onProgress: (p) => handle.progress(p) });
  } finally {
    await config.flush();
  }

  let created = 0;
  handle.progress({ step: 'Saving what was found', done: 0, total: (result.items ?? []).length });
  for (const item of result.items ?? []) {
    if (!item || typeof item.title !== 'string' || !item.title.trim()) continue;
    const urls = (Array.isArray(item.sourceUrls) ? item.sourceUrls : []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
    const found = item.foundAt ? new Date(item.foundAt) : null;
    await createVaultItemFromSystem(scope, deps, {
      kind: isKind(kindFromAi(String(item.kind))) && (RESEARCH_KINDS as readonly string[]).includes(kindFromAi(String(item.kind))) ? (kindFromAi(String(item.kind)) as (typeof VAULT_KINDS)[number]) : 'news',
      title: String(item.title),
      body: typeof item.body === 'string' ? item.body : '',
      sourceUrl: urls[0] ?? null,
      sourceNotes: `Found by AI research on ${startedAt.toISOString().slice(0, 10)}. Not checked by a person.${urls.length ? `\nSources:\n${urls.join('\n')}` : ''}`.slice(0, SOURCE_NOTES_MAX),
      recordedAt: found && !Number.isNaN(found.getTime()) ? found : null,
      tags: ['ai-research'],
      createdById: null,
    }, { id: payload.actorId ?? null });
    created += 1;
  }

  let checked = 0;
  for (const check of result.checks ?? []) {
    const target = check?.vaultItemId ? await dbFor(deps, scope).vaultItem.findUnique({ where: { id: String(check.vaultItemId) } }) : null;
    if (!target) continue;
    const urls = (Array.isArray(check.sourceUrls) ? check.sourceUrls : []).filter((u) => typeof u === 'string');
    // Notes only: a check never changes the item's status or words, so it cannot confirm or unconfirm anything.
    const line = `[AI check ${startedAt.toISOString().slice(0, 10)}] ${String(check.verdict).slice(0, 40)}: ${String(check.note ?? '').slice(0, 1000)}${urls.length ? ` (${urls.join(', ')})` : ''}`;
    await dbFor(deps, scope).vaultItem.update({ where: { id: target.id }, data: { sourceNotes: `${target.sourceNotes ? `${target.sourceNotes}\n` : ''}${line}`.slice(-SOURCE_NOTES_MAX) } });
    checked += 1;
  }

  await setSetting(scope, deps, SETTING_RESEARCH_LAST_RUN, startedAt.toISOString());
  await audit(scope, deps, payload.actorId ? { id: payload.actorId } : null, 'ai.research', 'research', null, { topics: topics.length, created, checked });
  handle.result({ created, checked, ...researchNotes((result as { notes?: unknown }).notes) });
  return { created, checked };
}

// ---- rewrite ----

const rewritePayload = z.object({ companyId: z.string().min(1), postId: z.string().min(1), instruction: z.string().trim().min(1).max(2000), apply: z.boolean().optional(), actorId: z.string().optional(), activityId: z.string().optional() });

// Returns the AI's new version of the post. Without `apply` it is not saved (the caller decides). With `apply` (what the
// post page's "Rewrite with AI" does) it is saved through the same edit as a person's, so the usual checks run, an
// approved post goes back to Writing, and a changed design is made again.
export async function runRewrite(deps: Deps, rawPayload: unknown): Promise<Record<string, unknown>> {
  const payload = rewritePayload.parse(rawPayload);
  const scope = scopeOf(payload.companyId);
  const activityId = (rawPayload as { activityId?: string }).activityId;
  return trackRun(scope, deps, 'rewrite-post', { activityId }, async () => {
    const post = await dbFor(deps, scope).post.findUnique({ where: { id: payload.postId }, select: { title: true, batchId: true } });
    return { title: `Rewrite: ${post?.title ?? 'a post'}`, actorId: payload.actorId ?? null, batchId: post?.batchId ?? null, postId: post ? payload.postId : null };
  }, (handle) => rewriteNow(scope, deps, payload, handle));
}

async function rewriteNow(scope: CompanyScope, deps: Deps, payload: z.infer<typeof rewritePayload>, handle: RunHandle): Promise<Record<string, unknown>> {
  handle.progress({ step: 'Asking the AI' });
  const post = await dbFor(deps, scope).post.findUnique({ where: { id: payload.postId } });
  if (!post) throw new Error('The post was not found');
  const { ai, config, brand } = await aiFor(scope, deps, 'rewrite', {}, handle);
  const sources = post.sources.length
    ? withRules(scope, await dbFor(deps, scope).vaultItem.findMany({ where: { id: { in: post.sources }, deletedAt: null }, include: { rule: true } }), 'rewrite')
    : [];
  // a post of a named series keeps it: the library writes its mark back from the series (the model never numbers it)
  const own = post.seriesId ? await dbFor(deps, scope).brandSeries.findFirst({ where: { id: post.seriesId }, select: { slug: true } }) : null;
  const series = own ? (await seriesFor(deps).forDrafting(scope)).filter((x) => x.slug === own.slug) : [];
  // The usage rules on the post's day: the occasions it may name (its own, and the entries whose days or lead days take that day), and
  // the uses of every other post (its own do not count against it).
  const entries = await entriesFor(scope, deps, { from: post.date, to: post.date });
  // the entry the post already names stays on offer even when its days have moved (the check then says why it no longer fits)
  const current = post.calendarEntryId && !entries.some((e) => e.id === post.calendarEntryId) ? await calendarFor(deps).get(scope, post.calendarEntryId).catch(() => null) : null;
  let rules: AiRules;
  try {
    rules = await aiRulesFor(scope, deps, { vaultIds: sources.map((i) => i.id), entries: current ? [current, ...entries] : entries, years: [Number(post.date.slice(0, 4))], batchId: post.batchId, excludePostId: post.id });
  } catch (e) {
    throw missingRuleMessage(scope, e) ?? e;
  }
  let result: Record<string, unknown>;
  try {
    result = await ai.rewrite({
      brandDir: brand.dir,
      post: { id: post.postKey, postKey: post.postKey, title: post.title, date: post.date, time: post.time, caption: post.caption, networks: splitNetworks(post.networks).overrides, design: post.design, sources: post.sources, calendarEntryId: post.calendarEntryId, ...(own && post.seriesNumber ? { series: { slug: own.slug, number: post.seriesNumber } } : {}) },
      ...(series.length ? { series } : {}),
      instruction: payload.instruction,
      // Not filtered here: the library hides what is not usable and says why when the post still cites it.
      vault: sources.map((i) => vaultForAi(i, deps.now())),
      rules,
    });
  } finally {
    await config.flush();
  }
  await audit(scope, deps, payload.actorId ? { id: payload.actorId } : null, 'ai.rewrite_post', 'post', post.id, { instruction: payload.instruction, result });
  if (!payload.apply) {
    handle.result({ postId: post.id, instruction: cap(payload.instruction, 300) });
    return result;
  }
  handle.progress({ step: 'Saving the new words' });
  const changes = await applyRewrite(scope, deps, payload, post, result);
  handle.result({ postId: post.id, instruction: cap(payload.instruction, 300), applied: true, changed: changes.fields, before: { caption: cap(post.caption, 1500) }, after: { caption: cap(changes.caption, 1500) }, approvalWithdrawn: post.status === 'approved' && changes.contentChanged });
  return result;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

// JSON with the keys in a fixed order, so two values that say the same thing compare equal (the database keeps keys in its own order).
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sort(x)])) : v);
  return JSON.stringify(sort(value));
}
const normalisedNetworks = (value: unknown) => { const { skip, overrides } = splitNetworks(value); return joinNetworks(skip, overrides); };

// The post's networks after a rewrite, or null when the rewrite changes none of them. The AI may only add or change the words of
// a network the post already goes to; an empty entry, a network the post does not go to, and a file list are ignored, and the
// settings the post already has for a network are kept.
function rewrittenNetworks(current: unknown, fromAi: unknown, defaults: string[]): Record<string, unknown> | null {
  const { skip, overrides } = splitNetworks(current);
  const merged: Record<string, NetworkOverride> = { ...overrides };
  for (const [network, offered] of Object.entries(splitNetworks(fromAi).overrides)) {
    if (!(network in overrides) && !defaults.includes(network)) continue;
    const { media: _files, ...rest } = offered;
    const real = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && !(typeof v === 'string' && !v.trim())));
    if (Object.keys(real).length) merged[network] = { ...overrides[network], ...real };
  }
  const next = joinNetworks(skip, merged);
  return canonical(next) === canonical(joinNetworks(skip, overrides)) ? null : next;
}

// Saves the AI's version as an edit by the person who asked. A rewrite that does not pass the edit checks fails the run
// with the reason and leaves the post as it was.
async function applyRewrite(scope: CompanyScope, deps: Deps, payload: z.infer<typeof rewritePayload>, post: { id: string; networks: unknown; caption: string; status: string; calendarEntryId: string | null }, result: Record<string, unknown>) {
  const actor = payload.actorId ? await deps.prisma.user.findUnique({ where: { id: payload.actorId }, select: { id: true, email: true } }) : null;
  if (!actor) throw new Error('The person who asked for the rewrite could not be found');
  const input: Record<string, unknown> = {};
  if (isText(result.title)) input.title = result.title;
  if (isText(result.caption)) input.caption = result.caption;
  if (typeof result.date === 'string') input.date = result.date;
  if (typeof result.time === 'string') input.time = result.time;
  if (result.design && typeof result.design === 'object' && !Array.isArray(result.design)) input.design = result.design;
  if (Array.isArray(result.sources)) input.sources = result.sources.filter(isText);
  // the occasion the rewritten post names (the library offers only the company's calendar entries); unchanged, it is left alone
  if ((result.calendarEntryId === null || typeof result.calendarEntryId === 'string') && result.calendarEntryId !== post.calendarEntryId) input.calendarEntryId = result.calendarEntryId;
  // Per-network captions from the AI, merged into what the post already has. Nothing changes when the AI sends nothing real.
  const before = await loadPost(scope, deps, post.id);
  const networks = rewrittenNetworks(post.networks, result.networks, before.batch.defaultNetworks);
  if (networks) input.networks = networks;
  const parsed = patchPostInput.parse(input);
  const after = await patchPost(scope, deps, actor, post.id, parsed);
  const view = (p: object, k: string) => { const v = (p as Record<string, unknown>)[k]; return canonical(k === 'networks' ? normalisedNetworks(v) : v ?? null); };
  const fields = (['title', 'caption', 'date', 'time', 'networks', 'design', 'sources', 'calendarEntryId'] as const).filter((k) => view(before, k) !== view(after, k));
  return { fields, caption: after.caption, contentChanged: fields.some((f) => f !== 'title') };
}

// ---- design references ----

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export function runAnalyseReference(deps: Deps, payload: { companyId: string; referenceId: string; actorId?: string; activityId?: string }): Promise<void> {
  const scope = scopeOf(payload.companyId);
  const meta = async () => {
    const r = await dbFor(deps, scope).designReference.findUnique({ where: { id: payload.referenceId }, select: { fileName: true } });
    return { title: `Describe design reference ${r?.fileName ?? ''}`.trim(), actorId: payload.actorId ?? null };
  };
  return trackRun(scope, deps, 'analyse-reference', payload, meta, (handle) => analyseNow(scope, deps, payload, handle));
}

// The AI looks at the picture and writes the style brief drafts are given. A failure is kept on the reference so the page can
// say what went wrong; the brief people may have edited is replaced only by a new successful analysis.
async function analyseNow(scope: CompanyScope, deps: Deps, payload: { referenceId: string; actorId?: string }, handle: RunHandle): Promise<void> {
  const ref = await dbFor(deps, scope).designReference.findUnique({ where: { id: payload.referenceId } });
  if (!ref) return;
  if (!IMAGE_TYPES.includes(ref.contentType)) throw new Error('The reference is not a picture the AI can read');
  await dbFor(deps, scope).designReference.update({ where: { id: ref.id }, data: { status: 'analysing', error: null } });
  try {
    handle.progress({ step: 'Reading the picture' });
    const data = await storageOf(deps, scope).getObject(ref.fileKey);
    const { ai, config, brand } = await aiFor(scope, deps, 'draft', { actorId: payload.actorId ?? null }, handle);
    let out;
    handle.progress({ step: 'Asking the AI to describe the style' });
    try {
      out = await ai.analyseReference({ brandDir: brand.dir, image: { mediaType: ref.contentType, data }, note: ref.note || null });
    } finally {
      await config.flush();
    }
    // The style settings the AI proposes are checked against the settings' own lists before they are stored; a proposal that
    // does not pass is left out (the brief still counts).
    const { proposal: _raw, ...rest } = out.analysis as Record<string, unknown>;
    const proposal = proposalOf(out.analysis);
    const analysis = { ...rest, ...(proposal ? { proposal } : {}) };
    await dbFor(deps, scope).designReference.update({ where: { id: ref.id }, data: { status: 'ready', analysis: analysis as Prisma.InputJsonValue, brief: out.brief.slice(0, 2000), error: null } });
    await audit(scope, deps, payload.actorId ? { id: payload.actorId } : null, 'design_reference.analysed', 'design_reference', ref.id, { promptVersion: out.notes?.promptVersion ?? null, model: out.notes?.model ?? null, proposal: !!proposal });
    // The new brief changes the company's brand folder: write it now, so the next render and draft use it. The brief is saved
    // whatever happens; a brand that cannot be written out is refused where it is used, not by failing this reference.
    await refreshBrandDir(deps, scope);
    handle.result({ referenceId: ref.id });
  } catch (err) {
    const message = readableError(err, [deps.config.authSecret]);
    await dbFor(deps, scope).designReference.update({ where: { id: ref.id }, data: { status: 'failed', error: message.slice(0, 500) } });
    throw err;
  }
}

// ---- draft ----

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// An occasion found on the web for the period (findWebOccasions) and not added to the calendar: context for the AI, with its source.
// The company's own and marked occasions come from its calendar (calendarEntryIds), never from here.
const occasionSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).refine((s) => !/[\r\n]/.test(s), 'One line'),
  date: z.string().regex(DATE),
  end: z.string().regex(DATE).optional(),
  kind: z.enum(['holiday', 'observance', 'season', 'commerce']),
  note: z.string().trim().max(300).optional(),
  source: z.string().url().max(600).refine((u) => /^https?:\/\//i.test(u), 'A web address'),
});
export const draftBriefSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  periodStart: z.string().regex(DATE, 'Use a date like 2026-12-01').optional(),
  periodEnd: z.string().regex(DATE, 'Use a date like 2026-12-31').optional(),
  count: z.number().int().min(1).max(30).optional(),
  channels: z.array(z.enum(NETWORK_NAMES)).min(1).max(4).optional(),
  timezone: z.string().min(1).max(64).optional(),
  // The team's own words for this batch (what to cover, how varied); the AI treats them as preferences, never as facts.
  guidance: z.string().trim().min(1).max(600).optional(),
  // How the posts are designed: the AI makes each single post's whole image (page, the default: services/ai-pages.ts), the look's own designs draw
  // them (look), or the AI composes each design in the look's elements (ai: services/ai-design.ts), keeping the
  // look's design as the post's other design so a person can switch back per post.
  design: z.enum(['page', 'look', 'ai']).optional(),
  // The company's calendar entries the person kept ticked for the period (left out: every marked entry of the period). Each must be the
  // company's (the route refuses another company's id as not found). A post may name one of them in calendarEntryId.
  calendarEntryIds: z.array(CALENDAR_ENTRY_ID).max(CALENDAR_MAX_ENTRIES).optional(),
  // Occasions found on the web and not added to the calendar, ticked by the person: context for the AI, never vault facts.
  occasions: z.array(occasionSchema).max(20).optional(),
});
export type DraftBrief = z.infer<typeof draftBriefSchema>;

const draftPayload = z.object({ companyId: z.string().min(1), actorId: z.string().min(1), brief: draftBriefSchema.optional(), activityId: z.string().optional() });

export const draftTitle = (deps: Pick<Deps, 'now'>, brief: DraftBrief = {}): string =>
  brief.title ?? `AI draft for ${monthLabel(brief.periodStart && brief.periodEnd ? brief.periodStart : nextMonth(deps.now()).from)}`;

const monthLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// The first and last day of the month after `now`, which is what a brief without a period means.
function nextMonth(now: Date): { from: string; to: string } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export const FOUND_WHILE_DRAFTING_TAG = 'found-while-drafting';

// Saves the facts a draft found on the web as unconfirmed vault items; returns the AI's id of each -> the new item's id.
async function saveFoundFacts(scope: CompanyScope, deps: Deps, found: FoundFact[], actor: { id: string; email: string }, periodFrom: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const f of found.slice(0, 12)) {
    if (!f || typeof f.id !== 'string' || typeof f.title !== 'string' || !f.title.trim()) continue;
    const urls = (Array.isArray(f.sourceUrls) ? f.sourceUrls : []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
    if (!urls.length) continue;
    const kind = kindFromAi(String(f.kind));
    const item = await createVaultItemFromSystem(scope, deps, {
      kind: isKind(kind) && (RESEARCH_KINDS as readonly string[]).includes(kind) ? kind : 'news',
      title: f.title, body: typeof f.body === 'string' ? f.body : '', sourceUrl: urls[0]!,
      sourceNotes: `Found on the web while drafting the batch for ${monthLabel(periodFrom)} (${deps.now().toISOString().slice(0, 10)}). Not checked by a person.\nSource:\n${urls.join('\n')}`.slice(0, SOURCE_NOTES_MAX),
      tags: [FOUND_WHILE_DRAFTING_TAG], createdById: null,
    }, actor);
    ids.set(f.id, item.id);
  }
  return ids;
}

const problemsText = (e: unknown): string => {
  if (e instanceof HttpError && Array.isArray(e.details)) return `${e.message}: ${(e.details as unknown[]).map(String).join('; ')}`;
  return String((e as Error)?.message ?? e);
};

// Asks the AI for a batch and makes it a real one: a draft batch owned by the person who asked, imported through the same
// path as a batch file (so every engine and design rule applies), with each post linked to its vault sources, the AI's
// warnings on the post, and the drafter's notes kept on the batch. Rendering is queued by the import. All or nothing: if
// the AI fails, the budget is used up or the answer does not pass the checks, no batch is made, the failure is written to
// the audit log as `ai.draft_batch.failed`, and the job fails so it shows as failed.
export async function runDraftBatch(deps: Deps, rawPayload: unknown): Promise<{ batchId: string; posts: number }> {
  const payload = draftPayload.parse(rawPayload);
  const scope = scopeOf(payload.companyId);
  return trackRun(scope, deps, 'draft-batch', payload, () => ({ title: draftTitle(deps, payload.brief), actorId: payload.actorId }), (handle) => draftNow(scope, deps, payload, handle));
}

async function draftNow(scope: CompanyScope, deps: Deps, payload: z.infer<typeof draftPayload>, handle: RunHandle): Promise<{ batchId: string; posts: number }> {
  handle.progress({ step: 'Reading the vault' });
  const actor = await deps.prisma.user.findUnique({ where: { id: payload.actorId } });
  if (!actor || actor.disabled) throw new Error('The person who asked for this draft no longer has access');
  const brief = payload.brief ?? {};
  const runId = randomUUID();
  const period = brief.periodStart && brief.periodEnd ? { from: brief.periodStart, to: brief.periodEnd } : nextMonth(deps.now());
  const timezone = brief.timezone ?? brandInfoFor(await brandDirFor(deps, scope)).timezone;
  let spent: Awaited<ReturnType<typeof getAiConfig>> | null = null;

  try {
    const { ai, config, brand } = await aiFor(scope, deps, 'draft', { runId, actorId: actor.id }, handle);
    spent = config;
    // Only what a person has confirmed, that is current and (photos, screens) has its rights settled is offered: the AI is
    // sent nothing else, and its library rejects a post that cites or pictures anything else (vaultListForAi).
    // An item without a usage rule row is never offered (and logged as the fault it is).
    const items = withRules(scope, await dbFor(deps, scope).vaultItem.findMany({
      where: { deletedAt: null, status: 'confirmed' },
      orderBy: { updatedAt: 'desc' }, take: 500, include: { rule: true },
    }), 'draft');
    const recurring = await seriesFor(deps).forDrafting(scope);
    const vault = vaultListForAi(items, deps.now());
    // One occasion list: the company's marked calendar entries of the period (those the person kept ticked), which a post may name in
    // calendarEntryId; the brief's `occasions` add only what the web found and nobody added to the calendar.
    const entries = await entriesFor(scope, deps, period, brief.calendarEntryIds);
    let rules: AiRules;
    try {
      rules = await aiRulesFor(scope, deps, { vaultIds: vault.map((v) => String(v.id)), entries, years: yearsOf(period.from, period.to) });
    } catch (e) {
      throw missingRuleMessage(scope, e) ?? e;
    }
    let result: DraftBatchResult;
    try {
      await ensureScreenFraming(scope, deps, items);
      result = await ai.draftBatch({
        brandDir: brand.dir,
        vault,
        period,
        count: brief.count ?? 10,
        ...(brief.channels ? { channels: brief.channels } : {}),
        ...(brief.guidance ? { guidance: brief.guidance } : {}),
        ...(brief.occasions?.length ? { occasions: brief.occasions } : {}),
        rules,
        // the brand's enabled named series, each with its next number (planned into the period by the drafter)
        recurring,
        timezone,
        onProgress: (p: { step: string; done?: number; total?: number }) => handle.progress(p),
      } as Parameters<typeof ai.draftBatch>[0]);
    } finally {
      await config.flush();
    }

    const drafted = result?.batch;
    const posts = drafted && Array.isArray((drafted as { posts?: unknown }).posts) ? ((drafted as { posts: unknown[] }).posts) : null;
    if (!drafted || !posts?.length) throw new Error('The AI returned no posts, so no batch was made');
    // Facts the AI took from the web while drafting become unconfirmed vault items ("found while drafting"), and the posts that
    // cite them point at the new items. Approval refuses a post whose source is unconfirmed, so a person confirms each one first.
    const foundIds = await saveFoundFacts(scope, deps, result.found ?? [], actor, period.from);
    const raw = {
      ...drafted,
      title: brief.title ?? `AI draft for ${monthLabel(period.from)}`,
      periodStart: period.from,
      periodEnd: period.to,
      posts: posts.map((p) => {
        const { design, photoIds: _photoIds, sources, ...rest } = (p ?? {}) as Record<string, unknown>;
        return { ...rest, ...(Array.isArray(sources) ? { sources: sources.map((s) => foundIds.get(String(s)) ?? s) } : {}), ...(design === undefined ? {} : { design: linkVaultPhotos(design).design }) };
      }),
    };
    const aiDraft = {
      ...(result.notes ?? {}), runId, draftedAt: deps.now().toISOString(), requestedById: actor.id,
      brief: { count: brief.count ?? 10, channels: brief.channels ?? null, period, timezone, design: brief.design ?? 'page' },
    };
    handle.progress({ step: 'Saving the batch', done: 0, total: posts.length });
    let imported;
    try {
      imported = await importEngineBatch(scope, deps, { id: actor.id, email: actor.email }, raw, { aiDraft: aiDraft as Prisma.InputJsonValue });
    } catch (e) {
      // the finds belonged to the batch that was not made: they are taken out of the vault again
      if (foundIds.size) await dbFor(deps, scope).vaultItem.updateMany({ where: { id: { in: [...foundIds.values()] } }, data: { deletedAt: deps.now() } });
      throw new Error(`The AI's draft did not pass the app's checks, so no batch was made. ${problemsText(e)}`.slice(0, 1500));
    }
    await dbFor(deps, scope).aiCall.updateMany({ where: { runId }, data: { batchId: imported.batch.id } });
    await audit(scope, deps, { id: actor.id, email: actor.email }, 'ai.draft_batch', 'batch', imported.batch.id, {
      runId, posts: imported.posts.length, rejected: Array.isArray((result.notes as { rejected?: unknown[] } | undefined)?.rejected) ? ((result.notes as { rejected: unknown[] }).rejected.length) : 0,
    });
    const withImages = imported.posts.filter((p) => p.design).length;
    // Design: AI-designed. The AI composes each single post's design now; a post it cannot design well keeps the look's. A failure here never
    // undoes the batch: it says so in the result.
    let designed: { designed: number; of: number } | { error: string } | null = null;
    if (brief.design === 'ai') {
      handle.progress({ step: 'Designing the posts' });
      try { designed = await redesignNow(scope, deps, { batchId: imported.batch.id, actorId: actor.id }, handle, runId); } catch (e) { designed = { error: readableError(e, keysOf(spent!)).slice(0, 300) }; }
    }
    // Design: images the AI makes (the default), in a job of their own; until each is ready the post has the look's image. A brand without its
    // logo, or a batch the AI can make none for, keeps the look's.
    let pagesQueued = false;
    if ((brief.design ?? 'page') === 'page' && !brand.logosMissing) {
      const { takesPage } = await loadPageRules();
      if (imported.posts.some((p) => takesPage(p.design))) pagesQueued = (await queuePages(scope, deps, actor, imported.batch)).jobId !== null;
    }
    handle.progress({ step: withImages ? 'Images queued for rendering' : 'Batch saved' });
    handle.result({ batchId: imported.batch.id, title: imported.batch.title, delivered: imported.posts.length, requested: brief.count ?? 10, imagesQueued: withImages, ...(designed ? { aiDesign: designed } : {}), ...(pagesQueued ? { aiImagesQueued: true } : {}) });
    return { batchId: imported.batch.id, posts: imported.posts.length };
  } catch (e) {
    await spent?.flush().catch(() => undefined);
    const err = e as { code?: unknown; message?: unknown };
    await audit(scope, deps, { id: actor.id, email: actor.email }, 'ai.draft_batch.failed', 'batch', null, {
      runId, code: typeof err.code === 'string' ? err.code : null, error: String(err.message ?? e).slice(0, 1500),
    });
    throw e;
  }
}

// ---- occasions of a period ----

// "This period" in Draft with AI (no AI, nothing spent): the company's marked calendar entries that fall in or lead into the period, then
// the calendar's other occasions for the brand's country (suggestions, not marked: an owner or admin marks one to use it). Both come
// from the calendar service (services/calendar.ts), so this and the Calendar page can never disagree.
export async function periodOccasions(scope: CompanyScope, deps: Deps, period: { from: string; to: string }) {
  const calendar = calendarFor(deps);
  const [country, { OCCASION_COUNTRIES }, entries, suggestions] = await Promise.all([calendar.country(scope), loadOccasions(), entriesFor(scope, deps, period), calendar.suggestions(scope, period)]);
  const marked = entries.map((e) => {
    const o = e.occurrences.find((x) => (x.end ?? x.start) >= period.from && x.start <= period.to) ?? e.occurrences[0]!;
    return { marked: true as const, entryId: e.id, origin: e.origin, name: e.name, kind: e.kind, note: e.note, date: o.start, ...(o.end ? { end: o.end } : {}) };
  });
  const unmarked = suggestions.filter((x) => !x.marked).map((x) => ({
    marked: false as const, entryId: null, catalogueId: x.catalogueId, name: x.name, kind: x.kind, note: x.note ?? '', date: x.date,
    ...(x.end ? { end: x.end } : {}), ...(x.observed ? { observed: x.observed } : {}),
  }));
  return { country, covered: !!country && OCCASION_COUNTRIES.includes(country), occasions: [...marked, ...unmarked] };
}

// "Look for events this month": one web search and one AI call through the drafting provider, with the budget, the call log and
// the cost of any AI run. The proposals come back for the person to tick; nothing is saved.
export async function findWebOccasions(scope: CompanyScope, deps: Deps, actor: { id: string; email: string }, input: { period: { from: string; to: string }; known: string[] }) {
  const runId = randomUUID();
  const { ai, config, brand } = await aiFor(scope, deps, 'draft', { runId, actorId: actor.id });
  const country = brandInfoFor(brand).country;
  if (!country) throw new HttpError(409, 'Set the brand\'s country first, in Settings, Brand and look');
  if (!config.search) throw new HttpError(409, 'No search provider is set up. An admin can add one in Settings, AI and search');
  let out;
  try {
    out = await ai.findOccasions({ brandDir: brand.dir, country, period: input.period, known: input.known.map((name) => ({ name })) });
  } finally {
    await config.flush();
  }
  await audit(scope, deps, actor, 'ai.find_occasions', 'batch', null, { runId, country, period: input.period, found: out.occasions.length });
  return { country, occasions: out.occasions.slice(0, 6) };
}
