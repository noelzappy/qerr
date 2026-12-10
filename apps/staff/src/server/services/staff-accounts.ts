// Staff accounts: their role (staff admin or member) and whether they are enabled. The one place either changes: the Staff page
// (routes/staff.ts, a staff admin) and the server scripts (scripts/set-staff-role.ts, scripts/disable-staff.ts) both call these.
//
// Every change takes the same lock on the staff table first (lockStaff, as create-staff does), so two changes at once are made one
// after the other and cannot both take away the last enabled admin. Under that lock:
//  - the last enabled staff admin can be neither made a member nor disabled (LAST_ADMIN), so the deployment always keeps someone who
//    can change its storage and its staff;
//  - a staff admin acting from the page is checked again (still an enabled admin: a change made a moment before may have taken that
//    away), and cannot disable their own account;
//  - disabling ends every session of the account, in the same transaction;
//  - each change writes a staff audit row: by a staff admin, with that admin as its staffId and the account changed in its detail; by a
//    script (run on the server by whoever has a shell there), with the account changed as its staffId and `by: 'script'`.
// A request that changes nothing (the role it already has; disabling a disabled account) writes no audit row.
import type { Prisma, PrismaClient } from '@prisma/client';
import { STAFF_ROLES, type StaffRole } from '../deps.js';

export const LAST_ADMIN = 'This is the last enabled staff admin: make another staff account an admin first (on the Staff page, or with set-staff-role --role admin)';
export const NOT_YOURSELF = 'You cannot disable your own staff account. Ask another staff admin to do it.';
export const STAFF_ADMIN_ONLY = 'Only a staff admin can change staff roles or disable staff accounts. Ask a staff admin to do it.';
export const NO_SUCH_STAFF = 'There is no staff account with that email';
export const BAD_ROLE = 'The role must be admin or member';

// A refusal with the HTTP status the Staff page answers it with. The scripts print its message.
export class StaffAccountError extends Error {
  status: 400 | 403 | 404 | 409;
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.name = 'StaffAccountError';
    this.status = status;
  }
}

// Who makes the change: a staff admin from the Staff page, or a script on the server.
export type StaffActor = { kind: 'staff'; staffId: string } | { kind: 'script' };
// The account changed: by id (the page) or by email (the scripts).
export type StaffTarget = { id: string } | { email: string };

// What the Staff page lists of an account: nothing of its password or sessions.
export interface StaffAccount {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  disabled: boolean;
  createdAt: Date;
}

const accountSelect = { id: true, name: true, email: true, role: true, disabled: true, createdAt: true } satisfies Prisma.StaffUserSelect;
type AccountRow = Prisma.StaffUserGetPayload<{ select: typeof accountSelect }>;
// Anything but 'admin' is a member: a role this code does not know never grants more.
const roleOf = (role: string): StaffRole => (role === 'admin' ? 'admin' : 'member');
const accountOf = (r: AccountRow): StaffAccount => ({ ...r, role: roleOf(r.role) });
const LIST_LIMIT = 500;

// Holds off every other change to staff accounts until this transaction ends, so two changes at once cannot both take away the
// last admin.
export async function lockStaff(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`LOCK TABLE "staff_users" IN SHARE ROW EXCLUSIVE MODE`;
}

// Every staff account: enabled ones first, then by name.
export async function listStaff(prisma: PrismaClient): Promise<StaffAccount[]> {
  const rows = await prisma.staffUser.findMany({ orderBy: [{ disabled: 'asc' }, { name: 'asc' }, { email: 'asc' }], take: LIST_LIMIT, select: accountSelect });
  return rows.map(accountOf);
}

const enabledAdmins = (tx: Prisma.TransactionClient) => tx.staffUser.count({ where: { role: 'admin', disabled: false } });

// Under the lock: the account, and (from the page) that the actor is still an enabled admin.
async function lockedTarget(tx: Prisma.TransactionClient, target: StaffTarget, by: StaffActor): Promise<AccountRow> {
  await lockStaff(tx);
  if (by.kind === 'staff') {
    const actor = await tx.staffUser.findUnique({ where: { id: by.staffId }, select: { role: true, disabled: true } });
    if (!actor || actor.disabled || roleOf(actor.role) !== 'admin') throw new StaffAccountError(403, STAFF_ADMIN_ONLY);
  }
  const where = 'id' in target ? { id: target.id } : { email: target.email.trim().toLowerCase() };
  const user = await tx.staffUser.findUnique({ where, select: accountSelect });
  if (!user) throw new StaffAccountError(404, 'id' in target ? 'Not found' : NO_SUCH_STAFF);
  return user;
}

// The audit row of one change to `user`, by `by`.
function audit(tx: Prisma.TransactionClient, by: StaffActor, user: AccountRow, action: string, detail: Record<string, string | boolean>) {
  return tx.staffAuditLog.create({
    data: by.kind === 'script'
      ? { staffId: user.id, action, companyId: null, detail: { ...detail, by: 'script' } }
      : { staffId: by.staffId, action, companyId: null, detail: { ...detail, account: user.id, by: 'staff' } },
  });
}

// Sets the account's role. Refuses to make the last enabled admin a member. -> the account after, and its role before.
export async function setStaffRole(prisma: PrismaClient, target: StaffTarget, role: string, by: StaffActor): Promise<{ account: StaffAccount; from: StaffRole; to: StaffRole }> {
  if (!(STAFF_ROLES as readonly string[]).includes(role)) throw new StaffAccountError(400, BAD_ROLE);
  const to = role as StaffRole;
  return prisma.$transaction(async (tx) => {
    const user = await lockedTarget(tx, target, by);
    const from = roleOf(user.role);
    if (from === to) return { account: accountOf(user), from, to };
    if (from === 'admin' && !user.disabled && (await enabledAdmins(tx)) <= 1) throw new StaffAccountError(409, LAST_ADMIN);
    const after = await tx.staffUser.update({ where: { id: user.id }, data: { role: to }, select: accountSelect });
    await audit(tx, by, user, 'staff.role', { from, to });
    return { account: accountOf(after), from, to };
  });
}

// Disables (or enables) the account; disabling ends all its sessions. Refuses the last enabled admin, and an admin disabling
// themselves from the page. -> the account after, and how many sessions were ended.
export async function setStaffDisabled(prisma: PrismaClient, target: StaffTarget, disabled: boolean, by: StaffActor): Promise<{ account: StaffAccount; sessionsEnded: number }> {
  return prisma.$transaction(async (tx) => {
    const user = await lockedTarget(tx, target, by);
    if (disabled && by.kind === 'staff' && by.staffId === user.id) throw new StaffAccountError(409, NOT_YOURSELF);
    if (disabled && !user.disabled && roleOf(user.role) === 'admin' && (await enabledAdmins(tx)) <= 1) throw new StaffAccountError(409, LAST_ADMIN);
    const after = user.disabled === disabled ? user : await tx.staffUser.update({ where: { id: user.id }, data: { disabled }, select: accountSelect });
    // Ended even when the account was already disabled: a session left over from before is never kept.
    const ended = disabled ? await tx.staffSession.deleteMany({ where: { userId: user.id } }) : { count: 0 };
    if (user.disabled !== disabled) await audit(tx, by, user, disabled ? 'staff.disable' : 'staff.enable', { from: user.disabled ? 'disabled' : 'enabled', to: disabled ? 'disabled' : 'enabled' });
    return { account: accountOf(after), sessionsEnded: ended.count };
  });
}
