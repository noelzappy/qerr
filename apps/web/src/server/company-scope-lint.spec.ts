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
  'db.ts': { why: 'the start-up check reads the migrations table, which belongs to no company', statements: ['SELECT count(*) AS pending FROM "_prisma_migrations"'] },
  'services/graphics.ts': {
    why: 'counts where a picture is used; every table is filtered on "companyId" (checked below)',
    statements: ['SELECT count(*) AS n FROM posts WHERE "companyId" =', 'SELECT (SELECT count(*) FROM brand_looks WHERE "companyId" ='],
  },
};
const RAW_CALL = /\$(?:queryRaw|executeRaw)(?:Unsafe)?\b(?:<[^`(]*>)?\s*(?:`([^`]*)`|\()/g;

const lowerFirst = (s: string) => s[0]!.toLowerCase() + s.slice(1);
const files = sources(here).map((f) => ({ rel: path.relative(here, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));

describe('the company scope in the server source', () => {
  it('reads the server source', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.some((f) => f.rel === 'services/batches.ts')).toBe(true);
  });

  it('never uses prisma.<companyModel> outside scope.ts', () => {
    const models = COMPANY_MODELS.map(lowerFirst).join('|');
    const bare = new RegExp(`\\bprisma\\s*\\.\\s*(${models})\\b`, 'g');
    const found = files
      .filter((f) => !EXEMPT.has(f.rel))
      .flatMap((f) => [...f.text.matchAll(bare)].map((m) => `${f.rel}: prisma.${m[1]}`));
    expect(found).toEqual([]);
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
    const graphics = files.find((f) => f.rel === 'services/graphics.ts')!.text;
    const queries = [...graphics.matchAll(/\$queryRaw[^`]*`([^`]*)`/g)].map((m) => m[1]!);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      const tables = [...q.matchAll(/\b(?:FROM|JOIN)\s+("?\w+"?)/gi)].length;
      const filters = [...q.matchAll(/"companyId"\s*=\s*\$\{/g)].length;
      expect(filters).toBe(tables);
    }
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
