// The render-post job: turns a post's `design` block into finished images in the private bucket.
//
// The design engine reads pictures from disk relative to the repository root, so a vault photo, and each brand graphic the active
// look's chosen composition places (design-images.ts attachGraphics), is copied from the bucket into out/app-render/<run>/
// (git-ignored) and only the temporary copy of the spec points at it. The folder is removed
// afterwards. The drawing waits for its turn in the render queue (render-queue.ts, class `post`, one waiting job per post): companies take
// turns, so one company's large batch cannot hold another's renders. A render that a newer one of the same post replaced while it waited
// (superseded), or that waited longer than POST_WAIT_MS (expired), draws nothing and leaves the post as it was, waiting for its images
// (renderStatus `queued`), never failed: the newer render draws it, and an expired one puts the post back in line with a new job.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Post, Prisma } from '@prisma/client';
import { audit } from '../audit.js';
import type { Deps } from '../deps.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { describeError, logger } from '../log.js';
import { StorageNotConfiguredError } from '../storage/settings.js';
import { privateKey } from '../storage/types.js';
import { enqueueTracked, readableError, trackRun, type RunHandle } from './activity.js';
import { submit } from './render-queue.js';
import { pageInUse } from './ai-page-model.js';
import { drawPostPage } from './page-draw.js';
import { RendererUnavailable } from './page-renderer.js';
import { ruleProblems } from './post-rules.js';
import { BrandUnavailable, brandDirFor } from './brand-settings.js';
import { attachGraphics, copyVaultFile, designProblems, photosOfDesign, withoutVaultIds } from './design-images.js';
import { asMedia, assertInside, MEDIA_TYPES, POST_KEY_RE, type MediaEntry } from './post-model.js';
import { dbFor, pinnedStorageOf, storageOf, scopeOf, type CompanyScope } from '../scope.js';

export const DESIGN_WARNING_PREFIX = 'Design check: ';
// The start of the design warning a post carries when its own design (the AI's, or one edited from it) could not be drawn and the look's drew it.
// The start of the design warning a post carries when the AI's page passed once and does not now (the brand or a check changed since).
export const PAGE_NOT_USED = "the AI's image was not used, so the look's design drew it: ";
export const OWN_DESIGN_NOT_USED = "the post's own design was not used, so the look's design drew it: ";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);


// How long a post's render may wait for its turn in the render queue. Less than the render-post job's expiry (jobs/index.ts, 600 s), so
// the job ends, and puts the post back in line, before the job runner gives up on it.
export const POST_WAIT_MS = 5 * 60_000;
export const REPLACED_NOTE = 'A newer render of this post took the place of this one';
export const REQUEUED_NOTE = 'This render waited too long for its turn, so the post went back in line';
export const CHANGED_NOTE = 'The post changed while its images were being made, so these images were not kept and the post went back in line';

// Tests only: `waitMs` stands in for POST_WAIT_MS. The job handler passes nothing.
export interface RenderPostOptions { waitMs?: number }

export function renderPost(deps: Deps, payload: { companyId: string; postId: string; activityId?: string }, opts: RenderPostOptions = {}): Promise<void> {
  const scope = scopeOf(payload.companyId);
  const meta = async () => {
    const post = await dbFor(deps, scope).post.findUnique({ where: { id: payload.postId }, select: { title: true, batchId: true } });
    return { title: `Render: ${post?.title ?? 'a post'}`, batchId: post?.batchId ?? null, postId: post ? payload.postId : null };
  };
  return trackRun(scope, deps, 'render-post', payload, meta, async (handle) => {
    handle.progress({ step: 'Waiting for its turn' });
    const turn = await submit({ companyId: scope.companyId, class: 'post', supersedeKey: payload.postId, deadline: Date.now() + (opts.waitMs ?? POST_WAIT_MS) },
      () => renderNow(scope, deps, payload.postId, handle));
    if (turn.status === 'done') return;
    // Nothing was drawn and the post was not touched: it still waits for its images.
    if (turn.status === 'superseded') { handle.result({ skipped: REPLACED_NOTE }); return; }
    // expired (a post is never answered busy): a new job puts the post back in line, unless one is waiting already.
    const post = await dbFor(deps, scope).post.findUnique({ where: { id: payload.postId }, select: { title: true, batchId: true, status: true, design: true, renderStatus: true } });
    if (post && post.status !== 'removed' && post.design && post.renderStatus === 'queued') {
      await enqueueTracked(scope, deps, 'render-post', { postId: payload.postId }, { singletonKey: payload.postId }, { title: `Render: ${post.title}`, actorId: null, batchId: post.batchId, postId: payload.postId });
    }
    handle.result({ skipped: REQUEUED_NOTE });
  });
}

async function fail(scope: CompanyScope, deps: Deps, post: Post, message: string, handle: RunHandle): Promise<void> {
  handle.fail(message);
  await dbFor(deps, scope).post.update({ where: { id: post.id }, data: { renderStatus: 'failed', renderError: message.slice(0, 1000) } });
  await audit(scope, deps, null, 'post.render.failed', 'post', post.id, { postKey: post.postKey, error: message.slice(0, 300) });
}

async function renderNow(scope: CompanyScope, deps: Deps, postId: string, handle: RunHandle): Promise<void> {
  const post = await dbFor(deps, scope).post.findUnique({ where: { id: postId } });
  if (!post || post.status === 'removed') return;
  if (!post.design) {
    if (post.renderStatus !== 'none') await dbFor(deps, scope).post.update({ where: { id: post.id }, data: { renderStatus: 'none', renderError: null } });
    return;
  }
  const drawnFrom = (p: Pick<Post, 'design' | 'aiPage'>) => JSON.stringify([p.design, pageInUse(p)?.html ?? null]);
  const designAtStart = drawnFrom(post);
  const page = pageInUse(post);
  await dbFor(deps, scope).post.update({ where: { id: post.id }, data: { renderStatus: 'rendering', renderError: null } });

  handle.progress({ step: 'Checking the design' });
  // The company's own brand folder (written from Settings, Brand when it changed); the engine is given it on every call below.
  // A saved brand that cannot be written out (and no earlier folder of this company) is refused: the post is never drawn with another brand.
  const brand = await brandDirFor(deps, scope).catch((e: unknown) => (e instanceof BrandUnavailable ? e : Promise.reject(e)));
  if (brand instanceof BrandUnavailable) return await fail(scope, deps, post, readableError(brand), handle);
  if (brand.logosMissing) return await fail(scope, deps, post, 'Add your logo and its mark in Settings, Brand before images can be made', handle);
  const engine = await pipelineEngine();
  const runDir = path.join(engine.root, 'out', 'app-render', randomUUID());
  try {
    if (!POST_KEY_RE.test(post.postKey)) return await fail(scope, deps, post, 'This post has an id that cannot be used for files', handle);
    let problems = await designProblems(post.design, deps, scope, brand.dir);
    // A post's own design the look no longer takes (the look changed since): the post is still drawn, with the look's design, and says why
    // (the engine falls back and notes it). Only the own design may be the problem; anything else fails the render as before.
    if (problems.length && isObj(post.design) && 'composition' in post.design) {
      const { composition: _own, ...plain } = post.design as Record<string, unknown>;
      if (!(await designProblems(plain, deps, scope, brand.dir)).length) problems = [];
    }
    if (problems.length) return await fail(scope, deps, post, `The design is not valid: ${problems.join('; ')}`, handle);
    // A private copy of the spec whose vault photos point at files copied next to this run.
    const spec = structuredClone(post.design) as Record<string, unknown>;
    await fs.mkdir(path.join(runDir, 'in'), { recursive: true });
    let n = 0;
    for (const photo of await photosOfDesign(scope, deps, spec)) {
      if (!photo.item) return await fail(scope, deps, post, `The design uses a vault photo (${photo.vaultItemId}) that is not in the vault`, handle);
      if (!photo.vaultItemId) continue; // matched by file name only: the repository file is what the design names
      if (photo.item.deletedAt || !photo.item.fileKey) return await fail(scope, deps, post, `The vault photo "${photo.item.title}" was deleted or has no file`, handle);
      photo.node.image = await copyVaultFile(storageOf(deps, scope), photo.item, runDir, ++n);
    }
    // The brand graphics and cut-outs the active look's chosen composition places, found in the vault and copied the same way.
    // (An AI page places none; without it they are found just before the look's design is drawn.)
    const graphicIssues = page ? [] : await attachGraphics(scope, deps, spec, { runDir, brandDir: brand.dir });
    if (graphicIssues.length) return await fail(scope, deps, post, graphicIssues.join('; '), handle);

    // The usage rules the design decides (post-rules.ts, only 'design'): where each vault picture is drawn, a picture's topics, and the
    // look's design that draws the post (its when and networks). It runs once the pictures are found and copied to this run's scratch
    // folder (so the checks above name a missing or deleted picture), and nothing is drawn for a design that breaks one. Counts and gaps
    // wait for approval: a person can still see a draft while fixing its date.
    const batch = await dbFor(deps, scope).batch.findUnique({ where: { id: post.batchId } });
    const broken = batch ? await ruleProblems(scope, deps, { ...post, batch }, { only: 'design' }) : ['The post\'s batch is gone'];
    if (broken.length) return await fail(scope, deps, post, `The design breaks a usage rule: ${broken.map((b) => b.replace(/^Usage rule: /, '')).join('; ')}`, handle);

    handle.progress({ step: 'Drawing the images' });
    // The folio is the post's number in its batch (removed posts do not count).
    const siblings = await dbFor(deps, scope).post.findMany({ where: { batchId: post.batchId, status: { not: 'removed' } }, select: { id: true }, orderBy: { position: 'asc' } });
    const at = siblings.findIndex((s) => s.id === post.id);
    // The AI's page, drawn and measured again; one that no longer passes gives way to the look's design, and the post says why.
    const drawn = page ? await drawPostPage(deps, { html: page.html, design: withoutVaultIds(spec), brandDir: brand.dir, outDir: path.join(runDir, 'out') }) : null;
    if (drawn && !drawn.result) {
      const issues = await attachGraphics(scope, deps, spec, { runDir, brandDir: brand.dir });
      if (issues.length) return await fail(scope, deps, post, issues.join('; '), handle);
    }
    const result = drawn?.result ?? await engine.renderDesignBlock({
      ...(at >= 0 ? { folio: { n: at + 1, total: siblings.length } } : {}),
      root: engine.root,
      brandDir: brand.dir,
      design: withoutVaultIds(spec),
      postId: post.postKey,
      outDir: path.relative(engine.root, path.join(runDir, 'out')),
    });
    if (!result.ok) return await fail(scope, deps, post, result.error ?? 'The images could not be made', handle);

    // One driver for every file of this render and the clean-up below (a storage save during it cannot split the set).
    const storage = await pinnedStorageOf(deps, scope);
    const uploaded: MediaEntry[] = [];
    for (const f of result.files) {
      handle.progress({ step: 'Saving the images', done: uploaded.length, total: result.files.length });
      const body = await fs.readFile(assertInside(runDir, f.abs));
      const type = MEDIA_TYPES[path.extname(f.file).toLowerCase()] ?? { contentType: 'image/jpeg', kind: 'image' as const };
      const key = privateKey(scope, 'renders', post.batchId, post.postKey, `${f.size}-${f.file}`);
      await storage.putObject(key, body, type.contentType);
      uploaded.push({ rel: f.file, key, sha256: createHash('sha256').update(body).digest('hex'), size: body.length, contentType: type.contentType, kind: 'image', source: 'render', renderSize: f.size, slide: f.slide });
    }

    // This render's own files, removed from storage when its result is dropped below (and nothing else: a person's upload or another render's
    // pictures are never touched).
    const dropOwn = () => Promise.all(uploaded.map((u) => storage.deleteObject(u.key).catch(() => undefined)));
    // The post may have changed while Chrome worked. A newer design has its own queued job; do not overwrite it with old pictures.
    const latest = await dbFor(deps, scope).post.findUnique({ where: { id: post.id } });
    if (!latest || latest.status === 'removed' || drawnFrom(latest) !== designAtStart) { await dropOwn(); return; }

    const before = asMedia(latest.media);
    const kept = before.filter((m) => m.source === 'upload');
    const stale = before.filter((m) => m.source === 'render' && !uploaded.some((u) => u.key === m.key));
    // a post's own design that the page refused: the look's design drew it, and the post says so (OWN_DESIGN_NOT_USED, read by the post card)
    const ownNote = result.ownDesign?.asked && !result.ownDesign.used ? [`${OWN_DESIGN_NOT_USED}${(result.ownDesign.reasons[0] ?? 'it could not be drawn').slice(0, 400)}`] : [];
    const pageNote = drawn && !drawn.result ? [`${PAGE_NOT_USED}${drawn.problems[0]!.slice(0, 400)}`] : [];
    const warnings = [...latest.warnings.filter((w) => !w.startsWith(DESIGN_WARNING_PREFIX)), ...[...new Set([...pageNote, ...ownNote, ...result.warnings])].map((w) => `${DESIGN_WARNING_PREFIX}${w}`)];
    const wasApproved = latest.status === 'approved';
    // Written only over the post as it was just read (its status and updatedAt, as patchPost does): an approval, an upload or an edit that
    // lands between that read and this write is never overwritten, nor its file left out of the post. Then this render's result is dropped:
    // its own files are removed, and the post goes back in line for a render of what it holds now (renderStatus `queued`, a new job).
    const written = await dbFor(deps, scope).post.updateMany({
      where: { id: post.id, status: latest.status, updatedAt: latest.updatedAt },
      data: {
        media: [...uploaded, ...kept] as unknown as Prisma.InputJsonValue, renderStatus: 'ok', renderError: null, warnings,
        // New pictures are new content: an earlier approval no longer covers them.
        ...(wasApproved ? { status: 'draft', approvedById: null, approvedAt: null } : {}),
      },
    });
    if (written.count === 0) {
      await dropOwn();
      const now = await dbFor(deps, scope).post.findUnique({ where: { id: post.id }, select: { title: true, batchId: true, status: true, design: true } });
      if (now && now.status !== 'removed' && now.design) {
        const back = await dbFor(deps, scope).post.updateMany({ where: { id: post.id, renderStatus: 'rendering' }, data: { renderStatus: 'queued' } });
        if (back.count) await enqueueTracked(scope, deps, 'render-post', { postId: post.id }, { singletonKey: post.id }, { title: `Render: ${now.title}`, actorId: null, batchId: now.batchId, postId: post.id });
      }
      handle.result({ skipped: CHANGED_NOTE });
      return;
    }
    await Promise.all(stale.map((m) => storage.deleteObject(m.key).catch(() => undefined)));
    if (wasApproved) await audit(scope, deps, null, 'post.unapprove', 'post', post.id, { postKey: post.postKey, reason: 'The images were made again' });
    await audit(scope, deps, null, 'post.render.done', 'post', post.id, { postKey: post.postKey, files: uploaded.length, warnings: result.warnings.length });
    handle.result({ postKey: post.postKey, files: uploaded.length, sizes: [...new Set(uploaded.map((u) => u.renderSize).filter(Boolean))], warnings: result.warnings.length });
  } catch (err) {
    logger.error('render.failed', { postId, ...describeError(err, [deps.config.authSecret]) });
    // Storage not set up (or its settings unusable) is said as it is: a staff member fixes it in the staff panel.
    await fail(scope, deps, post, err instanceof StorageNotConfiguredError || err instanceof RendererUnavailable ? err.message : 'The images could not be made because of an unexpected error. Try again, and tell an admin if it keeps happening', handle);
  } finally {
    await fs.rm(runDir, { recursive: true, force: true });
  }
}
