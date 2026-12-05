// Serves the local storage driver's files. Only mounted work happens when the driver is 'local'; otherwise these 404.
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../deps.js';
import type { LocalStorage } from '../storage/local.js';
import { requireActiveCompany, requireMember } from '../middleware.js';
import { companyScope } from '../scope.js';
import { assertCompanyKey, assertSafeKey, isPackKey, StorageError } from '../storage/types.js';

// Storage that is not set up (production, nothing saved) is not local either: these routes answer 404, as for an S3 deployment, so an
// anonymous caller learns nothing about the deployment's state.
const isLocal = (s: Deps['storage']): s is LocalStorage => {
  try {
    return s.kind === 'local';
  } catch {
    return false;
  }
};

export function localStorageRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  async function serve(key: string, scope: { companyId: string } | null) {
    try {
      assertSafeKey(key);
      // a template pack's file or preview (packs/...) is shared by every active company; any other key must be the company's own
      if (scope && !isPackKey(key)) assertCompanyKey(scope, key);
    } catch {
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    const storage = deps.storage;
    try {
      const head = await storage.headObject(key);
      if (!head.exists) throw new StorageError('Object not found', 'not_found');
      const body = await storage.getObject(key);
      return new Response(new Uint8Array(body), {
        headers: {
          'content-type': head.contentType ?? 'application/octet-stream',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'private, max-age=60',
        },
      });
    } catch {
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
  }

  // A key from the path, or null when its percent-encoding is malformed (`%E0`): that is a key nobody has, so 404, never a 500.
  const decodedKey = (raw: string): string | null => {
    try { return decodeURIComponent(raw); } catch { return null; }
  };

  // /api/_local-storage/<key>?exp=&sig=: needs the session's active company, and only that company's keys answer (404 otherwise), and
  // the template library's shared keys under packs/.
  app.get('/api/_local-storage/*', requireMember(deps), requireActiveCompany, async (c) => {
    const storage = deps.storage;
    if (!isLocal(storage)) return c.json({ error: 'Not found' }, 404);
    const key = decodedKey(c.req.path.replace(/^\/api\/_local-storage\//, ''));
    if (key === null) return c.json({ error: 'Not found' }, 404);
    const exp = Number(c.req.query('exp'));
    const sig = c.req.query('sig') ?? '';
    if (!storage.verify(key, exp, sig)) return c.json({ error: 'This link has expired or is not valid' }, 403);
    return await serve(key, companyScope(c));
  });

  // /_local-public/<key>: only keys under the public prefix
  app.get('/_local-public/*', async (c) => {
    const storage = deps.storage;
    if (!isLocal(storage)) return c.json({ error: 'Not found' }, 404);
    const key = decodedKey(c.req.path.replace(/^\/_local-public\//, ''));
    if (key === null || !storage.isPublicKey(key)) return c.json({ error: 'Not found' }, 404);
    return await serve(key, null);
  });

  return app;
}
