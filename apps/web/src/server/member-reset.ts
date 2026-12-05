// Password reset links an owner or admin makes for a member (POST /api/team/members/:userId/reset-link). Such a link is only for
// someone whose account is in that one company, and that has to stay true until the link is used:
//  - each company-made link has a marker row next to Better Auth's own token row: `company-reset:<sha256 of the token>` with
//    the value `<userId>|<companyId>` (the token itself is never stored by us);
//  - when an account gains or loses a membership (an invite accepted, a removal, leaving, a company created), every outstanding
//    reset link of that account is deleted (dropResetLinks);
//  - when a link is used, companyResetGuard checks again that the account is in that company and no other, and that the company is
//    still active (not disabled or declined by staff since), and refuses otherwise.
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, Deps } from './deps.js';
import { membershipsOf } from './scope.js';

const MARKER = 'company-reset:';
const RESET = 'reset-password:';
const markerFor = (token: string) => `${MARKER}${createHash('sha256').update(token).digest('hex')}`;

// Anything that can delete verification rows: the client, or a (scoped) transaction on it.
interface VerificationDeleter { verification: { deleteMany(args: { where: Prisma.VerificationWhereInput }): Promise<unknown> } }

export async function markCompanyReset(db: Pick<PrismaClient, 'verification'>, token: string, userId: string, companyId: string, expiresAt: Date): Promise<void> {
  await db.verification.create({ data: { id: randomUUID(), identifier: markerFor(token), value: `${userId}|${companyId}`, expiresAt } });
}

/** Deletes every outstanding password reset link of the account: Better Auth's tokens and the company markers. */
export async function dropResetLinks(db: VerificationDeleter, userId: string): Promise<void> {
  await db.verification.deleteMany({
    where: {
      OR: [
        { identifier: { startsWith: RESET }, value: userId },
        { identifier: { startsWith: MARKER }, value: { startsWith: `${userId}|` } },
      ],
    },
  });
}

const NO_LONGER_VALID = 'This reset link is no longer valid. Ask for a new one, or use "Forgot your password?" on the sign-in page.';

/** In front of POST /api/auth/reset-password: a company-made link works only while its person is in that company alone and the company is active. */
export const companyResetGuard = (deps: Pick<Deps, 'prisma'>): MiddlewareHandler<AppEnv> => async (c, next) => {
  if (c.req.method !== 'POST') return next();
  // The token exactly as Better Auth takes it: `ctx.body.token || ctx.query?.token` (better-auth/dist/api/routes/password.mjs).
  let bodyToken: unknown;
  try {
    bodyToken = ((await c.req.raw.clone().json()) as { token?: unknown } | null)?.token;
  } catch {
    bodyToken = undefined; // Better Auth refuses a bad body itself; a token in the query is still checked here
  }
  if (bodyToken !== undefined && bodyToken !== null && typeof bodyToken !== 'string') return c.json({ error: NO_LONGER_VALID }, 400);
  const queryToken = c.req.query('token');
  if (bodyToken && queryToken && bodyToken !== queryToken) return c.json({ error: NO_LONGER_VALID }, 400);
  const token = (bodyToken as string | undefined) || queryToken;
  if (!token) return next();
  const identifier = markerFor(token);
  const marker = await deps.prisma.verification.findFirst({ where: { identifier } });
  if (!marker) return next();
  const [userId, companyId] = marker.value.split('|');
  const companies = userId ? await membershipsOf(deps.prisma, userId) : [];
  if (companies.length !== 1 || companies[0]!.id !== companyId || companies[0]!.status !== 'active') {
    await deps.prisma.verification.deleteMany({ where: { OR: [{ identifier }, { identifier: `${RESET}${token}` }] } });
    return c.json({ error: NO_LONGER_VALID }, 400);
  }
  await next();
  if (c.res.status < 400) await deps.prisma.verification.deleteMany({ where: { identifier } });
};
