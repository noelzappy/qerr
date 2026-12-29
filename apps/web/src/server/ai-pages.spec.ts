// AI images in the app (services/ai-pages.ts): the write-pages job, the render of a post with its page, switching, and what an edit does to a
// page. The AI library is a fake that answers with pages, and the page renderer a fake that "draws" them (page-renderer.spec.ts tests the
// real one, packages/engine/test-ai-page.ts the measuring).
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAiOptions } from './ai.js';
import { pipelineEngine } from './engine/pipeline.js';
import { currentSettings, resetBrandState } from './services/brand-settings.js';
import { pageKeyOf } from './services/ai-page-model.js';
import { runWritePages } from './services/ai-pages.js';
import { runDraftBatch } from './services/ai-jobs.js';
import { PAGE_NOT_USED, renderPost } from './services/render.js';
import { addImage, jpegBytes, seedBatch } from './testing-batches.js';
import { createTestApp, type TestApp } from './testing.js';

const fake = vi.hoisted(() => ({ asked: [] as any[], write: null as null | ((input: any) => Promise<any>), draft: null as any, drawn: [] as any[], problems: {} as Record<string, string[]>, down: false, options: null as any, whileDrawing: null as null | (() => Promise<void>) }));
vi.mock('./ai.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ai.js')>()),
  loadAI: async () => ({ createAI: (options: CreateAiOptions) => { fake.options = options; return { writePages: async (input: any) => { fake.asked.push(input); return fake.write!(input); }, draftBatch: async () => fake.draft }; } }),
}));
vi.mock('./services/page-renderer.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/page-renderer.js')>();
  const up = () => { if (fake.down) throw new real.RendererUnavailable('it is not running'); };
  return {
    ...real, assertPageRenderer: async () => up(),
    createPageRenderer: () => async (input: any) => { up(); fake.drawn.push(input); await fake.whileDrawing?.(); const problems = fake.problems[input.html] ?? []; return { ok: !problems.length, jpeg: jpegBytes(`page ${input.html}`), problems }; },
  };
});

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); Object.assign(fake, { asked: [], write: null, draft: null, drawn: [], problems: {}, down: false, whileDrawing: null }); });

const HTML = '<div id="page">one</div>';
async function setup({ logos = true, ai = true } = {}) {
  const admin = t.api(await t.signIn(await t.createUser('admin')));
  const root = (await pipelineEngine()).root, full = `${t.company.id}/brand/full.png`, mark = `${t.company.id}/brand/mark.png`;
  if (logos) for (const [k, f] of [[full, 'logo-full.png'], [mark, 'logo-mark.png']] as const) await t.storage.putObject(k, fs.readFileSync(path.join(root, 'brands', 'demo', 'logos', f)), 'image/png');
  await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: currentSettings(null) as object, ...(logos ? { logoFullKey: full, logoFullWidth: 720, logoFullHeight: 160, logoMarkKey: mark } : {}) } });
  if (ai) {
    expect((await admin.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'm', apiKey: 'sk-ant-SECRETAIKEY-PAGES-4242', tasks: ['draft'], inputPricePerMTok: 3, outputPricePerMTok: 15 })).status).toBe(201);
    expect((await admin.put('/api/settings/ai/budget', { monthlyBudgetUsd: 5 })).status).toBe(200);
  }
  const editor = await t.createUser('editor');
  return { editor, api: t.api(await t.signIn(editor)) };
}
const STATEMENT = (headline: string) => ({ template: 'post', kind: 'statement', headline, sub: 'One line that says why it matters.' });
const get = (id: string) => t.prisma.post.findUniqueOrThrow({ where: { id } });
const jobs = (name: string) => t.jobs.enqueued.filter((j) => j.name === name).map((j) => j.payload as any);
const answer = (html: string | null, reasons: string[] = []) => async (input: any) => ({ results: input.posts.map((p: any) => ({ id: p.id, html, reasons, direction: { idea: 'a big coin' }, tries: 1 })), notes: { promptVersion: 'page-1' } });
async function withPage(editor: { id: string }, over: Record<string, unknown> = {}, status: 'draft' | 'approved' = 'draft') {
  const { batch, posts } = await seedBatch(t, editor, { posts: [{ key: 'one', design: STATEMENT('Save every day'), status, images: [] }] });
  await t.prisma.post.update({ where: { id: posts[0]!.id }, data: { aiPage: { html: HTML, key: pageKeyOf(posts[0]!.design), on: true, idea: 'a coin', savedAt: 'x', ...over } } });
  return { batch, id: posts[0]!.id };
}

describe('the write-pages job', () => {
  it('keeps a page that passed, takes an approval back and draws the post again; a post without one keeps its design and says why', async () => {
    const { editor, api } = await setup();
    const { batch, posts } = await seedBatch(t, editor, { posts: [{ key: 'one', design: STATEMENT('Save *every day*'), status: 'approved' }, { key: 'two', design: STATEMENT('Your group') }, { key: 'three', design: { template: 'carousel', pages: [STATEMENT('a'), STATEMENT('b')] } }] });
    fake.problems['<bad>'] = ['the logo is missing'];
    let checked: any[] = [];
    fake.write = async (input) => {
      checked = [await input.check(input.posts[0].id, HTML), await input.check(input.posts[0].id, '<bad>')];
      return { results: [{ id: input.posts[0].id, html: HTML, reasons: [], direction: { idea: 'a big coin' }, tries: 2 }, { id: input.posts[1].id, html: null, reasons: ['the logo is missing'], direction: null, tries: 6 }] };
    };
    await runWritePages(t.deps, { companyId: t.company.id, batchId: batch.id, actorId: editor.id });

    const asked = fake.asked[0];
    expect(asked.posts.map((p: any) => p.id)).toEqual(posts.slice(0, 2).map((p) => p.id));
    expect(asked.fonts.length).toBeGreaterThan(2);
    expect(asked.targets).toEqual({ large: 3, body: 4.5 });
    expect(checked[0]).toMatchObject({ problems: [], image: { mediaType: 'image/jpeg' } });
    expect(checked[1].problems).toEqual(['the logo is missing']);
    expect(fake.drawn[0]).toMatchObject({ html: HTML, words: { must: ['Save every day', 'One line that says why it matters.'] } });

    const one = await get(posts[0]!.id), two = await get(posts[1]!.id);
    expect(one.aiPage).toMatchObject({ html: HTML, on: true, idea: 'a big coin' });
    expect([one.status, one.renderStatus]).toEqual(['draft', 'queued']);
    expect(jobs('render-post').map((j) => j.postId)).toEqual([one.id]);
    expect(two.aiPage).toMatchObject({ failed: ['the logo is missing'] });
    expect(two.renderStatus).toBe('ok');
    const run = await t.prisma.activityRun.findFirstOrThrow({ where: { kind: 'write-pages' } });
    expect(run.result).toMatchObject({ made: 1, of: 2, skipped: [{ postKey: 'two', reasons: ['the logo is missing'] }] });

    // people see the state and the reasons, never the page
    const seen = await api.get(`/api/posts/${two.id}`), shown = await api.get(`/api/posts/${one.id}`), list = await api.get(`/api/batches/${batch.id}`);
    expect(seen.body.post.aiPage).toMatchObject({ state: 'failed', reasons: ['the logo is missing'] });
    expect(shown.body.post.aiPage).toMatchObject({ state: 'on', idea: 'a big coin' });
    expect(JSON.stringify([shown.body, list.body])).not.toContain('id=\\"page\\"');
  });

  it('drops a page whose post changed its words while it was written', async () => {
    const { editor } = await setup();
    const { batch, posts } = await seedBatch(t, editor, { posts: [{ key: 'one', design: STATEMENT('Old words') }] });
    fake.write = async (input) => { await t.prisma.post.update({ where: { id: posts[0]!.id }, data: { design: STATEMENT('New words') } }); return answer(HTML)(input); };
    await runWritePages(t.deps, { companyId: t.company.id, batchId: batch.id, actorId: editor.id });
    expect((await get(posts[0]!.id)).aiPage).toBeNull();
    expect((await t.prisma.activityRun.findFirstOrThrow({ where: { kind: 'write-pages' } })).result).toMatchObject({ made: 0, skipped: [{ reasons: [expect.stringMatching(/changed while its image/)] }] });
  });

  it('a try that fails leaves the page the post already has', async () => {
    const { editor } = await setup();
    const { batch, id } = await withPage(editor);
    fake.write = answer(null, ['too busy']);
    await runWritePages(t.deps, { companyId: t.company.id, batchId: batch.id, actorId: editor.id });
    expect((await get(id)).aiPage).toMatchObject({ html: HTML, on: true, failed: ['too busy'] });
  });

  it('spends nothing when the renderer is down', async () => {
    const { editor } = await setup();
    const { batch } = await seedBatch(t, editor, { posts: [{ key: 'one', design: STATEMENT('Save') }] });
    fake.down = true;
    await expect(runWritePages(t.deps, { companyId: t.company.id, batchId: batch.id, actorId: editor.id })).rejects.toThrow(/page renderer is not available/);
    expect(fake.asked).toHaveLength(0);
  });
});

describe('a post with an AI page', () => {
  it('is drawn with it, and not with the look', async () => {
    const { editor } = await setup();
    const { id } = await withPage(editor);
    await renderPost(t.deps, { companyId: t.company.id, postId: id });
    const post = await get(id), [m] = post.media as any[];
    expect(post.renderStatus).toBe('ok');
    expect(m).toMatchObject({ source: 'render', renderSize: 'feed', slide: null, contentType: 'image/jpeg' });
    expect(t.storage.objects.get(m.key)!.body.equals(jpegBytes(`page ${HTML}`))).toBe(true);
  });

  it('is not left waiting when a failed try is noted while it is drawn', async () => {
    const { editor } = await setup();
    const { id } = await withPage(editor);
    fake.whileDrawing = async () => { const p = await get(id); await t.prisma.post.update({ where: { id }, data: { aiPage: { ...(p.aiPage as object), failed: ['too busy'], savedAt: 'later' } } }); };
    await renderPost(t.deps, { companyId: t.company.id, postId: id });
    expect(await get(id)).toMatchObject({ renderStatus: 'ok', aiPage: { failed: ['too busy'] } });
  });

  it('keeps its image and says so when the renderer is down', async () => {
    const { editor } = await setup();
    const { id, batch } = await withPage(editor);
    const made = { ...(await addImage(t, batch.id, 'one', 'a.jpg')), source: 'render' };
    await t.prisma.post.update({ where: { id }, data: { media: [made] as never } });
    fake.down = true;
    await renderPost(t.deps, { companyId: t.company.id, postId: id });
    const post = await get(id);
    expect([post.renderStatus, post.media]).toEqual(['failed', [made]]);
    expect(post.renderError).toMatch(/page renderer is not available/);
  });

  it('is drawn by the look, with the reason, when its page no longer passes', async () => {
    const { editor, api } = await setup();
    const { id } = await withPage(editor);
    fake.problems[HTML] = ['the logo is hard to see'];
    await renderPost(t.deps, { companyId: t.company.id, postId: id });
    const post = await get(id);
    expect(post.renderStatus).toBe('ok');
    expect(post.warnings.find((w) => w.includes(PAGE_NOT_USED))).toMatch(/the logo is hard to see/);
    expect((await api.get(`/api/posts/${id}`)).body.post.aiPage).toMatchObject({ state: 'refused', reasons: ['the logo is hard to see'] });
  }, 60_000);

  it('is switched to the look\'s design and back by a person, and an approval is taken back', async () => {
    const { editor, api } = await setup();
    const { id } = await withPage(editor, {}, 'approved');
    const off = await api.post(`/api/posts/${id}/page/switch`, { on: false });
    expect([off.status, off.body.post.aiPage.state, off.body.post.status, off.body.post.renderStatus]).toEqual([200, 'off', 'draft', 'queued']);
    expect(jobs('render-post')).toHaveLength(1);
    expect((await api.post(`/api/posts/${id}/page/switch`, { on: true })).body.post.aiPage.state).toBe('on');
    await t.prisma.post.update({ where: { id }, data: { design: STATEMENT('Other words') } });
    await api.post(`/api/posts/${id}/page/switch`, { on: false });
    expect((await api.post(`/api/posts/${id}/page/switch`, { on: true })).status).toBe(409);
  });

  it('asks for a new page when its words change, and is put aside when a person chooses another design of the look', async () => {
    const { editor, api } = await setup();
    const { id } = await withPage(editor);
    const words = await api.patch(`/api/posts/${id}`, { design: STATEMENT('Save every week') });
    expect([words.status, words.body.post.aiPage.state]).toEqual([200, 'stale']);
    expect(jobs('write-pages')).toMatchObject([{ postIds: [id] }]);
    const other = await withPage(editor);
    const look = await api.patch(`/api/posts/${other.id}`, { design: { ...STATEMENT('Save every day'), variant: 1 } });
    expect([look.status, look.body.post.aiPage.state]).toEqual([200, 'off']);
    expect(jobs('write-pages')).toHaveLength(1);
    // a caption is not on the image
    const third = await withPage(editor);
    expect((await api.patch(`/api/posts/${third.id}`, { caption: 'Another caption' })).body.post.aiPage.state).toBe('on');
  });

  it('spends nothing on changed words when no AI is set up', async () => {
    const { editor, api } = await setup({ ai: false });
    const { id } = await withPage(editor);
    expect((await api.patch(`/api/posts/${id}`, { design: STATEMENT('Save every week') })).status).toBe(200);
    expect(jobs('write-pages')).toHaveLength(0);
  });
});

describe('asking for AI images', () => {
  it('queues one job for a batch or a post, and refuses what cannot work', async () => {
    const { editor, api } = await setup();
    const { batch, posts } = await seedBatch(t, editor, { posts: [{ key: 'one', design: STATEMENT('a') }, { key: 'two', design: { ...STATEMENT('b'), sizes: ['feed', 'story'] } }] });
    expect((await api.post(`/api/batches/${batch.id}/pages`, {})).status).toBe(202);
    expect((await api.post(`/api/batches/${batch.id}/pages`, { postIds: [posts[0]!.id] })).status).toBe(202);
    expect(jobs('write-pages')).toMatchObject([{ batchId: batch.id, actorId: editor.id }, { postIds: [posts[0]!.id] }]);
    expect((await api.post(`/api/batches/${batch.id}/pages`, { postIds: [posts[1]!.id] })).status).toBe(409);
  });

  it('needs a logo and an AI provider', async () => {
    const { editor, api } = await setup({ logos: false });
    const { batch } = await seedBatch(t, editor, { posts: [{ key: 'one', design: STATEMENT('a') }] });
    expect((await api.post(`/api/batches/${batch.id}/pages`, {})).body.error).toMatch(/logo/);
    await t.db.aiProvider.deleteMany({});
    expect((await api.post(`/api/batches/${batch.id}/pages`, {})).body.error).toMatch(/No AI provider/);
  });

  it('is what Draft with AI does unless the look\'s designs are asked for', async () => {
    const { editor } = await setup();
    const draft = () => ({ batch: { timezone: 'UTC', defaultTime: '09:00', defaultNetworks: ['linkedin'], posts: [{ id: 'one', title: 'One', date: '2027-06-01', caption: 'A caption', design: STATEMENT('Save every day') }] }, found: [], notes: {} });
    const brief = { count: 1, periodStart: '2027-06-01', periodEnd: '2027-06-30', channels: ['linkedin'] } as never;
    fake.draft = draft();
    await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief });
    expect(jobs('write-pages')).toHaveLength(1);
    fake.draft = draft();
    await runDraftBatch(t.deps, { companyId: t.company.id, actorId: editor.id, brief: { ...(brief as object), design: 'look' } as never });
    expect(jobs('write-pages')).toHaveLength(1);
  });
});
