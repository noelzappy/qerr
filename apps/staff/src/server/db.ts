// The Prisma client for the shared database, and a read-only check that the company app has migrated it. The staff app never
// migrates: apps/web owns the schema and its one migration.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

export async function assertMigrated(prisma: PrismaClient): Promise<void> {
  let rows: Array<{ pending: bigint }>;
  try {
    rows = await prisma.$queryRaw<Array<{ pending: bigint }>>`SELECT count(*) AS pending FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL`;
  } catch {
    throw new Error('The database has no migrations applied. Start the company app (it runs "npm run migrate") first.');
  }
  if (Number(rows[0]?.pending ?? 0) > 0) throw new Error('A database migration did not finish. Run "npm run migrate" in apps/web and check its output.');
}
