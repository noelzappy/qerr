// Pure maths and geometry for the automatic checks. Tested without a browser.

// Relative luminance (WCAG) of an sRGB colour given as 0-255 channels.
export function luminance(r, g, b) {
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
export const contrastRatio = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

// A ratio that is below its target, as text for a message. The check compares the true ratio; this only prints it, to one decimal
// when that still reads as below the target, else to two decimals cut off (never rounded up), so a warning never says
// "4.5:1 (needs 4.5:1)".
// ---- the contrast target of LARGE display type on a post (a look page) ----
// A brand's contrast.display (3 to 7, default 4.5) is the target for text that is large on the feed canvas: a rendered size of at least
// LARGE_DISPLAY_PX (64 px on a 1080 px wide image is about 24 CSS px at phone size, the large-text threshold of WCAG) at a weight of
// 400 or more. Smaller text keeps its own target (brand.contrast headline, accent, sub, label ...). It is a brand accessibility
// setting: a look cannot change it, and nothing here lowers a target below the 3:1 floor.
export const LARGE_DISPLAY_PX = 64;
export const DISPLAY_CONTRAST = Object.freeze({ min: 3, max: 7, default: 4.5 });
export const displayTarget = (brand) => { const v = brand?.contrast?.display; return typeof v === 'number' && Number.isFinite(v) && v >= DISPLAY_CONTRAST.min && v <= DISPLAY_CONTRAST.max ? v : DISPLAY_CONTRAST.default; };
// The target one measured text of a post page is held to: `key` is the brand.contrast key its role maps to; size (px) and weight are as rendered.
export function postContrastNeed(brand, key, { size = 0, weight = 400 } = {}) {
  if (['headline', 'accent', 'label'].includes(key) && size >= LARGE_DISPLAY_PX && weight >= 400) return displayTarget(brand);
  return Number(brand?.contrast?.[key]);
}

export function ratioBelow(ratio, need) {
  const one = ratio.toFixed(1);
  return Number(one) < need ? one : (Math.floor(ratio * 100) / 100).toFixed(2);
}

// Worst-case contrast of text of luminance `textL` over background pixels of the given luminances: light text is judged against
// the brightest part of its background (95th percentile, so one specular speck does not decide), dark text against the darkest.
export function worstContrast(textL, bgLuminances) {
  if (!bgLuminances.length) return Infinity;
  const sorted = [...bgLuminances].sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
  const light = textL >= 0.18;
  return contrastRatio(textL, light ? q(0.95) : q(0.05));
}

// How much an image is enlarged. cover: fills the whole box; width: shown at box width.
export function upscaleFactor({ nw, nh, boxW, boxH, fit = 'cover' }) {
  if (!nw || !nh) return 1;
  return fit === 'cover' ? Math.max(boxW / nw, boxH / nh) : boxW / nw;
}
export function upscaleWarning({ src, nw, nh, boxW, boxH, fit, sizeName, max }) {
  const f = upscaleFactor({ nw, nh, boxW, boxH, fit });
  if (f <= max) return null;
  const need = Math.ceil(fit === 'cover' ? Math.max((boxW / max), (boxH / max) * (nw / nh)) : boxW / max);
  return `${src} is ${nw}x${nh} px and is enlarged ${f.toFixed(2)}x to fill ${Math.round(boxW)}x${Math.round(boxH)} at ${sizeName}; it will look soft (use an image at least ${need} px wide)`;
}

// ---- image file sizes, read from the bytes ----
export function pngSize(buf) {
  return buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 ? { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) } : null;
}
export function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
// WebP: the canvas size of an extended file (VP8X), or the frame size of a lossless (VP8L) or lossy (VP8) one.
export function webpSize(buf) {
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return { w: buf.readUIntLE(24, 3) + 1, h: buf.readUIntLE(27, 3) + 1 };
  if (chunk === 'VP8L') { const v = buf.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 }; }
  if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
  return null;
}
export const imageSize = (buf) => pngSize(buf) ?? jpegSize(buf) ?? webpSize(buf);

// ---- layout problems, from the page's measurements ----
const union = (rects) => rects.reduce((u, r) => ({ x0: Math.min(u.x0, r.x0), y0: Math.min(u.y0, r.y0), x1: Math.max(u.x1, r.x1), y1: Math.max(u.y1, r.y1) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
// Text rectangles include the font's ascent and descent, which tight line heights make overlap harmlessly; judge the middle 80%.
const core = (r) => ({ x0: r.x0, x1: r.x1, y0: r.y0 + (r.y1 - r.y0) * 0.1, y1: r.y1 - (r.y1 - r.y0) * 0.1 });
const overlap = (a0, b0, tol = 3) => { const a = core(a0), b = core(b0); return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > tol && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > tol; };
export const SCALABLE = new Set(['headline', 'stat']);
// The footer label and the website line sit below the text area on purpose.
const EXEMPT_EDGE = new Set(['url', 'foot', 'logo']);
const hit = (a, b, tol = 2) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > tol && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > tol;

// m = what window.__ds.measure() returned; S = the size's margins. Looks for text outside the safe area, text running into
// other text or into a picture, a screenshot or an object it does not belong to, text straddling the edge of the panel, body
// text under its minimum size, single-line numbers wider than their box, and drawn objects that leave the page, run into the
// footer or the logo, or lie on each other. (Text inside an object, and an artefact's own text, is judged by the object it is on.)
export function findLayoutProblems(m, S) {
  const problems = [];
  // Text stays above the footer, and under it when the brand's logo put the footer at the top (m.header); then, with nothing at
  // the foot, above the footer's band there too (a story's bottom band, which the app's interface covers).
  const bottom = Math.max(S.bottom ?? S.pad, m.header ? S.fbot ?? 0 : 0);
  const lim = { x0: S.pad - 3, x1: m.W - S.pad + 3, y0: m.header ? Math.max(S.top - 6, m.header.y1 + 10) : S.top - 6, y1: m.footer ? m.footer.y0 - 10 : m.H - bottom + 3 };
  const roles = m.roles.filter((r) => r.rects.length);
  // a text's own words and the words of the texts nested in it (a headline's emphasised phrase): where it reaches and what it runs into is
  // judged on all of them (the role list's `within` is the index of the text a nested one sits in)
  const top = (r) => { let t = r; for (let k = 0; k < 8 && t.nested && Number.isInteger(t.within) && m.roles[t.within]; k++) t = m.roles[t.within]; return t; };
  const own = roles.filter((r) => !r.nested).map((r) => { const kids = roles.filter((k) => k !== r && k.nested && top(k) === r); return kids.length ? { ...r, rects: [...r.rects, ...kids.flatMap((k) => k.rects)] } : r; });
  for (const r of own) {
    if (EXEMPT_EDGE.has(r.role)) continue;
    const u = union(r.rects.map(core));
    const over = { bottom: u.y1 - lim.y1, top: lim.y0 - u.y0, right: u.x1 - lim.x1, left: lim.x0 - u.x0 - (r.optical || 0) };
    // (a headline pulled left by its first letter's side bearing, data-optical, has its INK on the margin: its box may stand that far outside)
    // a post's numeral may bleed off the edges it names (data-bleed="left bottom", or "all")
    const bleeds = r.bleed ? (r.bleed === 'all' ? Object.keys(over) : r.bleed.split(' ')) : [];
    for (const [edge, px] of Object.entries(over)) if (px > 1 && !bleeds.includes(edge)) problems.push({ kind: 'outside', role: r.role, text: r.text, edge, px: Math.round(px) });
    if (r.overX > 1) problems.push({ kind: 'wide', role: r.role, text: r.text, px: Math.round(r.overX) });
    // A layout's text stays in its own cell (its slot on the grid): text that runs out of it is too long for the slot.
    if (r.cell) {
      const out = { bottom: u.y1 - r.cell.y1, top: r.cell.y0 - u.y0, right: u.x1 - r.cell.x1, left: r.cell.x0 - u.x0 };
      const tol = { bottom: 3, top: 3, right: 6, left: 6 };
      const [edge, px] = Object.entries(out).sort((a, b) => b[1] - a[1])[0];
      if (px > tol[edge]) problems.push({ kind: 'cell', role: r.role, text: r.text, edge, px: Math.round(px) });
    }
    if ((m.avoid ?? []).some((a) => !(r.inAvoid ?? []).includes(a.id) && r.rects.some((q) => overlap(q, a)))) problems.push({ kind: 'avoid', role: r.role, text: r.text });
    if (r.min && r.size < r.min) problems.push({ kind: 'small', role: r.role, text: r.text, size: Math.round(r.size), min: r.min });
    if (m.panel && !r.onpanel && !(r.inAvoid ?? []).length) {
      const c = union(r.rects.map(core));
      if (c.y0 < m.panel.y0 - 1 && c.y1 > m.panel.y0 + 2) problems.push({ kind: 'panel', role: r.role, text: r.text, px: Math.round(c.y1 - m.panel.y0) });
    }
  }
  for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) {
    const a = own[i], b = own[j];
    if (EXEMPT_EDGE.has(a.role) || EXEMPT_EDGE.has(b.role)) continue;
    if (a.rects.some((p) => b.rects.some((q) => overlap(p, q)))) problems.push({ kind: 'overlap', role: a.role, other: b.role, text: a.text });
  }
  // A chart stays inside its box: every mark (its stroke included) and every word of it (m.charts, runtime.ts measure).
  for (const ch of m.charts ?? []) {
    if (!ch.ink) continue;
    const out = { top: ch.box.y0 - ch.ink.y0, bottom: ch.ink.y1 - ch.box.y1, left: ch.box.x0 - ch.ink.x0, right: ch.ink.x1 - ch.box.x1 };
    const [edge, px] = Object.entries(out).sort((a, b) => b[1] - a[1])[0];
    if (px > 1) problems.push({ kind: 'chart', role: 'chart', text: 'chart', edge, px: Math.round(px) });
  }
  // Drawn objects: inside the page (a phone may run off the bottom), above the footer, clear of the logo, not on each other.
  const objs = m.objs ?? [], who = m.flex ? 'headline' : 'object';
  objs.forEach((o, i) => {
    if (o.x0 < 0 || o.x1 > m.W || o.y0 < 0 || (!o.bleed && o.y1 > m.H)) problems.push({ kind: 'objout', role: who });
    if ((!o.bleed && m.footer && o.y1 > m.footer.y0 - 6) || (m.header && o.y0 < m.header.y1 + 6)) problems.push({ kind: 'objfoot', role: who });
    if (m.logo && hit(o, m.logo)) problems.push({ kind: 'objlogo', role: who });
    if (m.panel && o.y0 < m.panel.y0 - 2) problems.push({ kind: 'objpanel', role: who });
    for (let j = i + 1; j < objs.length; j++) if (hit(o, objs[j])) problems.push({ kind: 'objoverlap', role: who });
  });
  return problems;
}

// ---- the checks of a `post` page (a look's composition) ----
// m = what window.__ds.postMetrics() returned; grid = { lefts, rights, centre } of the look. Pure, so it is tested without Chrome.
//   EMPTINESS  the largest rectangle that no text, picture or deliberate filled device covers is at most 45% of the page, or the
//              composition's own declared calm area (calm: { maxShare }, set on the page as data-calm);
//   SCALE      the headline (or the big numeral) is at least 2.6 times the size of the body text, when both exist;
//   LEVELS     the page uses at most three sizes of type (within 2 px); a headline fitted line by line counts as one; a design that
//              allows more (levels: { max 4 or 5, ratio }, set on the page as data-levels and data-ratio) is held to a hierarchy instead:
//              at most max sizes, each at least ratio times the next smaller one, and the headline (or the big numeral) the largest;
//   GRID       every text block's edge sits on the margin or a column line (within 2 px), unless it is marked data-grid="skip".
//   SWASH      a decorative swash (runtime placeSwashes) touches no word but the ones it is drawn against (with overlap: none of another
//              text, the words of its own headline allowed), and stays on the page;
//   ART        no shape of the art layer is painted over a letter of any word (runtime artCover);
//   EDGE       no line of text has its ink within 10 px of the edge of a filled block or rule (or crossing it), nor sits that close to
//              the edge of the block it is inside (a descender touching a rule, a headline under a block, a price on its block's foot).
export const POST_LIMITS = Object.freeze({ emptyShare: 0.45, scale: 2.6, levels: 3, tol: 2, edge: 10 });
// How far the ink box i is from the filled shape f: a negative number is the room above or below the text inside f (its sides may stand
// 12 px out or close, for a letter's side bearing and a headline pulled onto the margin), else the distance outside it (0 when they cross).
// A design's own levels when it allows more than three ({ max 4 or 5, ratio 1.2 to 2 } read from the page), else null (the rule of three).
export const LEVELS_RANGE = Object.freeze({ max: 5, ratioMin: 1.2, ratioMax: 2 });
export function levelsAllowed(v) {
  if (!v || typeof v !== 'object') return null;
  const max = v.max, ratio = v.ratio;
  if (!Number.isInteger(max) || max <= POST_LIMITS.levels || max > LEVELS_RANGE.max) return null;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < LEVELS_RANGE.ratioMin || ratio > LEVELS_RANGE.ratioMax) return null;
  return { max, ratio };
}
// The hierarchy of a page that sets more than three sizes of type. Each text is one size: as designed, or, for a text fitted line by line, the
// smallest line of its fitted block (a fitted block is one level however its lines differ). Sizes within 2 px are one level. Problems: more
// levels than allowed; two neighbouring levels less than `ratio` apart (the smaller one's largest size against the larger one's smallest); a
// text other than the headline (or the big numeral) as large as it, or larger.
export function hierarchyProblems(texts, designed, { max, ratio }) {
  const tol = POST_LIMITS.tol, out = [], fitMin = new Map();
  for (const t of texts) if (t.fit) fitMin.set(t.fitEl ?? -1, Math.min(fitMin.get(t.fitEl ?? -1) ?? Infinity, t.size));
  const entries = texts.map((t) => ({ size: t.fit ? fitMin.get(t.fitEl ?? -1) : designed(t), head: t.role === 'headline' || t.role === 'stat' || (t.role === 'accent' && t.inHead), text: t.text })).filter((e) => Number.isFinite(e.size) && e.size > 0);
  const sizes = [...new Set<number>(entries.map((e) => Math.round(e.size * 10) / 10))].sort((a, b) => a - b);
  const groups = []; for (const z of sizes) if (!groups.length || z - groups[groups.length - 1][groups[groups.length - 1].length - 1] > tol) groups.push([z]); else groups[groups.length - 1].push(z);
  const mean = (g) => Math.round(g.reduce((a, b) => a + b, 0) / g.length);
  if (groups.length > max) out.push({ kind: 'levels', count: groups.length, limit: max, sizes: groups.map(mean) });
  for (let i = 1; i < groups.length; i++) {
    const lo = Math.max(...groups[i - 1]), hi = Math.min(...groups[i]), r = hi / lo;
    if (r < ratio - 0.005) { out.push({ kind: 'steps', lower: Math.round(lo), upper: Math.round(hi), ratio: r, need: ratio }); break; }
  }
  const heads = entries.filter((e) => e.head), others = entries.filter((e) => !e.head);
  if (heads.length && others.length) {
    const h = Math.min(...heads.map((e) => e.size)), top = others.reduce((a, e) => (e.size > a.size ? e : a), others[0]);
    if (top.size > h - tol) out.push({ kind: 'dominant', headline: Math.round(h), other: Math.round(top.size), text: top.text });
  }
  return out;
}
// The swash check: every small box along each swash's stroke against the ink box of every word on the page. A word it is drawn against is
// always allowed; with overlap, so are the other words of its own headline; any other word it touches (by more than 1 px each way) refuses
// the page, and so does a stroke that leaves the page. m: postMetrics().swash ({ W, H, swashes: [{ host, over, word, dots, box }], words }).
export function swashProblems(m) {
  if (!m || !Array.isArray(m.swashes)) return [];
  const out = [], words = Array.isArray(m.words) ? m.words : [];
  const hit = (a, b) => Math.min(a[2], b.x1) - Math.max(a[0], b.x0) > 1 && Math.min(a[3], b.y1) - Math.max(a[1], b.y0) > 1;
  for (const s of m.swashes) {
    const dots = Array.isArray(s.dots) ? s.dots : [];
    const b = s.box ?? {};
    if (b.x0 < 0 || b.y0 < 0 || b.x1 > (m.W ?? 1080) || b.y1 > (m.H ?? 1350)) { out.push({ kind: 'swash', edge: true, word: s.word }); continue; }
    const other = words.find((w) => !w.target && !(s.over && w.host === s.host) && dots.some((d) => hit(d, w)));
    if (other) out.push({ kind: 'swash', word: s.word, text: other.text, own: other.host === s.host });
  }
  return out;
}
// A shape with rounded corners (f.rad: the four corners' [rx, ry] in px, top-left, top-right, bottom-right, bottom-left, as the page
// resolved its border-radius: a circle, an ellipse, a pill or a rounded box) is judged on its real outline, not its bounding box: words
// inside its box but past its curve are outside it, and words near its curve are measured to the curve.
export function inkGap(i, f) {
  if (isRounded(f)) {
    // letter by letter when the page gave each letter's ink (postMetrics glyphs): any letter across the curve is a crossing; all inside,
    // the least room; all outside, the least distance; some in and some out, a crossing too
    const gs = Array.isArray(i.glyphs) ? i.glyphs.filter((q) => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite)) : [];
    if (!gs.length) return roundedGap(i, f);
    const gaps = gs.map(([x0, y0, x1, y1]) => roundedGap({ x0, y0, x1, y1 }, f, 0));
    if (gaps.some((g) => g === 0) || (gaps.some((g) => g < 0) && gaps.some((g) => g > 0))) return 0;
    return gaps.every((g) => g < 0) ? Math.max(...gaps) : Math.min(...gaps);
  }
  const inside = i.x0 >= f.x0 - 12 && i.x1 <= f.x1 + 12 && i.y0 >= f.y0 && i.y1 <= f.y1;
  if (inside) return -Math.min(i.y0 - f.y0, f.y1 - i.y1);
  return Math.hypot(Math.max(f.x0 - i.x1, i.x0 - f.x1, 0), Math.max(f.y0 - i.y1, i.y0 - f.y1, 0));
}
const isRounded = (f) => Array.isArray(f.rad) && f.rad.length === 4 && f.rad.some((c) => Array.isArray(c) && c[0] > 0.5 && c[1] > 0.5);
// The top and bottom of a rounded shape at x (null outside it).
export function shapeSpanAt(f, x) {
  if (!(x >= f.x0 && x <= f.x1)) return null;
  const [tl, tr, br, bl] = f.rad;
  const curve = (cx, rx, ry, at) => (rx > 0 && ry > 0 ? ry * (1 - Math.sqrt(Math.max(0, 1 - ((at - cx) / rx) ** 2))) : 0);
  let top = f.y0, bottom = f.y1;
  if (x < f.x0 + tl[0]) top = f.y0 + curve(f.x0 + tl[0], tl[0], tl[1], x);
  else if (x > f.x1 - tr[0]) top = f.y0 + curve(f.x1 - tr[0], tr[0], tr[1], x);
  if (x < f.x0 + bl[0]) bottom = f.y1 - curve(f.x0 + bl[0], bl[0], bl[1], x);
  else if (x > f.x1 - br[0]) bottom = f.y1 - curve(f.x1 - br[0], br[0], br[1], x);
  return [top, bottom];
}
export const insideShape = (f, x, y) => { if (!isRounded(f)) return x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1; const s = shapeSpanAt(f, x); return !!s && y >= s[0] && y <= s[1]; };
function roundedGap(i, f, slack = 12) {
  const step = 1, xs = [];
  // inside: the ink (a line's sides may stand 12 px out, as for a straight block; a single letter's may not) lies within the shape at every
  // x it spans; the room is the least room above or below it there, measured to the curve
  const mid = (i.x0 + i.x1) / 2, sx0 = Math.min(i.x0 + slack, mid), sx1 = Math.max(i.x1 - slack, mid);
  for (let x = sx0; x <= sx1 + 1e-9; x += step) xs.push(Math.min(x, sx1));
  let room = Infinity, inside = true;
  for (const x of xs) {
    const s = shapeSpanAt(f, x);
    if (!s || i.y0 < s[0] || i.y1 > s[1]) { inside = false; break; }
    room = Math.min(room, i.y0 - s[0], s[1] - i.y1);
  }
  if (inside && Number.isFinite(room)) return -room;
  // crossing: the shape and the ink share a point
  for (let x = Math.max(i.x0, f.x0); x <= Math.min(i.x1, f.x1) + 1e-9; x += step) { const s = shapeSpanAt(f, Math.min(x, f.x1)); if (s && s[0] <= i.y1 && s[1] >= i.y0) return 0; }
  // apart: the least distance from the outline to the ink
  const d = (px, py) => Math.hypot(Math.max(i.x0 - px, px - i.x1, 0), Math.max(i.y0 - py, py - i.y1, 0));
  let best = Infinity;
  for (let x = f.x0; x <= f.x1 + 1e-9; x += step) { const s = shapeSpanAt(f, Math.min(x, f.x1)); if (s) best = Math.min(best, d(x, s[0]), d(x, s[1])); }
  for (let y = f.y0; y <= f.y1 + 1e-9; y += step) for (const x of [f.x0, f.x1]) { const s = shapeSpanAt(f, x); if (s && y >= s[0] && y <= s[1]) best = Math.min(best, d(x, y)); }
  return best;
}
// A line of ink allowed to cross the edge of shape f: its text names that shape's key (a to f) or any shape (data-ov="any"). Nothing else is.
export const crossesOnPurpose = (i, f) => typeof i.ov === 'string' && (i.ov === 'any' || (/^[a-f]$/.test(i.ov) && f.key === i.ov));
export function findPostProblems(m, { grid }: Record<string, any> = {}) {
  const problems = [], L = POST_LIMITS, hs = m.hs || 1;
  const limit = Number.isFinite(m.calm) ? Math.max(L.emptyShare, m.calm) : L.emptyShare;
  if (m.empty && m.empty.share > limit + 1e-9) problems.push({ kind: 'empty', share: m.empty.share, limit, rect: m.empty });
  // sizes as designed: a scalable headline is judged at the size it was drawn for, before the fit loop shrank it
  // (an accent phrase inside a headline is scaled with it, and so is any text the page marks data-scaled)
  const designed = (t) => (t.fit ? t.size : t.role === 'headline' || t.role === 'stat' || t.scaled || (t.role === 'accent' && t.inHead) ? t.size / hs : t.size);
  const head = m.texts.filter((t) => t.role === 'headline' || t.role === 'stat'), body = m.texts.filter((t) => t.role === 'sub');
  if (head.length && body.length) {
    const h = Math.min(...head.map(designed)), b = Math.max(...body.map(designed));
    if (h / b < L.scale - 0.005) problems.push({ kind: 'scale', ratio: h / b, headline: Math.round(h), body: Math.round(b) });
  }
  const lv = levelsAllowed(m.levels);
  if (!lv) {
    const sizes = [...new Set<number>(m.texts.filter((t) => !t.fit).map((t) => Math.round(designed(t))))].sort((a, b) => a - b);
    const levels = []; for (const z of sizes) if (!levels.length || z - levels[levels.length - 1][levels[levels.length - 1].length - 1] > L.tol) levels.push([z]); else levels[levels.length - 1].push(z);
    const count = levels.length + (m.texts.some((t) => t.fit) ? 1 : 0);
    if (count > L.levels) problems.push({ kind: 'levels', count, limit: L.levels, sizes: [...levels.map((g) => Math.round(g.reduce((a, b) => a + b, 0) / g.length)), ...(m.texts.some((t) => t.fit) ? ['fitted headline'] : [])] });
  } else problems.push(...hierarchyProblems(m.texts, designed, lv));
  for (const i of m.inks ?? []) {
    for (const f of m.shapes ?? []) {
      if ((f.frame ?? '') !== (i.frame ?? '')) continue;
      // a chart's own words against its own box: held to their cells instead (runtime postMetrics)
      if (f.chart !== undefined && f.chart === i.chart) continue;
      // words a look lets cross a shape's edge on purpose (overlap): only that pairing is not judged; every other shape still is
      if (crossesOnPurpose(i, f)) continue;
      const g = inkGap(i, f);
      if (Math.abs(g) < L.edge) { problems.push({ kind: 'edge', role: i.role, text: i.text, gap: Math.round(Math.abs(g)), inside: g < 0, crossing: g === 0 }); break; }
    }
  }
  problems.push(...swashProblems(m.swash));
  // the art layer covers no word (runtime artCover: a shape painted above a letter)
  for (const a of Array.isArray(m.art) ? m.art : []) problems.push({ kind: 'art', text: String(a?.text ?? '').slice(0, 30) });
  if (grid) {
    const near = (x, xs) => xs.reduce((best, v) => (Math.abs(v - x) < Math.abs(best - x) ? v : best), xs[0]);
    for (const b of m.blocks ?? []) {
      if (b.mode === 'skip') continue;
      const [x, xs] = b.mode === 'right' ? [b.x1, grid.rights] : b.mode === 'center' ? [(b.x0 + b.x1) / 2, [grid.centre]] : [b.x0, grid.lefts];
      const n = near(x, xs);
      if (Math.abs(n - x) > L.tol) problems.push({ kind: 'grid', role: b.role, text: b.text, x: Math.round(x * 10) / 10, nearest: Math.round(n * 10) / 10, mode: b.mode });
    }
  }
  return problems;
}

export function explainPostProblems(problems, post: Record<string, any> = {}) {
  const who = post.id ? ` (${post.id})` : '';
  const lines = problems.map((p) => {
    if (p.kind === 'empty') return `an empty area covers ${Math.round(p.share * 100)}% of the page (at most ${Math.round(p.limit * 100)}% is allowed here), at x ${Math.round(p.rect.x0)}-${Math.round(p.rect.x1)}, y ${Math.round(p.rect.y0)}-${Math.round(p.rect.y1)}: use longer words, a picture or another variant`;
    if (p.kind === 'scale') return `the headline is ${p.headline} px against ${p.body} px of body text, ${p.ratio.toFixed(2)} times (it needs at least ${POST_LIMITS.scale}): shorten the sub line or use another variant`;
    if (p.kind === 'levels') return `the page sets type in ${p.count} sizes (${p.sizes.join(', ')}); at most ${p.limit ?? POST_LIMITS.levels} levels are allowed`;
    if (p.kind === 'steps') return `two sizes of type are too close: ${p.lower} px and ${p.upper} px are only ${p.ratio.toFixed(2)} times apart (this design needs each size at least ${p.need} times the next smaller one): set them further apart or as one size`;
    if (p.kind === 'dominant') return `the headline (${p.headline} px) is not the largest type: "${p.text}" is set at ${p.other} px; the headline must stay the largest`;
    if (p.kind === 'art') return `a decorative shape of the art lies over the words "${p.text}": put the art on a lower layer than the words, or move it off them`;
    if (p.kind === 'swash') return p.edge ? `the swash against "${p.word}" runs off the page: choose another word or swash, or move the headline in` : `the swash against "${p.word}" runs into ${p.own ? 'another word of the headline' : 'other text'} ("${p.text}"): choose another word or swash, give the words more room${p.own ? ', or let the swash cross the headline (overlap)' : ''}`;
    if (p.kind === 'edge') return `the ${p.role || 'text'} "${p.text}" ${p.crossing ? 'runs into' : `is only ${p.gap} px ${p.inside ? 'inside' : 'from'}`} the edge of a block or rule (it needs ${POST_LIMITS.edge} px clear): move the text or the block, or shorten the words`;
    return `the ${p.role} "${p.text}" starts at x ${p.x}, which is not on the margin or a column line (nearest ${p.nearest})`;
  });
  return `The page does not meet the design rules${who}: ${[...new Set(lines)].join('; ')}.`;
}

// The length to suggest for words that do not fit: the estimate, but always fewer characters than they have now (an estimate from widths can
// come out at the length that just failed, and "shorten it to about 9 characters (it is 9)" helps nobody). null when there is nothing shorter.
export function shorterLength(est, chars) {
  const n = Math.min(Math.floor(Number(est) || 0), Math.floor(Number(chars) || 0) - 1);
  return n >= 1 ? n : null;
}

// Why a headline fitted line by line (fitLines) does not fit: too many words for the box at the smallest size the direction allows.
export function explainFitLines(f, kind = 'headline') {
  const about = shorterLength(f.est, f.chars);
  return `The ${kind} is too long to set at a size that reads: it would need ${f.lines} lines of ${Math.round(f.min)} px at the most, under the smallest size allowed here (${Math.round(f.floor)} px) or taller than its ${Math.round(f.h)} px box. ${about ? `Shorten the ${kind} to about ${about} characters (it is ${f.chars}).` : `Use fewer or shorter words in the ${kind}.`}`;
}

// Why a post headline does not fit even at the smallest size the fit loop may use (82% of its designed size). fraction: the share of
// the headline's height that fits (its height less the overflow, over its height), from which roughly how many characters would.
export function explainPostFit(problems, { chars = 0, scale = 0.82, fraction = 0, kind = 'headline' } = {}) {
  const mine = problems.some((p) => ['headline', 'stat', 'accent'].includes(p.role) || ['headline', 'stat', 'accent'].includes(p.other));
  const about = mine && chars && fraction > 0 ? shorterLength(Math.max(6, Math.floor(chars * Math.min(0.95, fraction) * 0.95)), chars) : null;
  const lines = [...new Set(problems.map((p) => (p.kind === 'chart' ? `the chart runs ${p.px} px out of the ${p.edge} of its box` : `the ${p.role} ("${p.text}") ${p.kind === 'overlap' ? `overlaps the ${p.other}` : p.px ? `runs ${p.px} px out of its place` : 'does not fit'}`)))];
  return `The text does not fit the post at the smallest size allowed (${Math.round(scale * 100)}% of the designed size): ${lines.join('; ')}.${about ? ` Shorten the ${kind} to about ${about} characters (it is ${chars}).` : ''}`;
}
