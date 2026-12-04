// The company boundary: forCompany sees and changes only its own company's rows, whatever the query forgets or asks for.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMPANY_MODELS, ScopeError, forCompany, scopeArgs } from './scope.js';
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
