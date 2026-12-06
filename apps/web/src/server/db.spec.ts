// The start-up check of the database's migrations (db.ts assertMigrated).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appRoot } from './engine/root.js';
import { assertMigrated, EARLIER_BASELINE, migrationChecksum } from './db.js';
import { createTestApp } from './testing.js';

const root = appRoot()!;
const BASELINE = '0001_baseline';
const at = new Date('2026-12-01T00:00:00Z');
// Every migration of this checkout, as a database migrated from it records them.
const ALL = fs.readdirSync(path.join(root, 'prisma', 'migrations'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  .map((name) => ({ migration_name: name, checksum: migrationChecksum(root, name) }));

// A client whose migrations table holds these rows (or does not exist, when rows is null).
const fakeDb = (rows: Array<{ migration_name: string; checksum: string; finished_at?: Date | null; rolled_back_at?: Date | null }> | null) => ({
  $queryRaw: (async () => {
    if (!rows) throw new Error('relation "_prisma_migrations" does not exist');
    return rows.map((r) => ({ finished_at: at, rolled_back_at: null, ...r }));
  }) as never,
});

describe('assertMigrated', () => {
  it('passes on a database built from these migrations', async () => {
    await expect(assertMigrated(fakeDb(ALL), root)).resolves.toBeUndefined();
  });

  it('passes on the test database, migrated from this checkout', async () => {
    const t = await createTestApp();
    try {
      await expect(assertMigrated(t.prisma, root)).resolves.toBeUndefined();
    } finally {
      await t.close();
    }
  });

  it('refuses a database built from an earlier baseline (same name, other text) and says to start from an empty database', async () => {
    const stage0 = fakeDb([{ migration_name: BASELINE, checksum: 'a'.repeat(64) }]);
    await expect(assertMigrated(stage0, root)).rejects.toThrow(EARLIER_BASELINE);
    expect(EARLIER_BASELINE).toMatch(/empty database/);
  });

  it('refuses a database that holds a migration these files do not have', async () => {
    const other = fakeDb([{ migration_name: BASELINE, checksum: migrationChecksum(root, BASELINE) }, { migration_name: '20261101_old_change', checksum: 'b'.repeat(64) }]);
    await expect(assertMigrated(other, root)).rejects.toThrow(EARLIER_BASELINE);
  });

  it('ignores a rolled-back attempt of a migration', async () => {
    const db = fakeDb([
      { migration_name: BASELINE, checksum: 'c'.repeat(64), finished_at: null, rolled_back_at: at },
      ...ALL,
    ]);
    await expect(assertMigrated(db, root)).resolves.toBeUndefined();
  });

  it('asks for "npm run migrate" when nothing is applied, a migration is missing or did not finish', async () => {
    await expect(assertMigrated(fakeDb(null), root)).rejects.toThrow(/no migrations applied/);
    await expect(assertMigrated(fakeDb([]), root)).rejects.toThrow(/missing a migration/);
    await expect(assertMigrated(fakeDb(ALL.slice(0, -1)), root)).rejects.toThrow(/missing a migration/);
    await expect(assertMigrated(fakeDb([{ migration_name: BASELINE, checksum: migrationChecksum(root, BASELINE), finished_at: null }]), root)).rejects.toThrow(/did not finish/);
  });
});
