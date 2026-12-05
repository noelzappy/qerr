import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decrypt } from './crypto.js';
import { seedCompany } from './seed.js';
import type { LogFn } from './log.js';
import { getAiConfig } from './services/ai-config.js';
import { loadAccountsConfig } from './services/buffer-accounts.js';
import { forCompany } from './scope.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const MAIN_KEY = 'plain-main-key-AAAA1111BBBB';
const SECOND_KEY = 'plain-second-key-CCCC2222DDDD';
const AI_KEY = 'plain-ai-key-EEEE3333FFFF';
const SEARCH_KEY = 'plain-search-key-GGGG4444HHHH';
const ALL_KEYS = [MAIN_KEY, SECOND_KEY, AI_KEY, SEARCH_KEY];

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const secrets = (extra: Record<string, unknown> = {}) => b64({
  bufferAccounts: [{ name: 'main', apiKey: MAIN_KEY, captionLimits: { x: 280 } }, { name: 'second', apiKey: SECOND_KEY, keyExpiresAt: '2027-01-31' }],
  routing: [
    { network: 'x', account: 'second', channelId: 'chan-x' },
    { network: 'linkedin', account: 'main', channelId: 'chan-li' },
    { network: 'facebook', account: 'main', channelId: 'chan-fb' },
    { network: 'instagram', account: 'main', channelId: 'chan-ig' },
  ],
  aiProviders: [{ kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: AI_KEY, tasks: ['draft', 'research', 'rewrite'], priceInPerMTok: 3, priceOutPerMTok: 15 }],
  search: { kind: 'brave', apiKey: SEARCH_KEY },
  aiMonthlyBudgetUsd: 25,
  ...extra,
});

type Line = { event: string; fields?: Record<string, unknown> };
const capture = () => {
  const lines: Line[] = [];
  return { lines, log: (event: string, fields?: Record<string, unknown>) => { lines.push({ event, fields }); } };
};
const deps = () => ({ prisma: t.prisma, config: t.config, now: t.now, storage: t.storage });
// The demo pack's vault and the secrets; the pack's brand has its own tests (brand-per-company.spec.ts), so it is left out here.
const PACK = 'brands/demo';
const runSeed = (scope: typeof t.scope, d: ReturnType<typeof deps>, env: Record<string, string>, log: LogFn, options: { vaultFile?: string; secrets?: boolean } = {}) =>
  seedCompany(d, scope, PACK, { SEED_BRAND: '0', ...env }, log, options);
// The seed with --secrets (keys come in only when asked for).
const SECRETS = { secrets: true };
const defaultVaultFile = async () => path.join((await import('./engine/pipeline.js').then((m) => m.pipelineEngine())).root, PACK, 'vault.json');
const done = (lines: Line[]) => lines.find((l) => l.event === 'seed.done')!.fields!;
// Everything a key could leak into: logs, the audit table, every settings page.
async function leaks(lines: Line[]): Promise<string[]> {
  const admin = await t.createUser('admin');
  const api = t.api(await t.signIn(admin));
  const haystack = JSON.stringify([
    lines,
    await t.prisma.auditLog.findMany(),
    (await api.get('/api/buffer-accounts')).body,
    (await api.get('/api/routing')).body,
    (await api.get('/api/settings/ai')).body,
    (await api.get('/api/audit')).body,
  ]);
  return ALL_KEYS.filter((k) => haystack.includes(k));
}

describe('seed: vault', () => {
  it('imports the seed file onto the real model, as confirmed by the owner, and saves the research topics', async () => {
    const file = JSON.parse(fs.readFileSync(await defaultVaultFile(), 'utf8'));
    const { lines, log } = capture();
    await runSeed(t.scope, deps(), {}, log);
    expect(done(lines)).toMatchObject({ vault: file.vault.length, researchTopics: file.research.topics.length, bufferAccounts: 0 });

    const rows = await t.prisma.vaultItem.findMany({ orderBy: { createdAt: 'asc' }, include: { rule: true } });
    expect(rows).toHaveLength(file.vault.length);
    const byTitle = new Map(rows.map((r) => [r.title, r]));
    for (const src of file.vault) {
      const r = byTitle.get(src.title)!;
      expect(r.kind).toBe(src.kind === 'product' ? 'product_note' : src.kind);
      expect(r.body).toBe(src.body);
      expect(r.sourceUrl).toBe(src.sourceUrl ?? null);
      expect(r.sourceNotes).toBe(src.sourceNote ?? null);
      expect(r.status).toBe(src.status);
      // a figure is dated by its first valid day
      expect(r.recordedAt?.toISOString().slice(0, 10) ?? null).toBe(src.kind === 'figure' ? src.validFrom ?? null : null);
      // every item gets its usage rule: the pack's days become its window (either end may be open), else it is always usable
      const dated = !!(src.validFrom || src.validUntil);
      expect(r.rule).toMatchObject({ companyId: t.company.id, when: dated ? 'window' : 'always', windowFrom: src.validFrom ?? null, windowUntil: src.validUntil ?? null, minGapDays: 30, maxUses: null, maxPerBatch: null, networks: [] });
      expect(r.tags).toEqual(src.tags);
      expect(r.createdById).toBeNull();
      expect(r.confirmedById).toBeNull();
      expect(r.deletedAt).toBeNull();
      expect(!!r.confirmedAt).toBe(src.status === 'confirmed');
    }
    expect(rows.filter((r) => r.status === 'unconfirmed')).toHaveLength(1);

    const audits = await t.prisma.auditLog.findMany({ where: { action: 'seed.vault_import' } });
    expect(audits).toHaveLength(file.vault.length);
    expect(audits.every((a) => a.actorId === null && a.actorEmail === 'system' && a.entity === 'vault_item')).toBe(true);
    const confirmedAudit = audits.find((a) => (a.detail as any).status === 'confirmed')!;
    expect((confirmedAudit.detail as any).confirmedBy).toBe('seed (the brand pack\'s vault.json)');

    const admin = await t.createUser('admin');
    const api = t.api(await t.signIn(admin));
    const listed = (await api.get('/api/settings/ai')).body;
    expect(listed.topics).toEqual(file.research.topics);
    const vault = (await api.get('/api/vault?pageSize=100')).body;
    expect(vault.total).toBe(file.vault.length);
  });

  it('is idempotent and never touches a vault that already has items', async () => {
    const first = capture();
    await runSeed(t.scope, deps(), {}, first.log);
    const before = await t.prisma.vaultItem.count();
    const second = capture();
    await runSeed(t.scope, deps(), {}, second.log);
    expect(second.lines).toHaveLength(0);
    expect(await t.prisma.vaultItem.count()).toBe(before);
    expect(await t.prisma.auditLog.count({ where: { action: 'seed.vault_import' } })).toBe(before);

    await t.reset();
    await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Mine', body: 'x' } });
    const third = capture();
    await runSeed(t.scope, deps(), {}, third.log);
    expect(await t.prisma.vaultItem.count()).toBe(1);
  });

  it('keeps research topics an admin already saved, even an empty list', async () => {
    await t.db.companySetting.create({ data: { companyId: t.company.id, key: 'researchTopics', value: [] } });
    await runSeed(t.scope, deps(), {}, capture().log);
    expect((await t.db.companySetting.findUnique({ where: { companyId_key: { companyId: t.company.id, key: 'researchTopics' } } }))!.value).toEqual([]);
  });

  it('runs by default on an empty vault, and SEED_VAULT=0 turns it off', async () => {
    const off = capture();
    expect(await runSeed(t.scope, deps(), { SEED_VAULT: '0' }, off.log)).toBeNull();
    expect(off.lines).toHaveLength(0);
    expect(await t.prisma.vaultItem.count()).toBe(0);
    await runSeed(t.scope, deps(), {}, capture().log);
    expect(await t.prisma.vaultItem.count()).toBeGreaterThan(0);
  });

  it('never brings the seed back once it has run, even after every item is deleted', async () => {
    await runSeed(t.scope, deps(), {}, capture().log);
    await t.prisma.vaultItem.deleteMany();
    await t.db.companySetting.deleteMany({ where: { key: 'researchTopics' } });
    const { lines, log } = capture();
    await runSeed(t.scope, deps(), {}, log);
    expect(await t.prisma.vaultItem.count()).toBe(0);
    expect(await t.db.companySetting.findUnique({ where: { companyId_key: { companyId: t.company.id, key: 'researchTopics' } } })).toBeNull();
    expect(lines).toHaveLength(0);
  });

  it('refuses days the usage-rule check refuses, naming the field, and imports nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-test-'));
    try {
      const file = path.join(dir, 'v.json');
      const ok = { kind: 'fact', title: 'Fine', status: 'confirmed', validFrom: '2026-01-01' };
      fs.writeFileSync(file, JSON.stringify({ vault: [ok, { kind: 'fact', title: 'Backwards', status: 'confirmed', validFrom: '2026-12-31', validUntil: '2026-01-01' }] }));
      const { lines, log } = capture();
      await runSeed(t.scope, deps(), {}, log, { vaultFile: file });
      expect(lines.find((l) => l.event === 'seed.invalid')!.fields).toMatchObject({ part: 'vault', field: 'vault.1.validUntil' });
      expect(await t.prisma.vaultItem.count()).toBe(0);
      expect(await t.prisma.usageRule.count()).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a seed file that does not fit the model, naming the field, and imports nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-test-'));
    try {
      const file = path.join(dir, 'v.json');
      fs.writeFileSync(file, JSON.stringify({ vault: [{ kind: 'weird', title: 'x', status: 'confirmed' }] }));
      const { lines, log } = capture();
      await runSeed(t.scope, deps(), {}, log, { vaultFile: file });
      expect(lines.find((l) => l.event === 'seed.invalid')!.fields).toMatchObject({ part: 'vault', field: 'vault.0.kind' });
      expect(await t.prisma.vaultItem.count()).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs the reminder to remove the secrets variable, and only then', async () => {
    const { lines, log } = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: secrets() }, log, SECRETS);
    const reminder = lines.find((l) => l.event === 'seed.remove_env')!;
    expect(String(reminder.fields!.message)).toContain('SEED_SECRETS_B64');
  });
});

describe('seed: search key from the environment', () => {
  it('saves a Brave key set directly in the environment with --secrets only, encrypted, and never logs it', async () => {
    const KEY = 'brave-env-key-0123456789abcdef';
    // without --secrets the key stays out, and the run says how to bring it in
    const quiet = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', BRAVE_SEARCH_API_KEY: KEY }, quiet.log);
    expect(await t.prisma.searchSetting.count()).toBe(0);
    expect(quiet.lines.some((l) => l.event === 'seed.note' && String(l.fields!.message).includes('--secrets'))).toBe(true);
    expect(JSON.stringify(quiet.lines)).not.toContain(KEY);
    const { lines, log } = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', BRAVE_SEARCH_API_KEY: KEY }, log, SECRETS);
    const row = await t.prisma.searchSetting.findUnique({ where: { companyId: t.company.id } });
    expect(row?.kind).toBe('brave');
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(JSON.stringify(lines)).not.toContain(KEY);
    // a second run, with a changed variable, is refused and does not replace the saved setting
    await expect(runSeed(t.scope, deps(), { SEED_VAULT: '0', BRAVE_SEARCH_API_KEY: 'another-key-0123456789abcdef' }, capture().log, SECRETS)).rejects.toThrow(/already holds a search key/);
    expect((await t.prisma.searchSetting.findUnique({ where: { companyId: t.company.id } }))?.updatedAt).toEqual(row?.updatedAt);
  });
});

describe('seed: secrets', () => {
  it('creates accounts, routes, the provider, search and budget; keys are encrypted and appear nowhere', async () => {
    const { lines, log } = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: secrets() }, log, SECRETS);
    expect(done(lines)).toEqual({ brand: 0, vault: 0, researchTopics: 0, bufferAccounts: 2, routes: 4, aiProviders: 1, search: 1, budget: 1 });

    const accounts = await t.prisma.bufferAccount.findMany({ orderBy: { name: 'asc' } });
    expect(accounts.map((a) => a.name)).toEqual(['main', 'second']);
    for (const a of accounts) {
      expect(ALL_KEYS).not.toContain(a.keyCipher);
      expect(a.keyCipher).toMatch(/^v1\./);
      expect(a.keyCipher).not.toContain(MAIN_KEY);
    }
    expect(accounts[1]!.keyExpiresAt?.toISOString().slice(0, 10)).toBe('2027-01-31');
    expect(accounts[0]!.captionLimits).toEqual({ x: 280 });

    // the same decryption the app uses reads the keys back
    const cfg = await loadAccountsConfig(t.scope, deps());
    expect(cfg.accounts.map((a) => [a.name, a.apiKey])).toEqual([['main', MAIN_KEY], ['second', SECOND_KEY]]);
    expect(cfg.routing).toEqual({
      x: { account: 'second', channelId: 'chan-x' }, linkedin: { account: 'main', channelId: 'chan-li' },
      facebook: { account: 'main', channelId: 'chan-fb' }, instagram: { account: 'main', channelId: 'chan-ig' },
    });
    const ai = await getAiConfig(t.scope, { ...deps(), fetchImpl: t.deps.fetchImpl });
    expect(ai.providers).toHaveLength(1);
    expect(ai.providers[0]).toMatchObject({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5-5', apiKey: AI_KEY, tasks: ['draft', 'research', 'rewrite'] });
    expect(ai.providers[0]!.prices).toEqual({ 'claude-sonnet-5-5': { inputPerMTok: 3, outputPerMTok: 15 } });
    expect(ai.search).toEqual({ kind: 'brave', apiKey: SEARCH_KEY });
    expect(ai.budget.monthlyLimitUsd).toBe(25);
    const stored = await t.prisma.aiProvider.findFirst();
    expect(decrypt(stored!.keyCipher, t.config.keyring)).toBe(AI_KEY);
    expect(stored!.keyCipher).not.toContain(AI_KEY);

    expect(await leaks(lines)).toEqual([]);
    const audits = await t.prisma.auditLog.findMany({ where: { actorEmail: 'system' } });
    expect(audits.map((a) => a.action).sort()).toEqual(['ai_budget.update', 'ai_provider.create', 'buffer_account.create', 'buffer_account.create', 'routing.set', 'routing.set', 'routing.set', 'routing.set', 'search_setting.update']);
  });

  it('never copies keys into a second company without --secrets, even with the variables still set', async () => {
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: secrets(), BRAVE_SEARCH_API_KEY: 'brave-env-key-0123456789abcdef' }, capture().log, SECRETS);
    expect(await t.prisma.bufferAccount.count()).toBe(2);
    const b = await t.makeCompany({ name: 'Company B' });
    const { lines, log } = capture();
    // the variables were left in the environment after A's seed; B's seed names no --secrets
    await runSeed({ companyId: b.id }, deps(), { SEED_SECRETS_B64: secrets(), BRAVE_SEARCH_API_KEY: 'brave-env-key-0123456789abcdef' }, log);
    const dbB = forCompany(t.prisma, b.id);
    expect([await dbB.bufferAccount.count(), await dbB.channelRoute.count(), await dbB.aiProvider.count(), await dbB.searchSetting.count()]).toEqual([0, 0, 0, 0]);
    expect(await dbB.companySetting.count({ where: { key: 'monthlyBudgetUsd' } })).toBe(0);
    // the pack still goes in
    expect(await dbB.vaultItem.count()).toBeGreaterThan(0);
    expect(done(lines)).toMatchObject({ bufferAccounts: 0, routes: 0, aiProviders: 0, search: 0, budget: 0 });
    expect(JSON.stringify(lines)).not.toContain(MAIN_KEY);
  });

  it('refuses --secrets into a company that already holds keys, before writing anything', async () => {
    const snapshot = async () => JSON.stringify([
      await t.prisma.bufferAccount.findMany({ orderBy: { name: 'asc' } }), await t.prisma.channelRoute.findMany({ orderBy: { network: 'asc' } }),
      await t.prisma.aiProvider.findMany(), await t.prisma.searchSetting.findMany(), await t.db.companySetting.findMany({ orderBy: { key: 'asc' } }),
      await t.prisma.vaultItem.count(), await t.prisma.auditLog.count(),
    ]);
    // a second run of the same seed
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: secrets() }, capture().log, SECRETS);
    let before = await snapshot();
    const again = capture();
    await expect(runSeed(t.scope, deps(), { SEED_SECRETS_B64: secrets() }, again.log, SECRETS)).rejects.toThrow(/already holds Buffer accounts, channel routes, AI providers, a search key; .*Nothing was written/);
    expect(await snapshot()).toBe(before);
    expect(JSON.stringify(again.lines)).not.toContain(MAIN_KEY);

    // each kind of key alone is enough to refuse
    const cases: Array<[(api: ReturnType<TestApp['api']>) => Promise<unknown>, RegExp]> = [
      [(api) => api.post('/api/buffer-accounts', { name: 'main', apiKey: 'plain-existing-key-ZZZZ9999' }), /holds Buffer accounts;/],
      [(api) => api.post('/api/settings/ai/providers', { name: 'Mine', kind: 'anthropic', model: 'm', apiKey: 'plain-other-key-12345678', tasks: ['draft'] }), /holds AI providers;/],
      [(api) => api.put('/api/settings/ai/search', { kind: 'brave', apiKey: 'plain-search-key-12345678' }), /holds a search key;/],
    ];
    for (const [make, why] of cases) {
      await t.reset();
      const api = t.api(await t.signIn(await t.createUser('admin')));
      expect(((await make(api)) as { status: number }).status).toBeLessThan(300);
      before = await snapshot();
      await expect(runSeed(t.scope, deps(), { SEED_SECRETS_B64: secrets() }, capture().log, SECRETS)).rejects.toThrow(why);
      expect(await snapshot()).toBe(before);
    }
  });

  it('skips an invalid part with an error that names the field and not the value; valid parts still go in', async () => {
    const badKey = 'plain-bad-key-QQQQ5555RRRR';
    const raw = secrets({
      bufferAccounts: [{ name: 'main', apiKey: MAIN_KEY }, { name: 'bad name!', apiKey: badKey }, { name: 'short', apiKey: 'tiny' }],
      aiProviders: [{ kind: 'bogus', model: 'm', apiKey: badKey, tasks: ['draft'] }],
      routing: [{ network: 'myspace', account: 'main', channelId: 'c' }, { network: 'x', account: 'nobody', channelId: 'c' }, { network: 'linkedin', account: 'main', channelId: 'chan-li' }],
      search: { kind: 'bing', apiKey: badKey },
      aiMonthlyBudgetUsd: -4,
    });
    const { lines, log } = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: raw }, log, SECRETS);
    const invalid = lines.filter((l) => l.event === 'seed.invalid').map((l) => `${l.fields!.part}:${l.fields!.field}`);
    expect(invalid).toEqual(expect.arrayContaining([
      'bufferAccounts:bufferAccounts.1.name', 'bufferAccounts:bufferAccounts.2.apiKey', 'aiProviders:aiProviders.0.kind',
      'routing:routing.0.network', 'routing:routing.1.account', 'search:search.kind', 'aiMonthlyBudgetUsd:aiMonthlyBudgetUsd',
    ]));
    expect(done(lines)).toEqual({ brand: 0, vault: 0, researchTopics: 0, bufferAccounts: 1, routes: 1, aiProviders: 0, search: 0, budget: 0 });
    expect(JSON.stringify(lines)).not.toContain(badKey);
    expect(JSON.stringify(lines)).not.toContain(MAIN_KEY);
    expect(await t.prisma.bufferAccount.count()).toBe(1);
  });

  it('reports a value that is not base64 JSON, and a field that does not belong', async () => {
    const a = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: '!!!not-json!!!' }, a.log, SECRETS);
    expect(a.lines.find((l) => l.event === 'seed.invalid')!.fields).toMatchObject({ part: 'secrets', field: 'SEED_SECRETS_B64' });
    const b = capture();
    await runSeed(t.scope, deps(), { SEED_VAULT: '0', SEED_SECRETS_B64: b64({ bufferAccount: [] }) }, b.log, SECRETS);
    expect(b.lines.some((l) => l.event === 'seed.invalid' && l.fields!.part === 'secrets')).toBe(true);
    expect(await t.prisma.bufferAccount.count()).toBe(0);
  });
});

describe('seed command: --secrets', () => {
  it('imports keys only when the flag is given', async () => {
    const { secretsArg, packArg } = await import('./seed-cli.js');
    expect(secretsArg(['--company', 'a', '--pack', 'brands/demo'])).toBe(false);
    expect(secretsArg(['--company', 'a', '--pack', 'brands/demo', '--secrets'])).toBe(true);
    expect(packArg(['--company', 'a', '--secrets', '--pack', 'brands/demo'])).toBe('brands/demo');
  });
});
