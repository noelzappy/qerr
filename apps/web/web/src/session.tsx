import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { landingFor } from './lib/company';
import { forgetOnSessionChange } from './lib/company-caches';
import { onOtherTab, readTabState, sessionDiffers, SESSION_CHANNEL, tabStateOf, type OtherTabAction, type TabState } from './lib/tab-session';
import { api, ApiError, COMPANY_MOVED_EVENT, meFrom, pageCompanyId, SESSION_CHECK_EVENT, setPageCompany, UNAUTHORISED_EVENT, type Me, type MeResponse } from './api';
import { BRAND_CHANGED_EVENT } from './app-info';

interface SessionValue {
  me: Me | null;
  loading: boolean;
  // Why the person is signed out when it was not their choice, for the sign-in page to show once.
  notice: string;
  clearNotice: () => void;
  // True once another tab has moved the shared session to another company or person: this tab still shows the old one, the
  // server refuses its requests, and the page asks the person to reload (CompanyMovedNotice).
  companyMoved: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

// How often a refused request may make the tab ask the server who the session is (SESSION_CHECK_EVENT).
const CHECK_INTERVAL_MS = 5_000;

const Ctx = createContext<SessionValue>({ me: null, loading: true, notice: '', clearNotice: () => {}, companyMoved: false, refresh: async () => {}, signOut: async () => {} });
export const useSession = () => useContext(Ctx);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [companyMoved, setCompanyMoved] = useState(false);
  const current = useRef<Me | null>(null);

  // The one place the tab's person and company change. The caches and the request header follow at once, before any page of the
  // new company renders and asks for its data.
  const apply = useCallback((next: Me | null) => {
    // Another person or another company (or none): nothing the last one's pages cached may show here.
    forgetOnSessionChange(current.current, next);
    setPageCompany(next?.active?.id ?? null);
    current.current = next;
    setMe(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      let r = await api.get<MeResponse>('/api/me');
      // No company chosen yet: a person with one company works in it; with several, the shell sends them to the picker.
      const landing = landingFor(r);
      if (landing.kind === 'select') {
        // If choosing fails the person is still signed in: the picker lists the company and they can try again.
        try {
          await api.post('/api/session/company', { companyId: landing.companyId });
          r = await api.get<MeResponse>('/api/me');
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) throw e;
          setNotice('Your company could not be opened automatically. Choose it to carry on.');
        }
      }
      apply(meFrom(r));
    } catch (e) {
      // 401/403: signed out. Anything else: the server is down or broken; stay signed out rather than crash.
      apply(null);
      if (e instanceof ApiError && e.status === 0) setNotice('The server could not be reached. Check your connection and reload.');
    } finally {
      setLoading(false);
      // The person or their company may have changed: the frame reads the company's brand again.
      window.dispatchEvent(new Event(BRAND_CHANGED_EVENT));
    }
  }, [apply]);

  const signOut = useCallback(async () => {
    try { await api.post('/api/auth/sign-out'); } finally { apply(null); window.dispatchEvent(new Event(BRAND_CHANGED_EVENT)); }
  }, [apply]);

  useEffect(() => { void refresh(); }, [refresh]);

  // What this tab shows: its person, and the company its requests name.
  const mine = useCallback((): TabState => ({ userId: current.current?.id ?? null, companyId: pageCompanyId() }), []);

  const act = useCallback((action: OtherTabAction) => {
    if (action === 'same') setCompanyMoved(false);
    else if (action === 'refresh') void refresh();
    else if (action === 'moved') setCompanyMoved(true);
    else {
      if (current.current) setNotice('You signed out in another tab. Sign in again to carry on.');
      apply(null);
    }
  }, [refresh, apply]);

  // Any request answered 401 means the session is gone (expired, or the account was disabled): go to sign in.
  useEffect(() => {
    const onLost = () => {
      if (current.current) setNotice('Your session ended. Sign in again to carry on.');
      apply(null);
    };
    window.addEventListener(UNAUTHORISED_EVENT, onLost);
    return () => window.removeEventListener(UNAUTHORISED_EVENT, onLost);
  }, [apply]);

  // Ask the server who the session is now, and follow it. Two reasons:
  // - COMPANY_MOVED_EVENT: a request was refused because the session works in another company (another tab switched). A request
  //   sent just before this tab's own switch finished is no reason to stop the page, hence the question first.
  // - SESSION_CHECK_EVENT: a request was refused with 403 or a bare 404. The company may have been disabled or declined, the person
  //   removed from it, or their role changed since the page loaded: the shell then sends them to the waiting page or the picker, or
  //   hides what their role no longer allows, instead of leaving every action failing. At most one question every few seconds.
  useEffect(() => {
    let asking = false;
    let lastCheck = 0;
    const ask = async (throttled: boolean) => {
      if (asking || (throttled && Date.now() - lastCheck < CHECK_INTERVAL_MS)) return;
      asking = true;
      lastCheck = Date.now();
      try {
        const server = meFrom(await api.get<MeResponse>('/api/me'));
        const action = onOtherTab(mine(), tabStateOf(server));
        act(action);
        const now = current.current;
        if (action === 'same' && now && sessionDiffers(now, server)) apply(server);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && current.current) {
          setNotice('Your session ended. Sign in again to carry on.');
          apply(null);
        }
      } finally {
        asking = false;
      }
    };
    const onMoved = () => { void ask(false); };
    const onCheck = () => { void ask(true); };
    window.addEventListener(COMPANY_MOVED_EVENT, onMoved);
    window.addEventListener(SESSION_CHECK_EVENT, onCheck);
    return () => {
      window.removeEventListener(COMPANY_MOVED_EVENT, onMoved);
      window.removeEventListener(SESSION_CHECK_EVENT, onCheck);
    };
  }, [act, mine, apply]);

  // Tell the other tabs whenever this one changes person or company, and follow theirs.
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(SESSION_CHANNEL);
    channel.current = ch;
    ch.onmessage = (ev: MessageEvent) => {
      const other = readTabState(ev.data);
      if (other) act(onOtherTab(mine(), other));
    };
    return () => { ch.close(); channel.current = null; };
  }, [act, mine]);
  const userId = me?.id ?? null;
  const companyId = me?.active?.id ?? null;
  useEffect(() => {
    if (loading || companyMoved) return;
    channel.current?.postMessage({ userId, companyId } satisfies TabState);
  }, [loading, companyMoved, userId, companyId]);

  const value = useMemo(
    () => ({ me, loading, notice, clearNotice: () => setNotice(''), companyMoved, refresh, signOut }),
    [me, loading, notice, companyMoved, refresh, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
