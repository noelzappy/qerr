// Make a staff account a staff admin or a member:
//   npm run set-staff-role --workspace @qerr/staff -- --email ops@example.com --role admin|member
// Only a staff admin may change the storage settings (the Storage page). The staff app has no page for staff accounts: they are made,
// disabled and given a role only here, on the server, like create-staff and disable-staff. The last enabled admin cannot be made a
// member (make another account an admin first), so the deployment always keeps someone who can change its storage. Each change is
// written to the staff audit log. The new role counts from the account's next request.
import { pathToFileURL } from 'node:url';
import type { Prisma, PrismaClient } from '@prisma/client';
import { STAFF_ROLES, type StaffRole } from '../src/server/deps.js';
import { argValue } from './create-staff.js';
export const LAST_ADMIN = 'This is the last enabled staff admin: make another staff account an admin first (set-staff-role --role admin)';

// Holds off every other change to staff accounts until this transaction ends, so two changes at once cannot both take away the
// last admin.
export async function lockStaff(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`LOCK TABLE "staff_users" IN SHARE ROW EXCLUSIVE MODE`;
}

// Sets the account's role. Refuses to make the last enabled admin a member. -> the role before and after.
export async function setStaffRole(prisma: PrismaClient, email: string, role: string): Promise<{ email: string; from: StaffRole; to: StaffRole }> {
  if (!(STAFF_ROLES as readonly string[]).includes(role)) throw new Error('Give --role admin or --role member');
  const to = role as StaffRole;
  const normalised = email.trim().toLowerCase();
  return prisma.$transaction(async (tx) => {
    await lockStaff(tx);
    const user = await tx.staffUser.findUnique({ where: { email: normalised }, select: { id: true, email: true, role: true, disabled: true } });
    if (!user) throw new Error('There is no staff account with that email');
    const from = user.role === 'admin' ? 'admin' : 'member';
    if (from === to) return { email: user.email, from, to };
    if (from === 'admin' && !user.disabled && (await tx.staffUser.count({ where: { role: 'admin', disabled: false } })) <= 1) throw new Error(LAST_ADMIN);
    await tx.staffUser.update({ where: { id: user.id }, data: { role: to } });
    // Made on the server, by whoever runs the script: the audit row names the account changed, not a staff actor.
    await tx.staffAuditLog.create({ data: { staffId: user.id, action: 'staff.role', companyId: null, detail: { from, to, by: 'script' } } });
    return { email: user.email, from, to };
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const email = argValue(argv, '--email');
  const role = argValue(argv, '--role');
  if (!email || !role) throw new Error('Usage: set-staff-role --email <email> --role admin|member');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const { createPrisma } = await import('../src/server/db.js');
  const prisma = createPrisma(databaseUrl);
  try {
    const done = await setStaffRole(prisma, email, role);
    process.stdout.write(done.from === done.to ? `Staff account ${done.email} is already ${done.to === 'admin' ? 'an admin' : 'a member'}\n` : `Staff account ${done.email} is now ${done.to === 'admin' ? 'an admin' : 'a member'}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    process.stderr.write(`set-staff-role: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
