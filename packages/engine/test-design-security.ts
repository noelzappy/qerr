// node --test   (untrusted text: hostile values must be rejected or end up inert in the generated page; no Chrome needed)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ENGINE_DIR, ROOT, brandFile } from './lib/core.ts';
import { loadBrand, normaliseBrand, validateBrand } from './lib/design/brand.ts';
import { readBrandAsset, readImage } from './lib/design/assets.ts';
import { DesignError } from './lib/design/errors.ts';
import { buildPage } from './lib/design/page.ts';
import { SIZES } from './lib/design/sizes.ts';
import { focalToCss, validateDesign } from './lib/design/spec.ts';
import { POST_KINDS } from './lib/design/tokens.ts';
import { esc, fmt, fmtE } from './lib/design/html.ts';
import { pngBytes } from './testlib/png.ts';
import { renderPost, renderPostWithLook, shippedLooks } from './lib/design/directions/index.ts';
import { testBrandDir } from './testlib/brand.ts';
import { shippedPack, validatePack } from './lib/design/pack.ts';
import crypto from 'node:crypto';

const brand = loadBrand({ dir: testBrandDir() });
const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';
const HOSTILE = [
  '"><script>window.__pwn=1</script>',
  '</style><script>window.__pwn=2</script>',
  '<img src=x onerror="window.__pwn=3">',
  "';alert(1);//",
  '</div><svg onload=window.__pwn=4>',
  'javascript:alert(5)',
  '`${window.__pwn=6}`',
  'url(http://evil.example/x.png)',
];

test('esc and fmt: markup is produced only after escaping, from a whitelist', () => {
  for (const h of HOSTILE) { const e = fmtE(h); assert.ok(!/<(script|img|svg|style|div)/i.test(e), e); }
  assert.equal(fmtE('a *b* **c**'), 'a <em data-role="accent">b</em> *<em data-role="accent">c</em>*');
  for (const h of HOSTILE) {
    const out = fmt(h);
    assert.ok(!/<(script|img|svg|style|div)/i.test(out), out);
    assert.ok(!out.includes('"><'), out);
  }
  assert.equal(fmt('a\\nb *gold*'), 'a<br>b <span class="gold">gold</span>');
  assert.equal(fmt('*<b>x</b>*'), '<span class="gold">&lt;b&gt;x&lt;/b&gt;</span>');
  assert.equal(esc(`"'\`<>&`), '&quot;&#39;&#96;&lt;&gt;&amp;');
});

test('other spec fields: focal, zoom, variant, sizes, kind, name and images are strict', () => {
  const p = (o) => validateDesign({ template: 'post', kind: 'photo', image: 'a.jpg', headline: 'x', ...o }, 'p');
  assert.deepEqual(p({}), []);
  for (const focal of ['50% 50%;background:url(http://evil/x)', 'center</style>', '50% 50% 50%', 'url(x)', { x: '1);', y: 0 }, { x: 5, y: 0 }, [101, 0], 'calc(1px) 2px']) {
    assert.ok(p({ focal }).some((e) => e.includes('focal must look like')), JSON.stringify(focal));
  }
  assert.equal(focalToCss('50% 50%;color:red'), null);
  assert.ok(p({ zoom: '2;x' }).length && p({ zoom: NaN }).length && p({ variant: '0"><script>' }).length);
  assert.ok(p({ sizes: ['feed"><script>'] }).length && p({ sizes: 'feed,<x>' }).length);
  assert.ok(p({ name: '../../etc/passwd' }).length && p({ name: 'a"b' }).length);
  assert.ok(p({ image: 'javascript:alert(1)' }).length && p({ image: 'x.svg' }).length && p({ image: '/etc/passwd' }).length && p({ image: 5 }).length);
  assert.ok(p({ kind: 'photo"><script>' }).length && p({ headline: ['x'] }).length && p({ textAt: 'top;x' }).length);
  // the classic templates are gone: their names, and anything else, are not a design
  for (const template of ['text', 'photo', 'screen', 'pagecover', 'post"><script>', '__proto__']) assert.ok(validateDesign({ template, headline: 'x' }, 'p').some((e) => e.includes('template must be post')), template);
});

test('pictures: only existing, allowed, genuine images are read, and they become data: URIs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-sec-'));
  try {
    const png = path.join(tmp, 'ok.png'); fs.writeFileSync(png, pngBytes(4, 4, () => [1, 2, 3]));
    assert.match(readImage(png, { root: ROOT }), /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    fs.writeFileSync(path.join(tmp, 'liar.png'), '<script>alert(1)</script>');
    fs.writeFileSync(path.join(tmp, 'page.html'), '<html>');
    fs.mkdirSync(path.join(tmp, 'dir.png'));
    fs.symlinkSync('/etc/hosts', path.join(tmp, 'link.png'));
    fs.writeFileSync(path.join(tmp, 'wrong.jpg'), pngBytes(2, 2, () => [0, 0, 0])); // a PNG named .jpg
    const cases: any[] = [
      [path.join(tmp, 'liar.png'), /does not contain PNG data/], [path.join(tmp, 'page.html'), /not an allowed image type/], [path.join(tmp, 'dir.png'), /not a file/],
      [path.join(tmp, 'link.png'), /does not contain PNG data/], [path.join(tmp, 'wrong.jpg'), /does not contain JPEG data/], [path.join(tmp, 'missing.png'), /not found/],
      ['/etc/passwd', /not an allowed image type/], ['../../../etc/passwd', /not an allowed image type/], ['javascript:alert(1)', /not an allowed image type/],
      ['javascript:alert(1)//x.png', /not found/], ['http://evil.example/x.png', /not found/], ['file:///etc/hosts', /not an allowed image type/], ['x.svg', /not an allowed image type/],
      ['a\0.png', /empty or not text/], ['', /empty or not text/], [{ toString: () => 'x.png' }, /empty or not text/],
    ];
    for (const [file, re] of cases) assert.throws(() => readImage(file, { root: ROOT }), re, String(file));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('brand file: font family, weight and asset paths are checked', () => {
  const good = JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
  assert.deepEqual(validateBrand(good), []);
  const mod = (f) => { const b = structuredClone(good); f(b); return validateBrand(b); };
  assert.ok(mod((b) => { b.font.family = 'x";}</style><script>'; }).some((e) => e.includes('font.family')));
  assert.ok(mod((b) => { b.font.headlineWeight = '600;x'; }).some((e) => e.includes('headlineWeight')));
  assert.ok(mod((b) => { b.accents.gold = 'red;background:url(x)'; }).some((e) => e.includes('accents.gold')));
  assert.ok(mod((b) => { b.name = 5; }).some((e) => e.includes('name')));
  assert.throws(() => readBrandAsset('../../../etc/hosts', { root: ROOT, type: 'font/woff2' }), /stay inside the repository/);
  assert.throws(() => readBrandAsset('design/brand.css', { root: ROOT, type: 'image/png' }), /not a image\/png file/);
});

// Attribute names of every real tag, read with a quote-aware pattern (a quoted value cannot hide or fake one).
function attributeNames(html) {
  const names = [];
  const body = html.replace(/<script[^>]*>[\s\S]*?<\/script>/g, '<script>').replace(/<style>[\s\S]*?<\/style>/g, '<style>');
  for (const m of body.matchAll(/<([a-zA-Z][\w-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/g)) {
    for (const a of m[2].matchAll(/\s+([^\s"'>\/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?/g)) names.push(a[1]);
  }
  return names;
}

assert.deepEqual(attributeNames('<p class="a b" onerror=x><img src="y" onload=\'z\'>'), ['class', 'onerror', 'src', 'onload']); // the helper itself sees real attributes

// Every attribute a page of a look writes itself (the interpreter's full grammar is in test-design-look-render.ts).
const SAFE_ATTRS = new Set(['lang', 'style', 'charset', 'http-equiv', 'content', 'nonce', 'class', 'src', 'alt', 'viewBox', 'aria-hidden', 'aria-label', 'role', 'id', 'href', 'width', 'height', 'd', 'fill', 'textLength', 'lengthAdjust']);
const safeAttr = (a) => SAFE_ATTRS.has(a) || /^data-[a-z0-9-]+$/.test(a);
const FIELDS = ['label', 'headline', 'sub', 'big', 'unit', 'quote', 'by', 'meta', 'tag'];
const hostilePost = (kind, h) => ({ template: 'post', kind, ...Object.fromEntries(FIELDS.map((f) => [f, h])), items: [h, h], image: 'design/assets/demo/object-jar.jpg' });
const copyOf = (id) => ({ ...structuredClone(shippedLooks()[id]), origin: `copy:shipped:${id}` });

// The same brand with every style choice that still changes a page: a photo treatment, the logo in a corner and the type weights.
const raw = JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
const styled = { ...brand, ...normaliseBrand({ ...raw, style: { type: { display: { weight: 700 }, label: { weight: 600 } }, photo: { treatment: 'duotone' }, logo: 'bottom-right' } }) };

for (const [which, b0] of [['the demo brand', brand], ['a fully styled brand', styled]]) test(`generated pages: hostile text in every field of every kind, in every shipped look, stays inert (${which})`, () => {
  const S = SIZES.feed;
  for (const id of Object.keys(shippedLooks())) {
    const b = { ...b0, looks: [copyOf(id)], style: { ...b0.style, direction: id } };
    for (const kind of POST_KINDS) {
      const run = (spec) => { const t = renderPost(spec, { size: S, brand: b, counter: { n: 2, total: 5 }, image: () => PIXEL, imageSize: () => ({ w: 1640, h: 1025 }) }); return buildPage({ brand: b, size: S, ...t }); };
      let base;
      try { base = run(hostilePost(kind, 'X')); } catch (e) { if (e instanceof DesignError) continue; throw e; }
      for (const h of HOSTILE) {
        let html;
        try { html = run(hostilePost(kind, h)); } catch (e) { if (e instanceof DesignError) continue; throw e; }
        const where = `${id} ${kind}: ${h}`;
        assert.equal((html.match(/<script/gi) ?? []).length, 1, where); // only the runtime script
        assert.equal((html.match(/<\/style>/g) ?? []).length, (base.match(/<\/style>/g) ?? []).length, where);
        assert.equal((html.match(/<img/g) ?? []).length, (base.match(/<img/g) ?? []).length, where);
        assert.deepEqual(attributeNames(html).filter((a) => /^on/i.test(a)), [], where); // no event-handler attribute on any tag
        assert.deepEqual([...new Set(attributeNames(html))].filter((a) => !safeAttr(a)), [], where); // and no attribute the look does not write itself
        // Why this looks for the hostile values' own markers and not for url( or ;background:: a look's own inline styles carry both
        // legitimately (data: URIs for its pictures, fills), so those would fail every page. The markers below are what the hostile
        // specs put in, so the check still fails the moment a spec value reaches a style, and passes every style a look writes itself.
        for (const st of html.match(/ style="[^"]*"/g) ?? []) assert.ok(!/evil\.example|__pwn|javascript:|expression\(/.test(st), `${where}: ${st}`); // spec values never reach a style
      }
    }
  }
});

test('generated pages: strict Content-Security-Policy first in the head, no remote or file sources anywhere', () => {
  const S = SIZES.feed;
  const t = renderPost({ template: 'post', kind: 'statement', headline: 'Hello' }, { size: S, brand, image: () => PIXEL, imageSize: () => null });
  const html = buildPage({ brand, size: S, ...t });
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<style'));
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /img-src data:;/);
  assert.match(csp, /font-src data:;/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
  assert.ok(!/script-src[^;]*unsafe/.test(csp) && !/(https?|file|ftp):/.test(csp));
  assert.ok(!/(https?|file):\/\//.test(html.replace(/<script[\s\S]*<\/script>/, '')), 'no remote or file URL in the markup'); // (the runtime script names the SVG namespace, which is not a request)
  assert.ok(!/<(link|iframe|object|embed|base|form)\b/i.test(html));
  const nonce = csp.match(/nonce-([^']+)/)[1];
  assert.ok(html.includes(`<script nonce="${nonce}">`));
  assert.notEqual(buildPage({ brand, size: S, ...t }).match(/nonce-([^']+)/)[1], nonce); // a fresh nonce per page
});

test('looks: hostile text in every field and the brand name never puts a script, a handler or a javascript: URL into a tag of a post drawn by a look', () => {
  // (the interpreter's own tests, with the grammar of every tag, attribute, class and style, are in test-design-look-render.ts)
  const look = (f) => JSON.parse(fs.readFileSync(path.join(ENGINE_DIR, 'testlib', 'looks', f), 'utf8'));
  const FIELDS = ['label', 'headline', 'sub', 'big', 'unit', 'quote', 'by', 'meta', 'tag'];
  let drawn = 0;
  for (const l of [look('retail.sample.json'), look('swiss.sample.json')]) {
    const per = {};
    for (const cp of l.compositions) {
      const variant = per[cp.kind] = (per[cp.kind] ?? -1) + 1;
      for (const h of HOSTILE) {
        const spec = { template: 'post', kind: cp.kind, variant, name: 'looks-security', ...Object.fromEntries(FIELDS.map((f) => [f, h])), items: [h, h], image: 'design/assets/demo/object-jar.jpg' };
        let r;
        try { r = renderPostWithLook(l, spec, { size: SIZES.feed, brand: { ...brand, name: h }, image: () => PIXEL, imageSize: () => ({ w: 100, h: 100 }) }, { shipped: true }); } catch (e) { assert.match(e.message, /can draw these words/); continue; }
        // the tags only (the words are text there, and may say anything): no script, no handler, no javascript: and no raw angle bracket left in the text
        const tags = [...r.body.matchAll(/<[^>]*>/g)].map((t) => t[0]);
        assert.ok(!tags.some((t) => /<\/?script|onerror|onload|javascript:/i.test(t)), `${l.id} ${cp.kind}/${variant}: ${h}`);
        assert.ok(!/[<>]/.test(r.body.replace(/<[^>]*>/g, '')), `${l.id} ${cp.kind}/${variant}: ${h}`);
        assert.deepEqual(tags.flatMap((t) => [...t.matchAll(/\s(on[a-z]+)=/gi)].map((m) => m[1])), [], `${l.id} ${cp.kind}/${variant}: ${h}`);
        drawn++;
      }
    }
  }
  assert.equal(drawn, 7 * HOSTILE.length, 'the 4 retail and 3 swiss compositions, each from every hostile text'); // (a composition that declines the words falls to the next of its kind, so all are drawn)
});

// A brand file is untrusted data: a look it carries (brand.looks) is checked by validateBrand like every other part, so a hostile or invalid look never
// reaches the renderer through a brand.
test('a brand carrying a hostile or invalid look is refused by validateBrand', async () => {
  const { shippedLooks } = await import('./lib/design/directions/index.ts');
  const raw = JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
  const own = { ...structuredClone(shippedLooks().retail), id: 'my-retail', origin: 'copy:shipped:retail' };
  assert.deepEqual(validateBrand({ ...raw, looks: [own], style: { ...raw.style, direction: 'my-retail' } }), [], 'a valid copy of a shipped look is accepted');
  const hostile: any[] = [
    ['a render key', (l) => { l.render = 'process.exit(1)'; }],
    ['__proto__', (l) => { Object.defineProperty(l, '__proto__', { value: { x: 1 }, enumerable: true }); }],
    ['a hex colour where a role goes', (l) => { l.compositions[0].elements[0].fill = '#ff0000'; }],
    ['a style payload in a number', (l) => { l.canvas.feed.margin.top = 'red;background:url(//evil.example/x)'; }],
    ['a script URL in a font family', (l) => { l.fonts.display.family = 'javascript:alert(1)'; }],
    ['the shipped origin', (l) => { l.origin = 'shipped'; }],
    ['a composition nested far too deep', (l) => { let n = l.compositions[0].elements[0]; for (let i = 0; i < 30; i++) { n.children = [{ type: 'box', flow: 'column' }]; n = n.children[0]; } }],
  ];
  for (const [what, edit] of hostile) {
    const l = structuredClone(own);
    edit(l);
    const errs = validateBrand({ ...raw, looks: [l], style: { ...raw.style, direction: 'my-retail' } });
    assert.ok(errs.length > 0, `${what}: refused`);
    assert.ok(errs.every((e) => e.startsWith('brand.json: ') && e.length <= 220), `${what}: ${errs[0]}`);
    assert.ok(!errs.join(' ').includes('evil.example') && !errs.join(' ').includes('onerror'), `${what}: the payload is not echoed`);
  }
  assert.ok(validateBrand({ ...raw, looks: Array.from({ length: 21 }, (_, i) => ({ ...own, id: `l${i}` })) }).length > 0, 'more than the most looks');
  assert.ok(validateBrand({ ...raw, style: { ...raw.style, direction: 'nope' } }).some((e) => /direction/.test(e)), 'a direction that names nothing');
});

// Pills, icons, info rows, buttons and round pictures (the full suite is test-design-look-parts.ts): hostile words and paths through each new field
// reach a post drawn by a look only as escaped text; an icon is only ever the engine's own path; a picture only the checked data: URI.
test('looks: hostile pill words, icon names, info rows, button words and picture paths never reach a tag', async () => {
  const { shippedLooks } = await import('./lib/design/directions/index.ts');
  const { ICONS } = await import('./lib/design/icons.ts');
  const look = { ...structuredClone(shippedLooks().swiss), id: 'sec-parts', origin: 'copy:shipped:swiss',
    compositions: [{ kind: 'event', name: 'Parts', describe: 'Security check.', ground: 'paper',
      fields: { headline: { required: true }, meta: { required: true }, cta: {}, info: {}, gallery: {} },
      elements: [
        { type: 'text', field: 'headline', style: 'display', size: 90, place: { px: { x: 64, y: 200, w: 952, h: 300 } }, pills: { fill: 'accent', ink: 'on-accent' }, icons: {} },
        { type: 'text', field: 'meta', style: 'label', place: { px: { x: 64, y: 140, w: 952, h: 40 } } },
        { type: 'info-rows', place: { px: { x: 64, y: 560, w: 952, h: 260 } }, valueStyle: 'label' },
        { type: 'photo-row', place: { px: { x: 64, y: 860, w: 952, h: 260 } }, captions: true },
        { type: 'button', place: { px: { x: 64, y: 1160, w: 952, h: 110 } }, size: 20, icon: 'arrow-right' },
      ] }] };
  const paths = new Set(Object.values(ICONS).map((i) => i.d));
  for (const h of HOSTILE) {
    const spec = { template: 'post', kind: 'event', name: 'sec', headline: `[[${h.slice(0, 20)}]] ${h} {{star}} {{${h}}}`, meta: h, cta: h,
      info: [{ key: 'When', value: h }, { key: h, value: h }], gallery: [{ image: h, caption: h }, { image: `${h}.jpg`, caption: h }] };
    assert.ok(validateDesign(spec, 'design').length > 0, `${h}: refused before drawing`);
    const r = renderPostWithLook(look, spec, { size: SIZES.feed, brand: { ...brand, name: h }, image: () => PIXEL, imageSize: () => ({ w: 600, h: 600 }) }, { shipped: false });
    const tags = [...r.body.matchAll(/<[^>]*>/g)].map((t) => t[0]);
    assert.ok(!tags.some((t) => /<\/?script|\son[a-z]+=|javascript:/i.test(t.replace(/ data-name="[^"]*"/g, ''))), h);
    assert.ok(!/[<>]/.test(r.body.replace(/<[^>]*>/g, '')), `${h}: no raw angle bracket in the text`);
    for (const m of r.body.matchAll(/ d="([^"]*)"/g)) assert.ok(paths.has(m[1]) || /^M [\d.]+ [\d.]+ a /.test(m[1]), `${h}: a path from the icon table only`);
    for (const m of r.body.matchAll(/ src="([^"]*)"/g)) assert.equal(m[1], PIXEL);
    for (const m of r.body.matchAll(/ data-name="([^"]*)"/g)) assert.ok(!/["<>]/.test(m[1]));
  }
});

test('post graphics: a graphic file is a path relative to the repository that stays inside it', async () => {
  const { graphicsProblems } = await import('./lib/design/post-spec.ts');
  const REF = '0f8fad5b-d9cb-469f-a165-70867728950e';
  for (const image of ['/etc/secret.png', '../secret.png', 'design/assets/../../../secret.webp', 'C:\\secret.png', 'a\\..\\..\\secret.png']) {
    const p = graphicsProblems([{ ref: REF, image }], 'design');
    assert.ok(p.some((m) => /inside the repository/.test(m)), `${image}: ${p.join(' | ')}`);
    assert.ok(!p.some((m) => m.includes(image)), `${image}: the path is not echoed`);
  }
  assert.deepEqual(graphicsProblems([{ ref: REF, image: 'design/assets/demo/mark.png' }, { ref: '7c9e6679-7425-40de-944b-e07fc1f90ae7', image: 'out/app-render/x/in/1-mark.webp' }], 'design'), []);
});

test('charts: hostile labels, kinds, units, numbers and a hostile currency never reach a tag; the marks are numbers and palette roles only', async () => {
  const { shippedLooks } = await import('./lib/design/directions/index.ts');
  const look = { ...structuredClone(shippedLooks().swiss), id: 'sec-chart', origin: 'copy:shipped:swiss',
    compositions: [{ kind: 'figure', name: 'Chart', describe: 'Security check.', ground: 'paper', fields: { big: { required: true }, chart: {} },
      elements: [
        { type: 'text', field: 'big', style: 'display', size: 200, place: { px: { x: 64, y: 100, w: 952, h: 260 } } },
        { type: 'chart', place: { px: { x: 64, y: 500, w: 952, h: 500 } }, kinds: ['bar', 'hbar', 'line', 'area', 'spark', 'donut', 'progress'], axis: 'grid', radius: 12 },
      ] }] };
  const draw = (chart, b = brand) => renderPostWithLook(look, { template: 'post', kind: 'figure', name: 'sec', big: '12', chart }, { size: SIZES.feed, brand: b, image: () => PIXEL, imageSize: () => ({ w: 600, h: 600 }) }, { shipped: false }).body;
  for (const h of [...HOSTILE, 'a\u202eb', 'x'.repeat(15)]) {
    for (const chart of [{ kind: h, series: [{ value: 1 }, { value: 2 }] }, { unit: h, series: [{ value: 1 }, { value: 2 }] }, { highlight: h, series: [{ value: 1 }, { value: 2 }] },
      { series: [{ label: h, value: 1 }, { value: 2 }] }, { series: [{ value: h }, { value: 2 }] }, { series: [{ value: 1, [h]: 1 }, { value: 2 }] }] as any[]) {
      const e = validateDesign({ template: 'post', kind: 'figure', big: '12', chart }, 'design');
      const body = draw(chart);
      // a label of plain words (no bracket, mark or control character, up to 14 characters) is words like any other: drawn, escaped
      if (!e.length) {
        assert.ok(chart.series[0].label === h, `${h}: only a plain label is taken`);
        assert.ok(body.includes(esc(h)) && !/<\/?script|\son[a-z]+=/i.test(body), h);
        continue;
      }
      assert.ok(e.some((m) => /chart/.test(m)), `${h}: refused before drawing`);
      for (const m of e) assert.ok(!m.includes(h.slice(0, 16)) || h.length < 4, `${h}: not echoed (${m})`);
      assert.ok(!/data-chart/.test(body), `${h}: a refused chart is not drawn`);
    }
  }
  // a hostile currency in the brand's number format is refused by validateBrand and drawn as no currency at all
  for (const cur of ['<b>', '"><script>', 'url(x)', '€;color:red']) {
    assert.ok(validateBrand({ ...loadBrand({ dir: testBrandDir() }), numbers: { currency: cur } }).some((m) => /numbers\.currency/.test(m)), cur);
    const body = draw({ unit: 'currency', series: [{ label: 'Jan', value: 1450 }, { label: 'Feb', value: 1600 }] }, { ...brand, numbers: { currency: cur } });
    assert.match(body, /data-chart/);
    assert.ok(!body.includes(cur) && !body.includes(esc(cur)), cur);
  }
  // every kind, at the edges of what a chart takes: the marks are commands and numbers, the styles palette roles and numbers
  for (const chart of [{ kind: 'bar', series: [{ value: 1e9 }, { value: -1e9 }] }, { kind: 'hbar', series: [{ value: 0.01 }, { value: 0 }] }, { kind: 'line', series: Array.from({ length: 12 }, (_, i) => ({ value: i * 7 - 30 })) },
    { kind: 'area', series: [{ value: 3 }, { value: 3 }] }, { kind: 'spark', series: [{ value: 1 }, { value: 9 }] }, { kind: 'donut', unit: 'percent', series: [{ value: 100 }] }, { kind: 'progress', total: 1, series: [{ value: 0 }] }]) {
    const body = draw(chart);
    assert.match(body, /data-chart/, chart.kind);
    for (const m of body.matchAll(/<path d="([^"]*)" style="([^"]*)"/g)) {
      assert.match(m[1], /^[MLHVAZa0-9 .-]+$/, `${chart.kind}: ${m[1]}`);
      assert.match(m[2], /^fill:(?:none|var\(--c-[a-z-]+\))(?:;stroke:var\(--c-[a-z-]+\);stroke-width:[0-9.]+px;stroke-linecap:(?:round|butt);stroke-linejoin:round)?(?:;opacity:0\.\d+)?$/, `${chart.kind}: ${m[2]}`);
    }
    assert.ok(!/NaN|Infinity|undefined/.test(body), chart.kind);
  }
});

// A post's own design (design.composition) is untrusted data written by the AI or a person: it is held to the brand's look by the same validator
// as the look's compositions, refused without a look, and drawn only after it passes; the art layer it may carry is numbers and palette roles only.
test('a post\'s own design: hostile values are refused before drawing and never echoed; a valid one with art draws only numbers and palette roles', () => {
  const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'brands', 'kettleworks', 'brand.json'), 'utf8'));
  const look = pack.looks[0];
  const base = () => { const c = JSON.parse(JSON.stringify(look.compositions.find((x) => x.kind === 'statement'))); c.elements.unshift({ type: 'art', place: { inset: 'page' }, z: 0, shapes: [{ shape: 'circle', cx: 100, cy: 100, r: 200, colour: 'soft' }, { shape: 'path', d: [['M', 0, 0], ['Q', 100, 900, 900, 900]], stroke: 4 }] }); return c; };
  const post = (composition, extra = {}) => ({ template: 'post', kind: 'statement', headline: 'Words', composition, ...extra });
  const ctx = { size: SIZES.feed, brand: { ...brand, looks: [look], style: { ...brand.style, direction: look.id } }, image: () => PIXEL, imageSize: () => ({ w: 1, h: 1 }) };
  for (const h of HOSTILE) {
    const edits = [
      (c) => { c.name = h; }, (c) => { c.elements[0].shapes[0].colour = h; }, (c) => { c.elements[0].shapes[1].d = [['M', 0, 0], [h, 1, 1]]; }, (c) => { c.elements[0].shapes[1].d = h; },
      (c) => { c.elements[1].fill = h; }, (c) => { c.ground = h; }, (c) => { c.elements[0][h] = 1; }, (c) => { c.elements[0].shapes[0].cx = h; }, (c) => { c.elements[0].shapes[0].blend = h; },
    ];
    for (const edit of edits) {
      const c = base(); edit(c);
      const e = validateDesign(post(c), 'design', { look });
      // a name of plain words is a name (it never reaches the page); everything else is refused
      if (!e.length) { assert.equal(c.name, h); continue; }
      for (const m of e) assert.ok(!/<script|javascript:|onerror|url\(/i.test(m), `${h}: echoed (${m})`);
      assert.throws(() => renderPostWithLook(look, post(c), ctx), /own design cannot be drawn/);
    }
  }
  // the words of the post, hostile, through a valid own design with art: only escaped text, numbers and palette roles reach the tags
  for (const h of HOSTILE) {
    const r = renderPostWithLook(look, post(base(), { headline: h.slice(0, 60), sub: h.slice(0, 100), label: h.slice(0, 28) }), { ...ctx, brand: { ...ctx.brand, name: h } });
    const tags = [...r.body.matchAll(/<[^>]*>/g)].map((t) => t[0]);
    assert.ok(!tags.some((t) => /<\/?script|onerror|onload|javascript:|url\(x/i.test(t)), h);
    assert.ok(!/[<>]/.test(r.body.replace(/<[^>]*>/g, '')), h);
    for (const m of r.body.matchAll(/<path d="([^"]*)" style="([^"]*)"/g)) assert.match(m[1], /^[MLQCZAa0-9 .-]+$/);
  }
  // without a look there is nothing to draw it with
  assert.ok(validateDesign(post(base()), 'design').some((m) => /drawn with the brand's look/.test(m)));
});

test('a template pack: hostile look names and an SVG posing as a picture are refused, with paths, and never echoed', () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="window.__pwn=7"><script>window.__pwn=8</script></svg>');
  const file = { sha256: crypto.createHash('sha256').update(svg).digest('hex'), kind: 'picture', name: 'leaf.png', mediaType: 'image/png', licence: 'own-drawn', source: 'Drawn by hand', credit: '', data: svg.toString('base64') };
  for (const h of HOSTILE) {
    const doc = shippedPack() as any; // any: hostile values written into the document
    doc.name = h;
    doc.looks[0].name = h.slice(0, 40);
    doc.looks[0].compositions[0].describe = h;
    doc.files = [file];
    const problems = validatePack(doc, { withData: true });
    assert.ok(problems.some((m) => m.startsWith('files[0].data') && /not a PNG or WebP/.test(m)), h);
    // markup and CSS are refused in every name; other words are plain text that never reaches a tag
    if (/[<>]|url\(/.test(h)) for (const path of ['name', 'looks[0].name', 'looks[0].compositions[0].describe']) assert.ok(problems.some((m) => m.startsWith(`${path}:`)), `${h}: ${path}`);
    for (const m of problems) assert.ok(!/<script|<svg|<img|onerror|onload|javascript:|url\(http/i.test(m), `${h}: echoed (${m})`);
  }
});
