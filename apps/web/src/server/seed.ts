// One-time seed of ONE named company from a brand pack, run by hand (apps/web/scripts/seed-company.ts --company <slug> --pack
// brands/<name>), never on start-up. seedCompany(deps, scope, pack) only ever writes to that company; another company is never read
// or changed. Independent parts:
//
//   (vault)              the pack's vault.json (the owner's confirmed facts) is imported into the company's vault when it has never
//                        held an item, together with its research topics when none are saved. SEED_VAULT=0 turns this off. Once an
//                        item exists, or the import has run, it never runs again (a marker setting records it, so deleting items
//                        later does not bring the seed back).
//   (brand)              the pack's brand.json, its two logos and its body font become the company's brand (Settings, Brand), the
//                        same way an admin's import does (importBrandPack), only while the company has saved no brand.
//                        SEED_BRAND=0 turns this off.
//   SEED_SECRETS_B64     base64 of a JSON object { bufferAccounts, routing, aiProviders, search?, aiMonthlyBudgetUsd? },
//                        made on the owner's machine by scripts/make-seed-secrets.ts, so keys never pass through chat or git.
//                        Its keys go to this company only.
//
// Every part only fills what is empty, so a second run for the same company changes nothing. Keys go through the
// same service functions the admin pages use (encrypted with APP_ENCRYPTION_KEY). Nothing here logs, audits or returns
// a key: logs carry counts, names and field paths, never values.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { audit, auditRow, type AuditActor } from './audit.js';
import type { Deps } from './deps.js';
import { loadRules, type RuleTarget } from './ai.js';
import { engineImport } from './engine/root.js';
import { importBrandPack } from './routes/brand.js';
import { HttpError } from './http.js';
import { describeError, type LogFn } from './log.js';
import { SETTING_BUDGET, SETTING_TOPICS, setSetting } from './services/ai-config.js';
import { budgetSchema, createAiProvider, providerCreateSchema, saveSearchSetting, searchSchema } from './services/ai-settings.js';
import { createBufferAccount, createBufferAccountSchema } from './services/buffer-accounts.js';
import { networkOrThrow, saveChannelRoute } from './services/routing.js';
import { VAULT_KINDS } from './services/vault.js';
import { dbFor, type CompanyScope } from './scope.js';
import { hasSetting } from './services/ai-config.js';

const SETTING_VAULT_SEEDED = 'seedVaultImportedAt';
const SYSTEM: AuditActor = { id: null, email: 'system' };
const CONFIRMED_BY = "seed (the brand pack's vault.json)";

export interface SeedCounts {
  brand: number;
  vault: number;
  researchTopics: number;
  bufferAccounts: number;
  routes: number;
  aiProviders: number;
  search: number;
  budget: number;
}

export interface SeedEnv {
  SEED_VAULT?: string;
  SEED_BRAND?: string;
  SEED_SECRETS_B64?: string;
  // A search key set directly in the environment is taken once, when no search provider is saved yet.
  BRAVE_SEARCH_API_KEY?: string;
  TAVILY_API_KEY?: string;
  EXA_API_KEY?: string;
}

// The absolute folder of a pack named relative to the repository root (brands/<name>): refused unless it is a folder directly under
// brands/ that holds a brand.json.
export async function packFolder(pack: string): Promise<string> {
  const core = await engineImport<{ ROOT: string }>('core');
  if (typeof pack !== 'string' || !/^brands\/[a-z0-9][a-z0-9_-]{0,63}$/.test(pack.trim())) throw new Error('Name the pack as brands/<name>');
  const abs = path.join(core.ROOT, pack.trim());
  if (!fs.existsSync(path.join(abs, 'brand.json'))) throw new Error('That pack has no brand.json');
  return abs;
}

// ---- Vault ----------------------------------------------------------------------------------------------------

// A day, 'YYYY-MM-DD' (a full timestamp is read as its date).
const day = z.union([z.iso.datetime({ offset: true }), z.iso.date()]).transform((v) => v.slice(0, 10));
const seedItem = z.object({
  // The seed file says "product"; the app's name for it is "product_note".
  kind: z.enum([...VAULT_KINDS, 'product']).transform((k) => (k === 'product' ? 'product_note' : k) as (typeof VAULT_KINDS)[number]),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(20_000).default(''),
  sourceUrl: z.string().trim().max(2000).refine((v) => /^https?:\/\//i.test(v) && URL.canParse(v)).optional(),
  sourceNote: z.string().max(20_000).optional(),
  status: z.enum(['confirmed', 'unconfirmed']),
  // The days the item may be used ('YYYY-MM-DD'; either may be left out): they become its usage rule's window. A figure's first
  // day is also the day it is dated (recordedAt), which its age is counted from.
  validFrom: day.optional(),
  validUntil: day.optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).default([]).transform((t) => [...new Set(t)]),
}).strict();
const seedFile = z.object({
  note: z.string().optional(),
  vault: z.array(seedItem).min(1),
  research: z.object({ topics: z.array(z.string().trim().min(1).max(200)).max(50) }).strict().optional(),
}).strict();

// Field names and problem codes only: a zod message could quote part of an offending value.
const fieldsOf = (prefix: string, error: z.ZodError): Array<{ field: string; problem: string }> =>
  error.issues.slice(0, 10).map((i) => ({ field: [prefix, ...i.path].filter((x) => x !== '').join('.'), problem: i.code }));

async function seedVault(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'now'>, file: string, log: LogFn, counts: SeedCounts): Promise<void> {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    log('seed.invalid', { part: 'vault', field: 'seed file', problem: 'cannot be read as JSON' });
    return;
  }
  const parsed = seedFile.safeParse(raw);
  if (!parsed.success) {
    for (const f of fieldsOf('', parsed.error)) log('seed.invalid', { part: 'vault', ...f });
    return;
  }
  const { vault, research } = parsed.data;
  // Every item gets its usage rule; a rule the validator refuses stops the import before anything is written.
  const rules = await loadRules();
  const targetOf = (kind: string): RuleTarget => (kind === 'photo' || kind === 'screen' ? 'picture' : 'fact');
  const checked = vault.map((i) => rules.validateUsageRule(i.validFrom || i.validUntil ? { when: 'window', windowFrom: i.validFrom ?? null, windowUntil: i.validUntil ?? null } : {}, targetOf(i.kind)));
  const refused = checked.findIndex((r) => !r.rule);
  if (refused >= 0) {
    log('seed.invalid', { part: 'vault', field: `vault.${refused}.${checked[refused]!.problems[0]?.path === 'windowUntil' ? 'validUntil' : 'validFrom'}`, problem: 'refused by the usage-rule check' });
    return;
  }

  if (await hasSetting(scope, deps, SETTING_VAULT_SEEDED)) return;
  if ((await dbFor(deps, scope).vaultItem.count()) === 0) {
    const now = deps.now();
    // One transaction: a failure leaves the vault empty, so the next start tries again from the top.
    const created = await dbFor(deps, scope).$transaction(async (tx) => {
      const rows = [];
      for (const [n, i] of vault.entries()) {
        const confirmed = i.status === 'confirmed';
        const isPicture = targetOf(i.kind) === 'picture';
        // Created confirmed on purpose: the owner confirmed these facts. There is no human user to record as confirmer,
        // so confirmedById stays null and the audit entry says who vouched (see CONFIRMED_BY).
        rows.push(await tx.vaultItem.create({
          data: {
            companyId: scope.companyId, kind: i.kind, title: i.title, body: i.body, sourceUrl: i.sourceUrl ?? null, sourceNotes: i.sourceNote ?? null,
            status: i.status, confirmedById: null, confirmedAt: confirmed ? now : null,
            recordedAt: i.kind === 'figure' && i.validFrom ? new Date(`${i.validFrom}T00:00:00Z`) : null, tags: i.tags, createdById: null,
            placements: isPicture ? rules.defaultPlacements('photo', i.kind) : [],
            rule: { create: checked[n]!.rule! },
          },
        }));
      }
      for (const r of rows) {
        await tx.auditLog.create({ data: auditRow(scope, SYSTEM, 'seed.vault_import', 'vault_item', r.id, {
          kind: r.kind, title: r.title, status: r.status, ...(r.status === 'confirmed' ? { confirmedBy: CONFIRMED_BY } : {}),
        }) });
      }
      return rows;
    });
    counts.vault = created.length;
  }

  // Topics only when none were ever saved; an admin who cleared them on purpose keeps the empty list.
  if (research && research.topics.length && !(await hasSetting(scope, deps, SETTING_TOPICS))) {
    const topics = [...new Set(research.topics)];
    await setSetting(scope, deps, SETTING_TOPICS, topics);
    await audit(scope, deps, SYSTEM, 'seed.research_topics', 'app_setting', SETTING_TOPICS, { count: topics.length });
    counts.researchTopics = topics.length;
  }
  await setSetting(scope, deps, SETTING_VAULT_SEEDED, deps.now().toISOString());
}

// ---- Brand ----------------------------------------------------------------------------------------------------

// The pack's brand, as an admin's import of it would save it, while the company has saved no brand of its own.
async function seedBrand(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'storage'>, folder: string, log: LogFn, counts: SeedCounts): Promise<void> {
  if (await dbFor(deps, scope).brandProfile.findUnique({ where: { companyId: scope.companyId } })) return;
  const core = await engineImport<{ ROOT: string }>('core');
  let brand: Record<string, unknown>;
  try { brand = JSON.parse(fs.readFileSync(path.join(folder, 'brand.json'), 'utf8')) as Record<string, unknown>; } catch {
    log('seed.invalid', { part: 'brand', field: 'brand.json', problem: 'cannot be read as JSON' });
    return;
  }
  // Only files inside the repository are read: the logos the brand names, and its first text font file.
  const file = (rel: unknown): Buffer | null => {
    if (typeof rel !== 'string' || !rel) return null;
    const abs = path.resolve(core.ROOT, rel);
    const inside = path.relative(core.ROOT, abs);
    if (inside.startsWith('..') || path.isAbsolute(inside) || !fs.existsSync(abs)) return null;
    return fs.readFileSync(abs);
  };
  const logos = (brand.logos ?? {}) as Record<string, unknown>;
  const full = file(logos.full), mark = file(logos.mark);
  if (!full || !mark) { log('seed.invalid', { part: 'brand', field: 'logos', problem: 'the pack names no readable full logo and mark' }); return; }
  const fonts = Array.isArray((brand.font as { files?: unknown } | undefined)?.files) ? (brand.font as { files: Array<{ role?: unknown; file?: unknown }> }).files : [];
  const font = file(fonts.find((f) => f.role === 'sans' && typeof f.file === 'string' && f.file.endsWith('.woff2'))?.file);
  try {
    const { notes } = await importBrandPack(scope, deps, SYSTEM, { brand, full, mark, font });
    counts.brand = 1;
    for (const note of notes) log('seed.note', { part: 'brand', note });
  } catch (e) {
    const fields = refusalFields('brand', e);
    if (!fields.length) throw e;
    for (const f of fields) log('seed.invalid', { part: 'brand', ...f });
  }
}

// ---- Secrets --------------------------------------------------------------------------------------------------

const seedRoute = z.object({
  network: z.string().trim(),
  account: z.string().trim().min(1),
  channelId: z.string().trim().min(1).max(200),
  channelName: z.string().trim().max(200).optional(),
}).strict();
const seedProvider = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  kind: z.string(),
  baseUrl: z.string().optional(),
  model: z.string(),
  apiKey: z.string(),
  tasks: z.array(z.string()),
  priceInPerMTok: z.number().optional(),
  priceOutPerMTok: z.number().optional(),
}).strict();
const seedSecrets = z.object({
  bufferAccounts: z.array(z.unknown()).optional(),
  routing: z.array(z.unknown()).optional(),
  aiProviders: z.array(z.unknown()).optional(),
  search: z.unknown().optional(),
  aiMonthlyBudgetUsd: z.unknown().optional(),
}).strict();

type Plan = { secrets: string[] };

// Reports a service refusal (an HttpError whose details name fields) without any value.
function refusalFields(prefix: string, e: unknown): Array<{ field: string; problem: string }> {
  if (e instanceof HttpError) {
    const details = Array.isArray(e.details) ? (e.details as Array<{ path?: string; message?: string }>) : [];
    if (details.length) return details.map((d) => ({ field: [prefix, d.path].filter(Boolean).join('.'), problem: String(d.message ?? e.message).slice(0, 200) }));
    return [{ field: prefix, problem: e.message.slice(0, 200) }];
  }
  return [];
}

async function seedSecretsPart(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'config' | 'now'>, b64: string, log: LogFn, counts: SeedCounts, plan: Plan): Promise<void> {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(b64.trim(), 'base64').toString('utf8'));
  } catch {
    log('seed.invalid', { part: 'secrets', field: 'SEED_SECRETS_B64', problem: 'not base64 of a JSON object' });
    return;
  }
  const top = seedSecrets.safeParse(raw);
  if (!top.success) {
    for (const f of fieldsOf('secrets', top.error)) log('seed.invalid', { part: 'secrets', ...f });
    return;
  }
  const data = top.data;
  // Remember every key so an unexpected error message can be scrubbed before it is logged.
  const collect = (v: unknown) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (k === 'apiKey' && typeof x === 'string') plan.secrets.push(x); };
  [...(data.bufferAccounts ?? []), ...(data.aiProviders ?? []), data.search].forEach(collect);

  const guard = async (part: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e) { log('seed.failed', { part, error: describeError(e, plan.secrets) }); }
  };

  // Buffer accounts
  await guard('bufferAccounts', async () => {
    for (const [i, item] of (data.bufferAccounts ?? []).entries()) {
      const p = createBufferAccountSchema.safeParse(item);
      if (!p.success) { for (const f of fieldsOf(`bufferAccounts.${i}`, p.error)) log('seed.invalid', { part: 'bufferAccounts', ...f }); continue; }
      if (await dbFor(deps, scope).bufferAccount.findUnique({ where: { companyId_name: { companyId: scope.companyId, name: p.data.name } } })) continue;
      try {
        const row = await createBufferAccount(scope, deps, p.data);
        await audit(scope, deps, SYSTEM, 'buffer_account.create', 'buffer_account', row.id, { name: row.name, keyChanged: true, keyExpiresAt: row.keyExpiresAt, organizationId: row.organizationId, captionLimits: row.captionLimits, seed: true });
        counts.bufferAccounts += 1;
      } catch (e) {
        const fields = refusalFields(`bufferAccounts.${i}`, e);
        if (!fields.length) throw e;
        for (const f of fields) log('seed.invalid', { part: 'bufferAccounts', ...f });
      }
    }
  });

  // Routing: only networks with no route yet, only to an account that exists now.
  await guard('routing', async () => {
    for (const [i, item] of (data.routing ?? []).entries()) {
      const p = seedRoute.safeParse(item);
      if (!p.success) { for (const f of fieldsOf(`routing.${i}`, p.error)) log('seed.invalid', { part: 'routing', ...f }); continue; }
      try {
        await networkOrThrow(p.data.network);
      } catch (e) {
        for (const f of refusalFields(`routing.${i}`, e)) log('seed.invalid', { part: 'routing', ...f });
        continue;
      }
      const account = await dbFor(deps, scope).bufferAccount.findUnique({ where: { companyId_name: { companyId: scope.companyId, name: p.data.account } } });
      if (!account) { log('seed.invalid', { part: 'routing', field: `routing.${i}.account`, problem: 'no Buffer account has this name' }); continue; }
      if (await dbFor(deps, scope).channelRoute.findUnique({ where: { companyId_network: { companyId: scope.companyId, network: p.data.network } } })) continue;
      const channelName = p.data.channelName ?? null;
      await saveChannelRoute(scope, deps, { network: p.data.network, accountId: account.id, channelId: p.data.channelId, channelName });
      await audit(scope, deps, SYSTEM, 'routing.set', 'channel_route', p.data.network, { network: p.data.network, account: account.name, channelId: p.data.channelId, channelName, verified: null, seed: true });
      counts.routes += 1;
    }
  });

  // AI providers: only when none exist at all.
  await guard('aiProviders', async () => {
    const list = data.aiProviders ?? [];
    if (!list.length || (await dbFor(deps, scope).aiProvider.count()) > 0) return;
    const ready: Array<z.infer<typeof providerCreateSchema>> = [];
    for (const [i, item] of list.entries()) {
      const s = seedProvider.safeParse(item);
      if (!s.success) { for (const f of fieldsOf(`aiProviders.${i}`, s.error)) log('seed.invalid', { part: 'aiProviders', ...f }); continue; }
      const { priceInPerMTok, priceOutPerMTok, name, ...rest } = s.data;
      const mapped = providerCreateSchema.safeParse({
        ...rest, name: name ?? `${rest.kind === 'anthropic' ? 'Anthropic' : 'AI provider'} ${rest.model}`.slice(0, 60),
        ...(priceInPerMTok !== undefined ? { inputPricePerMTok: priceInPerMTok } : {}),
        ...(priceOutPerMTok !== undefined ? { outputPricePerMTok: priceOutPerMTok } : {}),
      });
      if (!mapped.success) { for (const f of fieldsOf(`aiProviders.${i}`, mapped.error)) log('seed.invalid', { part: 'aiProviders', ...f }); continue; }
      ready.push(mapped.data);
    }
    for (const [i, body] of ready.entries()) {
      try {
        const row = await createAiProvider(scope, deps, body);
        await audit(scope, deps, SYSTEM, 'ai_provider.create', 'ai_provider', row.id, { name: row.name, kind: row.kind, baseUrl: row.baseUrl, model: row.model, tasks: row.tasks, enabled: row.enabled, keyChanged: true, seed: true });
        counts.aiProviders += 1;
      } catch (e) {
        const fields = refusalFields(`aiProviders.${i}`, e);
        if (!fields.length) throw e;
        for (const f of fields) log('seed.invalid', { part: 'aiProviders', ...f });
      }
    }
  });

  // Search: only when none is set.
  await guard('search', async () => {
    if (data.search === undefined || (await dbFor(deps, scope).searchSetting.findUnique({ where: { companyId: scope.companyId } }))) return;
    const p = searchSchema.safeParse(data.search);
    if (!p.success) { for (const f of fieldsOf('search', p.error)) log('seed.invalid', { part: 'search', ...f }); return; }
    try {
      const { row } = await saveSearchSetting(scope, deps, p.data);
      await audit(scope, deps, SYSTEM, 'search_setting.update', 'search_setting', 'search', { kind: row.kind, keyChanged: true, seed: true });
      counts.search += 1;
    } catch (e) {
      const fields = refusalFields('search', e);
      if (!fields.length) throw e;
      for (const f of fields) log('seed.invalid', { part: 'search', ...f });
    }
  });

  // Budget: only when none is saved.
  await guard('aiMonthlyBudgetUsd', async () => {
    if (data.aiMonthlyBudgetUsd === undefined || (await hasSetting(scope, deps, SETTING_BUDGET))) return;
    const p = budgetSchema.safeParse({ monthlyBudgetUsd: data.aiMonthlyBudgetUsd });
    if (!p.success) { log('seed.invalid', { part: 'aiMonthlyBudgetUsd', field: 'aiMonthlyBudgetUsd', problem: p.error.issues[0]?.code ?? 'invalid' }); return; }
    await setSetting(scope, deps, SETTING_BUDGET, p.data.monthlyBudgetUsd);
    await audit(scope, deps, SYSTEM, 'ai_budget.update', 'app_setting', SETTING_BUDGET, { from: null, to: p.data.monthlyBudgetUsd, seed: true });
    counts.budget += 1;
  });
}

// ---- Entry point ----------------------------------------------------------------------------------------------

// Seeds one company (the scope, an id the caller checked) from `pack` (brands/<name>): its brand, vault and examples; and, only with
// options.secrets (the command's --secrets), the keys in SEED_SECRETS_B64 and the search key variables, into a company that holds none
// (refused before anything is written otherwise). -> the counts, or null when every part is turned off.
export async function seedCompany(
  deps: Pick<Deps, 'prisma' | 'config' | 'now' | 'storage'>,
  scope: CompanyScope,
  pack: string,
  env: SeedEnv,
  log: LogFn,
  options: { vaultFile?: string; secrets?: boolean } = {},
): Promise<SeedCounts | null> {
  const folder = await packFolder(pack);
  const wantVault = env.SEED_VAULT !== '0';
  const wantBrand = env.SEED_BRAND !== '0';
  // Keys come in only when the person running the seed asks for them (--secrets), for this one company: a variable left in the
  // environment after an earlier company's seed is never copied into the next one.
  const offeredB64 = env.SEED_SECRETS_B64?.trim();
  const offeredSearch = ([['brave', env.BRAVE_SEARCH_API_KEY], ['tavily', env.TAVILY_API_KEY], ['exa', env.EXA_API_KEY]] as const).find(([, k]) => k?.trim());
  const secretsB64 = options.secrets ? offeredB64 : undefined;
  const envSearch = options.secrets ? offeredSearch : undefined;
  if (options.secrets) {
    if (!secretsB64 && !envSearch) throw new Error('--secrets was given, but SEED_SECRETS_B64 and the search key variables are empty. Nothing was written.');
    // Only into a company that holds no keys yet, checked before anything is written: never mixed with keys it already has.
    const db = dbFor(deps, scope);
    const held = [
      (await db.bufferAccount.count()) > 0 && 'Buffer accounts',
      (await db.channelRoute.count()) > 0 && 'channel routes',
      (await db.aiProvider.count()) > 0 && 'AI providers',
      !!(await db.searchSetting.findUnique({ where: { companyId: scope.companyId } })) && 'a search key',
    ].filter((x): x is string => !!x);
    if (held.length) throw new Error(`This company already holds ${held.join(', ')}; the seed adds keys only to a company that has none. Nothing was written. Change its keys in Settings instead.`);
  } else if (offeredB64 || offeredSearch) {
    log('seed.note', { message: 'Keys in the environment were not imported: pass --secrets to import them into this company (and only this one).' });
  }
  if (!wantVault && !wantBrand && !secretsB64 && !envSearch) return null;

  const counts: SeedCounts = { brand: 0, vault: 0, researchTopics: 0, bufferAccounts: 0, routes: 0, aiProviders: 0, search: 0, budget: 0 };
  const plan: Plan = { secrets: [] };
  if (wantVault) {
    const vaultFile = options.vaultFile ?? path.join(folder, 'vault.json');
    if (fs.existsSync(vaultFile)) {
      try { await seedVault(scope, deps, vaultFile, log, counts); } catch (e) { log('seed.failed', { part: 'vault', error: describeError(e) }); }
    }
  }
  if (wantBrand) {
    try { await seedBrand(scope, deps, folder, log, counts); } catch (e) { log('seed.failed', { part: 'brand', error: describeError(e) }); }
  }
  if (secretsB64) {
    try { await seedSecretsPart(scope, deps, secretsB64, log, counts, plan); } catch (e) { log('seed.failed', { part: 'secrets', error: describeError(e, plan.secrets) }); }
  }
  if (envSearch && !(await dbFor(deps, scope).searchSetting.findUnique({ where: { companyId: scope.companyId } }))) {
    const key = envSearch[1]!.trim();
    try {
      const p = searchSchema.safeParse({ kind: envSearch[0], apiKey: key });
      if (!p.success) log('seed.invalid', { part: 'search', field: 'apiKey', problem: p.error.issues[0]?.code ?? 'invalid' });
      else {
        const { row } = await saveSearchSetting(scope, deps, p.data);
        await audit(scope, deps, SYSTEM, 'search_setting.update', 'search_setting', 'search', { kind: row.kind, keyChanged: true, seed: true, from: 'environment' });
        counts.search += 1;
      }
    } catch (e) { log('seed.failed', { part: 'search', error: describeError(e, [key]) }); }
  }
  // A plain start with nothing to do stays silent.
  if (!secretsB64 && Object.values(counts).every((n) => n === 0)) return counts;
  log('seed.done', { ...counts });
  if (secretsB64 || envSearch) log('seed.remove_env', { message: 'The seed has run. Remove SEED_SECRETS_B64 (and any search key variable) from the environment now: it was for this one company, and the keys must not stay there.' });
  return counts;
}
