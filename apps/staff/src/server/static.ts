// Serves the built staff pages from dist/web, with history fallback so /companies opens the app.
// Copied from apps/web/src/server/static.ts (the staff app imports nothing from apps/web).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MiddlewareHandler } from 'hono';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

// The staff app's folder (the one with its package.json), whether the server runs from src/ (tsx, tests) or dist/src/.
export function staffRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name === '@qerr/staff') return dir;
    } catch { /* keep walking */ }
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
}

export function spaHandler(dir: string = path.join(staffRoot(), 'dist', 'web')): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next();
    const urlPath = decodeURIComponent(new URL(c.req.url).pathname);
    if (urlPath === '/api' || urlPath.startsWith('/api/') || urlPath === '/healthz') return next();
    const rel = path.normalize(urlPath).replace(/^([/\\])+/, '');
    const file = path.join(dir, rel);
    if (file !== dir && !file.startsWith(dir + path.sep)) return c.json({ error: 'Not found' }, 404);

    const send = async (target: string, immutable: boolean) => {
      const body = await fsp.readFile(target);
      return new Response(new Uint8Array(body), {
        headers: {
          'content-type': TYPES[path.extname(target)] ?? 'application/octet-stream',
          'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        },
      });
    };
    try {
      const stat = await fsp.stat(file);
      if (stat.isFile()) return await send(file, urlPath.startsWith('/assets/'));
    } catch { /* not a file: fall through */ }
    if (path.extname(urlPath)) return c.json({ error: 'Not found' }, 404);
    try {
      return await send(path.join(dir, 'index.html'), false);
    } catch {
      return c.json({ error: 'The staff pages have not been built. Run "npm run build --workspace @qerr/staff".' }, 404);
    }
  };
}
