// Disable (or, with --enable, re-enable) a staff account:
//   npm run disable-staff --workspace @qerr/staff -- --email ops@example.com [--enable]
// Disabling also ends every session the account has, in the same transaction, so a session already open cannot go on using
// the staff app (or Better Auth's own endpoints, such as change-password). The staff app refuses a disabled account's session
// on every request as well (middleware.ts, staffSessionGuard), for an account disabled any other way. The last enabled staff admin
// cannot be disabled (make another account an admin first, with set-staff-role).
import { pathToFileURL } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { argValue } from './create-staff.js';
import { LAST_ADMIN, lockStaff } from './set-staff-role.js';

// Sets the account's disabled flag; disabling deletes all its sessions. Returns how many sessions were ended.
export async function setStaffDisabled(prisma: PrismaClient, email: string, disabled: boolean): Promise<{ email: string; sessionsEnded: number }> {
  const normalised = email.trim().toLowerCase();
  return prisma.$transaction(async (tx) => {
    await lockStaff(tx);
    const user = await tx.staffUser.findUnique({ where: { email: normalised }, select: { id: true, email: true, role: true, disabled: true } });
    if (!user) throw new Error('There is no staff account with that email');
    if (disabled && !user.disabled && user.role === 'admin' && (await tx.staffUser.count({ where: { role: 'admin', disabled: false } })) <= 1) throw new Error(LAST_ADMIN);
    await tx.staffUser.update({ where: { id: user.id }, data: { disabled } });
    const ended = disabled ? await tx.staffSession.deleteMany({ where: { userId: user.id } }) : { count: 0 };
    return { email: user.email, sessionsEnded: ended.count };
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const email = argValue(argv, '--email');
  if (!email) throw new Error('Usage: disable-staff --email <email> [--enable]');
  const disabled = !argv.includes('--enable');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const { createPrisma } = await import('../src/server/db.js');
  const prisma = createPrisma(databaseUrl);
  try {
    const done = await setStaffDisabled(prisma, email, disabled);
    process.stdout.write(disabled
      ? `Staff account ${done.email} disabled; ${done.sessionsEnded} session(s) ended\n`
      : `Staff account ${done.email} enabled\n`);
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    process.stderr.write(`disable-staff: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
