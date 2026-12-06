// Start-up: config (refused when the staff secret is the company app's, or STAFF_URL is its origin), database, a read-only
// migration check (only apps/web migrates), pack runs a stopped process left behind marked failed, then listen.
import { serve } from '@hono/node-server';
import { createStaffApp } from './app.js';
import { loadConfig, logSecretsOf } from './config.js';
import { assertMigrated, createPrisma } from './db.js';
import { describeError, logger } from './log.js';
import { createMailer } from './mail.js';
import { failInterruptedRuns } from './services/pack-publish.js';
import { createPlatformStorage } from './storage/index.js';

let secrets: string[] = [];

async function main() {
  const config = loadConfig();
  secrets = logSecretsOf(config);
  const prisma = createPrisma(config.databaseUrl);
  await assertMigrated(prisma);
  // The storage saved in the Storage page. Without it a production server still starts, so staff can sign in and set it.
  const storage = createPlatformStorage({ prisma, config });
  await storage.current().then((s) => logger.info('storage.ready', { driver: s.kind }), (err) => logger.warn('storage.not_ready', describeError(err, logSecretsOf(config))));
  // Pack checks and publishes run in this process: any a stopped process left queued or running cannot finish, so they fail now.
  const interrupted = await failInterruptedRuns(prisma);
  if (interrupted) logger.warn('pack.runs_interrupted', { count: interrupted });
  const { app, deps } = createStaffApp({ prisma, config, mailer: createMailer(config), storage, now: () => new Date() });
  const server = serve({ fetch: app.fetch, port: config.port }, (info) => logger.info('server.listening', { port: info.port }));
  const stop = async () => {
    logger.info('server.stopping');
    server.close();
    // A run in progress fails now, and its Chrome is closed, rather than at the next start.
    await deps.packs.shutdown().catch(() => undefined);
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
