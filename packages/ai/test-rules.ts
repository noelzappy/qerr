// The usage-rule contract (src/rules.ts): defaults per target, default placements per picture, and every refusal of
// validateUsageRule and validateFactFields. Pure: no clock, no files, no network.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALENDAR_KINDS, PLACEMENTS, PRIORITIES, RULE_LIMITS, RULE_WHEN, defaultPlacements, defaultRule, validateFactFields, validatePictureFields, validateUsageRule,
} from './src/rules.ts';
import { PLACEMENTS as ENGINE_PLACEMENTS } from '../engine/lib/design/placements.ts';
import { OCCASION_KINDS } from './src/occasions.ts';

const ID = '0b3f0f5e-8a43-4c34-9a44-5c3f1d2b7e10';
const messages = (r: { problems: Array<{ path: string; message: string }> }) => r.problems.map((p) => p.message).join(' | ');

// Refused, with a problem on `path` whose sentence matches `pattern`.
const refused = (rule: unknown, target: 'fact' | 'picture' | 'template', path: string, pattern: RegExp) => {
  const r = validateUsageRule(rule, target);
  assert.equal(r.rule, null, JSON.stringify(rule));
  assert.ok(r.problems.some((p) => p.path === path && pattern.test(p.message)), `${JSON.stringify(rule)}: ${JSON.stringify(r.problems)}`);
};

test('rules: the fixed lists', () => {
  assert.deepEqual([...RULE_WHEN], ['always', 'window', 'occasions']);
  assert.deepEqual([...PLACEMENTS], ['main', 'background', 'element']);
  // one list each: the engine's placements, and the catalogue's kinds of occasion plus a company's own
  assert.equal(PLACEMENTS, ENGINE_PLACEMENTS);
  assert.deepEqual([...CALENDAR_KINDS], [...OCCASION_KINDS, 'own']);
  assert.deepEqual([...CALENDAR_KINDS], ['holiday', 'observance', 'season', 'commerce', 'own']);
  assert.deepEqual([...PRIORITIES], ['normal', 'high']);
  assert.equal(RULE_LIMITS.presentation, 500);
});

test('rules: defaults per target', () => {
  assert.equal(defaultRule('fact').minGapDays, 30);
  assert.equal(defaultRule('picture').minGapDays, 30);
  assert.equal(defaultRule('template').minGapDays, 0);
  assert.deepEqual(defaultRule('fact'), {
    when: 'always', windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [],
    maxUses: null, minGapDays: 30, maxPerBatch: null, networks: [],
  });
  // each call is a fresh object
  const a = defaultRule('fact');
  a.networks.push('x');
  assert.deepEqual(defaultRule('fact').networks, []);
  // a default passes its own validation
  for (const t of ['fact', 'picture', 'template'] as const) assert.deepEqual(validateUsageRule(defaultRule(t), t), { rule: defaultRule(t), problems: [] });
});

test('rules: default placements per picture role and kind', () => {
  assert.deepEqual(defaultPlacements('photo', 'photo'), ['main', 'background']);
  assert.deepEqual(defaultPlacements('cutout', 'photo'), ['element']);
  assert.deepEqual(defaultPlacements('graphic', 'photo'), ['element']);
  assert.deepEqual(defaultPlacements('photo', 'screen'), ['main']);
});

test('rules: valid rules pass, normalised', () => {
  const w = validateUsageRule({ ...defaultRule('fact'), when: 'window', windowFrom: '2026-12-01', windowUntil: '2026-12-24' }, 'fact');
  assert.deepEqual(w.problems, []);
  assert.equal(w.rule?.windowUntil, '2026-12-24');
  const one = validateUsageRule({ ...defaultRule('fact'), when: 'window', windowFrom: '2026-12-24', windowUntil: '2026-12-24' }, 'fact');
  assert.deepEqual(one.problems, []);
  // a window may be open at either end
  const openEnd = validateUsageRule({ ...defaultRule('fact'), when: 'window', windowFrom: '2026-11-01' }, 'fact');
  assert.deepEqual(openEnd.problems, []);
  assert.deepEqual([openEnd.rule?.windowFrom, openEnd.rule?.windowUntil], ['2026-11-01', null]);
  const openStart = validateUsageRule({ ...defaultRule('fact'), when: 'window', windowUntil: '2027-01-31' }, 'fact');
  assert.deepEqual(openStart.problems, []);
  assert.deepEqual([openStart.rule?.windowFrom, openStart.rule?.windowUntil], [null, '2027-01-31']);
  const o = validateUsageRule({ ...defaultRule('template'), when: 'occasions', occasionKinds: ['holiday', 'holiday'], maxPerBatch: 2, networks: ['instagram', 'x', 'x'] }, 'template');
  assert.deepEqual(o.problems, []);
  assert.deepEqual(o.rule?.occasionKinds, ['holiday']);
  assert.deepEqual(o.rule?.networks, ['instagram', 'x']);
  const ids = validateUsageRule({ ...defaultRule('picture'), when: 'occasions', calendarEntryIds: [ID, ID], maxUses: 3 }, 'picture');
  assert.deepEqual(ids.rule?.calendarEntryIds, [ID]);
  assert.deepEqual(ids.problems, []);
  // ids are compared lower-cased: the same entry in capitals is one entry, stored as the database writes it
  const upper = validateUsageRule({ when: 'occasions', calendarEntryIds: [ID.toUpperCase(), ID] }, 'fact');
  assert.deepEqual(upper.rule?.calendarEntryIds, [ID]);
  // missing keys take the target's defaults
  assert.deepEqual(validateUsageRule({ when: 'always' }, 'template').rule, defaultRule('template'));
});

test('rules: refusals', () => {
  const fact = defaultRule('fact');
  refused(null, 'fact', '', /object/);
  refused({ ...fact, when: 'sometimes' }, 'fact', 'when', /When/);
  refused({ ...fact, when: 'window' }, 'fact', 'windowFrom', /first day, its last day or both/);
  refused({ ...fact, when: 'window', windowFrom: '2026-02-30', windowUntil: '2026-03-01' }, 'fact', 'windowFrom', /not a real day/);
  refused({ ...fact, when: 'window', windowFrom: '1 Dec 2026', windowUntil: '2026-12-24' }, 'fact', 'windowFrom', /not a real day/);
  refused({ ...fact, when: 'window', windowUntil: '2026-13-01' }, 'fact', 'windowUntil', /not a real day/);
  refused({ ...fact, when: 'window', windowFrom: '2026-12-24', windowUntil: '2026-12-01' }, 'fact', 'windowUntil', /before its first day/);
  refused({ ...fact, when: 'always', windowFrom: '2026-12-01', windowUntil: '2026-12-24' }, 'fact', 'windowFrom', /only with "window"/);
  refused({ ...fact, when: 'occasions', windowUntil: '2026-12-24' }, 'fact', 'windowUntil', /only with "window"/);
  refused({ ...fact, when: 'occasions' }, 'fact', 'calendarEntryIds', /calendar entry or a kind/);
  refused({ ...fact, when: 'occasions', occasionKinds: ['birthday'] }, 'fact', 'occasionKinds', /kind of occasion/);
  refused({ ...fact, when: 'occasions', calendarEntryIds: ['christmas'] }, 'fact', 'calendarEntryIds', /not valid/);
  refused({ ...fact, when: 'always', occasionKinds: ['holiday'] }, 'fact', 'occasionKinds', /only with "occasions"/);
  refused({ ...fact, when: 'always', calendarEntryIds: [ID] }, 'fact', 'calendarEntryIds', /only with "occasions"/);
  refused({ ...fact, maxPerBatch: 2 }, 'fact', 'maxPerBatch', /templates/);
  refused({ ...defaultRule('picture'), maxPerBatch: 2 }, 'picture', 'maxPerBatch', /templates/);
  refused({ ...fact, maxUses: 0 }, 'fact', 'maxUses', /uses/);
  refused({ ...fact, maxUses: RULE_LIMITS.maxUses + 1 }, 'fact', 'maxUses', /uses/);
  refused({ ...fact, maxUses: 1.5 }, 'fact', 'maxUses', /uses/);
  refused({ ...fact, minGapDays: -1 }, 'fact', 'minGapDays', /gap/);
  refused({ ...fact, minGapDays: RULE_LIMITS.minGapDays + 1 }, 'fact', 'minGapDays', /gap/);
  refused({ ...defaultRule('template'), maxPerBatch: 0 }, 'template', 'maxPerBatch', /batch/);
  refused({ ...defaultRule('template'), maxPerBatch: RULE_LIMITS.maxPerBatch + 1 }, 'template', 'maxPerBatch', /batch/);
  const many = Array.from({ length: RULE_LIMITS.calendarEntries + 1 }, (_, i) => `${ID.slice(0, -3)}${String(i).padStart(3, '0')}`);
  refused({ ...fact, when: 'occasions', calendarEntryIds: many }, 'fact', 'calendarEntryIds', /calendar entries/);
  refused({ ...fact, networks: ['myspace'] }, 'fact', 'networks', /network/);
  refused({ ...fact, colour: 'red' }, 'fact', 'colour', /colour/);
});

test('rules: fact fields', () => {
  assert.deepEqual(validateFactFields({}), { fields: { presentation: '', preferredKinds: [], mustInclude: [], mustAvoid: [], priority: 'normal' }, problems: [] });
  const ok = validateFactFields({ presentation: '  Say it plainly.  ', preferredKinds: ['figure', 'figure'], mustInclude: ['Registered charity 123', '  ', 'Registered charity 123'], mustAvoid: [' cheap '], priority: 'high' });
  assert.deepEqual(ok.problems, []);
  // trimmed; empty phrases dropped and repeats removed
  assert.deepEqual(ok.fields, { presentation: 'Say it plainly.', preferredKinds: ['figure'], mustInclude: ['Registered charity 123'], mustAvoid: ['cheap'], priority: 'high' });
  assert.deepEqual(validateFactFields({ presentation: 'x'.repeat(500) }).problems, []);
  const long = validateFactFields({ presentation: 'x'.repeat(501) });
  assert.equal(long.fields, null);
  assert.equal(long.problems[0]?.path, 'presentation');
  assert.match(messages(long), /500/);
  const many = validateFactFields({ mustInclude: Array.from({ length: 11 }, (_, i) => `phrase ${i}`) });
  assert.equal(many.fields, null);
  assert.equal(many.problems[0]?.path, 'mustInclude');
  assert.match(messages(many), /10/);
  assert.equal(validateFactFields({ mustAvoid: ['x'.repeat(121)] }).problems[0]?.path, 'mustAvoid');
  assert.equal(validateFactFields({ priority: 'urgent' }).problems[0]?.path, 'priority');
  assert.equal(validateFactFields({ preferredKinds: ['meme'] }).problems[0]?.path, 'preferredKinds');
  assert.equal(validateFactFields({ topics: [] }).problems[0]?.path, 'topics');
  assert.equal(validateFactFields('text').fields, null);
});

test('rules: picture fields', () => {
  assert.deepEqual(validatePictureFields({}, 'photo', 'photo'), { fields: { placements: ['main', 'background'], topics: [] }, problems: [] });
  assert.deepEqual(validatePictureFields({}, 'graphic', 'photo').fields?.placements, ['element']);
  assert.deepEqual(validatePictureFields({ placements: ['background'], topics: [' Savings ', 'Savings'] }, 'photo', 'photo').fields, { placements: ['background'], topics: ['Savings'] });
  assert.equal(validatePictureFields({ placements: [] }, 'photo', 'photo').problems[0]?.path, 'placements');
  assert.equal(validatePictureFields({ placements: ['corner'] }, 'photo', 'photo').problems[0]?.path, 'placements');
  assert.equal(validatePictureFields({ topics: ['x'.repeat(41)] }, 'photo', 'photo').problems[0]?.path, 'topics');
  assert.equal(validatePictureFields({ topics: [''] }, 'photo', 'photo').problems[0]?.path, 'topics');
  assert.equal(validatePictureFields({ topics: Array.from({ length: 11 }, (_, i) => `t${i}`) }, 'photo', 'photo').problems[0]?.path, 'topics');
  assert.equal(validatePictureFields({ tags: [] }, 'photo', 'photo').problems[0]?.path, 'tags');
});
