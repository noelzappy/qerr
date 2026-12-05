// The usage-rule checker (src/eligibility.ts): when, maxUses, minGapDays, maxPerBatch and networks on facts, pictures and templates;
// picture placements and topics; the wording a fact requires or forbids; the design-only check; and the open days derived from the
// per-day check. Pure: every record is built inline here, no clock, no files, no network.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkPostRules, dayDiff, itemOpenOn, occasionMatches, openDays, wordingProblems,
  type CalendarDay, type PlannedPost, type Refusal, type RuleFact, type RulePicture, type RuleTemplate, type RuleWorld, type Use,
} from './src/eligibility.ts';
import { defaultRule, type UsageRule } from './src/rules.ts';

const XMAS = '0b3f0f5e-8a43-4c34-9a44-5c3f1d2b7e10';
const LAUNCH = '1c4e1f6a-9b54-4d45-8b55-6d4e2e3c8f21';
const NEWYEAR = '2d5f2a7b-0c65-4e56-9c66-7e5f3f4d9a32';

const rule = (target: 'fact' | 'picture' | 'template', over: Partial<UsageRule> = {}): UsageRule => ({ ...defaultRule(target), minGapDays: 0, ...over });
const fact = (over: Partial<RuleFact> = {}): RuleFact => ({ id: 'f1', title: 'Seed round', tags: [], rule: rule('fact'), mustInclude: [], mustAvoid: [], ...over });
const picture = (over: Partial<RulePicture> = {}): RulePicture => ({ id: 'p1', title: 'Team at the desk', tags: [], placements: ['main', 'background'], topics: [], rule: rule('picture'), ...over });
const template = (over: Partial<RuleTemplate> = {}): RuleTemplate => ({ ref: 't1', name: 'Holiday card', kind: 'announcement', variant: 0, rule: rule('template'), ...over });
const day = (over: Partial<CalendarDay> = {}): CalendarDay => ({ id: XMAS, name: 'Christmas', kind: 'holiday', occurrences: [{ start: '2026-12-25', end: null }], leadDays: 7, ...over });

function world(parts: { facts?: RuleFact[]; pictures?: RulePicture[]; templates?: RuleTemplate[]; calendar?: CalendarDay[]; uses?: Use[] } = {}): RuleWorld {
  return {
    facts: new Map((parts.facts ?? []).map((f) => [f.id, f])),
    pictures: new Map((parts.pictures ?? []).map((p) => [p.id, p])),
    templates: new Map((parts.templates ?? []).map((t) => [t.ref, t])),
    calendar: new Map((parts.calendar ?? []).map((c) => [c.id, c])),
    uses: parts.uses ?? [],
  };
}
const post = (over: Partial<PlannedPost> = {}): PlannedPost => ({
  id: 'post-new', batchId: 'b1', date: '2026-12-10', networks: ['linkedin'], calendarEntryId: null,
  factIds: [], pictures: [], templateRefs: [], texts: [], ...over,
});
const use = (over: Partial<Use> = {}): Use => ({ postId: 'post-old', batchId: 'b0', date: '2026-11-03', factIds: [], pictureIds: [], templateRefs: [], ...over });

const reasons = (r: Refusal[]) => r.map((x) => x.reason);
const passes = (p: PlannedPost, w: RuleWorld) => assert.deepEqual(reasons(checkPostRules(p, w)), []);
const refuses = (p: PlannedPost, w: RuleWorld, pattern: RegExp, ruleName?: string) => {
  const r = checkPostRules(p, w);
  assert.ok(r.some((x) => pattern.test(x.reason) && (!ruleName || x.rule === ruleName)), `expected ${pattern} in ${JSON.stringify(r)}`);
  return r;
};

test('dayDiff counts whole calendar days, exactly across a DST change, New Year and a leap day', () => {
  assert.equal(dayDiff('2026-10-20', '2026-10-30'), 10);
  assert.equal(dayDiff('2026-10-24', '2026-10-26'), 2); // Europe's clocks go back on 25 Oct 2026
  assert.equal(dayDiff('2026-03-28', '2026-03-30'), 2); // and forward on 29 Mar 2026
  assert.equal(dayDiff('2026-12-30', '2027-01-02'), 3);
  assert.equal(dayDiff('2028-02-28', '2028-03-01'), 2);
  assert.equal(dayDiff('2026-12-10', '2026-11-10'), -30);
  assert.throws(() => dayDiff('2026-02-30', '2026-03-01'));
  assert.throws(() => dayDiff('2026-1-1', '2026-03-01'));
});

test('when: always passes on any day', () => {
  passes(post({ factIds: ['f1'], date: '1999-01-01' }), world({ facts: [fact()] }));
});

test('when: a window is inclusive at both ends, and an open end is open', () => {
  const w = world({ facts: [fact({ rule: rule('fact', { when: 'window', windowFrom: '2026-11-01', windowUntil: '2026-11-30' }) })] });
  passes(post({ factIds: ['f1'], date: '2026-11-01' }), w);
  passes(post({ factIds: ['f1'], date: '2026-11-30' }), w);
  refuses(post({ factIds: ['f1'], date: '2026-10-31' }), w, /^fact "Seed round" may be used only from 2026-11-01 to 2026-11-30, and this post is planned for 2026-10-31$/, 'when');
  refuses(post({ factIds: ['f1'], date: '2026-12-01' }), w, /from 2026-11-01 to 2026-11-30/, 'when');

  const fromOnly = world({ facts: [fact({ rule: rule('fact', { when: 'window', windowFrom: '2026-11-01', windowUntil: null }) })] });
  passes(post({ factIds: ['f1'], date: '2040-01-01' }), fromOnly);
  refuses(post({ factIds: ['f1'], date: '2026-10-31' }), fromOnly, /may be used only from 2026-11-01,/, 'when');

  const untilOnly = world({ facts: [fact({ rule: rule('fact', { when: 'window', windowFrom: null, windowUntil: '2026-11-30' }) })] });
  passes(post({ factIds: ['f1'], date: '2000-01-01' }), untilOnly);
  refuses(post({ factIds: ['f1'], date: '2026-12-01' }), untilOnly, /may be used only until 2026-11-30,/, 'when');
});

test('when: occasions match by entry id and by kind, in the lead window from start - leadDays to the end', () => {
  const byId = rule('template', { when: 'occasions', calendarEntryIds: [XMAS] });
  const byKind = rule('template', { when: 'occasions', occasionKinds: ['holiday'] });
  const cal = new Map([[XMAS, day()]]);
  for (const r of [byId, byKind]) {
    assert.equal(occasionMatches(r, { date: '2026-12-18', calendarEntryId: XMAS }, cal), true); // 25 - 7
    assert.equal(occasionMatches(r, { date: '2026-12-25', calendarEntryId: XMAS }, cal), true); // one-day: its date is the end
    assert.equal(occasionMatches(r, { date: '2026-12-17', calendarEntryId: XMAS }, cal), false);
    assert.equal(occasionMatches(r, { date: '2026-12-26', calendarEntryId: XMAS }, cal), false); // after the end: never
    assert.equal(occasionMatches(r, { date: '2026-12-20', calendarEntryId: null }, cal), false);
  }
  // A range entry: open to its end, never after.
  const range = new Map([[LAUNCH, day({ id: LAUNCH, name: 'Launch week', kind: 'own', occurrences: [{ start: '2026-11-09', end: '2026-11-13' }], leadDays: 3 })]]);
  const own = rule('fact', { when: 'occasions', occasionKinds: ['own'] });
  assert.equal(occasionMatches(own, { date: '2026-11-06', calendarEntryId: LAUNCH }, range), true);
  assert.equal(occasionMatches(own, { date: '2026-11-05', calendarEntryId: LAUNCH }, range), false);
  assert.equal(occasionMatches(own, { date: '2026-11-13', calendarEntryId: LAUNCH }, range), true);
  assert.equal(occasionMatches(own, { date: '2026-11-14', calendarEntryId: LAUNCH }, range), false);
  // The wrong kind or id does not match.
  assert.equal(occasionMatches(rule('fact', { when: 'occasions', occasionKinds: ['holiday'] }), { date: '2026-11-10', calendarEntryId: LAUNCH }, range), false);
  assert.equal(occasionMatches(rule('fact', { when: 'occasions', calendarEntryIds: [XMAS] }), { date: '2026-11-10', calendarEntryId: LAUNCH }, range), false);
});

test('when: a lead window crosses New Year (an entry on 3 January matched by a post on 29 December)', () => {
  const ny = day({ id: NEWYEAR, name: 'Back to work', kind: 'own', occurrences: [{ start: '2026-01-03', end: null }, { start: '2027-01-03', end: null }], leadDays: 7 });
  const w = world({ templates: [template({ rule: rule('template', { when: 'occasions', calendarEntryIds: [NEWYEAR] }) })], calendar: [ny] });
  passes(post({ templateRefs: ['t1'], calendarEntryId: NEWYEAR, date: '2026-12-29' }), w);
  passes(post({ templateRefs: ['t1'], calendarEntryId: NEWYEAR, date: '2027-01-03' }), w);
  refuses(post({ templateRefs: ['t1'], calendarEntryId: NEWYEAR, date: '2026-12-26' }), w, /outside "Back to work"/, 'when');
});

test('when: occasion refusals name the occasions; an unknown entry and a kind with no marked entry refuse (fail closed)', () => {
  const holidayCard = template({ rule: rule('template', { when: 'occasions', calendarEntryIds: [XMAS] }) });
  const w = world({ templates: [holidayCard], calendar: [day()] });
  refuses(post({ templateRefs: ['t1'] }), w, /^template "Holiday card" is only for occasions you mark \(Christmas\), and this post names none$/, 'when');
  // The post names an entry that is no longer in the calendar.
  const gone = world({ templates: [template({ rule: rule('template', { when: 'occasions', occasionKinds: ['holiday'] }) })], calendar: [] });
  refuses(post({ templateRefs: ['t1'], calendarEntryId: XMAS, date: '2026-12-24' }), gone, /names a calendar entry that is not in your calendar/, 'when');
  // The rule names an entry that is gone: it never matches, even with the same id named on the post.
  const ruleOnGone = world({ templates: [holidayCard], calendar: [] });
  refuses(post({ templateRefs: ['t1'], calendarEntryId: XMAS, date: '2026-12-24' }), ruleOnGone, /not in your calendar/, 'when');
  // A kind matches only entries in world.calendar: the post's own entry kind must come from the calendar.
  const kindRule = world({ templates: [template({ rule: rule('template', { when: 'occasions', occasionKinds: ['holiday'] }) })], calendar: [day({ id: LAUNCH, name: 'Launch', kind: 'own', occurrences: [{ start: '2026-12-24', end: null }] })] });
  refuses(post({ templateRefs: ['t1'], calendarEntryId: LAUNCH, date: '2026-12-24' }), kindRule, /only for occasions you mark \(any holiday\), and this post is for "Launch"/, 'when');
  passes(post({ templateRefs: ['t1'], calendarEntryId: XMAS, date: '2026-12-24' }), world({ templates: [holidayCard], calendar: [day()] }));
});

test('maxUses: refuses at the limit, counts a post once whatever its networks, ignores the post\'s own id', () => {
  const f = fact({ rule: rule('fact', { maxUses: 2 }) });
  const one = use({ postId: 'a', date: '2026-11-03', factIds: ['f1'] });
  passes(post({ factIds: ['f1'] }), world({ facts: [f], uses: [one] }));
  // Post "a" twice (two networks' deliveries) is still one use.
  passes(post({ factIds: ['f1'] }), world({ facts: [f], uses: [one, { ...one }] }));
  const w = world({ facts: [f], uses: [one, use({ postId: 'b', date: '2026-11-20', factIds: ['f1'] })] });
  refuses(post({ factIds: ['f1'] }), w, /^fact "Seed round" may be used at most 2 times and is already used 2 times \(posts on 2026-11-03, 2026-11-20\)$/, 'maxUses');
  // The post being checked never counts against itself.
  passes(post({ id: 'b', factIds: ['f1'] }), w);
  // Uses of other items do not count.
  passes(post({ factIds: ['f1'] }), world({ facts: [f], uses: [use({ postId: 'a', factIds: ['f2'] }), use({ postId: 'b', factIds: ['f2'] })] }));
});

test('minGapDays: refuses a use 29 days before and 29 days after, allows 30; exact across DST and New Year', () => {
  const f = fact({ rule: rule('fact', { minGapDays: 30 }) });
  const at = (date: string) => world({ facts: [f], uses: [use({ date, factIds: ['f1'] })] });
  refuses(post({ factIds: ['f1'], date: '2026-12-10' }), at('2026-11-11'), /^fact "Seed round" needs 30 days between uses, and it is used on 2026-11-11 \(29 days before this post\)$/, 'minGapDays');
  refuses(post({ factIds: ['f1'], date: '2026-12-10' }), at('2027-01-08'), /used on 2027-01-08 \(29 days after this post\)/, 'minGapDays');
  passes(post({ factIds: ['f1'], date: '2026-12-10' }), at('2026-11-10'));
  passes(post({ factIds: ['f1'], date: '2026-12-10' }), at('2027-01-09'));
  // Across the October DST change: 2026-10-01 to 2026-10-31 is 30 days.
  passes(post({ factIds: ['f1'], date: '2026-10-31' }), at('2026-10-01'));
  refuses(post({ factIds: ['f1'], date: '2026-10-30' }), at('2026-10-01'), /29 days before/, 'minGapDays');
  // Across New Year: 2026-12-15 to 2027-01-14 is 30 days.
  passes(post({ factIds: ['f1'], date: '2027-01-14' }), at('2026-12-15'));
  refuses(post({ factIds: ['f1'], date: '2027-01-13' }), at('2026-12-15'), /29 days before/, 'minGapDays');
  // The same day, gap 1: refused (0 days apart).
  const daily = world({ facts: [fact({ rule: rule('fact', { minGapDays: 1 }) })], uses: [use({ date: '2026-12-10', factIds: ['f1'] })] });
  refuses(post({ factIds: ['f1'], date: '2026-12-10' }), daily, /used on 2026-12-10 \(the same day as this post\)/, 'minGapDays');
  // Its own earlier use is ignored.
  passes(post({ id: 'post-old', factIds: ['f1'], date: '2026-12-10' }), at('2026-12-01'));
});

test('maxPerBatch: counts uses with the same batchId only', () => {
  const t = template({ rule: rule('template', { maxPerBatch: 1 }) });
  passes(post({ templateRefs: ['t1'], batchId: 'b1' }), world({ templates: [t], uses: [use({ batchId: 'b0', templateRefs: ['t1'] })] }));
  refuses(post({ templateRefs: ['t1'], batchId: 'b1' }), world({ templates: [t], uses: [use({ batchId: 'b1', templateRefs: ['t1'] })] }),
    /^template "Holiday card" may be used at most 1 time in one batch, and this batch already uses it 1 time$/, 'maxPerBatch');
});

test('networks: a post targeting one network outside the rule is refused, not trimmed', () => {
  const f = fact({ rule: rule('fact', { networks: ['linkedin', 'facebook'] }) });
  passes(post({ factIds: ['f1'], networks: ['linkedin'] }), world({ facts: [f] }));
  const r = refuses(post({ factIds: ['f1'], networks: ['linkedin', 'instagram'] }), world({ facts: [f] }),
    /^fact "Seed round" may be posted only to linkedin, facebook, and this post also goes to instagram$/, 'networks');
  assert.equal(r.length, 1);
  refuses(post({ pictures: [{ id: 'p1', placement: 'main' }], networks: ['x'] }), world({ pictures: [picture({ rule: rule('picture', { networks: ['linkedin'] }) })] }), /picture "Team at the desk" may be posted only to linkedin/, 'networks');
  refuses(post({ templateRefs: ['t1'], networks: ['x'] }), world({ templates: [template({ rule: rule('template', { networks: ['linkedin'] }) })] }), /template "Holiday card" may be posted only to linkedin/, 'networks');
});

test('pictures: a placement outside placements is refused, and so is a placement the engine could not name', () => {
  const bg = picture({ placements: ['background'] });
  passes(post({ pictures: [{ id: 'p1', placement: 'background' }] }), world({ pictures: [bg] }));
  refuses(post({ pictures: [{ id: 'p1', placement: 'main' }] }), world({ pictures: [bg] }),
    /^picture "Team at the desk" may only be used as a background, not as the post's main picture$/, 'placement');
  refuses(post({ pictures: [{ id: 'p1', placement: null }] }), world({ pictures: [picture()] }),
    /^picture "Team at the desk" is drawn where the design cannot say \(main picture, background or element\), so it cannot be checked$/, 'placement');
});

test('pictures: topics require a cited fact carrying one of the tags', () => {
  const p = picture({ topics: ['savings', 'kids'] });
  const w = world({ pictures: [p], facts: [fact({ id: 'f1', tags: ['Savings'] }), fact({ id: 'f2', title: 'Rates', tags: ['rates'] })] });
  passes(post({ pictures: [{ id: 'p1', placement: 'main' }], factIds: ['f1'] }), w);
  refuses(post({ pictures: [{ id: 'p1', placement: 'main' }], factIds: ['f2'] }), w,
    /^picture "Team at the desk" is only for posts citing a fact about savings or kids, and this post cites none$/, 'topics');
  refuses(post({ pictures: [{ id: 'p1', placement: 'main' }] }), w, /cites none/, 'topics');
});

test('pictures: a graphic the template places is held to its rules but not counted', () => {
  const p = picture({ placements: ['element'], rule: rule('picture', { maxUses: 1, minGapDays: 30, networks: ['linkedin'] }) });
  const w = world({ pictures: [p], uses: [use({ date: '2026-12-09', pictureIds: ['p1'] })] });
  passes(post({ pictures: [{ id: 'p1', placement: 'element', fromTemplate: true }] }), w);
  refuses(post({ pictures: [{ id: 'p1', placement: 'element', fromTemplate: true }], networks: ['x'] }), w, /may be posted only to linkedin/, 'networks');
  refuses(post({ pictures: [{ id: 'p1', placement: 'main', fromTemplate: true }] }), w, /not as the post's main picture/, 'placement');
  // The same picture chosen by the post itself is counted.
  refuses(post({ pictures: [{ id: 'p1', placement: 'element', fromTemplate: true }, { id: 'p1', placement: 'element' }] }), w, /at most 1 time/, 'maxUses');
});

test('fail closed: a cited fact, picture or template missing from the world is refused', () => {
  const r = checkPostRules(post({ factIds: ['fx'], pictures: [{ id: 'px', placement: 'main' }], templateRefs: ['tx'] }), world());
  assert.deepEqual(r.map((x) => [x.target, x.id, x.rule]), [['fact', 'fx', 'missing'], ['picture', 'px', 'missing'], ['template', 'tx', 'missing']]);
  assert.match(r[0].reason, /^fact "fx" is not in the vault or has no usage rule, so it cannot be used$/);
});

test('wording: mustInclude must be in every caption, word for word (apostrophes either way, case exact)', () => {
  const f = fact({ mustInclude: ['Pennyhive\'s Saver Account'] });
  const ok = 'Open Pennyhive’s Saver Account today.';
  const texts = (li: string, fb: string) => [{ where: 'the linkedin caption', network: 'linkedin', text: li }, { where: 'the facebook caption', network: 'facebook', text: fb }, { where: 'the image text', network: null, text: 'Save more' }];
  assert.deepEqual(wordingProblems(texts(ok, 'Open Pennyhive\'s Saver Account.'), [f]), []);
  const r = wordingProblems(texts(ok, 'Open a saver account.'), [f]);
  assert.deepEqual(r.map((x) => [x.target, x.id, x.rule]), [['wording', 'f1', 'mustInclude']]);
  assert.match(r[0].reason, /^fact "Seed round" must be written word for word as "Pennyhive's Saver Account", and the facebook caption does not have it$/);
  assert.equal(wordingProblems(texts(ok, 'Open pennyhive\'s saver account.'), [f]).length, 1);
  // Not part of a longer word.
  assert.equal(wordingProblems(texts(ok, 'Open Pennyhive\'s Saver Accounts.'), [f]).length, 1);
  // Through checkPostRules, for the post's cited facts.
  refuses(post({ factIds: ['f1'], texts: texts(ok, 'nothing') }), world({ facts: [f] }), /word for word/, 'mustInclude');
});

test('wording: mustAvoid matches whole words in any case, in captions and the image text', () => {
  const f = fact({ mustAvoid: ['cap'] });
  const t = (caption: string, image: string) => [{ where: 'the linkedin caption', network: 'linkedin', text: caption }, { where: 'the image text', network: null, text: image }];
  assert.deepEqual(wordingProblems(t('Our capital grew.', 'Recap of the year'), [f]), []);
  const r = wordingProblems(t('No Cap, really.', 'fine'), [f]);
  assert.deepEqual(r.map((x) => x.reason), ['fact "Seed round" must not be written with "cap", and the linkedin caption has it']);
  assert.deepEqual(wordingProblems(t('fine', 'CAP!'), [f]).map((x) => x.reason), ['fact "Seed round" must not be written with "cap", and the image text has it']);
  // Phrases, apostrophes either way.
  assert.equal(wordingProblems(t('We’re the best bank', 'x'), [fact({ mustAvoid: ['we\'re the best'] })]).length, 1);
});

test('wording: mustAvoid is matched on the words the image shows, whatever inline mark splits the phrase', () => {
  const f = fact({ mustAvoid: ['guaranteed returns', 'risk free'] });
  const image = (text: string) => wordingProblems([{ where: 'the image text', network: null, text }], [f]).map((x) => x.reason);
  const has = (phrase: string) => [`fact "Seed round" must not be written with "${phrase}", and the image text has it`];
  assert.deepEqual(image('Guaranteed returns'), has('guaranteed returns'));
  // *emphasis*, a [[pill]], an {{icon}} between the words, and a typed \n line break
  assert.deepEqual(image('*Guaranteed* returns'), has('guaranteed returns'));
  assert.deepEqual(image('Guaranteed *returns* for all'), has('guaranteed returns'));
  assert.deepEqual(image('Risk [[free]]'), has('risk free'));
  assert.deepEqual(image('Risk {{star}} free'), has('risk free'));
  assert.deepEqual(image('Guaranteed\\nreturns'), has('guaranteed returns'));
  // the marks never join two words into one: "Risk{{star}}free" shows two words
  assert.deepEqual(image('Risk{{star}}free'), has('risk free'));
  // through checkPostRules too
  refuses(post({ factIds: ['f1'], texts: [{ where: 'the image text', network: null, text: 'No *risk*\\nfree' }] }), world({ facts: [f] }), /must not be written with "risk free"/, 'mustAvoid');
});

test('opts.only = design returns only placement, topic and template when/network refusals', () => {
  const w = world({
    facts: [fact({ rule: rule('fact', { when: 'window', windowFrom: '2027-01-01', windowUntil: null, maxUses: 1 }), mustInclude: ['Seed'] })],
    pictures: [picture({ placements: ['background'], topics: ['kids'], rule: rule('picture', { maxUses: 1, minGapDays: 30, networks: ['x'] }) })],
    templates: [template({ rule: rule('template', { when: 'occasions', calendarEntryIds: [XMAS], maxPerBatch: 1, networks: ['x'] }) })],
    uses: [use({ batchId: 'b1', factIds: ['f1'], pictureIds: ['p1'], templateRefs: ['t1'], date: '2026-12-09' })],
  });
  const p = post({ factIds: ['f1'], pictures: [{ id: 'p1', placement: 'main' }], templateRefs: ['t1'], texts: [{ where: 'the linkedin caption', network: 'linkedin', text: 'nothing' }] });
  const full = checkPostRules(p, w).map((x) => `${x.target}:${x.rule}`);
  assert.deepEqual(full, [
    'fact:when', 'fact:maxUses', 'picture:networks', 'picture:maxUses', 'picture:minGapDays', 'picture:placement', 'picture:topics',
    'template:when', 'template:networks', 'template:maxPerBatch', 'wording:mustInclude',
  ]);
  const design = checkPostRules(p, w, { only: 'design' }).map((x) => `${x.target}:${x.rule}`);
  assert.deepEqual(design, ['picture:placement', 'picture:topics', 'template:when', 'template:networks']);
  // A missing picture or template still refuses in design mode; a missing fact is not a design question.
  const missing = checkPostRules(post({ factIds: ['fx'], pictures: [{ id: 'px', placement: 'main' }], templateRefs: ['tx'] }), world(), { only: 'design' });
  assert.deepEqual(missing.map((x) => `${x.target}:${x.rule}`), ['picture:missing', 'template:missing']);
});

test('itemOpenOn: the day-bound rules of one item for a day and its context', () => {
  const w = world({
    facts: [fact({ rule: rule('fact', { minGapDays: 7, networks: ['linkedin'] }) })],
    templates: [template({ rule: rule('template', { when: 'occasions', occasionKinds: ['holiday'], maxPerBatch: 1 }) })],
    calendar: [day()],
    uses: [use({ date: '2026-12-10', factIds: ['f1'], batchId: 'b1', templateRefs: ['t1'] })],
  });
  const ctx = { networks: ['linkedin'], calendarEntryId: null, batchId: 'b2' };
  assert.equal(itemOpenOn('fact', 'f1', { date: '2026-12-17', ...ctx }, w), null);
  assert.match(itemOpenOn('fact', 'f1', { date: '2026-12-16', ...ctx }, w) ?? '', /needs 7 days/);
  assert.match(itemOpenOn('fact', 'f1', { date: '2026-12-20', ...ctx, networks: ['x'] }, w) ?? '', /may be posted only to linkedin/);
  assert.match(itemOpenOn('fact', 'nope', { date: '2026-12-20', ...ctx }, w) ?? '', /not in the vault/);
  assert.equal(itemOpenOn('template', 't1', { date: '2026-12-20', ...ctx, calendarEntryId: XMAS }, w), null);
  assert.match(itemOpenOn('template', 't1', { date: '2026-12-20', ...ctx, calendarEntryId: XMAS, batchId: 'b1' }, w) ?? '', /in one batch/);
  assert.match(itemOpenOn('template', 't1', { date: '2026-12-20', ...ctx }, w) ?? '', /names none/);
});

test('openDays: a 30-day period with one use in the middle and a 7-day gap gives the two ranges either side', () => {
  const w = world({ facts: [fact({ rule: rule('fact', { minGapDays: 7 }) })], uses: [use({ date: '2026-11-15', factIds: ['f1'] })] });
  const ctx = { networks: ['linkedin'], calendarEntryId: null, batchId: 'b1' };
  assert.deepEqual(openDays('fact', 'f1', { from: '2026-11-01', to: '2026-11-30' }, ctx, w), {
    ranges: [{ from: '2026-11-01', to: '2026-11-08' }, { from: '2026-11-22', to: '2026-11-30' }],
    occasionsOnly: [],
  });
  // Derived from itemOpenOn: every day agrees.
  const open = openDays('fact', 'f1', { from: '2026-11-01', to: '2026-11-30' }, ctx, w).ranges;
  for (let d = 1; d <= 30; d++) {
    const date = `2026-11-${String(d).padStart(2, '0')}`;
    const inRange = open.some((r) => r.from <= date && date <= r.to);
    assert.equal(inRange, itemOpenOn('fact', 'f1', { date, ...ctx }, w) === null, date);
  }
  // A missing item has no open day.
  assert.deepEqual(openDays('fact', 'nope', { from: '2026-11-01', to: '2026-11-30' }, ctx, w), { ranges: [], occasionsOnly: [] });
});

test('openDays: an occasion-only item has no plain open day and lists the occasions it could serve in the period', () => {
  const w = world({
    templates: [template({ rule: rule('template', { when: 'occasions', occasionKinds: ['holiday', 'own'] }) })],
    calendar: [day(), day({ id: LAUNCH, name: 'Launch', kind: 'own', occurrences: [{ start: '2027-03-01', end: null }] }), day({ id: NEWYEAR, name: 'New Year', kind: 'holiday', occurrences: [{ start: '2027-01-01', end: null }], leadDays: 7 })],
  });
  const ctx = { networks: ['linkedin'], calendarEntryId: null, batchId: 'b1' };
  assert.deepEqual(openDays('template', 't1', { from: '2026-12-01', to: '2026-12-31' }, ctx, w), { ranges: [], occasionsOnly: [XMAS, NEWYEAR].sort() });
  // With an entry named, its lead window is the open range.
  assert.deepEqual(openDays('template', 't1', { from: '2026-12-01', to: '2026-12-31' }, { ...ctx, calendarEntryId: XMAS }, w), { ranges: [{ from: '2026-12-18', to: '2026-12-25' }], occasionsOnly: [] });
});

test('refusals are sorted by target, id and rule', () => {
  const w = world({
    facts: [fact({ id: 'f2', title: 'B', rule: rule('fact', { networks: ['x'] }) }), fact({ id: 'f1', title: 'A', rule: rule('fact', { when: 'window', windowFrom: '2030-01-01', windowUntil: null, networks: ['x'] }) })],
  });
  const r = checkPostRules(post({ factIds: ['f2', 'f1', 'f1'], pictures: [{ id: 'px', placement: 'main' }] }), w);
  assert.deepEqual(r.map((x) => `${x.target}:${x.id}:${x.rule}`), ['fact:f1:when', 'fact:f1:networks', 'fact:f2:networks', 'picture:px:missing']);
});

test('fail closed: an unknown when, an unknown occasion kind on the rule or on the entry never passes', () => {
  const sometimes = world({ facts: [fact({ rule: { ...rule('fact'), when: 'sometimes' as UsageRule['when'] } })] });
  refuses(post({ factIds: ['f1'] }), sometimes, /^fact "Seed round" has a "when" this app does not know \("sometimes"\), so it cannot be used$/, 'when');
  assert.match(itemOpenOn('fact', 'f1', { date: '2026-12-10', networks: [], calendarEntryId: null, batchId: null }, sometimes) ?? '', /does not know/);

  const bogusEntry = day({ kind: 'bogus' });
  const onBogus = rule('template', { when: 'occasions', occasionKinds: ['bogus'] });
  assert.equal(occasionMatches(onBogus, { date: '2026-12-24', calendarEntryId: XMAS }, new Map([[XMAS, bogusEntry]])), false);
  refuses(post({ templateRefs: ['t1'], calendarEntryId: XMAS, date: '2026-12-24' }), world({ templates: [template({ rule: onBogus })], calendar: [bogusEntry] }),
    /\(a kind of occasion this app does not know\), and this post's occasion "Christmas" is marked with a kind of occasion this app does not know$/, 'when');
  // An entry of an unknown kind fails even when the rule names it by id.
  const byId = template({ rule: rule('template', { when: 'occasions', calendarEntryIds: [XMAS] }) });
  refuses(post({ templateRefs: ['t1'], calendarEntryId: XMAS, date: '2026-12-24' }), world({ templates: [byId], calendar: [bogusEntry] }), /kind of occasion this app does not know/, 'when');
  // A rule kind outside CALENDAR_KINDS never matches an entry, even one stored with that same text.
  assert.equal(occasionMatches(rule('fact', { when: 'occasions', occasionKinds: ['bogus', 'holiday'] }), { date: '2026-12-24', calendarEntryId: XMAS }, new Map([[XMAS, day()]])), true);
  assert.equal(occasionMatches(rule('fact', { when: 'occasions', occasionKinds: ['bogus'] }), { date: '2026-12-24', calendarEntryId: XMAS }, new Map([[XMAS, bogusEntry]])), false);
});

test('a malformed occurrence day throws instead of widening the lead window', () => {
  const r = rule('fact', { when: 'occasions', calendarEntryIds: [XMAS] });
  assert.throws(() => occasionMatches(r, { date: '2026-12-24', calendarEntryId: XMAS }, new Map([[XMAS, day({ occurrences: [{ start: '2026-12-20', end: '9999' }] })]])), RangeError);
  assert.throws(() => occasionMatches(r, { date: '2026-12-24', calendarEntryId: XMAS }, new Map([[XMAS, day({ occurrences: [{ start: '2026-12', end: null }] })]])), RangeError);
});

test('maxPerBatch: a post with no batch is refused by checkPostRules, and itemOpenOn and openDays refuse a context with no batch alike', () => {
  const t = template({ rule: rule('template', { maxPerBatch: 2 }) });
  const reason = /^template "Holiday card" may be used at most 2 times in one batch, and this post belongs to no batch, so it cannot be counted$/;
  refuses(post({ templateRefs: ['t1'], batchId: null }), world({ templates: [t] }), reason, 'maxPerBatch');
  const noBatch = { networks: [], calendarEntryId: null, batchId: null };
  assert.match(itemOpenOn('template', 't1', { date: '2026-12-10', ...noBatch }, world({ templates: [t] })) ?? '', reason);
  assert.deepEqual(openDays('template', 't1', { from: '2026-12-01', to: '2026-12-31' }, noBatch, world({ templates: [t] })), { ranges: [], occasionsOnly: [] });
  assert.equal(itemOpenOn('template', 't1', { date: '2026-12-10', ...noBatch, batchId: 'b1' }, world({ templates: [t] })), null);
  passes(post({ templateRefs: ['t1'], batchId: null }), world({ templates: [template()] }));
  assert.equal(itemOpenOn('template', 't1', { date: '2026-12-10', ...noBatch }, world({ templates: [template()] })), null);
});

test('placement: a picture with no placement is never open, as no one-item post can draw it', () => {
  const nowhere = picture({ placements: [] });
  const ctx = { networks: ['linkedin'], calendarEntryId: null, batchId: 'b1' };
  for (const placement of ['main', 'background', 'element'] as const) refuses(post({ pictures: [{ id: 'p1', placement }] }), world({ pictures: [nowhere] }), /may not be placed anywhere/, 'placement');
  assert.equal(itemOpenOn('picture', 'p1', { date: '2026-12-10', ...ctx }, world({ pictures: [nowhere] })), 'picture "Team at the desk" may not be placed anywhere, so no post can use it');
  assert.deepEqual(openDays('picture', 'p1', { from: '2026-12-01', to: '2026-12-31' }, ctx, world({ pictures: [nowhere] })), { ranges: [], occasionsOnly: [] });
  // One placement is enough: where it is drawn is the post's question.
  assert.equal(itemOpenOn('picture', 'p1', { date: '2026-12-10', ...ctx }, world({ pictures: [picture({ placements: ['element'] })] })), null);
});

test('wording: boundaries are letters and digits by code point; an underscore, a symbol or an astral letter is handled like the plan regex', () => {
  const t = (caption: string) => [{ where: 'the linkedin caption', network: 'linkedin', text: caption }];
  // "_" is not a letter or digit: "cap" in "cap_rate" is a match.
  assert.equal(wordingProblems(t('Our cap_rate rose'), [fact({ mustAvoid: ['cap'] })]).length, 1);
  // A phrase starting with a symbol still needs no letter or digit before it.
  assert.equal(wordingProblems(t('Save A$5 now'), [fact({ mustInclude: ['$5'] })]).length, 1);
  assert.equal(wordingProblems(t('Save $5 now'), [fact({ mustInclude: ['$5'] })]).length, 0);
  // A letter outside the BMP (two UTF-16 units) glued to the phrase is a letter.
  assert.equal(wordingProblems(t('\u{1D400}Seed round'), [fact({ mustInclude: ['Seed'] })]).length, 1);
  assert.equal(wordingProblems(t('Seed\u{1D400} round'), [fact({ mustInclude: ['Seed'] })]).length, 1);
  assert.equal(wordingProblems(t('\u{1F331} Seed round'), [fact({ mustInclude: ['Seed'] })]).length, 0); // an emoji is not a letter
  // Pattern characters in a phrase are literal.
  assert.equal(wordingProblems(t('aaaa'), [fact({ mustAvoid: ['a.*'] })]).length, 0);
  assert.equal(wordingProblems(t('we say a.* here'), [fact({ mustAvoid: ['a.*'] })]).length, 1);
  assert.equal(wordingProblems(t('x (a|b) y'), [fact({ mustInclude: ['(a|b)'] })]).length, 0);
});

test('wording: matching stays linear on a long hostile input', () => {
  const phrase = `${'a'.repeat(119)}b`;
  const text = 'a'.repeat(200_000);
  const started = process.hrtime.bigint();
  assert.equal(wordingProblems([{ where: 'the image text', network: null, text }], [fact({ mustAvoid: [phrase, '(a+)+$'] })]).length, 0);
  assert.equal(wordingProblems([{ where: 'the linkedin caption', network: 'linkedin', text }], [fact({ mustInclude: [phrase] })]).length, 1);
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 2000, 'took too long');
});

test('wording: mustInclude ignores how characters are composed and how much white space separates words', () => {
  const t = (caption: string) => [{ where: 'the linkedin caption', network: 'linkedin', text: caption }];
  const f = fact({ mustInclude: ['Café Saver Account'] }); // é composed (U+00E9)
  assert.equal(wordingProblems(t('Open a Café Saver Account.'), [f]).length, 0); // e + combining acute
  assert.equal(wordingProblems(t('Open a Café  Saver\nAccount.'), [f]).length, 0);
  assert.equal(wordingProblems(t('Open a Cafe Saver Account.'), [f]).length, 1);
});

test('wording: a network the post goes to with no caption fails a mustInclude', () => {
  const f = fact({ mustInclude: ['Seed'] });
  const texts = [{ where: 'the linkedin caption', network: 'linkedin', text: 'Seed round' }];
  const r = checkPostRules(post({ factIds: ['f1'], networks: ['linkedin', 'facebook'], texts }), world({ facts: [f] }));
  assert.deepEqual(r.map((x) => x.reason), ['fact "Seed round" must be written word for word as "Seed", and the facebook caption is missing']);
  passes(post({ factIds: ['f1'], networks: ['linkedin'], texts }), world({ facts: [f] }));
  // Without a mustInclude, a missing caption is not a wording question.
  passes(post({ factIds: ['f1'], networks: ['linkedin', 'facebook'], texts }), world({ facts: [fact()] }));
});

test('itemOpenOn and openDays judge a graphic a look\'s design places as the check does: not counted, drawn as an element', () => {
  const g = picture({ id: 'g1', title: 'Sticker', placements: ['element'], rule: rule('picture', { maxUses: 1, minGapDays: 30, networks: ['linkedin'] }) });
  const w = world({ pictures: [g], uses: [use({ pictureIds: ['g1'], date: '2026-12-01' })] });
  const day = { date: '2026-12-05', networks: ['linkedin'], calendarEntryId: null, batchId: 'b1' };
  // counted (a picture the post chose): its one use is spent
  assert.match(itemOpenOn('picture', 'g1', day, w) ?? '', /may be used at most 1 time/);
  // not counted (placed by the look's own design): open, as the check passes such a post
  assert.equal(itemOpenOn('picture', 'g1', day, w, { counted: false, placement: 'element' }), null);
  const placed = { ...post({ date: '2026-12-05', networks: ['linkedin'] }), pictures: [{ id: 'g1', placement: 'element' as const, fromTemplate: true }] };
  assert.deepEqual(checkPostRules(placed, w), []);
  // its day rules still hold: another network refuses it
  assert.match(itemOpenOn('picture', 'g1', { ...day, networks: ['x'] }, w, { counted: false, placement: 'element' }) ?? '', /may be posted only to linkedin/);
  // drawn where its placements do not allow: refused with the checker's own reason, on every day
  const mainOnly = world({ pictures: [{ ...g, placements: ['main'] }] });
  assert.match(itemOpenOn('picture', 'g1', day, mainOnly, { counted: false, placement: 'element' }) ?? '', /may only be used as the post's main picture, not as an element of the design/);
  assert.equal(itemOpenOn('picture', 'g1', day, mainOnly), null, 'without a placement, any it allows will do');
  assert.deepEqual(openDays('picture', 'g1', { from: '2026-12-01', to: '2026-12-31' }, day, mainOnly, { counted: false, placement: 'element' }).ranges, []);
  assert.deepEqual(openDays('picture', 'g1', { from: '2026-12-01', to: '2026-12-31' }, day, w, { counted: false }).ranges, [{ from: '2026-12-01', to: '2026-12-31' }]);
});
