// Usage rules (the usage_rules table): when a vault fact, a vault picture or an own-look composition (a template) may be used, how
// often and on which networks. The contract (shape, defaults, every refusal) is the AI library's src/rules.ts, reached through
// ai.ts loadRules; this file stores and reads rules for the app.
//
// Every vault item and every own composition is created with its rule row in the same write (newVaultItemRules,
// newCompositionRule: a nested create, NESTED_CREATES in scope.ts). Nothing passes for a target without one: world() throws, and
// Task 8's checks refuse.
//
// Changing a rule is an owner or admin action (spec: "an owner or admin edits the rule"), validated by validateUsageRule and
// audited `rule.update` with the changed fields, before and after. The same goes for the fields that work as rules on a vault item
// (mustInclude, mustAvoid, placements, topics: itemRuleFields); a fact's guidance (presentation, preferredKinds, priority) follows
// the vault's edit roles. A rule edit does not touch approved posts: the checks before every send refuse a post that no longer
// passes.
import type { BrandLookComposition, UsageRule as UsageRuleRow, VaultItem } from '@prisma/client';
import { auditRow, type AuditActor } from '../audit.js';
import { loadRules, type Placement, type RuleProblem, type RuleTarget, type UsageRuleInput } from '../ai.js';
import type { Deps, Role } from '../deps.js';
import { badRequest, HttpError, notFound } from '../http.js';
import { dbFor, isCompanyAdmin, type CompanyScope } from '../scope.js';
import { lookEngine, parseRef } from './looks.js';

export const PICTURE_KINDS: readonly string[] = Object.freeze(['photo', 'screen']);
/** The rule target a vault item is: a photo or screen is a picture, every other kind a fact. */
export const vaultTarget = (kind: string): RuleTarget => (PICTURE_KINDS.includes(kind) ? 'picture' : 'fact');

const RULE_COLUMNS = ['when', 'windowFrom', 'windowUntil', 'calendarEntryIds', 'occasionKinds', 'maxUses', 'minGapDays', 'maxPerBatch', 'networks'] as const;
type RuleColumns = Pick<UsageRuleRow, (typeof RULE_COLUMNS)[number]>;

/** The rule as the contract writes it, from a stored row. */
export function ruleOf(row: RuleColumns): UsageRuleInput {
  return {
    when: row.when as UsageRuleInput['when'], windowFrom: row.windowFrom, windowUntil: row.windowUntil,
    calendarEntryIds: [...row.calendarEntryIds], occasionKinds: [...row.occasionKinds],
    maxUses: row.maxUses, minGapDays: row.minGapDays, maxPerBatch: row.maxPerBatch, networks: [...row.networks],
  };
}
/** What a page sees of a rule: the rule and when it last changed; null when the target has none (it is then refused everywhere). */
export const publicRule = (row: (RuleColumns & { updatedAt: Date }) | null | undefined) => (row ? { ...ruleOf(row), updatedAt: row.updatedAt } : null);

// ---- creating targets with their rule ---------------------------------------------------------------------------------------

/** The placements and the nested rule a new vault item is written with: the defaults for its kind and role (a fact: no placements,
 * a 30-day gap; a photo: main and background; a cut-out or graphic: element; a screen: main). */
export async function newVaultItemRules(kind: string, role: string): Promise<{ placements: Placement[]; rule: { create: UsageRuleInput } }> {
  const rules = await loadRules();
  const target = vaultTarget(kind);
  return { placements: target === 'picture' ? rules.defaultPlacements(role, kind) : [], rule: { create: rules.defaultRule(target) } };
}

/** The nested rule a new own composition is written with: a copy of `from` (a composition copied with its look), else the template
 * default (always, no gap, no limit). */
export async function newCompositionRule(from?: RuleColumns | null): Promise<{ create: UsageRuleInput }> {
  return { create: from ? ruleOf(from) : (await loadRules()).defaultRule('template') };
}

// ---- the fields of a vault item that are rules -----------------------------------------------------------------------------

export const FACT_FIELDS = ['presentation', 'preferredKinds', 'mustInclude', 'mustAvoid', 'priority'] as const;
export const PICTURE_FIELDS = ['placements', 'topics'] as const;
// Fields that refuse a post (spec: "Facts add ... mustInclude ... mustAvoid"; pictures' placements and topics): owner or admin only.
const RULE_FIELDS: readonly string[] = ['mustInclude', 'mustAvoid', 'placements', 'topics'];
type ItemFields = Pick<VaultItem, 'kind' | 'role' | (typeof FACT_FIELDS)[number] | (typeof PICTURE_FIELDS)[number]>;
export type ItemFieldInput = Partial<Record<(typeof FACT_FIELDS)[number] | (typeof PICTURE_FIELDS)[number], unknown>>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The wording fields of a fact and the placement fields of a picture, as a create or an update writes them. `existing` is the item
 * as stored (for a new item: its kind and role with empty fields), `sent` the fields the request carries, `next` the kind and role
 * the item will have. A picture whose kind or role changes takes the placements of its new role unless the request sets them.
 * Refuses (400) what the validators refuse, (422) a fact's fields on a picture or a picture's on a fact, and (403) a change to a
 * rule field by anyone but an owner or admin; an editor may only move a picture from one role's default placements to another's.
 * -> the columns to write, the names of those that change, and their values before and after (for the audit row). */
export async function itemRuleFields(existing: ItemFields, sent: ItemFieldInput, next: { kind: string; role: string }, actorRole: Role): Promise<{ data: Record<string, unknown>; changed: string[]; before: Record<string, unknown>; after: Record<string, unknown> }> {
  const rules = await loadRules();
  const isPicture = vaultTarget(next.kind) === 'picture';
  const factSent = FACT_FIELDS.filter((k) => sent[k] !== undefined);
  const pictureSent = PICTURE_FIELDS.filter((k) => sent[k] !== undefined);
  if (factSent.length && isPicture) throw new HttpError(422, 'Only a fact (not a photo or a screen) has wording fields', { fields: factSent });
  if (pictureSent.length && !isPicture) throw new HttpError(422, 'Only a photo or a screen has placements and topics', { fields: pictureSent });

  const out: Record<string, unknown> = {};
  if (factSent.length) {
    const current = Object.fromEntries(FACT_FIELDS.map((k) => [k, existing[k]]));
    const v = rules.validateFactFields({ ...current, ...Object.fromEntries(factSent.map((k) => [k, sent[k]])) });
    if (!v.fields) throw badRequest('The request is not valid', v.problems);
    Object.assign(out, v.fields);
  }
  const moved = next.kind !== existing.kind || next.role !== existing.role;
  const isDefault = (list: string[], role: string, kind: string) => (vaultTarget(kind) === 'picture' ? same(list, rules.defaultPlacements(role, kind)) : list.length === 0);
  if (pictureSent.length) {
    const base = moved || existing.placements.length === 0 ? rules.defaultPlacements(next.role, next.kind) : existing.placements;
    const v = rules.validatePictureFields({ placements: base, topics: existing.topics, ...Object.fromEntries(pictureSent.map((k) => [k, sent[k]])) }, next.role, next.kind);
    if (!v.fields) throw badRequest('The request is not valid', v.problems);
    Object.assign(out, v.fields);
  } else if (moved) {
    out.placements = isPicture ? rules.defaultPlacements(next.role, next.kind) : [];
  }

  const changed = Object.keys(out).filter((k) => !same(out[k], existing[k as keyof ItemFields]));
  const ruleChanges = changed.filter((k) => RULE_FIELDS.includes(k));
  // a kind or role change by an editor that only swaps one default for another is not a rule change
  const defaultSwap = (k: string) => k === 'placements' && !pictureSent.length && isDefault(existing.placements, existing.role, existing.kind) && isDefault(out.placements as string[], next.role, next.kind);
  const needAdmin = ruleChanges.filter((k) => !defaultSwap(k));
  if (needAdmin.length && !isCompanyAdmin(actorRole)) {
    throw new HttpError(403, `Only an owner or admin can change ${needAdmin.join(', ')}: they decide which posts may use this item`, { fields: needAdmin });
  }
  const data = Object.fromEntries(changed.map((k) => [k, out[k]]));
  return { data, changed, before: Object.fromEntries(changed.map((k) => [k, existing[k as keyof ItemFields]])), after: data };
}

// ---- the service ------------------------------------------------------------------------------------------------------------

type Actor = AuditActor & { id: string; role: Role };

/** A target (a vault item or a composition) that has no rule row: never treated as "no limits". The checks refuse its post. */
export class MissingRuleError extends Error {
  constructor(public target: 'vault_item' | 'composition', public targetId: string) {
    super(`The ${target === 'vault_item' ? 'vault item' : 'composition'} ${targetId} has no usage rule`);
    this.name = 'MissingRuleError';
  }
}

// What the checker (packages/ai src/eligibility.ts) reads of each target. Titles and names are there so its reasons can name them.
export interface RuleFact { id: string; title: string; tags: string[]; rule: UsageRuleInput; mustInclude: string[]; mustAvoid: string[] }
export interface RulePicture { id: string; title: string; tags: string[]; placements: Placement[]; topics: string[]; rule: UsageRuleInput }
// ref: the composition's id; variant: its index among the enabled compositions of its kind, in the order the engine draws them.
export interface RuleTemplate { ref: string; kind: string; name: string; variant: number; rule: UsageRuleInput }
export interface RuleTargets { facts: Map<string, RuleFact>; pictures: Map<string, RulePicture>; templates: Map<string, RuleTemplate> }

export function rulesFor(deps: Pick<Deps, 'prisma'>) {
  // Validates `input` over the stored rule (keys left out keep their stored value), checks that every calendar entry it names is the
  // company's own, and writes it with its audit row, in one transaction.
  async function writeRule(scope: CompanyScope, actor: Actor, key: { vaultItemId: string } | { compositionId: string }, target: RuleTarget, input: unknown, detail: Record<string, unknown>): Promise<UsageRuleRow> {
    if (!isCompanyAdmin(actor.role)) throw new HttpError(403, 'Only an owner or admin can change a usage rule');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('The request is not valid', [{ path: '', message: 'A usage rule must be an object' }]);
    const rules = await loadRules();
    return dbFor(deps, scope).$transaction(async (tx) => {
      const before = await tx.usageRule.findUnique({ where: key as { vaultItemId: string } });
      const v = rules.validateUsageRule({ ...(before ? ruleOf(before) : rules.defaultRule(target)), ...(input as object) }, target);
      if (!v.rule) throw badRequest('The usage rule is not valid', v.problems satisfies RuleProblem[]);
      const ids = v.rule.calendarEntryIds;
      if (ids.length) {
        // The company's own entries only: another company's id is as missing as an id that never existed. FOR SHARE holds them until
        // this rule is written, so a removal of one of them (services/calendar.ts, which locks the entry before it reads the rules
        // that name it) waits for this save and then finds this rule; a removal that got there first leaves the entry missing here.
        const found = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM calendar_entries WHERE "companyId" = ${scope.companyId} AND id = ANY(${ids}::text[]) FOR SHARE`;
        if (found.length !== ids.length) throw new HttpError(404, 'A calendar entry in this rule is not one of your calendar entries', [{ path: 'calendarEntryIds', message: 'Not one of your calendar entries' }]);
      }
      const row = before
        ? await tx.usageRule.update({ where: { id: before.id }, data: { ...v.rule, updatedById: actor.id } })
        : await tx.usageRule.create({ data: { companyId: scope.companyId, ...key, ...v.rule, updatedById: actor.id } });
      const changed = before ? RULE_COLUMNS.filter((k) => !same(before[k], row[k])) : [...RULE_COLUMNS];
      if (changed.length) {
        await tx.auditLog.create({ data: auditRow(scope, actor, 'rule.update', 'usage_rule', row.id, { ...detail, changed, before: before ? ruleOf(before) : null, after: ruleOf(row) }) });
      }
      return row;
    });
  }

  /** The rule of a vault item (not deleted) of this company; 404 for any other id. Owner or admin. */
  async function setVaultRule(scope: CompanyScope, actor: Actor, vaultItemId: string, input: unknown) {
    if (!isCompanyAdmin(actor.role)) throw new HttpError(403, 'Only an owner or admin can change a usage rule');
    const item = await dbFor(deps, scope).vaultItem.findUnique({ where: { id: vaultItemId } });
    if (!item || item.deletedAt) throw notFound('Vault item not found');
    return writeRule(scope, actor, { vaultItemId: item.id }, vaultTarget(item.kind), input, { vaultItem: item.id, title: item.title });
  }

  /** The rule of one composition of one of this company's own looks; 404 when the look or the composition is not this company's. */
  async function setCompositionRule(scope: CompanyScope, actor: Actor, slug: string, compositionId: string, input: unknown) {
    if (!isCompanyAdmin(actor.role)) throw new HttpError(403, 'Only an owner or admin can change a usage rule');
    const look = await dbFor(deps, scope).brandLook.findFirst({ where: { slug }, include: { compositions: { where: { id: compositionId } } } });
    if (!look) throw notFound('Look not found');
    const comp = look.compositions[0];
    if (!comp) throw notFound('Composition not found');
    return writeRule(scope, actor, { compositionId: comp.id }, 'template', input, { look: look.slug, composition: comp.id, name: comp.name });
  }

  /** The rules of the facts and pictures named, and of the compositions of the look `lookRef` (an own look; a shipped look has no
   * template rules), as the checker reads them. An id that is not this company's, or whose item was deleted, or that names a
   * picture as a fact (or the other way), is left out: the checker refuses what it cannot find. Throws MissingRuleError for a
   * target that exists without a rule row. */
  async function world(scope: CompanyScope, opts: { factIds?: string[]; pictureIds?: string[]; lookRef: string | null }): Promise<RuleTargets> {
    const db = dbFor(deps, scope);
    const factIds = new Set(opts.factIds ?? []), pictureIds = new Set(opts.pictureIds ?? []);
    const ids = [...new Set([...factIds, ...pictureIds])];
    const items = ids.length ? await db.vaultItem.findMany({ where: { id: { in: ids }, deletedAt: null }, include: { rule: true } }) : [];
    const facts = new Map<string, RuleFact>(), pictures = new Map<string, RulePicture>(), templates = new Map<string, RuleTemplate>();
    for (const i of items) {
      if (!i.rule) throw new MissingRuleError('vault_item', i.id);
      const target = vaultTarget(i.kind);
      if (target === 'fact' && factIds.has(i.id)) facts.set(i.id, { id: i.id, title: i.title, tags: i.tags, rule: ruleOf(i.rule), mustInclude: i.mustInclude, mustAvoid: i.mustAvoid });
      if (target === 'picture' && pictureIds.has(i.id)) pictures.set(i.id, { id: i.id, title: i.title, tags: i.tags, placements: i.placements as Placement[], topics: i.topics, rule: ruleOf(i.rule) });
    }
    const ref = parseRef(opts.lookRef);
    if (ref?.source === 'own') {
      const look = await db.brandLook.findFirst({ where: { slug: ref.id }, include: { compositions: { include: { rule: true } } } });
      if (look) {
        const kinds = (await lookEngine()).KINDS;
        const enabled = look.compositions.filter((c) => c.enabled).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.position - b.position);
        const seen: Record<string, number> = {};
        for (const c of enabled as Array<BrandLookComposition & { rule: UsageRuleRow | null }>) {
          if (!c.rule) throw new MissingRuleError('composition', c.id);
          const variant = (seen[c.kind] = (seen[c.kind] ?? -1) + 1);
          templates.set(c.id, { ref: c.id, kind: c.kind, name: c.name, variant, rule: ruleOf(c.rule) });
        }
      }
    }
    return { facts, pictures, templates };
  }

  return { setVaultRule, setCompositionRule, world };
}
