// Where a design draws a picture: the post's main picture, a full-bleed background, or a smaller element (a cut-out, a graphic).
// The one list: the AI library's usage rules (packages/ai/src/rules.ts) import it, and a vault picture's `placements` hold these.
//
// Each element type that draws a picture declares which one and in what placement (look-elements.ts, `picture` and `reads`); this module
// reads a composition's tree with those declarations. Pure: no page is built. Which compositions may draw a post is chosen in
// directions/index.ts (usedComposition, pictureUses) by the function the renderer chooses with.
import { ELEMENTS, PAGE, VAULT_REF } from './look-elements.ts';
import { POST_GALLERY } from './post-spec.ts';

export const PLACEMENTS = Object.freeze(['main', 'background', 'element'] as const);
export type Placement = (typeof PLACEMENTS)[number];

// One picture a post's design uses. field: 'image', 'avatar', 'gallery[<index>]' (its index in the post's gallery) or 'graphic:<id>' (a brand
// graphic the composition places); ref: the picture as written (a file path or "vault:<id>" for the post's own, the vault id for a graphic);
// vaultId: the vault item's id when the ref names one, else null; placement: where it is drawn, or null when no element of the design draws
// it (a usage rule then refuses it).
export interface PictureUse { field: string; ref: string; vaultId: string | null; placement: Placement | null }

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

// Whether a place fills the whole page: the "fill the page" form, or a rectangle at pixels or anchored to the edges that reaches every edge.
// Only a top-level element's place is in page pixels (inside a box it is in the box's), so the caller asks this only of those.
export function placeFillsPage(place: unknown): boolean {
  if (!isObj(place)) return false;
  const dx = typeof place.dx === 'number' ? place.dx : 0, dy = typeof place.dy === 'number' ? place.dy : 0;
  if (place.inset === 'page') return dx === 0 && dy === 0;
  if (isObj(place.px)) {
    const { x, y, w, h } = place.px;
    return [x, y, w, h].every((v) => typeof v === 'number') && x + dx <= 0 && y + dy <= 0 && x + dx + w >= PAGE.w && y + dy + h >= PAGE.h;
  }
  if (isObj(place.anchor)) {
    const a = place.anchor;
    return ['left', 'right', 'top', 'bottom'].every((e) => typeof a[e] === 'number' && a[e] <= 0) && dx === 0 && dy === 0;
  }
  return false;
}

// The placement an element draws its picture in: its type's declaration; a by-place picture is a background when it fills the page, else main.
// null for a type that declares none.
export function elementPlacement(el: Record<string, any>, top: boolean): Placement | null {
  const d = ELEMENTS[el.type]?.picture;
  if (d === 'by-place') return top && placeFillsPage(el.place) ? 'background' : 'main';
  return d === 'main' || d === 'background' || d === 'element' ? d : null;
}

// The pictures one composition draws for a post: [{ field, ref, vaultId, placement }], each field once per placement. An element its `when`
// leaves out draws nothing, nor do its children; has(field): whether the post fills the field, as the page decides it (kit.ts specHas).
export function compositionPictureUses(comp: unknown, spec: unknown, has: Has): PictureUse[] {
  if (!isObj(comp) || !isObj(spec)) return [];
  const pics = specPictures(spec), out: PictureUse[] = [];
  const add = (u: PictureUse) => { if (!out.some((o) => sameUse(o, u))) out.push(u); };
  const whenOk = (w: unknown) => !isObj(w) || ((w.present === undefined || has(w.present)) && (w.absent === undefined || !has(w.absent)));
  const walk = (list: unknown, top: boolean) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (!isObj(el) || !whenOk(el.when)) continue;
      const d = ELEMENTS[el.type];
      const reads = d?.reads && Object.entries<string>(d.readsWhen ?? {}).every(([k, v]) => (el[k] ?? d.own[k]?.default) === v) ? d.reads : null;
      if (reads) {
        const placement = elementPlacement(el, top);
        if (reads === 'graphic') {
          if (typeof el.ref === 'string' && VAULT_REF.test(el.ref)) add({ field: `graphic:${el.ref}`, ref: el.ref, vaultId: el.ref, placement });
        } else {
          // a row shows the gallery's pictures that have a file, at most POST_GALLERY.max of them (kit.ts c.gallery)
          const mine = pics.filter((p) => p.source === reads);
          for (const p of reads === 'gallery' ? mine.slice(0, POST_GALLERY.max) : mine) add({ field: p.field, ref: p.ref, vaultId: vaultIdOf(p.ref), placement });
        }
      }
      walk(el.children, false);
      if (isObj(el.sticker)) walk([el.sticker], false);
    }
  };
  walk(comp.elements, true);
  return out;
}

// The pictures a post uses across the compositions that may draw it (a post's own design and the look's design it falls back to): every
// placement any of them draws a picture in, then every picture of the post none of them draws, with placement null. In the post's order
// (image, avatar, gallery), the graphics after them.
export function pictureUsesOf(comps: unknown[], spec: unknown, has: Has): PictureUse[] {
  if (!isObj(spec)) return [];
  const pics = specPictures(spec), drawn: PictureUse[] = [];
  for (const comp of comps) for (const u of compositionPictureUses(comp, spec, has)) if (!drawn.some((o) => sameUse(o, u))) drawn.push(u);
  const out: PictureUse[] = [];
  for (const p of pics) {
    const mine = drawn.filter((u) => u.field === p.field);
    out.push(...(mine.length ? mine : [{ field: p.field, ref: p.ref, vaultId: vaultIdOf(p.ref), placement: null }]));
  }
  return [...out, ...drawn.filter((u) => u.field.startsWith('graphic:'))];
}
