// Shared test helpers. Every test file that needs the app, the database or a signed-in user uses these.
//
//   const t = await createTestApp();            // once per file: migrates the test database if needed and empties it
//   beforeEach(() => t.reset());                // empties every table (not pg-boss, not the migrations table)
//
// createTestApp empties every table too, so a file never sees rows an earlier file left behind (a saved brand, say, which
// /api/app and the renderer would then use in place of the configured pack).
//   afterAll(() => t.close());
//
// Companies. Each file has one active company, t.company (fixed id, made again by reset); t.db is forCompany(prisma, t.company.id).
//   const admin = await t.createUser('admin');  // { id, email, password, role }: a member of t.company with that role
//   const cookies = await t.signIn(admin);      // a Cookie header value from a real sign-in, with t.company selected when a member
//   const other = await t.makeCompany({ status: 'waiting', ownerEmail: 'o@x.test' }); // { id, name, slug, status, owner? }
//   await t.addMember(other, user, 'editor');   // a membership
//   const cookies2 = await t.asMember(user, other); // signs in and selects that company
//   const loner = await t.createUser('editor', { company: null }); // an account in no company
//   const res = await t.api(cookies).post('/api/users/invites', { email: 'a@b.co', role: 'editor' });
//   res.status; res.body;                       // parsed JSON (or text); res.headers; res.res is the raw Response
//
// What is faked: Buffer and every other outbound call (t.fetchCalls and t.setFetch), jobs (t.jobs records, t.jobs.drain
// runs them), mail (t.mailer.sent), storage (in memory, t.storage.objects) and the clock (t.now / t.setNow).
// Use them through t.deps, which is what createAppAndDeps was given and what job handlers take.
//
// The database: TEST_DB_NAME (default qerr_test) on TEST_DATABASE_ADMIN_URL (default the qerr-test-pg
// container on 127.0.0.1:55440). Use your own name when several agents run at once. Run vitest with file parallelism off.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { createAppAndDeps } from './app.js';
import { forCompany } from './scope.js';
import { loadConfig, type AppConfig } from './config.js';
import { createPrisma } from './db.js';
import type { CompanyStatus, Role } from './deps.js';
import { appRoot } from './engine/root.js';
import { createFakeJobs, type FakeJobs } from './jobs/fake.js';
import { createFakeMailer } from './mail.js';
import { createMemoryStorage } from './storage/memory.js';

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres:postgres@127.0.0.1:55440/postgres';
const TEST_DB_NAME = process.env.TEST_DB_NAME ?? 'qerr_test';
const TEST_APP_URL = 'http://localhost:3000';
export const TEST_ORIGIN = TEST_APP_URL;
const TEST_PASSWORD = 'correct horse battery';

function urlFor(dbName: string): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  return u.toString();
}
export const testDatabaseUrl = (): string => urlFor(TEST_DB_NAME);

// Creates the database if it is missing and applies migrations when some are pending.
async function ensureTestDatabase(): Promise<string> {
  if (!/^[a-z0-9_]+$/.test(TEST_DB_NAME)) throw new Error('TEST_DB_NAME may only contain a-z, 0-9 and _');
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB_NAME]);
    if (!found.rowCount) await admin.query(`CREATE DATABASE "${TEST_DB_NAME}"`);
  } finally {
    await admin.end();
  }
  const root = appRoot()!;
  const dirs = fs.readdirSync(path.join(root, 'prisma', 'migrations'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const db = new pg.Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  let applied: string[] = [];
  try {
    const r = await db.query('SELECT migration_name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL').catch(() => null);
    const rows: { migration_name: string; checksum: string }[] = r?.rows ?? [];
    applied = rows.map((x) => x.migration_name);
    // A test database migrated by other migrations (from before they were squashed into a baseline, or from another branch),
    // or by an earlier text of one of these (the baseline is edited in place), is emptied and built again from these:
    // it only ever holds test data.
    const edited = rows.some((x) => dirs.includes(x.migration_name) && x.checksum !== migrationChecksum(root, x.migration_name));
    if (edited || applied.some((m) => !dirs.includes(m))) {
      await db.query('DROP SCHEMA public CASCADE');
      await db.query('CREATE SCHEMA public');
      applied = [];
    }
  } finally {
    await db.end();
  }
  if (dirs.some((m) => !applied.includes(m))) {
    // npm workspaces hoist the Prisma CLI to the repository root; a nested install would keep it here.
    const bin = [path.join(root, 'node_modules', '.bin', 'prisma'), path.join(root, '..', '..', 'node_modules', '.bin', 'prisma')].find((f) => fs.existsSync(f))!;
    execFileSync(bin, ['migrate', 'deploy'], {
      cwd: root, env: { ...process.env, DATABASE_URL: testDatabaseUrl() }, stdio: 'pipe',
    });
  }
  return testDatabaseUrl();
}

/** Prisma's checksum of a migration: the SHA-256, in hex, of its migration.sql. */
export function migrationChecksum(root: string, name: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'prisma', 'migrations', name, 'migration.sql'))).digest('hex');
}

async function truncateAll(): Promise<void> {
  const db = new pg.Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  try {
    const tables = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'");
    if (tables.rowCount) {
      await db.query(`TRUNCATE ${tables.rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
    }
  } finally {
    await db.end();
  }
}

export function testConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: testDatabaseUrl(),
    APP_URL: TEST_APP_URL,
    BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-123456',
    // 32 bytes of 0x01..: a fixed key so values encrypted in one test file read back in another
    APP_ENCRYPTION_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64'),
    STORAGE_DRIVER: 'local',
    // Off unless a spec asks for it (RATE_LIMIT: 'on'), so specs that sign in a lot are not throttled.
    RATE_LIMIT: 'off',
    ...overrides,
  });
}

export interface ApiResult {
  status: number;
  body: any;
  headers: Headers;
  res: Response;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  role: Role;
  name: string;
}

export interface TestCompany {
  id: string;
  name: string;
  slug: string;
  status: CompanyStatus;
  owner?: TestUser;
}

// The file's own company: a fixed id, so it is the same after every reset.
export const TEST_COMPANY = { id: '00000000-0000-4000-8000-00000000c0de', name: 'Test company', slug: 'test-company', status: 'active' as CompanyStatus };

export interface FetchCall {
  url: string;
  init?: RequestInit;
}

export async function createTestApp(options: { config?: Record<string, string | undefined>; webDir?: string } = {}) {
  await ensureTestDatabase();
  await truncateAll();
  const config = testConfig(options.config);
  const prisma = createPrisma(config.databaseUrl);
  const company: TestCompany = { ...TEST_COMPANY };
  const ensureCompany = () => prisma.company.upsert({ where: { id: company.id }, create: { id: company.id, name: company.name, slug: company.slug, status: company.status }, update: {} });
  await ensureCompany();
  const db = forCompany(prisma, company.id);
  const mailer = createFakeMailer(true);
  const jobs: FakeJobs = createFakeJobs();
  const storage = createMemoryStorage();
  let fixed: Date | null = null; // real time unless a test calls setNow
  const clock = () => fixed ?? new Date();
  const fetchCalls: FetchCall[] = [];
  let fetchImpl: typeof fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    throw new Error(`Unexpected outbound request in a test: ${String(url)}`);
  };
  const fetchProxy = (async (url: string | URL | Request, init?: RequestInit) => fetchImpl(url as string, init)) as typeof fetch;

  const { app, deps } = createAppAndDeps({ prisma, config, fetchImpl: fetchProxy, storage, jobs, mailer, now: clock }, { webDir: options.webDir });
  let counter = 0;

  function api(cookies?: string, extraHeaders: Record<string, string> = {}) {
    async function call(method: string, url: string, body?: unknown): Promise<ApiResult> {
      const headers: Record<string, string> = { origin: TEST_ORIGIN, ...extraHeaders };
      if (cookies) headers.cookie = cookies;
      let payload: string | FormData | Uint8Array | undefined;
      if (body instanceof FormData || typeof body === 'string' || body instanceof Uint8Array) payload = body as string | FormData | Uint8Array;
      else if (body !== undefined) {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await app.request(url, { method, headers, body: payload });
      const text = await res.text();
      let parsed: any = text;
      try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
      return { status: res.status, body: parsed, headers: res.headers, res };
    }
    return {
      get: (url: string) => call('GET', url),
      post: (url: string, body?: unknown) => call('POST', url, body ?? {}),
      put: (url: string, body?: unknown) => call('PUT', url, body ?? {}),
      patch: (url: string, body?: unknown) => call('PATCH', url, body ?? {}),
      delete: (url: string) => call('DELETE', url),
    };
  }

  // A person with an account; by default a member of t.company with `role` (company: null for none, or another company).
  async function createUser(
    role: Role = 'editor',
    overrides: Partial<Pick<TestUser, 'email' | 'password' | 'name'>> & { disabled?: boolean; company?: Pick<TestCompany, 'id'> | null } = {},
  ): Promise<TestUser> {
    counter += 1;
    const email = (overrides.email ?? `${role}${counter}-${Math.random().toString(36).slice(2, 8)}@example.test`).toLowerCase();
    const password = overrides.password ?? TEST_PASSWORD;
    const name = overrides.name ?? `Test ${role} ${counter}`;
    const ctx = await deps.auth.$context;
    const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: true, disabled: overrides.disabled ?? false }, { method: 'email-password' });
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await ctx.password.hash(password) });
    const made: TestUser = { id: user.id, email, password, role, name };
    const into = overrides.company === undefined ? company : overrides.company;
    if (into) await addMember(into, made, role);
    return made;
  }

  // A company of its own (another customer). Active unless a status is given; with ownerEmail, an owner is made and added.
  async function makeCompany(opts: { status?: CompanyStatus; ownerEmail?: string; name?: string } = {}): Promise<TestCompany> {
    counter += 1;
    const tag = `${counter}-${Math.random().toString(36).slice(2, 8)}`;
    const row = await prisma.company.create({ data: { name: opts.name ?? `Company ${tag}`, slug: `company-${tag}`, status: opts.status ?? 'active' } });
    const made: TestCompany = { id: row.id, name: row.name, slug: row.slug, status: row.status as CompanyStatus };
    if (opts.ownerEmail) made.owner = await createUser('owner', { email: opts.ownerEmail, company: made });
    return made;
  }

  async function addMember(c: Pick<TestCompany, 'id'>, user: Pick<TestUser, 'id'>, role: Role): Promise<void> {
    await prisma.membership.create({ data: { companyId: c.id, userId: user.id, role } });
  }

  async function chooseCompany(cookies: string, companyId: string): Promise<void> {
    const res = await app.request('/api/session/company', {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'content-type': 'application/json', cookie: cookies },
      body: JSON.stringify({ companyId }),
    });
    if (res.status !== 200) throw new Error(`Choosing the test company failed with status ${res.status}`);
  }

  // A real sign-in; returns the Cookie header to send on later requests. When the user is a member of t.company, the session
  // works in it (as a person would choose it); company: null leaves the session with none chosen.
  async function signIn(user: Pick<TestUser, 'email' | 'password'>, ip = '203.0.113.1', opts: { company?: Pick<TestCompany, 'id'> | null } = {}): Promise<string> {
    const res = await app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin: TEST_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
    if (res.status !== 200) throw new Error(`Test sign-in failed with status ${res.status}`);
    const cookies = cookieHeader(res);
    const chosen = opts.company === undefined ? company : opts.company;
    if (chosen) {
      const account = await prisma.user.findUnique({ where: { email: user.email.toLowerCase() }, select: { id: true } });
      const member = account && (await prisma.membership.findUnique({ where: { userId_companyId: { userId: account.id, companyId: chosen.id } } }));
      if (member) await chooseCompany(cookies, chosen.id);
    }
    return cookies;
  }

  // Signs in and selects `c`, which the user must belong to.
  async function asMember(user: Pick<TestUser, 'email' | 'password'>, c: Pick<TestCompany, 'id'>): Promise<string> {
    const cookies = await signIn(user, '203.0.113.1', { company: null });
    await chooseCompany(cookies, c.id);
    return cookies;
  }

  // Shortcut: a user and their cookies in one go.
  async function signedIn(role: Role = 'editor') {
    const user = await createUser(role);
    return { user, cookies: await signIn(user), api: api(await signIn(user)) };
  }

  return {
    app, deps, prisma, config, mailer, jobs, storage, fetchCalls,
    // The file's company and a client scoped to it.
    company, db, scope: { companyId: company.id },
    api, createUser, signIn, signedIn, makeCompany, addMember, asMember,
    now: clock,
    // Freezes the app's clock at d; setNow(null) goes back to real time.
    setNow: (d: Date | null) => { fixed = d; },
    // Decides what outbound calls answer, e.g. a fake Buffer.
    setFetch: (f: typeof fetch) => { fetchImpl = async (url, init) => { fetchCalls.push({ url: String(url), init }); return f(url, init); }; },
    reset: async () => {
      await truncateAll();
      await ensureCompany();
      mailer.sent.length = 0;
      jobs.enqueued.length = 0;
      storage.objects.clear();
      fetchCalls.length = 0;
      fixed = null;
      deps.limits.clear();
    },
    close: async () => { await prisma.$disconnect(); },
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;

// 'name=value; name2=value2' from a response's Set-Cookie headers.
export function cookieHeader(res: Response): string {
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
