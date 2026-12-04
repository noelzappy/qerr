// THE company boundary. Every company-owned row carries companyId, and every query of a company-owned model goes through
// forCompany(prisma, companyId): a Prisma client extension that adds companyId to the `where` of every read, update and delete and
// to the `data` of every create, so a query that forgets the scope is still scoped. A companyId in `where` or `data` that names
// another company throws. company-scope-lint.spec.ts refuses `prisma.<companyModel>.` anywhere but this file, and raw SQL on
// company tables outside its allowlist.
//
// The few lookups that by nature start without a company (the memberships of a person, an invite found by its token, an
// account-level audit row) live at the end of this file, each narrow and named.
import type { Context } from 'hono';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AppEnv, CompanyStatus, Deps, Member, Role } from './deps.js';
import { HttpError } from './http.js';

export type { CompanyStatus, Member, Role };

export interface CompanyScope { companyId: string }

// Prisma model names whose rows belong to one company (they carry companyId).
export const COMPANY_MODELS: readonly string[] = Object.freeze([
  'Membership', 'Invite', 'AuditLog', 'CompanySetting',
  'BufferAccount', 'ChannelRoute', 'AiProvider', 'AiCall', 'SearchSetting',
  'VaultItem', 'Batch', 'Post', 'Delivery', 'ActivityRun',
  'BrandProfile', 'DesignReference', 'BrandLook', 'BrandLookComposition', 'BrandSeries',
]);
const SCOPED = new Set(COMPANY_MODELS);

export class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeError';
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
  d.companyId = companyId;
  return d;
}

function checkedUpdate(data: unknown, companyId: string, model: string): unknown {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const d = data as Record<string, unknown>;
    sameCompany(d.companyId, companyId, model, 'data.companyId');
    if ('company' in d) throw new ScopeError(`${model}: a row never moves to another company`);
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
          if (!SCOPED.has(model)) return query(args);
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

export type ScopedDeps = Deps & { scope: CompanyScope; db: ScopedDb };

export function scopedDeps(c: Context<AppEnv>, deps: Deps): ScopedDeps {
  const scope = companyScope(c);
  return { ...deps, scope, db: dbFor(deps, scope) };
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
