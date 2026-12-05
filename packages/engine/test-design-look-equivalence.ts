// node --test   (every shipped look against the page checks. Needs Google Chrome; skipped without it.)
// The code compositions the retail look replaced went with the classic templates, so the look is no longer compared with them; it is held, like every
// shipped look, to every check on the finished page.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadBrand } from './lib/design/brand.ts';
import { renderPost, shippedLooks } from './lib/design/directions/index.ts';
import { Browser, findChrome } from './lib/design/chrome.ts';
import { renderImage } from './lib/design/render.ts';
import { SIZES } from './lib/design/sizes.ts';
import { normaliseDesign } from './lib/design/spec.ts';
import { MINIMAL_CHECKED, NORMAL, STRESS, paletteBrand } from './testlib/retail-copy.ts';
import { MINIMAL as SWISS_MINIMAL, NORMAL as SWISS_NORMAL, STRESS as SWISS_STRESS } from './testlib/swiss-copy.ts';
import { MINIMAL as SOFT_MINIMAL, NORMAL as SOFT_NORMAL, STRESS as SOFT_STRESS } from './testlib/soft-copy.ts';
import { MINIMAL as BLOOM_MINIMAL, NORMAL as BLOOM_NORMAL, STRESS as BLOOM_STRESS } from './testlib/bloom-copy.ts';
import { MINIMAL as CLEAN_MINIMAL, NORMAL as CLEAN_NORMAL, STRESS as CLEAN_STRESS } from './testlib/clean-copy.ts';
import { MINIMAL as LOUD_MINIMAL, NORMAL as LOUD_NORMAL, STRESS as LOUD_STRESS } from './testlib/loud-copy.ts';
import { MINIMAL as LEDGER_MINIMAL, NORMAL as LEDGER_NORMAL, PICTURES as LEDGER_PICTURES, STRESS as LEDGER_STRESS } from './testlib/ledger-copy.ts';
import { MINIMAL as STUDIO_MINIMAL, NORMAL as STUDIO_NORMAL, STRESS as STUDIO_STRESS } from './testlib/studio-copy.ts';
import { MINIMAL as ROAST_MINIMAL, NORMAL as ROAST_NORMAL, STRESS as ROAST_STRESS } from './testlib/roast-copy.ts';
import { MINIMAL as PLATE_MINIMAL, NORMAL as PLATE_NORMAL, STRESS as PLATE_STRESS } from './testlib/plate-copy.ts';
import { MINIMAL as GUIDE_MINIMAL, NORMAL as GUIDE_NORMAL, STRESS as GUIDE_STRESS } from './testlib/guide-copy.ts';
import { testBrandDir } from './testlib/brand.ts';

const asCopy = (l) => ({ ...l, origin: `copy:shipped:${l.id}` });
const RETAIL = asCopy(shippedLooks().retail), SWISS = asCopy(shippedLooks().swiss), SOFT = asCopy(shippedLooks().soft), BLOOM = asCopy(shippedLooks().bloom), CLEAN = asCopy(shippedLooks().clean), LOUD = asCopy(shippedLooks().loud), LEDGER = asCopy(shippedLooks().ledger), STUDIO = asCopy(shippedLooks().studio), ROAST = asCopy(shippedLooks().roast), PLATE = asCopy(shippedLooks().plate), GUIDE = asCopy(shippedLooks().guide);
const COLOURS = {
  demo: {},
  dark: paletteBrand({ name: 'Night Kitchen', light: '#EFEAE0', ink: '#10151F', primary: '#1B2A41', gold: '#F2B84B', deep: '#8A5A00' }),
  pale: paletteBrand({ name: 'Pale Mill', light: '#F5F0E6', ink: '#2A2418', primary: '#9C3B16', gold: '#EADFC0', deep: '#9A7B2E' }),
};
const brandOf = (colours, look) => { const b = loadBrand({ dir: testBrandDir() }); return { ...b, ...COLOURS[colours], ...(look ? { looks: [look] } : {}), style: { ...b.style, ...(look ? { direction: look.id } : {}) } }; };
const chrome = findChrome();
const skip = chrome ? false : 'Google Chrome was not found';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-look-'));
let browser;
test.before(async () => { if (chrome) browser = await Browser.launch({ chromePath: chrome }); });
test.after(() => { browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// An offer without a picture draws no empty card where the picture would be (a big colour panel with nothing in it): the stamp is larger and
// centred with the sub line under it, and the page passes every check.
test('retail offer without a picture: no empty picture card, every check passed', { skip }, async () => {
  const spec = { template: 'post', kind: 'offer', variant: 0, name: 'no-picture', headline: 'Free for clubs *up to 20*', tag: 'Free', sub: 'No card needed.' };
  const brand = brandOf('demo', RETAIL);
  const { body } = renderPost(spec, { size: SIZES.feed, brand, image: () => '', imageSize: () => ({ w: 1, h: 1 }) });
  assert.doesNotMatch(body, /width:520px/, 'no picture card');
  assert.match(body, /k-shape-stamp/);
  await renderImage(browser, brand, { spec: normaliseDesign(spec), sizeName: 'feed', outFile: path.join(tmp, 'offer-no-picture.png') }, { tmpDir: tmp });
});

// The price tag with figures of five to eight characters and a unit (a real batch had "2,000" and "10,000" refused: the figure ran into the
// edge of its unit block): every check passes.
test('retail price tag: figures of five to eight characters with a unit pass every check', { skip }, async () => {
  for (const [big, unit] of [['2,000', 'members'], ['10,000', 'deposits a month'], ['100,000', 'savers'], ['€14.8M+', 'saved']]) {
    const spec = { template: 'post', kind: 'figure', variant: 0, name: 'figures', label: 'This year', big, unit, sub: 'Groups in twelve towns now keep their records in the app.' };
    try { await renderImage(browser, brandOf('demo', RETAIL), { spec: normaliseDesign(spec), sizeName: 'feed', outFile: path.join(tmp, 'figure.png') }, { tmpDir: tmp }); }
    catch (e) { assert.fail(`${big} ${unit}: ${e.message}`); }
  }
});

// Every shipped look, every one of its nine compositions, from sample, stress and minimal copy, in three sets of brand colours: every page passes the
// checks (fit, contrast, pixel size, emptiness, scale, levels, grid). The likeness of swiss to the prototype is judged by eye on the sheets
// (scripts/direction-sheet.ts --look ... --copy sample|stress|minimal).
const COPY = {
  retail: { sample: NORMAL, stress: STRESS, minimal: MINIMAL_CHECKED }, swiss: { sample: SWISS_NORMAL, stress: SWISS_STRESS, minimal: SWISS_MINIMAL },
  soft: { sample: SOFT_NORMAL, stress: SOFT_STRESS, minimal: SOFT_MINIMAL }, bloom: { sample: BLOOM_NORMAL, stress: BLOOM_STRESS, minimal: BLOOM_MINIMAL },
  clean: { sample: CLEAN_NORMAL, stress: CLEAN_STRESS, minimal: CLEAN_MINIMAL }, loud: { sample: LOUD_NORMAL, stress: LOUD_STRESS, minimal: LOUD_MINIMAL },
  ledger: { sample: LEDGER_NORMAL, stress: LEDGER_STRESS, minimal: LEDGER_MINIMAL }, studio: { sample: STUDIO_NORMAL, stress: STUDIO_STRESS, minimal: STUDIO_MINIMAL },
  roast: { sample: ROAST_NORMAL, stress: ROAST_STRESS, minimal: ROAST_MINIMAL }, plate: { sample: PLATE_NORMAL, stress: PLATE_STRESS, minimal: PLATE_MINIMAL },
  guide: { sample: GUIDE_NORMAL, stress: GUIDE_STRESS, minimal: GUIDE_MINIMAL },
};
// the picture a composition is given, where its copy names one (the ledger phone page takes the pre-framed phone capture)
const PICTURE = { ...LEDGER_PICTURES };
test('every shipped look passes every check, all 123 compositions from sample, stress and minimal copy, in three sets of brand colours', { skip }, async () => {
  assert.deepEqual(Object.keys(shippedLooks()).sort(), ['bloom', 'clean', 'guide', 'ledger', 'loud', 'plate', 'retail', 'roast', 'soft', 'studio', 'swiss'], 'a new shipped look is added here with its copy');
  let drawn = 0;
  for (const look of [RETAIL, SWISS, SOFT, BLOOM, CLEAN, LOUD, LEDGER, STUDIO, ROAST, PLATE, GUIDE]) {
    for (const [kind, versions] of Object.entries<any>(Object.groupBy<any, any>(look.compositions, (c) => c.kind))) {
      for (const [v, comp] of versions.entries()) {
        const id = `${look.id}/${kind}/${v}`;
        for (const copyName of ['sample', 'stress', 'minimal']) {
          for (const colours of Object.keys(COLOURS)) {
            const spec = { template: 'post', kind, variant: v, name: 'look-test', ...COPY[look.id][copyName][id], ...(comp.fields.image ? (PICTURE[id] ?? { image: 'design/assets/demo/object-jar.jpg' }) : {}) };
            try {
              await renderImage(browser, brandOf(colours, look), { spec: normaliseDesign(spec), sizeName: 'feed', outFile: path.join(tmp, `${look.id}-${kind}-${v}-${copyName}-${colours}.png`), folio: { n: 4, total: 12 } }, { tmpDir: tmp });
              drawn++;
            } catch (e) { assert.fail(`${id} (${comp.name}) ${copyName} ${colours}: ${e.message}`); }
          }
        }
      }
    }
  }
  assert.equal(drawn, 123 * 3 * 3);
});
