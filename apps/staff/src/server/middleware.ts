// Request id, security headers, origin check, body limit, the trusted client address and the staff session.
// The headers, the origin check, the body limit and the client address are copied from apps/web/src/server/middleware.ts (the staff
// app imports nothing from apps/web); keep the two in step. The session is the staff app's own: a StaffSession behind the
// qerr-staff cookie, signed with STAFF_AUTH_SECRET.
import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { StaffDeps, StaffEnv, StaffRole } from './deps.js';

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export const requestId: MiddlewareHandler<StaffEnv> = async (c, next) => {
  const id = randomUUID();
  c.set('requestId', id);
  await next();
  c.res.headers.set('x-request-id', id);
};

// No inline script anywhere: the page is one script file. Inline style attributes are allowed because React sets some.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const securityHeaders = (deps: Pick<StaffDeps, 'config'>): MiddlewareHandler<StaffEnv> => async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set('content-security-policy', CSP);
  h.set('x-content-type-options', 'nosniff');
  h.set('x-frame-options', 'DENY');
  h.set('referrer-policy', 'no-referrer');
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
  h.set('cross-origin-opener-policy', 'same-origin');
  if (deps.config.isProduction) h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
};

// API answers hold private data and must never be cached by a browser or proxy.
export const noStore: MiddlewareHandler<StaffEnv> = async (c, next) => {
  await next();
  if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'no-store');
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// A state-changing request must come from the staff origin (STAFF_URL). The company app's origin is never trusted here.
export const originCheck = (deps: Pick<StaffDeps, 'config'>): MiddlewareHandler<StaffEnv> => async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const origin = c.req.header('origin');
    if (!origin || !deps.config.trustedOrigins.includes(origin)) throw new HttpError(403, 'This request came from an origin that is not allowed');
  }
  await next();
};

const JSON_LIMIT = 1024 * 1024;
// A pack upload or publish carries a document of up to 24 MB plus multipart overhead.
export const PACK_BODY_LIMIT = 32 * 1024 * 1024;

// The only routes with a larger body limit, by path (POST only). Every other /api route keeps JSON_LIMIT. The pack routes
// are mounted under these paths; nothing else is added here without a reason.
export const BODY_LIMITS: Readonly<Record<string, number>> = Object.freeze({
  '/api/packs/upload': PACK_BODY_LIMIT,
  '/api/packs/publish': PACK_BODY_LIMIT,
});

const limiterFor = (maxSize: number): MiddlewareHandler<StaffEnv> => bodyLimit({
  maxSize,
  onError: (ctx) => ctx.json({ error: 'The request is too large' }, 413),
});
const defaultLimit = limiterFor(JSON_LIMIT);
const routeLimits = new Map(Object.entries(BODY_LIMITS).map(([path, size]) => [path, limiterFor(size)]));

export const requestBodyLimit: MiddlewareHandler<StaffEnv> = (c, next) =>
  (c.req.method === 'POST' ? routeLimits.get(new URL(c.req.url).pathname) : undefined)?.(c, next) ?? defaultLimit(c, next);

// Runs before every /api route, Better Auth's own included (sign-in aside, which the session hook in auth.ts already refuses
// for a disabled account). A request carrying the session of a disabled staff account is refused with 401, and every session of
// that account is deleted, so it cannot change its password, list sessions or do anything else on an open session. A valid
// session is kept on the context for requireStaff; no session passes through (sign-in, and requireStaff's own 401).
export const staffSessionGuard = (deps: Pick<StaffDeps, 'auth' | 'prisma'>): MiddlewareHandler<StaffEnv> => async (c, next) => {
  const found = await deps.auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
  if (found?.user) {
    const u = found.user as typeof found.user & { disabled?: boolean };
    // Read the flag and the role from the table, not a cached session payload, so an account disabled (or a role changed) a moment
    // ago counts at once.
    const row = await deps.prisma.staffUser.findUnique({ where: { id: u.id }, select: { disabled: true, role: true } });
    if (!row || row.disabled) {
      await deps.prisma.staffSession.deleteMany({ where: { userId: u.id } });
      throw new HttpError(401, 'Sign in to continue');
    }
    c.set('staff', { id: u.id, email: u.email, name: u.name, role: roleOf(row.role) });
    c.set('staffSession', { id: found.session.id });
  }
  await next();
};

// Anything but 'admin' is a member: a role this code does not know never grants more.
const roleOf = (role: unknown): StaffRole => (role === 'admin' ? 'admin' : 'member');

// Signed in as staff (a StaffSession), and the staff account not disabled; 401 otherwise. Sets 'staff' and 'staffSession'.
export const requireStaff = (deps: Pick<StaffDeps, 'auth'>): MiddlewareHandler<StaffEnv> => async (c, next) => {
  if (!c.get('staff')) {
    const found = await deps.auth.api.getSession({ headers: c.req.raw.headers });
    const u = found?.user as (NonNullable<typeof found>['user'] & { disabled?: boolean; role?: unknown }) | undefined;
    if (!found || !u || u.disabled) throw new HttpError(401, 'Sign in to continue');
    c.set('staff', { id: u.id, email: u.email, name: u.name, role: roleOf(u.role) });
    c.set('staffSession', { id: found.session.id });
  }
  await next();
};

// A staff admin only (after requireStaff); a member gets 403 with `message`.
export const requireStaffAdmin = (message: string): MiddlewareHandler<StaffEnv> => async (c, next) => {
  if (c.get('staff')?.role !== 'admin') throw new HttpError(403, message);
  await next();
};

// The one header Better Auth reads the client address from. Set here and nowhere else; any copy a caller sends is dropped.
export const CLIENT_IP_HEADER = 'x-qerr-client-ip';

// THE client address. With `hops` proxies in front, each appending the address it saw to X-Forwarded-For, the hops-th entry
// from the end is the real client; entries before it were written by the client and mean nothing. With no header (or hops = 0)
// it is the socket address.
export function clientIp(headers: Headers, hops = 1, socketAddress = 'unknown'): string {
  const xff = headers.get('x-forwarded-for');
  if (xff && hops > 0) {
    const parts = xff.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length) return normaliseIp(parts[Math.max(0, parts.length - hops)]!);
  }
  return normaliseIp(socketAddress);
}

const normaliseIp = (ip: string): string => ip.replace(/^::ffff:/i, '').slice(0, 64) || 'unknown';

interface NodeBindings { incoming?: { socket?: { remoteAddress?: string } } }

// Runs first. Works out the address once, drops any caller-supplied copy of the internal header, sets it from the trusted value,
// and keeps the address on the context for the rate limiters.
export const trustedClientIp = (deps: Pick<StaffDeps, 'config'>): MiddlewareHandler<StaffEnv> => async (c, next) => {
  const socket = (c.env as NodeBindings | undefined)?.incoming?.socket?.remoteAddress;
  const ip = clientIp(c.req.raw.headers, deps.config.trustedProxyHops, socket);
  const headers = new Headers(c.req.raw.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (ip !== 'unknown') headers.set(CLIENT_IP_HEADER, ip);
  c.req.raw = new Request(c.req.raw, { headers });
  c.set('clientIp', ip);
  await next();
};
