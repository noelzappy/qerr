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
    expect((await t.api(first).get('/api/team')).status).toBe(200);
    expect((await t.api(second).get('/api/team')).status).toBe(403);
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
    const res = await t.api(await t.signIn(editor)).get('/api/team');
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

describe('PATCH /api/companies/current', () => {
  const stored = () => t.prisma.company.findUniqueOrThrow({ where: { id: t.company.id } });
  const updates = () => t.prisma.auditLog.findMany({ where: { companyId: t.company.id, action: 'company.update' }, orderBy: { at: 'asc' } });

  it('needs a session', async () => {
    expect((await t.api().patch('/api/companies/current', { name: 'X' })).status).toBe(401);
  });

  it('reads the company for any member, with its website', async () => {
    await t.prisma.company.update({ where: { id: t.company.id }, data: { website: 'https://acme.example' } });
    const editor = await t.createUser('editor');
    const res = await t.api(await t.signIn(editor)).get('/api/companies/current');
    expect(res.body).toEqual({ company: { id: t.company.id, name: (await stored()).name, slug: (await stored()).slug, website: 'https://acme.example' } });
    expect((await t.api().get('/api/companies/current')).status).toBe(401);
  });

  it('lets an owner change the name and the website, keeps the slug and answers with the company', async () => {
    const owner = await t.createUser('owner');
    const before = await stored();
    const res = await t.api(await t.signIn(owner)).patch('/api/companies/current', { name: '  Acme Ltd  ', website: 'acme.example' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ company: { id: t.company.id, name: 'Acme Ltd', slug: before.slug, website: 'https://acme.example' } });
    expect(await stored()).toMatchObject({ name: 'Acme Ltd', slug: before.slug, website: 'https://acme.example' });
  });

  it('lets an admin change it, and shows the new name in the company list', async () => {
    const admin = await t.createUser('admin');
    const cookies = await t.signIn(admin);
    expect((await t.api(cookies).patch('/api/companies/current', { name: 'Renamed' })).status).toBe(200);
    expect((await t.api(cookies).get('/api/me')).body.active.name).toBe('Renamed');
  });

  it('refuses an editor with 403 and changes nothing', async () => {
    const editor = await t.createUser('editor');
    const before = await stored();
    const res = await t.api(await t.signIn(editor)).patch('/api/companies/current', { name: 'Hijacked' });
    expect(res.status).toBe(403);
    expect(await stored()).toMatchObject({ name: before.name, website: before.website });
    expect(await updates()).toHaveLength(0);
  });

  it('refuses a company that is not active, and a session with no company chosen', async () => {
    const waiting = await t.makeCompany({ status: 'waiting', ownerEmail: 'waiting-owner@example.test' });
    const cookies = await t.asMember(waiting.owner!, waiting);
    expect((await t.api(cookies).patch('/api/companies/current', { name: 'Nope' })).status).toBe(403);
    expect((await t.prisma.company.findUniqueOrThrow({ where: { id: waiting.id } })).name).toBe(waiting.name);
    const owner = await t.createUser('owner');
    const none = await t.signIn(owner, '203.0.113.1', { company: null });
    expect(await t.api(none).patch('/api/companies/current', { name: 'Nope' })).toMatchObject({ status: 404, body: { error: 'Not found' } });
  });

  it('never reaches another company: a member of it changes only their own, and a page for this one is refused', async () => {
    const other = await t.makeCompany({ ownerEmail: 'other-owner@example.test' });
    const before = await stored();
    const theirs = await t.asMember(other.owner!, other);
    expect((await t.api(theirs).patch('/api/companies/current', { name: 'Theirs now' })).status).toBe(200);
    expect(await stored()).toMatchObject({ name: before.name });
    expect((await t.prisma.company.findUniqueOrThrow({ where: { id: other.id } })).name).toBe('Theirs now');
    // a page loaded for this company, sent from a session that works in another: refused before the route runs
    const stale = await t.api(theirs, { 'x-qerr-company': t.company.id }).patch('/api/companies/current', { name: 'Hijacked' });
    expect(stale.status).toBe(409);
    expect(await stored()).toMatchObject({ name: before.name });
  });

  it('normalises the website and refuses a bad one with 400 and its message', async () => {
    const owner = await t.createUser('owner');
    const api = t.api(await t.signIn(owner));
    expect((await api.patch('/api/companies/current', { website: ' https://acme.example/about/ ' })).body.company.website).toBe('https://acme.example/about');
    const bad = await api.patch('/api/companies/current', { website: 'not a web address' });
    expect(bad.status).toBe(400);
    expect(bad.body.details).toEqual([{ path: 'website', message: 'Enter a web address such as example.com' }]);
    expect((await stored()).website).toBe('https://acme.example/about');
  });

  it('refuses an empty name, no fields and unknown fields (the slug cannot be sent)', async () => {
    const owner = await t.createUser('owner');
    const api = t.api(await t.signIn(owner));
    const before = await stored();
    expect((await api.patch('/api/companies/current', { name: '   ' })).body.details).toEqual([{ path: 'name', message: 'Enter the company name' }]);
    expect((await api.patch('/api/companies/current', {})).status).toBe(400);
    expect((await api.patch('/api/companies/current', { name: 'Fine', slug: 'taken-over' })).status).toBe(400);
    expect((await api.patch('/api/companies/current', { status: 'active', name: 'Fine' })).status).toBe(400);
    expect(await stored()).toMatchObject({ name: before.name, slug: before.slug });
  });

  it('clears the website with an empty string', async () => {
    const owner = await t.createUser('owner');
    const api = t.api(await t.signIn(owner));
    await api.patch('/api/companies/current', { website: 'acme.example' });
    const res = await api.patch('/api/companies/current', { website: '' });
    expect(res.status).toBe(200);
    expect(res.body.company.website).toBeNull();
    expect((await stored()).website).toBeNull();
  });

  it('writes one audit row with the changed fields before and after, and none for a change to the same values', async () => {
    const owner = await t.createUser('owner');
    const api = t.api(await t.signIn(owner));
    const before = await stored();
    await api.patch('/api/companies/current', { name: 'Audited', website: 'audited.example' });
    const rows = await updates();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: owner.id, actorEmail: owner.email, entity: 'company', entityId: t.company.id });
    expect(rows[0]!.detail).toEqual({ changes: { name: { from: before.name, to: 'Audited' }, website: { from: before.website, to: 'https://audited.example' } } });
    // the same values again, in another spelling: nothing changes and nothing is recorded
    const again = await api.patch('/api/companies/current', { name: ' Audited ', website: 'https://audited.example' });
    expect(again.status).toBe(200);
    expect(again.body.company).toMatchObject({ name: 'Audited', website: 'https://audited.example' });
    expect(await updates()).toHaveLength(1);
    // only the name changes: the row names only the name
    await api.patch('/api/companies/current', { name: 'Audited again', website: 'audited.example' });
    expect((await updates())[1]!.detail).toEqual({ changes: { name: { from: 'Audited', to: 'Audited again' } } });
  });
});
