// A template pack with its rules (src/rules.ts validatePackWithRules): the engine's validatePack plus every template rule held to
// validateUsageRule(rule, 'template'), each problem under its JSON path. Pure: no clock, no files, no network.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePackWithRules } from './src/rules.ts';
import { validatePackWithRules as fromIndex } from './src/index.ts';
import { shippedPack } from '../engine/lib/design/pack.ts';

const starter = shippedPack();
const look = starter.looks[0] as { id: string; compositions: Array<{ kind: string }> };
const slot = `${look.compositions[0].kind}/0`;
const withRule = (rule: unknown, extra: Record<string, unknown> = {}) => ({ ...shippedPack(), rules: { [look.id]: { [slot]: rule } }, ...extra });
const at = `rules["${look.id}"]["${slot}"]`;

test('pack rules: the starter pack and a sound template rule pass', () => {
  assert.equal(fromIndex, validatePackWithRules);
  assert.deepEqual(validatePackWithRules(starter), []);
  assert.deepEqual(validatePackWithRules(withRule({ when: 'occasions', occasionKinds: ['holiday', 'season'], maxPerBatch: 2, maxUses: 20, minGapDays: 14, networks: ['instagram'] })), []);
  assert.deepEqual(validatePackWithRules(withRule({ when: 'window', windowFrom: '2027-12-01', windowUntil: '2027-12-24' })), []);
  assert.deepEqual(validatePackWithRules(withRule({})), []);
});

test('pack rules: every rule is held to the template rule, each problem under its path', () => {
  const has = (problems: string[], path: string, re: RegExp) => assert.ok(problems.some((m) => m.startsWith(`${path}:`) && re.test(m)), problems.join('\n'));
  has(validatePackWithRules(withRule({ when: 'sometimes' })), `${at}.when`, /must be one of/);
  has(validatePackWithRules(withRule({ when: 'occasions', occasionKinds: ['birthday'] })), `${at}.occasionKinds`, /not a kind of occasion/);
  has(validatePackWithRules(withRule({ networks: ['myspace'] })), `${at}.networks`, /not a network/);
  has(validatePackWithRules(withRule({ maxPerBatch: 0 })), `${at}.maxPerBatch`, /whole number/);
  has(validatePackWithRules(withRule({ when: 'window' })), `${at}.windowFrom`, /needs its first day/);
  has(validatePackWithRules(withRule({ colour: 'red' })), `${at}.colour`, /no setting/);
  // a calendar entry is one company's data: the engine's envelope refuses it
  has(validatePackWithRules(withRule({ when: 'occasions', calendarEntryIds: ['0b3f0f5e-8a43-4c34-9a44-5c3f1d2b7e10'] })), `${at}.calendarEntryIds`, /never calendar entries/);
  // the engine's problems come through too
  has(validatePackWithRules(withRule({}, { version: 3 })), 'version', /no version/);
  has(validatePackWithRules({ ...starter, rules: { nope: { 'statement/0': {} } } }), 'rules["nope"]', /no look/);
  assert.deepEqual(validatePackWithRules(null), ['pack: must be one JSON object']);
});
