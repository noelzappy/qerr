// Which company a signed-in person works in, and where they land: pure rules, so they can be tested without a browser.
import { setPageCompany, type CompanyInfo, type CompanyRole } from '../api';

export const HOME_PATH = '/home';
export const PICK_COMPANY_PATH = '/pick-company';
export const WAITING_PATH = '/waiting';
export const CREATE_COMPANY_PATH = '/companies/new';

export const ROLE_LABEL: Record<CompanyRole, string> = { owner: 'Owner', admin: 'Admin', editor: 'Editor' };
export const STATUS_LABEL: Record<CompanyInfo['status'], string> = { waiting: 'Waiting for approval', active: 'Active', declined: 'Declined', disabled: 'Disabled' };

/** Owners and admins manage the company; editors work in it. */
export const isCompanyAdmin = (role: CompanyRole | null | undefined): boolean => role === 'owner' || role === 'admin';

/** Where a company opens: its pages when active, the waiting page when it is not (waiting, declined or disabled). */
export const companyPath = (c: Pick<CompanyInfo, 'status'>): string => (c.status === 'active' ? HOME_PATH : WAITING_PATH);

export type Landing =
  | { kind: 'stay' }                          // the active company is usable: show the app
  | { kind: 'select'; companyId: string }     // exactly one membership and none chosen: choose it
  | { kind: 'go'; to: string };               // somewhere else: the picker, the waiting page, or the create-a-company page

/** The decision after sign-in and after every reload of /api/me. */
export function landingFor(me: { companies: CompanyInfo[]; active: CompanyInfo | null }): Landing {
  if (me.active) return me.active.status === 'active' ? { kind: 'stay' } : { kind: 'go', to: WAITING_PATH };
  if (me.companies.length === 0) return { kind: 'go', to: CREATE_COMPANY_PATH };
  if (me.companies.length === 1) return { kind: 'select', companyId: me.companies[0]!.id };
  return { kind: 'go', to: PICK_COMPANY_PATH };
}

/** The person's other companies that are active, for the waiting page: after staff approve one company, the session may still
 * work in another that is waiting (the one made last), so the page offers to open the active ones. */
export function activeElsewhere(me: { companies: CompanyInfo[]; active: CompanyInfo | null }): CompanyInfo[] {
  return me.companies.filter((c) => c.status === 'active' && c.id !== me.active?.id);
}

export interface SwitchDeps {
  post: (url: string, body: unknown) => Promise<unknown>;
  /** Forget everything cached for the company just left. */
  clearCaches: () => void;
  /** Open the new company's first page. Runs before the reload so the old company's page never asks the new company for its own ids. */
  navigate: (to: string) => void;
  refresh: () => Promise<void>;
}

/** Choose a company for this session. Navigates to the path to open: Home, or the waiting page for a company that is not active. */
export async function switchCompany(company: Pick<CompanyInfo, 'id' | 'status'>, deps: SwitchDeps): Promise<string> {
  await deps.post('/api/session/company', { companyId: company.id });
  // The session works in the new company now: this tab's requests name it from here on (see api.ts, COMPANY_HEADER).
  setPageCompany(company.id);
  deps.clearCaches();
  const to = companyPath(company);
  deps.navigate(to);
  await deps.refresh();
  return to;
}
