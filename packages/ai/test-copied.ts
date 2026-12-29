// Facts are said afresh: runs of words copied from a cited fact (src/copied.ts) and the post check that refuses them.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import { copiedRun, COPIED_WORDS } from './src/copied.ts';

const FACT = 'Members pay their contribution by mobile money and the collector sees every payment on the same day.';

test('eight words in a row are a copy, seven are not', () => {
  assert.equal(COPIED_WORDS, 8);
  assert.equal(copiedRun('Now members pay their contribution by mobile money and rest easy.', FACT), 'members pay their contribution by mobile money and');
  assert.equal(copiedRun('Now members pay their contribution by mobile money, simply.', FACT), null);
});

test('the longest run is returned, as the text writes it', () => {
  assert.equal(copiedRun(FACT, FACT), FACT.slice(0, -1));
});

test('case, punctuation, inline marks, curly apostrophes and line breaks do not hide a copy', () => {
  assert.ok(copiedRun('MEMBERS pay *their* contribution,\nby mobile money: and the collector', FACT));
  assert.ok(copiedRun('it doesn’t cost a member anything to join a group', "It doesn't cost a member anything to join a group"));
});

test('words said afresh pass', () => {
  assert.equal(copiedRun('Pay in by mobile money. Your collector sees it that day.', FACT), null);
});

test('figures and names match but do not count towards the eight', () => {
  const src = 'In 2026 the Ghana Cooperative Susu Collectors Association had 1,200 members in 14 regions';
  assert.equal(copiedRun('the Ghana Cooperative Susu Collectors Association had 1,200 members in 14 regions', src), null);
});

test('a quotation and an exempt phrase do not count', () => {
  assert.equal(copiedRun(`She said “${FACT}”`, FACT), null);
  assert.equal(copiedRun(`She said "${FACT}"`, FACT), null);
  assert.equal(copiedRun(FACT, FACT, { exempt: [FACT.slice(0, -1)] }), null);
});

test('a short fact, an empty text and a missing source are never a copy', () => {
  assert.equal(copiedRun('Join for free today', 'Join for free today'), null);
  assert.equal(copiedRun('', FACT), null);
  assert.equal(copiedRun(FACT, undefined as unknown as string), null);
});

test('a long text and source are compared quickly', () => {
  const words = Array.from({ length: 4000 }, (_, i) => `w${'abcdefghij'[i % 10]}${'klmnopqrst'[(i * 7) % 10]}`).join(' ');
  const t = Date.now();
  copiedRun(words, words.split(' ').reverse().join(' '));
  assert.ok(Date.now() - t < 2000);
});
