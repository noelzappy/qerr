// node --test   A brand loaded without its logo (loadBrand withoutLogo, the web app's look samples for a company that has saved a brand but
// uploaded no logo yet): the page leaves the logo out, embeds no logo file, and the option is explicit and checked.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/core.ts';
import { loadBrand } from './lib/design/brand.ts';
import { buildPage } from './lib/design/page.ts';
import { preparePage } from './lib/design/render.ts';

const DEMO = 'brands/demo';
const b64 = (f: string) => fs.readFileSync(path.join(ROOT, DEMO, 'logos', f)).toString('base64');
// the demo pack draws with the shipped Clean look, whose logo sits at the top left
const pageOf = (brand) => {
  const { S, out } = preparePage(brand, { spec: { template: 'post', kind: 'statement', headline: 'Small steps add up' }, sizeName: 'feed' });
  return buildPage({ brand, size: S, ...out });
};

test('a brand loaded as it is draws its logo: the Clean look puts it on the page', () => {
  const html = pageOf(loadBrand({ dir: DEMO }));
  assert.match(html, /class="abs k-logo"/);
  assert.ok(html.includes(b64('logo-full.png')) || html.includes(b64('logo-mark.png')));
});

test('a brand loaded withoutLogo leaves the logo out of the page and embeds neither logo file', () => {
  const brand = loadBrand({ dir: DEMO, withoutLogo: true });
  assert.equal(brand.logos, null);
  assert.equal(brand.logoFullSrc, null);
  assert.equal(brand.logoMarkSrc, null);
  const html = pageOf(brand);
  assert.doesNotMatch(html, /class="abs k-logo"|class="logo-inv/);
  assert.ok(!html.includes(b64('logo-full.png')), 'the full logo is not embedded');
  assert.ok(!html.includes(b64('logo-mark.png')), 'the mark is not embedded');
  assert.match(html, /--logo-full:none/);
  // the rest of the brand is as loaded: its name, colours and fonts
  const whole = loadBrand({ dir: DEMO });
  assert.equal(brand.name, whole.name);
  assert.deepEqual(brand.grounds, whole.grounds);
  assert.deepEqual(brand.fontFaces, whole.fontFaces);
});

test('withoutLogo is an explicit true or false; anything else is refused', () => {
  assert.equal(loadBrand({ dir: DEMO, withoutLogo: false }).logoFullSrc, loadBrand({ dir: DEMO }).logoFullSrc);
  for (const bad of ['yes', 1, null, {}]) assert.throws(() => loadBrand({ dir: DEMO, withoutLogo: bad as never }), /withoutLogo must be true or false/, String(bad));
});
