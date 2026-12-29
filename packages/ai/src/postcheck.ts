// Checks one AI-written post against the vault and the engine's rules. Nothing a model wrote is trusted:
// it either passes here, is repaired in a way that is reported, or is rejected with reasons.
import { LIMITS, MEDIA_LIMITS, NETWORKS } from '@qerr/engine/networks';
import { foreignMoneyWarning, lintText, textFieldsOf } from '@qerr/engine/design/lint';
import { normaliseDesign, validateDesign } from '@qerr/engine/design/spec';
import { limitEmoji } from '@qerr/engine/design/emoji';
import { fixSpelling, isTitleCase, numberKeys, quoteIsSourced, quotesIn, trimToLimit, unsourcedNumbers, usSpellings } from './facts.ts';
import { MEDIA_KINDS, foreignMoneyPattern, mentionsForeignMoney, unusableReason } from './vault.ts';
import type { VaultItemForAi } from './vault.ts';
import { POST_PAGES, seenText } from '@qerr/engine/design/post-spec';
import { applySeriesSlot, seriesMark, seriesRefProblems } from '@qerr/engine/design/series';
import { lookOfBrand } from '@qerr/engine/design/directions/index';
import { EMPHASIS_FIELDS, directionKinds, emphasisIn, kindBrief } from './direction.ts';
import { standAloneProblems } from './standalone.ts';
import { copiedRun } from './copied.ts';
import { occasionNumberKeys } from './occasions.ts';
import type { NamedOccasion, OccasionPeriod } from './occasions.ts';
import { WEB_FACT_WARNING } from './draft-tools.ts';
import { checkPostRules, type PlannedPost } from './eligibility.ts';
import { plannedPost, type RulesContext } from './offering.ts';

// A design block as the model wrote it: untrusted JSON, read field by field with checks (any, deliberately: every read is guarded).
export type DesignBlock = Record<string, any>;
// A post as the model wrote it, before it is checked: untrusted JSON.
export type RawPost = Record<string, any>;
// A brand as validateBrand left it; postcheck reads its spelling, money and emoji settings and hands it to the engine.
export type BrandForCheck = Record<string, any>;
// A post already accepted in the batch, for the kind-run and design-repeat rules.
export interface AcceptedKind { date?: string; time?: string; kind?: string; variant?: number; series?: unknown; self?: boolean }
// An open slot of a series plan (a draft).
export interface SeriesSlot { slug: string; name: string; kind: string; number: number; date: string; mark?: string; markField?: string; [key: string]: unknown }
// A series already known to the app (a rewrite).
export interface KnownSeries { slug: string; mark?: string; markField?: string; [key: string]: unknown }
export interface SeriesRef { slug: string; number: number }
// What checkPost knows besides the post.
export interface PostCheckContext {
  byId: Map<string, VaultItemForAi>;
  byFile: Map<string, VaultItemForAi>;
  channels: string[];
  period: OccasionPeriod | null;
  brand: BrandForCheck;
  now?: Date;
  takenIds?: Set<string>;
  tagline?: string;
  direction: string;
  usedImages?: Map<string, string>;
  requireImageReason?: boolean;
  webFound?: Set<string>;
  kinds?: AcceptedKind[];
  batchCount?: number;
  seriesSlots?: SeriesSlot[];
  seriesList?: KnownSeries[];
  occasions?: NamedOccasion[];
  // the usage rules (offering.ts rulesContext): a post that breaks one is rejected with the checker's reason; without them every post is
  rules?: RulesContext;
  [key: string]: unknown;
}
// A post that passed: what the batch holds.
export interface CheckedPost {
  id: string; date: string; series?: SeriesRef; time?: string; title: string; caption: string; networks?: Record<string, { caption: string }>;
  design: DesignBlock; sources: string[]; photoIds: string[]; warnings: string[]; calendarEntryId: string | null; [key: string]: unknown;
}
// checkPost's answer: ok with the post, or not ok with the reasons; repairs say what was changed either way.
export type PostCheckResult =
  | { ok: true; post: CheckedPost; reasons: string[]; repairs: string[]; imageReason?: string; imageSuggestion?: string; planned: PlannedPost }
  | { ok: false; post: null; reasons: string[]; repairs: string[]; imageSuggestion?: unknown };

const ID_OK = /^[A-Za-z0-9._-]+$/;
const DATE_OK = /^\d{4}-\d{2}-\d{2}$/;
const TIME_OK = /^([01]\d|2[0-3]):[0-5]\d$/;
const IMAGE_KEEP = new Set(['image', 'template', 'name', 'kind', 'key', 'focal']);
const len = (s: string): number => [...s].length;
const hashtags = (t: string): number => (t.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length;
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// Applies fn to every string of a design block except fixed-list and path fields.
function mapStrings(v: unknown, fn: (s: string) => string, key?: string): any {
  if (typeof v === 'string') return key !== undefined && IMAGE_KEEP.has(key) ? v : fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn, key));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn, k)]));
  return v;
}

// Replaces "vault:<id>" and known vault file paths in `image` fields; returns { design, ids, problems }.
function resolveImages(design: DesignBlock, ctx: PostCheckContext): { design: DesignBlock; ids: string[]; problems: string[] } {
  const ids = new Set<string>(), problems: string[] = [];
  const walk = (v: unknown): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k !== 'image') { out[k] = walk(x); continue; }
      if (typeof x !== 'string') { out[k] = x; continue; }
      const id = x.startsWith('vault:') ? x.slice(6) : ctx.byFile.get(x)?.id;
      const item = id ? ctx.byId.get(id) : null;
      if (!item) problems.push(`image "${x.slice(0, 80)}" is not a vault photo; use "vault:<id>" with the id of a photo or screen item`);
      else if (!MEDIA_KINDS.includes(item.kind) || !item.file || !id) problems.push(`vault item ${id} is not a photo or screen with a file`);
      else if (unusableReason(item, { now: ctx.now })) problems.push(`picture ${id} ${unusableReason(item, { now: ctx.now })}, so it cannot be used; choose a picture from the vault list`);
      else if (/^[a-z][a-z0-9+.-]*:/i.test(item.file) || item.file.startsWith('/') || item.file.split('/').includes('..')) problems.push(`vault item ${id} has a file path that is not relative to the repository`);
      else { ids.add(id); out[k] = item.file; }
    }
    return out;
  };
  return { design: walk(design), ids: [...ids], problems };
}

function vaultItemOf(image: unknown, ctx: PostCheckContext): VaultItemForAi | null {
  if (typeof image !== 'string') return null;
  const id = image.startsWith('vault:') ? image.slice(6) : ctx.byFile.get(image)?.id;
  return id ? ctx.byId.get(id) ?? null : null;
}

// Every post is drawn by the brand's look: its design is template "post" with a kind, or a carousel of post pages, never another template.
function templateProblems(design: DesignBlock, ctx: PostCheckContext): string[] {
  const kinds = `(${directionKinds(ctx.direction, ctx.brand).join(', ')})`;
  if (design.template === 'post') return [];
  if (design.template === 'carousel' && Array.isArray(design.pages)) {
    const bad = design.pages.map((p: any, i: number): [any, number] => [p, i]).filter(([p]) => p?.template !== 'post');
    if (bad.length) return bad.map(([p, i]) => `carousel page ${i + 1} uses template "${String(p?.template).slice(0, 20)}", which is not allowed: every carousel page is a post page (template "post" and a kind ${kinds}) drawn by the "${ctx.direction}" look`);
    const max = maxPagesFor(ctx.channels);
    if (design.pages.length > max) return [`the carousel has ${design.pages.length} pages; ${max < POST_PAGES.max ? `X takes ${max} images in one post, so a carousel for these channels has at most ${max}` : `a carousel has at most ${max}`}. Use fewer body pages`];
    return [];
  }
  return [`template "${String(design.template).slice(0, 20)}" is not allowed: every post is drawn by the "${ctx.direction}" look, so it is designed with template "post" and a kind ${kinds}, or as a carousel of post pages`];
}

// The pictures of each page must be the right kind of vault item: a post's row of round pictures and its portrait are photos, and a screen goes
// only on a design that draws a device round it (postScreenProblems). There is no repair: the post is rejected and the model is told why.
function imageKindProblems(design: DesignBlock, ctx: PostCheckContext): string[] {
  const pages: [any, string][] = design.template === 'carousel' && Array.isArray(design.pages) ? design.pages.map((p: any, i: number): [any, string] => [p, `carousel page ${i + 1}: `]) : [[design, '']];
  const out: string[] = [];
  for (const [p, at] of pages) {
    // the pictures of a post's row of round pictures, and its one portrait picture (avatar), are photos
    if (p?.template === 'post' && Array.isArray(p.gallery)) p.gallery.forEach((g: any, i: number) => {
      const item = vaultItemOf(g?.image, ctx);
      if (item && MEDIA_KINDS.includes(item.kind) && item.kind !== 'photo') out.push(`${at}gallery[${i}] needs a vault photo, but ${item.id} is a ${item.kind}; pick a photo item instead`);
    });
    if (p?.template === 'post' && isObj(p.avatar)) {
      const item = vaultItemOf(p.avatar.image, ctx);
      if (item && MEDIA_KINDS.includes(item.kind) && item.kind !== 'photo') out.push(`${at}avatar needs a vault photo, but ${item.id} is a ${item.kind}; pick a photo item instead`);
    }
    if (p?.template === 'post' && isObj(p.avatar) && Array.isArray(p.gallery)) out.push(`${at}a post has one portrait picture (avatar) or a row of pictures (gallery), not both; keep the one that suits it`);
    // a look's post: a screen only on a variant that draws a phone round it (named), never a desktop screenshot; a photo never on one
    if (p?.template === 'post') out.push(...postScreenProblems(p, at, ctx));
  }
  return out;
}

// The picture of a post drawn by a look: a screen item goes only on a variant that draws a device (named with `variant`, since another variant
// would show it as a flat picture), and never a desktop screenshot; a photo never goes on a device variant.
// A variant as kindBrief describes it.
interface VariantBrief { variant: number; name: string; device?: string; fields: Record<string, any> }
function postScreenProblems(p: DesignBlock, at: string, ctx: PostCheckContext): string[] {
  const item = vaultItemOf(p.image, ctx);
  if (!item || !MEDIA_KINDS.includes(item.kind)) return [];
  const vs: VariantBrief[] = kindBrief(ctx.direction, p.kind, ctx.brand)?.variants ?? [];
  const named = Number.isInteger(p.variant) ? vs[p.variant] : undefined;
  const drawing = vs.filter((v) => v.device);
  if (item.kind === 'screen') {
    if (!drawing.length) return [`${at}${item.id} is a screen, and no ${p.kind} design of this look draws a phone round a screenshot; pick a photo item instead`];
    if (!named || !named.device) return [`${at}${item.id} is a screen: name the variant that draws a phone round it (${drawing.map((v) => `variant ${v.variant}, ${v.name}`).join('; ')})`];
    if (item.framing === 'desktop') return [`${at}${item.id} is a desktop screenshot, but the ${named.name} variant draws a ${named.device} round a ${named.device} screenshot; pick a screen item marked "phone screenshot, no frame" or "phone screen, framed"`];
    return [];
  }
  if (named?.device) return [`${at}the ${named.name} variant draws a ${named.device} round a screenshot of the app; ${item.id} is a ${item.kind}. Pick a screen item, or another variant`];
  // with no variant named the look may choose one that draws a device, so a photo names a variant that shows it as a photo
  if (!named && drawing.length) return [`${at}a ${p.kind} post with a photo names its variant here (some ${p.kind} designs draw a phone round a screenshot): use ${vs.filter((v) => !v.device).map((v) => `variant ${v.variant}, ${v.name}`).join('; ') || 'another kind'}`];
  return [];
}

// The most pages a carousel may have for these channels: the fewest images any of them takes in one post (Instagram 10, X 4).
export const maxPagesFor = (channels: unknown): number => Math.min(POST_PAGES.max, ...(Array.isArray(channels) ? channels : []).map((n) => (MEDIA_LIMITS as Record<string, number>)[n] ?? Infinity));
// The kind a design counts as for "never three in a row": a post's kind; a carousel is its own kind.
export const kindOfDesign = (d: DesignBlock | null | undefined): string | undefined => (d?.template === 'carousel' ? 'carousel' : d?.kind);

// Every image of a design in page order (a carousel's pages, or the one image), repeats kept.
// (a post's row of round pictures counts too, each picture after the post's own)
function imageIdsOf(design: DesignBlock, ctx: PostCheckContext): string[] {
  const pages = design.template === 'carousel' && Array.isArray(design.pages) ? design.pages : [design];
  return pages.flatMap((p: any) => [p?.image, ...(Array.isArray(p?.gallery) ? p.gallery.map((g: any) => g?.image) : []), ...(isObj(p?.avatar) ? [p.avatar.image] : [])]).map((im: unknown) => vaultItemOf(im, ctx)?.id).filter((x: string | undefined): x is string => Boolean(x));
}

// Pictures must not repeat inside a post or across the batch, and must not show foreign money.
function pictureProblems(design: DesignBlock, ctx: PostCheckContext): string[] {
  const ids = imageIdsOf(design, ctx), out: string[] = [], money = foreignMoneyPattern(ctx.brand);
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) out.push(`picture ${id} is used twice in this carousel; choose a different one for each page`);
    seen.add(id);
    const by = ctx.usedImages?.get(id);
    if (by) out.push(`picture ${id} is already used by post ${by}; choose a different one`);
    const item = ctx.byId.get(id);
    if (item && mentionsForeignMoney(item, money)) out.push(`picture ${id} shows or mentions foreign money${ctx.brand.money.local ? `; ${ctx.brand.money.local}` : ''}, so choose another picture`);
  }
  return [...new Set(out)];
}

// The engine's own checks of a design block, against the look the brand draws with (its compositions, variants and budgets).
const designProblems = (design: DesignBlock, ctx: PostCheckContext): string[] => validateDesign(design, 'design', { look: lookOfBrand(ctx.brand) ?? undefined, emoji: ctx.brand?.emoji === true, packFiles: ctx.brand?.packFiles });
// The image text as the brand allows it: no emoji (the default), or, when the brand turns them on, whole standard emoji only and at most three
// per text (engine emoji.ts). A repair, not a refusal: the words stay.
const emojiAsAllowed = (design: DesignBlock, ctx: PostCheckContext): DesignBlock => mapStrings(design, (s) => limitEmoji(s, { on: ctx.brand?.emoji === true }));

// A `post` design: the kind must be one the brand's look can draw, only fields that kind's
// compositions draw, every text within its budget, at most one emphasis phrase (1 to 4 words, never the whole text), and a
// `variant` only of those the look has. Everything else is the engine's own validator
// (designProblems). Returns a list of problems.
function postKindProblems(design: DesignBlock, ctx: PostCheckContext): string[] {
  if (design.template === 'carousel' && Array.isArray(design.pages)) return design.pages.flatMap((p: any, i: number) => (p?.template === 'post' ? onePostKindProblems(p, ctx).map((x: string) => `carousel page ${i + 1}: ${x}`) : []));
  return onePostKindProblems(design, ctx);
}
function onePostKindProblems(design: DesignBlock, ctx: PostCheckContext): string[] {
  const out: string[] = [], d = design;
  if (d.template !== 'post') return out;
  const brief = kindBrief(ctx.direction, d.kind, ctx.brand);
  if (!brief) {
    if (typeof d.kind === 'string') out.push(`kind "${String(d.kind).slice(0, 20)}" cannot be drawn in the "${ctx.direction}" look; use one of: ${directionKinds(ctx.direction, ctx.brand).join(', ')}`);
    return out;
  }
  const visible = (v: string): number => [...seenText(v)].length;
  // A look written as data lists variants: one a post names is held to that variant's own fields and budgets.
  const variant: VariantBrief | undefined = d.variant !== undefined && brief.variants ? brief.variants[d.variant] : undefined;
  if (d.variant !== undefined && brief.variants && !variant) out.push(`a ${d.kind} post has variants 0 to ${brief.variants.length - 1}, not ${JSON.stringify(d.variant).slice(0, 12)}; use one of them or leave variant out`);
  if (variant) for (const [f, o] of Object.entries(variant.fields)) if ((o as { required?: boolean }).required && d[f] === undefined && f !== 'image') out.push(`the ${variant.name} variant of ${d.kind} needs ${f}`);
  for (const [f, v] of Object.entries(d) as [string, any][]) {
    if (['template', 'kind', 'variant', 'sizes', 'name', 'networkSizes', 'focal', 'zoom'].includes(f)) continue;
    if (f === 'image') { if (!brief.fields.image) out.push(`a ${d.kind} post does not draw a picture; remove image (only these kinds do: ${directionKinds(ctx.direction, ctx.brand).filter((k: string) => kindBrief(ctx.direction, k, ctx.brand).fields.image).join(', ') || 'none'})`); continue; }
    const spec = brief.fields[f];
    if (variant && !variant.fields[f] && spec) { out.push(`the ${variant.name} variant of ${d.kind} does not draw ${f}; remove it or choose another variant (it takes: ${Object.keys(variant.fields).join(', ')})`); continue; }
    if (!spec) { out.push(`a ${d.kind} post does not draw ${f}; remove it (this kind takes: ${Object.keys(brief.fields).join(', ')})`); continue; }
    if (f === 'items') {
      if (Array.isArray(v)) v.forEach((t: unknown, i: number) => { if (typeof t === 'string' && visible(t) > spec.chars) out.push(`items[${i}] is ${visible(t)} characters; this look draws items of at most ${spec.chars}. Shorten it and keep the items parallel in length`); });
      continue;
    }
    // an info block and a row of round pictures: within the design's own counts (a named variant's, else any that draws one)
    if (f === 'info' || f === 'gallery') {
      if (!Array.isArray(v)) continue;
      const own = variant?.fields[f], lo = own?.min ?? spec.min, hi = own?.max ?? spec.max;
      if (v.length < lo || v.length > hi) out.push(`${f} has ${v.length} ${f === 'info' ? 'rows' : 'pictures'}; a ${d.kind} post${variant ? ` in the ${variant.name} variant` : ''} draws ${lo} to ${hi}`);
      v.forEach((e: any, i: number) => {
        const t = f === 'info' ? e?.value : e?.caption;
        if (typeof t === 'string' && visible(t) > spec.chars) out.push(`${f}[${i}].${f === 'info' ? 'value' : 'caption'} is ${visible(t)} characters; the most is ${spec.chars}. Shorten it`);
      });
      continue;
    }
    // a chart: a kind the design draws, within its point counts (the engine checks its shape, its numbers and its labels)
    if (f === 'chart') {
      if (!isObj(v) || !Array.isArray(v.series)) continue;
      const own = variant?.fields.chart, kinds = own?.kinds ?? spec.kinds ?? [], lo = own?.min ?? spec.min, hi = own?.max ?? spec.max;
      if (v.kind !== undefined && !kinds.includes(v.kind)) out.push(`the chart's kind is not one a ${d.kind} post${variant ? ` in the ${variant.name} variant` : ''} draws; use one of ${kinds.join(', ')}`);
      if (v.series.length > 1 && (v.series.length < lo || v.series.length > hi)) out.push(`the chart has ${v.series.length} points; a ${d.kind} post${variant ? ` in the ${variant.name} variant` : ''} draws ${lo} to ${hi}`);
      continue;
    }
    if (typeof v !== 'string') continue;
    // [[pill]] words and {{icon}} marks only where the look draws them (the engine checks their form)
    if (f === 'headline') {
      if (/\[\[/.test(v) && !spec.pills) out.push(`the headline has [[pill]] words, but no ${d.kind} design of this look draws pills; remove the [[ ]] brackets`);
      if (/\{\{/.test(v) && !spec.icons) out.push(`the headline has {{icon}} marks, but no ${d.kind} design of this look draws icons; remove them`);
    }
    const budget = variant?.fields[f]?.max ?? spec.budget;
    if (budget && visible(v) > budget) out.push(`${f} is ${visible(v)} characters; a ${d.kind} post${variant ? ` in the ${variant.name} variant` : ''} in the "${ctx.direction}" look draws at most ${budget}. Shorten it to about ${Math.max(10, Math.floor(budget * 0.75))}`);
    const marks = emphasisIn(v);
    if (EMPHASIS_FIELDS.includes(f)) {
      const stars = (v.match(/\*/g) ?? []).length;
      if (stars % 2 || marks.length > 1) out.push(`${f} has ${marks.length > 1 ? 'more than one emphasis phrase' : 'an unpaired asterisk'}; mark exactly one phrase of 1 to 4 words with *asterisks*`);
      else if (marks.length === 1) {
        const words = marks[0].trim().split(/\s+/).filter(Boolean).length;
        if (!words || words > 4) out.push(`the emphasis in ${f} is ${words} words; mark a phrase of 1 to 4 words`);
        else if (visible(marks[0]) >= visible(v)) out.push(`the emphasis in ${f} is the whole text; mark only a phrase of 1 to 4 words`);
      }
    } else if (hasStar(v)) out.push(`${f} has asterisks; only headline and quote take an *emphasis* phrase`);
  }
  return out;
}
const hasStar = (v: unknown): boolean => typeof v === 'string' && v.includes('*');
// The charts of a design (a post's, or each post page's of a carousel) that have a series to read.
const chartsOf = (design: DesignBlock): DesignBlock[] => (design.template === 'carousel' && Array.isArray(design.pages) ? design.pages : [design]).map((p: any) => p?.chart).filter((c: unknown) => isObj(c) && Array.isArray(c.series));
const ILLUSTRATIVE = /\billustrative\b/i;

// Never the same kind three posts running (in date order): ctx.kinds is the kinds of the posts already accepted, { date, time?, kind }.
function kindRunProblems(design: DesignBlock, date: unknown, ctx: PostCheckContext): string[] {
  const kind = kindOfDesign(design);
  if ((design.template !== 'post' && kind !== 'carousel') || !Array.isArray(ctx.kinds) || !ctx.kinds.length || typeof date !== 'string') return [];
  const all: AcceptedKind[] = [...ctx.kinds, { date, time: '', kind, self: true }].sort((a, b) => `${a.date} ${a.time ?? ''}`.localeCompare(`${b.date} ${b.time ?? ''}`));
  const at = all.findIndex((x) => x.self);
  for (let s = Math.max(0, at - 2); s <= at && s + 2 < all.length; s++) {
    if (all[s].kind === all[s + 1].kind && all[s + 1].kind === all[s + 2].kind) return [`three posts in a row (by date) would be ${kind === 'carousel' ? 'carousels' : `"${kind}" posts`}; choose a different kind for this one`];
  }
  return [];
}

// Within one batch one design (a kind in one variant) is used about twice at most, so the batch does not read as one template filled
// in again and again. ctx.kinds holds the posts already accepted ({ kind, variant?, series? }); ctx.batchCount is the batch's size. Series
// posts are left out (their kind and design are the series'). The limit grows with the batch and with a look that has few designs, so a
// batch can always be filled: at least 2, a fifth of the batch, and the batch shared out over every design the look has.
function comboProblems(design: DesignBlock, ctx: PostCheckContext, inSeries: boolean): string[] {
  if (inSeries || design?.template !== 'post' || !Array.isArray(ctx.kinds) || !ctx.batchCount) return [];
  const kinds = directionKinds(ctx.direction, ctx.brand);
  const count = (k: string): number => kindBrief(ctx.direction, k, ctx.brand)?.variants?.length || 1;
  const designs = kinds.reduce((n: number, k: string) => n + count(k), 0) || 1;
  const batchCount = ctx.batchCount;
  const limit = Math.max(2, Math.ceil(batchCount / 5), Math.ceil(batchCount / designs));
  const brief = kindBrief(ctx.direction, design.kind, ctx.brand);
  const mine = ctx.kinds.filter((k) => !k.series && k.kind === design.kind);
  if (design.variant === undefined || !brief?.variants) {
    const most = limit * count(design.kind);
    return mine.length >= most ? [`this batch already has ${mine.length} "${design.kind}" posts; a batch of ${ctx.batchCount} uses a kind at most ${most} times here. Choose another kind`] : [];
  }
  const same = mine.filter((k) => k.variant === design.variant).length;
  if (same < limit) return [];
  const name = brief.variants[design.variant]?.name ?? `variant ${design.variant}`;
  const others = brief.variants.length > 1 ? 'another variant of it or another kind' : 'another kind';
  return [`this batch already has ${same} "${design.kind}" posts in the ${name} design (variant ${design.variant}); a batch of ${ctx.batchCount} uses one design at most ${limit} times, so it does not look like one template repeated. Choose ${others}`];
}

// A post of a named series. raw.series is a slug (a draft: the post takes the plan's open slot of that series, ctx.seriesSlots, on its date
// or else the earliest) or { slug, number } (a rewrite of a post already in a series, ctx.seriesList when known). The app, never the model,
// sets the slot's date, the composition and the mark; the model writes the words. -> { problems, repairs, design?, ref?, date? }
interface SeriesOutcome { problems: string[]; repairs: string[]; design?: DesignBlock; ref?: SeriesRef; date?: string }
function seriesOfPost(raw: RawPost, design: DesignBlock, date: string, ctx: PostCheckContext): SeriesOutcome {
  const out: SeriesOutcome = { problems: [], repairs: [] };
  if (typeof raw.series === 'string') {
    const open = (ctx.seriesSlots ?? []).filter((s) => s.slug === raw.series);
    if (!open.length) { out.problems.push(`series "${raw.series.slice(0, 40)}" has no open slot in this batch; use a series from seriesPlan, or leave series out`); return out; }
    const slot = open.find((s) => s.date === date) ?? open[0];
    if (design?.template !== 'post') out.problems.push(`a "${slot.name}" post is a single ${slot.kind} post (template "post"), not a ${design?.template === 'carousel' ? 'carousel' : 'design of another template'}`);
    else if (design.kind !== slot.kind) out.problems.push(`"${slot.name}" posts are ${slot.kind} posts; write this one as kind "${slot.kind}"`);
    if (out.problems.length) return out;
    const field = slot.markField ?? 'label';
    if (slot.mark !== undefined && design[field] !== undefined && design[field] !== slot.mark) out.repairs.push(`${field} set to the series mark "${slot.mark}"`);
    if (slot.date !== date) out.repairs.push(`date moved from ${date} to ${slot.date}, the date of "${slot.name}" #${slot.number}`);
    return { ...out, design: applySeriesSlot(design, slot), ref: { slug: slot.slug, number: slot.number }, date: slot.date };
  }
  const p = seriesRefProblems(raw.series, 'series');
  if (p.length) return { ...out, problems: p };
  const ref: SeriesRef = { slug: raw.series.slug, number: raw.series.number }, known = (ctx.seriesList ?? []).find((s) => s.slug === ref.slug);
  const mark = known?.mark && design?.template === 'post' ? { [known.markField ?? 'label']: seriesMark(known.mark, ref.number) } : {};
  return { ...out, design: { ...design, ...mark }, ref, date };
}

// checkPost(raw, ctx) ->{ ok, post, reasons, repairs, imageSuggestion }
// ctx: { byId: Map, byFile: Map, channels, period: {from,to}|null, brand, now, takenIds: Set, tagline,
//        usedImages?: Map<imageId, postId> (a batch draft: pictures other posts already use), requireImageReason?: boolean }
export function checkPost(raw: RawPost, ctx: PostCheckContext): PostCheckResult {
  const reasons: string[] = [], repairs: string[] = [], warnings: string[] = [];
  const label = typeof raw?.id === 'string' ? raw.id : '(no id)';
  if (!isObj(raw)) return { ok: false, reasons: ['post is not an object'], repairs, post: null };

  // id, date, time
  let id = String(raw.id ?? '').trim();
  if (!ID_OK.test(id)) { const fixed = id.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, ''); if (fixed) { repairs.push(`id "${id}" changed to "${fixed}"`); id = fixed; } else reasons.push('id is missing'); }
  if (id && ctx.takenIds?.has(id)) { let n = 2; while (ctx.takenIds.has(`${id}-${n}`)) n++; repairs.push(`duplicate id "${id}" changed to "${id}-${n}"`); id = `${id}-${n}`; }
  const date = raw.date;
  if (typeof date !== 'string' || !DATE_OK.test(date) || !new Date(`${date}T00:00:00Z`).toISOString().startsWith(date)) reasons.push(`date "${date}" is not a real YYYY-MM-DD date`);
  else if (ctx.period && (date < ctx.period.from || date > ctx.period.to)) reasons.push(`date ${date} is outside the period ${ctx.period.from} to ${ctx.period.to}`);
  if (raw.time !== undefined && !(typeof raw.time === 'string' && TIME_OK.test(raw.time))) reasons.push(`time "${raw.time}" must look like 09:00`);
  if (typeof raw.caption !== 'string' || !raw.caption.trim()) reasons.push('caption is missing');
  if (typeof raw.title !== 'string' || !raw.title.trim()) reasons.push('title is missing');
  // the calendar entry the post is planned around: one of the request's occasions that has a calendarEntryId, or none
  let calendarEntryId: string | null = null;
  if (raw.calendarEntryId !== undefined && raw.calendarEntryId !== null) {
    const e = typeof raw.calendarEntryId === 'string' ? ctx.rules?.entries.get(raw.calendarEntryId) : undefined;
    if (e) calendarEntryId = e.id;
    else reasons.push(`calendarEntryId ${JSON.stringify(String(raw.calendarEntryId).slice(0, 60))} is not the calendarEntryId of one of the request's occasions; use one of those, or null`);
  }
  if (!ctx.rules) reasons.push('no usage rules were given, so no post can be checked against them');

  // sources
  const sources = Array.isArray(raw.sources) ? [...new Set<string>(raw.sources.filter((s: unknown) => typeof s === 'string'))] : [];
  if (!sources.length) reasons.push('the post cites no vault item in sources');
  const unknown = sources.filter((s) => !ctx.byId.has(s));
  if (unknown.length) reasons.push(`sources name items that are not in the vault: ${unknown.join(', ')}`);
  const sourceItems = sources.map((s) => ctx.byId.get(s)).filter((i): i is VaultItemForAi => Boolean(i));
  // (a fact the model found on the web while drafting is cited but flagged: the app creates it unconfirmed and blocks approval)
  const fromWeb = sourceItems.filter((i) => ctx.webFound?.has(i.id));
  if (fromWeb.length) warnings.push(WEB_FACT_WARNING);
  for (const i of sourceItems) {
    if (fromWeb.includes(i)) continue;
    const why = unusableReason(i, { now: ctx.now });
    if (why) reasons.push(`source ${i.id}${i.title ? ` ("${String(i.title).slice(0, 50)}")` : ''} ${why}, so a post may not cite it; use only the items in the vault list`);
  }

  // design: template list, images, engine validation
  let design = raw.design;
  let photoIds: string[] = [], series: SeriesRef | undefined, seriesDate: string | undefined;
  if (!isObj(design)) reasons.push('design block is missing');
  else if (templateProblems(design, ctx).length) reasons.push(...templateProblems(design, ctx));
  else {
    const r = resolveImages(design, ctx);
    reasons.push(...r.problems);
    if (!r.problems.length) reasons.push(...imageKindProblems(design, ctx), ...pictureProblems(raw.design, ctx));
    design = r.design; photoIds = r.ids;
    if (!r.problems.length) {
      // a post of a named series: the app sets its date, kind, design and mark from the plan (never the model)
      if (raw.series !== undefined) {
        const s = seriesOfPost(raw, design, date, ctx);
        if (s.problems.length) reasons.push(...s.problems);
        else { design = s.design; series = s.ref; seriesDate = s.date; repairs.push(...s.repairs); }
      }
      const trimmed = emojiAsAllowed(design, ctx);
      if (JSON.stringify(trimmed) !== JSON.stringify(design)) { design = trimmed; repairs.push(ctx.brand?.emoji === true ? 'emoji past the three a text may carry, or broken ones, removed from the image text' : 'emoji removed from the image text (they are off for this brand)'); }
      const engine = designProblems(design, ctx);
      reasons.push(...engine);
      if (!engine.length) {
        reasons.push(...postKindProblems(design, ctx), ...kindRunProblems(design, seriesDate ?? date, ctx), ...comboProblems(design, ctx, Boolean(series)));
        // the image is read without its caption: a figure says what it counts, a label names a topic, a headline names its subject
        reasons.push(...standAloneProblems(design, { brief: (k: string) => kindBrief(ctx.direction, k, ctx.brand), inSeries: Boolean(series) }));
      }
    }
  }
  const imageReason = typeof raw.imageReason === 'string' ? raw.imageReason.trim().slice(0, 200) : '';
  if (ctx.requireImageReason && photoIds.length && !imageReason) reasons.push('imageReason is missing: say what the picture shows and why it fits this post');
  if (reasons.length) return { ok: false, reasons: reasons.map((x) => `${label}: ${x}`), repairs, post: null, imageSuggestion: raw.imageSuggestion };

  // brand repairs: spelling everywhere (emoji in the image text were made to fit the brand's setting above)
  const rules = ctx.brand.spelling;
  const fixCaption = (t: string): string => { const f = fixSpelling(t, rules); if (f !== t) repairs.push('brand spelling corrected in a caption'); return f; };
  let caption = fixCaption(raw.caption);
  const networkCaptions: Record<string, string> = {};
  for (const [n, t] of Object.entries(isObj(raw.networkCaptions) ? raw.networkCaptions : {})) {
    if (NETWORKS.includes(n) && ctx.channels.includes(n) && typeof t === 'string' && t.trim()) networkCaptions[n] = fixCaption(t);
  }
  const before = JSON.stringify(design);
  design = emojiAsAllowed(mapStrings(design, (s) => fixSpelling(s, rules).replace(/ {2,}/g, ' ').trim()), ctx);
  if (JSON.stringify(design) !== before) repairs.push('brand spelling corrected or emoji removed in the image text');
  const revalid = designProblems(design, ctx);
  if (revalid.length) return { ok: false, reasons: revalid.map((x) => `${label}: ${x}`), repairs, post: null };

  // claims: numbers and quotations must come from the cited items
  const sourceText = sourceItems.map((i) => `${i.title ?? ''} ${i.body ?? ''}`).join('\n');
  const allowed = numberKeys(sourceText);
  allowed.add(date.slice(0, 4));
  // the series number is the app's own count, not a claim
  if (series) for (const k of numberKeys(String(series.number))) allowed.add(k);
  const imageFields: { field: string; text: string }[] = textFieldsOf(normaliseDesign(design));
  const texts = [{ where: 'caption', text: caption }, ...Object.entries(networkCaptions).map(([n, text]) => ({ where: `${n} caption`, text })), ...imageFields.map((f) => ({ where: `image text (${f.field})`, text: f.text }))];
  // an occasion the request chose is context, not a claim: its name and its dates may be written without a source (occasions.ts)
  if (ctx.occasions?.length) for (const k of occasionNumberKeys([raw.title, ...texts.map((x) => x.text)].join('\n'), ctx.occasions, raw.occasion)) allowed.add(k);
  for (const { where, text } of texts) {
    const bad = unsourcedNumbers(text, allowed);
    if (bad.length) reasons.push(`${where} has ${bad.length === 1 ? 'a number' : 'numbers'} not found in its sources: ${bad.join(', ')}`);
    for (const q of quotesIn(text)) if (!quoteIsSourced(q, sourceText)) reasons.push(`${where} contains a quotation not found in its sources: "${q.slice(0, 60)}"`);
  }
  // the vault's own sentences are facts to say afresh, not copy (copied.ts); a quotation, the tagline and a phrase a fact requires stay exact
  const facts = sourceItems.filter((i) => !MEDIA_KINDS.includes(i.kind as string));
  const exempt = [ctx.brand?.tagline, ...facts.flatMap((i) => ctx.rules?.world.facts.get(i.id)?.mustInclude ?? [])].filter((p): p is string => typeof p === 'string');
  for (const { where, text } of [...texts.filter((t) => t.where.endsWith('caption')), ...imageFields.filter((f) => !/quote/.test(f.field)).map((f) => ({ where: `image text (${f.field})`, text: f.text }))]) {
    const run = facts.map((i) => copiedRun(text, String(i.body ?? ''), { exempt })).find(Boolean);
    if (run) reasons.push(`${where} repeats "${run.slice(0, 160)}" from its source word for word; say it in your own words`);
  }
  // a chart's numbers are claims like the figures: every value (and a total) must be in a cited item; data a cited item calls illustrative
  // is said to be illustrative on the image and in the caption, as figures are (for example "Illustrative figures." in the sub line)
  const charts = chartsOf(design);
  if (charts.length) {
    const nums = charts.flatMap((c) => [...c.series.map((pt: any) => pt?.value), ...(c.total !== undefined ? [c.total] : [])]).filter((x) => typeof x === 'number' && Number.isFinite(x));
    const missing = [...new Set(nums.map((x) => String(Number(Math.abs(x).toPrecision(12)))).filter((k) => !allowed.has(k)))];
    if (missing.length) reasons.push(`the chart has ${missing.length === 1 ? 'a number' : 'numbers'} not found in its sources: ${missing.slice(0, 6).join(', ')}; draw only numbers a cited item gives`);
    if (ILLUSTRATIVE.test(sourceText)) {
      if (!imageFields.some((f) => ILLUSTRATIVE.test(String(f.text)))) reasons.push('the chart\'s numbers come from items that call them illustrative; say so on the image, as figures are (for example "Illustrative figures." in the sub line)');
      if (![caption, ...Object.values(networkCaptions)].every((t) => ILLUSTRATIVE.test(String(t)))) reasons.push('the chart\'s numbers come from items that call them illustrative; say so in the caption too');
    }
  }
  if (reasons.length) return { ok: false, reasons: reasons.map((x) => `${label}: ${x}`), repairs, post: null, imageSuggestion: raw.imageSuggestion };

  // limits per network
  const networks: Record<string, { caption: string }> = {};
  const limits = LIMITS as Record<string, { chars: number; hashtags?: number }>;
  for (const n of ctx.channels) {
    let text = networkCaptions[n] ?? caption;
    if (n === 'x' && len(text) > LIMITS.x.chars) {
      const cut = trimToLimit(text, LIMITS.x.chars);
      if (cut) { repairs.push(`X caption trimmed from ${len(text)} to ${len(cut)} characters at a sentence end`); text = cut; networkCaptions.x = cut; }
      else warnings.push(`X caption is ${len(text)} characters, X allows ${LIMITS.x.chars}`);
    } else if (len(text) > limits[n].chars) warnings.push(`${n} caption is ${len(text)} characters, ${n} allows ${limits[n].chars}`);
    const most = limits[n].hashtags;
    if (most && hashtags(text) > most) warnings.push(`${n} caption has ${hashtags(text)} hashtags, ${n} allows ${most}`);
    if (networkCaptions[n] !== undefined) networks[n] = { caption: networkCaptions[n] };
  }

  // usage rules: when, how often and on which networks each fact, picture and own-look design may be used, and each cited fact's wording
  const finalDate = seriesDate ?? date;
  const planned = plannedPost({
    // a photo or screen cited as a source is evidence, not a fact: it is judged as a picture where the design shows it (as the web app's
    // post-rules.ts does); every other source is a fact, and one the world does not hold is refused as missing
    id, date: finalDate, calendarEntryId, factIds: sources.filter((s) => !ctx.webFound?.has(s) && !MEDIA_KINDS.includes(ctx.byId.get(s)?.kind as string)), design,
    captions: ctx.channels.map((n) => ({ network: n, text: networkCaptions[n] ?? caption })), imageTexts: imageFields,
    idOfRef: (ref) => (ref.startsWith('vault:') ? ref.slice(6) : ctx.byFile.get(ref)?.id ?? null),
  }, ctx.channels, ctx.rules as RulesContext);
  const refused = checkPostRules(planned, (ctx.rules as RulesContext).world);
  if (refused.length) return { ok: false, reasons: [...new Set(refused.map((r) => `${label}: ${r.reason}`))], repairs, post: null, imageSuggestion: raw.imageSuggestion };

  // style and source warnings (never block)
  for (const w of lintText(imageFields, 'feed', ctx.brand)) if (/long for|mentions another currency/.test(w)) warnings.push(w);
  // Another currency than the brand's in a caption (the image text is covered by lintText above). A fact the post cites may
  // carry it, so it is a warning a person reads before approving, not a rejection.
  for (const { where, text } of [{ where: 'caption', text: caption }, ...Object.entries(networkCaptions).map(([n, text]) => ({ where: `${n} caption`, text }))]) {
    const w = foreignMoneyWarning(where, text, ctx.brand);
    if (w) warnings.push(w);
  }
  for (const f of imageFields) {
    if (/headline/.test(f.field) && isTitleCase(f.text)) warnings.push(`${f.field} looks like Title Case; the house style is sentence case`);
  }
  const us = usSpellings([caption, ...Object.values(networkCaptions), ...imageFields.map((f) => f.text)].join(' '));
  if (us.length) warnings.push(`possible US spelling (the house style is UK): ${us.join(', ')}`);
  for (const w of Array.isArray(raw.warnings) ? raw.warnings : []) if (typeof w === 'string' && w.trim()) warnings.push(w.trim().slice(0, 200));

  const post: CheckedPost = { id, date: finalDate, ...(series ? { series } : {}), ...(raw.time ? { time: raw.time } : {}), title: raw.title.trim(), caption, ...(Object.keys(networks).length ? { networks } : {}), design, sources, photoIds, warnings: [...new Set(warnings)], calendarEntryId };
  return { ok: true, post, reasons: [], repairs, planned, ...(imageReason && photoIds.length ? { imageReason } : {}), imageSuggestion: typeof raw.imageSuggestion === 'string' ? raw.imageSuggestion.slice(0, 300) : undefined };
}
