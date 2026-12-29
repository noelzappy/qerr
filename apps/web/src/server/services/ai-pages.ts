// AI images (docs/design.md, "AI pages"): the write-pages job, asking for it, and switching a post between the AI's image and the look's.
//
// The AI library writes the pages (packages/ai src/pages.ts); this file gives it the posts, their pictures and the recent images, and draws and
// measures every version it writes in the page renderer. A version that passes is kept on the post (Post.aiPage) and the post is drawn again
// with it by the render-post job, which takes an approval back as any new image does. A post no version passes for keeps the look's design
// and says why. The words never change here; a post whose words or picture changed while its page was written keeps none of it.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Post, Prisma } from '@prisma/client';
import { z } from 'zod';
import { loadPageRules, type WritePagesInput } from '../ai.js';
import { audit, type AuditActor } from '../audit.js';
import type { Deps } from '../deps.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { HttpError } from '../http.js';
import { describeError, logger } from '../log.js';
import { dbFor, scopeOf, storageOf, type CompanyScope } from '../scope.js';
import { enqueueTracked, noHandle, trackRun, type RunHandle } from './activity.js';
import { aiReadiness } from './ai-config.js';
import { aiFor } from './ai-jobs.js';
import { asAiPage, pageKeyOf, type AiPage } from './ai-page-model.js';
import { renderTitle } from './batches.js';
import { brandDirFor } from './brand-settings.js';
import { copyVaultFile, photosOfDesign, withoutVaultIds } from './design-images.js';
import { drawPage, pageBrand } from './page-draw.js';
import { assertPageRenderer } from './page-renderer.js';
import { asMedia } from './post-model.js';
import { loadPost } from './posts.js';
import { submit } from './render-queue.js';

type Json = Record<string, unknown>;
type Actor = AuditActor & { id: string };
const LOGOS_MISSING = 'Add your logo and its mark in Settings, Brand before images can be made';
const NOTHING = 'This batch has no single posts the AI can make an image for (carousels, stories, charts, portraits and rows of pictures keep the look\'s design)';
const RECENT = 6, THUMB = 768;

export const writePagesPayload = z.object({ companyId: z.string().min(1), batchId: z.string().uuid(), actorId: z.string().min(1), postIds: z.array(z.string().uuid()).min(1).max(40).optional(), activityId: z.string().optional() });

export function runWritePages(deps: Deps, rawPayload: unknown): Promise<void> {
  const payload = writePagesPayload.parse(rawPayload);
  const scope = scopeOf(payload.companyId);
  return trackRun(scope, deps, 'write-pages', payload, async () => {
    const batch = await dbFor(deps, scope).batch.findUnique({ where: { id: payload.batchId }, select: { title: true } });
    return { title: pagesTitle(batch?.title ?? 'a batch'), actorId: payload.actorId, batchId: batch ? payload.batchId : null };
  }, (handle) => writeNow(scope, deps, payload, handle));
}
const pagesTitle = (batch: string) => `AI images: ${batch}`;

async function writeNow(scope: CompanyScope, deps: Deps, payload: { batchId: string; actorId: string; postIds?: string[] }, handle: RunHandle = noHandle): Promise<void> {
  const db = dbFor(deps, scope), runId = randomUUID();
  const actor = await deps.prisma.user.findUniqueOrThrow({ where: { id: payload.actorId } });
  const { takesPage } = await loadPageRules();
  const posts = (await db.post.findMany({ where: { batchId: payload.batchId, status: { not: 'removed' }, ...(payload.postIds ? { id: { in: payload.postIds } } : {}) }, orderBy: { position: 'asc' } })).filter((p) => takesPage(p.design)).slice(0, 40);
  if (!posts.length) throw new Error(NOTHING);
  // everything that would make the run useless is asked before the AI is
  await assertPageRenderer(deps.config);
  if ((await brandDirFor(deps, scope)).logosMissing) throw new Error(LOGOS_MISSING);
  const { ai, config, brand } = await aiFor(scope, deps, 'draft', { runId, actorId: actor.id }, handle);
  const engine = await pipelineEngine();
  const runDir = path.join(engine.root, 'out', 'app-pages', randomUUID());
  const turn = async <T>(fn: () => Promise<T>): Promise<T> => { const r = await submit({ companyId: scope.companyId, class: 'post' }, fn); if (r.status !== 'done') throw new Error('The image could not be drawn'); return r.value; };
  const probe = (file: string) => turn(() => engine.probePicture({ root: engine.root, file, size: THUMB }));
  const skipped: Array<{ postKey: string; reasons: string[] }> = [];
  try {
    await fs.mkdir(path.join(runDir, 'in'), { recursive: true });
    handle.progress({ step: 'Reading the pictures', done: 0, total: posts.length });
    const input: WritePagesInput['posts'] = [], designs = new Map<string, Json>();
    let n = 0;
    for (const post of posts) {
      const spec = structuredClone(post.design) as Json;
      try {
        for (const photo of await photosOfDesign(scope, deps, spec)) {
          if (!photo.vaultItemId) continue;
          if (!photo.item || photo.item.deletedAt || !photo.item.fileKey) throw new Error('A vault photo of the post is missing');
          photo.node.image = await copyVaultFile(storageOf(deps, scope), photo.item, runDir, ++n);
        }
        const design = withoutVaultIds(spec) as Json, seen = typeof design.image === 'string' ? await probe(design.image) : null;
        designs.set(post.id, design);
        input.push({ id: post.id, design, about: `${post.title}. ${post.caption}`.slice(0, 600), ...(seen ? { picture: { image: seen.thumb, width: seen.w, height: seen.h } } : {}) });
      } catch (err) {
        logger.warn('pages.picture_failed', { postKey: post.postKey, error: describeError(err) });
        const reasons = ['The post\'s picture could not be read'];
        skipped.push({ postKey: post.postKey, reasons });
        await keepOutcome(scope, deps, post, { failed: reasons });
      }
    }
    if (!input.length) throw new Error('None of the posts\' pictures could be read');
    const { kit, targets, maxUpscale } = await pageBrand(brand.dir, JSON.stringify([...designs.values()]));
    let result;
    try {
      result = await ai.writePages({
        brandDir: brand.dir, posts: input, fonts: kit.families, targets, maxUpscale, recent: await recentImages(scope, deps, posts, runDir, probe), onProgress: (p) => handle.progress(p),
        check: async (id, html) => {
          const design = designs.get(id);
          if (!design) return { problems: ['the post is not part of this run'], image: null };
          const r = await turn(() => drawPage(deps, { html, design, brandDir: brand.dir }));
          return { problems: r.problems, image: r.jpeg ? { mediaType: 'image/jpeg', data: r.jpeg.toString('base64') } : null };
        },
      });
    } finally {
      await config.flush();
    }
    let made = 0;
    for (const r of result.results) {
      const post = posts.find((p) => p.id === r.id);
      if (!post) continue;
      const reasons = r.html ? [] : r.reasons.length ? r.reasons : ['No version of the image passed the checks'];
      const kept = await keepOutcome(scope, deps, post, r.html ? { html: r.html, idea: r.direction?.idea?.slice(0, 300) } : { failed: reasons }, actor.id);
      if (kept && r.html) made++;
      else skipped.push({ postKey: post.postKey, reasons: kept ? reasons.slice(0, 3) : ['The post changed while its image was being made, so the image was not kept'] });
    }
    await db.aiCall.updateMany({ where: { runId }, data: { batchId: payload.batchId } });
    const notes = (result.notes ?? {}) as Json;
    await audit(scope, deps, { id: actor.id, email: actor.email }, 'ai.write_pages', 'batch', payload.batchId, { runId, made, of: posts.length, promptVersion: notes.promptVersion ?? null });
    handle.result({ batchId: payload.batchId, made, of: posts.length, skipped: skipped.slice(0, 20), promptVersion: notes.promptVersion ?? null, usage: notes.usage ?? null });
  } finally {
    await fs.rm(runDir, { recursive: true, force: true });
  }
}

// Keeps what came of one post's page: the page itself (drawn next by the render-post job; an approval is taken back) or the reasons there is
// none, beside a page the post already has. Only while the post still says what the page was written for; false when it does not.
async function keepOutcome(scope: CompanyScope, deps: Deps, asked: Post, outcome: { html: string; idea?: string } | { failed: string[] }, actorId: string | null = null): Promise<boolean> {
  const key = pageKeyOf(asked.design), savedAt = deps.now().toISOString();
  for (let tries = 0; tries < 5; tries++) {
    const post = await dbFor(deps, scope).post.findUnique({ where: { id: asked.id } });
    if (!post || post.status === 'removed' || pageKeyOf(post.design) !== key) return false;
    const made = 'html' in outcome, before = asAiPage(post.aiPage);
    const aiPage: AiPage = made ? { ...outcome, key, on: true, savedAt } : { ...(before?.key === key ? before : {}), failed: outcome.failed.slice(0, 6), savedAt };
    const wasApproved = made && post.status === 'approved';
    const written = await dbFor(deps, scope).post.updateMany({
      where: { id: post.id, updatedAt: post.updatedAt },
      data: { aiPage: aiPage as unknown as Prisma.InputJsonValue, ...(made ? { renderStatus: 'queued', renderError: null } : {}), ...(wasApproved ? { status: 'draft', approvedById: null, approvedAt: null } : {}) },
    });
    if (!written.count) continue; // changed between the read and the write: look at it again
    if (wasApproved) await audit(scope, deps, null, 'post.unapprove', 'post', post.id, { postKey: post.postKey, auto: true, reason: 'The AI made a new image' });
    if (made) await enqueueTracked(scope, deps, 'render-post', { postId: post.id }, { singletonKey: post.id }, { title: renderTitle(post.title), actorId, batchId: post.batchId, postId: post.id });
    return true;
  }
  return false;
}

// The company's latest images beside the ones being made, so the new ones differ from them.
async function recentImages(scope: CompanyScope, deps: Deps, making: Post[], runDir: string, probe: (file: string) => Promise<{ thumb: { mediaType: string; data: string } }>): Promise<WritePagesInput['recent']> {
  const engine = await pipelineEngine(), out: WritePagesInput['recent'] = [];
  const posts = await dbFor(deps, scope).post.findMany({ where: { id: { notIn: making.map((p) => p.id) }, status: { not: 'removed' }, renderStatus: 'ok' }, orderBy: { updatedAt: 'desc' }, take: RECENT, select: { media: true, aiPage: true } });
  for (const [i, p] of posts.entries()) {
    const idea = asAiPage(p.aiPage)?.idea, m = asMedia(p.media).find((x) => x.kind === 'image' && x.source === 'render' && x.contentType === 'image/jpeg');
    let image;
    if (m) {
      try {
        const file = path.join(runDir, 'in', `recent-${i}.jpg`);
        await fs.writeFile(file, await storageOf(deps, scope).getObject(m.key));
        image = (await probe(path.relative(engine.root, file).split(path.sep).join('/'))).thumb;
      } catch (err) { logger.warn('pages.recent_failed', { error: describeError(err) }); } // it only helps the images to differ
    }
    if (idea || image) out.push({ ...(image ? { image } : {}), ...(idea ? { idea } : {}) });
  }
  return out;
}

// ---- asking ----
/** A person asks for AI images of a batch, or of some of its posts ("Try again" on one). Queued, one at a time per batch and choice of posts. */
export async function requestPages(scope: CompanyScope, deps: Deps, actor: Actor, batchId: string, postIds?: string[]) {
  const batch = await dbFor(deps, scope).batch.findUnique({ where: { id: batchId }, include: { posts: true } });
  if (!batch) throw new HttpError(404, 'Batch not found');
  const { takesPage } = await loadPageRules();
  if (!batch.posts.some((p) => p.status !== 'removed' && takesPage(p.design) && (!postIds || postIds.includes(p.id)))) throw new HttpError(409, NOTHING);
  if ((await brandDirFor(deps, scope)).logosMissing) throw new HttpError(409, LOGOS_MISSING);
  return queuePages(scope, deps, actor, batch, postIds);
}
export const queuePages = (scope: CompanyScope, deps: Deps, actor: { id: string }, batch: { id: string; title: string }, postIds?: string[]) =>
  enqueueTracked(scope, deps, 'write-pages', { batchId: batch.id, actorId: actor.id, ...(postIds ? { postIds } : {}) }, { singletonKey: `write-pages:${postIds?.length === 1 ? postIds[0] : batch.id}` },
    { title: pagesTitle(batch.title), actorId: actor.id, batchId: batch.id, ...(postIds?.length === 1 ? { postId: postIds[0] } : {}) });

/** The words or the picture of a post with an AI image changed: a page is written for them, when the AI can run and the post can have one. */
export async function requestPageAgain(scope: CompanyScope, deps: Deps, actor: Actor, post: Pick<Post, 'id'> & { batch: { id: string; title: string } }, design: unknown): Promise<void> {
  const { takesPage } = await loadPageRules();
  if (takesPage(design) && (await aiReadiness(scope, deps, 'draft')).ready) await queuePages(scope, deps, actor, post.batch, [post.id]);
}

/** Switches a post between the AI's image and the look's design. The post is drawn again; an approval is taken back. */
export async function switchPage(scope: CompanyScope, deps: Deps, actor: Actor, postId: string, on: boolean): Promise<void> {
  const post = await loadPost(scope, deps, postId);
  if (post.status === 'removed') throw new HttpError(409, 'This post has been removed. Restore it first');
  const page = asAiPage(post.aiPage);
  if (!page?.html) throw new HttpError(409, 'This post has no AI image');
  if (on && page.key !== pageKeyOf(post.design)) throw new HttpError(409, 'The AI image was made for other words or another picture. Make a new one');
  if (page.on === on) return;
  const wasApproved = post.status === 'approved';
  const written = await dbFor(deps, scope).post.updateMany({
    where: { id: post.id, updatedAt: post.updatedAt },
    data: { aiPage: { ...page, on } as unknown as Prisma.InputJsonValue, renderStatus: 'queued', renderError: null, ...(wasApproved ? { status: 'draft', approvedById: null, approvedAt: null } : {}) },
  });
  if (!written.count) throw new HttpError(409, 'This post changed while you were changing it. Reload it, then make your change again');
  await audit(scope, deps, actor, 'post.update', 'post', post.id, { postKey: post.postKey, fields: ['aiPage'], switched: on ? 'to the AI image' : "to the look's design" });
  if (wasApproved) await audit(scope, deps, actor, 'post.unapprove', 'post', post.id, { postKey: post.postKey, auto: true, reason: 'Switched to the other image' });
  await enqueueTracked(scope, deps, 'render-post', { postId: post.id }, { singletonKey: post.id }, { title: renderTitle(post.title), actorId: actor.id, batchId: post.batchId, postId: post.id });
}
