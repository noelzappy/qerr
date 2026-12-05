// The staff app's preview renderer: draws one composition of a look with the engine's renderer (renderImage under the engine's Chrome
// lock), over the fictional demo brand (brands/demo), loaded in memory. Nothing is written under brands/ and no company's brand is
// involved. Each call draws in its own run directory under out/ (git-ignored), removed afterwards.
//
// One Chrome at a time: calls here are queued one after another in this process, and the engine's own lock files (in this
// container's temporary folder, RENDER_CONCURRENCY of them, 1 unless the environment says more) keep it to one Chrome. The staff
// container never sets RENDER_CONCURRENCY, so it adds at most one Chrome. The look and its text are data: the engine validates both
// (validateDesign) and builds the page; nothing here writes markup (AGENTS rule 11).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { engineImport } from './engine.js';

type Json = Record<string, unknown>;

export const PREVIEW_BRAND_DIR = 'brands/demo';
export const PREVIEW_SIZE = 'feed';

interface CoreMod { ROOT: string }
interface BrandMod { loadBrand(o: { root: string; dir: string }): Json & { style: Json } }
interface ChromeMod { Browser: { launch(o: { chromePath?: string | null }): Promise<{ close(): void }> }; findChrome(): string | null; NO_CHROME: string }
interface RenderMod {
  renderImage(browser: unknown, brand: Json, job: { spec: Json; sizeName: string; outFile: string }, o: { tmpDir: string; quality?: number }): Promise<{ warnings: string[]; notes: string[]; w: number; h: number }>;
}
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

function loadBrandDemo(brandMod: BrandMod, root: string) {
  return brandMod.loadBrand({ root, dir: PREVIEW_BRAND_DIR });
}
