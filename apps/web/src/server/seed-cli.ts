// Seeds one named company from a brand pack and the environment (see seed.ts): the pack's vault and brand, and SEED_SECRETS_B64.
// Started by hand on the server, after `npm run build`, through apps/web/scripts/seed-company.ts:
//
//   npm run seed --workspace @qerr/web -- --company <slug or id> --pack brands/<name>
//
// It never runs on start-up: with many companies, which one a seed belongs to is a decision a person makes. Prints counts and field
// names only, never a value.
import { loadConfig } from './config.js';
import { assertMigrated, createPrisma } from './db.js';
import { describeError, logger } from './log.js';
import { scopeOf } from './scope.js';
import { seedCompany } from './seed.js';
import { createStorage } from './storage/index.js';

const arg = (argv: string[], name: string): string | null => {
  const i = argv.indexOf(name);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v.trim() : null;
};
export const companyArg = (argv: string[]): string | null => arg(argv, '--company');
export const packArg = (argv: string[]): string | null => arg(argv, '--pack');

export async function main(argv: string[]): Promise<void> {
  const wanted = companyArg(argv);
  if (!wanted) throw new Error('Name the company to seed: --company <slug or id>');
  const pack = packArg(argv);
  if (!pack) throw new Error('Name the brand pack to seed it from: --pack brands/<name>');
  const config = loadConfig();
  const prisma = createPrisma(config.databaseUrl);
  try {
    await assertMigrated(prisma);
    const company = await prisma.company.findFirst({ where: { OR: [{ slug: wanted }, { id: wanted }] }, select: { id: true, slug: true } });
    if (!company) throw new Error('There is no company with that slug or id');
    const storage = await createStorage(config);
    const counts = await seedCompany({ prisma, config, now: () => new Date(), storage }, scopeOf(company.id), pack, process.env, logger.info);
    logger.info('seed.company', { company: company.slug, pack, ...(counts ?? { nothing: true }) });
  } finally {
    await prisma.$disconnect();
  }
}

export function run(argv: string[]): void {
  main(argv).catch((err) => {
    logger.error('seed.failed', describeError(err));
    process.exit(1);
  });
}
