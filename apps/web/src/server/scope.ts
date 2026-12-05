// THE company boundary. Every company-owned row carries companyId, and every query of a company-owned model goes through
// forCompany(prisma, companyId): a Prisma client extension that adds companyId to the `where` of every read, update and delete and
// to the `data` of every create, so a query that forgets the scope is still scoped. A companyId in `where` or `data` that names
// another company throws. company-scope-lint.spec.ts refuses `prisma.<companyModel>.` anywhere but this file, and raw SQL on
// company tables outside its allowlist.
//
// The few lookups that by nature start without a company (the memberships of a person, an invite found by its token, an
// account-level audit row) live at the end of this file, each narrow and named.
import type { Context } from 'hono';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { AppEnv, CompanyStatus, Deps, Member, Role } from './deps.js';
import { HttpError } from './http.js';
import { pinStorage } from './storage/settings.js';
import { storageForCompany, type Storage } from './storage/types.js';

export type { CompanyStatus, Member, Role };

export interface CompanyScope { companyId: string }

// Prisma model names whose rows belong to one company (they carry companyId).
export const COMPANY_MODELS: readonly string[] = Object.freeze([
  'Membership', 'Invite', 'AuditLog', 'CompanySetting',
  'BufferAccount', 'ChannelRoute', 'AiProvider', 'AiCall', 'SearchSetting',
  'VaultItem', 'Batch', 'Post', 'Delivery', 'ActivityRun',
  'BrandProfile', 'DesignReference', 'BrandLook', 'BrandLookComposition', 'BrandSeries',
  'UsageRule', 'CalendarEntry',
]);
const SCOPED = new Set(COMPANY_MODELS);

export class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeError';
  }
}

// Relation writes. A nested `connect`, `connectOrCreate`, `set`, `update` or `create` names a row by its own id and lets Prisma fill
// the foreign key, companyId included where the relation is composite; so it could hang a row on, or move it to, another company.
// Through a company scope a relation to Company or to a company model is written with its scalar id (which the database's composite
// foreign key checks), never as a relation object. The one exception is a nested create listed here: the child links back to the
// parent through a composite (id, companyId) key, so Prisma copies the parent's companyId, and the nested rows may not name one.
export const NESTED_CREATES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  BrandLook: Object.freeze({ compositions: 'BrandLookComposition' }),
  // a vault item or an own composition is made with its usage rule, in the same write
  VaultItem: Object.freeze({ rule: 'UsageRule' }),
  BrandLookComposition: Object.freeze({ rule: 'UsageRule' }),
});

// model -> relation field -> the model it points at, from the generated client.
const RELATIONS = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Map(m.fields.filter((f) => f.kind === 'object').map((f) => [f.name, f.type]))]));
const GUARDED = new Set([...COMPANY_MODELS, 'Company']);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Refuses a relation write, anywhere in `data`, that reaches Company or a company model other than through NESTED_CREATES, and any
 * nested write but `connect` on a relation to another model (a batch's owner, a User). */
export function checkRelationWrites(model: string, data: unknown): void {
  if (Array.isArray(data)) { for (const d of data) checkRelationWrites(model, d); return; }
  if (!isRecord(data)) return;
  for (const [key, value] of Object.entries(data)) {
    const target = RELATIONS.get(model)?.get(key);
    if (!target || value === undefined) continue;
    if (!GUARDED.has(target)) { checkNestedWrites(target, value); continue; }
    const child = Object.hasOwn(NESTED_CREATES, model) && Object.hasOwn(NESTED_CREATES[model]!, key) ? NESTED_CREATES[model]![key] : undefined;
    if (!child || !isRecord(value) || Object.keys(value).some((k) => k !== 'create')) {
      throw new ScopeError(`${model}.${key}: write the scalar id; a relation to company rows is not written as a nested object`);
    }
    const rows = Array.isArray(value.create) ? value.create : [value.create];
    for (const row of rows) {
      if (!isRecord(row)) throw new ScopeError(`${model}.${key}: a nested create must be an object`);
      if ('companyId' in row) throw new ScopeError(`${model}.${key}: a nested row takes its parent's company; leave companyId out`);
      checkRelationWrites(child, row);
    }
  }
}

// A relation to a model outside the companies (a batch's owner, an invite's creator: a User) is written through a company scope only
// by `connect`, which sets the link as the scalar id would. Any other nested write (create, update, upsert, delete, disconnect,
// connectOrCreate, set, ...) would change that row for every company it belongs to (deleting a user removes their memberships
// everywhere), so it is refused, whatever it carries.
function checkNestedWrites(model: string, value: unknown): void {
  if (isRecord(value) && Object.keys(value).every((k) => k === 'connect')) return;
  throw new ScopeError(`${model}: a company scope writes this relation by its id (or connect), never as a nested write`);
}

/** Refuses an include or select that goes from a model that is not a company model (a User, a Company) into company rows: those rows
 * would be every company's. From a company model the relations are the row's own company's (composite keys), so they pass. */
export function checkRelationReads(model: string, args: unknown): void {
  if (!isRecord(args)) return;
  for (const part of [args.include, args.select]) {
    if (!isRecord(part)) continue;
    for (const [key, value] of Object.entries(part)) {
      if (value === undefined || value === false) continue;
      if (key === '_count') {
        // `_count: true`, `_count: {}` and `_count: { select }` alike: from a model outside the companies that has a relation to
        // company rows, the counts would be every company's.
        if (!SCOPED.has(model) && [...(RELATIONS.get(model)?.values() ?? [])].some((t) => GUARDED.has(t))) {
          throw new ScopeError(`${model}._count: counts every company's rows; count them through the company scope`);
        }
        continue;
      }
      const target = RELATIONS.get(model)?.get(key);
      if (!target) continue;
      if (GUARDED.has(target) && !SCOPED.has(model)) throw new ScopeError(`${model}.${key}: reads every company's rows; read them through the company scope`);
      checkRelationReads(target, value);
    }
  }
}

type Args = Record<string, unknown> & { where?: Record<string, unknown>; data?: unknown; create?: unknown; update?: unknown };

const WHERE_OPS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'delete', 'deleteMany']);
const UPDATE_OPS = new Set(['update', 'updateMany', 'updateManyAndReturn']);
const CREATE_OPS = new Set(['create', 'createMany', 'createManyAndReturn']);

function sameCompany(value: unknown, companyId: string, model: string, where: string): void {
  if (value !== undefined && value !== companyId) throw new ScopeError(`${model}: ${where} names another company`);
}

function scopedWhere(where: Record<string, unknown> | undefined, companyId: string, model: string): Record<string, unknown> {
  const w = { ...(where ?? {}) };
  sameCompany(w.companyId, companyId, model, 'where.companyId');
  w.companyId = companyId;
  return w;
}

function scopedData(data: unknown, companyId: string, model: string): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ScopeError(`${model}: data must be an object`);
  const d = { ...(data as Record<string, unknown>) };
  sameCompany(d.companyId, companyId, model, 'data.companyId');
  if ('company' in d) throw new ScopeError(`${model}: set companyId, not the company relation`);
  checkRelationWrites(model, d);
  d.companyId = companyId;
  return d;
}

function checkedUpdate(data: unknown, companyId: string, model: string): unknown {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    sameCompany(d.companyId, companyId, model, 'data.companyId');
    if ('company' in d) throw new ScopeError(`${model}: a row never moves to another company`);
    checkRelationWrites(model, d);
  }
  return data;
}

/** The arguments of one operation on a company model, scoped to companyId. Exported for the spec. */
export function scopeArgs(model: string, operation: string, args: Args | undefined, companyId: string): Args {
  const a: Args = { ...(args ?? {}) };
  if (WHERE_OPS.has(operation)) {
    a.where = scopedWhere(a.where, companyId, model);
  } else if (UPDATE_OPS.has(operation)) {
    a.where = scopedWhere(a.where, companyId, model);
    a.data = checkedUpdate(a.data, companyId, model);
  } else if (CREATE_OPS.has(operation)) {
    a.data = operation === 'create' ? scopedData(a.data, companyId, model)
      : Array.isArray(a.data) ? a.data.map((d) => scopedData(d, companyId, model)) : scopedData(a.data, companyId, model);
  } else if (operation === 'upsert') {
    a.where = scopedWhere(a.where, companyId, model);
    a.create = scopedData(a.create, companyId, model);
    a.update = checkedUpdate(a.update, companyId, model);
  } else {
    throw new ScopeError(`${model}.${operation} is not available through a company scope`);
  }
  return a;
}

/** A Prisma client that sees and changes only this company's rows of the company models; other models pass through. */
export function forCompany(prisma: PrismaClient, companyId: string) {
  if (typeof companyId !== 'string' || !companyId) throw new ScopeError('A company scope needs a company id');
  return prisma.$extends({
    name: 'company-scope',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          checkRelationReads(model, args);
          if (!SCOPED.has(model)) {
            // Another model (a user, say) passes through, but cannot reach company rows by a nested write or read either.
            const a = (args ?? {}) as Args;
            checkRelationWrites(model, a.data);
            checkRelationWrites(model, a.create);
            checkRelationWrites(model, a.update);
            return query(args);
          }
          return query(scopeArgs(model, operation, args as Args, companyId) as typeof args);
        },
      },
    },
  });
}

export type ScopedDb = ReturnType<typeof forCompany>;

const cache = new WeakMap<PrismaClient, Map<string, ScopedDb>>();

/** forCompany, made once per client and company. Services call this with the scope they were given. */
export function dbFor(deps: Pick<Deps, 'prisma'>, scope: CompanyScope): ScopedDb {
  let byCompany = cache.get(deps.prisma);
  if (!byCompany) cache.set(deps.prisma, (byCompany = new Map()));
  let db = byCompany.get(scope.companyId);
  if (!db) byCompany.set(scope.companyId, (db = forCompany(deps.prisma, scope.companyId)));
  return db;
}

/** The scope of a request, from the member requireMember resolved. A route without that middleware is a bug: 500. */
export function companyScope(c: Context<AppEnv>): CompanyScope {
  const member = c.get('member');
  if (!member) throw new HttpError(500, 'This request has no company: the route is missing requireMember');
  return { companyId: member.companyId };
}

/** The storage one company's code reads and writes through: another company's key is refused as not found (storageForCompany). */
export function storageOf(deps: Pick<Deps, 'storage'>, scope: CompanyScope): Storage {
  return storageForCompany(deps.storage, scope);
}

/** storageOf held to the one driver the staff panel's settings give now (pinStorage): a send, which reads the public prefix and then
 * writes under it, and a render, which writes several files, use it for their whole run, so a storage save during either cannot
 * split it across two buckets (Buffer given URLs for files that went elsewhere). */
export async function pinnedStorageOf(deps: Pick<Deps, 'storage'>, scope: CompanyScope): Promise<Storage> {
  return storageForCompany(await pinStorage(deps.storage), scope);
}

export type ScopedDeps = Deps & { scope: CompanyScope; db: ScopedDb };

/** The request's deps held to its active company: its database and its storage both refuse another company's rows and keys. */
export function scopedDeps(c: Context<AppEnv>, deps: Deps): ScopedDeps {
  const scope = companyScope(c);
  return { ...deps, scope, db: dbFor(deps, scope), storage: storageOf(deps, scope) };
}

/** Owners and admins run the company: what an admin may do, an owner may do. */
export const isCompanyAdmin = (role: Role | undefined | null): boolean => role === 'owner' || role === 'admin';

/** The signed-in person with their role in the active company, as services that check a role take them. */
export function actorOf(c: Context<AppEnv>): { id: string; email: string; name: string; role: Role } {
  const member = c.get('member');
  if (!member) throw new HttpError(500, 'This request has no company: the route is missing requireMember');
  return { ...c.get('user'), role: member.role };
}

/** A scope made outside a request (a job, the seed CLI), from a company id the caller has already checked. */
export const scopeOf = (companyId: string): CompanyScope => ({ companyId });

// ---- Lookups that start without a company -----------------------------------------------------------------------

const ROLES: readonly Role[] = ['owner', 'admin', 'editor'];
const STATUSES: readonly CompanyStatus[] = ['waiting', 'active', 'declined', 'disabled'];
const asRole = (r: string): Role => (ROLES.includes(r as Role) ? (r as Role) : 'editor');
const asStatus = (s: string): CompanyStatus => (STATUSES.includes(s as CompanyStatus) ? (s as CompanyStatus) : 'disabled');

/** The person's membership of one company, with the company's status; null when they are not a member. */
export async function membershipOf(prisma: PrismaClient, userId: string, companyId: string): Promise<Member | null> {
  const m = await prisma.membership.findUnique({ where: { userId_companyId: { userId, companyId } }, include: { company: { select: { status: true } } } });
  return m ? { userId, companyId, role: asRole(m.role), status: asStatus(m.company.status) } : null;
}

export interface CompanyListItem { id: string; name: string; slug: string; role: Role; status: CompanyStatus }

/** Every company the person belongs to, oldest membership first. */
export async function membershipsOf(prisma: PrismaClient, userId: string): Promise<CompanyListItem[]> {
  const rows = await prisma.membership.findMany({
    where: { userId },
    include: { company: { select: { id: true, name: true, slug: true, status: true } } },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });
  return rows.map((m) => ({ id: m.company.id, name: m.company.name, slug: m.company.slug, role: asRole(m.role), status: asStatus(m.company.status) }));
}

/** An invite found by the hash of its token (the token is the only thing its holder has). */
export const inviteByTokenHash = (prisma: PrismaClient, tokenHash: string) => prisma.invite.findUnique({ where: { tokenHash } });

/** An audit row about an account rather than a company (a password reset). No company is ever shown it. */
export async function writeAccountAudit(prisma: PrismaClient, row: Omit<Prisma.AuditLogUncheckedCreateInput, 'companyId'>): Promise<void> {
  await prisma.auditLog.create({ data: { ...row, companyId: null } });
}
