// The company boundary: forCompany sees and changes only its own company's rows, whatever the query forgets or asks for.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from 'hono';
import type { AppEnv, Deps } from './deps.js';
import { COMPANY_MODELS, ScopeError, forCompany, scopeArgs, scopedDeps, storageOf } from './scope.js';
import { postView } from './services/post-view.js';
import { createMemoryStorage } from './storage/memory.js';
import { createTestApp, type TestApp, type TestCompany, type TestUser } from './testing.js';
import { seedBatch } from './testing-batches.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.join(here, '../../prisma/schema.prisma'), 'utf8');

describe('COMPANY_MODELS', () => {
  it('names exactly the models of the schema that carry companyId', () => {
    const withCompany = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)]
      .filter((m) => /^\s+companyId\s/m.test(m[2]!))
      .map((m) => m[1]!)
      // the staff app's own log names the company it acted on; staff work across companies, so it is not company-owned
      .filter((m) => m !== 'StaffAuditLog')
      .sort();
    expect(withCompany.length).toBeGreaterThan(10);
    expect([...COMPANY_MODELS].sort()).toEqual(withCompany);
  });
});

describe('storage through a company scope', () => {
  const mine = { companyId: 'company-a' }, theirs = 'company-b/vault/x/file.png', own = 'company-a/vault/x/file.png';
  const fresh = async () => {
    const storage = createMemoryStorage();
    await storage.putObject(own, Buffer.from('a'), 'image/png');
    await storage.putObject(theirs, Buffer.from('b'), 'image/png');
    return storage;
  };

  it('storageOf reads, writes, signs and deletes only the company\'s own keys', async () => {
    const storage = await fresh();
    const s = storageOf({ storage }, mine);
    expect((await s.getObject(own)).toString()).toBe('a');
    await expect(s.getObject(theirs)).rejects.toMatchObject({ code: 'not_found' });
    await expect(s.presignGet(theirs, 60)).rejects.toMatchObject({ code: 'not_found' });
    await expect(s.putObject(theirs, Buffer.from('c'), 'image/png')).rejects.toMatchObject({ code: 'not_found' });
    await expect(s.deleteObject(theirs)).rejects.toMatchObject({ code: 'not_found' });
    expect(storage.objects.get(theirs)?.body.toString()).toBe('b');
  });

  it('scopedDeps hands out the company\'s storage, not the bare one', async () => {
    const storage = await fresh();
    const c = { get: (k: string) => (k === 'member' ? { companyId: mine.companyId } : undefined) } as unknown as Context<AppEnv>;
    const d = scopedDeps(c, { storage, prisma: { $extends: () => ({}) } } as unknown as Deps);
    expect(d.scope).toEqual(mine);
    expect((await d.storage.getObject(own)).toString()).toBe('a');
    await expect(d.storage.getObject(theirs)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a post view signs no link to another company\'s file', async () => {
    const storage = await fresh();
    const post = { media: [{ rel: 'a.png', key: own, sha256: 'x', contentType: 'image/png' }, { rel: 'b.png', key: theirs, sha256: 'y', contentType: 'image/png' }], designAlt: null } as never;
    const view = await postView(storageOf({ storage }, mine), post) as unknown as { media: Array<{ rel: string; url: string | null }> };
    expect(view.media.find((m) => m.rel === 'a.png')?.url).toBeTruthy();
    expect(view.media.find((m) => m.rel === 'b.png')?.url).toBeNull();
  });
});

describe('scopeArgs', () => {
  const A = 'company-a';
  const B = 'company-b';

  it.each(COMPANY_MODELS.map((m) => [m]))('%s: adds companyId to every where and every create, and refuses another company', (model) => {
    for (const op of ['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'delete', 'deleteMany']) {
      expect(scopeArgs(model, op, { where: { id: 'x' } }, A).where).toEqual({ id: 'x', companyId: A });
      expect(scopeArgs(model, op, undefined, A).where).toEqual({ companyId: A });
      expect(() => scopeArgs(model, op, { where: { companyId: B } }, A)).toThrow(ScopeError);
    }
    for (const op of ['update', 'updateMany', 'updateManyAndReturn']) {
      expect(scopeArgs(model, op, { where: { id: 'x' }, data: { name: 'n' } }, A)).toEqual({ where: { id: 'x', companyId: A }, data: { name: 'n' } });
      expect(() => scopeArgs(model, op, { where: { id: 'x' }, data: { companyId: B } }, A)).toThrow(ScopeError);
      expect(() => scopeArgs(model, op, { where: { id: 'x' }, data: { company: { connect: { id: B } } } }, A)).toThrow(ScopeError);
    }
    expect(scopeArgs(model, 'create', { data: { name: 'n' } }, A).data).toEqual({ name: 'n', companyId: A });
    expect(scopeArgs(model, 'createMany', { data: [{ name: 'n' }, { name: 'm', companyId: A }] }, A).data).toEqual([{ name: 'n', companyId: A }, { name: 'm', companyId: A }]);
    expect(() => scopeArgs(model, 'create', { data: { companyId: B } }, A)).toThrow(ScopeError);
    expect(() => scopeArgs(model, 'createMany', { data: [{ name: 'n' }, { companyId: B }] }, A)).toThrow(ScopeError);
    expect(() => scopeArgs(model, 'create', { data: { company: { connect: { id: A } } } }, A)).toThrow(ScopeError);
    const up = scopeArgs(model, 'upsert', { where: { id: 'x' }, create: { name: 'n' }, update: { name: 'm' } }, A);
    expect(up).toEqual({ where: { id: 'x', companyId: A }, create: { name: 'n', companyId: A }, update: { name: 'm' } });
    expect(() => scopeArgs(model, 'upsert', { where: { id: 'x' }, create: { companyId: B }, update: {} }, A)).toThrow(ScopeError);
    expect(() => scopeArgs(model, 'upsert', { where: { id: 'x' }, create: {}, update: { companyId: B } }, A)).toThrow(ScopeError);
    expect(() => scopeArgs(model, 'somethingNew', {}, A)).toThrow(ScopeError);
  });

  it('needs a company id', () => {
    expect(() => forCompany(t.prisma, '')).toThrow(ScopeError);
  });
});

describe('forCompany against the database', () => {
  let a: TestCompany;
  let b: TestCompany;
  let user: TestUser;
  let batchA: string;
  let batchB: string;
  let postB: string;

  beforeEach(async () => {
    a = t.company;
    b = await t.makeCompany();
    user = await t.createUser('admin');
    await t.addMember(b, user, 'admin');
    batchA = (await seedBatch(t, user, { name: 'same-name', posts: [{ key: 'a1', images: [] }] })).batch.id;
    const dbB = forCompany(t.prisma, b.id);
    batchB = (await dbB.batch.create({ data: { companyId: b.id, name: 'same-name', title: 'B', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['x'], ownerId: user.id } })).id;
    postB = (await dbB.post.create({ data: { companyId: b.id, batchId: batchB, postKey: 'b1', position: 0, title: 'B post', date: '2027-06-01', time: '09:00', caption: 'B' } })).id;
    await dbB.companySetting.create({ data: { companyId: b.id, key: 'monthlyBudgetUsd', value: 7 } });
    await dbB.auditLog.create({ data: { companyId: b.id, action: 'test.b' } });
  });

  it('reads only its own rows, by id, by filter and in aggregates', async () => {
    const db = forCompany(t.prisma, a.id);
    expect(await db.batch.findUnique({ where: { id: batchB } })).toBeNull();
    expect(await db.batch.findFirst({ where: { id: batchB } })).toBeNull();
    await expect(db.batch.findUniqueOrThrow({ where: { id: batchB } })).rejects.toThrow();
    await expect(db.post.findFirstOrThrow({ where: { id: postB } })).rejects.toThrow();
    expect((await db.batch.findMany()).map((x) => x.id)).toEqual([batchA]);
    expect(await db.post.count()).toBe(1);
    expect((await db.post.aggregate({ _count: { _all: true } }))._count._all).toBe(1);
    expect(await db.batch.groupBy({ by: ['companyId'], _count: { _all: true } })).toEqual([{ companyId: a.id, _count: { _all: 1 } }]);
    expect(await db.companySetting.findMany()).toEqual([]);
    expect(await db.auditLog.findMany({ where: { action: 'test.b' } })).toEqual([]);
    // the same name lives in both companies
    expect((await db.batch.findUniqueOrThrow({ where: { companyId_name: { companyId: a.id, name: 'same-name' } } })).id).toBe(batchA);
  });

  it('refuses a where that names another company', async () => {
    const db = forCompany(t.prisma, a.id);
    await expect(db.batch.findUnique({ where: { companyId_name: { companyId: b.id, name: 'same-name' } } })).resolves.toBeNull();
    await expect(db.batch.findMany({ where: { companyId: b.id } })).rejects.toThrow(ScopeError);
  });

  it('changes and deletes only its own rows', async () => {
    const db = forCompany(t.prisma, a.id);
    await expect(db.batch.update({ where: { id: batchB }, data: { title: 'hijacked' } })).rejects.toThrow();
    expect((await db.post.updateMany({ data: { title: 'mine' } })).count).toBe(1);
    await expect(db.post.delete({ where: { id: postB } })).rejects.toThrow();
    expect((await db.companySetting.deleteMany()).count).toBe(0);
    await db.batch.upsert({ where: { id: batchB }, create: { companyId: a.id, name: 'new', title: 'A', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: [], ownerId: user.id }, update: { title: 'hijacked' } });
    const bRow = await t.prisma.batch.findUniqueOrThrow({ where: { id: batchB } });
    expect(bRow.title).toBe('B');
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: postB } })).title).toBe('B post');
    expect(await t.prisma.companySetting.count({ where: { companyId: b.id } })).toBe(1);
    expect(await t.prisma.batch.count({ where: { companyId: a.id } })).toBe(2);
  });

  it('refuses a create or update that names another company', async () => {
    const db = forCompany(t.prisma, a.id);
    await expect(db.batch.create({ data: { companyId: b.id, name: 'x', title: 'x', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: [], ownerId: user.id } })).rejects.toThrow(ScopeError);
    await expect(db.batch.update({ where: { id: batchA }, data: { companyId: b.id } })).rejects.toThrow(ScopeError);
    expect(await t.prisma.batch.count({ where: { companyId: b.id } })).toBe(1);
  });

  it('cannot hang a post of its own on another company\'s batch: the composite key refuses it', async () => {
    const db = forCompany(t.prisma, a.id);
    await expect(db.post.create({ data: { companyId: a.id, batchId: batchB, postKey: 'x', position: 1, title: 'x', date: '2027-06-01', time: '09:00', caption: 'x' } })).rejects.toThrow();
    expect(await t.prisma.post.count({ where: { batchId: batchB } })).toBe(1);
  });

  it('stays scoped inside a transaction', async () => {
    const db = forCompany(t.prisma, a.id);
    const [mine, all] = await db.$transaction([db.batch.findMany(), db.post.count()]);
    expect(mine.map((x) => x.id)).toEqual([batchA]);
    expect(all).toBe(1);
    const inside = await db.$transaction(async (tx) => tx.batch.findMany());
    expect(inside.map((x) => x.id)).toEqual([batchA]);
  });
});

// One row of every company model in each of two companies, made through that company's scoped client; then every operation
// through A's client against B's row misses and leaves it as it was, and the same operation on A's own row works.
type Row = Record<string, unknown>;
type Delegate = Record<string, (args?: unknown) => Promise<unknown>>;
interface ModelCase { create: (db: ReturnType<typeof forCompany>, rows: Record<string, Row>, user: string, companyId: string) => Promise<Row>; key: (row: Row) => Row; change: Row }
const tag = () => Math.random().toString(36).slice(2, 10);
const CASES: Record<string, ModelCase> = {
  Membership: { create: (db, _r, user, companyId) => db.membership.create({ data: { companyId, userId: user, role: 'editor' } }), key: (r) => ({ id: r.id }), change: { role: 'admin' } },
  Invite: { create: (db, _r, _u, companyId) => db.invite.create({ data: { companyId, email: `${tag()}@example.test`, role: 'editor', tokenHash: tag(), expiresAt: new Date(Date.now() + 86_400_000) } }), key: (r) => ({ tokenHash: r.tokenHash }), change: { email: 'changed@example.test' } },
  AuditLog: { create: (db, _r, _u, companyId) => db.auditLog.create({ data: { companyId, action: 'test.row' } }), key: (r) => ({ id: r.id }), change: { action: 'test.changed' } },
  CompanySetting: { create: (db, _r, _u, companyId) => db.companySetting.create({ data: { companyId, key: 'k', value: 1 } }), key: (r) => ({ companyId_key: { companyId: r.companyId, key: 'k' } }), change: { value: 2 } },
  BufferAccount: { create: (db, _r, _u, companyId) => db.bufferAccount.create({ data: { companyId, name: 'main', keyCipher: 'x', keyVersion: 1, keyLast4: '0000' } }), key: (r) => ({ id: r.id }), change: { keyLast4: '9999' } },
  ChannelRoute: { create: (db, rows, _u, companyId) => db.channelRoute.create({ data: { companyId, network: 'x', accountId: rows.BufferAccount!.id as string, channelId: 'c' } }), key: (r) => ({ companyId_network: { companyId: r.companyId, network: 'x' } }), change: { channelId: 'changed' } },
  AiProvider: { create: (db, _r, _u, companyId) => db.aiProvider.create({ data: { companyId, name: 'p', kind: 'anthropic', baseUrl: 'https://example.invalid', model: 'm', keyCipher: 'x', keyVersion: 1, keyLast4: '0000', tasks: ['draft'] } }), key: (r) => ({ id: r.id }), change: { name: 'changed' } },
  AiCall: { create: (db, _r, _u, companyId) => db.aiCall.create({ data: { companyId } }), key: (r) => ({ id: r.id }), change: { model: 'changed' } },
  SearchSetting: { create: (db, _r, _u, companyId) => db.searchSetting.create({ data: { companyId, kind: 'brave', keyCipher: 'x', keyVersion: 1, keyLast4: '0000' } }), key: (r) => ({ companyId: r.companyId }), change: { keyLast4: '9999' } },
  VaultItem: { create: (db, _r, _u, companyId) => db.vaultItem.create({ data: { companyId, kind: 'fact', title: 'f', tags: [] } }), key: (r) => ({ id: r.id }), change: { title: 'changed' } },
  Batch: { create: (db, _r, user, companyId) => db.batch.create({ data: { companyId, name: 'b', title: 'b', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: [], ownerId: user } }), key: (r) => ({ companyId_name: { companyId: r.companyId, name: 'b' } }), change: { title: 'changed' } },
  BrandSeries: { create: (db, _r, _u, companyId) => db.brandSeries.create({ data: { companyId, slug: 's', name: 's', kind: 'statement', variants: [], cadence: 'weekly' } }), key: (r) => ({ companyId_slug: { companyId: r.companyId, slug: 's' } }), change: { name: 'changed' } },
  CalendarEntry: { create: (db, _r, _u, companyId) => db.calendarEntry.create({ data: { companyId, origin: 'own', name: 'e', kind: 'own', startDate: '2027-06-01' } }), key: (r) => ({ id: r.id }), change: { name: 'changed' } },
  Post: { create: (db, rows, _u, companyId) => db.post.create({ data: { companyId, batchId: rows.Batch!.id as string, seriesId: rows.BrandSeries!.id as string, calendarEntryId: rows.CalendarEntry!.id as string, postKey: 'p', position: 0, title: 'p', date: '2027-06-01', time: '09:00', caption: 'c', sources: [], warnings: [] } }), key: (r) => ({ id: r.id }), change: { title: 'changed' } },
  Delivery: { create: (db, rows, _u, companyId) => db.delivery.create({ data: { companyId, postId: rows.Post!.id as string, network: 'x', account: 'main', channelId: 'c', mode: 'draft', status: 'sent', hash: 'h', dueAt: new Date() } }), key: (r) => ({ postId_network: { postId: r.postId, network: 'x' } }), change: { channelId: 'changed' } },
  ActivityRun: { create: (db, rows, _u, companyId) => db.activityRun.create({ data: { companyId, kind: 'render-post', title: 'r', batchId: rows.Batch!.id as string, postId: rows.Post!.id as string } }), key: (r) => ({ id: r.id }), change: { title: 'changed' } },
  BrandProfile: { create: (db, _r, _u, companyId) => db.brandProfile.create({ data: { companyId, settings: {} } }), key: (r) => ({ companyId: r.companyId }), change: { settings: { changed: true } } },
  DesignReference: { create: (db, _r, _u, companyId) => db.designReference.create({ data: { companyId, fileKey: `${companyId}/brand/${tag()}`, fileName: 'r.png', contentType: 'image/png', size: 1 } }), key: (r) => ({ id: r.id }), change: { fileName: 'changed.png' } },
  BrandLook: { create: (db, _r, _u, companyId) => db.brandLook.create({ data: { companyId, slug: 'l', name: 'l', definition: {}, origin: 'starter', engineSchema: 1 } }), key: (r) => ({ companyId_slug: { companyId: r.companyId, slug: 'l' } }), change: { name: 'changed' } },
  BrandLookComposition: { create: (db, rows, _u, companyId) => db.brandLookComposition.create({ data: { companyId, lookId: rows.BrandLook!.id as string, kind: 'statement', name: 'c', definition: {} } }), key: (r) => ({ id: r.id }), change: { name: 'changed' } },
  UsageRule: { create: (db, rows, _u, companyId) => db.usageRule.create({ data: { companyId, vaultItemId: rows.VaultItem!.id as string, minGapDays: 30 } }), key: (r) => ({ vaultItemId: r.vaultItemId }), change: { minGapDays: 7 } },
};
// parents before children
const ORDER = ['Membership', 'Invite', 'AuditLog', 'CompanySetting', 'BufferAccount', 'ChannelRoute', 'AiProvider', 'AiCall', 'SearchSetting', 'VaultItem',
  'Batch', 'BrandSeries', 'CalendarEntry', 'Post', 'Delivery', 'ActivityRun', 'BrandProfile', 'DesignReference', 'BrandLook', 'BrandLookComposition', 'UsageRule'];
const delegate = (client: unknown, model: string) => (client as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]!;
// A miss through the wrong company: nothing found, or refused outright (a key that names the other company).
async function misses(p: Promise<unknown>): Promise<void> {
  try {
    expect(await p).toBeNull();
  } catch (e) {
    if ((e as { name?: string }).name === 'AssertionError') throw e;
    expect((e as Error).name === 'ScopeError' || (e as { code?: string }).code === 'P2025', String(e)).toBe(true);
  }
}

describe('forCompany on every company model, against the database', () => {
  it('covers every model', () => {
    expect([...ORDER].sort()).toEqual([...COMPANY_MODELS].sort());
  });

  it.each(ORDER.map((m) => [m]))('%s: made, found by its unique key, changed and deleted in its own company only', async (model) => {
    const a = t.company;
    const b = await t.makeCompany();
    const user = await t.createUser('editor', { company: null });
    const dbA = forCompany(t.prisma, a.id);
    const dbB = forCompany(t.prisma, b.id);
    const rowsA: Record<string, Row> = {};
    const rowsB: Record<string, Row> = {};
    for (const m of ORDER.slice(0, ORDER.indexOf(model) + 1)) {
      if (m === 'Membership' && m !== model) continue;
      rowsA[m] = await CASES[m]!.create(dbA, rowsA, user.id, a.id);
      rowsB[m] = await CASES[m]!.create(dbB, rowsB, user.id, b.id);
    }
    const c = CASES[model]!;
    const inA = delegate(dbA, model);
    const raw = delegate(t.prisma, model);
    const keyA = c.key(rowsA[model]!), keyB = c.key(rowsB[model]!);
    const before = await raw.findUnique!({ where: keyB });
    expect(before).toBeTruthy();

    // reads
    expect(await inA.findUnique!({ where: keyA })).toMatchObject({ companyId: a.id });
    await misses(inA.findUnique!({ where: keyB }));
    await misses(inA.findFirst!({ where: keyB.id ? { id: keyB.id } : { companyId: b.id } }));
    expect(((await inA.findMany!()) as Row[]).every((r) => r.companyId === a.id)).toBe(true);
    expect(await inA.count!()).toBe(((await inA.findMany!()) as Row[]).length);

    // writes on the other company's row miss and change nothing
    await misses(inA.update!({ where: keyB, data: c.change }));
    expect(((await inA.updateMany!({ where: keyB.id ? { id: keyB.id } : {}, data: c.change })) as { count: number }).count).toBeLessThanOrEqual(1);
    await misses(inA.delete!({ where: keyB }));
    expect(await raw.findUnique!({ where: keyB })).toEqual(before);

    // and on its own row they work
    expect(await inA.update!({ where: keyA, data: c.change })).toMatchObject(c.change);
    await inA.delete!({ where: keyA });
    expect(await raw.findUnique!({ where: keyA })).toBeNull();
    expect(await raw.findUnique!({ where: keyB })).toEqual(before);
  });
});

describe('relation writes through a company scope', () => {
  async function two() {
    const a = t.company, b = await t.makeCompany();
    const user = await t.createUser('editor', { company: null });
    const dbA = forCompany(t.prisma, a.id), dbB = forCompany(t.prisma, b.id);
    const rowsA: Record<string, Row> = {}, rowsB: Record<string, Row> = {};
    for (const m of ['BufferAccount', 'VaultItem', 'Batch', 'BrandSeries', 'CalendarEntry', 'Post', 'BrandLook', 'BrandLookComposition']) {
      rowsA[m] = await CASES[m]!.create(dbA, rowsA, user.id, a.id);
      rowsB[m] = await CASES[m]!.create(dbB, rowsB, user.id, b.id);
    }
    return { a, b, user, dbA, dbB, rowsA, rowsB };
  }

  it('refuses a connect that would move a post onto another company\'s batch, and leaves both as they were', async () => {
    const { b, dbA, rowsA, rowsB } = await two();
    await expect(dbA.post.update({ where: { id: rowsA.Post!.id as string }, data: { batch: { connect: { id: rowsB.Batch!.id as string } } } })).rejects.toThrow(ScopeError);
    await expect(dbA.post.update({ where: { id: rowsA.Post!.id as string }, data: { series: { connect: { id: rowsB.BrandSeries!.id as string } } } })).rejects.toThrow(ScopeError);
    await expect(dbA.post.update({ where: { id: rowsA.Post!.id as string }, data: { series: { disconnect: true } } })).rejects.toThrow(ScopeError);
    expect(await t.prisma.post.count({ where: { companyId: b.id } })).toBe(1);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: rowsA.Post!.id as string } })).companyId).toBe(t.company.id);
  });

  it('refuses connectOrCreate, nested creates that name a company, and nested writes from a model outside the companies', async () => {
    const { b, user, dbA, rowsA, rowsB } = await two();
    await expect(dbA.channelRoute.create({ data: { network: 'x', channelId: 'c', account: { connectOrCreate: { where: { id: rowsB.BufferAccount!.id as string }, create: { name: 'n', keyCipher: 'x', keyVersion: 1, keyLast4: '0', company: { connect: { id: b.id } } } } } } as never })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.update({ where: { id: rowsA.Batch!.id as string }, data: { activityRuns: { create: { companyId: b.id, kind: 'k', title: 't' } } } as never })).rejects.toThrow(ScopeError);
    await expect(dbA.brandLook.update({ where: { id: rowsA.BrandLook!.id as string }, data: { compositions: { create: { companyId: b.id, kind: 'statement', name: 'c', definition: {} } } } as never })).rejects.toThrow(ScopeError);
    await expect(dbA.user.update({ where: { id: user.id }, data: { memberships: { create: { companyId: b.id, role: 'owner' } } } })).rejects.toThrow(ScopeError);
    expect(await t.prisma.membership.count({ where: { userId: user.id } })).toBe(0);
    expect(await t.prisma.activityRun.count({ where: { companyId: b.id } })).toBe(0);
  });

  it('refuses a nested write that reaches company rows through a model outside the companies (a batch\'s owner)', async () => {
    const { b, user, dbA, rowsA, rowsB } = await two();
    const batch = rowsA.Batch!.id as string;
    await expect(dbA.batch.update({ where: { id: batch }, data: { owner: { update: { memberships: { create: { companyId: b.id, role: 'owner' } } } } } as never })).rejects.toThrow(ScopeError);
    expect(await t.prisma.membership.count({ where: { userId: user.id, companyId: b.id } })).toBe(0);
    await expect(dbA.batch.update({ where: { id: batch }, data: { owner: { update: { batches: { connect: { id: rowsB.Batch!.id as string } } } } } as never })).rejects.toThrow(ScopeError);
    expect((await t.prisma.batch.findUniqueOrThrow({ where: { id: rowsB.Batch!.id as string } })).companyId).toBe(b.id);
    await t.prisma.membership.createMany({ data: [{ userId: user.id, companyId: b.id, role: 'editor' }, { userId: user.id, companyId: t.company.id, role: 'editor' }] });
    await expect(dbA.membership.update({ where: { userId_companyId: { userId: user.id, companyId: t.company.id } }, data: { user: { update: { memberships: { deleteMany: {} } } } } as never })).rejects.toThrow(ScopeError);
    expect(await t.prisma.membership.count({ where: { userId: user.id, companyId: b.id } })).toBe(1);
    // Deeper and in other shapes: upsert, a to-one { where, data } update, connectOrCreate, and an operation the walk does not know.
    await expect(dbA.batch.update({ where: { id: batch }, data: { owner: { upsert: { create: { email: 'x@example.test', name: 'x' }, update: { memberships: { deleteMany: {} } } } } } as never })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.update({ where: { id: batch }, data: { owner: { update: { where: { id: user.id }, data: { batches: { deleteMany: {} } } } } } as never })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.update({ where: { id: batch }, data: { owner: { connectOrCreate: { where: { id: user.id }, create: { email: 'y@example.test', name: 'y', memberships: { create: { companyId: b.id, role: 'owner' } } } } } } as never })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.update({ where: { id: batch }, data: { owner: { somethingNew: {} } } as never })).rejects.toThrow(ScopeError);
    expect(await t.prisma.batch.count({ where: { companyId: b.id } })).toBe(1);
  });

  it('writes a relation to a user only by connect or the scalar id: no nested update, delete or other write of the user', async () => {
    const { a, user, dbA, rowsA } = await two();
    const other = await t.createUser('editor', { company: null });
    await t.prisma.membership.create({ data: { userId: other.id, companyId: (await t.makeCompany()).id, role: 'owner' } });
    const invite = await t.prisma.invite.create({ data: { companyId: a.id, email: 'i@example.test', role: 'editor', tokenHash: 'h'.repeat(64), expiresAt: new Date(Date.now() + 86_400_000), createdById: other.id } });
    await expect(dbA.invite.update({ where: { id: invite.id }, data: { createdBy: { delete: true } } } as never)).rejects.toThrow(ScopeError);
    await expect(dbA.invite.update({ where: { id: invite.id }, data: { createdBy: { update: { disabled: true } } } } as never)).rejects.toThrow(ScopeError);
    for (const write of [{ upsert: { create: { email: 'z@example.test', name: 'z' }, update: { name: 'z' } } }, { disconnect: true }, { connectOrCreate: { where: { id: other.id }, create: { email: 'z@example.test', name: 'z' } } }, { create: { email: 'z@example.test', name: 'z' } }]) {
      await expect(dbA.invite.update({ where: { id: invite.id }, data: { createdBy: write } } as never)).rejects.toThrow(ScopeError);
    }
    await expect(dbA.batch.update({ where: { id: rowsA.Batch!.id as string }, data: { owner: { update: { name: 'Renamed' } } } })).rejects.toThrow(ScopeError);
    const after = await t.prisma.user.findUniqueOrThrow({ where: { id: other.id } });
    expect(after.disabled).toBe(false);
    expect(await t.prisma.membership.count({ where: { userId: other.id } })).toBe(1);
    // The link itself still moves, by connect or by the scalar id.
    await dbA.invite.update({ where: { id: invite.id }, data: { createdBy: { connect: { id: user.id } } } as never });
    await dbA.batch.update({ where: { id: rowsA.Batch!.id as string }, data: { ownerId: other.id } });
    expect((await t.prisma.invite.findUniqueOrThrow({ where: { id: invite.id } })).createdById).toBe(user.id);
  });

  it('refuses a read that goes from a model outside the companies back into company rows', async () => {
    const { b, user, dbA, rowsA } = await two();
    await t.prisma.membership.create({ data: { userId: user.id, companyId: b.id, role: 'editor' } });
    const batch = rowsA.Batch!.id as string;
    await expect(dbA.batch.findUnique({ where: { id: batch }, include: { owner: { include: { memberships: true, batches: true } } } })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.findUnique({ where: { id: batch }, select: { owner: { select: { batches: { select: { id: true } } } } } })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.findUnique({ where: { id: batch }, include: { owner: { select: { _count: { select: { memberships: true } } } } } })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.findMany({ include: { owner: { select: { _count: true } } } })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.findMany({ include: { owner: { select: { _count: {} } } } } as never)).rejects.toThrow(ScopeError);
    await expect(dbA.batch.findMany({ include: { owner: { include: { _count: true } } } })).rejects.toThrow(ScopeError);
    // The fluent form reaches the extension as the same nested select, and is refused the same way.
    await expect(dbA.batch.findUnique({ where: { id: batch } }).owner().memberships()).rejects.toThrow(ScopeError);
    await expect(dbA.user.findUnique({ where: { id: user.id }, include: { memberships: true } })).rejects.toThrow(ScopeError);
    await expect(dbA.batch.findUnique({ where: { id: batch }, include: { company: { include: { batches: true } } } })).rejects.toThrow(ScopeError);
    // Into a model outside the companies, and between company rows, reads pass.
    const ok = await dbA.batch.findUnique({ where: { id: batch }, include: { owner: { select: { id: true, email: true } }, posts: true, company: true } });
    expect(ok?.owner?.id).toBe(user.id);
    expect(ok?.posts.every((p) => p.companyId === t.company.id)).toBe(true);
  });

  it('allows the nested creates it lists: a look\'s compositions and a vault item\'s or a composition\'s rule, which take the parent\'s company', async () => {
    const { b, dbA } = await two();
    const look = await dbA.brandLook.create({ data: { companyId: t.company.id, slug: 'nested', name: 'n', definition: {}, origin: 'starter', engineSchema: 1, compositions: { create: [{ kind: 'statement', name: 'c', definition: {}, rule: { create: { minGapDays: 0 } } }] } }, include: { compositions: { include: { rule: true } } } });
    expect(look.compositions.map((c) => c.companyId)).toEqual([t.company.id]);
    expect(look.compositions.map((c) => c.rule?.companyId)).toEqual([t.company.id]);
    const item = await dbA.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'f', rule: { create: { minGapDays: 30 } } }, include: { rule: true } });
    expect(item.rule?.companyId).toBe(t.company.id);
    // a nested rule that names a company is refused
    await expect(dbA.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'f', rule: { create: { companyId: b.id, minGapDays: 30 } } } as never })).rejects.toThrow(ScopeError);
    expect(await t.prisma.usageRule.count({ where: { companyId: b.id } })).toBe(0);
  });

  it('links a child to a parent of its own company only, for every composite link, and clears only the link when the parent goes', async () => {
    const { b, dbA, rowsA, rowsB } = await two();
    const post = rowsA.Post!.id as string;
    // a post of A naming B's series, and runs of A naming B's batch or post: the composite keys refuse each
    await expect(dbA.post.update({ where: { id: post }, data: { seriesId: rowsB.BrandSeries!.id as string } })).rejects.toThrow();
    await expect(dbA.activityRun.create({ data: { companyId: t.company.id, kind: 'k', title: 't', batchId: rowsB.Batch!.id as string } })).rejects.toThrow();
    await expect(dbA.activityRun.create({ data: { companyId: t.company.id, kind: 'k', title: 't', postId: rowsB.Post!.id as string } })).rejects.toThrow();
    // a post of A naming B's calendar entry, and rules of A naming B's vault item or composition
    await expect(dbA.post.update({ where: { id: post }, data: { calendarEntryId: rowsB.CalendarEntry!.id as string } })).rejects.toThrow();
    await expect(dbA.usageRule.create({ data: { companyId: t.company.id, vaultItemId: rowsB.VaultItem!.id as string, minGapDays: 30 } })).rejects.toThrow();
    await expect(dbA.usageRule.create({ data: { companyId: t.company.id, compositionId: rowsB.BrandLookComposition!.id as string, minGapDays: 0 } })).rejects.toThrow();
    expect(await t.prisma.usageRule.count()).toBe(0);
    // a row never moves company, not even by hand
    await expect(t.prisma.batch.update({ where: { id: rowsA.Batch!.id as string }, data: { companyId: b.id } })).rejects.toThrow();
    // deleting a series or a batch clears the link and keeps companyId
    const run = await dbA.activityRun.create({ data: { companyId: t.company.id, kind: 'k', title: 't', batchId: rowsA.Batch!.id as string, postId: post } });
    await dbA.brandSeries.delete({ where: { id: rowsA.BrandSeries!.id as string } });
    expect(await t.prisma.post.findUniqueOrThrow({ where: { id: post } })).toMatchObject({ seriesId: null, companyId: t.company.id });
    await dbA.calendarEntry.delete({ where: { id: rowsA.CalendarEntry!.id as string } });
    expect(await t.prisma.post.findUniqueOrThrow({ where: { id: post } })).toMatchObject({ calendarEntryId: null, companyId: t.company.id });
    // deleting a vault item or a composition takes its rule with it
    const ruleOfItem = await dbA.usageRule.create({ data: { companyId: t.company.id, vaultItemId: rowsA.VaultItem!.id as string, minGapDays: 30 } });
    const ruleOfComposition = await dbA.usageRule.create({ data: { companyId: t.company.id, compositionId: rowsA.BrandLookComposition!.id as string, minGapDays: 0 } });
    await dbA.vaultItem.delete({ where: { id: rowsA.VaultItem!.id as string } });
    await dbA.brandLookComposition.delete({ where: { id: rowsA.BrandLookComposition!.id as string } });
    expect(await t.prisma.usageRule.count({ where: { id: { in: [ruleOfItem.id, ruleOfComposition.id] } } })).toBe(0);
    await dbA.batch.delete({ where: { id: rowsA.Batch!.id as string } });
    expect(await t.prisma.activityRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ batchId: null, postId: null, companyId: t.company.id });
  });
});
