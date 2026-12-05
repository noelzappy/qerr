// The offer and the post check agree on usage rules (preflight ruling 2→7). For 200 seeded worlds (facts, pictures, templates with
// random rules, a calendar, counted uses) and every day of a 60-day period, every item and every context (the post's networks, its
// calendar entry and its batch): `openDays` holds the day ⇔ `itemOpenOn` is null ⇔ a one-item PlannedPost on that day, in that
// context, passes `checkPostRules` (wording off). A picture is placed where it allows (its first placement, 'main' when it has none);
// a picture with topics is posted with a cited fact that carries one of them and whose own rule is open. Each world is judged in three
// contexts. Then the same for what the AI is actually offered (offering.ts): `offerDays` for facts and pictures (a picture with topics
// passes only with one of the offered facts, under its own random rule, carrying a topic), `briefForPeriod` for an own look's designs (and a shipped
// look, whose designs carry no rules), in a draft (one new batch) and a rewrite (its own uses left out, offer and check alike). The own
// look's statement design places a vault graphic under its own random rule: the offer narrows that design by the graphic's day rules
// (not counted, drawn as an element), as the check judges a graphic the look's composition places.
// The generator is a seeded pseudo-random one written here (fixed seeds, no dependency). On a failure the test prints the seed and the
// smallest world it could shrink the disagreement to.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '@qerr/engine/core';
import { lookOfBrand, usedComposition } from '@qerr/engine/design/directions/index';
import {
  checkPostRules, itemOpenOn, openDays,
  type CalendarDay, type PlannedPost, type RuleContext, type RuleFact, type RulePicture, type RuleTemplate, type RuleWorld, type Use,
} from './src/eligibility.ts';
import { DRAFT_BATCH_ID, briefForPeriod, offerDays, plannedPost, rulesContext, usableOn, type RulesContext, type UsableRange } from './src/offering.ts';
import { CALENDAR_KINDS, PLACEMENTS, defaultRule, type Placement, type UsageRule } from './src/rules.ts';

type Target = 'fact' | 'picture' | 'template';
interface Raw { facts: RuleFact[]; pictures: RulePicture[]; templates: RuleTemplate[]; calendar: CalendarDay[]; uses: Use[] }

const WORLDS = 200;
const PERIOD = { from: '2027-03-01', to: '2027-04-29' }; // 60 days
const NETS = ['instagram', 'linkedin', 'facebook', 'x'];
const TOPICS = ['savings', 'Agents', ' growth ', 'team'];
const BATCHES = ['b1', 'b2', DRAFT_BATCH_ID];
// Calendar entry ids are uuids (validateUsageRule refuses others); the last is never in a world's calendar.
const ENTRY_IDS = ['0b3f0f5e-8a43-4c34-9a44-5c3f1d2b7e10', '1c4e1f6a-9b54-4d45-8b55-6d4e2e3c8f21', '2d5f2a7b-0c65-4e56-9c66-7e5f3f4d9a32', '3e6a3b8c-1d76-4f67-8d77-8f6a4a5e0b43'];
const NOT_IN_CALENDAR = '9f9f9f9f-9f9f-4f9f-8f9f-9f9f9f9f9f9f';
const MISSING: Record<Target, string> = { fact: 'fact-missing', picture: 'picture-missing', template: 'template-missing' };
const CARRIER = 'carrier-fact';
// A vault graphic (its id a uuid, as a look's graphic element names one) that the own look's statement design places.
const GRAPHIC = '5e2f6a1c-3b4d-4e8f-9a0b-1c2d3e4f5a6b';

// mulberry32: a small, well-mixed 32-bit generator.
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const chance = (p: number) => next() < p;
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  const some = <T>(xs: readonly T[], p = 0.5): T[] => xs.filter(() => chance(p));
  return { int, chance, pick, some };
}
type Rng = ReturnType<typeof rng>;
const nonEmpty = <T>(r: Rng, xs: readonly T[]): T[] => { const got = r.some(xs, 0.5); return got.length ? got : [r.pick(xs)]; };

const DAY_MS = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const DAYS = Array.from({ length: 60 }, (_, i) => addDays(PERIOD.from, i));
const at = (r: Rng, lo: number, hi: number) => addDays(PERIOD.from, r.int(lo, hi));

function genRule(r: Rng, target: Target, calendarIds: string[]): UsageRule {
  const rule: UsageRule = { ...defaultRule(target), minGapDays: r.chance(0.4) ? 0 : r.int(1, 15) };
  const when = r.int(0, 3);
  if (when === 2) {
    const a = at(r, -10, 70), b = at(r, -10, 70);
    const [from, until] = a <= b ? [a, b] : [b, a];
    const which = r.int(0, 2);
    rule.when = 'window'; rule.windowFrom = which === 1 ? null : from; rule.windowUntil = which === 2 ? null : until;
  } else if (when === 3) {
    rule.when = 'occasions';
    rule.calendarEntryIds = r.some([...calendarIds, NOT_IN_CALENDAR], 0.4);
    rule.occasionKinds = r.some(CALENDAR_KINDS, 0.25);
    if (!rule.calendarEntryIds.length && !rule.occasionKinds.length) rule.occasionKinds = [r.pick(CALENDAR_KINDS)];
  }
  rule.maxUses = r.chance(0.6) ? null : r.int(1, 3);
  if (target === 'template' && r.chance(0.4)) rule.maxPerBatch = r.int(1, 2);
  if (r.chance(0.4)) rule.networks = nonEmpty(r, NETS);
  return rule;
}

function genWorld(seed: number): { raw: Raw; ctx: RuleContext } {
  const r = rng(seed);
  const calendar: CalendarDay[] = ENTRY_IDS.slice(0, r.int(0, 3)).map((id, i) => ({
    id, name: `Entry ${i + 1}`, kind: r.chance(0.1) ? 'not-a-kind' : r.pick(CALENDAR_KINDS), leadDays: r.int(0, 10),
    occurrences: Array.from({ length: r.int(1, 2) }, () => { const start = at(r, -10, 70); return { start, end: r.chance(0.5) ? null : addDays(start, r.int(0, 3)) }; }),
  }));
  const ids = calendar.map((c) => c.id);
  const facts: RuleFact[] = Array.from({ length: r.int(1, 4) }, (_, i) => ({
    id: `f${i + 1}`, title: `Fact ${i + 1}`, tags: r.some(TOPICS, 0.3), rule: genRule(r, 'fact', ids),
    mustInclude: r.chance(0.3) ? ['Acme Savings'] : [], mustAvoid: r.chance(0.3) ? ['guaranteed'] : [],
  }));
  const pictures: RulePicture[] = Array.from({ length: r.int(1, 3) }, (_, i) => ({
    id: `p${i + 1}`, title: `Picture ${i + 1}`, tags: [], placements: (r.chance(0.05) ? [] : nonEmpty(r, PLACEMENTS)) as Placement[],
    topics: r.chance(0.3) ? [r.pick(TOPICS).toUpperCase()] : [], rule: genRule(r, 'picture', ids),
  }));
  // the graphic the own look places, from a generator of its own so the other records stay as they were: any rule, any placements
  // (it is drawn as an element), no topics (those are the post's question)
  const g = rng(seed * 31 + 7);
  if (g.chance(0.85)) pictures.push({ id: GRAPHIC, title: 'Sticker', tags: [], placements: (g.chance(0.15) ? [] : nonEmpty(g, PLACEMENTS)) as Placement[], topics: [], rule: genRule(g, 'picture', ids) });
  const variants = [['statement', 0], ['statement', 1], ['figure', 0], ['figure', 2]] as const;
  const templates: RuleTemplate[] = r.some(variants, 0.6).map(([kind, variant]) => ({ ref: `t-${kind}-${variant}`, name: `${kind} ${variant}`, kind, variant, rule: genRule(r, 'template', ids) }));
  const items = { factIds: facts.map((f) => f.id), pictureIds: pictures.map((p) => p.id), templateRefs: templates.map((t) => t.ref) };
  const uses: Use[] = Array.from({ length: r.int(0, 6) }, () => ({
    postId: `old-${r.int(0, 3)}`, batchId: r.pick(BATCHES), date: at(r, -20, 80),
    factIds: r.some(items.factIds, 0.4), pictureIds: r.some(items.pictureIds, 0.4), templateRefs: r.some(items.templateRefs, 0.4),
  }));
  const ctx: RuleContext = {
    networks: r.chance(0.1) ? [] : NETS.filter(() => r.chance(0.5)),
    calendarEntryId: r.chance(0.5) ? null : r.chance(0.8) && ids.length ? r.pick(ids) : NOT_IN_CALENDAR,
    batchId: r.chance(0.3) ? null : r.pick(BATCHES),
  };
  return { raw: { facts, pictures, templates, calendar, uses }, ctx };
}

// Each world is judged in three contexts: the generated one, the same with no batch, and the same going to no network.
const contextsOf = (ctx: RuleContext): RuleContext[] => [ctx, { ...ctx, batchId: null }, { ...ctx, networks: [] }];

const toWorld = (raw: Raw): RuleWorld => ({
  facts: new Map(raw.facts.map((f) => [f.id, f])), pictures: new Map(raw.pictures.map((p) => [p.id, p])),
  templates: new Map(raw.templates.map((t) => [t.ref, t])), calendar: new Map(raw.calendar.map((c) => [c.id, c])), uses: raw.uses,
});

// A fact whose own rule is always open and that carries every topic of the world's pictures: cited by a one-item post for a picture
// with topics (preflight ruling 2→7), so the picture's topics are met without adding a refusal of its own.
const withCarrier = (raw: Raw): Raw => ({
  ...raw,
  facts: [...raw.facts, { id: CARRIER, title: 'Carrier', tags: raw.pictures.flatMap((p) => p.topics), rule: { ...defaultRule('fact'), minGapDays: 0 }, mustInclude: [], mustAvoid: [] }],
});

// The one-item post for an item: a picture where it allows, with the carrier fact when it has topics; no texts (wording is off).
function onePost(target: Target, id: string, world: RuleWorld, p: { postId: string | null; date: string } & RuleContext): PlannedPost {
  const pic = target === 'picture' ? world.pictures.get(id) : undefined;
  return {
    id: p.postId, batchId: p.batchId, date: p.date, networks: p.networks, calendarEntryId: p.calendarEntryId, texts: [],
    factIds: target === 'fact' ? [id] : pic?.topics.length ? [CARRIER] : [],
    pictures: target === 'picture' ? [{ id, placement: pic?.placements[0] ?? 'main' }] : [],
    templateRefs: target === 'template' ? [id] : [],
  };
}
const passes = (post: PlannedPost, world: RuleWorld) => checkPostRules(post, world).filter((x) => x.target !== 'wording');
const inRange = (r: { from: string; to: string }, d: string) => r.from <= d && d <= r.to;
const targetsOf = (raw: Raw): [Target, string][] => [
  ...raw.facts.filter((f) => f.id !== CARRIER).map((f): [Target, string] => ['fact', f.id]), ['fact', MISSING.fact],
  ...raw.pictures.map((p): [Target, string] => ['picture', p.id]), ['picture', MISSING.picture],
  ...raw.templates.map((t): [Target, string] => ['template', t.ref]), ['template', MISSING.template],
];

// Greedy shrinking: drop whole records, then ids from uses, while the disagreement still shows.
function shrink(raw: Raw, still: (raw: Raw) => boolean): Raw {
  let cur = raw;
  for (let changed = true; changed;) {
    changed = false;
    for (const k of ['uses', 'facts', 'pictures', 'templates', 'calendar'] as const) {
      for (let i = (cur[k] as unknown[]).length - 1; i >= 0; i--) {
        const next = { ...cur, [k]: (cur[k] as unknown[]).filter((_, j) => j !== i) } as Raw;
        if (still(next)) { cur = next; changed = true; }
      }
    }
    for (let i = 0; i < cur.uses.length; i++) for (const f of ['factIds', 'pictureIds', 'templateRefs'] as const) {
      for (const id of cur.uses[i][f]) {
        const uses = cur.uses.map((u, j) => (j === i ? { ...u, [f]: u[f].filter((x) => x !== id) } : u));
        if (still({ ...cur, uses })) { cur = { ...cur, uses }; changed = true; }
      }
    }
  }
  return cur;
}
function report(seed: number, what: string, raw: Raw, still: (raw: Raw) => boolean, extra: Record<string, unknown>): never {
  let small = raw, label = 'minimal world';
  try { small = shrink(raw, still); } catch { label = 'world (not shrunk: shrinking threw)'; }
  assert.fail(`${what}\nseed: ${seed}\n${JSON.stringify(extra, null, 1)}\n${label}: ${JSON.stringify(small, null, 1)}`);
}

// Part 1: the checker's own three answers.
// For a day and an item, the three answers: openDays holds the day, itemOpenOn is null, the one-item post passes.
function threeAnswers(raw: Raw, ctx: RuleContext, target: Target, id: string, date: string) {
  const world = toWorld(withCarrier(raw));
  const offered = openDays(target, id, PERIOD, ctx, world).ranges.some((r) => inRange(r, date));
  const open = itemOpenOn(target, id, { date, ...ctx }, world) === null;
  const refusals = passes(onePost(target, id, world, { postId: null, date, ...ctx }), world);
  return { offered, open, passed: refusals.length === 0, refusals: refusals.map((x) => x.reason) };
}
// With no entry named, the entries an occasion item lists (openDays) and those a post naming them passes on some day of the period.
function occasionAnswers(raw: Raw, ctx: RuleContext, target: Target, id: string) {
  const world = toWorld(withCarrier(raw));
  const listed = openDays(target, id, PERIOD, ctx, world).occasionsOnly;
  const served = raw.calendar.map((c) => c.id).filter((e) => (world.facts.get(id) ?? world.pictures.get(id) ?? world.templates.get(id))?.rule.when === 'occasions'
    && DAYS.some((date) => passes(onePost(target, id, world, { postId: null, date, ...ctx, calendarEntryId: e }), world).length === 0)).sort();
  return { listed, served, differ: JSON.stringify(listed) !== JSON.stringify(served) };
}

test(`openDays, itemOpenOn and checkPostRules agree on every day, item and context of ${WORLDS} seeded worlds`, () => {
  let checked = 0, passedSome = 0, refusedSome = 0;
  for (let seed = 1; seed <= WORLDS; seed++) {
    const { raw, ctx: generated } = genWorld(seed);
    const world = toWorld(withCarrier(raw));
    for (const ctx of contextsOf(generated)) for (const [target, id] of targetsOf(raw)) {
      const od = openDays(target, id, PERIOD, ctx, world);
      for (const date of DAYS) {
        const offered = od.ranges.some((r) => inRange(r, date));
        const open = itemOpenOn(target, id, { date, ...ctx }, world) === null;
        const refusals = passes(onePost(target, id, world, { postId: null, date, ...ctx }), world);
        const passed = refusals.length === 0;
        checked++; if (passed) passedSome++; else refusedSome++;
        if (offered !== open || open !== passed) {
          const still = (w: Raw) => { const a = threeAnswers(w, ctx, target, id, date); return a.offered !== a.open || a.open !== a.passed; };
          report(seed, `${target} ${id} on ${date}: openDays ${offered}, itemOpenOn ${open}, checkPostRules ${passed}`, raw, still, { context: ctx, refusals: refusals.map((x) => x.reason) });
        }
      }
      // With no entry named, an occasion item lists exactly the entries a post naming them could use it for on some day.
      if (ctx.calendarEntryId === null) {
        const a = occasionAnswers(raw, ctx, target, id);
        if (a.differ) report(seed, `${target} ${id}: occasionsOnly ${JSON.stringify(a.listed)}, posts pass for ${JSON.stringify(a.served)}`, raw, (w) => occasionAnswers(w, ctx, target, id).differ, { context: ctx });
      }
    }
  }
  // The worlds are not degenerate: both answers occur often.
  assert.ok(checked > 150_000 && passedSome > checked / 10 && refusedSome > checked / 10, JSON.stringify({ checked, passedSome, refusedSome }));
});

// Part 2: what the AI is offered (offering.ts) against the post check on the same RulesContext.
const BRAND = JSON.parse(fs.readFileSync(path.join(ROOT, 'brands/demo/brand.json'), 'utf8'));
const ENTRIES = (raw: Raw) => raw.calendar.map((c) => ({ id: c.id, name: c.name, kind: c.kind, note: '' }));
// Offered on a day for a post naming `entry` (or none): a plain range holds it, or a range only for that entry.
const offeredOn = (list: UsableRange[], date: string, entry: string | null) => list.some((r) => inRange(r, date) && (!r.onlyFor || r.onlyFor.calendarEntryId === entry));
// A brief as the look gives it, cut to what briefForPeriod reads: each kind's variants by number (statement 3 has no rule row).
const BRIEF = { direction: 'clean', template: 'post', kinds: { statement: { variants: [0, 1, 3].map((variant) => ({ variant, name: `statement ${variant}` })) }, figure: { variants: [0, 2].map((variant) => ({ variant, name: `figure ${variant}` })) } } };
const STATEMENT = { template: 'post', kind: 'statement', variant: 0, headline: 'Agents record *each deposit*', sub: 'On their phone, every day of the week.' };

// `offeredFacts`: the facts the offer itself offers (in a draft the usable ones, in a rewrite those shown), which a picture's topics need.
interface Mode { kind: 'draft' | 'rewrite'; lookIsOwn: boolean; batchId: string | null; postId: string; offeredFacts: string[] }
function modeOf(seed: number): Mode {
  const r = rng(seed * 7919);
  const offeredFacts = ['f1', 'f2', 'f3', 'f4'].filter(() => r.chance(0.8));
  return r.chance(0.5)
    ? { kind: 'draft', lookIsOwn: r.chance(0.7), batchId: DRAFT_BATCH_ID, postId: '01-new', offeredFacts }
    : { kind: 'rewrite', lookIsOwn: r.chance(0.7), batchId: r.chance(0.3) ? null : r.pick(BATCHES), postId: `old-${r.int(0, 3)}`, offeredFacts };
}
// The brand's look with GRAPHIC placed in the design the statement post is drawn with (an own look only: a shipped one names no vault item).
const GRAPHIC_LOOK = (() => {
  const look = structuredClone(lookOfBrand(BRAND));
  const used = usedComposition(look, STATEMENT) as { kind: string; variant: number };
  look.compositions.filter((c: any) => c.kind === used.kind)[used.variant].elements.push({ type: 'graphic', ref: GRAPHIC, at: 'bottom-right', size: 's', z: 2 });
  return look;
})();
const contextOf = (raw: Raw, m: Mode, exclude: boolean): RulesContext => {
  const rc = rulesContext(
    { ...raw, calendarEntries: ENTRIES(raw), lookIsOwn: m.lookIsOwn, ...(m.kind === 'rewrite' ? { batchId: m.batchId } : {}) },
    { brand: BRAND, batchId: m.kind === 'draft' ? DRAFT_BATCH_ID : 'given', excludePostId: exclude && m.kind === 'rewrite' ? m.postId : null },
  );
  return m.lookIsOwn ? { ...rc, look: GRAPHIC_LOOK, ownLook: GRAPHIC_LOOK } : rc;
};

// Every disagreement between the offer and the check for one world, in one mode; the first is enough to fail. No always-open carrier
// here: a picture with topics passes only with one of the offered facts, under that fact's own random rule, carrying a topic.
const narrowed = { pictures: 0, offeredWithTopics: 0, byGraphic: 0, withGraphic: 0 };
function offerDisagreement(raw: Raw, m: Mode, networks: string[]): Record<string, unknown> | null {
  const rc = contextOf(raw, m, true);
  const whole = m.kind === 'rewrite' ? contextOf(raw, m, false) : rc; // the world with the post's own uses still in it
  const entries: (string | null)[] = [null, ...raw.calendar.map((c) => c.id), NOT_IN_CALENDAR];
  const periodOf = (date: string) => (m.kind === 'draft' ? PERIOD : { from: date, to: date });
  const check = (post: PlannedPost) => {
    const own = passes(post, rc.world).length === 0;
    // a rewrite: the checker leaves the post's own uses out by itself too, so the world that still holds them judges it the same
    if (m.kind === 'rewrite' && own !== (passes(post, whole.world).length === 0)) return null;
    return own;
  };
  const items: [Target, string][] = targetsOf(raw).filter(([t]) => t !== 'template');
  for (const [target, id] of items) {
    const offerOf = (p: { from: string; to: string }) => offerDays(target as 'fact' | 'picture', id, p, networks, rc, m.offeredFacts);
    const draftList = m.kind === 'draft' ? offerOf(PERIOD) : null;
    const topics = target === 'picture' ? rc.world.pictures.get(id)?.topics ?? [] : [];
    for (const date of DAYS) {
      const list = draftList ?? offerOf(periodOf(date));
      const ownDays = topics.length ? usableOn('picture', id, periodOf(date), networks, rc) : list;
      for (const entry of entries) {
        const offered = offeredOn(list, date, entry);
        const base = onePost(target, id, rc.world, { postId: m.postId, date, networks, calendarEntryId: entry, batchId: rc.batchId });
        // a picture with topics: some offered fact, cited with it, makes the post pass
        const answers = topics.length ? m.offeredFacts.map((f) => check({ ...base, factIds: [f] })) : [check(base)];
        if (answers.includes(null)) return { target, id, date, entry, offered, passed: null, mode: m, networks };
        const passed = answers.includes(true);
        if (offered !== passed) return { target, id, date, entry, offered, passed, mode: m, networks };
        if (topics.length && offered) narrowed.offeredWithTopics++;
        if (topics.length && !offered && offeredOn(ownDays, date, entry)) narrowed.pictures++;
      }
    }
  }
  const briefs = new Map<string, ReturnType<typeof briefForPeriod>>();
  const briefOn = (date: string) => { const p = periodOf(date); const k = `${p.from}/${p.to}`; if (!briefs.has(k)) briefs.set(k, briefForPeriod(BRIEF, p, networks, rc)); return briefs.get(k)!.brief; };
  // the post the check builds from a drawn design (the same on every day but its date)
  const drawn = plannedPost({ id: m.postId, date: PERIOD.from, calendarEntryId: null, factIds: [], design: STATEMENT, captions: [], imageTexts: [], idOfRef: () => null }, networks, rc);
  const used = rc.ownLook ? usedComposition(rc.ownLook, STATEMENT) as { kind: string; variant: number } : null;
  for (const date of DAYS) {
    const brief = briefOn(date);
    const post = { ...drawn, date };
    if (!m.lookIsOwn) {
      // a shipped look: its designs carry no rule rows, so every one is offered and the post drawn with one is not judged on it
      if (brief !== BRIEF) return { date, mode: m, problem: 'a shipped look\'s brief was changed' };
      if (post.templateRefs.length || checkPostRules(post, rc.world).some((x) => x.target === 'template')) return { date, mode: m, problem: 'a shipped look\'s design was judged', post };
      continue;
    }
    for (const [kind, k] of Object.entries(BRIEF.kinds)) for (const { variant } of k.variants) {
      const v = (brief.kinds[kind]?.variants ?? []).find((x: any) => x.variant === variant);
      // the graphics the design places, as the check's own post builder (plannedPost, through the engine's pictureUses) reads them
      const placed = used && kind === used.kind && variant === used.variant ? drawn.pictures.filter((x) => x.fromTemplate) : [];
      for (const entry of entries) {
        const offered = !!v && (!v.usableOn || offeredOn(v.usableOn, date, entry));
        const alone = onePost('template', rc.templateRef(kind, variant), rc.world, { postId: m.postId, date, networks, calendarEntryId: entry, batchId: rc.batchId });
        const passed = check({ ...alone, pictures: placed });
        if (passed === null || offered !== passed) return { target: 'template', kind, variant, date, entry, offered, passed, placed, mode: m, networks };
        if (placed.length) { narrowed.withGraphic++; if (!passed && check(alone)) narrowed.byGraphic++; }
      }
    }
    // the post the check builds from a drawn design names the composition it is drawn with, and is judged as the offer judged it
    if (!used) return { date, mode: m, problem: 'an own look draws no composition for the statement' };
    const v = (brief.kinds[used.kind]?.variants ?? []).find((x: any) => x.variant === used.variant);
    const offered = !!v && (!v.usableOn || offeredOn(v.usableOn, date, null));
    const passed = check(post);
    if (JSON.stringify(post.templateRefs) !== JSON.stringify([rc.templateRef(used.kind, used.variant)]) || passed === null || offered !== passed) {
      return { target: 'template', drawn: used, date, offered, passed, mode: m, networks, templateRefs: post.templateRefs };
    }
  }
  return null;
}

test(`the AI's offer (offerDays, briefForPeriod) and the post check agree in drafts and rewrites, own and shipped looks, ${WORLDS} seeded worlds`, () => {
  const seen = { draft: 0, rewrite: 0, own: 0, shipped: 0, noBatch: 0 };
  for (let seed = 1; seed <= WORLDS; seed++) {
    const { raw, ctx } = genWorld(seed);
    // two contexts per world: the generated mode and networks, and a second mode posting to every network
    for (const [m, networks] of [[modeOf(seed), ctx.networks], [modeOf(seed + 100_000), NETS]] as [Mode, string[]][]) {
      seen[m.kind]++; seen[m.lookIsOwn ? 'own' : 'shipped']++; if (m.batchId === null) seen.noBatch++;
      const found = offerDisagreement(raw, m, networks);
      if (found) report(seed, 'the offer and the post check disagree', raw, (w) => offerDisagreement(w, m, networks) !== null, found);
    }
  }
  assert.ok(Object.values(seen).every((n) => n >= 10), JSON.stringify(seen));
  // topic pictures are both offered and narrowed often enough to matter
  assert.ok(narrowed.pictures > 500 && narrowed.offeredWithTopics > 500, JSON.stringify(narrowed));
  // the graphic the own look's design places is judged often, and closes the design on days its template rule alone would allow
  assert.ok(narrowed.withGraphic > 1000 && narrowed.byGraphic > 200, JSON.stringify(narrowed));
});

test('the generator is deterministic: one seed gives one world', () => {
  assert.deepEqual(genWorld(42), genWorld(42));
  assert.notDeepEqual(genWorld(42), genWorld(43));
});
