// Picture placements (lib/design/placements.ts) and the composition that draws a post (directions/index.ts usedComposition, pictureUses).
// A usage rule says where a vault picture may be drawn (main, background, element) and which designs may draw a post; the engine names both
// from the same choice the renderer makes. No Chrome: the page's HTML is built, never shot.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBrand } from './lib/design/brand.ts';
import { SIZES } from './lib/design/sizes.ts';
import { ELEMENTS, ELEMENT_TYPES, PICTURE_DRAWS, PICTURE_SOURCES, PRIMITIVES } from './lib/design/look-elements.ts';
import { PLACEMENTS, compositionPictureUses, placeFillsPage } from './lib/design/placements.ts';
import { pictureUses, postCompositionDevice, postCompositionGraphics, renderPostWithLook, resolveLook, shippedLooks, usedComposition } from './lib/design/directions/index.ts';
import { specHas } from './lib/design/directions/kit.ts';
import { validateLook } from './lib/design/look.ts';
import { DesignError } from './lib/design/errors.ts';
import { testBrandDir } from './testlib/brand.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const clone = (v) => JSON.parse(JSON.stringify(v));
const brand = loadBrand({ dir: testBrandDir() });
const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';
const ctx = { size: SIZES.feed, brand, image: () => PIXEL, imageSize: () => ({ w: 1200, h: 1500 }) };
const ID1 = '0f8fad5b-d9cb-469f-a165-70867728950e', ID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7', ID3 = 'a3bb189e-8bf9-4888-9912-ace4e6543002';
const GRAPHIC_ID = '16fd2706-8baf-433b-82eb-8c7fada847da';
const PICS = {
  image: { image: `vault:${ID1}` },
  avatar: { avatar: { image: `vault:${ID2}` } },
  gallery: { gallery: [{ image: `vault:${ID2}`, caption: 'Ana' }, { image: `vault:${ID3}`, caption: 'Ben' }] },
};
const PICTURE_KEYS = ['image', 'avatar', 'gallery'];
const words = async (id, kind, v) => {
  const copy = await import(`./testlib/${id}-copy.ts`);
  const set = { ...(copy.NORMAL?.[`${id}/${kind}/${v}`] ?? {}) };
  for (const k of PICTURE_KEYS) delete set[k];
  return set;
};
const uses = (comp, spec, look?) => compositionPictureUses(comp, spec, (f) => specHas(spec, f), look);

// ==================================================================================================== 1. the declarations
// The code of every primitive is read: a type whose code draws one of the post's pictures or a brand graphic must declare which and where.
// It tracks the kit's picture-drawing functions (kit.ts photo, print, device, graphic/graphicOf, galleryPhoto/gallery, avatarPhoto, and
// hasImage/hasAvatar): a new kit function that draws a picture under another name must be added here.
const DRAWS_PICTURE = /\bhasImage\b|\bhasAvatar\b|\bc\.gallery\(|\bgalleryPhoto\(|\bavatarPhoto\(|\bc\.photo\(|\bc\.print\(|\bc\.device\(|\bc\.graphic\(|\bgraphicOf\(/;
test('every element type that draws a picture declares which and in what placement, and no other does', () => {
  const drawing = new Set(['photo']); // the interpreter's own picture element (interpret.ts photoEl)
  for (const type of Object.keys(PRIMITIVES)) {
    const file = path.join(HERE, 'lib', 'design', 'directions', 'primitives', `${type}.ts`);
    assert.ok(fs.existsSync(file), `the ${type} primitive's code is at ${path.relative(HERE, file)}`);
    if (DRAWS_PICTURE.test(fs.readFileSync(file, 'utf8'))) drawing.add(type);
  }
  assert.ok(drawing.size >= 7, 'the picture-drawing types are found');
  for (const type of ELEMENT_TYPES) {
    const e = ELEMENTS[type];
    if (drawing.has(type)) {
      assert.ok(PICTURE_DRAWS.includes(e.picture), `${type} draws a picture and declares its placement (picture)`);
      assert.ok(PICTURE_SOURCES.includes(e.reads), `${type} draws a picture and declares which (reads)`);
    } else {
      assert.equal(e.picture, undefined, `${type} draws no picture and declares no placement`);
      assert.equal(e.reads, undefined, `${type} draws no picture and reads none`);
    }
  }
  // and the interpreter's own types draw no picture but through the photo element
  const interp = fs.readFileSync(path.join(HERE, 'lib', 'design', 'directions', 'interpret.ts'), 'utf8');
  for (const m of interp.matchAll(/case '([a-z-]+)': return (\w+)\(/g)) if (m[1] !== 'photo') assert.notEqual(m[2], 'photoEl', `${m[1]} is drawn as a picture`);
  assert.deepEqual([...PLACEMENTS], ['main', 'background', 'element']);
});

test('a place fills the page only when it reaches every edge, in every form a place may take', () => {
  const look = resolveLook(shippedLooks().clean, { shipped: true }).look; // margins above 0
  const bare = clone(look); bare.canvas.feed.margin = { top: 0, right: 0, bottom: 0, left: 0 };
  assert.equal(placeFillsPage({ inset: 'page' }), true);
  assert.equal(placeFillsPage({ inset: 'margins' }, look), false);
  assert.equal(placeFillsPage({ inset: 'margins' }, bare), true, 'margins of 0');
  assert.equal(placeFillsPage({ inset: 'margins' }), false, 'without the look, a token is never taken to reach the edge');
  assert.equal(placeFillsPage({ inset: 'frame' }, look), look.devices.frame?.t > 0 ? false : true);
  // pixels
  assert.equal(placeFillsPage({ px: { x: 0, y: 0, w: 1080, h: 1350 } }), true);
  assert.equal(placeFillsPage({ px: { x: -20, y: -20, w: 1120, h: 1400 } }), true);
  assert.equal(placeFillsPage({ px: { x: 0, y: 780, w: 1080, h: 570 } }), false, 'a band at the foot');
  assert.equal(placeFillsPage({ px: { x: 0, y: 0 } }), false, 'no size');
  // anchors: each axis from whichever pair it gives
  const fillsBy = (anchor, extra = {}) => placeFillsPage({ anchor, ...extra }, look);
  assert.equal(fillsBy({ left: 0, right: 0, top: 0, bottom: 0 }), true, 'four edges');
  assert.equal(fillsBy({ left: 0, top: 0, w: 1080, h: 1350 }), true, 'left and top with a size');
  assert.equal(fillsBy({ left: 0, right: 0, top: 0, h: 1350 }), true, 'left and right, top with a height');
  assert.equal(fillsBy({ right: 0, bottom: 0, w: 1200, h: 1400 }), true, 'right and bottom with a size');
  assert.equal(fillsBy({ left: 0, right: 0, bottom: -10, h: 1400 }), true, 'bottom with a height');
  assert.equal(fillsBy({ left: 0, top: 0, w: 1079, h: 1350 }), false, 'a pixel short across');
  assert.equal(fillsBy({ left: 0, right: 0, top: 0, h: 1349 }), false, 'a pixel short down');
  assert.equal(fillsBy({ right: 0, bottom: 0, w: 1080, h: 1350 }, { dx: 10 }), false, 'moved off an edge');
  assert.equal(fillsBy({ right: 0, bottom: 0, w: 1100, h: 1350 }, { dx: 10 }), true, 'moved, still over the edge');
  assert.equal(fillsBy({ left: 0, top: 0 }), false, 'a size left to the content');
  assert.equal(fillsBy({ left: 'margin', right: 0, top: 0, bottom: 0 }), false, 'a margin of the look');
  assert.equal(placeFillsPage({ anchor: { left: 'margin', right: 'margin', top: 'margin', bottom: 'margin' } }, bare), true, 'margins of 0');
  // the grid: full width and height only on a page without margins
  assert.equal(placeFillsPage({ grid: { col: 1, span: look.canvas.feed.grid.cols } }, look), false);
  assert.equal(placeFillsPage({ grid: { col: 1, span: bare.canvas.feed.grid.cols } }, bare), true);
  assert.equal(placeFillsPage(undefined), false);
});

test('a picture in a box is a background when the box puts it over the whole page, and both when that cannot be known', () => {
  const look = resolveLook(shippedLooks().clean, { shipped: true }).look;
  const spec = { template: 'post', kind: 'photo', image: `vault:${ID1}`, headline: 'x' };
  const placements = (elements) => uses({ elements }, spec, look).map((u) => u.placement);
  const photo = (place) => ({ type: 'photo', place });
  const box = (place, children, extra = {}) => ({ type: 'box', ...(place ? { place } : {}), ...extra, children });
  assert.deepEqual(placements([box({ inset: 'page' }, [photo({ anchor: { left: 0, right: 0, top: 0, bottom: 0 } })])]), ['background'], 'a box over the page');
  assert.deepEqual(placements([box({ px: { x: 0, y: 0, w: 1080, h: 1350 } }, [photo({ px: { x: 0, y: 0, w: 1080, h: 1350 } })])]), ['background']);
  assert.deepEqual(placements([box({ px: { x: -40, y: 0, w: 600, h: 1350 } }, [photo({ px: { x: 0, y: 0, w: 1200, h: 1350 } })])]), ['background'], 'a picture wider than its box');
  assert.deepEqual(placements([box({ px: { x: 100, y: 0, w: 980, h: 1350 } }, [photo({ anchor: { left: 0, right: 0, top: 0, bottom: 0 } })])]), ['main'], 'a box short of the left edge');
  assert.deepEqual(placements([box({ inset: 'page' }, [box({ anchor: { left: 0, top: 0, w: 1080, h: 1350 } }, [photo({ anchor: { left: 0, right: 0, top: 0, bottom: 0 } })])])]), ['background'], 'two boxes deep');
  // padding and a border: the children are measured inside them (interpret.ts boxEl), so a picture anchored to the box's edges stops short
  const full = { anchor: { left: 0, right: 0, top: 0, bottom: 0 } };
  assert.deepEqual(placements([box({ inset: 'page' }, [photo(full)], { pad: 80 })]), ['main'], 'a full-page box padded 80: the picture spans 0..920 x 0..1190');
  assert.deepEqual(placements([box({ inset: 'page' }, [photo(full)], { pad: [0, 0, 1, 0] })]), ['main'], 'one pixel of padding at the foot');
  assert.deepEqual(placements([box({ inset: 'page' }, [photo({ px: { x: 0, y: 0, w: 1080, h: 1350 } })], { border: { w: 4 } })]), ['main'], 'a border moves the picture in');
  // (left is measured from the box's edge, the width from the box less its padding: 920 + 160 from 0 reaches across)
  assert.deepEqual(placements([box({ inset: 'page' }, [photo({ anchor: { left: 0, right: -160, top: 0, bottom: -160 } })], { pad: 80 })]), ['background'], 'anchored past the padding');
  assert.deepEqual(placements([box({ inset: 'page' }, [photo({ anchor: { left: -80, right: -80, top: -80, bottom: -80 } })], { pad: 80 })]), ['main'], 'centred on the padding: -80..1000');
  // in a flowing box: the look fixes neither its place nor its size (its content and least height grow it past its parent), so a picture
  // anchored to its edges may or may not fill the page: both, and a rule must allow both
  assert.deepEqual(placements([box({ px: { x: 100, y: 100, w: 800, h: 1100 } }, [box(null, [photo(full)])])]), ['main', 'background']);
  assert.deepEqual(placements([box({ inset: 'page' }, [box(null, [photo(full)])])]), ['main', 'background']);
  assert.deepEqual(placements([box({ inset: 'page' }, [box(null, [photo({ px: { x: 0, y: 0, w: 1080, h: 1350 } })])])]), ['main', 'background']);
  // ... unless what the look does fix keeps it off an edge: a picture smaller than the page, or a flowing box of a set width
  assert.deepEqual(placements([box({ inset: 'page' }, [box(null, [photo({ px: { x: 0, y: 0, w: 400, h: 400 } })])])]), ['main'], 'a picture smaller than the page');
  assert.deepEqual(placements([box({ inset: 'page' }, [box(null, [photo(full)], { w: 600 })])]), ['main'], 'a flowing box 600 wide');
  // turned: where it lands is not fixed, but a box narrower than the page's narrow side can never hold the page
  assert.deepEqual(placements([{ type: 'photo', place: { inset: 'page' }, rot: 3 }]), ['main', 'background'], 'a full-page picture turned');
  assert.deepEqual(placements([{ type: 'photo', place: { px: { x: 100, y: 100, w: 600, h: 800 } }, rot: 3 }]), ['main'], 'a small picture turned');
  assert.deepEqual(placements([box({ inset: 'page' }, [photo(full)], { rot: 2 })]), ['main', 'background'], 'in a turned box over the page');
  // the re-review's case: a flowing box grown past its 1000 px parent by a 1350 px block, or by its least height, with a picture anchored to it
  // (the least-height case in studio's "Photo with a dark fade", whose fade lets words sit on the picture)
  for (const [what, base, v, inner] of [['a tall block', clean, 0, { type: 'box', children: [{ type: 'block', h: 1350, colour: 'ink' }, photo(full)] }], ['a least height', studio, 1, { type: 'box', minH: 1350, children: [photo(full)] }]]) {
    const grown = clone(base);
    const c0 = grown.compositions.filter((c) => c.kind === 'photo')[v];
    c0.elements[c0.elements.findIndex((e) => e.type === 'photo')] = { type: 'box', place: { px: { x: 0, y: 0, w: 1080, h: 1000 } }, children: [inner] };
    assert.deepEqual(validateLook(grown, 'look', { shipped: true }), [], what);
    assert.deepEqual(pictureUses(grown, { ...spec, variant: v }, { shipped: true }).map((u) => u.placement), ['main', 'background'], what);
  }
  // a place's least height draws a box taller, but its children are given its set height (interpret.ts boxEl): a 500 px box with minH 600,
  // two boxes each anchored 300 px past its foot, then a picture 200 px past: 500 + 300 + 300 + 200 = 1300, short of the page's 1350
  {
    const tall = clone(studio);
    const c1 = tall.compositions.filter((c) => c.kind === 'photo')[1];
    const across = (bottom) => ({ anchor: { left: 0, right: 0, top: 0, bottom } });
    c1.elements[c1.elements.findIndex((e) => e.type === 'photo')] = { type: 'box', place: { px: { x: 0, y: 0, w: 1080, h: 500 }, minH: 600 }, children: [
      { type: 'box', place: across(-300), children: [{ type: 'box', place: across(-300), children: [{ type: 'photo', place: across(-200) }] }] }] };
    assert.deepEqual(validateLook(tall, 'look', { shipped: true }), []);
    assert.deepEqual(pictureUses(tall, { ...spec, variant: 1 }, { shipped: true }).map((u) => u.placement), ['main'], 'the least height is not handed down');
    c1.elements[c1.elements.findIndex((e) => e.type === 'box')].children[0].children[0].children[0].place = across(-250);
    assert.deepEqual(pictureUses(tall, { ...spec, variant: 1 }, { shipped: true }).map((u) => u.placement), ['background'], '1350 reaches the foot');
  }
  // a picture in a paper mount or a framed print over the whole page stops short of the edges: both
  for (const shape of ['card', 'print']) {
    assert.deepEqual(placements([{ type: 'photo', place: { inset: 'page' }, shape }]), ['main', 'background'], shape);
    assert.deepEqual(placements([{ type: 'photo', place: { px: { x: 80, y: 80, w: 920, h: 860 } }, shape }]), ['main'], `${shape}, framed on the page`);
  }
  assert.deepEqual(placements([{ type: 'photo', place: { inset: 'page' }, shape: 'rect' }]), ['background']);
  assert.deepEqual(placements([{ type: 'photo', place: { inset: 'page' } }]), ['background'], 'no shape: a rectangle');
  assert.deepEqual(placements([{ type: 'photo', place: { inset: 'page' }, shape: 'rounded' }]), ['background'], 'a rounded rectangle fills its box');
  // a picture cut to a circle, oval, pill or arch over the whole page leaves much of it empty: both, like a card or a print
  for (const shape of ['circle', 'oval', 'pill', 'arch']) {
    assert.deepEqual(placements([{ type: 'photo', place: { inset: 'page' }, shape }]), ['main', 'background'], shape);
    assert.deepEqual(placements([{ type: 'box', place: { inset: 'page' }, children: [{ type: 'photo', place: { anchor: { left: 0, top: 0, w: 1080, h: 1350 } }, shape }] }]), ['main', 'background'], `${shape}, in a box over the page`);
    assert.deepEqual(placements([{ type: 'photo', place: { px: { x: 80, y: 80, w: 920, h: 860 } }, shape }]), ['main'], `${shape}, framed on the page`);
  }
  // the post's pictures through the chooser follow the same rule (a box of the look's own design)
  const own = clone(studio);
  const comp = own.compositions.filter((c) => c.kind === 'photo')[1]; // "Photo with a dark fade" 
  const at = comp.elements.findIndex((e) => e.type === 'photo');
  comp.elements[at] = { type: 'box', place: { inset: 'page' }, children: [{ type: 'photo', place: { anchor: { left: 0, top: 0, w: 1080, h: 1350 } } }] };
  assert.deepEqual(validateLook(own, 'look', { shipped: true }), []);
  assert.deepEqual(pictureUses(own, { ...spec, variant: 1 }, { shipped: true }).map((u) => u.placement), ['background']);
});

// ==================================================================================================== 2. every shipped design
test('every picture a shipped composition draws has a placement', async () => {
  let seen = 0;
  for (const [id, raw] of Object.entries<any>(shippedLooks())) {
    const r = resolveLook(raw, { shipped: true });
    assert.deepEqual(r.problems, [], id);
    const index = {};
    for (const comp of r.look.compositions) {
      const v = index[comp.kind] = (index[comp.kind] ?? -1) + 1;
      for (const f of PICTURE_KEYS.filter((k) => comp.fields[k])) {
        const spec = { template: 'post', kind: comp.kind, ...(await words(id, comp.kind, v)), ...PICS[f] };
        const mine = uses(comp, spec, r.look).filter((u) => u.field === f || u.field.startsWith(`${f}[`));
        assert.ok(mine.length > 0, `${id}/${comp.kind}/${v} (${comp.name}) draws its ${f}`);
        for (const u of mine) assert.ok(PLACEMENTS.includes(u.placement), `${id}/${comp.kind}/${v} (${comp.name}): ${u.field} has a placement`);
        assert.equal(new Set(mine.map((u) => u.field)).size, mine.length, `${id}/${comp.kind}/${v} (${comp.name}): each picture has exactly one placement`);
        // the same through the chooser, with the variant named
        const all = pictureUses(raw, { ...spec, variant: v }, { shipped: true });
        for (const u of all) assert.ok(PLACEMENTS.includes(u.placement), `${id}/${comp.kind}/${v} (${comp.name}): ${u.field} has a placement through pictureUses`);
        seen += mine.length;
      }
    }
  }
  assert.ok(seen >= 40, `the shipped looks draw many pictures (${seen})`);
});

// ==================================================================================================== 3. placements
const studio = shippedLooks().studio, clean = shippedLooks().clean, retail = shippedLooks().retail;
const nameOf = (look, kind, v) => look.compositions.filter((c) => c.kind === kind)[v].name;

test('a picture filling the page is a background, a framed one a main picture, a brand graphic an element', () => {
  assert.equal(nameOf(studio, 'photo', 1), 'Photo with a dark fade');
  const fade = { template: 'post', kind: 'photo', variant: 1, headline: 'Words', image: `vault:${ID1}` };
  assert.deepEqual(pictureUses(studio, fade, { shipped: true }), [{ field: 'image', ref: `vault:${ID1}`, vaultId: ID1, placement: 'background' }]);
  assert.equal(nameOf(clean, 'photo', 0), 'Object');
  const band = { template: 'post', kind: 'photo', variant: 0, headline: 'Words', image: 'media/jar.jpg' };
  assert.deepEqual(pictureUses(clean, band, { shipped: true }), [{ field: 'image', ref: 'media/jar.jpg', vaultId: null, placement: 'main' }], 'a file path names no vault item');
  // a slanted split shows the picture above it, over the whole page
  assert.equal(nameOf(retail, 'photo', 1), 'Seam');
  assert.deepEqual(pictureUses(retail, { ...band, variant: 1 }, { shipped: true }).map((u) => u.placement), ['background']);
  // a slanted split with a colour above draws no picture: the post's picture is drawn nowhere
  const seam = clone(retail);
  seam.compositions.find((c) => c.name === 'Seam').elements.find((e) => e.type === 'seam').upper = 'field';
  seam.compositions.find((c) => c.name === 'Seam').fields.image.required = false;
  assert.deepEqual(pictureUses(seam, { ...band, variant: 1 }, { shipped: true }).map((u) => u.placement), [null]);
  // a brand graphic the design places
  const withGraphic = clone(clean);
  withGraphic.compositions[0].elements.push({ type: 'graphic', ref: GRAPHIC_ID, at: 'bottom-right', size: 's', z: 2 });
  const stmt = { template: 'post', kind: 'statement', variant: 0, headline: 'Words' };
  assert.deepEqual(pictureUses(withGraphic, stmt, { shipped: true }), [{ field: `graphic:${GRAPHIC_ID}`, ref: GRAPHIC_ID, vaultId: GRAPHIC_ID, placement: 'element', from: 'look' }]);
  // a graphic left out by its `when` is not drawn
  withGraphic.compositions[0].elements.at(-1).when = { present: 'sub' };
  assert.deepEqual(pictureUses(withGraphic, stmt, { shipped: true }), []);
  assert.equal(pictureUses(withGraphic, { ...stmt, sub: 'More words' }, { shipped: true }).length, 1);
});

test('a portrait picture and a gallery are main pictures, one use per picture of the gallery', () => {
  const ledger = shippedLooks().ledger;
  const v = ledger.compositions.filter((c) => c.kind === 'quote').findIndex((c) => c.name === 'Testimonial');
  const q = { template: 'post', kind: 'quote', variant: v, quote: 'Words', by: 'Ana' };
  assert.deepEqual(pictureUses(ledger, { ...q, ...PICS.avatar }, { shipped: true }), [{ field: 'avatar', ref: `vault:${ID2}`, vaultId: ID2, placement: 'main' }]);
  assert.deepEqual(pictureUses(ledger, { ...q, ...PICS.gallery }, { shipped: true }).map((u) => [u.field, u.vaultId, u.placement]), [['gallery[0]', ID2, 'main'], ['gallery[1]', ID3, 'main']]);
  // with a portrait picture the design leaves its row out: the gallery is drawn nowhere
  assert.deepEqual(pictureUses(ledger, { ...q, ...PICS.avatar, ...PICS.gallery }, { shipped: true }).map((u) => [u.field, u.placement]), [['avatar', 'main'], ['gallery[0]', null], ['gallery[1]', null]]);
});

test('a picture no design draws has no placement', () => {
  // the clean look's first statement draws no picture
  assert.deepEqual(pictureUses(clean, { template: 'post', kind: 'statement', variant: 0, headline: 'Words', image: `vault:${ID1}` }, { shipped: true }), [{ field: 'image', ref: `vault:${ID1}`, vaultId: ID1, placement: null }]);
  // no composition of the kind, or an invalid look: every picture of the post, unplaced
  const noQuote = clone(clean);
  noQuote.compositions = noQuote.compositions.filter((c) => c.kind !== 'quote');
  assert.deepEqual(pictureUses(noQuote, { template: 'post', kind: 'quote', quote: 'x', ...PICS.avatar }, { shipped: true }).map((u) => u.placement), [null]);
  assert.deepEqual(pictureUses({ id: 'broken' }, { template: 'post', kind: 'photo', image: 'a.jpg' }).map((u) => u.placement), [null]);
  assert.deepEqual(pictureUses(clean, null), []);
});

// ==================================================================================================== 4. the composition used
test('usedComposition is the variant the renderer draws, also when it falls back', () => {
  // a figure the hash sends to "Number over photo" (its picture required), without a picture, is drawn with the next design that fits
  assert.equal(nameOf(clean, 'figure', 1), 'Number over photo');
  let fellBack = 0;
  for (let i = 0; i < 40; i++) {
    const spec = { template: 'post', kind: 'figure', name: `post-${i}`, big: '3,900+', unit: 'members saving weekly', sub: 'Groups keep their records in the app.' };
    const drawn = renderPostWithLook(clean, spec, ctx, { shipped: true }).post;
    const used = usedComposition(clean, spec, { shipped: true });
    assert.equal(used.variant, drawn.variant, spec.name);
    assert.equal(used.fellBackFrom, drawn.fellBackFrom, spec.name);
    assert.equal(used.name, nameOf(clean, 'figure', drawn.variant));
    if (drawn.fellBackFrom) { fellBack++; assert.equal(drawn.fellBackFrom, 'clean/figure/1'); assert.equal(used.variant, 0); }
  }
  assert.ok(fellBack > 0, 'some figures fell back from "Number over photo"');
  // a design that declines the words: the next that takes them
  const picky = clone(clean);
  picky.compositions.find((c) => c.kind === 'figure').accepts = [{ field: 'big', maxChars: 2 }];
  const spec = { template: 'post', kind: 'figure', variant: 0, big: '3,900+', image: 'a.jpg' };
  assert.equal(renderPostWithLook(picky, spec, ctx, { shipped: true }).post.variant, 1);
  assert.deepEqual(usedComposition(picky, spec, { shipped: true }), { kind: 'figure', variant: 1, name: 'Number over photo', fellBackFrom: 'clean/figure/0' });
  assert.equal(usedComposition(clean, { template: 'post', kind: 'figure', variant: 0, big: '7' }, { shipped: true }).fellBackFrom, undefined, 'a variant drawn as asked');
  assert.equal(usedComposition({ id: 'broken' }, spec), null, 'an invalid look');
  const noQuote = clone(clean);
  noQuote.compositions = noQuote.compositions.filter((c) => c.kind !== 'quote');
  assert.equal(usedComposition(noQuote, { template: 'post', kind: 'quote', quote: 'x' }, { shipped: true }), null, 'no composition of the kind');
});

test('across every shipped look and kind, usedComposition and pictureUses follow the design the renderer draws', async () => {
  let compared = 0;
  for (const [id, look] of Object.entries<any>(shippedLooks())) {
    const index = {};
    for (const comp of look.compositions) {
      const v = index[comp.kind] = (index[comp.kind] ?? -1) + 1;
      const base = { template: 'post', kind: comp.kind, ...(await words(id, comp.kind, v)) };
      for (const pic of [{}, PICS.image]) for (const name of ['a', 'b', 'c']) {
        const spec = { ...base, ...pic, name: `${id}-${v}-${name}` };
        let drawn;
        try { drawn = renderPostWithLook(look, spec, ctx, { shipped: true }).post; } catch (e) { if (!(e instanceof DesignError)) throw e; continue; }
        const used = usedComposition(look, spec, { shipped: true });
        assert.equal(used.variant, drawn.variant, `${id} ${spec.kind} ${spec.name}`);
        assert.equal(used.fellBackFrom, drawn.fellBackFrom, `${id} ${spec.kind} ${spec.name}`);
        // the picture is placed where that design draws it: the same as asking for the drawn variant by number
        assert.deepEqual(pictureUses(look, spec, { shipped: true }), pictureUses(look, { ...spec, variant: drawn.variant }, { shipped: true }));
        compared++;
      }
    }
  }
  assert.ok(compared >= 150, `many posts compared (${compared})`);
});

// ==================================================================================================== 5. a post's own design
test('a post with its own design is judged on the look\'s design it falls back to, and uses the pictures of both', () => {
  const own = clone(studio.compositions.filter((c) => c.kind === 'photo')[1]); // "Photo with a dark fade": the picture fills the page
  const spec = { template: 'post', kind: 'photo', variant: 0, headline: 'Words', image: `vault:${ID1}`, composition: own };
  // it would draw with its own design
  assert.equal(renderPostWithLook(studio, spec, ctx, { shipped: true }).post.own, true);
  // the rules hold for the look's variant it falls back to when a check on the page refuses the own design
  assert.deepEqual(usedComposition(studio, spec, { shipped: true }), { kind: 'photo', variant: 0, name: 'Photo on red', own: true });
  assert.equal(renderPostWithLook(studio, { ...spec, composition: undefined }, ctx, { shipped: true }).post.variant, 0);
  assert.deepEqual(pictureUses(studio, spec, { shipped: true }).map((u) => u.placement).sort(), ['background', 'main']);
  // an own design its checks refuse is never drawn: the post is the look's variant
  const bad = { ...spec, composition: { ...own, kind: 'quote' } };
  assert.deepEqual(usedComposition(studio, bad, { shipped: true }), { kind: 'photo', variant: 0, name: 'Photo on red' });
  assert.deepEqual(pictureUses(studio, bad, { shipped: true }).map((u) => u.placement), ['main']);
  // the graphics and device answers come from the same chooser (an own design: its own, and its graphics with the fallback's)
  assert.equal((postCompositionGraphics(studio, spec, { shipped: true }) as any).own, true);
  assert.equal(postCompositionDevice(studio, spec, { shipped: true }).own, true);
  assert.equal(postCompositionGraphics(studio, bad, { shipped: true }).variant, 0);
});

test('a brand graphic says which composition placed it: the look\'s (not counted) or the post\'s own design (counted)', () => {
  const graphic = { type: 'graphic', ref: GRAPHIC_ID, at: 'bottom-right', size: 's', z: 2 };
  const stmt = { template: 'post', kind: 'statement', variant: 0, headline: 'Words' };
  // placed only by the post's own design: from 'own'
  const own = clone(clean.compositions.filter((c) => c.kind === 'statement')[0]);
  own.elements.push(graphic);
  const mine = { ...stmt, composition: own };
  assert.equal((postCompositionGraphics(clean, mine, { shipped: true }) as any).own, true, 'the own design draws the post');
  assert.deepEqual(pictureUses(clean, mine, { shipped: true }).filter((u) => u.field.startsWith('graphic:')), [{ field: `graphic:${GRAPHIC_ID}`, ref: GRAPHIC_ID, vaultId: GRAPHIC_ID, placement: 'element', from: 'own' }]);
  // placed only by the look's composition the post falls back to: from 'look'
  const withGraphic = clone(clean);
  withGraphic.compositions.filter((c) => c.kind === 'statement')[0].elements.push(graphic);
  const plain = { ...stmt, composition: clone(clean.compositions.filter((c) => c.kind === 'statement')[0]) };
  assert.deepEqual(pictureUses(withGraphic, plain, { shipped: true }).filter((u) => u.field.startsWith('graphic:')).map((u) => u.from), ['look']);
  // placed by both: the post's own design names it, so it is counted
  assert.deepEqual(pictureUses(withGraphic, mine, { shipped: true }).filter((u) => u.field.startsWith('graphic:')).map((u) => u.from), ['own']);
  // and with no own design at all, the look's
  assert.deepEqual(pictureUses(withGraphic, stmt, { shipped: true }).map((u) => u.from), ['look']);
});
