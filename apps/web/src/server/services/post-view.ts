// What the API returns for batches and posts. Media gets short-lived signed URLs; nothing secret is in a post. The storage
// passed in is the company's (storageOf), so a media key of another company signs nothing.
import type { Batch, Post, User } from '@prisma/client';
import type { Storage } from '../storage/types.js';
import { describeError, logger } from '../log.js';
import { asMedia, splitNetworks, type MediaEntry } from './post-model.js';
import { aiPageView } from './ai-page-model.js';
import { DESIGN_WARNING_PREFIX, OWN_DESIGN_NOT_USED, PAGE_NOT_USED } from './render.js';

// The AI image's state and reasons, never the page itself. `refused`: the page is chosen, but it failed a check when the post was last drawn.
function pageView(post: Post) {
  const v = aiPageView(post), start = `${DESIGN_WARNING_PREFIX}${PAGE_NOT_USED}`;
  if (v?.state !== 'on') return v;
  const why = post.warnings.find((w) => w.startsWith(start));
  return why ? { ...v, state: 'refused' as const, reasons: [why.slice(start.length)] } : v;
}

const MEDIA_URL_TTL_SECONDS = 300;

async function signed(storage: Storage, m: MediaEntry) {
  let url: string | null = null;
  try {
    url = await storage.presignGet(m.key, MEDIA_URL_TTL_SECONDS);
  } catch (err) {
    // The page still loads with a placeholder, but a signing fault must show in the logs, not only as a grey box.
    logger.warn('media.sign_failed', { rel: m.rel, error: describeError(err) });
    url = null;
  }
  // The bucket key stays on the server: a page needs the URL, not where the object sits.
  const { key: _key, ...rest } = m;
  return { ...rest, url };
}

const isOwn = (d: unknown): boolean => !!d && typeof d === 'object' && !Array.isArray(d) && !!(d as Record<string, unknown>).composition && typeof (d as Record<string, unknown>).composition === 'object';
// The post's other design: whether it is its own (the AI's) or the look's, its images (signed), and when it was kept.
async function otherDesignView(storage: Storage, post: Post) {
  const d = post.designAlt as { design?: unknown; media?: unknown; savedAt?: unknown } | null;
  if (!d || typeof d !== 'object' || !d.design || typeof d.design !== 'object') return null;
  return { aiDesigned: isOwn(d.design), media: await Promise.all(asMedia(d.media).map((m) => signed(storage, m))), savedAt: typeof d.savedAt === 'string' ? d.savedAt : null };
}

export async function postView(storage: Storage, post: Post) {
  const media = await Promise.all(asMedia(post.media).map((m) => signed(storage, m)));
  const { skip, overrides } = splitNetworks(post.networks);
  return {
    id: post.id,
    batchId: post.batchId,
    postKey: post.postKey,
    position: post.position,
    title: post.title,
    date: post.date,
    time: post.time,
    caption: post.caption,
    networks: { ...overrides, ...(skip.length ? { skip } : {}) },
    design: post.design ?? null,
    media,
    // the post's other design (the look's, or the AI's), with its images, so the post page can show both and switch
    otherDesign: await otherDesignView(storage, post),
    aiDesigned: isOwn(post.design),
    ownDesignUsed: isOwn(post.design) ? !post.warnings.some((w) => w.startsWith(`${DESIGN_WARNING_PREFIX}${OWN_DESIGN_NOT_USED}`)) : null,
    aiPage: pageView(post),
    renderStatus: post.renderStatus,
    renderError: post.renderError,
    sources: post.sources,
    warnings: post.warnings,
    series: post.seriesId ? { id: post.seriesId, number: post.seriesNumber ?? 1 } : null,
    status: post.status,
    approvedById: post.approvedById,
    approvedAt: post.approvedAt,
    removedAt: post.removedAt,
    updatedAt: post.updatedAt,
  };
}

// For lists: no signed URLs except the first picture, which is the thumbnail.
export async function postSummary(storage: Storage, post: Post) {
  const first = asMedia(post.media).find((m) => m.kind === 'image');
  const thumbnail = first ? await signed(storage, first) : null;
  return {
    id: post.id,
    postKey: post.postKey,
    position: post.position,
    title: post.title,
    date: post.date,
    time: post.time,
    caption: post.caption,
    status: post.status,
    renderStatus: post.renderStatus,
    warningCount: post.warnings.length,
    hasDesign: !!post.design,
    aiDesigned: isOwn(post.design),
    ownDesignUsed: isOwn(post.design) ? !post.warnings.some((w) => w.startsWith(`${DESIGN_WARNING_PREFIX}${OWN_DESIGN_NOT_USED}`)) : null,
    hasOtherDesign: post.designAlt !== null,
    aiPage: pageView(post),
    mediaCount: asMedia(post.media).length,
    thumbnailUrl: thumbnail?.url ?? null,
    updatedAt: post.updatedAt,
  };
}

type Owner = Pick<User, 'id' | 'name' | 'email'>;

export const batchView = (batch: Batch, owner: Owner | null | undefined, counts: Record<string, number>) => ({
  id: batch.id,
  name: batch.name,
  title: batch.title,
  timezone: batch.timezone,
  defaultTime: batch.defaultTime,
  defaultNetworks: batch.defaultNetworks,
  periodStart: batch.periodStart,
  periodEnd: batch.periodEnd,
  status: batch.status,
  // true when the AI drafted the batch; the notes come with the single-batch answer
  aiDrafted: batch.aiDraft !== null,
  ownerId: batch.ownerId,
  owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
  counts,
  createdAt: batch.createdAt,
  updatedAt: batch.updatedAt,
});

export function countPosts(posts: Array<Pick<Post, 'status' | 'renderStatus'>>): Record<string, number> {
  const counts: Record<string, number> = { total: posts.length, draft: 0, approved: 0, removed: 0, renderFailed: 0 };
  for (const p of posts) {
    counts[p.status] = (counts[p.status] ?? 0) + 1;
    if (p.renderStatus === 'failed') counts.renderFailed++;
  }
  return counts;
}
