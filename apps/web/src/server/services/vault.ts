// Vault items: shared by the routes, the AI jobs and (through vault-rules) batch approval.
import type { UsageRule, VaultItem } from '@prisma/client';
import { audit } from '../audit.js';
import type { Deps } from '../deps.js';
import { DEFAULT_STALE_FIGURE_DAYS, rightsProblems, sourceProblems, staleInfo } from './vault-rules.js';
import { newVaultItemRules, publicRule } from './rules.js';
import { framingOfItem } from './screen-framing.js';
import { dbFor, type CompanyScope } from '../scope.js';
import { getSetting } from './ai-config.js';

export const VAULT_KINDS = ['fact', 'figure', 'news', 'event', 'product_note', 'story', 'photo', 'screen'] as const;
export const LICENCES = ['own', 'licensed', 'rights_to_confirm'] as const;

export async function staleFigureDays(scope: CompanyScope, deps: Pick<Deps, 'prisma'>): Promise<number> {
  const v = await getSetting<unknown>(scope, deps, 'staleFigureDays', undefined);
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : DEFAULT_STALE_FIGURE_DAYS;
}

// What a page sees: no storage key; its usage rule (null: it has none, and every check refuses it); stale computed now (from the item
// and its rule); the reasons the item is not yet usable.
export function publicVaultItem(item: VaultItem, rule: UsageRule | null, now: Date, days: number) {
  const { fileKey, ...rest } = item;
  const s = staleInfo(item, rule, now, days);
  return {
    ...rest,
    rule: publicRule(rule),
    hasFile: !!fileKey,
    // a screen: a framed phone capture, a bare phone screenshot (a look's phone design draws the phone round it) or a desktop one; null when unknown
    framing: framingOfItem(item),
    stale: s.stale,
    staleReason: s.staleReason,
    problems: { rights: rightsProblems(item), source: sourceProblems(item, rule, { now, staleFigureDays: days }) },
  };
}

export interface SystemVaultInput {
  kind: (typeof VAULT_KINDS)[number];
  title: string;
  body?: string;
  sourceUrl?: string | null;
  sourceNotes?: string | null;
  recordedAt?: Date | null;
  tags?: string[];
  createdById?: string | null;
}

// The only way code (research, imports) puts an item in the vault. It is always unconfirmed: only a person signed in
// can confirm, through the confirm route. The input type has no status field on purpose. The item is made with its default usage
// rule (and a picture with its default placements) in the same write.
export async function createVaultItemFromSystem(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, data: SystemVaultInput, actor?: { id?: string | null; email?: string | null } | null): Promise<VaultItem> {
  const item = await dbFor(deps, scope).vaultItem.create({
    data: {
      companyId: scope.companyId, kind: data.kind, title: data.title.slice(0, 200), body: (data.body ?? '').slice(0, 20_000),
      sourceUrl: data.sourceUrl ?? null, sourceNotes: data.sourceNotes ?? null,
      recordedAt: data.recordedAt ?? null,
      tags: data.tags ?? [], createdById: data.createdById ?? null,
      status: 'unconfirmed', confirmedById: null, confirmedAt: null,
      ...(await newVaultItemRules(data.kind, 'photo')),
    },
  });
  await audit(scope, deps, actor ?? null, 'vault.create', 'vault_item', item.id, { kind: item.kind, title: item.title, source: 'system', status: 'unconfirmed' });
  return item;
}
