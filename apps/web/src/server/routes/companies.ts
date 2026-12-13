// The companies a person belongs to, and choosing which one this session works in. Signed in, no company needed: these answer
// for a company in any state, so a waiting company's members can see it waits.
//
//   GET   /api/companies           the person's companies, with role and status
//   POST  /api/companies           { name, website? } makes a company the caller owns and works in
//   GET   /api/companies/current   { company: { id, name, slug, website } } of the session's active company, for any member
//                                  (404 / 403 as for any company route); the website is not in the list above
//   PATCH /api/companies/current   { name?, website? } (at least one) changes the session's active company: owner or admin only,
//                                  and only while the company is active (403 for a waiting, declined or disabled one, 404 with no
//                                  company chosen, 409 from the company-header check for a company the person is not in). An empty
//                                  website clears it. The slug never
//                                  changes. A value equal to the stored one is a no-op with no audit row; otherwise one
//                                  `company.update` row records the changed fields before and after. Answers
//                                  { company: { id, name, slug, website } }.
import { Prisma } from '@prisma/client';
import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { AppEnv, CompanyStatus, Deps } from '../deps.js';
import { HttpError, readJson } from '../http.js';
import { describeMailError, logger } from '../log.js';
import { waitlistReceivedEmail } from '../mail.js';
import { requireActiveCompany, requireMember, requireRole, requireUser } from '../middleware.js';
import { membershipOf, membershipsOf, scopeOf, type CompanyListItem } from '../scope.js';
import { dropResetLinks } from '../member-reset.js';

const chooseBody = z.object({ companyId: z.string().trim().min(1).max(100) });

/** The session's active company as /api/me shows it: null when none is chosen or the user is no longer a member. */
export function activeOf(companies: CompanyListItem[], activeCompanyId: string | null): CompanyListItem | null {
  return (activeCompanyId && companies.find((x) => x.id === activeCompanyId)) || null;
}

// At most this many companies created by one person in any 24 hours.
export const COMPANIES_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// A website as typed ("acme.example", "https://acme.example/about"): http(s) only, https added when no scheme is given.
const website = z.string().trim().max(300).transform((v, ctx) => {
  if (!v) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { url = null as unknown as URL; }
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) {
    ctx.addIssue({ code: 'custom', message: 'Enter a web address such as example.com' });
    return z.NEVER;
  }
  return url.toString().replace(/\/$/, '');
});

const createBody = z.object({
  name: z.string().trim().min(1, 'Enter the company name').max(100),
  website: website.optional().default(''),
});

// What a company's owner or admin may change. The slug is a stable identifier and is not here.
const updateBody = z.object({
  name: createBody.shape.name.optional(),
  website: website.optional(),
}).strict().refine((b) => b.name !== undefined || b.website !== undefined, { message: 'Send a name or a website to change' });

/** The slug a company name starts from: lower-case letters, digits and single hyphens, at most 40 characters. */
export function slugBase(name: string): string {
  const s = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || 'company';
}

// New companies wait for Qerr staff unless the platform's `waitlist` setting is false.
async function startingStatus(deps: Deps): Promise<CompanyStatus> {
  const row = await deps.prisma.platformSetting.findUnique({ where: { key: 'waitlist' } });
  return row?.value === false ? 'active' : 'waiting';
}

async function freeSlug(deps: Deps, base: string): Promise<string> {
  const taken = new Set((await deps.prisma.company.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((x) => x.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export function companyRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  // One creation at a time per person, so parallel requests cannot all pass the daily count.
  const creating = new Set<string>();
  app.use('*', requireUser(deps));
  app.get('/', async (c) => c.json({ companies: await membershipsOf(deps.prisma, c.get('user').id) }));

  // Creates a company owned by the caller and makes it the session's company. It waits for approval unless the waitlist is off.
  app.post('/', async (c) => {
    const body = await readJson(c, createBody);
    const user = c.get('user');
    const account = await deps.prisma.user.findUnique({ where: { id: user.id }, select: { emailVerified: true } });
    if (!account?.emailVerified) throw new HttpError(403, 'Confirm your email address before you create a company');
    if (creating.has(user.id)) return c.json({ error: 'A company is already being created. Try again in a moment.' }, 429, { 'retry-after': '1' });
    creating.add(user.id);
    try {
      const now = deps.now();
      const recent = await deps.prisma.company.findMany({
        where: { createdById: user.id, createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
        select: { createdAt: true },
        orderBy: { createdAt: 'asc' },
      });
      if (recent.length >= COMPANIES_PER_DAY) {
        const wait = Math.max(1, Math.ceil((recent[0]!.createdAt.getTime() + DAY_MS - now.getTime()) / 1000));
        return c.json({ error: `You can create at most ${COMPANIES_PER_DAY} companies a day. Try again later.` }, 429, { 'retry-after': String(wait) });
      }
      // The account is about to be in another company too: a reset link some company made for it stops working. Done before
      // the company exists, so a failure here leaves nothing half made.
      await dropResetLinks(deps.prisma, user.id);
      const status = await startingStatus(deps);
      const base = slugBase(body.name);
      let company: { id: string; name: string; slug: string } | null = null;
      for (let attempt = 0; !company; attempt += 1) {
        const slug = attempt < 3 ? await freeSlug(deps, base) : `${base}-${crypto.randomUUID().slice(0, 8)}`;
        try {
          // The owner's membership is written with the company, in one statement.
          company = await deps.prisma.company.create({
            data: {
              name: body.name, slug, website: body.website, status, statusChangedAt: now, createdById: user.id, createdAt: now,
              memberships: { create: { userId: user.id, role: 'owner' } },
            },
            select: { id: true, name: true, slug: true },
          });
        } catch (err) {
          // Someone took the slug between the look-up and the insert: try the next one.
          if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') || attempt >= 5) throw err;
        }
      }
      // And again now that the owner's membership is there: a link made in between goes too.
      await dropResetLinks(deps.prisma, user.id);
      const scope = scopeOf(company.id);
      await audit(scope, deps, user, 'company.create', 'company', company.id, { status });
      await deps.prisma.session.update({ where: { id: c.get('session').id }, data: { activeCompanyId: company.id } });
      if (status === 'waiting' && deps.mailer.enabled) {
        await deps.mailer
          .send({ to: user.email, toName: user.name, ...waitlistReceivedEmail({ appName: deps.config.appName, name: user.name, companyName: company.name }) })
          .catch((err: unknown) => logger.warn('company.waitlist_mail_failed', { companyId: company!.id, ...describeMailError(err, [user.email]) }));
      }
      return c.json({ company: { ...company, role: 'owner', status } }, 201);
    } finally {
      creating.delete(user.id);
    }
  });

  const publicCompany = { id: true, name: true, slug: true, website: true } as const;
  // The usual company stack (requireCompany) for both methods; the role is added on the write.
  app.use('/current', requireMember(deps), requireActiveCompany);
  app.get('/current', async (c) => {
    const company = await deps.prisma.company.findUnique({ where: { id: c.get('member')!.companyId }, select: publicCompany });
    return company ? c.json({ company }) : c.json({ error: 'Not found' }, 404);
  });

  // Changes the name and website of the session's company. the stack above: a member of an active company (404/403 otherwise), and
  // an owner or admin (403 for an editor).
  app.patch('/current', requireRole('owner', 'admin'), async (c) => {
    const body = await readJson(c, updateBody);
    const member = c.get('member')!;
    const before = await deps.prisma.company.findUnique({ where: { id: member.companyId }, select: publicCompany });
    if (!before) return c.json({ error: 'Not found' }, 404);
    const data: { name?: string; website?: string | null } = {};
    const changes: Record<string, { from: string | null; to: string | null }> = {};
    if (body.name !== undefined && body.name !== before.name) { data.name = body.name; changes.name = { from: before.name, to: body.name }; }
    if (body.website !== undefined && body.website !== before.website) { data.website = body.website; changes.website = { from: before.website, to: body.website }; }
    if (!Object.keys(changes).length) return c.json({ company: before });
    const company = await deps.prisma.company.update({ where: { id: before.id }, data, select: publicCompany });
    await audit(scopeOf(company.id), deps, c.get('user'), 'company.update', 'company', company.id, { changes });
    return c.json({ company });
  });
  return app;
}

// GET /api/waitlist → { status } of the session's company, for the waiting page. Answers for a company in any state; 404 with
// no company chosen (or one the person does not belong to).
export function waitlistRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', requireMember(deps));
  app.get('/', (c) => {
    const member = c.get('member');
    if (!member) return c.json({ error: 'Not found' }, 404);
    return c.json({ status: member.status });
  });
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
