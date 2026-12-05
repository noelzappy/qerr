// node --test   Every task takes the brand folder per call (brandDir): the library reads no BRAND_DIR, so one process can draft for several brands.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '@qerr/engine/core';
import { createAI } from './src/index.ts';
import { loadPrompt } from './src/prompts.ts';
import { openWorld } from './testlib/rules.ts';

const KEY = `sk-ant-FAKE-${'0'.repeat(16)}`;
const anthropic = { id: 'a', kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: KEY, tasks: ['draft', 'research', 'rewrite'] };
const answer = (input) => new Response(JSON.stringify({ content: [{ type: 'tool_use', name: 'respond', input }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: 'tool_use' }), { status: 200, headers: { 'content-type': 'application/json' } });
function fakeFetch() {
  const calls = [];
  const f = async (url, init: any = {}) => { calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : undefined }); return answer({ posts: [] }); };
  f.calls = calls;
  return f;
}
const NOW = () => new Date('2026-11-20T10:00:00Z');
const VAULT = [{ id: 'fact-1', kind: 'fact', title: 'Round-ups', body: 'Every card payment is rounded up and the change goes to savings.', status: 'confirmed' }];
const draftInput = (over = {}) => ({ vault: VAULT, rules: openWorld(VAULT), period: '2026-12', count: 1, channels: ['instagram'], ...over });

// Runs fn with BRAND_DIR pointing at the demo pack, so a library that still read it would answer with the demo brand.
async function withDemoInEnv(fn) {
  const prev = process.env.BRAND_DIR;
  process.env.BRAND_DIR = 'brands/demo';
  try { return await fn(); } finally { if (prev === undefined) delete process.env.BRAND_DIR; else process.env.BRAND_DIR = prev; }
}

// A copy of the Pennyhive pack under out/ (inside the repository, ignored by git) with its own draft prompt.
async function withPennyhiveOverride(fn) {
  const dir = path.join(ROOT, 'out', `test-ai-brand-dir-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'brands/pennyhive/brand.json'), path.join(dir, 'brand.json'));
  fs.writeFileSync(path.join(dir, 'prompts', 'draft.md'), '<!-- version: draft-pennyhive-1 -->\nWrite like a friendly honeybee who keeps the books.\n');
  try { return await fn(path.relative(ROOT, dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const sentBrand = (call) => { const c = call.body.messages[0].content; return JSON.parse(c.slice(c.indexOf('{'))).brand; };

test('draftBatch sends the brand of the folder it is given, not the one BRAND_DIR names', () => withDemoInEnv(async () => {
  const f = fakeFetch();
  const ai = createAI({ providers: [anthropic], fetch: f, now: NOW, sleep: async () => {} });
  await ai.draftBatch(draftInput({ brandDir: 'brands/pennyhive' })).catch(() => {}); // the fake model drafts nothing; what was sent is what counts
  assert.ok(f.calls.length >= 1);
  assert.equal(sentBrand(f.calls[0]).name, 'Pennyhive');
  assert.equal(f.calls[0].body.system, loadPrompt('draft', { brandDir: 'brands/pennyhive' }).text, 'Pennyhive has no prompt of its own: the library prompt');
}));

test('draftBatch uses the prompt override of the brand folder it is given', () => withDemoInEnv(() => withPennyhiveOverride(async (brandDir) => {
  const f = fakeFetch();
  const ai = createAI({ providers: [anthropic], fetch: f, now: NOW, sleep: async () => {} });
  const r = await ai.draftBatch(draftInput({ brandDir })).catch((e) => e);
  assert.equal(sentBrand(f.calls[0]).name, 'Pennyhive');
  assert.equal(f.calls[0].body.system, 'Write like a friendly honeybee who keeps the books.');
  assert.equal(r.notes?.promptVersion, 'draft-pennyhive-1');
  // and the demo folder, in the same process, gets the library's own prompt and the demo brand
  const g = fakeFetch();
  await createAI({ providers: [anthropic], fetch: g, now: NOW, sleep: async () => {} }).draftBatch(draftInput({ brandDir: 'brands/demo' })).catch(() => {});
  assert.notEqual(sentBrand(g.calls[0]).name, 'Pennyhive');
  assert.notEqual(g.calls[0].body.system, f.calls[0].body.system);
})));

test('every task refuses to run without a brand folder, before any call is made', () => withDemoInEnv(async () => {
  const f = fakeFetch();
  const ai = createAI({ providers: [anthropic], search: { kind: 'brave', apiKey: `BRAVE-FAKE-${'0'.repeat(8)}` }, fetch: f, now: NOW, sleep: async () => {} });
  const image = { mediaType: 'image/png', data: Buffer.from('not really a png').toString('base64') };
  const calls = {
    draftBatch: () => ai.draftBatch(draftInput()),
    research: () => ai.research({ topics: ['savings'], vault: VAULT }),
    rewrite: () => ai.rewrite({ post: { id: 'p1', date: '2026-12-01', caption: 'Hello' }, instruction: 'Shorter', vault: VAULT, rules: openWorld(VAULT) }),
    analyseReference: () => ai.analyseReference({ image }),
    suggestBrandFromSite: () => ai.suggestBrandFromSite({ website: 'https://example.com' }),
    describePicture: () => ai.describePicture({ image }),
    findOccasions: () => ai.findOccasions({ country: 'IE', period: '2026-12' }),
    designBatch: () => ai.designBatch({ posts: [{ id: 'p1', design: { template: 'post', kind: 'statement', headline: 'Hi' } }] }),
  };
  for (const [name, call] of Object.entries(calls)) await assert.rejects(call(), (e: any) => e.code === 'config' && /brandDir is required/.test(e.message), name);
  assert.equal(f.calls.length, 0);
  await assert.rejects(ai.draftBatch(draftInput({ brandDir: '../outside' })), /inside the repository/);
  assert.throws(() => loadPrompt('draft'), /brandDir is required/);
}));
