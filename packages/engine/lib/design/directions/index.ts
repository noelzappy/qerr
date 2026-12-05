// The `post` template: a post is drawn with a look written as data (lib/design/look.ts), validated first and drawn by the interpreter
// (directions/interpret.ts) with the kit (directions/kit.ts). The brand's look is the entry of brand.looks its style.direction names, or the
// shipped Clean look for a brand that names none (lookOfBrand). See docs/design.md ("Looks as data: the schema").
import { DesignError } from '../errors.ts';
import { palette } from './colour.ts';
import { displayTarget } from '../checks.ts';
import { fontFacesFor } from '../font-library.ts';
import { grainUri, makeContext, numberElements } from './kit.ts';
import fs from 'node:fs';
import { canonicalJson, compositionDevice, compositionGraphicRefs, lookBrief, lookWithOwnDesign, normaliseLook, postCompositionProblems, validateLook } from '../look.ts';
import { POST_FIELDS, POST_ITEMS, POST_KINDS, POST_LISTS, POST_REQUIRED, seenText } from '../post-spec.ts';
import { accentPlan, paletteCss } from './colour.ts';
import { EMOJI_ALIAS, SYMBOLS_ALIAS, emojiFacesFor, fontAlias, symbolFacesFor } from '../font-library.ts';
import { fontNeedsFor, tokensFromLook } from './look-tokens.ts';
import { readPackFile } from '../pack-files.ts';
import { codepointsOf } from '../font-cmap.ts';
import { packWeights } from '../look-validate.ts';
import { fontUsage, renderComposition } from './interpret.ts';
import { emphasisParts, specHas } from './kit.ts';
import { pictureUsesOf, type PictureUse } from '../placements.ts';
import crypto from 'node:crypto';
import { CHART_UNITS, POST_CHART } from '../chart.ts';
import { levelsOf } from '../look-static.ts';
import { LEVELS, packSha } from '../look-desc.ts';

// The variant a post gets when it names none: a hash of its name and words, so a batch varies but a re-render never changes.
export function chooseVariant(spec, count) {
  if (count <= 1) return 0;
  const seed = [spec.name, spec.kind, spec.label, spec.headline, spec.big, spec.quote, spec.meta, spec.tag, ...(Array.isArray(spec.items) ? spec.items : [])].filter((v) => typeof v === 'string').join('|');
  let h = 2166136261;
  for (const ch of seed) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0) % count;
}

// (every word the page may set picks the font subsets: the fields, the list items, an info block's labels and values and the pictures' names)
const listWords = (spec) => [
  ...(Array.isArray(spec.items) ? spec.items : []),
  ...(Array.isArray(spec.info) ? spec.info.flatMap((r) => (r && typeof r === 'object' ? [r.key, r.value] : [])) : []),
  ...(Array.isArray(spec.gallery) ? spec.gallery.map((p) => (p && typeof p === 'object' ? p.caption : undefined)) : []),
];
const wordsOfPage = (spec, brand, folioText) => [brand.name, folioText, ...['label', 'headline', 'sub', 'big', 'unit', 'quote', 'by', 'meta', 'tag', 'cta'].map((f) => spec[f]), ...listWords(spec)].filter((v) => typeof v === 'string').join(' ');

// The template function of a `post`: (spec, ctx) -> { body, bodyClass, bodyAttrs, sheet, css, warnings, fit, post }.
// ctx: { size, brand, counter?, folio?, date?, image(path), imageSize(path) } as for every page (render.ts preparePage).
// The brand's look (brand.looks, the one its style.direction names; the shipped Clean look for a brand that names none) is drawn by the
// interpreter, after validation.
export function renderPost(spec, ctx) {
  const own = lookOfBrand(ctx.brand);
  if (!own) throw new DesignError(`the brand's style.direction "${String(ctx.brand?.style?.direction).slice(0, 30)}" names none of its looks`);
  return renderPostWithLook(own, spec, ctx, { shipped: false });
}

// The variant a post gets and the one that draws it: the named or hashed variant, then the next that accepts the words (see renderPost).
function pickVariant(spec, list, id) {
  const variant = spec.variant ?? chooseVariant({ ...spec, name: spec.name }, list.length);
  if (!Number.isInteger(variant) || variant < 0 || variant >= list.length) throw new DesignError(`the ${id} look has ${list.length} ${spec.kind} variant${list.length === 1 ? '' : 's'} (0 to ${list.length - 1}), not ${String(variant).slice(0, 8)}`);
  // A composition may decline content it cannot draw well (accepts(spec) is false): the next variant of the kind, in order and
  // wrapping round, is used instead. When none accepts it, the post is refused.
  let used = variant;
  // A look's design whose picture is required is passed over for a post without one, and a design that shows no picture for a post with one,
  // when another design of the kind fits (the next in order): a figure without a picture never lands on "Number over photo", and a picture is
  // not dropped while a design of its kind could show it. Only when no variant was asked for.
  if (spec.variant === undefined) {
    const pic = typeof spec.image === 'string' && spec.image !== '';
    const fits = (c) => (c.data?.fields?.image ? (pic || !c.data.fields.image.required) : !pic);
    if (!fits(list[used])) for (let i = 1; i < list.length; i++) { const j = (variant + i) % list.length; if (fits(list[j])) { used = j; break; } }
  }
  for (let i = 0; i < list.length && typeof list[used].accepts === 'function' && !list[used].accepts(spec); i++) used = (used + 1) % list.length;
  if (typeof list[used].accepts === 'function' && !list[used].accepts(spec)) throw new DesignError(`no ${spec.kind} composition of the ${id} look can draw these words`);
  return { variant, used, fellBackFrom: used === variant ? null : list[variant].id };
}

// ---- looks written as data ----
// resolveLook: validate FIRST (an invalid look never reaches the interpreter), then normalise. Memoised by the content of the look (no state per brand).
// packFiles: the files of a template pack the brand carries (brand.json packFiles), which the look may name (validateLook's option).
const memo = new Map();
export function resolveLook(raw, { shipped = false, packFiles = undefined }: { shipped?: boolean; packFiles?: any } = {}) {
  let key;
  try { key = crypto.createHash('sha256').update(`${shipped ? 's' : 'b'}${canonicalJson(raw)}|${packFiles === undefined ? '-' : canonicalJson(packFiles)}`).digest('hex'); } catch { key = null; }
  if (key && memo.has(key)) return memo.get(key);
  const problems = validateLook(raw, 'look', { shipped, packFiles });
  const out = problems.length ? { problems } : { problems: [], look: normaliseLook(raw), comps: null };
  if (out.look) out.comps = adapt(out.look);
  deepFreeze(out);
  if (key) { if (memo.size >= 64) memo.delete(memo.keys().next().value); memo.set(key, out); }
  return out;
}

// a design's own type levels (more than three, opt-in): { max, ratio } as numbers the page carries, else undefined
const levelsAttr = (cp) => { const l = levelsOf(cp); return l.ratio === null || l.max <= LEVELS.min ? undefined : { max: l.max, ratio: l.ratio }; };
const deepFreeze = (o) => { if (o && (typeof o === 'object' || typeof o === 'function') && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };
// the compositions of a normalised look as the registry's shape (id, name, fields, words, ground, accepts, render ...), by kind
function adapt(look) {
  const byKind: Record<string, any> = {};
  look.compositions.forEach((cp) => {
    const index = (byKind[cp.kind] ??= []).length, tokensProbe = null;
    const groundOf = (spec) => {
      if (typeof cp.ground === 'string') return cp.ground;
      const has = (f) => (Object.hasOwn(POST_LISTS, f) ? Array.isArray(spec[f]) && spec[f].length > 0 : f === 'image' ? typeof spec.image === 'string' && spec.image !== '' : f === 'avatar' ? !!spec.avatar && typeof spec.avatar === 'object' && typeof spec.avatar.image === 'string' && spec.avatar.image !== '' : typeof spec[f] === 'string' && spec[f] !== '');
      for (const g of cp.ground) if (!g.when || ((g.when.present === undefined || has(g.when.present)) && (g.when.absent === undefined || !has(g.when.absent)))) return g.ground;
      return cp.ground[cp.ground.length - 1].ground;
    };
    const seen = (v) => [...seenText(v)].length;
    byKind[cp.kind].push({
      id: `${look.id}/${cp.kind}/${index}`, name: cp.name, describe: cp.describe, fields: Object.keys(cp.fields), words: Object.fromEntries(Object.entries<any>(cp.fields).filter(([f, v]) => f !== 'items' && f !== 'image' && f !== 'avatar' && v.max).map(([f, v]) => [f, v.max])),
      ground: typeof cp.ground === 'string' ? cp.ground : cp.ground[cp.ground.length - 1].ground, groundOf, calm: cp.calm ? { maxShare: cp.calm.maxShare } : undefined, levels: levelsAttr(cp), fitSpec: cp.fit,
      dark: groundDark(cp), bodyOnField: bodyOnField(cp),
      accepts: cp.accepts.length ? (spec) => cp.accepts.every((r) => {
        if (Object.hasOwn(POST_LISTS, r.field)) { const n = Array.isArray(spec[r.field]) ? spec[r.field].length : 0; return (r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max); }
        if (typeof spec[r.field] !== 'string') return true;
        const part = r.part ?? 'all', t = part === 'all' ? spec[r.field] : emphasisParts(spec[r.field])[part];
        return seen(t) <= r.maxChars && (r.minChars === undefined || seen(t) >= r.minChars);
      }) : undefined,
      data: cp,
    });
  });
  return byKind;
}
const groundDark = (cp) => { const g = typeof cp.ground === 'string' ? [cp.ground] : cp.ground.map((x) => x.ground); return g.some((x) => x === 'field' || x === 'dark'); };
// whether small body text sits directly on the field colour (so the field must carry the stricter body target)
function bodyOnField(cp) {
  const FIELDS = ['field', 'field-deep', 'dark', 'primary'];
  const base = (typeof cp.ground === 'string' ? [cp.ground] : cp.ground.map((x) => x.ground)).some((x) => x === 'field' || x === 'dark') ? 'field' : 'paper';
  const walk = (list, bg) => list.some((e) => {
    const here = e.fill && ['box', 'band'].includes(e.type) ? e.fill : bg;
    if (e.type === 'text' && ['sub', 'items'].includes(e.field) && FIELDS.includes(here)) return true;
    return walk([...(e.children ?? []), ...(e.sticker ? [e.sticker] : [])], e.type === 'sticker' ? 'paper' : here);
  });
  return walk(cp.elements, base);
}

// Draws a post with a look written as data. look: the raw look (validated here: a refusal lists the validator's problems and nothing is
// drawn); opts.shipped: the engine's own shipped looks (origin "shipped") are accepted. The brand's own looks reach this through renderPost.
// The files of a template pack the look may name are the brand's (ctx.brand.packFiles); the renderer reads them through that list only.
export function renderPostWithLook(look, spec, ctx, { shipped = false } = {}) {
  const packFiles = ctx?.brand?.packFiles;
  const r = resolveLook(look, { shipped, packFiles });
  if (r.problems.length) throw new DesignError(`this look cannot be drawn: ${r.problems.slice(0, 4).join('; ')}${r.problems.length > 4 ? `; and ${r.problems.length - 4} more` : ''}`);
  // A post's own design (spec.composition): the look's settings with this one composition, validated as the look's own compositions are; it
  // draws the post in place of a variant. Every refusal is a DesignError that says so, so the caller can draw the look's variant instead.
  if (spec.composition !== undefined) {
    const own = ownDesign(look, spec, { packFiles });
    if (own.problem) throw new DesignError(`this post's own design cannot be drawn: ${own.problem}`);
    return draw({ spec, ctx, comp: own.comp, tokens: tokensFromLook(own.look, ctx.brand), direction: own.look.id, used: 0, fellBackFrom: null, look: own.look, own: true });
  }
  const list = r.comps[spec.kind] ?? [];
  if (!list.length) throw new DesignError(`the ${r.look.id} look has no ${spec.kind} composition`);
  const { used, fellBackFrom } = pickVariant(spec, list, r.look.id);
  const comp = list[used], tokens = tokensFromLook(r.look, ctx.brand);
  return draw({ spec, ctx, comp, tokens, direction: r.look.id, used, fellBackFrom, look: r.look });
}

// A post's own composition resolved with the look: { look, comp } (the adapted composition), or { problem } (why it cannot draw this post).
export function ownDesign(look, spec, { packFiles = undefined }: { packFiles?: any } = {}) {
  const bad = postCompositionProblems(spec.composition, look, spec.kind, { packFiles });
  if (bad.length) return { problem: `${bad.slice(0, 3).join('; ')}${bad.length > 3 ? `; and ${bad.length - 3} more` : ''}` };
  const r = resolveLook(lookWithOwnDesign(look, spec.composition), { shipped: false, packFiles });
  const comp = r.problems.length ? null : r.comps[spec.kind]?.[0];
  if (!comp) return { problem: r.problems[0] ?? `it is not a ${spec.kind} design` };
  if (typeof comp.accepts === 'function' && !comp.accepts(spec)) return { problem: 'it does not take these words (its accepts rules)' };
  const pic = typeof spec.image === 'string' && spec.image !== '';
  if (comp.data.fields.image?.required && !pic) return { problem: 'it needs a picture and the post has none' };
  return { look: r.look, comp };
}

// ---- which composition draws a post ----
// The one chooser behind postCompositionGraphics, postCompositionDevice, usedComposition and pictureUses: the compositions that may draw `spec`
// (a post), chosen as renderPostWithLook chooses them (the same pickVariant). { kind, base, own }: base is the look's variant { variant, comp,
// fellBackFrom } (the named or hashed variant, then the next that takes the post), or null when none takes it; own is a post's own design
// (spec.composition) that passes its checks, else null. A post with its own design is drawn with it, and with base when a check on the page
// refuses it. null when the look is invalid, the spec is not an object, or neither can draw the post. No page is built.
// opts.packFiles: the brand's pack files (brand.json packFiles), for a look that names files of a template pack.
type ChooseOpts = { shipped?: boolean; packFiles?: any };
export function postComposition(look, spec, { shipped = false, packFiles = undefined }: ChooseOpts = {}) {
  const r = resolveLook(look, { shipped, packFiles });
  if (r.problems.length || !isObjSpec(spec)) return null;
  const base = lookVariant(r, spec.composition === undefined ? spec : { ...spec, composition: undefined });
  const own = spec.composition === undefined ? null : ownDesign(look, spec, { packFiles });
  const ownComp = own && !own.problem ? own.comp : null;
  if (!base && !ownComp) return null;
  return { kind: spec.kind, base, own: ownComp, look: r.look };
}
function lookVariant(r, spec) {
  const list = Object.hasOwn(r.comps, spec.kind) ? r.comps[spec.kind] : [];
  if (!list.length) return null;
  try {
    const { used, fellBackFrom } = pickVariant(spec, list, r.look.id);
    return { variant: used, comp: list[used], fellBackFrom };
  } catch (e) { if (e instanceof DesignError) return null; throw e; }
}

// The composition of a look written as data that will draw `spec` (a post), with the brand graphics it places: { kind, variant, name, refs }.
// A post's own design places its own graphics and those of the look's variant it falls back to ({ ..., own: true }). null when the look is
// invalid or has no composition that takes the post (drawing it is refused then, with the reason). No page is built.
export function postCompositionGraphics(look, spec, { shipped = false, packFiles = undefined }: ChooseOpts = {}) {
  const p = postComposition(look, spec, { shipped, packFiles });
  if (!p) return null;
  const base = p.base ? { kind: p.kind, variant: p.base.variant, name: p.base.comp.name, refs: compositionGraphicRefs(p.base.comp.data) } : null;
  if (p.own) return { kind: p.kind, variant: 0, name: p.own.name, own: true, refs: [...new Set([...compositionGraphicRefs(p.own.data), ...(base?.refs ?? [])])] };
  return base;
}
const isObjSpec = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// The device the composition that will draw `spec` (a post) draws round its picture: { kind, variant, name, device: 'phone' | 'tablet' | null }
// (a post's own design: its own, { ..., own: true }), or null when the look is invalid or has no composition that takes the post. No page is built.
export function postCompositionDevice(look, spec, { shipped = false, packFiles = undefined }: ChooseOpts = {}) {
  const p = postComposition(look, spec, { shipped, packFiles });
  if (!p) return null;
  if (p.own) return { kind: p.kind, variant: 0, name: p.own.name, own: true, device: compositionDevice(p.own.data) };
  return p.base ? { kind: p.kind, variant: p.base.variant, name: p.base.comp.name, device: compositionDevice(p.base.comp.data) } : null;
}

// The look's composition that draws `spec` (a post), as the renderer picks it: { kind, variant, name, fellBackFrom? } (fellBackFrom: the id
// of the variant named or hashed, when another was drawn in its place, as the page's post.fellBackFrom says). A post with its own design is
// judged on the look's variant it falls back to when a check refuses the own design ({ ..., own: true }): usage rules hold for every design
// that may draw it. null when no composition of the look takes the post (also when only its own design could: it then has no look's design
// to fall back to). No page is built.
export function usedComposition(look, spec, { shipped = false, packFiles = undefined }: ChooseOpts = {}) {
  const p = postComposition(look, spec, { shipped, packFiles });
  if (!p?.base) return null;
  return { kind: p.kind, variant: p.base.variant, name: p.base.comp.name, ...(p.base.fellBackFrom ? { fellBackFrom: p.base.fellBackFrom } : {}), ...(p.own ? { own: true } : {}) };
}

// The pictures `spec` (a post) uses and where each is drawn (placements.ts PictureUse): the post's image, avatar and gallery pictures and the
// brand graphics the composition places, for every composition that may draw it (its own design and the look's variant it falls back to).
// Each graphic says which placed it (`from`: 'own' for the post's own design, counted as a use; 'look' for the look's composition, part
// of its template and not counted). A picture of the post that no composition draws, or every picture when none takes the post, has placement null. No page is built.
export function pictureUses(look, spec, { shipped = false, packFiles = undefined }: ChooseOpts = {}): PictureUse[] {
  if (!isObjSpec(spec)) return [];
  const p = postComposition(look, spec, { shipped, packFiles });
  const comps = [
    ...(p?.own?.data ? [{ data: p.own.data, from: 'own' as const }] : []),
    ...(p?.base?.comp.data ? [{ data: p.base.comp.data, from: 'look' as const }] : []),
  ];
  return pictureUsesOf(comps, spec, (f) => specHas(spec, f), p?.look);
}

const num4 = (v) => +Number(v).toFixed(4);
// the look's custom properties on the page's root: numbers and fixed words only
function lookRoot(look, tokens) {
  const hl = look.devices.highlight, [t, r, b, l] = hl.pad, d = look.type.display;
  const stretch = look.fonts.display.source === 'library' ? look.fonts.display.stretch : undefined;
  return [`--k-dstretch:${stretch ? num4(stretch) : 100}%`, ...(look.fonts.display.source === 'library' && look.fonts.display.opsz ? [`--k-dvar:'opsz' ${num4(look.fonts.display.opsz)}`] : []), `--k-dcase:${d.case === 'upper' ? 'uppercase' : 'none'}`, `--k-dword:${num4(d.wordSpace ?? 0)}em`, `--k-hl-top:${num4(t)}em`, `--k-hl-h:${num4(1 - t - b)}em`, `--k-hl-pr:${num4(r)}em`, `--k-hl-pl:${num4(l)}em`, `--k-hl-tilt:${num4(hl.tilt)}deg`].join(';');
}
// fonts.emoji: the page's words hold an emoji, so the engine's emoji font stands right after the role's own (font-library.ts emojiFacesFor);
// fonts.symbols: they hold a currency sign the fallback is for, so it stands after that (symbolFacesFor)
const tailOf = (fonts) => `${fonts?.emoji ? `'${EMOJI_ALIAS}',` : ''}${fonts?.symbols ? `'${SYMBOLS_ALIAS}',` : ''}`;
function lookStack(tokens, role, fonts) {
  const f = tokens.fonts[role], e = tailOf(fonts);
  if (f.pack) return `'${f.family}',${e}${f.fallback.replace(/"/g, "'")}`;
  return f.brandVar ? `var(${f.brandVar}),${e}${f.fallback.replace(/"/g, "'")}` : `'${fontAlias(f.family)}',${e}${f.fallback.replace(/"/g, "'")}`;
}
// The faces of a template pack's fonts the look's roles name: each file read through the brand's packFiles by its sha (pack-files.ts: listed as a
// font, inside the repository, its bytes matching the sha, a woff2), its character map read (the glyph check reads it from the page like any
// embedded font; a font whose map cannot be read is refused, never trusted), and declared under its alias (VF Pack <n>) for the weights the
// file covers. Every pack font of the look is read (a missing one refuses the page, naming its sha); only those the composition sets are embedded.
// usage: the composition's roles and weights (interpret.ts fontUsage). -> { css, files }
function packFaces(tokens, usage, brand) {
  const byRef = new Map();
  for (const role of ['display', 'text', 'label', 'mono']) {
    const f = tokens.fonts[role];
    if (!f?.pack) continue;
    const e = byRef.get(f.pack.ref) ?? { alias: f.family, weights: new Set() };
    for (const w of usage[role] ?? []) e.weights.add(w);
    byRef.set(f.pack.ref, e);
  }
  let css = '';
  const files = [];
  for (const [ref, e] of byRef) {
    const sha = packSha(ref);
    const { buf, entry } = readPackFile(brand, sha, 'font');
    try { codepointsOf(buf); } catch { throw new DesignError(`pack font ${sha} has no character map the engine can read, so the page could not check its glyphs`); }
    if (entry.style === 'italic') throw new DesignError(`pack font ${sha} is an italic font; a font role takes an upright one`);
    const [lo, hi] = packWeights(entry);
    const outside = [...e.weights].filter((w) => w < lo || w > hi);
    if (outside.length) throw new DesignError(`pack font ${sha} covers the weights ${lo === hi ? lo : `${lo} to ${hi}`}; the page sets it at ${outside.join(', ')}`);
    if (!e.weights.size) continue;
    css += `@font-face{font-family:"${e.alias}";src:url("data:font/woff2;base64,${buf.toString('base64')}") format("woff2");font-weight:${lo} ${hi};font-style:normal}`;
    files.push({ family: e.alias, file: ref, style: 'normal', weight: `${lo} ${hi}`, subset: 'pack', bytes: buf.length });
  }
  return { css, files };
}
// the colour emoji faces and the currency fallback a page needs, added to its fonts; the page's font stacks then name them
const withEmoji = (fonts, words) => {
  const e = emojiFacesFor(words), s = symbolFacesFor(words);
  return { css: fonts.css + e.css + s.css, files: [...fonts.files, ...e.files, ...s.files], emoji: !!e.css, symbols: !!s.css };
};

// The page colour of a post in a look that rotates its light page colours (colour.rotate): a composition whose page colour is in the rotation
// is drawn on the colour of it the post's own words pick (an FNV-1a hash of its kind and main words), so a batch without pictures does not sit
// on one colour, and the same post always gets the same one. Any other page colour stays as the composition says.
export function rotatedGround(look, ground, spec) {
  const rot = look?.colour?.rotate;
  if (!Array.isArray(rot) || rot.length < 2 || !rot.includes(ground)) return ground;
  const words = [spec.kind, ...['headline', 'big', 'quote', 'tag', 'label', 'sub'].map((f) => (typeof spec[f] === 'string' ? spec[f] : ''))].join('|');
  let h = 0x811c9dc5;
  for (const ch of words) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return rot[h % rot.length];
}

function draw({ spec, ctx, comp, tokens, direction, used, fellBackFrom, look, own = false }) {
  const brand = ctx.brand;
  const c = makeContext({ spec, brand, tokens, direction, kind: spec.kind, variant: used, comp, size: ctx.size, image: ctx.image, imageSize: ctx.imageSize, counter: ctx.counter, folio: ctx.folio, date: ctx.date });
  if (c.hasImage === false && comp.fields.includes('image') && spec.kind === 'photo') throw new DesignError('a photo post needs an image');
  let out;
  // a look is data a person wrote: whatever the kit refuses on a look that passed the validator is a refusal of that look, never a bare engine error
  try { out = renderComposition(look, comp.data, c); } catch (e) {
    if (e instanceof DesignError) throw e;
    throw new DesignError(`the ${look.id} look cannot draw its ${comp.name} composition (${comp.id}): ${String(e?.message ?? e).replace(/[^\x20-\x7e]/g, '?').slice(0, 160)}`);
  }
  const made = typeof out === 'string' ? out : out?.html;
  if (typeof made !== 'string') throw new Error(`${comp.id}: render must return { html }`);
  const classes = typeof out === 'object' && out.classes ? String(out.classes) : '';
  if (!/^[a-z0-9 _-]*$/.test(classes)) throw new Error(`${comp.id}: classes may only use lowercase letters, digits, space, - and _`);
  const warnings = [...new Set<string>(c.lookNotes ?? [])];
  for (const f of ['label', 'headline', 'sub', 'big', 'unit', 'items', 'quote', 'by', 'meta', 'tag', 'image', 'cta', 'info', 'gallery', 'chart', 'avatar']) if (spec[f] !== undefined && !comp.fields.includes(f)) warnings.push(`${f} is not used by the ${comp.name} composition (${comp.id}); it is left out of the image`);
  for (const [f, max] of Object.entries(comp.words)) {
    if (f === 'items') continue;
    if (spec[f] !== undefined && c.chars(f) > max) warnings.push(`the ${f} is ${c.chars(f)} characters; the ${comp.name} composition is designed for up to ${max}, so it may be set smaller than intended`);
  }
  const pal0 = palette(brand, comp.bodyOnField ? Math.max(displayTarget(brand), Number(brand.contrast?.sub) || 0) : displayTarget(brand));
  // accentAsType "field": the emphasised phrase is set in the deep field colour (always readable on the page and on a pale tint), not the accent
  const pal = look?.colour?.accentAsType === 'field' ? { ...pal0, accentType: pal0.field } : pal0;
  const ground = rotatedGround(look, comp.groundOf(spec), spec);
  let inner = made;
  let bg = ground === 'accent' ? 'gold' : ground === 'soft' ? 'soft' : ground === 'tint' ? 'light-tint' : ground === 'field' && look.colour.field === 'dark' ? 'dark' : ground;
  if (look.colour.logic === 'one-accent') {
    // the accent plan of the page (what the brand's accent reaches by measured contrast): a page on the dark ground keeps it when the accent reads
    // there; when it does not, but reads on paper, the page takes the light ground and every dark-page colour turns into its light-page one
    const p = accentPlan(brand, pal), lightPage = !p.word.dark && p.word.paper;
    const vars = { 'accent-type': pal.primary, 'accent-dark': pal.primary, 'on-accent': p.onFill.colour, muted: p.mutedPaper, 'muted-dark': p.mutedDark };
    if (lightPage && bg === 'dark') { Object.assign(vars, { white: pal.ink, dark: pal.paper, field: pal.paper, 'on-field': pal.ink, 'body-dark': pal.body, 'muted-dark': p.mutedPaper }); bg = 'paper'; }
    inner = c.scope(vars, made);
  }
  // the logo's wordmark takes the ink of the ground the page actually has (this post's ground, after a dark page turned light), not of the
  // grounds the composition may have
  c.dark = bg === 'dark' || bg === 'field';
  const html = numberElements(inner);
  const words = wordsOfPage(spec, brand, (c.folio.n ? tokens.folio(c.folio.n, c.folio.total) : ''));
  const usage = fontUsage(look, comp.data), lib = fontFacesFor(fontNeedsFor(look, usage, brand), words), pack = packFaces(tokens, usage, brand);
  const fonts = withEmoji({ css: lib.css + pack.css, files: [...lib.files, ...pack.files] }, words);
  const root = `--bg:var(--c-${bg});${paletteCss(pal)};--f-display:${lookStack(tokens, 'display', fonts)};--f-text:${lookStack(tokens, 'text', fonts)};--f-label:${lookStack(tokens, 'label', fonts)};--f-mono:${lookStack(tokens, 'mono', fonts)};--k-grain:${grainUri(tokens.grain)};${lookRoot(look, tokens)}`;
  const sheet = ['kit'], rootClass = 'k-look';
  // a post's own design is named for what it is, never as variant 0 of the look
  const compId = own ? `${direction}/${spec.kind}/own` : comp.id;
  const body = `<div class="cv post ${rootClass}${classes ? ` ${classes}` : ''}" data-kind="${spec.kind}" data-comp="${compId}"${comp.calm ? ` data-calm="${comp.calm.maxShare}"` : ''}${comp.levels ? ` data-levels="${Math.trunc(comp.levels.max)}" data-ratio="${num4(comp.levels.ratio)}"` : ''} style="${root}">${html}${c.logoHtml()}</div>`;
  const m = tokens.margin;
  const f = comp.fitSpec === 'frame' ? { pad: tokens.frame.t + tokens.frame.pad, top: tokens.frame.t + tokens.frame.pad, bottom: tokens.frame.t + tokens.frame.pad } : comp.fitSpec && typeof comp.fitSpec === 'object' ? comp.fitSpec : {};
  return {
    body, bodyClass: 'post-page', bodyAttrs: 'data-post="1"', sheet, css: fonts.css, warnings,
    fit: { pad: f.pad ?? m.left, top: f.top ?? m.top, bottom: f.bottom ?? m.bottom },
    post: { direction, kind: spec.kind, variant: used, ...(fellBackFrom ? { fellBackFrom } : {}), ...(own ? { own: true } : {}), id: compId, name: own ? `the post's own design "${comp.name}"` : comp.name, calm: comp.calm?.maxShare ?? null, levels: comp.levels ?? null, grid: c.gridLines(), fonts: fonts.files },
  };
}

// ---- the engine's own looks, written as data ----
export { lookBrief };
const SHIPPED_IDS = Object.freeze(['retail', 'swiss', 'soft', 'bloom', 'clean', 'loud', 'ledger', 'studio', 'roast', 'plate', 'guide']);
let shipped = null;
// The shipped looks (lib/design/looks/<id>.look.json), read once, validated as shipped looks and deep frozen: { retail, swiss, soft, bloom, clean, loud, ledger, studio, roast, plate, guide } as the raw look
// data (origin "shipped"). A brand copies one into brand.looks (origin "copy:shipped:<id>") to change it; draw one with
// renderPostWithLook(look, spec, ctx, { shipped: true }). A shipped file the validator refuses is an engine bug, so it throws.
export function shippedLooks() {
  if (shipped) return shipped;
  const out: Record<string, any> = {};
  for (const id of SHIPPED_IDS) {
    const raw = JSON.parse(fs.readFileSync(new URL(`../looks/${id}.look.json`, import.meta.url), 'utf8'));
    const problems = validateLook(raw, `shipped look ${id}`, { shipped: true });
    if (problems.length) throw new Error(`the shipped ${id} look is not valid: ${problems.slice(0, 5).join('; ')}`);
    if (raw.id !== id) throw new Error(`the shipped look file ${id}.look.json carries the id "${String(raw.id).slice(0, 30)}"`);
    out[id] = deepFreeze(raw);
  }
  return (shipped = Object.freeze(out));
}

// The look a brand draws with when its brand file names none (no style.direction): the shipped Clean look.
export const DEFAULT_LOOK = 'clean';
let defaultCopy = null;
// The default look as a brand carries a shipped look, a copy of it (origin "copy:shipped:clean"; packWithLook in the web app writes the same).
export const defaultLook = () => (defaultCopy ??= deepFreeze({ ...structuredClone(shippedLooks()[DEFAULT_LOOK]), origin: `copy:shipped:${DEFAULT_LOOK}` }));

// The look a brand draws with: its own look style.direction names (an entry of brand.looks with that id); for a brand that names none, the
// shipped Clean look (defaultLook). null when style.direction names no look of the brand (validateBrand refuses such a brand file).
export function lookOfBrand(brand) {
  if (!brand || typeof brand !== 'object') return null;
  const direction = brand.style?.direction;
  if (direction === undefined || direction === null) return defaultLook();
  return Array.isArray(brand.looks) && typeof direction === 'string' ? brand.looks.find((l) => l && typeof l === 'object' && l.id === direction) ?? null : null;
}

// What a brand's look draws, in the shape the AI library and the post editor read:
// { [kind]: { required: [fields], fields: { field: { max, budget? } | { min, max, chars } | {} }, variants: [{ variant, name, describe }] } }, only the kinds
// with a composition, read from the look's brief (look.ts lookBrief); with no named variant any composition may draw a post, so a field's budget is the
// smallest any variant draws it with. {} when the brand's style.direction names none of its looks.
export function postKinds(brand) {
  const own = lookOfBrand(brand);
  const out: Record<string, any> = {};
  if (own) {
    const brief = lookBrief(own);
    for (const kind of POST_KINDS) {
      const entry = brief.kinds[kind];
      if (!entry?.variants.length) continue;
      const vs = entry.variants, names = new Set([...(POST_REQUIRED[kind] ?? []), ...vs.flatMap((v) => Object.keys(v.fields))]), fields = {};
      for (const f of names) {
        if (f === 'image' || f === 'avatar') { fields[f] = {}; continue; }
        const have = vs.filter((v) => v.fields[f]);
        if (f === 'items') { fields[f] = { min: Math.min(...have.map((v) => v.fields.items.min ?? POST_ITEMS.min)), max: Math.max(...have.map((v) => v.fields.items.max ?? POST_ITEMS.max)), chars: POST_ITEMS.chars }; continue; }
        // a chart: the kinds any composition of the kind draws, its point counts and its label length
        if (f === 'chart') { fields[f] = { kinds: [...new Set(have.flatMap((v) => v.fields.chart.kinds ?? []))], min: Math.min(...have.map((v) => v.fields.chart.min ?? POST_CHART.min)), max: Math.max(...have.map((v) => v.fields.chart.max ?? POST_CHART.max)), chars: POST_CHART.label, units: [...CHART_UNITS] }; continue; }
        if (f === 'info' || f === 'gallery') { const L = POST_LISTS[f]; fields[f] = { min: Math.min(...have.map((v) => v.fields[f].min ?? L.min)), max: Math.max(...have.map((v) => v.fields[f].max ?? L.max)), chars: f === 'info' ? L.value : L.caption }; continue; }
        const hard = POST_FIELDS[f]?.max;
        if (!hard) continue;
        fields[f] = { max: hard, ...(have.length ? { budget: Math.min(hard, ...have.map((v) => v.fields[f].max ?? hard)) } : {}) };
      }
      out[kind] = { required: POST_REQUIRED[kind] ?? [], fields, variants: vs.map((v) => ({ variant: v.index, name: v.name, describe: v.describe, ...(v.device ? { device: v.device } : {}) })) };
    }
  }
  return out;
}
