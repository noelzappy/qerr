// The look renderer: draws a look with the engine (packages/engine: renderImage under the one Chrome) for the Looks pages.
//
//   preview            one picture per kind (the first design of the kind, sample copy), cached by look hash + brand hash
//   previewComposition one design of a look, a draft swapped in, with sample, stress or minimal copy, and the rectangle of every
//                      element that has an address (postMetrics().els); nothing is cached (drafts change at every key)
//   gate               every given design drawn with sample, stress and minimal copy; one check per scenario
//   designSamples      every design of one kind (sample copy), for the post editor's Design thumbnails; cached like preview
//
// Every Chrome run goes through the render queue (render-queue.ts): class `preview` (a newer request from the same person for the same
// look replaces one still waiting) or `gate`, and under the engine's single Chrome lock. The brand is the company's own (its folder
// from brandDirFor: its colours, fonts and logo), with the look given in place of its active one. A look and its text are data: the
// engine validates the look (resolveLook) and the design (validateDesign) and builds the page; nothing here writes markup. The brand
// graphics a design places are found in the vault and copied into the run before Chrome starts (design-images.ts loadGraphics); the files of
// a template pack the look names (pack:<sha256>) are read from storage, checked against their sha and copied into the run's own pack-files
// folder, which the brand in memory lists as its packFiles (pack-files.ts), whether or not the look is the company's active one.
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import type { Deps } from '../deps.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { engineImport } from '../engine/root.js';
import { describeError, logger } from '../log.js';
import { brandDirFor } from './brand-settings.js';
import { loadGraphics, type SpecGraphic } from './design-images.js';
import { PackFileRefused, packFilesForLook, writePackFiles } from './pack-files.js';
import { ATTEMPTS, copyFor, SAMPLE_PICTURES, type CopyScenario } from './look-copy.js';
import {
  lookEngine, setLookRenderer, type CompositionPreview, type CompositionPreviewRequest, type CompositionRect, type GateCheck, type GateRenderRequest,
  type DesignSample, type DesignSamplesRequest, type LookBrief, type LookRenderer, type PreviewRequest, type PreviewSample,
} from './looks.js';
import { submit } from './render-queue.js';
import { BUSY_MESSAGE } from './render-limit.js';
import { dbFor, type CompanyScope } from '../scope.js';

// A failure that says nothing about the look (Chrome, an unexpected error, storage or its settings not answering) is never kept in the
// preview cache: the next preview tries again.
const PASSING = /unexpected error|could not be started|not installed|cannot be read from storage|Storage is not set up/;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

interface EngineBrandMod { loadBrand(o: { root: string; file: string; withoutLogo?: boolean }): Json & { style: Json } }
interface EngineChrome { Browser: { launch(o: { chromePath?: string | null }): Promise<{ close(): void }> }; findChrome(): string | null; NO_CHROME: string }
interface EngineRenderMod {
  renderImage(browser: unknown, brand: Json, job: { spec: Json; sizeName: string; outFile: string }, o: { tmpDir: string; quality?: number }): Promise<{ warnings: string[]; notes: string[]; post?: { variant: number; fellBackFrom?: string | null }; els?: Array<{ el: string; x0: number; y0: number; x1: number; y1: number }> }>;
  DesignError: new (...a: never[]) => Error;
}
interface EngineSpecMod { normaliseDesign(d: Json): Json; validateDesign(d: Json, where: string, o: { look?: Json; emoji?: boolean; packFiles?: unknown }): string[] }
interface EngineLooks { lookHash(look: unknown): string }
interface EngineLookGraphics {
  compositionGraphicRefs(comp: unknown): string[];
  lookCompositionGraphics(look: unknown, kind: string, index: number): { kind: string; variant: number; name: string; refs: string[] } | null;
}

const modules = (): Promise<{ brand: EngineBrandMod; chrome: EngineChrome; render: EngineRenderMod; spec: EngineSpecMod }> =>
  Promise.all([engineImport<EngineBrandMod>('design/brand'), engineImport<EngineChrome>('design/chrome'), engineImport<EngineRenderMod>('design/render'), engineImport<EngineSpecMod>('design/spec')])
    .then(([brand, chrome, render, spec]) => ({ brand, chrome, render, spec }));

// ---- limits ----------------------------------------------------------------------------------------------------------------

// The sample cache: at most this many pictures per company (one whole library of the starter pack, about 77, with room for the company's
// In use, setup and look pages), and at most this many bytes in all (a picture is a few hundred KB at most).
export const SAMPLE_CACHE_PER_COMPANY = 160;
export const SAMPLE_CACHE_BYTES = 192 * 1024 * 1024;
export const PREVIEW_WAIT_MS = 60_000;       // a preview that waits longer than this in the queue is dropped
export const GATE_WAIT_MS = 5 * 60_000;      // a gate that waits longer than this in the queue is dropped
export const GATE_RUN_MS = 150_000;          // once running, a gate stops starting new pictures after this long
const JPEG_QUALITY = 80;

// ---- the brand ---------------------------------------------------------------------------------------------------------------

// A hash of what a brand's look of a page depends on: the brand file without its looks and direction (the folder name in its paths
// is replaced), and the files of the pack (logos, fonts). Memoised by folder: a folder never changes once written.
const brandKeys = new Map<string, string>();
function brandKeyOf(root: string, dir: string): string {
  const hit = brandKeys.get(dir);
  if (hit) return hit;
  const abs = path.join(root, dir);
  const raw = JSON.parse(fs.readFileSync(path.join(abs, 'brand.json'), 'utf8')) as Json;
  delete raw.looks;
  if (isObj(raw.style)) delete raw.style.direction;
  const h = createHash('sha256').update(JSON.stringify(raw).split(path.basename(dir)).join('PACK'));
  const walk = (d: string, depth: number) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(f, depth + 1);
      else if (e.isFile() && e.name !== 'brand.json') h.update(path.relative(abs, f)).update(fs.readFileSync(f));
    }
  };
  walk(abs, 0);
  const key = h.digest('hex').slice(0, 20);
  if (brandKeys.size >= 16) brandKeys.clear();
  brandKeys.set(dir, key);
  return key;
}

// The warning on every sample drawn for a company that has saved a brand but uploaded no logo yet.
export const NO_LOGO_WARNING = 'The brand has no logo yet, so the samples are drawn without one (Settings, Brand)';

interface BrandForLook { brand: Json; key: string; logoLeftOut: boolean }
type BrandUse = 'samples' | 'gate';
// The company's brand with `look` as its design direction. A shipped look is drawn as a copy of itself, as a brand carries it.
// A company that saved a brand but uploaded no logo yet: its folder carries the demo pack's logos only to stay valid, so its samples
// (`samples`: previews, the setup and Templates strips, the post editor's designs, a draft's and a pack's tries) are drawn with no logo at
// all (the engine's loadBrand withoutLogo: the look's logo is left out of the page and every check runs on the page as drawn). The gate
// (`gate`) keeps the stand-in: it shows no picture, and its checks then measure the page with a logo in the look's corner, as a post will be
// drawn once the company's own logo is uploaded.
// `use` is required, and checked: a caller that does not say gets an error, never the brand without its logo.
async function brandFor(scope: CompanyScope, deps: Deps, look: Json, use: BrandUse): Promise<BrandForLook> {
  if (use !== 'samples' && use !== 'gate') throw new Error('look renderer: say whether the brand is for samples or the gate');
  const { brand: eb } = await modules();
  const engine = await pipelineEngine();
  const state = await brandDirFor(deps, scope);
  const logoLeftOut = state.logosMissing && use === 'samples';
  const base = eb.loadBrand({ root: engine.root, file: path.join(engine.root, state.dir, 'brand.json'), ...(logoLeftOut ? { withoutLogo: true } : {}) });
  const own = look.origin === 'shipped' ? { ...look, origin: `copy:shipped:${String(look.id)}` } : look;
  return { brand: { ...base, looks: [own], style: { ...base.style, direction: String(look.id) } }, key: brandKeyOf(engine.root, state.dir), logoLeftOut };
}
// For the tests: the brand a sample (or the gate) of `look` is drawn with for this company.
export const brandForLook = (scope: CompanyScope, deps: Deps, look: Json, use: BrandUse): Promise<Json> => brandFor(scope, deps, look, use).then((b) => b.brand);

// ---- drawing -----------------------------------------------------------------------------------------------------------------

// `fill`: the share of each field's stated limit the copy used (the stress copy may have to give some up)
export interface Drawn { ok: boolean; image?: string; warnings: string[]; error?: string; rects: CompositionRect[]; busy?: boolean; fill?: number }
// `anyVariant`: when this design cannot be drawn, the next design of the kind is tried (the strips: every kind gets a picture if any design can)
interface DrawJob { kind: string; index: number; scenario: CopyScenario; anyVariant?: boolean }

const BUSY = /another design run is already using chrome/i;
// Why a queued picture was not drawn: the queue was full (RENDER_QUEUE_MAX), or its turn came too late.
const waitError = (status: 'expired' | 'busy'): string => (status === 'busy' ? BUSY_MESSAGE : 'The picture waited too long for its turn. Try again');

// Draws each job with ONE Chrome. `stop()` (checked before each picture) ends the run early: the rest are `skipped`.
// `packVersionId`: the pack version the look came from; the files the look names are copied from it into this run (none for any other look).
async function drawJobs(scope: CompanyScope, deps: Deps, look: Json, jobs: DrawJob[], opts: { withRects: boolean; stop?: () => boolean; packVersionId?: string | null } & ({ brand: BrandForLook } | { use: BrandUse })): Promise<Array<Drawn | null>> {
  const { chrome, render, spec } = await modules();
  const engine = await pipelineEngine();
  let bl = 'brand' in opts ? opts.brand : await brandFor(scope, deps, look, opts.use);
  const eng = (await lookEngine()) as unknown as { lookBrief(l: unknown): LookBrief } & EngineLookGraphics;
  const briefs = eng.lookBrief(look);
  const runDir = path.join(engine.root, 'out', 'look-render', randomUUID());
  const out: Array<Drawn | null> = jobs.map(() => null);
  let browser: { close(): void } | null = null;
  // The brand graphics and cut-outs a design places, from the vault, copied into this run once per design (graphicsFor)
  const placed = new Map<string, Promise<{ graphics: SpecGraphic[] } | { error: string }>>();
  const graphicsFor = (kind: string, index: number) => {
    const key = `${kind}/${index}`;
    if (!placed.has(key)) {
      placed.set(key, (async () => {
        const need = eng.lookCompositionGraphics(look, kind, index);
        if (!need?.refs.length) return { graphics: [] };
        const r = await loadGraphics(scope, deps, [{ page: null, ...need }], { runDir, start: 1000 * placed.size });
        return r.problems.length ? { error: r.problems.join('; ').slice(0, 600) } : { graphics: r.lists[0] ?? [] };
      })());
    }
    return placed.get(key)!;
  };
  const refused = (error: string): Drawn => ({ ok: false, warnings: [], rects: [], error });
  try {
    fs.mkdirSync(runDir, { recursive: true });
    // The look's own pack files, in this run only: the brand in memory lists exactly these (the company folder's, for its active look, are left
    // out). A file that cannot be brought in refuses every picture before any Chrome is started, naming the pack, never a storage key.
    try {
      const packFiles = writePackFiles(engine.root, path.join(runDir, 'pack-files'), await packFilesForLook(deps, opts.packVersionId, look));
      const { packFiles: _company, ...rest } = bl.brand;
      bl = { ...bl, brand: packFiles.length ? { ...rest, packFiles } : rest };
    } catch (e) {
      if (e instanceof PackFileRefused) return jobs.map(() => refused(e.message));
      throw e;
    }
    // a design whose graphic cannot be found is refused before any Chrome is started
    const early: Array<Drawn | null> = [];
    for (const job of jobs) { const g = await graphicsFor(job.kind, job.index); early.push('error' in g ? refused(g.error) : null); }
    const chromePath = chrome.findChrome();
    if (!chromePath) return jobs.map((_, n) => early[n] ?? refused('Chrome is not installed on this server, so pictures cannot be drawn'));
    renderStats.runs++;
    try { browser = await chrome.Browser.launch({ chromePath }); } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      return jobs.map((_, n) => early[n] ?? { ok: false, busy: BUSY.test(msg), warnings: [], rects: [], error: BUSY.test(msg) ? 'Another picture is being drawn right now. Try again in a moment' : 'Chrome could not be started on this server' });
    }
    const drawAt = async (job: DrawJob, file: string): Promise<Drawn> => {
      const g = await graphicsFor(job.kind, job.index);
      if ('error' in g) return refused(g.error);
      return drawOne(chrome, render, spec, browser!, bl, briefs, look, job, file, engine.root, opts.withRects, g.graphics);
    };
    for (const [n, job] of jobs.entries()) {
      if (opts.stop?.()) break;
      const file = path.join(runDir, `${n}.jpg`);
      let d = await drawAt(job, file);
      if (!d.ok && job.anyVariant) {
        const variants = briefs.kinds[job.kind]?.variants ?? [];
        const first = d;
        for (const v of variants) {
          if (v.index === job.index) continue;
          const alt = await drawAt({ ...job, index: v.index }, file);
          if (alt.ok) { d = { ...alt, warnings: [`Shown with the design "${v.name}": "${variants.find((x) => x.index === job.index)?.name ?? 'the first'}" could not be drawn with this brand`, ...alt.warnings] }; break; }
        }
        // none could: say why, shortly, for the tile's tooltip
        if (!d.ok) d = { ...first, error: `${variants.length > 1 ? `No ${job.kind} design of this look can be drawn with this brand. ` : 'This design cannot be drawn with this brand. '}${first.error ?? ''}`.replace(/The text does not fit the post at the smallest size allowed \(82% of the designed size\): /, 'Text does not fit: ').slice(0, 300) };
      }
      out[n] = d;
    }
  } catch (err) {
    logger.error('look.render_failed', describeError(err));
    return jobs.map((_, n) => out[n] ?? { ok: false, warnings: [], rects: [], error: 'The picture could not be drawn because of an unexpected error' });
  } finally {
    browser?.close();
    fs.rmSync(runDir, { recursive: true, force: true });
    fs.rmSync(path.join(engine.root, 'out', 'design-tmp'), { recursive: true, force: true });
  }
  return out;
}

// The copy the engine's own sheets draw the shipped looks with (testlib/retail-copy.ts, swiss-copy.ts: NORMAL, STRESS, MINIMAL_CHECKED, keyed
// "<look>/<kind>/<variant>"), used only for a design of a shipped look, or a copy of one, that the generated copy cannot satisfy with this brand.
const curated = new Map<string, Promise<Record<string, Json>>>();
// the file of that copy, by the look's id (engine-import.spec.ts holds it to an existing file: a failed import below counts as no copy)
export const curatedCopyFile = (root: string, shipped: string) => path.join(root, 'packages', 'engine', 'testlib', `${shipped}-copy.ts`);
async function curatedCopy(root: string, look: Json, scenario: CopyScenario, kind: string, index: number): Promise<Json | null> {
  const origin = String(look.origin ?? '');
  const shipped = origin === 'shipped' ? String(look.id) : /^copy:shipped:([a-z0-9-]+)$/.exec(origin)?.[1];
  if (!shipped || !/^(retail|swiss)$/.test(shipped)) return null;
  const key = `${shipped}|${scenario}`;
  if (!curated.has(key)) {
    curated.set(key, import(/* @vite-ignore */ pathToFileURL(curatedCopyFile(root, shipped)).href)
      .then((m: Record<string, Record<string, Json>>) => (scenario === 'minimal' ? m.MINIMAL_CHECKED ?? m.MINIMAL : scenario === 'stress' ? m.STRESS : m.NORMAL) ?? {}).catch(() => ({})));
  }
  const entry = (await curated.get(key)!)[`${shipped}/${kind}/${index}`];
  return entry ? { ...entry } : null;
}

const withNoLogo = (bl: BrandForLook, warnings: string[]): string[] => [...new Set([...warnings, ...(bl.logoLeftOut ? [NO_LOGO_WARNING] : [])])];

async function drawOne(
  _chrome: EngineChrome, render: EngineRenderMod, spec: EngineSpecMod, browser: { close(): void }, bl: BrandForLook, briefs: LookBrief, look: Json,
  job: DrawJob, file: string, root: string, withRects: boolean, graphics: SpecGraphic[],
): Promise<Drawn> {
  const placed = graphics.length ? { graphics } : {};
  const variant = briefs.kinds[job.kind]?.variants.find((v) => v.index === job.index);
  if (!variant) return { ok: false, warnings: [], rects: [], error: `The look has no ${job.kind} design number ${job.index + 1}` };
  const attempts = ATTEMPTS[job.scenario];
  let last: Drawn = { ok: false, warnings: [], rects: [], error: 'Not drawn' };
  for (const a of attempts) {
    const design: Json = { template: 'post', kind: job.kind, variant: job.index, name: `look-${job.scenario}`, ...copyFor(job.kind, variant, job.scenario, a), ...placed };
    const problems = spec.validateDesign(design, 'design', { look, emoji: (bl.brand as Json).emoji === true, packFiles: (bl.brand as Json).packFiles });
    if (problems.length) { last = { ok: false, warnings: [], rects: [], error: problems.slice(0, 3).join('; ').slice(0, 400) }; continue; }
    try {
      const r = await render.renderImage(browser, bl.brand, { spec: spec.normaliseDesign(design), sizeName: 'feed', outFile: file }, { tmpDir: path.join(root, 'out', 'design-tmp'), quality: JPEG_QUALITY });
      if (r.post && (r.post.fellBackFrom || r.post.variant !== job.index)) {
        last = { ok: false, warnings: [], rects: [], error: `The ${job.scenario} copy was not taken by this design, so another was used instead` };
        continue;
      }
      const image = `data:image/jpeg;base64,${fs.readFileSync(file).toString('base64')}`;
      fs.rmSync(file, { force: true });
      const rects: CompositionRect[] = withRects ? (r.els ?? []).map((e) => ({ el: e.el, x: Math.round(e.x0 * 10) / 10, y: Math.round(e.y0 * 10) / 10, w: Math.round((e.x1 - e.x0) * 10) / 10, h: Math.round((e.y1 - e.y0) * 10) / 10 })) : [];
      return { ok: true, fill: a.fill, image, warnings: withNoLogo(bl, r.warnings), rects };
    } catch (e) {
      if (e instanceof render.DesignError) {
        // The engine's refusal of this copy (it does not fit, an empty area, a rule of the design): the next, shorter or fuller, attempt is tried.
        last = { ok: false, warnings: [], rects: [], error: String((e as Error).message).slice(0, 400) };
        continue;
      }
      throw e;
    }
  }
  // the generated copy could not be drawn: the engine's own copy for this design, if it has one
  if (!last.ok) {
    const own = await curatedCopy(root, look, job.scenario, job.kind, job.index);
    if (own) {
      const withPicture = Object.hasOwn(variant.fields, 'image') ? { image: SAMPLE_PICTURES[job.kind] ?? 'design/assets/demo/object-jar.jpg' } : {};
      const design: Json = { template: 'post', kind: job.kind, variant: job.index, name: `look-${job.scenario}`, ...own, ...withPicture, ...placed };
      if (!spec.validateDesign(design, 'design', { look, emoji: (bl.brand as Json).emoji === true, packFiles: (bl.brand as Json).packFiles }).length) {
        try {
          const r = await render.renderImage(browser, bl.brand, { spec: spec.normaliseDesign(design), sizeName: 'feed', outFile: file }, { tmpDir: path.join(root, 'out', 'design-tmp'), quality: JPEG_QUALITY });
          const image = `data:image/jpeg;base64,${fs.readFileSync(file).toString('base64')}`;
          fs.rmSync(file, { force: true });
          const rects: CompositionRect[] = withRects ? (r.els ?? []).map((e) => ({ el: e.el, x: Math.round(e.x0 * 10) / 10, y: Math.round(e.y0 * 10) / 10, w: Math.round((e.x1 - e.x0) * 10) / 10, h: Math.round((e.y1 - e.y0) * 10) / 10 })) : [];
          return { ok: true, image, warnings: withNoLogo(bl, r.warnings), rects };
        } catch (e) { if (!(e instanceof render.DesignError)) throw e; }
      }
    }
  }
  return last;
}

// ---- the samples cache -------------------------------------------------------------------------------------------------------

// What a look's pictures depend on in the vault: the state of every brand graphic its designs place (found, deleted, its role, its file),
// so a sample drawn before a graphic was changed, removed or given its file is not shown again. '' when the look places none.
async function graphicsKey(scope: CompanyScope, deps: Deps, look: Json): Promise<string> {
  const eng = (await lookEngine()) as unknown as EngineLookGraphics;
  const refs = [...new Set((Array.isArray(look.compositions) ? look.compositions : []).flatMap((c) => eng.compositionGraphicRefs(c)))].sort();
  if (!refs.length) return '';
  const items = await dbFor(deps, scope).vaultItem.findMany({
    where: { id: { in: refs } }, orderBy: { id: 'asc' },
    select: { id: true, companyId: true, kind: true, role: true, tintable: true, fileKey: true, contentType: true, deletedAt: true, updatedAt: true },
  });
  return createHash('sha256').update(JSON.stringify([refs, items])).digest('hex').slice(0, 16);
}

// An in-memory LRU of sample pictures by company + look hash + brand hash + kind (one company never gets a picture another drew). Only
// drawings that finished (a picture, or the engine's own refusal of the look) are kept; a busy or broken Chrome is not. Bounded per company
// (`perCompany` pictures: one company's oldest goes when it has more) and in bytes (`maxBytes`: the oldest picture of the company holding
// the most bytes goes first), so one company browsing a whole library never pushes the others' pictures out.
export function createSampleCache(opts: { perCompany: number; maxBytes: number }) {
  const entries = new Map<string, { d: Drawn; bytes: number }>();
  const per = new Map<string, { count: number; bytes: number }>();
  let total = 0;
  const companyOf = (k: string) => k.slice(0, k.indexOf('|'));
  const sizeOf = (d: Drawn) => (d.image?.length ?? 0) + (d.error?.length ?? 0) + 256;
  const drop = (k: string) => {
    const e = entries.get(k);
    if (!e) return;
    entries.delete(k);
    total -= e.bytes;
    const c = per.get(companyOf(k))!;
    c.count--; c.bytes -= e.bytes;
    if (!c.count) per.delete(companyOf(k));
  };
  const oldestOf = (company: string): string | undefined => { for (const k of entries.keys()) if (companyOf(k) === company) return k; return undefined; };
  return {
    get(k: string): Drawn | undefined {
      const e = entries.get(k);
      if (!e) return undefined;
      entries.delete(k); entries.set(k, e);
      return e.d;
    },
    put(k: string, d: Drawn): void {
      drop(k);
      const company = companyOf(k), bytes = sizeOf(d);
      entries.set(k, { d, bytes });
      total += bytes;
      const c = per.get(company) ?? { count: 0, bytes: 0 };
      c.count++; c.bytes += bytes;
      per.set(company, c);
      while ((per.get(company)?.count ?? 0) > opts.perCompany) drop(oldestOf(company)!);
      while (total > opts.maxBytes && entries.size > 1) {
        let biggest = company, most = -1;
        for (const [id, x] of per) if (x.bytes > most) { biggest = id; most = x.bytes; }
        drop(oldestOf(biggest)!);
      }
    },
    size: (): number => entries.size,
    bytes: (): number => total,
    clear: (): void => { entries.clear(); per.clear(); total = 0; },
  };
}
const cache = createSampleCache({ perCompany: SAMPLE_CACHE_PER_COMPANY, maxBytes: SAMPLE_CACHE_BYTES });
export const sampleCacheSize = (): number => cache.size();
// How many Chrome runs the renderer started (tests: a cached picture starts none).
export const renderStats = { runs: 0 };
export const clearSampleCache = (): void => cache.clear();
const cacheGet = (k: string): Drawn | undefined => cache.get(k);
const cachePut = (k: string, v: Drawn): void => cache.put(k, v);

// ---- the renderer ------------------------------------------------------------------------------------------------------------

export function createLookRenderer(deps: Deps): LookRenderer {
  const lookId = (look: Json) => String(look.id ?? 'look');
  const who = (userId: string | undefined) => userId ?? 'anyone';

  return {
    async preview(req: PreviewRequest) {
      const eng = (await lookEngine()) as unknown as EngineLooks & { lookBrief(l: unknown): LookBrief };
      const hash = eng.lookHash(req.look);
      const briefs = eng.lookBrief(req.look);
      const kinds = req.kinds.filter((k) => briefs.kinds[k]?.variants.length);
      const samples = new Map<string, PreviewSample>();
      const bl = await brandFor(req.scope, deps, req.look, 'samples');
      const gk = await graphicsKey(req.scope, deps, req.look);
      const keyOf = (k: string) => `${req.scope.companyId}|${hash}|${bl.key}|${gk}|${k}`;
      const todo: string[] = [];
      for (const k of kinds) {
        const hit = cacheGet(keyOf(k));
        if (hit) samples.set(k, { kind: k, ok: hit.ok, ...(hit.image ? { image: hit.image } : {}), ...(hit.error ? { error: hit.error } : {}), warnings: hit.warnings });
        else todo.push(k);
      }
      if (todo.length) {
        const run = await submit({ companyId: req.scope.companyId, class: 'preview', supersedeKey: `samples:${who(req.userId)}:${lookId(req.look)}`, deadline: Date.now() + PREVIEW_WAIT_MS },
          () => drawJobs(req.scope, deps, req.look, todo.map((kind) => ({ kind, index: 0, scenario: 'sample' as const, anyVariant: true })), { withRects: false, brand: bl, packVersionId: req.packVersionId }));
        if (run.status === 'superseded') return { samples: [], superseded: true };
        if (run.status !== 'done') {
          for (const k of todo) samples.set(k, { kind: k, ok: false, error: waitError(run.status), warnings: [] });
        } else {
          todo.forEach((k, n) => {
            const d = run.value[n] ?? { ok: false, warnings: [], rects: [], error: 'Not drawn' };
            if (!d.busy && !PASSING.test(d.error ?? '')) cachePut(keyOf(k), d);
            samples.set(k, { kind: k, ok: d.ok, ...(d.image ? { image: d.image } : {}), ...(d.error ? { error: d.error } : {}), warnings: d.warnings });
          });
        }
      }
      return { samples: kinds.map((k) => samples.get(k)!).filter(Boolean) };
    },

    async designSamples(req: DesignSamplesRequest) {
      const eng = (await lookEngine()) as unknown as EngineLooks & { lookBrief(l: unknown): LookBrief };
      const hash = eng.lookHash(req.look);
      const count = eng.lookBrief(req.look).kinds[req.kind]?.variants.length ?? 0;
      if (!count) return { designs: [] };
      const bl = await brandFor(req.scope, deps, req.look, 'samples');
      const gk = await graphicsKey(req.scope, deps, req.look);
      const keyOf = (i: number) => `${req.scope.companyId}|${hash}|${bl.key}|${gk}|${req.kind}#${i}`;
      const got = new Map<number, DesignSample>();
      const todo: number[] = [];
      for (let i = 0; i < count; i++) {
        const hit = cacheGet(keyOf(i));
        if (hit) got.set(i, { index: i, ok: hit.ok, ...(hit.image ? { image: hit.image } : {}), ...(hit.error ? { error: hit.error } : {}) });
        else todo.push(i);
      }
      if (todo.length) {
        const run = await submit({ companyId: req.scope.companyId, class: 'preview', supersedeKey: `designs:${who(req.userId)}:${lookId(req.look)}:${req.kind}`, deadline: Date.now() + PREVIEW_WAIT_MS },
          () => drawJobs(req.scope, deps, req.look, todo.map((index) => ({ kind: req.kind, index, scenario: 'sample' as const })), { withRects: false, brand: bl, packVersionId: req.packVersionId }));
        if (run.status === 'superseded') return { designs: [], superseded: true };
        todo.forEach((i, n) => {
          if (run.status !== 'done') { got.set(i, { index: i, ok: false, error: waitError(run.status) }); return; }
          const d = run.value[n] ?? { ok: false, warnings: [], rects: [], error: 'Not drawn' };
          if (!d.busy && !PASSING.test(d.error ?? '')) cachePut(keyOf(i), d);
          got.set(i, { index: i, ok: d.ok, ...(d.image ? { image: d.image } : {}), ...(d.error ? { error: d.error } : {}) });
        });
      }
      return { designs: [...got.values()].sort((a, b) => a.index - b.index), ...(bl.logoLeftOut ? { notice: NO_LOGO_WARNING } : {}) };
    },

    async previewComposition(req: CompositionPreviewRequest): Promise<CompositionPreview> {
      const run = await submit({ companyId: req.scope.companyId, class: 'preview', supersedeKey: `design:${who(req.userId)}:${lookId(req.look)}`, deadline: Date.now() + PREVIEW_WAIT_MS },
        () => drawJobs(req.scope, deps, req.look, [{ kind: req.kind, index: req.index, scenario: req.scenario }], { withRects: req.withRects, packVersionId: req.packVersionId, use: 'samples' }));
      if (run.status === 'superseded') return { superseded: true };
      if (run.status !== 'done') return { error: waitError(run.status) };
      const d = run.value[0];
      if (!d) return { error: 'Not drawn' };
      return d.ok ? { image: d.image, rects: d.rects, warnings: d.warnings } : { error: d.error ?? 'The design could not be drawn', warnings: d.warnings };
    },

    async gate(req: GateRenderRequest): Promise<GateCheck[][]> {
      const scenarios: CopyScenario[] = ['sample', 'stress', 'minimal'];
      const jobs = req.targets.flatMap((t) => scenarios.map((scenario) => ({ kind: t.kind, index: t.index, scenario })));
      const unfinished = (why: string): GateCheck[][] => req.targets.map(() => scenarios.map((s) => ({ name: `render:${s}`, passed: false, message: why })));
      const startedAt = Date.now();
      const run = await submit({ companyId: req.scope.companyId, class: 'gate', supersedeKey: `gate:${who(req.userId)}:${lookId(req.look)}`, deadline: startedAt + GATE_WAIT_MS },
        () => { const t0 = Date.now(); return drawJobs(req.scope, deps, req.look, jobs, { withRects: false, stop: () => Date.now() - t0 > GATE_RUN_MS, packVersionId: req.packVersionId, use: 'gate' }); });
      if (run.status === 'superseded') return unfinished('A newer check of this look replaced this one');
      if (run.status === 'busy') return unfinished('The server is busy drawing other pictures. Run the checks again in a moment');
      if (run.status !== 'done') return unfinished('The checks waited too long for their turn. Run them again');
      return req.targets.map((_, i) => scenarios.map((s, j): GateCheck => {
        const d = run.value[i * scenarios.length + j];
        if (!d) return { name: `render:${s}`, passed: false, message: 'Ran out of time before this was drawn. Run the checks again' };
        if (d.ok) return { name: `render:${s}`, passed: true, ...(s === 'stress' && d.fill !== undefined && d.fill < 1 ? { message: `Takes text up to ${Math.round(d.fill * 100)}% of the limit its brief states` } : {}) };
        return { name: `render:${s}`, passed: false, message: `${s[0]!.toUpperCase()}${s.slice(1)} copy: ${d.error ?? 'could not be drawn'}`.slice(0, 400) };
      }));
    },
  };
}

// Connects the engine's renderer to the Looks routes and the gate.
export function connectLookRenderer(deps: Deps): void {
  setLookRenderer(createLookRenderer(deps));
}
