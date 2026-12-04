// node --test   (the brand file's website tokens of 2026-11-20 (gradient, glow, dots, fade, type and poster), which validateBrand still
// checks; and the dot map (map.json), which no design draws, is no longer read; no Chrome needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as brandModule from './lib/design/brand.mjs';
import { loadBrand, validateBrand } from './lib/design/brand.mjs';
import { brandFile } from './lib/core.mjs';

const has = (errs, frag) => errs.some((e) => e.includes(frag));

test('brand file: the gradient, glow, dots, fade, type and poster tokens are checked', () => {
  const good = JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
  assert.deepEqual(validateBrand(good), []);
  const mod = (f) => { const b = structuredClone(good); f(b); return validateBrand(b); };
  assert.ok(has(mod((b) => { b.gradient.teal = 'red;}</style>'; }), 'gradient.teal'));
  assert.ok(has(mod((b) => { b.gradient.extra = '#000000'; }), 'unknown entries'));
  assert.ok(has(mod((b) => { b.text.mutedInv = 'url(x)'; }), 'text.mutedInv'));
  assert.ok(has(mod((b) => { b.dots.alpha = 2; }), 'dots.alpha') && has(mod((b) => { b.dots.spacing = '24px'; }), 'dots.spacing'));
  assert.ok(has(mod((b) => { b.glow.blur = -1; }), 'glow.blur') && has(mod((b) => { b.phone.fade = 'x'; }), 'phone.fade'));
  assert.ok(has(mod((b) => { b.font.leading = '1.2;x'; }), 'font.leading') && has(mod((b) => { b.font.tracking = 1; }), 'font.tracking'));
  assert.ok(has(mod((b) => { b.art = { silk: 'x.webp' }; }), 'art is no longer used'));
  assert.ok(has(mod((b) => { b.poster.slabs.myth = 'red'; }), 'poster.slabs.myth') && has(mod((b) => { b.poster.texture.alpha = 1; }), 'poster.texture.alpha'));
  assert.ok(has(mod((b) => { b.poster.headlineWeight = '600;x'; }), 'poster.headlineWeight') && has(mod((b) => { b.poster.slabRadius = -1; }), 'poster.slabRadius'));
  assert.ok(has(mod((b) => { delete b.poster; }), '"poster" is missing'));
  assert.deepEqual(Object.values(good.gradient), ['#4A6FA5', '#2F8FBF', '#9CC3EE', '#F0805F', '#E8603C']); // the website's --g-1 ... --g-5
});

test('a pack\'s map.json is no longer read: the loaded brand carries no map, and the engine has no map check', () => {
  assert.equal('map' in loadBrand(), false);
  assert.equal('mapProblems' in brandModule, false);
});
