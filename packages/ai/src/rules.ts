// The usage-rule contract: when a vault fact, a vault picture or an own-look composition (a template) may be used, how often,
// and on which networks; and the wording fields a fact and the placement fields a picture carry. Pure: no clock, no files, no
// network.
//
// The app stores one rule per target (the usage_rules table, columns as UsageRule below); every rule write passes
// validateUsageRule, every fact-field write validateFactFields, every picture-field write validatePictureFields. Problems are
// `{ path, message }`: `path` names the field ('' for the whole object), `message` is a plain sentence meant for a person.
//
// What counts as a use (owner's ruling, 2026-12-05): a post uses every fact it cites, every vault picture it chooses itself (its
// image, avatar or gallery) and its template. A brand graphic or cut-out that a template's own definition places is part of that
// template: it is held to its item's design-bound rules (placement, window, occasions, networks, topics) but is not counted
// against its `maxUses` or `minGapDays`. defaultRule('picture') therefore keeps the 30-day gap for every picture.
import { NETWORKS } from '@qerr/engine/networks';
import { POST_KINDS } from '@qerr/engine/design/tokens';
import { PLACEMENTS, type Placement } from '@qerr/engine/design/placements';
import { validatePack } from '@qerr/engine/design/pack';
import { OCCASION_KINDS, type OccasionKind } from './occasions.ts';

export { PLACEMENTS };
export type { Placement };
export const RULE_WHEN = ['always', 'window', 'occasions'] as const;
export type RuleWhen = (typeof RULE_WHEN)[number];
// The kinds a calendar entry has: the catalogue's kinds of occasion, and a company's own.
export type CalendarKind = OccasionKind | 'own';
export const CALENDAR_KINDS: readonly CalendarKind[] = Object.freeze([...(OCCASION_KINDS as readonly OccasionKind[]), 'own']);
export const PRIORITIES = ['normal', 'high'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const RULE_LIMITS = { presentation: 500, phrase: 120, phrases: 10, topics: 10, topic: 40, maxUses: 1000, minGapDays: 365, maxPerBatch: 30, leadDays: 60, calendarEntries: 40 };

export interface UsageRule {
  when: RuleWhen; windowFrom: string | null; windowUntil: string | null;
  calendarEntryIds: string[]; occasionKinds: string[];
  maxUses: number | null; minGapDays: number; maxPerBatch: number | null; networks: string[];
}
export type RuleTarget = 'fact' | 'picture' | 'template';
export interface RuleProblem { path: string; message: string }

export interface FactFields { presentation: string; preferredKinds: string[]; mustInclude: string[]; mustAvoid: string[]; priority: Priority }
export interface PictureFields { placements: Placement[]; topics: string[] }

const RULE_KEYS = ['when', 'windowFrom', 'windowUntil', 'calendarEntryIds', 'occasionKinds', 'maxUses', 'minGapDays', 'maxPerBatch', 'networks'];
const FACT_KEYS = ['presentation', 'preferredKinds', 'mustInclude', 'mustAvoid', 'priority'];
const PICTURE_KEYS = ['placements', 'topics'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A rule with the defaults for its target: always, no limit, no network filter; a 30-day gap for a fact or picture, none for a template. */
export function defaultRule(target: RuleTarget): UsageRule {
  return {
    when: 'always', windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [],
    maxUses: null, minGapDays: target === 'template' ? 0 : 30, maxPerBatch: null, networks: [],
  };
}

/** Where a new vault picture may be drawn: a photo as the main picture or a background, a cut-out or graphic as an element, a
 * screen as the main picture. `role` is the item's role (photo | cutout | graphic), `kind` its vault kind (photo | screen). */
export function defaultPlacements(role: string, kind: string): Placement[] {
  if (kind === 'screen') return ['main'];
  if (role === 'cutout' || role === 'graphic') return ['element'];
  return ['main', 'background'];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A real calendar day written YYYY-MM-DD. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function wholeNumber(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

// A list of text, each item checked by `each` (a problem sentence or null), repeats removed.
function stringList(v: unknown, path: string, label: string, problems: RuleProblem[], each: (s: string) => string | null): string[] {
  if (!Array.isArray(v)) { problems.push({ path, message: `${label} must be a list` }); return []; }
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') { problems.push({ path, message: `${label} may hold only text` }); continue; }
    const problem = each(x);
    if (problem) { problems.push({ path, message: problem }); continue; }
    if (!out.includes(x)) out.push(x);
  }
  return out;
}

function unknownKeys(o: Record<string, unknown>, known: string[], what: string, problems: RuleProblem[]): void {
  for (const k of Object.keys(o)) if (!known.includes(k)) problems.push({ path: k, message: `${what} has no setting "${k.slice(0, 40)}"` });
}

/** Checks a rule for a target and returns it normalised (lists without repeats), or null with every problem found. A key the rule
 * leaves out takes the target's default; a key it does not know is refused. A window needs at least one of its days: a missing
 * first day means "from any time", a missing last day "for ever". */
export function validateUsageRule(rule: unknown, target: RuleTarget): { rule: UsageRule | null; problems: RuleProblem[] } {
  if (!isRecord(rule)) return { rule: null, problems: [{ path: '', message: 'A usage rule must be an object' }] };
  const problems: RuleProblem[] = [];
  unknownKeys(rule, RULE_KEYS, 'A usage rule', problems);
  const r: Record<string, unknown> = { ...defaultRule(target) };
  for (const k of RULE_KEYS) if (rule[k] !== undefined) r[k] = rule[k];

  const when = r.when;
  if (typeof when !== 'string' || !(RULE_WHEN as readonly string[]).includes(when)) {
    problems.push({ path: 'when', message: `"When" must be one of ${RULE_WHEN.join(', ')}` });
  }

  // The window: at least one day, real days, in order; and only with when = 'window'.
  const from = r.windowFrom ?? null, until = r.windowUntil ?? null;
  if (when === 'window') {
    if (from === null && until === null) problems.push({ path: 'windowFrom', message: 'A window needs its first day, its last day or both' });
    if (from !== null && !isDay(from)) problems.push({ path: 'windowFrom', message: 'The window\'s first day is not a real day written YYYY-MM-DD' });
    if (until !== null && !isDay(until)) problems.push({ path: 'windowUntil', message: 'The window\'s last day is not a real day written YYYY-MM-DD' });
    if (isDay(from) && isDay(until) && from > until) problems.push({ path: 'windowUntil', message: 'The window\'s last day is before its first day' });
  } else {
    if (from !== null) problems.push({ path: 'windowFrom', message: 'Window days are set only with "window"' });
    if (until !== null) problems.push({ path: 'windowUntil', message: 'Window days are set only with "window"' });
  }

  // Occasions: entry ids and kinds, at least one of them; and only with when = 'occasions'.
  // Ids are lower-cased first (as the database writes a uuid), so one entry written in two cases is one entry.
  const rawIds = Array.isArray(r.calendarEntryIds) ? r.calendarEntryIds.map((x) => (typeof x === 'string' ? x.toLowerCase() : x)) : r.calendarEntryIds;
  const ids = stringList(rawIds, 'calendarEntryIds', 'Calendar entries', problems, (s) => (UUID.test(s) ? null : 'A calendar entry id is not valid'));
  if (ids.length > RULE_LIMITS.calendarEntries) problems.push({ path: 'calendarEntryIds', message: `A rule names at most ${RULE_LIMITS.calendarEntries} calendar entries` });
  const kinds = stringList(r.occasionKinds, 'occasionKinds', 'Occasion kinds', problems, (s) => ((CALENDAR_KINDS as readonly string[]).includes(s) ? null : `"${s.slice(0, 40)}" is not a kind of occasion (${CALENDAR_KINDS.join(', ')})`));
  if (when === 'occasions') {
    if (ids.length === 0 && kinds.length === 0 && Array.isArray(r.calendarEntryIds) && Array.isArray(r.occasionKinds)) {
      problems.push({ path: 'calendarEntryIds', message: '"Occasions" needs at least one calendar entry or a kind of occasion' });
    }
  } else {
    if (ids.length > 0) problems.push({ path: 'calendarEntryIds', message: 'Calendar entries are set only with "occasions"' });
    if (kinds.length > 0) problems.push({ path: 'occasionKinds', message: 'Occasion kinds are set only with "occasions"' });
  }

  const maxUses = r.maxUses ?? null;
  if (maxUses !== null && !wholeNumber(maxUses, 1, RULE_LIMITS.maxUses)) problems.push({ path: 'maxUses', message: `The most uses must be a whole number from 1 to ${RULE_LIMITS.maxUses}, or no limit` });
  if (!wholeNumber(r.minGapDays, 0, RULE_LIMITS.minGapDays)) problems.push({ path: 'minGapDays', message: `The gap between uses must be a whole number of days from 0 to ${RULE_LIMITS.minGapDays}` });
  const maxPerBatch = r.maxPerBatch ?? null;
  if (maxPerBatch !== null) {
    if (target !== 'template') problems.push({ path: 'maxPerBatch', message: 'The most uses in one batch is set only on templates' });
    else if (!wholeNumber(maxPerBatch, 1, RULE_LIMITS.maxPerBatch)) problems.push({ path: 'maxPerBatch', message: `The most uses in one batch must be a whole number from 1 to ${RULE_LIMITS.maxPerBatch}, or no limit` });
  }
  const networks = stringList(r.networks, 'networks', 'Networks', problems, (s) => (NETWORKS.includes(s) ? null : `"${s.slice(0, 40)}" is not a network (${NETWORKS.join(', ')})`));

  if (problems.length) return { rule: null, problems };
  return {
    rule: {
      when: when as RuleWhen, windowFrom: from as string | null, windowUntil: until as string | null,
      calendarEntryIds: ids, occasionKinds: kinds,
      maxUses: maxUses as number | null, minGapDays: r.minGapDays as number, maxPerBatch: maxPerBatch as number | null, networks,
    },
    problems: [],
  };
}

// Phrases: trimmed, empty ones dropped, repeats removed; at most RULE_LIMITS.phrases of 1..RULE_LIMITS.phrase characters.
function phraseList(v: unknown, path: string, label: string, problems: RuleProblem[]): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) { problems.push({ path, message: `${label} must be a list` }); return []; }
  const trimmed = v.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '');
  const list = stringList(trimmed, path, label, problems, (s) => (s.length > RULE_LIMITS.phrase ? `${label}: each phrase is at most ${RULE_LIMITS.phrase} characters` : null));
  if (list.length > RULE_LIMITS.phrases) problems.push({ path, message: `${label} holds at most ${RULE_LIMITS.phrases} phrases` });
  return list;
}

/** Checks a fact's wording fields and returns them normalised, or null with every problem found. A key left out takes its default;
 * a key it does not know is refused. "How to present it" over the limit is refused, never cut. */
export function validateFactFields(f: unknown): { fields: FactFields | null; problems: RuleProblem[] } {
  if (!isRecord(f)) return { fields: null, problems: [{ path: '', message: 'The fact\'s fields must be an object' }] };
  const problems: RuleProblem[] = [];
  unknownKeys(f, FACT_KEYS, 'A fact', problems);

  let presentation = '';
  if (f.presentation !== undefined) {
    if (typeof f.presentation !== 'string') problems.push({ path: 'presentation', message: '"How to present it" must be text' });
    else {
      presentation = f.presentation.trim();
      if (presentation.length > RULE_LIMITS.presentation) problems.push({ path: 'presentation', message: `"How to present it" is at most ${RULE_LIMITS.presentation} characters` });
    }
  }
  const preferredKinds = f.preferredKinds === undefined ? [] : stringList(f.preferredKinds, 'preferredKinds', 'Preferred kinds', problems, (s) => (POST_KINDS.includes(s) ? null : `"${s.slice(0, 40)}" is not a kind of post (${POST_KINDS.join(', ')})`));
  const mustInclude = phraseList(f.mustInclude, 'mustInclude', '"Must include"', problems);
  const mustAvoid = phraseList(f.mustAvoid, 'mustAvoid', '"Must avoid"', problems);
  const priority = f.priority === undefined ? 'normal' : f.priority;
  if (typeof priority !== 'string' || !(PRIORITIES as readonly string[]).includes(priority)) problems.push({ path: 'priority', message: `The priority must be one of ${PRIORITIES.join(', ')}` });

  if (problems.length) return { fields: null, problems };
  return { fields: { presentation, preferredKinds, mustInclude, mustAvoid, priority: priority as Priority }, problems: [] };
}

/** Checks a picture's placement fields: where a design may draw it (at least one placement) and the topics a post's facts must
 * carry for it (at most RULE_LIMITS.topics of 1..RULE_LIMITS.topic characters, trimmed, repeats removed; none: any post). A key
 * left out takes the default for the picture's role and kind; a key it does not know is refused. */
export function validatePictureFields(f: unknown, role: string, kind: string): { fields: PictureFields | null; problems: RuleProblem[] } {
  if (!isRecord(f)) return { fields: null, problems: [{ path: '', message: 'The picture\'s fields must be an object' }] };
  const problems: RuleProblem[] = [];
  unknownKeys(f, PICTURE_KEYS, 'A picture', problems);
  const placements = f.placements === undefined ? defaultPlacements(role, kind)
    : stringList(f.placements, 'placements', 'Placements', problems, (s) => ((PLACEMENTS as readonly string[]).includes(s) ? null : `"${s.slice(0, 40)}" is not a placement (${PLACEMENTS.join(', ')})`)) as Placement[];
  if (f.placements !== undefined && Array.isArray(f.placements) && placements.length === 0 && !problems.some((p) => p.path === 'placements')) {
    problems.push({ path: 'placements', message: 'A picture needs at least one placement' });
  }
  let topics: string[] = [];
  if (f.topics !== undefined) {
    if (!Array.isArray(f.topics)) problems.push({ path: 'topics', message: 'Topics must be a list' });
    else {
      const trimmed = f.topics.map((x) => (typeof x === 'string' ? x.trim() : x));
      topics = stringList(trimmed, 'topics', 'Topics', problems, (s) => (s.length === 0 || s.length > RULE_LIMITS.topic ? `Each topic is 1 to ${RULE_LIMITS.topic} characters` : null));
      if (topics.length > RULE_LIMITS.topics) problems.push({ path: 'topics', message: `A picture has at most ${RULE_LIMITS.topics} topics` });
    }
  }
  if (problems.length) return { fields: null, problems };
  return { fields: { placements, topics }, problems: [] };
}

const KEY = /^[A-Za-z0-9 ._+/-]{1,40}$/;
/** A template pack (the engine's validatePack: its shape, limits, files, looks and the envelope of its rules) with every template rule
 * checked as the app checks one (validateUsageRule(rule, 'template')). -> problem sentences, each starting with its JSON path, empty when
 * the pack is sound. The staff app's publish, the web app's import and the starter pack's seeding all call this, never validatePack alone. */
export function validatePackWithRules(doc: unknown, opts: { withData?: boolean } = {}): string[] {
  const problems = validatePack(doc, opts);
  const rules = isRecord(doc) ? doc.rules : undefined;
  if (!isRecord(rules)) return problems;
  for (const [lookId, perLook] of Object.entries(rules)) {
    if (!isRecord(perLook) || !KEY.test(lookId)) continue; // the envelope's problems are validatePack's
    for (const [slot, rule] of Object.entries(perLook)) {
      if (!isRecord(rule) || !KEY.test(slot)) continue;
      const at = `rules[${JSON.stringify(lookId)}][${JSON.stringify(slot)}]`;
      for (const p of validateUsageRule(rule, 'template').problems) problems.push(`${p.path ? `${at}.${p.path}` : at}: ${p.message}`);
    }
  }
  return problems;
}
