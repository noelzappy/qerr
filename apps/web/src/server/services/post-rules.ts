// The one place that turns a stored post into the usage-rule checker's input (packages/ai src/eligibility.ts, PlannedPost) and runs it.
// Approval (approval.ts, and posts.ts under the company's lock), the send plan (schedule.ts, through approval) and the render job (only the
// rules the design decides) all ask here, so they can never judge a post differently.
//
// What a post is judged on:
//   networks   the networks it will really go to (itemsForPosts: the engine's items, after skips)
//   facts      its sources (a photo or screen cited as a source is judged only where its design shows it)
//   pictures   every vault picture its design shows (its picture, portrait and row of pictures, on every carousel page) in each placement
//              the engine says it is drawn in, and the brand graphics the drawing composition places (part of the template: checked,
//              not counted). A file uploaded straight to a post, or a design picture from the repository, has no vault item and no rule.
//   templates  the composition of the active own look that draws each page (the engine's usedComposition: for a post's own design, the
//              look's design it falls back to, so a rule holds whichever draws it). A shipped look has no template rules.
//   texts      every network's caption and every text of the image
//   occasion   its calendarEntryId
// Fail closed: a page no composition of the look can draw, a picture the engine cannot place, a design the active own look draws with a
// composition that has no rule, and an item or composition without a rule row are refused, never passed.
import type { Deps } from '../deps.js';
import { loadEligibility, type PlannedPicture, type PlannedPost, type Refusal, type RuleWorld } from '../ai.js';
import { pipelineEngine, type DesignRuleUses } from '../engine/pipeline.js';
import { logger } from '../log.js';
import { itemsForPosts, type PostWithBatch } from './approval.js';
import { brandDirFor } from './brand-settings.js';
import { calendarFor } from './calendar.js';
import { nodePlace, photosOfDesign, withoutVaultIds } from './design-images.js';
import { splitNetworks } from './post-model.js';
import { MissingRuleError, PICTURE_KINDS, rulesFor } from './rules.js';
import { lookInForce, templateOf, usesFor, type LookInForce } from './usage-history.js';
import { dbFor, type CompanyScope, type ScopedDb } from '../scope.js';

const UUID = /^[0-9a-f-]{36}$/i;

export type RuleDeps = Pick<Deps, 'prisma' | 'storage' | 'now'>;

/** What the check after the lock reads through: the approval's transaction (posts.ts approveChecked), the company-scoped client of
 * that transaction, so every read of rules, calendar entries and uses runs on the connection that holds the lock. */
export type RuleReader = Pick<ScopedDb, 'post' | 'vaultItem' | 'brandLook' | 'calendarEntry'>;

/** Plain sentences, one per broken rule, as approval and the send plan show them. */
export const ruleLine = (r: Refusal): string => `Usage rule: ${r.reason}`;
export const MISSING_RULE = 'Usage rule: an item or design of this post has no usage rule, so the post cannot be checked. This is a fault in the app: tell an admin';

// A post whose rules cannot be worked out (its networks or its design): the reasons, refused like a broken rule.
class NotCheckable extends Error {
  constructor(public problems: string[]) { super(problems.join('; ')); this.name = 'NotCheckable'; }
}

const pageName = (page: number | null) => (page === null ? 'This post' : `Page ${page + 1} of this post`);

/** The templates (own-look compositions) that draw a design's pages, and the reasons it cannot be checked: a page no composition of the
 * look can draw, and, on an own look, a page drawn by a composition the look's rules do not have (`missing`: the brand folder and the
 * database disagree, a fault the caller logs). A shipped look has no templates. */
export function pageTemplates(look: Pick<LookInForce, 'own' | 'templates'>, pages: DesignRuleUses['pages']): { refs: string[]; problems: string[]; missing: Array<{ page: number | null; kind: string; variant: number; name: string }> } {
  const refs: string[] = [], problems: string[] = [], missing: Array<{ page: number | null; kind: string; variant: number; name: string }> = [];
  for (const p of pages) {
    if (!p.composition) { problems.push(`${pageName(p.page)} cannot be drawn by any design of the look, so its usage rules cannot be checked. Change its words, its picture or its design`); continue; }
    if (!look.own) continue;
    const t = templateOf(look.templates, p.composition);
    if (t) { refs.push(t.ref); continue; }
    missing.push({ page: p.page, kind: p.composition.kind, variant: p.composition.variant, name: p.composition.name });
    problems.push(`${pageName(p.page)} is drawn by the design "${p.composition.name}", which has no usage rule, so it cannot be checked. This is a fault in the app: tell an admin`);
  }
  return { refs, problems, missing };
}

interface Prepared { planned: PlannedPost; look: LookInForce; brandDir: string }

// `design`: the render's check, which must let a person see a draft whose words or date are still wrong. Its networks, when the engine
// cannot work them out yet, are every network the post could go to (the batch's and the post's own, less the skipped): never fewer.
async function prepare(scope: CompanyScope, deps: RuleDeps, post: PostWithBatch, design = false): Promise<Prepared> {
  const problems: string[] = [];
  let { errors, items } = await itemsForPosts(scope, deps, post.batch, [post]);
  let networks = [...new Set(items.map((i) => i.network))];
  if (errors.length && design) {
    const { skip, overrides } = splitNetworks(post.networks);
    networks = [...new Set([...post.batch.defaultNetworks, ...Object.keys(overrides)])].filter((n) => !skip.includes(n));
    errors = [];
    items = [];
  }
  if (errors.length) throw new NotCheckable(errors);
  const brandDir = (await brandDirFor(deps, scope)).dir;
  const look = await lookInForce(scope, deps);
  const pictures: PlannedPicture[] = [];
  const templateRefs: string[] = [];
  const texts: PlannedPost['texts'] = items.map((i) => ({ where: `the ${i.network} caption`, network: i.network, text: i.text }));

  if (post.design) {
    const engine = await pipelineEngine();
    const uses = engine.designRuleUses(withoutVaultIds(post.design), { root: engine.root, brandDir });
    const drawn = pageTemplates(look, uses.pages);
    problems.push(...drawn.problems);
    templateRefs.push(...drawn.refs);
    for (const m of drawn.missing) logger.error('rules.template_missing', { companyId: scope.companyId, postId: post.id, kind: m.kind, variant: m.variant, name: m.name });
    for (const p of uses.pages) {
      // a graphic the look's own composition places is part of its template (checked, not counted); one the post's own design places is
      // counted like a picture the post chose (the engine says which, `from`)
      for (const u of p.pictures) if (u.field.startsWith('graphic:') && u.vaultId) pictures.push({ id: u.vaultId, placement: u.placement, ...(u.from === 'look' ? { fromTemplate: true } : {}) });
    }
    for (const photo of await photosOfDesign(scope, deps, post.design)) {
      const id = photo.item?.id ?? photo.vaultItemId;
      const at = nodePlace(post.design, photo.node);
      if (!id) continue;
      const drawn = at ? (uses.pages.find((p) => p.page === at.page)?.pictures ?? []).filter((u) => u.field === at.field) : [];
      if (!drawn.length) pictures.push({ id, placement: null });
      for (const u of drawn) pictures.push({ id, placement: u.placement });
    }
    for (const text of uses.texts) texts.push({ where: 'the image text', network: null, text });
  }
  if (problems.length) throw new NotCheckable(problems);
  // A photo or screen cited as a source is evidence, not a fact, and the post does not show it unless its design does (then it is judged
  // as a picture above). Every other source is judged as a fact; one that is not in the vault is refused as missing.
  const sourceIds = [...new Set(post.sources)];
  const valid = sourceIds.filter((id) => UUID.test(id));
  const pictureSources = new Set(valid.length ? (await dbFor(deps, scope).vaultItem.findMany({ where: { id: { in: valid }, kind: { in: [...PICTURE_KINDS] } }, select: { id: true } })).map((i) => i.id) : []);
  const seen = new Set<string>();
  const planned: PlannedPost = {
    id: post.id, batchId: post.batchId, date: post.date, networks, calendarEntryId: post.calendarEntryId,
    factIds: sourceIds.filter((id) => !pictureSources.has(id)),
    pictures: pictures.filter((p) => { const k = `${p.id}|${p.placement}|${!!p.fromTemplate}`; return !seen.has(k) && !!seen.add(k); }),
    templateRefs: [...new Set(templateRefs)], texts,
  };
  return { planned, look, brandDir };
}

/** The checker's input for a stored post. Throws when it cannot be worked out (the post's networks or design are not valid, or a page
 * cannot be drawn); ruleProblems turns that into refusals. */
export async function plannedPostOf(scope: CompanyScope, deps: RuleDeps, post: PostWithBatch): Promise<PlannedPost> {
  return (await prepare(scope, deps, post)).planned;
}

// The rules, calendar entries and counted uses the checker reads for one planned post. `db`: read all of them through it (the
// approval's transaction, after the company's lock); else the company's client.
async function worldFor(scope: CompanyScope, deps: RuleDeps, p: Prepared, db?: RuleReader, design = false): Promise<RuleWorld> {
  const { planned, look } = p;
  const counted = [...new Set(planned.pictures.filter((x) => !x.fromTemplate).map((x) => x.id))];
  const targets = await rulesFor(deps).world(scope, { factIds: planned.factIds, pictureIds: [...new Set(planned.pictures.map((x) => x.id))], lookRef: look.lookRef }, db);
  const rules = [...targets.facts.values(), ...targets.pictures.values(), ...targets.templates.values()].map((t) => t.rule);
  const entryIds = [...new Set([...(planned.calendarEntryId ? [planned.calendarEntryId] : []), ...rules.flatMap((r) => r.calendarEntryIds)])];
  const calendar = entryIds.length ? await calendarFor(deps).days(scope, entryIds, [Number(planned.date.slice(0, 4))], db) : new Map();
  // a design-only check counts nothing
  const uses = design ? [] : await usesFor(scope, deps, { factIds: planned.factIds, pictureIds: counted, templateRefs: planned.templateRefs, excludePostId: planned.id ?? undefined }, { db, brandDir: p.brandDir, look });
  return { ...targets, calendar, uses };
}

export interface RuleCheck {
  refusals: Refusal[];
  // every refusal as a sentence, and the reasons a post could not be checked at all
  problems: string[];
}

function failed(scope: CompanyScope, post: PostWithBatch, e: unknown): RuleCheck {
  if (e instanceof NotCheckable) return { refusals: [], problems: e.problems };
  if (e instanceof MissingRuleError) {
    // a target without a rule row is a bug: refused, and logged as a server error
    logger.error('rules.missing', { companyId: scope.companyId, postId: post.id, target: e.target, targetId: e.targetId });
    return { refusals: [], problems: [MISSING_RULE] };
  }
  throw e;
}

/** The check of one post, its input worked out once: call it with no argument for the report, and with the approval's transaction
 * after the company's lock (posts.ts), where every read (rules, calendar entries, counted uses) goes through `db`. */
export type PreparedRuleCheck = (db?: RuleReader) => Promise<RuleCheck>;
export async function prepareRuleCheck(scope: CompanyScope, deps: RuleDeps, post: PostWithBatch): Promise<PreparedRuleCheck> {
  let p: Prepared;
  try { p = await prepare(scope, deps, post); } catch (e) { const r = failed(scope, post, e); return async () => r; }
  const { checkPostRules } = await loadEligibility();
  return async (db) => {
    try {
      const refusals = checkPostRules(p.planned, await worldFor(scope, deps, p, db));
      return { refusals, problems: refusals.map(ruleLine) };
    } catch (e) { return failed(scope, post, e); }
  };
}

/** Every usage rule the post breaks. With `only: 'design'` (the render), only what its design decides: where each picture is drawn, a
 * picture's topics, and the drawing template's when and networks. */
export async function ruleCheck(scope: CompanyScope, deps: RuleDeps, post: PostWithBatch, opts: { only?: 'design' } = {}): Promise<RuleCheck> {
  try {
    const design = opts.only === 'design';
    const p = await prepare(scope, deps, post, design);
    const { checkPostRules } = await loadEligibility();
    const refusals = checkPostRules(p.planned, await worldFor(scope, deps, p, undefined, design), opts);
    return { refusals, problems: refusals.map(ruleLine) };
  } catch (e) { return failed(scope, post, e); }
}

export async function ruleProblems(scope: CompanyScope, deps: RuleDeps, post: PostWithBatch, opts: { only?: 'design' } = {}): Promise<string[]> {
  return (await ruleCheck(scope, deps, post, opts)).problems;
}

