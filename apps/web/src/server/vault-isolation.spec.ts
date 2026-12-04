// The vault and the pictures stay inside their company: another company's member gets 404 on every vault route, its list never shows
// them, and a post design that names another company's vault id (a picture, a gallery picture, a look's graphic) is refused like a
// missing id. Settings such as staleFigureDays are per company.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { engineImport } from './engine/root.js';
import { designProblems } from './services/design-images.js';
import { approvalProblems } from './services/approval.js';
import { graphicUsage } from './services/graphics.js';
import { renderPost } from './services/render.js';
import { setSetting } from './services/ai-config.js';
import { seedBatch } from './testing-batches.js';
import { createTestApp, type TestApp, type TestCompany } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const DAY = 24 * 60 * 60 * 1000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const MISSING = '11111111-1111-4111-8111-111111111111';

async function twoCompanies() {
  const b: TestCompany = await t.makeCompany({ ownerEmail: `owner-b-${Math.random().toString(36).slice(2, 8)}@example.test` });
  const a = await t.createUser('editor');
  const bUser = b.owner!;
  return {
    b, bScope: { companyId: b.id },
    aApi: t.api(await t.signIn(a)),
    bApi: t.api(await t.asMember(bUser, b)),
  };
}

async function itemOfA(extra: Record<string, unknown> = {}) {
  return t.prisma.vaultItem.create({
    data: { companyId: t.company.id, kind: 'photo', title: 'A photo', body: '', status: 'confirmed', licence: 'own', fileKey: `${t.company.id}/vault/x/a.png`, fileName: 'a.png', contentType: 'image/png', size: PNG.length, width: 400, height: 400, role: 'photo', ...extra } as never,
  });
}

describe('vault routes: another company answers 404', () => {
  it('on read, update, confirm, unconfirm, delete, restore, file upload, file url and the picture probe', async () => {
    const { aApi, bApi } = await twoCompanies();
    const item = (await aApi.post('/api/vault', { kind: 'photo', title: 'Mine', licence: 'own', sourceNotes: 'taken by us' })).body.item;
    expect((await aApi.get(`/api/vault/${item.id}`)).status).toBe(200);
    const missing = (await bApi.get(`/api/vault/${MISSING}`)).body;
    const form = () => { const f = new FormData(); f.set('file', new File([new Uint8Array(PNG)], 'a.png', { type: 'image/png' })); return f; };
    const attempts: Array<[string, () => Promise<{ status: number; body: any }>]> = [
      ['read', () => bApi.get(`/api/vault/${item.id}`)],
      ['update', () => bApi.patch(`/api/vault/${item.id}`, { title: 'Hijacked' })],
      ['confirm', () => bApi.post(`/api/vault/${item.id}/confirm`)],
      ['unconfirm', () => bApi.post(`/api/vault/${item.id}/unconfirm`)],
      ['delete', () => bApi.delete(`/api/vault/${item.id}`)],
      ['restore', () => bApi.post(`/api/vault/${item.id}/restore`)],
      ['file upload', () => bApi.post(`/api/vault/${item.id}/file`, form())],
      ['file url', () => bApi.get(`/api/vault/${item.id}/file-url`)],
      ['picture probe', () => bApi.post('/api/suggest/picture-description', { vaultItemId: item.id })],
    ];
    for (const [name, p] of attempts) {
      const res = await p();
      expect(res.status, name).toBe(404);
      expect({ ...res.body, requestId: 0 }, name).toEqual({ ...missing, requestId: 0 });
    }
    const row = await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(row).toMatchObject({ title: 'Mine', deletedAt: null, status: 'unconfirmed' });
  });

  it('serves the file url of a company\'s own item and not another\'s', async () => {
    const { aApi, bApi } = await twoCompanies();
    const item = await itemOfA();
    t.storage.objects.set(item.fileKey!, { body: PNG, contentType: 'image/png' } as never);
    expect((await aApi.get(`/api/vault/${item.id}/file-url`)).status).toBe(200);
    expect((await bApi.get(`/api/vault/${item.id}/file-url`)).status).toBe(404);
  });

  it('never lists, counts or offers another company\'s items', async () => {
    const { aApi, bApi } = await twoCompanies();
    await itemOfA({ role: 'graphic', kind: 'photo' });
    await aApi.post('/api/vault', { kind: 'fact', title: 'A fact', body: 'text' });
    expect((await aApi.get('/api/vault')).body.total).toBe(2);
    expect((await bApi.get('/api/vault')).body).toMatchObject({ items: [], total: 0 });
    expect((await bApi.get('/api/vault?stale=true')).body.total).toBe(0);
    expect((await bApi.get('/api/vault?q=fact')).body.total).toBe(0);
    expect((await bApi.get('/api/vault/counts')).body).toEqual({ photo: 0, cutout: 0, graphic: 0 });
    expect((await bApi.get('/api/vault/graphics')).body.items).toEqual([]);
    expect((await aApi.get('/api/vault/graphics')).body.items).toHaveLength(1);
  });
});

describe('a design naming another company\'s vault id', () => {
  const photo = (id: string) => ({ template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/vault-x.jpg', vaultItemId: id });
  const gallery = (id: string) => ({ template: 'post', kind: 'event', headline: 'Meet the *roasters*', meta: '12 Dec', gallery: [{ image: 'design/assets/demo/object-jar.jpg' }, { image: 'design/assets/photos/vault-x.jpg', vaultItemId: id }] });

  it('is refused at save as not found, like a missing id', async () => {
    const { b, bScope } = await twoCompanies();
    const item = await itemOfA();
    for (const make of [photo, gallery]) {
      const foreign = await designProblems(make(item.id), t.deps, bScope);
      const missing = await designProblems(make(MISSING), t.deps, bScope);
      expect(foreign.length).toBeGreaterThan(0);
      expect(foreign.join('|').replaceAll(item.id, 'ID')).toBe(missing.join('|').replaceAll(MISSING, 'ID'));
      expect(foreign.join('|')).toMatch(/not found/i);
      // its own company still accepts it
      expect(await designProblems(make(item.id), t.deps, t.scope)).toEqual([]);
    }
    void b;
  });

  it('is refused when a batch post is saved through the API', async () => {
    const { bApi } = await twoCompanies();
    const item = await itemOfA();
    const res = await bApi.post('/api/batches', { title: 'B batch', timezone: 'UTC', defaultTime: '09:00', posts: [{ title: 'p', date: '2027-03-01', caption: 'c', design: photo(item.id) }] });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body.details)).toMatch(/not found/i);
  });

  it('is refused at render before any file is read', async () => {
    const { b } = await twoCompanies();
    const item = await itemOfA();
    t.storage.objects.set(item.fileKey!, { body: PNG, contentType: 'image/png' } as never);
    const owner = await t.prisma.user.findUniqueOrThrow({ where: { email: b.owner!.email } });
    const batch = await t.prisma.batch.create({ data: { companyId: b.id, name: 'bb', title: 'bb', timezone: 'UTC', defaultTime: '09:00', ownerId: owner.id, defaultNetworks: [], periodStart: '2027-03-01', periodEnd: '2027-03-01' } as never });
    const post = await t.prisma.post.create({ data: { companyId: b.id, batchId: batch.id, postKey: 'p1', title: 'p', date: '2027-03-01', time: '09:00', caption: 'c', networks: {}, design: photo(item.id), position: 0, renderStatus: 'queued', status: 'draft', sources: [], warnings: [], media: [] } as never });
    const reads = vi.spyOn(t.storage, 'getObject');
    await renderPost(t.deps, { companyId: b.id, postId: post.id });
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    const after = await t.prisma.post.findUniqueOrThrow({ where: { id: post.id } });
    expect(after.renderStatus).toBe('failed');
    expect(after.renderError).toMatch(/not (found|in the vault)/i);
  });

  it('does not place another company\'s graphic, and does not count its usage', async () => {
    const { bScope } = await twoCompanies();
    const g = await itemOfA({ role: 'graphic' });
    const { loadGraphics } = await import('./services/design-images.js');
    const out = await loadGraphics(bScope, t.deps, [{ page: null, kind: 'post', variant: 0, name: 'Look', refs: [g.id] }], { runDir: '/nonexistent' });
    expect(out.problems.length).toBe(1);
    expect(out.problems[0]).toMatch(/not in Pictures/);
    expect(await graphicUsage(bScope, t.deps, g.id)).toEqual([]);
  });
});

describe('a post\'s own composition placing another company\'s graphic', () => {
  it('is refused at save as not found, like a missing graphic id', async () => {
    const { bScope } = await twoCompanies();
    const g = await itemOfA({ role: 'graphic' });
    const looks = await engineImport<{ shippedLooks(): Record<string, any> }>('design/directions/index');
    const comp = JSON.parse(JSON.stringify(looks.shippedLooks().clean.compositions.find((x: any) => x.kind === 'statement')));
    const withRef = (ref: string) => ({ template: 'post', kind: 'statement', headline: 'Save a little *every day*', sub: 'One line that says why it matters.', composition: { ...comp, elements: [...comp.elements, { type: 'graphic', ref, at: 'top-right', size: 's', z: 1 }] } });
    const foreign = await designProblems(withRef(g.id), t.deps, bScope);
    const missing = await designProblems(withRef(MISSING), t.deps, bScope);
    expect(foreign.length).toBeGreaterThan(0);
    expect(foreign.join('|')).toMatch(/not in Pictures/);
    expect(foreign.join('|').replaceAll(g.id, 'ID')).toBe(missing.join('|').replaceAll(MISSING, 'ID'));
    expect(await designProblems(withRef(g.id), t.deps, t.scope)).toEqual([]);
  });
});

describe('approval with another company\'s vault id', () => {
  it('gives one blocker for the cause, the same as a missing id', async () => {
    const { b } = await twoCompanies();
    const item = await itemOfA();
    const owner = await t.prisma.user.findUniqueOrThrow({ where: { email: b.owner!.email } });
    const blockersFor = async (id: string) => {
      const batch = await t.prisma.batch.create({ data: { companyId: b.id, name: `bb-${id.slice(0, 4)}-${Math.random()}`, title: 'bb', timezone: 'UTC', defaultTime: '09:00', ownerId: owner.id, defaultNetworks: [], periodStart: '2027-03-01', periodEnd: '2027-03-01' } as never });
      await t.prisma.post.create({ data: { companyId: b.id, batchId: batch.id, postKey: 'p1', title: 'p', date: '2027-03-01', time: '09:00', caption: 'c', networks: {}, design: { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/vault-x.jpg', vaultItemId: id }, position: 0, renderStatus: 'none', status: 'draft', sources: [], warnings: [], media: [] } as never });
      const post = await t.prisma.post.findFirstOrThrow({ where: { batchId: batch.id }, include: { batch: true } });
      return (await approvalProblems({ companyId: b.id }, t.deps, post as never)).filter((x) => /vault photo|not found|not in the vault/i.test(x));
    };
    const foreign = await blockersFor(item.id);
    const missing = await blockersFor(MISSING);
    expect(foreign).toHaveLength(1);
    expect(foreign[0]!.replaceAll(item.id, 'ID')).toBe(missing[0]!.replaceAll(MISSING, 'ID'));
  });
});

describe('settings are per company', () => {
  it('staleFigureDays set in one company does not change another\'s stale figures', async () => {
    const { b, bApi, aApi } = await twoCompanies();
    await setSetting(t.scope, t.deps, 'staleFigureDays', 10);
    t.setNow(new Date('2027-03-01T00:00:00Z'));
    const recordedAt = new Date(Date.parse('2027-03-01T00:00:00Z') - 30 * DAY);
    const figure = (companyId: string) => t.prisma.vaultItem.create({ data: { companyId, kind: 'figure', title: 'Rate', body: '1%', status: 'confirmed', recordedAt, sourceUrl: 'https://example.com/r' } as never });
    await figure(t.company.id);
    await figure(b.id);
    expect((await aApi.get('/api/vault?kind=figure&stale=true')).body.total).toBe(1);
    expect((await bApi.get('/api/vault?kind=figure&stale=true')).body.total).toBe(0);
    expect((await bApi.get('/api/vault?kind=figure')).body.items[0].staleReason).toBeNull();
  });
});
