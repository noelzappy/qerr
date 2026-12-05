// node --test   (no network, no dependencies; Buffer is played by a fake fetch)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, maskSecrets, zonedToUtcIso } from './lib/core.ts';
import { createClient } from './lib/client.ts';
import { buildInput, contentHash, resolveItems, validateBatch as validateBatchFor } from './lib/batch.ts';
import { decide, planRows, runPush, runStatus } from './lib/push.ts';
import { MEDIA_LIMITS } from './lib/networks.ts';
import { testBrandDir } from './testlib/brand.ts';
// The engine validates a batch against the brand folder it is given; these tests use the test brand (testlib/brand.ts).
const validateBatch = (raw, opts = {}) => validateBatchFor(raw, { brandDir: testBrandDir(), ...opts });

const KEY = 'sk_test_SECRET_KEY_12345';
const BASE = 'https://media.example.com/launch';

const rawBatch = (over = {}) => ({
  name: 't', timezone: 'UTC', defaultTime: '09:00', mediaRoot: 'media/t',
  posts: [
    { id: 'p1', date: '2026-12-01', caption: 'Hello #a #b', media: ['one.jpg'], networks: { instagram: { type: 'post' } }, skip: ['facebook'] },
    { id: 'p2', date: '2026-12-02', time: '15:30', caption: 'Second', media: ['v.mp4'], networks: { instagram: { type: 'reel', shouldShareToFeed: true } }, skip: ['linkedin', 'facebook'] },
    { id: 'p3', date: '2026-12-03', caption: 'Slides', media: ['s1.jpg', 's2.jpg', 's3 x.jpg'], networks: { instagram: { type: 'carousel' } }, skip: ['linkedin', 'facebook'] },
  ],
  ...over,
});
const accounts = [{ name: 'main', apiKey: KEY, organizationId: '', captionLimits: {} }];
const routing = { instagram: { account: 'main', channelId: 'ch_ig' }, linkedin: { account: 'main', channelId: 'ch_li' }, facebook: { account: 'main', channelId: 'ch_fb' } };
// The web app uploads every file to the public prefix before it sends; here each medium gets the URL an upload would give it.
const withUrls = (items) => {
  for (const i of items) for (const m of i.media) m.url = `${BASE}/${m.rel.split('/').map(encodeURIComponent).join('/')}`;
  return items;
};
const itemsOf = (raw = rawBatch()) => {
  const { errors, batch } = validateBatch(raw);
  assert.deepEqual(errors, []);
  return withUrls(resolveItems(batch, { routing, accounts }));
};

// A fake Buffer + media host. `api` decides how POSTs to the API are answered.
function fakeServer({ api, media = () => new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } }) }) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    return url.startsWith('https://api.buffer.com') ? api(calls.filter((c) => c.method === 'POST').length, calls.at(-1)) : media(url);
  };
  return { fetchImpl, calls, posts: () => calls.filter((c) => c.method === 'POST') };
}
const ok = (id, dueAt = '2026-12-01T09:00:00.000Z') => new Response(JSON.stringify({ data: { createPost: { __typename: 'PostActionSuccess', post: { id, text: 't', dueAt } } } }));

function harness({ items = itemsOf(), api, live = false, sleeps = [], state = { batch: 't', posts: {} } } = {}) {
  const server = fakeServer({ api });
  const client = createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async (ms) => { sleeps.push(ms); } });
  const logs = [];
  let saves = 0;
  const run = () => runPush({
    rows: planRows(items, state, { live }), clients: { main: client }, state, saveState: () => { saves++; },
    live, fetchImpl: server.fetchImpl, log: (l) => logs.push(l), now: () => Date.parse('2026-11-20T00:00:00Z'),
  });
  return { server, run, state, logs, sleeps, saves: () => saves };
}

test('local date and time become the UTC dueAt', () => {
  assert.equal(zonedToUtcIso('2026-12-01', '15:00', 'UTC'), '2026-12-01T15:00:00.000Z');
  assert.equal(zonedToUtcIso('2026-07-01', '09:00', 'Europe/London'), '2026-07-01T08:00:00.000Z');
  assert.equal(zonedToUtcIso('2026-12-01', '09:00', 'America/New_York'), '2026-12-01T14:00:00.000Z');
  assert.equal(zonedToUtcIso('2026-07-01', '09:00', 'America/New_York'), '2026-07-01T13:00:00.000Z');
  assert.equal(zonedToUtcIso('2026-12-01', '01:30', 'Asia/Tokyo'), '2026-11-30T16:30:00.000Z');
});

test('the content hash is stable and sensitive to text, media and dueAt', () => {
  const a = itemsOf()[0];
  assert.equal(a.hash, itemsOf()[0].hash);
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  const base = { text: 't', media: [{ kind: 'image', rel: 'a.jpg' }], dueAt: '2026-12-01T09:00:00.000Z' };
  const h = contentHash(base);
  assert.equal(h, contentHash({ ...base }));
  assert.notEqual(h, contentHash({ ...base, text: 't2' }));
  assert.notEqual(h, contentHash({ ...base, media: [{ kind: 'image', rel: 'b.jpg' }] }));
  assert.notEqual(h, contentHash({ ...base, dueAt: '2026-12-01T10:00:00.000Z' }));
});

test('same hash is skipped; a changed hash or an unclear earlier attempt is refused, never sent again on its own', () => {
  const [item] = itemsOf();
  const rec = { status: 'created', mode: 'draft', bufferId: 'b1', hash: item.hash };
  assert.equal(decide(rec, item, { live: false }).action, 'skip');
  assert.equal(decide({ ...rec, mode: 'live' }, item, { live: true }).action, 'skip');
  assert.equal(decide({ ...rec, mode: 'live' }, item, { live: false }).action, 'skip');
  const promote = decide(rec, item, { live: true });
  assert.equal(promote.action, 'create');
  assert.ok(promote.promote);
  const changed = { ...rec, hash: 'other' };
  for (const live of [false, true]) {
    const refused = decide(changed, item, { live });
    assert.equal(refused.action, 'refuse');
    assert.match(refused.reason, /content changed.*delete it from Buffer/);
  }
  const unclear = decide({ status: 'unknown', hash: item.hash }, item, { live: false });
  assert.equal(unclear.action, 'refuse');
  assert.match(unclear.reason, /no clear answer; refresh the status/);
  assert.equal(decide(undefined, item, { live: false }).action, 'create');
});

test('push skips what is recorded and refuses what changed, sending nothing for them', async () => {
  const items = itemsOf();
  const state = { batch: 't', posts: {
    p1: { instagram: { status: 'created', mode: 'draft', bufferId: 'b1', hash: items[0].hash }, linkedin: { status: 'created', mode: 'draft', bufferId: 'b2', hash: 'stale' } },
  } };
  const h = harness({ items, state, api: (n) => ok(`new${n}`) });
  const summary = await h.run();
  assert.equal(summary.skipped, 1);
  assert.equal(summary.refused, 1);
  assert.equal(summary.created, items.length - 2);
  assert.equal(state.posts.p1.linkedin.bufferId, 'b2');
});

test('key masking: text, bearer tokens and error bodies', async () => {
  assert.equal(maskSecrets(`oops ${KEY} and Bearer abc.def`, [KEY]), 'oops *** and Bearer ***');
  const server = fakeServer({ api: () => new Response(`bad token ${KEY}`, { status: 401 }) });
  const client = createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} });
  await assert.rejects(client.gql('query { x }'), (e) => !e.message.includes(KEY) && /rejected the API key/.test(e.message));
  const thrower = createClient({ apiKey: KEY, fetchImpl: async () => { throw new Error(`socket ${KEY}`); }, sleep: async () => {} });
  await assert.rejects(thrower.gql('query { x }'), (e) => !e.message.includes(KEY));
});

test('the key is not in plan output or state', async () => {
  const h = harness({ api: () => ok('b') });
  await h.run();
  assert.ok(!JSON.stringify(h.state).includes(KEY));
  assert.ok(h.server.posts().every((c) => c.headers.Authorization === `Bearer ${KEY}` && !JSON.stringify(c.body).includes(KEY)));
});

test('batch validation reports every problem', () => {
  const { errors } = validateBatch({
    timezone: 'Mars/Base', defaultTime: '9am', mediaRoot: 'm', posts: [{ id: 'x' }],
  });
  assert.ok(errors.some((e) => /timezone/.test(e)));
  assert.ok(errors.some((e) => /defaultTime/.test(e)));
  const bad = validateBatch({
    timezone: 'UTC', defaultTime: '09:00', mediaRoot: 'm',
    posts: [
      { id: 'a', date: '2026-02-30', caption: 'x', media: ['a.jpg'] },
      { id: 'a', date: '2026-12-01', caption: '', media: ['../a.jpg'] },
      { id: 'c', date: '2026-12-01', time: '25:00', caption: 'x', media: ['a.txt'], skip: ['tiktok'], networks: { myspace: {} } },
    ],
  }).errors.join('\n');
  for (const re of [/real date/, /duplicate id/, /caption is required/, /stay inside/, /time "25:00"/, /not a known image/, /skip must be/, /unknown network "myspace"/]) assert.match(bad, re);
});

test('request body: image post (draft vs live), LinkedIn has no type metadata', () => {
  const items = itemsOf();
  const ig = items.find((i) => i.postId === 'p1' && i.network === 'instagram');
  const live = buildInput(ig, { draft: false });
  assert.deepEqual(live, {
    text: 'Hello #a #b', channelId: 'ch_ig', schedulingType: 'automatic', mode: 'customScheduled', dueAt: '2026-12-01T09:00:00.000Z',
    assets: [{ image: { url: `${BASE}/one.jpg` } }],
    metadata: { instagram: { type: 'post', shouldShareToFeed: true } },
  });
  assert.equal(buildInput(ig, { draft: true }).saveToDraft, true);
  assert.equal('saveToDraft' in live, false);
  const li = items.find((i) => i.postId === 'p1' && i.network === 'linkedin');
  assert.equal(buildInput(li, { draft: false }).metadata, undefined);
});

test('request body: carousel keeps order; reel has a video asset', () => {
  const items = itemsOf();
  const car = buildInput(items.find((i) => i.postId === 'p3'), { draft: true });
  assert.deepEqual(car.assets.map((a) => a.image.url), [`${BASE}/s1.jpg`, `${BASE}/s2.jpg`, `${BASE}/s3%20x.jpg`]);
  assert.equal(car.metadata.instagram.type, 'carousel');
  const reel = buildInput(items.find((i) => i.postId === 'p2'), { draft: false });
  assert.equal(reel.dueAt, '2026-12-02T15:30:00.000Z');
  assert.deepEqual(reel.assets, [{ video: { url: `${BASE}/v.mp4`, metadata: { thumbnailOffset: 0 } } }]);
  assert.deepEqual(reel.metadata, { instagram: { type: 'reel', shouldShareToFeed: true } });
});

test('draft pushes send saveToDraft, live pushes do not, and the state records the mode', async () => {
  const d = harness({ api: (n) => ok(`d${n}`) });
  const ds = await d.run();
  assert.equal(ds.created, 4);
  assert.ok(d.server.posts().every((c) => c.body.variables.input.saveToDraft === true));
  assert.equal(d.state.posts.p1.instagram.mode, 'draft');
  assert.equal(d.state.posts.p1.instagram.bufferId, 'd1');
  assert.ok(d.server.calls.filter((c) => c.method === 'HEAD').length >= 4);

  const l = harness({ api: (n) => ok(`l${n}`), live: true });
  await l.run();
  assert.ok(l.server.posts().every((c) => !('saveToDraft' in c.body.variables.input)));
  assert.equal(l.state.posts.p2.instagram.mode, 'live');
});

test('live push after a draft creates a live post and notes the old draft', async () => {
  const items = itemsOf();
  const state = { batch: 't', posts: { p1: { instagram: { status: 'created', mode: 'draft', bufferId: 'dr1', hash: items[0].hash } } } };
  const h = harness({ items, state, live: true, api: (n) => ok(`l${n}`) });
  await h.run();
  assert.equal(state.posts.p1.instagram.mode, 'live');
  assert.deepEqual(state.posts.p1.instagram.previous, [{ bufferId: 'dr1', mode: 'draft', hash: items[0].hash }]);
});

test('a MutationError stops the run and records nothing for that post', async () => {
  const h = harness({ api: () => new Response(JSON.stringify({ data: { createPost: { __typename: 'MutationError', message: 'Channel is disconnected' } } })) });
  const s = await h.run();
  assert.equal(s.failed, 1);
  assert.match(s.stopped, /Channel is disconnected/);
  assert.equal(h.server.posts().length, 1);
  assert.deepEqual(h.state.posts, {});
});

// Runs a push whose saveState keeps a copy of the state each time (what a database would hold), and whose fake Buffer notes how
// many saves had happened when each create arrived.
function savingHarness({ items = itemsOf().slice(0, 1), api, live = false, state = { batch: 't', posts: {} }, save = async () => {} }: { items?: any[]; api: (n: number) => Response | Promise<Response>; live?: boolean; state?: any; save?: (snapshot: any) => Promise<void> }) {
  const saved = [];
  const savesAtCreate = [];
  const server = fakeServer({ api: (n) => { savesAtCreate.push(saved.length); return api(n); } });
  const client = createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} });
  const run = () => runPush({
    rows: planRows(items, state, { live }), clients: { main: client }, state,
    saveState: async () => { const snapshot = JSON.parse(JSON.stringify(state)); await save(snapshot); saved.push(snapshot); },
    live, fetchImpl: server.fetchImpl, log() {}, now: () => Date.parse('2026-11-20T00:00:00Z'),
  });
  return { server, run, state, saved, savesAtCreate, items };
}

test('before each create is sent, an "unknown" record for it is saved, and the save is awaited', async () => {
  const h = savingHarness({ save: () => new Promise((r) => setTimeout(r, 20)), api: () => ok('b1') });
  const s = await h.run();
  assert.equal(s.created, 1);
  // the first save finished before Buffer was asked, and holds the in-flight record
  assert.deepEqual(h.savesAtCreate, [1]);
  const [item] = h.items;
  const inflight = h.saved[0].posts[item.postId][item.network];
  assert.equal(inflight.status, 'unknown');
  assert.match(inflight.error, /stopped before Buffer answered/);
  assert.equal(inflight.hash, item.hash);
  // the answer replaces it
  assert.equal(h.saved.at(-1).posts[item.postId][item.network].status, 'created');
});

test('a run that stops while a create is in flight leaves a record every later plan refuses', async () => {
  // The process ends while Buffer is being asked: what was saved before the request is all a later run sees.
  let persisted = null;
  const h = savingHarness({ api: () => { persisted = JSON.parse(JSON.stringify(h.saved.at(-1))); return ok('b1'); } });
  await h.run();
  for (const live of [false, true]) {
    const [row] = planRows(h.items, persisted, { live });
    assert.equal(row.action, 'refuse');
    assert.match(row.reason, /no clear answer/);
  }
});

test('when the in-flight record cannot be saved, nothing is sent', async () => {
  const h = savingHarness({ save: async () => { throw new Error('database is gone'); }, api: () => ok('b1') });
  await assert.rejects(h.run(), /database is gone/);
  assert.equal(h.server.posts().length, 0);
});

test('a clear refusal puts the record back as it was: none for a new post, the draft for one being made live', async () => {
  const refuse = () => new Response(JSON.stringify({ data: { createPost: { __typename: 'MutationError', message: 'Channel is disconnected' } } }));
  const fresh = savingHarness({ api: refuse });
  assert.equal((await fresh.run()).failed, 1);
  assert.deepEqual(fresh.state.posts, {});
  assert.deepEqual(fresh.saved.at(-1).posts, {});

  const [item] = itemsOf().slice(0, 1);
  const draft = { account: 'main', status: 'created', mode: 'draft', bufferId: 'd1', hash: item.hash, dueAt: item.dueAt, at: '2026-11-19T00:00:00.000Z' };
  const promote = savingHarness({ live: true, state: { batch: 't', posts: { [item.postId]: { [item.network]: { ...draft } } } }, api: refuse });
  assert.equal((await promote.run()).failed, 1);
  assert.equal(promote.saved[0].posts[item.postId][item.network].status, 'unknown');
  assert.deepEqual(promote.state.posts[item.postId][item.network], draft);
  assert.deepEqual(promote.saved.at(-1).posts[item.postId][item.network], draft);
});

test('429 honours Retry-After, sleeps, and retries the same request', async () => {
  const h = harness({
    items: itemsOf().slice(0, 1),
    api: (n) => (n === 1 ? new Response('slow down', { status: 429, headers: { 'retry-after': '42' } }) : ok('after429')),
  });
  const s = await h.run();
  assert.deepEqual(h.sleeps, [42000]);
  assert.equal(s.created, 1);
  assert.equal(h.server.posts().length, 2);
  assert.equal(h.state.posts.p1.instagram.bufferId, 'after429');
});

test('an ambiguous failure (5xx or timeout) is recorded as unknown, never retried, and stops the run', async () => {
  for (const api of [() => new Response('boom', { status: 502 }), () => { throw new DOMException('timed out', 'TimeoutError'); }]) {
    const h = harness({ api });
    const s = await h.run();
    assert.equal(s.unknown, 1);
    assert.match(s.stopped, /status/);
    assert.equal(h.server.posts().length, 1, 'no automatic retry');
    assert.equal(h.state.posts.p1.instagram.status, 'unknown');
    assert.ok(h.saves() >= 1);
    // a second run refuses the unknown record instead of creating a possible duplicate
    const again = planRows(itemsOf(), h.state, { live: false });
    assert.equal(again[0].action, 'refuse');
  }
});

test('media that is not 200 image/video refuses that post only', async () => {
  const items = itemsOf();
  // p1's picture is a 404 and one carousel slide is HTML; the reel is fine.
  const server = fakeServer({
    api: (n) => ok(`m${n}`),
    media: (url) => (url.endsWith('/one.jpg') ? new Response(null, { status: 404 }) : url.endsWith('/s2.jpg') ? new Response(null, { status: 200, headers: { 'content-type': 'text/html' } }) : new Response(null, { status: 200, headers: { 'content-type': 'video/mp4' } })),
  });
  const client = createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} });
  const state = { batch: 't', posts: {} };
  const logs = [];
  const s = await runPush({ rows: planRows(items, state, {}), clients: { main: client }, state, saveState() {}, live: false, fetchImpl: server.fetchImpl, log: (l) => logs.push(l), now: Date.now });
  assert.equal(s.refused, 3);
  assert.ok(logs.some((l) => /one\.jpg -> HTTP 404/.test(l)));
  assert.ok(logs.some((l) => /not image\/\* or video\/\*/.test(l)));
  assert.equal(s.created, 1);
  assert.equal(server.posts().length, 1);
});

test('a post whose media has not been uploaded is refused, and nothing is sent or fetched for it', async () => {
  const { batch } = validateBatch(rawBatch());
  const items = resolveItems(batch, { routing, accounts }); // no uploads: no URL
  assert.ok(items.every((i) => i.media.every((m) => m.url === null)));
  const h = harness({ items, api: () => ok('x') });
  const s = await h.run();
  assert.equal(s.refused, items.length);
  assert.equal(s.created, 0);
  assert.equal(h.server.calls.length, 0);
  assert.ok(h.logs.some((l) => /REFUSE  p3 \/ instagram: media not uploaded: s1\.jpg, s2\.jpg, s3 x\.jpg/.test(l)), h.logs.join('\n'));
});

test('live push refuses a dueAt in the past', async () => {
  const items = itemsOf(rawBatch({ posts: [{ id: 'old', date: '2026-01-01', caption: 'x', media: ['a.jpg'], skip: ['linkedin', 'facebook'] }] }));
  const h = harness({ items, live: true, api: () => ok('x') });
  const s = await h.run();
  assert.equal(s.refused, 1);
  assert.equal(h.server.posts().length, 0);
});

test('warnings: limits, hashtags, missing Instagram media, carousel size, LinkedIn mixing', () => {
  const long = 'x'.repeat(2201);
  const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ');
  const { batch } = validateBatch({
    timezone: 'UTC', defaultTime: '09:00', mediaRoot: 'm',
    posts: [
      { id: 'a', date: '2026-12-01', caption: long, media: ['a.jpg'], skip: ['facebook', 'linkedin'] },
      { id: 'b', date: '2026-12-01', caption: tags, skip: ['facebook', 'linkedin'] },
      { id: 'c', date: '2026-12-01', caption: 'c', media: Array.from({ length: 11 }, (_, i) => `${i}.jpg`), skip: ['facebook', 'linkedin'] },
      { id: 'd', date: '2026-12-01', caption: 'd', media: ['a.jpg', 'b.mp4'], skip: ['facebook', 'instagram'] },
    ],
  });
  const w = resolveItems(batch).flatMap((i) => i.warnings.map((x) => `${i.postId}: ${x}`)).join('\n');
  assert.match(w, /a: caption is 2201 characters, instagram allows 2200/);
  assert.match(w, /b: 31 hashtags/);
  assert.match(w, /b: Instagram needs media/);
  assert.match(w, /c: 11 items, Instagram allows 10 in one post; remove pages from the carousel or leave Instagram out/);
  const ten = validateBatch({ timezone: 'UTC', defaultTime: '09:00', mediaRoot: 'm', posts: [{ id: 'e', date: '2026-12-01', caption: 'e', media: Array.from({ length: MEDIA_LIMITS.instagram }, (_, i) => `${i}.jpg`), skip: ['facebook', 'linkedin'] }] }).batch;
  assert.doesNotMatch(resolveItems(ten).flatMap((i) => i.warnings).join('|'), /Instagram allows/, 'exactly the limit is fine');
  assert.match(w, /d: LinkedIn does not take video mixed with images/);
});

test('status resolves an unknown record only on an exact text and dueAt match', async () => {
  const state = { batch: 't', posts: {
    p1: { instagram: { status: 'unknown', mode: 'draft', channelId: 'ig1', dueAt: '2026-12-01T09:00:00.000Z', text: 'Hello  world', hash: 'h' } },
    p2: { instagram: { status: 'unknown', mode: 'draft', channelId: 'ig1', dueAt: '2026-12-02T09:00:00.000Z', text: 'Nothing like it', hash: 'h' } },
  } };
  const server = fakeServer({
    api: (_n, call) => new Response(JSON.stringify({ data: { posts: { edges: call.body.query.includes('[scheduled]') ? [] : [{ node: { id: 'found1', text: 'Hello world', dueAt: '2026-12-01T09:00:00.000Z', channelId: 'ig1' } }] } } })),
  });
  const client = createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} });
  await runStatus({ accounts: [{ name: 'main', client, orgId: 'o1' }], accountOf: () => 'main', state, saveState() {}, log() {} });
  assert.equal(state.posts.p1.instagram.status, 'created');
  assert.equal(state.posts.p1.instagram.bufferId, 'found1');
  assert.equal(state.posts.p2.instagram.status, 'unknown');
});

test('an interrupted promote is never resolved to its own draft, nor an unknown to a post of the other kind', async () => {
  const dueAt = '2026-12-01T09:00:00.000Z';
  const text = 'Hello world';
  const channelId = 'ig1';
  const draft = { account: 'main', channelId, status: 'created', mode: 'draft', bufferId: 'draft1', hash: 'h', dueAt, at: '2026-11-19T00:00:00.000Z' };
  // What runPush leaves when a promote is cut off before Buffer answers: in flight, live, the draft in its history.
  const inflight = { account: 'main', channelId, mode: 'live', dueAt, hash: 'h', at: '2026-11-20T00:00:00.000Z', status: 'unknown', text, error: 'the send stopped before Buffer answered', previous: [{ bufferId: 'draft1', mode: 'draft', hash: 'h', account: 'main' }] };
  const list = (drafts, scheduled) => fakeServer({
    api: (_n, call) => new Response(JSON.stringify({ data: { posts: { edges: (call.body.query.includes('[scheduled]') ? scheduled : drafts).map((node) => ({ node })) } } })),
  });
  const run = async (server, state) => runStatus({ accounts: [{ name: 'main', client: createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} }), orgId: 'o1' }], accountOf: () => 'main', state, saveState() {}, log() {} });

  // Buffer holds only the draft (the live create never reached it): the row stays unknown, and every plan still refuses it.
  const state = { batch: 't', posts: { p1: { instagram: structuredClone(inflight) } } };
  await run(list([{ id: 'draft1', text, dueAt, channelId }], []), state);
  assert.equal(state.posts.p1.instagram.status, 'unknown');
  assert.equal(state.posts.p1.instagram.bufferId, undefined);
  assert.equal(decide(state.posts.p1.instagram, { account: 'main', hash: 'h', network: 'instagram' }, { live: true }).action, 'refuse');

  // A draft-mode unknown is not resolved to a scheduled post with its text, nor the live one to a draft.
  const other = { batch: 't', posts: { p1: { instagram: { ...structuredClone(inflight), previous: undefined } }, p2: { instagram: { ...structuredClone(draft), status: 'unknown', bufferId: undefined, text } } } };
  await run(list([{ id: 'd9', text, dueAt, channelId }], [{ id: 's9', text, dueAt, channelId }]), other);
  assert.equal(other.posts.p1.instagram.bufferId, 's9');
  assert.equal(other.posts.p2.instagram.bufferId, 'd9');
  const crossed = { batch: 't', posts: { p1: { instagram: { ...structuredClone(inflight), previous: undefined } } } };
  await run(list([{ id: 'd9', text, dueAt, channelId }], []), crossed);
  assert.equal(crossed.posts.p1.instagram.status, 'unknown');

  // Once the live post is in Buffer, it is the one found.
  const later = { batch: 't', posts: { p1: { instagram: structuredClone(inflight) } } };
  await run(list([{ id: 'draft1', text, dueAt, channelId }], [{ id: 'live1', text, dueAt, channelId }]), later);
  assert.equal(later.posts.p1.instagram.status, 'created');
  assert.equal(later.posts.p1.instagram.bufferId, 'live1');
});

test('status never guesses an unknown row onto another channel, nor onto a Buffer post another row holds', async () => {
  // One account, Instagram and Facebook, the same text and time. The Facebook create came back; the Instagram one got no clear
  // answer. Buffer lists only the Facebook post: the Instagram row must stay unknown.
  const dueAt = '2026-12-01T09:00:00.000Z';
  const text = 'Same words on two networks';
  const fresh = () => ({ batch: 't', posts: { p1: {
    instagram: { account: 'main', channelId: 'ch_ig', status: 'unknown', mode: 'draft', dueAt, text, hash: 'h', error: 'timeout' },
    facebook: { account: 'main', channelId: 'ch_fb', status: 'created', mode: 'draft', dueAt, hash: 'h', bufferId: 'fb1' },
  } } });
  const listing = (nodes) => fakeServer({
    api: (_n, call) => new Response(JSON.stringify({ data: { posts: { edges: call.body.query.includes('[scheduled]') ? [] : nodes.map((node) => ({ node })) } } })),
  });
  const run = async (server, state, heldIds?) => runStatus({ accounts: [{ name: 'main', client: createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} }), orgId: 'o1' }], accountOf: () => 'main', state, saveState() {}, log() {}, heldIds });

  // The listed post is on the Facebook channel and held by the Facebook row: no guess.
  const state = fresh();
  const server = listing([{ id: 'fb1', text, dueAt, channelId: 'ch_fb' }]);
  await run(server, state);
  assert.match(server.calls[0].body.query, /channelId/, 'the posts listing asks Buffer for the channel id');
  assert.equal(state.posts.p1.instagram.status, 'unknown');
  assert.equal(state.posts.p1.instagram.bufferId, undefined);
  assert.equal(state.posts.p1.facebook.bufferId, 'fb1');
  assert.equal(decide(state.posts.p1.instagram, { account: 'main', hash: 'h', network: 'instagram' }, { live: false }).action, 'refuse');

  // Even if the listing gave no channel, the held id alone keeps the Instagram row unknown.
  const noChannel = fresh();
  await run(listing([{ id: 'fb1', text, dueAt }]), noChannel);
  assert.equal(noChannel.posts.p1.instagram.status, 'unknown');

  // An id another delivery holds outside this state (heldIds) is never taken, even on the right channel.
  const elsewhere = fresh();
  delete elsewhere.posts.p1.facebook;
  await run(listing([{ id: 'x1', text, dueAt, channelId: 'ch_ig' }]), elsewhere, new Set(['x1']));
  assert.equal(elsewhere.posts.p1.instagram.status, 'unknown');

  // A record without a channel id is never guessed.
  const bare = fresh();
  delete bare.posts.p1.facebook;
  delete bare.posts.p1.instagram.channelId;
  await run(listing([{ id: 'ig1', text, dueAt, channelId: 'ch_ig' }]), bare);
  assert.equal(bare.posts.p1.instagram.status, 'unknown');

  // The Instagram post on its own channel, held by no one, is found.
  const found = fresh();
  await run(listing([{ id: 'fb1', text, dueAt, channelId: 'ch_fb' }, { id: 'ig1', text, dueAt, channelId: 'ch_ig' }]), found);
  assert.equal(found.posts.p1.instagram.status, 'created');
  assert.equal(found.posts.p1.instagram.bufferId, 'ig1');
});

test('a Buffer that refuses channelId on the posts listing: posts known by id are still found, and no unknown record is guessed', async () => {
  const dueAt = '2026-12-01T09:00:00.000Z';
  const text = 'Same words';
  const state = { batch: 't', posts: {
    p1: { instagram: { account: 'main', channelId: 'ch_ig', status: 'unknown', mode: 'draft', dueAt, text, hash: 'h', error: 'timeout' } },
    p2: { facebook: { account: 'main', channelId: 'ch_fb', status: 'created', mode: 'draft', dueAt, hash: 'h', bufferId: 'fb1' } },
  } };
  // The only post that could match the unknown Instagram record is on its own channel; the fallback listing cannot show that.
  const nodes = [{ id: 'fb1', text: 'Other words', dueAt, channelId: 'ch_fb' }, { id: 'ig1', text, dueAt, channelId: 'ch_ig' }];
  const server = fakeServer({
    api: (_n, call) => {
      const q = call.body.query;
      if (q.includes('channelId')) return new Response(JSON.stringify({ errors: [{ message: 'Cannot query field "channelId" on type "Post".' }] }));
      const edges = q.includes('[scheduled]') ? [] : nodes.map(({ channelId: _c, ...node }) => ({ node }));
      return new Response(JSON.stringify({ data: { posts: { edges } } }));
    },
  });
  const lines = [];
  const { remote } = await runStatus({ accounts: [{ name: 'main', client: createClient({ apiKey: KEY, fetchImpl: server.fetchImpl, sleep: async () => {} }), orgId: 'o1' }], accountOf: () => 'main', state, saveState() {}, log: (l) => lines.push(l) });
  // Each status asked once with channelId and once without.
  assert.equal(server.posts().length, 4);
  assert.deepEqual(remote.map((p) => p.id).sort(), ['fb1', 'ig1']);
  assert.ok(remote.every((p) => p.channelId === undefined));
  assert.equal(state.posts.p2.facebook.bufferId, 'fb1');
  assert.equal(state.posts.p1.instagram.status, 'unknown');
  assert.equal(state.posts.p1.instagram.bufferId, undefined);
  assert.ok(!lines.some((l) => l.startsWith('Could not list')), lines.join('\n'));
  assert.ok(lines.some((l) => /refused the "draft" listing with channel ids/.test(l)));
  assert.match(lines.join('\n'), /fb1.*in Buffer \(draft\)/);

  // Any other failure (here HTTP 500) is still a listing failure, and is not retried without the field.
  const down = fakeServer({ api: () => new Response('down', { status: 500 }) });
  const out = [];
  await runStatus({ accounts: [{ name: 'main', client: createClient({ apiKey: KEY, fetchImpl: down.fetchImpl, sleep: async () => {} }), orgId: 'o1' }], accountOf: () => 'main', state: structuredClone(state), saveState() {}, log: (l) => out.push(l) });
  assert.ok(out.some((l) => l.startsWith('Could not list')));
  assert.ok(down.posts().every((c) => c.body.query.includes('channelId')));
});

test('the example launch batch validates and resolves to 28 channel posts (seven posts on four channels, X included) without warnings', () => {
  const { errors, batch } = validateBatch(JSON.parse(fs.readFileSync(path.join(ROOT, 'batches', 'example-launch.json'), 'utf8')), { fallbackName: 'example-launch' });
  assert.deepEqual(errors, []);
  const items = resolveItems(batch, { routing: { ...routing, x: { account: 'main', channelId: 'ch_x' } }, accounts });
  assert.equal(items.length, 28);
  assert.deepEqual(items.flatMap((i) => i.warnings), []);
  assert.equal(items[0].dueAt, '2026-11-23T09:00:00.000Z');
});
