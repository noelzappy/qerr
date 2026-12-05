// A PINNING test: the look routes (/api/settings/looks) are already for owners and admins only (requireCompany(deps, 'owner', 'admin')
// on the whole router), and a look of one company is a 404 for another. The Templates, Advanced move changes no server code; this
// keeps it so. An editor reads the active look through /api/looks/brief, which is open to every role.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';
import { forCompany } from './scope.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { resetLookLogs, setLookRenderer } from './services/looks.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

let t: TestApp;
let root: string;
beforeAll(async () => { t = await createTestApp(); root = (await pipelineEngine()).root; });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); resetLookLogs(); });
afterEach(() => setLookRenderer(null));

const BASE = '/api/settings/looks';
async function saveBrand(company: Pick<TestCompany, 'id'>) {
  const full = `${company.id}/brand/full.png`, mark = `${company.id}/brand/mark.png`;
  await t.storage.putObject(full, fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', 'logo-full.png')), 'image/png');
  await t.storage.putObject(mark, fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', 'logo-mark.png')), 'image/png');
  return forCompany(t.prisma, company.id).brandProfile.create({ data: {
    companyId: company.id, settings: currentSettings(null) as object, logoFullKey: full, logoFullWidth: 720, logoFullHeight: 160, logoMarkKey: mark,
  } });
}

describe('who may change a look', () => {
  it('refuses an editor, lets an admin, and answers another company with 404', async () => {
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    await saveBrand(t.company);
    const made = await admin.post(`${BASE}/duplicate`, { source: 'shipped:retail', slug: 'house', name: 'House look' });
    expect(made.status).toBe(201);
    const comp = made.body.look.compositions[0] as { id: string };
    const draftPath = `${BASE}/house/compositions/${comp.id}/draft`;
    const own = (await admin.get(`${BASE}/own:house`)).body.look;
    const definition = own.compositions[0].definition ?? own.compositions[0];

    // An editor cannot copy a look or save a composition draft.
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    expect((await editor.post(`${BASE}/duplicate`, { source: 'shipped:retail', slug: 'sneaky', name: 'Sneaky' })).status).toBe(403);
    expect((await editor.put(draftPath, { definition })).status).toBe(403);
    expect((await editor.get(BASE)).status).toBe(403);
    // ... but reads the active look through the open route.
    expect((await editor.get('/api/looks/brief')).status).toBe(200);

    // An admin's draft save passes the role check (whatever it then says about the definition, it is not 403 or 404).
    const adminDraft = await admin.put(draftPath, { definition });
    expect([403, 404]).not.toContain(adminDraft.status);
    expect((await admin.post(`${BASE}/duplicate`, { source: 'shipped:retail', slug: 'second', name: 'Second' })).status).toBe(201);

    // A member of another company finds nothing of it.
    const b = await t.makeCompany({ name: 'Company B' });
    const bApi = t.api(await t.asMember(await t.createUser('admin', { company: b }), b));
    await saveBrand(b);
    expect((await bApi.put(draftPath, { definition })).status).toBe(404);
    expect((await bApi.get(`${BASE}/own:house`)).status).toBe(404);
  });
});
