// Two tabs share one session (web/src/api.ts COMPANY_HEADER, lib/tab-session.ts, shell/CompanyMovedNotice.tsx): every request names
// the company its page shows, a refusal for a company changed in another tab is reported, and a tab follows or stops by these rules.
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, COMPANY_HEADER, COMPANY_MOVED_EVENT, pageCompanyId, SESSION_CHECK_EVENT, setPageCompany, type CompanyInfo } from '../web/src/api';
import { switchCompany } from '../web/src/lib/company';
import { onOtherTab, readTabState, sessionDiffers, tabStateOf } from '../web/src/lib/tab-session';

const state = vi.hoisted(() => ({ moved: false }));
vi.mock('../web/src/session', () => ({
  useSession: () => ({ me: { id: 'u', email: 'u@example.test', name: 'U', role: 'owner', companies: [], active: { id: 'a', name: 'Alpha Co', slug: 'a', role: 'owner', status: 'active' } }, companyMoved: state.moved }),
}));
const { CompanyMovedNotice } = await import('../web/src/shell/CompanyMovedNotice');

const co = (id: string): CompanyInfo => ({ id, name: `Company ${id}`, slug: id, role: 'owner', status: 'active' });

describe('the company each request names', () => {
  let seen: Headers[];
  let events: string[];
  beforeEach(() => {
    seen = [];
    events = [];
    const win = new EventTarget();
    win.addEventListener(COMPANY_MOVED_EVENT, () => events.push(COMPANY_MOVED_EVENT));
    win.addEventListener(SESSION_CHECK_EVENT, () => events.push(SESSION_CHECK_EVENT));
    vi.stubGlobal('window', win);
  });
  afterEach(() => { vi.unstubAllGlobals(); setPageCompany(null); });
  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    seen.push(new Headers(init.headers));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }));

  it('sends the page\'s company on every request, and none before a company is chosen', async () => {
    answer(200, {});
    await api.get('/api/batches');
    expect(seen[0]!.has(COMPANY_HEADER)).toBe(false);
    setPageCompany('a');
    await api.get('/api/batches');
    await api.put('/api/settings/brand', {});
    await api.upload('/api/vault/upload', new FormData());
    expect(seen.slice(1).map((h) => h.get(COMPANY_HEADER))).toEqual(['a', 'a', 'a']);
  });

  it('reports a refusal for a company changed in another tab, and no other 409', async () => {
    setPageCompany('a');
    answer(409, { error: 'You switched company in another tab. Reload this page to carry on.', companyChanged: true });
    await expect(api.put('/api/settings/brand', {})).rejects.toMatchObject({ status: 409 });
    expect(events).toEqual([COMPANY_MOVED_EVENT]);
    answer(409, { error: 'Approve the post first', blockers: ['x'] });
    await expect(api.post('/api/posts/p/approve')).rejects.toMatchObject({ status: 409 });
    expect(events).toHaveLength(1);
  });

  it('asks who the session is after a 403 or a bare 404 (company disabled, person removed, role changed), and not after other errors', async () => {
    setPageCompany('a');
    answer(403, { error: 'This company is disabled', status: 'disabled' });
    await expect(api.get('/api/batches')).rejects.toMatchObject({ status: 403 });
    answer(403, { error: 'You do not have permission to do this' });
    await expect(api.put('/api/routing', {})).rejects.toMatchObject({ status: 403 });
    answer(404, { error: 'Not found' });
    await expect(api.get('/api/batches')).rejects.toMatchObject({ status: 404 });
    expect(events).toEqual([SESSION_CHECK_EVENT, SESSION_CHECK_EVENT, SESSION_CHECK_EVENT]);
    events.length = 0;
    answer(404, { error: 'Not found', details: [] });
    await expect(api.get('/api/batches/x')).rejects.toMatchObject({ status: 404 });
    answer(400, { error: 'Bad' });
    await expect(api.post('/api/batches', {})).rejects.toMatchObject({ status: 400 });
    answer(403, { error: 'Forbidden' });
    await expect(api.get('/api/me')).rejects.toMatchObject({ status: 403 });
    expect(events).toEqual([]);
  });

  it('names the new company as soon as the switch is accepted, and keeps the old one when it is refused', async () => {
    setPageCompany('a');
    const deps = { post: async () => {}, clearCaches: () => {}, navigate: () => { expect(pageCompanyId()).toBe('b'); }, refresh: async () => {} };
    await switchCompany(co('b'), deps);
    expect(pageCompanyId()).toBe('b');
    await expect(switchCompany(co('c'), { ...deps, post: async () => { throw new Error('Not found'); } })).rejects.toThrow();
    expect(pageCompanyId()).toBe('b');
  });
});

describe('what a tab does when another tab changes the session', () => {
  const tab = (userId: string | null, companyId: string | null) => ({ userId, companyId });
  it('stops a tab that shows another company or another person, and lets it be when nothing changed', () => {
    expect(onOtherTab(tab('u', 'a'), tab('u', 'a'))).toBe('same');
    expect(onOtherTab(tab('u', 'a'), tab('u', 'b'))).toBe('moved');
    expect(onOtherTab(tab('u', 'a'), tab('v', 'a'))).toBe('moved');
    expect(onOtherTab(tab('u', 'a'), tab('v', null))).toBe('moved');
  });
  it('follows at once when it shows no company, or when the session now works in none', () => {
    expect(onOtherTab(tab(null, null), tab('u', 'a'))).toBe('refresh');
    expect(onOtherTab(tab('u', null), tab('u', 'a'))).toBe('refresh');
    expect(onOtherTab(tab('u', 'a'), tab('u', null))).toBe('refresh');
    expect(onOtherTab(tab(null, null), tab(null, null))).toBe('same');
  });
  it('signs out with the other tab', () => {
    expect(onOtherTab(tab('u', 'a'), tab(null, null))).toBe('signed-out');
  });
  it('takes the server\'s answer when the company\'s status, the role or the list of companies changed', () => {
    const me = (status: CompanyInfo['status'], role: CompanyInfo['role'], extra: CompanyInfo[] = []) => {
      const active = { ...co('a'), status, role };
      return { role, active, companies: [active, ...extra] };
    };
    expect(sessionDiffers(me('active', 'owner'), me('active', 'owner'))).toBe(false);
    expect(sessionDiffers(me('active', 'owner'), me('disabled', 'owner'))).toBe(true);
    expect(sessionDiffers(me('active', 'admin'), me('active', 'editor'))).toBe(true);
    expect(sessionDiffers(me('active', 'owner'), me('active', 'owner', [co('b')]))).toBe(true);
  });
  it('reads only well-formed messages', () => {
    expect(readTabState({ userId: 'u', companyId: null })).toEqual(tab('u', null));
    expect(readTabState({ userId: 1, companyId: null })).toBeNull();
    expect(readTabState('x')).toBeNull();
    expect(readTabState(null)).toBeNull();
    expect(tabStateOf(null)).toEqual(tab(null, null));
  });
});

describe('the out-of-date notice', () => {
  it('shows only once another tab moved the session, names the company this tab shows, and offers a reload', () => {
    state.moved = false;
    expect(renderToString(<CompanyMovedNotice />)).toBe('');
    state.moved = true;
    const html = renderToString(<CompanyMovedNotice />);
    expect(html).toContain('This tab is out of date.');
    expect(html).toContain('Alpha Co');
    expect(html).toContain('Reload');
  });
});
