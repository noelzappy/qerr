// The waitlist and a company's standing: staff list companies and approve, decline, disable or re-enable one.
//
// Staff see only what the owner entered at sign-up (the company's name and website, the owner's name and email), never the company's
// settings, keys, brand, posts or other members. Each status change is one guarded update (only from the one status it starts from,
// so two staff clicking at once cannot both win), written in one transaction with a StaffAuditLog row (who did it) and a row in the
// company's own audit log (as "Qerr staff", without naming the staff member). Approve and decline then email every owner; a failed
// email is logged and reported, and does not undo the change. Disabling ends nothing in Buffer: posts already there stay, and the
// company app refuses the company's requests and jobs from then on (requireActiveCompany; the jobs' company check).
import { Hono } from 'hono';
import type { Prisma } from '@prisma/client';
import type { StaffDeps, StaffEnv } from '../deps.js';
import { describeMailError, logger } from '../log.js';
import { waitlistApprovedEmail, waitlistDeclinedEmail } from '../mail.js';
import { HttpError } from '../middleware.js';

export const COMPANY_STATUSES = ['waiting', 'active', 'declined', 'disabled'] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

// The one status each action starts from, and where it leads. Any other starting status is a 409.
export const TRANSITIONS = {
  approve: { from: 'waiting', to: 'active' },
  decline: { from: 'waiting', to: 'declined' },
  disable: { from: 'active', to: 'disabled' },
  enable: { from: 'disabled', to: 'active' },
} as const satisfies Record<string, { from: CompanyStatus; to: CompanyStatus }>;
export type CompanyAction = keyof typeof TRANSITIONS;

// The company's own audit log names staff this way, never by account.
export const STAFF_ACTOR = 'Qerr staff';

// Exactly the fields of the list; nothing else of the company leaves the database.
export interface CompanyItem {
  id: string;
  name: string;
  website: string | null;
  status: string;
  createdAt: Date;
  owner: { name: string; email: string } | null;
}

const LIST_LIMIT = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const companySelect = {
  id: true,
  name: true,
  website: true,
  status: true,
  createdAt: true,
  // "The owner" is the first owner; approve and decline still email every owner.
  memberships: {
    where: { role: 'owner' },
    orderBy: { createdAt: 'asc' },
    take: 1,
    select: { user: { select: { name: true, email: true } } },
  },
} satisfies Prisma.CompanySelect;

type CompanyRow = Prisma.CompanyGetPayload<{ select: typeof companySelect }>;

const itemOf = (row: CompanyRow): CompanyItem => {
  const owner = row.memberships[0]?.user;
  return {
    id: row.id,
    name: row.name,
    website: row.website,
    status: row.status,
    createdAt: row.createdAt,
    owner: owner ? { name: owner.name, email: owner.email } : null,
  };
};

const isStatus = (v: string): v is CompanyStatus => (COMPANY_STATUSES as readonly string[]).includes(v);
const isAction = (v: string): v is CompanyAction => Object.hasOwn(TRANSITIONS, v);
const notFound = () => new HttpError(404, 'Not found');

export function companyRoutes(deps: StaffDeps): Hono<StaffEnv> {
  const app = new Hono<StaffEnv>();

  // ?status=<one status> lists those, oldest first (the queue). Without it, every company, waiting ones first, then newest first.
  app.get('/', async (c) => {
    const status = c.req.query('status');
    if (status !== undefined && !isStatus(status)) throw new HttpError(400, `status must be one of ${COMPANY_STATUSES.join(', ')}`);
    const rows = await deps.prisma.company.findMany({
      where: status ? { status } : {},
      orderBy: status ? { createdAt: 'asc' } : { createdAt: 'desc' },
      take: LIST_LIMIT,
      select: companySelect,
    });
    const items = rows.map(itemOf);
    if (!status) items.sort((a, b) => Number(b.status === 'waiting') - Number(a.status === 'waiting'));
    return c.json(items);
  });

  app.post('/:id/:action', async (c) => {
    const { id, action } = c.req.param();
    if (!UUID.test(id) || !isAction(action)) throw notFound();
    const { from, to } = TRANSITIONS[action];
    const staff = c.get('staff');

    const outcome = await deps.prisma.$transaction(async (tx) => {
      const changed = await tx.company.updateMany({ where: { id, status: from }, data: { status: to, statusChangedAt: deps.now() } });
      if (changed.count === 0) {
        const current = await tx.company.findUnique({ where: { id }, select: { status: true } });
        return { refused: current ? current.status : null };
      }
      const detail = { from, to };
      await tx.staffAuditLog.create({ data: { staffId: staff.id, action: `company.${action}`, companyId: id, detail } });
      await tx.auditLog.create({
        data: { companyId: id, actorId: null, actorEmail: STAFF_ACTOR, action: `company.${action}`, entity: 'company', entityId: id, detail },
      });
      return { refused: undefined };
    });
    if (outcome.refused === null) throw notFound();
    if (outcome.refused !== undefined) {
      return c.json({ error: `This company is ${outcome.refused}, so it cannot be ${pastTense[action]}.`, status: outcome.refused }, 409);
    }

    const company = itemOf(await deps.prisma.company.findUniqueOrThrow({ where: { id }, select: companySelect }));
    logger.info('company.status_changed', { requestId: c.get('requestId'), staffId: staff.id, companyId: id, action, from, to });
    const mail = action === 'approve' || action === 'decline' ? await emailOwners(deps, id, company.name, action) : { emailed: 0, notEmailed: 0 };
    return c.json({ company, ...mail });
  });

  return app;
}

const pastTense: Record<CompanyAction, string> = { approve: 'approved', decline: 'declined', disable: 'disabled', enable: 're-enabled' };

// Emails every owner of the company (not a disabled account). Returns how many were and were not emailed; mailOff when the
// deployment has no mail transport. Addresses are not logged.
async function emailOwners(
  deps: StaffDeps,
  companyId: string,
  companyName: string,
  action: 'approve' | 'decline',
): Promise<{ emailed: number; notEmailed: number; mailOff?: true }> {
  const owners = await deps.prisma.membership.findMany({
    where: { companyId, role: 'owner', user: { disabled: false } },
    orderBy: { createdAt: 'asc' },
    select: { user: { select: { id: true, name: true, email: true } } },
  });
  if (!deps.mailer.enabled) return { emailed: 0, notEmailed: owners.length, mailOff: true };
  const { appName, appUrl } = deps.config;
  let emailed = 0;
  for (const { user } of owners) {
    const message = action === 'approve'
      ? waitlistApprovedEmail({ appName, name: user.name, companyName, link: appUrl ? `${appUrl}/login` : '' })
      : waitlistDeclinedEmail({ appName, name: user.name, companyName });
    try {
      await deps.mailer.send({ to: user.email, toName: user.name, ...message });
      emailed += 1;
    } catch (err) {
      const secrets = [deps.config.authSecret, deps.config.zepto?.apiKey, deps.config.smtp?.pass, user.email].filter((x): x is string => Boolean(x));
      logger.warn('company.owner_email_failed', { companyId, userId: user.id, action, ...describeMailError(err, secrets) });
    }
  }
  return { emailed, notEmailed: owners.length - emailed };
}
