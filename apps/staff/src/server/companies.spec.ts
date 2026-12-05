// Staff approve, decline, disable and re-enable companies, and turn the waitlist on and off. Every action is audited twice (the
// staff log and the company's own log, as "Qerr staff"), approve and decline email every owner, and the company app follows the new
// status on its very next request and job.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handlers } from '../../../web/src/server/jobs/index.js';
import { dbFor, scopeOf } from '../../../web/src/server/scope.js';
import { createTestApp, testDatabaseUrl, type TestApp, type TestCompany } from '../../../web/src/server/testing.js';
import { describeMailError } from './log.js';
import { createStaffTestApp } from './testing.js';

type CompanyStatus = 'waiting' | 'active' | 'declined' | 'disabled';
type Action = 'approve' | 'decline' | 'disable' | 'enable';

let web: TestApp;
let s: Awaited<ReturnType<typeof createStaffTestApp>>;
let staffCookies: string;
let staffId: string;

beforeAll(async () => {
  web = await createTestApp();
  s = await createStaffTestApp({ databaseUrl: testDatabaseUrl() });
});
beforeEach(async () => {
  await web.reset();
  s.reset();
  const staff = await s.createStaff({ name: 'Ops' });
  staffId = staff.id;
  staffCookies = await s.signIn(staff);
});
afterAll(async () => {
  await s?.close();
  await web?.close();
});

const staffApi = () => s.api(staffCookies);
const statusOf = async (id: string) => (await s.prisma.company.findUniqueOrThrow({ where: { id } })).status;
const ownerEmail = () => `owner-${Math.random().toString(36).slice(2, 8)}@example.test`;

const ALLOWED: Record<Action, { from: CompanyStatus; to: CompanyStatus }> = {
  approve: { from: 'waiting', to: 'active' },
  decline: { from: 'waiting', to: 'declined' },
  disable: { from: 'active', to: 'disabled' },
  enable: { from: 'disabled', to: 'active' },
};
const STATUSES: CompanyStatus[] = ['waiting', 'active', 'declined', 'disabled'];

describe('GET /api/companies', () => {
  it('lists waiting companies with exactly id, name, website, status, createdAt and the owner’s name and email', async () => {
    const waiting = await web.makeCompany({ status: 'waiting', ownerEmail: ownerEmail(), name: 'Kettle & Co' });
    await s.prisma.company.update({ where: { id: waiting.id }, data: { website: 'https://kettle.example' } });
    // an editor and a second, later owner are not "the owner"
    await web.createUser('editor', { company: waiting });
    await web.makeCompany({ status: 'active', ownerEmail: ownerEmail() });
    await web.makeCompany({ status: 'declined', ownerEmail: ownerEmail() });

    const res = await staffApi().get('/api/companies?status=waiting');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    const [row] = res.body;
    expect(Object.keys(row).sort()).toEqual(['createdAt', 'id', 'name', 'owner', 'status', 'website']);
    expect(Object.keys(row.owner).sort()).toEqual(['email', 'name']);
    expect(row).toMatchObject({
      id: waiting.id,
      name: 'Kettle & Co',
      website: 'https://kettle.example',
      status: 'waiting',
      owner: { name: waiting.owner!.name, email: waiting.owner!.email },
    });
    expect(new Date(row.createdAt).toString()).not.toBe('Invalid Date');
  });

  it('lists every company without a status, waiting ones first, each with the same keys', async () => {
    await web.makeCompany({ status: 'active', ownerEmail: ownerEmail() });
    const waiting = await web.makeCompany({ status: 'waiting', ownerEmail: ownerEmail() });
    await web.makeCompany({ status: 'disabled' });

    const res = await staffApi().get('/api/companies');
    expect(res.status).toBe(200);
    // the file's own test company too
    expect(res.body).toHaveLength(4);
    expect(res.body[0].id).toBe(waiting.id);
    for (const row of res.body) expect(Object.keys(row).sort()).toEqual(['createdAt', 'id', 'name', 'owner', 'status', 'website']);
    // a company with no owner says so
    expect(res.body.some((r: { owner: unknown }) => r.owner === null)).toBe(true);
  });

  it('refuses an unknown status', async () => {
    const res = await staffApi().get('/api/companies?status=everything');
    expect(res.status).toBe(400);
  });
});

describe('the transitions', () => {
  it.each(Object.entries(ALLOWED) as Array<[Action, { from: CompanyStatus; to: CompanyStatus }]>)(
    '%s moves a company from its one allowed status and writes both audit rows',
    async (action, { from, to }) => {
      const company = await web.makeCompany({ status: from, ownerEmail: ownerEmail() });
      const res = await staffApi().post(`/api/companies/${company.id}/${action}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.company).toMatchObject({ id: company.id, status: to });
      expect(Object.keys(res.body.company).sort()).toEqual(['createdAt', 'id', 'name', 'owner', 'status', 'website']);
      expect(await statusOf(company.id)).toBe(to);

      const staffLog = await s.prisma.staffAuditLog.findMany();
      expect(staffLog).toHaveLength(1);
      expect(staffLog[0]).toMatchObject({ staffId, action: `company.${action}`, companyId: company.id, detail: { from, to } });

      const companyLog = await dbFor(web.deps, scopeOf(company.id)).auditLog.findMany();
      expect(companyLog).toHaveLength(1);
      expect(companyLog[0]).toMatchObject({
        companyId: company.id, actorId: null, actorEmail: 'Qerr staff', action: `company.${action}`,
        entity: 'company', entityId: company.id, detail: { from, to },
      });
      // the staff member is not named to the company
      expect(JSON.stringify(companyLog[0])).not.toContain(staffId);
    },
  );

  const refused = (Object.entries(ALLOWED) as Array<[Action, { from: CompanyStatus }]>)
    .flatMap(([action, { from }]) => STATUSES.filter((st) => st !== from).map((st) => [action, st] as [Action, CompanyStatus]));

  it.each(refused)('refuses %s for a %s company with 409, and changes and audits nothing', async (action, status) => {
    const company = await web.makeCompany({ status, ownerEmail: ownerEmail() });
    const res = await staffApi().post(`/api/companies/${company.id}/${action}`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ status });
    expect(await statusOf(company.id)).toBe(status);
    expect(await s.prisma.staffAuditLog.count()).toBe(0);
    expect(await s.prisma.auditLog.count()).toBe(0);
    expect(s.mailer.sent).toHaveLength(0);
  });

  it('answers 404 for an unknown id, a malformed id and an unknown action', async () => {
    const company = await web.makeCompany({ status: 'waiting' });
    expect((await staffApi().post('/api/companies/00000000-0000-4000-8000-000000000999/approve')).status).toBe(404);
    expect((await staffApi().post('/api/companies/not-an-id/approve')).status).toBe(404);
    expect((await staffApi().post(`/api/companies/${company.id}/delete`)).status).toBe(404);
    expect(await statusOf(company.id)).toBe('waiting');
  });

  it('lets only one of two approvals at once through', async () => {
    const company = await web.makeCompany({ status: 'waiting', ownerEmail: ownerEmail() });
    const [a, b] = await Promise.all([
      staffApi().post(`/api/companies/${company.id}/approve`),
      staffApi().post(`/api/companies/${company.id}/approve`),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await s.prisma.staffAuditLog.count()).toBe(1);
    expect(s.mailer.sent).toHaveLength(1);
  });
});

describe('approve and decline email every owner', () => {
  async function twoOwners(status: CompanyStatus): Promise<{ company: TestCompany; second: Awaited<ReturnType<TestApp['createUser']>>; editor: Awaited<ReturnType<TestApp['createUser']>> }> {
    const company = await web.makeCompany({ status, ownerEmail: ownerEmail(), name: 'Pennyhive <Ltd>' });
    const second = await web.createUser('owner', { company });
    const editor = await web.createUser('editor', { company });
    return { company, second, editor };
  }

  it('approve emails each owner with a link to the company app, and the owner’s next request works', async () => {
    const { company, second, editor } = await twoOwners('waiting');
    const cookies = await web.asMember(company.owner!, company);
    const before = await web.api(cookies).get('/api/batches');
    expect(before.status).toBe(403);
    expect(before.body).toMatchObject({ waitlist: true });

    const res = await staffApi().post(`/api/companies/${company.id}/approve`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ emailed: 2, notEmailed: 0 });

    expect(s.mailer.sent.map((m) => m.to).sort()).toEqual([company.owner!.email, second.email].sort());
    expect(s.mailer.sent.map((m) => m.to)).not.toContain(editor.email);
    const mail = s.mailer.sent[0]!;
    expect(mail.subject).toBe('Pennyhive <Ltd> is ready on Qerr');
    expect(mail.text).toContain('http://localhost:3000/login');
    expect(mail.html).toContain('Pennyhive &lt;Ltd&gt;');
    expect(mail.html).not.toContain('Pennyhive <Ltd>');

    const after = await web.api(cookies).get('/api/batches');
    expect(after.status).toBe(200);
  });

  it('decline emails each owner, and the company still gets nothing', async () => {
    const { company, second } = await twoOwners('waiting');
    const res = await staffApi().post(`/api/companies/${company.id}/decline`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ emailed: 2, notEmailed: 0 });
    expect(s.mailer.sent.map((m) => m.to).sort()).toEqual([company.owner!.email, second.email].sort());
    expect(s.mailer.sent[0]!.subject).toBe('About Pennyhive <Ltd> on Qerr');

    const cookies = await web.asMember(company.owner!, company);
    const next = await web.api(cookies).get('/api/batches');
    expect(next.status).toBe(403);
    expect(next.body).toMatchObject({ status: 'declined' });
  });

  it('disable and enable email nobody', async () => {
    const company = await web.makeCompany({ status: 'active', ownerEmail: ownerEmail() });
    expect((await staffApi().post(`/api/companies/${company.id}/disable`)).status).toBe(200);
    expect((await staffApi().post(`/api/companies/${company.id}/enable`)).status).toBe(200);
    expect(s.mailer.sent).toHaveLength(0);
  });

  it('a failed email does not undo the approval, and the answer says who was not emailed', async () => {
    const company = await web.makeCompany({ status: 'waiting', ownerEmail: ownerEmail() });
    s.mailer.fail = true;
    const res = await staffApi().post(`/api/companies/${company.id}/approve`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ emailed: 0, notEmailed: 1 });
    expect(await statusOf(company.id)).toBe('active');
  });

  it('logs a failed email without the owner\'s address, even when the mail server repeats it', async () => {
    const email = ownerEmail();
    const company = await web.makeCompany({ status: 'waiting', ownerEmail: email });
    const lines: string[] = [];
    const send = vi.spyOn(s.mailer, 'send').mockImplementation(async (m) => { throw new Error(`550 <${m.to.toUpperCase()}>: Recipient address rejected`); });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write);
    try {
      expect((await staffApi().post(`/api/companies/${company.id}/approve`)).status).toBe(200);
    } finally {
      send.mockRestore();
      err.mockRestore();
    }
    const out = lines.join('').toLowerCase();
    expect(out).toContain('company.owner_email_failed');
    expect(out).toContain('recipient address rejected');
    expect(out).not.toContain(email.toLowerCase());
    expect(out).not.toContain(email.split('@')[0]!.toLowerCase());
  });

  it('describeMailError masks a 200k-character message with no address quickly', () => {
    const started = performance.now();
    const d = describeMailError(new Error('a'.repeat(200_000)), ['some-secret-value']);
    expect(performance.now() - started).toBeLessThan(200);
    expect(d.message).toBe('a'.repeat(300));
  });

  it('describeMailError replaces an address before the message is cut, and the secrets it is given in any case', () => {
    const long = describeMailError(new Error(`${'x'.repeat(290)} <Some.Person@Example.Test> rejected`));
    expect(long.message.length).toBeLessThanOrEqual(300);
    expect(long.message.toLowerCase()).not.toContain('some.per');
    expect(describeMailError(new Error('echo: KEY-ABC123-XYZ'), ['key-abc123-xyz']).message).toBe('echo: [hidden]');
  });

  it('with no mail transport the approval still happens and nobody is emailed', async () => {
    const off = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), mailEnabled: false });
    try {
      const staff = await off.createStaff();
      const cookies = await off.signIn(staff);
      const company = await web.makeCompany({ status: 'waiting', ownerEmail: ownerEmail() });
      const res = await off.api(cookies).post(`/api/companies/${company.id}/approve`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ emailed: 0, notEmailed: 1, mailOff: true });
      expect(await statusOf(company.id)).toBe('active');
    } finally {
      await off.close();
    }
  });
});

describe('disable and enable', () => {
  it('a disabled company’s next request is refused and its next job refuses; enabling lets it back in', async () => {
    const company = await web.makeCompany({ status: 'active', ownerEmail: ownerEmail() });
    const cookies = await web.asMember(company.owner!, company);
    expect((await web.api(cookies).get('/api/batches')).status).toBe(200);

    expect((await staffApi().post(`/api/companies/${company.id}/disable`)).status).toBe(200);

    const refused = await web.api(cookies).get('/api/batches');
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ status: 'disabled' });

    await handlers.researchRun(web.deps, { companyId: company.id, topics: ['x'] });
    const runs = await dbFor(web.deps, scopeOf(company.id)).activityRun.findMany();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'failed' });
    expect(runs[0]!.error).toMatch(/not active/i);

    expect((await staffApi().post(`/api/companies/${company.id}/enable`)).status).toBe(200);
    expect((await web.api(cookies).get('/api/batches')).status).toBe(200);
  });
});

describe('the waitlist setting', () => {
  it('is on until staff turn it off, then new companies start active; each change is audited', async () => {
    expect((await staffApi().get('/api/platform/waitlist')).body).toEqual({ waitlist: true });

    const off = await staffApi().put('/api/platform/waitlist', { waitlist: false });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ waitlist: false });
    expect((await staffApi().get('/api/platform/waitlist')).body).toEqual({ waitlist: false });
    expect((await s.prisma.platformSetting.findUniqueOrThrow({ where: { key: 'waitlist' } })).value).toBe(false);

    const user = await web.createUser('owner', { company: null });
    const cookies = await web.signIn(user, '203.0.113.1', { company: null });
    const made = await web.api(cookies).post('/api/companies', { name: 'Open Co' });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    const row = await s.prisma.company.findFirstOrThrow({ where: { name: 'Open Co' } });
    expect(row.status).toBe('active');

    const on = await staffApi().put('/api/platform/waitlist', { waitlist: true });
    expect(on.body).toEqual({ waitlist: true });

    const log = await s.prisma.staffAuditLog.findMany({ orderBy: { at: 'asc' } });
    expect(log.map((r) => [r.action, r.staffId, r.companyId, r.detail])).toEqual([
      ['platform.waitlist', staffId, null, { from: true, to: false }],
      ['platform.waitlist', staffId, null, { from: false, to: true }],
    ]);
  });

  it('refuses a body that is not { waitlist: boolean }', async () => {
    for (const body of [{}, { waitlist: 'off' }, { waitlist: 0 }, { waitlist: false, extra: 1 }]) {
      expect((await staffApi().put('/api/platform/waitlist', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await s.prisma.platformSetting.count()).toBe(0);
  });
});

describe('only staff', () => {
  it('answers 401 to every route without a staff session, and to a company cookie', async () => {
    const company = await web.makeCompany({ status: 'waiting', ownerEmail: ownerEmail() });
    const companyCookies = await web.asMember(company.owner!, company);
    for (const cookies of [undefined, companyCookies]) {
      const api = s.api(cookies);
      expect((await api.get('/api/companies')).status).toBe(401);
      expect((await api.get('/api/companies?status=waiting')).status).toBe(401);
      for (const action of Object.keys(ALLOWED)) expect((await api.post(`/api/companies/${company.id}/${action}`)).status).toBe(401);
      expect((await api.get('/api/platform/waitlist')).status).toBe(401);
      expect((await api.put('/api/platform/waitlist', { waitlist: false })).status).toBe(401);
    }
    expect(await statusOf(company.id)).toBe('waiting');
    expect(await s.prisma.platformSetting.count()).toBe(0);
    expect(await s.prisma.staffAuditLog.count()).toBe(0);
  });

  it('refuses a state change from the company app’s origin even with a staff session', async () => {
    const company = await web.makeCompany({ status: 'waiting' });
    const res = await s.api(staffCookies, { origin: 'http://localhost:3000' }).post(`/api/companies/${company.id}/approve`);
    expect(res.status).toBe(403);
    expect(await statusOf(company.id)).toBe('waiting');
  });
});

describe('mail settings', () => {
  it('refuses to start with mail set up but no APP_URL (the approval email links to the company app), naming no value', async () => {
    const { staffTestConfig } = await import('./testing.js');
    const key = `fake-${Math.random().toString(36).slice(2)}`;
    expect(() => staffTestConfig(testDatabaseUrl(), { ZEPTOMAIL_API_KEY: key, MAIL_FROM: 'noreply@example.test', APP_URL: undefined }))
      .toThrow(/APP_URL: required when mail is configured/);
    expect(() => staffTestConfig(testDatabaseUrl(), { SMTP_HOST: 'smtp.example.test', APP_URL: undefined })).toThrow(/APP_URL/);
    expect(() => staffTestConfig(testDatabaseUrl(), { ZEPTOMAIL_API_KEY: key })).toThrow(/MAIL_FROM/);
    try {
      staffTestConfig(testDatabaseUrl(), { ZEPTOMAIL_API_KEY: key, APP_URL: undefined });
    } catch (e) {
      expect((e as Error).message).not.toContain(key);
    }
    const ok = staffTestConfig(testDatabaseUrl(), { ZEPTOMAIL_API_KEY: key, MAIL_FROM: 'noreply@example.test' });
    expect(ok.zepto).toMatchObject({ from: 'noreply@example.test', fromName: 'Qerr' });
    expect(ok.appUrl).toBe('http://localhost:3000');
  });
});

describe('a member’s open session after their company is disabled or declined', () => {
  it.each([['disable', 'active'], ['decline', 'waiting']] as const)(
    'after %s, the session cannot act for that company but still works for the member’s other company',
    async (action, from) => {
      const a = await web.makeCompany({ status: from, ownerEmail: ownerEmail() });
      const b = await web.makeCompany({ status: 'active' });
      await web.addMember(b, a.owner!, 'editor');
      const cookies = await web.asMember(a.owner!, a);
      const sessionsBefore = await s.prisma.session.count({ where: { userId: a.owner!.id } });

      expect((await staffApi().post(`/api/companies/${a.id}/${action}`)).status).toBe(200);

      const refused = await web.api(cookies).get('/api/batches');
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ status: action === 'disable' ? 'disabled' : 'declined' });
      expect((await web.api(cookies).post('/api/batches', { name: 'x' })).status).toBe(403);
      // the session is not ended: the person switches to their other company and works there
      expect(await s.prisma.session.count({ where: { userId: a.owner!.id } })).toBe(sessionsBefore);
      expect((await web.api(cookies).post('/api/session/company', { companyId: b.id })).status).toBe(200);
      expect((await web.api(cookies).get('/api/batches')).status).toBe(200);
    },
  );
});
