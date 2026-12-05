// designRuleUses (lib/design-render.ts): what the app's usage rules judge in a stored design block, read with the brand's look: per post
// page, the look's composition that draws it and each picture's placement, and the texts the image shows. No Chrome.
import './testlib/network-guard.ts'; // first: guards a focused run too
import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { designRuleUses, designRuleUsesMany } from './lib/design-render.ts';
import { loadLook } from './lib/design/brand.ts';
import { normaliseDesign } from './lib/design/spec.ts';
import { pictureUses, usedComposition } from './lib/design/directions/index.ts';
import { testBrandDir } from './testlib/brand.ts';

const brandDir = testBrandDir();
const look = loadLook({ dir: brandDir });
const PHOTO = { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/cocoa-pods.jpg' };
const STATEMENT = { template: 'post', kind: 'statement', headline: 'Fresh bread, *every morning*' };

test('a post: the composition and the pictures are the ones usedComposition and pictureUses give, with its texts', () => {
  const out = designRuleUses(PHOTO, { brandDir });
  const spec = normaliseDesign(PHOTO);
  assert.equal(out.pages.length, 1);
  assert.equal(out.pages[0].page, null);
  assert.deepEqual(out.pages[0].composition, usedComposition(look, spec));
  assert.ok(out.pages[0].composition, 'the brand look draws a photo post');
  assert.deepEqual(out.pages[0].pictures, pictureUses(look, spec));
  assert.ok(out.pages[0].pictures.some((p) => p.field === 'image' && p.placement !== null));
  assert.deepEqual(out.texts, ['Every euro, *on record*']);
});

test('a carousel of posts: one entry per post page, numbered from 0, texts of every page', () => {
  const design = { template: 'carousel', pages: [STATEMENT, { ...PHOTO, headline: 'Second page' }] };
  const out = designRuleUses(design, { brandDir });
  assert.deepEqual(out.pages.map((p) => p.page), [0, 1]);
  assert.equal(out.pages[0].composition?.kind, 'statement');
  assert.equal(out.pages[1].composition?.kind, 'photo');
  assert.deepEqual(out.texts, ['Fresh bread, *every morning*', 'Second page']);
});

test('a design that is not a post has nothing to judge; a missing brand folder is refused', () => {
  assert.deepEqual(designRuleUses({ template: 'nonsense' }, { brandDir }), { pages: [], texts: [] });
  assert.throws(() => designRuleUses(PHOTO, {}), /brand folder/);
});

test('with no look to draw with, the composition is null and every picture has no placement (the rules refuse them)', () => {
  const out = designRuleUses(PHOTO, { brandDir: 'brands/no-such-pack' });
  assert.equal(out.pages[0].composition, null);
  assert.deepEqual(out.pages[0].pictures.map((p) => p.placement), [null]);
});

test('many designs: the same answer as one at a time, with brand.json read once for the whole list', (t) => {
  const designs = [PHOTO, STATEMENT, { template: 'nonsense' }, { template: 'carousel', pages: [STATEMENT, PHOTO] }, PHOTO];
  const one = designs.map((d) => designRuleUses(d, { brandDir }));
  const reads = t.mock.method(fs, 'readFileSync');
  const many = designRuleUsesMany(designs, { brandDir });
  const brandReads = reads.mock.calls.filter((c) => String(c.arguments[0]).endsWith('brand.json')).length;
  reads.mock.restore();
  assert.deepEqual(many, one);
  assert.equal(brandReads, 1);
  assert.throws(() => designRuleUsesMany(designs, {}), /brand folder/);
});
