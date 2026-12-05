// The body limit: 1 MB on every /api route, 32 MB on exactly POST /api/packs/upload and POST /api/packs/publish.
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { StaffEnv } from './deps.js';
import { BODY_LIMITS, PACK_BODY_LIMIT, requestBodyLimit } from './middleware.js';

const MB = 1024 * 1024;
const app = new Hono<StaffEnv>();
app.use('/api/*', requestBodyLimit);
app.all('/api/*', async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength }));

const post = (path: string, bytes: number, method = 'POST') =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, body: Buffer.alloc(bytes, 120) });

describe('the request body limit', () => {
  it('names exactly the two pack routes, at 32 MB', () => {
    expect(BODY_LIMITS).toEqual({ '/api/packs/upload': 32 * MB, '/api/packs/publish': 32 * MB });
    expect(PACK_BODY_LIMIT).toBe(32 * MB);
    expect(Object.isFrozen(BODY_LIMITS)).toBe(true);
  });

  it('refuses a 2 MB body to every other /api route', async () => {
    for (const path of ['/api/me', '/api/companies', '/api/platform/waitlist', '/api/packs/other', '/api/packs/upload/x', '/api/packs/publish2', '/api/auth/sign-in/email']) {
      const res = await post(path, 2 * MB);
      expect(res.status, path).toBe(413);
    }
    expect((await post('/api/me', 1024)).status).toBe(200);
  });

  it('takes 2 MB on the two pack routes, and refuses more than 32 MB there', async () => {
    for (const path of Object.keys(BODY_LIMITS)) {
      expect((await post(path, 2 * MB)).status, path).toBe(200);
      expect((await post(path, 31 * MB)).status, path).toBe(200);
      expect((await post(path, 33 * MB)).status, path).toBe(413);
    }
  });

  it('applies the larger limit to POST only', async () => {
    expect((await post('/api/packs/upload', 2 * MB, 'PUT')).status).toBe(413);
  });
});
