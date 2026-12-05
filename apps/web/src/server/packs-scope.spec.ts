// Packs and the company boundary: the library (packs, versions, try) is one global, read-only catalogue that every active company reads
// alike; an imported look is its company's own. Company B cannot see, update or draw company A's imported look (404, as a look that does
// not exist); a company that is not active is refused on every /api/packs route; an editor reads the library but cannot try, import or
// update (403, on the server).
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dbFor } from './scope.js';
import { seedStarterPack, STARTER_SLUG } from './services/packs.js';
import { setLookRenderer, type LookRenderer } from './services/looks.js';
import { createLocalStorage } from './storage/local.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(async () => { await t.reset(); await seedStarterPack(t.deps); });
afterEach(() => setLookRenderer(null));

const IMPORT = `/api/packs/${STARTER_SLUG}/versions/1/import`;
const TRY = `/api/packs/${STARTER_SLUG}/versions/1/try`;

async function twoCompanies() {
  const aApi = t.api(await t.signIn(await t.createUser('admin')));
  const made = await aApi.post(IMPORT, { lookId: 'clean' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const b = await t.makeCompany({ name: 'Company B' });
  const bApi = t.api(await t.asMember(await t.createUser('owner', { company: b }), b));
  return { aApi, bApi, b, slug: made.body.look.slug as string };
}

describe('an imported look and the company boundary', () => {
  it('is invisible to B: B\'s imports list is empty, and updating, reading or drawing it answers 404 like a missing look', async () => {
    const { bApi, slug } = await twoCompanies();
    expect((await bApi.get('/api/packs/imports')).body.imports).toEqual([]);
    const update = await bApi.post(`/api/packs/imports/${slug}/update`, { confirm: true });
    const missing = await bApi.post('/api/packs/imports/no-such-look/update', { confirm: true });
    expect(update.status).toBe(404);
    expect({ ...update.body, requestId: null }).toEqual({ ...missing.body, requestId: null });
    expect((await bApi.get(`/api/settings/looks/own:${slug}`)).status).toBe(404);
    const drawn: unknown[] = [];
    setLookRenderer({ preview: async (req) => { drawn.push(req); return { samples: [] }; } } as LookRenderer);
    expect((await bApi.post('/api/settings/looks/preview', { ref: `own:${slug}` })).status).toBe(404);
    expect(drawn).toEqual([]);
    // A's look is unchanged and B holds no look
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(1);
    expect((await dbFor(t.deps, t.scope).brandLook.findFirstOrThrow()).origin).toBe(`pack:${STARTER_SLUG}@1`);
  });

  it('lets B import the same pack look as its own, separate look', async () => {
    const { bApi, b, slug } = await twoCompanies();
    const mine = await bApi.post(IMPORT, { lookId: 'clean' });
    expect(mine.status).toBe(201);
    expect(mine.body.look.slug).toBe(slug); // slugs are per company
    expect(await dbFor(t.deps, { companyId: b.id }).brandLook.count()).toBe(1);
    const list = (await bApi.get('/api/packs/imports')).body.imports;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain((await dbFor(t.deps, t.scope).brandLook.findFirstOrThrow()).id);
  });

  it('shows B the same library as A, without any company row in it', async () => {
    const { aApi, bApi } = await twoCompanies();
    const a = (await aApi.get('/api/packs')).body;
    const b = (await bApi.get('/api/packs')).body;
    expect(b).toEqual(a);
    const versionId = (await t.prisma.packVersion.findFirstOrThrow()).id;
    expect(JSON.stringify(b)).not.toContain(versionId);
    expect(JSON.stringify((await bApi.get(`/api/packs/${STARTER_SLUG}/versions/1`)).body)).not.toContain(versionId);
  });
});

describe('who may use the library', () => {
  it.each(['waiting', 'declined', 'disabled'] as const)('refuses every /api/packs route for a %s company', async (status) => {
    const c = await t.makeCompany({ status });
    const api = t.api(await t.asMember(await t.createUser('owner', { company: c }), c));
    const calls: Array<[string, string]> = [
      ['GET', '/api/packs'], ['GET', '/api/packs/imports'], ['GET', `/api/packs/${STARTER_SLUG}/versions/1`],
      ['POST', TRY], ['POST', IMPORT], ['POST', '/api/packs/imports/clean-2/update'],
    ];
    for (const [method, url] of calls) {
      const res = method === 'GET' ? await api.get(url) : await api.post(url, { lookId: 'clean', confirm: true });
      expect(res.status, `${method} ${url}`).toBe(403);
    }
    expect(await dbFor(t.deps, { companyId: c.id }).brandLook.count()).toBe(0);
  });

  it('lets an editor read the library and the imports, and refuses them try, import and update (403)', async () => {
    const aApi = t.api(await t.signIn(await t.createUser('admin')));
    const slug = (await aApi.post(IMPORT, { lookId: 'clean' })).body.look.slug;
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    setLookRenderer({ preview: async () => ({ samples: [] }) } as LookRenderer);
    expect((await editor.get('/api/packs')).status).toBe(200);
    expect((await editor.get(`/api/packs/${STARTER_SLUG}/versions/1`)).status).toBe(200);
    expect((await editor.get('/api/packs/imports')).status).toBe(200);
    expect((await editor.post(TRY, { lookId: 'clean' })).status).toBe(403);
    expect((await editor.post(IMPORT, { lookId: 'loud' })).status).toBe(403);
    expect((await editor.post(`/api/packs/imports/${slug}/update`, { confirm: true })).status).toBe(403);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(1);
  });
});

describe('pack files in storage', () => {
  it('the local driver\'s signed link serves a packs/ key to any member of an active company, never to a waiting one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-packs-'));
    const local = createLocalStorage({ dir, appUrl: 'http://localhost:3000', secret: 'k', now: t.now });
    const app = (await import('./app.js')).createAppAndDeps({ ...t.deps, storage: local }).app;
    const key = 'packs/00000000-0000-4000-8000-000000000001/1/preview.png';
    await local.putObject(key, Buffer.from('a-preview'), 'image/png');
    const url = new URL(await local.presignGet(key, 60));
    const other = await t.makeCompany();
    const asB = await app.request(url.pathname + url.search, { headers: { cookie: await t.asMember(await t.createUser('editor', { company: other }), other) } });
    expect(asB.status).toBe(200);
    expect(asB.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await asB.text()).toBe('a-preview');
    const waiting = await t.makeCompany({ status: 'waiting' });
    const asWaiting = await app.request(url.pathname + url.search, { headers: { cookie: await t.asMember(await t.createUser('owner', { company: waiting }), waiting) } });
    expect(asWaiting.status).toBe(403);
    // a key that starts like a pack key but climbs out of packs/, signed properly so that only the key check stands in the way
    await local.putObject(`${t.company.id}/vault/x`, Buffer.from('a-private'), 'text/plain');
    const signed = (key: string) => {
      const exp = Math.floor(t.now().getTime() / 1000) + 60;
      return `/api/_local-storage/${encodeURIComponent(key)}?exp=${exp}&sig=${createHmac('sha256', 'k').update(`local-storage\n${key}\n${exp}`).digest('base64url')}`;
    };
    const cookie = await t.asMember(await t.createUser('editor', { company: other }), other);
    // the same way of writing a link reaches a real pack key (so the refusal below is the key check, not the signature)
    expect((await app.request(signed(key), { headers: { cookie } })).status).toBe(200);
    const sneaky = await app.request(signed(`packs/../${t.company.id}/vault/x`), { headers: { cookie } });
    expect(sneaky.status).toBe(404);
    expect(await sneaky.json()).toEqual({ error: 'Not found' });
  });
});
