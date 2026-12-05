// A source check of the company boundary: outside scope.ts, no server code reaches a company model through the bare Prisma
// client (only through forCompany/dbFor), and raw SQL lives only in the files listed here, each with its reason.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMPANY_MODELS } from './scope.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [full] : [];
  });
}

// Test helpers set up rows of any company on purpose; everything else goes through the scope.
const EXEMPT = new Set(['scope.ts', 'testing.ts', 'testing-batches.ts']);

// Raw SQL, call by call: the file, then the start of each statement, in order. Every other file must have none, and these files
// no more than these.
const RAW_SQL: Record<string, { why: string; statements: string[] }> = {
  'app.ts': { why: 'the health check reads no table', statements: ['SELECT 1'] },
  'db.ts': { why: 'the start-up check reads the migrations table, which belongs to no company', statements: ['SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations"'] },
  'services/graphics.ts': {
    why: 'counts where a picture is used; every table is filtered on "companyId" (checked below)',
    statements: ['SELECT count(*) AS n FROM posts WHERE "companyId" =', 'SELECT (SELECT count(*) FROM brand_looks WHERE "companyId" ='],
  },
  'services/rules.ts': { why: 'locks the calendar entries a rule names (FOR SHARE) while the rule is written; filtered on "companyId" (checked below)', statements: ['SELECT id FROM calendar_entries WHERE "companyId" ='] },
  'services/posts.ts': { why: "approval takes the company's advisory lock (two keys: a fixed class and the company); it reads no table", statements: ['SELECT pg_advisory_xact_lock('] },
  'services/schedule.ts': { why: "a send claim's times come from the database's clock; it reads no table", statements: ['SELECT now() AS now'] },
  'services/calendar.ts': {
    why: 'removing a calendar entry locks its row (FOR UPDATE) before reading the rules that name it; filtered on "companyId" (checked below)',
    statements: ['SELECT id FROM calendar_entries WHERE id ='],
  },
};
const RAW_CALL = /\$(?:queryRaw|executeRaw)(?:Unsafe)?\b(?:<[^`(]*>)?\s*(?:`([^`]*)`|\()/g;

// The bare storage (deps.storage) reads any company's keys; company code goes through storageOf(deps, scope) or scopedDeps,
// which refuse another company's keys (storageForCompany). These files reach it directly, each this many times, and why.
const RAW_STORAGE: Record<string, { why: string; uses: number }> = {
  'scope.ts': { why: 'storageOf and pinnedStorageOf (one driver held for a whole send or render) wrap it in storageForCompany', uses: 2 },
  'routes/local-storage.ts': { why: 'the local driver serves signed links itself: it checks the key against the session\'s company, and the public route belongs to no company', uses: 4 },
  'services/packs.ts': { why: 'the template library\'s shared files: packStorage wraps it, reading and signing only keys under packs/ (never a company key, never a write)', uses: 1 },
};
// Any way to the bare storage: a property (deps.storage, t?.storage), a bracket (deps['storage']) or a destructuring ({ storage } = deps).
const STORAGE_REACH = /(?:\??\.\s*storage\b(?!\s*\())|\[\s*['"`]storage['"`]\s*\]|\{[^{}]*\bstorage\b[^{}]*\}\s*=\s*[\w.]+/g;

const lowerFirst = (s: string) => s[0]!.toLowerCase() + s.slice(1);
// The bare client followed by a company model: prisma.post, prisma .post, prisma?.post.
const BARE_MODEL = new RegExp(`\\bprisma\\s*\\??\\.\\s*(${COMPANY_MODELS.map(lowerFirst).join('|')})\\b`, 'g');
const files = sources(here).map((f) => ({ rel: path.relative(here, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));

describe('the company scope in the server source', () => {
  it('reads the server source', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((f) => f.rel === 'services/batches.ts')).toBe(true);
  });

  it('never uses prisma.<companyModel> outside scope.ts', () => {
    const found = files
      .filter((f) => !EXEMPT.has(f.rel))
      .flatMap((f) => [...f.text.matchAll(BARE_MODEL)].map((m) => `${f.rel}: prisma.${m[1]}`));
    expect(found).toEqual([]);
  });

  it('finds every way to a company model through the bare client the rule knows', () => {
    const reach = (code: string) => code.match(BARE_MODEL)?.length ?? 0;
    expect(reach('await deps.prisma.post.findMany()')).toBe(1);
    expect(reach('await deps.prisma .post.findMany()')).toBe(1);
    expect(reach('await deps.prisma?.post.findMany()')).toBe(1);
    expect(reach('await deps.prisma ?. batch.findMany()')).toBe(1);
    expect(reach('await deps.prisma.user.findUnique()')).toBe(0);
    expect(reach('await dbFor(deps, scope).post.findMany()')).toBe(0);
  });

  it('keeps raw SQL to the allowlisted statements, call by call', () => {
    const found = Object.fromEntries(files
      .map((f) => [f.rel, [...f.text.matchAll(RAW_CALL)].map((m) => (m[1] === undefined ? '(a call with arguments)' : m[1].replace(/\s+/g, ' ').trim()))] as const)
      .filter(([, calls]) => calls.length));
    expect(Object.keys(found).sort()).toEqual(Object.keys(RAW_SQL).sort());
    for (const [file, { statements }] of Object.entries(RAW_SQL)) {
      expect(found[file]!.length, file).toBe(statements.length);
      statements.forEach((start, i) => expect(found[file]![i]!.startsWith(start), `${file}: ${found[file]![i]}`).toBe(true));
    }
  });

  it('reaches the bare client only by name: no alias, destructuring or bracket access outside scope.ts', () => {
    const ways = [/=\s*(?:\w+\.)?prisma\s*[;,)]/, /\}\s*=\s*(?:\w+\.)?prisma\b/, /\bprisma\s*(?:\?\.)?\s*\[/];
    const found = files
      .filter((f) => !EXEMPT.has(f.rel))
      .flatMap((f) => f.text.split('\n').map((line, i) => ({ line, at: `${f.rel}:${i + 1}` })))
      .filter(({ line }) => ways.some((w) => w.test(line)))
      .map(({ at, line }) => `${at}: ${line.trim()}`);
    expect(found).toEqual([]);
  });

  it('filters every raw query on a company table by companyId', () => {
    const onTables = ['services/graphics.ts', 'services/rules.ts', 'services/calendar.ts'].map((rel) => files.find((f) => f.rel === rel)!.text);
    const queries = onTables.flatMap((text) => [...text.matchAll(/\$queryRaw[^`]*`([^`]*)`/g)].map((m) => m[1]!));
    expect(queries.length).toBeGreaterThan(3);
    for (const q of queries) {
      const tables = [...q.matchAll(/\b(?:FROM|JOIN)\s+("?\w+"?)/gi)].length;
      const filters = [...q.matchAll(/"companyId"\s*=\s*\$\{/g)].length;
      expect(filters).toBe(tables);
    }
  });

  it('reaches the bare storage only from the allowlisted files, as often as listed', () => {
    const found = Object.fromEntries(files
      .filter((f) => !['testing.ts', 'testing-batches.ts'].includes(f.rel) && !f.rel.startsWith('storage/'))
      .map((f) => [f.rel, f.text.replace(/^\s*\/\/.*$/gm, '').match(STORAGE_REACH)?.length ?? 0] as const)
      .filter(([, n]) => n > 0));
    expect(found).toEqual(Object.fromEntries(Object.entries(RAW_STORAGE).map(([rel, { uses }]) => [rel, uses])));
  });

  it('finds every way to the bare storage the rule knows', () => {
    const reach = (code: string) => code.match(STORAGE_REACH)?.length ?? 0;
    expect(reach('await deps.storage.getObject(key)')).toBe(1);
    expect(reach('const s = d?.storage;')).toBe(1);
    expect(reach("const s = deps['storage'];")).toBe(1);
    expect(reach('const { storage } = deps;')).toBe(1);
    expect(reach('const { prisma, storage: s } = this.deps;')).toBe(1);
    expect(reach('await storageOf(deps, scope).getObject(key)')).toBe(0);
  });

  it('has no other unscoped way to a company model', () => {
    // A $transaction of the bare client, or $extends outside scope.ts, would escape the boundary.
    const found = files
      .filter((f) => !EXEMPT.has(f.rel))
      .filter((f) => /\bprisma\s*\.\s*\$(transaction|extends)\b/.test(f.text))
      .map((f) => f.rel);
    expect(found).toEqual([]);
  });
});
