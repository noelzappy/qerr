// Pages the AI writes (docs/design.md, "AI pages"): one post's whole image as an HTML fragment. This file puts the fragment in a page that can
// load nothing, draws it in a Chrome of its own, and measures the finished picture. A page that fails a measurement is never a post's image.
//
//   aiPageKit(brand, words) -> { fontCss, families, logo }   what a page may use, from a loaded brand (brand.ts)
//   pageSource(input, channel) -> the page as Chrome gets it
//   drawAiPage(input) -> { ok, jpeg, problems }
//
// The app draws these pages only through its renderer (a process with no network, keys or files; docs/design.md says why).
import crypto from 'node:crypto';
import { Browser } from './chrome.ts';
import { glyphProblems, explainGlyphProblems, pageFaces, stackOf } from './glyphs.ts';
import { emojiFacesFor, fontFacesFor, fontLibrary, symbolFacesFor } from './font-library.ts';
import { LARGE_DISPLAY_PX, ratioBelow } from './checks.ts';
import { esc } from './html.ts';
import { GUARD, HIDE, MASK, collect, measure } from './ai-page-script.ts';

export interface AiPageLogo { src: string; width: number; height: number; wordmarkFrom: number }
export interface AiPageInput {
  html: string;
  fontCss: string;
  logo: AiPageLogo;
  // the post's pictures by name (picture, cutout), as data: URIs
  pictures: Record<string, string>;
  // the source of Three.js, embedded only in a page that names THREE
  three?: string;
  // must: texts that have to be there, whole; may: texts that are allowed (the website, the brand's name). Every other word is refused.
  // steps: those of `must` that have an order of their own (a post's items).
  words: { must: string[]; may: string[]; steps?: string[] };
  // contrast: `large` for text of 64 px or more, `body` for the rest; never below 3
  targets: { large: number; body: number };
  maxUpscale?: number;
  timeoutMs?: number;
}
export interface AiPageResult { ok: boolean; jpeg: Buffer | null; problems: string[] }

export const PAGE_W = 1080, PAGE_H = 1350;
export const MAX_PAGE_CHARS = 200_000;
export const PAGE_TIMEOUT_MS = 20_000;
export const MIN_PAGE_TEXT = 26;
// How much of the area behind a text may be sharp edges (the second trial: readable text had up to 2.6%, unreadable headlines 6% and more).
export const MAX_CLUTTER = 0.05;
const LOGO_CONTRAST = 3, LOGO_MIN = 180, LOGO_CLEAR = 20;

interface Face { src: string; weight: string; style: string; range: string; stretch?: string }
const said = (name: string, rule: string) => new RegExp(`${name}:([^;}]+)`).exec(rule)?.[1];
const faceCss = (family: string, f: Face) => `@font-face{font-family:"${family}";src:url("${f.src}") format("woff2");font-weight:${f.weight};font-style:${f.style};${f.stretch ? `font-stretch:${f.stretch};` : ''}unicode-range:${f.range}}`;
// The faces in @font-face rules the engine wrote (font-library.ts).
const facesIn = (css: string): Face[] => [...css.matchAll(/@font-face\{([^}]*)\}/g)].map(([, b]) => ({
  src: /src:url\("([^"]*)"\)/.exec(b)![1], weight: said('font-weight', b)!, style: said('font-style', b)!, range: said('unicode-range', b)!, stretch: said('font-stretch', b),
}));

// The @font-face rules of one family for a page the AI writes, which may ask for any weight or style. A browser looks for a character only
// among the faces that fit the weight and style asked for, and then in a system font. So the family's lightest and heaviest files answer for
// every weight beyond them, and the signs its files lack (`extra`) are declared at each of its own weights and styles, first, so that its own
// files win where they have the sign.
function familyCss(family: string, own: Face[], extra: Face[]): string {
  const bounds = (f: Face) => { const [lo, hi = lo] = f.weight.split(' ').map(Number); return [lo, hi]; };
  const wide = own.map((f) => {
    const same = own.filter((x) => x.style === f.style).map(bounds), [lo, hi] = bounds(f);
    return { ...f, weight: `${lo === Math.min(...same.map((b) => b[0])) ? 1 : lo} ${hi === Math.max(...same.map((b) => b[1])) ? 1000 : hi}` };
  });
  const slots = [...new Map(wide.map((f) => [`${f.style}|${f.weight}|${f.stretch}`, f])).values()];
  const signs = slots.flatMap((slot) => extra.filter((x) => x.style === slot.style || !extra.some((y) => y.range === x.range && y.style === slot.style)).map((x) => ({ ...slot, src: x.src, range: x.range })));
  return [...signs, ...wide].map((f) => faceCss(family, f)).join('');
}

// What a page may set type in: the brand's own families and the library's, under their plain names, and the brand's logo. `words`: every word
// the page may show (they decide which signs, emoji and extra letters are embedded).
export function aiPageKit(brand: any, words: string): { fontCss: string; families: { family: string; weights: string; italic: boolean }[]; logo: AiPageLogo } {
  const extra = facesIn(symbolFacesFor(words).css + emojiFacesFor(words).css), faces = new Map<string, Face[]>();
  for (const f of brand.fontFaces) faces.set(f.family, [...(faces.get(f.family) ?? []), { src: f.src, weight: f.weight, style: 'normal', range: f.range }]);
  for (const f of fontLibrary()) {
    if (faces.has(f.family)) continue;
    const needs = [...new Set<string>(f.files.map((x: any) => `${x.style}|${x.weight.split(' ')[0]}`))].map((s) => ({ family: f.family, style: s.split('|')[0], weights: [Number(s.split('|')[1])] }));
    faces.set(f.family, facesIn(fontFacesFor(needs, words).css));
  }
  const families = [...faces].map(([family, own]) => { const w = own.flatMap((f) => f.weight.split(' ').map(Number)); return { family, weights: [...new Set([Math.min(...w), Math.max(...w)])].join('-'), italic: own.some((f) => f.style === 'italic') }; });
  const [width, height] = brand.logos.fullSize;
  return { fontCss: [...faces].map(([family, own]) => familyCss(family, own, extra)).join(''), families, logo: { src: brand.logoFullSrc, width, height, wordmarkFrom: brand.logos.wordmarkFrom } };
}

const CSP = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
// A string inside an inline script: no character of it can end the script.
const jsString = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

// The logo as the page shows it: the file itself, or on a dark ground its mark with the wordmark in white.
function logoHtml(logo: AiPageLogo, ground: string): string {
  const { width: w, height: h } = logo, from = Math.min(Math.max(0, logo.wordmarkFrom), w - 1), img = `<image href="${logo.src}" width="${w}" height="${h}"/>`;
  const part = (x: number, to: number, style = '') => (to > x ? `<svg x="${x}" width="${to - x}" height="${h}" viewBox="${x} 0 ${to - x} ${h}"${style}>${img}</svg>` : '');
  const inner = ground === 'white' ? part(0, from) + `<g style="filter:brightness(0) invert(1)">${part(from, w)}</g>` : img;
  return `<svg data-logo="${ground}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" style="display:block;width:100%;height:auto">${inner}</svg>`;
}

const PLACEHOLDER = /\{\{\s*(logo:ink|logo:white|[a-z][a-z0-9]*)\s*\}\}/g;

/** The page as Chrome gets it: the policy first, then the fonts, the guard and helpers, and the fragment with its placeholders filled in. */
export function pageSource(input: AiPageInput, channel = 'qerr'): string {
  const body = input.html
    .replace(/<!doctype[^>]*>|<\/?(?:html|head|body)\b[^>]*>|<(?:meta|base|link)\b[^>]*>|<title\b[^>]*>[\s\S]*?<\/title>/gi, '')
    .replace(PLACEHOLDER, (all, name) => (name.startsWith('logo:') ? logoHtml(input.logo, name.slice(5)) : Object.hasOwn(input.pictures, name) ? input.pictures[name] : all));
  const three = input.three && /\bTHREE\b/.test(input.html) ? `<script>${input.three.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')}</script>` : '';
  const globals = Object.entries(input.pictures).map(([k, v]) => `window.${k.toUpperCase()}=${jsString(v)};`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${esc(CSP)}">
<style>${input.fontCss}</style><style>*{box-sizing:border-box}html,body{margin:0;width:${PAGE_W}px;height:${PAGE_H}px;overflow:hidden}ol,ul{list-style:none;margin:0;padding:0}</style>
<script data-channel="${esc(channel)}">${GUARD}</script><script>${globals}</script>${three}</head>
<body>${body}</body></html>`;
}

// Words compared letter by letter: case, spaces and marks aside, but never a sign, a point or a comma that changes a figure.
const letters = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[−–]/g, '-').replace(/\s+/g, '').replace(/(?<!\p{N})-(?=[\p{Sc}\p{N}])/gu, '~').replace(/(?<=\p{N})[.,](?=\p{N})/gu, (c) => (c === '.' ? '·' : '‚')).replace(/[^\p{L}\p{N}\p{Sc}%+~·‚]/gu, '');

/** What is wrong with the words of a page: `shown` is every visible text in order. */
export function wordProblems(shown: string, words: AiPageInput['words']): string[] {
  const out: string[] = [];
  let left = letters(shown);
  const at = new Map<string, number>(); // where each text was found; what is taken leaves as many blanks, so that places stay comparable
  const take = (v: string) => { const k = letters(v), i = k ? left.indexOf(k) : -1; if (i < 0) return !k; at.set(v, i); left = left.slice(0, i) + ' '.repeat(k.length) + left.slice(i + k.length); return true; };
  const byLength = (list: string[]) => [...list].sort((a, b) => letters(b).length - letters(a).length);
  for (const v of byLength(words.must)) if (!take(v)) out.push(`these words must be on the page once, whole and in this order: "${v.replace(/\s+/g, ' ').slice(0, 160)}"`);
  const steps = words.steps ?? [];
  if (!out.length && steps.some((v, i) => i && (at.get(v) ?? 0) < (at.get(steps[i - 1]) ?? 0))) out.push(`the steps are in another order than the post's. Its order is: ${steps.map((v, i) => `${i + 1}. "${v.slice(0, 60)}"`).join(' ')}`);
  for (const v of byLength(words.may)) take(v);
  const extra = left.replace(/\s+/g, ' ').trim();
  if (extra && !out.length) out.push(`words that are not in the post were added: "${extra.slice(0, 80)}"`);
  return out;
}

// Problems that can be read from the fragment itself, before a browser sees it.
function sourceProblems(input: AiPageInput): string[] {
  const { html, pictures } = input, out: string[] = [];
  if (typeof html !== 'string' || !html.trim()) return ['the page is empty'];
  if (html.length > MAX_PAGE_CHARS) return [`the page is ${html.length} characters long: at most ${MAX_PAGE_CHARS}`];
  if (/shadowrootmode/i.test(html)) out.push('a shadow root is not allowed: put the words in the page itself');
  for (const m of html.matchAll(PLACEHOLDER)) if (!m[1].startsWith('logo:') && !Object.hasOwn(pictures, m[1])) out.push(`there is no ${m[0]}: ${Object.keys(pictures).length ? `the post has ${Object.keys(pictures).map((k) => `{{${k}}}`).join(' and ')}` : 'the post has no picture'}`);
  const names = Object.keys(pictures);
  if (names.length && !names.some((k) => new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}|\\b${k.toUpperCase()}\\b`).test(html))) out.push(`the post's picture is not used: put {{${names[0]}}} in the page`);
  return out;
}

/** Draws one page in a Chrome of its own and measures it. `problems` is empty when the page passes; `jpeg` is there whenever it could be drawn. */
export async function drawAiPage(input: AiPageInput): Promise<AiPageResult> {
  const early = sourceProblems(input);
  if (early.length) return { ok: false, jpeg: null, problems: early };
  const limit = input.timeoutMs ?? PAGE_TIMEOUT_MS;
  const browser = await Browser.launch({});
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), limit); });
  const state: { jpeg: Buffer | null; reports: string[] } = { jpeg: null, reports: [] };
  const work = drawIn(browser, input, state);
  work.catch(() => {}); // it fails when the browser is stopped below; the race has its answer by then
  try {
    const r = await Promise.race([work, late]);
    if (r === 'late') return { ok: false, jpeg: null, problems: [...new Set([...state.reports, `the page did not finish drawing within ${limit / 1000} seconds: make it simpler`])] };
    return { ok: !r.length && !!state.jpeg, jpeg: state.jpeg, problems: r };
  } catch (e) {
    // the page took its own process down (out of memory, a crash of the graphics code)
    return { ok: false, jpeg: null, problems: [...new Set([...state.reports, `the page could not be drawn: ${String((e as Error).message).split('\n')[0].slice(0, 200)}`])] };
  } finally {
    clearTimeout(timer);
    browser.close();
  }
}

async function drawIn(browser: any, input: AiPageInput, state: { jpeg: Buffer | null; reports: string[] }): Promise<string[]> {
  const channel = `q${crypto.randomBytes(8).toString('hex')}`, source = pageSource(input, channel);
  const page = await browser.page(PAGE_W, PAGE_H);
  const crashed = new Promise<never>((_, no) => page.on('Inspector.targetCrashed', () => no(new Error('it ran out of memory or crashed'))));
  crashed.catch(() => {});
  page.on('Runtime.bindingCalled', (m: any) => { if (m.name === channel && state.reports.length < 12 && !state.reports.includes(m.payload)) state.reports.push(String(m.payload).slice(0, 300)); });
  await page.send('Runtime.enable');
  await page.send('Inspector.enable');
  await page.send('Runtime.addBinding', { name: channel });
  const steps = async () => {
    await page.setContent(source);
    await page.evaluate('window.__settled()');
    const inPage = await page.isolated();
    const pictures = Object.values(input.pictures).map((p) => ({ length: p.length, tail: p.slice(-64) }));
    const seen = await inPage(collect({ W: PAGE_W, H: PAGE_H, minText: MIN_PAGE_TEXT, maxUpscale: input.maxUpscale ?? 1.3, pictures }));
    const fallbacks = await systemFonts(page);
    const drawn = (await page.screenshotPng()).toString('base64');
    state.jpeg = await page.screenshotJpeg(92);
    await inPage(HIDE);
    const behind = (await page.screenshotPng()).toString('base64');
    await inPage(MASK);
    const mask = (await page.screenshotPng()).toString('base64');
    const probe = await browser.page(200, 200);
    await probe.setContent('<!doctype html><body></body>');
    const found = await probe.evaluate(measure({ drawn, behind, mask, texts: seen.texts, logos: seen.logos, logo: { src: input.logo.src, from: input.logo.wordmarkFrom / input.logo.width }, W: PAGE_W, H: PAGE_H }));
    return judge(input, seen, found, source, fallbacks);
  };
  const problems = await Promise.race([steps(), crashed]);
  return [...new Set([...state.reports, ...problems])].slice(0, 16);
}

// The fonts Chrome really used for each text: the ones that were not embedded (a weight, a style or a sign no face of the page answers for).
async function systemFonts(page: any): Promise<string[]> {
  await page.send('DOM.enable');
  await page.send('CSS.enable');
  const { root } = await page.send('DOM.getDocument', { depth: 0 });
  const { nodeIds } = await page.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-qerr-text]' });
  const names = new Set<string>();
  for (const nodeId of nodeIds.slice(0, 200)) for (const f of (await page.send('CSS.getPlatformFontsForNode', { nodeId })).fonts) if (!f.isCustomFont && f.glyphCount) names.add(f.familyName);
  return [...names];
}

function judge(input: AiPageInput, seen: any, found: any, source: string, fallbacks: string[]): string[] {
  const out: string[] = [...wordProblems(seen.groups.map((g: any) => g.data).join(''), input.words), ...seen.problems];
  seen.texts.forEach((t: any, i: number) => {
    const { contrast, clutter } = found.texts[i], need = Math.max(3, t.size >= LARGE_DISPLAY_PX ? input.targets.large : input.targets.body);
    if (contrast !== null && contrast < need) out.push(`${t.t} is hard to read on what is behind it (contrast ${ratioBelow(contrast, need)}, needs ${need}): change its colour, or what is behind it, or make sure nothing covers it`);
    if (clutter > MAX_CLUTTER) out.push(`${t.t} is over a busy part of the picture (${Math.round(clutter * 100)}% sharp edges, at most ${MAX_CLUTTER * 100}%): move it to a calm area, or make the area behind it plain`);
  });
  for (const [i, j] of found.touching) out.push(`${seen.texts[i].t} touches ${seen.texts[j].t}: leave room between them (mind commas and letters that hang below the line)`);
  // the fonts: a family that is not embedded would be drawn in whatever the server has
  const known = new Set(pageFaces(source).map((f) => f.family)), odd = new Set<string>();
  const good = seen.groups.filter((g: any) => { const first = stackOf(g.stack)[0]; if (known.has(first)) return true; odd.add(first); return false; });
  for (const f of odd) out.push(`the font "${f.slice(0, 40)}" is not loaded: use only the fonts named in the brief`);
  const missing = glyphProblems(good, source);
  if (missing.length) out.push(explainGlyphProblems(missing));
  else if (fallbacks.length && !odd.size) out.push(`some letters are drawn in a system font (${fallbacks.slice(0, 3).join(', ')}) and not in the page's fonts: use only the fonts, weights and styles named in the brief`);
  // the logo
  if (!seen.logos.length) out.push('the logo is missing: write {{logo:ink}} or {{logo:white}} once');
  if (seen.logos.length > 1) out.push('the logo is on the page more than once');
  seen.logos.forEach((l: any, i: number) => {
    const [x, y, w, h] = l.box, ratio = input.logo.width / input.logo.height;
    if (l.hidden || !w || !h) { out.push('the logo is hidden or turned: show it upright'); return; }
    if (Math.abs(w / h / ratio - 1) > 0.03) out.push('the logo is stretched: give its box a width and leave the height to it');
    if (w < LOGO_MIN) out.push(`the logo is only ${Math.round(w)} px wide: at least ${LOGO_MIN} px`);
    if (x < LOGO_CLEAR || y < LOGO_CLEAR || x + w > PAGE_W - LOGO_CLEAR || y + h > PAGE_H - LOGO_CLEAR) out.push('the logo is off the page or too near its edge');
    if (found.logos[i] < LOGO_CONTRAST) out.push(`the logo is hard to see on what is behind it (contrast ${ratioBelow(found.logos[i], LOGO_CONTRAST)}, needs ${LOGO_CONTRAST}): use ${l.white ? '{{logo:ink}} or a darker ground' : '{{logo:white}} or a lighter ground'}, with nothing over it`);
  });
  return out;
}
