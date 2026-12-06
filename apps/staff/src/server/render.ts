// The staff app's preview renderer: draws one composition of a look with the engine's renderer (renderImage under the engine's Chrome
// lock), over the fictional demo brand (brands/demo), loaded in memory. gatePack holds every composition of a pack to the company app's
// render checks (sample, stress and minimal copy, look-copy.ts), with the pack's files copied into the run and named on the in-memory
// brand (packFiles), each checked against its sha256 and sniffed first. Nothing is written under brands/ and no company's brand is
// involved. Each call draws in its own run directory under out/ (git-ignored), removed afterwards.
//
// One Chrome at a time: calls here are queued one after another in this process, and the engine's own lock files (in this
// container's temporary folder, RENDER_CONCURRENCY of them, 1 unless the environment says more) keep it to one Chrome. The staff
// container never sets RENDER_CONCURRENCY, so it adds at most one Chrome. The look and its text are data: the engine validates both
// (validateDesign) and builds the page; nothing here writes markup (AGENTS rule 11).
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { engineImport } from './engine.js';
import { ATTEMPTS, copyFor, SAMPLE_PICTURES, type CopyScenario, type LookBrief } from './look-copy.js';

type Json = Record<string, unknown>;

export const PREVIEW_BRAND_DIR = 'brands/demo';
export const PREVIEW_SIZE = 'feed';

interface CoreMod { ROOT: string }
interface BrandMod { loadBrand(o: { root: string; dir: string }): Json & { style: Json } }
interface ChromeMod { Browser: { launch(o: { chromePath?: string | null }): Promise<{ close(): void }> }; findChrome(): string | null; NO_CHROME: string }
interface RenderMod {
  renderImage(browser: unknown, brand: Json, job: { spec: Json; sizeName: string; outFile: string }, o: { tmpDir: string; quality?: number }): Promise<{ warnings: string[]; notes: string[]; w: number; h: number; post?: { variant: number; fellBackFrom?: string | null } }>;
  DesignError: new (...a: never[]) => Error;
}
interface LookMod { lookBrief(look: unknown): LookBrief }
interface AssetsMod { sniff(buf: Buffer): string | null }
interface SpecMod { normaliseDesign(d: Json): Json; validateDesign(d: Json, where: string, o: { look?: Json; emoji?: boolean }): string[] }
interface DirectionsMod { shippedLooks: unknown }

export class PreviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreviewError';
  }
}

export interface PreviewRequest {
  // A look definition (data). A shipped look is drawn as a copy of itself, as a brand carries it.
  look: Json;
  // The composition to draw: its kind and its index among the look's compositions of that kind, and the copy it is drawn with
  // (the post design's text fields, for example { headline: '...' }; never markup).
  kind: string;
  index?: number;
  copy: Json;
  chromePath?: string | null;
}

export interface Preview {
  png: Buffer;
  width: number;
  height: number;
  warnings: string[];
}

// The engine's own looks (frozen data authored in packages/engine/lib/design/looks), by id.
export async function shippedLook(id: string): Promise<Json> {
  const m = await engineImport<DirectionsMod>('design/directions/index');
  const v = typeof m.shippedLooks === 'function' ? await (m.shippedLooks as () => unknown)() : m.shippedLooks;
  const found = (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []) as Json[];
  const look = found.find((l) => l?.id === id);
  if (!look) throw new PreviewError(`The engine has no shipped look "${id}"`);
  return look;
}

// One draw at a time in this process (the engine's Chrome lock does the same across processes).
let queue: Promise<unknown> = Promise.resolve();

export function renderLookPreview(req: PreviewRequest): Promise<Preview> {
  const run = queue.then(() => draw(req));
  queue = run.catch(() => undefined);
  return run;
}

async function draw(req: PreviewRequest): Promise<Preview> {
  const [core, brandMod, chrome, render, spec] = await Promise.all([
    engineImport<CoreMod>('core'), engineImport<BrandMod>('design/brand'), engineImport<ChromeMod>('design/chrome'),
    engineImport<RenderMod>('design/render'), engineImport<SpecMod>('design/spec'),
  ]);
  const root = core.ROOT;
  // The demo brand, read from its folder into memory. brands/demo is read only: nothing is written there.
  const base = loadBrandDemo(brandMod, root);
  const own = req.look.origin === 'shipped' ? { ...req.look, origin: `copy:shipped:${String(req.look.id)}` } : req.look;
  const brand = { ...base, looks: [own], style: { ...base.style, direction: String(req.look.id) } };
  const design: Json = { template: 'post', kind: req.kind, variant: req.index ?? 0, name: 'staff-preview', ...req.copy };
  const problems = spec.validateDesign(design, 'design', { look: own, emoji: (base as Json).emoji === true });
  if (problems.length) throw new PreviewError(problems.slice(0, 3).join('; ').slice(0, 400));
  const chromePath = req.chromePath ?? chrome.findChrome();
  if (!chromePath) throw new PreviewError(chrome.NO_CHROME);

  const runDir = path.join(root, 'out', 'staff-render', randomUUID());
  const outFile = path.join(runDir, 'preview.png');
  let browser: { close(): void } | null = null;
  try {
    fs.mkdirSync(runDir, { recursive: true });
    browser = await chrome.Browser.launch({ chromePath });
    const r = await render.renderImage(browser, brand, { spec: spec.normaliseDesign(design), sizeName: PREVIEW_SIZE, outFile }, { tmpDir: path.join(runDir, 'tmp') });
    return { png: fs.readFileSync(outFile), width: r.w, height: r.h, warnings: r.warnings };
  } finally {
    browser?.close();
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

// ---- the gate of a pack ---------------------------------------------------------------------------------------------------------

export interface GateCheck { name: string; passed: boolean; message?: string }
// One composition of a pack look, held to the company app's render checks: drawn over brands/demo with sample, stress and minimal copy
// (the copy of apps/web's look-copy.ts). `preview` is the sample picture (JPEG) when it was drawn.
export interface CompositionGate {
  lookId: string;
  kind: string;
  index: number;
  name: string;
  passed: boolean;
  checks: GateCheck[];
  preview?: Buffer;
  // The renderer could not judge the composition (no Chrome, a pack file that does not match its sha256): not an answer to keep.
  incomplete?: boolean;
}
// A pack file the looks may draw with, with its bytes (from the uploaded document, already checked by validatePack).
export interface GateFile {
  sha256: string;
  kind: 'picture' | 'font';
  mediaType: string;
  bytes: Buffer;
  weights?: readonly [number, number];
  style?: 'normal' | 'italic';
}
export interface GateRequest {
  looks: Json[];
  files: GateFile[];
  chromePath?: string | null;
  // Called as each look's turn starts: how many looks are done, how many there are, and the look's name (or id).
  onLook?: (done: number, total: number, name: string) => void;
  // Aborting it stops the gate: Chrome is closed at once (its lock released) and the gate rejects with the signal's reason.
  signal?: AbortSignal;
}

const SCENARIOS: readonly CopyScenario[] = ['sample', 'stress', 'minimal'];
const JPEG_QUALITY = 80;
const FILE_EXT: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/webp': 'webp', 'font/woff2': 'woff2' };
const PACK_REF = /^pack:([0-9a-f]{64})$/;

// Every composition of every look, with sample, stress and minimal copy, in one Chrome run (queued with the previews: one Chrome).
// req.onLook hears each look start; aborting req.signal closes Chrome and rejects with the signal's reason.
export function gatePack(req: GateRequest): Promise<CompositionGate[]> {
  const run = queue.then(() => gateAll(req));
  queue = run.catch(() => undefined);
  return run;
}

// The `pack:<sha>` graphics a composition places (its elements, their children and stickers).
function packGraphicRefs(comp: unknown): string[] {
  const out: string[] = [];
  const walk = (list: unknown) => {
    for (const el of Array.isArray(list) ? list : []) {
      if (!el || typeof el !== 'object') continue;
      const e = el as Json;
      if (e.type === 'graphic' && typeof e.ref === 'string' && PACK_REF.test(e.ref) && !out.includes(e.ref)) out.push(e.ref);
      walk(e.children);
      if (e.sticker && typeof e.sticker === 'object') walk([e.sticker]);
    }
  };
  walk((comp as Json | null)?.elements);
  return out;
}

async function gateAll(req: GateRequest): Promise<CompositionGate[]> {
  const [core, brandMod, chrome, render, spec, lookMod, assets] = await Promise.all([
    engineImport<CoreMod>('core'), engineImport<BrandMod>('design/brand'), engineImport<ChromeMod>('design/chrome'),
    engineImport<RenderMod>('design/render'), engineImport<SpecMod>('design/spec'), engineImport<LookMod>('design/look'), engineImport<AssetsMod>('design/assets'),
  ]);
  const signal = req.signal;
  // The signal's reason when it was aborted: the gate stops at the next step, and Chrome was already closed (onAbort below).
  const stopped = () => { if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('The check was stopped'); };
  stopped();
  const root = core.ROOT;
  const base = loadBrandDemo(brandMod, root);
  const emoji = (base as Json).emoji === true;
  const targets: Array<{ look: Json; lookAt: number; kind: string; index: number; name: string; comp: Json }> = [];
  req.looks.forEach((look, lookAt) => {
    const seen: Record<string, number> = {};
    for (const c of Array.isArray(look.compositions) ? (look.compositions as Json[]) : []) {
      const kind = String(c?.kind ?? '');
      const index = (seen[kind] = (seen[kind] ?? -1) + 1);
      targets.push({ look, lookAt, kind, index, name: typeof c?.name === 'string' ? c.name : `${kind} ${index + 1}`, comp: c });
    }
  });
  const lookName = (look: Json) => String(typeof look.name === 'string' && look.name ? look.name : look.id ?? '').slice(0, 120);
  const failAll = (why: string): CompositionGate[] => targets.map((t) => ({
    lookId: String(t.look.id), kind: t.kind, index: t.index, name: t.name, passed: false, incomplete: true, checks: SCENARIOS.map((s) => ({ name: `render:${s}`, passed: false, message: why })),
  }));
  if (!targets.length) return [];
  const chromePath = req.chromePath ?? chrome.findChrome();
  if (!chromePath) return failAll(chrome.NO_CHROME);

  const runDir = path.join(root, 'out', 'staff-render', randomUUID());
  let browser: { close(): void } | null = null;
  const onAbort = () => browser?.close();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    fs.mkdirSync(path.join(runDir, 'pack-files'), { recursive: true });
    // The pack's files, copied into this run (each checked again against its sha and its bytes before use) and named on the in-memory
    // brand (packFiles, paths relative to the repository), as the company app's look renderer does for a look being previewed.
    const packFiles: Json[] = [];
    const fileOf = new Map<string, string>();
    for (const f of req.files) {
      const sha = createHash('sha256').update(f.bytes).digest('hex');
      if (sha !== f.sha256 || assets.sniff(f.bytes) !== f.mediaType || !FILE_EXT[f.mediaType]) return failAll('A pack file does not match its sha256 or its type');
      const abs = path.join(runDir, 'pack-files', `${sha}.${FILE_EXT[f.mediaType]}`);
      fs.writeFileSync(abs, f.bytes);
      // relative to the repository, as the post spec's graphics take a path (the engine reads a pack picture through packFiles by its sha)
      const rel = path.relative(root, abs).split(path.sep).join('/');
      fileOf.set(sha, rel);
      packFiles.push({ sha256: sha, kind: f.kind, file: rel, ...(f.weights ? { weights: f.weights } : {}), ...(f.style ? { style: f.style } : {}) });
    }
    browser = await chrome.Browser.launch({ chromePath });
    // Stopped while waiting for Chrome's lock or starting it: closed in finally.
    stopped();
    const out: CompositionGate[] = [];
    let n = 0;
    let lookAt = -1;
    for (const t of targets) {
      if (t.lookAt !== lookAt) {
        lookAt = t.lookAt;
        req.onLook?.(lookAt, req.looks.length, lookName(t.look));
      }
      const own = t.look.origin === 'shipped' ? { ...t.look, origin: `copy:shipped:${String(t.look.id)}` } : t.look;
      const brand = { ...base, looks: [own], packFiles, style: { ...base.style, direction: String(t.look.id) } };
      const variant = lookMod.lookBrief(own).kinds[t.kind]?.variants.find((v) => v.index === t.index);
      const graphics = packGraphicRefs(t.comp).map((ref) => ({ ref, image: fileOf.get(PACK_REF.exec(ref)![1]!) ?? '', tintable: false }));
      const missing = graphics.find((g) => !g.image);
      const checks: GateCheck[] = [];
      let preview: Buffer | undefined;
      for (const scenario of SCENARIOS) {
        if (!variant) { checks.push({ name: `render:${scenario}`, passed: false, message: `The look has no ${t.kind} design number ${t.index + 1}` }); continue; }
        if (missing) { checks.push({ name: `render:${scenario}`, passed: false, message: `The design places ${missing.ref.slice(0, 16)}…, which is not a file of the pack` }); continue; }
        stopped();
        const file = path.join(runDir, `${n++}.jpg`);
        const d = await drawScenario({ render, spec, browser, brand, look: own, kind: t.kind, index: t.index, variant, scenario, graphics, file, root, tmpDir: path.join(runDir, 'tmp'), emoji });
        if (d.ok) {
          if (scenario === 'sample') preview = fs.readFileSync(file);
          checks.push({ name: `render:${scenario}`, passed: true, ...(scenario === 'stress' && d.fill !== undefined && d.fill < 1 ? { message: `Takes text up to ${Math.round(d.fill * 100)}% of the limit its brief states` } : {}) });
        } else {
          checks.push({ name: `render:${scenario}`, passed: false, message: `${scenario[0]!.toUpperCase()}${scenario.slice(1)} copy: ${d.error ?? 'could not be drawn'}`.slice(0, 400) });
        }
        fs.rmSync(file, { force: true });
      }
      out.push({ lookId: String(t.look.id), kind: t.kind, index: t.index, name: t.name, passed: checks.every((c) => c.passed), checks, ...(preview ? { preview } : {}) });
    }
    return out;
  } catch (e) {
    // Chrome closed by the abort makes the draw in progress fail; the reason the gate stopped is the signal's.
    stopped();
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    browser?.close();
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

type Variant = LookBrief['kinds'][string]['variants'][number];
interface ScenarioJob {
  render: RenderMod; spec: SpecMod; browser: { close(): void }; brand: Json; look: Json; kind: string; index: number; variant: Variant;
  scenario: CopyScenario; graphics: Array<{ ref: string; image: string; tintable: boolean }>; file: string; root: string; tmpDir: string; emoji: boolean;
}

// One composition with one scenario's copy, tried with each of the scenario's attempts (as apps/web's look-render.ts drawOne), then
// with the engine's own copy for a copy of a shipped look that has some.
async function drawScenario(j: ScenarioJob): Promise<{ ok: boolean; error?: string; fill?: number }> {
  const placed = j.graphics.length ? { graphics: j.graphics } : {};
  let last: { ok: boolean; error?: string; fill?: number } = { ok: false, error: 'Not drawn' };
  const tryDraw = async (design: Json): Promise<{ ok: boolean; error?: string } | null> => {
    const problems = j.spec.validateDesign(design, 'design', { look: j.look, emoji: j.emoji });
    if (problems.length) return { ok: false, error: problems.slice(0, 3).join('; ').slice(0, 400) };
    try {
      const r = await j.render.renderImage(j.browser, j.brand, { spec: j.spec.normaliseDesign(design), sizeName: PREVIEW_SIZE, outFile: j.file }, { tmpDir: j.tmpDir, quality: JPEG_QUALITY });
      if (r.post && (r.post.fellBackFrom || r.post.variant !== j.index)) return { ok: false, error: `The ${j.scenario} copy was not taken by this design, so another was used instead` };
      return { ok: true };
    } catch (e) {
      // The engine's refusal of this copy (it does not fit, an empty area, a rule of the design): the next attempt is tried.
      if (e instanceof j.render.DesignError) return { ok: false, error: String((e as Error).message).slice(0, 400) };
      throw e;
    }
  };
  for (const a of ATTEMPTS[j.scenario]) {
    const design: Json = { template: 'post', kind: j.kind, variant: j.index, name: `pack-${j.scenario}`, ...copyFor(j.kind, j.variant, j.scenario, a), ...placed };
    const d = (await tryDraw(design))!;
    if (d.ok) return { ok: true, fill: a.fill };
    last = d;
  }
  const own = await curatedCopy(j.root, j.look, j.scenario, j.kind, j.index);
  if (own) {
    const withPicture = Object.hasOwn(j.variant.fields, 'image') ? { image: SAMPLE_PICTURES[j.kind] ?? 'design/assets/demo/object-jar.jpg' } : {};
    const d = (await tryDraw({ template: 'post', kind: j.kind, variant: j.index, name: `pack-${j.scenario}`, ...own, ...withPicture, ...placed }))!;
    if (d.ok) return { ok: true };
  }
  return last;
}

// The copy the engine's own sheets draw the shipped looks with (as apps/web's look-render.ts curatedCopy), for a copy of retail or swiss.
const curated = new Map<string, Promise<Record<string, Json>>>();
async function curatedCopy(root: string, look: Json, scenario: CopyScenario, kind: string, index: number): Promise<Json | null> {
  const shipped = /^copy:shipped:([a-z0-9-]+)$/.exec(String(look.origin ?? ''))?.[1];
  if (!shipped || !/^(retail|swiss)$/.test(shipped)) return null;
  const key = `${shipped}|${scenario}`;
  if (!curated.has(key)) {
    const file = path.join(root, 'packages', 'engine', 'testlib', `${shipped}-copy.ts`);
    curated.set(key, import(/* @vite-ignore */ pathToFileURL(file).href)
      .then((m: Record<string, Record<string, Json>>) => (scenario === 'minimal' ? m.MINIMAL_CHECKED ?? m.MINIMAL : scenario === 'stress' ? m.STRESS : m.NORMAL) ?? {}).catch(() => ({})));
  }
  const entry = (await curated.get(key)!)[`${shipped}/${kind}/${index}`];
  return entry ? { ...entry } : null;
}

function loadBrandDemo(brandMod: BrandMod, root: string) {
  return brandMod.loadBrand({ root, dir: PREVIEW_BRAND_DIR });
}
