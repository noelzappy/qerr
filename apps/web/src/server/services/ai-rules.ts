// The usage rules the AI library is given with every draft and rewrite (packages/ai src/offering.ts, `rules`; docs/ai.md "Usage
// rules"). Built from the same services the app's own checks read (post-rules.ts), so the offer and the checks see one world:
//   facts, pictures, templates  rules.ts world(): the rules of every vault item sent, of every brand graphic or cut-out a composition
//                               may place itself, and of the active own look's compositions
//   calendar                    calendar.ts days(): every entry of the company with its occurrences around the years asked for
//   calendarEntries             the company's marked entries that fall in (or lead into) the period: the one list of occasions a post
//                               may name in calendarEntryId
//   uses                        usage-history.ts usesFor(): the counted uses, without the post being rewritten
//   lookIsOwn                   from the brand's active look reference (an own look's compositions carry rules), never from the pack's
//                               `origin`: an own look copied from a shipped one carries `copy:shipped:<id>` too
// Every read goes through the company's scope. A vault item without a rule row is left out of what is sent (and logged as the fault it
// is); a composition without one stops the call (rules.ts MissingRuleError).
import type { VaultItem } from '@prisma/client';
import type { AiRulesInput } from '../ai.js';
import type { Deps } from '../deps.js';
import { logger } from '../log.js';
import { dbFor, type CompanyScope } from '../scope.js';
import { brandDirFor } from './brand-settings.js';
import { calendarFor, type CalendarEntryView } from './calendar.js';
import { GRAPHIC_ROLES } from './design-images.js';
import { MissingRuleError, rulesFor, vaultTarget } from './rules.js';
import { lookInForce, usesFor } from './usage-history.js';

export type AiRulesDeps = Pick<Deps, 'prisma' | 'storage' | 'now'>;

/** The AI library's `rules` input (packages/ai src/offering.ts RulesInput). */
export type AiRules = AiRulesInput;
type AiCalendarEntry = AiRulesInput['calendarEntries'][number];

const DAY_MS = 86_400_000;
const dayNumber = (s: string): number => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / DAY_MS;
const dayOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
// The longest lead an entry may have (RULE_LIMITS.leadDays is 60): how far past the period an occurrence can still lead into it.
const LEAD_REACH = 60;

/** The vault items that have a rule row; the others are logged and left out (never treated as "no limits"). */
export function withRules<T extends Pick<VaultItem, 'id'> & { rule: unknown }>(scope: CompanyScope, items: T[], where: string): T[] {
  const missing = items.filter((i) => !i.rule);
  for (const i of missing) logger.error('rules.missing', { companyId: scope.companyId, where, target: 'vault_item', targetId: i.id });
  return missing.length ? items.filter((i) => !!i.rule) : items;
}

/** The company's marked entries one of whose occurrences, with its lead days, meets the days from..to; `only`: just these ids (any
 * id that is not one of the company's entries is left out). */
export async function entriesFor(scope: CompanyScope, deps: AiRulesDeps, range: { from: string; to: string }, only?: string[]): Promise<CalendarEntryView[]> {
  const listed = await calendarFor(deps).list(scope, { from: range.from, to: dayOf(dayNumber(range.to) + LEAD_REACH) });
  const keep = only ? new Set(only) : null;
  return listed.filter((e) => (!keep || keep.has(e.id)) && e.occurrences.some((o) => dayOf(dayNumber(o.start) - e.leadDays) <= range.to && (o.end ?? o.start) >= range.from));
}

const entryForAi = (e: Pick<CalendarEntryView, 'id' | 'name' | 'kind' | 'note'>): AiCalendarEntry => ({ id: e.id, name: e.name, kind: e.kind, note: e.note });

/** The `rules` of one draft or rewrite. `vaultIds`: the vault items sent (each with a rule row: see withRules); `entries`: the calendar
 * entries offered; `years`: the years of the period (or of the rewritten post); `batchId`: a rewrite's post's batch (null for a draft,
 * whose posts are one new batch); `excludePostId`: the rewritten post, whose own uses do not count. */
export async function aiRulesFor(scope: CompanyScope, deps: AiRulesDeps, opts: {
  vaultIds: string[]; entries: Array<Pick<CalendarEntryView, 'id' | 'name' | 'kind' | 'note'>>; years: number[]; batchId?: string | null; excludePostId?: string;
}): Promise<AiRules> {
  const db = dbFor(deps, scope);
  const look = await lookInForce(scope, deps);
  // Brand graphics and cut-outs a composition places itself: judged with the post, so their rules go too, and their counted uses (a
  // look's composition placing one is part of its template and not counted; a post's own design placing one is).
  const graphics = withRules(scope, await db.vaultItem.findMany({
    where: { deletedAt: null, kind: 'photo', role: { in: [...GRAPHIC_ROLES] } }, select: { id: true, rule: { select: { id: true } } }, take: 500,
  }), 'ai-rules');
  const sent = opts.vaultIds.length ? await db.vaultItem.findMany({ where: { id: { in: [...new Set(opts.vaultIds)] }, deletedAt: null }, select: { id: true, kind: true } }) : [];
  const factIds = sent.filter((i) => vaultTarget(i.kind) === 'fact').map((i) => i.id);
  const pictureIds = sent.filter((i) => vaultTarget(i.kind) === 'picture').map((i) => i.id);
  const targets = await rulesFor(deps).world(scope, { factIds, pictureIds: [...new Set([...pictureIds, ...graphics.map((g) => g.id)])], lookRef: look.lookRef });
  const calendar = await calendarFor(deps).days(scope, undefined, opts.years);
  const brandDir = (await brandDirFor(deps, scope)).dir;
  const uses = await usesFor(scope, deps, {
    factIds: [...targets.facts.keys()], pictureIds: [...new Set([...pictureIds, ...graphics.map((g) => g.id)])].filter((id) => targets.pictures.has(id)), templateRefs: [...targets.templates.keys()],
    ...(opts.excludePostId ? { excludePostId: opts.excludePostId } : {}),
  }, { brandDir, look });
  return {
    facts: [...targets.facts.values()], pictures: [...targets.pictures.values()], templates: [...targets.templates.values()],
    calendar: [...calendar.values()], calendarEntries: opts.entries.map(entryForAi), uses, lookIsOwn: look.own, batchId: opts.batchId ?? null,
  };
}

/** A composition of the active own look with no rule row: the draft or rewrite cannot be offered safely, so it stops with a plain reason. */
export function missingRuleMessage(scope: CompanyScope, e: unknown): Error | null {
  if (!(e instanceof MissingRuleError)) return null;
  logger.error('rules.missing', { companyId: scope.companyId, where: 'ai-rules', target: e.target, targetId: e.targetId });
  return new Error('A design or item has no usage rule, so the AI cannot be offered it safely. This is a fault in the app: tell an admin');
}

export const yearsOf = (from: string, to: string): number[] => {
  const out: number[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) out.push(y);
  return out;
};
