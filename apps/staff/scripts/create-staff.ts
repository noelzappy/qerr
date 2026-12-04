// Makes a Qerr staff account. Staff accounts are made only here, on the server: the staff app has no sign-up.
//
//   npm run create-staff --workspace @qerr/staff -- --email ops@example.com --name "Ops person"
//
// The password is read from standard input, never from the command line or the environment: typed twice at a terminal (nothing is
// echoed), or the first line of a pipe. At least 12 characters. Needs DATABASE_URL. Prints the email and nothing secret.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { hashPassword } from 'better-auth/crypto';
import type { PrismaClient } from '@prisma/client';
import { MAX_STAFF_PASSWORD_LENGTH, MIN_STAFF_PASSWORD_LENGTH } from '../src/server/auth.js';

export { MIN_STAFF_PASSWORD_LENGTH };

export interface NewStaff {
  email: string;
  name: string;
  password: string;
}

// The function the command runs. Writes a StaffUser and its credential StaffAccount (the password hashed as Better Auth hashes it
// at sign-in), in one transaction. Never touches the company app's users.
export function createStaffCreator(prisma: PrismaClient) {
  return {
    async create(input: NewStaff): Promise<{ id: string; email: string }> {
      const email = input.email.trim().toLowerCase();
      const name = input.name.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Give a valid email address with --email');
      if (!name || name.length > 200) throw new Error('Give a name of 1 to 200 characters with --name');
      if (input.password.length < MIN_STAFF_PASSWORD_LENGTH) throw new Error(`The password must be at least ${MIN_STAFF_PASSWORD_LENGTH} characters`);
      if (input.password.length > MAX_STAFF_PASSWORD_LENGTH) throw new Error(`The password must be at most ${MAX_STAFF_PASSWORD_LENGTH} characters`);
      if (await prisma.staffUser.findUnique({ where: { email }, select: { id: true } })) throw new Error('This email already has a staff account');
      const id = randomUUID();
      const hash = await hashPassword(input.password);
      await prisma.$transaction([
        prisma.staffUser.create({ data: { id, email, name, emailVerified: true } }),
        prisma.staffAccount.create({ data: { id: randomUUID(), userId: id, accountId: id, providerId: 'credential', password: hash } }),
      ]);
      return { id, email };
    },
  };
}

export function argValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  if (i >= 0) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  return eq?.slice(flag.length + 1);
}

// One line from a terminal with nothing echoed. Ctrl-C stops the command.
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stderr.write('\n');
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') return done(new Error('Stopped'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

// The first line of a pipe.
async function readLine(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) {
    data += String(chunk);
    if (data.includes('\n')) break;
  }
  return data.split(/\r?\n/)[0] ?? '';
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readLine();
  const first = await readHidden('Password (at least 12 characters, not shown): ');
  const again = await readHidden('The same password again: ');
  if (first !== again) throw new Error('The two passwords differ');
  return first;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.some((a) => a === '--password' || a.startsWith('--password='))) throw new Error('The password is read from standard input, never from the command line');
  const email = argValue(argv, '--email');
  const name = argValue(argv, '--name');
  if (!email || !name) throw new Error('Usage: create-staff --email <email> --name <name> (the password is read from standard input)');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const password = await readPassword();
  const { createPrisma } = await import('../src/server/db.js');
  const prisma = createPrisma(databaseUrl);
  try {
    const made = await createStaffCreator(prisma).create({ email, name, password });
    process.stdout.write(`Staff account created for ${made.email}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly = !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    // The message only: it never holds the password.
    process.stderr.write(`create-staff: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
