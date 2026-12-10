// The template library in the company app (services/packs.ts), mounted at /api/packs. Every route needs a member of an active company
// (requireCompany); trying, importing and updating are for owners and admins (an editor gets 403, on the server); the library's samples
// of a look with no stored previews are for every role. The packs and their versions are one global, read-only catalogue (every company
// reads the same); the imports are the company's own looks.
//
//   GET  /                                    the listed packs, each with its latest version's looks and signed preview links
//   GET  /imports                             the company's imported looks: { slug, name, status, pack, version, lookId, edited,
//                                             waiting (designs with a draft to publish), updateAvailable, latestVersion }
//   POST /imports/:slug/update                { confirm: true }: the newest listed version that holds the look; in place (into drafts and
//                                             the gate) when the look is unedited, a new look beside it otherwise: { mode, look, reason? }
//   GET  /:slug/versions/:version             one version: its looks with their designs per kind and rules, its files (no bytes)
//   POST /:slug/versions/:version/try         { lookId, kinds? }: the look drawn with the company's brand, nothing stored: { samples };
//                                             501 without a renderer
//   GET  /:slug/versions/:version/looks/:lookId/samples
//                                             any member: a look with no stored previews (the starter pack's) drawn with the company's
//                                             brand for the library, as try draws it, nothing stored: { samples }; 409 for a look with stored
//                                             previews, 404 for a look the version does not have (or a malformed id), 501 without a renderer
//   POST /:slug/versions/:version/import      { lookId }: the look as a draft of the company's own (the whole version checked again):
//                                             201 { look }
// Packs are named by slug and versions by number; no row id of the library is answered.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps } from '../deps.js';
import { notFound, readJson } from '../http.js';
import { requireCompany, requireRole } from '../middleware.js';
import { lookRenderer, PREVIEW_UNAVAILABLE } from '../services/looks.js';
import { packsFor } from '../services/packs.js';
import { companyScope } from '../scope.js';

const lookId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'A look id is lowercase letters, digits and -');
const tryBody = z.object({ lookId, kinds: z.array(z.string().min(1).max(20)).min(1).max(7).optional() }).strict();
const importBody = z.object({ lookId }).strict();
const updateBody = z.object({ confirm: z.literal(true) }).strict();
const versionOf = (raw: string) => (/^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : 0);

export function packRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));
  const admin = requireRole('owner', 'admin');
  const packs = packsFor(deps);

  app.get('/', async (c) => c.json({ packs: await packs.listPacks() }));

  app.get('/imports', async (c) => c.json({ imports: await packs.listImports(companyScope(c)) }));

  app.post('/imports/:slug/update', admin, async (c) => {
    await readJson(c, updateBody);
    // what is drawn does not change (new designs wait in drafts; a look in use whose settings would change gets a new look beside it)
    return c.json(await packs.updateImport(companyScope(c), c.get('user'), c.req.param('slug')));
  });

  app.get('/:slug/versions/:version', async (c) => c.json({ pack: await packs.getVersion(c.req.param('slug'), versionOf(c.req.param('version'))) }));

  app.post('/:slug/versions/:version/try', admin, async (c) => {
    if (!lookRenderer()) return c.json({ error: PREVIEW_UNAVAILABLE }, 501);
    const body = await readJson(c, tryBody);
    const r = await packs.tryLook(companyScope(c), c.get('user').id, c.req.param('slug'), versionOf(c.req.param('version')), body);
    return c.json({ samples: r.samples, ...(r.superseded ? { superseded: true } : {}) });
  });

  app.get('/:slug/versions/:version/looks/:lookId/samples', async (c) => {
    if (!lookRenderer()) return c.json({ error: PREVIEW_UNAVAILABLE }, 501);
    const id = lookId.safeParse(c.req.param('lookId'));
    if (!id.success) throw notFound('That look is not in this version of the pack');
    const r = await packs.sampleLook(companyScope(c), c.get('user').id, c.req.param('slug'), versionOf(c.req.param('version')), id.data);
    return c.json({ samples: r.samples, ...(r.superseded ? { superseded: true } : {}) });
  });

  app.post('/:slug/versions/:version/import', admin, async (c) => {
    const body = await readJson(c, importBody);
    const look = await packs.importLook(companyScope(c), c.get('user'), c.req.param('slug'), versionOf(c.req.param('version')), body.lookId);
    return c.json({ look }, 201);
  });

  return app;
}
