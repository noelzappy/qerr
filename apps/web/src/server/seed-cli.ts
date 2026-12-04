// Seeds one company from the environment (see seed.ts): the brand pack's vault and SEED_SECRETS_B64. Run by hand on the server:
//
//   npm run seed --workspace @qerr/web -- --company <slug or id>
//
// It never runs on start-up: with many companies, which one a seed belongs to is a decision a person makes. Prints counts and field
// names only, never a value.
import { loadConfig } from './config.js';
import { assertMigrated, createPrisma } from './db.js';
import { describeError, logger } from './log.js';
import { scopeOf } from './scope.js';
import { runSeed } from './seed.js';

export function companyArg(argv: string[]): string | null {
  const i = argv.indexOf('--company');
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v.trim() : null;
}

async function main() {
  const wanted = companyArg(process.argv.slice(2));
  if (!wanted) throw new Error('Name the company to seed: --company <slug or id>');
  const config = loadConfig();
  const prisma = createPrisma(config.databaseUrl);
  try {
    await assertMigrated(prisma);
    const company = await prisma.company.findFirst({ where: { OR: [{ slug: wanted }, { id: wanted }] }, select: { id: true, slug: true } });
    if (!company) throw new Error('There is no company with that slug or id');
    const counts = await runSeed(scopeOf(company.id), { prisma, config, now: () => new Date() }, process.env, logger.info);
    logger.info('seed.company', { company: company.slug, ...(counts ?? { nothing: true }) });
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  main().catch((err) => {
    logger.error('seed.failed', describeError(err));
    process.exit(1);
  });
}
