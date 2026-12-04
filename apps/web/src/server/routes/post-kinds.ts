// What a `post` design can say, for the post editor and Settings: the kinds of post, the fields each takes, what it needs and the
// layouts (variants) of the look the brand draws with. Mounted at /api/posts/post-kinds.
//
//   GET /  -> { direction, kinds: [{ kind, fields, required, variants: [{ variant, name, describe }] }], limits }
//
// `direction` is the id of the look the brand in force draws with (its active look; the shipped Clean look when its brand file names
// none); null when the brand file cannot be read or names none of its looks. `variants` are its layouts for each kind. `fields` lists
// every field some shipped look or the brand's own look draws for the kind, whatever look is in force.
// `limits` are the engine's own: characters per field, and the list.
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../deps.js';
import { engineImport } from '../engine/root.js';
import { requireCompany } from '../middleware.js';
import { brandState, syncBrand } from '../services/brand-settings.js';
import { companyScope } from '../scope.js';

interface EngineCore { ROOT: string }
interface EngineTokens { POST_KINDS: string[] }
interface EnginePostSpec {
  POST_FIELDS: Record<string, { max: number }>; POST_ITEMS: { min: number; max: number; chars: number }; POST_REQUIRED: Record<string, string[]>;
  POST_INFO: { min: number; max: number; value: number }; POST_GALLERY: { min: number; max: number; caption: number }; INFO_KEYS: string[];
}
type Kinds = Record<string, { fields: Record<string, unknown>; variants: Array<{ variant: number; name: string; describe: string }> }>;
interface EngineDirections {
  lookOfBrand(brand: unknown): Record<string, unknown> | null;
  postKinds(brand: unknown): Kinds;
  shippedLooks(): Record<string, unknown>;
}

const core = await engineImport<EngineCore>('core');
const tokens = await engineImport<EngineTokens>('design/tokens');
const postSpec = await engineImport<EnginePostSpec>('design/post-spec');
const directions = await engineImport<EngineDirections>('design/directions/index');
const icons = await engineImport<{ ICON_NAMES: string[] }>('design/icons');
const chart = await engineImport<{ POST_CHART: { min: number; max: number; label: number }; CHART_KINDS: string[]; CHART_UNITS: string[] }>('design/chart');

// The order fields are listed in.
// (cta, info and gallery come last: the button's words, the info rows, the row of round pictures; only a look written as data draws them)
const FIELD_ORDER = ['label', 'headline', 'sub', 'big', 'unit', 'items', 'quote', 'by', 'image', 'meta', 'tag', 'cta', 'info', 'gallery', 'chart'];
const LIMITED = ['label', 'headline', 'sub', 'big', 'unit', 'quote', 'by', 'meta', 'tag', 'cta'];

// The brand.json in force (the pack syncBrand wrote), as written, or null.
function brandInForce(): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(core.ROOT, brandState().dir, 'brand.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}
// What the brand in force draws with: the id of its look (lookOfBrand: the one style.direction names, or the shipped Clean look when it
// names none); else null.
function directionOf(brand: Record<string, unknown> | null): string | null {
  const look = brand ? directions.lookOfBrand(brand) : null;
  return look ? String(look.id) : null;
}

// The kinds every shipped look draws, read once.
const shippedKinds: Kinds[] = Object.entries(directions.shippedLooks()).map(([id, look]) => directions.postKinds({ style: { direction: id }, looks: [look] }));

export function postKindsRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));

  app.get('/', async (c) => {
    await syncBrand(companyScope(c), deps);
    const brand = brandInForce();
    const direction = directionOf(brand);
    // the look answers from its own brief (postKinds)
    const own = direction ? directions.postKinds(brand) : null;
    const kinds = tokens.POST_KINDS.map((kind) => {
      const used = new Set([...shippedKinds, ...(own ? [own] : [])].flatMap((k) => Object.keys(k[kind]?.fields ?? {})));
      return {
        kind,
        fields: FIELD_ORDER.filter((f) => used.has(f)),
        required: postSpec.POST_REQUIRED[kind] ?? [],
        variants: (own?.[kind]?.variants ?? []).map((v) => ({ variant: v.variant, name: v.name, describe: v.describe })),
      };
    });
    const limits = {
      ...Object.fromEntries(LIMITED.map((f) => [f, postSpec.POST_FIELDS[f]!.max])), items: { ...postSpec.POST_ITEMS },
      info: { min: postSpec.POST_INFO.min, max: postSpec.POST_INFO.max, chars: postSpec.POST_INFO.value }, gallery: { min: postSpec.POST_GALLERY.min, max: postSpec.POST_GALLERY.max, chars: postSpec.POST_GALLERY.caption },
      infoKeys: [...postSpec.INFO_KEYS], icons: [...icons.ICON_NAMES],
      // a chart: its points, the characters of a label, every kind the engine draws and the units its numbers are written in
      chart: { min: chart.POST_CHART.min, max: chart.POST_CHART.max, chars: chart.POST_CHART.label, kinds: [...chart.CHART_KINDS], units: [...chart.CHART_UNITS] },
    };
    return c.json({ direction, kinds, limits });
  });

  return app;
}
