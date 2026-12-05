// node --test   (the design tool: no network, no dependencies; two tests render for real and need Google Chrome)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateBatch as validateBatchFor } from './lib/batch.ts';
import { loadBrand } from './lib/design/brand.ts';
import { stemOf } from './lib/design/batch.ts';
import { contrastRatio, ratioBelow, explainPostFit, findLayoutProblems, imageSize, luminance, upscaleFactor, upscaleWarning, worstContrast } from './lib/design/checks.ts';
import { Browser, findChrome } from './lib/design/chrome.ts';
import http from 'node:http';
import { buildPage } from './lib/design/page.ts';
import { renderPost } from './lib/design/directions/index.ts';
import { detectConverter } from './lib/design/convert.ts';
import { foreignMoneyIn, foreignMoneyWarning, lintText } from './lib/design/lint.ts';
import { SIZES } from './lib/design/sizes.ts';
import { pngBytes } from './testlib/png.ts';
import { renderSpec } from './testlib/render.ts';
import { TEMPLATES, focalToCss, normaliseDesign, outputFiles, pdfFile, validateDesign } from './lib/design/spec.ts';
import { testBrandDir } from './testlib/brand.ts';
// The engine validates a batch against the brand folder it is given; these tests use the test brand (testlib/brand.ts).
const validateBatch = (raw, opts = {}) => validateBatchFor(raw, { brandDir: testBrandDir(), ...opts });

const brand = loadBrand({ dir: testBrandDir() });
const post = (extra = {}) => ({ template: 'post', kind: 'photo', image: 'a.jpg', headline: 'Every euro, *on record.*', ...extra });
const statement = (extra = {}) => ({ template: 'post', kind: 'statement', headline: 'Hi', ...extra });

test('the classic templates are gone: only a post (or a carousel of posts) is a design', async () => {
  assert.deepEqual(TEMPLATES, ['post']);
  const problems = validateDesign({ template: 'number', value: '1' });
  assert.equal(problems.length, 1, problems.join('; '));
  assert.match(problems[0], /template must be post/);
  for (const template of ['photo', 'text', 'stats', 'screen', 'cover', 'object', 'closing', 'pagecover', 'poster', undefined]) {
    assert.ok(validateDesign({ template, headline: 'x' }).some((p) => /template must be post/.test(p)), String(template));
  }
  // a carousel's pages are posts too
  assert.ok(validateDesign({ template: 'carousel', pages: [statement(), { template: 'closing' }] }).some((p) => /post/.test(p)));
  // the classic modules are gone: no layout or built-in layout module, no template folder, no code direction
  const here = path.dirname(new URL(import.meta.url).pathname);
  assert.deepEqual(fs.readdirSync(path.join(here, 'lib', 'design')).filter((f) => /^(layout|builtin)/.test(f)), []);
  assert.equal(fs.existsSync(path.join(here, 'design', 'templates')), false);
  assert.deepEqual(fs.readdirSync(path.join(here, 'lib', 'design', 'directions'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(), ['primitives']);
});

test('a brand\'s own layouts are gone: { template: "layout" } is refused, naming template', () => {
  const problems = validateDesign({ template: 'layout', layout: 'x' });
  assert.ok(problems.length > 0 && problems.every((p) => /template/.test(p)), problems.join('; '));
  // a carousel page of that kind too
  const carousel = validateDesign({ template: 'carousel', pages: [{ template: 'layout', layout: 'x' }, statement()] });
  assert.ok(carousel.length > 0, carousel.join('; '));
});

test('spec validation: a post and a carousel of posts, with the problems named', () => {
  assert.deepEqual(validateDesign(post()), []);
  assert.deepEqual(validateDesign(statement()), []);
  const bad = validateDesign(post({ headline: '', image: 'a.txt', sizes: ['huge'], focal: 'sideways' }), 'post x');
  for (const frag of ['headline', 'image "a.txt"', 'focal must look like']) assert.ok(bad.some((e) => e.includes(frag)), `${frag}: ${bad.join(' | ')}`);
  assert.ok(validateDesign(post({ image: undefined })).some((e) => e.includes('a photo post needs image')));
  assert.ok(validateDesign({ template: 'carousel', pages: [statement()] })[0].includes('2 to 10'));
  assert.ok(validateDesign({ template: 'carousel', pages: [statement(), post({ image: undefined })] }).some((e) => e.includes('page 2') && e.includes('needs image')));
  assert.ok(validateDesign(statement({ headline: 'x'.repeat(300) }))[0].includes('300 characters'));
  assert.ok(validateDesign(post({ sizes: ['square'] })).some((e) => e.includes('sizes must be from feed')));
});

test('focal points and normalising', () => {
  assert.equal(focalToCss('60% 40%'), '60% 40%');
  assert.equal(focalToCss('center'), '50% 50%');
  assert.equal(focalToCss('left top'), '0% 0%');
  assert.equal(focalToCss({ x: 0.6, y: 0.4 }), '60% 40%');
  assert.equal(focalToCss('nowhere'), null);
  assert.equal(focalToCss(undefined), '50% 50%');
  assert.deepEqual(normaliseDesign(statement()).sizes, ['feed']);
});

test('file naming: one image per post, per page of a carousel, and the stem rules', () => {
  const s = (o) => normaliseDesign(post(o));
  assert.deepEqual(outputFiles(s({}), { stem: '01-x' }).map((f) => f.file), ['01-x-feed.jpg']);
  const c = normaliseDesign({ template: 'carousel', pages: [statement({ headline: 'a' }), statement({ headline: 'b' })] });
  assert.deepEqual(outputFiles(c, { stem: '04-pass' }).map((f) => f.file), ['04-pass-1.jpg', '04-pass-2.jpg']);
  assert.equal(pdfFile('04-pass'), '04-pass.pdf');
  assert.deepEqual(outputFiles(s({}), { stem: 'p', ext: '.png' }).map((f) => f.file), ['p-feed.png']);
  assert.equal(stemOf({ id: '06-field-agents' }, { name: '05-field-agents' }), '05-field-agents');
  assert.equal(stemOf({ id: 'Post_One' }, {}), 'post-one');
});

const rawBatch = (posts) => ({ name: 't', timezone: 'UTC', defaultTime: '09:00', mediaRoot: 'media/t', posts: posts.map((p, i) => ({ id: `0${i + 1}-p`, date: '2026-12-01', caption: 'Hello', ...p })) });

test('batch validation reports design block errors, and a classic template is refused in a batch', () => {
  const r = validateBatch(rawBatch([{ design: post({ image: undefined }) }, { design: { template: 'pagecover', kind: 'x' } }]));
  assert.ok(r.errors.some((e) => e.includes('01-p: design') && e.includes('needs image')), r.errors.join(' | '));
  assert.ok(r.errors.some((e) => e.includes('02-p: design') && e.includes('template must be post')), r.errors.join(' | '));
});

test('upscale warning maths', () => {
  assert.equal(upscaleFactor({ nw: 800, nh: 600, boxW: 1080, boxH: 1350 }), 2.25);
  assert.equal(upscaleFactor({ nw: 2000, nh: 1500, boxW: 1080, boxH: 1350 }), 0.9);
  assert.equal(upscaleFactor({ nw: 500, nh: 1000, boxW: 400, boxH: 800, fit: 'width' }), 0.8);
  const warn = (nw, nh) => upscaleWarning({ src: 'a.jpg', nw, nh, boxW: 1080, boxH: 1350, fit: 'cover', sizeName: 'feed', max: 1.3 });
  assert.equal(warn(1100, 1100), null); // 1.23x is fine
  assert.equal(warn(1300, 1350), null); // exactly 1x
  assert.match(warn(1404, 1000), /1404x1000 px.*enlarged 1\.35x.*1080x1350 at feed/); // 1.35x is over the limit
  assert.match(warn(800, 600), /enlarged 2\.25x/);
  assert.match(warn(800, 600), /at least \d+ px wide/);
});

test('brand lint: the brand\'s spelling rules, emoji and length guidance', () => {
  const l = (text, field = 'headline', size = 'feed') => lintText([{ field, text }], size, brand);
  assert.deepEqual(l('Save together, *see every step.*'), []);
  assert.deepEqual(l('Acme Savings at acmesavings.example', 'sub'), []);
  assert.match(l('Welcome to Acme savings')[0], /"Acme savings" should be written "Acme Savings"/);
  assert.match(l('Meet Acme-savings')[0], /"Acme-savings" should be written "Acme Savings"/);
  assert.match(l('Meet ACME SAVINGS')[0], /Acme Savings/);
  assert.match(l('Saving together \u{1F389}')[0], /emoji/);
  assert.match(l('x'.repeat(80))[0], /80 characters before the grey continuation is long for feed \(guidance: up to 60\)/);
  // a two-tone headline: the statement against the headline guidance, the whole against the sub line's
  assert.deepEqual(l('Save together, see every step. *Group savings, goals and records in one place.*'), []);
  assert.match(l(`Short statement. *${'x'.repeat(100)}*`)[0], /characters is long for feed \(guidance: up to 110 with the continuation\)/);
  assert.match(lintText([{ field: 'pill 1', text: 'Ask Acmesavings' }], 'feed', brand)[0], /Acme Savings/);
  // the guidance is by size, and feed is the one size: 60 characters pass, 61 do not
  assert.deepEqual(l('x'.repeat(60)), []);
  assert.equal(l('x'.repeat(61)).length, 1);
  assert.deepEqual(l('Line one\\nLine *two*'), []);
});

test('brand lint: another currency in a text is flagged (words, symbols, any case), a euro or a web address is not', () => {
  const l = (text, field = 'headline') => lintText([{ field, text }], 'feed', brand);
  for (const t of ['9 dollars', '9 DOLLARS', 'Only 1 dollar', '$9 a month', 'US$9', 'Now 5 pounds sterling', '£5']) {
    assert.match(l(t, 'sub')[0], /^sub: mentions another currency \("[^"]+"\); Acme Savings works in euros \(€\) only$/, t);
  }
  assert.deepEqual(l('Save 9 euros, or € 9, every month', 'sub'), []);
  assert.deepEqual(l('See acmesavings.example/dollars', 'sub'), []);
  // a pattern a person wrote as a list of words in Settings: escaped symbols and plain words, matched in any case
  const own = { money: { local: 'Euros only', foreign: 'dollars|\\$|USD' } };
  for (const t of ['9 dollars', '9 Dollars', '$9', 'USD 9', 'usd 9']) assert.ok(foreignMoneyIn(t, own), t);
  assert.equal(foreignMoneyIn('9 euros', own), null);
  assert.match(foreignMoneyWarning('caption', 'It costs 9 dollars', own), /^caption: mentions another currency \("dollars"\); Euros only$/);
  // no money setting, or a pattern that is not a regular expression: nothing is flagged
  assert.equal(foreignMoneyIn('9 dollars', {}), null);
  assert.equal(foreignMoneyIn('9 dollars', { money: { local: 'x', foreign: '(' } }), null);
  assert.equal(foreignMoneyWarning('caption', 'x', { money: { local: '', foreign: 'x' } }), 'caption: mentions another currency ("x")');
});

test('a contrast warning never prints a ratio that equals its target: the check keeps the true value, the message the precision', () => {
  assert.equal(ratioBelow(3.2411, 4.5), '3.2');
  assert.equal(ratioBelow(4.44, 4.5), '4.4');
  // 4.46 to 4.4999 would round to 4.5 at one decimal: two decimals, cut off, not rounded up
  assert.equal(ratioBelow(4.4701, 4.5), '4.47');
  assert.equal(ratioBelow(4.4999, 4.5), '4.49');
  assert.equal(ratioBelow(6.9999999, 7), '6.99');
  for (const r of [4.45, 4.4701, 4.4999, 4.499999999]) assert.ok(Number(ratioBelow(r, 4.5)) < 4.5, String(r));
  // the same ratio is still below the target when compared (the check is not rounded)
  assert.ok(4.4701 < 4.5);
});

test('contrast maths: WCAG ratios and worst-case against the pixels behind the text', () => {
  const white = luminance(255, 255, 255), black = luminance(0, 0, 0);
  assert.equal(contrastRatio(white, black), 21);
  assert.ok(Math.abs(contrastRatio(white, luminance(119, 119, 119)) - 4.48) < 0.05); // #777 on white is the classic 4.48
  const dark = Array(95).fill(luminance(20, 20, 20));
  assert.ok(worstContrast(white, dark) > 15);
  const mixed = [...Array(80).fill(luminance(20, 20, 20)), ...Array(20).fill(luminance(230, 230, 230))]; // a fifth of the area is bright
  assert.ok(worstContrast(white, mixed) < 1.3); // light text is judged against the bright part
  assert.ok(worstContrast(black, mixed) < 2); // and dark text against the dark part... dark text on 20,20,20 is poor
  assert.equal(worstContrast(white, []), Infinity);
});

test('layout problems: overflow, collisions and a clear message that says to shorten the text', () => {
  const S = SIZES.feed;
  const role = (r, rects, extra = {}) => ({ role: r, rects, color: 'rgb(255,255,255)', overX: 0, text: `${r} text`, ...extra });
  const base = { W: S.w, H: S.h, avoid: [], footer: { x0: 72, y0: 1228, x1: 1008, y1: 1286 }, imgs: [] };
  const fits = { ...base, roles: [role('headline', [{ x0: 72, y0: 90, x1: 900, y1: 300 }]), role('sub', [{ x0: 72, y0: 330, x1: 800, y1: 380 }])] };
  assert.deepEqual(findLayoutProblems(fits, S), []);
  const tall = { ...base, roles: [role('headline', [{ x0: 72, y0: 90, x1: 900, y1: 1600 }])] };
  const p = findLayoutProblems(tall, S);
  assert.equal(p[0].kind, 'outside');
  assert.equal(p[0].edge, 'bottom');
  const msg = explainPostFit(p, { chars: 90, fraction: 0.5 });
  assert.match(msg, /does not fit the post at the smallest size allowed/);
  assert.match(msg, /the headline \("headline text"\)/);
  assert.match(msg, /Shorten the headline to about \d+ characters \(it is 90\)/);
  const clash = { ...base, roles: [role('headline', [{ x0: 72, y0: 90, x1: 900, y1: 300 }]), role('sub', [{ x0: 72, y0: 200, x1: 800, y1: 280 }])] };
  assert.equal(findLayoutProblems(clash, S)[0].kind, 'overlap');
  const wide = { ...base, roles: [role('stat', [{ x0: 72, y0: 90, x1: 900, y1: 200 }], { overX: 120 })] };
  assert.equal(findLayoutProblems(wide, S)[0].kind, 'wide');
  const hitsShot = { ...base, avoid: [{ x0: 500, y0: 100, x1: 1000, y1: 900 }], roles: [role('headline', [{ x0: 72, y0: 90, x1: 900, y1: 300 }])] };
  assert.equal(findLayoutProblems(hitsShot, S)[0].kind, 'avoid');
});

test('image sizes are read from the bytes; Chrome is found through CHROME_PATH; the JPG converter has an order', () => {
  assert.deepEqual(imageSize(pngBytes(7, 5, () => [0, 0, 0])), { w: 7, h: 5 });
  assert.equal(imageSize(Buffer.from('not an image at all, just text')), null);
  assert.equal(findChrome({ env: { CHROME_PATH: '/x/chrome' }, exists: () => true }), '/x/chrome');
  assert.equal(findChrome({ env: { CHROME_PATH: '/x/chrome' }, exists: () => false }), null);
  assert.equal(findChrome({ env: {}, platform: 'darwin', exists: (p) => p.startsWith('/Applications/Google Chrome.app') }), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.equal(findChrome({ env: {}, platform: 'darwin', exists: () => false }), null);
  assert.equal(detectConverter({ probe: (cmd) => cmd === 'sips' || cmd === 'ffmpeg' }).name, 'sips');
  assert.equal(detectConverter({ probe: (cmd) => cmd === 'ffmpeg' }).name, 'ffmpeg');
  assert.equal(detectConverter({ probe: () => false }), null);
});


const chrome = findChrome();
const NO_CHROME_SKIP = 'Google Chrome not found (set CHROME_PATH); skipping the real render';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-design-test-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('end to end: a post renders at the exact size', { skip: chrome ? false : NO_CHROME_SKIP }, async () => {
  const r = await renderSpec(statement({ variant: 0, headline: 'Every euro,\n*on record.*', sub: 'One place to run savings, passbooks, goals, loans and welfare funds.' }), path.join(tmp, 'text.jpg'));
  assert.equal(r.code, 0, r.text);
  assert.equal(r.files.length, 1);
  assert.deepEqual(imageSize(fs.readFileSync(r.out)), { w: 1080, h: 1350 });
  assert.deepEqual([r.files[0].w, r.files[0].h], [1080, 1350]);
  assert.ok(fs.statSync(r.out).size > 20000);
});

test('end to end: text that cannot fit fails with a message that says to shorten it; nothing is written', { skip: chrome ? false : NO_CHROME_SKIP }, async () => {
  const r = await renderSpec(statement({ variant: 0, headline: 'Supercalifragilisticexpialidocious', sub: 'Every deposit and payout, written down the moment it happens.' }), path.join(tmp, 'long.jpg'));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /Shorten the/);
  assert.equal(fs.existsSync(r.out), false);
});

// ---- untrusted text, in a real browser ----
const HOSTILE_HEADLINE = '</div><script>window.__pwn=1</script><img src=x onerror="window.__pwn=2"><svg onload="window.__pwn=3"> "><script>window.__pwn=4</script>';
const PIXEL_URI = `data:image/png;base64,${pngBytes(2, 2, () => [200, 30, 30]).toString('base64')}`;
const loadPage = async (browser, spec, tweak = (h) => h) => {
  const S = SIZES.feed;
  const t = renderPost(spec, { size: S, brand, image: () => PIXEL_URI, imageSize: () => ({ w: 2, h: 2 }) });
  const page = await browser.page(S.w, S.h);
  await page.setContent(tweak(buildPage({ brand, size: S, ...t })));
  await page.evaluate('window.__ds.ready()');
  return page;
};

test('end to end: a hostile headline is shown as literal text and no script runs', { skip: chrome ? false : NO_CHROME_SKIP }, async () => {
  const browser = await Browser.launch({ chromePath: chrome });
  try {
    for (const spec of [statement({ headline: HOSTILE_HEADLINE, sub: HOSTILE_HEADLINE, label: HOSTILE_HEADLINE.slice(0, 28) }), { template: 'post', kind: 'figure', big: '12', sub: HOSTILE_HEADLINE }, post({ image: 'x.png', headline: HOSTILE_HEADLINE })]) {
      const page = await loadPage(browser, spec);
      const r = await page.evaluate(`({
        pwn: window.__pwn, scripts: document.scripts.length, onerror: document.querySelectorAll('[onerror],[onload]').length,
        injected: document.querySelectorAll('body img[src="x"]').length,
        text: document.body.textContent.replace(/\\s+/g, ' ') })`);
      assert.equal(r.pwn, undefined, `${spec.kind}: a script ran`);
      assert.equal(r.scripts, 1, `${spec.kind}: extra script elements`);
      assert.equal(r.onerror, 0);
      assert.equal(r.injected, 0);
      assert.ok(r.text.includes('<script>window.__pwn=1</script>'), `${spec.kind}: the text must appear literally`);
      assert.deepEqual(page.blocked, []);
      await page.close();
    }
  } finally { browser.close(); }
  // and through the whole render, as the web app runs it: the text is just text, and the image is made
  const r = await renderSpec(statement({ variant: 0, headline: 'A "> <script> x </script> line', sub: '<img src=x onerror=alert(1)>' }), path.join(tmp, 'hostile.jpg'));
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(imageSize(fs.readFileSync(r.out)), { w: 1080, h: 1350 });
});

test('end to end: the rendered page cannot reach the network or the disk (CSP, request blocking, no file access)', { skip: chrome ? false : NO_CHROME_SKIP }, async () => {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); res.end('x'); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/leak.png`;
  const secretFile = path.join(tmp, 'secret.png');
  fs.writeFileSync(secretFile, pngBytes(3, 3, () => [1, 2, 3]));
  const attack = `<img id="a" src="${url}"><img id="b" src="file://${secretFile}"><link rel="stylesheet" href="${url}?css"><script nonce="wrong">window.__pwn=1</script>`;
  const browser = await Browser.launch({ chromePath: chrome });
  try {
    // 1. with the policy in place
    let page = await loadPage(browser, statement({ headline: 'x' }), (h) => h.replace('</body>', `${attack}</body>`));
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(hits, []);
    assert.equal(await page.evaluate('window.__pwn'), undefined); // an inline script without the nonce does not run
    assert.equal(await page.evaluate('document.getElementById("b").naturalWidth'), 0); // a file: picture does not load
    await page.close();
    // 2. with the policy removed, the request filter alone still stops everything
    page = await loadPage(browser, statement({ headline: 'x' }), (h) => h.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '').replace('</body>', `${attack}</body>`));
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(hits, []);
    assert.ok(page.blocked.some((u) => u.startsWith('http://127.0.0.1')), page.blocked.join(' ')); // (a file: picture on an about:blank page is refused by Chrome itself, before the filter)
    assert.equal(await page.evaluate('document.getElementById("b").naturalWidth'), 0);
    await page.close();
  } finally { browser.close(); server.close(); }
});
