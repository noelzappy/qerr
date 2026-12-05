// What stops a post being approved (blockers) and what only deserves a look (warnings). One function decides both, so the
// review page, the approve endpoint, "approve all without warnings" and the send plan ("Approval no longer holds") can never
// disagree. The usage rules are among the blockers (post-rules.ts); approving takes the company's lock and checks them again
// (posts.ts approveChecked), so two approvals cannot both take a rule's last use.
import os from 'node:os';
import path from 'node:path';
import type { Batch, Post } from '@prisma/client';
import type { Deps } from '../deps.js';
import { pipelineEngine, type EngineItem } from '../engine/pipeline.js';
import { isHardWarning } from './approval-rules.js';
import { brandDirFor } from './brand-settings.js';
import { brandInfoFor } from '../brand.js';
import { currencyWarnings } from './currency-check.js';
import { designProblems, photosOfDesign } from './design-images.js';
import { POST_KEY_RE, rawBatchForEngine } from './post-model.js';
import { ruleCheck, type PreparedRuleCheck } from './post-rules.js';
import { rightsProblems, sourceProblems } from './vault-rules.js';
import { dbFor, type CompanyScope } from '../scope.js';
import { getSetting } from './ai-config.js';

export type PostWithBatch = Post & { batch: Batch };

export interface ApprovalReport {
  blockers: string[];
  // The draft's own warnings plus the ones computed now (soft: they never block).
  warnings: string[];
}

// The routing and caption limits the engine needs to judge a post, without any key.
async function routingForPlanning(scope: CompanyScope, deps: Pick<Deps, 'prisma'>) {
  const [accounts, routes] = await Promise.all([
    dbFor(deps, scope).bufferAccount.findMany({ select: { name: true, captionLimits: true } }),
    dbFor(deps, scope).channelRoute.findMany({ include: { account: { select: { name: true } } } }),
  ]);
  const routing: Record<string, { account: string; channelId: string | null }> = {};
  for (const r of routes) routing[r.network] = { account: r.account.name, channelId: r.channelId || null };
  return {
    routing,
    accounts: accounts.map((a) => ({ name: a.name, captionLimits: (a.captionLimits && typeof a.captionLimits === 'object' ? a.captionLimits : {}) as Record<string, number> })),
  };
}

// A folder that does not exist: the engine only needs a path to build items; nothing is read from it here.
const NO_MEDIA_ROOT = path.join(os.tmpdir(), 'qerr-no-media');

async function staleFigureDays(scope: CompanyScope, deps: Pick<Deps, 'prisma'>): Promise<number | undefined> {
  const v = await getSetting<unknown>(scope, deps, 'staleFigureDays', undefined);
  return typeof v === 'number' ? v : undefined;
}

export async function itemsForPosts(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>, batch: Batch, posts: Post[]): Promise<{ errors: string[]; items: EngineItem[] }> {
  const engine = await pipelineEngine();
  const raw = rawBatchForEngine(batch, posts, { mediaRoot: NO_MEDIA_ROOT, withDesign: false, withMedia: true, networks: engine.networks });
  const { errors, batch: valid } = engine.validateBatch(raw, { fallbackName: batch.name, root: engine.root, brandDir: (await brandDirFor(deps, scope)).dir });
  if (errors.length || !valid) return { errors, items: [] };
  const { routing, accounts } = await routingForPlanning(scope, deps);
  const items = engine.resolveItems(valid, { routing, accounts });
  return { errors: [], items };
}

// `rulesCheck`: the post's rule check already worked out (posts.ts approveChecked, which runs it again under the lock), so it is prepared once.
export async function approvalReport(scope: CompanyScope, deps: Deps, post: PostWithBatch, rulesCheck?: PreparedRuleCheck): Promise<ApprovalReport> {
  const engine = await pipelineEngine();
  const blockers: string[] = [];
  const warnings: string[] = [...post.warnings];

  if (post.status === 'removed') blockers.push('This post has been removed. Restore it first');
  if (!POST_KEY_RE.test(post.postKey)) blockers.push('This post has an id that cannot be used for files');

  // The words, networks, dates and design, checked by the engine exactly as a batch file would be.
  const { errors, items } = await itemsForPosts(scope, deps, post.batch, [post]);
  blockers.push(...errors);
  const brand = await brandDirFor(deps, scope);
  if (post.design) blockers.push(...(await designProblems(post.design, deps, scope, brand.dir)));

  if (post.design && post.renderStatus !== 'ok') {
    const why = post.renderStatus === 'failed' && post.renderError ? `: ${post.renderError}` : '';
    blockers.push(post.renderStatus === 'failed' ? `The images could not be made${why}` : 'The images are not ready yet. Wait for the render to finish, or render again');
  }
  for (const item of items) {
    for (const w of item.warnings) {
      const line = `${item.network}: ${w}`;
      // A design whose render is not ok already has its own blocker above; its "needs media" would repeat it.
      if (isHardWarning(w)) {
        if (!(post.design && post.renderStatus !== 'ok' && /^Instagram needs media/.test(w))) blockers.push(line);
      } else warnings.push(line);
    }
  }

  warnings.push(...(await currencyWarnings(post, brandInfoFor(brand).money)));

  // The usage rules (post-rules.ts): every rule the post breaks, on its planned day, networks and occasion, with the uses that count.
  const rules = rulesCheck ? await rulesCheck() : await ruleCheck(scope, deps, post);
  // A fact the rules refuse for its window is not also called stale ("only valid until ..."): the rule's reason names the window.
  const windowRefused = new Set(rules.refusals.filter((r) => r.target === 'fact' && r.rule === 'when').map((r) => r.id));
  const staleDays = await staleFigureDays(scope, deps);
  const now = deps.now();
  const sources = post.sources.length ? await dbFor(deps, scope).vaultItem.findMany({ where: { id: { in: post.sources } }, include: { rule: true } }) : [];
  for (const id of post.sources) {
    const item = sources.find((s) => s.id === id);
    if (!item) {
      blockers.push(`A source (${id}) is no longer in the vault`);
      continue;
    }
    blockers.push(...sourceProblems(item, windowRefused.has(id) ? null : item.rule, { now, staleFigureDays: staleDays }), ...rightsProblems(item));
  }
  blockers.push(...rules.problems);
  for (const photo of post.design ? await photosOfDesign(scope, deps, post.design) : []) {
    // a missing or foreign id is already reported once by designProblems above
    if (photo.item) blockers.push(...rightsProblems(photo.item), ...(photo.item.deletedAt ? [`"${photo.item.title}" was deleted from the vault`] : []));
  }

  if (!errors.length && Date.parse(engine.zonedToUtcIso(post.date, post.time, post.batch.timezone)) <= now.getTime()) {
    blockers.push(`The scheduled time (${post.date} ${post.time}) has already passed. Change the date`);
  }

  return { blockers: [...new Set(blockers)], warnings: [...new Set(warnings)] };
}

export const approvalProblems = async (scope: CompanyScope, deps: Deps, post: PostWithBatch): Promise<string[]> => (await approvalReport(scope, deps, post)).blockers;
