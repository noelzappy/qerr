// Templates drafted by the AI from the company's website (services/template-draft.ts), mounted at /api/templates. Every route needs a member
// of an active company (requireCompany: a company that is not active is refused before anything runs); drafting is for owners and admins
// (an editor gets 403, on the server).
//
//   POST /draft                { website }: queues the draft (refused with 409, before any AI call, when the company has no saved brand,
//                              when no provider or budget is ready, or the company holds the most looks it may): 202 { queued, alreadyQueued,
//                              activityId }
//   GET  /draft/:activityId    the draft's run: { activityId, status, progress, error, createdAt, finishedAt, result? }; when done, result
//                              holds the new own look ({ slug, name }, a draft, not in use) and the report per kind; another company's run
//                              is 404, like a missing one
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Deps } from '../deps.js';
import { readJson } from '../http.js';
import { requireCompany, requireRole } from '../middleware.js';
import { requestTemplateDraft, templateDraftStatus, websiteInput } from '../services/template-draft.js';
import { companyScope } from '../scope.js';

const draftBody = z.object({ website: websiteInput }).strict();

export function templateRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));
  const admin = requireRole('owner', 'admin');

  app.post('/draft', admin, async (c) => {
    const { website } = await readJson(c, draftBody);
    return c.json(await requestTemplateDraft(companyScope(c), deps, c.get('user'), website), 202);
  });

  app.get('/draft/:activityId', admin, async (c) => c.json(await templateDraftStatus(companyScope(c), deps, c.req.param('activityId'))));

  return app;
}
