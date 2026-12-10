// Make a staff account a staff admin or a member:
//   npm run set-staff-role --workspace @qerr/staff -- --email ops@example.com --role admin|member
// Only a staff admin may change the storage settings (the Storage page) and staff accounts (the Staff page, which a staff admin uses for
// the same change). This script and the page share one function (src/server/services/staff-accounts.ts): the last enabled admin
// cannot be made a member (make another account an admin first), so the deployment always keeps someone who can change its storage.
// Each change is written to the staff audit log. The new role counts from the account's next request.
import { pathToFileURL } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { STAFF_ROLES, type StaffRole } from '../src/server/deps.js';
import { setStaffRole as setRole } from '../src/server/services/staff-accounts.js';
import { argValue } from './create-staff.js';

// Sets the account's role. Refuses to make the last enabled admin a member. -> the role before and after.
export async function setStaffRole(prisma: PrismaClient, email: string, role: string): Promise<{ email: string; from: StaffRole; to: StaffRole }> {
  if (!(STAFF_ROLES as readonly string[]).includes(role)) throw new Error('Give --role admin or --role member');
  const done = await setRole(prisma, { email }, role, { kind: 'script' });
  return { email: done.account.email, from: done.from, to: done.to };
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
