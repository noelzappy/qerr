// A post's design drawn without being saved: the post editor's live preview.
//
// The design is checked exactly as saving a post checks it (problemsOf: the engine's batch validator plus our picture rules),
// then drawn once through the same renderer and checks as the render job, as a JPEG data URL. Nothing is written to a post, its
// media or its batch; a vault photo, and each brand graphic the active look's chosen composition places, is copied to a temporary
// folder that is removed afterwards. The drawing waits for its turn in the render queue (render-queue.ts, class `preview`): a newer
// preview from the same person replaces one still waiting, one that waits longer than PREVIEW_WAIT_MS is dropped, and one that would
// overfill the queue is refused at once with 503 (busy).
//
// A design whose only problem is a vault photo that is no longer in the vault is not refused with 422 like the others: the preview
// answers { ok: false, error: '... no longer in Facts' }, so the person sees why there is no picture. Nothing is drawn; saving the same
// design is still refused, and every other problem still answers 422.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Deps } from '../deps.js';
import { pipelineEngine, type RenderResult } from '../engine/pipeline.js';
import { describeError, logger } from '../log.js';
import { HttpError } from '../http.js';
import { StorageNotConfiguredError } from '../storage/settings.js';
import { problemsOf, type StagedPost } from './batches.js';
import { brandDirFor } from './brand-settings.js';
import { attachGraphics, copyVaultFile, notInVault, photosOfDesign, withoutVaultIds } from './design-images.js';
import { PREVIEW_WAIT_MS } from './look-render.js';
import { RenderBusyError } from './render-limit.js';
import { submit } from './render-queue.js';
import { assertInside } from './post-model.js';
import { dbFor, storageOf, type CompanyScope } from '../scope.js';

type Json = Record<string, unknown>;
export const PREVIEW_SIZES = ['feed'] as const;

export interface DesignPreviewResult {
  ok: boolean;
  // The first image, and every image (a carousel has one per page).
  image?: string;
  images?: string[];
  size: string;
  error?: string;
  warnings: string[];
  notes: string[];
  // A newer preview from the same person took this one's place while it waited (the editor shows the newer answer).
  superseded?: true;
}

export const PHOTO_GONE = 'This design uses a picture that is no longer in Facts';
export const PREVIEW_REPLACED = 'A newer preview took the place of this one';
export const PREVIEW_WAITED = 'The picture waited too long for its turn. Try again';

// The problems saving a post with this design would report, with the same words (the post is a stand-in; only its design counts).
export async function designPreviewProblems(design: Json, deps?: Pick<Deps, 'prisma' | 'storage'>, scope?: CompanyScope): Promise<string[]> {
  const staged: StagedPost = { postKey: 'preview', title: 'Preview', date: '2030-01-01', time: '09:00', caption: 'Preview', networks: {}, design, sources: [], warnings: [] };
  const problems = await problemsOf({ name: 'preview', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['instagram'] }, [staged], deps, scope);
  // Saving words each problem "post <id>: design: ..."; here there is no post, so the stand-in's id is left off.
  return problems.map((p) => p.replace(/^post preview: /, ''));
}

// Which size to draw: the one asked for when the design makes it, else the design's first size.
function sizeFor(design: Json, wanted: string): string {
  const raw = design.sizes;
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : ['feed'];
  return list.includes(wanted) ? wanted : list[0] ?? 'feed';
}

export async function previewDesign(
  scope: CompanyScope,
  deps: Deps,
  design: Json,
  // `brandDir`: the company's brand folder (what brandDirFor gave the route), so the picture is drawn with this company's brand and look;
  // without it the company's folder is asked for here. `userId`: who asked (a newer preview of theirs replaces this one while it waits;
  // required, so no two people ever share a key).
  // `render` replaces the engine's renderer (tests only; the route never passes it).
  opts: { size?: string; brandDir?: string; userId: string; render?: (options: Record<string, unknown> & { brandDir: string }) => Promise<RenderResult> },
): Promise<DesignPreviewResult> {
  const size = sizeFor(design, opts.size ?? 'feed');
  const problems = await designPreviewProblems(design, deps, scope);
  if (problems.length) {
    // Only vault photos that are gone: say so plainly instead of refusing (nothing is drawn either way).
    const gone = (await photosOfDesign(scope, deps, design)).filter((p) => p.vaultItemId && !p.item).map((p) => `: ${notInVault(p.vaultItemId!)}`);
    if (gone.length && problems.every((p) => gone.some((g) => p.endsWith(g)))) return { ok: false, size, error: PHOTO_GONE, warnings: [], notes: [] };
    throw new HttpError(422, 'The post is not valid', problems);
  }

  const engine = await pipelineEngine();
  // The company's own brand folder: the preview is drawn with it, never with another's.
  const brandDir = opts.brandDir ?? (await brandDirFor(deps, scope)).dir;
  const runDir = path.join(engine.root, 'out', 'design-preview', randomUUID());
  const turn = await submit({ companyId: scope.companyId, class: 'preview', supersedeKey: `post-design:${opts.userId}`, deadline: Date.now() + PREVIEW_WAIT_MS }, () => draw());
  if (turn.status === 'busy') throw new RenderBusyError();
  if (turn.status === 'superseded') return { ok: false, superseded: true, size, error: PREVIEW_REPLACED, warnings: [], notes: [] };
  if (turn.status === 'expired') return { ok: false, size, error: PREVIEW_WAITED, warnings: [], notes: [] };
  return turn.value;

  async function draw(): Promise<DesignPreviewResult> {
    try {
      // A private copy of the design whose vault photos point at files copied next to this run.
      const spec = structuredClone(design) as Json;
      await fs.mkdir(path.join(runDir, 'in'), { recursive: true });
      let n = 0;
      for (const photo of await photosOfDesign(scope, deps, spec)) {
        if (!photo.item) return { ok: false, size, error: PHOTO_GONE, warnings: [], notes: [] };
        if (!photo.vaultItemId) continue; // matched by file name only: the repository file is what the design names
        if (photo.item.deletedAt || !photo.item.fileKey) return { ok: false, size, error: `The picture "${photo.item.title}" was deleted or has no file`, warnings: [], notes: [] };
        photo.node.image = await copyVaultFile(storageOf(deps, scope), photo.item, runDir, ++n);
      }
      // The brand graphics and cut-outs the active look's chosen composition places, from the vault (never from the request).
      const graphicIssues = await attachGraphics(scope, deps, spec, { runDir, brandDir });
      if (graphicIssues.length) return { ok: false, size, error: graphicIssues.join('; '), warnings: [], notes: [] };
      const render = opts.render ?? ((o: Record<string, unknown> & { brandDir: string }) => engine.renderDesignBlock(o));
      const r = await render({
        root: engine.root,
        brandDir,
        design: withoutVaultIds(spec),
        postId: 'preview',
        stem: 'preview',
        only: [size],
        outDir: path.relative(engine.root, path.join(runDir, 'out')),
      });
      if (!r.ok) return { ok: false, size, error: r.error ?? 'The preview could not be made', warnings: r.warnings, notes: r.notes };
      const images: string[] = [];
      for (const f of r.files) images.push(`data:image/jpeg;base64,${(await fs.readFile(assertInside(runDir, f.abs))).toString('base64')}`);
      return { ok: true, size, image: images[0], images, warnings: [...new Set(r.warnings)], notes: r.notes };
    } catch (err) {
      logger.error('design.preview_failed', describeError(err));
      return { ok: false, size, error: err instanceof StorageNotConfiguredError ? err.message : 'The preview could not be made because of an unexpected error', warnings: [], notes: [] };
    } finally {
      await fs.rm(runDir, { recursive: true, force: true });
    }
  }
}
