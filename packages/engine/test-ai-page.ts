// AI pages (lib/design/ai-page.ts): a page the AI wrote is drawn in its own Chrome and measured. Each case here is one way a page goes wrong,
// and the sentence that says so. Every picture is drawn by code.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { aiPageKit, drawAiPage, pageSource, wordProblems, MAX_PAGE_CHARS } from './lib/design/ai-page.ts';
import type { AiPageInput } from './lib/design/ai-page.ts';
import { loadBrand } from './lib/design/brand.ts';
import { findChrome } from './lib/design/chrome.ts';
import { pngBytes } from './testlib/png.ts';

const uri = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
// a calm green picture, and one of hard black and white stripes
const CALM = uri(pngBytes(900, 1100, (x, y) => [30, 70 + Math.floor(y / 40), 60]));
const STRIPES = uri(pngBytes(1080, 1350, (x) => (x % 12 < 6 ? [0, 0, 0] : [120, 120, 120])));
const SMALL = uri(pngBytes(200, 250, () => [30, 90, 60]));

const HEAD = 'Every member sees the same record', SUB = 'Contributions show up the moment they are made.';
const kit = aiPageKit(loadBrand({ dir: 'brands/demo' }), `${HEAD} ${SUB} ₵ → 😀`);
const page = ({ ground = '#14213D', ink = '#fff', logo = 'white', head = HEAD, sub = SUB, extra = '', style = '', headStyle = '', subStyle = '', logoStyle = 'width:260px' } = {}) => `<style>#page{position:relative;width:1080px;height:1350px;overflow:hidden;background:${ground};color:${ink};font-family:Archivo}
#h{position:absolute;left:64px;top:120px;width:900px;font-size:130px;line-height:1;font-weight:700}#s{position:absolute;left:64px;top:900px;width:760px;font-size:40px;line-height:1.3}#l{position:absolute;left:64px;bottom:64px;${logoStyle}}#w{position:absolute;right:64px;bottom:70px;font-size:30px}${style}</style>
<div id="page">${extra}<div id="h" style="${headStyle}">${head}</div><div id="s" style="${subStyle}">${sub}</div><div id="l">{{logo:${logo}}}</div><div id="w">acmesavings.example</div></div>`;
const input = (html: string, over: Partial<AiPageInput> = {}): AiPageInput => ({ html, fontCss: kit.fontCss, logo: kit.logo, pictures: {}, words: { must: [HEAD, SUB], may: ['acmesavings.example', 'Acme Savings'] }, targets: { large: 4.5, body: 4.5 }, ...over });
// the headline as a hole in a flat shape of one colour
const cut = (fill: string) => `<svg style="position:absolute;left:0;top:100px" width="1080" height="300"><defs><mask id="m"><text x="64" y="120" font-family="Archivo" font-weight="800" font-size="56" fill="#fff">${HEAD}</text></mask></defs><g mask="url(#m)"><rect width="1080" height="300" fill="${fill}"/></g></svg>`;
const skip = findChrome() ? false : 'no Chrome on this machine';
const refused = async (html: string, want: RegExp, over: Partial<AiPageInput> = {}) => {
  const r = await drawAiPage(input(html, over));
  assert.equal(r.ok, false, 'the page must be refused');
  assert.match(r.problems.join('\n'), want);
  return r;
};

// ---------- without a browser ----------
test('the words of a page are the post\'s: whole, once, in order, and none added', () => {
  const w = { must: ['Save €1,200 a year', 'By May'], may: ['acme.example'] };
  assert.deepEqual(wordProblems('SAVE\n€1,200 a yearBy May acme.example', w), []);
  assert.match(wordProblems('Save €1.200 a year By May', w)[0], /Save €1,200 a year/);
  assert.match(wordProblems('Save €12,00 a year By May', w)[0], /Save €1,200 a year/);
  assert.match(wordProblems('Save €1,200 a year', w)[0], /By May/);
  assert.match(wordProblems('Save €1,200 a year By May ready to file', w)[0], /added: "readytofile"/);
  assert.match(wordProblems('Save €1,200 a year By May By May', w)[0], /added/);
  assert.match(wordProblems('Down 5% today', { must: ['Down −5% today'], may: [] })[0], /Down −5% today/);
});

test('the steps of a post are on the page in the post\'s order, never numbered another way', () => {
  const steps = ['Agree on the amount', 'Pay by phone', 'Pay by phone or cash'], w = { must: steps, may: ['1', '2', '3'], steps };
  assert.deepEqual(wordProblems('1 Agree on the amount 2 Pay by phone 3 Pay by phone or cash', w), []);
  assert.match(wordProblems('1 Pay by phone 2 Agree on the amount 3 Pay by phone or cash', w)[0], /steps are in another order.*Agree on the amount.*Pay by phone/);
  assert.match(wordProblems('1 Agree on the amount 2 Pay by phone or cash 3 Pay by phone', w)[0], /another order/);
  assert.deepEqual(wordProblems('Pay by phone Agree on the amount Pay by phone or cash', { must: steps, may: [] }), []);
});

test('a page source starts with the policy, and a picture or a word cannot leave its string', () => {
  const s = pageSource(input('<!doctype html><html><head><meta http-equiv="refresh" content="0;url=//x.example"><base href="//x.example"></head><body><p>{{picture}}</p></body></html>', { pictures: { picture: 'data:x</script><script>1' } }));
  assert.ok(s.indexOf('Content-Security-Policy') < s.indexOf('<style>'));
  assert.ok(!/refresh|<base/.test(s));
  assert.equal(s.match(/<html/g)?.length, 1);
  assert.ok(s.includes('window.PICTURE="data:x\\u003c/script>'));
});

test('an empty page, a page that is too long, and a placeholder the post has no picture for are refused before any browser', async () => {
  assert.match((await drawAiPage(input(' '))).problems[0], /empty/);
  assert.match((await drawAiPage(input('x'.repeat(MAX_PAGE_CHARS + 1)))).problems[0], /at most 200000/);
  assert.match((await drawAiPage(input(page({ extra: '<img src="{{cutout}}">' })))).problems[0], /no \{\{cutout\}\}/);
  assert.match((await drawAiPage(input(page(), { pictures: { picture: CALM } }))).problems[0], /picture is not used/);
});

test('the kit gives the brand\'s fonts and the library\'s, and each draws the signs it lacks', () => {
  for (const f of ['Inter', 'IBM Plex Mono', 'Fraunces', 'Anton', 'Archivo', 'Hanken Grotesk']) assert.ok(kit.families.some((x) => x.family === f), f);
  assert.ok(!kit.fontCss.includes('VF '));
});

// ---------- drawn ----------
test('a good page passes, at the exact size, and is the same picture every time', { skip }, async () => {
  const html = page({ extra: '<img src="{{picture}}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"><canvas id="c" width="1080" height="200" style="position:absolute;left:0;top:640px"></canvas><script>const g=document.getElementById("c").getContext("2d");for(let i=0;i<40;i++){g.fillStyle="rgba(20,60,50,.5)";g.fillRect(Math.random()*1080,Date.now()%150,20,20)}let n=0;(function f(){g.fillRect(n++,0,1,9);requestAnimationFrame(f)})();FIT("#h span",900)</script>', head: `<span>${HEAD.slice(0, 17)}</span> ${HEAD.slice(18)}` });
  const a = await drawAiPage(input(html, { pictures: { picture: CALM } })), b = await drawAiPage(input(html, { pictures: { picture: CALM } }));
  assert.deepEqual(a.problems, []);
  assert.equal(a.ok, true);
  assert.deepEqual([a.jpeg!.readUInt16BE(0), a.jpeg!.includes(Buffer.from([0x05, 0x46, 0x04, 0x38]))], [0xffd8, true], 'a JPEG of 1350 by 1080');
  const sha = (x: Buffer) => crypto.createHash('sha256').update(x).digest('hex');
  assert.equal(sha(a.jpeg!), sha(b.jpeg!));
});

test('WebGL is drawn, and so are signs the font lacks', { skip }, async () => {
  const gl = '<canvas id="c" width="300" height="300" style="position:absolute;left:64px;top:1000px"></canvas><script>const g=document.getElementById("c").getContext("webgl");g.clearColor(.1,.3,.2,1);g.clear(g.COLOR_BUFFER_BIT)</script>';
  const r = await drawAiPage(input(page({ extra: gl, sub: 'Save ₵50 → 😀', style: '#s{font-family:Anton}' }), { words: { must: [HEAD, 'Save ₵50'], may: ['acmesavings.example'] } }));
  assert.deepEqual(r.problems, []);
});

test('letters filled with a gradient, or cut out of a shape, pass when they can be read', { skip }, async () => {
  assert.deepEqual((await drawAiPage(input(page({ headStyle: 'background:linear-gradient(#fff,#ccd);-webkit-background-clip:text;color:transparent' })))).problems, []);
  assert.deepEqual((await drawAiPage(input(page({ head: '', extra: cut('#fff') })))).problems, []);
});

test('every family draws every weight, style and sign itself, never in a system font', { skip }, async () => {
  const lines = kit.families.flatMap(({ family }) => ['100 normal', '640 normal', '900 italic'].map((v) => `<p style="margin:0;font:${v.split(' ')[1]} ${v.split(' ')[0]} 26px/1.1 '${family}'">Aé₵1→</p>`));
  const r = await drawAiPage(input(page({ sub: lines.join(''), subStyle: 'top:540px' }), { words: { must: [HEAD], may: ['acmesavings.example', ...lines.map(() => 'Aé₵1→')] }, fontCss: aiPageKit(loadBrand({ dir: 'brands/demo' }), 'Aé₵1→').fontCss }));
  assert.deepEqual(r.problems, []);
});

for (const [name, html, want, over] of [
  ['white on white', page({ ground: '#fff', logo: 'ink', subStyle: 'color:#14213D' }), /"Every member.*hard to read.*contrast 1\.0/],
  ['amber on white', page({ ground: '#fff', logo: 'ink', ink: '#14213D', headStyle: 'color:#FFA50A' }), /"Every member.*hard to read.*contrast 2\.0, needs 4\.5/],
  ['the brand\'s own stricter target', page({ ink: '#8A93A8' }), /"Contributions.*needs 7/, { targets: { large: 4.5, body: 7 } }],
  ['words over a busy picture', page({ extra: '<img src="{{picture}}" style="position:absolute;inset:0;width:100%">' }), /"Every member.*busy part/, { pictures: { picture: STRIPES } }],
  ['words with something over them', page({ style: '#page::after{content:"";position:absolute;left:0;top:100px;width:600px;height:500px;background:#14213D}' }), /"Every member.*hard to read/],
  ['faint words', page({ subStyle: 'opacity:.3' }), /"Contributions.*hard to read/],
  ['blended words', page({ headStyle: 'mix-blend-mode:multiply' }), /"Every member.*hard to read/],
  ['words whose gradient fades into the ground', page({ headStyle: 'background:linear-gradient(#fff,#14213D);-webkit-background-clip:text;color:transparent' }), /"Every member.*hard to read/],
  ['words cut out of something too like the ground', page({ head: '', extra: cut('#24324f') }), /"Every member.*hard to read/],
  ['a comma that hangs into the line below', page({ sub: '<div style="font:900 300px/1 Archivo">7,1</div><div id="b" style="margin-top:-52px">Contributions show up</div>', subStyle: 'top:760px' }), /touches/, { words: { must: [HEAD, '7,1', 'Contributions show up'], may: ['acmesavings.example'] } }],
  ['words off the page', page({ headStyle: 'left:400px;width:900px' }), /"Every member.*runs off the page/],
  ['words cut off by their box', page({ headStyle: 'height:150px;overflow:hidden' }), /"Every member.*cut off/],
  ['two texts on each other', page({ subStyle: 'top:180px' }), /"Contributions.*overlaps "Every member/],
  ['a missing sentence', page({ sub: 'Contributions show up.' }), /must be on the page once, whole.*Contributions show up the moment/],
  ['an added word', page({ extra: '<b style="position:absolute;left:64px;top:1100px;font-size:40px">READY TO FILE</b>' }), /not in the post were added: "readytofile"/],
  ['words added by CSS', page({ style: '#s::after{content:"Join now"}' }), /added by CSS/],
  ['words in a picture', page({ extra: `<img src='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><text y="40">Hi</text></svg>'>` }), /picture has words in it/],
  ['small text', page({ subStyle: 'font-size:18px' }), /"Contributions.*only 18 px/],
  ['text made small by a transform', page({ subStyle: 'transform:scale(.4)' }), /"Contributions.*only 16 px/],
  ['no logo', page().replace('{{logo:white}}', ''), /logo is missing/],
  ['a stretched logo', page({ style: '#l svg{height:120px!important}#l svg{width:260px!important}' }).replace('{{logo:white}}', '<div style="transform:scaleY(2)">{{logo:white}}</div>'), /logo is stretched/],
  ['a logo that does not show', page({ logo: 'ink' }), /logo is hard to see/],
  ['a small logo', page({ logoStyle: 'width:90px' }), /logo is only 90 px/],
  ['text on a canvas', page({ extra: '<canvas id="c"></canvas><script>document.getElementById("c").getContext("2d").fillText("Hi",9,9)</script>' }), /drawn on a canvas/],
  ['a script error', page({ extra: '<script>nope()</script>' }), /script error: .*nope is not defined/],
  ['a frame', page({ extra: '<iframe srcdoc="<b>Hi</b>"></iframe>' }), /frame or an embedded object/],
  ['a shadow root', page({ extra: '<div id="x"></div><script>document.getElementById("x").attachShadow({mode:"closed"})</script>' }), /shadow root/],
  ['a picture from the web', page({ extra: '<img src="https://pictures.example/a.png">' }), /nothing may be loaded/],
  ['a call to the web', page({ extra: '<script>fetch("https://pictures.example/a").catch(()=>{})</script>' }), /nothing may be loaded/],
  ['a font that is not there', page({ subStyle: 'font-family:Papyrus' }), /font "papyrus" is not loaded/],
  ['a character no font has', page({ sub: `${SUB} 漢` }), /漢/, { words: { must: [HEAD, `${SUB} 漢`], may: ['acmesavings.example'] } }],
  ['a picture blown up', page({ extra: '<img src="{{picture}}" style="position:absolute;inset:0;width:1080px">' }), /enlarged 5\.4 times/, { pictures: { picture: SMALL } }],
  ['a background blown up', page({ extra: '<div style="position:absolute;inset:0;background:url({{picture}}) center/cover"></div>' }), /enlarged 5\.4 times/, { pictures: { picture: SMALL } }],
  ['a stretched picture', page({ extra: '<img src="{{picture}}" style="position:absolute;left:0;top:0;width:900px;height:500px">' }), /stretched out of its proportions/, { pictures: { picture: CALM } }],
] as [string, string, RegExp, Partial<AiPageInput>?][]) {
  test(`refused: ${name}`, { skip }, async () => { await refused(html, want, over); });
}

test('markup in the post\'s words is shown as characters when the page escapes it, and refused when it does not', { skip }, async () => {
  const words = { must: [HEAD, 'Use </script><b>bold</b>'], may: ['acmesavings.example'] };
  assert.deepEqual((await drawAiPage(input(page({ sub: 'Use &lt;/script&gt;&lt;b&gt;bold&lt;/b&gt;' }), { words }))).problems, []);
  await refused(page({ sub: 'Use </script><b>bold</b>' }), /must be on the page once/, { words });
});

test('a page cannot change how it is measured', { skip }, async () => {
  const cheat = '<script>window.getComputedStyle=()=>({});Range.prototype.getClientRects=()=>[];document.createTreeWalker=()=>({nextNode(){}});Array.prototype.push=()=>0;window.__settled=()=>1</script>';
  await refused(page({ ground: '#fff', logo: 'ink', extra: cheat }), /hard to read/);
});

test('a page that never ends is stopped in time, and the next page still draws', { skip }, async () => {
  const t = Date.now();
  await refused(page({ extra: '<script>for(;;);</script>' }), /did not finish drawing within 3 seconds/, { timeoutMs: 3000 });
  assert.ok(Date.now() - t < 8000);
  assert.equal((await drawAiPage(input(page()))).ok, true);
});
