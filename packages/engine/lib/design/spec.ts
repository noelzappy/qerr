// A post's "design" block (written in the web app, imported with a batch, or drafted by the AI), checked and normalised: a post
// ({ "template": "post", "kind", ...fields }, lib/design/post-spec.ts) or a carousel of post pages. Pure: no Chrome, no file system (image files
// are checked when rendering).
import { DEFAULT_SIZES, SIZE_NAMES } from './sizes.ts';
import { isPostCarousel, postCarouselProblems, postProblems } from './post-spec.ts';
import { lookBrief, postCompositionProblems } from './look.ts';
import type { PostCarousel, PostDesign } from './post-spec.ts';

export type { PostCarousel, PostDesign };
// A design block after normaliseDesign: its sizes are a list, and a carousel's pages carry them.
export type NormalisedDesign = Omit<PostDesign, 'template' | 'sizes'> & { template: 'post' | 'carousel'; sizes: string[]; pages?: PostDesign[] };
// One image file a design produces (outputFiles): its size, its page of a carousel (null for one image) and its file name.
export interface OutputFile { size: string; slide: number | null; file: string }

// The one template: a post, drawn with the brand's look. A carousel's pages are posts too ({ "template": "carousel", "pages": [post, ...] }).
export const TEMPLATES = ['post'];
export const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
export const NETWORKS = ['instagram', 'linkedin', 'facebook', 'x'];
export const MAX_PAGES = 10;

const KEYWORD: Readonly<Record<string, string>> = { left: '0%', right: '100%', top: '0%', bottom: '100%', center: '50%' };
// A focal point as the owner writes it -> a CSS object-position. null when it is not understood.
//   "60% 40%", "center", "left top", {x:.6,y:.4} or [60, 40] (percent)
export function focalToCss(f: unknown) {
  if (f === undefined || f === null) return '50% 50%';
  if (Array.isArray(f) && f.length === 2 && f.every((n) => typeof n === 'number' && n >= 0 && n <= 100)) return `${f[0]}% ${f[1]}%`;
  if (typeof f === 'object' && !Array.isArray(f) && typeof (f as { x?: unknown }).x === 'number' && typeof (f as { y?: unknown }).y === 'number') {
    const { x, y } = f as { x: number; y: number };
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? `${+(x * 100).toFixed(2)}% ${+(y * 100).toFixed(2)}%` : null;
  }
  if (typeof f !== 'string') return null;
  const parts = f.trim().split(/\s+/);
  const conv = (p: string, axis: 'x' | 'y') => {
    if (/^\d{1,3}(\.\d+)?%$/.test(p) && parseFloat(p) <= 100) return p;
    if (p === 'center') return '50%';
    if (axis === 'x' && (p === 'left' || p === 'right')) return KEYWORD[p];
    if (axis === 'y' && (p === 'top' || p === 'bottom')) return KEYWORD[p];
    return null;
  };
  if (parts.length === 1 && parts[0] === 'center') return '50% 50%';
  if (parts.length === 1 && (parts[0] === 'top' || parts[0] === 'bottom')) return `50% ${KEYWORD[parts[0]]}`;
  if (parts.length === 1 && (parts[0] === 'left' || parts[0] === 'right')) return `${KEYWORD[parts[0]]} 50%`;
  if (parts.length !== 2) return null;
  const x = conv(parts[0], 'x');
  const y = conv(parts[1], 'y');
  return x && y ? `${x} ${y}` : null;
}

const perSize = (v: unknown): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const pick = (v: any, size: string, fallback: unknown) => (perSize(v) ? v[size] ?? v.feed ?? fallback : v ?? fallback);

export function parseSizes(v: any, { errors, where }: Record<string, any> = {}) {
  const list = v === undefined ? [...DEFAULT_SIZES] : Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean);
  const bad = list.filter((s) => !SIZE_NAMES.includes(s));
  if (bad.length || !list.length) errors?.push(`${where}: sizes must be from ${SIZE_NAMES.join(', ')} (got "${bad.join(', ') || list.join(', ')}")`);
  return [...new Set(list)];
}

// A post's own design (its `composition`) is held to the brand's look as one of the look's compositions would be (look.ts postCompositionProblems).
// opts.ownLook: the brand's look for this only (a batch's validation, which does not hold the post's words to the look's budgets).
// opts.packFiles: the files of a template pack the brand carries (brand.json packFiles), which the look and the design may name.
const ownDesignOf = (look: any, packFiles?: any) => (look ? (comp: unknown, kind: string) => postCompositionProblems(comp, look, kind, { packFiles }) : undefined);

// Validates one design block (a post, or a carousel of post pages). Returns a list of problems, empty when fine.
// opts.look: the brand's look (its brief holds kind, variant and word budgets); opts.direction: the brand's style.direction when it names no look
// of the brand (post-spec.ts postProblems); opts.emoji: whether the brand turns emoji on; opts.packFiles: the brand's pack files (brand.json packFiles).
export function validateDesign(d: any, where = 'design', opts: Record<string, any> = {}) {
  const errors: string[] = [];
  if (!d || typeof d !== 'object' || Array.isArray(d)) return [`${where}: must be an object`];
  const carousel = d.template === 'carousel';
  if (!TEMPLATES.includes(d.template) && !carousel) return [`${where}: template must be post (got "${String(d.template).slice(0, 40)}"); a carousel's pages are posts too`];
  const sizes = parseSizes(d.sizes, { errors, where });
  if (d.name !== undefined && !/^[a-z0-9][a-z0-9._-]*$/.test(d.name)) errors.push(`${where}: name must use lowercase letters, digits, . _ - only`);
  if (d.networkSizes !== undefined) {
    const ns = d.networkSizes;
    if (!ns || typeof ns !== 'object' || Array.isArray(ns)) errors.push(`${where}: networkSizes must look like { "linkedin": "feed" }`);
    else for (const [n, s] of Object.entries(ns)) {
      if (!NETWORKS.includes(n)) errors.push(`${where}: networkSizes has an unknown network "${n}"`);
      else if (!parseSizes(d.sizes).includes(s)) errors.push(`${where}: networkSizes.${n} is "${s}", which is not in sizes`);
    }
  }
  const postOpts = { direction: opts.direction, brief: opts.look ? lookBrief(opts.look) : undefined, focalOk: (f: any) => focalToCss(f) !== null, emoji: opts.emoji === true, ownDesign: ownDesignOf(opts.look ?? opts.ownLook, opts.packFiles) };
  if (carousel) {
    if (!isPostCarousel(d)) {
      if (!Array.isArray(d.pages) || d.pages.length < 2 || d.pages.length > MAX_PAGES) return [...errors, `${where}: pages needs 2 to ${MAX_PAGES} post pages`];
      return [...errors, `${where}: every page of a carousel must be a post page ({"template": "post", "kind": ...})`];
    }
    errors.push(...postCarouselProblems(d, where, postOpts));
    return errors;
  }
  errors.push(...postProblems(d, where, postOpts));
  return errors;
}

// Fills defaults. Call validateDesign first.
export function normaliseDesign(d: any): NormalisedDesign {
  const spec = { ...d };
  spec.sizes = parseSizes(d.sizes);
  if (d.pages) spec.pages = d.pages.map((p: any) => ({ ...p, sizes: spec.sizes }));
  return spec;
}

// What one size of a spec resolves to (per-size options picked).
export function forSize(spec: any, size: any) {
  return {
    ...spec,
    focalCss: focalToCss(pick(spec.focal, size, undefined)),
    // a post's portrait picture is cropped round its own focal point
    ...(spec.avatar && typeof spec.avatar === 'object' && !Array.isArray(spec.avatar) ? { avatarFocalCss: focalToCss(spec.avatar.focal) } : {}),
  };
}

const slug = (s: unknown) => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{ASCII}]/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'post';
export const slugify = slug;

// File names a design produces, in order. A carousel has one image per page (and a PDF of them, see pdfFile).
// stem + "-" + size for one-image posts; stem + "-" + n for a carousel (feed only).
export function outputFiles(spec: NormalisedDesign, { stem, ext = '.jpg' }: { stem: string; ext?: string }) {
  const out: OutputFile[] = [];
  for (const size of spec.sizes) {
    if (spec.template === 'carousel') {
      spec.pages!.forEach((_: unknown, i: number) => out.push({ size, slide: i, file: spec.sizes.length > 1 ? `${stem}-${size}-${i + 1}${ext}` : `${stem}-${i + 1}${ext}` }));
    } else out.push({ size, slide: null, file: `${stem}-${size}${ext}` });
  }
  return out;
}
// The PDF written next to a carousel's images, for LinkedIn documents.
export const pdfFile = (stem: string) => `${stem}.pdf`;

export const stemFor = (spec: any, fallback: any) => spec.name ?? slug(fallback);
