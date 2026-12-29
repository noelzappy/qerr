// The scripts of an AI page (ai-page.ts). GUARD runs in the page before the page's own code; COLLECT, HIDE and MASK run in an isolated world
// of the same document and MEASURE in another, empty page, so nothing the AI wrote can change what they find.

// The first script of the page: `report` is a one-way channel out of it (a DevTools binding, taken off the window here). It makes chance and
// the clock the same on every draw, stops animation after a second of page time, keeps text off canvases, and gives the page its helpers.
export const GUARD = String.raw`(() => {
  const NAME = document.currentScript.dataset.channel, send = window[NAME];
  delete window[NAME];
  const report = (m) => { try { send(String(m).slice(0, 300)); } catch {} };
  addEventListener('error', (e) => { if (e.message) report('script error: ' + e.message); });
  addEventListener('unhandledrejection', (e) => report('script error: ' + (e.reason?.message ?? e.reason)));
  addEventListener('securitypolicyviolation', (e) => report('something was refused that is not in the page itself (' + e.violatedDirective + ' ' + String(e.blockedURI).slice(0, 60) + '): nothing may be loaded or run from anywhere else'));

  let seed = 7;
  Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let now = 0, frames = 0, busy = 0, last = performance.now.call(performance);
  const FRAMES = 60, real = performance.now.bind(performance), RealDate = Date, START = 1767258000000;
  performance.now = () => now;
  window.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(START + now); } static now() { return START + now; } };
  const raf = requestAnimationFrame.bind(window), timeout = setTimeout.bind(window);
  let queue = [], asked = false, nextId = 1;
  const tick = () => { asked = false; if (++frames > FRAMES) { queue = []; return; } now += 1000 / 60; last = real(); const q = queue; queue = []; for (const [, f] of q) { try { f(now); } catch (e) { report('script error: ' + e.message); } } };
  window.requestAnimationFrame = (f) => { const id = nextId++; if (frames < FRAMES) { queue.push([id, f]); if (!asked) { asked = true; raf(tick); } } return id; };
  window.cancelAnimationFrame = (id) => { queue = queue.filter(([i]) => i !== id); };
  window.setTimeout = (f, ms = 0, ...a) => { const counted = ms <= 3000; if (counted) busy++; return timeout(() => { if (counted) busy--; last = real(); typeof f === 'function' && f(...a); }, ms); };
  window.setInterval = (f, ms, ...a) => { let n = 0; const again = () => { if (n++ < FRAMES) { f(...a); window.setTimeout(again, ms); } }; return window.setTimeout(again, ms); };

  const noText = () => report('text is drawn on a canvas: every word must be real HTML or SVG text');
  for (const C of [window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D]) if (C) for (const k of ['fillText', 'strokeText']) Object.defineProperty(C.prototype, k, { value: noText });
  Element.prototype.attachShadow = () => { report('a shadow root is not allowed: put the words in the page itself'); throw new Error('no shadow roots'); };
  window.open = () => null;
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (t, o) { return get.call(this, t, /webgl/.test(t) ? { ...o, preserveDrawingBuffer: true } : o); };

  // FIT('#line', 900): sets the element's font-size so that its text, on one line, is exactly 900 px wide.
  window.FIT = (q, w) => {
    const run = () => { for (const el of typeof q === 'string' ? document.querySelectorAll(q) : [q]) {
      const s = el.style, d = s.display; s.whiteSpace = 'nowrap'; s.display = 'inline-block'; s.width = 'auto'; s.maxWidth = 'none';
      for (let i = 0; i < 2; i++) if (el.offsetWidth) s.fontSize = parseFloat(getComputedStyle(el).fontSize) * w / el.offsetWidth + 'px';
      s.display = d === 'inline-block' ? d : 'block'; } };
    run(); document.fonts.ready.then(run);
  };
  // Resolves when the fonts and pictures are in and the page has been quiet for a moment, or after ten seconds.
  Object.defineProperty(window, '__settled', { value: async () => {
    const from = real(), wait = (ms) => new Promise((r) => timeout(r, ms));
    await document.fonts.ready;
    for (;;) {
      const loading = [...document.images].some((i) => !i.complete);
      if (!loading && !busy && !queue.length && real() - last > 250) break;
      if (real() - from > 10000) break;
      await wait(50);
    }
    await document.fonts.ready;
    await new Promise((r) => raf(() => raf(r)));
  } });
})();`;

// Reads the finished page: every visible text with its place, size and font, what is wrong with it, the logo and the pictures. The elements
// are kept for HIDE and MASK. `pictures`: [{ length, tail }] of the post's own pictures, to know them again. Returns plain data.
export const collect = (o: { W: number; H: number; minText: number; maxUpscale: number; pictures: { length: number; tail: string }[] }) => String.raw`(async () => {
  const { W, H, minText, maxUpscale, pictures } = ${JSON.stringify(o)};
  for (const a of document.getAnimations()) { try { a.finish(); } catch { a.pause(); a.currentTime = 1000; } }
  const problems = new Set(), texts = [], groups = [], els = [], all = [...document.querySelectorAll('body, body *')];
  const say = (m) => problems.add(m), short = (s) => '"' + s.trim().replace(/\s+/g, ' ').slice(0, 40) + '"';
  const words = (s) => /[\p{L}\p{N}]/u.test(s);
  if (document.querySelector('iframe, frame, object, embed, portal, fencedframe')) say('a frame or an embedded object is not allowed: put everything in the page itself');
  if (document.querySelector('input, textarea, select, button, marquee, video, audio, math')) say('form controls, video, audio and formulas are not allowed: use plain elements');
  // how much a CSS transform (and zoom) enlarges an element, and whether it turns it
  const placed = (el) => { let k = 1, turned = false; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = getComputedStyle(e);
    for (const m of [c.transform !== 'none' && new DOMMatrix(c.transform), c.scale !== 'none' && (() => { const s = c.scale.split(' ').map(Number); return new DOMMatrix([s[0], 0, 0, s[1] ?? s[0], 0, 0]); })()]) if (m) { k *= Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)); if (Math.abs(m.b) + Math.abs(m.c) > .02 * Math.abs(m.a) || !m.is2D) turned = true; }
    if (c.rotate !== 'none') turned = true; k *= Number(c.zoom) || 1; } return { k, turned }; };
  const pseudo = (el) => { for (const at of ['::before', '::after', '::marker']) { const c = getComputedStyle(el, at).content; if (c && c !== 'none' && c !== 'normal' && (/counter|attr\(/.test(c) || words(c.replace(/url\("[^"]*"\)/g, '')))) return true; } return false; };
  const known = (src) => pictures.some((p) => src.length === p.length && src.endsWith(p.tail));
  const svgText = (src) => { const m = /^data:image\/svg\+xml([^,]*),(.*)$/s.exec(src); if (!m) return false; let s = m[2]; try { s = /base64/.test(m[1]) ? atob(s) : decodeURIComponent(s); } catch {} return /<(?:\w+:)?(text|foreignObject)\b/i.test(s); };
  const urls = (v) => [...String(v).matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
  for (const el of all) {
    if (el.closest('[data-logo]')) continue;
    if (pseudo(el)) say('words are added by CSS (content): write every word as text in the page');
    const c = getComputedStyle(el), bg = urls(c.backgroundImage);
    if ([...bg, ...urls(c.maskImage), ...urls(c.borderImageSource), el.currentSrc || el.href?.baseVal || ''].some(svgText)) say('a picture has words in it: write every word as text in the page');
    const uses = el.tagName === 'IMG' && known(el.src) ? [[el, 'img']] : bg.filter(known).map((s) => [s, 'bg']);
    for (const [x, kind] of uses) {
      let i = x; if (kind === 'bg') { i = new Image(); i.src = x; await i.decode().catch(() => {}); }
      const nw = i.naturalWidth, nh = i.naturalHeight, bw = el.offsetWidth, bh = el.offsetHeight; if (!nw || !bw || !bh) continue;
      let kx = bw / nw, ky = bh / nh; const fit = kind === 'img' ? c.objectFit : c.backgroundSize, cover = Math.max(kx, ky), contain = Math.min(kx, ky);
      if (fit === 'cover') kx = ky = cover; else if (fit === 'contain') kx = ky = contain; else if (fit === 'none' || (kind === 'bg' && fit === 'auto')) kx = ky = 1; else if (fit === 'scale-down') kx = ky = Math.min(1, contain);
      else if (kind === 'bg') { const v = fit.split(',')[0].split(' '), n = (s, box, nat) => (!s || s === 'auto' ? null : s.endsWith('%') ? parseFloat(s) / 100 * box / nat : parseFloat(s) / nat); kx = n(v[0], bw, nw); ky = n(v[1], bh, nh); kx ??= ky ?? 1; ky ??= kx; }
      if (Math.abs(kx / ky - 1) > .03) say('the picture is stretched out of its proportions: use object-fit or background-size cover');
      const k = Math.max(kx, ky) * placed(el).k; if (k > maxUpscale * 1.02) say('the picture is enlarged ' + k.toFixed(1) + ' times (at most ' + maxUpscale + '): show it smaller, or show more of it');
    }
  }

  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT), seen = [];
  for (let n; (n = walker.nextNode());) {
    const p = n.parentElement; if (!n.data.trim() || p.closest('script, style, template, noscript, title, [data-logo]')) continue;
    const c = getComputedStyle(p); let op = 1; for (let e = p; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
    if (c.visibility !== 'visible' || op < .05) continue;
    // letters used to cut a shape out of something (an SVG mask or clip path): they are where that something is drawn
    const cutter = p.closest('mask, clipPath'), t = short(n.data);
    if (cutter) {
      const by = '#' + cutter.id, on = all.filter((e) => { const o = getComputedStyle(e); return cutter.id && [o.maskImage, o.mask, o.clipPath, e.getAttribute('mask'), e.getAttribute('clip-path')].some((v) => v && v.replace(/["')]/g, ' ').includes(by + ' ')); }).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 1 && r.height > 1);
      if (!on.length) continue;
      const x0 = Math.max(0, Math.min(...on.map((r) => r.left))), y0 = Math.max(0, Math.min(...on.map((r) => r.top))), x1 = Math.min(W, Math.max(...on.map((r) => r.right))), y1 = Math.min(H, Math.max(...on.map((r) => r.bottom)));
      if (!els.some((e) => e.el === p)) { els.push({ el: p, svg: true, cut: true }); texts.push({ t, size: y1 - y0, colour: '', cut: true, boxes: [[x0, y0, x1 - x0, y1 - y0].map(Math.round)] }); }
      groups.push({ data: n.data, stack: c.fontFamily, style: c.fontStyle, chars: [...new Set(n.data)].filter((x) => x.trim()).join('') });
      continue;
    }
    const range = document.createRange(); range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1); if (!rects.length) continue;
    const svg = p instanceof SVGElement, at = placed(p), m = svg ? p.getScreenCTM?.() : null;
    const size = parseFloat(c.fontSize) * (m ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : at.k), turned = at.turned || (m && Math.abs(m.b) > .02 * Math.abs(m.a));
    let i = els.findIndex((e) => e.el === p); if (i < 0) { i = els.length; els.push({ el: p, svg }); texts.push({ t, size, colour: svg ? c.fill : c.webkitTextFillColor, boxes: [] }); }
    groups.push({ data: n.data, stack: c.fontFamily, style: c.fontStyle, chars: [...new Set(c.textTransform === 'uppercase' ? n.data.toUpperCase() + n.data : n.data)].filter((x) => x.trim()).join('') });
    const box = [Math.min(...rects.map((r) => r.left)), Math.min(...rects.map((r) => r.top)), Math.max(...rects.map((r) => r.right)), Math.max(...rects.map((r) => r.bottom))].map(Math.round);
    texts[i].boxes.push(...rects.map((r) => [r.left, r.top + r.height * .15, r.width, r.height * .7].map(Math.round)));
    if (size < minText) say(t + ' is only ' + Math.floor(size * 10) / 10 + ' px: at least ' + minText + ' px');
    if (box[0] < 0 || box[2] > W || box[1] < -size * .2 || box[3] > H + size * .2) say(t + ' runs off the page (it covers ' + box.join(', ') + ' as left, top, right, bottom)');
    if (!turned) for (let e = p.parentElement ? p : null; e && e !== document.body && e.nodeType === 1; e = e.parentElement) {
      const o = getComputedStyle(e); if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
      const r = e.getBoundingClientRect(), slack = 2, v = size * .25;
      if (rects.some((q) => q.left < r.left - slack || q.right > r.right + slack || q.top + v < r.top || q.bottom - v > r.bottom)) { say(t + ' is cut off by the edge of its box'); break; }
    }
    if (!turned) for (const s of seen) if (s.p !== p && !s.p.contains(p) && !p.contains(s.p)) for (const a of rects) for (const b of s.rects) {
      const k = .24, x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom - a.height * k, b.bottom - b.height * k) - Math.max(a.top + a.height * k, b.top + b.height * k);
      if (x > 4 && y > 2) say(t + ' overlaps ' + s.t);
    }
    if (!turned) seen.push({ p, rects, t });
  }
  const logos = [...document.querySelectorAll('[data-logo]')].map((l) => { const r = l.getBoundingClientRect(), hidden = placed(l).turned || getComputedStyle(l).visibility !== 'visible'; return { box: [r.left, r.top, r.width, r.height], hidden, white: l.dataset.logo === 'white' }; });
  els.forEach(({ el }, i) => el.setAttribute('data-qerr-text', i));
  globalThis.qerr = { els, all, style: all.map((e) => e.getAttribute('style')) };
  return { problems: [...problems], texts, groups, logos };
})()`;

// Two frames, so that a change of style is on the picture.
const DRAWN = 'await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));';

// The page without its words and logo: what is behind them.
export const HIDE = String.raw`(async () => {
  const put = (e, o) => { for (const [k, v] of Object.entries(o)) e.style.setProperty(k, v, 'important'); };
  for (const { el, svg, cut } of qerr.els) if (cut) put(el, { visibility: 'hidden' }); else put(el, { transition: 'none', 'text-shadow': 'none', ...(svg ? { fill: 'transparent', stroke: 'transparent' } : { '-webkit-text-fill-color': 'transparent', '-webkit-text-stroke-color': 'transparent', 'text-decoration-color': 'transparent' }) });
  // a background that only the letters show is part of the letters
  for (const e of qerr.all) if (/text/.test(getComputedStyle(e).webkitBackgroundClip)) put(e, { 'background-image': 'none', 'background-color': 'transparent' });
  for (const l of document.querySelectorAll('[data-logo]')) put(l, { transition: 'none', visibility: 'hidden' });
  ${DRAWN}
})()`;

// Only the words, each element's in its own flat colour on white (MASK_COLOUR), with nothing over them: where the letters are.
export const MASK_COLOUR = 'const maskColour = (i) => [((i + 1) * 73) % 200, ((i + 1) * 151) % 200, ((i + 1) * 37) % 200];';
export const MASK = String.raw`(async () => {
  ${MASK_COLOUR}
  const put = (e, o) => { for (const [k, v] of Object.entries(o)) e.style.setProperty(k, v, 'important'); };
  qerr.all.forEach((e, i) => { if (qerr.style[i] === null) e.removeAttribute('style'); else e.setAttribute('style', qerr.style[i]); });
  put(document.documentElement, { background: '#fff' });
  for (const e of qerr.all) put(e, { transition: 'none', visibility: 'hidden', background: 'none', 'border-color': 'transparent', 'box-shadow': 'none', filter: 'none', 'backdrop-filter': 'none', 'mix-blend-mode': 'normal', opacity: '1', 'mask-image': 'none', 'clip-path': 'none', outline: 'none' });
  qerr.els.forEach(({ el, svg, cut }, i) => { if (cut) return; const c = 'rgb(' + maskColour(i).join(',') + ')'; put(el, { visibility: 'visible', 'text-shadow': 'none', 'text-decoration-color': 'transparent', ...(svg ? { fill: c, stroke: 'none', 'fill-opacity': '1' } : { '-webkit-text-fill-color': c, '-webkit-text-stroke-width': '0' }) }); });
  ${DRAWN}
})()`;

// Compares the three pictures (PNG, base64). For each text: the contrast (WCAG) of its own letters, as they are drawn, against the page behind
// them, at the worst five percent; and the share of sharp edges behind it. For the logo: its wordmark the same way. Returns
// { texts: [{ contrast, clutter }], logos: [contrast], touching: [[i, j]] }: `touching` are texts on different lines whose letters meet or nearly do.
export const measure = (o: { drawn: string; behind: string; mask: string; texts: { colour: string; size: number; boxes: number[][]; cut?: boolean }[]; logos: { box: number[] }[]; logo: { src: string; from: number }; W: number; H: number }) => String.raw`(async () => {
  const { drawn, behind, mask, texts, logos, logo, W, H } = ${JSON.stringify(o)};
  ${MASK_COLOUR}
  const load = async (src) => { const i = new Image(); i.src = src; await i.decode(); return i; };
  const pixels = async (b64) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(await load('data:image/png;base64,' + b64), 0, 0); return x.getImageData(0, 0, W, H).data; };
  const [A, B, M] = [await pixels(drawn), await pixels(behind), await pixels(mask)];
  const lin = Array.from({ length: 256 }, (_, v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  const lum = (d, k) => .2126 * lin[d[k]] + .7152 * lin[d[k + 1]] + .0722 * lin[d[k + 2]], ratio = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  const at = (v, q) => v.sort((a, b) => a - b)[Math.floor(v.length * q)], luma = (k) => .3 * B[k] + .59 * B[k + 1] + .11 * B[k + 2];
  const out = texts.map((t, i) => {
    const [r, g, b] = maskColour(i), own = [], near = []; let n = 0, edges = 0; const m = t.colour.match(/[\d.]+/g), L = m ? lum(m.map(Number), 0) : null;
    if (t.cut) { // the letters are what goes away with them; a quarter of that is their soft edge
      const [x0, y0, w, h] = t.boxes[0];
      for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const k = 4 * (y * W + x); if (Math.abs(A[k] - B[k]) + Math.abs(A[k + 1] - B[k + 1]) + Math.abs(A[k + 2] - B[k + 2]) > 12) own.push(ratio(lum(A, k), lum(B, k))); }
      return { contrast: own.length > w * h * .02 ? at(own, .25) : 1, clutter: 0 };
    }
    for (const [bx, by, bw, bh] of t.boxes) {
      const pad = Math.ceil(bh * .3), x0 = Math.max(0, bx), x1 = Math.min(W - 2, bx + bw), y0 = Math.max(0, by), y1 = Math.min(H - 2, by + bh);
      for (let y = Math.max(0, by - pad); y < Math.min(H, by + bh + pad); y++) for (let x = x0; x < Math.min(W, bx + bw); x++) { const k = 4 * (y * W + x);
        if (M[k] === r && M[k + 1] === g && M[k + 2] === b) own.push(ratio(lum(A, k), lum(B, k)));
        if (L !== null && y >= y0 && y < y1 && x < x1 && (x + y) % 3 === 0) near.push(ratio(L, lum(B, k)));
        if (y >= y0 && y < y1 && x < x1) { n++; if (Math.abs(luma(k) - luma(k + 8)) + Math.abs(luma(k) - luma(k + 8 * W)) > 48) edges++; } }
    }
    return { contrast: own.length >= 20 ? at(own, .05) : near.length ? at(near, .05) : null, clutter: n ? edges / n : 0 };
  });
  const index = new Map(texts.map((_, i) => [maskColour(i).join(), i])), met = new Map(), STEPS = [2, 5, 8];
  const who = (k) => (M[k] === 255 ? undefined : index.get(M[k] + ',' + M[k + 1] + ',' + M[k + 2]));
  for (let y = 0; y < H - 8; y++) for (let x = 0; x < W - 8; x++) { const i = who(4 * (y * W + x)); if (i === undefined) continue;
    for (const step of STEPS) for (const k of [4 * (y * W + x + step), 4 * ((y + step) * W + x)]) { const j = who(k);
      // the lines of one headline (one size) may be set as tight as they go without meeting
      if (j !== undefined && j !== i && (step === 2 || Math.abs(texts[i].size / texts[j].size - 1) > .1)) { const key = Math.min(i, j) + ',' + Math.max(i, j); met.set(key, (met.get(key) ?? 0) + 1); } } }
  const span = (t) => [Math.min(...t.boxes.map((b) => b[1])), Math.max(...t.boxes.map((b) => b[1] + b[3]))];
  const touching = [...met].filter(([, n]) => n >= 4).map(([key]) => key.split(',').map(Number)).filter(([i, j]) => { const [a, b] = [span(texts[i]), span(texts[j])]; return Math.min(a[1], b[1]) - Math.max(a[0], b[0]) < .4 * Math.min(a[1] - a[0], b[1] - b[0]); });
  const pic = logos.length ? await load(logo.src) : null;
  const marks = logos.map(({ box: [x, y, w, h] }) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.drawImage(pic, x, y, w, h); const a = g.getImageData(0, 0, W, H).data, v = [];
    for (let j = Math.max(0, Math.floor(y)); j < Math.min(H, y + h); j++) for (let i = Math.max(0, Math.floor(x + w * logo.from)); i < Math.min(W, x + w); i++) { const k = 4 * (j * W + i); if (a[k + 3] > 250) v.push(ratio(lum(A, k), lum(B, k))); }
    return v.length ? at(v, .1) : 1;
  });
  return { texts: out, logos: marks, touching };
})()`;
