// Better Auth for Qerr staff, a separate instance from the company app's:
//  - its own tables (StaffUser, StaffSession, StaffAccount, StaffVerification), so a company account or session is unknown here;
//  - its own secret (STAFF_AUTH_SECRET, never BETTER_AUTH_SECRET; config.ts refuses equal ones) and cookie (qerr-staff.*);
//  - its own origin: STAFF_URL is the only trusted origin;
//  - email and password only, and no sign-up: staff accounts are made with scripts/create-staff.ts on the server;
//  - a disabled staff account can neither sign in nor keep using a session (the session hook here, and requireStaff).
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError } from 'better-auth/api';
import type { PrismaClient } from '@prisma/client';
import type { StaffConfig } from './config.js';
import { CLIENT_IP_HEADER } from './middleware.js';

export const MIN_STAFF_PASSWORD_LENGTH = 12;
export const MAX_STAFF_PASSWORD_LENGTH = 128;

export function createStaffAuth({ prisma, config }: { prisma: PrismaClient; config: StaffConfig }) {
  return betterAuth({
    appName: 'Qerr staff',
    baseURL: config.staffUrl,
    basePath: '/api/auth',
    secret: config.authSecret,
    trustedOrigins: [config.staffOrigin],
    database: prismaAdapter(prisma, { provider: 'postgresql' }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_STAFF_PASSWORD_LENGTH,
      maxPasswordLength: MAX_STAFF_PASSWORD_LENGTH,
    },
    user: {
      modelName: 'staffUser',
      additionalFields: {
        // input: false means no request can set it; only server code can.
        disabled: { type: 'boolean', required: false, defaultValue: false, input: false },
        // 'admin' | 'member'; set only by server code (create-staff, the Staff page and set-staff-role: services/staff-accounts.ts) and the migration.
        role: { type: 'string', required: false, defaultValue: 'member', input: false },
      },
    },
    // Shorter than the company app's week: a staff session can approve and disable companies.
    session: { modelName: 'staffSession', expiresIn: 60 * 60 * 12, updateAge: 60 * 60 },
    account: { modelName: 'staffAccount' },
    verification: { modelName: 'staffVerification' },
    advanced: {
      cookiePrefix: 'qerr-staff',
      useSecureCookies: config.isProduction,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'strict', secure: config.isProduction },
      // Only the header our middleware sets from the trusted proxy hop (see trustedClientIp). Never x-forwarded-for.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    // Our own buckets (rate-limit.ts, applied in app.ts) are the strict ones; this is Better Auth's broader per-address guard,
    // kept looser than ours on sign-in so it never answers first. The same numbers as the company app.
    rateLimit: {
      enabled: config.rateLimitEnabled,
      window: 60,
      max: 120,
      customRules: { '/sign-in/email': { window: 60, max: 60 } },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const user = await prisma.staffUser.findUnique({ where: { id: session.userId }, select: { disabled: true } });
            if (!user || user.disabled) throw new APIError('FORBIDDEN', { message: 'This staff account is disabled.' });
          },
        },
      },
    },
  });
}

export type StaffAuth = ReturnType<typeof createStaffAuth>;
