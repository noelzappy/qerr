// A brand's looks (Settings, Looks): whole ways of composing a post, stored as data and checked by the engine's own look module
// (packages/engine/lib/design/look.ts: validateLook, lookBrief, lookHash...) before anything is stored, again when the brand pack
// is written, and once more when a page is drawn. People and the AI never write markup, CSS or code here.
//
// Two sources of looks, one reference format everywhere:
//   shipped:<id>   the engine's own looks: engine data, global, read only, never rows (shippedLooks below)
//   own:<slug>     a BrandLook of the caller's brand (tables brand_looks and brand_look_compositions)
// A brand starts from a copy (duplicateLook) or from the engine's blank starter (createBlankLook: lib/design/look-starter.ts, never a
// shipped look). The ACTIVE look is a pointer on the brand's profile
// (BrandProfile.activeLookRef), not a flag on a row. Every post is drawn by a look; a brand starts on the shipped Clean look.
//
// TENANCY. Every exported function of the service takes a CompanyScope first and reaches the database only through
// dbFor(deps, scope) (scope.ts), which adds the company to every query. The scope comes from companyScope(c) (the session's
// company); no route reads a company id from a request. Another company's rows are invisible even to someone who knows a uuid.
//
// DRAFTS. A composition's `definition` is what is drawn; `draft` holds unpublished edits and never affects drawing. A draft is
// stored only if the WHOLE look validates with it swapped in, and moves into `definition` by publishComposition once the gate
// (injectable: runGate; validation only today, render checks later) passes.
//
// DRAWING. A renderer (services/look-render.ts, connected at start with setLookRenderer) draws a look's sample pictures, one design on
// its own, and the render checks of the gate (class `gate` of the render queue). Without one (tests that do not connect one) the
// preview routes answer 501 and the gate is validation only.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Prisma, type BrandLook, type BrandLookComposition, type UsageRule } from '@prisma/client';
import { audit, type AuditActor } from '../audit.js';
import type { Deps } from '../deps.js';
import { engineImport } from '../engine/root.js';
import { badRequest, conflict, notFound } from '../http.js';
import { logger } from '../log.js';
import { dbFor, type CompanyScope } from '../scope.js';
import { newCompositionRule, publicRule } from './rules.js';

export type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// ---- the engine ----------------------------------------------------------------------------------------------------------

export type Kind = 'statement' | 'figure' | 'list' | 'quote' | 'photo' | 'event' | 'offer';
export interface LookBrief {
  id?: string; name?: string;
  kinds: Record<string, { variants: Array<{ index: number; name: string; describe: string; fields: Record<string, unknown>; accepts: unknown[] }> }>;
}
interface EngineLook {
  validateLook(look: unknown, where?: string, opts?: { shipped?: boolean }): string[];
  lookCatalogue(): Json;
  lookBrief(look: unknown): LookBrief;
  lookHash(look: unknown): string;
  canonicalJson(v: unknown): string;
  MAX_LOOKS: number;
  LOOK_SCHEMA: number;
  KINDS: string[];
  LIMITS: { compositions: number; perKind: number; definitionBytes: number; name: number; description: number };
}

let engineLoaded: Promise<EngineLook> | null = null;
export const lookEngine = (): Promise<EngineLook> => (engineLoaded ??= engineImport<EngineLook>('design/look'));
// The engine's blank starter (lib/design/look-starter.ts): a minimal valid look in the brand's own fonts and colours, one plain composition per kind.
interface EngineStarter { starterLook(o: { id: string; name: string }): Json; starterComposition(kind: string): Json | null }
let starterLoaded: Promise<EngineStarter> | null = null;
const starterEngine = (): Promise<EngineStarter> => (starterLoaded ??= engineImport<EngineStarter>('design/look-starter'));

// The engine's catalogue of elements, sections and limits the editor draws its controls from; passed on as it is.
export async function lookCatalogue(): Promise<Json> { return (await lookEngine()).lookCatalogue(); }
export async function lookLimits() {
  const e = await lookEngine();
  return { looks: e.MAX_LOOKS, compositions: e.LIMITS.compositions, perKind: e.LIMITS.perKind, definitionBytes: e.LIMITS.definitionBytes };
}

// The font library's families, for the look's typeface pickers: the family, the weights it has (lowest and highest across its
// files), whether it has an italic and a width axis.
export interface FontFile { file: string; style: string; weight: string; range: string }
export interface FontFamilyInfo { family: string; minWeight: number; maxWeight: number; italic: boolean; stretch: boolean; files: FontFile[] }
export async function fontFamilies(): Promise<FontFamilyInfo[]> {
  const lib = await engineImport<{ fontLibrary(): Array<{ family: string; axes?: Json; files?: Array<{ file?: string; style?: string; weight?: string; stretch?: string; range?: string }> }> }>('design/font-library');
  return lib.fontLibrary().map((f) => {
    const w = (f.files ?? []).flatMap((x) => String(x.weight ?? '').split(' ').map(Number).filter(Number.isFinite));
    return { family: f.family, minWeight: w.length ? Math.min(...w) : 400, maxWeight: w.length ? Math.max(...w) : 400, italic: (f.files ?? []).some((x) => x.style === 'italic'), stretch: (f.files ?? []).some((x) => !!x.stretch) || !!(f.axes && 'wdth' in f.axes),
      files: (f.files ?? []).map((x) => ({ file: String(x.file ?? ''), style: String(x.style ?? 'normal'), weight: String(x.weight ?? '400'), range: String(x.range ?? '') })) };
  });
}

// ---- references ----------------------------------------------------------------------------------------------------------

export const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Addresses of the panel's Looks pages (/settings/looks/<slug>) that a look must not take.
export const RESERVED_SLUGS = ['inspiration', 'series', 'add-design', 'new'];
// The look a brand starts on (BrandProfile.activeLookRef's default), and the one a brand pack that names no look draws with.
export const DEFAULT_LOOK_REF = 'shipped:clean';
// The demo pack (brands/demo, as brand-settings.ts names it), which draws a company's posts while it has never saved a brand.
const DEMO_PACK = 'brands/demo';
// The look a pack draws with (the engine's lookOfBrand), as a reference, so the app reports the look the renderer and the AI use before
// anyone saves a brand: `shipped:<id>` only when the pack's look IS that shipped look (the same definition, by lookHash; a pack holds it as
// its copy "copy:shipped:<id>"), and the shipped Clean look for a pack that names none. A pack whose look is its own (an edited copy, or one
// it wrote) is drawn by a look no reference names: null, never a shipped look its origin label claims. The pack is a file of the
// repository, so it is read once per folder (a pack that cannot be read is logged, answers the default and is read again next time).
const packRefs = new Map<string, Promise<string | null>>();
export function packLookRef(dir: string = DEMO_PACK): Promise<string | null> {
  const key = dir;
  let ref = packRefs.get(key);
  if (!ref) packRefs.set(key, (ref = readPackLookRef(dir)));
  return ref;
}
async function readPackLookRef(dir: string): Promise<string | null> {
  try {
    const core = await engineImport<{ packPath(dir: string): string }>('core');
    const dirs = await engineImport<{ lookOfBrand(b: unknown): Json | null }>('design/directions/index');
    const look = dirs.lookOfBrand(JSON.parse(await fs.promises.readFile(`${core.packPath(dir)}/brand.json`, 'utf8')));
    if (!look) throw new Error('the pack\'s style.direction names none of its looks');
    const id = /^copy:shipped:([a-z0-9][a-z0-9-]{0,39})$/.exec(String(look.origin ?? ''))?.[1];
    const shippedLook = id ? (await shippedLooks()).find((l) => l.id === id) : undefined;
    if (!shippedLook) return null;
    const eng = await lookEngine();
    return eng.lookHash({ ...look, origin: shippedLook.origin }) === eng.lookHash(shippedLook) ? formatRef('shipped', String(shippedLook.id)) : null;
  } catch (e) {
    logger.warn('look.pack_unreadable', { error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    packRefs.delete(dir);
    return DEFAULT_LOOK_REF;
  }
}
export interface LookRef { source: 'shipped' | 'own'; id: string }
// 'shipped:retail' or 'own:my-look'. Anything else, an id with a ':' included, is not a reference.
export function parseRef(ref: unknown): LookRef | null {
  if (typeof ref !== 'string') return null;
  const m = /^(shipped|own):([^:]*)$/.exec(ref);
  if (!m || !SLUG.test(m[2]!)) return null;
  return { source: m[1] as LookRef['source'], id: m[2]! };
}
export const formatRef = (source: LookRef['source'], id: string): string => {
  if (!SLUG.test(id)) throw new Error('A look id is lowercase letters, digits and - only');
  return `${source}:${id}`;
};

// ---- shipped looks -------------------------------------------------------------------------------------------------------

// THE ONE ADAPTER for the engine's own looks: shippedLooks() of directions/index.ts, frozen data authored in
// packages/engine/lib/design/looks/*.look.json (retail, swiss, soft, bloom, clean, loud, ledger, studio, roast, plate). Nothing else in the web app knows where shipped looks come from.
// Every look it returns passes validateLook(..., { shipped: true }).
async function loadShippedLooks(engine: EngineLook): Promise<Json[]> {
  const m = await engineImport<Record<string, unknown>>('design/directions/index');
  const v = typeof m.shippedLooks === 'function' ? await (m.shippedLooks as () => unknown)() : m.shippedLooks;
  const found: unknown[] = Array.isArray(v) ? v : isObj(v) ? Object.values(v) : [];
  if (!found.length) throw new Error('The engine ships no looks (design/directions/index shippedLooks)');
  const out: Json[] = [], seen = new Set<string>();
  for (const l of found) {
    const problems = engine.validateLook(l, 'look', { shipped: true });
    if (problems.length || !isObj(l) || typeof l.id !== 'string' || seen.has(l.id)) { logOnce(`shipped:${isObj(l) ? String(l.id) : '?'}`, 'look.shipped_invalid', { problems: problems.slice(0, 3) }); continue; }
    seen.add(l.id);
    out.push(deepFreeze(clone(l)));
  }
  return out;
}
function deepFreeze<T>(o: T): T { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o as object)) deepFreeze(v); } return o; }

let shippedCache: Promise<Json[]> | null = null;
// The engine's own looks, read only (frozen), in the order the engine lists them.
export async function shippedLooks(): Promise<readonly Json[]> {
  return (shippedCache ??= lookEngine().then(loadShippedLooks));
}

const logged = new Set<string>();
// One log line per (key, event), so a look the engine refuses does not fill the log on every request.
function logOnce(key: string, event: string, fields: Json): void {
  const k = `${event}|${key}`;
  if (logged.has(k)) return;
  logged.add(k);
  logger.warn(event, fields);
}
export const resetLookLogs = (): void => logged.clear();

// ---- gate ----------------------------------------------------------------------------------------------------------------

export interface GateCheck { name: string; passed: boolean; message?: string }
// What a gate run leaves on a composition (and, summed up, on a look): the engine it ran under, the hash of exactly what it
// checked, when, whether it passed, and each check.
export interface GateRecord { engineVersion: string; definitionHash: string; at: string; passed: boolean; checks: GateCheck[] }
export interface GateInput { scope: CompanyScope; look: Json; kind: string; composition: Json; definitionHash: string }
// THE HOOK for the checks one composition must pass before it replaces what is drawn. By default (gateMany below): the look validates, and when a
// renderer is connected the composition is drawn with sample, stress and minimal copy under the engine's own page checks (fit, contrast,
// emptiness, scale, levels, grid). Tests inject their own per composition.
export type RunGate = (input: GateInput) => Promise<GateRecord>;

let engineVersionCache: string | null = null;
function engineVersion(): string {
  if (engineVersionCache) return engineVersionCache;
  try { engineVersionCache = String((JSON.parse(fs.readFileSync(createRequire(import.meta.url).resolve('@qerr/engine/package.json'), 'utf8')) as Json).version ?? 'unknown'); } catch { engineVersionCache = 'unknown'; }
  return engineVersionCache;
}
export const validationGate = (engine: Pick<EngineLook, 'validateLook'>): RunGate => async ({ look, definitionHash }) => {
  const problems = engine.validateLook(look, 'look');
  return { engineVersion: engineVersion(), definitionHash, at: new Date().toISOString(), passed: problems.length === 0, checks: [{ name: 'validate', passed: problems.length === 0, ...(problems.length ? { message: problems[0] } : {}) }] };
};

// ---- the renderer --------------------------------------------------------------------------------

export interface PreviewSample { kind: string; ok: boolean; image?: string; error?: string; warnings: string[] }
// `userId` (the signed-in person) keys the render queue, so a newer request from the same person for the same look replaces an older one still waiting.
export interface PreviewRequest { scope: CompanyScope; look: Json; kinds: string[]; userId?: string }
// One design of a look drawn on its own, for the design editor: the copy to draw it with (the post's sample words, the longest the design
// accepts, or only what it needs), and the rectangle of every element that has an address (its data-el path) so the editor can put its
// handles where the page put the element.
export type PreviewScenario = 'sample' | 'stress' | 'minimal';
export const SCENARIOS: readonly PreviewScenario[] = ['sample', 'stress', 'minimal'];
export interface CompositionRect { el: string; x: number; y: number; w: number; h: number; rot?: number }
export interface CompositionPreviewRequest {
  scope: CompanyScope;
  // the whole look with the composition to draw in place; `kind` and `index` (among ALL the look's compositions of the kind) pick it
  look: Json; kind: string; index: number; scenario: PreviewScenario; withRects: boolean; userId?: string;
}
export interface CompositionPreview { image?: string; rects?: CompositionRect[]; warnings?: string[]; error?: string; superseded?: boolean }
// The render checks of one look: each target is one composition (kind, index among the look's compositions of the kind, in the `look` given), drawn with
// sample, stress and minimal copy; the answer holds the checks of each, in the same order. A target the renderer did not get to is a failed check.
export interface GateTarget { kind: string; index: number }
export interface GateRenderRequest { scope: CompanyScope; look: Json; targets: GateTarget[]; userId?: string }
// Every design of one kind of the active look, drawn with the sample copy, for the post editor's Design choice (thumbnails). In the order of
// lookBrief (the variant a post names is the index).
export interface DesignSamplesRequest { scope: CompanyScope; look: Json; kind: string; userId?: string }
export interface DesignSample { index: number; ok: boolean; image?: string; error?: string }
export interface LookRenderer {
  // One picture per kind the look has a composition for (or the kinds asked for), with the checks' warnings. `superseded` when a newer
  // request replaced this one before it ran (the samples are then empty).
  preview(req: PreviewRequest): Promise<{ samples: PreviewSample[]; superseded?: boolean }>;
  // One composition, with its element rectangles. Optional: a renderer without it answers the design editor 501 and the editor draws a sketch.
  previewComposition?(req: CompositionPreviewRequest): Promise<CompositionPreview>;
  // The render checks (class `gate` in the render queue). Optional: without it a gate is validation only.
  gate?(req: GateRenderRequest): Promise<GateCheck[][]>;
  // A picture of each design of a kind (class `preview`, cached like the samples). Optional: without it the post editor names the designs.
  designSamples?(req: DesignSamplesRequest): Promise<{ designs: DesignSample[]; superseded?: boolean }>;
}
// The connected renderer (the app connects the engine's at start; tests connect a stand-in); null answers the preview routes 501.
let renderer: LookRenderer | null = null;
export function lookRenderer(): LookRenderer | null { return renderer; }
export function setLookRenderer(r: LookRenderer | null): void { renderer = r; }
export const PREVIEW_UNAVAILABLE = 'Previews of looks are not available on this server';

// ---- problems ------------------------------------------------------------------------------------------------------------

// The engine's sentences are `look "<id>": <path> <message>`; the details a route returns carry the path apart.
export function problemDetails(problems: string[]): Array<{ path: string; message: string }> {
  return problems.slice(0, 30).map((message) => {
    const m = /^[^:]*: ([A-Za-z0-9_.[\]]+) /.exec(message);
    return { path: m ? m[1]! : 'definition', message };
  });
}
// The sentences about composition number `at` (and the ones about the look as a whole): what a design editor has to show for one design.
const aboutComposition = (problems: string[], at: number): string[] => problems.filter((p) => p.includes(`compositions[${at}]`) || !/compositions\[\d+\]/.test(p));
const refuse = (what: string, problems: string[]) => badRequest(what, problemDetails(problems));

// ---- the service ---------------------------------------------------------------------------------------------------------

export interface LookOptions { runGate?: RunGate; shipped?: () => Promise<readonly Json[]> }
type Actor = AuditActor & { id: string };
// Each composition comes with its usage rule (services/rules.ts): it is made with it, copied with it, and shown with it.
type Comp = BrandLookComposition & { rule: UsageRule | null };
type Row = BrandLook & { compositions: Comp[] };
const WITH_COMPOSITIONS = { compositions: { include: { rule: true } } } as const;
export interface OwnSummary {
  ref: string; source: 'own'; id: string; slug: string; name: string; description: string; origin: string; engineSchema: number; status: string;
  gate: { passed: boolean; at: unknown; stale: boolean } | null; position: number; kinds: Record<string, number>; compositionCount: number;
  needsAttention: boolean; problems?: string[]; createdAt: Date; updatedAt: Date;
}
export interface OwnComposition { id: string; kind: string; position: number; name: string; definition: unknown; draft: unknown; hasDraft: boolean; enabled: boolean; gate: unknown; rule: ReturnType<typeof publicRule>; updatedAt: Date }
export interface OwnDetail { definition: unknown; gateRecord: unknown; compositions: OwnComposition[] }

// Whether a design can bring its typefaces with it: no. A composition names the look's font roles (display, text, label, mono) and palette
// roles, never a family or a colour, so it is always drawn in the look's fonts, colours and type settings.
const TYPEFACES = { travel: false, note: 'A design has no typefaces or colours of its own: it uses the fonts, colours and type of the look it is in.' } as const;

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34).replace(/-+$/g, '');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// The order a look's compositions are written in when the look is assembled for the engine (the brand pack): by the engine's kinds, then
// by position. A composition's variant number is its index among the enabled ones of its kind in this order; the usage rules
// (services/rules.ts world) map variants to compositions with it, so both read one order.
export async function orderCompositions<C extends Pick<BrandLookComposition, 'kind' | 'position'>>(comps: C[]): Promise<C[]> {
  const kinds = (await lookEngine()).KINDS;
  return [...comps].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.position - b.position);
}

export function createLooks(deps: Pick<Deps, 'prisma'>, options: LookOptions = {}) {
  const shipped = options.shipped ?? shippedLooks;

  const shippedById = async (id: string) => (await shipped()).find((l) => l.id === id) ?? null;

  // The rows of one own look of this brand, by slug; null when this brand has none (another brand's slug is invisible).
  const findRow = (scope: CompanyScope, slug: string): Promise<Row | null> =>
    dbFor(deps, scope).brandLook.findFirst({ where: { companyId: scope.companyId, slug }, include: WITH_COMPOSITIONS });
  const needRow = async (scope: CompanyScope, slug: string): Promise<Row> => {
    const r = SLUG.test(slug) ? await findRow(scope, slug) : null;
    if (!r) throw notFound('Look not found');
    return r;
  };
  const needComp = (row: Row, compId: string): BrandLookComposition => {
    const c = row.compositions.find((x) => x.id === compId);
    if (!c) throw notFound('Composition not found');
    return c;
  };

  // The brand's look: the profile's pointer, or, while the brand is not saved, the look the configured pack draws with (null when that is
  // the pack's own look, which no reference names).
  const activeRefOf = async (scope: CompanyScope): Promise<string | null> =>
    (await dbFor(deps, scope).brandProfile.findUnique({ where: { companyId: scope.companyId }, select: { activeLookRef: true } }))?.activeLookRef ?? packLookRef();
  // The active look can be edited like any other (each change is validated whole before it is stored, and a design's edits still go
  // through its draft and the gate); only removing it is refused, since the brand would be left drawing nothing. What an edit
  // changes: posts drawn from then on use the look as it is. Images already made are stored files and stay as they were; a post is
  // drawn again only when someone changes its design or asks for it. A post that names a design by number (`variant`) keeps the
  // number, so moving, switching off or removing a design of that kind can change which design the number names, or leave it
  // out of range (the next render of that post then says so).
  const refuseRemovingActive = async (scope: CompanyScope, row: Row) => {
    if ((await activeRefOf(scope)) === formatRef('own', row.slug)) throw conflict('This look is in use, so it cannot be removed. Switch to another look first');
  };

  const sorted = orderCompositions;
  // The look as the engine reads it: the stored settings and the compositions' published definitions (enabled ones only for what
  // is drawn). `swap` puts a draft (or a new composition) in for one composition, to check it as it would be.
  const assemble = async (row: Pick<BrandLook, 'definition'> & { compositions: BrandLookComposition[] }, opts: { all?: boolean; swap?: { id: string; definition: unknown } } = {}): Promise<Json> => {
    const base = isObj(row.definition) ? clone(row.definition) : {};
    const comps = (await sorted(row.compositions)).filter((c) => opts.all || c.enabled);
    return { ...base, compositions: comps.map((c) => (opts.swap && opts.swap.id === c.id ? opts.swap.definition : c.definition)) } as Json;
  };
  const problemsOf = async (look: Json) => (await lookEngine()).validateLook(look, 'look');
  const checked = async (look: Json, what = 'The look is not valid') => {
    const problems = await problemsOf(look);
    if (problems.length) throw refuse(what, problems);
  };
  // Changes that touch what is drawn make a look a draft again and its gate stale.
  const stale = { status: 'draft', gate: Prisma.DbNull, } as const;

  const compositionView = (c: Comp): OwnComposition => ({
    id: c.id, kind: c.kind, position: c.position, name: c.name, definition: c.definition, draft: c.draft, hasDraft: c.draft !== null, enabled: c.enabled,
    gate: c.gate, rule: publicRule(c.rule), updatedAt: c.updatedAt,
  });
  const gateSummary = async (row: Row, drawn: Json | null) => {
    const g = isObj(row.gate) ? row.gate : null;
    if (!g) return null;
    const hash = drawn ? (await lookEngine()).lookHash(drawn) : null;
    return { passed: g.passed === true, at: g.at ?? null, stale: hash !== null && g.definitionHash !== hash };
  };
  // An own look as the panel reads it: the summary (the list), or in full with its drafts and gate records.
  async function ownView(row: Row, full: true): Promise<OwnSummary & OwnDetail>;
  async function ownView(row: Row, full: false): Promise<OwnSummary>;
  async function ownView(row: Row, full: boolean): Promise<OwnSummary | (OwnSummary & OwnDetail)> {
    const eng = await lookEngine();
    const all = await assemble(row, { all: true });
    const problems = row.engineSchema !== eng.LOOK_SCHEMA ? [`look "${row.slug}": written for look schema ${row.engineSchema}; this engine reads schema ${eng.LOOK_SCHEMA}`] : eng.validateLook(all, 'look');
    const drawn = await assemble(row);
    const kinds = Object.fromEntries(Object.entries(eng.lookBrief(drawn).kinds).map(([k, v]) => [k, v.variants.length]));
    const base: OwnSummary = {
      ref: formatRef('own', row.slug), source: 'own', id: row.id, slug: row.slug, name: row.name,
      description: isObj(row.definition) && typeof row.definition.description === 'string' ? row.definition.description : '',
      origin: row.origin, engineSchema: row.engineSchema, status: row.status, gate: await gateSummary(row, problems.length ? null : drawn),
      position: row.position, kinds, compositionCount: row.compositions.length,
      needsAttention: problems.length > 0, ...(problems.length ? { problems: problems.slice(0, 5) } : {}), createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
    if (!full) return base;
    return { ...base, definition: row.definition, gateRecord: row.gate, compositions: (await sorted(row.compositions)).map(compositionView) };
  }
  const shippedView = (l: Json, eng: EngineLook) => ({
    ref: formatRef('shipped', String(l.id)), source: 'shipped' as const, id: String(l.id), name: String(l.name), description: typeof l.description === 'string' ? l.description : '', readOnly: true as const,
    kinds: Object.fromEntries(Object.entries(eng.lookBrief(l).kinds).map(([k, v]) => [k, v.variants.length])),
  });

  // ---- reading ----

  // The full look a ref names (settings and enabled compositions, in order) as the engine reads it, or null: unknown, another
  // brand's, or one this engine refuses (then it is left out and logged once, like a layout that no longer validates).
  async function resolveLook(scope: CompanyScope, ref: string | null): Promise<{ ref: string; source: 'shipped' | 'own'; look: Json } | null> {
    const p = parseRef(ref);
    if (!p || ref === null) return null;
    if (p.source === 'shipped') { const l = await shippedById(p.id); return l ? { ref, source: 'shipped', look: l } : null; }
    const row = await findRow(scope, p.id);
    if (!row) return null;
    const eng = await lookEngine();
    const look = await assemble(row);
    const problems = row.engineSchema !== eng.LOOK_SCHEMA ? [`written for look schema ${row.engineSchema}; this engine reads schema ${eng.LOOK_SCHEMA}`] : eng.validateLook(look, 'look');
    if (problems.length) { logOnce(`${scope.companyId}:${row.slug}:${row.updatedAt.toISOString()}`, 'look.skipped', { slug: row.slug, problems: problems.slice(0, 5) }); return null; }
    return { ref, source: 'own', look };
  }

  // What a preview draws: a reference's look (shipped, or own with its drafts left out), or a look sent whole (checked first).
  async function previewTarget(scope: CompanyScope, input: { ref?: string; look?: unknown }): Promise<{ look: Json; hash: string }> {
    const eng = await lookEngine();
    if ((input.ref === undefined) === (input.look === undefined)) throw badRequest('Send either ref or look');
    let look: Json;
    let isShipped = false;
    if (input.ref !== undefined) {
      const p = parseRef(input.ref);
      if (!p) throw badRequest('That is not a look reference (shipped:<id> or own:<slug>)');
      if (p.source === 'shipped') { const l = await shippedById(p.id); if (!l) throw notFound('Look not found'); look = clone(l); isShipped = true; }
      else look = await assemble(await needRow(scope, p.id));
    } else {
      if (!isObj(input.look)) throw badRequest('look must be an object');
      look = clone(input.look);
      if (JSON.stringify(look).length > eng.LIMITS.definitionBytes) throw badRequest(`The look is larger than ${eng.LIMITS.definitionBytes / 1024} KB`);
    }
    // A shipped look passed validateLook(..., { shipped: true }) when it was loaded.
    if (!isShipped) await checked(look, 'The look is not valid');
    return { look, hash: eng.lookHash(look) };
  }

  // What a one-design preview draws: a look (by reference, with every composition whether enabled or not, or sent whole) with the
  // composition `kind`/`index` replaced by `draft` when one is given. Problems come back as details, never thrown, so the editor can keep
  // showing its sketch while a draft is unfinished.
  async function compositionPreviewTarget(scope: CompanyScope, input: { ref?: string; look?: unknown; kind: string; index: number; draft?: unknown }) {
    const eng = await lookEngine();
    if (!eng.KINDS.includes(input.kind)) throw badRequest(`Unknown kind of post: ${input.kind.slice(0, 20)}`);
    if ((input.ref === undefined) === (input.look === undefined)) throw badRequest('Send either ref or look');
    let look: Json;
    let isShipped = false;
    if (input.ref !== undefined) {
      const p = parseRef(input.ref);
      if (!p) throw badRequest('That is not a look reference (shipped:<id> or own:<slug>)');
      if (p.source === 'shipped') { const l = await shippedById(p.id); if (!l) throw notFound('Look not found'); look = clone(l); isShipped = true; }
      else look = await assemble(await needRow(scope, p.id), { all: true });
    } else {
      if (!isObj(input.look)) throw badRequest('look must be an object');
      look = clone(input.look);
      if (JSON.stringify(look).length > eng.LIMITS.definitionBytes) throw badRequest(`The look is larger than ${eng.LIMITS.definitionBytes / 1024} KB`);
    }
    const list = Array.isArray(look.compositions) ? (look.compositions as Json[]) : [];
    const positions = list.map((c, i) => (isObj(c) && c.kind === input.kind ? i : -1)).filter((i) => i >= 0);
    const at = positions[input.index];
    if (at === undefined) throw notFound('That design is not in the look');
    if (input.draft !== undefined) {
      if (isShipped) throw badRequest('A look we ship has no drafts; customise it first');
      if (!isObj(input.draft)) throw badRequest('A draft must be an object');
      if (input.draft.kind !== input.kind) throw badRequest(`A design keeps its kind (${input.kind})`);
      list[at] = clone(input.draft);
    }
    const problems = isShipped ? [] : aboutComposition(eng.validateLook(look, 'look'), at);
    return { look, index: input.index, problems: problemDetails(problems), hash: problems.length ? '' : eng.lookHash(look) };
  }

  // What is wrong with a draft of one composition once swapped into its look, nothing stored: path-prefixed details.
  async function draftProblems(scope: CompanyScope, slug: string, compId: string, draft: unknown) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    if (!isObj(draft)) throw badRequest('A draft must be an object');
    if (draft.kind !== comp.kind) throw badRequest(`A composition keeps its kind (${comp.kind}); add another composition for another kind`);
    if (JSON.stringify(draft).length > (await lookEngine()).LIMITS.definitionBytes) throw badRequest('The draft is too large');
    const at = (await sorted(row.compositions)).findIndex((c) => c.id === comp.id);
    return { problems: problemDetails(aboutComposition(await problemsOf(await assemble(row, { all: true, swap: { id: comp.id, definition: draft } })), at)) };
  }

  async function activeLook(scope: CompanyScope) {
    return resolveLook(scope, await activeRefOf(scope));
  }

  async function listLooks(scope: CompanyScope) {
    const eng = await lookEngine();
    const rows = await dbFor(deps, scope).brandLook.findMany({ where: { companyId: scope.companyId }, include: WITH_COMPOSITIONS, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], take: 100 });
    return {
      activeRef: await activeRefOf(scope),
      shipped: (await shipped()).map((l) => shippedView(l, eng)),
      own: await Promise.all(rows.map((r) => ownView(r, false))),
    };
  }

  // One look in full. An own look comes with its drafts and gate records; a shipped look with its compositions as they are.
  async function getLook(scope: CompanyScope, ref: string) {
    const p = parseRef(ref);
    if (!p) throw badRequest('That is not a look reference (shipped:<id> or own:<slug>)');
    const eng = await lookEngine();
    if (p.source === 'shipped') {
      const l = await shippedById(p.id);
      if (!l) throw notFound('Look not found');
      return { ...shippedView(l, eng), definition: l, brief: eng.lookBrief(l) };
    }
    return ownView(await needRow(scope, p.id), true);
  }

  // The kinds, variants, fields and budgets of the active look, for the post editor and the AI; null when no look is active.
  async function lookBriefs(scope: CompanyScope): Promise<({ ref: string } & LookBrief) | null> {
    const a = await activeLook(scope);
    return a ? { ref: a.ref, ...(await lookEngine()).lookBrief(a.look) } : null;
  }

  // What goes into the brand pack's brand.json "looks": the active look, whole, or null (see packWithLook).
  async function lookForPack(scope: CompanyScope): Promise<Json | null> {
    return (await activeLook(scope))?.look ?? null;
  }

  // ---- looks ----

  async function freeSlug(scope: CompanyScope, wanted: string): Promise<string> {
    const base = slugify(wanted) || 'look';
    const taken = new Set((await dbFor(deps, scope).brandLook.findMany({ where: { companyId: scope.companyId, slug: { startsWith: base } }, select: { slug: true } })).map((r) => r.slug));
    for (const l of await shipped()) taken.add(String(l.id));
    for (const r of RESERVED_SLUGS) taken.add(r);
    if (!taken.has(base)) return base;
    for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
    return `${base}-${randomUUID().slice(0, 4)}`;
  }

  // The slug asked for (refused when taken or reserved), or a free one derived from the name.
  async function chosenSlug(scope: CompanyScope, name: string, wanted?: string): Promise<string> {
    if (wanted === undefined) return freeSlug(scope, name);
    if (!SLUG.test(wanted)) throw badRequest('A look id is lowercase letters, digits and - only (up to 40, starting with a letter or digit)');
    if (RESERVED_SLUGS.includes(wanted) || (await shippedById(wanted)) || await findRow(scope, wanted)) throw conflict(`A look with the id "${wanted}" exists already; choose another id`);
    return wanted;
  }

  // A deep copy of a shipped look or of one of this brand's own looks, as a draft of this brand's own, with new ids (createBlankLook starts
  // one from the engine's blank starter instead).
  async function duplicateLook(scope: CompanyScope, actor: Actor, sourceRef: string, opts: { name?: string; slug?: string } = {}) {
    const eng = await lookEngine();
    const p = parseRef(sourceRef);
    if (!p) throw badRequest('That is not a look reference (shipped:<id> or own:<slug>)');
    // a copy of an own look copies each composition's usage rule; a shipped look's compositions start with the template default
    let settings: Json, comps: Array<{ kind: string; name: string; definition: Json; enabled: boolean; rule?: UsageRule | null }>;
    if (p.source === 'shipped') {
      const l = await shippedById(p.id);
      if (!l) throw notFound('Look not found');
      const { compositions, ...rest } = clone(l) as Json & { compositions: Json[] };
      settings = rest;
      comps = compositions.map((c) => ({ kind: String(c.kind), name: String(c.name), definition: c, enabled: true }));
    } else {
      const src = await needRow(scope, p.id);
      settings = clone(isObj(src.definition) ? src.definition : {});
      comps = (await sorted(src.compositions)).map((c) => ({ kind: c.kind, name: c.name, definition: clone(c.definition as Json), enabled: c.enabled, rule: c.rule }));
    }
    if (await dbFor(deps, scope).brandLook.count({ where: { companyId: scope.companyId } }) >= eng.MAX_LOOKS) throw conflict(`Keep at most ${eng.MAX_LOOKS} looks; remove one first`);
    if (comps.length > eng.LIMITS.compositions) throw conflict(`A look has at most ${eng.LIMITS.compositions} compositions`);
    const name = (opts.name ?? `${String(settings.name).slice(0, eng.LIMITS.name - 7)} (copy)`).trim();
    if (!name || name.length > eng.LIMITS.name) throw badRequest(`A look's name is 1 to ${eng.LIMITS.name} characters`);
    const slug = await chosenSlug(scope, name, opts.slug);
    const definition: Json = { ...settings, id: slug, name, origin: `copy:${sourceRef}`, schema: eng.LOOK_SCHEMA };
    const full = { ...definition, compositions: comps.map((c) => c.definition) };
    if (JSON.stringify(full).length > eng.LIMITS.definitionBytes) throw badRequest(`The look is larger than ${eng.LIMITS.definitionBytes / 1024} KB`);
    await checked(full, 'The copy is not valid');
    const position = (await dbFor(deps, scope).brandLook.aggregate({ where: { companyId: scope.companyId }, _max: { position: true } }))._max.position ?? -1;
    const next: Record<string, number> = {};
    const rules = await Promise.all(comps.map((c) => newCompositionRule(c.rule)));
    try {
      const row = await dbFor(deps, scope).brandLook.create({
        data: {
          companyId: scope.companyId, slug, name, definition: definition as Prisma.InputJsonValue, origin: sourceRef, engineSchema: eng.LOOK_SCHEMA, status: 'draft',
          position: position + 1, createdById: actor.id, updatedById: actor.id,
          compositions: { create: comps.map((c, i) => ({ kind: c.kind, position: (next[c.kind] = (next[c.kind] ?? -1) + 1), name: c.name, definition: c.definition as Prisma.InputJsonValue, enabled: c.enabled, rule: rules[i]! })) },
        },
        include: WITH_COMPOSITIONS,
      });
      await audit(scope, deps, actor, 'look.duplicate', 'look', row.id, { look: slug, origin: sourceRef });
      return ownView(row, true);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw conflict(`A look with the id "${slug}" exists already; choose another id`);
      throw e;
    }
  }

  // The look's own settings (everything but its compositions), checked together with the compositions it has. The id, origin
  // and schema are the stored ones and cannot be changed here.
  async function updateLookSettings(scope: CompanyScope, actor: Actor, slug: string, settings: Json) {
    const eng = await lookEngine();
    const row = await needRow(scope, slug);
    if (!isObj(settings)) throw badRequest('The settings must be an object');
    if ('compositions' in settings) throw badRequest('Compositions are changed one at a time, not with the settings');
    const stored = isObj(row.definition) ? row.definition : {};
    const definition: Json = { ...settings, id: slug, origin: stored.origin, schema: stored.schema };
    const full = { ...definition, compositions: (await assemble(row, { all: true })).compositions };
    if (JSON.stringify(full).length > eng.LIMITS.definitionBytes) throw badRequest(`The look is larger than ${eng.LIMITS.definitionBytes / 1024} KB`);
    await checked(full);
    const updated = await dbFor(deps, scope).brandLook.update({
      where: { id: row.id }, include: WITH_COMPOSITIONS,
      data: { name: String(definition.name), definition: definition as Prisma.InputJsonValue, engineSchema: eng.LOOK_SCHEMA, updatedById: actor.id, ...stale },
    });
    await audit(scope, deps, actor, 'look.update', 'look', row.id, { look: slug });
    return ownView(updated, true);
  }

  async function deleteLook(scope: CompanyScope, actor: Actor, slug: string) {
    const row = await needRow(scope, slug);
    await refuseRemovingActive(scope, row);
    await dbFor(deps, scope).brandLook.delete({ where: { id: row.id } });
    await audit(scope, deps, actor, 'look.delete', 'look', row.id, { look: slug });
  }

  // ---- compositions ----

  // Stores unpublished edits of one composition. They must make the whole look valid; they never change what is drawn.
  async function saveCompositionDraft(scope: CompanyScope, actor: Actor, slug: string, compId: string, draft: unknown) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    if (!isObj(draft)) throw badRequest('A draft must be an object');
    if (draft.kind !== comp.kind) throw badRequest(`A composition keeps its kind (${comp.kind}); add another composition for another kind`);
    await checked(await assemble(row, { all: true, swap: { id: comp.id, definition: draft } }), 'The draft is not valid');
    await dbFor(deps, scope).brandLookComposition.update({ where: { id: comp.id }, data: { draft: clone(draft) as Prisma.InputJsonValue } });
    await audit(scope, deps, actor, 'look.composition.draft', 'look', row.id, { look: slug, composition: comp.id });
    return ownView((await findRow(scope, slug))!, true);
  }

  async function discardCompositionDraft(scope: CompanyScope, actor: Actor, slug: string, compId: string) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    if (comp.draft === null) throw conflict('There is no draft to discard');
    await dbFor(deps, scope).brandLookComposition.update({ where: { id: comp.id }, data: { draft: Prisma.DbNull } });
    await audit(scope, deps, actor, 'look.composition.discard', 'look', row.id, { look: slug, composition: comp.id });
    return ownView((await findRow(scope, slug))!, true);
  }

  const compHash = async (definition: unknown) => sha((await lookEngine()).canonicalJson(definition));
  // The checks of `comps` (compositions of `look`, found by identity: the very objects the look holds) as gate records: the look validates,
  // then, when a renderer is connected, each composition is drawn with sample, stress and minimal copy (one Chrome run for all of them).
  // An injected `runGate` (tests) replaces all of it, one call per composition.
  const gateMany = async (scope: CompanyScope, look: Json, comps: Array<{ kind: string; definition: unknown }>, userId?: string): Promise<GateRecord[]> => {
    const eng = await lookEngine();
    if (options.runGate) {
      return Promise.all(comps.map(async (c) => options.runGate!({ scope, look, kind: c.kind, composition: c.definition as Json, definitionHash: await compHash(c.definition) })));
    }
    const base = await Promise.all(comps.map(async (c) => validationGate(eng)({ scope, look, kind: c.kind, composition: c.definition as Json, definitionHash: await compHash(c.definition) })));
    const renderer = lookRenderer();
    if (!renderer?.gate) return base;
    const list = Array.isArray(look.compositions) ? (look.compositions as Json[]) : [];
    const todo = comps.map((c, i) => ({ i, kind: c.kind, index: list.filter((x) => isObj(x) && x.kind === c.kind).indexOf(c.definition as Json) })).filter((t) => base[t.i]!.passed && t.index >= 0);
    if (!todo.length) return base;
    const answers = await renderer.gate({ scope, look, targets: todo.map((t) => ({ kind: t.kind, index: t.index })), userId });
    todo.forEach((t, n) => {
      const rec = base[t.i]!;
      rec.checks.push(...(answers[n] ?? [{ name: 'render', passed: false, message: 'The render checks gave no answer' }]));
      rec.passed = rec.checks.every((k) => k.passed);
    });
    return base;
  };
  const gateOf = async (scope: CompanyScope, look: Json, comp: { kind: string; definition: unknown }, userId?: string) => (await gateMany(scope, look, [comp], userId))[0]!;

  // Moves the draft into the definition once the whole look is valid with it and the gate passes. A failed gate is recorded on
  // the composition and the draft stays.
  async function publishComposition(scope: CompanyScope, actor: Actor, slug: string, compId: string) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    if (!isObj(comp.draft)) throw conflict('There is no draft to publish');
    const look = await assemble(row, { all: true, swap: { id: comp.id, definition: comp.draft } });
    await checked(look, 'The draft is not valid');
    const gate = await gateOf(scope, look, { kind: comp.kind, definition: comp.draft }, actor.id);
    if (!gate.passed) {
      await dbFor(deps, scope).brandLookComposition.update({ where: { id: comp.id }, data: { gate: gate as unknown as Prisma.InputJsonValue } });
      throw badRequest('The checks did not pass, so the draft was not published', gate.checks.filter((c) => !c.passed).map((c) => ({ path: c.name, message: c.message ?? c.name })));
    }
    await dbFor(deps, scope).$transaction([
      dbFor(deps, scope).brandLookComposition.update({ where: { id: comp.id }, data: { definition: comp.draft as Prisma.InputJsonValue, name: String(comp.draft.name ?? comp.name), draft: Prisma.DbNull, gate: gate as unknown as Prisma.InputJsonValue } }),
      dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { ...stale, updatedById: actor.id } }),
    ]);
    await audit(scope, deps, actor, 'look.composition.publish', 'look', row.id, { look: slug, composition: comp.id });
    return ownView((await findRow(scope, slug))!, true);
  }

  // The `index`th composition of `kind` of a shipped look or of one of this brand's own looks (all of its compositions, enabled or not, in
  // order), as a fresh copy, with the look's name.
  async function sourceComposition(scope: CompanyScope, sourceRef: string, kind: string, index: number): Promise<{ definition: Json; lookName: string }> {
    const p = parseRef(sourceRef);
    if (!p) throw badRequest('That is not a look reference (shipped:<id> or own:<slug>)');
    let list: Json[], lookName: string;
    if (p.source === 'shipped') {
      const l = await shippedById(p.id);
      if (!l) throw notFound('Look not found');
      list = (l.compositions as Json[]).filter((c) => c.kind === kind);
      lookName = String(l.name);
    } else {
      const src = await needRow(scope, p.id);
      list = (await sorted(src.compositions)).filter((c) => c.kind === kind).map((c) => c.definition as Json);
      lookName = src.name;
    }
    const src = Number.isInteger(index) ? list[index] : undefined;
    if (!src) throw notFound(`That look has no ${String(kind).slice(0, 20)} composition number ${String(index).slice(0, 6)}`);
    return { definition: clone(src), lookName };
  }

  // A NEW composition goes through the checks before it is drawn: the look must validate with it (or it is refused), then the gate runs on it
  // as the look would draw it (validation, and with a renderer sample, stress and minimal copy). It is stored with its gate record and switched
  // on only when the gate passed; one that did not pass is kept switched off, so the person can open it in the design editor (whose draft and
  // publish go through the gate again) and nothing unchecked is drawn.
  async function insertComposition(scope: CompanyScope, actor: Actor, row: Row, definition: Json, what: { action: string; detail: Json }) {
    const eng = await lookEngine();
    const kind = String(definition.kind);
    const sameKind = row.compositions.filter((c) => c.kind === kind);
    if (sameKind.length >= eng.LIMITS.perKind) throw conflict(`A look has at most ${eng.LIMITS.perKind} compositions of one kind; remove one first`);
    if (row.compositions.length >= eng.LIMITS.compositions) throw conflict(`A look has at most ${eng.LIMITS.compositions} compositions; remove one first`);
    const all = await assemble(row, { all: true });
    await checked({ ...all, compositions: [...(all.compositions as Json[]), definition] }, 'The composition does not fit this look');
    const drawn = await assemble(row);
    const gate = await gateOf(scope, { ...drawn, compositions: [...(drawn.compositions as Json[]), definition] }, { kind, definition }, actor.id);
    const position = Math.max(-1, ...sameKind.map((c) => c.position)) + 1;
    const created = await dbFor(deps, scope).brandLookComposition.create({ data: { lookId: row.id, companyId: scope.companyId, kind, position, name: String(definition.name), definition: definition as Prisma.InputJsonValue, enabled: gate.passed, gate: gate as unknown as Prisma.InputJsonValue, rule: await newCompositionRule() } });
    await dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { ...stale, updatedById: actor.id } });
    await audit(scope, deps, actor, what.action, 'look', row.id, { look: row.slug, composition: created.id, passed: gate.passed, ...what.detail });
    return { look: await ownView((await findRow(scope, row.slug))!, true), added: addedOf(created.id, gate) };
  }
  const addedOf = (id: string, gate: GateRecord) => ({ id, enabled: gate.passed, passed: gate.passed, ...(gate.passed ? {} : { message: gate.checks.find((k) => !k.passed)?.message ?? 'The checks did not pass' }) });

  // Copies one composition (the `index`th of `kind`) of a shipped look or of one of this brand's own looks into this look.
  async function addCompositionFrom(scope: CompanyScope, actor: Actor, slug: string, from: { sourceRef: string; kind: string; index: number }) {
    const row = await needRow(scope, slug);
    const { definition } = await sourceComposition(scope, from.sourceRef, from.kind, from.index);
    return insertComposition(scope, actor, row, definition, { action: 'look.composition.add', detail: { from: from.sourceRef, kind: from.kind, index: from.index } });
  }

  // "Add a blank design": the engine starter's plain composition of `kind`, added to this look like any new composition.
  async function addBlankComposition(scope: CompanyScope, actor: Actor, slug: string, kind: string) {
    const eng = await lookEngine();
    if (!eng.KINDS.includes(kind)) throw badRequest(`Unknown kind of post: ${String(kind).slice(0, 20)}`);
    const row = await needRow(scope, slug);
    const definition = (await starterEngine()).starterComposition(kind);
    if (!definition) throw badRequest(`There is no blank ${String(kind).slice(0, 20)} design`);
    return insertComposition(scope, actor, row, definition, { action: 'look.composition.add_blank', detail: { kind } });
  }

  // A look started blank: the engine's starter (neutral settings in the brand's own fonts and colours, one plain composition per kind) as a
  // draft of this brand's own, under the name given and a slug derived from it (or the one given).
  async function createBlankLook(scope: CompanyScope, actor: Actor, opts: { name: string; slug?: string }) {
    const eng = await lookEngine();
    const name = String(opts.name ?? '').trim();
    if (!name || name.length > eng.LIMITS.name) throw badRequest(`A look's name is 1 to ${eng.LIMITS.name} characters`);
    if (await dbFor(deps, scope).brandLook.count({ where: { companyId: scope.companyId } }) >= eng.MAX_LOOKS) throw conflict(`Keep at most ${eng.MAX_LOOKS} looks; remove one first`);
    const slug = await chosenSlug(scope, name, opts.slug);
    const { compositions, ...definition } = (await starterEngine()).starterLook({ id: slug, name }) as Json & { compositions: Json[] };
    await checked({ ...definition, compositions }, 'The blank look is not valid');
    const position = (await dbFor(deps, scope).brandLook.aggregate({ where: { companyId: scope.companyId }, _max: { position: true } }))._max.position ?? -1;
    const next: Record<string, number> = {};
    const rule = await newCompositionRule();
    try {
      const row = await dbFor(deps, scope).brandLook.create({
        data: {
          companyId: scope.companyId, slug, name, definition: definition as Prisma.InputJsonValue, origin: 'starter', engineSchema: eng.LOOK_SCHEMA, status: 'draft',
          position: position + 1, createdById: actor.id, updatedById: actor.id,
          compositions: { create: compositions.map((c) => ({ kind: String(c.kind), position: (next[String(c.kind)] = (next[String(c.kind)] ?? -1) + 1), name: String(c.name), definition: c as Prisma.InputJsonValue, enabled: true, rule })) },
        },
        include: WITH_COMPOSITIONS,
      });
      await audit(scope, deps, actor, 'look.create_blank', 'look', row.id, { look: slug });
      return ownView(row, true);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw conflict(`A look with the id "${slug}" exists already; choose another id`);
      throw e;
    }
  }

  // ---- adding a design to the look in use ----

  type Base = { ref: string; name: string; shipped: boolean; status?: string; settings: Json; comps: Array<{ kind: string; name: string; enabled: boolean; definition: Json }>; row?: Row };
  // The look a reference names, as "Add to my look" builds on it: its settings and every composition (enabled or not) in order. A shipped
  // look is given the origin its copy would have, so the panel can send it whole to the preview route.
  async function baseOf(scope: CompanyScope, ref: string | null): Promise<Base | null> {
    const p = parseRef(ref);
    if (!p || ref === null) return null;
    if (p.source === 'shipped') {
      const l = await shippedById(p.id);
      if (!l) return null;
      const { compositions, ...settings } = clone(l) as Json & { compositions: Json[] };
      return { ref, name: String(l.name), shipped: true, settings: { ...settings, origin: `copy:${ref}` }, comps: compositions.map((c) => ({ kind: String(c.kind), name: String(c.name), enabled: true, definition: c })) };
    }
    const row = await findRow(scope, p.id);
    if (!row) return null;
    return { ref, name: row.name, shipped: false, status: row.status, settings: isObj(row.definition) ? clone(row.definition) : {}, row, comps: (await sorted(row.compositions)).map((c) => ({ kind: c.kind, name: c.name, enabled: c.enabled, definition: clone(c.definition as Json) })) };
  }
  // The base look with `definition` added after the last design of its kind, or put in place of the `replace`th design of that kind: `look`
  // holds every composition (what the preview route draws, the design at `index` among the kind), `drawn` only the enabled ones and the new one
  // (what the gate draws).
  function candidateOf(base: Base, definition: Json, kind: string, replace: number | null) {
    const replaced = replace === null ? undefined : base.comps.filter((c) => c.kind === kind)[replace];
    const build = (enabledOnly: boolean) => {
      const list = base.comps.filter((c) => !enabledOnly || c.enabled || c === replaced);
      const out = list.map((c) => (c === replaced ? definition : c.definition));
      const ofKind = list.filter((c) => c.kind === kind);
      let index: number;
      if (replaced) index = ofKind.indexOf(replaced);
      else {
        const last = list.reduce((at, c, i) => (c.kind === kind ? i : at), -1);
        out.splice(last >= 0 ? last + 1 : out.length, 0, definition);
        index = ofKind.length;
      }
      return { look: { ...base.settings, compositions: out } as Json, index };
    };
    const all = build(false);
    return { look: all.look, index: all.index, drawn: build(true).look };
  }
  const copyNameOf = (name: string, max: number) => `${name.slice(0, Math.max(1, max - 8)).trim()} (yours)`;

  // What "Add to my look" would do, nothing stored: the design and its look, the look in use (or none), whether that is shipped (then the
  // brand's own copy is made first, under `copyName`), its designs of the kind (to pick one to replace when the kind is full), and the look the
  // design would be drawn in (`candidate`, with the design at `candidateIndex` among its compositions of the kind) for the preview-design route.
  // `typefaces` says plainly that a design brings no typefaces: a composition names the look's font and colour roles only.
  async function addDesignPlan(scope: CompanyScope, input: { source: string; kind: string; index: number; replace?: number }) {
    const eng = await lookEngine();
    if (!eng.KINDS.includes(input.kind)) throw badRequest(`Unknown kind of post: ${String(input.kind).slice(0, 20)}`);
    const { definition, lookName } = await sourceComposition(scope, input.source, input.kind, input.index);
    const source = { ref: input.source, lookName, name: String(definition.name), kind: input.kind, index: input.index };
    const base = await baseOf(scope, await activeRefOf(scope));
    if (!base) return { source, target: null, designs: [], full: false, perKind: eng.LIMITS.perKind, candidate: null, candidateIndex: null, replace: null, typefaces: TYPEFACES };
    const designs = base.comps.filter((c) => c.kind === input.kind).map((c, index) => ({ index, name: c.name, enabled: c.enabled }));
    const full = designs.length >= eng.LIMITS.perKind;
    const replace = input.replace ?? null;
    if (replace !== null && !designs[replace]) throw notFound('That design is not in the look in use');
    const candidate = replace === null && full ? null : candidateOf(base, definition, input.kind, replace);
    const target = { ref: base.ref, name: base.name, shipped: base.shipped, ...(base.shipped ? { copyName: copyNameOf(base.name, eng.LIMITS.name) } : {}), ...(base.status ? { status: base.status } : {}) };
    return { source, target, designs, full, perKind: eng.LIMITS.perKind, candidate: candidate?.look ?? null, candidateIndex: candidate?.index ?? null, replace, typefaces: TYPEFACES };
  }

  // "Add to my look": adds the `index`th design of `kind` of a look (shipped or the brand's own) to the look IN USE, or puts it in place of the
  // `replace`th design of that kind (the way past the limit of three per kind). The design is drawn in the look's own settings. The checks run
  // first, on the look as it would be drawn: a design that does not pass is refused and nothing is stored. A shipped look in use is read only,
  // so `copy: true` (the person agreed) makes the brand's own copy first, "<name> (yours)", and the design goes into the copy; with `use: true`
  // (agreed too) the copy is published (its checks run) and becomes the look in use. An own look that was ready is published again, so it
  // stays ready. Posts already drawn keep their images. Each step is in the audit log.
  async function addDesignToActive(scope: CompanyScope, actor: Actor, input: { source: string; kind: string; index: number; replace?: number; copy?: boolean; use?: boolean }) {
    const eng = await lookEngine();
    if (!(await dbFor(deps, scope).brandProfile.findUnique({ where: { companyId: scope.companyId }, select: { companyId: true } }))) throw conflict('Save the brand in Settings, Brand first');
    const plan = await addDesignPlan(scope, input);
    if (!plan.target) throw conflict('This engine cannot read the look in use; open it and fix what is listed first');
    if (plan.source.ref === plan.target.ref) throw conflict('That design is already in the look in use; duplicate it on the look\'s page instead');
    if (plan.full && input.replace === undefined) throw conflict(`The look in use already has ${eng.LIMITS.perKind} ${input.kind} designs; choose one to replace`);
    if (plan.target.shipped && !input.copy) throw conflict(`${plan.target.name} is a look we ship and is read only; agree to make your own copy first`);
    if (plan.target.shipped && await dbFor(deps, scope).brandLook.count({ where: { companyId: scope.companyId } }) >= eng.MAX_LOOKS) throw conflict(`Keep at most ${eng.MAX_LOOKS} looks; remove one first`);
    const base = (await baseOf(scope, plan.target.ref))!;
    const { definition } = await sourceComposition(scope, input.source, input.kind, input.index);
    const cand = candidateOf(base, definition, input.kind, input.replace ?? null);
    await checked(cand.look, 'The design does not fit the look in use');
    // the checks, before anything is stored
    const gate = await gateOf(scope, cand.drawn, { kind: input.kind, definition }, actor.id);
    if (!gate.passed) throw badRequest('The checks did not pass in your look, so the design was not added', gate.checks.filter((c) => !c.passed).map((c) => ({ path: c.name, message: c.message ?? c.name })));
    const wasReady = base.status === 'ready';
    let row: Row;
    if (base.shipped) row = (await findRow(scope, (await duplicateLook(scope, actor, plan.target.ref, { name: plan.target.copyName })).slug))!;
    else row = base.row!;
    const replaced = input.replace !== undefined ? (await sorted(row.compositions)).filter((c) => c.kind === input.kind)[input.replace] : undefined;
    let compId: string;
    try {
      if (replaced) {
        await dbFor(deps, scope).brandLookComposition.update({ where: { id: replaced.id }, data: { definition: definition as Prisma.InputJsonValue, name: String(definition.name), draft: Prisma.DbNull, enabled: true, gate: gate as unknown as Prisma.InputJsonValue } });
        compId = replaced.id;
      } else {
        const position = Math.max(-1, ...row.compositions.filter((c) => c.kind === input.kind).map((c) => c.position)) + 1;
        compId = (await dbFor(deps, scope).brandLookComposition.create({ data: { lookId: row.id, companyId: scope.companyId, kind: input.kind, position, name: String(definition.name), definition: definition as Prisma.InputJsonValue, enabled: true, gate: gate as unknown as Prisma.InputJsonValue, rule: await newCompositionRule() } })).id;
      }
      await dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { ...stale, updatedById: actor.id } });
    } catch (e) {
      // a copy made for this design is not left behind half done
      if (base.shipped) await dbFor(deps, scope).brandLook.delete({ where: { id: row.id } }).catch(() => undefined);
      throw e;
    }
    await audit(scope, deps, actor, replaced ? 'look.composition.replace' : 'look.composition.add', 'look', row.id, {
      look: row.slug, composition: compId, from: input.source, kind: input.kind, index: input.index, passed: true, toActive: true,
      ...(replaced ? { replaced: replaced.name } : {}), ...(base.shipped ? { copiedFrom: plan.target.ref } : {}),
    });
    let published = false, used = false;
    let publishProblems: Array<{ path: string; message: string }> = [];
    if (base.shipped ? input.use === true : wasReady) {
      try { await publishLook(scope, actor, row.slug); published = true; }
      catch (e) {
        const details = (e as { details?: unknown }).details;
        publishProblems = Array.isArray(details) ? (details as Array<{ path: string; message: string }>).slice(0, 10) : [{ path: 'look', message: (e as Error).message }];
      }
      if (published && base.shipped) { await setActiveLook(scope, actor, formatRef('own', row.slug)); used = true; }
    }
    return { look: await ownView((await findRow(scope, row.slug))!, true), activeRef: await activeRefOf(scope), copied: base.shipped, used, published, ...(publishProblems.length ? { publishProblems } : {}) };
  }

  async function setCompositionEnabled(scope: CompanyScope, actor: Actor, slug: string, compId: string, enabled: boolean) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    if (comp.enabled !== enabled) {
      if (!enabled && row.compositions.filter((c) => c.enabled && c.id !== comp.id).length === 0) throw conflict('A look keeps at least one composition switched on');
      await dbFor(deps, scope).$transaction([
        dbFor(deps, scope).brandLookComposition.update({ where: { id: comp.id }, data: { enabled } }),
        dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { ...stale, updatedById: actor.id } }),
      ]);
      await audit(scope, deps, actor, 'look.composition.enable', 'look', row.id, { look: slug, composition: comp.id, enabled });
    }
    return ownView((await findRow(scope, slug))!, true);
  }

  // Puts the compositions of one kind in the given order (every id of that kind exactly once); positions become 0, 1, 2...
  async function reorderCompositions(scope: CompanyScope, actor: Actor, slug: string, kind: string, ids: string[]) {
    const row = await needRow(scope, slug);
    const ofKind = row.compositions.filter((c) => c.kind === kind);
    if (ids.length !== ofKind.length || new Set(ids).size !== ids.length || !ids.every((id) => ofKind.some((c) => c.id === id))) throw badRequest(`List every ${String(kind).slice(0, 20)} composition of this look exactly once`);
    // Two passes, because (look, kind, position) is unique: out of the way first, then into place.
    await dbFor(deps, scope).$transaction([
      ...ids.map((id, i) => dbFor(deps, scope).brandLookComposition.update({ where: { id }, data: { position: -(i + 1) } })),
      ...ids.map((id, i) => dbFor(deps, scope).brandLookComposition.update({ where: { id }, data: { position: i } })),
      dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { ...stale, updatedById: actor.id } }),
    ]);
    await audit(scope, deps, actor, 'look.composition.reorder', 'look', row.id, { look: slug, kind });
    return ownView((await findRow(scope, slug))!, true);
  }

  // Moves one composition to a place (0 = first) among those of its kind.
  async function moveComposition(scope: CompanyScope, actor: Actor, slug: string, compId: string, position: number) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    const ids = (await sorted(row.compositions)).filter((c) => c.kind === comp.kind).map((c) => c.id).filter((id) => id !== comp.id);
    ids.splice(Math.min(Math.max(position, 0), ids.length), 0, comp.id);
    return reorderCompositions(scope, actor, slug, comp.kind, ids);
  }

  // Removes a composition, never the last one of its kind (switch it off, or add another first).
  async function removeComposition(scope: CompanyScope, actor: Actor, slug: string, compId: string) {
    const row = await needRow(scope, slug);
    const comp = needComp(row, compId);
    if (row.compositions.filter((c) => c.kind === comp.kind).length <= 1) throw conflict(`This is the only ${comp.kind} composition; switch it off, or add another first`);
    if (comp.enabled && row.compositions.filter((c) => c.enabled && c.id !== comp.id).length === 0) throw conflict('A look keeps at least one composition switched on');
    await dbFor(deps, scope).$transaction([
      dbFor(deps, scope).brandLookComposition.delete({ where: { id: comp.id } }),
      dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { ...stale, updatedById: actor.id } }),
    ]);
    await audit(scope, deps, actor, 'look.composition.remove', 'look', row.id, { look: slug, composition: comp.id });
    return ownView((await findRow(scope, slug))!, true);
  }

  // ---- publishing and activating ----

  // Runs the checks of every enabled composition of an own look (validation, then the render checks) and stores a record on each; a
  // composition whose definition changed since keeps no stale record. Returns the look as the panel reads it.
  async function gateLook(scope: CompanyScope, actor: Actor, slug: string) {
    const row = await needRow(scope, slug);
    const drawn = await assemble(row);
    const enabled = await sorted(row.compositions.filter((c) => c.enabled));
    if (!enabled.length) throw badRequest('The look has no composition switched on');
    await checked(drawn, 'The look is not valid, so it cannot be checked');
    const list = Array.isArray(drawn.compositions) ? (drawn.compositions as unknown[]) : [];
    const records = await gateMany(scope, drawn, enabled.map((c, i) => ({ kind: c.kind, definition: list[i] })), actor.id);
    await dbFor(deps, scope).$transaction(enabled.map((c, i) => dbFor(deps, scope).brandLookComposition.update({ where: { id: c.id }, data: { gate: records[i] as unknown as Prisma.InputJsonValue } })));
    await audit(scope, deps, actor, 'look.gate', 'look', row.id, { look: slug, passed: records.filter((r) => r.passed).length, failed: records.filter((r) => !r.passed).length });
    return ownView((await findRow(scope, slug))!, true);
  }

  // Marks the look ready: the whole look validates as it is drawn, no enabled composition has an invalid pending draft, and every
  // enabled composition has a passing gate record for exactly its current definition (the checks are run now for any that lacks one).
  async function publishLook(scope: CompanyScope, actor: Actor, slug: string) {
    const eng = await lookEngine();
    const row = await needRow(scope, slug);
    const drawn = await assemble(row);
    const enabled = await sorted(row.compositions.filter((c) => c.enabled));
    if (!enabled.length) throw badRequest('The look has no composition switched on');
    await checked(drawn, 'The look is not valid, so it was not published');
    for (const c of row.compositions.filter((x) => x.enabled && isObj(x.draft))) {
      const p = await problemsOf(await assemble(row, { all: true, swap: { id: c.id, definition: c.draft } }));
      if (p.length) throw refuse(`The pending draft of "${c.name}" is not valid; publish a valid one or discard it`, p);
    }
    const list = Array.isArray(drawn.compositions) ? (drawn.compositions as unknown[]) : [];
    const records: Array<GateRecord | null> = [];
    for (const c of enabled) {
      const hash = await compHash(c.definition);
      const g = isObj(c.gate) ? (c.gate as unknown as GateRecord) : null;
      records.push(g && g.passed === true && g.definitionHash === hash ? g : null);
    }
    const missing = enabled.map((c, i) => ({ c, i })).filter((x) => !records[x.i]);
    if (missing.length) {
      const fresh = await gateMany(scope, drawn, missing.map((x) => ({ kind: x.c.kind, definition: list[x.i] })), actor.id);
      for (const [n, x] of missing.entries()) {
        records[x.i] = fresh[n]!;
        await dbFor(deps, scope).brandLookComposition.update({ where: { id: x.c.id }, data: { gate: fresh[n] as unknown as Prisma.InputJsonValue } });
      }
    }
    const checks: GateCheck[] = enabled.map((c, i) => {
      const g = records[i]!;
      return { name: `${c.kind}/${c.name}`, passed: g.passed, ...(g.passed ? {} : { message: g.checks.find((k) => !k.passed)?.message }) };
    });
    if (checks.some((c) => !c.passed)) throw badRequest('The checks did not pass, so the look was not published', checks.filter((c) => !c.passed).map((c) => ({ path: c.name, message: c.message ?? 'did not pass' })));
    const record: GateRecord = { engineVersion: engineVersion(), definitionHash: eng.lookHash(drawn), at: new Date().toISOString(), passed: true, checks };
    await dbFor(deps, scope).brandLook.update({ where: { id: row.id }, data: { status: 'ready', gate: record as unknown as Prisma.InputJsonValue, engineSchema: eng.LOOK_SCHEMA, updatedById: actor.id } });
    await audit(scope, deps, actor, 'look.publish', 'look', row.id, { look: slug });
    return ownView((await findRow(scope, slug))!, true);
  }

  // Makes a look the brand's active one. Only a shipped look or one of the brand's own looks that is ready. The brand pack follows on
  // the next brandDirFor (the caller runs it).
  async function setActiveLook(scope: CompanyScope, actor: Actor, ref: string) {
    const profile = await dbFor(deps, scope).brandProfile.findUnique({ where: { companyId: scope.companyId }, select: { activeLookRef: true } });
    if (!profile) throw conflict('Save the brand in Settings, Brand first');
    const p = parseRef(ref);
    if (!p) throw badRequest('That is not a look reference (shipped:<id> or own:<slug>)');
    if (p.source === 'own') {
      const row = await needRow(scope, p.id);
      if (row.status !== 'ready') throw conflict('Publish the look before it is used');
    }
    if (!(await resolveLook(scope, ref))) throw p.source === 'shipped' ? notFound('Look not found') : conflict('This engine cannot read this look; open it and fix what is listed first');
    await dbFor(deps, scope).brandProfile.update({ where: { companyId: scope.companyId }, data: { activeLookRef: ref, updatedById: actor.id } });
    await audit(scope, deps, actor, 'look.activate', 'look', null, { ref, was: profile.activeLookRef });
    return { activeRef: ref };
  }

  return {
    resolveLook, activeLook, previewTarget, compositionPreviewTarget, draftProblems, listLooks, getLook, lookBriefs, lookForPack,
    duplicateLook, updateLookSettings, deleteLook,
    saveCompositionDraft, discardCompositionDraft, publishComposition, addCompositionFrom, addBlankComposition, createBlankLook, addDesignPlan, addDesignToActive,
    setCompositionEnabled, reorderCompositions, moveComposition, removeComposition,
    publishLook, gateLook, setActiveLook,
    // for the validate route
    problems: (look: unknown) => lookEngine().then((e) => e.validateLook(look, 'look')),
  };
}
export type Looks = ReturnType<typeof createLooks>;

// The service as the app uses it (default gate, the engine's shipped looks), one per Deps.
const services = new WeakMap<object, Looks>();
export const looksFor = (deps: Pick<Deps, 'prisma'>): Looks => {
  let s = services.get(deps);
  if (!s) services.set(deps, (s = createLooks(deps)));
  return s;
};

// ---- the brand pack ------------------------------------------------------------------------------------------------------

// The brand a pack would be written from, with the active look in it: `looks: [<the look>]` and style.direction naming it. A shipped
// look is written as a copy of itself ("copy:shipped:<id>"): the brand file's validator accepts the engine's own origin only for the
// engine's own files. The engine draws a post with it from the brand file (renderPost: style.direction names an entry of looks).
export function packWithLook(brand: Json, look: Json | null): Json {
  if (!look) return brand;
  const entry = look.origin === 'shipped' ? { ...clone(look), origin: `copy:shipped:${String(look.id)}` } : look;
  return { ...brand, looks: [entry], style: { ...(isObj(brand.style) ? brand.style : {}), direction: String(look.id) } };
}
