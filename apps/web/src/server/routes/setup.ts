// Admin only: the guided first setup (web: /setup/<step>). Mounted at /api/setup.
//
//   GET  /           where each step stands, read per company from what is saved (services/setup-status.ts): the AI provider and
//                    budget, the brand (and its logo), an own look in use, the Buffer accounts and routes, the calendar's entries,
//                    the confirmed facts and the pictures, the batches; plus the setup's own record: the steps a person finished or
//                    put off for later, whether they left the setup for later, and whether they finished it
//   PUT  /progress   { step, state } marks one step done or skipped for later; { left: true } or { finished: true } closes the setup
//
// Nothing here saves a setting: each step saves through the route that already owns it (Settings, AI; Settings, Brand; Templates and
// Looks; Buffer accounts; the calendar; the library). This only keeps the record the pages cannot derive, such as "a shipped look was
// chosen here". A company that is not active is refused by requireCompany before anything is read.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps } from '../deps.js';
import { readJson } from '../http.js';
import { requireCompany } from '../middleware.js';
import { getSetting, setSetting } from '../services/ai-config.js';
import { markStep, readProgress, SETTING_SETUP, SETUP_STEPS, setupStatus } from '../services/setup-status.js';
import { companyScope } from '../scope.js';

export { markStep, readProgress, SETTING_SETUP, SETUP_STEPS, type SetupProgress, type SetupStepKey } from '../services/setup-status.js';

const stepKey = z.enum(SETUP_STEPS);
const progressBody = z.union([
  z.object({ step: stepKey, state: z.enum(['done', 'skipped']) }).strict(),
  z.object({ left: z.literal(true) }).strict(),
  z.object({ finished: z.literal(true) }).strict(),
]);

export function setupRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps, 'owner', 'admin'));

  app.get('/', async (c) => c.json(await setupStatus(companyScope(c), deps)));

  app.put('/progress', async (c) => {
    const body = await readJson(c, progressBody);
    let p = readProgress(await getSetting<unknown>(companyScope(c), deps, SETTING_SETUP, null));
    if ('step' in body) p = markStep(p, body.step, body.state);
    else if ('left' in body) p = { ...p, left: true };
    else p = { ...p, finished: true };
    await setSetting(companyScope(c), deps, SETTING_SETUP, p);
    return c.json(await setupStatus(companyScope(c), deps));
  });

  return app;
}
