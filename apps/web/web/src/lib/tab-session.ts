// What a tab does when another tab of the same browser changes the shared session (signs in or out, or works in another company).
// Pure rules, so they can be tested without a browser; session.tsx wires them to a BroadcastChannel.
import type { Me } from '../api';

export const SESSION_CHANNEL = 'qerr-session';

/** Who a tab works as, and in which company: what every tab announces whenever it changes. */
export interface TabState { userId: string | null; companyId: string | null }

export const tabStateOf = (me: Pick<Me, 'id' | 'active'> | null): TabState => ({ userId: me?.id ?? null, companyId: me?.active?.id ?? null });

export const sameTabState = (a: TabState, b: TabState): boolean => a.userId === b.userId && a.companyId === b.companyId;

/**
 * - `same`: nothing to do.
 * - `refresh`: this tab shows no company's data (signed out, or no company chosen yet), or the session now works in no company
 *   (the person left or was removed): it follows at once, as there is nothing of the old company left to save.
 * - `signed-out`: the other tab signed out, so this tab's session is gone too.
 * - `moved`: this tab shows a company (or a person) the session no longer works as. It must not follow silently, because the page
 *   may hold unsaved work for its company; it tells the person and reloads when they say so. The server refuses its requests
 *   meanwhile (409 companyChanged).
 */
export type OtherTabAction = 'same' | 'refresh' | 'signed-out' | 'moved';

export function onOtherTab(mine: TabState, other: TabState): OtherTabAction {
  if (sameTabState(mine, other)) return 'same';
  if (mine.userId === null) return other.userId === null ? 'same' : 'refresh';
  if (other.userId === null) return 'signed-out';
  if (other.userId === mine.userId && (mine.companyId === null || other.companyId === null)) return 'refresh';
  return 'moved';
}

/** A message from another tab, read defensively: anything else on the channel is ignored. */
export function readTabState(data: unknown): TabState | null {
  if (!data || typeof data !== 'object') return null;
  const { userId, companyId } = data as Record<string, unknown>;
  const ok = (v: unknown) => v === null || typeof v === 'string';
  return ok(userId) && ok(companyId) ? { userId: userId as string | null, companyId: companyId as string | null } : null;
}

/** Same person and company, but something the page acts on changed: the company's status, the person's role, or their list of
 * companies. The session provider then takes the server's answer, and the shell follows it. */
export function sessionDiffers(a: Pick<Me, 'role' | 'active' | 'companies'>, b: Pick<Me, 'role' | 'active' | 'companies'>): boolean {
  const view = (m: Pick<Me, 'role' | 'active' | 'companies'>) => JSON.stringify([m.role, m.active?.status ?? null, m.active?.role ?? null, m.active?.name ?? null, m.companies.map((c) => [c.id, c.status, c.role, c.name])]);
  return view(a) !== view(b);
}
