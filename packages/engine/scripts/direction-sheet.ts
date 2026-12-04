#!/usr/bin/env node
// The looks' contact sheet: renders a list of `post` designs in every look asked for with one brand pack and writes
//   out/directions/<look>/<kind>-<variant>.jpg   (the pages, 1080 x 1350)
//   out/directions/sheet.jpg                     (one image: rows = kinds and variants, columns = looks, labelled)
// A tool for the person who looks at the pictures, not a test. Chrome only (the engine's own driver); one Chrome at a time.
//
//   node packages/engine/scripts/direction-sheet.ts [--content file.json] [--brand brands/demo] [--looks clean,loud]
//        [--look file.json[,file2.json]] [--kinds statement,figure] [--variants all|0|0,1] [--name "Brand name"] [--out out/directions]
//        [--thumb 400] [--copy sample|stress|minimal] [--copy-lib testlib/retail-copy.ts,testlib/swiss-copy.ts]
//
// --content: { brandName?, designs: [ { template: "post", kind, ...fields } ] } (default testlib/direction-sample.json: a fictional
//   coffee roaster, one design per kind, the synthetic demo pictures). The same design is drawn in every look.
// --brand: the brand pack (default BRAND_DIR, else brands/demo), resolved once here and passed to the engine. Its colours, logo and photo treatment are used as they are; only the
//   look changes from column to column. --name replaces the brand's name for the sheet (the content file's brandName does too).
// --looks: the engine's shipped looks to draw (lib/design/looks/<id>.look.json), each as a copy in the brand (default clean, unless --look
//   names files). --look: looks written as data in files (testlib/looks/*.sample.json, or a look you wrote), validated first.
// --copy: draw each look's compositions from the test copy written for each of them (--copy-lib: modules exporting NORMAL, STRESS and
//   MINIMAL, objects keyed "<look id>/<kind>/<variant>"; default: the retail and swiss ones of testlib/): sample (NORMAL), stress (the longest
//   copy that holds) or minimal (the least a post of the kind needs). Without --copy the content file is used for every column.
// --variants: which variants of each kind to draw (default all: every variant any look has; a look without it shows a gap).
// Pictures named in a design are read from the repository (checked as ever); nothing is sent anywhere.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROOT, brandDir } from '../lib/core.ts';

const args = process.argv.slice(2);
const opt = (name, dflt?) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
if (args.includes('--help') || args.includes('-h')) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 15).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }

const here = path.dirname(fileURLToPath(import.meta.url));
const contentFile = path.resolve(opt('content', path.join(here, '..', 'testlib', 'direction-sample.json')));
const brandRel = opt('brand', path.relative(ROOT, brandDir()));
const outRoot = path.resolve(ROOT, opt('out', 'out/directions'));
const thumb = Math.max(200, Math.min(1080, Number(opt('thumb', 400)) || 400));
if (path.relative(ROOT, outRoot).startsWith('..')) { console.error('--out must stay inside the repository'); process.exit(2); }

const { loadBrand } = await import('../lib/design/brand.ts');
const { Browser, NO_CHROME, findChrome } = await import('../lib/design/chrome.ts');
const { renderImage } = await import('../lib/design/render.ts');
const { normaliseDesign, validateDesign } = await import('../lib/design/spec.ts');
const { resolveLook, shippedLooks } = await import('../lib/design/directions/index.ts');
const { esc } = await import('../lib/design/html.ts');
const { PICS } = await import('../testlib/retail-copy.ts');

const content = JSON.parse(fs.readFileSync(contentFile, 'utf8'));
// the test copy written for each composition of a look (--copy)
const copyName = opt('copy');
const COPY = {};
if (copyName) {
  if (!['sample', 'stress', 'minimal'].includes(copyName)) { console.error('--copy must be sample, stress or minimal'); process.exit(2); }
  for (const f of (opt('copy-lib', 'testlib/retail-copy.ts,testlib/swiss-copy.ts')).split(',').filter(Boolean)) {
    const m = await import(pathToFileURL(path.resolve(path.join(here, '..'), f.replace(/^packages\/engine\//, ''))).href);
    Object.assign(COPY, { ...((copyName === 'minimal' ? m.MINIMAL_CHECKED : undefined) ?? m[{ sample: 'NORMAL', stress: 'STRESS', minimal: 'MINIMAL' }[copyName]] ?? {}) });
  }
}
// looks written as data: id -> the raw look, drawn as a brand's own copy
const LOOKS = {};
for (const f of (opt('look', '') ?? '').split(',').filter(Boolean)) {
  const raw = JSON.parse(fs.readFileSync(path.resolve(f), 'utf8'));
  const r = resolveLook(raw, { shipped: raw.origin === 'shipped' });
  if (r.problems.length) { console.error(`${f}: this look is not valid:\n  ${r.problems.slice(0, 8).join('\n  ')}`); process.exit(2); }
  LOOKS[raw.id] = { ...raw, origin: raw.origin === 'shipped' ? `copy:shipped:${raw.id}` : raw.origin, compositions: raw.compositions };
}
// the engine's shipped looks asked for, each drawn as a brand's copy of it
const SHIPPED = shippedLooks();
for (const id of (opt('looks', Object.keys(LOOKS).length ? '' : 'clean') ?? '').split(',').filter(Boolean)) {
  if (!Object.hasOwn(SHIPPED, id)) { console.error(`--looks: "${id}" is not a shipped look (${Object.keys(SHIPPED).join(', ')})`); process.exit(2); }
  if (!Object.hasOwn(LOOKS, id)) LOOKS[id] = { ...structuredClone(SHIPPED[id]), origin: `copy:shipped:${id}` };
}
const compositionsFor = (id, kind) => (Object.hasOwn(LOOKS, id) ? LOOKS[id].compositions.filter((c) => c.kind === kind) : []);
const directions = Object.keys(LOOKS);
const kinds = opt('kinds') ? opt('kinds').split(',') : null;
const wanted = opt('variants', 'all');
const designs = (content.designs ?? []).filter((d) => !kinds || kinds.includes(d.kind));
if (!directions.length || !designs.length) { console.error('nothing to draw: check --looks, --look, --kinds and the content file'); process.exit(2); }

const base = loadBrand({ dir: brandRel });
const name = opt('name', content.brandName);
const brandFor = (direction) => ({ ...base, ...(name ? { name } : {}), looks: [LOOKS[direction]], style: { ...base.style, direction } });

// rows: each design, each variant any chosen look has (or the variants asked for)
const rows = [];
for (const d of designs) {
  const most = Math.max(1, ...directions.map((dir) => compositionsFor(dir, d.kind).length));
  const list = wanted === 'all' ? [...Array(most).keys()] : wanted.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0);
  if (!directions.some((dir) => compositionsFor(dir, d.kind).length)) { console.log(`skip ${d.kind}: no look has a ${d.kind} composition`); continue; }
  for (const v of list) rows.push({ design: d, variant: v });
}

const chrome = findChrome();
if (!chrome) { console.error(NO_CHROME); process.exit(1); }
fs.mkdirSync(outRoot, { recursive: true });
const tmpDir = path.join(ROOT, 'out', 'design-tmp');
const browser = await Browser.launch({ chromePath: chrome });
const cells = new Map();
let failed = 0;
try {
  for (const row of rows) {
    for (const direction of directions) {
      const key = `${row.design.kind}-${row.variant}`, file = path.join(outRoot, direction, `${key}.jpg`);
      const label = `${direction}/${key}`;
      if (row.variant >= compositionsFor(direction, row.design.kind).length) { cells.set(label, { gap: true }); continue; }
      const own = copyName ? (COPY[`${direction}/${row.design.kind}/${row.variant}`] ?? COPY[`${direction.split('-')[0]}/${row.design.kind}/${row.variant}`]) : null;
      if (copyName && !own) { cells.set(label, { error: `no ${copyName} copy for ${direction}/${row.design.kind}/${row.variant} in the copy library` }); failed++; continue; }
      const design = own ? { template: 'post', kind: row.design.kind, variant: row.variant, name: `${copyName}-${row.design.kind}`, ...own, ...(((f) => (Array.isArray(f) ? f.includes('image') : f?.image !== undefined))(compositionsFor(direction, row.design.kind)[row.variant]?.fields) ? { image: row.design.image ?? PICS[row.design.kind] ?? PICS.photo } : {}) } : { ...row.design, variant: row.variant };
      const problems = validateDesign(design, 'design', {});
      if (problems.length) { cells.set(label, { error: problems.join('; ') }); failed++; console.log(`FAIL ${label}: ${problems.join('; ')}`); continue; }
      try {
        const r = await renderImage(browser, brandFor(direction), { spec: normaliseDesign(design), sizeName: 'feed', outFile: file, folio: { n: rows.indexOf(row) + 1, total: rows.length } }, { tmpDir });
        cells.set(label, { file, warnings: r.warnings });
        console.log(`ok   ${label}${r.warnings.length ? `  (${r.warnings.length} warning${r.warnings.length === 1 ? '' : 's'}: ${r.warnings.join(' | ')})` : ''}`);
      } catch (e) {
        // a refusal of the design checks, or an engine error in a composition: either way the cell shows why, and the run goes on
        cells.set(label, { error: e.message }); failed++;
        console.log(`FAIL ${label}: ${e.message}`);
      }
    }
  }
  // the contact sheet: an HTML page of <img> data: URIs, photographed by the same Chrome
  const th = Math.round((thumb * 1350) / 1080), gap = 14, labelW = 150, headH = 54, pad = 20;
  const W = pad * 2 + labelW + directions.length * (thumb + gap) - gap, H = pad * 2 + headH + rows.length * (th + gap) - gap;
  const cell = (row, direction) => {
    const c = cells.get(`${direction}/${row.design.kind}-${row.variant}`);
    if (c?.file) return `<img width="${thumb}" height="${th}" src="data:image/jpeg;base64,${fs.readFileSync(c.file).toString('base64')}" alt="">`;
    return `<div class="gap" style="width:${thumb}px;height:${th}px">${c?.error ? `<b>refused</b><br>${esc(c.error.slice(0, 220))}` : 'no variant'}</div>`;
  };
  const html = `<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;background:#ececea;font:15px/1.3 system-ui,-apple-system,sans-serif;color:#222;width:${W}px;height:${H}px;padding:${pad}px}
    .g{display:grid;grid-template-columns:${labelW}px repeat(${directions.length},${thumb}px);gap:${gap}px;align-items:start}
    .h{height:${headH - gap}px;font-weight:700;font-size:20px;letter-spacing:.04em;text-transform:uppercase;padding-top:14px}
    .r{padding-top:6px;font-size:15px}.r b{display:block;font-size:18px;text-transform:capitalize}
    img{display:block;box-shadow:0 1px 6px rgba(0,0,0,.25)}.gap{background:#dcdcd8;color:#666;padding:16px;font-size:13px;border:1px dashed #aaa;overflow:hidden}
  </style><div class="g"><div></div>${directions.map((d) => `<div class="h">${esc(d)}</div>`).join('')}${rows.map((row) => `<div class="r"><b>${esc(row.design.kind)}</b>variant ${row.variant}</div>${directions.map((d) => cell(row, d)).join('')}`).join('')}</div>`;
  const page = await browser.page(W, H);
  try {
    await page.setContent(html);
    await page.evaluate('Promise.all([...document.images].map((i) => i.decode().catch(() => null)))');
    const sheet = path.join(outRoot, 'sheet.jpg');
    fs.writeFileSync(sheet, await page.screenshotJpeg(90));
    console.log(`\nsheet: ${path.relative(ROOT, sheet)} (${W} x ${H}); pages in ${path.relative(ROOT, outRoot)}/<look>/<kind>-<variant>.jpg; ${failed ? `${failed} refused` : 'none refused'}`);
  } finally { await page.close(); }
} finally { browser.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
process.exit(failed ? 3 : 0);
