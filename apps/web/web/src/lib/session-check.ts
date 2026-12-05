// The session provider's answer to a refused request (session.tsx): ask the server who the session is now, and follow it. Kept
// apart from React so it can be driven in a test with a plain EventTarget. Two reasons to ask:
// - COMPANY_MOVED_EVENT: a request was refused because the session works in another company (another tab switched). A request
//   sent just before this tab's own switch finished is no reason to stop the page, hence the question first.
// - SESSION_CHECK_EVENT: a request was refused with 403 or a bare 404. The company may have been disabled or declined, the person
//   removed from it, or their role changed since the page loaded: the shell then sends them to the waiting page or the picker, or
//   hides what their role no longer allows, instead of leaving every action failing. At most one question every few seconds.
import { ApiError, COMPANY_MOVED_EVENT, meFrom, SESSION_CHECK_EVENT, type Me, type MeResponse } from '../api';
import { onOtherTab, sessionDiffers, tabStateOf, type OtherTabAction, type TabState } from './tab-session';

export const CHECK_INTERVAL_MS = 5_000;

export interface SessionCheckDeps {
  getMe: () => Promise<MeResponse>;
  /** What this tab shows: its person, and the company its requests name. */
  mine: () => TabState;
  /** The tab's current person, as the provider holds it. */
  current: () => Me | null;
  act: (action: OtherTabAction) => void;
  apply: (next: Me | null) => void;
  sessionEnded: () => void;
  now?: () => number;
}

/** Listens on `target` (the window) and returns the function that stops listening. */
export function listenForSessionChecks(target: EventTarget, deps: SessionCheckDeps): () => void {
  const now = deps.now ?? Date.now;
  let asking = false;
  let lastCheck = -Infinity;
  const ask = async (throttled: boolean) => {
    if (asking || (throttled && now() - lastCheck < CHECK_INTERVAL_MS)) return;
    asking = true;
    lastCheck = now();
    try {
      const server = meFrom(await deps.getMe());
      const action = onOtherTab(deps.mine(), tabStateOf(server));
      deps.act(action);
      const held = deps.current();
      if (action === 'same' && held && sessionDiffers(held, server)) deps.apply(server);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401 && deps.current()) deps.sessionEnded();
    } finally {
      asking = false;
    }
  };
  const onMoved = () => { void ask(false); };
  const onCheck = () => { void ask(true); };
  target.addEventListener(COMPANY_MOVED_EVENT, onMoved);
  target.addEventListener(SESSION_CHECK_EVENT, onCheck);
  return () => {
    target.removeEventListener(COMPANY_MOVED_EVENT, onMoved);
    target.removeEventListener(SESSION_CHECK_EVENT, onCheck);
  };
}
