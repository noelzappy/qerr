// The usage rules a draft or a rewrite is given, and what they let the model be offered. The app sends `rules` with every draft and
// rewrite; this module checks its shape, turns its lists into the checker's world (eligibility.ts RuleWorld, Maps) once, works out on
// which days of the period each fact, picture and own-look composition may be used (openDays, so the offer and the post check agree),
// and builds the PlannedPost the post check hands to checkPostRules.
//
// Fail closed: an item whose rule does not pass validateUsageRule is left out of the world, so it is never offered and a post that uses
// it is refused; a calendar entry with a malformed day is left out, so no occasion rule matches it; a malformed use is a `config` error
// (dropping it would loosen a count).
import { AIError } from './errors.ts';
import { PLACEMENTS, RULE_LIMITS, isDay, validateUsageRule, type RuleTarget } from './rules.ts';
import { carriesTopic, openDays, type CalendarDay, type OpenOptions, type PlannedPicture, type PlannedPost, type RuleFact, type RulePicture, type RuleTemplate, type RuleWorld, type Use } from './eligibility.ts';
import { OCCASION_LIMITS } from './occasions.ts';
import { lookOfBrand, pictureUses, usedComposition } from '@qerr/engine/design/directions/index';
import { lookCompositionGraphics } from '@qerr/engine/design/look';
import { normaliseDesign } from '@qerr/engine/design/spec';

/** A calendar entry the model may plan a post around and name in `calendarEntryId`. */
export interface CalendarEntryInput { id: string; name: string; kind: string; note: string }
/** The `rules` input of draftBatch and rewrite. `lookIsOwn` (required): whether the brand's look in force is the company's own, whose
 * compositions carry rule rows (`templates`); false for a shipped look, whose compositions have no template rules. `batchId` (required
 * for a rewrite, a string or null): the batch the rewritten post belongs to; a draft's posts are one new batch. */
export interface RulesInput {
  facts: RuleFact[]; pictures: RulePicture[]; templates: RuleTemplate[]; calendar: CalendarDay[];
  calendarEntries: CalendarEntryInput[]; uses: Use[]; lookIsOwn: boolean; batchId?: string | null;
}
/** One stretch of days an item may be used on; `onlyFor`: only in a post that names that calendar entry. */
export interface UsableRange { from: string; to: string; onlyFor?: { calendarEntryId: string; name: string } }
/** What the post check knows of the rules: the world (uses grow as a draft accepts posts), the batch, the entries, the look. */
export interface RulesContext {
  world: RuleWorld;
  batchId: string | null;
  entries: Map<string, CalendarEntryInput>;
  // the brand's own look, whose compositions carry rules; null for the shipped look a brand that names none draws with (no rule rows)
  ownLook: Record<string, any> | null;
  look: Record<string, any> | null;
  // the files of a template pack the brand carries (brand.json packFiles), which its look may name
  packFiles?: unknown[];
  templateRef: (kind: string, variant: number) => string;
  notes: string[];
}

// The batch id of the posts of one draft: they are one batch, counted together for a template's maxPerBatch.
export const DRAFT_BATCH_ID = 'this-draft';

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const fail = (msg: string): never => { throw new AIError(msg, { code: 'config' }); };

// A rule as the app sent it, normalised, or null (the item is left out of the world).
function ruleOf(raw: unknown, target: RuleTarget) {
  return validateUsageRule(raw, target).rule;
}

/** Checks the shape of `rules` and returns the context the offer and the post check share. Throws a `config` error when it is missing. */
// `batchId`: the draft's own batch, or 'given' (a rewrite: rules.batchId, required). `excludePostId`: a post whose own uses are left out
// of the world, for the offer and the check alike (a rewrite: the post being rewritten).
export function rulesContext(raw: unknown, { brand, batchId, excludePostId = null }: { brand: Record<string, any>; batchId: string | null | 'given'; excludePostId?: string | null }): RulesContext {
  if (!isObj(raw)) fail('rules are required: { facts, pictures, templates, calendar, calendarEntries, uses } from the app');
  const r = raw as Record<string, unknown>;
  for (const k of ['facts', 'pictures', 'templates', 'calendar', 'calendarEntries', 'uses']) if (!Array.isArray(r[k])) fail(`rules.${k} must be a list`);
  if (typeof r.lookIsOwn !== 'boolean') fail('rules.lookIsOwn must be true or false: whether the look in force is the company\'s own (its compositions carry rules)');
  if (batchId === 'given' && !(r.batchId === null || (typeof r.batchId === 'string' && r.batchId))) fail('rules.batchId must be the post\'s batch id, or null when it belongs to none');
  const notes: string[] = [];
  const facts = new Map<string, RuleFact>(), pictures = new Map<string, RulePicture>(), templates = new Map<string, RuleTemplate>();
  let dropped = 0;
  for (const f of r.facts as unknown[]) {
    const rule = isObj(f) && typeof f.id === 'string' ? ruleOf(f.rule, 'fact') : null;
    if (!rule || !isObj(f)) { dropped++; continue; }
    facts.set(f.id, { id: f.id, title: typeof f.title === 'string' ? f.title : f.id, tags: strings(f.tags), rule, mustInclude: strings(f.mustInclude), mustAvoid: strings(f.mustAvoid) });
  }
  for (const p of r.pictures as unknown[]) {
    const rule = isObj(p) && typeof p.id === 'string' ? ruleOf(p.rule, 'picture') : null;
    if (!rule || !isObj(p)) { dropped++; continue; }
    const placements = strings(p.placements).filter((x) => (PLACEMENTS as readonly string[]).includes(x)) as RulePicture['placements'];
    pictures.set(p.id, { id: p.id, title: typeof p.title === 'string' ? p.title : p.id, tags: strings(p.tags), placements, topics: strings(p.topics), rule });
  }
  const byVariant = new Map<string, string>();
  for (const t of r.templates as unknown[]) {
    const rule = isObj(t) && typeof t.ref === 'string' && typeof t.kind === 'string' && Number.isInteger(t.variant) ? ruleOf(t.rule, 'template') : null;
    if (!rule || !isObj(t)) { dropped++; continue; }
    templates.set(t.ref, { ref: t.ref, name: typeof t.name === 'string' ? t.name : t.ref, kind: t.kind, variant: t.variant, rule });
    byVariant.set(`${t.kind}/${t.variant}`, t.ref);
  }
  if (dropped) notes.push(`${dropped} usage rule(s) were not valid, so their items were not offered and may not be used`);
  const calendar = new Map<string, CalendarDay>();
  for (const c of r.calendar as unknown[]) {
    if (!isObj(c) || typeof c.id !== 'string' || typeof c.name !== 'string' || typeof c.kind !== 'string' || !Array.isArray(c.occurrences)) continue;
    const occ = c.occurrences.filter((o: any) => isObj(o) && isDay(o.start) && (o.end === null || o.end === undefined || isDay(o.end)));
    if (occ.length !== c.occurrences.length) continue;
    const lead = Number.isInteger(c.leadDays) && c.leadDays >= 0 && c.leadDays <= RULE_LIMITS.leadDays ? c.leadDays : null;
    if (lead === null) continue;
    calendar.set(c.id, { id: c.id, name: c.name, kind: c.kind, occurrences: occ.map((o: any) => ({ start: o.start, end: o.end ?? null })), leadDays: lead });
  }
  const entries = new Map<string, CalendarEntryInput>();
  for (const e of r.calendarEntries as unknown[]) {
    if (!isObj(e) || typeof e.id !== 'string' || typeof e.name !== 'string') continue;
    entries.set(e.id, { id: e.id, name: e.name.slice(0, OCCASION_LIMITS.name), kind: typeof e.kind === 'string' ? e.kind : 'own', note: typeof e.note === 'string' ? e.note.slice(0, OCCASION_LIMITS.note) : '' });
  }
  const uses: Use[] = (r.uses as unknown[]).map((u, i) => {
    if (!isObj(u) || typeof u.postId !== 'string' || typeof u.batchId !== 'string' || !isDay(u.date)) return fail(`rules.uses[${i}] must be { postId, batchId, date, factIds, pictureIds, templateRefs }`);
    for (const k of ['factIds', 'pictureIds', 'templateRefs']) if (!Array.isArray(u[k]) || u[k].some((x: unknown) => typeof x !== 'string')) fail(`rules.uses[${i}].${k} must be a list of ids`);
    return { postId: u.postId, batchId: u.batchId, date: u.date, factIds: [...u.factIds], pictureIds: [...u.pictureIds], templateRefs: [...u.templateRefs] };
  }).filter((u) => u.postId !== excludePostId);
  // Only the company's own look has rule rows for its compositions; a shipped look (named or not: the app writes a copy of it into the
  // pack) has none, so its compositions are not judged. The app says which, since a copy of a shipped look looks the same here.
  const look = lookOfBrand(brand);
  const ownLook = r.lookIsOwn === true ? look : null;
  const given = batchId === 'given' ? (r.batchId as string | null) : batchId;
  return {
    world: { facts, pictures, templates, calendar, uses }, batchId: given, entries, ownLook, look, notes, packFiles: Array.isArray(brand?.packFiles) ? brand.packFiles : undefined,
    // a composition with no rule is named so the checker refuses it ("not a template of this look or has no usage rule")
    templateRef: (kind, variant) => byVariant.get(`${kind}/${variant}`) ?? `${String(ownLook?.id ?? 'look')}/${kind}/${variant}`,
  };
}

/** The days of the period an item may be used on, in a post to `networks` of the context's batch: the plain ranges, then for an
 * occasion rule the ranges it is open for each calendar entry it can serve. Empty: the item is not offered. */
export function usableOn(target: RuleTarget, id: string, period: { from: string; to: string }, networks: string[], rc: RulesContext, opts: OpenOptions = {}): UsableRange[] {
  const context = { networks, calendarEntryId: null, batchId: rc.batchId };
  const { ranges, occasionsOnly } = openDays(target, id, period, context, rc.world, opts);
  const out: UsableRange[] = ranges.map((x) => ({ ...x }));
  for (const entryId of occasionsOnly) {
    const name = rc.world.calendar.get(entryId)?.name ?? entryId;
    for (const x of openDays(target, id, period, { ...context, calendarEntryId: entryId }, rc.world, opts).ranges) out.push({ ...x, onlyFor: { calendarEntryId: entryId, name } });
  }
  return out;
}

/** The days an item is offered on: its own (usableOn) and, for a picture with topics, only those on which one of `facts` (the facts the
 * offer itself offers) that carries one of its topics is offered too, for the same entry: the check refuses a post with that picture and
 * no such fact. The picture's days and its carriers' days are intersected; a picture left with none is not offered. */
export function offerDays(target: RuleTarget, id: string, period: { from: string; to: string }, networks: string[], rc: RulesContext, facts: Iterable<string>): UsableRange[] {
  const own = usableOn(target, id, period, networks, rc);
  const pic = target === 'picture' ? rc.world.pictures.get(id) : undefined;
  if (!pic || !pic.topics.length || !own.length) return own;
  const carriers = [...new Set(facts)].filter((f) => { const fact = rc.world.facts.get(f); return !!fact && carriesTopic(fact, pic.topics); });
  return intersectRanges(own, carriers.flatMap((f) => usableOn('fact', f, period, networks, rc)), period);
}

// The days open in both lists, judged per entry a post may name: a day is open for an entry when a plain range or a range only for that
// entry holds it. Plain ranges are the days open with no entry named (then open for any entry); the rest go to their entry.
function intersectRanges(a: UsableRange[], b: UsableRange[], period: { from: string; to: string }): UsableRange[] {
  const openFor = (list: UsableRange[], d: string, e: string | null) => list.some((r) => r.from <= d && d <= r.to && (!r.onlyFor || r.onlyFor.calendarEntryId === e));
  const names = new Map<string, string>();
  for (const r of [...a, ...b]) if (r.onlyFor) names.set(r.onlyFor.calendarEntryId, r.onlyFor.name);
  const days: string[] = [];
  for (let d = period.from; d <= period.to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) days.push(d);
  const plain = days.filter((d) => openFor(a, d, null) && openFor(b, d, null));
  const out = toRanges(plain);
  for (const e of [...names.keys()].sort()) {
    for (const x of toRanges(days.filter((d) => !plain.includes(d) && openFor(a, d, e) && openFor(b, d, e)))) out.push({ ...x, onlyFor: { calendarEntryId: e, name: names.get(e) as string } });
  }
  return out;
}

// Days in order as ranges of consecutive days.
function toRanges(days: string[]): UsableRange[] {
  const out: UsableRange[] = [];
  for (const d of days) {
    const last = out[out.length - 1];
    if (last && new Date(Date.parse(`${last.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) === d) last.to = d;
    else out.push({ from: d, to: d });
  }
  return out;
}

/** Whether a list of ranges is the whole period with no occasion attached (nothing worth telling the model). */
export const wholePeriod = (list: UsableRange[], period: { from: string; to: string }): boolean => list.length === 1 && !list[0].onlyFor && list[0].from === period.from && list[0].to === period.to;

/** The look's brief for the period: a variant of an own-look composition whose rule refuses every day is left out (the others keep their
 * numbers, which is how a post names them), one open only on some days carries `usableOn`, and a kind that lost a variant asks the post
 * to name one of those listed. A kind with no variant left is left out. A variant that places vault graphics is open only on the days
 * each of them is too, judged as the check judges a graphic a look's composition places: its day rules (when, networks) without
 * counting (maxUses, minGapDays), drawn as an element. A graphic's topics are left to the post (the check asks for a fact carrying one). */
export function briefForPeriod(brief: Record<string, any>, period: { from: string; to: string }, networks: string[], rc: RulesContext): { brief: Record<string, any>; closed: string[] } {
  if (!rc.ownLook) return { brief, closed: [] };
  const kinds: Record<string, any> = {}, closed: string[] = [];
  for (const [kind, k] of Object.entries<any>(brief.kinds ?? {})) {
    const variants = [];
    for (const v of k.variants ?? []) {
      // with no batch, a design limited per batch cannot be counted: openDays refuses it, as the check does
      let open = usableOn('template', rc.templateRef(kind, v.variant), period, networks, rc);
      for (const ref of lookCompositionGraphics(rc.ownLook, kind, v.variant)?.refs ?? []) {
        if (!open.length) break;
        open = intersectRanges(open, usableOn('picture', ref, period, networks, rc, { counted: false, placement: 'element' }), period);
      }
      if (!open.length) { closed.push(`${kind} ${v.name ?? v.variant}`); continue; }
      variants.push(wholePeriod(open, period) ? v : { ...v, usableOn: open });
    }
    if (!variants.length) continue;
    kinds[kind] = variants.length < (k.variants ?? []).length || variants.some((v) => v.usableOn)
      ? { ...k, variants, nameAVariant: 'some designs of this kind may not be used on every day: name the variant, one of those listed, and use it only on its usableOn days' }
      : k;
  }
  return { brief: { ...brief, kinds }, closed };
}

/** The PlannedPost the checker judges: the post's facts (its sources but those found on the web this draft, which have no rule yet and are
 * held at approval), its pictures with where each is drawn, the own-look composition each page is drawn with, and every caption and image text. */
export function plannedPost({ id, date, calendarEntryId, factIds, design, captions, imageTexts, idOfRef }: {
  id: string; date: string; calendarEntryId: string | null; factIds: string[]; design: Record<string, any>;
  captions: { network: string; text: string }[]; imageTexts: { field: string; text: string }[]; idOfRef: (ref: string) => string | null;
}, networks: string[], rc: RulesContext): PlannedPost {
  const spec = normaliseDesign(design);
  const pages: Record<string, any>[] = spec.template === 'carousel' && Array.isArray(spec.pages) ? spec.pages : [spec];
  const pictures: PlannedPicture[] = [], templateRefs: string[] = [];
  for (const page of pages) {
    if (!isObj(page) || page.template !== 'post') continue;
    for (const u of rc.look ? pictureUses(rc.look, page, { packFiles: rc.packFiles }) : []) {
      const graphic = u.field.startsWith('graphic:');
      const vid = graphic ? u.vaultId : idOfRef(u.ref);
      // a graphic the look's own composition places is part of its template (checked, not counted); one the post's own design places
      // is counted like a picture the post chose (the engine says which, `from`)
      if (vid) pictures.push({ id: vid, placement: u.placement, ...(graphic && u.from === 'look' ? { fromTemplate: true } : {}) });
    }
    if (rc.ownLook) {
      const used = usedComposition(rc.ownLook, page, { packFiles: rc.packFiles });
      templateRefs.push(used ? rc.templateRef(used.kind, used.variant) : `${String(rc.ownLook.id)}/${String(page.kind)}/(no design takes this post)`);
    }
  }
  return {
    id, batchId: rc.batchId, date, networks, calendarEntryId, factIds, pictures, templateRefs,
    texts: [...captions.map((c) => ({ where: `the ${c.network} caption`, network: c.network, text: c.text })), ...imageTexts.map((f) => ({ where: `the image text (${f.field})`, network: null, text: f.text }))],
  };
}

/** The use an accepted post makes, for the later posts of the same draft. Graphics a look's composition places itself are not counted. */
export const useOf = (p: PlannedPost, postId: string): Use => ({
  postId, batchId: p.batchId ?? DRAFT_BATCH_ID, date: p.date, factIds: [...new Set(p.factIds)],
  pictureIds: [...new Set(p.pictures.filter((x) => !x.fromTemplate).map((x) => x.id))], templateRefs: [...new Set(p.templateRefs)],
});

/** The calendar entries the model may plan around, with their days in the period (an occurrence whose lead window or days meet it). */
export function occasionsOfCalendar(rc: RulesContext, period: { from: string; to: string }): { calendarEntryId: string; name: string; kind: string; note?: string; date?: string; end?: string }[] {
  const out = [];
  for (const e of rc.entries.values()) {
    const day = rc.world.calendar.get(e.id);
    const occ = day?.occurrences.find((o) => (o.end ?? o.start) >= period.from && o.start <= period.to) ?? day?.occurrences.find((o) => (o.end ?? o.start) >= period.from);
    out.push({ calendarEntryId: e.id, name: e.name, kind: e.kind, ...(e.note ? { note: e.note } : {}), ...(occ ? { date: occ.start, ...(occ.end && occ.end !== occ.start ? { end: occ.end } : {}) } : {}) });
  }
  return out;
}
