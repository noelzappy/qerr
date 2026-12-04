// Better Auth, configured for the company app:
//  - email and password only; anyone may sign up (through routes/signup.ts, which limits and shapes the answer), and must confirm
//    their email before they can sign in (invited people are confirmed by the invite link itself, see routes/invites.ts);
//  - sign-up answers alike for a new and a known email: the known address gets an "you already have an account" email instead;
//  - no role on the user: roles are per company (Membership); a `disabled` flag is kept on the user row;
//  - the session carries the company it works in (activeCompanyId: set by POST /api/session/company, by creating a company and
//    by accepting an invite; cleared when the person is removed from or leaves that company);
//  - a disabled user can neither sign in nor keep using a session (the session hook here, and requireUser per request);
//  - sessions live in the database; the cookie is httpOnly, sameSite lax, and secure in production.
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError } from 'better-auth/api';
import type { PrismaClient } from '@prisma/client';
import type { AppConfig } from './config.js';
import type { Mailer } from './mail.js';
import { accountExistsEmail, linkEmail, verificationEmail } from './mail.js';
import { CLIENT_IP_HEADER } from './middleware.js';
import { writeAccountAudit } from './scope.js';

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;
const SELF_RESET_TTL_SECONDS = 60 * 60;
const VERIFY_TTL_SECONDS = 60 * 60;
// Where the verification link lands, signed in (autoSignInAfterVerification): making the person's first company.
export const AFTER_VERIFY_PATH = '/companies/new';

export interface AuthInput {
  prisma: PrismaClient;
  config: AppConfig;
  mailer: Mailer;
}

export const resetLink = (config: AppConfig, token: string) => `${config.appUrl}/reset-password?token=${encodeURIComponent(token)}`;

export function createAuth({ prisma, config, mailer }: AuthInput) {
  return betterAuth({
    appName: config.appName,
    baseURL: config.appUrl,
    basePath: '/api/auth',
    secret: config.authSecret,
    trustedOrigins: config.trustedOrigins,
    database: prismaAdapter(prisma, { provider: 'postgresql' }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: false,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      resetPasswordTokenExpiresIn: SELF_RESET_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      // Without mail nothing is sent and the caller still gets the same answer.
      sendResetPassword: async ({ user, token }) => {
        if (!mailer.enabled) return;
        await mailer.send({
          to: user.email,
          toName: user.name,
          subject: `Reset your ${config.appName} password`,
          ...linkEmail({
            greeting: `Hello ${user.name},`,
            intro: 'Someone asked to reset the password for this account. If it was you, use this link within one hour.',
            link: resetLink(config, token),
            linkLabel: 'Choose a new password',
            outro: 'If it was not you, ignore this email: your password has not changed.',
          }),
        });
      },
      // Someone signed up with an address that has an account: tell its owner. Better Auth answers the caller as for a new
      // address (requireEmailVerification makes it return its generic answer).
      onExistingUserSignUp: async ({ user }) => {
        if (!mailer.enabled) return;
        await mailer.send({ to: user.email, toName: user.name, ...accountExistsEmail({ appName: config.appName, name: user.name, link: `${config.appUrl}/login` }) });
      },
      onPasswordReset: async ({ user }) => {
        await writeAccountAudit(prisma, { actorId: user.id, actorEmail: user.email, action: 'user.password_reset', entity: 'user', entityId: user.id });
      },
    },
    emailVerification: {
      // Sent on sign-up, and again when an unconfirmed person tries to sign in (a lost or expired link).
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: VERIFY_TTL_SECONDS,
      sendVerificationEmail: async ({ user, url }) => {
        if (!mailer.enabled) return;
        await mailer.send({ to: user.email, toName: user.name, ...verificationEmail({ appName: config.appName, name: user.name, link: url }) });
      },
      afterEmailVerification: async (user) => {
        await writeAccountAudit(prisma, { actorId: user.id, actorEmail: user.email, action: 'user.signup', entity: 'user', entityId: user.id });
      },
    },
    user: {
      additionalFields: {
        // input: false means no request can set these; only server code can.
        disabled: { type: 'boolean', required: false, defaultValue: false, input: false },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      // input: false: only POST /api/session/company sets it, after checking the membership.
      additionalFields: { activeCompanyId: { type: 'string', required: false, input: false } },
    },
    advanced: {
      useSecureCookies: config.isProduction,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: config.isProduction },
      // Only the header our middleware sets from the trusted proxy hop (see trustedClientIp). Never x-forwarded-for:
      // its first entry is whatever the caller sent.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    // Our own buckets (rate-limit.ts, applied in app.ts) are the strict ones; this is Better Auth's broader per-address
    // guard, kept looser than ours on the sign-in and reset paths so it never answers first.
    rateLimit: {
      enabled: config.rateLimitEnabled,
      window: 60,
      max: 120,
      customRules: {
        '/sign-in/email': { window: 60, max: 60 },
        '/request-password-reset': { window: 60, max: 60 },
        '/reset-password': { window: 60, max: 60 },
        '/sign-up/email': { window: 60, max: 60 },
        '/send-verification-email': { window: 60, max: 60 },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { disabled: true } });
            if (!user || user.disabled) throw new APIError('FORBIDDEN', { message: 'This account is disabled. Ask an admin.' });
          },
        },
      },
    },
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
