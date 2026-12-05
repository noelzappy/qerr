// Where a design draws a picture: the post's main picture, a full-bleed background, or a smaller element (a cut-out, a graphic).
// The one list: the AI library's usage rules (packages/ai/src/rules.ts) import it, and a vault picture's `placements` hold these.
//
// Each element type that draws a picture declares which one and in what placement (look-elements.ts, `picture` and `reads`); this module
// reads a composition's tree with those declarations. Pure: no page is built. Which compositions may draw a post is chosen in
// directions/index.ts (usedComposition, pictureUses) by the function the renderer chooses with.
import { ELEMENTS, PAGE, VAULT_REF } from './look-elements.ts';
import { POST_GALLERY } from './post-spec.ts';
import { gridOf, rowSpanOf } from './look-static.ts';

export const PLACEMENTS = Object.freeze(['main', 'background', 'element'] as const);
export type Placement = (typeof PLACEMENTS)[number];

// One picture a post's design uses. field: 'image', 'avatar', 'gallery[<index>]' (its index in the post's gallery) or 'graphic:<id>' (a brand
// graphic the composition places); ref: the picture as written (a file path or "vault:<id>" for the post's own, the vault id for a graphic);
// vaultId: the vault item's id when the ref names one, else null; placement: where it is drawn, or null when no element of the design draws
// it (a usage rule then refuses it).
// `from` (on a brand graphic, field graphic:<id>, through pictureUsesOf): which composition places it. 'look': one of the look's own
// compositions (part of its template: checked, not counted); 'own': a post's own design (counted like a picture the post chose).
export type GraphicSource = 'look' | 'own';
export interface PictureUse { field: string; ref: string; vaultId: string | null; placement: Placement | null; from?: GraphicSource }

type Has = (field: string) => boolean;
interface SpecPicture { field: string; ref: string; source: 'image' | 'avatar' | 'gallery' }
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const vaultIdOf = (ref: string): string | null => (ref.startsWith('vault:') && VAULT_REF.test(ref.slice(6)) ? ref.slice(6) : null);
const sameUse = (a: PictureUse, b: PictureUse) => a.field === b.field && a.placement === b.placement;

// The post's own pictures, in order.
function specPictures(spec: Record<string, any>): SpecPicture[] {
  const out: SpecPicture[] = [];
  if (typeof spec.image === 'string' && spec.image !== '') out.push({ field: 'image', ref: spec.image, source: 'image' });
  if (isObj(spec.avatar) && typeof spec.avatar.image === 'string' && spec.avatar.image !== '') out.push({ field: 'avatar', ref: spec.avatar.image, source: 'avatar' });
  if (Array.isArray(spec.gallery)) spec.gallery.forEach((g, i) => { if (isObj(g) && typeof g.image === 'string' && g.image !== '') out.push({ field: `gallery[${i}]`, ref: g.image, source: 'gallery' }); });
  return out;
}

// ---- where an element sits on the page ----
// A box in page pixels: { x, y, w, h }. An element's box is worked out as the interpreter places it (interpret.ts placeBox): a place's
// lengths and tokens (margin, gutter, col, frame, frame+pad) from the look's page, the grid's columns and rows, dx/dy, and a top-level
// element's bleed; inside a box, px and anchor are measured from that box. null when it cannot be known here (a flowing parent, a
// size left to the content, a look not given).
interface Box { x: number; y: number; w: number; h: number }
const PAGE_BOX: Box = Object.freeze({ x: 0, y: 0, w: PAGE.w, h: PAGE.h });
type Geo = NonNullable<ReturnType<typeof gridOf>> & { frame: { t: number; pad: number } };
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function geoOf(look: unknown): Geo | null {
  const g = isObj(look) ? gridOf(look as any) : null;
  if (!g) return null;
  const f = isObj(look) && isObj(look.devices) && isObj(look.devices.frame) ? look.devices.frame : {};
  return { ...g, frame: { t: num(f.t) ? f.t : 0, pad: num(f.pad) ? f.pad : 0 } };
}
// a length: pixels, or a token of the look's page (null without the look)
function lenOf(v: unknown, side: 'left' | 'right' | 'top' | 'bottom', geo: Geo | null): number | null {
  if (num(v)) return v;
  if (!geo) return null;
  return v === 'margin' ? geo.m[side] : v === 'gutter' ? geo.gutter : v === 'col' ? geo.colW : v === 'frame' ? geo.frame.t : v === 'frame+pad' ? geo.frame.t + geo.frame.pad : null;
}
// one axis of an anchor: from whichever pair it gives (start and end, start and size, end and size), within a parent of size `size`
function axis(start: unknown, end: unknown, size: unknown, total: number, sides: ['left', 'right'] | ['top', 'bottom'], geo: Geo | null): [number, number] | null {
  const a = start === undefined ? undefined : lenOf(start, sides[0], geo), b = end === undefined ? undefined : lenOf(end, sides[1], geo);
  const n = size === undefined ? undefined : lenOf(size, sides[0], geo);
  if (a === null || b === null || n === null) return null;
  if (a !== undefined && b !== undefined) return [a, total - a - b];
  if (a !== undefined && n !== undefined) return [a, n];
  if (b !== undefined && n !== undefined) return [total - b - n, n];
  return null;
}
export function elementBox(el: Record<string, any>, parent: Box | null, top: boolean, look?: unknown): Box | null {
  const pl = el.place, geo = geoOf(look);
  if (!isObj(pl) || !parent) return null;
  let b: Box | null = null;
  if (pl.inset !== undefined) {
    if (!top) return null; // only a top-level place fills (the validator allows px and anchor inside a box)
    if (pl.inset === 'page') b = { ...PAGE_BOX };
    else if (!geo) return null;
    else if (pl.inset === 'margins') b = { x: geo.m.left, y: geo.m.top, w: PAGE.w - geo.m.left - geo.m.right, h: PAGE.h - geo.m.top - geo.m.bottom };
    else if (pl.inset === 'frame') b = { x: geo.frame.t, y: geo.frame.t, w: PAGE.w - 2 * geo.frame.t, h: PAGE.h - 2 * geo.frame.t };
    else return null;
  } else if (isObj(pl.px)) {
    const { x, y, w, h } = pl.px;
    if (![x, y, w, h].every(num)) return null;
    b = { x: parent.x + x, y: parent.y + y, w, h };
  } else if (isObj(pl.anchor)) {
    const a = pl.anchor, X = axis(a.left, a.right, a.w, parent.w, ['left', 'right'], geo), Y = axis(a.top, a.bottom, a.h, parent.h, ['top', 'bottom'], geo);
    if (!X || !Y) return null;
    b = { x: parent.x + X[0], y: parent.y + Y[0], w: X[1], h: Y[1] };
  } else if (isObj(pl.grid)) {
    if (!top || !geo) return null;
    const g = pl.grid;
    if (!num(g.col) || !num(g.span)) return null;
    const x = geo.m.left + (g.col - 1) * (geo.colW + geo.gutter);
    const w = pl.w !== undefined ? lenOf(pl.w, 'left', geo) : g.span * geo.colW + (g.span - 1) * geo.gutter;
    if (w === null) return null;
    let y: number, h: number | null;
    if (num(g.row) && geo.rows > 0) { const [y0, y1] = rowSpanOf(geo, g.row, num(g.rowSpan) ? g.rowSpan : 1); y = y0; h = pl.h !== undefined ? lenOf(pl.h, 'top', geo) : y1 - y0; }
    else { y = geo.m.top; h = PAGE.h - geo.m.top - geo.m.bottom; }
    if (h === null) return null;
    if (pl.square === true) h = w;
    b = { x, y, w, h };
  }
  if (!b) return null;
  if (num(pl.dx)) b.x += pl.dx;
  if (num(pl.dy)) b.y += pl.dy;
  // bleed: the edges named run past the page edge by a share of the size (a top-level element only)
  if (top && isObj(el.bleed) && Array.isArray(el.bleed.edges)) {
    const k = num(el.bleed.by) ? el.bleed.by : 0.05;
    for (const e of el.bleed.edges) {
      if (e === 'left') { b.x -= k * b.w; b.w += k * b.w; } else if (e === 'right') b.w += k * b.w;
      else if (e === 'top') { b.y -= k * b.h; b.h += k * b.h; } else if (e === 'bottom') b.h += k * b.h;
    }
  }
  return b;
}
// the picture shapes that cover the whole of their box (no shape is a plain rectangle)
const FILLS_ITS_BOX: readonly unknown[] = [undefined, 'rect', 'rounded'];
const fills = (b: Box) => b.x <= 0 && b.y <= 0 && b.x + b.w >= PAGE.w && b.y + b.h >= PAGE.h;

// Whether a top-level place fills the whole page: "fill the page", or pixels, anchors (any pair per axis), the grid or margins that reach every
// edge (with the look, for its tokens and grid; without it only plain pixels count).
export function placeFillsPage(place: unknown, look?: unknown): boolean {
  const b = elementBox({ place }, PAGE_BOX, true, look);
  return !!b && fills(b);
}

// What an element is placed in. box: the frame its px and anchor places are measured from, in page pixels, when it is known (the page at
// the top; inside a placed box, that box's padding edge, inside its border, with the box's size less its padding, as interpret.ts boxEl
// hands its children their width and height). maxW, maxH: the most width and height the frame can have (Infinity when nothing in the look
// fixes it: a flowing box grows with its content and its least height). turned: the frame is turned (a box with `rot`), so where its
// children land on the page is not known here.
interface Parent { box: Box | null; maxW: number; maxH: number; turned: boolean }
const PAGE_PARENT: Parent = Object.freeze({ box: PAGE_BOX, maxW: PAGE.w, maxH: PAGE.h, turned: false });
const UNKNOWN: Parent = Object.freeze({ box: null, maxW: Infinity, maxH: Infinity, turned: true });
const padsOf = (p: unknown): [number, number, number, number] => (Array.isArray(p) && p.length === 4 && p.every(num) ? [p[0], p[1], p[2], p[3]] : num(p) ? [p, p, p, p] : [0, 0, 0, 0]);
const isTurned = (el: Record<string, any>) => el.rot !== undefined && el.rot !== 0;
// the most width and height an element can take, when its box itself is not known: only what the look fixes counts (a size it gives, or
// one an anchor works out from a parent whose size is bounded); a flowing element's own height is a least height its content may pass
function sizeBound(el: Record<string, any>, parent: Parent, top: boolean, look: unknown): { w: number; h: number } {
  const exact = parent.box ? elementBox(el, parent.box, top, look) : null;
  if (exact) return { w: exact.w, h: exact.h };
  const pl = el.place, geo = geoOf(look);
  if (pl === undefined) {
    // flowing: a width it sets holds; its height grows with its content, its least height and a flex share, so it is not bounded
    const w = el.w === undefined ? null : lenOf(el.w, 'left', geo);
    return { w: w ?? Infinity, h: Infinity };
  }
  if (!isObj(pl)) return { w: Infinity, h: Infinity };
  // (a place's least height draws the box taller but is not handed to its children, nor drawn by a picture: interpret.ts boxEl, photoEl)
  if (isObj(pl.px)) return { w: num(pl.px.w) ? pl.px.w : Infinity, h: num(pl.px.h) ? pl.px.h : Infinity };
  if (isObj(pl.anchor)) {
    const a = pl.anchor;
    const one = (s: unknown, e: unknown, n: unknown, max: number, sides: ['left', 'right'] | ['top', 'bottom']) => {
      if (n !== undefined) return lenOf(n, sides[0], geo) ?? Infinity;
      const x = s === undefined ? null : lenOf(s, sides[0], geo), y = e === undefined ? null : lenOf(e, sides[1], geo);
      return x !== null && y !== null ? max - x - y : Infinity;
    };
    return { w: one(a.left, a.right, a.w, parent.maxW, ['left', 'right']), h: one(a.top, a.bottom, a.h, parent.maxH, ['top', 'bottom']) };
  }
  return { w: Infinity, h: Infinity };
}
// the frame a box's children are placed in
function frameOf(el: Record<string, any>, parent: Parent, top: boolean, look: unknown): Parent {
  if (el.type !== 'box') return UNKNOWN;
  const turned = parent.turned || isTurned(el), [pt, pr, pb, pl] = padsOf(el.pad);
  const bw = isObj(el.border) && num(el.border.w) ? el.border.w : 0;
  const b = parent.box && !turned ? elementBox(el, parent.box, top, look) : null;
  const m = sizeBound(el, parent, top, look);
  const inner = { w: m.w - pr - pl, h: m.h - pt - pb };
  return { box: b ? { x: b.x + bw, y: b.y + bw, w: inner.w, h: inner.h } : null, maxW: inner.w, maxH: inner.h, turned };
}

// The placements an element draws its picture in: its type's declaration. A by-place picture is a background when its box fills the page and
// main when it cannot; when the look does not fix that (a flowing parent, a size left to the content, a turn) it may be either, and both are
// returned, so that a usage rule must allow both. [] for a type that declares none.
export function elementPlacements(el: Record<string, any>, parent: Parent, top: boolean, look?: unknown): Placement[] {
  const d = ELEMENTS[el.type]?.picture;
  if (d === 'by-place') {
    const turned = parent.turned || isTurned(el);
    const b = parent.box && !turned ? elementBox(el, parent.box, top, look) : null;
    // over the whole page, only a plain or rounded rectangle fills its box and is a background. A picture in a paper mount or a framed
    // print stops short of the box, and one cut to a circle, oval, pill or arch leaves much of it empty: each reads as a large main
    // picture or a framed background, so it is both (owner's rulings, 2026-12-05); so is a shape not known here
    if (b) return !fills(b) ? ['main'] : FILLS_ITS_BOX.includes(el.shape) ? ['background'] : ['main', 'background'];
    const m = sizeBound(el, parent, top, look);
    // turned at some angle, a box that holds the whole page is at least as wide, either way, as the page's narrower side (every strip that
    // holds a rectangle is), and its diagonal at least the page's
    const short = turned
      ? Math.min(m.w, m.h) < Math.min(PAGE.w, PAGE.h) || Math.hypot(m.w, m.h) < Math.hypot(PAGE.w, PAGE.h)
      : m.w < PAGE.w || m.h < PAGE.h;
    return short ? ['main'] : ['main', 'background'];
  }
  return d === 'main' || d === 'background' || d === 'element' ? [d] : [];
}

// The pictures one composition draws for a post: [{ field, ref, vaultId, placement }], each field once per placement. An element its `when`
// leaves out draws nothing, nor do its children; has(field): whether the post fills the field, as the page decides it (kit.ts specHas).
export function compositionPictureUses(comp: unknown, spec: unknown, has: Has, look?: unknown): PictureUse[] {
  if (!isObj(comp) || !isObj(spec)) return [];
  const pics = specPictures(spec), out: PictureUse[] = [];
  const add = (u: PictureUse) => { if (!out.some((o) => sameUse(o, u))) out.push(u); };
  const whenOk = (w: unknown) => !isObj(w) || ((w.present === undefined || has(w.present)) && (w.absent === undefined || !has(w.absent)));
  const walk = (list: unknown, top: boolean, parent: Parent) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (!isObj(el) || !whenOk(el.when)) continue;
      const d = ELEMENTS[el.type];
      const reads = d?.reads && Object.entries<string>(d.readsWhen ?? {}).every(([k, v]) => (el[k] ?? d.own[k]?.default) === v) ? d.reads : null;
      if (reads) for (const placement of elementPlacements(el, parent, top, look)) {
        if (reads === 'graphic') {
          if (typeof el.ref === 'string' && VAULT_REF.test(el.ref)) add({ field: `graphic:${el.ref}`, ref: el.ref, vaultId: el.ref, placement });
        } else {
          // a row shows the gallery's pictures that have a file, at most POST_GALLERY.max of them (kit.ts c.gallery)
          const mine = pics.filter((p) => p.source === reads);
          for (const p of reads === 'gallery' ? mine.slice(0, POST_GALLERY.max) : mine) add({ field: p.field, ref: p.ref, vaultId: vaultIdOf(p.ref), placement });
        }
      }
      // a box's children are placed in it (px and anchor measured from it); any other container's are not known here
      walk(el.children, false, frameOf(el, parent, top, look));
      if (isObj(el.sticker)) walk([el.sticker], false, UNKNOWN);
    }
  };
  walk(comp.elements, true, PAGE_PARENT);
  return out;
}

// The pictures a post uses across the compositions that may draw it (a post's own design, from 'own', and the look's design it falls back
// to, from 'look'): every placement any of them draws a picture in, then every picture of the post none of them draws, with placement
// null. In the post's order (image, avatar, gallery), the graphics after them. Each graphic carries `from`, the composition that places
// it; one placed by both is 'own' (it is counted: the post's own design names it, whatever its fallback does).
export function pictureUsesOf(comps: Array<{ data: unknown; from: GraphicSource }>, spec: unknown, has: Has, look?: unknown): PictureUse[] {
  if (!isObj(spec)) return [];
  const pics = specPictures(spec), drawn: PictureUse[] = [];
  for (const { data, from } of comps) {
    for (const found of compositionPictureUses(data, spec, has, look)) {
      const u = found.field.startsWith('graphic:') ? { ...found, from } : found;
      const had = drawn.find((o) => sameUse(o, u));
      if (!had) drawn.push(u);
      else if (u.from === 'own') had.from = 'own';
    }
  }
  const out: PictureUse[] = [];
  for (const p of pics) {
    const mine = drawn.filter((u) => u.field === p.field);
    out.push(...(mine.length ? mine : [{ field: p.field, ref: p.ref, vaultId: vaultIdOf(p.ref), placement: null }]));
  }
  return [...out, ...drawn.filter((u) => u.field.startsWith('graphic:'))];
}
