// node --test   The brand folder is chosen per call: nothing in the library reads BRAND_DIR, so one process can work for several brands.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/core.ts';
import { loadBrand, loadDirection, loadEmoji, loadLook } from './lib/design/brand.ts';
import { designBlockProblems, designGraphicNeeds, designScreenNeeds, renderDesignBlock } from './lib/design-render.ts';
import { validateBatch } from './lib/batch.ts';

// Runs fn with BRAND_DIR pointing at the demo pack, so a library that still read it would answer with the demo brand.
function withDemoInEnv(fn) {
  const prev = process.env.BRAND_DIR;
  process.env.BRAND_DIR = 'brands/demo';
  try { return fn(); } finally { if (prev === undefined) delete process.env.BRAND_DIR; else process.env.BRAND_DIR = prev; }
}

// A statement in the look's third variant: Tallyho's Loud look has three statement variants, the demo's Clean look two.
const third = { template: 'post', kind: 'statement', variant: 2, headline: 'Small steps add up' };

test('loadBrand reads the folder the call names, not BRAND_DIR', () => withDemoInEnv(() => {
  assert.equal(loadBrand({ dir: 'brands/pennyhive' }).name, 'Pennyhive');
  assert.equal(loadBrand({ dir: 'brands/demo' }).name, JSON.parse(fs.readFileSync(path.join(ROOT, 'brands/demo/brand.json'), 'utf8')).name);
  assert.equal(loadLook({ dir: 'brands/tallyho' }).id, 'loud');
  assert.equal(loadLook({ dir: 'brands/pennyhive' }).id, 'retail');
  assert.equal(loadDirection({ dir: 'brands/pennyhive' }), 'retail');
}));

test('a brand loader given neither a folder nor a file throws: there is no default brand', () => withDemoInEnv(() => {
  for (const load of [loadBrand, loadLook, loadDirection, loadEmoji]) {
    assert.throws(() => load(), /brand folder \(dir\) or its brand.json \(file\)/, load.name);
    assert.throws(() => load({ root: ROOT }), /brand folder \(dir\) or its brand.json \(file\)/, load.name);
  }
}));

test('the brand folder must stay inside the repository', () => {
  for (const bad of ['..', '../elsewhere', '/etc', '', '  ']) assert.throws(() => loadBrand({ dir: bad }), /brand folder/, bad);
});

test('designBlockProblems judges against the look of the brand folder it is given', () => withDemoInEnv(() => {
  assert.deepEqual(designBlockProblems(third, { brandDir: 'brands/tallyho' }), []);
  assert.match(designBlockProblems(third, { brandDir: 'brands/demo' }).join(' '), /variant/);
  assert.throws(() => designBlockProblems(third), /brand folder/);
  assert.throws(() => designGraphicNeeds(third), /brand folder/);
  assert.throws(() => designScreenNeeds(third), /brand folder/);
}));

// Tallyho turns emoji on for its images (brand.json "emoji": true); the demo brand does not.
test('validateBatch holds the designs to the brand folder it is given, and needs one', () => withDemoInEnv(() => {
  const batch = { name: 'b', timezone: 'UTC', defaultTime: '09:00', mediaRoot: 'media/b', defaultNetworks: ['instagram'], posts: [{ id: 'p1', date: '2026-12-10', caption: 'Hello', design: { template: 'post', kind: 'statement', headline: 'Small steps add up 🎉' } }] };
  assert.deepEqual(validateBatch(batch, { brandDir: 'brands/tallyho' }).errors, []);
  assert.match(validateBatch(batch, { brandDir: 'brands/demo' }).errors.join(' '), /emoji/);
  assert.throws(() => validateBatch(batch), /brandDir/);
}));

test('renderDesignBlock without a brand folder throws before it draws anything', () => withDemoInEnv(async () => {
  await assert.rejects(renderDesignBlock({ design: third, postId: 'p', outDir: 'out/test-brand-dir-per-call' }), /brand folder/);
}));

// The library reads no brand of its own: only core.ts (for the command-line tools and the tests) knows BRAND_DIR.
test('no library file except core.ts reads BRAND_DIR or calls brandDir()', () => {
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|mjs|js)$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const offenders = [...files(path.join(ROOT, 'packages/engine/lib')), ...files(path.join(ROOT, 'packages/ai/src'))]
    .filter((f) => path.relative(ROOT, f) !== path.join('packages', 'engine', 'lib', 'core.ts'))
    .filter((f) => /BRAND_DIR|brandDir\(|brandFile\(/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(ROOT, f));
  assert.deepEqual(offenders, []);
});
