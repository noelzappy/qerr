// The company a page was loaded for. The session's active company is shared by every tab of one browser, so a tab left open on
// company A would, after a switch to B in another tab, read and write B while still showing A. The web app sends the id of the
// company its page shows in this header on every request; when the session now works in another company (or in none), the request
// is refused with 409 { companyChanged: true } before any route runs, and the page tells the person to reload.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, Deps } from './deps.js';
import { currentSession } from './middleware.js';

export const COMPANY_HEADER = 'x-qerr-company';
export const COMPANY_CHANGED_MESSAGE = 'You switched company in another tab. Reload this page to carry on.';

// Requests that are not about the session's company, or that change it: who the person is, signing in and out, choosing or
// creating a company, and invitations. Everything else under /api is checked, so a new company route is covered by default.
const EXEMPT = [/^\/api\/me$/, /^\/api\/app$/, /^\/api\/auth(\/|$)/, /^\/api\/session\/company\/?$/, /^\/api\/companies\/?$/, /^\/api\/invites(\/|$)/];

export const companyHeaderGuard = (deps: Pick<Deps, 'auth'>): MiddlewareHandler<AppEnv> => async (c, next) => {
  const claimed = c.req.header(COMPANY_HEADER);
  // No header: a caller that is not the web app's page (a script, a test); the usual session rules apply.
  if (claimed === undefined || EXEMPT.some((r) => r.test(c.req.path))) return next();
  const found = c.get('user') ? { user: c.get('user'), session: c.get('session') } : await currentSession(deps, c.req.raw.headers);
  // Signed out: let the route answer (401, or a public answer). There is no company to mix up.
  if (!found) return next();
  if (found.session.activeCompanyId !== claimed) return c.json({ error: COMPANY_CHANGED_MESSAGE, companyChanged: true }, 409);
  // Found once here; requireUser reuses it.
  c.set('user', found.user);
  c.set('session', found.session);
  return next();
};
