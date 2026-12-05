// Creating, importing, changing and deleting batches. Validation is the engine's: a batch is valid here exactly when
// `validateBatch` would accept the same JSON from a file.
import type { Batch, Post, Prisma } from '@prisma/client';
import { z } from 'zod';
import { audit, type AuditActor } from '../audit.js';
import type { Deps, Role } from '../deps.js';
import { HttpError } from '../http.js';
import { seriesFor } from './series.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { enqueueTracked } from './activity.js';
import { brandDirFor } from './brand-settings.js';
import { designProblems, withoutVaultIds } from './design-images.js';
import { REACHED_BUFFER } from './delivery-state.js';
import { assertOwnCalendarEntry, CALENDAR_ENTRY_ID } from './calendar.js';
import { joinNetworks, POST_KEY_RE, rawBatchForEngine, slugify, type NetworkOverride } from './post-model.js';
import { dbFor, storageOf, isCompanyAdmin, type CompanyScope } from '../scope.js';

export const NETWORK_NAMES = ['instagram', 'linkedin', 'facebook', 'x'] as const;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const override = z.strictObject({
  caption: z.string().min(1).max(10_000).optional(),
  type: z.string().min(1).max(30).optional(),
  shouldShareToFeed: z.boolean().optional(),
  firstComment: z.string().min(1).max(2200).optional(),
  media: z.array(z.string().min(1).max(200)).max(20).optional(),
});
export const networksSchema = z.strictObject({
  skip: z.array(z.enum(NETWORK_NAMES)).max(4).optional(),
  instagram: override.optional(),
  linkedin: override.optional(),
  facebook: override.optional(),
  x: override.optional(),
});
export const designSchema = z.record(z.string(), z.unknown());
// A post's link to one of the brand's named series (services/series.ts) and its number in it.
export const seriesRefInput = z.strictObject({ id: z.string().uuid(), number: z.number().int().min(1).max(9999) });

export const postInput = z.strictObject({
  postKey: z.string().regex(POST_KEY_RE, 'Use letters, digits, . _ - only, and not just dots').optional(),
  title: z.string().trim().min(1).max(200),
  date: z.string().regex(DATE, 'Use a date like 2026-12-01'),
  time: z.string().regex(HHMM, 'Use a time like 09:00').optional(),
  caption: z.string().min(1).max(10_000),
  networks: networksSchema.optional(),
  design: designSchema.nullish(),
  sources: z.array(z.string().min(1).max(64)).max(50).optional(),
  series: seriesRefInput.nullish(),
  // the company calendar entry (occasion) the post is for; another company's entry is not found (404)
  calendarEntryId: CALENDAR_ENTRY_ID.nullish(),
});
export type PostInput = z.infer<typeof postInput>;

const batchHeader = {
  title: z.string().trim().min(1).max(200),
  timezone: z.string().min(1).max(64),
  defaultTime: z.string().regex(HHMM, 'Use a time like 09:00'),
  defaultNetworks: z.array(z.enum(NETWORK_NAMES)).min(1).max(4).optional(),
  periodStart: z.string().regex(DATE).nullish(),
  periodEnd: z.string().regex(DATE).nullish(),
};
export const createBatchInput = z.strictObject({ ...batchHeader, name: z.string().trim().min(1).max(60).optional(), posts: z.array(postInput).max(200).optional() });
export const patchBatchInput = z.strictObject({
  title: batchHeader.title.optional(),
  timezone: batchHeader.timezone.optional(),
  defaultTime: batchHeader.defaultTime.optional(),
  defaultNetworks: batchHeader.defaultNetworks,
  periodStart: batchHeader.periodStart,
  periodEnd: batchHeader.periodEnd,
});
export const importInput = z.strictObject({ json: z.unknown() });

const unprocessable = (message: string, details: string[]) => new HttpError(422, message, details);

async function uniqueName(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, wanted: string): Promise<string> {
  const base = (wanted.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '') || 'batch').slice(0, 60);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!(await dbFor(deps, scope).batch.findUnique({ where: { companyId_name: { companyId: scope.companyId, name } }, select: { id: true } }))) return name;
  }
}

function datesOf(posts: Array<{ date: string }>): { periodStart: string | null; periodEnd: string | null } {
  const dates = posts.map((p) => p.date).sort();
  return { periodStart: dates[0] ?? null, periodEnd: dates[dates.length - 1] ?? null };
}

// Stretches a batch's period to take in these post dates, so a batch started empty and filled by hand (or a post moved
// outside the period) shows the dates its posts are on. It only widens: a period someone set stays as it is around them.
export async function widenBatchPeriod(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, batchId: string, dates: string[]): Promise<void> {
  const sorted = dates.filter((d) => DATE.test(d)).sort();
  if (!sorted.length) return;
  const batch = await dbFor(deps, scope).batch.findUnique({ where: { id: batchId }, select: { periodStart: true, periodEnd: true } });
  if (!batch) return;
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const data: { periodStart?: string; periodEnd?: string } = {};
  if (!batch.periodStart || first < batch.periodStart) data.periodStart = first;
  if (!batch.periodEnd || last > batch.periodEnd) data.periodEnd = last;
  if (Object.keys(data).length) await dbFor(deps, scope).batch.update({ where: { id: batchId }, data });
}

export interface StagedPost {
  postKey: string;
  title: string;
  date: string;
  time: string;
  caption: string;
  networks: Record<string, unknown>;
  design: Record<string, unknown> | null;
  sources: string[];
  warnings: string[];
  // the brand's named series the post belongs to, and its number in it
  seriesId?: string | null;
  seriesNumber?: number | null;
  // the company calendar entry the post is for (checked to be the company's before it is written)
  calendarEntryId?: string | null;
}

// Every error the engine and our design rules find in these posts, with the batch header, all listed together.
// With deps it also checks the kind of each screen picture against its layout (a desktop screenshot is not a phone capture).
export async function problemsOf(header: Pick<Batch, 'timezone' | 'defaultTime' | 'defaultNetworks'> & { name: string }, staged: StagedPost[], deps?: Pick<Deps, 'prisma' | 'storage'>, scope?: CompanyScope): Promise<string[]> {
  const engine = await pipelineEngine();
  const errors: string[] = [];
  if (!engine.validTimeZone(header.timezone)) errors.push(`timezone "${header.timezone}" is not a valid IANA time zone (for example Europe/London)`);
  if (!HHMM.test(header.defaultTime)) errors.push(`defaultTime "${header.defaultTime}" must look like 09:00`);
  for (const s of staged) if (!POST_KEY_RE.test(s.postKey)) errors.push(`post ${s.postKey}: id may only use letters, digits, . _ - (up to 60 characters) and cannot be only dots`);
  if (errors.length) return errors;
  if (!staged.length) return [];
  // The engine's batch validator sees each design without the app's own vaultItemId fields (designProblems checks those), as the
  // render job's copy has none: a brand layout's design, or a carousel page made with one, refuses any key the layout does not take.
  const raw = rawBatchForEngine(
    header,
    staged.map((s, i) => ({ ...s, design: s.design ? withoutVaultIds(s.design) : s.design, id: `staged-${i}`, batchId: '', position: i, media: [], renderStatus: 'none', renderError: null, status: 'draft', approvedById: null, approvedAt: null, removedAt: null, updatedAt: new Date() }) as unknown as Post),
    { mediaRoot: 'media/none', withDesign: true, withMedia: false, networks: engine.networks },
  );
  // Checked against the company's own brand; without the company there is no brand to check against.
  if (!deps || !scope) throw new Error("problemsOf needs the company (deps and scope) to check against its brand");
  const brandDir = (await brandDirFor(deps, scope)).dir;
  const { errors: engineErrors } = engine.validateBatch(raw, { fallbackName: header.name, root: engine.root, brandDir });
  errors.push(...engineErrors);
  for (const s of staged) {
    if (s.design) for (const p of await designProblems(s.design, deps, scope, brandDir)) errors.push(`post ${s.postKey}: ${p}`);
  }
  return [...new Set(errors)];
}

export const renderTitle = (title: string) => `Render: ${title}`;

async function enqueueRenders(scope: CompanyScope, deps: Deps, posts: Array<Pick<Post, 'id' | 'design' | 'title' | 'batchId'>>, actorId: string | null): Promise<void> {
  for (const p of posts) {
    if (p.design) await enqueueTracked(scope, deps, 'render-post', { postId: p.id }, { singletonKey: p.id }, { title: renderTitle(p.title), actorId, batchId: p.batchId, postId: p.id });
  }
}

async function insertBatch(
  scope: CompanyScope,
  deps: Deps,
  actor: AuditActor & { id: string },
  header: { name: string; title: string; timezone: string; defaultTime: string; defaultNetworks: string[]; periodStart: string | null; periodEnd: string | null; aiDraft?: Prisma.InputJsonValue },
  staged: StagedPost[],
): Promise<{ batch: Batch; posts: Post[] }> {
  const created = await dbFor(deps, scope).$transaction(async (tx) => {
    const batch = await tx.batch.create({ data: { ...header, companyId: scope.companyId, status: 'draft', ownerId: actor.id } });
    const posts: Post[] = [];
    for (const [i, s] of staged.entries()) {
      posts.push(
        await tx.post.create({
          data: {
            companyId: scope.companyId, batchId: batch.id, postKey: s.postKey, position: i, title: s.title, date: s.date, time: s.time, caption: s.caption,
            networks: s.networks as Prisma.InputJsonValue,
            design: s.design ? (s.design as Prisma.InputJsonValue) : undefined,
            media: [], renderStatus: s.design ? 'queued' : 'none', sources: s.sources, warnings: s.warnings,
            ...(s.seriesId ? { seriesId: s.seriesId, seriesNumber: s.seriesNumber ?? null } : {}),
            ...(s.calendarEntryId ? { calendarEntryId: s.calendarEntryId } : {}),
          },
        }),
      );
    }
    return { batch, posts };
  });
  await enqueueRenders(scope, deps, created.posts, actor.id);
  return created;
}

function stageManual(inputs: PostInput[], defaultTime: string, startAt = 0): StagedPost[] {
  const seen = new Set<string>();
  return inputs.map((p, i) => {
    const postKey = p.postKey ?? `${String(startAt + i + 1).padStart(2, '0')}-${slugify(p.title)}`;
    if (seen.has(postKey)) throw unprocessable('The batch is not valid', [`post ${postKey}: duplicate id`]);
    seen.add(postKey);
    const { skip = [], ...overrides } = p.networks ?? {};
    return {
      postKey, title: p.title, date: p.date, time: p.time ?? defaultTime, caption: p.caption,
      networks: joinNetworks(skip, overrides as Record<string, NetworkOverride>),
      design: p.design ?? null, sources: p.sources ?? [], warnings: [],
      ...(p.series ? { seriesId: p.series.id, seriesNumber: p.series.number } : {}),
      ...(p.calendarEntryId ? { calendarEntryId: p.calendarEntryId } : {}),
    };
  });
}

// A series a post names must be one of the brand's.
async function unknownSeries(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, staged: StagedPost[]): Promise<string[]> {
  const ids = [...new Set(staged.map((s) => s.seriesId).filter((x): x is string => !!x))];
  if (!ids.length) return [];
  const found = new Set((await dbFor(deps, scope).brandSeries.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((r) => r.id));
  return staged.filter((s) => s.seriesId && !found.has(s.seriesId)).map((s) => `post ${s.postKey}: the series is not one of the brand's series`);
}

// Sources must exist in the vault. Manual posts refuse unknown ids (a typo); imported drafts turn them into warnings.
export async function missingSources(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, ids: string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  const valid = unique.filter((i) => /^[0-9a-f-]{36}$/i.test(i));
  const found = valid.length ? await dbFor(deps, scope).vaultItem.findMany({ where: { id: { in: valid } }, select: { id: true } }) : [];
  const have = new Set(found.map((f) => f.id));
  return new Set(unique.filter((i) => !have.has(i)));
}

export async function createBatch(scope: CompanyScope, deps: Deps, actor: AuditActor & { id: string }, input: z.infer<typeof createBatchInput>) {
  const defaultNetworks = input.defaultNetworks ?? [...(await pipelineEngine()).classicNetworks];
  const name = await uniqueName(scope, deps, input.name ?? slugify(input.title));
  const staged = stageManual(input.posts ?? [], input.defaultTime);
  for (const s of staged) await assertOwnCalendarEntry(scope, deps, s.calendarEntryId);
  const errors = await problemsOf({ name, timezone: input.timezone, defaultTime: input.defaultTime, defaultNetworks }, staged, deps, scope);
  const missing = await missingSources(scope, deps, staged.flatMap((s) => s.sources));
  for (const id of missing) errors.push(`source ${id} is not in the vault`);
  errors.push(...(await unknownSeries(scope, deps, staged)));
  if (errors.length) throw unprocessable('The batch is not valid', errors);
  const period = datesOf(staged);
  const { batch, posts } = await insertBatch(
    scope, deps, actor,
    { name, title: input.title, timezone: input.timezone, defaultTime: input.defaultTime, defaultNetworks, periodStart: input.periodStart ?? period.periodStart, periodEnd: input.periodEnd ?? period.periodEnd },
    staged,
  );
  await audit(scope, deps, actor, 'batch.create', 'batch', batch.id, { name: batch.name, title: batch.title, posts: posts.length });
  return { batch, posts };
}

export async function addPosts(scope: CompanyScope, deps: Deps, actor: AuditActor & { id: string }, batchId: string, inputs: PostInput[]) {
  const batch = await dbFor(deps, scope).batch.findUnique({ where: { id: batchId }, include: { posts: { select: { postKey: true, position: true } } } });
  if (!batch) throw new HttpError(404, 'Batch not found');
  const start = batch.posts.reduce((n, p) => Math.max(n, p.position + 1), 0);
  const staged = stageManual(inputs, batch.defaultTime, start);
  for (const s of staged) await assertOwnCalendarEntry(scope, deps, s.calendarEntryId);
  const taken = new Set(batch.posts.map((p) => p.postKey));
  const errors = (await problemsOf(batch, staged, deps, scope)).concat(staged.filter((s) => taken.has(s.postKey)).map((s) => `post ${s.postKey}: duplicate id`));
  for (const id of await missingSources(scope, deps, staged.flatMap((s) => s.sources))) errors.push(`source ${id} is not in the vault`);
  errors.push(...(await unknownSeries(scope, deps, staged)));
  if (errors.length) throw unprocessable('The post is not valid', errors);
  const posts: Post[] = [];
  for (const [i, s] of staged.entries()) {
    posts.push(
      await dbFor(deps, scope).post.create({
        data: {
          companyId: scope.companyId, batchId, postKey: s.postKey, position: start + i, title: s.title, date: s.date, time: s.time, caption: s.caption,
          networks: s.networks as Prisma.InputJsonValue, design: s.design ? (s.design as Prisma.InputJsonValue) : undefined,
          media: [], renderStatus: s.design ? 'queued' : 'none', sources: s.sources, warnings: [],
          ...(s.seriesId ? { seriesId: s.seriesId, seriesNumber: s.seriesNumber ?? null } : {}),
          ...(s.calendarEntryId ? { calendarEntryId: s.calendarEntryId } : {}),
        },
      }),
    );
  }
  await widenBatchPeriod(scope, deps, batchId, posts.map((p) => p.date));
  await enqueueRenders(scope, deps, posts, actor.id);
  await audit(scope, deps, actor, 'batch.update', 'batch', batchId, { addedPosts: posts.map((p) => p.postKey) });
  return posts;
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);

export interface ImportResult {
  batch: Batch;
  posts: Post[];
  // Notes for the person importing, not errors: they are also on the posts.
  warnings: string[];
}

// Used by the import endpoint and by the AI drafting job. `raw` is the engine's batch JSON; posts may carry
// `sources: [vaultItemId]` and `warnings: [string]`. Every problem is reported at once as a 422. `aiDraft` marks the
// batch as drafted by the AI and keeps the drafter's notes with it.
export async function importEngineBatch(scope: CompanyScope, deps: Deps, actor: AuditActor & { id: string }, raw: unknown, options: { aiDraft?: Prisma.InputJsonValue } = {}): Promise<ImportResult> {
  const engine = await pipelineEngine();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw unprocessable('The batch is not valid', ['the batch must be a JSON object']);
  const input = raw as Record<string, unknown>;
  // The app keeps media in its own bucket, so the engine's mediaRoot folder means nothing here; the validator only wants it present.
  const forValidation = {
    ...input, mediaRoot: typeof input.mediaRoot === 'string' && input.mediaRoot ? input.mediaRoot : 'media/imported',
    // (each design without the app's vaultItemId fields, which designProblems checks below)
    ...(Array.isArray(input.posts) ? { posts: input.posts.map((p) => (p && typeof p === 'object' && !Array.isArray(p) && 'design' in p ? { ...p, design: withoutVaultIds((p as Record<string, unknown>).design) } : p)) } : {}),
  };
  const brandDir = (await brandDirFor(deps, scope)).dir;
  const { errors, batch: valid } = engine.validateBatch(forValidation, { fallbackName: 'imported', root: engine.root, brandDir });
  const posts = Array.isArray(input.posts) ? input.posts.map(asRecord) : [];
  const allErrors = [...errors];
  for (const p of posts) if (typeof p.id === 'string' && !POST_KEY_RE.test(p.id)) allErrors.push(`post ${p.id}: id may only use letters, digits, . _ - (up to 60 characters) and cannot be only dots`);
  if (!errors.length) {
    for (const p of posts) {
      if (p.design !== undefined) for (const problem of await designProblems(p.design, deps, scope, brandDir)) allErrors.push(`post ${String(p.id)}: ${problem}`);
    }
  }
  if (allErrors.length || !valid) throw unprocessable('The batch is not valid', [...new Set(allErrors)]);

  const defaultNetworks = Array.isArray(input.defaultNetworks) ? (input.defaultNetworks as string[]) : [...engine.classicNetworks];
  const importWarnings: string[] = [];
  const allSourceIds = posts.flatMap((p) => strings(p.sources));
  const unknown = await missingSources(scope, deps, allSourceIds);
  // A post's named series, by slug (the engine checked its shape): one the brand has none of is dropped with a warning.
  const slugOf = (p: Record<string, unknown>) => { const r = asRecord(p.series); return typeof r.slug === 'string' ? r.slug : null; };
  const seriesIds = await seriesFor(deps).bySlug(scope, posts.map(slugOf).filter((x): x is string => !!x));
  // A post's occasion (calendarEntryId) is kept only when it is one of the company's calendar entries; another company's, or one that is
  // gone, is dropped with a warning.
  const named = [...new Set(posts.map((p) => p.calendarEntryId).filter((x): x is string => typeof x === 'string' && CALENDAR_ENTRY_ID.safeParse(x).success))];
  const ownEntries = new Set(named.length ? (await dbFor(deps, scope).calendarEntry.findMany({ where: { id: { in: named } }, select: { id: true } })).map((e) => e.id) : []);

  const staged: StagedPost[] = posts.map((p) => {
    const warnings = strings(p.warnings);
    const id = String(p.id);
    const sources = strings(p.sources).filter((s) => !unknown.has(s));
    for (const s of strings(p.sources).filter((x) => unknown.has(x))) warnings.push(`Source ${s} is not in the vault, so this post's claims are not linked to it`);

    const rawNetworks = asRecord(p.networks);
    const overrides: Record<string, NetworkOverride> = {};
    const legacyFiles: string[] = [];
    const names = (list: unknown) => (Array.isArray(list) ? list.map((m) => (typeof m === 'string' ? m : String(asRecord(m).file ?? ''))).filter(Boolean) : []);
    legacyFiles.push(...names(p.media));
    for (const [n, o] of Object.entries(rawNetworks)) {
      const { media, ...rest } = asRecord(o);
      legacyFiles.push(...names(media));
      overrides[n] = rest as NetworkOverride;
    }
    if (legacyFiles.length && p.design === undefined) {
      const msg = `Post ${id} names media files (${[...new Set(legacyFiles)].join(', ')}) that were not imported. Upload the images to this post before approving it`;
      warnings.push(msg);
      importWarnings.push(msg);
    }
    const slug = slugOf(p), seriesId = slug ? seriesIds.get(slug) : undefined;
    if (slug && !seriesId) { const msg = `Post ${id} names the series "${slug}", which this brand does not have, so it is not linked to a series`; warnings.push(msg); importWarnings.push(msg); }
    const entry = typeof p.calendarEntryId === 'string' && ownEntries.has(p.calendarEntryId) ? p.calendarEntryId : null;
    if (p.calendarEntryId != null && !entry) { const msg = `Post ${id} names an occasion that is not on your calendar, so it is not linked to one`; warnings.push(msg); importWarnings.push(msg); }
    return {
      ...(seriesId ? { seriesId, seriesNumber: Number(asRecord(p.series).number) } : {}),
      ...(entry ? { calendarEntryId: entry } : {}),
      postKey: id, title: typeof p.title === 'string' && p.title ? p.title : id, date: String(p.date),
      time: typeof p.time === 'string' ? p.time : valid.defaultTime, caption: String(p.caption),
      networks: joinNetworks(strings(p.skip), overrides),
      design: p.design === undefined ? null : asRecord(p.design), sources, warnings,
    };
  });
  for (const s of unknown) importWarnings.push(`Source ${s} is not in the vault`);

  const period = datesOf(staged);
  const suppliedStart = typeof input.periodStart === 'string' && DATE.test(input.periodStart) ? input.periodStart : null;
  const suppliedEnd = typeof input.periodEnd === 'string' && DATE.test(input.periodEnd) ? input.periodEnd : null;
  const name = await uniqueName(scope, deps, valid.name);
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : valid.name;
  const created = await insertBatch(
    scope, deps, actor,
    { name, title, timezone: valid.timezone, defaultTime: valid.defaultTime, defaultNetworks, periodStart: suppliedStart ?? period.periodStart, periodEnd: suppliedEnd ?? period.periodEnd, ...(options.aiDraft ? { aiDraft: options.aiDraft } : {}) },
    staged,
  );
  await audit(scope, deps, actor, 'batch.import', 'batch', created.batch.id, { name, posts: created.posts.length, warnings: importWarnings.length });
  return { ...created, warnings: importWarnings };
}

export async function patchBatch(scope: CompanyScope, deps: Deps, actor: AuditActor & { id: string }, id: string, input: z.infer<typeof patchBatchInput>) {
  const batch = await dbFor(deps, scope).batch.findUnique({ where: { id }, include: { posts: true } });
  if (!batch) throw new HttpError(404, 'Batch not found');
  const timing = input.timezone !== undefined || input.defaultTime !== undefined || input.defaultNetworks !== undefined;
  if (timing) {
    const sent = await dbFor(deps, scope).delivery.count({ where: { post: { batchId: id }, status: { in: [...REACHED_BUFFER] } } });
    if (sent) throw new HttpError(409, 'Posts from this batch are already in Buffer, so its time zone, default time and networks can no longer change');
  }
  const next = {
    timezone: input.timezone ?? batch.timezone,
    defaultTime: input.defaultTime ?? batch.defaultTime,
    defaultNetworks: input.defaultNetworks ?? batch.defaultNetworks,
  };
  const engine = await pipelineEngine();
  const problems: string[] = [];
  if (!engine.validTimeZone(next.timezone)) problems.push(`timezone "${next.timezone}" is not a valid IANA time zone (for example Europe/London)`);
  if (problems.length) throw unprocessable('The batch is not valid', problems);
  const changed = Object.keys(input).filter((k) => (input as Record<string, unknown>)[k] !== undefined);
  const updated = await dbFor(deps, scope).$transaction(async (tx) => {
    const row = await tx.batch.update({
      where: { id },
      data: { ...(input.title !== undefined ? { title: input.title } : {}), ...next, ...(input.periodStart !== undefined ? { periodStart: input.periodStart } : {}), ...(input.periodEnd !== undefined ? { periodEnd: input.periodEnd } : {}) },
    });
    // The time zone, default time and networks decide when and where a post goes, so earlier approvals no longer stand.
    if (timing) {
      await tx.post.updateMany({ where: { batchId: id, status: 'approved' }, data: { status: 'draft', approvedById: null, approvedAt: null } });
    }
    return row;
  });
  const reset = timing ? batch.posts.filter((p) => p.status === 'approved').length : 0;
  await audit(scope, deps, actor, 'batch.update', 'batch', id, { fields: changed, approvalsReset: reset });
  return updated;
}

// Only while nothing has gone to Buffer. A delivery that was marked absent never reached Buffer; every other one did, or may have.
export async function deleteBatch(scope: CompanyScope, deps: Deps, actor: AuditActor & { id: string; role?: Role }, id: string): Promise<void> {
  const batch = await dbFor(deps, scope).batch.findUnique({ where: { id }, include: { posts: { select: { id: true, media: true } } } });
  if (!batch) throw new HttpError(404, 'Batch not found');
  if (!isCompanyAdmin(actor.role) && batch.ownerId !== actor.id) throw new HttpError(403, 'Only an admin or the person who made the batch can delete it');
  const sent = await dbFor(deps, scope).delivery.count({ where: { post: { batchId: id }, status: { not: 'failed' } } });
  if (sent) throw new HttpError(409, 'Posts from this batch have been sent to Buffer, so the batch cannot be deleted. Delete them in Buffer first if they should go');
  const keys = batch.posts.flatMap((p) => (Array.isArray(p.media) ? (p.media as Array<{ key?: string }>).map((m) => m.key).filter((k): k is string => !!k) : []));
  await dbFor(deps, scope).batch.delete({ where: { id } });
  await Promise.all(keys.map((k) => storageOf(deps, scope).deleteObject(k).catch(() => undefined)));
  await audit(scope, deps, actor, 'batch.delete', 'batch', id, { name: batch.name, posts: batch.posts.length });
}
