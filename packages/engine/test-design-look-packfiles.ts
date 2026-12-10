// Files of a template pack in a look: a graphic that names a pack picture (pack:<sha256>) and a font role with source "pack". Validation (a pack
// file is drawn only when the brand lists it as the kind it is used as), the brand file's packFiles, a post's own design with the brand's pack files,
// the post spec's graphics, and the renderer: it reads a pack file only through the brand's list, by its sha, checks its bytes, embeds the font under
// a fixed alias that the glyph check reads, and refuses a page whose pack file is not there, naming the sha. The fixtures are made here at run time
// (a transparent PNG drawn by code, a copy of an OFL font of the engine's library) under out/, and removed after.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, ENGINE_DIR } from './lib/core.ts';
import { loadBrand, validateBrand } from './lib/design/brand.ts';
import { SIZES } from './lib/design/sizes.ts';
import { compositionGraphicRefs, compositionPackRefs, lookPackFiles, postCompositionProblems, validateLook, validateLooks } from './lib/design/look.ts';
import type { LookPackFile } from './lib/design/look.ts';
import { pictureUses, postCompositionGraphics, renderPostWithLook, shippedLooks } from './lib/design/directions/index.ts';
import { normaliseDesign, validateDesign } from './lib/design/spec.ts';
import { graphicsProblems } from './lib/design/post-spec.ts';
import { DesignError, preparePage, renderImage } from './lib/design/render.ts';
import { buildPage } from './lib/design/page.ts';
import { glyphProblems, pageFaces } from './lib/design/glyphs.ts';
import { Browser, findChrome } from './lib/design/chrome.ts';
import { pngBytes, decodePng } from './testlib/png.ts';
import { testBrandDir } from './testlib/brand.ts';

const clone = (v) => JSON.parse(JSON.stringify(v));
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- fixtures, built at run time under out/ (ignored by git) ----
const tmp = path.join(ROOT, 'out', `test-packfiles-${process.pid}`);
const filesDir = path.join(tmp, 'pack-files');
fs.mkdirSync(filesDir, { recursive: true });
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
// a transparent picture: a solid disc in a deep teal on nothing
const PICTURE = pngBytes(240, 240, (x, y) => ((x - 120) ** 2 + (y - 120) ** 2 < 100 ** 2 ? [20, 90, 100, 255] : [0, 0, 0, 0]), { alpha: true });
const OPAQUE = pngBytes(64, 64, () => [200, 120, 40]);
// an OFL font of the engine's own library (Archivo, a variable font from 100 to 900), copied as a pack would carry it
const FONT = fs.readFileSync(path.join(ENGINE_DIR, 'design', 'fonts', 'archivo', 'archivo-v25-normal-latin.woff2'));
const PIC_SHA = sha256(PICTURE), FONT_SHA = sha256(FONT), OPAQUE_SHA = sha256(OPAQUE);
const picFile = path.join(filesDir, `${PIC_SHA}.png`), fontFile = path.join(filesDir, `${FONT_SHA}.woff2`), opaqueFile = path.join(filesDir, `${OPAQUE_SHA}.png`);
const writeFixtures = () => { fs.writeFileSync(picFile, PICTURE); fs.writeFileSync(fontFile, FONT); fs.writeFileSync(opaqueFile, OPAQUE); };
writeFixtures();

type Entry = LookPackFile & { file: string };
const PACK_FILES: Entry[] = [
  { sha256: PIC_SHA, kind: 'picture', file: rel(picFile) },
  { sha256: FONT_SHA, kind: 'font', file: rel(fontFile), weights: [100, 900], style: 'normal' },
  { sha256: OPAQUE_SHA, kind: 'picture', file: rel(opaqueFile) },
];
const LIST: LookPackFile[] = PACK_FILES.map(({ sha256: s, kind, weights, style }) => ({ sha256: s, kind, ...(weights ? { weights } : {}), ...(style ? { style } : {}) }));
const PIC = `pack:${PIC_SHA}`, FONT_REF = `pack:${FONT_SHA}`;

// the shipped Clean look as a brand's copy, its statement compositions placing the pack picture, its display font the pack's
const CLEAN = shippedLooks().clean;
function packLook({ graphic = PIC, font = FONT_REF, weights = [600, 700], family = 'Pack Sans' } = {}) {
  const l = clone(CLEAN);
  l.id = 'clean-pack'; l.origin = 'copy:shipped:clean'; l.name = 'Clean with a pack';
  if (font) l.fonts.display = { source: 'pack', file: font, family, weights };
  if (graphic) for (const c of l.compositions) if (c.kind === 'statement') c.elements.push({ type: 'graphic', ref: graphic, at: 'bottom-right', size: 's' });
  return l;
}
const brandBase = loadBrand({ dir: testBrandDir() });
const brandFor = (look, packFiles = PACK_FILES) => ({ ...brandBase, looks: [look], style: { ...brandBase.style, direction: look.id }, ...(packFiles ? { packFiles } : {}) });
const SPEC = { template: 'post', kind: 'statement', variant: 0, name: 'pack-test', label: 'Workshop', headline: 'Bring your own *mugs* this week', sub: 'Our new pack draws this page.', sizes: ['feed'] };

// ---- validation ----
test('a pack picture in a graphic is refused without packFiles, passes when listed as a picture, and is refused as the wrong kind or unlisted', () => {
  const look = packLook({ font: null });
  const without = validateLook(look, 'look');
  assert.ok(without.length > 0 && without.every((m) => /template pack/.test(m)), without.join(' / '));
  assert.deepEqual(validateLook(look, 'look', { packFiles: LIST }), []);
  const asFont = validateLook(packLook({ font: null, graphic: FONT_REF }), 'look', { packFiles: LIST });
  assert.ok(asFont.some((m) => /names a pack font; this takes a picture/.test(m)), asFont.join(' / '));
  const other = `pack:${'a'.repeat(64)}`;
  const unlisted = validateLook(packLook({ font: null, graphic: other }), 'look', { packFiles: LIST });
  assert.ok(unlisted.some((m) => m.includes('does not carry') && m.includes(other)), unlisted.join(' / '));
  // a malformed ref is no pack ref: refused as neither a vault id nor a pack file
  for (const bad of ['pack:ABC', `pack:${PIC_SHA.toUpperCase()}`, `pack:${PIC_SHA}x`, `pack:../${PIC_SHA}`, `vault:${PIC_SHA}`]) {
    assert.ok(validateLook(packLook({ font: null, graphic: bad }), 'look', { packFiles: LIST }).some((m) => /graphic|ref/.test(m)), bad);
  }
});

test('a font role from the pack: listed as a font with the weights it uses; a picture, an unlisted file or a weight it lacks is refused', () => {
  assert.deepEqual(validateLook(packLook({ graphic: null }), 'look', { packFiles: LIST }), []);
  const without = validateLook(packLook({ graphic: null }), 'look');
  assert.ok(without.some((m) => /fonts\.display\.file .*template pack/.test(m)), without.join(' / '));
  const picture = validateLook(packLook({ graphic: null, font: PIC }), 'look', { packFiles: LIST });
  assert.ok(picture.some((m) => /fonts\.display\.file names a pack picture; this takes a font/.test(m)), picture.join(' / '));
  // a font file that covers only 400: the look's display weight 700 is refused, never faked
  const narrow: LookPackFile[] = LIST.map((f) => (f.kind === 'font' ? { ...f, weights: [400, 400] as const } : f));
  const heavy = validateLook(packLook({ graphic: null }), 'look', { packFiles: narrow });
  assert.ok(heavy.some((m) => /fonts\.display\.weights 600 is outside the weights the pack's font has \(400\)/.test(m)), heavy.join(' / '));
  // the type style's weight must be one the role lists
  const unlisted = validateLook(packLook({ graphic: null, weights: [400] }), 'look', { packFiles: LIST });
  assert.ok(unlisted.some((m) => /type\.display\.weight is 700, which fonts\.display\.weights does not list/.test(m)), unlisted.join(' / '));
  // an italic file cannot be a role's face
  const italic = validateLook(packLook({ graphic: null }), 'look', { packFiles: LIST.map((f): LookPackFile => (f.kind === 'font' ? { ...f, style: 'italic' } : f)) });
  assert.ok(italic.some((m) => /italic font/.test(m)), italic.join(' / '));
  // the pack form has exactly its four settings
  const extra = packLook({ graphic: null });
  extra.fonts.display.url = 'x';
  assert.ok(validateLook(extra, 'look', { packFiles: LIST }).some((m) => /"url" is not a setting/.test(m)));
});

test('the weight shift dial cannot carry a pack font past the weights its file has: the look is refused at validation, not at render', () => {
  // the file covers 400 to 700; the display role lists 600 and 700
  const mid: LookPackFile[] = LIST.map((f) => (f.kind === 'font' ? { ...f, weights: [400, 700] as const } : f));
  const shifted = (shift) => { const l = packLook({ graphic: null }); l.dials = { ...l.dials, weightShift: shift }; return l; };
  assert.deepEqual(validateLook(shifted(0), 'look', { packFiles: mid }), []);
  // lighter by 100 sets 500 and 600: inside
  assert.deepEqual(validateLook(shifted(-100), 'look', { packFiles: mid }), []);
  // heavier by 100 would set 800 (700 + 100), which the file does not have
  const heavier = validateLook(shifted(100), 'look', { packFiles: mid });
  assert.ok(heavier.some((m) => /dials\.weightShift 100 sets fonts\.display at 800, outside the weights the pack's font has \(400 to 700\)/.test(m)), heavier.join(' / '));
  assert.ok(!heavier.some((m) => /at 700/.test(m)), 'only the weights past the range are named');
  // a file from 600 to 900: lighter by 100 would set 500 (600 - 100)
  const heavyFile: LookPackFile[] = LIST.map((f) => (f.kind === 'font' ? { ...f, weights: [600, 900] as const } : f));
  const lighter = validateLook(shifted(-100), 'look', { packFiles: heavyFile });
  assert.ok(lighter.some((m) => /dials\.weightShift -100 sets fonts\.display at 500, outside the weights the pack's font has \(600 to 900\)/.test(m)), lighter.join(' / '));
  // a file from 100 to 900 takes a shift that stays inside it
  assert.deepEqual(validateLook(shifted(100), 'look', { packFiles: LIST }), []);
});

test('lookPackFiles lists the shas a look uses; compositionGraphicRefs keeps to vault ids and compositionPackRefs lists the pack pictures', () => {
  const look = packLook();
  assert.deepEqual(lookPackFiles(look), [FONT_SHA, PIC_SHA]);
  const st = look.compositions.find((c) => c.kind === 'statement');
  assert.deepEqual(compositionPackRefs(st), [PIC]);
  assert.deepEqual(compositionGraphicRefs(st), []);
  assert.deepEqual(lookPackFiles(CLEAN), []);
  // the picture uses the usage rules judge never see a pack file (template data, with no usage rules)
  const uses = pictureUses(look, SPEC, { packFiles: LIST });
  assert.ok(!uses.some((u) => u.ref === PIC || u.field.includes('pack:')), JSON.stringify(uses));
  assert.deepEqual(postCompositionGraphics(look, SPEC, { packFiles: LIST })?.refs, []);
  assert.equal(postCompositionGraphics(look, SPEC), null, 'without the brand\'s pack files the look cannot draw');
});

test('a post\'s own design with the brand\'s pack files: passes for a look with a pack display font; an unlisted pack picture is refused', () => {
  const look = packLook({ graphic: null });
  const own = clone(look.compositions.find((c) => c.kind === 'statement'));
  own.name = 'Own';
  assert.deepEqual(postCompositionProblems(own, look, 'statement', { packFiles: LIST }), []);
  assert.ok(postCompositionProblems(own, look, 'statement').length > 0, 'without packFiles the look itself is refused');
  const withPic = { ...clone(own), elements: [...clone(own.elements), { type: 'graphic', ref: PIC, at: 'bottom-right', size: 's' }] };
  assert.deepEqual(postCompositionProblems(withPic, look, 'statement', { packFiles: LIST }), []);
  const other = `pack:${'b'.repeat(64)}`;
  const unlisted = { ...clone(own), elements: [...clone(own.elements), { type: 'graphic', ref: other, at: 'bottom-right', size: 's' }] };
  const bad = postCompositionProblems(unlisted, look, 'statement', { packFiles: LIST });
  assert.ok(bad.some((m) => m.includes(other) && /does not carry/.test(m)), bad.join(' / '));
  // validateDesign passes the brand's pack files to the own-design check
  const design = { ...SPEC, composition: own };
  assert.deepEqual(validateDesign(design, 'design', { look, packFiles: LIST }), []);
  assert.ok(validateDesign({ ...SPEC, composition: unlisted }, 'design', { look, packFiles: LIST }).some((m) => m.includes(other)));
});

test('brand.json packFiles: well-formed entries pass and let the looks name them; a bad sha, kind, path or weight is refused', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, testBrandDir(), 'brand.json'), 'utf8'));
  const look = packLook();
  const ok = { ...raw, looks: [look], style: { ...(raw.style ?? {}), direction: look.id }, packFiles: PACK_FILES };
  assert.deepEqual(validateBrand(ok), []);
  const none = validateBrand({ ...ok, packFiles: undefined });
  assert.ok(none.some((m) => /template pack/.test(m)), 'without packFiles the brand\'s pack look is refused');
  const bad = (f, re) => { const e = validateBrand({ ...ok, packFiles: [f, ...PACK_FILES.slice(1)] }); assert.ok(e.some((m) => re.test(m)), `${JSON.stringify(f).slice(0, 120)}: ${e.join(' / ')}`); };
  const p0 = PACK_FILES[0];
  bad({ ...p0, sha256: 'x' }, /sha256 must be/);
  bad({ ...p0, kind: 'script' }, /kind must be picture or font/);
  bad({ ...p0, file: `/abs/pack-files/${PIC_SHA}.png` }, /\.file must be/);
  bad({ ...p0, file: `../outside/pack-files/${PIC_SHA}.png` }, /\.file must be/);
  bad({ ...p0, file: `${rel(tmp)}/other/${PIC_SHA}.png` }, /\.file must be/);
  bad({ ...p0, file: `${rel(filesDir)}/${'c'.repeat(64)}.png` }, /\.file must be/);
  bad({ ...p0, file: `${rel(filesDir)}/${PIC_SHA}.svg` }, /\.file must be/);
  // a pack picture is a transparent PNG or WebP: a JPEG is refused by the brand file already
  bad({ ...p0, file: `${rel(filesDir)}/${PIC_SHA}.jpg` }, /\.file must be/);
  bad({ ...p0, file: `${rel(filesDir)}/${PIC_SHA}.woff2` }, /\.file must be/);
  bad({ ...p0, weights: [400, 700] }, /weights must be, for a font/);
  bad({ ...p0, extra: 1 }, /unknown entries/);
  const dup = validateBrand({ ...ok, packFiles: [...PACK_FILES, PACK_FILES[0]] });
  assert.ok(dup.some((m) => /same file twice/.test(m)));
  assert.ok(validateBrand({ ...ok, packFiles: 'x' }).some((m) => /packFiles must be a list/.test(m)));
  // the shapes Task 1's pack entries carry (with a name, licence and source) are not brand.json entries: only the five keys are
  assert.ok(validateLooks([look], 'looks', { packFiles: PACK_FILES.map((f) => ({ ...f, name: 'x', licence: 'OFL-1.1' })) }).length === 0, 'validateLook reads only sha256, kind, weights and style');
});

test('the post spec\'s graphics may list a pack picture (to say it is recolourable); other refs are refused as before', () => {
  assert.deepEqual(graphicsProblems([{ ref: PIC, image: rel(picFile), tintable: true }], 'design'), []);
  assert.ok(graphicsProblems([{ ref: 'pack:xyz', image: rel(picFile) }], 'design').length > 0);
});

// ---- the page, without Chrome ----
const job = (spec = SPEC) => ({ spec: normaliseDesign(spec), sizeName: 'feed' });
test('the page embeds the pack picture through ctx.image and the font under VF Pack 1; the font\'s name and file path never reach the page', () => {
  const look = packLook({ family: 'Evil"</style><script>x()</script>' });
  assert.deepEqual(validateLook(look, 'look', { packFiles: LIST }), []);
  const brand = brandFor(look);
  const { S, out } = preparePage(brand, job());
  const html = buildPage({ brand, size: S, ...out });
  assert.ok(html.includes(`data:image/png;base64,${PICTURE.toString('base64')}`), 'the pack picture is embedded');
  assert.ok(/@font-face\{font-family:"VF Pack 1";src:url\("data:font\/woff2;base64,[A-Za-z0-9+/=]+"\) format\("woff2"\);font-weight:100 900;font-style:normal\}/.test(html), 'the pack font face');
  assert.ok(html.includes("--f-display:'VF Pack 1',"), 'the display stack names the alias');
  assert.ok(!html.includes('Evil') && !html.includes('<script>x()') && !html.includes(rel(filesDir)), 'no name or path of the pack is written into the page');
  assert.ok(out.post.fonts.some((f) => f.family === 'VF Pack 1' && f.file === FONT_REF && f.subset === 'pack'));
  // the glyph check reads the pack font's own character map: Archivo draws the latin words; a character it lacks is reported
  const face = pageFaces(html).find((f) => f.family === 'vf pack 1');
  assert.ok(face && Array.isArray(face.cps), 'the glyph check read the pack font\'s character map');
  assert.deepEqual(glyphProblems([{ stack: "'VF Pack 1', sans-serif", style: 'normal', chars: 'Bring your own mugs', role: 'headline' }], html), []);
  assert.equal(glyphProblems([{ stack: "'VF Pack 1', sans-serif", style: 'normal', chars: 'א', role: 'headline' }], html).length, 1, 'a Hebrew letter Archivo lacks');
});

test('the renderer refuses, naming the sha, a pack file that is missing, unlisted, changed or of the wrong type; never a fallback', () => {
  const look = packLook();
  const refuse = (brand, re, spec = SPEC) => assert.throws(() => preparePage(brand, job(spec)), (e) => e instanceof DesignError && re.test(e.message), String(re));
  try {
    fs.rmSync(fontFile);
    refuse(brandFor(look), new RegExp(`pack file ${FONT_SHA} is missing`));
    writeFixtures();
    fs.rmSync(picFile);
    refuse(brandFor(look), new RegExp(`pack file ${PIC_SHA} is missing`));
    writeFixtures();
    // bytes that no longer match the sha
    fs.writeFileSync(picFile, OPAQUE);
    refuse(brandFor(look), new RegExp(`pack file ${PIC_SHA} does not match its sha256`));
    writeFixtures();
    // a brand whose packFiles do not list the file: the look itself is refused (validateLook), naming the ref
    assert.throws(() => preparePage(brandFor(look, PACK_FILES.filter((f) => f.kind === 'font')), job()), (e) => e instanceof DesignError && e.message.includes(PIC));
    // a font far larger than a font should be (it is embedded in the page as base64) is refused before it is hashed
    const big = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(5 * 1024 * 1024)]), bigSha = sha256(big), bigFile = path.join(filesDir, `${bigSha}.woff2`);
    fs.writeFileSync(bigFile, big);
    try {
      const bigLook = packLook({ graphic: null, font: `pack:${bigSha}` });
      refuse(brandFor(bigLook, [...PACK_FILES, { sha256: bigSha, kind: 'font', file: rel(bigFile), weights: [100, 900] }]), new RegExp(`pack file ${bigSha} is too large`));
    } finally { fs.rmSync(bigFile, { force: true }); }
    // a picture without transparency cannot be a graphic
    refuse(brandFor(packLook({ graphic: `pack:${OPAQUE_SHA}` })), new RegExp(`pack picture ${OPAQUE_SHA} has no transparency`));
    // a link out of the repository is not followed
    fs.rmSync(picFile);
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-packfiles-'));
    fs.writeFileSync(path.join(outsideDir, 'x.png'), PICTURE);
    fs.symlinkSync(path.join(outsideDir, 'x.png'), picFile);
    try { refuse(brandFor(look), new RegExp(`pack file ${PIC_SHA} is outside the repository`)); } finally { fs.rmSync(outsideDir, { recursive: true, force: true }); }
  } finally { fs.rmSync(picFile, { force: true }); writeFixtures(); }
});

// ---- Chrome: one render at a time ----
const chrome = findChrome();
const skip = chrome ? false : 'Google Chrome was not found';
let browser;
test.before(async () => { if (chrome) browser = await Browser.launch({ chromePath: chrome }); });
test.after(() => { browser?.close(); });

test('Chrome: the Clean statement with a pack graphic and a pack display font draws and passes every check; a removed file fails clearly', { skip }, async () => {
  const look = packLook();
  const outFile = path.join(tmp, 'statement.png');
  const r = await renderImage(browser, brandFor(look), { ...job(), outFile }, { tmpDir: path.join(tmp, 't') });
  assert.ok(fs.existsSync(outFile));
  assert.ok(r.post.fonts.some((f) => f.family === 'VF Pack 1'), JSON.stringify(r.post.fonts));
  // the teal disc of the pack picture is on the page, in the bottom right
  const png = decodePng(fs.readFileSync(outFile));
  let teal = 0;
  for (let y = 900; y < 1350; y += 4) for (let x = 700; x < 1080; x += 4) { const o = (y * png.w + x) * 4; if (Math.abs(png.data[o] - 20) < 12 && Math.abs(png.data[o + 1] - 90) < 12 && Math.abs(png.data[o + 2] - 100) < 12) teal++; }
  assert.ok(teal > 200, `the pack picture is drawn (${teal} samples)`);
  // the headline is set in the pack's font: the same page with the brand's display font sets it differently
  const brandFont = path.join(tmp, 'brand-font.png');
  await renderImage(browser, brandFor(packLook({ font: null })), { ...job(), outFile: brandFont }, { tmpDir: path.join(tmp, 't') });
  const other = decodePng(fs.readFileSync(brandFont));
  let differ = 0;
  for (let y = 480; y < 960; y += 2) for (let x = 72; x < 1008; x += 2) { const o = (y * png.w + x) * 4; if (Math.abs(png.data[o] - other.data[o]) > 60) differ++; }
  assert.ok(differ > 2000, `the headline's letters differ from the brand font's (${differ} samples)`);
  fs.rmSync(fontFile);
  try {
    await assert.rejects(renderImage(browser, brandFor(look), { ...job(), outFile: path.join(tmp, 'gone.png') }, { tmpDir: path.join(tmp, 't') }), (e) => e instanceof DesignError && e.message.includes(FONT_SHA));
  } finally { writeFixtures(); }
});

test('renderPostWithLook reads the brand\'s pack files from ctx.brand', () => {
  const look = packLook();
  const brand = brandFor(look);
  const pics = new Map();
  const ctx = { size: SIZES.feed, brand, image: (p) => { pics.set(p, true); return 'data:image/png;base64,iVBORw0KGgo='; }, imageSize: () => ({ w: 240, h: 240 }) };
  const out = renderPostWithLook(look, normaliseDesign(SPEC), ctx);
  assert.ok(pics.has(PIC), 'the graphic asked ctx.image for its pack ref');
  assert.ok(out.css.includes('VF Pack 1'));
  assert.throws(() => renderPostWithLook(look, normaliseDesign(SPEC), { ...ctx, brand: { ...brand, packFiles: undefined } }), /template pack/);
});
