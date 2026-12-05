// Approval refuses a post that breaks a usage rule (services/post-rules.ts, through approval.ts and posts.ts approveChecked), with the
// rule's own reason, for every role and every way of approving; two approvals racing for a rule's last use approve exactly one; a
// target without a rule row is refused and logged as a server error. A post names its occasion (calendarEntryId) on create and edit,
// only one of its own company's calendar entries.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';
import { logger } from './log.js';
import { dbFor, forCompany } from './scope.js';
import { brandDirFor, currentSettings, resetBrandState } from './services/brand-settings.js';
import { setLookRenderer } from './services/looks.js';
import { photosOfDesign, withoutVaultIds } from './services/design-images.js';
import { MISSING_RULE, pageTemplates, prepareRuleCheck } from './services/post-rules.js';
import { CHANGED_MEANWHILE, CHANGED_WHILE_APPROVED } from './services/posts.js';
import { lookInForce, templateOf, usesFor } from './services/usage-history.js';
import { aiRulesFor } from './services/ai-rules.js';
import { createVaultItemFromSystem } from './services/vault.js';
import { jpegBytes, seedBatch, seedBufferAccounts } from './testing-batches.js';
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

// Holds the post's row on a connection of its own while `request` runs: once the request's write waits on the row, `change` is made
// and committed, as an edit or an approval by someone else landing between the request's read and its write would be. The waiting
// write then sees the changed row.
async function landsMeanwhile<R>(postId: string, request: () => Promise<R>, change: (tx: Parameters<Parameters<TestApp['prisma']['$transaction']>[0]>[0]) => Promise<unknown>): Promise<R> {
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => { locked = r; });
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const holder = t.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM posts WHERE id = ${postId} FOR UPDATE`;
    locked();
    await held;
    await change(tx);
  }, { timeout: 30_000 });
  await isLocked;
  const pending = request();
  for (let waited = 0; ; waited += 25) {
    const [row] = await t.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n > 0) break;
    if (waited > 15_000) throw new Error('the request never waited on the post');
    await new Promise((r) => setTimeout(r, 25));
  }
  release();
  await holder;
  return pending;
}

describe('an edit and an approval never overwrite each other', () => {
  it('changed while being approved: an edit that lands after the final check read the post leaves it not approved, with the edit', async () => {
    const { admin, editor } = await people();
    const f = await fact(admin.api, 'Collectors are licensed');
    const { posts } = await seed(editor.user, [{ key: 'a', sources: [f.id], date: '2027-06-01', caption: 'Checked words #AcmeSavings' }]);
    const id = posts[0]!.id;
    const res = await landsMeanwhile(id, () => editor.api.post(`/api/posts/${id}/approve`), (tx) => tx.post.update({ where: { id }, data: { caption: 'Words nobody checked #AcmeSavings' } }));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.blockers).toEqual([CHANGED_WHILE_APPROVED]);
    expect(await t.db.post.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'draft', approvedAt: null, caption: 'Words nobody checked #AcmeSavings' });
    expect(await t.prisma.auditLog.count({ where: { action: 'post.approve' } })).toBe(0);
  });

  it('an edit read before an approval committed is refused (409) and leaves the approved post as it was approved', async () => {
    const { editor } = await people();
    const { posts } = await seed(editor.user, [{ key: 'a', caption: 'Approved words #AcmeSavings' }]);
    const id = posts[0]!.id;
    const res = await landsMeanwhile(id, () => editor.api.patch(`/api/posts/${id}`, { caption: 'Late words #AcmeSavings' }), (tx) => tx.post.update({ where: { id }, data: { status: 'approved', approvedById: editor.user.id, approvedAt: new Date() } }));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe(CHANGED_MEANWHILE);
    expect(await t.db.post.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'approved', caption: 'Approved words #AcmeSavings' });
    // read again, the same edit goes through and takes the approval back
    const again = await editor.api.patch(`/api/posts/${id}`, { caption: 'Late words #AcmeSavings' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.post).toMatchObject({ status: 'draft', caption: 'Late words #AcmeSavings' });
  });

  it('a file uploaded onto a post that changed meanwhile is refused (409), and its stored object dropped again', async () => {
    const { editor } = await people();
    const { posts } = await seed(editor.user, [{ key: 'a', images: [] }]);
    const id = posts[0]!.id;
    const f = new FormData();
    f.set('file', new File([new Uint8Array(jpegBytes('late'))], 'late.jpg', { type: 'image/jpeg' }));
    const res = await landsMeanwhile(id, () => editor.api.post(`/api/posts/${id}/media`, f), (tx) => tx.post.update({ where: { id }, data: { status: 'approved', approvedById: editor.user.id, approvedAt: new Date() } }));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe(CHANGED_MEANWHILE);
    expect(await t.db.post.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'approved', media: [] });
    expect([...t.storage.objects.keys()]).toEqual([]);
  });

  it('a file removed from a post that changed meanwhile is refused (409), and the file stays', async () => {
    const { editor } = await people();
    const { posts } = await seed(editor.user, [{ key: 'a' }]);
    const id = posts[0]!.id;
    const res = await landsMeanwhile(id, () => editor.api.delete(`/api/posts/${id}/media/image-1.jpg`), (tx) => tx.post.update({ where: { id }, data: { status: 'approved', approvedById: editor.user.id, approvedAt: new Date() } }));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe(CHANGED_MEANWHILE);
    const after = await t.db.post.findUniqueOrThrow({ where: { id } });
    expect(after.status).toBe('approved');
    expect((after.media as Array<{ rel: string }>).map((m) => m.rel)).toEqual(['image-1.jpg']);
    expect([...t.storage.objects.keys()]).toHaveLength(1);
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

describe('fail closed: what cannot be checked is refused', () => {
  it('a page no design of the look can draw', async () => {
    const { admin, editor } = await people();
    const comps = await activeOwnLook(admin.api);
    for (const c of comps.filter((x) => x.kind === 'statement')) {
      const r = await admin.api.patch(`/api/settings/looks/mine/compositions/${c.id}`, { enabled: false });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const { posts } = await seed(editor.user, [{ key: 'a', design: STATEMENT, images: [] }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain('This post cannot be drawn by any design of the look, so its usage rules cannot be checked. Change its words, its picture or its design');
  });

  it('a design of the active own look whose rule row is gone: refused, and logged as a server error', async () => {
    const { admin, editor } = await people();
    const comps = await activeOwnLook(admin.api);
    const stack = comps.find((c) => c.kind === 'statement' && c.name === 'Stack')!;
    await t.db.usageRule.delete({ where: { compositionId: stack.id } });
    const errors = vi.spyOn(logger, 'error');
    const { posts } = await seed(editor.user, [{ key: 'a', design: STATEMENT, images: [] }]);
    expect(await blockersOf(editor.api, posts[0]!.id)).toContain(MISSING_RULE);
    expect(errors).toHaveBeenCalledWith('rules.missing', expect.objectContaining({ companyId: t.company.id, postId: posts[0]!.id, target: 'composition', targetId: stack.id }));
  });

  it('a page drawn by a design the active own look\'s rules do not have (pageTemplates): refused, and named for the log', () => {
    const page = { page: 1, composition: { kind: 'statement', variant: 0, name: 'Stack' }, pictures: [] };
    const none = pageTemplates({ own: true, templates: new Map() }, [page]);
    expect(none.refs).toEqual([]);
    expect(none.problems).toEqual(['Page 2 of this post is drawn by the design "Stack", which has no usage rule, so it cannot be checked. This is a fault in the app: tell an admin']);
    expect(none.missing).toEqual([{ page: 1, kind: 'statement', variant: 0, name: 'Stack' }]);
    const rule = { when: 'always', calendarEntryIds: [], windowFrom: null, windowUntil: null, networks: [], maxUses: null, minGapDays: 0, maxPerBatch: null } as never;
    const found = pageTemplates({ own: true, templates: new Map([['c1', { ref: 'c1', kind: 'statement', variant: 0, name: 'Stack', rule }]]) }, [page]);
    expect(found).toEqual({ refs: ['c1'], problems: [], missing: [] });
    // a shipped look has no templates; a page nothing draws is refused whatever the look
    expect(pageTemplates({ own: false, templates: new Map() }, [page])).toEqual({ refs: [], problems: [], missing: [] });
    expect(pageTemplates({ own: false, templates: new Map() }, [{ page: null, composition: null, pictures: [] }]).problems).toEqual(['This post cannot be drawn by any design of the look, so its usage rules cannot be checked. Change its words, its picture or its design']);
  });

  it('a vault picture the design does not draw anywhere (no placement)', async () => {
    const { admin, editor } = await people();
    const p = await photo(admin.api, 'Shop front', { placements: ['main', 'background', 'element'] });
    // a statement design draws no picture: the post's picture has no placement the rules can judge
    const { posts } = await seed(editor.user, [{ key: 'a', design: { ...STATEMENT, image: 'design/assets/photos/cocoa-pods.jpg', vaultItemId: p.id } }]);
    expect((await blockersOf(editor.api, posts[0]!.id)).join('\n')).toContain('"Shop front" is drawn where the design cannot say (main picture, background or element), so it cannot be checked');
  });

  it('a picture its own design draws as the background and its fallback as the main picture needs both allowed', async () => {
    const { admin, editor } = await people();
    const comps = await activeOwnLook(admin.api) as Array<{ id: string; kind: string; name: string; definition: unknown }>;
    const seam = comps.find((c) => c.kind === 'photo' && c.name === 'Seam')!;
    const p = await photo(admin.api, 'Shop front', { placements: ['main'] });
    const design = { template: 'post', kind: 'photo', variant: 0, headline: 'Fresh bread, *every morning*', image: 'design/assets/photos/cocoa-pods.jpg', vaultItemId: p.id, composition: seam.definition };
    const { posts } = await seed(editor.user, [{ key: 'a', design }]);
    const blockers = (await blockersOf(editor.api, posts[0]!.id)).join('\n');
    expect(blockers).toContain('Usage rule: picture "Shop front" may only be used as the post\'s main picture, not as a background');
    // either one alone is not enough
    expect((await admin.api.patch(`/api/vault/${p.id}`, { placements: ['background'] })).status).toBe(200);
    expect((await blockersOf(editor.api, posts[0]!.id)).join('\n')).toContain('Usage rule: picture "Shop front" may only be used as a background, not as the post\'s main picture');
    const r = await admin.api.patch(`/api/vault/${p.id}`, { placements: ['main', 'background'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const again = await editor.api.post(`/api/posts/${posts[0]!.id}/approve`);
    expect(JSON.stringify(again.body)).not.toContain('Usage rule: picture');
  });
});

describe('a brand graphic a post\'s own design places', () => {
  it('is a use like a picture the post chose: counted, and refused once its rule\'s uses are spent (the look\'s own design placing it is not)', async () => {
    const { admin, editor } = await people();
    const comps = await activeOwnLook(admin.api) as Array<{ id: string; kind: string; name: string; definition: { elements: unknown[] } }>;
    const stack = comps.find((c) => c.kind === 'statement' && c.name === 'Stack')!;
    const sticker = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', role: 'graphic', title: 'Sticker', body: '', status: 'confirmed', placements: ['element'], rule: { create: { maxUses: 1, minGapDays: 0 } } } });
    const graphic = { type: 'graphic', ref: sticker.id, at: 'bottom-right', size: 's', z: 2 };
    const ownDesign = { ...STATEMENT, composition: { ...stack.definition, elements: [...stack.definition.elements, graphic] } };
    const { posts } = await seed(editor.user, [
      { key: 'a', design: ownDesign, images: [], date: '2027-06-01', status: 'approved' },
      { key: 'b', design: ownDesign, images: [], date: '2027-09-01' },
      { key: 'c', design: STATEMENT, images: [], date: '2027-10-01', status: 'approved' },
    ]);
    // the approved post whose own design places it counts; one drawn with the look's design alone does not
    expect((await usesFor(t.scope, t.deps, { factIds: [], pictureIds: [sticker.id], templateRefs: [] })).map((u) => [u.postId, u.pictureIds])).toEqual([[posts[0]!.id, [sticker.id]]]);
    expect((await aiRulesFor(t.scope, t.deps, { vaultIds: [], entries: [], years: [2027] })).uses.filter((u) => u.pictureIds.includes(sticker.id)).map((u) => u.postId)).toEqual([posts[0]!.id]);
    // so a second post placing it through its own design is refused for the spent use
    expect(await blockersOf(editor.api, posts[1]!.id)).toContain('Usage rule: picture "Sticker" may be used at most 1 time and is already used 1 time (posts on 2027-06-01)');
  });
});

describe('the check after the lock reads only through the approval\'s transaction', () => {
  it('a company-scoped transaction keeps the company scope: it neither sees nor changes another company\'s rows', async () => {
    const { admin } = await people();
    await fact(admin.api, 'Ours');
    const other = await t.makeCompany();
    const theirs = await forCompany(t.prisma, other.id).vaultItem.create({ data: { companyId: other.id, kind: 'fact', title: 'Theirs', body: 'b', status: 'confirmed' } });
    const seen = await dbFor(t.deps, t.scope).$transaction(async (tx) => tx.vaultItem.findMany({ select: { companyId: true, title: true } }));
    expect(seen.map((r) => r.title)).toEqual(['Ours']);
    expect(await dbFor(t.deps, t.scope).$transaction(async (tx) => tx.vaultItem.findUnique({ where: { id: theirs.id } }))).toBeNull();
    await expect(dbFor(t.deps, t.scope).$transaction(async (tx) => tx.vaultItem.update({ where: { id: theirs.id }, data: { title: 'Taken' } }))).rejects.toThrow();
    expect((await t.prisma.vaultItem.findUniqueOrThrow({ where: { id: theirs.id } })).title).toBe('Theirs');
  });

  it('rules, calendar entries, the own look and the counted uses are all read through the transaction it is given', async () => {
    const { admin, editor } = await people();
    await activeOwnLook(admin.api);
    const entry = await ownEntry();
    const f = await fact(admin.api, 'Open day offer', { when: 'occasions', calendarEntryIds: [entry.id], maxUses: 1, minGapDays: 0 });
    const { posts } = await seed(editor.user, [
      { key: 'a', sources: [f.id], design: STATEMENT, images: [], date: '2027-06-01' },
      { key: 'b', sources: [f.id], design: STATEMENT, images: [], date: '2027-06-01' },
    ]);
    for (const p of posts) await t.db.post.update({ where: { id: p.id }, data: { calendarEntryId: entry.id } });
    await approve(editor.api, posts[0]!.id);
    const post = await t.db.post.findUniqueOrThrow({ where: { id: posts[1]!.id }, include: { batch: true } });
    // the check is prepared with the app's client; from then on, any read through it (not the transaction) throws
    const deps = { ...t.deps };
    const check = await prepareRuleCheck(t.scope, deps, post);
    deps.prisma = new Proxy({}, { get: (_o, k) => { throw new Error(`read outside the transaction: prisma.${String(k)}`); } }) as never;
    const result = await dbFor(t.deps, t.scope).$transaction(async (tx) => check(tx));
    expect(result.problems).toEqual(['Usage rule: fact "Open day offer" may be used at most 1 time and is already used 1 time (posts on 2027-06-01)']);
    // and without the transaction it would have used the client
    await expect(check()).rejects.toThrow(/read outside the transaction/);
  });
});

describe('counting uses over many posts', () => {
  it('counts exactly the posts that count, with the facts, pictures and templates each uses, however they name them', async () => {
    const { admin, editor } = await people();
    const comps = await activeOwnLook(admin.api);
    const facts = [await fact(admin.api, 'One'), await fact(admin.api, 'Two'), await fact(admin.api, 'Not asked')];
    const byId = await photo(admin.api, 'By id');
    const byName = await photo(admin.api, 'By name');
    const twinA = await photo(admin.api, 'Twin A');
    const twinB = await photo(admin.api, 'Twin B');
    await t.db.vaultItem.update({ where: { id: byName.id }, data: { fileName: 'by-name.jpg' } });
    await t.db.vaultItem.updateMany({ where: { id: { in: [twinA.id, twinB.id] } }, data: { fileName: 'twin.jpg' } });
    const statuses = ['approved', 'draft', 'removed', 'removed', 'draft'];
    const deliveries = [null, 'created', 'unknown', 'failed', 'deleted'];
    const designs = [
      null,
      STATEMENT,
      { ...STATEMENT, variant: 1, headline: 'Warm rolls' },
      { template: 'post', kind: 'photo', headline: 'Fresh bread', image: 'design/assets/photos/x.jpg', vaultItemId: byId.id },
      { template: 'post', kind: 'photo', headline: 'Fresh bread', image: 'design/assets/photos/by-name.jpg' },
      { template: 'post', kind: 'photo', variant: 1, headline: 'Fresh bread', image: 'design/assets/photos/twin.jpg' },
      { template: 'carousel', pages: [STATEMENT, { template: 'post', kind: 'photo', headline: 'Page two', image: 'design/assets/photos/y.jpg', vaultItemId: byName.id }] },
    ];
    const seeded = [];
    for (let i = 0; i < 42; i++) {
      seeded.push({ key: `p${i}`, status: statuses[i % statuses.length], date: `2027-${String(1 + (i % 12)).padStart(2, '0')}-0${1 + (i % 9)}`, sources: facts.filter((_, k) => (i >> k) & 1).map((x) => x.id), ...(designs[i % designs.length] ? { design: designs[i % designs.length] } : {}), images: [] });
    }
    const { posts } = await seed(editor.user, seeded as never);
    for (const [i, p] of posts.entries()) {
      const d = deliveries[(i * 3) % deliveries.length];
      if (d) await t.db.delivery.create({ data: { companyId: t.company.id, postId: p.id, network: 'linkedin', account: 'A', channelId: 'ch', mode: 'draft', status: d, hash: `h${i}`, dueAt: new Date('2027-06-01T09:00:00Z') } });
    }
    const asked = { factIds: [facts[0]!.id, facts[1]!.id], pictureIds: [byId.id, byName.id, twinA.id, twinB.id], templateRefs: comps.filter((c) => c.kind === 'statement' || c.kind === 'photo').map((c) => c.id) };

    // what each post uses, worked out one post at a time with the plain functions
    const engine = await pipelineEngine();
    const brandDir = (await brandDirFor(t.deps, t.scope)).dir;
    const look = await lookInForce(t.scope, t.deps);
    const rows = await t.db.post.findMany({ include: { deliveries: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] });
    const expected = [];
    for (const r of rows) {
      const counts = r.status === 'approved' || r.deliveries.some((d) => d.status === 'created' || d.status === 'unknown');
      if (!counts) continue;
      const pictureIds = [...new Set((await photosOfDesign(t.scope, t.deps, r.design)).map((ph) => ph.item?.id ?? ph.vaultItemId).filter((x): x is string => !!x && asked.pictureIds.includes(x)))];
      const templateRefs = r.design ? [...new Set(engine.designRuleUses(withoutVaultIds(r.design), { root: engine.root, brandDir }).pages.map((p) => (p.composition ? templateOf(look.templates, p.composition)?.ref : undefined)).filter((x): x is string => !!x && asked.templateRefs.includes(x)))] : [];
      const factIds = [...new Set(r.sources)].filter((x) => asked.factIds.includes(x));
      if (factIds.length || pictureIds.length || templateRefs.length) expected.push({ postId: r.id, batchId: r.batchId, date: r.date, factIds, pictureIds, templateRefs });
    }
    expect(expected.length).toBeGreaterThan(15);
    expect(expected.some((u) => u.pictureIds.includes(byName.id))).toBe(true);
    expect(expected.some((u) => u.templateRefs.length > 1)).toBe(true);
    const sorted = (u: Array<{ pictureIds: string[]; templateRefs: string[] }>) => u.map((x) => ({ ...x, pictureIds: [...x.pictureIds].sort(), templateRefs: [...x.templateRefs].sort() }));
    expect(sorted(await usesFor(t.scope, t.deps, asked))).toEqual(sorted(expected));
    // facts alone: the same posts' facts
    expect((await usesFor(t.scope, t.deps, { factIds: asked.factIds, pictureIds: [], templateRefs: [] })).map((u) => u.postId))
      .toEqual(expected.filter((u) => u.factIds.length).map((u) => u.postId));
  });
});
