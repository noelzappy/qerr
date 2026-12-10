// Template packs: a portable, versioned set of looks (and the pictures and fonts they draw with) that the Qerr library offers every
// company. A pack is one JSON document; it is untrusted data (AGENTS.md rule 11) and reaches a company only through validatePack (here),
// validateLook and the interpreter. Pure: no Chrome, no files, no network; validatePack reads the document and nothing else.
// See docs/design.md ("Packs").
//
//   validatePack(doc, { withData })  -> [problem sentences, each starting with the JSON path it is about], empty when the pack is sound
//   packHash(doc)                    -> sha256 of the canonical JSON of the document without its files' `data`
//   shippedPack()                    -> the engine's shipped looks as the Qerr starter pack (no files)
//
// The document: exactly { format, slug, name, description, looks, rules?, files }. No `version`: the library numbers the versions it
// stores. No brand: a pack never carries colours, logos or a brand (a look's colours are palette roles; a look's `logo` section only
// says where the company's own logo goes). Files are transparent PNG or WebP pictures and OFL woff2 fonts, each named by its sha256;
// a look names one as `pack:<sha256>` (look-validate.ts, the `packFiles` option). Rules are template usage rules keyed by look id and
// composition (`<kind>/<index>`); here only their envelope is checked, and the AI library's validatePackWithRules checks each rule.
import crypto from 'node:crypto';
import { canonicalJson, validateLook } from './look.ts';
import { ID, KINDS } from './look-elements.ts';
import { VAULT_REF } from './look-desc.ts';
import { hasAlpha, sniff } from './assets.ts';
import { pngSize, webpSize } from './checks.ts';
import { fontCodepoints } from './font-cmap.ts';
import { fontWeightRange } from './font-weights.ts';
import { MAX_PACK_FONT_BYTES } from './pack-files.ts';
import { shippedLooks } from './directions/index.ts';

export const PACK_FORMAT = 'qerr-pack/1';
const MiB = 1024 * 1024;
export const PACK_LIMITS = Object.freeze({
  bytes: 24 * MiB, files: 64, pictureBytes: 4 * MiB, fontBytes: MAX_PACK_FONT_BYTES, looks: 12, name: 60, description: 400,
  slug: /^[a-z0-9][a-z0-9-]{0,39}$/,
});
// The longest `source` and `credit` of a file, and the largest side of a pack picture, in pixels.
const FILE_TEXT = Object.freeze({ source: 300, credit: 200 });
const PICTURE_SIDE = 4096;
export const PACK_LICENCES = Object.freeze(['OFL-1.1', 'CC0-1.0', 'CC-BY-4.0', 'own-drawn'] as const);
export type PackLicence = (typeof PACK_LICENCES)[number];
// A picture may carry any licence but the font licence; a font only the SIL Open Font License.
const PICTURE_LICENCES: readonly string[] = ['CC0-1.0', 'CC-BY-4.0', 'own-drawn'];
const NEEDS_CREDIT: readonly string[] = ['OFL-1.1', 'CC-BY-4.0'];
const MEDIA_TYPES: Readonly<Record<PackFileKind, readonly string[]>> = Object.freeze({ picture: ['image/png', 'image/webp'], font: ['font/woff2'] });
const FILE_NAME = /^[A-Za-z0-9._-]{1,80}$/;
const SHA = /^[0-9a-f]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type PackFileKind = 'picture' | 'font';
export interface PackFileEntry {
  sha256: string;
  kind: PackFileKind;
  name: string;
  mediaType: string;
  licence: PackLicence;
  source: string;
  credit: string;
  weights?: readonly [number, number]; // a font's weight range, 100..900
  style?: 'normal' | 'italic'; // a font's style
  data?: string; // base64
}
export interface PackDocument {
  format: typeof PACK_FORMAT;
  slug: string;
  name: string;
  description: string;
  looks: unknown[];
  rules?: Record<string /* look id */, Record<string /* <kind>/<index> */, unknown>>;
  files: PackFileEntry[];
}

const DOC_KEYS = ['format', 'slug', 'name', 'description', 'looks', 'rules', 'files'];
const FILE_KEYS = ['sha256', 'kind', 'name', 'mediaType', 'licence', 'source', 'credit', 'weights', 'style', 'data'];
// Keys a brand file has that a pack never carries: a pack is the same for every company that imports it.
const BRAND_KEYS = ['colours', 'colors', 'palette', 'logo', 'logos', 'brand', 'fonts', 'voice', 'style'];
// The origins a pack look may carry: written fresh (`starter`) or copied from one of the engine's looks. Never "shipped" (only the
// engine's own files are) and never a copy of some company's own look.
const PACK_ORIGIN = /^(starter|copy:shipped:[a-z0-9][a-z0-9-]{0,39})$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isPlain = (v: unknown): v is Record<string, unknown> => isObj(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const SAFE_KEY = /^[A-Za-z0-9 ._+/-]{1,40}$/;
// A key quoted back in a path or message: only a short plain token, never a hostile string.
const keyText = (k: string) => (SAFE_KEY.test(k) ? JSON.stringify(k) : 'a key with an odd name');
// Text a person reads (in the library, in the AI's pick prompt): one line, no markup, no CSS, no control or direction characters.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069<>]|url\s*\(/i;
function plainText(v: unknown, max: number, path: string, errs: string[], { required = true } = {}) {
  if (typeof v !== 'string') { errs.push(`${path}: must be text of up to ${max} characters`); return; }
  if (required && !v.trim()) { errs.push(`${path}: must not be empty`); return; }
  if (v.length > max) { errs.push(`${path}: is ${v.length} characters; the most is ${max}`); return; }
  if (UNSAFE_TEXT.test(v)) errs.push(`${path}: must be plain words on one line (no < or >, no url(, no control characters)`);
}

// ---- files ----
// A font entry's weights: [lightest, heaviest], whole numbers from 100 to 900, lightest first.
const isWeightRange = (w: unknown): w is [number, number] => Array.isArray(w) && w.length === 2 && w.every((x) => Number.isInteger(x) && x >= 100 && x <= 900) && w[0] <= w[1];
function decode(data: unknown, path: string, errs: string[]): Buffer | null {
  if (typeof data !== 'string' || data.length % 4 !== 0 || !BASE64.test(data)) { errs.push(`${path}: must be the file's bytes in base64`); return null; }
  const buf = Buffer.from(data, 'base64');
  if (buf.toString('base64') !== data) { errs.push(`${path}: must be the file's bytes in base64`); return null; }
  return buf;
}
// The bytes of one file: their size, what they really are, their hash, and what the engine needs to draw them.
function fileBytes(f: Record<string, unknown>, p: string, errs: string[]) {
  const buf = decode(f.data, `${p}.data`, errs);
  if (!buf) return;
  const kind = f.kind as PackFileKind;
  const max = kind === 'font' ? PACK_LIMITS.fontBytes : PACK_LIMITS.pictureBytes;
  if (buf.length > max) { errs.push(`${p}.data: is ${(buf.length / MiB).toFixed(1)} MB; a pack ${kind} is at most ${max / MiB} MB`); return; }
  if (buf.length === 0) { errs.push(`${p}.data: is empty`); return; }
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha !== f.sha256) errs.push(`${p}.sha256: does not match the file's bytes`);
  const type = sniff(buf);
  if (kind === 'picture') {
    if (type === 'image/jpeg') { errs.push(`${p}.data: is a JPEG; a pack picture is a PNG or WebP with a transparent background (a graphic, not a photograph)`); return; }
    if (type !== 'image/png' && type !== 'image/webp') { errs.push(`${p}.data: is not a PNG or WebP picture (its bytes say otherwise)`); return; }
    if (f.mediaType !== type) errs.push(`${p}.mediaType: says ${typeof f.mediaType === 'string' && MEDIA_TYPES.picture.includes(f.mediaType) ? f.mediaType : 'another type'} but the bytes are ${type}`);
    const size = type === 'image/png' ? pngSize(buf) : webpSize(buf);
    if (!size || !(size.w >= 1 && size.h >= 1)) errs.push(`${p}.data: its size cannot be read from the picture's header`);
    else if (size.w > PICTURE_SIDE || size.h > PICTURE_SIDE) errs.push(`${p}.data: is ${size.w}x${size.h} px; a pack picture is at most ${PICTURE_SIDE} px on each side`);
    if (hasAlpha(buf) !== true) errs.push(`${p}.data: has no transparency; a pack picture is a graphic or cut-out on a transparent background`);
    return;
  }
  const sig = buf.toString('latin1', 0, 4);
  if (type !== 'font/woff2') {
    errs.push(`${p}.data: ${sig === 'true' || sig === 'OTTO' || sig === '\0\x01\0\0' ? 'is a TrueType or OpenType file; a pack font is a woff2 file' : 'is not a woff2 font (its bytes say otherwise)'}`);
    return;
  }
  try { fontCodepoints(buf); } catch { errs.push(`${p}.data: has no character map the engine can read; every character a page draws is checked against it`); return; }
  // the weights the entry declares are ones the file really has: a variable font's weight axis, or a static font's one weight
  let real: [number, number];
  try { real = fontWeightRange(buf); } catch { errs.push(`${p}.data: its weights cannot be read from the file (no weight axis and no OS/2 weight class the engine can read)`); return; }
  const w = f.weights;
  if (!isWeightRange(w)) return; // reported by fileProblems
  const [lo, hi] = real, has = lo === hi ? `only the weight ${lo}` : `the weights ${lo} to ${hi}`;
  if (w[0] < lo || w[1] > hi) errs.push(`${p}.weights: says ${w[0] === w[1] ? w[0] : `${w[0]} to ${w[1]}`}, but the file has ${has}; declare weights within that range`);
}

function fileProblems(f: unknown, i: number, opts: { withData?: boolean }, seen: Set<string>, errs: string[]) {
  const p = `files[${i}]`;
  if (!isPlain(f)) { errs.push(`${p}: must be an object like { "sha256", "kind", "name", "mediaType", "licence", "source", "credit" }`); return; }
  for (const k of Object.keys(f)) if (!FILE_KEYS.includes(k)) errs.push(`${p}: ${keyText(k)} is not a setting of a pack file (known: ${FILE_KEYS.join(', ')})`);
  if (typeof f.sha256 !== 'string' || !SHA.test(f.sha256)) errs.push(`${p}.sha256: must be the sha256 of the file's bytes (64 lowercase hex digits)`);
  else if (seen.has(f.sha256)) errs.push(`${p}.sha256: names the same file as an earlier entry`);
  else seen.add(f.sha256);
  const kind = f.kind;
  if (kind !== 'picture' && kind !== 'font') { errs.push(`${p}.kind: must be picture or font`); return; }
  if (typeof f.name !== 'string' || !FILE_NAME.test(f.name) || f.name.startsWith('.')) errs.push(`${p}.name: must be a plain file name (letters, digits, . _ and -, up to 80, not starting with .)`);
  if (typeof f.mediaType !== 'string' || !MEDIA_TYPES[kind].includes(f.mediaType)) errs.push(`${p}.mediaType: a pack ${kind} is ${MEDIA_TYPES[kind].join(' or ')}`);
  if (typeof f.licence !== 'string' || !(PACK_LICENCES as readonly string[]).includes(f.licence)) errs.push(`${p}.licence: must be one of ${PACK_LICENCES.join(', ')}`);
  else if (kind === 'font' && f.licence !== 'OFL-1.1') errs.push(`${p}.licence: a pack font must be under the SIL Open Font License (OFL-1.1)`);
  else if (kind === 'picture' && !PICTURE_LICENCES.includes(f.licence)) errs.push(`${p}.licence: a pack picture is ${PICTURE_LICENCES.join(', ')}`);
  plainText(f.source, FILE_TEXT.source, `${p}.source`, errs);
  plainText(f.credit, FILE_TEXT.credit, `${p}.credit`, errs, { required: typeof f.licence === 'string' && NEEDS_CREDIT.includes(f.licence) });
  if (kind === 'font') {
    if (!isWeightRange(f.weights)) errs.push(`${p}.weights: must be [lightest, heaviest], whole numbers from 100 to 900, lightest first`);
    if (f.style !== 'normal' && f.style !== 'italic') errs.push(`${p}.style: must be normal or italic`);
  } else {
    if (f.weights !== undefined) errs.push(`${p}.weights: only a font has weights`);
    if (f.style !== undefined) errs.push(`${p}.style: only a font has a style`);
  }
  if (f.data === undefined) { if (opts.withData) errs.push(`${p}.data: is required (the file's bytes in base64)`); return; }
  try { fileBytes(f, p, errs); } catch { errs.push(`${p}.data: cannot be read as a ${kind}`); }
}

// ---- looks ----
// Every string in a look that is a vault id, with its path: a pack's graphics are its own files (`pack:<sha256>`), never some company's
// pictures, which would mean nothing (or another picture) in the company that imports it.
// (validateLook refuses a look nested deeper than 14; the walk stops a little below that.)
function vaultRefs(v: unknown, path: string, out: string[], depth = 0) {
  if (depth > 20) return;
  if (typeof v === 'string') { if (VAULT_REF.test(v.toLowerCase())) out.push(path); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => vaultRefs(x, `${path}[${i}]`, out, depth + 1)); return; }
  if (isObj(v)) for (const [k, x] of Object.entries(v)) vaultRefs(x, `${path}.${SAFE_KEY.test(k) ? k : '?'}`, out, depth + 1);
}
function lookProblems(look: unknown, i: number, packFiles: readonly PackFileEntry[], errs: string[]) {
  const p = `looks[${i}]`;
  errs.push(...validateLook(look, p, { packFiles }));
  if (!isObj(look)) return;
  if (look.origin === 'shipped' || (typeof look.origin === 'string' && !PACK_ORIGIN.test(look.origin))) errs.push(`${p}.origin: a pack look is "starter" or "copy:shipped:" followed by an id`);
  // validateLook holds their length; a pack also keeps markup and CSS out of the words a person and the AI read
  const words = (v: unknown, path: string) => { if (typeof v === 'string' && UNSAFE_TEXT.test(v)) errs.push(`${path}: must be plain words on one line (no < or >, no url(, no control characters)`); };
  words(look.name, `${p}.name`);
  words(look.description, `${p}.description`);
  // a font role's family name is read by the AI too (the template drafter's requests), never drawn: plain words as well
  if (isObj(look.fonts)) for (const [role, f] of Object.entries(look.fonts)) if (isObj(f)) words(f.family, `${p}.fonts.${role}.family`);
  if (Array.isArray(look.compositions)) look.compositions.forEach((c: unknown, j: number) => {
    if (!isObj(c)) return;
    words(c.name, `${p}.compositions[${j}].name`);
    words(c.describe, `${p}.compositions[${j}].describe`);
  });
  const refs: string[] = [];
  vaultRefs(look, p, refs);
  for (const r of refs) errs.push(`${r}: names a company's picture (a vault id); a pack draws only its own files, named pack:<sha256>`);
}

// The composition slots of a look, `<kind>/<index>` as lookBrief numbers them.
function slotsOf(look: unknown): string[] {
  const n: Record<string, number> = {};
  const out: string[] = [];
  for (const c of isObj(look) && Array.isArray(look.compositions) ? look.compositions : []) {
    if (!isObj(c) || typeof c.kind !== 'string' || !KINDS.includes(c.kind)) continue;
    const i = (n[c.kind] = (n[c.kind] ?? -1) + 1);
    out.push(`${c.kind}/${i}`);
  }
  return out;
}
// The rules' envelope: keyed by the pack's look ids, then by an existing composition slot, each an object; no calendar entry (those are
// one company's data). Each rule itself is checked by the AI library (validatePackWithRules: validateUsageRule(rule, 'template')).
function rulesProblems(rules: unknown, looks: unknown[], errs: string[]) {
  if (!isPlain(rules)) { errs.push('rules: must be an object keyed by look id'); return; }
  const byId = new Map<string, unknown>();
  for (const l of looks) if (isObj(l) && typeof l.id === 'string' && ID.test(l.id)) byId.set(l.id, l);
  for (const [id, perLook] of Object.entries(rules)) {
    const p = `rules[${keyText(id)}]`;
    if (!byId.has(id)) { errs.push(`${p}: names no look of the pack`); continue; }
    if (!isPlain(perLook)) { errs.push(`${p}: must be an object keyed by composition (<kind>/<index>)`); continue; }
    const slots = slotsOf(byId.get(id));
    for (const [slot, rule] of Object.entries(perLook)) {
      const q = `${p}[${keyText(slot)}]`;
      if (!slots.includes(slot)) { errs.push(`${q}: names no composition of the look (it has ${slots.join(', ') || 'none'})`); continue; }
      if (!isPlain(rule)) { errs.push(`${q}: must be a usage rule (an object)`); continue; }
      const ids = rule.calendarEntryIds;
      if (ids !== undefined && !(Array.isArray(ids) && ids.length === 0)) errs.push(`${q}.calendarEntryIds: a pack rule names kinds of occasion, never calendar entries (those belong to one company)`);
    }
  }
}

// -> [problem sentences], empty when the pack can be stored and imported. withData: every file must carry its bytes (an upload);
// without it, a file may leave them out (a stored document whose files live in storage), and bytes that are present are still checked.
export function validatePack(doc: unknown, opts: { withData?: boolean } = {}): string[] {
  if (!isPlain(doc)) return ['pack: must be one JSON object'];
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(doc)); } catch { return ['pack: cannot be written as JSON']; }
  if (size > PACK_LIMITS.bytes) return [`pack: is ${(size / MiB).toFixed(1)} MB; a pack is at most ${PACK_LIMITS.bytes / MiB} MB`];
  const errs: string[] = [];
  for (const k of Object.keys(doc)) {
    if (DOC_KEYS.includes(k)) continue;
    if (k === 'version') errs.push('version: a pack carries no version; the library numbers the versions it stores');
    else if (BRAND_KEYS.includes(k)) errs.push(`${k}: a pack carries no brand (colours, logos, palette or brand); each company draws a pack's looks with its own`);
    else errs.push(`pack: ${keyText(k)} is not a setting of a pack (known: ${DOC_KEYS.join(', ')})`);
  }
  if (doc.format !== PACK_FORMAT) errs.push(`format: must be "${PACK_FORMAT}"`);
  if (typeof doc.slug !== 'string' || !PACK_LIMITS.slug.test(doc.slug)) errs.push('slug: must be lowercase letters, digits and - (up to 40, starting with a letter or digit)');
  plainText(doc.name, PACK_LIMITS.name, 'name', errs);
  plainText(doc.description, PACK_LIMITS.description, 'description', errs, { required: false });

  const files: PackFileEntry[] = [];
  if (!Array.isArray(doc.files)) errs.push('files: must be a list (empty when the pack has no files)');
  else if (doc.files.length > PACK_LIMITS.files) errs.push(`files: has ${doc.files.length} files; a pack has at most ${PACK_LIMITS.files}`);
  else {
    const seen = new Set<string>();
    doc.files.forEach((f, i) => fileProblems(f, i, opts, seen, errs));
    for (const f of doc.files) if (isObj(f) && typeof f.sha256 === 'string' && (f.kind === 'picture' || f.kind === 'font')) files.push(f as unknown as PackFileEntry);
  }

  if (!Array.isArray(doc.looks) || doc.looks.length < 1 || doc.looks.length > PACK_LIMITS.looks) errs.push(`looks: must be a list of 1 to ${PACK_LIMITS.looks} looks`);
  else {
    doc.looks.forEach((l, i) => lookProblems(l, i, files, errs));
    const ids = doc.looks.map((l) => (isObj(l) && typeof l.id === 'string' && ID.test(l.id) ? l.id : null)).filter((x): x is string => !!x);
    for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) errs.push(`looks: the id "${id}" is used by more than one look`);
    if (doc.rules !== undefined) rulesProblems(doc.rules, doc.looks, errs);
  }
  return errs;
}

// sha256 of the canonical JSON of the document without its files' bytes: the same looks, rules and files (by hash) give the same hash,
// whether or not the bytes travel with the document.
export function packHash(doc: PackDocument): string {
  const files = Array.isArray(doc.files) ? doc.files.map((f) => { const { data: _data, ...rest } = f; return rest; }) : doc.files;
  return crypto.createHash('sha256').update(canonicalJson({ ...doc, files })).digest('hex');
}

// The engine's shipped looks as the Qerr starter pack: each a copy (origin "copy:shipped:<id>"), no rules, no files.
export function shippedPack(): PackDocument {
  const looks = Object.values(shippedLooks()).map((l: any) => ({ ...structuredClone(l), origin: `copy:shipped:${l.id}` })); // any: shippedLooks is the raw look data
  return {
    format: PACK_FORMAT, slug: 'qerr-starter', name: 'Qerr starter',
    description: 'The looks that come with Qerr: plain, loud, warm and quiet ways to draw every kind of post, ready to make your own.',
    looks, files: [],
  };
}
