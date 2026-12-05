// Usage rules on vault items and own-look compositions (services/rules.ts): every way a target is made gives it its rule row, a rule
// is read with its target and changed only by an owner or admin, through the validator, audited, and never naming another
// company's calendar entry.
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';
import { forCompany } from './scope.js';
import { seedCompany } from './seed.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { MissingRuleError, rulesFor } from './services/rules.js';
import { createVaultItemFromSystem } from './services/vault.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); });

const LOOKS = '/api/settings/looks';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const fact = (extra: Record<string, unknown> = {}) => ({ kind: 'fact', title: 'Collectors are licensed', body: 'Licensed.', ...extra });
const photo = (extra: Record<string, unknown> = {}) => ({ kind: 'photo', title: 'Shop front', licence: 'own', ...extra });
const DEFAULT_FACT_RULE = { when: 'always', windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [], maxUses: null, minGapDays: 30, maxPerBatch: null, networks: [] };
const DEFAULT_TEMPLATE_RULE = { ...DEFAULT_FACT_RULE, minGapDays: 0 };

async function people() {
  const admin = await t.createUser('admin');
  const owner = await t.createUser('owner');
  const editor = await t.createUser('editor');
  return { admin: t.api(await t.signIn(admin)), owner: t.api(await t.signIn(owner)), editor: t.api(await t.signIn(editor)), adminUser: admin };
}
const entry = (companyId: string, name = 'Open day') => forCompany(t.prisma, companyId).calendarEntry.create({ data: { companyId, origin: 'own', name, kind: 'own', startDate: '2027-06-01' } });
const ruleRow = (vaultItemId: string) => t.db.usageRule.findUnique({ where: { vaultItemId } });
const audits = (action: string) => t.prisma.auditLog.findMany({ where: { action }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });

describe('every target is made with its rule', () => {
  it('a new fact has gap 30 and "always"; a photo main and background; a cut-out element; a screen main', async () => {
    const { editor } = await people();
    const f = (await editor.post('/api/vault', fact())).body.item;
    expect(f.rule).toMatchObject(DEFAULT_FACT_RULE);
    expect(f.placements).toEqual([]);
    expect(await ruleRow(f.id)).toMatchObject(DEFAULT_FACT_RULE);
    const p = (await editor.post('/api/vault', photo())).body.item;
    expect(p.placements).toEqual(['main', 'background']);
    expect(p.rule).toMatchObject({ when: 'always', minGapDays: 30 });
    expect((await editor.post('/api/vault', photo({ role: 'cutout' }))).body.item.placements).toEqual(['element']);
    expect((await editor.post('/api/vault', photo({ role: 'graphic' }))).body.item.placements).toEqual(['element']);
    expect((await editor.post('/api/vault', { kind: 'screen', title: 'App home', licence: 'own' })).body.item.placements).toEqual(['main']);
  });

  it('every creation path leaves no vault item and no own composition without a rule row', async () => {
    const { admin } = await people();
    // the vault: a person's item, an upload, AI research (fact and picture), the seed
    await admin.post('/api/vault', fact());
    const up = (await admin.post('/api/vault', photo())).body.item;
    const form = new FormData();
    form.set('file', new File([new Uint8Array(PNG)], 'shop.png', { type: 'image/png' }));
    expect((await admin.post(`/api/vault/${up.id}/file`, form)).status).toBe(200);
    const found = await createVaultItemFromSystem(t.scope, t.deps, { kind: 'news', title: 'Found by research', sourceUrl: 'https://example.com/a' });
    expect(await ruleRow(found.id)).toMatchObject(DEFAULT_FACT_RULE);
    const foundPicture = await createVaultItemFromSystem(t.scope, t.deps, { kind: 'photo', title: 'Found picture' });
    expect(foundPicture.placements).toEqual(['main', 'background']);
    const other = await t.makeCompany();
    const vaultFile = path.join((await pipelineEngine()).root, 'brands', 'demo', 'vault.json');
    await seedCompany({ prisma: t.prisma, config: t.config, now: t.now, storage: t.storage }, { companyId: other.id }, 'brands/demo', { SEED_BRAND: '0' }, () => {}, { vaultFile });
    expect(await forCompany(t.prisma, other.id).vaultItem.count()).toBeGreaterThan(0);

    // looks: a copy of a shipped look, a copy of an own look, a blank look, a design copied in, a blank design, "Add to my look"
    await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: currentSettings(null) as object } });
    expect((await admin.post(`${LOOKS}/duplicate`, { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).status).toBe(201);
    expect((await admin.post(`${LOOKS}/duplicate`, { source: 'own:mine', slug: 'mine-2', name: 'Mine 2' })).status).toBe(201);
    expect((await admin.post(`${LOOKS}/blank`, { name: 'Blank' })).status).toBe(201);
    const copied = await admin.post(`${LOOKS}/mine/compositions`, { source: 'shipped:retail', kind: 'quote', index: 0 });
    expect(copied.status, JSON.stringify(copied.body)).toBe(201);
    expect((await admin.post(`${LOOKS}/blank/compositions/blank`, { kind: 'statement' })).status).toBe(201);
    const added = await admin.post(`${LOOKS}/add-design`, { source: 'shipped:soft', kind: 'photo', index: 0, copy: true });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body.copied).toBe(true);

    const items = await t.prisma.vaultItem.findMany({ include: { rule: true } });
    const comps = await t.prisma.brandLookComposition.findMany({ include: { rule: true } });
    expect(items.length).toBeGreaterThan(6);
    expect(comps.length).toBeGreaterThan(10);
    expect(items.filter((i) => !i.rule).map((i) => i.title)).toEqual([]);
    expect(comps.filter((c) => !c.rule).map((c) => c.name)).toEqual([]);
    // a rule belongs to its target's company
    expect(items.every((i) => i.rule!.companyId === i.companyId) && comps.every((c) => c.rule!.companyId === c.companyId)).toBe(true);
    // a new own composition: always, no gap
    expect(comps.every((c) => c.rule!.minGapDays === 0 && c.rule!.when === 'always')).toBe(true);
  });

  it('a copied look copies its compositions\' rules', async () => {
    const { admin } = await people();
    const mine = (await admin.post(`${LOOKS}/duplicate`, { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).body.look;
    const first = mine.compositions[0];
    expect(first.rule).toMatchObject(DEFAULT_TEMPLATE_RULE);
    const set = await admin.patch(`${LOOKS}/mine/compositions/${first.id}/rule`, { networks: ['linkedin'], maxPerBatch: 2, maxUses: 9 });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.look.compositions.find((c: { id: string }) => c.id === first.id).rule).toMatchObject({ networks: ['linkedin'], maxPerBatch: 2, maxUses: 9 });
    const copy = (await admin.post(`${LOOKS}/duplicate`, { source: 'own:mine', slug: 'copy', name: 'Copy' })).body.look;
    const twin = copy.compositions.find((c: { kind: string; position: number; id: string }) => c.kind === first.kind && c.position === first.position);
    expect(twin.id).not.toBe(first.id);
    expect(twin.rule).toMatchObject({ networks: ['linkedin'], maxPerBatch: 2, maxUses: 9, minGapDays: 0 });
    // the others keep the default
    expect(copy.compositions.filter((c: { id: string }) => c.id !== twin.id).every((c: { rule: unknown }) => JSON.stringify(c.rule).includes('"maxUses":null'))).toBe(true);
  });

  it('a soft-deleted item keeps its rule and has it again when restored', async () => {
    const { admin } = await people();
    const id = (await admin.post('/api/vault', fact())).body.item.id;
    expect((await admin.patch(`/api/vault/${id}/rule`, { maxUses: 2 })).status).toBe(200);
    expect((await admin.delete(`/api/vault/${id}`)).status).toBe(200);
    expect(await ruleRow(id)).toMatchObject({ maxUses: 2 });
    expect((await admin.post(`/api/vault/${id}/restore`)).body.item.rule).toMatchObject({ maxUses: 2 });
  });
});

describe('changing a vault item\'s rule', () => {
  it('owners and admins change it; editors get 403 and nothing changes', async () => {
    const { admin, owner, editor } = await people();
    const id = (await editor.post('/api/vault', fact())).body.item.id;
    const denied = await editor.patch(`/api/vault/${id}/rule`, { maxUses: 3 });
    expect(denied.status).toBe(403);
    expect(await ruleRow(id)).toMatchObject({ maxUses: null });
    expect((await admin.patch(`/api/vault/${id}/rule`, { maxUses: 3 })).body.item.rule).toMatchObject({ maxUses: 3, minGapDays: 30 });
    // keys left out keep their stored value
    expect((await owner.patch(`/api/vault/${id}/rule`, { minGapDays: 7 })).body.item.rule).toMatchObject({ maxUses: 3, minGapDays: 7 });
  });

  it('refuses a rule the validator refuses, with each problem on its field', async () => {
    const { admin } = await people();
    const id = (await admin.post('/api/vault', fact())).body.item.id;
    const bad = await admin.patch(`/api/vault/${id}/rule`, { when: 'window', maxPerBatch: 2, minGapDays: -1 });
    expect(bad.status).toBe(400);
    expect(bad.body.details.map((d: { path: string }) => d.path).sort()).toEqual(['maxPerBatch', 'minGapDays', 'windowFrom']);
    expect((await admin.patch(`/api/vault/${id}/rule`, ['always'])).status).toBe(400);
    expect((await admin.patch(`/api/vault/${id}/rule`, { surprise: 1 })).status).toBe(400);
    expect(await ruleRow(id)).toMatchObject(DEFAULT_FACT_RULE);
  });

  it('every change leaves an audit row with the changed fields, before and after', async () => {
    const { admin, adminUser } = await people();
    const id = (await admin.post('/api/vault', fact())).body.item.id;
    await admin.patch(`/api/vault/${id}/rule`, { when: 'window', windowUntil: '2027-03-01', networks: ['x'] });
    await admin.patch(`/api/vault/${id}/rule`, { networks: ['x'] }); // no change: no row
    const rows = await audits('rule.update');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: adminUser.id, entity: 'usage_rule', companyId: t.company.id });
    expect(rows[0]!.detail).toMatchObject({
      vaultItem: id, changed: ['when', 'windowUntil', 'networks'],
      before: { when: 'always', windowUntil: null, networks: [] }, after: { when: 'window', windowFrom: null, windowUntil: '2027-03-01', networks: ['x'] },
    });
  });

  it('a window rule makes a fact stale after its last day, not on it', async () => {
    const { admin } = await people();
    const id = (await admin.post('/api/vault', fact())).body.item.id;
    await admin.patch(`/api/vault/${id}/rule`, { when: 'window', windowFrom: '2027-01-01', windowUntil: '2027-01-10' });
    t.setNow(new Date('2027-01-10T23:00:00Z'));
    expect((await admin.get(`/api/vault/${id}`)).body.item).toMatchObject({ stale: false });
    t.setNow(new Date('2027-01-11T00:30:00Z'));
    const after = (await admin.get(`/api/vault/${id}`)).body.item;
    expect(after).toMatchObject({ stale: true });
    expect(after.staleReason).toContain('2027-01-10');
    expect((await admin.get('/api/vault?stale=true')).body.items.map((i: { id: string }) => i.id)).toEqual([id]);
  });

  it('names only the company\'s own calendar entries: another company\'s or a missing one is 404', async () => {
    const { admin } = await people();
    const id = (await admin.post('/api/vault', fact())).body.item.id;
    const mine = await entry(t.company.id);
    const other = await t.makeCompany();
    const theirs = await entry(other.id, 'Their day');
    const foreign = await admin.patch(`/api/vault/${id}/rule`, { when: 'occasions', calendarEntryIds: [mine.id, theirs.id] });
    expect(foreign.status).toBe(404);
    expect(foreign.body.error).toMatch(/not one of your calendar entries/);
    expect((await admin.patch(`/api/vault/${id}/rule`, { when: 'occasions', calendarEntryIds: ['00000000-0000-4000-8000-0000000000ff'] })).status).toBe(404);
    expect(await ruleRow(id)).toMatchObject({ when: 'always', calendarEntryIds: [] });
    // the company's own, in capitals or not, is one entry
    const ok = await admin.patch(`/api/vault/${id}/rule`, { when: 'occasions', calendarEntryIds: [mine.id.toUpperCase(), mine.id] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.item.rule.calendarEntryIds).toEqual([mine.id]);
  });

  it('holds the entries it names while it writes: a removal that has one locked makes the save wait, then refuse', async () => {
    const { admin } = await people();
    const id = (await admin.post('/api/vault', fact())).body.item.id;
    const doomed = await entry(t.company.id, 'Going away');
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    // a removal, as services/calendar.ts does it: the entry locked first, deleted at the end
    const removal = t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM calendar_entries WHERE id = ${doomed.id} FOR UPDATE`;
      locked();
      await held;
      await tx.$executeRaw`DELETE FROM calendar_entries WHERE id = ${doomed.id}`;
    }, { timeout: 20_000 });
    await isLocked;
    let settled = false;
    const save = admin.patch(`/api/vault/${id}/rule`, { when: 'occasions', calendarEntryIds: [doomed.id] }).finally(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false);
    release();
    await removal;
    expect((await save).status).toBe(404);
    expect(await ruleRow(id)).toMatchObject({ when: 'always', calendarEntryIds: [] });
  });

  it('another company\'s item is 404, the same as a missing one, and is left as it was', async () => {
    const { admin } = await people();
    const other = await t.makeCompany({ ownerEmail: 'owner-b@example.test' });
    const theirApi = t.api(await t.asMember(other.owner!, other));
    const theirs = (await theirApi.post('/api/vault', fact())).body.item.id;
    const res = await admin.patch(`/api/vault/${theirs}/rule`, { maxUses: 1 });
    const missing = await admin.patch('/api/vault/00000000-0000-4000-8000-0000000000ff/rule', { maxUses: 1 });
    expect(res.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(res.body.error).toBe(missing.body.error);
    expect(await forCompany(t.prisma, other.id).usageRule.findUnique({ where: { vaultItemId: theirs } })).toMatchObject({ maxUses: null });
    // and a deleted item of one's own is 404 too
    const mine = (await admin.post('/api/vault', fact())).body.item.id;
    await admin.delete(`/api/vault/${mine}`);
    expect((await admin.patch(`/api/vault/${mine}/rule`, { maxUses: 1 })).status).toBe(404);
  });
});

describe('a composition\'s rule', () => {
  it('owners and admins change it (the whole looks family is theirs); editors get 403; another company\'s is 404', async () => {
    const { admin, editor } = await people();
    const look = (await admin.post(`${LOOKS}/duplicate`, { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).body.look;
    const comp = look.compositions[0];
    expect((await editor.patch(`${LOOKS}/mine/compositions/${comp.id}/rule`, { maxUses: 1 })).status).toBe(403);
    const other = await t.makeCompany({ ownerEmail: 'owner-c@example.test' });
    const theirApi = t.api(await t.asMember(other.owner!, other));
    const theirLook = (await theirApi.post(`${LOOKS}/duplicate`, { source: 'shipped:retail', slug: 'mine', name: 'Theirs' })).body.look;
    // their composition under my look's slug, and under their slug (which is mine too, here): not found
    expect((await admin.patch(`${LOOKS}/mine/compositions/${theirLook.compositions[0].id}/rule`, { maxUses: 1 })).status).toBe(404);
    expect((await admin.patch(`${LOOKS}/nope/compositions/${comp.id}/rule`, { maxUses: 1 })).status).toBe(404);
    expect(await forCompany(t.prisma, other.id).usageRule.findUnique({ where: { compositionId: theirLook.compositions[0].id } })).toMatchObject({ maxUses: null });
    const set = await admin.patch(`${LOOKS}/mine/compositions/${comp.id}/rule`, { when: 'occasions', occasionKinds: ['holiday'] });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const row = (await audits('rule.update'))[0]!;
    expect(row.detail).toMatchObject({ look: 'mine', composition: comp.id, changed: ['when', 'occasionKinds'], before: { when: 'always' }, after: { when: 'occasions', occasionKinds: ['holiday'] } });
  });
});

describe('the fields of an item that are rules', () => {
  it('editors set a fact\'s guidance; mustInclude and mustAvoid are owner or admin only; each change is audited', async () => {
    const { admin, editor } = await people();
    const id = (await editor.post('/api/vault', fact())).body.item.id;
    const guided = await editor.patch(`/api/vault/${id}`, { presentation: '  Say it plainly. ', preferredKinds: ['figure'], priority: 'high' });
    expect(guided.status, JSON.stringify(guided.body)).toBe(200);
    expect(guided.body.item).toMatchObject({ presentation: 'Say it plainly.', preferredKinds: ['figure'], priority: 'high' });
    expect((await editor.patch(`/api/vault/${id}`, { mustAvoid: ['guaranteed'] })).status).toBe(403);
    expect((await editor.post('/api/vault', fact({ mustInclude: ['licensed'] }))).status).toBe(403);
    const ruled = await admin.patch(`/api/vault/${id}`, { mustInclude: [' licensed ', 'licensed', ''], mustAvoid: ['guaranteed'] });
    expect(ruled.body.item).toMatchObject({ mustInclude: ['licensed'], mustAvoid: ['guaranteed'] });
    const rows = await audits('vault.update');
    expect(rows.at(-1)!.detail).toMatchObject({ changed: ['mustInclude', 'mustAvoid'], before: { mustInclude: [], mustAvoid: [] }, after: { mustInclude: ['licensed'], mustAvoid: ['guaranteed'] } });
    expect(rows[0]!.detail).toMatchObject({ changed: ['presentation', 'preferredKinds', 'priority'], before: { priority: 'normal' }, after: { priority: 'high' } });
    const bad = await admin.patch(`/api/vault/${id}`, { presentation: 'x'.repeat(501), priority: 'urgent' });
    expect(bad.status).toBe(400);
    expect(bad.body.details.map((d: { path: string }) => d.path).sort()).toEqual(['presentation', 'priority']);
    expect((await admin.patch(`/api/vault/${id}`, { placements: ['main'] })).status).toBe(422);
    // an admin creates a fact with its rule fields
    expect((await admin.post('/api/vault', fact({ mustInclude: ['licensed'] }))).body.item.mustInclude).toEqual(['licensed']);
  });

  it('placements and topics are owner or admin only; an editor may change a picture\'s role only between default placements', async () => {
    const { admin, editor } = await people();
    const id = (await editor.post('/api/vault', photo())).body.item.id;
    expect((await editor.patch(`/api/vault/${id}`, { placements: ['main'] })).status).toBe(403);
    expect((await editor.patch(`/api/vault/${id}`, { topics: ['savings'] })).status).toBe(403);
    expect((await editor.patch(`/api/vault/${id}`, { presentation: 'x' })).status).toBe(422);
    // default to default: allowed, and the placements follow the role
    expect((await editor.patch(`/api/vault/${id}`, { role: 'graphic' })).body.item.placements).toEqual(['element']);
    expect((await editor.patch(`/api/vault/${id}`, { role: 'photo' })).body.item.placements).toEqual(['main', 'background']);
    const set = await admin.patch(`/api/vault/${id}`, { placements: ['main'], topics: ['savings', ' savings '] });
    expect(set.body.item).toMatchObject({ placements: ['main'], topics: ['savings'] });
    // once an admin narrowed it, a role change by an editor would undo that: refused
    expect((await editor.patch(`/api/vault/${id}`, { role: 'cutout' })).status).toBe(403);
    expect((await editor.patch(`/api/vault/${id}`, { kind: 'fact' })).status).toBe(403);
    expect((await admin.patch(`/api/vault/${id}`, { placements: [] })).status).toBe(400);
    expect((await admin.patch(`/api/vault/${id}`, { placements: ['floor'] })).status).toBe(400);
    expect((await t.db.vaultItem.findUniqueOrThrow({ where: { id } })).placements).toEqual(['main']);
  });
});

describe('the rules the checker reads (world)', () => {
  it('gives each fact, picture and composition of the look its rule, and leaves out what is not the company\'s', async () => {
    const { admin } = await people();
    const f = (await admin.post('/api/vault', fact({ mustAvoid: ['guaranteed'] }))).body.item;
    const p = (await admin.post('/api/vault', photo())).body.item;
    const look = (await admin.post(`${LOOKS}/duplicate`, { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).body.look;
    const other = await t.makeCompany();
    const theirs = await forCompany(t.prisma, other.id).vaultItem.create({ data: { companyId: other.id, kind: 'fact', title: 'Theirs', rule: { create: { minGapDays: 30 } } } });
    const w = await rulesFor(t.deps).world(t.scope, { factIds: [f.id, theirs.id, p.id], pictureIds: [p.id], lookRef: 'own:mine' });
    expect([...w.facts.keys()]).toEqual([f.id]);
    expect(w.facts.get(f.id)).toMatchObject({ title: f.title, mustAvoid: ['guaranteed'], rule: DEFAULT_FACT_RULE });
    expect(w.pictures.get(p.id)).toMatchObject({ placements: ['main', 'background'], rule: { minGapDays: 30 } });
    const enabled = look.compositions.filter((c: { enabled: boolean }) => c.enabled);
    expect(w.templates.size).toBe(enabled.length);
    const firstOfKind = enabled.find((c: { kind: string }) => c.kind === 'statement');
    expect(w.templates.get(firstOfKind.id)).toMatchObject({ kind: 'statement', variant: 0, rule: DEFAULT_TEMPLATE_RULE });
    expect((await rulesFor(t.deps).world(t.scope, { lookRef: 'shipped:retail' })).templates.size).toBe(0);
  });

  it('throws for an item or a composition whose rule row was deleted by hand', async () => {
    const { admin } = await people();
    const f = (await admin.post('/api/vault', fact())).body.item;
    await t.db.usageRule.delete({ where: { vaultItemId: f.id } });
    await expect(rulesFor(t.deps).world(t.scope, { factIds: [f.id], lookRef: null })).rejects.toBeInstanceOf(MissingRuleError);
    const look = (await admin.post(`${LOOKS}/duplicate`, { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).body.look;
    await t.db.usageRule.delete({ where: { compositionId: look.compositions[0].id } });
    await expect(rulesFor(t.deps).world(t.scope, { lookRef: 'own:mine' })).rejects.toThrow(/has no usage rule/);
    // the item shows it has none
    expect((await admin.get(`/api/vault/${f.id}`)).body.item.rule).toBeNull();
  });
});
