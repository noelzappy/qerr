// The company calendar (services/calendar.ts), mounted at /api/calendar. Every member reads it; owners and admins change it.
//
//   GET    /?from&to             { entries: [...] } every entry, each with its occurrences in the range (both or neither; the next
//                                year by default; at most 400 days)
//   GET    /suggestions?from&to  { country, covered, suggestions: [...] } the calendar's occasions for the brand's country, each
//                                with marked and entryId; nothing is marked by default
//   GET    /:id                  { entry } one entry, with its occurrences in the next year
//   POST   /mark                 { catalogueId } marks one (201; 200 with the same entry when it is already marked)
//   POST   /                     { origin: 'own', name, startDate, endDate?, yearly?, leadDays?, note? }
//                                { origin: 'found', name, kind, startDate, endDate?, leadDays?, note?, sourceUrl } (201)
//   PATCH  /:id                  any of name, kind, startDate, endDate, yearly, leadDays, note, sourceUrl the entry's origin allows
//   DELETE /:id                  removes it from the calendar and from every usage rule naming it (409 when a rule would be left
//                                with no occasion); its posts lose the link
import { Hono } from 'hono';
import type { AppEnv, Deps } from '../deps.js';
import { readJson, validate } from '../http.js';
import { requireCompany, requireRole } from '../middleware.js';
import { calendarFor, calendarSchemas, type CalendarRange } from '../services/calendar.js';
import { loadOccasions } from '../ai.js';
import { companyScope } from '../scope.js';

export function calendarRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));
  const writer = requireRole('owner', 'admin');
  const calendar = calendarFor(deps);

  const range = async (from: string | undefined, to: string | undefined, required: boolean): Promise<CalendarRange | undefined> => {
    if (!required && from === undefined && to === undefined) return undefined;
    return validate((await calendarSchemas()).range, { from, to });
  };

  app.get('/', async (c) => c.json({ entries: await calendar.list(companyScope(c), await range(c.req.query('from'), c.req.query('to'), false)) }));

  app.get('/suggestions', async (c) => {
    const r = (await range(c.req.query('from'), c.req.query('to'), true))!;
    const [country, { OCCASION_COUNTRIES }] = await Promise.all([calendar.country(companyScope(c)), loadOccasions()]);
    return c.json({ country, covered: !!country && OCCASION_COUNTRIES.includes(country), suggestions: await calendar.suggestions(companyScope(c), r) });
  });

  app.get('/:id', async (c) => c.json({ entry: await calendar.get(companyScope(c), c.req.param('id')) }));

  app.post('/mark', writer, async (c) => {
    const { catalogueId } = await readJson(c, (await calendarSchemas()).mark);
    const { entry, created } = await calendar.mark(companyScope(c), c.get('user'), catalogueId);
    return c.json({ entry }, created ? 201 : 200);
  });

  app.post('/', writer, async (c) => {
    const input = await readJson(c, (await calendarSchemas()).create);
    const entry = input.origin === 'own' ? await calendar.addOwn(companyScope(c), c.get('user'), input) : await calendar.addFound(companyScope(c), c.get('user'), input);
    return c.json({ entry }, 201);
  });

  app.patch('/:id', writer, async (c) => {
    const patch = await readJson(c, (await calendarSchemas()).patch);
    return c.json({ entry: await calendar.update(companyScope(c), c.get('user'), c.req.param('id'), patch) });
  });

  app.delete('/:id', writer, async (c) => {
    await calendar.remove(companyScope(c), c.get('user'), c.req.param('id'));
    return c.json({ ok: true });
  });
  return app;
}
