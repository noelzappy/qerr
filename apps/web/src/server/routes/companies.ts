// The companies a person belongs to, and choosing which one this session works in. Signed in, no company needed: these answer
// for a company in any state, so a waiting company's members can see it waits.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps } from '../deps.js';
import { readJson } from '../http.js';
import { requireUser } from '../middleware.js';
import { membershipOf, membershipsOf, type CompanyListItem } from '../scope.js';

const chooseBody = z.object({ companyId: z.string().trim().min(1).max(100) });

/** The session's active company as /api/me shows it: null when none is chosen or the user is no longer a member. */
export function activeOf(companies: CompanyListItem[], activeCompanyId: string | null): CompanyListItem | null {
  return (activeCompanyId && companies.find((x) => x.id === activeCompanyId)) || null;
}

export function companyRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(deps));
  app.get('/', async (c) => c.json({ companies: await membershipsOf(deps.prisma, c.get('user').id) }));
  return app;
}

export function sessionCompanyRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', requireUser(deps));
  app.post('/', async (c) => {
    const { companyId } = await readJson(c, chooseBody);
    const member = await membershipOf(deps.prisma, c.get('user').id, companyId);
    // Another company's id and an unknown one answer alike.
    if (!member) return c.json({ error: 'Not found' }, 404);
    const session = c.get('session');
    await deps.prisma.session.update({ where: { id: session.id }, data: { activeCompanyId: companyId } });
    const active = (await membershipsOf(deps.prisma, member.userId)).find((x) => x.id === companyId) ?? null;
    return c.json({ active });
  });
  return app;
}
