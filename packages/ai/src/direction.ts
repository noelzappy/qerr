// Every brand designs its images with ONE template, `post`, and says what each post is (its kind); the brand's look decides how it is
// drawn: the look its brand file names (brand.json style.direction naming an entry of brand.looks), or the shipped Clean look when it names
// none. This file reads the kinds, fields and word budgets from the engine (the look's brief, lib/design/look.ts, and lib/design/post-spec.ts),
// so the model is told exactly what the renderer will accept and nothing is written twice. The compositions' budgets are the most characters
// per field they are designed for.
import { INFO_KEYS, INLINE, POST_FIELDS, POST_ITEMS, POST_KINDS, POST_LISTS, POST_REQUIRED } from '@qerr/engine/design/post-spec';
import { ICON_NAMES } from '@qerr/engine/design/icons';
import { CHART_HIGHLIGHTS, CHART_UNITS, POST_CHART, SHARE_KINDS } from '@qerr/engine/design/chart';

// What one entry of an info block or a row of round pictures looks like, for the model.
export const LIST_SHAPES = {
  info: `[{ "key": one of ${INFO_KEYS.join(', ')} (each once), "value": one line }]`,
  gallery: '[{ "image": "vault:<id of a photo>", "caption": one line, optional (a name or a product) }]',
};
// What a chart looks like, for the model: its kind (one the design draws), its points, the unit its numbers are written in, the point to
// highlight; a donut or progress bar is one point and its total.
export const CHART_SHAPE = `{ "kind": one of the listed kinds, "series": [{ "label": one line of up to ${POST_CHART.label} characters, optional, "value": a number }], "unit": one of ${CHART_UNITS.join(', ')}, "highlight": the index of a point or one of ${CHART_HIGHLIGHTS.join(', ')}, optional; for ${SHARE_KINDS.join(' or ')}: one point and "total" (what the value is a share of; leave it out for a percentage of 100) }`;
// What the one portrait picture of a quotation (or an event's speaker) looks like, for the model.
export const AVATAR_SHAPE = '{ "image": "vault:<id of a photo>", "focal": optional, like "50% 30%" (the point the crop keeps) }';
// Whether any composition of a kind in a look draws its headline's pills or icons (a headline text with `pills` / `icons`).
function inlineOf(look, kind) {
  const out = { pills: false, icons: false };
  const walk = (list) => { for (const e of Array.isArray(list) ? list : []) { if (e && e.type === 'text' && e.field === 'headline') { if (e.pills) out.pills = true; if (e.icons) out.icons = true; } walk(e?.children); } };
  for (const c of Array.isArray(look?.compositions) ? look.compositions : []) if (c?.kind === kind) walk(c.elements);
  return out;
}
import { lookBrief, lookOfBrand } from '@qerr/engine/design/directions/index';

// What the brand's posts are drawn with: the id of its look (lookOfBrand: the look style.direction names, or the shipped Clean look for a
// brand that names none); null when its style.direction names none of its looks.
export const directionOf = (brand) => lookOfBrand(brand)?.id ?? null;

// The fields that take the `*emphasis*` marker.
export const EMPHASIS_FIELDS = Object.entries(POST_FIELDS as Record<string, { max: number; emphasis?: boolean }>).filter(([, f]) => f.emphasis).map(([k]) => k).concat('quote');

// THE ADAPTER: the one place that reads the engine for what a brand's look can draw (its brief, describeLook), in one shape: { [kind]: { required:
// [fields], fields: { field: { max, budget? } | { min, max, chars } | {} }, variants } }, leaving out every kind with nothing to draw it. Nothing below
// knows where the description comes from. {} when `direction` is not the brand's look.
function describeKinds(direction, brand) {
  const own = lookOfBrand(brand);
  return own && own.id === direction ? describeLook(own) : {};
}

// A look written as data (brand.looks, the one style.direction names): every kind it has a composition for, each with its VARIANTS (the
// index a post may name as `variant`), what each draws and its own word budgets. `fields` is what the kind takes in any variant; its budget is
// the smallest any variant draws it with (a post that names no variant must fit that).
function describeLook(look) {
  const out: Record<string, any> = {};
  const brief = lookBrief(look);
  for (const kind of POST_KINDS) {
    const vs = brief.kinds[kind]?.variants ?? [];
    if (!vs.length) continue;
    const inline = inlineOf(look, kind);
    const required = POST_REQUIRED[kind] ?? [];
    const names = new Set<string>(required);
    for (const v of vs) for (const f of Object.keys(v.fields)) names.add(f);
    const fields: Record<string, any> = {};
    for (const f of names) {
      if (f === 'image' || f === 'focal' || f === 'zoom') { fields[f] = {}; continue; }
      // the one portrait picture of a quotation: a vault photo, cropped by the look
      if (f === 'avatar') { fields[f] = { shape: AVATAR_SHAPE }; continue; }
      const have = vs.filter((v) => v.fields[f]);
      if (f === 'items') { fields[f] = { min: Math.min(...have.map((v) => v.fields.items.min ?? POST_ITEMS.min)), max: Math.max(...have.map((v) => v.fields.items.max ?? POST_ITEMS.max)), chars: POST_ITEMS.chars }; continue; }
      // an info block (labelled rows) and a row of round pictures: counted lists, each with its own shape (LIST_SHAPES)
      // a chart: the kinds its designs draw, its point counts and the shape of its data
      if (f === 'chart') { fields[f] = { kinds: [...new Set(have.flatMap((v) => v.fields.chart.kinds ?? []))], min: Math.min(...have.map((v) => v.fields.chart.min ?? POST_CHART.min)), max: Math.max(...have.map((v) => v.fields.chart.max ?? POST_CHART.max)), chars: POST_CHART.label, shape: CHART_SHAPE }; continue; }
      if (f === 'info' || f === 'gallery') { const L: any = POST_LISTS[f]; fields[f] = { min: Math.min(...have.map((v) => v.fields[f].min ?? L.min)), max: Math.max(...have.map((v) => v.fields[f].max ?? L.max)), chars: f === 'info' ? L.value : L.caption, shape: LIST_SHAPES[f] }; continue; }
      const hard = (POST_FIELDS as Record<string, { max: number }>)[f]?.max;
      if (!hard) continue;
      fields[f] = { max: hard, ...(have.length ? { budget: Math.min(hard, ...have.map((v) => v.fields[f].max ?? hard)) } : {}) };
      // a headline the look draws with pills or icons: how to mark them
      if (f === 'headline' && inline.pills) fields[f].pills = `mark ${INLINE.pills} at most runs of 1 to ${INLINE.pillWords} words as [[words]]; they are drawn in pills`;
      if (f === 'headline' && inline.icons) fields[f].icons = `place up to ${INLINE.icons} icons as {{name}}, name one of: ${ICON_NAMES.join(', ')}`;
    }
    const variants = vs.map((v) => ({
      variant: v.index, name: v.name, describe: v.describe,
      fields: Object.fromEntries(Object.entries(v.fields).filter(([f]) => f !== 'focal' && f !== 'zoom').map(([f, o]: [string, any]) => [f, f === 'image' || f === 'avatar' ? { required: Boolean(o.required) } : f === 'chart' ? { required: Boolean(o.required), kinds: o.kinds, min: o.min, max: o.max } : Object.hasOwn(POST_LISTS, f) ? { required: Boolean(o.required), ...(o.min !== undefined ? { min: o.min } : {}), ...(o.max !== undefined ? { max: o.max } : {}) } : { required: Boolean(o.required), ...(o.max !== undefined ? { max: Math.min(o.max, POST_FIELDS[f]?.max ?? o.max) } : {}) }])),
      ...(v.accepts?.length ? { accepts: v.accepts } : {}),
      // a variant that draws a phone (or a tablet) round its picture: its image is a screen item, a screenshot of the app
      ...(v.device ? { device: v.device } : {}),
    }));
    out[kind] = { required, fields, variants };
  }
  return out;
}

// What one kind may carry in a direction, or null when the direction draws none (so the kind is not offered and is rejected).
export const kindBrief = (direction, kind, brand) => { const k = describeKinds(direction, brand)[kind]; return k ? { kind, ...k } : null; };

// Whether any composition of the brand's look draws a device (a phone or a tablet) round its picture: then the look takes screen items there.
export const lookDrawsDevice = (direction, brand) => Object.values(describeKinds(direction, brand)).some((k) => (k.variants ?? []).some((v) => v.device));

// The kinds a direction can draw today.
export const directionKinds = (direction, brand) => Object.keys(describeKinds(direction, brand));

// What the model is given: the direction's name and each drawable kind with its fields and budgets.
export const directionBrief = (direction, brand) => ({ direction, template: 'post', kinds: describeKinds(direction, brand) });

// The brand's look in the shape of the engine's lookBrief ({ name, kinds: { kind: { variants: [{ index, name, fields: { f: { max } } }] } } }), for
// planning named series against it (its own look, or the shipped Clean look); null when its style.direction names none of its looks.
export function seriesBrief(brand) {
  const own = lookOfBrand(brand);
  return own ? lookBrief(own) : null;
}

// The emphasis phrases of a text: the parts between asterisks.
export const emphasisIn = (text) => [...String(text ?? '').matchAll(/\*([^*]*)\*/g)].map((m) => m[1]);
