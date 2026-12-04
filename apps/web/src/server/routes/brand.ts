// Admin only: the brand (Settings, Brand) and its design references. Mounted at /api/settings/brand.
//
//   GET    /                      the settings in force, whether they are saved, the logos, the font and the contrast checks
//   PUT    /                      save the settings (checked by the engine's own brand validator before they are stored)
//   POST   /preview               what unsaved settings would give: the page colours, the contrast checks, the adjusted colours
//   PUT    /advanced              a brand.json fragment, for people who know the engine's brand file
//   POST   /logo/:which           the full logo or the mark (PNG); :which is full | mark
//   GET    /logo/:which           the uploaded file
//   POST   /font?role=            a woff2 font with its family name: body (default: text, and headlines unless they have their
//                                 own), display (headlines) or label (labels and footers)
//   DELETE /font?role=            back to the built-in font for that role
//   GET    /font/:role            the stored font of a role (its latin file), for the page's preview; :role is body | display | label
//   GET    /google-fonts          the curated Google Fonts the type roles can use (family, category, weights, licence, note)
//   POST   /google-font           { role, family }: download that family from Google Fonts once, in every weight the role is drawn
//                                 at (or the nearest it has), and store it as the role's font, like an upload
//                                 (services/google-fonts.ts)
//   POST   /import                a brand pack's brand.json, its two logos and its optional font, all at once
//   GET    /references            the design references, each with a short-lived picture address
//   POST   /references            upload a picture (and a note); the AI describes it in the background
//   PATCH  /references/:id        the note, the brief and whether drafts use it
//   POST   /references/:id/analyse  ask the AI again
//   GET    /references/:id/proposal  the style settings the AI proposes, beside the ones in force (nothing is saved)
//   POST   /references/:id/apply     accept them: the proposal applied over the settings in force, checked and saved
//   DELETE /references/:id
//
// companyBrandRoutes, mounted at /api/brand, for every member of an active company (any role):
//
//   GET    /                      the company's brand as the web app's frame shows it: name, website, time zone, logo address
//   GET    /logo-mark.png         the company's logo mark (another company's, or none uploaded: 404)
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { audit, type AuditActor } from '../audit.js';
import { brandInfoFor } from '../brand.js';
import type { AppEnv, Deps } from '../deps.js';
import { badRequest, HttpError, notFound, readJson } from '../http.js';
import { requireCompany } from '../middleware.js';
import { enqueueTracked } from '../services/activity.js';
import {
  advancedSchema, applyProposal, assetsOf, baseBrand, bodyFont, brandFromProfile, fontFileKeys, proposalOf, brandProblems, brandSettingsSchema, contrastChecks, explicitRoles, paletteChanges, currentSettings, splitPackBrand, brandDirFor, BrandUnavailable, DEMO_BRAND_DIR,
  familyWeightsOf, nearestWeights, storedWeights, type AssetFont, type BrandAssets,
} from '../services/brand-settings.js';
import { fetchGoogleFont, findGoogleFont, GOOGLE_FONT_CATEGORIES, GOOGLE_FONTS, GoogleFontError } from '../services/google-fonts.js';
import { privateKey } from '../storage/types.js';
import { sniffImage } from './vault.js';
import { dbFor, companyScope, storageOf, type CompanyScope } from '../scope.js';

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const MAX_FONT_BYTES = 2 * 1024 * 1024;
const FONT_ROLES = ['body', 'display', 'label'] as const;
// The families the engine ships; an uploaded font takes a name of its own so its files never mix with these.
const BUILT_IN_FAMILIES = ['Inter', 'IBM Plex Mono'];
// The browser scales a reference down before it uploads it; the AI accepts up to 5 MB per picture.
const MAX_REFERENCE_BYTES = 5 * 1024 * 1024;
const MAX_REFERENCES = 24;
const URL_TTL_SECONDS = 15 * 60;

// Width and height from a PNG's header (IHDR), or null.
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  if (sniffImage(buf)?.type !== 'image/png' || buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  return width > 0 && height > 0 && width <= 20000 && height <= 20000 ? { width, height } : null;
}

const isWoff2 = (buf: Buffer) => buf.length > 48 && buf.toString('latin1', 0, 4) === 'wOF2';

const fontFamily = z.string().trim().regex(/^[A-Za-z0-9 _-]{1,40}$/, 'Use letters, digits, spaces, _ and - (up to 40)');
// Only a family of the curated list: no address is ever made from what the browser sent. The weights are the ones the role is
// drawn at (worked out on the server); `weight`, which older pages send, must be one the family offers and is brought as well.
const googleFontBody = z.object({
  role: z.enum(FONT_ROLES),
  family: z.string().max(60).refine((f) => !!findGoogleFont(f), 'Choose a family from the list'),
  weight: z.number().int().optional(),
}).strict().superRefine((b, ctx) => {
  const g = findGoogleFont(b.family);
  if (g && b.weight !== undefined && !g.weights.includes(b.weight)) ctx.addIssue({ code: 'custom', path: ['weight'], message: `${g.family} comes in ${g.weights.join(', ')}` });
});
// What a role's font is called on the page when its own name is taken (by the built-in fonts or another role's font).
const ROLE_SUFFIX = { body: 'Body', display: 'Headline', label: 'Label' } as const;
const referencePatch = z.object({
  note: z.string().trim().max(500).optional(),
  brief: z.string().trim().min(1).max(2000).optional(),
  enabled: z.boolean().optional(),
}).strict();

async function readFile(c: { req: { parseBody(): Promise<Record<string, unknown>> } }): Promise<{ file: File; form: Record<string, unknown> }> {
  let form: Record<string, unknown>;
  try { form = await c.req.parseBody(); } catch { throw new HttpError(400, 'Send the file as multipart form data in a field named "file"'); }
  const file = form.file;
  if (!(file instanceof File)) throw new HttpError(400, 'Send the file as multipart form data in a field named "file"');
  if (file.size === 0) throw new HttpError(400, 'The file is empty');
  return { file, form };
}

const safeStem = (name: string) => (name.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'reference';

export function brandRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps, 'owner', 'admin'));

  const profile = (scope: CompanyScope) => dbFor(deps, scope).brandProfile.findUnique({ where: { companyId: scope.companyId } });

  // The row, made from the settings in force when there is none yet (the first upload or Advanced save creates it).
  async function ensureProfile(scope: CompanyScope, actorId: string) {
    const existing = await profile(scope);
    if (existing) return existing;
    return dbFor(deps, scope).brandProfile.create({ data: { companyId: scope.companyId, settings: currentSettings(null) as unknown as Prisma.InputJsonValue, updatedById: actorId } });
  }

  // The colours posts use (every role, set or made from the four colours), the readability checks (marking the pairs that use a
  // colour people set themselves) and the derived colours that were moved, for a brand.json. When the Advanced fragment sets the
  // palette (an imported pack), the form's colours are not what posts use, so nothing counts as moved.
  const ADVANCED_PALETTE = ['grounds', 'text', 'accents', 'surfaces'];
  function look(settings: ReturnType<typeof currentSettings>, brand: Record<string, unknown>, advanced: unknown) {
    const fromAdvanced = !!advanced && typeof advanced === 'object' && ADVANCED_PALETTE.some((k) => k in (advanced as object));
    const pick = (k: string) => (brand[k] ?? {}) as Record<string, unknown>;
    const explicit = explicitRoles(settings);
    const surfaces = pick('surfaces'), text = pick('text');
    return {
      checks: contrastChecks(brand, explicit),
      changes: fromAdvanced ? [] : paletteChanges(settings, brand),
      explicit,
      palette: {
        grounds: pick('grounds'), text: { ...text, inverse: text.inverse ?? '#FFFFFF' }, accents: pick('accents'),
        surfaces: { panel: surfaces.panel, card: surfaces.card, outline: surfaces.outline ?? text.ink },
      },
    };
  }
  const profileFields = (p: Awaited<ReturnType<typeof profile>>) => ({
    advanced: p?.advanced ?? {}, logoFullWidth: p?.logoFullWidth ?? null, logoFullHeight: p?.logoFullHeight ?? null, fontFamily: p?.fontFamily ?? null, fontKey: p?.fontKey ?? null, assets: p?.assets ?? {},
  });

  // A Google font says which weights it brought and, when the brand now draws its family at a weight the family has but the
  // font was stored without (the headline weight changed, or it was stored with one weight only), which ones picking it again
  // would add; until then the nearest stored weight stands in.
  const fontSource = (role: (typeof FONT_ROLES)[number], a: AssetFont | null | undefined, brand: Record<string, unknown>) => {
    if (!a) return null;
    const file = `/api/settings/brand/font/${role}`;
    if (!a.source) return { family: a.family, source: 'upload' as const, file };
    const weights = storedWeights(a).length ? storedWeights(a) : [a.source.weight!];
    const offered = findGoogleFont(a.source.family)?.weights ?? weights;
    const missing = nearestWeights(offered, familyWeightsOf(brand, a.family)).filter((w) => !weights.includes(w));
    return { family: a.family, source: 'google' as const, google: { family: a.source.family, weights, missing }, file };
  };

  async function view(scope: CompanyScope) {
    const p = await profile(scope);
    const settings = currentSettings(p);
    const brand = brandFromProfile({ settings, ...profileFields(p) }, settings);
    // A saved brand that cannot be written out is shown here all the same (this is where it is fixed), with the reason nothing is drawn.
    const state = await brandDirFor(deps, scope).catch((e: unknown) => (e instanceof BrandUnavailable ? e : Promise.reject(e)));
    const assets = assetsOf(p?.assets);
    return {
      saved: !!p,
      // What draws the company's posts now: its own brand; until its first save, the demo pack (read-only); or nothing, and why.
      drawnWith: state instanceof BrandUnavailable
        ? { source: 'unavailable' as const, pack: null, problem: state.message, details: Array.isArray(state.details) ? state.details.map(String) : [] }
        : state.source === 'database' ? { source: 'database' as const, pack: null } : { source: 'pack' as const, pack: DEMO_BRAND_DIR },
      settings,
      logos: {
        full: p?.logoFullKey ? '/api/settings/brand/logo/full' : null,
        mark: p?.logoMarkKey ? '/api/settings/brand/logo/mark' : null,
        fullSize: p?.logoFullWidth && p.logoFullHeight ? [p.logoFullWidth, p.logoFullHeight] : null,
      },
      font: p?.fontKey ? { family: p.fontFamily } : null,
      // The style layer's uploads: a display font and a label font.
      fonts: { body: p?.fontKey ? p.fontFamily : null, display: assets.display?.family ?? null, label: assets.label?.family ?? null },
      // Where each role's font came from, and the address of its file for the page's preview.
      fontSources: Object.fromEntries(FONT_ROLES.map((r) => [r, fontSource(r, r === 'body' ? (p ? bodyFont(p) : null) : assets[r], brand)])),
      advanced: p?.advanced ?? {},
      ...look(settings, brand, p?.advanced),
      // Images cannot be made until the logo and the mark are uploaded.
      logosMissing: p ? (!(state instanceof BrandUnavailable) && state.logosMissing) || !p.logoFullKey || !p.logoMarkKey : false,
      updatedAt: p?.updatedAt ?? null,
    };
  }

  app.get('/', async (c) => c.json(await view(companyScope(c))));

  // Nothing is saved: the page asks this while people pick colours, so the checks and the preview follow the form.
  app.post('/preview', async (c) => {
    const settings = await readJson(c, brandSettingsSchema);
    const p = await profile(companyScope(c));
    const brand = brandFromProfile({ settings, ...profileFields(p) }, settings);
    return c.json(look(settings, brand, p?.advanced));
  });

  app.put('/', async (c) => {
    const actor = c.get('user');
    const settings = await readJson(c, brandSettingsSchema);
    const existing = await profile(companyScope(c));
    const candidate = brandFromProfile({ settings, ...profileFields(existing) }, settings);
    const problems = brandProblems(candidate);
    if (problems.length) throw badRequest('The brand is not valid', problems);
    if (existing?.logoFullWidth && settings.logo.wordmarkFrom >= existing.logoFullWidth) throw badRequest('The brand is not valid', ['The wordmark must start inside the logo']);
    const json = settings as unknown as Prisma.InputJsonValue;
    await dbFor(deps, companyScope(c)).brandProfile.upsert({ where: { companyId: companyScope(c).companyId }, create: { companyId: companyScope(c).companyId, settings: json, updatedById: actor.id }, update: { settings: json, updatedById: actor.id } });
    await audit(companyScope(c), deps, actor, 'brand.update', 'brand', 'brand', { name: settings.name, firstSave: !existing });
    return c.json(await view(companyScope(c)));
  });

  app.put('/advanced', async (c) => {
    const actor = c.get('user');
    const body = await readJson(c, advancedSchema);
    const p = await ensureProfile(companyScope(c), actor.id);
    const candidate = brandFromProfile({ ...p, advanced: body.advanced as Prisma.JsonValue });
    const problems = brandProblems(candidate);
    if (problems.length) throw badRequest('The brand is not valid with these Advanced settings', problems);
    await dbFor(deps, companyScope(c)).brandProfile.update({
      where: { companyId: companyScope(c).companyId },
      data: { advanced: body.advanced as Prisma.InputJsonValue, updatedById: actor.id },
    });
    await audit(companyScope(c), deps, actor, 'brand.advanced.update', 'brand', 'brand', { keys: Object.keys(body.advanced).slice(0, 30) });
    return c.json(await view(companyScope(c)));
  });

  app.post('/logo/:which', async (c) => {
    const actor = c.get('user');
    const which = c.req.param('which');
    if (which !== 'full' && which !== 'mark') throw notFound();
    const { file } = await readFile(c);
    if (file.size > MAX_LOGO_BYTES) throw new HttpError(413, 'The logo is larger than 2 MB');
    const bytes = Buffer.from(await file.arrayBuffer());
    const size = pngSize(bytes);
    if (!size) throw new HttpError(415, 'The logo must be a PNG file (a transparent background works best)');
    const p = await ensureProfile(companyScope(c), actor.id);
    const key = privateKey(companyScope(c), 'brand', `logo-${which}.png`);
    await storageOf(deps, companyScope(c)).putObject(key, bytes, 'image/png');
    const old = which === 'full' ? p.logoFullKey : p.logoMarkKey;
    if (which === 'full') {
      const settings = currentSettings(p);
      // A new logo: the wordmark position from the form (the page measures it), else where the old one was if it still fits.
      const from = Number(c.req.query('wordmarkFrom'));
      const gap = Number(c.req.query('markGap'));
      const logo = {
        wordmarkFrom: Number.isInteger(from) && from >= 0 && from < size.width ? from : settings.logo.wordmarkFrom < size.width ? settings.logo.wordmarkFrom : 0,
        markGap: Number.isInteger(gap) && gap >= 0 && gap < size.width ? gap : settings.logo.markGap,
      };
      await dbFor(deps, companyScope(c)).brandProfile.update({ where: { companyId: companyScope(c).companyId }, data: { logoFullKey: key, logoFullWidth: size.width, logoFullHeight: size.height, settings: { ...settings, logo } as unknown as Prisma.InputJsonValue, updatedById: actor.id } });
    } else {
      await dbFor(deps, companyScope(c)).brandProfile.update({ where: { companyId: companyScope(c).companyId }, data: { logoMarkKey: key, updatedById: actor.id } });
    }
    if (old) await storageOf(deps, companyScope(c)).deleteObject(old).catch(() => undefined);
    await audit(companyScope(c), deps, actor, 'brand.logo.upload', 'brand', 'brand', { which, width: size.width, height: size.height, bytes: bytes.length });
    return c.json(await view(companyScope(c)));
  });

  app.get('/logo/:which', async (c) => {
    const p = await profile(companyScope(c));
    const key = c.req.param('which') === 'full' ? p?.logoFullKey : c.req.param('which') === 'mark' ? p?.logoMarkKey : null;
    if (!key) throw notFound();
    const body = await storageOf(deps, companyScope(c)).getObject(key);
    return c.body(new Uint8Array(body), 200, { 'content-type': 'image/png', 'cache-control': 'private, no-store' });
  });

  // Which type role a font upload is for: body (the sans: text, and headlines unless they have their own), display or label.
  const fontRole = (q: string | undefined) => {
    const role = q ?? 'body';
    if (!(FONT_ROLES as readonly string[]).includes(role)) throw badRequest('The request is not valid', [{ path: 'role', message: `Choose one of ${FONT_ROLES.join(', ')}` }]);
    return role as (typeof FONT_ROLES)[number];
  };
  const saveAssets = (scope: CompanyScope, assets: BrandAssets, actorId: string) => dbFor(deps, scope).brandProfile.update({ where: { companyId: scope.companyId }, data: { assets: assets as Prisma.InputJsonValue, updatedById: actorId } });

  app.post('/font', async (c) => {
    const actor = c.get('user');
    const role = fontRole(c.req.query('role'));
    const { file, form } = await readFile(c);
    if (file.size > MAX_FONT_BYTES) throw new HttpError(413, 'The font is larger than 2 MB');
    const family = fontFamily.safeParse(form.family);
    if (!family.success) throw badRequest('The request is not valid', [{ path: 'family', message: family.error.issues[0]?.message ?? 'Give the font family a name' }]);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!isWoff2(bytes)) throw new HttpError(415, 'The font must be a .woff2 file');
    const p = await ensureProfile(companyScope(c), actor.id);
    const assets = assetsOf(p.assets);
    // Each uploaded font has a family name of its own, so two files never claim the same family.
    const others = [
      ...(role === 'body' ? [] : BUILT_IN_FAMILIES), ...(role !== 'body' && p.fontFamily ? [p.fontFamily] : []),
      ...(['display', 'label'] as const).filter((r) => r !== role).map((r) => assets[r]?.family).filter((f): f is string => !!f),
    ];
    if (others.some((f) => f.toLowerCase() === family.data.toLowerCase())) throw badRequest('The request is not valid', [{ path: 'family', message: `"${family.data}" is already the name of another font; give this one its own name` }]);
    const key = privateKey(companyScope(c), 'brand', `${role}.woff2`);
    await storageOf(deps, companyScope(c)).putObject(key, bytes, 'font/woff2');
    // Every file of the font it replaces (a Google font has two).
    const old = fontFileKeys(role === 'body' ? bodyFont(p) : assets[role]);
    if (role === 'body') {
      const next = { ...assets };
      delete next.body;
      await dbFor(deps, companyScope(c)).brandProfile.update({ where: { companyId: companyScope(c).companyId }, data: { fontKey: key, fontFamily: family.data, assets: next as Prisma.InputJsonValue, updatedById: actor.id } });
    } else await saveAssets(companyScope(c), { ...assets, [role]: { key, family: family.data } }, actor.id);
    for (const k of old) await storageOf(deps, companyScope(c)).deleteObject(k).catch(() => undefined);
    await audit(companyScope(c), deps, actor, 'brand.font.upload', 'brand', 'brand', { role, family: family.data, bytes: bytes.length });
    return c.json(await view(companyScope(c)));
  });

  app.delete('/font', async (c) => {
    const actor = c.get('user');
    const role = fontRole(c.req.query('role'));
    const p = await profile(companyScope(c));
    const assets = assetsOf(p?.assets);
    const old = fontFileKeys(role === 'body' ? (p ? bodyFont(p) : null) : assets[role]);
    if (p && old.length) {
      const next = { ...assets };
      delete next[role];
      if (role === 'body') await dbFor(deps, companyScope(c)).brandProfile.update({ where: { companyId: companyScope(c).companyId }, data: { fontKey: null, fontFamily: null, assets: next as Prisma.InputJsonValue, updatedById: actor.id } });
      else await saveAssets(companyScope(c), next, actor.id);
      for (const k of old) await storageOf(deps, companyScope(c)).deleteObject(k).catch(() => undefined);
      await audit(companyScope(c), deps, actor, 'brand.font.remove', 'brand', 'brand', { role });
    }
    return c.json(await view(companyScope(c)));
  });

  // The stored font of a role, so the page can show its name in its own face (the app's CSP allows fonts from itself only).
  // The latin file only.
  app.get('/font/:role', async (c) => {
    const role = c.req.param('role');
    if (!(FONT_ROLES as readonly string[]).includes(role)) throw notFound();
    const p = await profile(companyScope(c));
    const a = role === 'body' ? (p ? bodyFont(p) : null) : assetsOf(p?.assets)[role as 'display' | 'label'];
    if (!a) throw notFound();
    const body = await storageOf(deps, companyScope(c)).getObject(a.key);
    return c.body(new Uint8Array(body), 200, { 'content-type': 'font/woff2', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
  });

  app.get('/google-fonts', (c) => c.json({ categories: GOOGLE_FONT_CATEGORIES, fonts: GOOGLE_FONTS }));

  // A family of the curated list, downloaded from Google Fonts once (services/google-fonts.ts) and stored like an uploaded font:
  // every weight the brand draws the role's family at (the engine's familyWeights, with the settings as they will be), or the
  // nearest the family has, each in its latin file and, when Google has one, its latin-ext file, with their unicode-ranges. A
  // headline or label font is switched on for its role ("own"); the rest of the saved settings stay as they are. Nothing is
  // stored unless every file arrived and the brand with it passes the engine's checks.
  app.post('/google-font', async (c) => {
    const actor = c.get('user');
    const body = await readJson(c, googleFontBody);
    const g = findGoogleFont(body.family)!;
    const role = body.role;
    // What the brand will be with this font: worked out before anything is downloaded or stored.
    const plan = (p: Awaited<ReturnType<typeof profile>>, entry: (family: string) => AssetFont) => {
      const assets = assetsOf(p?.assets);
      // The family name on the page: Google's, unless the built-in fonts or another role's font already use it.
      const taken = [
        ...(role === 'body' ? [] : BUILT_IN_FAMILIES), ...(role !== 'body' && p?.fontKey && p.fontFamily ? [p.fontFamily] : []),
        ...(['display', 'label'] as const).filter((r) => r !== role).map((r) => assets[r]?.family).filter((f): f is string => !!f),
      ].map((f) => f.toLowerCase());
      const family = taken.includes(g.family.toLowerCase()) ? `${g.family} ${ROLE_SUFFIX[role]}` : g.family;
      const font = entry(family);
      const nextAssets: BrandAssets = { ...assets, [role]: font };
      const settings = currentSettings(p);
      const nextSettings = role === 'body' ? settings : { ...settings, style: { ...settings.style, type: { ...settings.style.type, [role]: { ...settings.style.type[role], font: 'own' } } } };
      const fontFields = role === 'body' ? { fontKey: font.key, fontFamily: family } : { fontKey: p?.fontKey ?? null, fontFamily: p?.fontFamily ?? null };
      const candidate = brandFromProfile({ ...profileFields(p), ...fontFields, settings: nextSettings as unknown as Prisma.JsonValue, assets: nextAssets as Prisma.JsonValue }, nextSettings);
      return { assets, family, nextAssets, nextSettings, fontFields, candidate };
    };
    const draft = plan(await profile(companyScope(c)), (family) => ({ key: 'planned', family, files: [{ key: 'planned', range: 'U+0000-00FF', subset: 'latin', weights: [400] }], source: { kind: 'google', family: g.family, weights: [400] } }));
    // The weights the role is drawn at, each as the family has it or the nearest it has; and the one an older page asked for.
    const drawn = familyWeightsOf(draft.candidate, draft.family);
    const weights = nearestWeights(g.weights, [...(drawn.length ? drawn : [400]), ...(body.weight !== undefined ? [body.weight] : [])]);
    let files: Awaited<ReturnType<typeof fetchGoogleFont>>;
    try {
      files = await fetchGoogleFont(deps.fetchImpl, g, weights);
    } catch (e) {
      if (e instanceof GoogleFontError) throw new HttpError(e.status, e.message);
      throw e;
    }
    const stored = files.map((x) => ({ key: privateKey(companyScope(c), 'brand', `${role}-${x.weights[0]}-${x.subset}.woff2`), range: x.range, subset: x.subset, weights: x.weights, bytes: x.bytes }))
      .sort((a, b) => a.weights[0]! - b.weights[0]! || (a.subset === 'latin' ? -1 : 1));
    // The preview shows the latin file of the weight nearest to 400.
    const regular = nearestWeights(weights, [400])[0]!;
    const preview = stored.find((x) => x.subset === 'latin' && x.weights.includes(regular))!;
    const p = await ensureProfile(companyScope(c), actor.id);
    const { assets, family, nextAssets, nextSettings, fontFields, candidate } = plan(p, (fam) => ({
      key: preview.key, family: fam, files: stored.map((x) => ({ key: x.key, range: x.range, subset: x.subset, weights: x.weights })), source: { kind: 'google', family: g.family, weights },
    }));
    const problems = brandProblems(candidate);
    if (problems.length) throw badRequest('The brand is not valid with this font', problems);
    const old = fontFileKeys(role === 'body' ? bodyFont(p) : assets[role]);
    for (const x of stored) await storageOf(deps, companyScope(c)).putObject(x.key, x.bytes, 'font/woff2');
    await dbFor(deps, companyScope(c)).brandProfile.update({
      where: { companyId: companyScope(c).companyId },
      data: { ...fontFields, assets: nextAssets as Prisma.InputJsonValue, settings: nextSettings as unknown as Prisma.InputJsonValue, updatedById: actor.id },
    });
    for (const k of old) await storageOf(deps, companyScope(c)).deleteObject(k).catch(() => undefined);
    await audit(companyScope(c), deps, actor, 'brand.font.google', 'brand', 'brand', {
      role, family: g.family, name: family, weights, licence: g.licence, source: 'fonts.googleapis.com', files: files.length,
      subsets: [...new Set(files.map((x) => x.subset))], bytes: files.reduce((n, x) => n + x.bytes.length, 0),
    });
    return c.json(await view(companyScope(c)));
  });

  // A brand pack moved in one step: brand.json (checked by the engine), the full logo and the mark (PNG).
  // The pack's own values become the settings and the Advanced fragment; nothing in the pack is run.
  app.post('/import', async (c) => {
    const actor = c.get('user');
    let form: Record<string, unknown>;
    try { form = await c.req.parseBody(); } catch { throw new HttpError(400, 'Send the files as multipart form data'); }
    const file = (k: string) => (form[k] instanceof File ? form[k] as File : null);
    const brandFile = file('brand'), full = file('full'), mark = file('mark'), fontUpload = file('font');
    if (!brandFile || !full || !mark) throw badRequest('Send brand.json, the full logo and the mark');
    if (brandFile.size > 512 * 1024) throw new HttpError(413, 'brand.json must be under 512 KB');
    if (full.size > MAX_LOGO_BYTES || mark.size > MAX_LOGO_BYTES) throw new HttpError(413, 'Each logo must be under 2 MB');
    if (fontUpload && fontUpload.size > MAX_FONT_BYTES) throw new HttpError(413, 'The font is larger than 2 MB');
    let brand: unknown;
    try { brand = JSON.parse(await brandFile.text()); } catch { throw badRequest('brand.json is not valid JSON'); }
    const { notes } = await importBrandPack(companyScope(c), deps, actor, {
      brand, full: Buffer.from(await full.arrayBuffer()), mark: Buffer.from(await mark.arrayBuffer()), font: fontUpload ? Buffer.from(await fontUpload.arrayBuffer()) : null,
    });
    return c.json({ ...(await view(companyScope(c))), notes });
  });

  // ---- design references ----

  const publicReference = async (scope: CompanyScope, r: { id: string; fileKey: string; fileName: string; contentType: string; size: number; note: string; status: string; analysis: Prisma.JsonValue; brief: string | null; error: string | null; enabled: boolean; createdAt: Date; updatedAt: Date }) => {
    let imageUrl: string | null = null;
    try { imageUrl = await storageOf(deps, scope).presignGet(r.fileKey, URL_TTL_SECONDS); } catch { imageUrl = null; }
    return {
      id: r.id, fileName: r.fileName, contentType: r.contentType, size: r.size, note: r.note, status: r.status, analysis: r.analysis, brief: r.brief,
      error: r.error, enabled: r.enabled, createdAt: r.createdAt, updatedAt: r.updatedAt, imageUrl,
    };
  };
  const reference = async (scope: CompanyScope, id: string) => {
    const r = await dbFor(deps, scope).designReference.findUnique({ where: { id } });
    if (!r) throw notFound('Design reference not found');
    return r;
  };
  const analyse = (scope: CompanyScope, actorId: string, r: { id: string; fileName: string }) =>
    enqueueTracked(scope, deps, 'analyse-reference', { referenceId: r.id, actorId }, { singletonKey: r.id }, { title: `Describe design reference ${r.fileName}`, actorId });

  app.get('/references', async (c) => {
    const rows = await dbFor(deps, companyScope(c)).designReference.findMany({ orderBy: { createdAt: 'asc' } });
    return c.json({ references: await Promise.all(rows.map((r) => publicReference(companyScope(c), r))), max: MAX_REFERENCES });
  });

  app.post('/references', async (c) => {
    const actor = c.get('user');
    if (await dbFor(deps, companyScope(c)).designReference.count() >= MAX_REFERENCES) throw new HttpError(409, `Keep at most ${MAX_REFERENCES} design references; remove one first`);
    const { file, form } = await readFile(c);
    if (file.size > MAX_REFERENCE_BYTES) throw new HttpError(413, 'The picture is larger than 5 MB');
    const bytes = Buffer.from(await file.arrayBuffer());
    const kind = sniffImage(bytes);
    if (!kind) throw new HttpError(415, 'Upload a JPEG, PNG, WebP or GIF picture');
    const note = z.string().trim().max(500).safeParse(form.note ?? '');
    if (!note.success) throw badRequest('The request is not valid', [{ path: 'note', message: 'Keep the note under 500 characters' }]);
    const fileName = `${safeStem(file.name)}.${kind.ext}`;
    const key = privateKey(companyScope(c), 'brand', 'references', fileName);
    await storageOf(deps, companyScope(c)).putObject(key, bytes, kind.type);
    const row = await dbFor(deps, companyScope(c)).designReference.create({ data: { companyId: companyScope(c).companyId, fileKey: key, fileName, contentType: kind.type, size: bytes.length, note: note.data, createdById: actor.id } });
    await audit(companyScope(c), deps, actor, 'design_reference.create', 'design_reference', row.id, { fileName, size: bytes.length });
    await analyse(companyScope(c), actor.id, row);
    return c.json({ reference: await publicReference(companyScope(c), row) }, 201);
  });

  app.patch('/references/:id', async (c) => {
    const actor = c.get('user');
    const r = await reference(companyScope(c), c.req.param('id'));
    const body = await readJson(c, referencePatch);
    const row = await dbFor(deps, companyScope(c)).designReference.update({ where: { id: r.id }, data: body });
    await audit(companyScope(c), deps, actor, 'design_reference.update', 'design_reference', r.id, { changed: Object.keys(body) });
    await refreshBrand(deps, companyScope(c));
    return c.json({ reference: await publicReference(companyScope(c), row) });
  });

  app.post('/references/:id/analyse', async (c) => {
    const actor = c.get('user');
    const r = await reference(companyScope(c), c.req.param('id'));
    const row = await dbFor(deps, companyScope(c)).designReference.update({ where: { id: r.id }, data: { status: 'pending', error: null } });
    await analyse(companyScope(c), actor.id, r);
    return c.json({ reference: await publicReference(companyScope(c), row) });
  });

  // "Apply this look": the settings in force and the same settings with the reference's proposal applied, each with its colours
  // and checks, side by side. Nothing is saved here. The proposal is checked again on the way out (proposalOf).
  async function proposed(scope: CompanyScope, id: string) {
    const r = await reference(scope, id);
    const proposal = proposalOf(r.analysis);
    if (!proposal) throw new HttpError(409, 'This reference has no style proposal. Ask the AI to describe it again.');
    const p = await profile(scope);
    const current = currentSettings(p);
    let next: ReturnType<typeof currentSettings>;
    try { next = applyProposal(current, proposal); } catch { throw new HttpError(409, 'The proposal does not fit the brand settings. Ask the AI to describe it again.'); }
    return { r, p, proposal, current, next };
  }

  app.get('/references/:id/proposal', async (c) => {
    const { p, proposal, current, next } = await proposed(companyScope(c), c.req.param('id'));
    const lookOf = (s: typeof current) => look(s, brandFromProfile({ settings: s, ...profileFields(p) }, s), p?.advanced);
    return c.json({ proposal, current: { settings: current, ...lookOf(current) }, proposed: { settings: next, ...lookOf(next) } });
  });

  // Accepting it: the proposal applied over the settings in force now, checked by the engine like any save.
  app.post('/references/:id/apply', async (c) => {
    const actor = c.get('user');
    const { r, p, next } = await proposed(companyScope(c), c.req.param('id'));
    const problems = brandProblems(brandFromProfile({ settings: next, ...profileFields(p) }, next));
    if (problems.length) throw badRequest('The brand is not valid with this look', problems);
    const json = next as unknown as Prisma.InputJsonValue;
    await dbFor(deps, companyScope(c)).brandProfile.upsert({ where: { companyId: companyScope(c).companyId }, create: { companyId: companyScope(c).companyId, settings: json, updatedById: actor.id }, update: { settings: json, updatedById: actor.id } });
    await audit(companyScope(c), deps, actor, 'brand.reference.apply', 'design_reference', r.id, { fileName: r.fileName, firstSave: !p });
    return c.json(await view(companyScope(c)));
  });

  app.delete('/references/:id', async (c) => {
    const actor = c.get('user');
    const r = await reference(companyScope(c), c.req.param('id'));
    await dbFor(deps, companyScope(c)).designReference.delete({ where: { id: r.id } });
    await storageOf(deps, companyScope(c)).deleteObject(r.fileKey).catch(() => undefined);
    await audit(companyScope(c), deps, actor, 'design_reference.delete', 'design_reference', r.id, { fileName: r.fileName });
    await refreshBrand(deps, companyScope(c));
    return c.json({ ok: true });
  });

  return app;
}

// A brand pack moved into one company in one step: its brand.json (checked by the engine), the full logo and the mark (PNG) and an
// optional .woff2 for its headline and text font. The pack's own values become the company's settings and Advanced fragment; nothing
// in the pack is run. Used by POST /api/settings/brand/import and by seedCompany (seed.ts). `actor.id` is null for the seed.
export async function importBrandPack(
  scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>, actor: AuditActor,
  pack: { brand: unknown; full: Buffer; mark: Buffer; font: Buffer | null },
): Promise<{ notes: string[] }> {
  const { brand, full: fullBytes, mark: markBytes } = pack;
  if (fullBytes.length > MAX_LOGO_BYTES || markBytes.length > MAX_LOGO_BYTES) throw new HttpError(413, 'Each logo must be under 2 MB');
  const fullSize = pngSize(fullBytes);
  if (!fullSize || !pngSize(markBytes)) throw new HttpError(415, 'Both logos must be PNG files');
  if (!brand || typeof brand !== 'object' || Array.isArray(brand)) throw badRequest('brand.json is not valid JSON');
  const problems = brandProblems(brand as Record<string, unknown>);
  if (problems.length) throw badRequest('The brand.json is not valid', problems);
  let split: ReturnType<typeof splitPackBrand>;
  try { split = splitPackBrand(brand as Record<string, unknown>); } catch { throw badRequest('The brand.json could not be read into the settings'); }
  // The pack's font files are paths inside its folder, which the upload does not carry. Its headline and text font comes
  // in as an optional .woff2 ("font"); without it the brand keeps Inter, and the answer says so. A label font other than
  // the built-in IBM Plex Mono is dropped the same way.
  const base = baseBrand(), baseFont = (base.font ?? {}) as Record<string, unknown>;
  const packFont = (split.advanced.font ?? {}) as Record<string, unknown>;
  const notes: string[] = [];
  let fontBytes: Buffer | null = null;
  const family = typeof packFont.family === 'string' ? packFont.family : null;
  if (pack.font) {
    if (pack.font.length > MAX_FONT_BYTES) throw new HttpError(413, 'The font is larger than 2 MB');
    fontBytes = pack.font;
    if (!isWoff2(fontBytes)) throw new HttpError(415, 'The font must be a .woff2 file');
    if (!family || !fontFamily.safeParse(family).success) throw badRequest('The pack\'s font.family is not a usable name');
  } else if (family && family !== baseFont.family) {
    delete packFont.family;
    notes.push(`The pack uses the font "${family}". Upload its .woff2 file to use it; posts use ${String(baseFont.family)} until then.`);
  }
  if (typeof packFont.mono === 'string' && packFont.mono !== baseFont.mono) {
    notes.push(`The pack's label font "${packFont.mono}" is not built in; labels use ${String(baseFont.mono)}.`);
    delete packFont.mono;
  }
  for (const k of ['display', 'label'] as const) {
    const f = (brand as { font?: Record<string, unknown> }).font?.[k];
    if (typeof f === 'string' && f !== family && f !== packFont.mono && f !== baseFont.family && f !== baseFont.mono) notes.push(`The pack's ${k === 'display' ? 'headline' : 'label'} font "${f}" is not built in. Upload its .woff2 under Type to use it.`);
  }
  if (family && fontBytes) delete packFont.family;
  const settings = { ...split.settings, logo: { wordmarkFrom: Math.min(split.settings.logo.wordmarkFrom, fullSize.width - 1), markGap: split.settings.logo.markGap } };
  const candidate = brandFromProfile({ settings, advanced: split.advanced as Prisma.JsonValue, logoFullWidth: fullSize.width, logoFullHeight: fullSize.height, fontFamily: fontBytes ? family : null }, settings);
  const after = brandProblems(candidate);
  if (after.length) throw badRequest('The brand is not valid after the import', after);
  const db = dbFor(deps, scope);
  const before = await db.brandProfile.findUnique({ where: { companyId: scope.companyId } });
  const { body: bodyAsset, ...restAssets } = assetsOf(before?.assets);
  const fullKey = privateKey(scope, 'brand', 'logo-full.png'), markKey = privateKey(scope, 'brand', 'logo-mark.png');
  await storageOf(deps, scope).putObject(fullKey, fullBytes, 'image/png');
  await storageOf(deps, scope).putObject(markKey, markBytes, 'image/png');
  const fontKey = fontBytes ? privateKey(scope, 'brand', 'brand.woff2') : null;
  if (fontKey && fontBytes) await storageOf(deps, scope).putObject(fontKey, fontBytes, 'font/woff2');
  const data = {
    settings: settings as unknown as Prisma.InputJsonValue, advanced: split.advanced as Prisma.InputJsonValue,
    logoFullKey: fullKey, logoFullWidth: fullSize.width, logoFullHeight: fullSize.height, logoMarkKey: markKey, updatedById: actor.id ?? null,
    fontKey, fontFamily: fontKey ? family : null,
    // A Google body font's files and source go with the font they described.
    ...(bodyAsset ? { assets: restAssets as Prisma.InputJsonValue } : {}),
  };
  await db.brandProfile.upsert({ where: { companyId: scope.companyId }, create: { ...data, companyId: scope.companyId }, update: data });
  for (const old of [before?.logoFullKey, before?.logoMarkKey, ...fontFileKeys(before ? bodyFont(before) : null)]) if (old) await storageOf(deps, scope).deleteObject(old).catch(() => undefined);
  await audit(scope, deps, actor, 'brand.import', 'brand', 'brand', { name: settings.name, font: !!fontKey, advancedKeys: Object.keys(split.advanced).length });
  return { notes };
}

// The company's brand for the web app's frame (any member of an active company). Another company's brand is never reachable: the
// folder is the session's active company's, so B asking for the logo gets B's or 404.
// Writes the company's folder again after a change of its references. The change itself is saved; a brand that cannot be written
// out now is logged by brandDirFor and refused where it is used (render, AI, approval), so it does not fail this request.
async function refreshBrand(deps: Deps, scope: CompanyScope): Promise<void> {
  await brandDirFor(deps, scope).catch((e: unknown) => { if (!(e instanceof BrandUnavailable)) throw e; });
}

export function companyBrandRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));

  app.get('/', async (c) => {
    const state = await brandDirFor(deps, companyScope(c));
    const b = brandInfoFor(state);
    // The address changes with the brand folder (?v=); the picture is checked again on each use, as the folder is the active company's.
    const logo = b.logoMarkFile && !state.logosMissing ? `/api/brand/logo-mark.png?v=${encodeURIComponent(path.basename(state.dir))}` : null;
    return c.json({ name: b.name, website: b.website, timezone: b.timezone, logo, source: state.source });
  });

  app.get('/logo-mark.png', async (c) => {
    const state = await brandDirFor(deps, companyScope(c)).catch((e: unknown) => (e instanceof BrandUnavailable ? null : Promise.reject(e)));
    if (!state) return c.json({ error: 'Not found' }, 404);
    const file = brandInfoFor(state).logoMarkFile;
    if (!file || state.logosMissing || !fs.existsSync(file)) return c.json({ error: 'Not found' }, 404);
    return c.body(new Uint8Array(fs.readFileSync(file)), 200, { 'content-type': 'image/png', 'cache-control': 'private, no-cache' });
  });

  return app;
}
