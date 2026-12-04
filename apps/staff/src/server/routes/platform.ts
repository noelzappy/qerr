// Settings of the whole deployment that staff change. For now the waitlist: on, a new company starts `waiting` until staff approve
// it; off, it starts `active`. Stored as PlatformSetting `waitlist`; the company app reads it when a company is created and treats
// only the JSON value false as off (a missing row or any other value keeps the waitlist on). Each change is audited.
import { Hono } from 'hono';
import { z } from 'zod';
import type { StaffDeps, StaffEnv } from '../deps.js';
import { logger } from '../log.js';
import { HttpError } from '../middleware.js';

export const WAITLIST_KEY = 'waitlist';

const waitlistBody = z.object({ waitlist: z.boolean() }).strict();

export function platformRoutes(deps: StaffDeps): Hono<StaffEnv> {
  const app = new Hono<StaffEnv>();

  app.get('/waitlist', async (c) => {
    const row = await deps.prisma.platformSetting.findUnique({ where: { key: WAITLIST_KEY } });
    return c.json({ waitlist: row?.value !== false });
  });

  app.put('/waitlist', async (c) => {
    const parsed = waitlistBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new HttpError(400, 'Send { "waitlist": true } or { "waitlist": false }');
    const to = parsed.data.waitlist;
    const staff = c.get('staff');
    const from = await deps.prisma.$transaction(async (tx) => {
      const row = await tx.platformSetting.findUnique({ where: { key: WAITLIST_KEY } });
      await tx.platformSetting.upsert({ where: { key: WAITLIST_KEY }, create: { key: WAITLIST_KEY, value: to }, update: { value: to } });
      const before = row?.value !== false;
      await tx.staffAuditLog.create({ data: { staffId: staff.id, action: 'platform.waitlist', companyId: null, detail: { from: before, to } } });
      return before;
    });
    logger.info('platform.waitlist_changed', { requestId: c.get('requestId'), staffId: staff.id, from, to });
    return c.json({ waitlist: to });
  });

  return app;
}
