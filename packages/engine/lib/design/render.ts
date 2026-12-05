// Renders one post image: builds the page from the brand's look, lets Chrome lay it out, then checks it (glyphs, fit, the post's design
// checks, contrast, upscaling, pixel size) before saving.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildPage, buildPrintPage } from './page.ts';
import { SIZES } from './sizes.ts';
import { forSize } from './spec.ts';
import { SCALABLE, explainFitLines, explainPostFit, explainPostProblems, findPostProblems, contrastRatio, ratioBelow, findLayoutProblems, imageSize, luminance, postContrastNeed, upscaleWarning } from './checks.ts';
import { convertToJpeg } from './convert.ts';
import { hasAlpha, readImageBytes, sniff } from './assets.ts';
import { DesignError } from './errors.ts';
import { POST_GRAPHICS } from './post-spec.ts';
import { pdfPages, snapMediaBox } from './pdf.ts';
import { renderPost } from './directions/index.ts';
import { packRefSha, readPackFile } from './pack-files.ts';
import { screenFit } from './directions/primitives/device.ts';
import { explainGlyphProblems, glyphProblems } from './glyphs.ts';

export { DesignError };

// Which contrast target a text role has: brand.contrast, by the size and weight of the words (checks.ts postContrastNeed): headlines and big
// figures the display target, body text and list items the sub target, labels and accents 4.5:1. The logo's wordmark is held to the label
// target; it only ever warns.
const POST_KEY = { headline: 'headline', stat: 'headline', accent: 'accent', sub: 'sub', statlabel: 'sub', label: 'label', foot: 'label', url: 'label', logo: 'label', art: 'art', artbody: 'artbody', item: 'sub', meta: 'label', folio: 'label' };
// A post's headline may be set no smaller than this share of its designed size (the look's composition); beyond it the render is refused.
export const POST_MIN_SCALE = 0.82;
const WORD = { item: 'list item', meta: 'meta line', folio: 'folio', url: 'website', foot: 'footer label', logo: 'logo', art: 'artefact label', artbody: 'artefact text', label: 'label' };
const PUSHED = new Set(['panel', 'outside', 'avoid']);
// The non-text contrast a chart's data marks need against the surface behind them (WCAG 2.2, 1.4.11).
export const MARK_CONTRAST = 3;
const parseRgb = (c) => { const m = c.match(/[\d.]+/g).map(Number); return luminance(m[0], m[1], m[2]); };
// The contrast of one measured part of a text over the pixels behind it (stat: the 5th and 95th percentile luminance of those pixels): light text
// against the brightest, dark text against the darkest. Words with an outline (a look's overlap.outline, at least 3% of their size wide) may
// instead read by the outline: the outline must reach the same target on those pixels AND the letters on the outline; the better way counts.
export function partContrast(r, stat, target) {
  const tl = parseRgb(r.color), against = (l) => contrastRatio(l, l >= 0.18 ? stat.p95 : stat.p05);
  const plain = against(tl);
  if (!r.outline || !(r.outline.w >= 0.03 * r.size) || !/rgb/.test(String(r.outline.color))) return plain;
  const ol = parseRgb(r.outline.color), outlined = Math.min(against(ol), contrastRatio(tl, ol));
  return plain >= target ? plain : Math.max(plain, outlined);
}

// The page of one post image before Chrome sees it: the size, the spec for that size and the post's drawing (directions/index.ts renderPost)
// { body, bodyClass, bodyAttrs, sheet, css, warnings, fit, post }. Pictures are read and checked here. No Chrome.
// job: { spec (one post: template "post" + its fields), sizeName, counter?, folio?, date? }.
export function preparePage(brand, job) {
  const { sizeName } = job;
  const S = SIZES[sizeName];
  if (!S) throw new DesignError(`size must be one of ${Object.keys(SIZES).join(', ')} (got "${String(sizeName).slice(0, 20)}")`);
  const spec = forSize(job.spec, sizeName);
  if (spec.template !== 'post') throw new DesignError(`template must be post (got "${String(spec.template).slice(0, 40)}")`);
  // Pictures are read and checked here, once, and embedded; the look only ever sees the resulting data: URIs.
  const images = new Map(), dims = new Map();
  const embed = (p) => {
    const { type, buf } = readImageBytes(p, { root: brand.root });
    images.set(p, `data:${type};base64,${buf.toString('base64')}`);
    dims.set(p, imageSize(buf));
    return { type, buf };
  };
  if (spec.image !== undefined) embed(spec.image);
  // The brand graphics and cut-outs a post hands to its look (post-spec.ts graphics): each a PNG or WebP with transparency, read and checked
  // like the picture and embedded the same way, so a look's pieces reach them only through ctx.image().
  if (Array.isArray(spec.graphics)) {
    for (const g of spec.graphics.slice(0, POST_GRAPHICS.max)) {
      if (!g || typeof g.image !== 'string') continue;
      // a picture of the template pack (pack:<sha256>) is read through the brand's packFiles by its sha when the look draws it (below)
      if (packRefSha(g.ref)) continue;
      const { type, buf } = readImageBytes(g.image, { root: brand.root });
      if (type !== 'image/png' && type !== 'image/webp') throw new DesignError(`graphic "${g.image}" must be a PNG or WebP picture with a transparent background`);
      if (hasAlpha(buf) !== true) throw new DesignError(`graphic "${g.image}" has no transparency; a cut-out or graphic must be a PNG or WebP with a transparent background`);
      images.set(g.image, `data:${type};base64,${buf.toString('base64')}`);
      dims.set(g.image, imageSize(buf));
    }
  }
  // a post's row of round pictures (gallery): each read and checked the same way (readImageBytes: inside the root, an allowed, genuine image)
  if (Array.isArray(spec.gallery)) {
    for (const p of spec.gallery) {
      if (!p || typeof p !== 'object' || typeof p.image !== 'string' || images.has(p.image)) continue;
      embed(p.image);
    }
  }
  // a post's portrait picture (avatar): read and checked the same way
  if (spec.avatar && typeof spec.avatar === 'object' && typeof spec.avatar.image === 'string' && !images.has(spec.avatar.image)) embed(spec.avatar.image);
  // A picture of a template pack a look places (a graphic named pack:<sha256>): read when the look draws it, through the brand's packFiles alone
  // (pack-files.ts readPackFile: listed as a picture, inside the repository, its bytes matching the sha), checked like a brand graphic (PNG or
  // WebP with transparency) and embedded the same way. A file that is not listed or not there is a DesignError naming the sha.
  const packPicture = (ref) => {
    const sha = packRefSha(ref);
    const { type, buf } = readPackFile(brand, sha, 'picture');
    if (type !== 'image/png' && type !== 'image/webp') throw new DesignError(`pack picture ${sha} must be a PNG or WebP picture with a transparent background to be drawn as a graphic`);
    if (hasAlpha(buf) !== true) throw new DesignError(`pack picture ${sha} has no transparency; a graphic must be a PNG or WebP with a transparent background`);
    images.set(ref, `data:${type};base64,${buf.toString('base64')}`);
    dims.set(ref, imageSize(buf));
  };
  const image = (p) => { if (!images.has(p) && packRefSha(p)) packPicture(p); return images.get(p) ?? (() => { throw new DesignError(`image not loaded: ${p}`); })(); };
  const out = renderPost(spec, { size: S, brand, counter: job.counter, folio: job.folio, date: job.date, image, imageSize: (p) => { if (!dims.has(p) && packRefSha(p)) packPicture(p); return dims.get(p) ?? null; } });
  return { S, spec, out };
}

// What a look page decided about its picture's colour (runtime.ts ready(), lookPicture).
function sampleNote(s) {
  const rgb = s.rgb ? `rgb(${s.rgb.join(', ')})` : 'its edge';
  if (s.untreatable) return 'the photo treatment\'s colours could not be read: the page keeps the brand colour';
  if (s.taken) return `the page takes the picture's colour (${rgb}${s.uniform ? '' : ', a soft edge'}), with ${s.ink} type${s.accent ? ` and a ${s.accent} emphasis` : ''}`;
  if (s.lowContrast) return `the picture's colour (${rgb}) has no type colour that reaches ${s.need}:1 on it (at best ${(Math.floor(s.lowContrast * 10) / 10).toFixed(1)}:1): the page keeps the brand colour`;
  if (s.mode === 'auto' || s.mode === 'picture') return `the picture has no background colour ${s.mode === 'auto' ? 'plain enough ' : ''}for the page (${Math.round((s.share ?? 0) * 100)}% of its edge agrees, grain ${(s.grain ?? 0).toFixed(1)}): the page keeps the brand colour`;
  return `the picture's edge is not plain (grain ${(s.grain ?? 0).toFixed(1)}, edge drift ${(s.drift ?? 0).toFixed(1)}, sides ${(s.shift ?? 0).toFixed(1)}): the page keeps the brand colour`;
}

// job: { spec, sizeName, outFile, counter?, folio?, date? } (see preparePage).
export async function renderImage(browser, brand, job, { tmpDir, converter, quality = 92, log = () => {} }: Record<string, any> = {}) {
  const { sizeName, outFile } = job;
  const { S, spec, out } = preparePage(brand, job);
  const warnings = [], notes = [];
  const html = buildPage({ brand, size: S, ...out });
  const need = (key) => brand.contrast[key];
  warnings.push(...(out.warnings ?? []));
  // the margins the post's composition declares, else its look's
  const Sfit = { ...S, ...out.fit };
  fs.mkdirSync(tmpDir, { recursive: true });
  const page = await browser.page(S.w, S.h);
  try {
    await page.setContent(html);
    // A picture's colour becomes the page only if the type can be read on it at the strictest text contrast the page needs.
    const flushNeed = Math.max(...['headline', 'sub', 'label'].map((k) => Number(need(k)) || 0));
    // (a look page that takes a picture's colour also sets its emphasis and labels for it: their own targets)
    const ready = await page.evaluate(`window.__ds.ready(${JSON.stringify({ text: flushNeed, accent: Number(need('accent')) || 4.5, label: Number(need('label')) || 4.5 })})`);
    if (ready.broken.length) throw new DesignError(`image could not be loaded: ${ready.broken.join(', ')} (is the path right, and is it a valid image?)`);
    for (const s of ready.sampled ?? []) notes.push(sampleNote(s));
    // A look's device round a bare screenshot: refused when the screenshot is far from the device's proportions, cropped to its screen (and
    // said) otherwise. A pre-framed capture is shown whole by the page itself (runtime ready()).
    for (const d of ready.devices ?? []) {
      if (d.framed) { notes.push(`the picture on the ${d.model} already has the ${d.model} drawn round it, so it is shown as it is`); continue; }
      const fit = screenFit(d);
      if (!fit.ok) throw new DesignError(fit.problem);
      if (fit.warning) warnings.push(fit.warning); else if (fit.note) notes.push(fit.note);
    }
    if (!ready.fontOk) warnings.push(`the ${brand.font.family} font did not load; the text uses a fallback font`);
    // 0. Glyphs: every character drawn has a glyph in a font the page embeds (glyphs.ts); otherwise it would be a system font's or an empty box.
    const missing = glyphProblems(await page.evaluate('window.__ds.glyphs()'), html);
    if (missing.length) throw new DesignError(explainGlyphProblems(missing));
    // A post's fitted headlines (each line sized to fill the measure) are set before anything is measured.
    const fitted = await page.evaluate('window.__ds.fitLines()');
    for (const f of fitted) if (f.note) notes.push(f.note);
    const badFit = fitted.find((f) => !f.ok);
    if (badFit) throw new DesignError(explainFitLines(badFit, badFit.what || 'headline'));

    // 1. Fit: shrink headlines and big numbers step by step, down to POST_MIN_SCALE of their designed size; anything else that overflows is the
    // owner's text to shorten.
    let m, problems, scale = 1;
    for (;;) {
      m = await page.evaluate('window.__ds.measure()');
      problems = findLayoutProblems(m, Sfit);
      if (!problems.length) break;
      // A smaller headline also helps text under it that runs into the panel, the footer or a picture: it moves up with it.
      const hasHeadline = m.roles.some((r) => r.role === 'headline' && r.rects.length);
      const scalable = problems.some((p) => SCALABLE.has(p.role) || SCALABLE.has(p.other) || (hasHeadline && PUSHED.has(p.kind)));
      if (!scalable || scale <= POST_MIN_SCALE) {
        const head = m.roles.filter((r) => (r.role === 'headline' || r.role === 'stat') && r.rects.length), field = spec.headline ? 'headline' : 'big';
        const h = head.flatMap((r) => r.rects).reduce((u, r) => ({ y0: Math.min(u.y0, r.y0), y1: Math.max(u.y1, r.y1) }), { y0: Infinity, y1: -Infinity });
        const over = Math.max(0, ...problems.filter((p) => p.px).map((p) => p.px)), tall = h.y1 - h.y0;
        throw new DesignError(explainPostFit(problems, { chars: [...String(spec[field] ?? '').replace(/\*|\\n|\n/g, '')].length, scale: POST_MIN_SCALE, kind: field, fraction: tall > 0 ? Math.max(0.3, (tall - over) / tall) : 0.7 }));
      }
      scale = Math.max(POST_MIN_SCALE, +(scale * 0.93).toFixed(3));
      await page.evaluate(`window.__ds.setScale(${scale})`);
    }
    if (scale < 1) notes.push(`headline set at ${Math.round(scale * 100)}% of the designed size to fit`);
    if (scale < 0.7) warnings.push(`the headline had to be shrunk to ${Math.round(scale * 100)}%; a shorter headline reads better`);

    // 1b. The post's design checks: emptiness, scale, levels of type and the grid (checks.ts findPostProblems).
    // a decorative pattern covers the page only where its pixels show it, read against what is under it there (the page, or a panel or
    // picture the pattern lies on): the page with its words hidden, once with the patterns and once without them
    let patternCells = [];
    if (await page.evaluate('window.__ds.hasPatterns()')) {
      await page.evaluate("window.__ds.patternMode('with')");
      const withShot = await page.screenshotPng();
      await page.evaluate("window.__ds.patternMode('without')");
      const withoutShot = await page.screenshotPng();
      await page.evaluate('window.__ds.patternMode(false)');
      patternCells = await page.evaluate(`window.__ds.patternCover(${JSON.stringify(withShot.toString('base64'))}, ${JSON.stringify(withoutShot.toString('base64'))})`);
    }
    // a headline's decorative swash is drawn against the word at its final size, then checked with the rest (checks.ts swashProblems)
    await page.evaluate('window.__ds.placeSwashes()');
    const pm = await page.evaluate(`window.__ds.postMetrics(${JSON.stringify({ patternCells })})`);
    const postEls = pm.els;
    const bad = findPostProblems(pm, { grid: out.post.grid });
    if (bad.length) throw new DesignError(explainPostProblems(bad, out.post));
    notes.push(`composition ${out.post.id} (${out.post.name})`);
    if (out.post.fellBackFrom) notes.push(`${out.post.fellBackFrom} does not take these words, so ${out.post.id} was used`);

    // 2. Upscaling of supplied images.
    for (const im of m.imgs) {
      const w = upscaleWarning({ src: im.name, nw: im.nw, nh: im.nh, boxW: im.rw, boxH: im.rh, fit: im.fit, sizeName, max: brand.photo.maxUpscale });
      if (w) warnings.push(w);
    }

    // 3. Contrast, measured on the rendered pixels behind each text line (text hidden).
    let ratios: Record<string, any> = {};
    {
      m = await page.evaluate('window.__ds.measure()');
      const checked = m.roles.filter((r) => POST_KEY[r.role] && r.rects.length);
      await page.evaluate('window.__ds.hide(true)');
      const png = await page.screenshotPng();
      await page.evaluate('window.__ds.hide(false)');
      // words that cross a shape's edge on purpose (a look's overlap) are judged part by part: each side of the edge on its own pixels
      const samples = checked.flatMap((r) => (r.parts && r.parts.length ? r.parts : [r.rects]).map((rects) => ({ r, rects })));
      const stats = await page.evaluate(`window.__ds.analyse(${JSON.stringify(png.toString('base64'))}, ${JSON.stringify(samples.map((x) => x.rects))})`);
      const failing = [];
      samples.forEach(({ r }, i) => {
        if (!stats[i]) return;
        const key = POST_KEY[r.role];
        const target = postContrastNeed(brand, key, { size: r.size, weight: r.weight });
        const ratio = partContrast(r, stats[i], target);
        ratios[key] = Math.min(ratios[key] ?? Infinity, ratio);
        if (ratio < target && !failing.some((f) => f.r === r && f.ratio <= ratio)) { const k = failing.findIndex((f) => f.r === r); if (k >= 0) failing.splice(k, 1); failing.push({ r, role: r.role, key, ratio, need: target }); }
      });
      for (const f of failing) warnings.push(`low contrast: the ${WORD[f.role] ?? f.key} text is ${ratioBelow(f.ratio, f.need)}:1 against the surface behind it (needs ${f.need}:1)`);
    }
    // 3b. A chart's data marks (bars, a line and its dots, a donut's share, a progress bar's fill) against the surface behind them: 3:1 (WCAG
    // 1.4.11, non-text contrast), measured on the pixels with the words and the marks hidden, on the worse side as for text.
    const marks = await page.evaluate('window.__ds.chartMarks()');
    if (marks.length) {
      // the mark as drawn (its own pixels, so a see-through colour is read as it looks), then what is behind it
      const rects = JSON.stringify(marks.map((mk) => mk.rects));
      await page.evaluate('window.__ds.hide(true)');
      const drawn = await page.screenshotPng();
      await page.evaluate('window.__ds.hideMarks(true)');
      const behind = await page.screenshotPng();
      await page.evaluate('window.__ds.hideMarks(false); window.__ds.hide(false)');
      const ink = await page.evaluate(`window.__ds.analyse(${JSON.stringify(drawn.toString('base64'))}, ${rects})`);
      const stats = await page.evaluate(`window.__ds.analyse(${JSON.stringify(behind.toString('base64'))}, ${rects})`);
      const worst: Record<string, any> = {};
      marks.forEach((mk, i) => {
        if (!stats[i] || !ink[i]) return;
        const ml = ink[i].p50, ratio = contrastRatio(ml, ml >= 0.18 ? stats[i].p95 : stats[i].p05);
        worst[mk.what] = Math.min(worst[mk.what] ?? Infinity, ratio);
      });
      const WHAT = { bar: 'bars', line: 'line', dot: 'dots', arc: 'donut', fill: 'progress bar' };
      for (const [what, ratio] of Object.entries<any>(worst)) if (ratio < MARK_CONTRAST) warnings.push(`low contrast: the chart's ${WHAT[what] ?? what} ${what === 'bar' || what === 'dot' ? 'are' : 'is'} ${ratioBelow(ratio, MARK_CONTRAST)}:1 against the surface behind ${what === 'bar' || what === 'dot' ? 'them' : 'it'} (needs ${MARK_CONTRAST}:1)`);
    }

    // 4. Save, and check the pixel size of what was written.
    const png = await page.screenshotPng();
    const size = imageSize(png);
    if (!size || size.w !== S.w || size.h !== S.h) throw new DesignError(`Chrome produced ${size ? `${size.w}x${size.h}` : 'an unreadable image'}, expected ${S.w}x${S.h}`);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const ext = path.extname(outFile).toLowerCase();
    if (ext === '.png') fs.writeFileSync(outFile, png);
    else if (converter) {
      const t = path.join(tmpDir, `${crypto.randomBytes(6).toString('hex')}.png`);
      fs.writeFileSync(t, png);
      try { convertToJpeg(converter, t, outFile, quality); } finally { fs.rmSync(t, { force: true }); }
    } else fs.writeFileSync(outFile, await page.screenshotJpeg(quality));
    const written = imageSize(fs.readFileSync(outFile));
    if (!written || written.w !== S.w || written.h !== S.h) throw new DesignError(`the saved file is ${written ? `${written.w}x${written.h}` : 'unreadable'}, expected ${S.w}x${S.h}`);
    if (page.blocked.length) warnings.push(`the page tried to load ${page.blocked.length} outside resource(s), which were blocked (${page.blocked.join(', ')}); a page must not need the network`);
    return { file: outFile, w: S.w, h: S.h, warnings, notes, ratios, post: out.post, els: postEls ?? [] };
  } finally {
    await page.close();
  }
}

// A 1080 x 1350 px page in points (1 px = 0.75 pt).
export const PDF_PT = { w: 810, h: 1012.5 };

// The PDF of a carousel: the finished images, one per page, each exactly 1080 x 1350 CSS px (810 x 1012.5 pt), zero margins, in the
// order given. The images are read back from the files just written and embedded as data: URIs in a print page that has the same
// restrictions as the post pages (no network, nothing but data: images), then Chrome prints that page over the open connection.
export async function renderPdf(browser, imageFiles, outFile) {
  const images = imageFiles.map((f) => {
    const buf = fs.readFileSync(f), type = sniff(buf);
    if (type !== 'image/png' && type !== 'image/jpeg') throw new DesignError(`cannot put ${path.basename(f)} in the PDF: it is not a PNG or JPG image`);
    return `data:${type};base64,${buf.toString('base64')}`;
  });
  const page = await browser.page(1080, 1350);
  try {
    await page.setContent(buildPrintPage({ images }));
    await page.evaluate('Promise.all([...document.images].map((i) => i.decode().catch(() => null)))');
    const printed = await page.pdf();
    if (page.blocked.length) throw new DesignError(`the PDF page tried to load outside resources (${page.blocked.join(', ')})`);
    // 1350 px is 1012.5 pt; Chrome prints 1013.04 pt. Fix the page box to the true size (see snapMediaBox).
    const { pdf } = snapMediaBox(printed, { width: PDF_PT.w, height: PDF_PT.h });
    const got = pdfPages(pdf);
    const warnings = [];
    if (got.length !== imageFiles.length) throw new DesignError(`the PDF has ${got.length} page(s) but there are ${imageFiles.length} images; nothing was written`);
    const off = got.find((g) => Math.abs(g.width - PDF_PT.w) > 0.01 || Math.abs(g.height - PDF_PT.h) > 0.01);
    if (off) warnings.push(`the PDF page size is ${off.width} x ${off.height} pt, not ${PDF_PT.w} x ${PDF_PT.h} (Chrome rounds the page size and the box could not be corrected)`);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, pdf);
    return { file: outFile, pages: imageFiles.length, bytes: pdf.length, warnings };
  } finally {
    await page.close();
  }
}
