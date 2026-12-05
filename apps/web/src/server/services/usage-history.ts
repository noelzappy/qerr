// The uses that count against a fact's, a picture's or a template's usage rule (maxUses, minGapDays, maxPerBatch), worked out from the
// posts every time they are asked for. Nothing records a use or a last-use date: un-approving or removing a post frees its uses at once.
//
// A post counts when it is approved, or when it has a delivery that reached Buffer or whose answer is unknown (delivery-state.ts
// reachedBuffer), whatever its status: a removed post still in Buffer still counts. A post counts once, whatever its networks, as a use
// of every fact it cites (sources), every vault picture it chooses itself (its picture, portrait and row of pictures: photosOfDesigns)
// and each composition of the active own look that draws it (one per carousel page, counted once). A brand graphic a look's own
// composition places is part of the template and is not counted (owner's ruling, eligibility.ts); one a post's own design places
// (design.composition, the engine's `from: 'own'`) is counted like a picture the post chose. Only this company's posts are read.
import { Prisma } from '@prisma/client';
import type { Deps } from '../deps.js';
import type { RuleTemplate, Use } from '../ai.js';
import { pipelineEngine } from '../engine/pipeline.js';
import { brandDirFor } from './brand-settings.js';
import { REACHED_BUFFER } from './delivery-state.js';
import { askedPicturesOfDesigns, withoutVaultIds } from './design-images.js';
import { looksFor, parseRef } from './looks.js';
import { rulesFor } from './rules.js';
import { dbFor, type CompanyScope, type ScopedDb } from '../scope.js';

/** What the count reads posts and pictures through: the company's client, or the approval's transaction (posts.ts approveChecked). */
export type UsageReader = Pick<ScopedDb, 'post' | 'vaultItem'>;
// its earlier name
export type PostReader = UsageReader;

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
  // read through this (the approval's transaction, after the company's lock); else the company's client
  db?: UsageReader;
  // the company's brand folder and the look in force, when the caller has them already
  brandDir?: string;
  look?: LookInForce;
}

/** The counted uses of the facts, pictures and templates named, one per post that uses any of them (with only the named ids), leaving
 * out `excludePostId` (the post being checked).
 *
 * What is read, and why nothing can be missed: a rule's count and gap run over the company's whole history, so no post is left out by
 * date. Only posts that count are read (approved, or a delivery in Buffer or unknown), and of them only those that can use what is
 * asked: posts citing one of the facts (sources), and, when pictures or templates are asked about, posts that have a design. Only the
 * fields the count needs are read. Pictures are matched with askedPicturesOfDesigns (ids and file names only), and the templates that
 * draw each design and the brand graphics its own design places with one reading of the brand's look for the whole list
 * (designRuleUsesMany). */
export async function usesFor(
  scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>,
  opts: { factIds: string[]; pictureIds: string[]; templateRefs: string[]; excludePostId?: string },
  ctx: UsageContext = {},
): Promise<Use[]> {
  const facts = new Set(opts.factIds), pictures = new Set(opts.pictureIds), templates = new Set(opts.templateRefs);
  if (!facts.size && !pictures.size && !templates.size) return [];
  const db = ctx.db ?? dbFor(deps, scope);
  const needDesign = pictures.size > 0 || templates.size > 0;
  const posts: Array<{ id: string; batchId: string; date: string; sources: string[]; design?: unknown }> = await db.post.findMany({
    where: {
      ...(opts.excludePostId ? { id: { not: opts.excludePostId } } : {}),
      AND: [
        { OR: [{ status: 'approved' }, { deliveries: { some: { status: { in: [...REACHED_BUFFER] } } } }] },
        { OR: [...(facts.size ? [{ sources: { hasSome: [...facts] } }] : []), ...(needDesign ? [{ design: { not: Prisma.DbNull } }] : [])] },
      ],
    },
    select: { id: true, batchId: true, date: true, sources: true, design: needDesign },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
  });

  const shown = pictures.size ? await askedPicturesOfDesigns(db, posts.map((p) => p.design), [...pictures]) : posts.map(() => []);
  let drawnBy: string[][] = posts.map(() => []);
  let placedOwn: string[][] = posts.map(() => []);
  if (templates.size || pictures.size) {
    // one reading of the brand's look for the whole list: the templates that draw each design, and the brand graphics its own design
    // places (a graphic the look's own composition places is not counted)
    const engine = await pipelineEngine();
    const brandDir = ctx.brandDir ?? (await brandDirFor(deps, scope)).dir;
    const look = templates.size ? ctx.look ?? (await lookInForce(scope, deps)) : null;
    const designed = posts.map((p) => (p.design ? withoutVaultIds(p.design) : null));
    const read = engine.designRuleUsesMany(designed.filter((d) => d !== null), { root: engine.root, brandDir });
    const readOf: Array<(typeof read)[number] | null> = [];
    let k = 0;
    for (const d of designed) readOf.push(d === null ? null : read[k++]!);
    if (look) {
      drawnBy = readOf.map((r) => {
        const refs = (r?.pages ?? [])
          .map((p) => (p.composition ? templateOf(look.templates, p.composition)?.ref : undefined))
          .filter((ref): ref is string => !!ref && templates.has(ref));
        return [...new Set(refs)];
      });
    }
    if (pictures.size) {
      placedOwn = readOf.map((r) => [...new Set((r?.pages ?? []).flatMap((p) => p.pictures)
        .filter((u) => u.field.startsWith('graphic:') && u.from === 'own' && !!u.vaultId && pictures.has(u.vaultId))
        .map((u) => u.vaultId!))]);
    }
  }

  const out: Use[] = [];
  posts.forEach((p, i) => {
    const use: Use = {
      postId: p.id, batchId: p.batchId, date: p.date,
      factIds: [...new Set(p.sources)].filter((id) => facts.has(id)),
      pictureIds: [...new Set([...shown[i]!, ...placedOwn[i]!])],
      templateRefs: drawnBy[i]!,
    };
    if (use.factIds.length || use.pictureIds.length || use.templateRefs.length) out.push(use);
  });
  return out;
}
