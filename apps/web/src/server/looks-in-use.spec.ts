// GET /api/looks/in-use (routes/looks.ts looksBriefRoute; services/looks.ts inUse): the Templates page's "In use" tab, open to every
// role. It names the company's active look, where it came from (the row's origin, and for a pack import the pack's name and version),
// and its designs with their kind, name, whether they are on, whether a draft waits, and the usage rule as publicRule gives it. It
// never answers a definition, and it reads only the caller's company.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { engineImport } from './engine/root.js';
import { pipelineEngine } from './engine/pipeline.js';
import { forCompany } from './scope.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { resetLookLogs, setLookRenderer } from './services/looks.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

type Json = Record<string, any>;
const pe = await engineImport<{ shippedPack(): Json; packHash(doc: Json): string }>('design/pack');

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
// A listed pack holding the shipped Clean look, as the staff app would publish it.
async function publishPack() {
  const doc = structuredClone(pe.shippedPack());
  Object.assign(doc, { slug: 'test-pack', name: 'Test pack', description: 'For the tests' });
  doc.looks = doc.looks.filter((l: Json) => l.id === 'clean');
  doc.rules = { clean: { 'statement/1': { when: 'occasions', occasionKinds: ['holiday'] } } };
  const pack = await t.prisma.pack.create({ data: { slug: doc.slug, name: doc.name, description: doc.description, status: 'listed' } });
  await t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash: pe.packHash(doc), manifest: { ...doc, files: [] } as object, previews: [] } });
}

describe('the look in use, for every role', () => {
  it('names a shipped look in use with its designs, no rules and no definitions', async () => {
    await saveBrand(t.company);
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    const res = await editor.get('/api/looks/in-use');
    expect(res.status).toBe(200);
    const look = res.body.look;
    expect(look).toMatchObject({ ref: 'shipped:clean', source: 'shipped', name: 'Clean', origin: 'shipped', pack: null, basedOn: null });
    expect(look.compositions.length).toBeGreaterThan(6);
    expect(look.compositions[0]).toEqual({ id: null, kind: 'statement', position: 0, name: expect.any(String), enabled: true, hasDraft: false, rule: null });
    expect(JSON.stringify(res.body)).not.toContain('"definition"');
    expect(JSON.stringify(res.body)).not.toContain('"elements"');
  });

  it('names an imported look in use: its pack, version, designs and rules, and a waiting draft', async () => {
    await saveBrand(t.company);
    await publishPack();
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    const imported = await admin.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    const slug = imported.body.look.slug as string;
    expect((await admin.post(`${BASE}/${slug}/publish`)).status).toBe(200);
    expect((await admin.put(`${BASE}/active`, { ref: `own:${slug}` })).status).toBe(200);
    // a design switched off, and one with a draft waiting
    const own = (await admin.get(`${BASE}/own:${slug}`)).body.look;
    const quote = own.compositions.find((c: Json) => c.kind === 'quote');
    expect((await admin.patch(`${BASE}/${slug}/compositions/${quote.id}`, { enabled: false })).status).toBe(200);
    const first = own.compositions[0];
    expect((await admin.put(`${BASE}/${slug}/compositions/${first.id}/draft`, { definition: { ...first.definition, name: 'Statement, edited' } })).status).toBe(200);

    const editor = t.api(await t.signIn(await t.createUser('editor')));
    const res = await editor.get('/api/looks/in-use');
    expect(res.status).toBe(200);
    const look = res.body.look;
    expect(look).toMatchObject({ ref: `own:${slug}`, source: 'own', slug, origin: 'pack:test-pack@1', pack: { slug: 'test-pack', name: 'Test pack', version: 1 }, basedOn: null });
    const statements = look.compositions.filter((c: Json) => c.kind === 'statement');
    expect(statements[0]).toMatchObject({ id: first.id, hasDraft: true, enabled: true });
    expect(statements[1].rule).toMatchObject({ when: 'occasions', occasionKinds: ['holiday'] });
    expect(look.compositions.find((c: Json) => c.id === quote.id)).toMatchObject({ enabled: false });
    expect(Object.keys(statements[0]).sort()).toEqual(['enabled', 'hasDraft', 'id', 'kind', 'name', 'position', 'rule']);
    expect(JSON.stringify(res.body)).not.toContain('"definition"');
    expect(JSON.stringify(res.body)).not.toContain('Statement, edited');
  });

  it('reads only the caller\'s company: another company sees its own look', async () => {
    await saveBrand(t.company);
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    const made = await admin.post(`${BASE}/duplicate`, { source: 'shipped:loud', slug: 'house', name: 'House look' });
    expect(made.status).toBe(201);
    expect((await admin.post(`${BASE}/house/publish`)).status).toBe(200);
    expect((await admin.put(`${BASE}/active`, { ref: 'own:house' })).status).toBe(200);
    // a copy names the look it was copied from, so the tab can say "Based on Loud"
    expect((await admin.get('/api/looks/in-use')).body.look).toMatchObject({ ref: 'own:house', name: 'House look', origin: 'shipped:loud', basedOn: { ref: 'shipped:loud', name: 'Loud' } });

    const b = await t.makeCompany({ name: 'Company B' });
    const bApi = t.api(await t.asMember(await t.createUser('editor', { company: b }), b));
    await saveBrand(b);
    const theirs = (await bApi.get('/api/looks/in-use')).body.look;
    expect(theirs).toMatchObject({ ref: 'shipped:clean', source: 'shipped' });
    expect(JSON.stringify(theirs)).not.toContain('House look');
  });

  it('refuses a company that is not active', async () => {
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    await t.prisma.company.update({ where: { id: t.company.id }, data: { status: 'waiting' } });
    expect((await editor.get('/api/looks/in-use')).status).toBe(403);
  });
});
