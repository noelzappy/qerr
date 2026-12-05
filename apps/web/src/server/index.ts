// Start-up: config, database, migration check, storage (the staff panel's settings), jobs, then listen.
import { serve } from '@hono/node-server';
import { createAppAndDeps } from './app.js';
import { connectLookRenderer } from './services/look-render.js';
import { loadConfig } from './config.js';
import { reconcileActivity } from './services/activity.js';
import { endInterruptedSends } from './services/schedule.js';
import { seedStarterPackAtStart } from './services/packs.js';
import { assertMigrated, createPrisma } from './db.js';
import { createBossJobs } from './jobs/index.js';
import { describeError, logger } from './log.js';
import { createMailer } from './mail.js';
import { setRenderLimits } from './services/render-limit.js';
import { createPlatformStorage } from './storage/index.js';

async function main() {
  const config = loadConfig();
  const prisma = createPrisma(config.databaseUrl);
  await assertMigrated(prisma);
  // The template library's starter pack: the engine's shipped looks, a new version only when they changed (logged on failure, never fatal).
  await seedStarterPackAtStart({ prisma });
  // How many images are drawn at once, and how many previews may wait (RENDER_CONCURRENCY, RENDER_QUEUE_MAX). The engine reads the same
  // RENDER_CONCURRENCY from the environment for its machine-wide Chrome slots.
  setRenderLimits({ concurrency: config.renderConcurrency, queueMax: config.renderQueueMax, queueMaxPerCompany: config.renderQueueMaxPerCompany });
  logger.info('render.limits', { concurrency: config.renderConcurrency, queueMax: config.renderQueueMax, queueMaxPerCompany: config.renderQueueMaxPerCompany });
  const jobs = createBossJobs({ databaseUrl: config.databaseUrl, renderConcurrency: config.renderConcurrency });
  const now = () => new Date();
  // Storage is what a staff member saved in the staff panel (Storage). Read once now so the first request finds it; without it, a
  // production server still starts and every storage call answers "Storage is not set up yet" until staff save it.
  const storage = createPlatformStorage({ prisma, config, fetchImpl: fetch, now });
  await storage.current().then((s) => logger.info('storage.ready', { driver: s.kind }), (err) => logger.warn('storage.not_ready', describeError(err)));
  const { app, deps } = createAppAndDeps({
    prisma, config, fetchImpl: fetch, storage, jobs, mailer: createMailer(config, fetch), now,
  });
  // Before the workers start: anything still marked as running belongs to the process that just stopped.
  const orphaned = await reconcileActivity(deps).catch(() => ({ failed: 0 }));
  if (orphaned.failed) logger.info('activity.reconciled', orphaned);
  // A send whose job pg-boss shows as no longer active (the process that ran it stopped) loses its claim and is ended as interrupted
  // (its in-flight deliveries are already `unknown`). A send another process may still be running is left alone.
  const interrupted = await endInterruptedSends(deps).catch((err) => { logger.error('send.interrupted_check_failed', describeError(err)); return 0; });
  if (interrupted) logger.warn('send.interrupted', { sends: interrupted });
  // The Looks pages' previews and render checks draw with the engine (RENDER_CONCURRENCY at a time, through the render queue).
  connectLookRenderer(deps);
  await jobs.start(deps);
  const server = serve({ fetch: app.fetch, port: config.port }, (info) => logger.info('server.listening', { port: info.port }));

  const stop = async () => {
    logger.info('server.stopping');
    server.close();
    await jobs.stop().catch(() => {});
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err) => {
  logger.error('server.start_failed', describeError(err));
  process.exit(1);
});
