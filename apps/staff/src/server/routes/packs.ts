// Template packs: staff upload a pack (one .json file, the qerr-pack/1 document with its files' bytes) to see its problems and the sample
// picture of every composition, publish it as the next version, and list or hide a pack. Every route needs a staff session (app.ts mounts
// this below requireStaff); a company user's session is not one. The two upload routes take bodies up to 32 MB (middleware.ts
// BODY_LIMITS); the document itself is at most 24 MB (the engine's PACK_LIMITS). See deploy/README.md, "Publishing a pack".
import { Hono } from 'hono';
import { z } from 'zod';
import type { StaffDeps, StaffEnv } from '../deps.js';
import { logger } from '../log.js';
import { HttpError } from '../middleware.js';
import { createPackPublisher, PACK_STATUSES } from '../services/pack-publish.js';

// The largest pack document (the engine's PACK_LIMITS.bytes).
export const PACK_FILE_MAX = 24 * 1024 * 1024;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const statusBody = z.object({ status: z.enum(PACK_STATUSES) }).strict();

// The one file of a multipart form (field "file"), read as JSON. A wrong shape is a 400 with a sentence; the bytes are not echoed.
async function readPack(c: { req: { parseBody(): Promise<Record<string, unknown>> } }): Promise<{ doc: unknown; form: Record<string, unknown> }> {
  let form: Record<string, unknown>;
  try { form = await c.req.parseBody(); } catch { throw new HttpError(400, 'Send the pack as multipart form data in a field named "file"'); }
  const file = form.file;
  if (!(file instanceof File)) throw new HttpError(400, 'Send the pack as multipart form data in a field named "file"');
  if (!/\.json$/i.test(file.name)) throw new HttpError(400, 'A pack is one .json file');
  if (file.size === 0) throw new HttpError(400, 'The file is empty');
  if (file.size > PACK_FILE_MAX) throw new HttpError(413, 'A pack is at most 24 MB');
  try {
    return { doc: JSON.parse(await file.text()) as unknown, form };
  } catch {
    throw new HttpError(400, 'The file is not JSON');
  }
}

export function packRoutes(deps: StaffDeps): Hono<StaffEnv> {
  const app = new Hono<StaffEnv>();
  const packs = createPackPublisher(deps);

  app.get('/', async (c) => c.json(await packs.list()));

  // Checks a pack and draws every composition; stores nothing.
  app.post('/upload', async (c) => {
    const { doc } = await readPack(c);
    const r = await packs.check(doc);
    return c.json({ problems: r.problems, previews: r.gates.map(packs.view) });
  });

  // The same file again, with confirm=true: publishes it as the next version when it has no problems.
  app.post('/publish', async (c) => {
    const { doc, form } = await readPack(c);
    if (form.confirm !== 'true') throw new HttpError(400, 'Publishing needs confirm=true with the file');
    const staff = c.get('staff');
    const r = await packs.publish(staff, doc);
    if (!r.ok) return c.json({ error: r.problems[0] ?? 'The pack was not published', problems: r.problems, ...('previews' in r ? { previews: r.previews } : {}) }, r.status);
    logger.info('pack.published', { requestId: c.get('requestId'), staffId: staff.id, slug: r.pack.slug, version: r.version });
    return c.json(r, 201);
  });

  app.post('/:slug/status', async (c) => {
    const slug = c.req.param('slug');
    if (!SLUG.test(slug)) throw new HttpError(404, 'Not found');
    const parsed = statusBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, `status must be one of ${PACK_STATUSES.join(', ')}`);
    const staff = c.get('staff');
    const pack = await packs.setStatus(staff, slug, parsed.data.status);
    if (!pack) throw new HttpError(404, 'Not found');
    if (pack === 'empty') throw new HttpError(409, 'This pack has no published version, so there is nothing to list');
    logger.info('pack.status_changed', { requestId: c.get('requestId'), staffId: staff.id, slug, status: pack.status });
    return c.json({ slug: pack.slug, status: pack.status });
  });

  app.get('/:slug/versions/:version/previews/:n', async (c) => {
    const { slug, version, n } = c.req.param();
    if (!SLUG.test(slug) || !/^[1-9][0-9]{0,5}$/.test(version) || !/^(0|[1-9][0-9]{0,3})$/.test(n)) throw new HttpError(404, 'Not found');
    const bytes = await packs.preview(slug, Number(version), Number(n));
    if (!bytes) throw new HttpError(404, 'Not found');
    return c.body(new Uint8Array(bytes), 200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600' });
  });

  return app;
}
