import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { appRoot } from './engine/root.js';

export type Prisma = PrismaClient;

export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

/** Prisma's checksum of a migration: the SHA-256, in hex, of its migration.sql. */
export function migrationChecksum(root: string, name: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'prisma', 'migrations', name, 'migration.sql'))).digest('hex');
}

export const EARLIER_BASELINE = 'This database was made by an earlier baseline of the migrations (from before companies), which this version cannot use. Start from an empty database: point DATABASE_URL at a new, empty database and run "npm run migrate"';

type MigrationRow = { migration_name: string; checksum: string; finished_at: Date | null; rolled_back_at: Date | null };
type RawReader = Pick<PrismaClient, '$queryRaw'>;

// Fails with a plain message, instead of a Prisma error on first use, when the database has not been migrated, when a
// migration did not finish, or when it was built by other migrations than these: the baseline is edited in place, so a
// database made by an earlier text of it (the Stage 0 baseline) keeps the same migration name and `prisma migrate deploy`
// applies nothing to it. Its recorded checksum tells it apart. `root` is the web app's folder (the one holding prisma/).
export async function assertMigrated(prisma: RawReader, root: string | null = appRoot()): Promise<void> {
  let rows: MigrationRow[];
  try {
    rows = await prisma.$queryRaw<MigrationRow[]>`SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations"`;
  } catch {
    throw new Error('The database has no migrations applied. Run "npm run migrate" first.');
  }
  const current = rows.filter((r) => !r.rolled_back_at);
  if (current.some((r) => !r.finished_at)) throw new Error('A database migration did not finish. Run "npm run migrate" and check its output.');
  if (!root) throw new Error('The migrations folder (prisma/migrations) was not found, so the database cannot be checked');
  const dir = path.join(root, 'prisma', 'migrations');
  const names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  if (current.some((r) => !names.includes(r.migration_name) || r.checksum !== migrationChecksum(root, r.migration_name))) throw new Error(EARLIER_BASELINE);
  if (names.some((n) => !current.some((r) => r.migration_name === n))) throw new Error('The database is missing a migration. Run "npm run migrate" first.');
}
