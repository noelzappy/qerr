// The usage-rules and calendar tables as the baseline migration builds them (prisma/migrations/0001_baseline): the hand-written
// CHECKs on usage_rules, the cascades from a rule's target, the calendar link a post keeps, and the composite keys that hold every
// link inside one company. Straight against Postgres: no route, no service.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dbFor, forCompany } from './scope.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

// Rows are made and deleted through the company scope, as the app does; only the raw inserts below go round it.
const db = (companyId: string) => dbFor(t.deps, { companyId });
const fact = (companyId: string) => db(companyId).vaultItem.create({ data: { companyId, kind: 'fact', title: 'F', body: 'B' } });
async function composition(companyId: string) {
  const look = await db(companyId).brandLook.create({ data: { companyId, slug: `l-${Math.random().toString(36).slice(2, 8)}`, name: 'l', definition: {}, origin: 'shipped:swiss', engineSchema: 1 } });
  return db(companyId).brandLookComposition.create({ data: { companyId, lookId: look.id, kind: 'statement', name: 'c', definition: {} } });
}
const entry = (companyId: string, name = 'Open day') => db(companyId).calendarEntry.create({ data: { companyId, origin: 'own', name, kind: 'own', startDate: '2027-03-01' } });
async function post(companyId: string, calendarEntryId: string | null) {
  const owner = await t.createUser('editor', { company: null });
  const batch = await db(companyId).batch.create({ data: { companyId, name: `b-${Math.random().toString(36).slice(2, 8)}`, title: 'b', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: [], ownerId: owner.id } });
  return db(companyId).post.create({ data: { companyId, batchId: batch.id, postKey: 'p', position: 0, title: 'p', date: '2027-03-01', time: '09:00', caption: 'c', calendarEntryId } });
}
// A raw insert, so the database's own constraints are what is tested (Prisma's types would refuse some of these first).
const insertRule = (companyId: string, vaultItemId: string | null, compositionId: string | null, extra: { when?: string; minGapDays?: number; maxPerBatch?: number } = {}) =>
  t.prisma.$executeRaw`INSERT INTO "usage_rules" ("id", "companyId", "vaultItemId", "compositionId", "when", "minGapDays", "maxPerBatch", "calendarEntryIds", "occasionKinds", "networks", "updatedAt")
    VALUES (gen_random_uuid(), ${companyId}, ${vaultItemId}, ${compositionId}, ${extra.when ?? 'always'}, ${extra.minGapDays ?? 30}, ${extra.maxPerBatch ?? null}::int, '{}', '{}', '{}', now())`;

describe('usage_rules', () => {
  it('holds exactly one target: a vault item or a composition, never both, never neither', async () => {
    const item = await fact(t.company.id);
    const comp = await composition(t.company.id);
    await expect(insertRule(t.company.id, item.id, comp.id)).rejects.toThrow(/usage_rules_one_target_check/);
    await expect(insertRule(t.company.id, null, null)).rejects.toThrow(/usage_rules_one_target_check/);
    expect(await t.prisma.usageRule.count()).toBe(0);
    await insertRule(t.company.id, item.id, null);
    await insertRule(t.company.id, null, comp.id, { minGapDays: 0 });
    expect(await t.prisma.usageRule.count()).toBe(2);
  });

  it('refuses an unknown "when" and a negative gap, and a second rule for one target', async () => {
    const item = await fact(t.company.id);
    await expect(insertRule(t.company.id, item.id, null, { when: 'sometimes' })).rejects.toThrow(/usage_rules_when_check/);
    await expect(insertRule(t.company.id, item.id, null, { minGapDays: -1 })).rejects.toThrow(/usage_rules_minGapDays_check/);
    await insertRule(t.company.id, item.id, null);
    await expect(insertRule(t.company.id, item.id, null)).rejects.toThrow(/unique/i);
  });

  it('sets a most-per-batch only on a template\'s rule', async () => {
    const item = await fact(t.company.id);
    const comp = await composition(t.company.id);
    await expect(insertRule(t.company.id, item.id, null, { maxPerBatch: 2 })).rejects.toThrow(/usage_rules_maxPerBatch_check/);
    await insertRule(t.company.id, null, comp.id, { minGapDays: 0, maxPerBatch: 2 });
    expect(await t.prisma.usageRule.count({ where: { maxPerBatch: 2 } })).toBe(1);
  });

  it('goes with its target: deleting a vault item or a composition deletes its rule', async () => {
    const item = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'F', rule: { create: { minGapDays: 30 } } }, include: { rule: true } });
    expect(item.rule).toMatchObject({ companyId: t.company.id, vaultItemId: item.id, when: 'always', minGapDays: 30, maxUses: null, networks: [] });
    const comp = await composition(t.company.id);
    await t.db.usageRule.create({ data: { companyId: t.company.id, compositionId: comp.id, minGapDays: 0 } });
    await t.db.vaultItem.delete({ where: { id: item.id } });
    expect(await t.prisma.usageRule.count({ where: { vaultItemId: item.id } })).toBe(0);
    await t.db.brandLookComposition.delete({ where: { id: comp.id } });
    expect(await t.prisma.usageRule.count()).toBe(0);
  });

  it('never links a rule of one company to another company\'s item or composition', async () => {
    const b = await t.makeCompany();
    const itemB = await fact(b.id);
    const compB = await composition(b.id);
    await expect(insertRule(t.company.id, itemB.id, null)).rejects.toThrow(/usage_rules_vaultItemId_companyId_fkey/);
    await expect(insertRule(t.company.id, null, compB.id)).rejects.toThrow(/usage_rules_compositionId_companyId_fkey/);
  });

  it('is made with its item through a company scope, taking the item\'s company', async () => {
    const db = forCompany(t.prisma, t.company.id);
    const item = await db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'F', rule: { create: { minGapDays: 30 } } }, include: { rule: true } });
    expect(item.rule?.companyId).toBe(t.company.id);
  });
});

describe('calendar_entries', () => {
  it('keeps a post when its calendar entry is deleted, clearing only the link', async () => {
    const e = await entry(t.company.id);
    const p = await post(t.company.id, e.id);
    expect(p.calendarEntryId).toBe(e.id);
    await t.db.calendarEntry.delete({ where: { id: e.id } });
    expect(await t.prisma.post.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ calendarEntryId: null, companyId: t.company.id });
  });

  it('never links a post to another company\'s entry', async () => {
    const b = await t.makeCompany();
    const eB = await entry(b.id);
    await expect(post(t.company.id, eB.id)).rejects.toThrow();
    expect(await t.prisma.post.count({ where: { calendarEntryId: eB.id } })).toBe(0);
  });

  it('holds a catalogue occasion once per company', async () => {
    const b = await t.makeCompany();
    const xmas = (companyId: string) => db(companyId).calendarEntry.create({ data: { companyId, origin: 'catalogue', catalogueId: 'christmas', country: 'GB', name: 'Christmas Day', kind: 'holiday' } });
    await xmas(t.company.id);
    await xmas(b.id);
    await expect(xmas(t.company.id)).rejects.toThrow();
    // own entries carry no catalogue id, and any number of them may
    await entry(t.company.id, 'One');
    await entry(t.company.id, 'Two');
    expect(await t.prisma.calendarEntry.count({ where: { companyId: t.company.id } })).toBe(3);
  });
});
