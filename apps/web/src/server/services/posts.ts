// Reviewing posts: edit, approve, remove, render, upload media. Any change to what a post says or shows, or when and where
// it goes, takes an approval back: approval always covers exactly what is stored now.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Prisma, type Batch, type Post } from '@prisma/client';
import { z } from 'zod';
import { audit, auditRow, type AuditActor } from '../audit.js';
import type { Deps } from '../deps.js';
import { HttpError } from '../http.js';
import { enqueueTracked } from './activity.js';
import { asAiPage, pageKeyOf } from './ai-page-model.js';
import { requestPageAgain } from './ai-pages.js';
import { approvalReport, type PostWithBatch } from './approval.js';
import { prepareRuleCheck } from './post-rules.js';
import { assertOwnCalendarEntry, CALENDAR_ENTRY_ID } from './calendar.js';
import { designSchema, missingSources, renderTitle, networksSchema, problemsOf, seriesRefInput, widenBatchPeriod, type StagedPost } from './batches.js';
import { seriesFor } from './series.js';
import { DESIGN_WARNING_PREFIX } from './render.js';
import { REACHED_BUFFER } from './delivery-state.js';
import { privateKey } from '../storage/types.js';
import { asMedia, joinNetworks, MEDIA_TYPES, POST_KEY_RE, safeFileName, sniffMedia, splitNetworks, type MediaEntry, type NetworkOverride } from './post-model.js';
import { dbFor, storageOf, type CompanyScope } from '../scope.js';

type Actor = AuditActor & { id: string };

export const patchPostInput = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  caption: z.string().min(1).max(10_000).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-01').optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00').optional(),
  networks: networksSchema.optional(),
  design: designSchema.nullable().optional(),
  sources: z.array(z.string().min(1).max(64)).max(50).optional(),
  // the brand's named series the post belongs to and its number in it; null takes it out (its words stay)
  series: seriesRefInput.nullable().optional(),
  // the company calendar entry (occasion) the post is for; null takes it away. Another company's entry is not found (404).
  calendarEntryId: CALENDAR_ENTRY_ID.nullable().optional(),
});

const MAX_MEDIA_PER_POST = 20;
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export async function loadPost(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, id: string): Promise<PostWithBatch> {
  const post = /^[0-9a-f-]{36}$/i.test(id) ? await dbFor(deps, scope).post.findUnique({ where: { id }, include: { batch: true } }) : null;
  if (!post) throw new HttpError(404, 'Post not found');
  return post;
}

// How the look's design of a post is chosen: its own composition, or a variant of the look's.
const designChoice = (d: unknown) => { const { composition = null, variant = null } = (d ?? {}) as Record<string, unknown>; return JSON.stringify([composition, variant]); };
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// An edit is written only over the post it was made on: the write is conditional on the updatedAt that was read, so an approval (or
// another edit) that commits in between is never overwritten, and an approval never covers words its report did not check.
export const CHANGED_MEANWHILE = 'This post changed while you were changing it. Reload it, then make your change again';
const CLEAR_APPROVAL = { status: 'draft', approvedById: null, approvedAt: null } as const;

async function dropApproval(scope: CompanyScope, deps: Deps, actor: Actor | null, post: Post, reason: string): Promise<void> {
  await audit(scope, deps, actor, 'post.unapprove', 'post', post.id, { postKey: post.postKey, auto: true, reason });
}

export async function patchPost(scope: CompanyScope, deps: Deps, actor: Actor, id: string, input: z.infer<typeof patchPostInput>): Promise<Post> {
  const post = await loadPost(scope, deps, id);
  if (post.status === 'removed') throw new HttpError(409, 'This post has been removed. Restore it to edit it');

  const nextNetworks = input.networks
    ? (() => {
        const { skip = [], ...overrides } = input.networks;
        return joinNetworks(skip, overrides as Record<string, NetworkOverride>);
      })()
    : (post.networks as Record<string, unknown>);
  const next = {
    title: input.title ?? post.title,
    caption: input.caption ?? post.caption,
    date: input.date ?? post.date,
    time: input.time ?? post.time,
    networks: nextNetworks,
    design: input.design === undefined ? (post.design as Record<string, unknown> | null) : input.design,
    sources: input.sources ?? post.sources,
    calendarEntryId: input.calendarEntryId === undefined ? post.calendarEntryId : input.calendarEntryId,
  };
  await assertOwnCalendarEntry(scope, deps, input.calendarEntryId);

  const staged: StagedPost = { postKey: post.postKey, title: next.title, date: next.date, time: next.time, caption: next.caption, networks: next.networks, design: next.design, sources: next.sources, warnings: [] };
  const errors = await problemsOf(post.batch, [staged], deps, scope);
  const media = asMedia(post.media);
  for (const [n, o] of Object.entries(splitNetworks(next.networks).overrides)) {
    for (const rel of o.media ?? []) if (!media.some((m) => m.rel === rel)) errors.push(`${n}: media "${rel}" is not one of this post's files`);
  }
  if (input.sources) for (const s of await missingSources(scope, deps, input.sources)) errors.push(`source ${s} is not in the vault`);
  if (input.series) await seriesFor(deps).forPost(scope, input.series.id).catch(() => { errors.push('The series is not one of the brand\'s series'); });
  if (errors.length) throw new HttpError(422, 'The post is not valid', [...new Set(errors)]);
  // The series is a link for the team (what the reader sees is the design's own label): it changes neither content nor approval.
  const seriesChanged = input.series !== undefined && ((input.series?.id ?? null) !== post.seriesId || (input.series?.number ?? null) !== post.seriesNumber);

  // The occasion, like the date, decides which usage rules let the post through: changing it takes an approval back.
  const changedFields = (['title', 'caption', 'date', 'time', 'networks', 'design', 'sources', 'calendarEntryId'] as const).filter((k) => {
    if (input[k] === undefined) return false;
    return !sameJson(next[k], k === 'networks' ? post.networks : k === 'design' ? post.design : post[k]);
  });
  if (!changedFields.length && !seriesChanged) return post;
  const designChanged = changedFields.includes('design');
  // The title is a label for the team; everything else changes what is published or where.
  const contentChanged = changedFields.some((f) => f !== 'title');

  const data: Prisma.PostUncheckedUpdateManyInput = {};
  if (changedFields.includes('title')) data.title = next.title;
  if (changedFields.includes('caption')) data.caption = next.caption;
  if (changedFields.includes('date')) data.date = next.date;
  if (changedFields.includes('time')) data.time = next.time;
  if (changedFields.includes('networks')) data.networks = next.networks as Prisma.InputJsonValue;
  if (changedFields.includes('sources')) data.sources = next.sources;
  // the scalar id: the composite (calendarEntryId, companyId) key keeps it inside the company
  if (changedFields.includes('calendarEntryId')) data.calendarEntryId = next.calendarEntryId;
  // the scalar id: the composite (seriesId, companyId) key keeps it inside the company
  if (seriesChanged) Object.assign(data, input.series ? { seriesId: input.series.id, seriesNumber: input.series.number } : { seriesId: null, seriesNumber: null });
  let droppedRenders: MediaEntry[] = [];
  // The AI's page of the post: other words or another picture need a page written for them (asked for below); the same words in another design
  // of the look mean that a person chose the look's design.
  const page = asAiPage(post.aiPage);
  const pageFits = page?.key === pageKeyOf(next.design);
  if (designChanged) {
    if (next.design) {
      if (page?.on && pageFits && designChoice(next.design) !== designChoice(post.design)) data.aiPage = { ...page, on: false } as unknown as Prisma.InputJsonValue;
      data.design = next.design as Prisma.InputJsonValue;
      data.renderStatus = 'queued';
      data.renderError = null;
    } else {
      data.design = Prisma.DbNull;
      data.renderStatus = 'none';
      data.renderError = null;
      droppedRenders = media.filter((m) => m.source === 'render');
      data.media = media.filter((m) => m.source !== 'render') as unknown as Prisma.InputJsonValue;
      data.warnings = post.warnings.filter((w) => !w.startsWith(DESIGN_WARNING_PREFIX));
    }
  }
  const wasApproved = post.status === 'approved';
  if (wasApproved && contentChanged) Object.assign(data, CLEAR_APPROVAL);

  const written = await dbFor(deps, scope).post.updateMany({ where: { id, updatedAt: post.updatedAt }, data });
  if (written.count !== 1) throw new HttpError(409, CHANGED_MEANWHILE);
  if (changedFields.includes('date')) await widenBatchPeriod(scope, deps, post.batchId, [next.date]);
  await Promise.all(droppedRenders.map((m) => storageOf(deps, scope).deleteObject(m.key).catch(() => undefined)));
  await audit(scope, deps, actor, 'post.update', 'post', id, { postKey: post.postKey, fields: seriesChanged ? [...changedFields, 'series'] : changedFields });
  if (wasApproved && contentChanged) await dropApproval(scope, deps, actor, post, `Edited: ${changedFields.join(', ')}`);
  if (designChanged && next.design) await enqueueTracked(scope, deps, 'render-post', { postId: id }, { singletonKey: id }, { title: renderTitle(post.title), actorId: actor.id, batchId: post.batchId, postId: id });
  if (designChanged && next.design && page?.on && !pageFits) await requestPageAgain(scope, deps, actor, post, next.design);
  return dbFor(deps, scope).post.findUniqueOrThrow({ where: { id } });
}

export type ApproveResult = { ok: true; post: Post } | { ok: false; blockers: string[] };

export async function approvePost(scope: CompanyScope, deps: Deps, actor: Actor, id: string): Promise<ApproveResult> {
  const post = await loadPost(scope, deps, id);
  if (post.status === 'removed') throw new HttpError(409, 'This post has been removed. Restore it first');
  if (post.status === 'approved') return { ok: true, post };
  return approveChecked(scope, deps, actor, post, { bulk: false, refuseWarnings: false });
}

// The class of the company's approval lock: the first key of the two-key advisory lock (the second is the company), so it can never
// be the same lock as a one-key one (pg-boss takes those). A fixed number, chosen once.
const APPROVAL_LOCK_CLASS = 52_017_208;
export const CHANGED_WHILE_APPROVED = 'This post changed while it was being approved. Look at it again, then approve it';

// The one way a post becomes approved (approvePost and approveAll). Everything approvalReport finds is checked first; then, in one
// transaction holding the company's approval lock, the usage rules are checked again with the uses as they are now (read through the
// transaction) and the approval is written. Two approvals of the company therefore run their final check one after the other: a rule's
// last use, or a gap, goes to one post only. The lock is taken before the final check and held until the approval is committed.
// No role and no setting skips any of it.
async function approveChecked(scope: CompanyScope, deps: Deps, actor: Actor, post: PostWithBatch, opts: { bulk: boolean; refuseWarnings: boolean }): Promise<ApproveResult> {
  // the rule check's input is worked out once: the report runs it with the uses as they are, the transaction again under the lock
  const finalCheck = await prepareRuleCheck(scope, deps, post);
  const report = await approvalReport(scope, deps, post, finalCheck);
  const reasons = [...report.blockers, ...(opts.refuseWarnings ? report.warnings.map((w) => `Warning: ${w}`) : [])];
  if (reasons.length) return { ok: false, blockers: reasons };
  return dbFor(deps, scope).$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${APPROVAL_LOCK_CLASS}::int, hashtext(${scope.companyId}::text))`;
    // the post as it is now: one changed (or approved) since the report was made is not approved on that report
    const current = await tx.post.findUnique({ where: { id: post.id } });
    if (current?.status === 'approved') return { ok: true, post: current };
    if (!current || current.status !== post.status || current.updatedAt.getTime() !== post.updatedAt.getTime()) {
      return { ok: false, blockers: [CHANGED_WHILE_APPROVED] };
    }
    const rules = await finalCheck(tx);
    if (rules.problems.length) return { ok: false, blockers: rules.problems };
    // written only over the post the report and the final check judged: an edit that committed meanwhile (it holds no lock, and may
    // land while the final check runs) leaves no row to write, and Postgres re-checks this condition after waiting on the row
    const written = await tx.post.updateMany({
      where: { id: post.id, status: post.status, updatedAt: post.updatedAt },
      data: { status: 'approved', approvedById: actor.id, approvedAt: deps.now() },
    });
    if (written.count !== 1) return { ok: false, blockers: [CHANGED_WHILE_APPROVED] };
    const updated = await tx.post.findUniqueOrThrow({ where: { id: post.id } });
    if (post.batch.status === 'draft') await tx.batch.update({ where: { id: post.batchId }, data: { status: 'in_review' } });
    await tx.auditLog.create({ data: auditRow(scope, actor, 'post.approve', 'post', post.id, { postKey: post.postKey, bulk: opts.bulk }) });
    return { ok: true, post: updated };
  }, { maxWait: 30_000, timeout: 60_000 });
}

export async function unapprovePost(scope: CompanyScope, deps: Deps, actor: Actor, id: string): Promise<Post> {
  const post = await loadPost(scope, deps, id);
  if (post.status !== 'approved') throw new HttpError(409, 'This post is not approved');
  const updated = await dbFor(deps, scope).post.update({ where: { id }, data: CLEAR_APPROVAL });
  await audit(scope, deps, actor, 'post.unapprove', 'post', id, { postKey: post.postKey });
  return updated;
}

export async function removePost(scope: CompanyScope, deps: Deps, actor: Actor, id: string): Promise<{ post: Post; inBuffer: number }> {
  const post = await loadPost(scope, deps, id);
  if (post.status === 'removed') return { post, inBuffer: 0 };
  const inBuffer = await dbFor(deps, scope).delivery.count({ where: { postId: id, status: { in: [...REACHED_BUFFER] } } });
  const updated = await dbFor(deps, scope).post.update({ where: { id }, data: { status: 'removed', removedAt: deps.now(), approvedById: null, approvedAt: null } });
  await audit(scope, deps, actor, 'post.remove', 'post', id, { postKey: post.postKey, wasApproved: post.status === 'approved', inBuffer });
  return { post: updated, inBuffer };
}

export async function restorePost(scope: CompanyScope, deps: Deps, actor: Actor, id: string): Promise<Post> {
  const post = await loadPost(scope, deps, id);
  if (post.status !== 'removed') throw new HttpError(409, 'This post has not been removed');
  const updated = await dbFor(deps, scope).post.update({ where: { id }, data: { status: 'draft', removedAt: null } });
  await audit(scope, deps, actor, 'post.restore', 'post', id, { postKey: post.postKey });
  return updated;
}

export async function requestRender(scope: CompanyScope, deps: Deps, actor: Actor, id: string): Promise<Post> {
  const post = await loadPost(scope, deps, id);
  if (post.status === 'removed') throw new HttpError(409, 'This post has been removed. Restore it first');
  if (!post.design) throw new HttpError(409, 'This post has no design to render. Add a design, or upload images');
  const updated = await dbFor(deps, scope).post.update({ where: { id }, data: { renderStatus: 'queued', renderError: null } });
  await enqueueTracked(scope, deps, 'render-post', { postId: id }, { singletonKey: id }, { title: renderTitle(post.title), actorId: actor.id, batchId: post.batchId, postId: id });
  await audit(scope, deps, actor, 'post.render', 'post', id, { postKey: post.postKey });
  return updated;
}

export interface ApproveAllResult {
  approved: Array<{ id: string; postKey: string }>;
  skipped: Array<{ id: string; postKey: string; reasons: string[] }>;
}

// Approves every draft post that has nothing to flag: no blockers, no warnings, images ready. One post at a time, each through
// approveChecked, so a later post's rules see the earlier ones' approvals.
export async function approveAll(scope: CompanyScope, deps: Deps, actor: Actor, batchId: string): Promise<ApproveAllResult> {
  const batch = await dbFor(deps, scope).batch.findUnique({ where: { id: batchId }, include: { posts: { orderBy: { position: 'asc' } } } });
  if (!batch) throw new HttpError(404, 'Batch not found');
  const result: ApproveAllResult = { approved: [], skipped: [] };
  let batchStatus = batch.status;
  for (const p of batch.posts) {
    const mine = { id: p.id, postKey: p.postKey };
    if (p.status === 'removed') continue;
    if (p.status === 'approved') {
      result.skipped.push({ ...mine, reasons: ['Already approved'] });
      continue;
    }
    const { posts: _posts, ...header } = batch;
    const post: PostWithBatch = { ...p, batch: { ...header, status: batchStatus } as Batch };
    const done = await approveChecked(scope, deps, actor, post, { bulk: true, refuseWarnings: true });
    if (!done.ok) {
      result.skipped.push({ ...mine, reasons: done.blockers });
      continue;
    }
    if (batchStatus === 'draft') batchStatus = 'in_review';
    result.approved.push(mine);
  }
  return result;
}

// ---- media uploaded by hand ----

export async function uploadMedia(scope: CompanyScope, deps: Deps, actor: Actor, id: string, file: { name: string; bytes: Buffer }): Promise<Post> {
  const post = await loadPost(scope, deps, id);
  if (post.status === 'removed') throw new HttpError(409, 'This post has been removed. Restore it first');
  const ext = path.extname(file.name).toLowerCase();
  const type = MEDIA_TYPES[ext];
  if (!type) throw new HttpError(415, `Files of type "${ext || 'none'}" are not accepted. Use ${Object.keys(MEDIA_TYPES).join(', ')}`);
  if (!file.bytes.length) throw new HttpError(422, 'The file is empty');
  if (file.bytes.length > MAX_UPLOAD_BYTES) throw new HttpError(413, `The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
  const sniffed = sniffMedia(file.bytes);
  const agrees = type.kind === 'image' ? sniffed === type.contentType : !!sniffed?.startsWith('video/');
  if (!agrees) throw new HttpError(422, `This file does not look like a real ${ext.slice(1).toUpperCase()} file`);
  const media = asMedia(post.media);
  if (media.length >= MAX_MEDIA_PER_POST) throw new HttpError(409, `A post can hold ${MAX_MEDIA_PER_POST} files`);

  const sha256 = createHash('sha256').update(file.bytes).digest('hex');
  const base = safeFileName(file.name);
  let rel = base;
  for (let n = 2; media.some((m) => m.rel === rel); n++) rel = `${path.basename(base, ext)}-${n}${ext}`;
  if (!POST_KEY_RE.test(post.postKey)) throw new HttpError(409, 'This post has an id that cannot be used for files');
  const key = privateKey(scope, 'renders', post.batchId, post.postKey, `${sha256.slice(0, 16)}-${rel}`);
  await storageOf(deps, scope).putObject(key, file.bytes, sniffed ?? type.contentType);
  const entry: MediaEntry = { rel, key, sha256, size: file.bytes.length, contentType: sniffed ?? type.contentType, kind: type.kind, source: 'upload' };
  const written = await dbFor(deps, scope).post.updateMany({
    where: { id, updatedAt: post.updatedAt },
    data: { media: [...media, entry] as unknown as Prisma.InputJsonValue, ...(post.status === 'approved' ? CLEAR_APPROVAL : {}) },
  });
  if (written.count !== 1) {
    // the file is not on the post: drop it again, unless the post as it is now names the same object
    const now = await dbFor(deps, scope).post.findUnique({ where: { id } });
    if (!asMedia(now?.media ?? []).some((m) => m.key === key)) await storageOf(deps, scope).deleteObject(key).catch(() => undefined);
    throw new HttpError(409, CHANGED_MEANWHILE);
  }
  const updated = await dbFor(deps, scope).post.findUniqueOrThrow({ where: { id } });
  await audit(scope, deps, actor, 'post.update', 'post', id, { postKey: post.postKey, fields: ['media'], added: rel, size: entry.size });
  if (post.status === 'approved') await dropApproval(scope, deps, actor, post, 'A file was added');
  return updated;
}

export async function removeMedia(scope: CompanyScope, deps: Deps, actor: Actor, id: string, rel: string): Promise<Post> {
  const post = await loadPost(scope, deps, id);
  const media = asMedia(post.media);
  const entry = media.find((m) => m.rel === rel);
  if (!entry) throw new HttpError(404, 'File not found on this post');
  if (entry.source !== 'upload') throw new HttpError(409, 'This image was made from the design. Change the design or render again instead');
  const { skip, overrides } = splitNetworks(post.networks);
  const cleaned: Record<string, NetworkOverride> = {};
  for (const [n, o] of Object.entries(overrides)) {
    const list = o.media?.filter((r) => r !== rel);
    const { media: _m, ...rest } = o;
    cleaned[n] = list?.length ? { ...rest, media: list } : rest;
  }
  const remaining = media.filter((m) => m.rel !== rel);
  const written = await dbFor(deps, scope).post.updateMany({
    where: { id, updatedAt: post.updatedAt },
    data: { media: remaining as unknown as Prisma.InputJsonValue, networks: joinNetworks(skip, cleaned) as Prisma.InputJsonValue, ...(post.status === 'approved' ? CLEAR_APPROVAL : {}) },
  });
  if (written.count !== 1) throw new HttpError(409, CHANGED_MEANWHILE);
  const updated = await dbFor(deps, scope).post.findUniqueOrThrow({ where: { id } });
  if (!remaining.some((m) => m.key === entry.key)) await storageOf(deps, scope).deleteObject(entry.key).catch(() => undefined);
  await audit(scope, deps, actor, 'post.update', 'post', id, { postKey: post.postKey, fields: ['media'], removed: rel });
  if (post.status === 'approved') await dropApproval(scope, deps, actor, post, 'A file was removed');
  return updated;
}
