// node --test   (template packs, lib/design/pack.ts: pure, no Chrome. The starter pack built from the shipped looks passes; every way a pack
// can attack a company (markup, a disguised file, a hash that lies, a path in a file name, a font without a map, a brand key, a vault
// picture, a calendar entry) is refused with the JSON path it is about; each limit is held; packHash ignores the files' bytes.)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { PACK_FORMAT, PACK_LIMITS, packHash, shippedPack, validatePack } from './lib/design/pack.ts';
import type { PackDocument, PackFileEntry } from './lib/design/pack.ts';
import { pngBytes } from './testlib/png.ts';
import { MAX_PACK_FONT_BYTES } from './lib/design/pack-files.ts';

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
// A 2x2 RGBA PNG drawn in code (a transparent graphic), and one of the engine's own OFL woff2 fonts.
const PNG = pngBytes(2, 2, (x: number, y: number) => [200, 40 * x, 40 * y, x === y ? 0 : 255], { alpha: true });
const FONT = fs.readFileSync(new URL('./design/fonts/noto-sans/noto-sans-v42-normal-currency.woff2', import.meta.url));
const picture = (bytes: Buffer = PNG, extra: Partial<PackFileEntry> = {}): PackFileEntry => ({
  sha256: sha(bytes), kind: 'picture', name: 'leaf.png', mediaType: 'image/png', licence: 'own-drawn', source: 'Drawn in code for the test', credit: '', data: bytes.toString('base64'), ...extra,
});
const font = (bytes: Buffer = FONT, extra: Partial<PackFileEntry> = {}): PackFileEntry => ({
  sha256: sha(bytes), kind: 'font', name: 'noto-sans.woff2', mediaType: 'font/woff2', licence: 'OFL-1.1', source: 'Noto Sans, Google Fonts', credit: 'Copyright The Noto Project Authors',
  weights: [400, 400], style: 'normal', data: bytes.toString('base64'), ...extra,
});
const pack = (extra: Record<string, unknown> = {}): PackDocument & Record<string, any> => ({ ...shippedPack(), ...extra }); // any: tests write hostile values into it
// Asserts that some problem starts with `path` (and, when given, matches `re`).
function refused(problems: string[], path: string, re?: RegExp) {
  assert.ok(problems.some((m) => m.startsWith(path) && (!re || re.test(m))), `expected a problem at ${path}${re ? ` matching ${re}` : ''}; got:\n${problems.join('\n')}`);
}

test('the starter pack: every shipped look as a copy, no files, and it passes', () => {
  const p = shippedPack();
  assert.equal(p.format, PACK_FORMAT);
  assert.equal(p.slug, 'qerr-starter');
  assert.equal('version' in p, false);
  assert.deepEqual(p.files, []);
  assert.ok(p.looks.length >= 1 && p.looks.length <= PACK_LIMITS.looks);
  for (const l of p.looks as any[]) assert.equal(l.origin, `copy:shipped:${l.id}`); // any: looks are untyped data
  // every shipped look has a logo section (where the company's own logo goes): that is not a brand key
  assert.ok((p.looks as any[]).every((l) => l.logo !== undefined));
  assert.deepEqual(validatePack(p), []);
  assert.deepEqual(validatePack(p, { withData: true }), []);
});

test('the document: fixed keys, no version, no brand, a format, a slug and plain words', () => {
  refused(validatePack(pack({ version: 2 })), 'version', /no version/);
  for (const k of ['colours', 'logos', 'brand', 'palette', 'logo']) refused(validatePack(pack({ [k]: {} })), k, /no brand/);
  refused(validatePack(pack({ extra: 1 })), 'pack:', /"extra" is not a setting/);
  refused(validatePack(pack({ format: 'qerr-pack/2' })), 'format');
  for (const s of ['Qerr', '-a', 'a'.repeat(41), '../x', '']) refused(validatePack(pack({ slug: s })), 'slug');
  refused(validatePack(pack({ name: 'Hi <script>alert(1)</script>' })), 'name', /plain words/);
  refused(validatePack(pack({ name: '' })), 'name');
  refused(validatePack(pack({ description: 'see background:url(https://x.test/a.png)' })), 'description', /plain words/);
  refused(validatePack(pack({ description: 'two\nlines' })), 'description', /plain words/);
  assert.deepEqual(validatePack('{}'), ['pack: must be one JSON object']);
  assert.deepEqual(validatePack([]), ['pack: must be one JSON object']);
  // no problem echoes the hostile words
  for (const m of validatePack(pack({ name: '<img src=x onerror=1>', description: '<b>' }))) assert.ok(!/<img|<b>|onerror/.test(m), m);
});

test('the limits: size, files, picture and font bytes, looks, name and description', () => {
  refused(validatePack(pack({ name: 'x'.repeat(PACK_LIMITS.name + 1) })), 'name', /the most is 60/);
  refused(validatePack(pack({ description: 'x'.repeat(PACK_LIMITS.description + 1) })), 'description', /the most is 400/);
  const look = pack().looks[0] as any; // any: a look as data
  const many = Array.from({ length: PACK_LIMITS.looks + 1 }, (_, i) => ({ ...structuredClone(look), id: `look-${i}` }));
  refused(validatePack(pack({ looks: many })), 'looks', /1 to 12 looks/);
  refused(validatePack(pack({ looks: [] })), 'looks', /1 to 12 looks/);
  const files = Array.from({ length: PACK_LIMITS.files + 1 }, (_, i) => { const b = pngBytes(1, 1, () => [i, 0, 0, 0], { alpha: true }); const f = picture(b); delete f.data; return f; });
  refused(validatePack(pack({ files })), 'files', /at most 64/);
  const bigPicture = Buffer.concat([PNG, Buffer.alloc(PACK_LIMITS.pictureBytes)]);
  refused(validatePack(pack({ files: [picture(bigPicture)] })), 'files[0].data', /at most 4 MB/);
  const bigFont = Buffer.concat([FONT, Buffer.alloc(PACK_LIMITS.fontBytes)]);
  refused(validatePack(pack({ files: [font(bigFont)] })), 'files[0].data', /at most 2 MB/);
  const huge = pack({ files: [{ ...picture(), data: 'A'.repeat(PACK_LIMITS.bytes) }] });
  assert.deepEqual(validatePack(huge).length, 1);
  refused(validatePack(huge), 'pack:', /at most 24 MB/);
});

test('the renderer holds a pack font to the same size limit as the pack', () => {
  assert.equal(MAX_PACK_FONT_BYTES, PACK_LIMITS.fontBytes);
});

test('files: a transparent PNG picture and an OFL woff2 font pass, with or without their bytes', () => {
  assert.deepEqual(validatePack(pack({ files: [picture(), font()] }), { withData: true }), []);
  const bare = [picture(), font()].map(({ data: _d, ...rest }) => rest);
  assert.deepEqual(validatePack(pack({ files: bare })), []);
  refused(validatePack(pack({ files: bare }), { withData: true }), 'files[0].data', /required/);
  refused(validatePack(pack({ files: bare }), { withData: true }), 'files[1].data', /required/);
});

test('files: disguised, lying or unsafe files are refused with their path', () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="2" height="2"/></svg>');
  refused(validatePack(pack({ files: [picture(svg)] })), 'files[0].data', /not a PNG or WebP/);
  const html = Buffer.from('<!doctype html><script>alert(1)</script>');
  refused(validatePack(pack({ files: [picture(html)] })), 'files[0].data', /not a PNG or WebP/);
  refused(validatePack(pack({ files: [font(html)] })), 'files[0].data', /not a woff2/);
  // a sha that does not match the bytes
  refused(validatePack(pack({ files: [picture(PNG, { sha256: sha(Buffer.from('other')) })] })), 'files[0].sha256', /does not match/);
  // a file name with a path in it
  for (const name of ['../brand.json', 'a/b.png', '..', '.hidden', 'x'.repeat(81), 'a b.png']) refused(validatePack(pack({ files: [picture(PNG, { name })] })), 'files[0].name');
  // a JPEG (no transparency: a graphic is drawn only from a transparent PNG or WebP)
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  refused(validatePack(pack({ files: [picture(jpeg, { mediaType: 'image/jpeg' })] })), 'files[0].data', /is a JPEG/);
  refused(validatePack(pack({ files: [picture(jpeg, { mediaType: 'image/jpeg' })] })), 'files[0].mediaType');
  // an opaque PNG
  const opaque = pngBytes(2, 2, () => [10, 20, 30]);
  refused(validatePack(pack({ files: [picture(opaque)] })), 'files[0].data', /no transparency/);
  // a media type that disagrees with the bytes
  refused(validatePack(pack({ files: [picture(PNG, { mediaType: 'image/webp' })] })), 'files[0].mediaType', /bytes are image\/png/);
  // bytes that are not base64
  refused(validatePack(pack({ files: [picture(PNG, { data: '<svg>' })] })), 'files[0].data', /base64/);
  // the same file twice
  refused(validatePack(pack({ files: [picture(), picture(PNG, { name: 'again.png' })] })), 'files[1].sha256', /same file/);
  // unknown keys, kinds and licences
  refused(validatePack(pack({ files: [{ ...picture(), path: '/etc/passwd' }] })), 'files[0]', /"path" is not a setting/);
  refused(validatePack(pack({ files: [picture(PNG, { kind: 'script' as any })] })), 'files[0].kind'); // any: a hostile kind
  refused(validatePack(pack({ files: [picture(PNG, { licence: 'all-rights-reserved' as any })] })), 'files[0].licence'); // any: a hostile licence
  refused(validatePack(pack({ files: [picture(PNG, { source: '<a href=x>' })] })), 'files[0].source', /plain words/);
  refused(validatePack(pack({ files: [picture(PNG, { licence: 'CC-BY-4.0', credit: '' })] })), 'files[0].credit', /empty/);
  refused(validatePack(pack({ files: [picture(PNG, { weights: [400, 400] })] })), 'files[0].weights', /only a font/);
});

test('fonts: OFL only, woff2 only, with a character map, a weight range and a style', () => {
  refused(validatePack(pack({ files: [font(FONT, { licence: 'CC-BY-4.0' })] })), 'files[0].licence', /Open Font License/);
  refused(validatePack(pack({ files: [font(FONT, { licence: 'CC0-1.0' })] })), 'files[0].licence', /Open Font License/);
  // a font with no character map the engine can read: the woff2 signature over bytes that are not a font
  const noMap = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(96, 7)]);
  refused(validatePack(pack({ files: [font(noMap)] })), 'files[0].data', /no character map/);
  // a TrueType or OpenType file: the engine embeds woff2 only
  const ttf = Buffer.concat([Buffer.from('true'), Buffer.alloc(60)]);
  refused(validatePack(pack({ files: [font(ttf)] })), 'files[0].data', /woff2/);
  refused(validatePack(pack({ files: [font(Buffer.concat([Buffer.from('OTTO'), Buffer.alloc(60)]))] })), 'files[0].data', /woff2/);
  for (const weights of [undefined, [400], [50, 400], [700, 400], [400, 1000], [400.5, 500]]) refused(validatePack(pack({ files: [font(FONT, { weights: weights as any })] })), 'files[0].weights'); // any: hostile weights
  refused(validatePack(pack({ files: [font(FONT, { style: 'oblique' as any })] })), 'files[0].style'); // any: a hostile style
  refused(validatePack(pack({ files: [font(FONT, { mediaType: 'font/ttf' })] })), 'files[0].mediaType');
  refused(validatePack(pack({ files: [font(FONT, { credit: '' })] })), 'files[0].credit', /empty/);
});

test('looks: held by validateLook, with pack origins, plain words and no vault pictures', () => {
  const p = pack();
  const looks = () => structuredClone(p.looks) as any[]; // any: looks as data
  // a brand key in a look is refused by the look's own schema
  let l = looks(); l[0].colours = { primary: '#ff0000' };
  refused(validatePack(pack({ looks: l })), 'looks[0]', /"colours" is not a setting/);
  // a hex colour in a composition (colours are palette roles)
  l = looks(); { const el = l[0].compositions[0].elements.find((e: any) => e.colour !== undefined || e.fill !== undefined) ?? l[0].compositions[0].elements[0]; el.colour = '#ff0000'; }
  refused(validatePack(pack({ looks: l })), 'looks[0]', /compositions\[0\]/);
  // origins: never "shipped", never a copy of a company's own look
  l = looks(); l[0].origin = 'shipped';
  refused(validatePack(pack({ looks: l })), 'looks[0].origin', /"starter" or "copy:shipped:"/);
  l = looks(); l[0].origin = 'copy:own:mine';
  refused(validatePack(pack({ looks: l })), 'looks[0].origin');
  l = looks(); l[0].origin = 'starter';
  assert.deepEqual(validatePack(pack({ looks: l })), []);
  // markup or CSS in a look's or a composition's words
  l = looks(); l[0].name = 'A <b>look';
  refused(validatePack(pack({ looks: l })), 'looks[0].name', /plain words/);
  l = looks(); l[0].description = 'url(javascript:alert(1))';
  refused(validatePack(pack({ looks: l })), 'looks[0].description', /plain words/);
  l = looks(); l[0].compositions[1].name = 'x>y';
  refused(validatePack(pack({ looks: l })), 'looks[0].compositions[1].name', /plain words/);
  l = looks(); l[0].compositions[0].describe = 'Big <img src=x onerror=1> words';
  refused(validatePack(pack({ looks: l })), 'looks[0].compositions[0].describe', /plain words/);
  // markup in a pack font's family name (it reaches the AI's requests, never the page)
  l = looks(); l[0].fonts.display = { source: 'pack', file: `pack:${sha(FONT)}`, family: 'Pack <b>Sans', weights: [400] };
  refused(validatePack(pack({ looks: l, files: [font()] })), 'looks[0].fonts.display.family', /plain words/);
  // a vault picture (some company's) named in a pack look
  l = looks(); l[0].compositions[0].elements.push({ type: 'graphic', ref: '0f8fad5b-d9cb-469f-a165-70867728950e', at: 'bottom-right', size: 'm' });
  refused(validatePack(pack({ looks: l })), `looks[0].compositions[0].elements[${l[0].compositions[0].elements.length - 1}].ref`, /vault id/);
  // two looks with one id
  l = looks(); l[1].id = l[0].id;
  refused(validatePack(pack({ looks: l })), 'looks', /used by more than one look/);
  // an allowance a staff-made look sets is a design decision (measured on the page), not refused here
  l = looks(); l[0].compositions[0].levels = { max: 4, ratio: 1.25 };
  assert.ok(!validatePack(pack({ looks: l })).some((m) => /levels/.test(m) && /pack/.test(m)));
});

test('looks: a pack: reference must name a file the pack carries, as the kind its place takes', () => {
  const p = pack();
  const withGraphic = (ref: string) => { const l = structuredClone(p.looks) as any[]; l[0].compositions[0].elements.push({ type: 'graphic', ref, at: 'bottom-right', size: 's' }); return l; }; // any: looks as data
  // a picture the pack carries passes
  assert.deepEqual(validatePack(pack({ looks: withGraphic(`pack:${sha(PNG)}`), files: [picture()] })), []);
  // a sha the pack's files do not list
  const missing = `pack:${'e'.repeat(64)}`;
  refused(validatePack(pack({ looks: withGraphic(missing), files: [picture()] })), 'looks[0]', new RegExp(`does not carry \\(${missing}\\)`));
  // a font of the pack placed as a picture
  const fontRef = `pack:${sha(FONT)}`;
  refused(validatePack(pack({ looks: withGraphic(fontRef), files: [font()] })), 'looks[0]', /names a pack font; this takes a picture/);
});

test('rules: keyed by look and composition, objects, and never a calendar entry', () => {
  const p = pack();
  const id = (p.looks[0] as any).id; // any: a look as data
  const kind = (p.looks[0] as any).compositions[0].kind;
  assert.deepEqual(validatePack(pack({ rules: { [id]: { [`${kind}/0`]: { when: 'occasions', occasionKinds: ['holiday'], maxPerBatch: 2, maxUses: 10, minGapDays: 7, calendarEntryIds: [] } } } })), []);
  refused(validatePack(pack({ rules: { [id]: { [`${kind}/0`]: { when: 'occasions', calendarEntryIds: ['0f8fad5b-d9cb-469f-a165-70867728950e'] } } } })), `rules["${id}"]["${kind}/0"].calendarEntryIds`, /never calendar entries/);
  refused(validatePack(pack({ rules: { nope: {} } })), 'rules["nope"]', /no look/);
  refused(validatePack(pack({ rules: { [id]: { [`${kind}/9`]: {} } } })), `rules["${id}"]["${kind}/9"]`, /no composition/);
  refused(validatePack(pack({ rules: { [id]: { [`${kind}/0`]: 'always' } } })), `rules["${id}"]["${kind}/0"]`, /an object/);
  refused(validatePack(pack({ rules: { [id]: [] } })), `rules["${id}"]`);
  refused(validatePack(pack({ rules: [] })), 'rules');
});

test('packHash: the same document with or without its bytes, a new hash when a composition changes', () => {
  const withBytes = pack({ files: [picture(), font()] }) as PackDocument;
  const without = { ...withBytes, files: withBytes.files.map(({ data: _d, ...rest }) => rest) } as PackDocument;
  assert.match(packHash(withBytes), /^[0-9a-f]{64}$/);
  assert.equal(packHash(withBytes), packHash(without));
  assert.equal(packHash(shippedPack()), packHash(shippedPack()));
  const changed = structuredClone(withBytes) as any; // any: a look as data
  changed.looks[0].compositions[0].name = `${changed.looks[0].compositions[0].name} 2`;
  assert.notEqual(packHash(changed), packHash(withBytes));
  // key order does not matter
  const reordered = Object.fromEntries(Object.entries(withBytes).reverse()) as PackDocument;
  assert.equal(packHash(reordered), packHash(withBytes));
});
