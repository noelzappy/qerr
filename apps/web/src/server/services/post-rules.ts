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
import { pipelineEngine } from '../engine/pipeline.js';
import { logger } from '../log.js';
import { itemsForPosts, type PostWithBatch } from './approval.js';
import { brandDirFor } from './brand-settings.js';
import { calendarFor } from './calendar.js';
import { nodePlace, photosOfDesign, withoutVaultIds } from './design-images.js';
import { splitNetworks } from './post-model.js';
import { MissingRuleError, PICTURE_KINDS, rulesFor } from './rules.js';
import { lookInForce, templateOf, usesFor, type LookInForce, type PostReader } from './usage-history.js';
import { dbFor, type CompanyScope } from '../scope.js';

const UUID = /^[0-9a-f-]{36}$/i;

export type RuleDeps = Pick<Deps, 'prisma' | 'storage' | 'now'>;

/** Plain sentences, one per broken rule, as approval and the send plan show them. */
export const ruleLine = (r: Refusal): string => `Usage rule: ${r.reason}`;
export const MISSING_RULE = 'Usage rule: an item or design of this post has no usage rule, so the post cannot be checked. This is a fault in the app: tell an admin';

// A post whose rules cannot be worked out (its networks or its design): the reasons, refused like a broken rule.
class NotCheckable extends Error {
  constructor(public problems: string[]) { super(problems.join('; ')); this.name = 'NotCheckable'; }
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
    const pageName = (page: number | null) => (page === null ? 'This post' : `Page ${page + 1} of this post`);
    for (const p of uses.pages) {
      if (!p.composition) { problems.push(`${pageName(p.page)} cannot be drawn by any design of the look, so its usage rules cannot be checked. Change its words, its picture or its design`); continue; }
      if (look.own) {
        const t = templateOf(look.templates, p.composition);
        if (t) templateRefs.push(t.ref);
        else problems.push(`${pageName(p.page)} is drawn by the design "${p.composition.name}", which has no usage rule, so it cannot be checked. This is a fault in the app: tell an admin`);
      }
      for (const u of p.pictures) if (u.field.startsWith('graphic:') && u.vaultId) pictures.push({ id: u.vaultId, placement: u.placement, fromTemplate: true });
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

// The rules, calendar entries and counted uses the checker reads for one planned post. `db`: read the uses through it (the approval's
// transaction, after the company's lock).
async function worldFor(scope: CompanyScope, deps: RuleDeps, p: Prepared, db?: PostReader, design = false): Promise<RuleWorld> {
  const { planned, look } = p;
  const counted = [...new Set(planned.pictures.filter((x) => !x.fromTemplate).map((x) => x.id))];
  const targets = await rulesFor(deps).world(scope, { factIds: planned.factIds, pictureIds: [...new Set(planned.pictures.map((x) => x.id))], lookRef: look.lookRef });
  const rules = [...targets.facts.values(), ...targets.pictures.values(), ...targets.templates.values()].map((t) => t.rule);
  const entryIds = [...new Set([...(planned.calendarEntryId ? [planned.calendarEntryId] : []), ...rules.flatMap((r) => r.calendarEntryIds)])];
  const calendar = entryIds.length ? await calendarFor(deps).days(scope, entryIds, [Number(planned.date.slice(0, 4))]) : new Map();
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

/** A check to run later, once (posts.ts runs it inside the approval's transaction, after the company's lock): every read that a
 * concurrent approval can change (the counted uses) goes through `db`. */
export async function prepareRuleCheck(scope: CompanyScope, deps: RuleDeps, post: PostWithBatch): Promise<(db?: PostReader) => Promise<RuleCheck>> {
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

