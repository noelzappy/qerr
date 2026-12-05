// The page's company header (company-header.ts): two tabs share one session, one switches company, and the other tab's requests,
// which still name the company its page shows, are refused instead of landing in the company the session now works in.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMPANY_HEADER } from './company-header.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

// One person in two companies, signed in once: the same cookie stands for two tabs of one browser.
async function twoTabs() {
  const user = await t.createUser('owner');
  const other = await t.makeCompany({ name: 'Other Co' });
  await t.addMember(other, user, 'owner');
  const cookies = await t.signIn(user);
  const tab = (companyId: string) => t.api(cookies, { [COMPANY_HEADER]: companyId });
  return { user, other, cookies, tab };
}

describe('the company a page was loaded for', () => {
  it('refuses a write from a tab still on the company left in another tab, and the other company is not changed', async () => {
    const { other, tab } = await twoTabs();
    const before = (await tab(t.company.id).get('/api/settings/brand')).body;
    // Tab 2 switches to the other company.
    expect((await tab(t.company.id).post('/api/session/company', { companyId: other.id })).status).toBe(200);
    const otherBrand = (await tab(other.id).get('/api/settings/brand'));
    expect(otherBrand.status).toBe(200);
    // Tab 1 still shows the first company and saves its brand form.
    const res = await tab(t.company.id).put('/api/settings/brand', before.brand ?? {});
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ companyChanged: true });
    expect(res.body.error).toMatch(/another tab/);
    // Nothing was written into the other company.
    expect((await tab(other.id).get('/api/settings/brand')).body).toEqual(otherBrand.body);
    // Reads are refused too, so the stale page never shows the other company's data under the first company's name.
    expect((await tab(t.company.id).get('/api/batches')).status).toBe(409);
  });

  it('lets requests for the session\'s own company through, and requests without the header keep the usual rules', async () => {
    const { cookies, tab } = await twoTabs();
    expect((await tab(t.company.id).get('/api/batches')).status).toBe(200);
    expect((await t.api(cookies).get('/api/batches')).status).toBe(200);
  });

  it('answers who the person is, and lets them choose or create a company, whatever the header says', async () => {
    const { other, tab } = await twoTabs();
    await tab(t.company.id).post('/api/session/company', { companyId: other.id });
    const me = await tab(t.company.id).get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.active.id).toBe(other.id);
    expect((await tab(t.company.id).get('/api/companies')).status).toBe(200);
    expect((await tab(other.id).post('/api/session/company', { companyId: t.company.id })).status).toBe(200);
  });

  it('lets sign-in, sign-out and invitations through from a tab that still names the company it left', async () => {
    const { user, other, tab } = await twoTabs();
    await tab(t.company.id).post('/api/session/company', { companyId: other.id });
    const stale = tab(t.company.id);
    // Invitations: an unknown token is answered by the route (404), never refused as a company change.
    const look = await stale.get('/api/invites/not-a-real-token');
    expect(look.status).not.toBe(409);
    expect(look.body?.companyChanged).toBeUndefined();
    const accept = await stale.post('/api/invites/accept', { token: 'not-a-real-token' });
    expect(accept.status).not.toBe(409);
    expect(accept.body?.companyChanged).toBeUndefined();
    // Signing in again and signing out.
    const signIn = await t.api(undefined, { [COMPANY_HEADER]: t.company.id }).post('/api/auth/sign-in/email', { email: user.email, password: user.password });
    expect(signIn.status).toBe(200);
    const out = await stale.post('/api/auth/sign-out');
    expect(out.status).toBe(200);
    expect(out.body?.companyChanged).toBeUndefined();
  });

  it('refuses a company request when the session now works in no company', async () => {
    const user = await t.createUser('editor');
    const cookies = await t.signIn(user);
    await t.prisma.session.updateMany({ where: { userId: user.id }, data: { activeCompanyId: null } });
    const res = await t.api(cookies, { [COMPANY_HEADER]: t.company.id }).get('/api/batches');
    expect(res).toMatchObject({ status: 409, body: { companyChanged: true } });
  });

  it('leaves a signed-out request to the route: 401, not 409', async () => {
    expect((await t.api(undefined, { [COMPANY_HEADER]: t.company.id }).get('/api/batches')).status).toBe(401);
  });
});
