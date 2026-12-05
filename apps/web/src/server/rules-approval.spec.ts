// Approval refuses a post that breaks a usage rule (services/post-rules.ts, through approval.ts and posts.ts approveChecked), with the
// rule's own reason, for every role and every way of approving; two approvals racing for a rule's last use approve exactly one; a
// target without a rule row is refused and logged as a server error. A post names its occasion (calendarEntryId) on create and edit,
// only one of its own company's calendar entries.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';
import { logger } from './log.js';
import { forCompany } from './scope.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { setLookRenderer } from './services/looks.js';
import { MISSING_RULE } from './services/post-rules.js';
import { createVaultItemFromSystem } from './services/vault.js';
import { seedBatch, seedBufferAccounts } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); });
afterEach(() => { setLookRenderer(null); vi.restoreAllMocks(); });

type Api = ReturnType<TestApp['api']>;
const NETS = ['linkedin', 'facebook'];
const PHOTO_DESIGN = { template: 'post', kind: 'photo', headline: 'Every euro, *on record*', image: 'design/assets/photos/cocoa-pods.jpg' };
const STATEMENT = { template: 'post', kind: 'statement', variant: 0, headline: 'Fresh bread, *every morning*' };

async function people() {
  const admin = await t.signedIn('admin');
  const owner = await t.signedIn('owner');
  const editor = await t.signedIn('editor');
  return { admin, owner, editor };
}

// A confirmed fact with its rule and wording fields set by an admin, as a person would through the vault.
async function fact(admin: Api, title: string, rule: Record<string, unknown> = {}, fields: Record<string, unknown> = {}, tags: string[] = []) {
  const item = (await admin.post('/api/vault', { kind: 'fact', title, body: `${title}.`, tags })).body.item;
  expect((await admin.post(`/api/vault/${item.id}/confirm`)).status).toBe(200);
  if (Object.keys(rule).length) { const r = await admin.patch(`/api/vault/${item.id}/rule`, rule); expect(r.status, JSON.stringify(r.body)).toBe(200); }
  if (Object.keys(fields).length) { const r = await admin.patch(`/api/vault/${item.id}`, fields); expect(r.status, JSON.stringify(r.body)).toBe(200); }
  return item as { id: string };
}

// A vault photo with a file and an owner's licence, its picture fields set by an admin.
async function photo(admin: Api, title: string, fields: Record<string, unknown> = {}) {
  const item = (await admin.post('/api/vault', { kind: 'photo', title, licence: 'own' })).body.item;
  await t.db.vaultItem.update({ where: { id: item.id }, data: { fileKey: `${t.company.id}/vault/${item.id}.jpg`, fileName: `${item.id}.jpg`, contentType: 'image/jpeg', size: 10, status: 'confirmed' } });
  if (Object.keys(fields).length) { const r = await admin.patch(`/api/vault/${item.id}`, fields); expect(r.status, JSON.stringify(r.body)).toBe(200); }
  return item as { id: string };
}

async function blockersOf(api: Api, postId: string): Promise<string[]> {
  const res = await api.post(`/api/posts/${postId}/approve`);
  expect(res.status, JSON.stringify(res.body)).toBe(409);
  return res.body.blockers as string[];
}
const approve = async (api: Api, postId: string) => {
  const res = await api.post(`/api/posts/${postId}/approve`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const seed = (owner: { id: string }, posts: Parameters<typeof seedBatch>[2] extends infer O ? (O extends { posts?: infer P } ? P : never) : never) =>
  seedBatch(t, owner, { defaultNetworks: NETS, posts });
const ownEntry = (name = 'Open day', startDate = '2027-06-01') =>
  t.db.calendarEntry.create({ data: { companyId: t.company.id, origin: 'own', name, kind: 'own', startDate } });

// A copy of the shipped retail look ("mine") made the brand's active look; returns its compositions (Stack is statement variant 0).
async function activeOwnLook(admin: Api) {
  setLookRenderer({
    preview: async (req) => ({ samples: req.kinds.map((kind) => ({ kind, ok: true, image: 'data:image/jpeg;base64,/9j/4AAQ', warnings: [] })) }),
    previewComposition: async () => ({ image: 'data:image/jpeg;base64,/9j/4AAQ', rects: [], warnings: [] }),
    gate: async (req) => req.targets.map(() => [{ name: 'render:sample', passed: true }]),
  });
  await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: currentSettings(null) as object } });
  const root = (await pipelineEngine()).root;
  for (const [which, file] of [['full', 'logo-full.png'], ['mark', 'logo-mark.png']] as const) {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', file)))], file));
    expect((await admin.post(`/api/settings/brand/logo/${which}`, form)).status).toBe(200);
  }
  expect((await admin.post('/api/settings/looks/duplicate', { source: 'shipped:retail', slug: 'mine', name: 'Mine' })).status).toBe(201);
  expect((await admin.post('/api/settings/looks/mine/publish')).status).toBe(200);
  expect((await admin.put('/api/settings/looks/active', { ref: 'own:mine' })).status).toBe(200);
  setLookRenderer(null);
  const look = (await admin.get('/api/settings/looks/own:mine')).body.look;
  return look.compositions as Array<{ id: string; kind: string; name: string }>;
}

describe('approval refuses a post that breaks a rule, with the rule\'s reason', () => {
  it('window: a fact used outside its days', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Spring rate', { when: 'window', windowFrom: '2027-01-01', windowUntil: '2027-03-31' });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], date: '2027-06-01' }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: fact "Spring rate" may be used only from 2027-01-01 to 2027-03-31, and this post is planned for 2027-06-01');
  });

  it('occasion: a fact only for an occasion, on a post that names none; naming the occasion lets it through', async () => {
    const { admin, editor } = await people();
    const entry = await ownEntry();
    const f = await fact(admin.api, 'Open day offer', { when: 'occasions', calendarEntryIds: [entry.id] });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], date: '2027-06-01' }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: fact "Open day offer" is only for occasions you mark (Open day), and this post names none');
    expect((await editor.api.patch(`/api/posts/${posts[0]!.id}`, { calendarEntryId: entry.id })).status).toBe(200);
    await approve(editor.api, posts[0]!.id);
  });

  it('maxUses: a fact already used as often as it may be', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Seed round', { maxUses: 1, minGapDays: 0 });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], date: '2027-06-01' }, { key: 'b', sources: [f.id], date: '2027-09-01' }]);
    await approve(editor.api, posts[0]!.id);
    expect(await blockersOf(editor.api, posts[1]!.id)).toContain('Usage rule: fact "Seed round" may be used at most 1 time and is already used 1 time (posts on 2027-06-01)');
  });

  it('minGapDays: too close to a use after it, and to one before it', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Collectors are licensed');
    const { posts } = await seed(editor.user, [{ key: 'mid', sources: [f.id], date: '2027-06-10' }, { key: 'early', sources: [f.id], date: '2027-06-01' }, { key: 'late', sources: [f.id], date: '2027-06-20' }]);
    await approve(editor.api, posts[0]!.id);
    expect(await blockersOf(editor.api, posts[1]!.id)).toContain('Usage rule: fact "Collectors are licensed" needs 30 days between uses, and it is used on 2027-06-10 (9 days after this post)');
    expect(await blockersOf(editor.api, posts[2]!.id)).toContain('Usage rule: fact "Collectors are licensed" needs 30 days between uses, and it is used on 2027-06-10 (10 days before this post)');
  });

  it('maxPerBatch: a template of the active own look used as often as one batch allows', async () => {
    const { admin, editor } = await people();
    const comps = await activeOwnLook(admin.api);
    const stack = comps.find((c) => c.kind === 'statement' && c.name === 'Stack')!;
    expect((await admin.api.patch(`/api/settings/looks/mine/compositions/${stack.id}/rule`, { maxPerBatch: 1 })).status).toBe(200);
    const { posts } = await seed(editor.user, [{ key: 'a', design: STATEMENT, images: [] }, { key: 'b', design: { ...STATEMENT, headline: 'Warm rolls, *every day*' }, images: [] }]);
    await approve(editor.api, posts[0]!.id);
    expect(await blockersOf(editor.api, posts[1]!.id)).toContain('Usage rule: template "Stack" may be used at most 1 time in one batch, and this batch already uses it 1 time');
  });

  it('networks: a fact for LinkedIn only, on a post that also goes to Facebook', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Hiring news', { networks: ['linkedin'] });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id] }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: fact "Hiring news" may be posted only to linkedin, and this post also goes to facebook');
  });

  it('a fact found on the web while drafting is judged like any other: refused unconfirmed and for its rule, then for its rule alone', async () => {
    const { admin, editor } = await people();
    // the way a draft saves what it found on the web (ai-jobs.ts): an unconfirmed vault item with its default rule row
    const found = await createVaultItemFromSystem(t.scope, t.deps, { kind: 'fact', title: 'Found on the web', body: 'Found.', sourceUrl: 'https://example.org/report' });
    const r = await admin.api.patch(`/api/vault/${found.id}/rule`, { networks: ['linkedin'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [found.id] }]);
    const rule = 'Usage rule: fact "Found on the web" may be posted only to linkedin, and this post also goes to facebook';
    const before = (await blockersOf(editor.api, posts[0]!.id)).join('\n');
    expect(before).toContain('"Found on the web" has not been confirmed');
    expect(before).toContain(rule);
    expect((await admin.api.post(`/api/vault/${found.id}/confirm`)).status).toBe(200);
    const after = await blockersOf(editor.api, posts[0]!.id);
    expect(after.join('\n')).not.toContain('has not been confirmed');
    expect(after).toContain(rule);
  });

  it('placement: a background-only picture drawn as the main picture', async () => {
    const { admin, editor } = await people();
    const p = await photo(admin.api, 'Texture', { placements: ['background'] });
    const { posts } = await seed(editor.user, [{ key: 'a', design: { ...PHOTO_DESIGN, vaultItemId: p.id } }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: picture "Texture" may only be used as a background, not as the post\'s main picture');
  });

  it('topics: a picture kept for posts about savings, on a post citing no such fact', async () => {
    const { admin, editor } = await people();
    const p = await photo(admin.api, 'Piggy bank', { topics: ['savings'] });
    const f = await fact(admin.api, 'Opening hours', {}, {}, ['shop']);
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], design: { ...PHOTO_DESIGN, vaultItemId: p.id } }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: picture "Piggy bank" is only for posts citing a fact about savings, and this post cites none');
  });

  it('mustInclude: a fact whose required wording a caption leaves out', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Regulated', {}, { mustInclude: ['Authorised by the FCA'] });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], caption: 'We are authorised by the FCA', networks: { facebook: { caption: 'Authorised by the FCA, since 2020' } } }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: fact "Regulated" must be written word for word as "Authorised by the FCA", and the linkedin caption does not have it');
  });

  it('mustAvoid: a fact whose banned wording a caption uses', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Returns', {}, { mustAvoid: ['guaranteed'] });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], caption: 'Guaranteed growth for your savings' }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('Usage rule: fact "Returns" must not be written with "guaranteed", and the linkedin caption has it');
  });
});

describe('nothing approves past a rule', () => {
  it('no role and no route: owner, admin and editor are refused; approve all skips the post with the reason', async () => {
    const { admin, owner, editor } = await people();
    const f = await fact(admin.api, 'Hiring news', { networks: ['linkedin'] });
    const { posts, batch } = await seed(editor.user, [{ key: 'a', sources: [f.id] }]);
    const reason = 'Usage rule: fact "Hiring news" may be posted only to linkedin, and this post also goes to facebook';
    for (const who of [owner, admin, editor]) expect(await blockersOf(who.api, posts[0]!.id)).toContain(reason);
    for (const who of [owner, admin]) {
      const all = await who.api.post(`/api/posts/batches/${batch.id}/approve-all`);
      expect(all.status).toBe(200);
      expect(all.body.approved).toEqual([]);
      expect(all.body.skipped[0].reasons).toContain(reason);
    }
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: posts[0]!.id } })).status).toBe('draft');
    expect(await t.prisma.auditLog.count({ where: { action: 'post.approve' } })).toBe(0);
  });

  it('a target without a rule row is refused, and logged as a server error, never approved', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Collectors are licensed');
    await t.db.usageRule.delete({ where: { vaultItemId: f.id } });
    const errors = vi.spyOn(logger, 'error');
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id] }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain(MISSING_RULE);
    expect(errors).toHaveBeenCalledWith('rules.missing', expect.objectContaining({ companyId: t.company.id, postId: posts[0]!.id, target: 'vault_item', targetId: f.id }));
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id: posts[0]!.id } })).status).toBe('draft');
  });
});

describe('two approvals racing for the last use', () => {
  it('two single approvals of a maxUses 1 fact approve exactly one', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Seed round', { maxUses: 1, minGapDays: 0 });
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], date: '2027-06-01' }, { key: 'b', sources: [f.id], date: '2027-09-01' }]);
    const answers = await Promise.all(posts.map((p) => editor.api.post(`/api/posts/${p.id}/approve`)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)!.body.blockers.join('\n')).toContain('may be used at most 1 time and is already used 1 time');
    expect(await t.db.post.count({ where: { status: 'approved' } })).toBe(1);
  });

  it('approve all racing a single approval approves exactly one', async () => {
    const { admin, editor } = await people();
    await seedBufferAccounts(t);
    const f = await fact(admin.api, 'Seed round', { maxUses: 1, minGapDays: 0 });
    const one = await seed(editor.user, [{ key: 'a', sources: [f.id], date: '2027-06-01' }]);
    const two = await seed(editor.user, [{ key: 'b', sources: [f.id], date: '2027-09-01' }]);
    // alone, approve all would approve its post: the race is the only thing that stops one of them
    const [all, single] = await Promise.all([admin.api.post(`/api/posts/batches/${one.batch.id}/approve-all`), editor.api.post(`/api/posts/${two.posts[0]!.id}/approve`)]);
    expect(all.status).toBe(200);
    expect(all.body.approved.length + (single.status === 200 ? 1 : 0)).toBe(1);
    const loser = single.status === 200 ? all.body.skipped[0].reasons : single.body.blockers;
    expect(loser.join('\n')).toContain('already used 1 time');
    expect(await t.db.post.count({ where: { status: 'approved' } })).toBe(1);
  });
});

describe("a post's occasion", () => {
  it('PATCH takes one of the company\'s entries (and drops an approval), refuses another company\'s or a missing one as not found', async () => {
    const { editor } = await people();
    const mine = await ownEntry();
    const other = await t.makeCompany();
    const theirs = await forCompany(t.prisma, other.id).calendarEntry.create({ data: { companyId: other.id, origin: 'own', name: 'Their day', kind: 'own', startDate: '2027-06-01' } });
    const { posts } = await seed(editor.user, [{ key: 'a', status: 'approved' }]);
    const id = posts[0]!.id;
    expect((await editor.api.patch(`/api/posts/${id}`, { calendarEntryId: theirs.id })).status).toBe(404);
    expect((await editor.api.patch(`/api/posts/${id}`, { calendarEntryId: '22222222-2222-4222-8222-222222222222' })).status).toBe(404);
    expect((await editor.api.patch(`/api/posts/${id}`, { calendarEntryId: 'not-an-id' })).status).toBe(400);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id } }))).toMatchObject({ calendarEntryId: null, status: 'approved' });

    const res = await editor.api.patch(`/api/posts/${id}`, { calendarEntryId: mine.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await t.prisma.post.findUniqueOrThrow({ where: { id } })).toMatchObject({ calendarEntryId: mine.id, status: 'draft' });
    expect((await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'post.unapprove' } })).detail).toMatchObject({ reason: 'Edited: calendarEntryId' });
    expect((await editor.api.patch(`/api/posts/${id}`, { calendarEntryId: null })).status).toBe(200);
    expect((await t.prisma.post.findUniqueOrThrow({ where: { id } })).calendarEntryId).toBeNull();
  });

  it('adding a post to a batch takes one of the company\'s entries, refuses another company\'s or a missing one, and approval judges it', async () => {
    const { admin, editor } = await people();
    const mine = await ownEntry();
    const other = await t.makeCompany();
    const theirs = await forCompany(t.prisma, other.id).calendarEntry.create({ data: { companyId: other.id, origin: 'own', name: 'Their day', kind: 'own', startDate: '2027-06-01' } });
    const f = await fact(admin.api, 'Open day offer', { when: 'occasions', calendarEntryIds: [mine.id] });
    const { batch } = await seed(editor.user, []);
    const post = (calendarEntryId: unknown) => ({ posts: [{ title: 'Open day', date: '2027-06-01', caption: 'Come along on Saturday', sources: [f.id], calendarEntryId }] });
    expect((await editor.api.post(`/api/batches/${batch.id}/posts`, post(theirs.id))).status).toBe(404);
    expect((await editor.api.post(`/api/batches/${batch.id}/posts`, post('22222222-2222-4222-8222-222222222222'))).status).toBe(404);
    expect(await t.db.post.count({ where: { batchId: batch.id } })).toBe(0);

    const made = await editor.api.post(`/api/batches/${batch.id}/posts`, post(mine.id));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const row = await t.db.post.findFirstOrThrow({ where: { batchId: batch.id } });
    expect(row.calendarEntryId).toBe(mine.id);
    await approve(editor.api, row.id);

    const without = await editor.api.post(`/api/batches/${batch.id}/posts`, { posts: [{ title: 'No day', date: '2027-09-01', caption: 'Words', sources: [f.id] }] });
    expect(without.status).toBe(201);
    const plain = await t.db.post.findFirstOrThrow({ where: { batchId: batch.id, calendarEntryId: null } });
    expect(await blockersOf(editor.api, plain.id)).toContain('Usage rule: fact "Open day offer" is only for occasions you mark (Open day), and this post names none');
  });
});
