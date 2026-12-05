// Public sign-up, in front of Better Auth's own endpoint (mounted at /api/auth before the catch-all that hands the rest to it).
//
// POST /api/auth/sign-up/email { name, email } → 200 { ok: true }, the same for a new and a known address. Sign-up takes no
// password: the account is made with a random one nobody knows, and the address gets a link to confirm it by choosing a password
// (a password-reset token; auth.ts sends the "confirm your email" wording for an unconfirmed account and marks it confirmed when
// the password is set). So only someone who reads that inbox can ever sign in to the account: signing up with another person's
// address gives nothing. An address with an unconfirmed account gets a fresh link; one with a confirmed account gets an "you
// already have an account" email and the account is not touched. No session is made. Refused with 503 while the server cannot
// send email, since nobody could finish signing up.
//
// Every request counts against the per-email and per-address buckets (RATE_LIMIT) and none is refunded: each sends an email.
import { randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { APIError } from 'better-auth/api';
import { z } from 'zod';
import type { AppEnv, Deps } from '../deps.js';
import { HttpError, readJson } from '../http.js';
import { describeMailError, logger } from '../log.js';
import { accountExistsEmail } from '../mail.js';
import { reserveAll } from '../rate-limit.js';

const signUpBody = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(100),
  email: z.string().trim().toLowerCase().max(254).email('Enter a valid email address'),
});

const NO_MAIL = 'Sign-up needs email, and this server cannot send email yet. Ask whoever runs it to set up mail.';

export function signupRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  function limit(c: Context<AppEnv>, email: string): Response | null {
    if (!deps.config.rateLimitEnabled) return null;
    const wait = reserveAll([[deps.limits.signupEmail, email], [deps.limits.signupIp, c.get('clientIp')]]);
    if (wait === null) return null;
    return c.json({ error: 'Too many sign-up attempts. Try again in a few minutes.' }, 429, { 'retry-after': String(wait) });
  }

  app.post('/sign-up/email', async (c) => {
    const body = await readJson(c, signUpBody);
    const limited = limit(c, body.email);
    if (limited) return limited;
    if (!deps.mailer.enabled) throw new HttpError(503, NO_MAIL);
    const headers = c.req.raw.headers;
    try {
      // For a known address Better Auth changes nothing and still hashes the (unused) password, so both paths take as long.
      await deps.auth.api.signUpEmail({ body: { ...body, password: randomBytes(32).toString('base64url') }, headers });
    } catch (err) {
      if (err instanceof APIError && err.statusCode < 500) throw new HttpError(400, err.body?.message || 'This sign-up could not be accepted');
      throw err;
    }
    const user = await deps.prisma.user.findUnique({ where: { email: body.email }, select: { email: true, emailVerified: true } });
    try {
      if (user?.emailVerified) {
        await deps.mailer.send({ to: user.email, ...accountExistsEmail({ appName: deps.config.appName, link: `${deps.config.appUrl}/login` }) });
      } else {
        await deps.auth.api.requestPasswordReset({ body: { email: body.email, redirectTo: '/reset-password' }, headers });
      }
    } catch (err) {
      // A mail failure does not change the answer (it would tell which kind of address this is).
      logger.warn('signup.mail_failed', { ...describeMailError(err, [deps.config.authSecret, body.email]) });
    }
    return c.json({ ok: true });
  });

  return app;
}
