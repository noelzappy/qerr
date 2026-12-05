// Pure rules for the Calendar page, kept apart so they can be tested without a browser.
import type { CompanyRole } from '../../api';
import { isCompanyAdmin } from '../../lib/company';

export interface Occurrence { start: string; end: string | null }
export interface CalendarEntry {
  id: string; origin: 'catalogue' | 'own' | 'found'; catalogueId: string | null; country: string | null;
  name: string; kind: string; startDate: string | null; endDate: string | null; yearly: boolean; leadDays: number; note: string;
  sourceUrl: string | null; occurrences: Occurrence[];
}
export interface Suggestion { id: string; catalogueId: string; name: string; date: string; end?: string; kind: string; note?: string; country: string | null; marked: boolean; entryId: string | null }

// Limits the server enforces (services/calendar.ts); the server is the judge, these only save a round trip.
export const LIMITS = { name: 80, note: 300, leadDays: 60, spanDays: 366 };

// Only owners and admins change the calendar; every member reads it.
export const canEdit = (role: CompanyRole | null | undefined): boolean => isCompanyAdmin(role);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthKey = (day: string): string => day.slice(0, 7);
export function monthLabel(key: string): string {
  const m = Number(key.slice(5, 7));
  return `${MONTHS[m - 1] ?? key} ${key.slice(0, 4)}`;
}

export interface MonthGroup<T> { key: string; label: string; items: T[] }
// Groups by the month of each item's day, months in order, items in day order (then by name).
export function groupByMonth<T>(items: readonly T[], dayOf: (t: T) => string, nameOf: (t: T) => string = () => ''): MonthGroup<T>[] {
  const sorted = [...items].sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || nameOf(a).localeCompare(nameOf(b)));
  const groups: MonthGroup<T>[] = [];
  for (const it of sorted) {
    const key = monthKey(dayOf(it));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(it);
    else groups.push({ key, label: monthLabel(key), items: [it] });
  }
  return groups;
}

// An entry's occurrences as one flat list, so the page can show each date in its month.
export interface Dated { entry: CalendarEntry; start: string; end: string | null }
export const datedOccurrences = (entries: readonly CalendarEntry[]): Dated[] => entries.flatMap((entry) => entry.occurrences.map((o) => ({ entry, start: o.start, end: o.end })));

// "Your occasions": every entry of the company by month, marked ones (of any country) included, so each can be removed.
export const yourMonths = (entries: readonly CalendarEntry[]): MonthGroup<Dated>[] => groupByMonth(datedOccurrences(entries), (d) => d.start, (d) => d.entry.name);
// The entries with no date in the window the page loads (a one-off in the past or more than a year ahead, a marked occasion that does
// not fall in it): listed apart, by name, so each can still be changed or removed.
export const notInTheNextYear = (entries: readonly CalendarEntry[]): CalendarEntry[] =>
  entries.filter((e) => e.occurrences.length === 0).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

// ---- the own and found entry forms ----
export interface EntryForm { name: string; startDate: string; endDate: string; yearly: boolean; leadDays: string; note: string; kind: string; sourceUrl: string }
export const emptyForm = (): EntryForm => ({ name: '', startDate: '', endDate: '', yearly: false, leadDays: '7', note: '', kind: 'observance', sourceUrl: '' });
export const formOf = (e: CalendarEntry): EntryForm => ({
  name: e.name, startDate: e.startDate ?? '', endDate: e.endDate ?? '', yearly: e.yearly, leadDays: String(e.leadDays), note: e.note, kind: e.kind, sourceUrl: e.sourceUrl ?? '',
});

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isRealDay = (s: string): boolean => DAY_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// Field problems keyed by field, empty when the form is fine to send. `origin` decides whether a kind and a source are needed.
export function validateEntry(f: EntryForm, origin: 'own' | 'found'): Record<string, string> {
  const e: Record<string, string> = {};
  const name = f.name.trim();
  if (!name) e.name = 'Give the occasion a name';
  else if (name.length > LIMITS.name) e.name = `A name is at most ${LIMITS.name} characters`;
  if (!f.startDate) e.startDate = 'Choose the first day';
  else if (!isRealDay(f.startDate)) e.startDate = 'Write the day as YYYY-MM-DD, a real date';
  if (f.endDate) {
    if (!isRealDay(f.endDate)) e.endDate = 'Write the day as YYYY-MM-DD, a real date';
    else if (!e.startDate && f.endDate < f.startDate) e.endDate = 'The last day is before the first day';
    else if (!e.startDate && daysBetween(f.startDate, f.endDate) + 1 > LIMITS.spanDays) e.endDate = `An occasion lasts at most ${LIMITS.spanDays} days`;
  }
  const lead = Number(f.leadDays);
  if (f.leadDays.trim() === '' || !Number.isInteger(lead) || lead < 0 || lead > LIMITS.leadDays) e.leadDays = `Whole days, 0 to ${LIMITS.leadDays}`;
  if (f.note.trim().length > LIMITS.note) e.note = `A note is at most ${LIMITS.note} characters`;
  if (origin === 'found' && !/^https?:\/\/\S+$/i.test(f.sourceUrl.trim())) e.sourceUrl = 'The source must be a web address (http or https)';
  return e;
}

// The request body for a valid form. An own entry may repeat yearly; a found one never does.
export function entryBody(f: EntryForm, origin: 'own' | 'found'): Record<string, unknown> {
  const common = { name: f.name.trim(), startDate: f.startDate, endDate: f.endDate || null, leadDays: Number(f.leadDays), note: f.note.trim() };
  return origin === 'own' ? { origin, ...common, yearly: f.yearly } : { origin, ...common, kind: f.kind, sourceUrl: f.sourceUrl.trim() };
}

// What to tell a person whose brand's country changed: the server refuses to mark an occasion again while its entry for the old
// country is on the calendar (409), so the old entry is removed first.
export const REMARK_NOTE = 'Occasions are marked for the country of your brand. If you change the country, an occasion marked for the old country stays until you remove it; remove it, then mark it again for the new country.';
