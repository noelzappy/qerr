// The uses that count against a usage rule (services/usage-history.ts usesFor): derived from the posts every time, never stored. A post
// counts when it is approved, or when it has a delivery that reached Buffer or got no clear answer, whatever its status; never another
// company's post.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { forCompany } from './scope.js';
import { resetBrandState } from './services/brand-settings.js';
import { usesFor } from './services/usage-history.js';
import { seedBatch } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); });

const PHOTO_DESIGN = { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/cocoa-pods.jpg' };

async function setup() {
  const owner = await t.signedIn('owner');
  const fact = (await owner.api.post('/api/vault', { kind: 'fact', title: 'Collectors are licensed', body: 'Licensed.' })).body.item;
  const photo = (await owner.api.post('/api/vault', { kind: 'photo', title: 'Shop front', licence: 'own' })).body.item;
  return { owner, fact, photo };
}
const delivery = (postId: string, status: string, network = 'linkedin') =>
  t.db.delivery.create({ data: { companyId: t.company.id, postId, network, account: 'A', channelId: 'ch', mode: 'draft', status, hash: 'h', dueAt: new Date('2027-06-01T09:00:00Z') } });
const counted = async (factId: string, excludePostId?: string) =>
  (await usesFor(t.scope, t.deps, { factIds: [factId], pictureIds: [], templateRefs: [], excludePostId })).map((u) => u.postId).sort();

describe('which posts count', () => {
  it('an approved post counts; a draft does not; un-approving releases its use at once', async () => {
    const { owner, fact } = await setup();
    const { posts, batch } = await seedBatch(t, owner.user, { posts: [{ key: 'a', status: 'approved', sources: [fact.id], date: '2027-06-03' }, { key: 'b', sources: [fact.id] }] });
    expect(await usesFor(t.scope, t.deps, { factIds: [fact.id], pictureIds: [], templateRefs: [] })).toEqual([
      { postId: posts[0]!.id, batchId: batch.id, date: '2027-06-03', factIds: [fact.id], pictureIds: [], templateRefs: [] },
    ]);
    expect((await owner.api.post(`/api/posts/${posts[0]!.id}/unapprove`)).status).toBe(200);
    expect(await counted(fact.id)).toEqual([]);
  });

  it('a removed post counts while it has a delivery in Buffer or one whose answer is unknown; a failed or deleted one does not', async () => {
    const { owner, fact } = await setup();
    const { posts } = await seedBatch(t, owner.user, {
      posts: ['created', 'unknown', 'failed', 'deleted'].map((key) => ({ key, status: 'removed', sources: [fact.id] })),
    });
    for (const p of posts) await delivery(p.id, p.postKey);
    expect(await counted(fact.id)).toEqual([posts[0]!.id, posts[1]!.id].sort());
    // a draft (not approved) with a delivery in Buffer counts too
    const { posts: [draft] } = await seedBatch(t, owner.user, { posts: [{ key: 'd', sources: [fact.id] }] });
    await delivery(draft!.id, 'created');
    expect(await counted(fact.id)).toContain(draft!.id);
  });

  it('leaves out the post being checked, and the ids not asked about', async () => {
    const { owner, fact } = await setup();
    const other = (await owner.api.post('/api/vault', { kind: 'fact', title: 'Other', body: 'b' })).body.item;
    const { posts } = await seedBatch(t, owner.user, { posts: [{ key: 'a', status: 'approved', sources: [fact.id, other.id] }] });
    expect(await counted(fact.id, posts[0]!.id)).toEqual([]);
    expect((await usesFor(t.scope, t.deps, { factIds: [fact.id], pictureIds: [], templateRefs: [] }))[0]!.factIds).toEqual([fact.id]);
  });

  it("counts a vault picture the post's design shows, by id or by its file name", async () => {
    const { owner, photo } = await setup();
    await t.db.vaultItem.update({ where: { id: photo.id }, data: { fileName: 'shop-front.jpg', fileKey: `${t.company.id}/vault/x.jpg` } });
    const { posts } = await seedBatch(t, owner.user, {
      posts: [
        { key: 'byid', status: 'approved', design: { ...PHOTO_DESIGN, vaultItemId: photo.id } },
        { key: 'byname', status: 'approved', design: { ...PHOTO_DESIGN, image: 'design/assets/photos/shop-front.jpg' } },
        { key: 'other', status: 'approved', design: PHOTO_DESIGN },
      ],
    });
    const uses = await usesFor(t.scope, t.deps, { factIds: [], pictureIds: [photo.id], templateRefs: [] });
    expect(uses.map((u) => u.postId).sort()).toEqual([posts[0]!.id, posts[1]!.id].sort());
    expect(uses.every((u) => u.pictureIds.length === 1 && u.pictureIds[0] === photo.id)).toBe(true);
  });

  it("never counts another company's posts, even one citing this company's fact id", async () => {
    const { owner, fact } = await setup();
    const other = await t.makeCompany();
    const db = forCompany(t.prisma, other.id);
    const batch = await db.batch.create({ data: { companyId: other.id, name: 'theirs', title: 'Theirs', timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['linkedin'], status: 'draft', ownerId: owner.user.id } });
    const theirs = await db.post.create({ data: { companyId: other.id, batchId: batch.id, postKey: 'x', position: 0, title: 'X', date: '2027-06-01', time: '09:00', caption: 'c', networks: {}, media: [], sources: [fact.id], status: 'approved' } });
    await db.delivery.create({ data: { companyId: other.id, postId: theirs.id, network: 'linkedin', account: 'A', channelId: 'ch', mode: 'draft', status: 'created', hash: 'h', dueAt: new Date() } });
    expect(await counted(fact.id)).toEqual([]);
  });
});
