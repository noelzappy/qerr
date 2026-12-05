// /api/setup: where each step of the guided setup stands, read per company from what is saved, and the record of steps put off for later.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { markStep, readProgress, SETUP_STEPS } from './routes/setup.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(async () => { await t.reset(); });

type Api = ReturnType<TestApp['api']>;

// The brand saved through Settings, Brand, as the brand step does.
async function saveBrand(api: Api, name = 'Fernhill Bakery') {
  const brand = await api.get('/api/settings/brand');
  expect((await api.put('/api/settings/brand', { ...brand.body.settings, name, website: 'fernhill.example', tagline: 'Bread every morning' })).status).toBe(200);
}

describe('the steps', () => {
  it('are, in order: the AI key, the brand, the templates, channels, occasions, the library and the first batch', async () => {
    expect([...SETUP_STEPS]).toEqual(['ai', 'brand', 'templates', 'channels', 'occasions', 'library', 'batch']);
    const { api } = await t.signedIn('admin');
    expect(Object.keys((await api.get('/api/setup')).body.steps)).toEqual([...SETUP_STEPS]);
  });

  it('are for owners and admins only', async () => {
    expect((await t.api().get('/api/setup')).status).toBe(401);
    const { api } = await t.signedIn('editor');
    expect((await api.get('/api/setup')).status).toBe(403);
    expect((await api.put('/api/setup/progress', { left: true })).status).toBe(403);
  });

  it('are refused to a company on the waitlist, as every company route is (Stage 1), and nothing is recorded', async () => {
    const waiting = await t.makeCompany({ status: 'waiting', ownerEmail: 'waiting-owner@example.test' });
    const api = t.api(await t.asMember(waiting.owner!, waiting));
    const read = await api.get('/api/setup');
    expect(read.status).toBe(403);
    expect(read.body).toMatchObject({ waitlist: true });
    expect((await api.put('/api/setup/progress', { step: 'ai', state: 'skipped' })).status).toBe(403);
    expect(await t.prisma.companySetting.count({ where: { companyId: waiting.id } })).toBe(0);
  });
});

describe('where each step stands', () => {
  it('starts with nothing saved', async () => {
    const { api } = await t.signedIn('admin');
    const first = await api.get('/api/setup');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      brandSaved: false,
      steps: {
        ai: { done: false, missing: 'provider', providers: 0 },
        brand: { done: false, logo: false },
        templates: { done: false, activeRef: 'shipped:clean', ownActive: false },
        channels: { done: false, accounts: 0, routes: 0 },
        occasions: { done: false, entries: 0 },
        library: { done: false, facts: 0, pictures: 0 },
        batch: { done: false },
      },
      progress: { done: [], skipped: [], left: false, finished: false },
    });
  });

  it('the AI step is done only with a provider ticked for drafting and a monthly budget', async () => {
    const { api } = await t.signedIn('admin');
    const ai = async () => (await api.get('/api/setup')).body.steps.ai;
    // A budget alone (a provider needs a key, which a test never holds: the row is written as the provider route would)
    expect((await api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 25 })).status).toBe(200);
    expect(await ai()).toMatchObject({ done: false, missing: 'provider' });
    const provider = await t.db.aiProvider.create({ data: { companyId: t.company.id, name: 'Test', kind: 'anthropic', baseUrl: 'https://example.invalid', model: 'm', keyCipher: 'x', keyVersion: 1, keyLast4: '0000', tasks: ['research'], enabled: true } });
    // a provider for research only does not draft
    expect(await ai()).toMatchObject({ done: false, missing: 'provider', providers: 1 });
    await t.db.aiProvider.update({ where: { id: provider.id }, data: { tasks: ['draft'] } });
    expect(await ai()).toMatchObject({ done: true, missing: null });
    await t.db.companySetting.delete({ where: { companyId_key: { companyId: t.company.id, key: 'monthlyBudgetUsd' } } });
    expect(await ai()).toMatchObject({ done: false, missing: 'budget' });
  });

  it('the brand step follows the saved brand, and reports the logo apart', async () => {
    const { api } = await t.signedIn('admin');
    await saveBrand(api);
    const s = (await api.get('/api/setup')).body;
    expect(s.brandSaved).toBe(true);
    expect(s.steps.brand).toEqual({ done: true, logo: false });
  });

  it('the templates step is done with an own look in use, or once a person settled it here; a shipped look in use is not enough', async () => {
    const { api } = await t.signedIn('admin');
    await saveBrand(api);
    const templates = async () => (await api.get('/api/setup')).body.steps.templates;
    expect((await api.put('/api/settings/looks/active', { ref: 'shipped:loud' })).status).toBe(200);
    expect(await templates()).toEqual({ done: false, activeRef: 'shipped:loud', ownActive: false });
    // a shipped look picked by hand (no AI key): the person marks the step done
    let r = await api.put('/api/setup/progress', { step: 'templates', state: 'done' });
    expect(r.body.steps.templates).toMatchObject({ done: true, ownActive: false });
    r = await api.put('/api/setup/progress', { step: 'templates', state: 'skipped' });
    expect(r.body.steps.templates.done).toBe(false);
    // an own look in use (the setup's "Use it" publishes it and makes it active through the look routes)
    await t.db.brandProfile.update({ where: { companyId: t.company.id }, data: { activeLookRef: 'own:fernhill-draft' } });
    expect(await templates()).toEqual({ done: true, activeRef: 'own:fernhill-draft', ownActive: true });
  });

  it('a shipped look picked by hand is copied, published and put in use, which settles the templates step by itself', async () => {
    const { api } = await t.signedIn('admin');
    await saveBrand(api);
    // the routes the step takes (F26): duplicate, publish (the checks), then active
    const copy = await api.post('/api/settings/looks/duplicate', { source: 'shipped:clean', name: 'Clean' });
    expect(copy.status).toBe(201);
    expect(copy.body.look).toMatchObject({ name: 'Clean' });
    expect((await api.post(`/api/settings/looks/${copy.body.look.slug}/publish`)).status).toBe(200);
    expect((await api.put('/api/settings/looks/active', { ref: `own:${copy.body.look.slug}` })).status).toBe(200);
    expect((await api.get('/api/setup')).body.steps.templates).toEqual({ done: true, activeRef: `own:${copy.body.look.slug}`, ownActive: true });
  });

  it('the occasions step is done with one entry in the calendar, none marked by default', async () => {
    const { api } = await t.signedIn('admin');
    await saveBrand(api);
    expect((await api.get('/api/setup')).body.steps.occasions).toEqual({ done: false, entries: 0 });
    expect((await api.post('/api/calendar', { origin: 'own', name: 'Our birthday', startDate: '2027-03-14', yearly: true })).status).toBe(201);
    expect((await api.get('/api/setup')).body.steps.occasions).toEqual({ done: true, entries: 1 });
  });

  it('the library step needs a confirmed fact and a picture', async () => {
    const { api } = await t.signedIn('admin');
    const library = async () => (await api.get('/api/setup')).body.steps.library;
    const fact = (await api.post('/api/vault', { kind: 'fact', title: 'We bake at dawn', body: 'Every loaf is baked before 6am.' })).body.item;
    // an unconfirmed fact does not count
    expect(await library()).toEqual({ done: false, facts: 0, pictures: 0 });
    expect((await api.post(`/api/vault/${fact.id}/confirm`)).status).toBe(200);
    expect(await library()).toEqual({ done: false, facts: 1, pictures: 0 });
    // a picture item with no file yet does not count
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Counter', body: 'The counter', status: 'unconfirmed' } });
    expect(await library()).toMatchObject({ pictures: 0 });
    await t.db.vaultItem.update({ where: { id: photo.id }, data: { fileKey: `${t.company.id}/vault/x/counter.png`, fileName: 'counter.png', contentType: 'image/png', size: 10 } });
    expect(await library()).toEqual({ done: true, facts: 1, pictures: 1 });
    // a deleted fact no longer counts
    expect((await api.delete(`/api/vault/${fact.id}`)).status).toBe(200);
    expect(await library()).toMatchObject({ done: false, facts: 0 });
  });

  it('company B\'s steps and progress never change company A\'s', async () => {
    const { api: a } = await t.signedIn('admin');
    const other = await t.makeCompany({ ownerEmail: 'b-owner@example.test', name: 'Company B' });
    const b = t.api(await t.asMember(other.owner!, other));
    const before = (await a.get('/api/setup')).body;
    // B does every step it can
    await saveBrand(b, 'B Bakery');
    expect((await b.put('/api/settings/ai/budget', { monthlyBudgetUsd: 25 })).status).toBe(200);
    expect((await b.post('/api/calendar', { origin: 'own', name: 'B day', startDate: '2027-03-14' })).status).toBe(201);
    const bFact = (await b.post('/api/vault', { kind: 'fact', title: 'B fact', body: 'b' })).body.item;
    expect((await b.post(`/api/vault/${bFact.id}/confirm`)).status).toBe(200);
    await t.prisma.brandProfile.update({ where: { companyId: other.id }, data: { activeLookRef: 'own:b-look' } });
    for (const step of SETUP_STEPS) expect((await b.put('/api/setup/progress', { step, state: 'skipped' })).status).toBe(200);
    expect((await b.put('/api/setup/progress', { left: true })).status).toBe(200);
    expect((await b.get('/api/setup')).body).toMatchObject({ brandSaved: true, steps: { occasions: { done: true }, templates: { done: true } }, progress: { left: true } });
    // A still stands where it stood
    expect((await a.get('/api/setup')).body).toEqual(before);
  });
});

describe('the record of the setup', () => {
  it('records a step done or put off for later, and the whole setup left or finished', async () => {
    const { api } = await t.signedIn('admin');
    let r = await api.put('/api/setup/progress', { step: 'ai', state: 'skipped' });
    expect(r.status).toBe(200);
    expect(r.body.progress).toMatchObject({ skipped: ['ai'], done: [] });
    r = await api.put('/api/setup/progress', { step: 'templates', state: 'done' });
    expect(r.body.steps.templates.done).toBe(true);
    r = await api.put('/api/setup/progress', { step: 'ai', state: 'done' });
    expect(r.body.progress).toMatchObject({ skipped: [], done: ['templates', 'ai'] });
    r = await api.put('/api/setup/progress', { left: true });
    expect(r.body.progress.left).toBe(true);
    r = await api.put('/api/setup/progress', { finished: true });
    expect(r.body.progress).toMatchObject({ left: true, finished: true });
    // It survives: a reload reads the same record.
    expect((await api.get('/api/setup')).body.progress).toEqual({ done: ['templates', 'ai'], skipped: [], left: true, finished: true });
  });

  it('refuses unknown steps (the old look and logo steps too) and states', async () => {
    const { api } = await t.signedIn('admin');
    for (const step of ['team', 'look', 'logo']) expect((await api.put('/api/setup/progress', { step, state: 'done' })).status, step).toBe(400);
    expect((await api.put('/api/setup/progress', { step: 'library', state: 'maybe' })).status).toBe(400);
    expect((await api.put('/api/setup/progress', { left: false })).status).toBe(400);
    expect((await api.put('/api/setup/progress', {})).status).toBe(400);
  });
});

describe('the stored record', () => {
  it('is read defensively, dropping steps it does not know', () => {
    expect(readProgress(null)).toEqual({ done: [], skipped: [], left: false, finished: false });
    expect(readProgress({ done: ['library', 'library', 'logo', 'evil', 3], skipped: 'ai', left: 'yes', finished: true })).toEqual({ done: ['library'], skipped: [], left: false, finished: true });
  });
  it('keeps the decision of the earlier setup\'s look step as the templates step, and drops its logo step', () => {
    expect(readProgress({ done: ['brand', 'logo', 'look', 'channels'], skipped: ['ai'], left: false, finished: true }))
      .toEqual({ done: ['brand', 'templates', 'channels'], skipped: ['ai'], left: false, finished: true });
    expect(readProgress({ done: ['templates'], skipped: ['look'] })).toMatchObject({ done: ['templates'], skipped: [] });
  });
  it('a company that chose its look in the earlier setup still has the templates step settled', async () => {
    const { api } = await t.signedIn('admin');
    await t.db.companySetting.create({ data: { companyId: t.company.id, key: 'setupProgress', value: { done: ['brand', 'look'], skipped: [], left: false, finished: true } } });
    expect((await api.get('/api/setup')).body.steps.templates.done).toBe(true);
    expect((await api.get('/api/overview/home')).body.setup.find((s: { key: string }) => s.key === 'templates').done).toBe(true);
  });
  it('moves a step between done and skipped', () => {
    const p = markStep(readProgress(null), 'ai', 'skipped');
    expect(markStep(p, 'ai', 'done')).toMatchObject({ done: ['ai'], skipped: [] });
  });
});
