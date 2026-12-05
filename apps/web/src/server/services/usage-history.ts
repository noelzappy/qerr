// The uses that count against a fact's, a picture's or a template's usage rule (maxUses, minGapDays, maxPerBatch), worked out from the
// posts every time they are asked for. Nothing records a use or a last-use date: un-approving or removing a post frees its uses at once.
//
// A post counts when it is approved, or when it has a delivery that reached Buffer or whose answer is unknown (delivery-state.ts
// reachedBuffer), whatever its status: a removed post still in Buffer still counts. A post counts once, whatever its networks, as a use
// of every fact it cites (sources), every vault picture it chooses itself (its picture, portrait and row of pictures: photosOfDesigns)
// and each composition of the active own look that draws it (one per carousel page, counted once). A brand graphic a composition
// places is part of the template and is not counted (owner's ruling, eligibility.ts). Only this company's posts are read.
import type { Deps } from '../deps.js';
import type { RuleTemplate, Use } from '../ai.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { brandDirFor } from './brand-settings.js';
import { REACHED_BUFFER } from './delivery-state.js';
import { photosOfDesigns, withoutVaultIds } from './design-images.js';
import { looksFor, parseRef } from './looks.js';
import { rulesFor } from './rules.js';
import { dbFor, type CompanyScope, type ScopedDb } from '../scope.js';

/** What the count reads posts and pictures through: the company's client, or the approval's transaction (posts.ts approveChecked). */
export type PostReader = Pick<ScopedDb, 'post' | 'vaultItem'>;

/** The look a post is drawn with and its template rules: the brand's active look (the one the brand pack is written with) and, when it
 * is an own look, its compositions as the checker reads them; a shipped look has no template rules. */
export interface LookInForce { lookRef: string | null; own: boolean; templates: Map<string, RuleTemplate> }

export async function lookInForce(scope: CompanyScope, deps: Pick<Deps, 'prisma'>): Promise<LookInForce> {
  const lookRef = (await looksFor(deps).activeLook(scope))?.ref ?? null;
  const own = parseRef(lookRef)?.source === 'own';
  return { lookRef, own, templates: own ? (await rulesFor(deps).world(scope, { lookRef })).templates : new Map() };
}

/** The template a composition the engine names (kind and variant in the materialised look) is, or null when the look has none. */
export function templateOf(templates: Map<string, RuleTemplate>, c: { kind: string; variant: number }): RuleTemplate | null {
  for (const t of templates.values()) if (t.kind === c.kind && t.variant === c.variant) return t;
  return null;
}

export interface UsageContext {
  db?: PostReader;
  // the company's brand folder and the look in force, when the caller has them already
  brandDir?: string;
  look?: LookInForce;
}

/** The counted uses of the facts, pictures and templates named, one per post that uses any of them (with only the named ids), leaving
 * out `excludePostId` (the post being checked). */
export async function usesFor(
  scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>,
  opts: { factIds: string[]; pictureIds: string[]; templateRefs: string[]; excludePostId?: string },
  ctx: UsageContext = {},
): Promise<Use[]> {
  const facts = new Set(opts.factIds), pictures = new Set(opts.pictureIds), templates = new Set(opts.templateRefs);
  if (!facts.size && !pictures.size && !templates.size) return [];
  const db = ctx.db ?? dbFor(deps, scope);
  const needDesign = pictures.size > 0 || templates.size > 0;
  const posts = await db.post.findMany({
    where: {
      ...(opts.excludePostId ? { id: { not: opts.excludePostId } } : {}),
      OR: [{ status: 'approved' }, { deliveries: { some: { status: { in: [...REACHED_BUFFER] } } } }],
      // without pictures or templates asked for, only the posts that cite one of the facts
      ...(needDesign ? {} : { sources: { hasSome: [...facts] } }),
    },
    select: { id: true, batchId: true, date: true, sources: true, design: true },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
  });

  const photos = pictures.size ? await photosOfDesigns(db, posts.map((p) => p.design)) : posts.map(() => []);
  let drawnBy: (design: unknown) => string[] = () => [];
  if (templates.size) {
    const engine = await pipelineEngine();
    const brandDir = ctx.brandDir ?? (await brandDirFor(deps, scope)).dir;
    const look = ctx.look ?? (await lookInForce(scope, deps));
    drawnBy = (design) => {
      if (!design) return [];
      const refs = engine.designRuleUses(withoutVaultIds(design), { root: engine.root, brandDir }).pages
        .map((p) => (p.composition ? templateOf(look.templates, p.composition)?.ref : undefined))
        .filter((r): r is string => !!r);
      return [...new Set(refs)];
    };
  }

  const out: Use[] = [];
  posts.forEach((p, i) => {
    const use: Use = {
      postId: p.id, batchId: p.batchId, date: p.date,
      factIds: [...new Set(p.sources)].filter((id) => facts.has(id)),
      pictureIds: [...new Set(photos[i]!.map((ph) => ph.item?.id ?? ph.vaultItemId).filter((id): id is string => !!id))].filter((id) => pictures.has(id)),
      templateRefs: drawnBy(p.design).filter((r) => templates.has(r)),
    };
    if (use.factIds.length || use.pictureIds.length || use.templateRefs.length) out.push(use);
  });
  return out;
}
