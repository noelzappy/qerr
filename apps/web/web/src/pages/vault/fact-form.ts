// The fact page's form as plain data, and the few rules that fill it in for the person: "Recorded on" starts as today, and
// while the person has not typed a title the title follows the first words of the text. Nothing filled in ever replaces
// what the person typed, and switching the kind keeps every value (fields that do not apply are only hidden).
import { dateInputValue } from '@/lib/format';
import type { VaultKind } from '@/lib/labels';
import type { VaultItem } from '../vault-types';

export interface FactForm {
  kind: VaultKind; title: string; body: string; sourceUrl: string; sourceNotes: string;
  recordedAt: string; tags: string[];
  licence: '' | 'own' | 'licensed' | 'rights_to_confirm'; licenceNotes: string; peoplePresent: boolean; consentRecorded: boolean;
  // A fact's wording fields (not a photo's or a screen's): how to present it, the posts it suits best, how much it matters, and
  // phrases a post must include or avoid. The last two are rules: only an owner or admin changes them.
  presentation: string; preferredKinds: string[]; priority: 'normal' | 'high'; mustInclude: string[]; mustAvoid: string[];
}

// The form and whether its title is still the one suggested from the text.
export interface FactDraft { form: FactForm; titleAuto: boolean }

// Today as the value of a date input, in the person's own time zone.
export function todayInput(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

// A stored item as the form; a new one starts with "Recorded on" set to today.
export function toFactForm(i: VaultItem | null, today: string = todayInput()): FactForm {
  return {
    kind: i?.kind ?? 'fact', title: i?.title ?? '', body: i?.body ?? '', sourceUrl: i?.sourceUrl ?? '', sourceNotes: i?.sourceNotes ?? '',
    recordedAt: i ? dateInputValue(i.recordedAt) : today, tags: i?.tags ?? [],
    licence: i?.licence ?? '', licenceNotes: i?.licenceNotes ?? '', peoplePresent: i?.peoplePresent ?? false, consentRecorded: i?.consentRecorded ?? false,
    presentation: i?.presentation ?? '', preferredKinds: i?.preferredKinds ?? [], priority: i?.priority ?? 'normal',
    mustInclude: i?.mustInclude ?? [], mustAvoid: i?.mustAvoid ?? [],
  };
}

export const startDraft = (i: VaultItem | null, today?: string): FactDraft => ({ form: toFactForm(i, today), titleAuto: !i || !i.title });

// The first words of the text as a title: the first sentence or line, at most eight words and 80 characters, without the
// closing punctuation. Empty when there is no text.
export function suggestTitle(body: string): string {
  const first = (body.trim().split(/\n|(?<=[.!?])\s/)[0] ?? '').replace(/\s+/g, ' ').trim();
  if (!first) return '';
  let out = '';
  for (const w of first.split(' ').slice(0, 8)) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > 80) break;
    out = next;
  }
  if (!out) out = first.slice(0, 80);
  out = out.replace(/[\s.,;:!?…–—-]+$/u, '');
  return out ? out.charAt(0).toUpperCase() + out.slice(1) : '';
}

// The person types the text: the title follows it while it is still the suggested one.
export function editBody(d: FactDraft, body: string): FactDraft {
  return { titleAuto: d.titleAuto, form: { ...d.form, body, ...(d.titleAuto ? { title: suggestTitle(body) } : {}) } };
}

// The person types the title: from then on it is theirs.
export const editTitle = (d: FactDraft, title: string): FactDraft => ({ titleAuto: false, form: { ...d.form, title } });

// Any other field. Switching the kind keeps every typed value: the fields a kind does not use are hidden, not cleared, and
// only the ones it uses are sent.
export const editField = <K extends Exclude<keyof FactForm, 'title' | 'body'>>(d: FactDraft, k: K, v: FactForm[K]): FactDraft => ({ ...d, form: { ...d.form, [k]: v } });

// "22 Nov 2026" from a date input's value, without moving it across a time zone.
export function dayLabel(v: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return v;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

// The date in one line, for the closed "Dates" disclosure. (The days an item may be used are its usage rule's window.)
export function datesSummary(f: Pick<FactForm, 'recordedAt'>, today: string = todayInput()): string {
  return f.recordedAt ? `Recorded ${f.recordedAt === today ? 'today' : dayLabel(f.recordedAt)}` : 'No date recorded';
}

// The wording fields a fact sends with a save: never on a photo or a screen. `mustInclude` and `mustAvoid` are rules and go only
// when the person may change them (an owner or admin) and have changed them; the server refuses them from anyone else.
export function wordingPayload(f: FactForm, stored: FactForm | null, canEditRules: boolean): Record<string, unknown> {
  if (f.kind === 'photo' || f.kind === 'screen') return {};
  const out: Record<string, unknown> = { presentation: f.presentation.trim(), preferredKinds: f.preferredKinds, priority: f.priority };
  const same = (a: string[], b: string[] | undefined) => JSON.stringify(a) === JSON.stringify(b ?? []);
  if (canEditRules && (!stored || !same(f.mustInclude, stored.mustInclude))) out.mustInclude = f.mustInclude;
  if (canEditRules && (!stored || !same(f.mustAvoid, stored.mustAvoid))) out.mustAvoid = f.mustAvoid;
  return out;
}
