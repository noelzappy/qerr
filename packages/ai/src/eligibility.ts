// The usage-rule checker: may this post use these facts, pictures and templates on its planned day, on its networks, for its
// occasion, given the posts that already use them? And does its wording keep each cited fact's "must include" and "must avoid"?
// Pure: every record comes in as an argument; it never reads a clock, a file or the network. Dates are calendar days written
// YYYY-MM-DD and are compared as day strings or counted with UTC-midnight arithmetic, never parsed as local times.
//
// Fail closed: a cited fact, picture or template that is not in the world (no row, or no rule row), a calendar entry the post names
// that is not in the calendar, and a picture whose placement the engine cannot name are refused, never passed.
//
// What counts as a use (rules.ts, owner's ruling 2026-12-05): a post uses every fact it cites, every vault picture it chooses
// itself, and its templates (a carousel draws each page with its own composition; one post is one use of each). A graphic placed by
// a look composition's own definition (`fromTemplate`) is held to its picture's rules except `maxUses` and `minGapDays`, and the
// caller does not list it in `Use.pictureIds`. A graphic a post's own design places (design.composition) is not the template's: it
// is a use like a picture the post chose (owner's ruling, final review), never `fromTemplate`. A post counts once whatever its networks. `world.uses` are the counted uses (approved, sent
// or in Buffer); a use whose `postId` is the checked post's own id is ignored.
//
// Kinds and words: a `when` outside RULE_WHEN refuses; an occasion kind outside CALENDAR_KINDS, on a rule or on a calendar entry,
// never matches. A picture's `topics` match a cited fact's `tags` trimmed and without regard to case ("Savings" = "savings").
// Wording phrases match as whole words: not preceded or followed by a letter or digit (Unicode code points, not UTF-16 units), in
// the image text as the page shows it (its inline marks taken out); "must include" keeps case and needs every network of the post
// to have a caption that holds it; "must avoid" ignores case.
import { shownWords } from '@qerr/engine/design/post-spec';
import { CALENDAR_KINDS, PLACEMENTS, RULE_WHEN, isDay, type Placement, type UsageRule } from './rules.ts';

export interface RuleFact { id: string; title: string; tags: string[]; rule: UsageRule; mustInclude: string[]; mustAvoid: string[] }
export interface RulePicture { id: string; title: string; tags: string[]; placements: Placement[]; topics: string[]; rule: UsageRule }
/** `ref` is the composition's row id; `variant` its index among the enabled compositions of its kind in the materialised look. */
export interface RuleTemplate { ref: string; name: string; kind: string; variant: number; rule: UsageRule }
/** A calendar entry with its occurrences worked out (a yearly entry: one per year asked for); a one-day occurrence has `end` null. */
export interface CalendarDay { id: string; name: string; kind: string; occurrences: { start: string; end: string | null }[]; leadDays: number }
export interface Use { postId: string; batchId: string; date: string; factIds: string[]; pictureIds: string[]; templateRefs: string[] }
export interface PlannedPicture { id: string; placement: Placement | null; fromTemplate?: boolean }
export interface PlannedPost {
  id: string | null; batchId: string | null; date: string; networks: string[]; calendarEntryId: string | null;
  factIds: string[]; pictures: PlannedPicture[]; templateRefs: string[];
  texts: { where: string; network: string | null; text: string }[]; // every network's caption, then the image text (network null)
}
export interface RuleWorld {
  facts: Map<string, RuleFact>; pictures: Map<string, RulePicture>; templates: Map<string, RuleTemplate>;
  calendar: Map<string, CalendarDay>; uses: Use[]; // counted uses, excluding the post being checked
}
/** The post's circumstances an item is judged in, besides its day. A null batch has no per-batch count. */
export interface RuleContext { networks: string[]; calendarEntryId: string | null; batchId: string | null }
export type RefusalTarget = 'fact' | 'picture' | 'template' | 'wording';
export type RefusalRule = 'missing' | 'when' | 'networks' | 'maxUses' | 'minGapDays' | 'maxPerBatch' | 'placement' | 'topics' | 'mustInclude' | 'mustAvoid';
/** `reason` is a plain sentence naming the item and the rule, for people and for the model. */
export interface Refusal { target: RefusalTarget; id: string | null; rule: RefusalRule; reason: string }
type ItemTarget = 'fact' | 'picture' | 'template';

const DAY_MS = 86_400_000;
const TARGET_ORDER: RefusalTarget[] = ['fact', 'picture', 'template', 'wording'];
const RULE_ORDER: RefusalRule[] = ['missing', 'when', 'networks', 'maxUses', 'minGapDays', 'maxPerBatch', 'placement', 'topics', 'mustInclude', 'mustAvoid'];
const MAX_PERIOD_DAYS = 3660;

function utcDay(d: string): number {
  if (!isDay(d)) throw new RangeError(`not a calendar day written YYYY-MM-DD: ${JSON.stringify(String(d).slice(0, 40))}`);
  return Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
}

/** Whole days from `a` to `b` (negative when `b` is earlier), by UTC-midnight arithmetic on the day's parts. */
export const dayDiff = (a: string, b: string): number => Math.round((utcDay(b) - utcDay(a)) / DAY_MS);

function addDays(d: string, n: number): string {
  return new Date(utcDay(d) + n * DAY_MS).toISOString().slice(0, 10);
}

// A name in a reason: quoted (quotes and line breaks escaped), long ones cut.
const q = (s: string) => JSON.stringify(s.length > 80 ? `${s.slice(0, 79)}…` : s);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const unique = (xs: string[]) => [...new Set(xs)];

function label(target: ItemTarget, id: string, world: RuleWorld): string {
  const title = target === 'fact' ? world.facts.get(id)?.title : target === 'picture' ? world.pictures.get(id)?.title : world.templates.get(id)?.name;
  return `${target} ${q(title ?? id)}`;
}

function ruleOf(target: ItemTarget, id: string, world: RuleWorld): UsageRule | null {
  if (target === 'fact') return world.facts.get(id)?.rule ?? null;
  if (target === 'picture') return world.pictures.get(id)?.rule ?? null;
  return world.templates.get(id)?.rule ?? null;
}

function missingReason(target: ItemTarget, id: string): string {
  return target === 'template'
    ? `template ${q(id)} is not a template of this look or has no usage rule, so it cannot be used`
    : `${target} ${q(id)} is not in the vault or has no usage rule, so it cannot be used`;
}

/** Whether an occasion rule's entries or kinds take in the calendar entry the post names, and the post's day lies in one of that
 * entry's lead windows: from `leadDays` before an occurrence's start to its end (its start for a one-day occurrence). An entry not
 * in `calendar`, or no entry, never matches; a kind matches only an entry in `calendar`. */
export function occasionMatches(rule: UsageRule, post: { date: string; calendarEntryId: string | null }, calendar: Map<string, CalendarDay>): boolean {
  const entry = post.calendarEntryId === null ? undefined : calendar.get(post.calendarEntryId);
  if (!entry || !knownKind(entry.kind)) return false;
  if (!rule.calendarEntryIds.includes(entry.id) && !rule.occasionKinds.some((k) => knownKind(k) && k === entry.kind)) return false;
  return inLeadWindow(entry, post.date);
}

const knownKind = (k: string) => (CALENDAR_KINDS as readonly string[]).includes(k);

// An occurrence's days are checked as real days: a malformed one throws, it never widens the window.
function inLeadWindow(entry: CalendarDay, date: string): boolean {
  return entry.occurrences.some((o) => {
    utcDay(o.start);
    if (o.end !== null) utcDay(o.end);
    return addDays(o.start, -entry.leadDays) <= date && date <= (o.end ?? o.start);
  });
}

function occasionNames(rule: UsageRule, world: RuleWorld): string {
  const names = rule.calendarEntryIds.map((id) => {
    const e = world.calendar.get(id);
    return e ? e.name : 'a calendar entry no longer in your calendar';
  });
  for (const k of rule.occasionKinds) names.push(!knownKind(k) ? 'a kind of occasion this app does not know' : k === 'own' ? 'any of your own occasions' : `any ${k}`);
  return names.join(', ');
}

interface DayCheck extends RuleContext { date: string; postId: string | null }
type Found = { rule: RefusalRule; reason: string };

function whenReason(name: string, rule: UsageRule, c: DayCheck, world: RuleWorld): string | null {
  if (!(RULE_WHEN as readonly string[]).includes(rule.when)) return `${name} has a "when" this app does not know (${q(String(rule.when))}), so it cannot be used`;
  if (rule.when === 'window') {
    const from = rule.windowFrom, until = rule.windowUntil;
    if ((from === null || from <= c.date) && (until === null || c.date <= until)) return null;
    const span = from !== null && until !== null ? `from ${from} to ${until}` : from !== null ? `from ${from}` : `until ${until}`;
    return `${name} may be used only ${span}, and this post is planned for ${c.date}`;
  }
  if (rule.when === 'occasions') {
    if (occasionMatches(rule, c, world.calendar)) return null;
    const only = `${name} is only for occasions you mark (${occasionNames(rule, world)})`;
    if (c.calendarEntryId === null) return `${only}, and this post names none`;
    const entry = world.calendar.get(c.calendarEntryId);
    if (!entry) return `${only}, and this post names a calendar entry that is not in your calendar`;
    if (!knownKind(entry.kind)) return `${only}, and this post's occasion ${q(entry.name)} is marked with a kind of occasion this app does not know`;
    if (!rule.calendarEntryIds.includes(entry.id) && !rule.occasionKinds.some((k) => knownKind(k) && k === entry.kind)) return `${only}, and this post is for ${q(entry.name)}`;
    const lead = entry.leadDays > 0 ? ` and the ${plural(entry.leadDays, 'day')} before it` : '';
    return `${only}, and this post's date ${c.date} is outside ${q(entry.name)}${lead}`;
  }
  return null;
}

// The rules of one item that depend on the post's day and circumstances (not on where a picture is drawn or what the post cites).
// `counted`: the item's own uses limit it (maxUses, minGapDays); `designOnly`: only when and networks (a template at render).
// A template with maxPerBatch refuses a post with no batch: there is no batch to count it in.
function dayRefusals(target: ItemTarget, id: string, c: DayCheck, world: RuleWorld, opts: { counted: boolean; designOnly: boolean }): Found[] {
  const rule = ruleOf(target, id, world);
  if (!rule) return [{ rule: 'missing', reason: missingReason(target, id) }];
  const name = label(target, id, world);
  const out: Found[] = [];
  const when = whenReason(name, rule, c, world);
  if (when) out.push({ rule: 'when', reason: when });
  const outside = rule.networks.length ? unique(c.networks).filter((n) => !rule.networks.includes(n)) : [];
  if (outside.length) {
    const also = outside.length < unique(c.networks).length ? 'also ' : '';
    out.push({ rule: 'networks', reason: `${name} may be posted only to ${rule.networks.join(', ')}, and this post ${also}goes to ${outside.join(', ')}` });
  }
  if (opts.designOnly) return out;

  const field = target === 'fact' ? 'factIds' : target === 'picture' ? 'pictureIds' : 'templateRefs';
  const uses = world.uses.filter((u) => u.postId !== c.postId && u[field].includes(id));
  if (opts.counted) {
    const posts = new Map<string, string>(); // post -> its earliest day
    for (const u of uses) if (!posts.has(u.postId) || u.date < (posts.get(u.postId) as string)) posts.set(u.postId, u.date);
    if (rule.maxUses !== null && posts.size >= rule.maxUses) {
      const dates = [...posts.values()].sort();
      const shown = dates.slice(0, 5).join(', ') + (dates.length > 5 ? ', …' : '');
      out.push({ rule: 'maxUses', reason: `${name} may be used at most ${plural(rule.maxUses, 'time')} and is already used ${plural(posts.size, 'time')} (posts on ${shown})` });
    }
    if (rule.minGapDays > 0) {
      const near = unique(uses.map((u) => u.date))
        .map((date) => ({ date, diff: dayDiff(c.date, date) }))
        .filter((u) => Math.abs(u.diff) < rule.minGapDays)
        .sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff) || (a.date < b.date ? -1 : 1));
      if (near.length) {
        const say = (u: { date: string; diff: number }) => `${u.date} (${u.diff === 0 ? 'the same day as this post' : `${plural(Math.abs(u.diff), 'day')} ${u.diff < 0 ? 'before' : 'after'} this post`})`;
        out.push({ rule: 'minGapDays', reason: `${name} needs ${plural(rule.minGapDays, 'day')} between uses, and it is used on ${near.slice(0, 3).map(say).join(' and ')}` });
      }
    }
  }
  if (target === 'template' && rule.maxPerBatch !== null && c.batchId === null) {
    out.push({ rule: 'maxPerBatch', reason: `${name} may be used at most ${plural(rule.maxPerBatch, 'time')} in one batch, and this post belongs to no batch, so it cannot be counted` });
  }
  if (target === 'template' && rule.maxPerBatch !== null && c.batchId !== null) {
    const inBatch = new Set(uses.filter((u) => u.batchId === c.batchId).map((u) => u.postId)).size;
    if (inBatch >= rule.maxPerBatch) {
      out.push({ rule: 'maxPerBatch', reason: `${name} may be used at most ${plural(rule.maxPerBatch, 'time')} in one batch, and this batch already uses it ${plural(inBatch, 'time')}` });
    }
  }
  return out;
}

const PLACE_WORDS: Record<Placement, string> = { main: 'the post\'s main picture', background: 'a background', element: 'an element of the design' };
const asWords = (ps: Placement[]) => ps.map((p) => PLACE_WORDS[p]).join(' or ');

function pictureDesignRefusals(p: RulePicture, uses: PlannedPicture[], factIds: string[], world: RuleWorld): Found[] {
  const name = `picture ${q(p.title)}`;
  const out: Found[] = [];
  for (const u of uses) {
    if (u.placement === null) {
      out.push({ rule: 'placement', reason: `${name} is drawn where the design cannot say (main picture, background or element), so it cannot be checked` });
    } else if (!p.placements.includes(u.placement)) {
      const allowed = p.placements.length ? `may only be used as ${asWords(p.placements)}` : 'may not be placed anywhere';
      out.push({ rule: 'placement', reason: `${name} ${allowed}, not as ${PLACE_WORDS[u.placement] ?? 'an unknown placement'}` });
    }
  }
  if (p.topics.length) {
    const cited = factIds.some((id) => { const f = world.facts.get(id); return !!f && carriesTopic(f, p.topics); });
    if (!cited) out.push({ rule: 'topics', reason: `${name} is only for posts citing a fact about ${p.topics.join(' or ')}, and this post cites none` });
  }
  return out;
}

/** Whether a fact's tags hold one of a picture's topics (trimmed, case ignored): a post with that picture must cite such a fact. */
export function carriesTopic(fact: { tags: string[] }, topics: string[]): boolean {
  const wanted = new Set(topics.map((t) => t.trim().toLowerCase()));
  return fact.tags.some((t) => wanted.has(t.trim().toLowerCase()));
}

function compareRefusals(a: Refusal, b: Refusal): number {
  return TARGET_ORDER.indexOf(a.target) - TARGET_ORDER.indexOf(b.target)
    || (a.id === b.id ? 0 : a.id === null ? -1 : b.id === null ? 1 : a.id < b.id ? -1 : 1)
    || RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule)
    || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0);
}

function sorted(rs: Refusal[]): Refusal[] {
  const seen = new Set<string>();
  return rs.filter((r) => {
    const k = `${r.target}\u0000${r.id}\u0000${r.rule}\u0000${r.reason}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort(compareRefusals);
}

/** Every rule the post breaks, sorted by target, id and rule. With `only: 'design'` (the render), only what the design decides:
 * a picture's placement and topics, a template's when and networks, and a picture or template that is not in the world. */
export function checkPostRules(post: PlannedPost, world: RuleWorld, opts: { only?: 'design' } = {}): Refusal[] {
  const design = opts.only === 'design';
  const c: DayCheck = { date: post.date, networks: post.networks, calendarEntryId: post.calendarEntryId, batchId: post.batchId, postId: post.id };
  utcDay(post.date);
  const out: Refusal[] = [];
  const factIds = unique(post.factIds);

  if (!design) {
    for (const id of factIds) for (const f of dayRefusals('fact', id, c, world, { counted: true, designOnly: false })) out.push({ target: 'fact', id, ...f });
  }

  const byPicture = new Map<string, PlannedPicture[]>();
  for (const p of post.pictures) byPicture.set(p.id, [...(byPicture.get(p.id) ?? []), p]);
  for (const [id, uses] of byPicture) {
    const p = world.pictures.get(id);
    if (!p) { out.push({ target: 'picture', id, rule: 'missing', reason: missingReason('picture', id) }); continue; }
    if (!design) {
      const counted = uses.some((u) => !u.fromTemplate);
      for (const f of dayRefusals('picture', id, c, world, { counted, designOnly: false })) out.push({ target: 'picture', id, ...f });
    }
    for (const f of pictureDesignRefusals(p, uses, factIds, world)) out.push({ target: 'picture', id, ...f });
  }

  for (const ref of unique(post.templateRefs)) {
    for (const f of dayRefusals('template', ref, c, world, { counted: true, designOnly: design })) out.push({ target: 'template', id: ref, ...f });
  }

  if (!design) {
    const facts = factIds.map((id) => world.facts.get(id)).filter((f): f is RuleFact => !!f);
    out.push(...wordingProblems(post.texts, facts));
    // Every network the post goes to needs its caption to hold each "must include" phrase: a network without a caption fails.
    const missing = unique(post.networks).filter((n) => !post.texts.some((t) => t.network === n));
    for (const f of facts) for (const phrase of f.mustInclude) for (const n of missing) {
      out.push({ target: 'wording', id: f.id, rule: 'mustInclude', reason: `fact ${q(f.title)} must be written word for word as ${q(phrase)}, and the ${n} caption is missing` });
    }
  }
  return sorted(out);
}

/** How an item is judged by itemOpenOn and openDays. `counted: false` leaves out maxUses and minGapDays, as the check does for a
 * graphic a look's own composition places (`fromTemplate`); `placement`: the picture is drawn there (a graphic a composition places:
 * 'element'), so it is open only where its placements allow that one, judged by the checker's own placement rule. */
export interface OpenOptions { counted?: boolean; placement?: Placement }

/** Why one item may not be used on a day in a context, or null when it may: its presence, when, networks, maxUses, minGapDays and
 * (a template) maxPerBatch, which refuses a context with no batch as checkPostRules refuses a post with none. Where a picture is drawn
 * and which facts a post cites are the post's questions, not the day's, except that a picture no placement lets a post draw is never
 * open (judged by the checker's own placement rule), nor, with `opts.placement`, one that may not be drawn there. Agrees with
 * checkPostRules on a one-item post (test-rules-agreement.ts). */
export function itemOpenOn(target: ItemTarget, id: string, day: { date: string } & RuleContext, world: RuleWorld, opts: OpenOptions = {}): string | null {
  const c: DayCheck = { date: day.date, networks: day.networks, calendarEntryId: day.calendarEntryId, batchId: day.batchId, postId: null };
  utcDay(day.date);
  const found = dayRefusals(target, id, c, world, { counted: opts.counted ?? true, designOnly: false });
  const pic = target === 'picture' ? world.pictures.get(id) : undefined;
  const placedAt = (placement: Placement) => pictureDesignRefusals(pic as RulePicture, [{ id, placement }], [], world).find((f) => f.rule === 'placement');
  if (pic && opts.placement !== undefined) {
    const refused = placedAt(opts.placement);
    if (refused) found.push(refused);
  } else if (pic && PLACEMENTS.every((placement) => placedAt(placement))) {
    found.push({ rule: 'placement', reason: `picture ${q(pic.title)} may not be placed anywhere, so no post can use it` });
  }
  const sortedFound = found
    .map((f) => ({ target, id, ...f }))
    .sort(compareRefusals);
  return sortedFound.length ? sortedFound[0].reason : null;
}

/** The days of a period on which `itemOpenOn` passes, as ranges; and, for an occasion rule judged with no calendar entry named, the
 * entries (ids, sorted) it could serve on some day of the period. Derived day by day from itemOpenOn, never re-implemented. */
export function openDays(target: ItemTarget, id: string, period: { from: string; to: string }, context: RuleContext, world: RuleWorld, opts: OpenOptions = {}): { ranges: { from: string; to: string }[]; occasionsOnly: string[] } {
  const length = dayDiff(period.from, period.to) + 1;
  if (length > MAX_PERIOD_DAYS) throw new RangeError(`a period is at most ${MAX_PERIOD_DAYS} days`);
  const days = Array.from({ length: Math.max(0, length) }, (_, i) => addDays(period.from, i));
  const ranges: { from: string; to: string }[] = [];
  for (const date of days) {
    if (itemOpenOn(target, id, { date, ...context }, world, opts) !== null) continue;
    const last = ranges[ranges.length - 1];
    if (last && addDays(last.to, 1) === date) last.to = date;
    else ranges.push({ from: date, to: date });
  }
  const occasionsOnly: string[] = [];
  const rule = ruleOf(target, id, world);
  if (rule && rule.when === 'occasions' && context.calendarEntryId === null) {
    for (const entryId of [...world.calendar.keys()].sort()) {
      const c = { ...context, calendarEntryId: entryId };
      if (days.some((date) => itemOpenOn(target, id, { date, ...c }, world, opts) === null)) occasionsOnly.push(entryId);
    }
  }
  return { ranges, occasionsOnly };
}

// Text compared word for word: one apostrophe and one double quote, one space for any run of white space, composed characters.
function normalise(s: string): string {
  return s.normalize('NFC').replace(/[‘’ʼ′`´]/g, '\'').replace(/[“”„″]/g, '"').replace(/\s+/g, ' ');
}
// Characters a person typed are matched literally: every pattern character is escaped (the u flag allows these escapes only).
const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

// Whether `phrase` stands in `text` as whole words: not preceded or followed by a letter or digit. The pattern is the escaped phrase
// between two one-character lookarounds, so matching is linear in the text (no quantifier comes from the phrase).
function hasPhrase(text: string, phrase: string, ignoreCase: boolean): boolean {
  let t = normalise(text), p = normalise(phrase).trim();
  if (ignoreCase) { t = t.toLocaleLowerCase('und'); p = p.toLocaleLowerCase('und'); }
  if (!p) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(p)}(?![\\p{L}\\p{N}])`, ignoreCase ? 'ui' : 'u').test(t);
}

/** Each cited fact's wording rules: every "must include" phrase word for word (case kept; straight and curly apostrophes alike) in
 * every caption (texts with a network), and no "must avoid" phrase, in any case, as whole words in any text (captions and image).
 * An image text (network null) is matched on the words the page shows (the engine's `shownWords`: its inline marks taken out), so
 * `*Guaranteed* returns`, `Risk [[free]]` and a typed `\n` between two words are the phrase they read as. */
export function wordingProblems(given: PlannedPost['texts'], facts: RuleFact[]): Refusal[] {
  const out: Refusal[] = [];
  const texts = given.map((t) => (t.network === null ? { ...t, text: shownWords(t.text) } : t));
  const captions = texts.filter((t) => t.network !== null);
  for (const f of facts) {
    const name = `fact ${q(f.title)}`;
    for (const phrase of f.mustInclude) {
      if (!captions.length) out.push({ target: 'wording', id: f.id, rule: 'mustInclude', reason: `${name} must be written word for word as ${q(phrase)}, and this post has no caption` });
      for (const t of captions) {
        if (!hasPhrase(t.text, phrase, false)) out.push({ target: 'wording', id: f.id, rule: 'mustInclude', reason: `${name} must be written word for word as ${q(phrase)}, and ${t.where} does not have it` });
      }
    }
    for (const phrase of f.mustAvoid) {
      for (const t of texts) {
        if (hasPhrase(t.text, phrase, true)) out.push({ target: 'wording', id: f.id, rule: 'mustAvoid', reason: `${name} must not be written with ${q(phrase)}, and ${t.where} has it` });
      }
    }
  }
  return sorted(out);
}
