// The pictures a design block names, and how they are checked and found.
//
// A design (or a carousel page) names its picture in `image`. Two kinds are allowed:
//   - a file in the repository's design/assets folder (for example "design/assets/photos/cocoa-pods.jpg");
//   - a vault photo, named by the optional field `vaultItemId` on the design or page. The render copies that photo from the
//     private bucket and uses it instead of `image` (which must still look like an image file name, for the validator).
// A design whose `image` has the file name of exactly one vault photo is treated as using that photo, so its rights are checked.
// Any other path (absolute, outside design/assets, climbing out with "..") is refused: the renderer would read it from disk.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { VaultItem } from '@prisma/client';
import type { Deps } from '../deps.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { assertInside, safeFileName } from './post-model.js';
import { brandDirFor } from './brand-settings.js';
import { screenFraming } from './screen-framing.js';
import { dbFor, storageOf, type CompanyScope, type ScopedDb } from '../scope.js';
import type { Storage } from '../storage/types.js';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

// The design, each carousel page, each picture of a post's row of round pictures (`gallery`: { image, vaultItemId?, caption? }) and a post's one
// portrait picture (`avatar`: { image, vaultItemId?, focal? }), as the objects that may hold an `image`. A gallery picture and the avatar are
// checked, copied and rights-checked (consent for a face included) exactly like the post's own picture, on a post and on each post page of a
// carousel alike.
const galleryOf = (o: Json): Json[] => (o.template === 'post' ? [...(Array.isArray(o.gallery) ? o.gallery.filter(isObj) : []), ...(isObj(o.avatar) ? [o.avatar] : [])] : []);
const pagesOf = (o: Json): Json[] => (Array.isArray(o.pages) ? o.pages.filter(isObj) : []);
export function designNodes(design: unknown): Json[] {
  if (!isObj(design)) return [];
  return [design, ...galleryOf(design), ...pagesOf(design).flatMap((p) => [p, ...galleryOf(p)])];
}

// A copy without the app's own `vaultItemId` field (on the design, its pages and the gallery pictures of either), which the engine's
// validators do not know.
export function withoutVaultIds(design: unknown): unknown {
  if (!isObj(design)) return design;
  const strip = (p: unknown) => (isObj(p) ? Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'vaultItemId')) : p);
  const stripNode = (p: unknown): unknown => {
    if (!isObj(p)) return p;
    const out = strip(p) as Json;
    if (out.template === 'post' && Array.isArray(out.gallery)) out.gallery = out.gallery.map(strip);
    if (out.template === 'post' && isObj(out.avatar)) out.avatar = strip(out.avatar);
    return out;
  };
  const copy = stripNode(design) as Json;
  if (Array.isArray(copy.pages)) copy.pages = copy.pages.map(stripNode);
  return copy;
}

// How a problem names a node: the design, "design page 2" (1-based, as before), "design gallery picture 1" or
// "design page 2 gallery picture 1".
function nodeName(design: unknown, node: Json): string {
  if (node === design || !isObj(design)) return 'design';
  if (node === design.avatar) return 'design avatar';
  const g = galleryOf(design).indexOf(node);
  if (g >= 0) return `design gallery picture ${g + 1}`;
  const pages = pagesOf(design);
  const p = pages.indexOf(node);
  if (p >= 0) return `design page ${p + 1}`;
  const at = pages.findIndex((page) => galleryOf(page).includes(node));
  return at >= 0 ? (node === pages[at]!.avatar ? `design page ${at + 1} avatar` : `design page ${at + 1} gallery picture ${galleryOf(pages[at]!).indexOf(node) + 1}`) : 'design';
}

// Where a node's picture sits, as the engine's picture uses name it (lib/design/placements.ts): the page (null for the post, else a
// carousel page from 0) and the field ('image', 'avatar' or 'gallery[<index in the gallery>]'). null for a node not in the design.
export function nodePlace(design: unknown, node: Json): { page: number | null; field: string } | null {
  if (!isObj(design)) return null;
  const inPost = (post: Json): string | null => {
    if (node === post) return 'image';
    if (post.template !== 'post') return null;
    if (node === post.avatar) return 'avatar';
    const g = Array.isArray(post.gallery) ? post.gallery.indexOf(node) : -1;
    return g >= 0 ? `gallery[${g}]` : null;
  };
  const top = inPost(design);
  if (top) return { page: null, field: top };
  const pages = pagesOf(design);
  for (let i = 0; i < pages.length; i++) {
    const field = inPost(pages[i]!);
    if (field) return { page: i, field };
  }
  return null;
}

const insideAssets = (file: string): boolean => {
  if (!file || file.includes('\0') || path.isAbsolute(file) || file.includes('\\')) return false;
  const n = path.posix.normalize(file);
  return !n.startsWith('..') && n.startsWith('design/assets/');
};

// A screen picture must be the kind its layout shows: a phone layout (the product template, the screen template on a phone)
// takes only a pre-framed phone capture, a desktop screen only a plain screenshot. The kind is read from the stored file, as the
// engine tests it. Said before any render, in plain words.
// A post drawn by the brand's look: the composition that will draw it may draw a phone (or a tablet) round its picture (designScreenNeeds); then
// the picture is a screen, a bare phone screenshot or a framed capture, never a desktop screenshot and never a photo. A portrait picture
// (avatar) and the pictures of a row are photos.
async function screenProblems(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>, design: unknown, brandDir: string, photos?: DesignPhoto[]): Promise<string[]> {
  const engine = await pipelineEngine();
  const devices = engine.designScreenNeeds(withoutVaultIds(design), { root: engine.root, brandDir });
  const pages = isObj(design) ? pagesOf(design) : [];
  const deviceOf = (node: Json): string | null => devices.find((d) => (d.page === null ? node === design : node === pages[d.page]))?.device ?? null;
  const out: string[] = [];
  for (const { node, item } of photos ?? (await photosOfDesign(scope, deps, design))) {
    if (!item) continue;
    const where = nodeName(design, node);
    if (node !== design && !pages.includes(node)) {
      if (item.kind === 'screen') out.push(`${where}: "${item.title}" is a screen; a ${where.endsWith('avatar') ? 'portrait picture' : 'picture in a row'} is a photo. Pick a photo`);
      continue;
    }
    const device = deviceOf(node);
    if (device) {
      const kind = item.kind === 'screen' ? await screenFraming(scope, deps, item) : null;
      if (item.kind !== 'screen') out.push(`${where}: this design draws a ${device} round a screenshot of the app, and "${item.title}" is a photo. Pick a screen from Pictures, or another design`);
      else if (kind === 'desktop') out.push(`${where}: "${item.title}" is a desktop screenshot, but this design draws a ${device} round a ${device} screenshot. Pick a ${device} screenshot (with or without the ${device} drawn round it)`);
      continue;
    }
  }
  return out.filter(Boolean);
}

// Every problem with a design block a person typed: the engine's validators plus our rule about where pictures may come from.
// With deps it also checks the kind of each screen picture against the layout (screenProblems). The design is checked against the
// company's brand: `brandDir` when the caller has it, else the company's folder (brandDirFor); without either it is refused.
export async function designProblems(design: unknown, deps?: Pick<Deps, 'prisma' | 'storage'>, scope?: CompanyScope, brandDir?: string): Promise<string[]> {
  // The vault checks need both; deps without a company would skip them silently.
  if (deps && !scope) throw new Error('designProblems needs the company scope with deps');
  const dir = brandDir ?? (deps && scope ? (await brandDirFor(deps, scope)).dir : null);
  if (!dir) throw new Error("designProblems needs the company's brand folder (brandDir) or its scope");
  const engine = await pipelineEngine();
  const problems = engine.designBlockProblems(withoutVaultIds(design), { root: engine.root, brandDir: dir });
  designNodes(design).forEach((node) => {
    const where = nodeName(design, node);
    if ('vaultItemId' in node && (typeof node.vaultItemId !== 'string' || !node.vaultItemId)) problems.push(`${where}: vaultItemId must be the id of a vault photo`);
    if (typeof node.image === 'string' && !node.vaultItemId && !insideAssets(node.image)) {
      problems.push(`${where}: image "${node.image}" must be a file under design/assets/ or a vault photo (set vaultItemId)`);
    }
    // A post's brand graphics name files the renderer reads from disk too: the same rule, so a design never reaches a file elsewhere
    // (another brand's vault files, anything on the machine) through `graphics`.
    if (node.template === 'post' && Array.isArray(node.graphics)) {
      node.graphics.forEach((g, i) => {
        if (isObj(g) && typeof g.image === 'string' && !insideAssets(g.image)) problems.push(`${where} graphic ${i + 1}: image "${g.image.slice(0, 80)}" must be a file under design/assets/`);
      });
    }
    // The brand graphics a look places are found in the vault by the app when the images are made (attachGraphics); a design never
    // names their files, so no path from a request reaches the renderer this way.
    if ('graphics' in node) problems.push(`${where}: graphics is filled in from the look's brand graphics when the images are made; leave it out`);
  });
  // A vault id is looked up in this company only: another company's id is "not found", exactly like one that never existed.
  if (deps && scope && !problems.length) {
    const photos = await photosOfDesign(scope, deps, design);
    for (const { node, item, vaultItemId } of photos) {
      if (vaultItemId && !item) problems.push(`${nodeName(design, node)}: ${notInVault(vaultItemId)}`);
    }
    // The same for a brand graphic the post's own composition places (a `graphic` element names a vault id).
    // (Only a composition the post carries itself: a graphic its look places is the look's to keep, and render says so.)
    const ownComposition = designNodes(design).some((n) => 'composition' in n);
    for (const need of ownComposition ? engine.designGraphicNeeds(withoutVaultIds(design), { root: engine.root, brandDir: dir }) : []) {
      const found = new Set((await dbFor(deps, scope).vaultItem.findMany({ where: { id: { in: need.refs.filter((r) => /^[0-9a-f-]{36}$/i.test(r)) } }, select: { id: true } })).map((i) => i.id));
      for (const ref of need.refs) if (!found.has(ref)) problems.push(need.page === null ? graphicProblem(need.name, ref, undefined, scope.companyId)! : `Page ${need.page + 1}: ${graphicProblem(need.name, ref, undefined, scope.companyId)!}`);
    }
    if (!problems.length) problems.push(...(await screenProblems(scope, deps, design, dir, photos)));
  }
  return problems;
}

// The words of the problem a design has when a vault id it names is not in this company's vault (the end of the line designProblems gives).
export const notInVault = (vaultItemId: string): string => `the design uses a vault photo (${vaultItemId}) that is not in the vault (not found)`;

export interface DesignPhoto {
  node: Json;
  // Undefined when vaultItemId names something that is not in the vault.
  item?: VaultItem;
  // The id that was asked for, when it was named.
  vaultItemId?: string;
}

// The vault photos a design uses: by vaultItemId, or by an image file name that exactly one photo has.
export async function photosOfDesign(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, design: unknown): Promise<DesignPhoto[]> {
  return (await photosOfDesigns(dbFor(deps, scope), [design]))[0]!;
}

// The same for many designs at once, with one query, through `db` (this company's client, or its transaction).
export async function photosOfDesigns(db: Pick<ScopedDb, 'vaultItem'>, designs: unknown[]): Promise<DesignPhoto[][]> {
  const nodesOf = designs.map(designNodes);
  const nodes = nodesOf.flat();
  const names = nodes.filter((n) => typeof n.image === 'string' && !n.vaultItemId).map((n) => path.posix.basename(n.image as string));
  const ids = nodes.map((n) => n.vaultItemId).filter((v): v is string => typeof v === 'string');
  if (!ids.length && !names.length) return designs.map(() => []);
  const items = await db.vaultItem.findMany({
    where: { OR: [{ id: { in: ids.filter((i) => /^[0-9a-f-]{36}$/i.test(i)) } }, { kind: { in: ['photo', 'screen'] }, fileName: { in: [...new Set(names)] }, deletedAt: null }] },
  });
  return nodesOf.map((list) => {
    const out: DesignPhoto[] = [];
    for (const node of list) {
      if (typeof node.vaultItemId === 'string') {
        out.push({ node, vaultItemId: node.vaultItemId, item: items.find((i) => i.id === node.vaultItemId) });
      } else if (typeof node.image === 'string') {
        const matches = items.filter((i) => i.fileName === path.posix.basename(node.image as string) && i.deletedAt === null);
        if (matches.length === 1) out.push({ node, item: matches[0] });
      }
    }
    return out;
  });
}

// For counting a rule's uses (usage-history.ts): of the vault pictures `asked`, the ones each design shows, by the same matching as
// photosOfDesigns (a vaultItemId, or an image file name exactly one photo or screen of the company has), without loading whole rows. A
// file name can only match an asked picture if it is that picture's own, so only the asked pictures' names, and the other pictures
// with those names (to tell whether a name is unique), are read: two queries of ids and names, however many designs there are.
export async function askedPicturesOfDesigns(db: Pick<ScopedDb, 'vaultItem'>, designs: unknown[], asked: string[]): Promise<string[][]> {
  const want = new Set(asked);
  const nodesOf = designs.map(designNodes);
  const byName = new Map<string, string | null>(); // file name -> the one picture with it (null: more than one)
  const valid = [...want].filter((i) => /^[0-9a-f-]{36}$/i.test(i));
  if (valid.length && nodesOf.some((list) => list.some((n) => typeof n.image === 'string' && typeof n.vaultItemId !== 'string'))) {
    const names = (await db.vaultItem.findMany({ where: { id: { in: valid }, kind: { in: ['photo', 'screen'] }, deletedAt: null, fileName: { not: null } }, select: { fileName: true } }))
      .map((i) => i.fileName!);
    if (names.length) {
      for (const i of await db.vaultItem.findMany({ where: { kind: { in: ['photo', 'screen'] }, deletedAt: null, fileName: { in: [...new Set(names)] } }, select: { id: true, fileName: true } })) {
        byName.set(i.fileName!, byName.has(i.fileName!) ? null : i.id);
      }
    }
  }
  return nodesOf.map((list) => {
    const ids = new Set<string>();
    for (const node of list) {
      const id = typeof node.vaultItemId === 'string' ? node.vaultItemId : typeof node.image === 'string' ? byName.get(path.posix.basename(node.image)) : undefined;
      if (id && want.has(id)) ids.add(id);
    }
    return [...ids];
  });
}

// ---- copying vault files next to a run ---------------------------------------------------------------------------------------

const IMAGE_EXT_BY_TYPE: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

// Copies a vault item's file from the private bucket into <runDir>/in/ (the run's own, git-ignored folder) and returns its path relative to
// the engine root, as a spec names a picture. The name is made from the item's (cleaned); the extension is the item's when the engine knows
// it, else its content type's. `ext` forces one (a graphic is always a .png or .webp).
export async function copyVaultFile(storage: Storage, item: VaultItem, runDir: string, n: number, ext?: string): Promise<string> {
  const engine = await pipelineEngine();
  const own = path.extname(item.fileName ?? '').toLowerCase();
  const e = ext ?? (own in engine.imageTypes ? own : (IMAGE_EXT_BY_TYPE[item.contentType ?? ''] ?? '.jpg'));
  const body = await storage.getObject(item.fileKey!);
  await fs.mkdir(path.join(runDir, 'in'), { recursive: true });
  const file = assertInside(runDir, path.join(runDir, 'in', `${n}-${safeFileName(path.basename(item.fileName ?? 'picture', own))}${e}`));
  await fs.writeFile(file, body);
  return path.relative(engine.root, file).split(path.sep).join('/');
}

// ---- brand graphics and cut-outs a look places ---------------------------------------------------------------------------------
//
// A look's `graphic` elements name a vault item by its id. When a post (or a design of a look) is drawn, the app asks the engine which
// composition will draw it (designGraphicNeeds, lookCompositionGraphics), loads the items its graphic elements name, checks each one and
// copies its file next to the run; the spec then carries `graphics: [{ ref, image, tintable }]` with paths the app made. Nothing in a
// request names these files (designProblems refuses a design that sets graphics).

export const GRAPHIC_ROLES = ['cutout', 'graphic'] as const;
const GRAPHIC_EXT: Record<string, string> = { 'image/png': '.png', 'image/webp': '.webp' };

// What one picture needs: its composition (the name is for messages) and the vault ids it places. `page`: null for a post, else the
// carousel page (from 0).
export interface GraphicNeed { page: number | null; kind: string; variant: number; name: string; refs: string[] }
export interface SpecGraphic { ref: string; image: string; tintable: boolean }

// Why a vault item cannot be placed by a design, in words that name the design and the graphic; null when it can. A picture is not held
// to being confirmed to be drawn (as a post's own photo is not); approval checks what goes out.
export function graphicProblem(design: string, ref: string, item: VaultItem | undefined, companyId: string): string | null {
  const d = `The design "${design}"`;
  if (!item || item.companyId !== companyId) return `${d} places a brand graphic that is not in Pictures (id ${ref}). It may have been removed for good: choose another graphic for this design in Settings, Looks`;
  const g = `"${item.title}"`;
  if (item.deletedAt) return `${d} places the brand graphic ${g}, which was deleted from Pictures. Restore it, or choose another graphic for this design in Settings, Looks`;
  if (item.kind !== 'photo' || !(GRAPHIC_ROLES as readonly string[]).includes(item.role)) {
    return `${d} places ${g}, which is no longer a cut-out or graphic (it is now ${item.kind === 'photo' ? 'a photo' : `a ${item.kind} item`}). Mark it as a cut-out or graphic again in Pictures, or choose another graphic for this design in Settings, Looks`;
  }
  if (!item.fileKey) return `${d} places the brand graphic ${g}, which has no file yet. Upload its file in Pictures`;
  if (!GRAPHIC_EXT[item.contentType ?? '']) return `${d} places the brand graphic ${g}, whose file is not a PNG or WebP picture. Upload a PNG or WebP with a transparent background in Pictures`;
  return null;
}

// Loads and checks every item the needs name and copies each usable file once into the run. -> the problems (none when every graphic
// can be placed; nothing is copied otherwise), and per need the graphics list for its spec.
export async function loadGraphics(
  scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>, needs: GraphicNeed[], o: { runDir: string; start?: number },
): Promise<{ problems: string[]; lists: SpecGraphic[][] }> {
  const refs = [...new Set(needs.flatMap((n) => n.refs))];
  if (!refs.length) return { problems: [], lists: needs.map(() => []) };
  // only this company's items (the scope): another company's is "not in Pictures", like one that does not exist
  const items = await dbFor(deps, scope).vaultItem.findMany({ where: { id: { in: refs } } });
  const byId = new Map(items.map((i) => [i.id, i]));
  const problems: string[] = [];
  for (const need of needs) {
    for (const ref of need.refs) {
      const why = graphicProblem(need.name, ref, byId.get(ref), scope.companyId);
      if (why) problems.push(need.page === null ? why : `Page ${need.page + 1}: ${why}`);
    }
  }
  if (problems.length) return { problems, lists: [] };
  const copied = new Map<string, string>();
  let n = o.start ?? 1000;
  for (const ref of refs) {
    const item = byId.get(ref)!;
    copied.set(ref, await copyVaultFile(storageOf(deps, scope), item, o.runDir, ++n, GRAPHIC_EXT[item.contentType!]));
  }
  return {
    problems: [],
    lists: needs.map((need) => need.refs.map((ref) => {
      const item = byId.get(ref)!;
      return { ref, image: copied.get(ref)!, tintable: item.role === 'graphic' && item.tintable };
    })),
  };
}

// The graphics the brand's active look places on a post design, for the composition the engine will draw it with (the company's
// brand folder, o.brandDir), copied into the run and set on the spec (on the post, or on each carousel page that places one). `spec` is the run's private
// copy and is changed in place. -> the problems (nothing is set then).
export async function attachGraphics(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>, spec: Json, o: { runDir: string; brandDir: string }): Promise<string[]> {
  const engine = await pipelineEngine();
  const needs = engine.designGraphicNeeds(withoutVaultIds(spec), { root: engine.root, brandDir: o.brandDir });
  if (!needs.length) return [];
  const { problems, lists } = await loadGraphics(scope, deps, needs, o);
  if (problems.length) return problems;
  const pages = pagesOf(spec);
  needs.forEach((need, i) => {
    const node = need.page === null ? spec : pages[need.page];
    if (node) node.graphics = lists[i];
  });
  return [];
}
