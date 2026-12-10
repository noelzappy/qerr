// createStaffApp(deps): the staff app's whole HTTP surface. It shares the database with the company app and nothing else: its own
// Better Auth instance, tables, cookie, secret, origin and port.
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createStaffAuth } from './auth.js';
import type { StaffAppDeps, StaffDeps, StaffEnv } from './deps.js';
import { logSecretsOf } from './config.js';
import { describeError, logger } from './log.js';
import { HttpError, noStore, originCheck, requestBodyLimit, requestId, requireStaff, securityHeaders, staffSessionGuard, trustedClientIp } from './middleware.js';
import { createLimits, refundAll, reserveAll, type RateLimiter } from './rate-limit.js';
import { companyRoutes } from './routes/companies.js';
import { packRoutes } from './routes/packs.js';
import { platformRoutes } from './routes/platform.js';
import { staffRoutes } from './routes/staff.js';
import { storageRoutes } from './routes/storage.js';
import { createPackPublisher } from './services/pack-publish.js';
import { spaHandler } from './static.js';

export function buildStaffDeps(input: StaffAppDeps): StaffDeps {
  const base = { ...input, auth: createStaffAuth({ prisma: input.prisma, config: input.config }), limits: input.limits ?? createLimits(input.now), packGateCache: new Map() };
  return { ...base, packs: createPackPublisher(base) };
}

export function createStaffApp(input: StaffAppDeps, options: { webDir?: string } = {}): { app: Hono<StaffEnv>; deps: StaffDeps } {
  const deps = buildStaffDeps(input);
  const app = new Hono<StaffEnv>();

  app.use('*', requestId, trustedClientIp(deps), securityHeaders(deps));
  app.use('/api/*', noStore, originCheck(deps), requestBodyLimit);
  // A disabled staff account's session is refused (and all its sessions ended) on every /api route, Better Auth's included.
  app.use('/api/*', staffSessionGuard(deps));

  // 200 only while the database answers.
  app.get('/healthz', async (c) => {
    try {
      await deps.prisma.$queryRaw`SELECT 1`;
      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });

  // Sign-in, with the company app's limits (rate-limit.ts). The address is the trusted one from trustedClientIp.
  const tooMany = (c: Context<StaffEnv>, wait: number, what: string) =>
    c.json({ error: `Too many ${what}. Try again in a few minutes.` }, 429, { 'retry-after': String(wait) });
  const { limits } = deps;
  app.on(['POST'], '/api/auth/sign-in/email', async (c) => {
    if (!deps.config.rateLimitEnabled) return deps.auth.handler(c.req.raw);
    const email = await emailFrom(c.req.raw.clone());
    const ip = c.get('clientIp');
    const pair = `${email}|${ip}`;
    const buckets: Array<[RateLimiter, string]> = [[limits.signinPair, pair], [limits.signinIp, ip], [limits.signinEmail, email]];
    if (!limits.signinInflight.tryAcquire(`ip|${ip}`)) return tooMany(c, 1, 'sign-in attempts at once');
    if (!limits.signinInflight.tryAcquire(`email|${email}`)) {
      limits.signinInflight.release(`ip|${ip}`);
      return tooMany(c, 1, 'sign-in attempts at once');
    }
    try {
      const wait = reserveAll(buckets);
      if (wait !== null) return tooMany(c, wait, 'sign-in attempts');
      const res = await deps.auth.handler(c.req.raw);
      if (res.status < 400) {
        limits.signinPair.reset(pair);
        refundAll(buckets.slice(1));
      }
      return res;
    } finally {
      limits.signinInflight.release(`email|${email}`);
      limits.signinInflight.release(`ip|${ip}`);
    }
  });
  // Only the Better Auth endpoints the staff front end calls are reachable: sign-in (above, with its limits) and sign-out. Every
  // other one is 404: get-session and list-sessions would hand session tokens to page script, update-user would set any name, and
  // change-password, sign-up and the rest are not used here.
  app.post('/api/auth/sign-out', (c) => deps.auth.handler(c.req.raw));
  app.all('/api/auth/*', (c) => c.json({ error: 'Not found' }, 404));

  // Everything below needs a staff session.
  app.use('/api/*', requireStaff(deps));
  app.get('/api/me', (c) => c.json({ staff: c.get('staff') }));
  app.route('/api/companies', companyRoutes(deps));
  app.route('/api/platform', platformRoutes(deps));
  app.route('/api/storage', storageRoutes(deps));
  app.route('/api/staff', staffRoutes(deps));
  app.route('/api/packs', packRoutes(deps));

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));
  app.use('*', spaHandler(options.webDir));
  app.notFound((c) => c.json({ error: 'Not found' }, 404));

  // Callers get a message. Stack traces and internals stay in the log.
  app.onError((err, c) => {
    const id = c.get('requestId');
    if (err instanceof HttpError) return c.json({ error: err.message, requestId: id }, err.status);
    if (err instanceof HTTPException) return c.json({ error: err.message || 'The request could not be handled', requestId: id }, err.status);
    logger.error('request.failed', { requestId: id, method: c.req.method, path: new URL(c.req.url).pathname, ...describeError(err, logSecretsOf(deps.config)) });
    return c.json({ error: 'Something went wrong on our side.', requestId: id }, 500);
  });

  return { app, deps };
}

async function emailFrom(req: Request): Promise<string> {
  try {
    const body = (await req.json()) as { email?: unknown };
    return typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
  } catch {
    return '';
  }
}
