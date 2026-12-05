// node --test   The data the repository ships: every example batch (batches/*.json, drawn with the demo pack) and every brand pack under brands/
// with its example batches. Every brand file passes validateBrand, and every post is drawn by a look: its design is a `post` (or a carousel of
// `post` pages) and passes validateDesign with the look its brand draws with. A pack whose brand file names no look draws with the shipped Clean look.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/core.ts';
import { validateBrand } from './lib/design/brand.ts';
import { validateDesign } from './lib/design/spec.ts';
import { lookOfBrand, shippedLooks } from './lib/design/directions/index.ts';

const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const PACKS = fs.readdirSync(path.join(ROOT, 'brands'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const batchesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f)) : []);
// An example batch written for another shipped look than its pack's own (one a brand of the pack can switch to in Settings, Looks).
const SHOWS_LOOK = { 'brands/pennyhive/batches/example-ledger.json': 'ledger' };
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

// Every design of a post, with its place: the post's own, or each page of a carousel.
const designsOf = (p) => (p.design?.template === 'carousel' ? (p.design.pages ?? []).map((d, i) => [`${p.id} page ${i + 1}`, d]) : [[p.id, p.design]]);

function checkBatch(file, brand) {
  const shown = SHOWS_LOOK[rel(file)];
  const look = shown ? { ...structuredClone(shippedLooks()[shown]), origin: `copy:shipped:${shown}` } : lookOfBrand(brand);
  const batch = read(file);
  for (const p of batch.posts) {
    if (p.design === undefined) continue;
    for (const [where, d] of designsOf(p)) assert.equal(d?.template, 'post', `${rel(file)} ${where}: drawn by a look, so its template is "post"`);
    assert.deepEqual(validateDesign(p.design, p.id, { series: Object.keys(brand.series ?? {}), look, emoji: brand.emoji === true }), [], `${rel(file)} ${p.id}`);
  }
}

test('a brand file that names no look draws with the shipped Clean look', () => {
  const look = lookOfBrand(read(path.join(ROOT, 'brands', 'demo', 'brand.json')));
  assert.equal(look?.id, 'clean');
  assert.equal(look.origin, 'copy:shipped:clean');
  const { origin: _a, ...shipped } = structuredClone(shippedLooks().clean);
  const { origin: _b, ...copy } = structuredClone(look);
  assert.deepEqual(copy, shipped);
});

for (const pack of PACKS) {
  test(`brands/${pack}: the brand file is valid and every example post is drawn by its look`, () => {
    const brand = read(path.join(ROOT, 'brands', pack, 'brand.json'));
    assert.deepEqual(validateBrand(brand), []);
    // no pack relies on the engine's code directions: it carries a look (or names none and draws with Clean)
    assert.ok(lookOfBrand(brand), `brands/${pack} draws with a look`);
    for (const file of batchesIn(path.join(ROOT, 'brands', pack, 'batches'))) checkBatch(file, brand);
  });
}

test('batches/: every example post is drawn by the demo pack\'s look', () => {
  const brand = read(path.join(ROOT, 'brands', 'demo', 'brand.json'));
  const files = batchesIn(path.join(ROOT, 'batches'));
  assert.ok(files.length >= 2);
  for (const file of files) checkBatch(file, brand);
});
