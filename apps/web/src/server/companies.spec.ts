// Companies, memberships and the session's active company.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

describe('GET /api/companies', () => {
  it('needs a session', async () => {
    expect((await t.api().get('/api/companies')).status).toBe(401);
  });

  it('lists only the companies the person belongs to, with their role and the company status', async () => {
    const user = await t.createUser('editor');
    const other = await t.makeCompany({ status: 'waiting', name: 'Waiting Co' });
    await t.addMember(other, user, 'owner');
    await t.makeCompany({ name: 'Not mine' });
    const res = await t.api(await t.signIn(user)).get('/api/companies');
    expect(res.status).toBe(200);
    expect(res.body.companies).toEqual([
      { id: t.company.id, name: t.company.name, slug: t.company.slug, role: 'editor', status: 'active' },
      { id: other.id, name: 'Waiting Co', slug: other.slug, role: 'owner', status: 'waiting' },
    ]);
  });
});

describe('POST /api/session/company', () => {
  it('answers 404 alike for another company and an unknown id, and leaves the session as it was', async () => {
    const user = await t.createUser('editor');
    const stranger = await t.makeCompany();
    const cookies = await t.signIn(user);
    const api = t.api(cookies);
    expect(await api.post('/api/session/company', { companyId: stranger.id })).toMatchObject({ status: 404, body: { error: 'Not found' } });
    expect(await api.post('/api/session/company', { companyId: '00000000-0000-0000-0000-000000000000' })).toMatchObject({ status: 404, body: { error: 'Not found' } });
    expect((await api.get('/api/me')).body.active.id).toBe(t.company.id);
  });

  it('sets the active company for a member, which /api/me then shows', async () => {
    const user = await t.createUser('editor', { company: null });
    const cookies = await t.signIn(user);
    expect((await t.api(cookies).get('/api/me')).body).toMatchObject({ companies: [], active: null });
    await t.addMember(t.company, user, 'editor');
    const res = await t.api(cookies).post('/api/session/company', { companyId: t.company.id });
    expect(res.status).toBe(200);
    expect(res.body.active).toMatchObject({ id: t.company.id, role: 'editor', status: 'active' });
    const me = (await t.api(cookies).get('/api/me')).body;
    expect(me.active).toMatchObject({ id: t.company.id, role: 'editor' });
    expect(me.user).toEqual({ id: user.id, email: user.email, name: user.name });
  });

  it('lets a member choose a company that is waiting, declined or disabled, so the waiting page can show it', async () => {
    const user = await t.createUser('editor');
    const cookies = await t.signIn(user);
    for (const status of ['waiting', 'declined', 'disabled'] as const) {
      const c = await t.makeCompany({ status });
      await t.addMember(c, user, 'owner');
      const res = await t.api(cookies).post('/api/session/company', { companyId: c.id });
      expect(res.status).toBe(200);
      expect(res.body.active).toMatchObject({ id: c.id, status });
      expect((await t.api(cookies).get('/api/me')).body.active).toMatchObject({ id: c.id, status });
    }
  });

  it('keeps the choice per session: a second sign-in works in its own company', async () => {
    const user = await t.createUser('admin');
    const other = await t.makeCompany();
    await t.addMember(other, user, 'editor');
    const first = await t.signIn(user);
    const second = await t.asMember(user, other);
    expect((await t.api(first).get('/api/me')).body.active.id).toBe(t.company.id);
    expect((await t.api(second).get('/api/me')).body.active.id).toBe(other.id);
    // the role is the one in that company
    expect((await t.api(first).get('/api/users')).status).toBe(200);
    expect((await t.api(second).get('/api/users')).status).toBe(403);
  });

  it('forgets a company the person has left', async () => {
    const user = await t.createUser('editor');
    const cookies = await t.signIn(user);
    await t.prisma.membership.deleteMany({ where: { userId: user.id } });
    expect((await t.api(cookies).get('/api/me')).body.active).toBeNull();
    expect((await t.api(cookies).get('/api/batches')).status).toBe(404);
  });
});

describe('company routes', () => {
  it('answer 404 when the session has no company chosen', async () => {
    const user = await t.createUser('editor');
    const cookies = await t.signIn(user, '203.0.113.1', { company: null });
    expect(await t.api(cookies).get('/api/batches')).toMatchObject({ status: 404, body: { error: 'Not found' } });
  });

  it('answer 403 with waitlist for a waiting company, and with its status for a declined or disabled one', async () => {
    for (const status of ['waiting', 'declined', 'disabled'] as const) {
      const company = await t.makeCompany({ status, ownerEmail: `owner-${status}@example.test` });
      const cookies = await t.asMember(company.owner!, company);
      const res = await t.api(cookies).get('/api/batches');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject(status === 'waiting' ? { waitlist: true } : { status });
      // the company list still answers, so the page can say why
      expect((await t.api(cookies).get('/api/companies')).body.companies[0]).toMatchObject({ id: company.id, status });
    }
  });

  it('refuse an editor on an owner and admin route with 403', async () => {
    const editor = await t.createUser('editor');
    const res = await t.api(await t.signIn(editor)).get('/api/users');
    expect(res.status).toBe(403);
  });

  it('show one company\'s rows only to its own members', async () => {
    const admin = await t.createUser('admin');
    const other = await t.makeCompany({ ownerEmail: 'other-owner@example.test' });
    const mine = t.api(await t.signIn(admin));
    const theirs = t.api(await t.asMember(other.owner!, other));
    await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Ours only', body: 'x', status: 'confirmed' } });
    expect((await mine.get('/api/vault')).body.items.map((i: { title: string }) => i.title)).toContain('Ours only');
    expect(JSON.stringify((await theirs.get('/api/vault')).body)).not.toContain('Ours only');
  });
});
