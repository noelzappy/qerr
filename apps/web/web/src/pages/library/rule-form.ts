// A usage rule as plain form data, shared by every page that edits one (a fact, a picture, and later a template).
// Pure: no React, no requests. The server's validateUsageRule decides what is allowed; nothing here refuses a value, it only
// turns the stored rule into text boxes (`toForm`) and the boxes back into the request body (`fromForm`).
//
// API (kept small on purpose):
//   toForm(rule, target)        the stored rule (or null: a default rule) as strings and lists the inputs hold
//   fromForm(form, target)      the PATCH body for the rule route: every key of the rule, with what the chosen "when" does not
//                               use set to its empty value, so a switch from a window back to "always" clears the dates
//   sameRule(a, b)              whether two forms are the same rule (for "unsaved changes")
//   whenStoredChanges(form, before, after, ownSave)   what the editor does when a fresh copy of the stored rule arrives
//   describeRule(rule, target, entries)   the rule in plain sentences, for people who may not edit it
//   ruleBadges(rule, placements)          the small chips of a library tile: "once", "occasion only", "background only"
//   WHEN_CHOICES, OCCASION_KIND_CHOICES, PLACEMENT_CHOICES, PRIORITY_CHOICES: the words the choices carry
//   placementsAfter(list, placement, on)  the placements after one choice is switched on or off
// Problems come back from the server as 400 details [{ path, message }]; `fieldErrors` (lib/errors.ts) maps them by path, and
// the paths are the rule's own keys: when, windowFrom, windowUntil, calendarEntryIds, occasionKinds, maxUses, minGapDays,
// maxPerBatch, networks ('' for the whole rule).
import { networkLabel } from '@/lib/labels';

export type RuleWhen = 'always' | 'window' | 'occasions';
export type RuleTarget = 'fact' | 'picture' | 'template';

/** A rule as the API writes and reads it. */
export interface UsageRuleBody {
  when: RuleWhen; windowFrom: string | null; windowUntil: string | null;
  calendarEntryIds: string[]; occasionKinds: string[];
  maxUses: number | null; minGapDays: number; maxPerBatch: number | null; networks: string[];
}

/** A rule as the inputs hold it: numbers as text so a half-typed box is not lost. */
export interface RuleForm {
  when: RuleWhen; windowFrom: string; windowUntil: string;
  calendarEntryIds: string[]; occasionKinds: string[];
  maxUses: string; minGapDays: string; maxPerBatch: string; networks: string[];
}

export const WHEN_CHOICES: Array<{ value: RuleWhen; label: string }> = [
  { value: 'always', label: 'Any time' },
  { value: 'window', label: 'Between two days' },
  { value: 'occasions', label: 'Only for an occasion' },
];

// The kinds of a calendar entry (the AI library's CALENDAR_KINDS), in the words of the calendar.
export const OCCASION_KIND_CHOICES: Array<{ value: string; label: string }> = [
  { value: 'holiday', label: 'Holidays' }, { value: 'observance', label: 'Observances' },
  { value: 'season', label: 'Seasons' }, { value: 'commerce', label: 'Shopping moments' }, { value: 'own', label: 'Your own dates' },
];

// A picture's placements (the engine's PLACEMENTS) as three plain choices.
export const PLACEMENT_CHOICES: Array<{ value: string; label: string }> = [
  { value: 'main', label: 'Main picture' }, { value: 'background', label: 'Behind text' }, { value: 'element', label: 'Placed in a design' },
];
export const PRIORITY_CHOICES: Array<{ value: string; label: string }> = [{ value: 'normal', label: 'Normal' }, { value: 'high', label: 'High' }];

const DEFAULT_GAP = { fact: 30, picture: 30, template: 0 } as const;

export function toForm(rule: UsageRuleBody | null | undefined, target: RuleTarget): RuleForm {
  const r = rule;
  return {
    when: r?.when ?? 'always', windowFrom: r?.windowFrom ?? '', windowUntil: r?.windowUntil ?? '',
    calendarEntryIds: [...(r?.calendarEntryIds ?? [])], occasionKinds: [...(r?.occasionKinds ?? [])],
    maxUses: r?.maxUses == null ? '' : String(r.maxUses),
    minGapDays: String(r ? r.minGapDays : DEFAULT_GAP[target]),
    maxPerBatch: r?.maxPerBatch == null ? '' : String(r.maxPerBatch),
    networks: [...(r?.networks ?? [])],
  };
}

// A whole number typed in a box, else the text itself so the server names the problem next to the box.
const num = (s: string): number | string => { const t = s.trim(); return /^-?\d+$/.test(t) ? Number(t) : t; };
const orNull = (s: string): number | string | null => (s.trim() === '' ? null : num(s));

/** The request body. A blank "most uses" is no limit; a blank gap is rejected by the server (not guessed here). `maxPerBatch` is
 * sent only for a template (the server refuses it elsewhere). */
export function fromForm(f: RuleForm, target: RuleTarget): Record<string, unknown> {
  const body: Record<string, unknown> = {
    when: f.when,
    windowFrom: f.when === 'window' ? f.windowFrom.trim() || null : null,
    windowUntil: f.when === 'window' ? f.windowUntil.trim() || null : null,
    calendarEntryIds: f.when === 'occasions' ? f.calendarEntryIds : [],
    occasionKinds: f.when === 'occasions' ? f.occasionKinds : [],
    maxUses: orNull(f.maxUses),
    minGapDays: num(f.minGapDays),
    networks: f.networks,
  };
  if (target === 'template') body.maxPerBatch = orNull(f.maxPerBatch);
  return body;
}

export const sameRule = (a: RuleForm, b: RuleForm): boolean => JSON.stringify(a) === JSON.stringify(b);

/** When the stored rule changes under an open form: 'reset' starts again from the new copy (the person's own save came back, nothing
 * was edited, or the edits already match it); 'keep' leaves the person's edits alone, and the editor says the rule changed. */
export function whenStoredChanges(form: RuleForm, before: RuleForm, after: RuleForm, ownSave: boolean): 'reset' | 'keep' {
  return ownSave || sameRule(form, before) || sameRule(form, after) ? 'reset' : 'keep';
}

/** The placements after switching one on or off, kept in the order of PLACEMENT_CHOICES. */
export function placementsAfter(list: readonly string[], placement: string, on: boolean): string[] {
  const set = new Set(list);
  if (on) set.add(placement); else set.delete(placement);
  return PLACEMENT_CHOICES.map((c) => c.value).filter((p) => set.has(p));
}

const dayLabel = (v: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : v;
};
const list = (xs: string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : (xs[0] ?? ''));

/** The rule in plain sentences. `entries` names the calendar entries the rule lists (an id with no name is "a calendar entry"). */
export function describeRule(rule: UsageRuleBody | null | undefined, target: RuleTarget, entries: ReadonlyArray<{ id: string; name: string }> = []): string[] {
  if (!rule) return ['No rule is stored for this item, so posts cannot use it until an owner or admin sets one.'];
  const noun = target === 'fact' ? 'fact' : target === 'picture' ? 'picture' : 'template';
  const out: string[] = [];
  if (rule.when === 'always') out.push('May be used at any time.');
  else if (rule.when === 'window') {
    out.push(rule.windowFrom && rule.windowUntil ? `May be used from ${dayLabel(rule.windowFrom)} to ${dayLabel(rule.windowUntil)}.`
      : rule.windowFrom ? `May be used from ${dayLabel(rule.windowFrom)}.` : `May be used until ${dayLabel(rule.windowUntil ?? '')}.`);
  } else {
    const names = rule.calendarEntryIds.map((id) => entries.find((e) => e.id === id)?.name ?? 'a calendar entry');
    const kinds = rule.occasionKinds.map((k) => (OCCASION_KIND_CHOICES.find((c) => c.value === k)?.label ?? k).toLowerCase());
    out.push(`Only for posts about ${list([...names, ...kinds.map((k) => `any of ${k}`)])}.`);
  }
  if (rule.maxUses === 1) out.push(`Used once, then not again.`);
  else if (rule.maxUses !== null) out.push(`Used at most ${rule.maxUses} times.`);
  if (rule.minGapDays > 0) out.push(`At least ${rule.minGapDays} ${rule.minGapDays === 1 ? 'day' : 'days'} between uses.`);
  if (rule.maxPerBatch !== null) out.push(`At most ${rule.maxPerBatch} in one batch.`);
  out.push(rule.networks.length ? `Only on ${list(rule.networks.map(networkLabel))}.` : `Any network may carry this ${noun}.`);
  return out;
}

/** The chips of a library tile: only what limits the item. */
export function ruleBadges(rule: UsageRuleBody | null | undefined, placements?: readonly string[] | null): string[] {
  const out: string[] = [];
  if (rule?.maxUses === 1) out.push('once');
  if (rule?.when === 'occasions') out.push('occasion only');
  if (placements && placements.length === 1 && placements[0] === 'background') out.push('background only');
  return out;
}
