// Looks as data: the look and composition schema, interpreted onto the design kit (lib/design/directions/kit.ts) by a later step.
// Pure: no Chrome, no I/O beyond the font manifest (font-library.ts). A look is a brand-sized description of a whole way of
// composing a post: look-level sections (canvas, fonts, type, colour, devices, photo, logo, dials) and up to 21 compositions, each a
// tree of up to 40 elements of the types in ELEMENTS. See docs/design.md ("Looks as data: the schema") and look-elements.ts.
//
//   validateLook(look, where, { shipped, fontLibrary })  -> [problem sentences], empty when it can be drawn
//   validateLooks(list, where, opts)                     -> the same for a brand's list of looks
//   lookCatalogue()                                      -> plain data the web editor draws its controls from
//   lookBrief(look)                                      -> kinds, variants, fields and budgets for the AI and the post editor
//   normaliseLook(look)                                  -> the look, deep frozen, defaults filled, compositions given their ids
//   lookHash(look)                                       -> sha256 of the canonical JSON of the normalised look
//
// A composition's id is derived, `<kind>/<index>` (the index among the look's compositions of that kind, in order); it is never stored.
//
// Defaults (what normaliseLook fills in; documented here so the interpreter and the panel agree):
//   description ''                                  canvas.feed.grid.rows 0, head 0     canvas.feed.extraLines []
//   fonts.mono = fonts.label                        type.item = the body's size, lead and weight; type.numeral { track -0.04, figures lining }
//   type.display { case as-typed, ladder [1, .9, .82], trim none, optical false }           type.body.strength 1
//   type.label { upper true, role label }           colour { field primary, sticker accent, accentAsType never, fromPicture brand }
//   devices.rule { hair 1, heavy 4 }  devices.frame { t 0, pad 0 }  devices.highlight { pad [0,0,0,0], tilt 0 }
//   devices.shadow { x 0, y 0, colour ink }  devices.angles all 0  devices.folio no  devices.wordmark { opacity .05, sep dash }
//   photo { treat [], tint primary }  logo { default off, height 44 }  dials { tilt 1, density 0, weightShift 0 }
//   composition: fit margins, accepts [], calm null; fields { required false, max the post's own maximum }
//   element: each property with a `default` in the catalogue (z 0, rot 0, skew 0, origin center, text align left, ...).
import crypto from 'node:crypto';
import {
  ANGLE_NAMES, BASELINES, BODY_SIZES, COLOUR_NAMES, COMMON, ELEMENTS, ELEMENT_TYPES, FIELD_NAMES, FLOW_ONLY, GLYPHS, GROUNDS, ITEM_SIZES, KINDS, KIND_FIELDS, LABEL_SIZES, LENGTH_TOKENS,
  LIMITS, LOOK_SCHEMA, ORIGINS, PAGE, PLACE_FORMS, PLACE_MODIFIERS, POST_FIELDS, POST_ITEMS, POST_REQUIRED, ROW_KEYS, SECTIONS, SIZE_RANGE, STICKER_SHAPES, PHOTO_SHAPES, PHOTO_TREATS, FORMATS, EMPHASES, STYLES,
  SPLIT_SEPARATORS, FORBIDDEN_KEYS, REQUIRED_OWN, descriptorOf, keysOf,
} from './look-elements.ts';
import { FROM_PICTURE, LEVELS, PACK_REF, VAULT_REF, packSha } from './look-desc.ts';
import type { Descriptor } from './look-desc.ts';
import { INK_ON } from './look-static.ts';
import { ICONS, ICON_NAMES } from './icons.ts';
import { INFO_KEYS, INLINE, POST_GALLERY, POST_INFO, POST_LISTS } from './post-spec.ts';
import { LIST_FIELDS, PICTURE_FIELDS, PILL_SHAPES } from './look-elements.ts';
import { CHART_KINDS, CHART_UNITS, POST_CHART } from './chart.ts';
import { validateLook, validateLooks } from './look-validate.ts';
import type { LookPackFile } from './look-validate.ts';

export type { LookPackFile, ValidateLookOptions } from './look-validate.ts';
export { validateLook, validateLooks, LOOK_SCHEMA, KINDS, ELEMENTS, COMMON, SECTIONS, LIMITS, GLYPHS, STICKER_SHAPES, PHOTO_SHAPES, PHOTO_TREATS, FORMATS, EMPHASES, KIND_FIELDS, ELEMENT_TYPES };
export const MAX_LOOKS = LIMITS.looksPerBrand;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- the shapes ----
// A look as written (validateLook checks every part; normaliseLook fills the defaults). Sections are described by SECTIONS (look-elements.ts).
export interface Look {
  schema?: number;
  id?: string;
  name?: string;
  description?: string;
  origin?: string;
  canvas?: Record<string, any>;
  fonts?: Record<string, any>;
  type?: Record<string, any>;
  colour?: Record<string, any>;
  devices?: Record<string, any>;
  photo?: Record<string, any>;
  logo?: Record<string, any>;
  dials?: Record<string, any>;
  compositions?: Composition[];
}
// One element of a composition: its type (ELEMENT_TYPES) and the properties that type takes (keysOf); boxes hold children, a seam a sticker.
export interface LookElement {
  type: string;
  children?: LookElement[];
  sticker?: LookElement;
  [property: string]: any;
}
// A post field a composition shows: whether it is required and its longest text (a list's or chart's entry counts).
export interface CompositionField {
  required?: boolean;
  max?: number;
  min?: number;
}
// One way of drawing a kind of post. `id` (`<kind>/<index>`) is derived by normaliseLook and never stored.
export interface Composition {
  id?: string;
  kind: string;
  name?: string;
  describe?: string;
  ground?: string | { when?: Record<string, any>; ground: string }[];
  fields?: Record<string, CompositionField>;
  accepts?: Record<string, any>[];
  calm?: { maxShare: number } | null;
  levels?: { max: number; ratio?: number };
  fromPicture?: string;
  fit?: string | Record<string, any>;
  elements?: LookElement[];
}
// What lookBrief tells the AI and the post editor about one variant of a kind.
export interface LookBriefVariant {
  index: number;
  name?: string;
  describe?: string;
  fields: Record<string, { required: boolean; max?: number; min?: number; kinds?: string[] }>;
  accepts: Record<string, any>[];
  marks: { pills: boolean; icons: boolean };
  device?: 'phone' | 'tablet';
}
export interface LookBrief {
  id?: string;
  name?: string;
  kinds: Record<string, { variants: LookBriefVariant[] }>;
}
// The graphics one composition of a look places (lookCompositionGraphics).
export interface CompositionGraphics { kind: string; variant: number; name: string; refs: string[] }

// ---- the catalogue ----
const KIND_INFO: Readonly<Record<string, string[]>> = {
  statement: ['Statement', 'One strong line, with an optional sub line.'], figure: ['Figure', 'One big number or figure with its unit.'], list: ['List', 'A headline and two to five short points.'],
  quote: ['Quote', 'A quotation and who said it.'], photo: ['Photo', 'A picture with a headline.'], event: ['Event', 'A date, a place and what is on.'], offer: ['Offer', 'A product or offer with its price or tag.'],
};
const FIELD_INFO: Readonly<Record<string, string[]>> = {
  label: ['Small label', 'A short label (up to 28 characters).'], headline: ['Headline', 'The main line; *an emphasised phrase* is allowed.'], sub: ['Sub line', 'One or two supporting sentences.'],
  big: ['Big figure', 'One short figure like 12 kg or £4.50.'], unit: ['Unit', 'The words that go with the figure.'], quote: ['Quote', 'The quotation.'], by: ['Quote source', 'Who said it.'],
  meta: ['Event line', 'Date, time and place, split by dots.'], tag: ['Tag or price', 'A short word or price for a sticker.'], items: ['List points', 'Two to five short points.'], image: ['Picture', 'The post\'s picture.'],
  cta: ['Button words', 'A short call to action for a button, such as Book now.'], info: ['Info rows', 'One to four labelled rows, such as When, Where and Book on.'],
  gallery: ['Round pictures', 'Two to five pictures in a row, each with an optional name.'],
  chart: ['Chart', 'Numbers drawn as bars, a line, a sparkline, a donut or a progress bar: 2 to 12 points, or one value out of a total.'],
  avatar: ['Portrait picture', 'One picture of the person quoted, cropped round, square or rounded round its focal point.'],
};
// the counted lists of a post: their limits, and what the editor counts per entry
const LIST_INFO: Readonly<Record<string, Record<string, number>>> = { items: { ...POST_ITEMS }, info: { min: POST_INFO.min, max: POST_INFO.max, chars: POST_INFO.value }, gallery: { min: POST_GALLERY.min, max: POST_GALLERY.max, chars: POST_GALLERY.caption } };
const clone = (v: unknown) => JSON.parse(JSON.stringify(v));
// A slot is one element of a fixed type held as a property of its element (not in children): a seam's sticker on its edge.
const SLOT_INFO = { sticker: { of: 'sticker', label: 'Sticker on the edge', help: 'One sticker sitting on the slanted edge. Its place is an anchor or px place measured from the top edge of the split; a negative top lifts it above the edge. It takes no layer.', places: ['anchor', 'px'] } };

// Everything the web editor draws its controls from, and the validator and tests are held to: plain JSON, stable key order.
export function lookCatalogue() {
  const elements: Record<string, any> = {};
  for (const t of ELEMENT_TYPES) {
    const s = ELEMENTS[t], properties: Record<string, any> = {};
    for (const [k, v] of Object.entries<any>(s.own)) properties[k] = { ...v, group: 'own' };
    for (const k of s.common) properties[k] = { ...COMMON[k], group: FLOW_ONLY.includes(k) ? 'flow' : 'common' };
    elements[t] = {
      label: s.label, group: s.group, help: s.help, placement: s.placement, flow: s.flow, container: s.container ?? null, text: s.text, fitted: !!s.fitted,
      required: [...(REQUIRED_OWN[t] ?? [])], properties,
      ...(s.sticker ? { slots: { sticker: { ...SLOT_INFO.sticker } } } : {}),
    };
  }
  const fields = Object.fromEntries(FIELD_NAMES.map((f) => [f, {
    label: FIELD_INFO[f][0], help: FIELD_INFO[f][1],
    // (a counted list is type "items" for the editor: it is judged by how many entries it has)
    ...(Object.hasOwn(LIST_INFO, f) ? { type: 'items', ...LIST_INFO[f] } : PICTURE_FIELDS.includes(f) ? { type: 'image' } : f === 'chart' ? { type: 'chart', min: POST_CHART.min, max: POST_CHART.max, chars: POST_CHART.label, kinds: [...CHART_KINDS], units: [...CHART_UNITS] } : { type: 'text', max: POST_FIELDS[f].max, emphasis: !!POST_FIELDS[f].emphasis }),
  }]));
  const composition = {
    properties: {
      kind: { kind: 'enum', values: [...KINDS], label: 'Kind', help: 'What sort of post it draws.' },
      name: { kind: 'text', max: LIMITS.name, label: 'Name', help: 'Shown in the panel and to the AI; never placed in an image.' },
      describe: { kind: 'text', max: LIMITS.description, label: 'Description', help: 'One or two sentences on how it looks and when to use it, for people and the AI.' },
      ground: { kind: 'oneOf', values: GROUNDS, label: 'Page colour', help: 'The page colour, or a list of cases ({ when, ground }) with the last having no condition.', maxCases: LIMITS.groundCases },
      fields: { kind: 'fields', label: 'Fields', help: 'The post fields it shows, each with whether it is required and its longest text (never more than a post allows).' },
      accepts: { kind: 'accepts', label: 'Accepts', help: 'Rules on the words it can draw (at most maxChars and, optionally, at least minChars characters of a part of the headline); when they fail the next variant of the kind is used.', max: LIMITS.accepts, parts: ['all', 'pre', 'phrase'] },
      calm: { kind: 'object', props: { maxShare: { kind: 'number', min: 0.45, max: 0.8, step: 0.01 } }, label: 'Empty space', help: 'A deliberately empty area, as a share of the page (0.45 to 0.8).' },
      levels: { kind: 'object', props: { max: { kind: 'number', min: LEVELS.min, max: LEVELS.max, step: 1, int: true }, ratio: { kind: 'number', min: LEVELS.ratioMin, max: LEVELS.ratioMax, step: 0.01, default: LEVELS.ratio } }, required: ['max'], label: 'Type sizes', help: `How many sizes of type the page may set (${LEVELS.min} when left out, at most ${LEVELS.max}). With more than ${LEVELS.min}, each size must be at least the ratio times the next smaller one (${LEVELS.ratio} when left out) and the headline the largest.` },
      fromPicture: { kind: 'enum', values: [...FROM_PICTURE], label: 'Page colour from the picture', help: 'This design\'s own choice over the look\'s (Colour, Page colour from the picture): brand, auto or picture. Leave out to follow the look.' },
      fit: { kind: 'oneOf', values: ['margins', 'frame'], props: { pad: [0, 300], top: [0, 300], bottom: [0, 300] }, label: 'Text fit', help: 'The margins text must stay inside.' },
      elements: { kind: 'elements', label: 'Elements', help: 'The layers, back to front.', maxNodes: LIMITS.nodes, maxDepth: LIMITS.depth },
    },
  };
  return clone({
    schema: LOOK_SCHEMA,
    limits: { ...LIMITS },
    page: { ...PAGE },
    kinds: Object.fromEntries(KINDS.map((k) => [k, { label: KIND_INFO[k][0], help: KIND_INFO[k][1], fields: KIND_FIELDS[k], required: POST_REQUIRED[k] }])),
    fields,
    lists: {
      grounds: GROUNDS, angles: ANGLE_NAMES, lengthTokens: LENGTH_TOKENS, origins: ORIGINS, glyphs: GLYPHS, stickerShapes: STICKER_SHAPES, photoShapes: PHOTO_SHAPES, photoTreats: PHOTO_TREATS,
      styles: STYLES, emphases: EMPHASES, formats: FORMATS, splitSeparators: SPLIT_SEPARATORS, rowKeys: ROW_KEYS, baselines: BASELINES, roles: COLOUR_NAMES, fillRoles: Object.keys(INK_ON),
      bodySizes: BODY_SIZES, itemSizes: ITEM_SIZES, labelSizes: LABEL_SIZES, forbiddenKeys: FORBIDDEN_KEYS,
      icons: ICON_NAMES, iconLabels: Object.fromEntries(ICON_NAMES.map((n) => [n, (ICONS as Readonly<Record<string, { label: string }>>)[n].label])), infoKeys: INFO_KEYS, pillShapes: PILL_SHAPES,
    },
    inline: { ...INLINE },
    sizeRange: SIZE_RANGE,
    inkOn: INK_ON,
    common: COMMON,
    place: { forms: PLACE_FORMS, modifiers: PLACE_MODIFIERS },
    elements,
    sections: SECTIONS,
    composition,
  });
}

// ---- the brief: what the AI and the post editor need to know about a look ----
// kinds the look has a composition for, each with its variants in order (the variant a post names is the index here).
// Each variant also says which of the headline's inline marks it draws (marks: { pills, icons }): a design without them shows [[pill]] words
// plainly and leaves {{icon}} marks out (kit inlineMarks), so the post editor can say so.
// Which inline marks a composition's headline elements draw (at any depth): a text element of the headline with `pills` or `icons`.
function headlineMarks(comp: Composition): LookBriefVariant['marks'] {
  const out = { pills: false, icons: false };
  const walk = (list: unknown) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (!isObj(el)) continue;
      if (el.type === 'text' && el.field === 'headline') { if (isObj(el.pills)) out.pills = true; if (isObj(el.icons)) out.icons = true; }
      walk(el.children);
    }
  };
  walk(comp?.elements);
  return out;
}
export function lookBrief(look: Look | null | undefined): LookBrief {
  const kinds: LookBrief['kinds'] = {};
  for (const c of Array.isArray(look?.compositions) ? look.compositions : []) {
    if (!isObj(c) || !KINDS.includes(c.kind)) continue;
    const entry = (kinds[c.kind] ??= { variants: [] });
    const fields: Record<string, any> = {};
    for (const [name, f] of Object.entries<any>(isObj(c.fields) ? c.fields : {})) {
      const required = isObj(f) && (f.required === true || POST_REQUIRED[c.kind].includes(name));
      const max = isObj(f) && f.max !== undefined ? f.max : Object.hasOwn(POST_LISTS, name) ? POST_LISTS[name].max : POST_FIELDS[name]?.max;
      fields[name] = { required, ...(max !== undefined ? { max } : {}), ...(Object.hasOwn(POST_LISTS, name) && isObj(f) && f.min !== undefined ? { min: f.min } : {}) };
      // a chart: the kinds the composition's chart elements draw (in their order), and its point counts
      if (name === 'chart') fields[name] = { required, kinds: chartKindsOf(c), min: isObj(f) && f.min !== undefined ? f.min : POST_CHART.min, max: isObj(f) && f.max !== undefined ? f.max : POST_CHART.max };
    }
    const device = compositionDevice(c);
    entry.variants.push({ index: entry.variants.length, name: c.name, describe: c.describe, fields, accepts: clone(Array.isArray(c.accepts) ? c.accepts : []), marks: headlineMarks(c), ...(device ? { device } : {}) });
  }
  return { id: look?.id, name: look?.name, kinds };
}

// The chart kinds a composition's chart elements draw, each once, in the order the elements list them (at any depth).
export function chartKindsOf(comp: Partial<Composition> | null | undefined): string[] {
  const out: string[] = [];
  const walk = (list: unknown) => { for (const el of Array.isArray(list) ? list : []) { if (!isObj(el)) continue; if (el.type === 'chart') for (const k of Array.isArray(el.kinds) ? el.kinds : ['bar']) if (CHART_KINDS.includes(k) && !out.includes(k)) out.push(k); walk(el.children); } };
  walk(comp?.elements);
  return out;
}

// ---- the device a composition draws round its picture ----
// 'phone' or 'tablet' when one of its elements (at any depth) is a device: its picture is then a screenshot (a bare one, the device drawn round it,
// or a capture with the device already drawn); null when it draws none. Read from the look as written.
export function compositionDevice(comp: Partial<Composition> | null | undefined): 'phone' | 'tablet' | null {
  let out: 'phone' | 'tablet' | null = null;
  const walk = (list: unknown) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (out || !isObj(el)) continue;
      if (el.type === 'device') { out = el.model === 'tablet' ? 'tablet' : 'phone'; return; }
      walk(el.children);
    }
  };
  walk(comp?.elements);
  return out;
}

// ---- brand graphics a composition places ----
// The vault ids its `graphic` elements name (at any depth), in order, each once. Only well-formed ids (look-desc VAULT_REF) are listed;
// the validator refuses any other. The app finds the files by these ids; a look never names a path.
export function compositionGraphicRefs(comp: Partial<Composition> | null | undefined): string[] {
  const out: string[] = [];
  const walk = (list: unknown) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (!isObj(el)) continue;
      if (el.type === 'graphic' && typeof el.ref === 'string' && VAULT_REF.test(el.ref) && !out.includes(el.ref)) out.push(el.ref);
      walk(el.children);
      if (isObj(el.sticker)) walk([el.sticker]);
    }
  };
  walk(comp?.elements);
  return out;
}
// ---- files of a template pack a look draws with ----
// The pack pictures a composition's `graphic` elements name (at any depth): the refs as written (pack:<sha256>), in order, each once. Kept apart
// from compositionGraphicRefs: a pack file is template data, not a vault item, and carries no usage rules.
export function compositionPackRefs(comp: Partial<Composition> | null | undefined): string[] {
  const out: string[] = [];
  const walk = (list: unknown) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (!isObj(el)) continue;
      if (el.type === 'graphic' && typeof el.ref === 'string' && PACK_REF.test(el.ref) && !out.includes(el.ref)) out.push(el.ref);
      walk(el.children);
      if (isObj(el.sticker)) walk([el.sticker]);
    }
  };
  walk(comp?.elements);
  return out;
}
// The files of a template pack a look uses: the sha256 of each (no `pack:`), each once: the fonts its roles name, then the pictures its
// compositions place. Read from the look as written; nothing is validated here.
export function lookPackFiles(look: Look | null | undefined): string[] {
  const out: string[] = [];
  const add = (ref: unknown) => { if (typeof ref === 'string' && PACK_REF.test(ref) && !out.includes(packSha(ref))) out.push(packSha(ref)); };
  for (const f of Object.values(isObj(look?.fonts) ? look.fonts : {})) if (isObj(f) && f.source === 'pack') add(f.file);
  for (const c of Array.isArray(look?.compositions) ? look.compositions : []) for (const r of compositionPackRefs(c)) add(r);
  return out;
}

// The composition `index` of `kind` in a look (as lookBrief numbers them) with the graphics it places: { kind, variant, name, refs },
// or null when the look has no such composition. Read from the look as written; nothing is validated here.
export function lookCompositionGraphics(look: Look | null | undefined, kind: string, index: number): CompositionGraphics | null {
  const comps = (Array.isArray(look?.compositions) ? look.compositions : []).filter((c: any) => isObj(c) && c.kind === kind);
  const comp = Number.isInteger(index) ? comps[index] : undefined;
  if (!comp) return null;
  return { kind, variant: index, name: typeof comp.name === 'string' ? comp.name : `${kind} ${index + 1}`, refs: compositionGraphicRefs(comp) };
}

// ---- a post's own design ----
// A post may carry its own composition (design.composition): one composition in this schema, for the post's kind, drawn with the brand's look in
// place of a variant of the look (directions/index.ts renderPostWithLook). It is held to exactly what a composition of the look is held to:
// the look with its compositions replaced by this one passes validateLook (every bound, fixed list, palette role, element type and static
// check, with the look's own grounds, fonts, angles and grid). A shipped look is held as its own copy. At most OWN_DESIGN.bytes of JSON.
export const OWN_DESIGN = Object.freeze({ bytes: 64 * 1024 });
// The look a post's own design is drawn with: the look's settings and this one composition.
export function lookWithOwnDesign(look: unknown, comp: Composition): Look {
  const base = isObj(look) ? look : {};
  return { ...base, ...(base.origin === 'shipped' ? { origin: `copy:shipped:${typeof base.id === 'string' ? base.id : 'look'}` } : {}), compositions: [comp] };
}
// -> [problem sentences], empty when the post's own design can be drawn with the look. kind: the post's kind. opts.packFiles: the files of a
// template pack the brand carries (brand.json packFiles), so that a look drawing with a pack's font, and a design placing a listed pack picture, pass.
export function postCompositionProblems(comp: unknown, look: unknown, kind?: string, opts: { packFiles?: readonly LookPackFile[] } = {}): string[] {
  if (!isObj(comp)) return ['must be one design: an object like { "kind": "statement", "name": "...", "ground": "paper", "fields": {...}, "elements": [...] }'];
  let size = 0;
  try { size = JSON.stringify(comp).length; } catch { return ['cannot be written as JSON']; }
  if (size > OWN_DESIGN.bytes) return [`is ${Math.round(size / 1024)} KB; a post's own design is at most ${OWN_DESIGN.bytes / 1024} KB`];
  if (typeof kind === 'string' && comp.kind !== kind) return [`is a design of ${typeof comp.kind === 'string' && KINDS.includes(comp.kind) ? `a ${comp.kind}` : 'another kind of'} post; this post is a ${kind}`];
  if (!isObj(look)) return ['needs the brand\'s look to be drawn with'];
  return validateLook(lookWithOwnDesign(look, comp as Composition), 'design', { packFiles: opts.packFiles }).map((p: string) => p.replace(/^design(?: "[^"]*")?: compositions\[0\](?:\.|: )?/, '').replace(/^design(?: "[^"]*")?: /, 'the look: ').trim());
}

// ---- normalise and hash ----
const hasDefaults = (desc: Descriptor): boolean => desc.default !== undefined || (desc.kind === 'object' && Object.values(desc.props!).some(hasDefaults));
function fill(desc: Descriptor, v: unknown): unknown {
  if (!isObj(v) || desc.kind !== 'object') return v;
  for (const [k, sub] of Object.entries<Descriptor>(desc.props!)) {
    if (v[k] === undefined) { if (sub.default !== undefined) v[k] = clone(sub.default); else if (sub.kind === 'object' && !sub.required && hasDefaults(sub)) v[k] = fill(sub, {}); }
    else v[k] = fill(sub, v[k]);
  }
  return v;
}
function fillElement(el: Record<string, any>, top = true): Record<string, any> {
  const out = { ...el };
  for (const k of keysOf(el.type)) {
    if (k === 'type' || k === 'children' || k === 'sticker' || k === 'place' || (k === 'z' && !top)) continue;
    const desc = descriptorOf(el.type, k);
    if (out[k] === undefined && desc.default !== undefined) out[k] = clone(desc.default);
    else if (out[k] !== undefined) out[k] = fill(desc, out[k]);
  }
  if (Array.isArray(el.children)) out.children = el.children.map((c: Record<string, any>) => fillElement(c, false));
  if (isObj(el.sticker)) out.sticker = fillElement(el.sticker, false);
  return out;
}
const deepFreeze = (o: any) => // any: returns its argument as it came
  { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };

export function normaliseLook(look: unknown): Look {
  if (!isObj(look)) throw new TypeError('normaliseLook: a look must be an object');
  const l = clone(look);
  l.description ??= '';
  for (const [name, desc] of Object.entries(SECTIONS)) {
    if (l[name] === undefined) { if (hasDefaults(desc)) l[name] = {}; else continue; }
    l[name] = fill(desc, l[name]);
  }
  if (isObj(l.fonts) && l.fonts.mono === undefined && l.fonts.label !== undefined) l.fonts.mono = clone(l.fonts.label);
  if (isObj(l.type)) {
    l.type.item ??= isObj(l.type.body) ? { size: l.type.body.size, lead: l.type.body.lead, weight: l.type.body.weight } : undefined;
    if (l.type.item === undefined) delete l.type.item;
    l.type.numeral ??= { track: -0.04, figures: 'lining' };
  }
  l.devices ??= {};
  l.devices.highlight ??= { pad: [0, 0, 0, 0], tilt: 0 };
  l.devices.shadow ??= { x: 0, y: 0, colour: 'ink' };
  l.compositions = (Array.isArray(l.compositions) ? l.compositions : []).map((c: any) => ({ ...c, kind: c.kind }));
  const index: Record<string, any> = {};
  l.compositions = l.compositions.map((c: any) => {
    const i = (index[c.kind] = (index[c.kind] ?? -1) + 1);
    const fields: Record<string, any> = {};
    for (const [name, f] of Object.entries<any>(c.fields ?? {})) fields[name] = { ...f, required: f.required === true || POST_REQUIRED[c.kind]?.includes(name) || false, ...(!LIST_FIELDS.includes(name) && !PICTURE_FIELDS.includes(name) && name !== 'chart' ? { max: f.max ?? POST_FIELDS[name]?.max } : {}) };
    return { ...c, id: `${c.kind}/${i}`, fields, accepts: c.accepts ?? [], calm: c.calm ?? null, fit: c.fit ?? 'margins', elements: (c.elements ?? []).map((e: any) => fillElement(e, true)) };
  });
  return deepFreeze(l);
}

// Sorted-key JSON, so that two looks that mean the same write the same bytes.
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
export const lookHash = (look: unknown): string => crypto.createHash('sha256').update(canonicalJson({ schema: LOOK_SCHEMA, look: normaliseLook(look) })).digest('hex');
