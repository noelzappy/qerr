// node --test   (looks as data wired into the engine: shippedLooks(), validateBrand with brand.looks and style.direction, post designs held to a data
// look's kinds, variants and budgets, postKinds(brand). Pure: no Chrome.)
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { brandFile } from './lib/core.ts';
import { loadBrand, validateBrand } from './lib/design/brand.ts';
import { lookBrief, lookOfBrand, postKinds, shippedLooks } from './lib/design/directions/index.ts';
import { validateLook } from './lib/design/look.ts';
import { validateDesign } from './lib/design/spec.ts';
import { testBrandDir } from './testlib/brand.ts';

const raw = () => JSON.parse(fs.readFileSync(brandFile('brand.json'), 'utf8'));
const copyOf = (id, as) => ({ ...structuredClone(shippedLooks()[id]), id: as, origin: `copy:shipped:${id}` });

test('shippedLooks: retail, swiss, soft, bloom, clean, loud, ledger, studio, roast, plate and guide, validated, deep frozen, the same object every call', () => {
  const s = shippedLooks();
  assert.deepEqual(Object.keys(s), ['retail', 'swiss', 'soft', 'bloom', 'clean', 'loud', 'ledger', 'studio', 'roast', 'plate', 'guide']);
  assert.equal(shippedLooks(), s);
  for (const [id, look] of Object.entries<any>(s)) {
    assert.equal(look.id, id);
    assert.equal(look.origin, 'shipped');
    assert.equal(look.compositions.length, ({ soft: 11, clean: 10, bloom: 10, loud: 13, ledger: 12, studio: 17, roast: 12, plate: 10, guide: 10 })[id] ?? 9, 'nine compositions each; soft has eleven, clean and bloom ten, loud thirteen, ledger twelve, studio seventeen, roast twelve, plate and guide ten');
    assert.deepEqual(validateLook(look, id, { shipped: true }), []);
    assert.ok(Object.isFrozen(look) && Object.isFrozen(look.compositions) && Object.isFrozen(look.compositions[0].elements[0]));
    assert.throws(() => { look.compositions[0].name = 'x'; }, TypeError);
  }
});

test('validateBrand: brand.looks are checked in full, with the problems named by where they are; style.direction names one of the looks', () => {
  const b = raw(), own = copyOf('swiss', 'my-swiss');
  assert.deepEqual(validateBrand({ ...b, looks: [own], style: { ...b.style, direction: 'my-swiss' } }), []);
  // the code directions are gone: a shipped id the brand holds no copy of is not a look of the brand, nor is an id it does not hold
  for (const d of ['swiss', 'editorial', 'my-swiss']) assert.ok(validateBrand({ ...b, style: { ...b.style, direction: d } }).some((e) => /direction must name one of the brand's own looks/.test(e)), d);
  const bad = structuredClone(own);
  bad.compositions[2].elements[1].sizes = [100, 200];
  const errs = validateBrand({ ...b, looks: [own, bad].map((l, i) => ({ ...l, id: `l${i}` })) });
  assert.ok(errs.length && errs.every((e) => e.startsWith('brand.json: looks[1]')), errs.join('|'));
  assert.ok(validateBrand({ ...b, looks: [own, { ...own }] }).some((e) => /used by more than one look/.test(e)));
});

test('a post design is held to a data look: kind, variant and the budgets of the compositions', () => {
  const look = copyOf('swiss', 'my-swiss'), o = { look };
  const ok = (d, opts = o) => assert.deepEqual(validateDesign({ template: 'post', ...d }, 'd', opts), [], JSON.stringify(d));
  const refused = (d, re, opts: Record<string, any> = o) => assert.ok(validateDesign({ template: 'post', ...d }, 'd', opts).some((e) => re.test(e)), `${JSON.stringify(d).slice(0, 80)}: ${re}`);
  ok({ kind: 'statement', headline: 'Hello' });
  ok({ kind: 'list', headline: 'Three', items: ['a', 'b', 'c'] });
  ok({ kind: 'list', headline: 'Five', items: ['a', 'b', 'c', 'd', 'e'] });
  refused({ kind: 'list', headline: 'Two', items: ['a', 'b'] }, /draws 3 to 5 items/);
  refused({ kind: 'statement', headline: 'x', variant: 2 }, /2 statement variants/);
  refused({ kind: 'photo', headline: 'x'.repeat(60), image: 'a.jpg', variant: 0 }, /headline is 60 characters; the Swiss look draws it with up to 56/);
  refused({ kind: 'photo', headline: 'x'.repeat(60), image: 'a.jpg' }, /draws it with up to 56/);
  ok({ kind: 'photo', headline: 'x'.repeat(56), image: 'a.jpg' });
  ok({ kind: 'statement', headline: 'x'.repeat(70) }); // the Poster takes 70
  refused({ kind: 'nope', headline: 'x' }, /kind must be one of/);
  // a look with no composition of a kind refuses that kind
  const thin = { ...look, compositions: look.compositions.filter((c) => c.kind !== 'quote') };
  refused({ kind: 'quote', quote: 'Said' }, /has no quote composition/, { look: thin });
  // a direction that names none of the brand's looks draws nothing (the code directions are gone)
  for (const direction of ['my-swiss', 'retail']) refused({ kind: 'statement', headline: 'x' }, /names none of its looks/, { direction });
});

test('postKinds: the kinds, fields, budgets and variants of the brand\'s look', () => {
  const b = loadBrand({ dir: testBrandDir() });
  // a brand that names no look draws with the shipped Clean look
  const clean = postKinds({ ...b, style: { ...b.style, direction: undefined } });
  assert.deepEqual(Object.keys(clean), ['statement', 'figure', 'list', 'quote', 'photo', 'event', 'offer']);
  assert.deepEqual(clean.statement.variants.map((v) => v.name), lookBrief(shippedLooks().clean).kinds.statement.variants.map((v) => v.name));
  const own = copyOf('retail', 'my-retail');
  const data = postKinds({ ...b, looks: [own], style: { ...b.style, direction: 'my-retail' } });
  assert.deepEqual(Object.keys(data), ['statement', 'figure', 'list', 'quote', 'photo', 'event', 'offer']);
  assert.deepEqual(Object.keys(data.list), ['required', 'fields', 'variants']);
  const brief = lookBrief(own);
  for (const kind of Object.keys(data)) {
    assert.deepEqual(data[kind].variants.map((v) => v.name), brief.kinds[kind].variants.map((v) => v.name), kind);
    for (const [f, spec] of Object.entries<any>(data[kind].fields)) if (spec.budget !== undefined) assert.equal(spec.budget, Math.min(spec.max, ...brief.kinds[kind].variants.filter((v) => v.fields[f]).map((v) => v.fields[f].max ?? spec.max)), `${kind}.${f} budget`);
  }
  // the retail budgets: a figure's line under the number takes 125 characters, a quote 145
  assert.equal(data.figure.fields.sub.budget, 125);
  assert.equal(data.quote.fields.quote.budget, 145);
  // a direction that names none of the brand's looks draws nothing
  assert.deepEqual(postKinds({ ...b, style: { ...b.style, direction: 'retail' } }), {});
  assert.equal(lookOfBrand({ ...b, looks: [own], style: { direction: 'my-retail' } }), own);
  assert.equal(lookOfBrand({ ...b, looks: [own], style: { direction: 'retail' } }), null);
  assert.deepEqual(lookBrief(own).kinds.event.variants[0].fields.meta, { required: true, max: 40 });
});
