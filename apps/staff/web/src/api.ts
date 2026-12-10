// The staff API. Same origin only; the session cookie (qerr-staff.*) is sent by the browser.
export interface Staff {
  id: string;
  email: string;
  name: string;
  // Only an admin may change the storage settings and staff accounts.
  role: 'admin' | 'member';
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

// The deployment's storage (the Storage page). The key id and secret are never sent back: only their last four.
export interface StorageSettings {
  configured: boolean;
  production: boolean;
  notSetUp: string | null;
  driver: 'local' | 's3' | null;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicPrefix: string;
  publicBaseUrl: string;
  keyIdLast4: string | null;
  secretLast4: string | null;
  updatedAt: string | null;
  updatedBy: { id: string; name: string | null } | null;
}

export interface StorageSave {
  driver: 'local' | 's3';
  endpoint?: string;
  region?: string;
  bucket?: string;
  forcePathStyle?: boolean;
  publicPrefix: string;
  publicBaseUrl?: string;
  // Left out: the saved one is kept.
  accessKeyId?: string;
  secretAccessKey?: string;
}

export interface StorageProblem { field: string; message: string }

export class StorageSaveError extends Error {
  constructor(message: string, public problems: StorageProblem[]) {
    super(message);
  }
}

export async function getStorage(): Promise<StorageSettings> {
  return json<StorageSettings>(await call('GET', '/api/storage'), 'The storage settings could not be loaded');
}

export async function saveStorage(input: StorageSave): Promise<StorageSettings> {
  const res = await call('PUT', '/api/storage', input);
  if (res.status === 400) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; problems?: StorageProblem[] };
    throw new StorageSaveError(data.error ?? 'The storage settings are not valid', data.problems ?? []);
  }
  return json<StorageSettings>(res, 'The storage settings were not saved');
}

export async function testStorage(): Promise<{ ok: boolean; error?: string }> {
  return json<{ ok: boolean; error?: string }>(await call('POST', '/api/storage/test', {}), 'The connection test did not run');
}

// ---- template packs ----

export type PackStatus = 'listed' | 'hidden';
export interface PackCheck { name: string; passed: boolean; message?: string }
// One composition of an uploaded pack after the gate: its sample picture (a data: URI) and each check.
export interface PackPreview { lookId: string; kind: string; index: number; name: string; passed: boolean; checks: PackCheck[]; image?: string }
export interface PackCheckResult { problems: string[]; previews: PackPreview[] }
export interface PackVersionItem {
  version: number;
  hash: string;
  publishedAt: string;
  publishedByStaffId: string | null;
  files: number;
  previews: Array<{ lookId: string; kind: string; index: number; url: string }>;
}
export interface PackItem { slug: string; name: string; description: string; status: PackStatus; createdAt: string; versions: PackVersionItem[] }

export async function listPacks(): Promise<PackItem[]> {
  return json<PackItem[]>(await call('GET', '/api/packs'), 'The packs could not be loaded');
}

async function sendPack(path: string, file: File, fields: Record<string, string> = {}): Promise<Response> {
  const form = new FormData();
  form.set('file', file);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return fetch(path, { method: 'POST', credentials: 'same-origin', body: form });
}

// A check or a publish of a pack, run in the background on the server one at a time. Progress is looks checked out of the total and the
// current look's name; previews are the gate's sample pictures (a check, or a publish the gate refused) while the server keeps them.
export type PackRunStatus = 'queued' | 'running' | 'done' | 'failed';
export interface PackRun {
  id: string;
  kind: 'check' | 'publish';
  status: PackRunStatus;
  slug: string;
  progress: { looksDone: number; looksTotal: number; currentLook: string | null };
  problems: string[];
  previews: PackPreview[];
  result: { version: number; pack: { slug: string; status: PackStatus } } | null;
  error: string | null;
}

// Starts a check (upload) or a publish of the file. -> the run's id, or the refusal (the document's problems, already published, too
// many waiting) with its problems.
export async function startPackRun(kind: 'check' | 'publish', file: File): Promise<{ ok: true; runId: string } | { ok: false; error: string; problems: string[] }> {
  const res = await sendPack(kind === 'check' ? '/api/packs/upload' : '/api/packs/publish', file, kind === 'publish' ? { confirm: 'true' } : {});
  if (res.status === 202) return { ok: true, runId: ((await res.json()) as { runId: string }).runId };
  try {
    const data = (await res.json()) as { error?: unknown; problems?: unknown };
    return { ok: false, error: typeof data.error === 'string' ? data.error : 'The pack was not accepted', problems: Array.isArray(data.problems) ? data.problems.map(String) : [] };
  } catch {
    return { ok: false, error: 'The pack was not accepted', problems: [] };
  }
}

export async function getPackRun(id: string): Promise<PackRun> {
  return json<PackRun>(await call('GET', `/api/packs/runs/${encodeURIComponent(id)}`), 'The check could not be read');
}

export async function setPackStatus(slug: string, status: PackStatus): Promise<PackStatus> {
  const res = await call('POST', `/api/packs/${encodeURIComponent(slug)}/status`, { status });
  return (await json<{ status: PackStatus }>(res, 'The pack was not changed')).status;
}

// A staff account as the Staff page lists it.
export interface StaffAccount {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
  disabled: boolean;
  createdAt: string;
}

export async function listStaffAccounts(): Promise<StaffAccount[]> {
  return json<StaffAccount[]>(await call('GET', '/api/staff'), 'The staff accounts could not be loaded');
}

// Staff admins only: the server answers a member 403.
export async function setStaffAccountRole(id: string, role: StaffAccount['role']): Promise<StaffAccount> {
  return json<StaffAccount>(await call('POST', `/api/staff/${encodeURIComponent(id)}/role`, { role }), 'The role was not changed');
}

export async function setStaffAccountEnabled(id: string, enabled: boolean): Promise<StaffAccount> {
  return json<StaffAccount>(await call('POST', `/api/staff/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`, {}), 'The change was not made');
}
