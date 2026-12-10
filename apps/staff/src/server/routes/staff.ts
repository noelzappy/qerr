// The Staff page: the staff accounts, their role and whether they are enabled.
//
//   GET  /api/staff              every staff account: name, email, role, enabled or disabled. Any staff account (a member sees the
//                                page read-only, as the Storage page).
//   POST /api/staff/:id/role     { role: 'admin' | 'member' }. Staff admins only; a member gets 403.
//   POST /api/staff/:id/disable  disable the account and end its sessions. Staff admins only; never your own account.
//   POST /api/staff/:id/enable   enable it again. Staff admins only.
//
// The changes are those of the set-staff-role and disable-staff scripts, through the same functions (services/staff-accounts.ts):
// under one lock on the staff table, the last enabled admin is never made a member or disabled (409), and each change is audited
// with the acting admin's id. Staff accounts are still made only on the server (create-staff); there is no invite here.
import { Hono } from 'hono';
import { z } from 'zod';
import type { StaffDeps, StaffEnv } from '../deps.js';
import { logger } from '../log.js';
import { HttpError, requireStaffAdmin } from '../middleware.js';
import { listStaff, setStaffDisabled, setStaffRole, STAFF_ADMIN_ONLY, StaffAccountError } from '../services/staff-accounts.js';

const roleBody = z.object({ role: z.enum(['admin', 'member']) }).strict();
// Staff ids are Better Auth's or create-staff's (a UUID): printable, short.
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function staffRoutes(deps: StaffDeps): Hono<StaffEnv> {
  const app = new Hono<StaffEnv>();
  const adminOnly = requireStaffAdmin(STAFF_ADMIN_ONLY);

  // The service's refusals as the page's answers.
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      if (err instanceof StaffAccountError) throw new HttpError(err.status, err.message);
      throw err;
    }
  };
  const idOf = (raw: string) => {
    if (!ID.test(raw)) throw new HttpError(404, 'Not found');
    return raw;
  };

  app.get('/', async (c) => c.json(await listStaff(deps.prisma)));

  app.post('/:id/role', adminOnly, async (c) => {
    const id = idOf(c.req.param('id'));
    const parsed = roleBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, 'The role must be admin or member');
    const staff = c.get('staff');
    const done = await guarded(() => setStaffRole(deps.prisma, { id }, parsed.data.role, { kind: 'staff', staffId: staff.id }));
    if (done.from !== done.to) logger.info('staff.role_changed', { requestId: c.get('requestId'), staffId: staff.id, accountId: id, from: done.from, to: done.to });
    return c.json(done.account);
  });

  for (const action of ['disable', 'enable'] as const) {
    app.post(`/:id/${action}`, adminOnly, async (c) => {
      const id = idOf(c.req.param('id'));
      const staff = c.get('staff');
      const done = await guarded(() => setStaffDisabled(deps.prisma, { id }, action === 'disable', { kind: 'staff', staffId: staff.id }));
      logger.info(`staff.${action}d`, { requestId: c.get('requestId'), staffId: staff.id, accountId: id, sessionsEnded: done.sessionsEnded });
      return c.json(done.account);
    });
  }

  return app;
}
