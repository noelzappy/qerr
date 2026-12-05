// The company calendar: the occasions a company marks, so its usage rules can say "only for these occasions" and its posts can
// name the occasion they are for (Post.calendarEntryId). An entry has one of three origins:
//   catalogue  an occasion of the calendar for the brand's country (packages/ai occasions.ts), stored by its catalogue id and the
//              country it was marked for; its dates are worked out each year with occurrencesOf, never stored
//   own        the company's own day or range (a launch, an open day), optionally every year
//   found      an occasion the AI found on the web (findOccasions), one day or a range, with the page it came from
// The catalogue's occasions are suggested, never marked by default: a company marks the ones it wants.
//
// TENANCY: every function takes a CompanyScope and queries through dbFor(deps, scope); an id of another company's entry reads as a
// missing one (404). Reading is for every member; the routes let only owners and admins write. Every write is audited (calendar.*).
//
// Removing an entry also takes it out of every usage rule that names it, in the same transaction, each rule rewritten through
// validateUsageRule and audited as rule.update with its before and after. A rule that would be left with no occasion at all
// ("occasions" with no entry and no kind) refuses the removal (409, naming the facts, pictures and templates): the person changes
// those rules first. Posts that named the entry lose the link (the database sets calendarEntryId to null).
//
// days() is the eligibility checker's input (packages/ai eligibility.ts, CalendarDay): for each year asked for, the occurrences of
// the year before, that year and the year after, so a lead window or a period across New Year is never missed.
import type { CalendarEntry, Prisma } from '@prisma/client';
import { z } from 'zod';
import { auditRow, type AuditActor } from '../audit.js';
import { brandInfoFor } from '../brand.js';
import type { Deps } from '../deps.js';
import { HttpError, badRequest, conflict, notFound } from '../http.js';
import { loadOccasions, loadRules, type CalendarDay, type CalendarOccasion, type RuleTarget } from '../ai.js';
import { dbFor, type CompanyScope, type ScopedDb } from '../scope.js';
import { brandDirFor } from './brand-settings.js';

export type CalendarDeps = Pick<Deps, 'prisma' | 'storage' | 'now'>;
type Actor = AuditActor & { id: string };

// The most entries one company keeps, so every list is bounded.
export const CALENDAR_MAX_ENTRIES = 500;
// The longest one entry may be (a range of days, both ends included).
export const CALENDAR_MAX_SPAN_DAYS = 366;
// The most years days() expands at once.
const MAX_YEARS = 12;

export interface CalendarOccurrence { start: string; end: string | null }
export interface CalendarEntryView {
  id: string; origin: 'catalogue' | 'own' | 'found'; catalogueId: string | null; country: string | null;
  name: string; kind: string; startDate: string | null; endDate: string | null; yearly: boolean; leadDays: number; note: string;
  sourceUrl: string | null; createdAt: string; updatedAt: string;
  // the entry's occurrences that touch the range asked for (by default the next 365 days from today)
  occurrences: CalendarOccurrence[];
}
// An occasion of the calendar for the brand's country, and whether the company has marked it (entryId: its calendar entry).
export interface SuggestedOccasion extends CalendarOccasion { marked: boolean; entryId: string | null }
// The checker's view of one entry: packages/ai eligibility.ts CalendarDay (its type in ai.ts).
export type { CalendarDay } from '../ai.js';
export interface CalendarRange { from: string; to: string }

// ---- days (calendar days written YYYY-MM-DD; UTC midnight arithmetic only) ----
const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isRealDay = (s: unknown): s is string => typeof s === 'string' && DAY_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const dayNumber = (s: string): number => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / DAY_MS;
const dayOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
const spanDays = (from: string, to: string): number => dayNumber(to) - dayNumber(from);
const today = (deps: CalendarDeps): string => deps.now().toISOString().slice(0, 10);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The same month and day in another year; 29 February becomes 28 February in a year without it.
function inYear(day: string, year: number): string {
  const [m, d] = [Number(day.slice(5, 7)), Number(day.slice(8, 10))];
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return dayOf(Date.UTC(year, m - 1, Math.min(d, last)) / DAY_MS);
}

// ---- input (the limits are the AI library's own: OCCASION_LIMITS for names and notes, RULE_LIMITS for the lead days) ----
// Control characters (a line break, a tab, NUL: Postgres refuses NUL in text) have no place in a name, a note or an address.
const noControl = (s: string): boolean => !/[\u0000-\u001f\u007f]/.test(s);
// A note is free text: line breaks and tabs (\n, \r, \t) are allowed, every other control character is not.
const noControlInText = (s: string): boolean => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);
const day = z.string().refine(isRealDay, 'Write the day as YYYY-MM-DD, a real date');
async function schemas() {
  const [{ OCCASION_LIMITS, OCCASION_KINDS, MAX_OCCASION_DAYS }, { RULE_LIMITS }] = await Promise.all([loadOccasions(), loadRules()]);
  const name = z.string().trim().min(1).max(OCCASION_LIMITS.name).refine(noControl, 'A name is one line of text, without control characters');
  const note = z.string().trim().max(OCCASION_LIMITS.note).refine(noControlInText, 'A note may hold line breaks and tabs, but no other control characters');
  const leadDays = z.number().int().min(0).max(RULE_LIMITS.leadDays);
  const sourceUrl = z.string().trim().max(OCCASION_LIMITS.source).refine(noControl, 'A web address has no control characters').regex(/^https?:\/\/\S+$/i, 'The source must be a web address (http or https)');
  // the catalogue's kinds of occasion (a found occasion is never 'own')
  const foundKind = z.enum(OCCASION_KINDS as [string, ...string[]]);
  const own = z.strictObject({ origin: z.literal('own'), name, startDate: day, endDate: day.nullable().optional(), yearly: z.boolean().default(false), leadDays: leadDays.default(7), note: note.default('') });
  const found = z.strictObject({ origin: z.literal('found'), name, kind: foundKind, startDate: day, endDate: day.nullable().optional(), leadDays: leadDays.default(7), note: note.default(''), sourceUrl });
  return {
    create: z.discriminatedUnion('origin', [own, found]),
    patch: z.strictObject({
      name: name.optional(), kind: foundKind.optional(), startDate: day.optional(), endDate: day.nullable().optional(), yearly: z.boolean().optional(),
      leadDays: leadDays.optional(), note: note.optional(), sourceUrl: sourceUrl.optional(),
    }),
    mark: z.strictObject({ catalogueId: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Not an occasion of the calendar').max(60) }),
    range: z.strictObject({ from: day, to: day }).refine((r) => r.from <= r.to, 'The range ends before it starts').refine((r) => spanDays(r.from, r.to) <= MAX_OCCASION_DAYS, `A range of at most ${MAX_OCCASION_DAYS} days`),
  };
}
let schemasLoaded: ReturnType<typeof schemas> | null = null;
export const calendarSchemas = () => (schemasLoaded ??= schemas());
type Schemas = Awaited<ReturnType<typeof schemas>>;
export type OwnEntryInput = Extract<z.infer<Schemas['create']>, { origin: 'own' }>;
export type FoundEntryInput = Extract<z.infer<Schemas['create']>, { origin: 'found' }>;
export type CalendarPatch = z.infer<Schemas['patch']>;

// The days of an entry checked together: end on or after start, and no longer than a year.
function checkDays(startDate: string | null, endDate: string | null): void {
  if (!startDate) return;
  if (endDate !== null && endDate < startDate) throw badRequest('The last day is before the first day', [{ path: 'endDate', message: 'The last day is before the first day' }]);
  if (endDate !== null && spanDays(startDate, endDate) + 1 > CALENDAR_MAX_SPAN_DAYS) throw badRequest(`An occasion lasts at most ${CALENDAR_MAX_SPAN_DAYS} days`, [{ path: 'endDate', message: `An occasion lasts at most ${CALENDAR_MAX_SPAN_DAYS} days` }]);
}

// A list column holding exactly this list. The columns may be NULL in the database (a row written without them), which Prisma reads
// as []: an empty list matches NULL as well.
const sameList = (field: 'calendarEntryIds' | 'occasionKinds', list: string[]): Prisma.UsageRuleWhereInput => (list.length
  ? { [field]: { equals: list } }
  : { OR: [{ [field]: { equals: [] } }, { [field]: { equals: null } }] });

// The rule fields validateUsageRule reads, from a stored row.
const RULE_FIELDS = ['when', 'windowFrom', 'windowUntil', 'calendarEntryIds', 'occasionKinds', 'maxUses', 'minGapDays', 'maxPerBatch', 'networks'] as const;
const ruleFields = (r: Record<string, unknown>) => Object.fromEntries(RULE_FIELDS.map((k) => [k, r[k]]));

export function calendarFor(deps: CalendarDeps) {
  const db = (scope: CompanyScope) => dbFor(deps, scope);

  async function countryOf(scope: CompanyScope): Promise<string | null> {
    return brandInfoFor(await brandDirFor(deps, scope)).country ?? null;
  }

  // The calendar's occasions of one country and year, worked out once per call (a Map made by the caller) whatever the entries.
  type YearMemo = Map<string, CalendarOccasion[]>;
  async function catalogueYear(memo: YearMemo, country: string | null, year: number): Promise<CalendarOccasion[]> {
    const key = `${country ?? ''}:${year}`;
    let got = memo.get(key);
    if (!got) {
      const { occasionsFor } = await loadOccasions();
      memo.set(key, (got = occasionsFor({ country, from: `${year}-01-01`, to: `${year}-12-31` }).filter((x) => x.date.startsWith(`${year}-`))));
    }
    return got;
  }

  // An entry's occurrences in the given years (a one-off entry has its one, whatever the years). A catalogue entry's are the same as
  // occurrencesOf(catalogueId, country, year) gives, read from the memo.
  async function occurrences(row: CalendarEntry, years: number[], memo: YearMemo = new Map()): Promise<CalendarOccurrence[]> {
    const out: CalendarOccurrence[] = [];
    if (row.origin === 'catalogue') {
      for (const y of years) {
        for (const x of (await catalogueYear(memo, row.country, y)).filter((o) => o.catalogueId === row.catalogueId)) {
          // a holiday on a weekend keeps its day off: the occasion runs to that day
          const last = [x.end, x.observed].filter((v): v is string => typeof v === 'string').sort().pop() ?? null;
          out.push({ start: x.date, end: last && last > x.date ? last : null });
        }
      }
    } else if (row.startDate) {
      if (row.yearly) {
        const first = Number(row.startDate.slice(0, 4));
        const length = row.endDate ? spanDays(row.startDate, row.endDate) : 0;
        for (const y of years) {
          if (y < first) continue;
          const start = inYear(row.startDate, y);
          out.push({ start, end: length ? dayOf(dayNumber(start) + length) : null });
        }
      } else {
        out.push({ start: row.startDate, end: row.endDate && row.endDate > row.startDate ? row.endDate : null });
      }
    }
    const unique = [...new Map(out.map((o) => [`${o.start}/${o.end}`, o])).values()];
    return unique.sort((a, b) => a.start.localeCompare(b.start) || String(a.end).localeCompare(String(b.end)));
  }

  const yearsOf = (range: CalendarRange): number[] => {
    const out: number[] = [];
    for (let y = Number(range.from.slice(0, 4)) - 1; y <= Number(range.to.slice(0, 4)); y++) out.push(y);
    return out;
  };
  const touches = (o: CalendarOccurrence, range: CalendarRange) => (o.end ?? o.start) >= range.from && o.start <= range.to;
  const defaultRange = (): CalendarRange => { const from = today(deps); return { from, to: dayOf(dayNumber(from) + 365) }; };

  async function view(row: CalendarEntry, range: CalendarRange, memo: YearMemo = new Map()): Promise<CalendarEntryView> {
    return {
      id: row.id, origin: row.origin as CalendarEntryView['origin'], catalogueId: row.catalogueId, country: row.country, name: row.name, kind: row.kind,
      startDate: row.startDate, endDate: row.endDate, yearly: row.yearly, leadDays: row.leadDays, note: row.note, sourceUrl: row.sourceUrl,
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      occurrences: (await occurrences(row, yearsOf(range), memo)).filter((o) => touches(o, range)),
    };
  }

  async function needRow(scope: CompanyScope, id: string): Promise<CalendarEntry> {
    const row = UUID.test(id) ? await db(scope).calendarEntry.findFirst({ where: { id } }) : null;
    if (!row) throw notFound('Calendar entry not found');
    return row;
  }

  // One entry of the company, with its occurrences in the next year.
  async function get(scope: CompanyScope, id: string): Promise<CalendarEntryView> {
    return view(await needRow(scope, id), defaultRange());
  }

  async function roomForOne(scope: CompanyScope): Promise<void> {
    if ((await db(scope).calendarEntry.count()) >= CALENDAR_MAX_ENTRIES) throw conflict(`A calendar holds at most ${CALENDAR_MAX_ENTRIES} occasions. Remove some first`);
  }

  // Every entry of the company, each with its occurrences in the range (the next year by default), soonest first.
  async function list(scope: CompanyScope, range?: CalendarRange): Promise<CalendarEntryView[]> {
    const r = range ?? defaultRange();
    const rows = await db(scope).calendarEntry.findMany({ orderBy: [{ createdAt: 'asc' }], take: CALENDAR_MAX_ENTRIES });
    const memo: YearMemo = new Map();
    const views: CalendarEntryView[] = [];
    for (const row of rows) views.push(await view(row, r, memo));
    const first = (v: CalendarEntryView) => v.occurrences[0]?.start ?? '9999-12-31';
    return views.sort((a, b) => first(a).localeCompare(first(b)) || a.name.localeCompare(b.name));
  }

  // The calendar's occasions in the range for the brand's country, each saying whether the company has marked it. Nothing is marked
  // by default. An entry counts as marking an occasion only for the country it was marked for: after the brand's country changes,
  // the new country's occasion of the same id (whose kind or dates may differ) is not shown as marked.
  async function suggestions(scope: CompanyScope, range: CalendarRange): Promise<SuggestedOccasion[]> {
    const { occasionsFor } = await loadOccasions();
    const country = await countryOf(scope);
    const found = occasionsFor({ country, from: range.from, to: range.to });
    const ids = [...new Set(found.map((o) => o.catalogueId))];
    const marked = ids.length ? await db(scope).calendarEntry.findMany({ where: { catalogueId: { in: ids }, country }, select: { id: true, catalogueId: true } }) : [];
    const byCatalogue = new Map(marked.map((m) => [m.catalogueId, m.id]));
    return found.map((o) => ({ ...o, marked: byCatalogue.has(o.catalogueId), entryId: byCatalogue.get(o.catalogueId) ?? null }));
  }

  const sameCountry = (row: CalendarEntry, country: string | null) => (row.country ?? null) === country;
  // One entry per catalogue id: an occasion marked for another country (before the brand's country changed) is removed first.
  const refuseOtherCountry = (row: CalendarEntry): never => {
    throw conflict(`"${row.name}" is already on the calendar, marked for ${row.country ?? 'no country'}. Remove it first to mark it for the brand's country`);
  };

  // Marks an occasion of the calendar for the brand's country. Marking one already marked changes nothing and returns it.
  async function mark(scope: CompanyScope, actor: Actor, catalogueId: string): Promise<{ entry: CalendarEntryView; created: boolean }> {
    const country = await countryOf(scope);
    const existing = await db(scope).calendarEntry.findFirst({ where: { catalogueId } });
    if (existing) return { entry: await view(existing, defaultRange()), created: sameCountry(existing, country) ? false : refuseOtherCountry(existing) };
    const { catalogueEntry } = await loadOccasions();
    const entry = catalogueEntry(catalogueId, country);
    if (!entry) throw badRequest(country ? `This is not an occasion of the calendar for ${country}` : 'This is not an occasion of the calendar. Set the brand\'s country in Settings, Brand and look for its holidays');
    await roomForOne(scope);
    let row: CalendarEntry;
    try {
      row = await db(scope).$transaction(async (tx) => {
        const made = await tx.calendarEntry.create({ data: { companyId: scope.companyId, origin: 'catalogue', catalogueId, country, name: entry.name, kind: entry.kind, createdById: actor.id } });
        await tx.auditLog.create({ data: auditRow(scope, actor, 'calendar.mark', 'calendar', made.id, { catalogueId, country, name: made.name, kind: made.kind }) });
        return made;
      });
    } catch (err) {
      // marked at the same moment by another request: the unique (companyId, catalogueId) kept one row
      if ((err as { code?: string }).code !== 'P2002') throw err;
      const again = await db(scope).calendarEntry.findFirst({ where: { catalogueId } });
      if (!again) throw err;
      return { entry: await view(again, defaultRange()), created: sameCountry(again, country) ? false : refuseOtherCountry(again) };
    }
    return { entry: await view(row, defaultRange()), created: true };
  }

  async function createEntry(scope: CompanyScope, actor: Actor, data: Omit<Prisma.CalendarEntryUncheckedCreateInput, 'companyId'>): Promise<CalendarEntryView> {
    checkDays(data.startDate ?? null, data.endDate ?? null);
    await roomForOne(scope);
    const row = await db(scope).$transaction(async (tx) => {
      const made = await tx.calendarEntry.create({ data: { ...data, companyId: scope.companyId, createdById: actor.id } });
      await tx.auditLog.create({ data: auditRow(scope, actor, 'calendar.create', 'calendar', made.id, { origin: made.origin, name: made.name, kind: made.kind, startDate: made.startDate, endDate: made.endDate, yearly: made.yearly }) });
      return made;
    });
    return view(row, defaultRange());
  }

  // The company's own day or range, optionally every year.
  function addOwn(scope: CompanyScope, actor: Actor, input: OwnEntryInput): Promise<CalendarEntryView> {
    return createEntry(scope, actor, { origin: 'own', name: input.name, kind: 'own', startDate: input.startDate, endDate: input.endDate ?? null, yearly: input.yearly, leadDays: input.leadDays, note: input.note });
  }

  // An occasion the AI found on the web (findOccasions), with the page it came from. It does not repeat by itself.
  function addFound(scope: CompanyScope, actor: Actor, input: FoundEntryInput): Promise<CalendarEntryView> {
    return createEntry(scope, actor, { origin: 'found', name: input.name, kind: input.kind, startDate: input.startDate, endDate: input.endDate ?? null, yearly: false, leadDays: input.leadDays, note: input.note, sourceUrl: input.sourceUrl });
  }

  // What each origin lets a person change: a catalogue occasion's name, kind and dates come from the calendar; only an own entry
  // repeats every year or has the kind 'own'; only a found one has a source and a kind of its own.
  const EDITABLE: Record<string, readonly (keyof CalendarPatch)[]> = {
    catalogue: ['leadDays', 'note'],
    own: ['name', 'startDate', 'endDate', 'yearly', 'leadDays', 'note'],
    found: ['name', 'kind', 'startDate', 'endDate', 'leadDays', 'note', 'sourceUrl'],
  };

  async function update(scope: CompanyScope, actor: Actor, id: string, patch: CalendarPatch): Promise<CalendarEntryView> {
    const row = await needRow(scope, id);
    const fields = (Object.keys(patch) as (keyof CalendarPatch)[]).filter((k) => patch[k] !== undefined);
    // nothing to change: no write and no audit
    if (!fields.length) return view(row, defaultRange());
    const refused = fields.filter((k) => !EDITABLE[row.origin]?.includes(k));
    if (refused.length) {
      const why = row.origin === 'catalogue' ? 'An occasion of the calendar keeps its name, kind and dates; only its lead days and note change' : `This occasion has no setting ${refused.join(', ')} to change`;
      throw badRequest(why, refused.map((k) => ({ path: k, message: why })));
    }
    const startDate = patch.startDate ?? row.startDate;
    const endDate = patch.endDate === undefined ? row.endDate : patch.endDate;
    checkDays(startDate, endDate);
    const data: Prisma.CalendarEntryUpdateInput = {};
    for (const k of fields) (data as Record<string, unknown>)[k] = patch[k];
    const before = Object.fromEntries(fields.map((k) => [k, (row as Record<string, unknown>)[k] ?? null]));
    const saved = await db(scope).$transaction(async (tx) => {
      const out = await tx.calendarEntry.update({ where: { id: row.id }, data });
      await tx.auditLog.create({ data: auditRow(scope, actor, 'calendar.update', 'calendar', row.id, { name: out.name, fields, before, after: Object.fromEntries(fields.map((k) => [k, (out as Record<string, unknown>)[k] ?? null])) }) });
      return out;
    });
    return view(saved, defaultRange());
  }

  // Removes the entry, takes it out of every usage rule that names it (each rewritten through validateUsageRule and audited as
  // rule.update), and lets the database unlink its posts; all in one transaction. Refused while a rule would be left with no occasion.
  async function remove(scope: CompanyScope, actor: Actor, id: string): Promise<void> {
    const rules = await loadRules();
    await db(scope).$transaction(async (tx) => {
      if (!UUID.test(id)) throw notFound('Calendar entry not found');
      // First, lock the entry (the company's only). A rule save naming it holds it FOR SHARE in its own transaction (services of
      // Task 5): a save under way makes this wait and then read the rule it committed; a save that comes after waits for this and
      // then finds the entry gone (404). Only then are the rules read, rewritten and the entry deleted.
      await tx.$queryRaw`SELECT id FROM calendar_entries WHERE id = ${id} AND "companyId" = ${scope.companyId} FOR UPDATE`;
      const row = await tx.calendarEntry.findFirst({ where: { id } });
      if (!row) throw notFound('Calendar entry not found');
      const named = await tx.usageRule.findMany({
        where: { calendarEntryIds: { has: row.id } },
        include: { vaultItem: { select: { id: true, title: true, kind: true } }, composition: { select: { id: true, name: true, kind: true } } },
        orderBy: { createdAt: 'asc' },
      });
      const targetOf = (r: (typeof named)[number]): { target: RuleTarget; name: string } => r.composition
        ? { target: 'template', name: r.composition.name }
        : { target: r.vaultItem && (r.vaultItem.kind === 'photo' || r.vaultItem.kind === 'screen') ? 'picture' : 'fact', name: r.vaultItem?.title ?? '' };
      const left = named.map((r) => ({ r, ids: r.calendarEntryIds.filter((x) => x !== row.id), ...targetOf(r) }));
      const stranded = left.filter((x) => x.r.when === 'occasions' && !x.ids.length && !x.r.occasionKinds.length);
      if (stranded.length) {
        const names = stranded.map((x) => `${x.target} "${x.name}"`).join(', ');
        throw new HttpError(409, `"${row.name}" is the only occasion of the usage rule of ${names}. Change ${stranded.length === 1 ? 'that rule' : 'those rules'} first`,
          stranded.map((x) => ({ target: x.target, id: x.r.vaultItemId ?? x.r.compositionId, name: x.name })));
      }
      for (const x of left) {
        const checked = rules.validateUsageRule({ ...ruleFields(x.r), calendarEntryIds: x.ids }, x.target);
        if (!checked.rule) throw new HttpError(409, `The usage rule of ${x.target} "${x.name}" would not be valid without "${row.name}". Change it first`, checked.problems);
        // Written only if the rule is still what was read: a rule saved since (other ids, other kinds, another "when") would make this
        // write lose that change, or leave "occasions" with nothing. The update's WHERE is checked again once a concurrent writer
        // commits (Postgres re-reads the row under its lock), so a change landing between the read and the write is never overwritten.
        const written = await tx.usageRule.updateMany({
          where: { id: x.r.id, updatedAt: x.r.updatedAt, when: x.r.when, AND: [sameList('calendarEntryIds', x.r.calendarEntryIds), sameList('occasionKinds', x.r.occasionKinds)] },
          data: { calendarEntryIds: checked.rule.calendarEntryIds, updatedById: actor.id },
        });
        if (written.count !== 1) throw conflict(`The usage rule of ${x.target} "${x.name}" changed while "${row.name}" was being removed. Nothing was removed; try again`);
        await tx.auditLog.create({ data: auditRow(scope, actor, 'rule.update', 'rule', x.r.id, {
          target: x.target, targetId: x.r.vaultItemId ?? x.r.compositionId, because: 'calendar.delete', fields: ['calendarEntryIds'],
          before: { calendarEntryIds: x.r.calendarEntryIds }, after: { calendarEntryIds: checked.rule.calendarEntryIds },
        }) });
      }
      const posts = await tx.post.count({ where: { calendarEntryId: row.id } });
      await tx.calendarEntry.delete({ where: { id: row.id } });
      await tx.auditLog.create({ data: auditRow(scope, actor, 'calendar.delete', 'calendar', row.id, { name: row.name, origin: row.origin, catalogueId: row.catalogueId, rules: left.length, posts }) });
    });
  }

  // The checker's input: the company's entries (or the ones named; ids that are not the company's are left out, so a check that
  // names one fails closed), each with its occurrences in the year before, the year and the year after each year asked for (this
  // year by default). `through`: read through it (the approval's transaction, after the company's lock); else the company's client.
  async function days(scope: CompanyScope, ids?: string[], years?: number[], through?: Pick<ScopedDb, 'calendarEntry'>): Promise<Map<string, CalendarDay>> {
    const asked = years?.length ? [...new Set(years)] : [Number(today(deps).slice(0, 4))];
    if (asked.length > MAX_YEARS || asked.some((y) => !Number.isInteger(y) || y < 1900 || y > 2200)) throw badRequest(`Ask for at most ${MAX_YEARS} whole years between 1900 and 2200`);
    const expanded = [...new Set(asked.flatMap((y) => [y - 1, y, y + 1]))].sort((a, b) => a - b);
    const wanted = ids ? [...new Set(ids)].filter((x) => UUID.test(x)) : null;
    if (wanted && !wanted.length) return new Map();
    const rows = await (through ?? db(scope)).calendarEntry.findMany({ ...(wanted ? { where: { id: { in: wanted } } } : {}), orderBy: { createdAt: 'asc' }, take: CALENDAR_MAX_ENTRIES });
    const out = new Map<string, CalendarDay>();
    const memo: YearMemo = new Map();
    for (const row of rows) out.set(row.id, { id: row.id, name: row.name, kind: row.kind, occurrences: await occurrences(row, expanded, memo), leadDays: row.leadDays });
    return out;
  }

  return { list, get, suggestions, mark, addOwn, addFound, update, remove, days, country: countryOf };
}
export type CalendarService = ReturnType<typeof calendarFor>;

/** The calendar entry a post names (Post.calendarEntryId) must be one of this company's: another company's id, or one that does not
 * exist, is not found (404). null takes the post's occasion away. */
export const CALENDAR_ENTRY_ID = z.string().regex(UUID, 'Use the id of one of your calendar entries');
export async function assertOwnCalendarEntry(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, id: string | null | undefined): Promise<void> {
  if (id === null || id === undefined) return;
  const row = UUID.test(id) ? await dbFor(deps, scope).calendarEntry.findUnique({ where: { id }, select: { id: true } }) : null;
  if (!row) throw notFound('Calendar entry not found');
}
