// Public sign-up, in front of Better Auth's own endpoints (mounted at /api/auth before the catch-all that hands the rest to it).
//
// POST /api/auth/sign-up/email { name, email, password } → 200 { ok: true }, the same for a new and a known address: a new one
//   gets a link to confirm it (auth.ts emailVerification), a known one an "you already have an account" email. No session is
//   made; the person signs in by following the link. Refused with 503 while the server cannot send email, since nobody could
//   confirm the address.
// POST /api/auth/send-verification-email: Better Auth's "send the link again", under the same limits.
//
// Both send email, so every request counts against the per-email and per-address buckets (RATE_LIMIT) and none is refunded.
import { Hono, type Context } from 'hono';
import { APIError } from 'better-auth/api';
import { z } from 'zod';
import { AFTER_VERIFY_PATH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../auth.js';
import type { AppEnv, Deps } from '../deps.js';
import { HttpError, readJson } from '../http.js';
import { reserveAll } from '../rate-limit.js';

const signUpBody = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(100),
  email: z.string().trim().toLowerCase().max(254).email('Enter a valid email address'),
  password: z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters`).max(MAX_PASSWORD_LENGTH),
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
    try {
      await deps.auth.api.signUpEmail({ body: { ...body, callbackURL: AFTER_VERIFY_PATH }, headers: c.req.raw.headers });
    } catch (err) {
      if (err instanceof APIError && err.statusCode < 500) throw new HttpError(400, err.body?.message || 'This sign-up could not be accepted');
      throw err;
    }
    // Better Auth's answer for a known address carries a made-up user; ours carries nothing, so the two cannot differ.
    return c.json({ ok: true });
  });

  app.post('/send-verification-email', async (c) => {
    const email = await emailOf(c.req.raw.clone());
    const limited = limit(c, email);
    if (limited) return limited;
    if (!deps.mailer.enabled) throw new HttpError(503, NO_MAIL);
    return deps.auth.handler(c.req.raw);
  });

  return app;
}

async function emailOf(req: Request): Promise<string> {
  try {
    const body = (await req.json()) as { email?: unknown };
    return typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
  } catch {
    return '';
  }
}
