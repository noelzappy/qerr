// node --test   (the retail look as data, lib/design/looks/retail.look.json: pure, no Chrome. It validates as a shipped look, its
// brief matches the retail design it must reproduce (kinds, variants, names, fields, budgets), and the file holds no hex colour,
// no url(, no path and no markup.)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { lookBrief, validateLook } from './lib/design/look.ts';
import { POST_ITEMS } from './lib/design/post-spec.ts';

const FILE = new URL('./lib/design/looks/retail.look.json', import.meta.url);
const look = JSON.parse(fs.readFileSync(FILE, 'utf8'));
// What the retail look must draw: the kinds, variants, names, grounds, fields and budgets the retail design was written with (it
// was first a code direction, which this table was taken from when the code directions were removed), so the data cannot drift.
const RETAIL = {
  statement: [
    { name: 'Stack', ground: 'field', fields: ['label', 'headline', 'sub'], words: { label: 28, headline: 65, sub: 110 }, accepts: false },
    { name: 'Mantra', ground: 'field', fields: ['headline', 'sub'], words: { headline: 60, sub: 130 }, accepts: true },
  ],
  figure: [
    { name: 'Price tag', ground: 'field', fields: ['label', 'big', 'unit', 'sub'], words: { label: 28, big: 8, unit: 24, sub: 125 }, accepts: false },
  ],
  list: [
    { name: 'Blocks', ground: 'field', fields: ['label', 'headline', 'items'], words: { label: 28, headline: 44, items: 44 }, accepts: false },
  ],
  quote: [
    { name: 'Shout', ground: 'paper', fields: ['quote', 'by'], words: { quote: 145, by: 40 }, accepts: false },
  ],
  photo: [
    { name: 'Frame pop', ground: 'paper', fields: ['headline', 'sub', 'tag', 'image'], words: { headline: 68, sub: 120, tag: 16 }, accepts: false },
    { name: 'Seam', ground: 'field', fields: ['headline', 'sub', 'tag', 'image'], words: { headline: 66, sub: 130, tag: 16 }, accepts: false },
  ],
  event: [
    { name: 'Poster band', ground: 'paper', fields: ['headline', 'meta', 'sub', 'image'], words: { headline: 50, meta: 40, sub: 62 }, accepts: false },
  ],
  offer: [
    { name: 'Sticker', ground: 'paper', fields: ['headline', 'tag', 'sub', 'image'], words: { headline: 60, tag: 16, sub: 100 }, accepts: false },
  ],
};

test('the retail look validates as a shipped look, with no problem at all (fully strict: no allow-list)', () => {
  assert.deepEqual(validateLook(look, 'retail', { shipped: true }), []);
});

test('the brief lists all seven kinds, with the retail design\'s variants, names and budgets', () => {
  const brief = lookBrief(look);
  assert.deepEqual(Object.keys(brief.kinds).sort(), ['event', 'figure', 'list', 'offer', 'photo', 'quote', 'statement']);
  for (const [kind, variants] of Object.entries(RETAIL)) {
    const got = brief.kinds[kind].variants;
    assert.equal(got.length, variants.length, `${kind}: variant count`);
    variants.forEach((c, i) => {
      const v = got[i], where = `${kind}/${i}`;
      assert.equal(v.name, c.name, `${where}: name`);
      assert.deepEqual(Object.keys(v.fields).sort(), [...c.fields].sort(), `${where}: fields`);
      for (const f of c.fields) {
        if (f === 'image') continue;
        if (f === 'items') { assert.equal(v.fields.items.max <= POST_ITEMS.max && v.fields.items.min >= POST_ITEMS.min, true, `${where}: items count`); assert.equal(c.words.items, POST_ITEMS.chars, `${where}: item characters`); continue; }
        assert.equal(v.fields[f].max, c.words[f], `${where}: budget of ${f}`);
      }
      assert.equal(v.accepts.length > 0, c.accepts, `${where}: accepts rule`);
      assert.ok(v.describe.length > 0 && v.describe.length <= 300, `${where}: describe`);
    });
  }
  assert.deepEqual(brief.kinds.statement.variants[1].accepts, [{ field: 'headline', part: 'pre', maxChars: 22 }]);
});

test('the grounds of the compositions match the retail design', () => {
  const grounds = {};
  for (const c of look.compositions) (grounds[c.kind] ??= []).push(c.ground);
  for (const [kind, variants] of Object.entries(RETAIL)) assert.deepEqual(grounds[kind], variants.map((c) => c.ground), kind);
});

test('the file holds no hex colour, url(, path or markup', () => {
  const strings = [];
  const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { strings.push(k); walk(x); } };
  walk(look);
  assert.ok(strings.length > 100);
  for (const s of strings) {
    assert.doesNotMatch(s, /#[0-9a-f]{3,8}/i, `hex colour in ${JSON.stringify(s)}`);
    assert.doesNotMatch(s, /url\(/i, `url( in ${JSON.stringify(s)}`);
    assert.doesNotMatch(s, /\//, `path in ${JSON.stringify(s)}`);
    assert.doesNotMatch(s, /</, `markup in ${JSON.stringify(s)}`);
  }
});
