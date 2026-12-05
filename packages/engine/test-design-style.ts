// node --test   (the style layer: brand.json `style`, the colour roles, the type roles and the ground names, old and new. A look draws
// every post; what the brand's style block still says is each type role's weight, the photo treatment, the logo's place and which of
// its looks draws (style.direction). The keys only the classic templates read are refused.)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, brandFile } from './lib/core.ts';
import { brandCssVars, canonicalGrounds, loadBrand, normaliseBrand, resolveStyle, roleWeights, styleClasses, styleProblems, validateBrand } from './lib/design/brand.ts';
import { renderPost } from './lib/design/directions/index.ts';
import { buildPage } from './lib/design/page.ts';
import { SIZES } from './lib/design/sizes.ts';
import { GROUND_ALIASES, GROUND_NAMES, STYLE_DEFAULTS, groundName, isDarkColour } from './lib/design/tokens.ts';
import { testBrandDir } from './testlib/brand.ts';

const RAW = JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';
const brand = loadBrand({ dir: testBrandDir() });
const withStyle = (style, extra = {}) => ({ ...brand, ...normaliseBrand({ ...RAW, ...extra, style }) });
// A page of the shipped Clean look (the demo pack names no look) for brand `b`.
const page = (b, spec) => buildPage({ brand: b, size: SIZES.feed, ...renderPost({ template: 'post', ...spec }, { size: SIZES.feed, brand: b, image: () => PIXEL, imageSize: () => ({ w: 1640, h: 1025 }) }) });

const FULL = {
  type: { display: { weight: 800 }, body: { weight: 400 }, label: { weight: 600 } },
  photo: { treatment: 'duotone', strength: 0.6, colour: 'primary', shadows: 'dark', highlights: 'warm' },
  logo: 'bottom-right',
};

test('ground names: the neutral names, and the older names read as the same grounds everywhere', () => {
  assert.deepEqual(GROUND_NAMES, ['light', 'soft', 'cool', 'warm', 'dark', 'deep']);
  for (const [old, now] of Object.entries(GROUND_ALIASES)) assert.equal(groundName(old), now);
  for (const g of GROUND_NAMES) assert.equal(groundName(g), g);
  for (const bad of ['paper', '__proto__', 'constructor', 'toString', '', null, 5, 'Light', 'ink;x']) assert.equal(groundName(bad), null, String(bad));
  // a brand pack written with the older ground names loads into the same brand
  const old = structuredClone(RAW);
  old.grounds = Object.fromEntries(Object.entries(RAW.grounds).map(([k, v]) => [Object.keys(GROUND_ALIASES).find((a) => GROUND_ALIASES[a] === k) ?? k, v]));
  assert.ok('white' in old.grounds && 'gold-pale' in old.grounds);
  assert.deepEqual(validateBrand(old), []);
  const a = normaliseBrand(old), b = normaliseBrand(RAW);
  assert.deepEqual(a.grounds, b.grounds);
  assert.equal(brandCssVars({ ...brand, ...a }), brandCssVars(brand));
  assert.deepEqual(canonicalGrounds({ white: '#FFFFFF', deep: '#000000' }), { light: '#FFFFFF', deep: '#000000' });
});

test('which grounds are dark is worked out from their colours, so any ground can be dark or saturated', () => {
  assert.deepEqual(brand.darkGrounds, ['dark', 'deep']);
  assert.equal(isDarkColour('#000000'), true);
  assert.equal(isDarkColour('#FFFFFF'), false);
  assert.equal(isDarkColour('#E8EEF9'), false);
  assert.equal(isDarkColour('#1C2D52'), true);
  const neon = withStyle(undefined, { grounds: { light: '#0A0A0A', soft: '#111111', cool: '#00FF85', warm: '#FF2EC4', dark: '#000000', deep: '#151515' } });
  assert.deepEqual(neon.darkGrounds, ['light', 'soft', 'dark', 'deep']);
  // the page's grounds follow the brand's colours, a dark light ground included
  assert.ok(brandCssVars(neon).includes('--g-light:#0A0A0A'));
});

test('style block: every field is checked against its list or range, and unknown fields, the classic templates\' keys among them, are refused', () => {
  assert.deepEqual(styleProblems(undefined), []);
  assert.deepEqual(styleProblems({}), []);
  assert.deepEqual(styleProblems(FULL), []);
  assert.deepEqual(styleProblems({ photo: { treatment: 'tint', colour: 'warm' } }), []);
  const bad = [
    [[], 'style must be an object'], [{ css: 'body{}' }, 'unknown entries (css)'],
    [{ type: 'big' }, 'type must be an object'], [{ type: { headline: {} } }, 'unknown entries (headline)'],
    [{ type: { body: { weight: 450.5 } } }, 'body.weight must be a whole number from 100 to 900'],
    [{ type: { display: { weight: 1000 } } }, 'display.weight must be a whole number'],
    [{ type: { display: { family: 'Comic' } } }, 'unknown entries (family)'],
    // what only the classic templates read: refused, never ignored
    [{ type: { display: { case: 'upper' } } }, 'unknown entries (case)'], [{ type: { label: { tracking: 0.01 } } }, 'unknown entries (tracking)'],
    [{ type: { scale: 1.1 } }, 'unknown entries (scale)'], [{ type: { accent: 'none' } }, 'unknown entries (accent)'],
    [{ surface: 'flat' }, 'unknown entries (surface)'], [{ decoration: { kind: 'grid' } }, 'unknown entries (decoration)'], [{ footer: 'pill' }, 'unknown entries (footer)'],
    [{ photo: { treatment: 'sepia' } }, 'photo.treatment must be one of none, tint, duotone, overlay'],
    [{ photo: { colour: '#FF0000' } }, 'photo.colour must be one of'], [{ photo: { shadows: 'var(--x)' } }, 'photo.shadows must be one of'],
    [{ photo: { strength: 2 } }, 'photo.strength must be a number from 0 to 1'],
    [{ logo: 'centre' }, 'logo must be one of auto, top-left, top-right, bottom-left, bottom-right'],
    [{ direction: 'editorial' }, 'direction must name one of the brand\'s own looks'],
  ];
  for (const [s, frag] of bad) {
    const p = styleProblems(s);
    assert.ok(p.some((e) => e.includes(frag)), `${JSON.stringify(s)} -> ${frag} (got ${p.join(' | ')})`);
  }
  // the whole brand file is checked with it
  assert.ok(validateBrand({ ...RAW, style: { surface: 'glass' } }).some((e) => e.includes('brand.json: style has unknown entries (surface)')));
  assert.deepEqual(validateBrand({ ...RAW, style: FULL }), []);
});

test('the defaults: a brand without a style block resolves to the defaults, and its page carries no style class', () => {
  assert.deepEqual(resolveStyle(undefined), JSON.parse(JSON.stringify(STYLE_DEFAULTS)));
  assert.equal(styleClasses(brand), '');
  const vars = brandCssVars(brand);
  for (const t of ["--display:'Inter'", "--label:'IBM Plex Mono'", '--inv:#FFFFFF']) assert.ok(vars.includes(t), t);
  assert.deepEqual(roleWeights(brand), { sans: [400, 500, 600, 800], display: [300, 400, 600, 800], label: [500], mono: [400, 500] });
  assert.equal(/<html lang="en"(?: class="([^"]*)")?/.exec(page(brand, { kind: 'statement', headline: 'a *b*' }))[1] ?? '', '');
});

test('colour roles: the inverse text colour and the outline colour can be set, and default to the light ground and the ink', () => {
  assert.equal(brand.text.inverse, brand.grounds.light);
  assert.equal(brand.surfaces.outline, brand.text.ink);
  const b = withStyle(undefined, { text: { ...RAW.text, inverse: '#FFF4E0' }, surfaces: { ...RAW.surfaces, outline: '#FF2EC4' } });
  const vars = brandCssVars(b);
  assert.ok(vars.includes('--inv:#FFF4E0'), vars);
  assert.equal(b.surfaces.outline, '#FF2EC4');
  for (const [k, v] of [['text', 'inverse'], ['surfaces', 'outline']]) {
    assert.ok(validateBrand({ ...RAW, [k]: { ...RAW[k], [v]: 'red;}</style>' } }).some((e) => e.includes(`${k}.${v} must be a #rrggbb`)), v);
  }
});

test('type roles: the weights reach the embedded fonts as checked values, and display and label fonts of their own are checked', () => {
  const w = roleWeights(withStyle(FULL));
  for (const [role, v] of [['display', 800], ['display', 500], ['sans', 400], ['label', 600]] as const) assert.ok(w[role].includes(v), `${role} ${v}`);
  // fonts: a display and a label family, each with its own files (or the sans or mono by name)
  const files = [...RAW.font.files, { role: 'display', weight: '400 900', file: 'design/fonts/inter-v20-latin.woff2', range: 'U+0000-00FF' }];
  assert.deepEqual(validateBrand({ ...RAW, font: { ...RAW.font, display: 'Brand Display', files } }), []);
  assert.deepEqual(validateBrand({ ...RAW, font: { ...RAW.font, label: 'Inter' } }), [], 'labels in the sans');
  assert.ok(validateBrand({ ...RAW, font: { ...RAW.font, display: 'Nowhere Sans' } }).some((e) => e.includes('font.display names "Nowhere Sans", which has no font files')));
  assert.ok(validateBrand({ ...RAW, font: { ...RAW.font, label: "x';}</style>" } }).some((e) => e.includes('font.label may only use')));
  assert.ok(validateBrand({ ...RAW, font: { ...RAW.font, files } }).some((e) => e.includes('is a display font, but font.display names no family')));
  assert.ok(validateBrand({ ...RAW, font: { ...RAW.font, files: [{ ...files[0], role: 'heading' }] } }).some((e) => e.includes('role must be one of sans, mono, display, label')));
  const pack = path.join(ROOT, 'out', 'test-style-fonts');
  fs.rmSync(pack, { recursive: true, force: true });
  fs.mkdirSync(pack, { recursive: true });
  try {
    fs.writeFileSync(path.join(pack, 'brand.json'), JSON.stringify({ ...RAW, font: { ...RAW.font, display: 'Brand Display', label: 'Inter', files } }));
    const loaded = loadBrand({ file: path.join(pack, 'brand.json') });
    assert.deepEqual([...new Set(loaded.fontFaces.map((f) => `${f.role}:${f.family}`))], ['sans:Inter', 'mono:IBM Plex Mono', 'display:Brand Display']);
    const v = brandCssVars(loaded);
    assert.ok(v.includes("--display:'Brand Display'") && v.includes("--label:'Inter'"), v);
  } finally { fs.rmSync(pack, { recursive: true, force: true }); }
});

test('photo treatment: a class on the page and brand colour variables, never a value as written', () => {
  for (const [t, c] of [['tint', 'st-ph-tint'], ['duotone', 'st-ph-duotone'], ['overlay', 'st-ph-overlay']]) {
    const b = withStyle({ photo: { treatment: t, colour: 'accent', shadows: 'deep', highlights: 'cool', strength: 0.35 } });
    assert.equal(styleClasses(b), c);
    assert.ok(brandCssVars(b).includes('--ph-k:0.35;--ph-c:var(--gold);--ph-lo:var(--g-deep);--ph-hi:var(--g-cool)'), t);
  }
  assert.equal(styleClasses(brand), '');
});

test('style values never reach the page as they are: unchecked hostile values map to nothing', () => {
  const evil = '"></style><script>window.__pwn=1</script>';
  const raw = { ...RAW, style: { type: { display: { weight: evil }, label: { weight: evil } }, photo: { treatment: evil, colour: evil, shadows: evil, highlights: evil, strength: evil }, logo: evil, direction: evil } };
  assert.ok(validateBrand(raw).length >= 7, 'validateBrand refuses every one of them');
  // even if a caller skipped the check, the tables only ever give their own names
  const b = { ...brand, ...normaliseBrand({ ...raw, style: { ...raw.style, direction: undefined } }) };
  assert.ok(!brandCssVars(b).includes('__pwn') && !styleClasses(b).includes('__pwn'));
  const h = page(b, { kind: 'statement', headline: 'h' }) + page(b, { kind: 'photo', headline: 'h', image: 'a.jpg' });
  assert.ok(!h.includes('__pwn'), 'no hostile style value in any page');
  assert.equal((h.match(/<script/g) ?? []).length, 2);
});
