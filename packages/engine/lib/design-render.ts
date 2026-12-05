// Renders ONE post's "design" block, for the web app's render job: validate, name the files, brand lint, one Chrome behind
// the lock file, check every image, a PDF for a carousel. It returns data instead of printing. Nothing here writes a batch
// file or fills in a media field.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './core.ts';
import { loadBrand, loadDirection, loadEmoji, loadLookAndPackFiles } from './design/brand.ts';
import { stemOf } from './design/batch.ts';
import { Browser, NO_CHROME, findChrome } from './design/chrome.ts';
import { detectConverter } from './design/convert.ts';
import { lintText, textFieldsOf } from './design/lint.ts';
import { DesignError, renderImage, renderPdf } from './design/render.ts';
import { normaliseDesign, outputFiles, pdfFile, validateDesign } from './design/spec.ts';
import { pictureUses, postCompositionDevice, postCompositionGraphics, usedComposition } from './design/directions/index.ts';
import { usesPostTemplate } from './design/post-spec.ts';

// Every problem with a design block, as the batch validator would list them. No Chrome needed.
// A post (and each page of a carousel of posts) is held to the brand's look: its kinds, variants and word budgets (its brief). When the brand's
// style.direction names none of its looks, nothing can draw it, and the post is refused saying so.
// `brandDir` is the brand folder (relative to the root) whose look judges it; every function here takes it per call.
export function designBlockProblems(design, { root = ROOT, brandDir }: { root?: string; brandDir?: string } = {}) {
  const { look: found, packFiles } = loadLookAndPackFiles({ root, dir: brandDir });
  const look = found ?? undefined;
  const direction = look ? undefined : loadDirection({ root, dir: brandDir }) ?? undefined;
  return validateDesign(design, 'design', { direction, look, emoji: loadEmoji({ root, dir: brandDir }), packFiles });
}

// The brand graphics each picture of a design block places: for a post, and each post page of a carousel, drawn with the brand's own look
// (brand.looks named by style.direction), the composition the renderer will choose for it and the vault ids its graphic elements name.
// -> [{ page: null (the post) | index from 0 (a carousel page), kind, variant, name, refs }], only the pictures that place a graphic.
// Empty for a design that cannot be drawn (rendering it says why). No Chrome; reads only brand.json.
export function designGraphicNeeds(design, { root = ROOT, brandDir }: { root?: string; brandDir?: string } = {}) {
  const { look, packFiles } = loadLookAndPackFiles({ root, dir: brandDir });
  if (!usesPostTemplate(design)) return [];
  if (!look) return [];
  let spec;
  try { spec = normaliseDesign(design); } catch { return []; }
  const pictures = spec.template === 'carousel' && Array.isArray(spec.pages) ? spec.pages.map((p, i) => [i, p]) : [[null, spec]];
  const out = [];
  for (const [page, s] of pictures) {
    if (!s || s.template !== 'post') continue;
    const c = postCompositionGraphics(look, s, { packFiles });
    if (c?.refs.length) out.push({ page, ...c });
  }
  return out;
}

// The device each picture of a design block is drawn on with the brand's own look: for a post, and each post page of a carousel, the composition the
// renderer will choose and the device it draws round its picture. -> [{ page: null | index from 0, kind, variant, name, device: 'phone' | 'tablet' }],
// only the pictures drawn on a device. The app uses it to say, before any render, that a desktop screenshot cannot go on a phone. No Chrome.
export function designScreenNeeds(design, { root = ROOT, brandDir }: { root?: string; brandDir?: string } = {}) {
  const { look, packFiles } = loadLookAndPackFiles({ root, dir: brandDir });
  if (!usesPostTemplate(design)) return [];
  if (!look) return [];
  let spec;
  try { spec = normaliseDesign(design); } catch { return []; }
  const pictures = spec.template === 'carousel' && Array.isArray(spec.pages) ? spec.pages.map((p, i) => [i, p]) : [[null, spec]];
  const out = [];
  for (const [page, s] of pictures) {
    if (!s || s.template !== 'post' || typeof s.image !== 'string') continue;
    const c = postCompositionDevice(look, s, { packFiles });
    if (c?.device) out.push({ page, ...c });
  }
  return out;
}

// What the usage rules judge in a design block drawn with the brand's look: for the post, and each post page of a carousel, the look's
// composition that draws it (usedComposition: for a post's own design, the look's variant it falls back to; null when none can draw it)
// and every picture with the placement it is drawn in (pictureUses: placement null where nothing draws it). `texts`: every text the image
// shows (lint.ts textFieldsOf). A design that is not a post (or cannot be normalised) has no pages; with no look, every page has a null
// composition and every picture a null placement. No Chrome; reads only brand.json.
export function designRuleUses(design, { root = ROOT, brandDir }: { root?: string; brandDir?: string } = {}) {
  return designRuleUsesMany([design], { root, brandDir })[0];
}

// designRuleUses for many designs read with one look: brand.json is read and parsed once per call, not once per design (the app counts
// the uses of a company's posts with it). The result is in the order of `designs`.
export function designRuleUsesMany(designs, { root = ROOT, brandDir }: { root?: string; brandDir?: string } = {}) {
  if (!brandDir) throw new Error("designRuleUses needs the company's brand folder (brandDir)");
  if (!Array.isArray(designs)) throw new Error('designRuleUsesMany needs a list of designs');
  let look, packFiles;
  let loaded = false;
  return designs.map((design) => {
    if (!usesPostTemplate(design)) return { pages: [], texts: [] };
    let spec;
    try { spec = normaliseDesign(design); } catch { return { pages: [], texts: [] }; }
    if (!loaded) { ({ look, packFiles } = loadLookAndPackFiles({ root, dir: brandDir })); loaded = true; }
    const pictures = spec.template === 'carousel' && Array.isArray(spec.pages) ? spec.pages.map((p, i) => [i, p]) : [[null, spec]];
    const pages = [];
    for (const [page, s] of pictures) {
      if (!s || s.template !== 'post') continue;
      pages.push({ page, composition: look ? usedComposition(look, s, { packFiles }) : null, pictures: pictureUses(look, s, { packFiles }) });
    }
    return { pages, texts: textFieldsOf(spec).map((f) => f.text).filter((t) => typeof t === 'string' && t !== '') };
  });
}

const brandWarnings =(spec, brand) => [...new Set(spec.sizes.flatMap((s) => lintText(textFieldsOf(spec), s, brand)))];

// -> { ok, files: [{ size, slide, file, abs, w, h }], warnings, notes, pdf?, error? }
// `brandDir` (required): the brand folder, relative to the root, whose brand and look draw the post.
// `only` limits the sizes rendered (a list of size names). `outDir` is resolved against root; `stem` overrides the file name stem.
// `slides` limits a carousel's pages rendered (a list of page indexes, from 0).
// `folio` ({ n, total }): the post's place in its batch, shown in a look's folio cell; without it a single post has no folio.
// `png` (tests and pixel comparisons only) writes lossless PNG files instead of JPEGs,
// so that a pixel comparison sees real differences and not the JPEG encoder's noise. Posts are always JPEGs.
// A post's own design (design.composition, on the post or a page of a carousel of posts) is drawn in place of the look's variant. When it cannot be
// drawn (the look changed since and refuses it, or a check of the finished page refuses it), the page is drawn with the look's own variant instead
// and a note names the reason, so a post's own design never stops a post from being made. `strictOwn` (the AI's trial render) refuses instead.
// The result says what happened: ownDesign { asked, used, reasons } (used: every page that asked for its own design was drawn with it).
export async function renderDesignBlock({ root = ROOT, brandDir, design, postId, outDir, stem, only, slides, png = false, folio, strictOwn = false, log = () => {} }: Record<string, any> = {}): Promise<Record<string, any>> {
  const fail = (error, extra = {}) => ({ ok: false, files: [], warnings: [], notes: [], error, ...extra });
  let spec, brand;
  const own = { asked: hasOwnDesign(design), used: false, reasons: [] };
  try {
    let problems = designBlockProblems(design, { root, brandDir });
    if (problems.length && own.asked && !strictOwn) {
      // the post's own design no longer passes (the look changed): the post is drawn with the look's variant, and says why
      const base = designBlockProblems(withoutOwnDesign(design), { root, brandDir });
      if (!base.length) { own.reasons.push(...problems.map((p) => p.replace(/^design(?: page \d+)?: composition: /, ''))); design = withoutOwnDesign(design); problems = []; }
    }
    if (problems.length) return fail(problems.join('; '), own.asked ? { ownDesign: own } : {});
    if (!outDir) return fail('outDir is required');
    brand = loadBrand({ root, dir: brandDir });
    spec = normaliseDesign(design);
  } catch (e) {
    if (e instanceof DesignError) return fail(e.message);
    throw e;
  }
  const name = stem ?? stemOf({ id: String(postId ?? 'post') }, spec);
  const dir = path.resolve(root, outDir);
  const ext = png ? '.png' : '.jpg';
  let files = outputFiles(spec, { stem: name, ext });
  if (only?.length) {
    files = files.filter((f) => only.includes(f.size));
    if (!files.length) return fail(`none of the sizes ${only.join(', ')} is in this design (it makes ${spec.sizes.join(', ')})`);
  }
  if (slides?.length) {
    files = files.filter((f) => f.slide !== null && slides.includes(f.slide));
    if (!files.length) return fail(`none of the pages ${slides.map((i) => i + 1).join(', ')} is in this design`);
  }
  const warnings = brandWarnings(spec, brand);
  const notes = [];
  if (own.reasons.length) notes.push(`the post's own design was not used (${own.reasons.slice(0, 2).join('; ').slice(0, 300)}); the look's design drew it`);
  const chrome = findChrome();
  if (!chrome) return fail(NO_CHROME, { warnings });
  const converter = detectConverter();
  const tmpDir = path.join(root, 'out', 'design-tmp');
  let browser;
  try {
    browser = await Browser.launch({ chromePath: chrome });
  } catch (e) {
    return fail(e.message, { warnings });
  }
  const stop = () => browser.close();
  process.once('exit', stop);
  const made = [], pageOwn = [];
  let pdf;
  try {
    for (const f of files) {
      const abs = path.join(dir, f.file);
      const carousel = spec.template === 'carousel';
      const imageSpec = carousel ? { ...spec.pages[f.slide], sizes: spec.sizes } : spec;
      const counter = carousel ? { n: f.slide + 1, total: spec.pages.length } : undefined;
      const job = (s) => renderImage(browser, brand, { spec: s, sizeName: f.size, outFile: abs, counter, ...(!carousel && folio ? { folio } : {}) }, { tmpDir, converter });
      try {
        let r;
        if (imageSpec.composition !== undefined) {
          try { r = await job(imageSpec); pageOwn.push(true); } catch (e) {
            if (!(e instanceof DesignError) || strictOwn) throw e;
            // a check refused the post's own design: the look's own variant draws the page, and the note says why
            own.reasons.push(e.message);
            notes.push(`${f.file}: the post's own design was not used (${e.message.slice(0, 300)}); the look's design drew it`);
            pageOwn.push(false);
            const { composition: _own, ...plain } = imageSpec;
            r = await job(plain);
          }
        } else r = await job(imageSpec);
        made.push({ size: f.size, slide: f.slide, file: f.file, abs, w: r.w, h: r.h });
        warnings.push(...r.warnings.map((w) => `${f.file}: ${w}`));
        notes.push(...r.notes.map((n) => `${f.file}: ${n}`));
        log(`ok ${f.file} ${r.w}x${r.h}`);
      } catch (e) {
        if (!(e instanceof DesignError)) throw e;
        return fail(`${f.file}: ${e.message}`, { files: made, warnings, notes, ...(own.asked ? { ownDesign: { ...own, used: false } } : {}) });
      }
    }
    // A carousel's PDF is made only when every size of it was rendered (not when `only` cut some out).
    if (spec.template === 'carousel' && made.length === outputFiles(spec, { stem: name, ext }).length) {
      const abs = path.join(dir, pdfFile(name));
      try {
        const r = await renderPdf(browser, made.map((m) => m.abs), abs);
        pdf = { file: pdfFile(name), abs, pages: r.pages };
        warnings.push(...r.warnings.map((w) => `${pdfFile(name)}: ${w}`));
      } catch (e) {
        if (!(e instanceof DesignError)) throw e;
        return fail(`${pdfFile(name)}: ${e.message}`, { files: made, warnings, notes });
      }
    }
  } finally {
    stop();
    process.removeListener('exit', stop);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  if (own.asked) own.used = pageOwn.length > 0 && pageOwn.every(Boolean) && !own.reasons.length;
  return { ok: true, files: made, warnings, notes, ...(pdf ? { pdf } : {}), ...(own.asked ? { ownDesign: own } : {}) };
}

// Whether a design block carries a post's own design (on the post, or on a page of a carousel of posts), and the block without it.
export const hasOwnDesign = (d) => !!d && typeof d === 'object' && (d.composition !== undefined || (Array.isArray(d.pages) && d.pages.some((p) => p && typeof p === 'object' && p.composition !== undefined)));
export function withoutOwnDesign(d) {
  if (!d || typeof d !== 'object') return d;
  const { composition: _c, ...rest } = d;
  if (Array.isArray(rest.pages)) rest.pages = rest.pages.map((p) => { if (!p || typeof p !== 'object') return p; const { composition: _p, ...q } = p; return q; });
  return rest;
}
