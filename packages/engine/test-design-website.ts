// node --test   (the brand file's keys: the colours and type a look reads are checked; the keys only the classic templates drew with
// (poster, dots, glow, phone, window, gradient, figure) are refused, as are radius, shadows, scale, font.tracking, font.leading, text.hair
// and surfaces.line, which nothing draws with; lint holds the feed's length guidance and nothing else; a pack whose
// style.direction names none of its looks is refused; and the dot map (map.json), which no design draws, is no longer read; no Chrome needed)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as brandModule from './lib/design/brand.ts';
import { brandCssVars, loadBrand, loadLook, validateBrand } from './lib/design/brand.ts';
import { ROOT, brandFile } from './lib/core.ts';
import { testBrandDir } from './testlib/brand.ts';

const has = (errs, frag) => errs.some((e) => e.includes(frag));
const GOOD = JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
const mod = (f) => { const b = structuredClone(GOOD); f(b); return validateBrand(b); };

test('brand file: the text colours and the type a look reads are checked', () => {
  assert.deepEqual(validateBrand(GOOD), []);
  assert.ok(has(mod((b) => { b.text.mutedInv = 'url(x)'; }), 'text.mutedInv'));
  assert.ok(has(mod((b) => { b.art = { silk: 'x.webp' }; }), 'art is no longer used'));
});

test('brand file: the keys only the classic templates drew with are refused, never dropped', () => {
  const CLASSIC = {
    poster: { headlineWeight: 600, tracking: -0.035, leading: 1.06, slabs: { myth: '#23365E', fact: '#E8EEF9' }, slabRadius: 28, texture: { alpha: 0.045, spacing: 9, angle: 135 } },
    dots: { size: 1, spacing: 24, alpha: 0.08 },
    glow: { opacity: 0.6, blur: 64, inset: 40 },
    phone: { refWidth: 300, fade: 56 },
    window: { refWidth: 560, bar: 32, dot: 8, dotGap: 6, padX: 12, titleGap: 12, titleSize: 10, titlePadX: 8, titlePadY: 2, tilt: { perspective: 1600, rotateY: -8, rotateX: 4 } },
    gradient: { sage: '#4A6FA5', teal: '#2F8FBF', mint: '#9CC3EE', gold: '#F0805F', amber: '#E8603C' },
    figure: { strong: 0.42, soft: 0.16, grid: 0.2 },
  };
  // the demo pack carries none of them
  for (const k of Object.keys(CLASSIC)) assert.equal(k in GOOD, false, `brands/demo/brand.json still has "${k}"`);
  // one refusal per key, each naming the key, also when its value is exactly what the classic templates once read
  assert.ok(has(mod((b) => { b.poster = CLASSIC.poster; }), '"poster" is no longer read'));
  assert.ok(has(mod((b) => { b.dots = CLASSIC.dots; }), '"dots" is no longer read'));
  assert.ok(has(mod((b) => { b.glow = CLASSIC.glow; }), '"glow" is no longer read'));
  assert.ok(has(mod((b) => { b.phone = CLASSIC.phone; }), '"phone" is no longer read'));
  assert.ok(has(mod((b) => { b.window = CLASSIC.window; }), '"window" is no longer read'));
  assert.ok(has(mod((b) => { b.gradient = CLASSIC.gradient; }), '"gradient" is no longer read'));
  assert.ok(has(mod((b) => { b.figure = CLASSIC.figure; }), '"figure" is no longer read'));
  // and the page carries none of the variables they made
  const vars = brandCssVars(loadBrand({ dir: testBrandDir() }));
  for (const v of ['--gr-1', '--dot', '--dot-r', '--grid-s', '--glow-o', '--fade', '--fig-strong', '--pw', '--p-track', '--slab-myth', '--r-slab', '--tex']) {
    assert.equal(new RegExp(`(^|;)${v}:`).test(vars), false, `${v} is still a page variable`);
  }
});

test('brand file: the shadows, radii, scale and type fields no look reads are refused, never dropped', () => {
  // the demo pack carries none of them
  for (const k of ['radius', 'shadows', 'scale']) assert.equal(k in GOOD, false, `brands/demo/brand.json still has "${k}"`);
  for (const k of ['tracking', 'leading']) assert.equal(k in GOOD.font, false, `brands/demo/brand.json still has font.${k}`);
  assert.equal('hair' in GOOD.text, false, 'brands/demo/brand.json still has text.hair');
  assert.equal('line' in GOOD.surfaces, false, 'brands/demo/brand.json still has surfaces.line');
  // one refusal per field, each naming it, also when its value is one the brand once carried
  const layer = { x: 0, y: 8, blur: 24, spread: 0, color: '#14213D', alpha: 0.1 };
  assert.ok(has(mod((b) => { b.radius = { card: 8 }; }), '"radius" is no longer read'));
  assert.ok(has(mod((b) => { b.shadows = { card: [layer] }; }), '"shadows" is no longer read'));
  assert.ok(has(mod((b) => { b.scale = 2; }), '"scale" is no longer read'));
  assert.ok(has(mod((b) => { b.font.tracking = -0.02; }), '"font.tracking" is no longer read'));
  assert.ok(has(mod((b) => { b.font.leading = 1.2; }), '"font.leading" is no longer read'));
  assert.ok(has(mod((b) => { b.text.hair = { color: '#14213D', alpha: 0.12 }; }), '"text.hair" is no longer read'));
  assert.ok(has(mod((b) => { b.surfaces.line = { color: '#14213D', alpha: 0.08 }; }), '"surfaces.line" is no longer read'));
  // the page carries none of the variables no stylesheet, template or primitive reads
  const vars = brandCssVars(loadBrand({ dir: testBrandDir() }));
  const unread = ['--r-btn', '--h-track', '--h-lead', '--r-card', '--shadow-card', '--ow', '--hair', '--line', '--body', '--muted', '--muted-inv', '--inv-body',
    '--gold-deep', '--panel', '--card', '--outline', '--pill', '--hw', '--aw', '--b-w', '--l-w', '--d-case', '--b-track', '--b-case', '--l-track', '--l-track-n', '--l-case'];
  for (const v of unread) assert.equal(new RegExp(`(^|;)${v}:`).test(vars), false, `${v} is still a page variable`);
  // and keeps the ones the page does read (brand.css, html.ts, runtime.ts, the look's font roles, the photo treatment's colours)
  for (const v of ['--g-light', '--ink', '--inv', '--gold', '--primary', '--logo-full', '--font', '--mono', '--display', '--label', '--h-scale', '--ph-k', '--ph-c', '--ph-lo', '--ph-hi']) {
    assert.ok(new RegExp(`(^|;)${v}:`).test(vars), `${v} is missing from the page`);
  }
});

test('brand file: lint holds the feed\'s length guidance and nothing else', () => {
  assert.deepEqual(GOOD.lint, { headlineMaxChars: { feed: 60 }, subMaxChars: { feed: 110 } });
  // the sizes other than feed are gone: a limit for one is refused, as is a key lint does not know
  assert.ok(has(mod((b) => { b.lint.headlineMaxChars.wide = 50; }), 'lint.headlineMaxChars has unknown entries (wide)'));
  assert.ok(has(mod((b) => { b.lint.subMaxChars.story = 90; }), 'lint.subMaxChars has unknown entries (story)'));
  assert.ok(has(mod((b) => { b.lint.captionMaxChars = { feed: 300 }; }), 'lint has unknown entries (captionMaxChars)'));
  // each limit is a whole number of characters, for feed
  for (const v of [undefined, 0, -5, 2.5, '60', 100000, null]) {
    assert.ok(has(mod((b) => { b.lint.headlineMaxChars.feed = v; }), 'lint.headlineMaxChars.feed must be a whole number'), String(v));
    assert.ok(has(mod((b) => { b.lint.subMaxChars.feed = v; }), 'lint.subMaxChars.feed must be a whole number'), String(v));
  }
  for (const bad of [[], 'x', null]) assert.ok(has(mod((b) => { b.lint = bad; }), 'lint must be an object'), JSON.stringify(bad));
  assert.ok(has(mod((b) => { b.lint.headlineMaxChars = [60]; }), 'lint.headlineMaxChars must be an object'));
  assert.ok(has(mod((b) => { delete b.lint.subMaxChars; }), 'lint.subMaxChars must be an object'));
});

test('a pack whose style.direction names none of its looks is refused', () => {
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(ROOT, 'out', 'test-website-direction-'));
  try {
    const file = path.join(dir, 'brand.json');
    // the demo pack has no looks of its own: a direction there names nothing that could draw a post
    fs.writeFileSync(file, JSON.stringify({ ...GOOD, style: { ...GOOD.style, direction: 'editorial' } }));
    assert.throws(() => loadBrand({ file }), /style\.direction must name one of the brand's own looks/);
    assert.equal(loadLook({ file }), null, 'no look draws it');
    // the same pack naming a look it has loads, and that look draws it
    const look = { ...JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/engine/lib/design/looks/clean.look.json'), 'utf8')), id: 'mine', origin: 'copy:shipped:clean' };
    fs.writeFileSync(file, JSON.stringify({ ...GOOD, looks: [look], style: { ...GOOD.style, direction: 'mine' } }));
    assert.equal(loadBrand({ file }).style.direction, 'mine');
    assert.equal(loadLook({ file }).id, 'mine');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a pack\'s map.json is no longer read: the loaded brand carries no map, and the engine has no map check', () => {
  assert.equal('map' in loadBrand({ dir: testBrandDir() }), false);
  assert.equal('mapProblems' in brandModule, false);
});
