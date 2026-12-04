// A company that is not active gets nothing: every company route, read from the app's own route table, refuses its owner.
// The rule (middleware.ts requireActiveCompany): waiting → 403 { waitlist: true }; declined or disabled → 403 { status }.
// Only the routes a person needs to see where they stand, and to create or choose a company, still answer.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CompanyStatus } from './deps.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

// Routes that are not a company's: public, signed-in-only, or reached by a token or a signed link rather than a session's company.
const NOT_COMPANY_ROUTES = [
  /^\/healthz$/,
  /^\/api\/app$/,
  /^\/api\/me$/,
  /^\/api\/companies$/,
  /^\/api\/session\/company$/,
  /^\/api\/waitlist$/,
  /^\/api\/auth\//,
  /^\/api\/invites\/(:token|accept)$/, // the invite link itself (public, by token)
  /^\/api\/_local-storage\//, // signed links (storage checks the signature)
  /^\/_local-public\//,
  /^\/api\/\*$/, // the 404 fallback
  /^\/\*$/, // the web app
];

const ID = '00000000-0000-4000-8000-0000000000aa';
const concrete = (path: string) => path.replace(/:[^/]+/g, ID).replace(/\*/g, 'x');

function companyRoutes(): Array<{ method: string; path: string }> {
  const seen = new Set<string>();
  const out: Array<{ method: string; path: string }> = [];
  for (const r of t.app.routes) {
    if (r.method === 'ALL') continue; // middleware (use) and catch-alls
    if (NOT_COMPANY_ROUTES.some((re) => re.test(r.path))) continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: r.method, path: r.path });
  }
  return out;
}

async function ownerOf(status: CompanyStatus): Promise<string> {
  const company = await t.makeCompany({ status, name: `A ${status} company` });
  const user = await t.createUser('editor', { company: null });
  await t.addMember(company, user, 'owner');
  return t.asMember(user, company);
}

async function call(cookies: string, method: string, url: string) {
  const res = await t.app.request(url, {
    method,
    headers: { cookie: cookies, origin: t.config.appOrigin, 'content-type': 'application/json' },
    body: method === 'GET' || method === 'HEAD' ? undefined : '{}',
  });
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body };
}

describe('the waitlist gate', () => {
  it('finds the company routes in the app', () => {
    const routes = companyRoutes();
    expect(routes.length).toBeGreaterThan(50);
    expect(routes).toContainEqual({ method: 'GET', path: '/api/batches' });
    expect(routes).toContainEqual({ method: 'GET', path: '/api/brand/logo-mark.png' });
  });

  it('refuses every company route for a waiting company with { waitlist: true }', async () => {
    const cookies = await ownerOf('waiting');
    const wrong: string[] = [];
    for (const { method, path } of companyRoutes()) {
      const res = await call(cookies, method, concrete(path));
      const body = res.body as { waitlist?: unknown };
      if (res.status !== 403 || body?.waitlist !== true) wrong.push(`${method} ${path}: ${res.status} ${JSON.stringify(res.body).slice(0, 80)}`);
    }
    expect(wrong).toEqual([]);
  });

  it.each(['declined', 'disabled'] as const)('refuses every company route for a %s company with its status', async (status) => {
    const cookies = await ownerOf(status);
    const wrong: string[] = [];
    for (const { method, path } of companyRoutes()) {
      const res = await call(cookies, method, concrete(path));
      const body = res.body as { status?: unknown; waitlist?: unknown };
      if (res.status !== 403 || body?.status !== status || body?.waitlist !== undefined) wrong.push(`${method} ${path}: ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it.each(['waiting', 'declined', 'disabled'] as const)('still answers /api/me, /api/companies, /api/session/company and /api/waitlist for a %s company', async (status) => {
    const cookies = await ownerOf(status);
    const me = await call(cookies, 'GET', '/api/me');
    expect(me.status).toBe(200);
    const active = (me.body as { active: { id: string; status: string } }).active;
    expect(active.status).toBe(status);
    expect((await call(cookies, 'GET', '/api/companies')).status).toBe(200);
    expect(await call(cookies, 'GET', '/api/waitlist')).toEqual({ status: 200, body: { status } });
    const res = await t.app.request('/api/session/company', {
      method: 'POST',
      headers: { cookie: cookies, origin: t.config.appOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: active.id }),
    });
    expect(res.status).toBe(200);
    // and creating another company is open to them
    const made = await t.app.request('/api/companies', {
      method: 'POST',
      headers: { cookie: cookies, origin: t.config.appOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Another try' }),
    });
    expect(made.status).toBe(201);
  });
});
