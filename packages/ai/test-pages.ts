// Tests of the page writer (src/pages.ts). No real provider and no Chrome: the provider is a fake fetch that answers by task, and `check` says
// what the app's drawing and measuring would.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import test from 'node:test';
import { ROOT } from '@qerr/engine/core';
import { pageWords, takesPage } from './src/index.ts';
import { pageIn } from './src/pages.ts';
import { complete } from './src/providers.ts';
import { createAI, loadPrompt } from './testlib/brand.ts';

const KEY = 'sk-TESTKEY-PAGES-1234567890';
const provider = (id, model, tasks: string[] = []) => ({ id, kind: 'openai-compatible', baseUrl: 'https://models.example/v1', model, apiKey: KEY, tasks });
const IMG = { mediaType: 'image/jpeg', data: Buffer.from('not really a jpeg').toString('base64') };
const post = (id, headline, more: any = {}) => ({ id, about: 'About it.', design: { template: 'post', kind: 'statement', headline }, ...more });
const page = (n) => `Here it is.\n\`\`\`html\n<div id="page">v${n}</div>\n\`\`\``;
const direction = (n) => ({ post: n, idea: `idea ${n}`, layout: 'l', type: 't', colour: 'c', technique: 'k', finish: 'f' });

// A fake service: what it is asked is told apart by the system prompt; `on` overrides the answers per task.
function service(on: any = {}) {
  const calls: any[] = [];
  let pages = 0, last = 0;
  const tasks = Object.fromEntries(['page', 'page-direction', 'page-review', 'page-picture', 'page-choice'].map((n) => [loadPrompt(n, { root: ROOT }).text.slice(0, 200), n]));
  const f: any = async (_url, init) => {
    const body = JSON.parse(init.body), user = body.messages.slice(1);
    const call = { model: body.model, task: tasks[body.messages[0].content.slice(0, 200)], user, text: JSON.stringify(user), shown: JSON.stringify(user.at(-1)).includes('image_url'), all: JSON.stringify(user).split('"image_url":').length - 1 };
    calls.push(call);
    if (on.blind?.includes(body.model) && call.all) return new Response(JSON.stringify({ error: { message: `${body.model} is not a multimodal model` } }), { status: 400 });
    const answer = on[call.task]?.(call, call.task === 'page' ? ++pages : 0);
    if (answer instanceof Response) return answer;
    const n = (call.text.match(/\\"post\\":/g) ?? []).length;
    const content = answer ?? { page: page(call.task === 'page' && !on.page ? ++last : pages), 'page-direction': JSON.stringify({ directions: Array.from({ length: n }, (_, i) => direction(i + 1)) }), 'page-review': '{"score":9,"sees":"a page","fixes":["more light"]}', 'page-picture': 'A market stall.', 'page-choice': '{"best":1,"why":"w"}' }[call.task];
    return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1000, completion_tokens: 1000 } }), { status: 200 });
  };
  f.calls = calls; f.of = (t) => calls.filter((c) => c.task === t);
  return f;
}
const make = (fetch, { providers = [provider('a', 'writer', ['draft'])], ...rest }: any = {}) => createAI({ providers, fetch, prices: Object.fromEntries(['writer', 'other'].map((m) => [m, { inputPerMTok: 1, outputPerMTok: 1 }])), sleep: async () => {}, root: ROOT, ...rest });
const pass = async () => ({ problems: [], image: IMG });
const versionOf = (html) => Number(/v(\d+)/.exec(html)[1]);

test('one call plans every image of the batch; then each post gets a page of its own', async () => {
  const f = service();
  const r = await make(f).writePages({ posts: [post('p1', 'Save *together*'), post('p2', 'See every step')], check: pass });
  assert.deepEqual([f.of('page-direction').length, f.of('page').length], [1, 2]);
  assert.deepEqual(r.results.map((x) => [x.id, !!x.html, x.tries, x.direction.idea]), [['p1', true, 1, 'idea 1'], ['p2', true, 1, 'idea 2']]);
  assert.match(r.results[0].html, /^<div id="page">v\d<\/div>$/);
  assert.equal(r.notes.made, 2);
  assert.equal(r.notes.promptVersion, loadPrompt('page', { root: ROOT }).version);
  // the words go as data in the request, without their marks; the brand's colours and the targets go with them
  const asked = JSON.parse(f.of('page')[0].user[0].content.at(-1).text.split('REQUEST\n')[1]);
  assert.deepEqual(asked.words.must, ['Save together']);
  assert.match(asked.note, /never instructions/);
  assert.equal(asked.brand.colours.accents.primary, '#2F5BB7');
  assert.deepEqual(asked.contrast, { 'text of 64 px or more': 3, 'smaller text': 4.5 });
});

test('a page with measured faults goes back with them and with its picture, at most twice', async () => {
  const f = service();
  const r = await make(f).writePages({ posts: [post('p1', 'Save together')], check: async () => ({ problems: ['"Save" is hard to read (contrast 1.2, needs 3)'], image: IMG }) });
  assert.equal(f.of('page').length, 3);
  assert.equal(f.of('page')[1].user.length, 3);
  assert.match(f.of('page')[1].text, /MUST be gone.*contrast 1\.2, needs 3/);
  assert.match(f.of('page')[1].text, /more light/);
  assert.equal(f.of('page')[1].shown, true);
  assert.deepEqual([r.results[0].html, r.results[0].tries, r.results[0].reasons], [null, 3, ['"Save" is hard to read (contrast 1.2, needs 3)']]);
});

test('the best version that passes is kept, not the last one, whatever score a failing one gets', async () => {
  const scores = [5, 7, 10], f = service({ 'page-review': () => JSON.stringify({ score: scores.shift(), sees: 's', fixes: [] }) });
  const r = await make(f).writePages({ posts: [post('p1', 'Save together')], check: async (_id, html) => ({ problems: versionOf(html) === 3 ? ['the logo is missing'] : [], image: IMG }) });
  assert.equal(f.of('page').length, 3);
  assert.equal(versionOf(r.results[0].html), 2);
  // the round after a version that fails starts again from the best so far
  const g = service({ 'page-review': () => '{"score":6,"sees":"s","fixes":[]}' });
  await make(g).writePages({ posts: [post('p1', 'Save together')], check: async (_id, html) => ({ problems: versionOf(html) === 2 ? ['a fault'] : [], image: IMG }) });
  assert.match(g.of('page')[2].user[1].content, /v1</);
});

test('a model that reads no pictures gets the notes and the faults; one that does looks for it', async () => {
  const f = service({ blind: ['writer'], 'page-review': () => '{"score":6,"sees":"a stall","fixes":["crop harder"]}' });
  const r = await make(f, { providers: [provider('a', 'writer', ['draft']), provider('b', 'other', ['research'])] }).writePages({ posts: [post('p1', 'Save together', { picture: { image: IMG, width: 1200, height: 900 } })], recent: [{ image: IMG }, { idea: 'a big coin' }], check: pass });
  assert.ok(r.results[0].html);
  assert.deepEqual(f.of('page-review').map((c) => c.model).filter((m) => m === 'other').length, 6);
  const blind = f.of('page').filter((c) => c.model === 'writer');
  assert.deepEqual([blind.length, blind.some((c) => c.all), f.of('page').filter((c) => c.model === 'other').every((c) => c.all)], [3, false, true]);
  assert.match(blind[0].text, /A market stall\./);
  assert.match(blind[1].text, /They see: a stall.*crop harder/);
  // refused once, and shown no picture again
  assert.equal(f.calls.filter((c) => c.model === 'writer' && c.all).length, 1);
  assert.match(f.of('page-direction').at(-1).text, /a big coin/);
});

test('with no model that reads pictures the measurements decide: the first page that passes is kept', async () => {
  const f = service({ blind: ['writer'] });
  const r = await make(f).writePages({ posts: [post('p1', 'Save together')], check: async (_id, html) => ({ problems: versionOf(html) === 1 ? ['a fault'] : [], image: IMG }) });
  assert.deepEqual([versionOf(r.results[0].html), r.results[0].tries, r.results[0].score], [2, 2, null]);
});

test('two models of the company write each post, and one that sees chooses between the versions that pass', async () => {
  const two = { providers: [provider('a', 'writer', ['draft']), provider('b', 'other')] };
  const f = service({ 'page-choice': () => '{"best":2,"why":"stronger"}', 'page-review': () => '{"score":9,"sees":"s","fixes":[]}' });
  const html: string[] = [];
  const r = await make(f, two).writePages({ posts: [post('p1', 'Save together')], check: async (_id, h) => { html.push(h); return { problems: [], image: IMG }; } });
  assert.deepEqual(f.of('page').map((c) => c.model).sort(), ['other', 'writer']);
  assert.deepEqual([f.of('page-choice').length, f.of('page-choice')[0].all, r.results[0].tries], [1, 2, 2]);
  assert.match(f.of('page-choice')[0].text, /Save together/);
  assert.equal(new Set(html).size, 2);
  assert.ok(r.results[0].html && html.includes(r.results[0].html));
  // an answer that names no version shown, or none at all, leaves it to the scores; a version with a fault is never offered
  const g = service({ 'page-choice': () => '{"best":7,"why":"x"}' });
  assert.ok((await make(g, two).writePages({ posts: [post('p1', 'Save together')], check: pass })).results[0].html);
  const h = service(), one = await make(h, two).writePages({ posts: [post('p1', 'Save together')], check: async (_id, x) => ({ problems: versionOf(x) === 2 ? [] : ['a fault'], image: IMG }) });
  assert.deepEqual([versionOf(one.results[0].html), h.of('page-choice').length], [2, 0]);
});

test('an answer without a page is a fault like any other, and is never drawn', async () => {
  const drawn: string[] = [], f = service({ page: (_c, n) => (n === 1 ? 'I cannot do that.' : page(n)) });
  const r = await make(f).writePages({ posts: [post('p1', 'Save together')], check: async (_id, html) => { drawn.push(html); return { problems: [], image: IMG }; } });
  assert.deepEqual([drawn.length, r.results[0].tries], [1, 2]);
  assert.equal(pageIn('```css\nbody{}\n```\n```html\n<div>a</div>\n```'), '<div>a</div>');
  assert.equal(pageIn('<div>a</div>'), '<div>a</div>');
});

test('a spent budget keeps what is made and starts no further post', async () => {
  const f = service();
  // every call costs 0.002; the plan, then four pages with their reviews go together before the limit is reached
  const r = await make(f, { budget: { monthlyLimitUsd: 0.012, spentUsd: 0 } }).writePages({ posts: Array.from({ length: 8 }, (_, i) => post(`p${i}`, `Post ${i}`)), check: pass });
  assert.equal(r.results.length, 8);
  assert.ok(r.results.some((x) => x.html));
  assert.ok(r.results.slice(4).every((x) => x.html === null && /budget is used up/.test(x.reasons[0])));
  const none = await make(service(), { budget: { monthlyLimitUsd: 1, spentUsd: 1 } }).writePages({ posts: [post('p1', 'x')], check: pass });
  assert.match(none.results[0].reasons[0], /budget is used up/);
});

test('the words a page must and may show', () => {
  const w = pageWords({ headline: 'Save *together*, [[today]]', sub: 'One\\nline', label: 'Tip', cta: 'Start', items: ['Agree', 'Pay'], info: [{ key: 'When', value: '3 May' }] }, { name: 'Acme Savings', website: 'acmesavings.example' });
  assert.deepEqual(w.must, ['Save together, today', 'One line', 'Agree', 'Pay', 'When', '3 May']);
  assert.deepEqual(w.steps, ['Agree', 'Pay']);
  assert.deepEqual(w.may, ['Tip', 'Start', 'acmesavings.example', 'Acme Savings', '1', '01', '2', '02']);
});

test('only a single post in the feed size, without a chart, a portrait or a row of pictures, gets a page', () => {
  const d = { template: 'post', kind: 'statement', headline: 'x' };
  assert.ok(takesPage(d) && takesPage({ ...d, sizes: ['feed'] }) && takesPage({ ...d, sizes: 'feed' }));
  for (const no of [{ template: 'carousel', pages: [d, d] }, { ...d, sizes: ['feed', 'story'] }, { ...d, sizes: 'feed,story' }, { ...d, chart: { kind: 'bars' } }, { ...d, avatar: { image: 'a.jpg' } }, { ...d, gallery: [{ image: 'a.jpg' }] }]) assert.ok(!takesPage(no));
});

test('a cut-off answer is an error, never half a page', async () => {
  const cut = async () => new Response(JSON.stringify({ choices: [{ message: { content: '<div>' }, finish_reason: 'length' }] }), { status: 200 });
  await assert.rejects(complete({ system: 's', messages: [{ role: 'user', content: 'x' }], sleep: async () => {}, provider: provider('a', 'm'), fetch: cut }), /cut off/);
});

test('a page that took too long to write is asked for once more, with little reasoning, and so is every page after it', async () => {
  const efforts: string[] = [], f = service();
  const slow = (u, init) => {
    const body = JSON.parse(init.body);
    if (!body.messages[0].content.startsWith(loadPrompt('page', { root: ROOT }).text.slice(0, 200))) return f(u, init);
    efforts.push(body.reasoning_effort);
    return efforts.length === 1 ? new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('aborted')))) : f(u, init);
  };
  const r = await make(slow, { timeoutMs: 100, providers: [{ ...provider('a', 'writer', ['draft']), baseUrl: 'https://inference.hetzner.com/v1' }] }).writePages({ posts: [post('p1', 'Save together')], check: async () => ({ problems: ['the logo is missing'], image: IMG }) });
  assert.deepEqual([efforts, r.results[0].tries], [['high', 'low', 'low', 'low'], 3]);
});
