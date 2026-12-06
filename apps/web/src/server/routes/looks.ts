// Admin only: the brand's looks (Settings, Looks). Mounted at /api/settings/looks. A look is a whole way of composing a post, as
// data (packages/engine/lib/design/look.ts); services/looks.ts says what each call does. A look is named by a reference,
// `shipped:<id>` (the engine's own, read only) or `own:<slug>`; the company is never taken from a request (companyScope).
//
//   GET    /                                 the looks (shipped, own), the active reference, the engine catalogue and the limits
//   GET    /:ref                             one look in full (an own look with its drafts and gate records)
//   POST   /duplicate                        { source, name?, slug? } a copy of a shipped or own look, as a draft of the brand's own
//   POST   /blank                            { name, slug? } a look started blank (the engine's starter), as a draft of the brand's own
//   POST   /add-design/plan                  { source, kind, index, replace? } what "Add to my look" would do, nothing stored
//   POST   /add-design                       { source, kind, index, replace?, copy?, use? } add a design of any look to the look in use
//   POST   /validate                         { definition } what is wrong with a whole look, nothing stored: { problems }
//   POST   /preview                          { ref | look, kinds? } one picture per kind with warnings and the look's hash; 501 without a renderer
//   POST   /preview-design                   { ref | look, kind, index, draft?, scenario?, withRects? } one design drawn on its own with the
//                                            rectangle of each element: { hash, image, rects, warnings, problems }; 501 without a renderer
//   PUT    /active                           { ref } the brand's look (a shipped look or a ready own one); every post is drawn by it
//   PUT    /:slug/settings                   { definition } the look without compositions
//   POST   /:slug/compositions               { source, kind, index } copy one composition from any shipped look or an own look
//   POST   /:slug/compositions/blank         { kind } add the engine starter's plain composition of a kind
//   POST   /:slug/compositions/:id/validate  { definition } what is wrong with a draft of the composition, nothing stored: { problems }
//   PUT    /:slug/compositions/:id/draft     { definition } unpublished edits of a composition
//   DELETE /:slug/compositions/:id/draft     discard them
//   POST   /:slug/compositions/:id/publish   the draft becomes the composition (when the gate passes)
//   PATCH  /:slug/compositions/:id           { enabled?, position? }
//   PATCH  /:slug/compositions/:id/rule      the composition's usage rule (keys left out keep their stored value); audited rule.update
//   DELETE /:slug/compositions/:id           remove it (never the last of its kind)
//   POST   /:slug/publish                    the look is ready
//   POST   /:slug/gate                       the render checks of every enabled design, stored on each: { look }
//   GET    /fonts/:family/:file              a shipped font file (allow-listed by the engine's font library), for the typeface cards
//   DELETE /:slug                            remove a look (refused while active)
//
// And for the post editor and the AI, any signed-in person: GET /api/looks/brief (lookBriefsRoute below), for the post editor's Design
// choice GET /api/looks/designs/:kind (a picture of each design of a kind of the active look), and for the Templates page's "In use" tab
// GET /api/looks/in-use (the active look's name, origin and designs with their rules, no definitions).
// Every change to what the brand draws writes the company's brand folder again (brandDirFor).
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps } from '../deps.js';
import { engineImport } from '../engine/root.js';
import { badRequest, notFound, readJson } from '../http.js';
import { requireCompany } from '../middleware.js';
import { brandDirFor } from '../services/brand-settings.js';
import { fontFamilies, lookEngine, looksFor, lookCatalogue, lookLimits, lookRenderer, PREVIEW_UNAVAILABLE, SLUG, type CompositionRect } from '../services/looks.js';
import { rulesFor } from '../services/rules.js';
import { actorOf, companyScope } from '../scope.js';

// The engine's shipped font files, by the library's own list (design/fonts/library.json): `${family}/${file}` -> the file on disk. A request's
// words are only ever looked up here; no part of a request becomes a path.
let fontFiles: Promise<Map<string, string>> | null = null;
const allowedFonts = (): Promise<Map<string, string>> => (fontFiles ??= (async () => {
  const [lib, core] = await Promise.all([
    engineImport<{ fontLibrary(): Array<{ family: string; dir: string; files: Array<{ file: string }> }> }>('design/font-library'),
    engineImport<{ ENGINE_DIR: string }>('core'),
  ]);
  const map = new Map<string, string>();
  for (const f of lib.fontLibrary()) for (const x of f.files) map.set(`${f.family}/${x.file}`, path.join(core.ENGINE_DIR, 'design', 'fonts', f.dir, x.file));
  return map;
})());

const REF = /^(shipped|own):[a-z0-9][a-z0-9-]{0,39}$/;
const ref = z.string().regex(REF, 'Use shipped:<id> or own:<slug>');
const definition = z.record(z.string(), z.unknown());

const duplicateBody = z.object({ source: ref, name: z.string().trim().min(1).max(40).optional(), slug: z.string().regex(SLUG, 'Lowercase letters, digits and - only').optional() }).strict();
const definitionBody = z.object({ definition }).strict();
const addBody = z.object({ source: ref, kind: z.string().min(1).max(20), index: z.number().int().min(0).max(40) }).strict();
const blankBody = z.object({ name: z.string().trim().min(1).max(40), slug: z.string().regex(SLUG, 'Lowercase letters, digits and - only').optional() }).strict();
const blankDesignBody = z.object({ kind: z.string().min(1).max(20) }).strict();
const planBody = z.object({ source: ref, kind: z.string().min(1).max(20), index: z.number().int().min(0).max(40), replace: z.number().int().min(0).max(40).optional() }).strict();
const addToActiveBody = planBody.extend({ copy: z.boolean().optional(), use: z.boolean().optional() }).strict();
const patchBody = z.object({ enabled: z.boolean().optional(), position: z.number().int().min(0).max(40).optional() }).strict();
// One picture per kind: { ref } or { look } (a whole look, as the panel holds it), and optionally the kinds wanted.
const previewBody = z.object({ ref: ref.optional(), look: definition.optional(), kinds: z.array(z.string().min(1).max(20)).max(7).optional() }).strict();
// One design on its own: which composition (the `index`th of `kind` among all the look's), an unsaved draft of it, the copy to draw it with.
const designPreviewBody = z.object({
  ref: ref.optional(), look: definition.optional(), kind: z.string().min(1).max(20), index: z.number().int().min(0).max(40), draft: definition.optional(),
  scenario: z.enum(['sample', 'stress', 'minimal']).default('sample'), withRects: z.boolean().default(true),
}).strict();
const activeBody = z.object({ ref }).strict();

export function looksBriefRoute(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));
  // The active look's kinds, variants, fields and budgets (lookBrief), or { look: null } when the engine cannot read it.
  app.get('/brief', async (c) => {
    await brandDirFor(deps, companyScope(c));
    return c.json({ look: await looksFor(deps).lookBriefs(companyScope(c)) });
  });
  // The look in use for the Templates page's "In use" tab, for every role: its name, origin (and pack), status and designs (kind, name,
  // enabled, hasDraft, rule), no definitions: { look } or { look: null }. Its samples come from /designs/:kind below.
  app.get('/in-use', async (c) => c.json({ look: await looksFor(deps).inUse(companyScope(c)) }));
  // A picture of each design of one kind of the active look (sample copy), for the post editor's Design choice: { ref, designs: [{ index, ok,
  // image?, error? }], notice? }, { ref: null, designs: [] } with no look, 501 without a renderer (the editor then names the designs).
  app.get('/designs/:kind', async (c) => {
    const kind = c.req.param('kind');
    const eng = await lookEngine();
    if (!eng.KINDS.includes(kind)) throw badRequest(`Unknown kind of post: ${kind.slice(0, 20)}`);
    const r = lookRenderer();
    if (!r?.designSamples) return c.json({ error: PREVIEW_UNAVAILABLE }, 501);
    await brandDirFor(deps, companyScope(c));
    const active = await looksFor(deps).activeLook(companyScope(c));
    if (!active) return c.json({ ref: null, designs: [] });
    const answer = await r.designSamples({ scope: companyScope(c), look: active.look, kind, userId: c.get('user').id, packVersionId: active.packVersionId });
    if (answer.superseded) return c.json({ ref: active.ref, designs: [], superseded: true });
    return c.json({
      ref: active.ref,
      designs: answer.designs.slice(0, 20).map((d) => ({ index: d.index, ok: d.ok, ...(d.ok && d.image ? { image: d.image } : {}), ...(d.error ? { error: String(d.error).slice(0, 300) } : {}) })),
      ...(answer.notice ? { notice: String(answer.notice).slice(0, 300) } : {}),
    });
  });
  return app;
}

export function lookRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps, 'owner', 'admin'));
  const looks = looksFor(deps);
  const slugOf = (c: { req: { param(n: string): string } }) => c.req.param('slug');

  app.get('/', async (c) => {
    const list = await looks.listLooks(companyScope(c));
    return c.json({ ...list, catalogue: await lookCatalogue(), limits: await lookLimits(), fonts: await fontFamilies() });
  });

  app.post('/duplicate', async (c) => {
    const body = await readJson(c, duplicateBody);
    return c.json({ look: await looks.duplicateLook(companyScope(c), c.get('user'), body.source, { name: body.name, slug: body.slug }) }, 201);
  });

  app.post('/blank', async (c) => {
    const body = await readJson(c, blankBody);
    return c.json({ look: await looks.createBlankLook(companyScope(c), c.get('user'), { name: body.name, slug: body.slug }) }, 201);
  });

  // "Add to my look": what it would do (the look in use, a copy to make, the designs to replace, the look to preview the design in), then do it.
  app.post('/add-design/plan', async (c) => c.json(await looks.addDesignPlan(companyScope(c), await readJson(c, planBody))));
  app.post('/add-design', async (c) => {
    const r = await looks.addDesignToActive(companyScope(c), c.get('user'), await readJson(c, addToActiveBody));
    await brandDirFor(deps, companyScope(c));
    return c.json(r, 201);
  });

  app.post('/validate', async (c) => {
    const { definition: d } = await readJson(c, definitionBody);
    return c.json({ problems: await looks.problems(companyScope(c), d) });
  });

  app.post('/preview', async (c) => {
    const r = lookRenderer();
    if (!r) return c.json({ error: PREVIEW_UNAVAILABLE }, 501);
    const body = await readJson(c, previewBody);
    const target = await looks.previewTarget(companyScope(c), body);
    const eng = await lookEngine();
    const bad = (body.kinds ?? []).find((k) => !eng.KINDS.includes(k));
    if (bad) throw badRequest(`Unknown kind of post: ${bad.slice(0, 20)}`);
    const answer = await r.preview({ scope: companyScope(c), look: target.look, kinds: body.kinds ?? eng.KINDS, userId: c.get('user').id, packVersionId: target.packVersionId });
    return c.json({ hash: target.hash, samples: answer.samples, ...(answer.superseded ? { superseded: true } : {}) });
  });

  // The renderer's rectangles, kept to what the editor can use: an address of digits and dots, finite numbers, at most 200.
  const cleanRects = (rects: CompositionRect[] | undefined): CompositionRect[] => (Array.isArray(rects) ? rects : [])
    .filter((r) => r && typeof r.el === 'string' && /^[0-9]+(\.[0-9]+)*$/.test(r.el) && [r.x, r.y, r.w, r.h].every((n) => Number.isFinite(n)))
    .slice(0, 200).map((r) => ({ el: r.el, x: r.x, y: r.y, w: r.w, h: r.h, rot: Number.isFinite(r.rot) ? r.rot : 0 }));
  app.post('/preview-design', async (c) => {
    const r = lookRenderer();
    if (!r?.previewComposition) return c.json({ error: PREVIEW_UNAVAILABLE }, 501);
    const body = await readJson(c, designPreviewBody);
    const target = await looks.compositionPreviewTarget(companyScope(c), body);
    // an unfinished draft is not drawn: the editor shows what is wrong and keeps its sketch
    if (target.problems.length) return c.json({ hash: '', rects: [], warnings: [], problems: target.problems });
    const answer = await r.previewComposition({ scope: companyScope(c), look: target.look, kind: body.kind, index: target.index, scenario: body.scenario, withRects: body.withRects, userId: c.get('user').id, packVersionId: target.packVersionId });
    // a newer request from the same person for this look replaced this one while it waited: the editor keeps what it has
    if (answer.superseded) return c.json({ hash: target.hash, rects: [], warnings: [], problems: [], superseded: true });
    return c.json({
      hash: target.hash, ...(answer.image ? { image: answer.image } : {}), rects: cleanRects(answer.rects),
      warnings: (answer.warnings ?? []).slice(0, 30).map((w) => String(w).slice(0, 300)), problems: answer.error ? [{ path: 'definition', message: String(answer.error).slice(0, 300) }] : [],
    });
  });

  app.put('/active', async (c) => {
    const body = await readJson(c, activeBody);
    const r = await looks.setActiveLook(companyScope(c), c.get('user'), body.ref);
    await brandDirFor(deps, companyScope(c));
    return c.json(r);
  });

  app.put('/:slug/settings', async (c) => {
    const { definition: d } = await readJson(c, definitionBody);
    return c.json({ look: await looks.updateLookSettings(companyScope(c), c.get('user'), slugOf(c), d) });
  });

  app.post('/:slug/compositions', async (c) => {
    const body = await readJson(c, addBody);
    return c.json(await looks.addCompositionFrom(companyScope(c), c.get('user'), slugOf(c), { sourceRef: body.source, kind: body.kind, index: body.index }), 201);
  });

  app.post('/:slug/compositions/blank', async (c) => {
    const body = await readJson(c, blankDesignBody);
    return c.json(await looks.addBlankComposition(companyScope(c), c.get('user'), slugOf(c), body.kind), 201);
  });

  app.post('/:slug/compositions/:id/validate', async (c) => {
    const { definition: d } = await readJson(c, definitionBody);
    return c.json(await looks.draftProblems(companyScope(c), slugOf(c), c.req.param('id'), d));
  });

  app.put('/:slug/compositions/:id/draft', async (c) => {
    const { definition: d } = await readJson(c, definitionBody);
    return c.json({ look: await looks.saveCompositionDraft(companyScope(c), c.get('user'), slugOf(c), c.req.param('id'), d) });
  });

  app.delete('/:slug/compositions/:id/draft', async (c) => c.json({ look: await looks.discardCompositionDraft(companyScope(c), c.get('user'), slugOf(c), c.req.param('id')) }));

  app.post('/:slug/compositions/:id/publish', async (c) => c.json({ look: await looks.publishComposition(companyScope(c), c.get('user'), slugOf(c), c.req.param('id')) }));

  app.patch('/:slug/compositions/:id', async (c) => {
    const body = await readJson(c, patchBody);
    if (body.enabled === undefined && body.position === undefined) throw badRequest('Say what to change: enabled or position');
    const scope = companyScope(c), actor = c.get('user'), id = c.req.param('id');
    let look: unknown = null;
    if (body.enabled !== undefined) look = await looks.setCompositionEnabled(scope, actor, slugOf(c), id, body.enabled);
    if (body.position !== undefined) look = await looks.moveComposition(scope, actor, slugOf(c), id, body.position);
    return c.json({ look });
  });

  // A template's usage rule (services/rules.ts): when it may draw a post, how often, on which networks. Owner or admin (this whole family).
  app.patch('/:slug/compositions/:id/rule', async (c) => {
    let raw: unknown;
    try { raw = await c.req.json(); } catch { throw badRequest('The request body must be JSON'); }
    const scope = companyScope(c);
    await rulesFor(deps).setCompositionRule(scope, actorOf(c), slugOf(c), c.req.param('id'), raw);
    return c.json({ look: await looks.getLook(scope, `own:${slugOf(c)}`) });
  });

  app.delete('/:slug/compositions/:id', async (c) => c.json({ look: await looks.removeComposition(companyScope(c), c.get('user'), slugOf(c), c.req.param('id')) }));

  app.post('/:slug/publish', async (c) => c.json({ look: await looks.publishLook(companyScope(c), c.get('user'), slugOf(c)) }));

  // The render checks of every enabled design (sample, stress and minimal copy), stored on each design; the look as the panel reads it.
  app.post('/:slug/gate', async (c) => c.json({ look: await looks.gateLook(companyScope(c), c.get('user'), slugOf(c)) }));

  app.delete('/:slug', async (c) => {
    await looks.deleteLook(companyScope(c), c.get('user'), slugOf(c));
    return c.json({ ok: true });
  });

  // A shipped font file for the panel's typeface cards (@font-face): only a family and file the engine's library lists are served.
  app.get('/fonts/:family/:file', async (c) => {
    const file = (await allowedFonts()).get(`${c.req.param('family')}/${c.req.param('file')}`);
    if (!file) throw notFound('Font not found');
    return new Response(new Uint8Array(await fs.promises.readFile(file)), { headers: { 'content-type': 'font/woff2', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' } });
  });

  // Last, so that /validate, /preview, /duplicate and /active are never taken for a reference.
  app.get('/:ref', async (c) => c.json({ look: await looks.getLook(companyScope(c), c.req.param('ref')) }));

  return app;
}
