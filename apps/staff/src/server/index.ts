// Start-up: config (refused when the staff secret is the company app's, or STAFF_URL is its origin), database, a read-only
// migration check (only apps/web migrates), then listen.
import { serve } from '@hono/node-server';
import { createStaffApp } from './app.js';
import { loadConfig, logSecretsOf } from './config.js';
import { assertMigrated, createPrisma } from './db.js';
import { describeError, logger } from './log.js';
import { createMailer } from './mail.js';
import { createStorage } from './storage/index.js';

let secrets: string[] = [];

async function main() {
  const config = loadConfig();
  secrets = logSecretsOf(config);
  const prisma = createPrisma(config.databaseUrl);
  await assertMigrated(prisma);
  const { app } = createStaffApp({ prisma, config, mailer: createMailer(config), storage: await createStorage(config), now: () => new Date() });
  const server = serve({ fetch: app.fetch, port: config.port }, (info) => logger.info('server.listening', { port: info.port }));
  const stop = async () => {
    logger.info('server.stopping');
    server.close();
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err) => {
  logger.error('server.start_failed', describeError(err, secrets));
  process.exit(1);
});
