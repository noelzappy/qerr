// "This period" in Draft with AI: the occasions of the chosen dates as chips. There is one list of occasions a draft plans around, the
// company's calendar:
//   calendar    an entry the company marked (GET /api/batches/ai-draft/occasions, marked: true). Ticked by default; the ticked ones go
//               into the brief as `calendarEntryIds`, and a drafted post may name one as its occasion.
//   suggestion  an occasion of the calendar for the brand's country that nobody marked (marked: false). Not sent to the AI; an owner or
//               admin marks it (POST /api/calendar/mark) to use it, and it becomes a calendar chip.
//   web         what "Look for events this month" found: added unticked with its source. Ticked, it goes into the brief's `occasions`
//               as context only; an owner or admin adds it to the calendar (POST /api/calendar, origin 'found') and it becomes a
//               calendar chip.
// Pure, so it is specced without a browser (src/web-period-occasions.spec.ts).

export type OccasionKind = 'holiday' | 'observance' | 'season' | 'commerce' | 'own';
export interface OccasionChip {
  key: string;
  name: string;
  date?: string;
  end?: string;
  observed?: string;
  kind: OccasionKind;
  note?: string;
  source?: string;
  origin: 'calendar' | 'suggestion' | 'web';
  // a calendar chip's entry; a suggestion's catalogue id
  entryId?: string;
  catalogueId?: string;
  ticked: boolean;
}
// One occasion of GET /api/batches/ai-draft/occasions: a marked entry of the company's calendar, or an unmarked suggestion.
export type PeriodOccasion =
  | { marked: true; entryId: string; origin: string; name: string; kind: OccasionKind; note: string; date: string; end?: string }
  | { marked: false; entryId: null; catalogueId: string; name: string; kind: OccasionKind; note: string; date: string; end?: string; observed?: string };
export interface WebOccasion { name: string; date: string; end?: string; kind: Exclude<OccasionKind, 'own'>; note: string; source: string }
// A calendar entry as POST /api/calendar and /api/calendar/mark answer it (the fields a chip needs).
export interface CalendarEntry { id: string; name: string; kind: OccasionKind; note: string; occurrences: Array<{ start: string; end: string | null }> }

const flat = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const dates = (date?: string, end?: string | null) => ({ ...(date ? { date } : {}), ...(end && end !== date ? { end } : {}) });

export const fromPeriod = (list: PeriodOccasion[]): OccasionChip[] => list.map((o): OccasionChip => (o.marked
  ? { key: `entry:${o.entryId}`, name: o.name, ...dates(o.date, o.end), kind: o.kind, note: o.note, origin: 'calendar', entryId: o.entryId, ticked: true }
  : { key: `cat:${o.catalogueId}`, name: o.name, ...dates(o.date, o.end), ...(o.observed ? { observed: o.observed } : {}), kind: o.kind, note: o.note, origin: 'suggestion', catalogueId: o.catalogueId, ticked: false }));

// The period's chips for new dates, keeping what the person did: the ticks of the calendar's entries and the web finds still in the period.
export function mergePeriod(current: OccasionChip[], list: PeriodOccasion[], period: { from: string; to: string }): OccasionChip[] {
  const was = new Map(current.filter((c) => c.origin === 'calendar').map((c) => [c.key, c.ticked]));
  const fresh = fromPeriod(list).map((c) => (was.has(c.key) ? { ...c, ticked: was.get(c.key)! } : c));
  const names = new Set(fresh.map((c) => flat(c.name)));
  const inPeriod = (c: OccasionChip) => !c.date || ((c.end ?? c.date) >= period.from && c.date <= period.to);
  return [...fresh, ...current.filter((c) => c.origin === 'web' && inPeriod(c) && !names.has(flat(c.name)))];
}

// What a web search found: added unticked (a person decides), never twice, and never one the list already names.
export function addWeb(chips: OccasionChip[], found: WebOccasion[]): OccasionChip[] {
  const names = new Set(chips.map((c) => flat(c.name)));
  const extra: OccasionChip[] = [];
  for (const o of found) {
    if (names.has(flat(o.name))) continue;
    names.add(flat(o.name));
    extra.push({ key: `web:${flat(o.name)}`, name: o.name, ...dates(o.date, o.end), kind: o.kind, note: o.note, source: o.source, origin: 'web', ticked: false });
  }
  return [...chips, ...extra];
}

// A suggestion is not tickable: it reaches the AI only once it is marked on the calendar.
export const toggle = (chips: OccasionChip[], key: string): OccasionChip[] => chips.map((c) => (c.key === key && c.origin !== 'suggestion' ? { ...c, ticked: !c.ticked } : c));
export const removeChip = (chips: OccasionChip[], key: string): OccasionChip[] => chips.filter((c) => c.key !== key || c.origin !== 'web');

// The body of POST /api/calendar that adds a web find to the calendar, with the page it came from.
export const foundEntryBody = (c: OccasionChip) => ({
  origin: 'found' as const, name: c.name, kind: c.kind, startDate: c.date, ...(c.end ? { endDate: c.end } : {}), ...(c.note ? { note: c.note.slice(0, 300) } : {}), sourceUrl: c.source,
});

// A suggestion or a web find once it is on the calendar: the entry's chip, ticked, in its place.
export function onCalendar(chips: OccasionChip[], key: string, entry: CalendarEntry, period: { from: string; to: string }): OccasionChip[] {
  const occ = entry.occurrences.find((o) => (o.end ?? o.start) >= period.from && o.start <= period.to) ?? entry.occurrences[0];
  const was = chips.find((c) => c.key === key);
  const chip: OccasionChip = { key: `entry:${entry.id}`, name: entry.name, ...dates(occ?.start ?? was?.date, occ ? occ.end : was?.end), kind: entry.kind, note: entry.note, origin: 'calendar', entryId: entry.id, ticked: true };
  const rest = chips.filter((c) => c.key !== chip.key);
  return rest.some((c) => c.key === key) ? rest.map((c) => (c.key === key ? chip : c)) : [...rest, chip];
}

// The brief's part: the calendar entries kept ticked (sent whenever the period has any, so unticking them all means none) and the
// ticked web finds as context, each with its source.
export function chosenForBrief(chips: OccasionChip[]): { calendarEntryIds?: string[]; occasions?: Array<{ name: string; date: string; end?: string; kind: string; note?: string; source: string }> } {
  const entries = chips.filter((c) => c.origin === 'calendar');
  const web = chips.filter((c) => c.origin === 'web' && c.ticked && c.date && c.source);
  return {
    ...(entries.length ? { calendarEntryIds: entries.filter((c) => c.ticked).map((c) => c.entryId!) } : {}),
    ...(web.length ? { occasions: web.map((c) => ({ name: c.name, date: c.date!, ...(c.end ? { end: c.end } : {}), kind: c.kind, ...(c.note ? { note: c.note.slice(0, 300) } : {}), source: c.source! })) } : {}),
  };
}

// "25 Dec", or "1 Dec – 28 Feb" for a stretch of days.
export function chipDate(c: Pick<OccasionChip, 'date' | 'end'>): string {
  if (!c.date) return '';
  const f = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return c.end ? `${f(c.date)} – ${f(c.end)}` : f(c.date);
}
