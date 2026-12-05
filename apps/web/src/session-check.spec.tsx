// The session provider's answer to a refused request (lib/session-check.ts, wired in session.tsx): after a 403 the tab asks
// /api/me and follows it, so the shell sends the person to the waiting page when their company was disabled, and hides admin pages
// when their role was lowered. Driven on a plain EventTarget (no DOM in these tests), with the shell rendered from what it applied.
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, COMPANY_MOVED_EVENT, meFrom, SESSION_CHECK_EVENT, type CompanyInfo, type Me, type MeResponse } from '../web/src/api';
import { listenForSessionChecks, type SessionCheckDeps } from '../web/src/lib/session-check';

const state = vi.hoisted(() => ({ me: null as unknown }));
vi.mock('../web/src/session', () => ({
  useSession: () => ({ me: state.me, loading: false, notice: '', clearNotice: () => {}, companyMoved: false, refresh: async () => {}, signOut: async () => {} }),
}));
const { Shell } = await import('../web/src/shell/Shell');
const { SettingsShell } = await import('../web/src/shell/SettingsShell');

const company = (over: Partial<CompanyInfo> = {}): CompanyInfo => ({ id: 'a', name: 'Alpha Co', slug: 'alpha', role: 'admin', status: 'active', ...over });
const answer = (active: CompanyInfo): MeResponse => ({ user: { id: 'u', email: 'u@example.test', name: 'U' }, companies: [active], active });

// The provider as the listener sees it: what it holds, and what it applies.
function provider(server: () => MeResponse | Promise<MeResponse>, start: Me) {
  let held: Me | null = start;
  const target = new EventTarget();
  const acts: string[] = [];
  const deps: SessionCheckDeps = {
    getMe: async () => server(),
    mine: () => ({ userId: held?.id ?? null, companyId: held?.active?.id ?? null }),
    current: () => held,
    act: (a) => { acts.push(a); },
    apply: (next) => { held = next; },
    sessionEnded: () => { held = null; },
  };
  const stop = listenForSessionChecks(target, deps);
  return { target, acts, held: () => held, stop };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

function renderApp(me: Me | null, path: string) {
  state.me = me;
  return renderToString(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Shell />}><Route path="/home" element={<p>HOME PAGE</p>} /></Route>
        <Route element={<SettingsShell admin />}><Route path="/settings/team" element={<p>TEAM PAGE</p>} /></Route>
        <Route path="/waiting" element={<p>WAITING PAGE</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('after a refused request, the tab follows the session', () => {
  it('takes a company disabled since the page loaded, and the shell leaves the app for the waiting page', async () => {
    const p = provider(() => answer(company({ status: 'disabled' })), meFrom(answer(company())));
    expect(renderApp(p.held(), '/home')).toContain('HOME PAGE');
    p.target.dispatchEvent(new Event(SESSION_CHECK_EVENT));
    await settle();
    expect(p.held()?.active?.status).toBe('disabled');
    // The shell no longer shows the page: it redirects (landingFor → /waiting).
    expect(renderApp(p.held(), '/home')).not.toContain('HOME PAGE');
    p.stop();
  });

  it('takes a lowered role, and the admin pages say they are for admins only', async () => {
    const p = provider(() => answer(company({ role: 'editor' })), meFrom(answer(company({ role: 'admin' }))));
    expect(renderApp(p.held(), '/settings/team')).toContain('TEAM PAGE');
    p.target.dispatchEvent(new Event(SESSION_CHECK_EVENT));
    await settle();
    expect(p.held()?.role).toBe('editor');
    const html = renderApp(p.held(), '/settings/team');
    expect(html).not.toContain('TEAM PAGE');
    expect(html).toContain('Admins only');
    p.stop();
  });

  it('asks at most once every few seconds after refusals, but always after a company change in another tab', async () => {
    let asked = 0;
    const p = provider(() => { asked += 1; return answer(company()); }, meFrom(answer(company())));
    p.target.dispatchEvent(new Event(SESSION_CHECK_EVENT));
    await settle();
    p.target.dispatchEvent(new Event(SESSION_CHECK_EVENT));
    await settle();
    expect(asked).toBe(1);
    p.target.dispatchEvent(new Event(COMPANY_MOVED_EVENT));
    await settle();
    expect(asked).toBe(2);
    p.stop();
    p.target.dispatchEvent(new Event(COMPANY_MOVED_EVENT));
    await settle();
    expect(asked).toBe(2);
  });

  it('stops the page when the session now works in another company, and signs out when the session is gone', async () => {
    const moved = provider(() => answer(company({ id: 'b', name: 'Beta Co' })), meFrom(answer(company())));
    moved.target.dispatchEvent(new Event(COMPANY_MOVED_EVENT));
    await settle();
    expect(moved.acts).toEqual(['moved']);
    expect(moved.held()?.active?.id).toBe('a');
    const gone = provider(() => { throw new ApiError(401, 'Sign in to continue'); }, meFrom(answer(company())));
    gone.target.dispatchEvent(new Event(SESSION_CHECK_EVENT));
    await settle();
    expect(gone.held()).toBeNull();
  });
});
