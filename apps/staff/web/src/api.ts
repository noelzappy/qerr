// The staff API. Same origin only; the session cookie (qerr-staff.*) is sent by the browser.
export interface Staff {
  id: string;
  email: string;
  name: string;
}

async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Response> {
  return fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof data.error === 'string') return data.error;
    if (typeof data.message === 'string') return data.message;
  } catch { /* not JSON */ }
  return fallback;
}

// The signed-in staff member, or null when signed out.
export async function me(): Promise<Staff | null> {
  const res = await call('GET', '/api/me');
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(await errorOf(res, 'The staff app did not answer'));
  return ((await res.json()) as { staff: Staff }).staff;
}

export async function signIn(email: string, password: string): Promise<void> {
  const res = await call('POST', '/api/auth/sign-in/email', { email, password });
  if (res.status === 401) throw new Error('The email or password is not right.');
  if (!res.ok) throw new Error(await errorOf(res, 'Signing in failed. Try again.'));
}

export async function signOut(): Promise<void> {
  await call('POST', '/api/auth/sign-out', {});
}

export type CompanyStatus = 'waiting' | 'active' | 'declined' | 'disabled';
export type CompanyAction = 'approve' | 'decline' | 'disable' | 'enable';

// What staff see of a company: what the owner entered at sign-up, and nothing else.
export interface CompanyItem {
  id: string;
  name: string;
  website: string | null;
  status: CompanyStatus;
  createdAt: string;
  owner: { name: string; email: string } | null;
}

export interface ActionResult {
  company: CompanyItem;
  emailed: number;
  notEmailed: number;
  mailOff?: boolean;
}

async function json<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) throw new Error(await errorOf(res, fallback));
  return (await res.json()) as T;
}

export async function listCompanies(status?: CompanyStatus): Promise<CompanyItem[]> {
  const res = await call('GET', status ? `/api/companies?status=${status}` : '/api/companies');
  return json<CompanyItem[]>(res, 'The companies could not be loaded');
}

export async function changeCompany(id: string, action: CompanyAction): Promise<ActionResult> {
  const res = await call('POST', `/api/companies/${encodeURIComponent(id)}/${action}`, {});
  return json<ActionResult>(res, 'The change was not made');
}

export async function getWaitlist(): Promise<boolean> {
  const res = await call('GET', '/api/platform/waitlist');
  return (await json<{ waitlist: boolean }>(res, 'The waitlist setting could not be loaded')).waitlist;
}

export async function setWaitlist(waitlist: boolean): Promise<boolean> {
  const res = await call('PUT', '/api/platform/waitlist', { waitlist });
  return (await json<{ waitlist: boolean }>(res, 'The waitlist setting was not changed')).waitlist;
}
