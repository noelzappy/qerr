// The company calendar (services/calendar.ts, routes/calendar.ts): the catalogue's occasions suggested and marked, own and found
// entries, yearly expansion for the checker (days), removal that rewrites the usage rules naming an entry, roles, audit and a
// second company. No AI, no Buffer, no Chrome.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { brandSettingsSchema, resetBrandState } from './services/brand-settings.js';
import { calendarFor } from './services/calendar.js';
import { forCompany } from './scope.js';
import { createTestApp, type TestApp } from './testing.js';
import { seedBatch } from './testing-batches.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); t.setNow(new Date('2026-12-05T10:00:00Z')); });

const C = '/api/calendar';
const SETTINGS = brandSettingsSchema.parse({
  name: 'Globex Garden', website: 'globex.example', tagline: 'Grow with us.', timezone: 'Europe/London', colours: { primary: '#2E7D32', accent: '#F9A825', dark: '#1B2A1E', light: '#F3F7F2' },
  headlineWeight: 500, logo: { wordmarkFrom: 0, markGap: 0 },
});
async function admin(country: string | null = 'GB') {
  const user = await t.createUser('admin');
  const api = t.api(await t.signIn(user));
  expect((await api.put('/api/settings/brand', { ...SETTINGS, country })).status).toBe(200);
  return { user, api };
}
const audits = async (action: string) => t.db.auditLog.findMany({ where: { action }, orderBy: { at: 'asc' } });
const own = { origin: 'own', name: 'Open day', startDate: '2026-01-03', yearly: true, leadDays: 7, note: 'Doors open at ten.' };

// The app's deps with a client whose first read of `model` runs `meanwhile` on another connection (outside the request's
// transaction), after the read and before the code that read it writes: a change landing between the two.
function interleaved(model: 'usageRule' | 'calendarEntry', op: 'findMany' | 'findFirst', meanwhile: () => Promise<unknown>) {
  let pending = true;
  const hook = async ({ args, query }: { args: unknown; query: (a: unknown) => Promise<unknown> }) => {
    const got = await query(args);
    if (pending) { pending = false; await meanwhile(); }
    return got;
  };
  const prisma = t.prisma.$extends({ query: { [model]: { [op]: hook } } as never });
  return { ...t.deps, prisma: prisma as unknown as typeof t.prisma };
}

describe('the company calendar', () => {
  it('suggests the catalogue for the brand\'s country, none of it marked by default', async () => {
    const { api } = await admin('GB');
    const res = await api.get(`${C}/suggestions?from=2026-12-01&to=2026-12-31`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ country: 'GB', covered: true });
    const christmas = res.body.suggestions.find((s: { catalogueId: string }) => s.catalogueId === 'christmas');
    expect(christmas).toMatchObject({ name: 'Christmas Day', date: '2026-12-25', kind: 'holiday', marked: false, entryId: null });
    expect(res.body.suggestions.every((s: { marked: boolean }) => s.marked === false)).toBe(true);
    expect(await t.db.calendarEntry.count()).toBe(0);
    expect((await api.get(C)).body.entries).toEqual([]);
    // a range is needed, real, in order and at most 400 days
    expect((await api.get(`${C}/suggestions`)).status).toBe(400);
    expect((await api.get(`${C}/suggestions?from=2026-12-31&to=2026-12-01`)).status).toBe(400);
    expect((await api.get(`${C}/suggestions?from=2026-02-30&to=2026-03-01`)).status).toBe(400);
    expect((await api.get(`${C}/suggestions?from=2026-01-01&to=2027-03-01`)).status).toBe(400);
    expect((await api.get(`${C}?from=2026-01-01`)).status).toBe(400);
  });

  it('marks an occasion once, however often it is marked, and audits it once', async () => {
    const { api } = await admin('GB');
    const first = await api.post(`${C}/mark`, { catalogueId: 'christmas' });
    expect(first.status).toBe(201);
    expect(first.body.entry).toMatchObject({ origin: 'catalogue', catalogueId: 'christmas', country: 'GB', name: 'Christmas Day', kind: 'holiday', leadDays: 7, startDate: null });
    // its occurrences in the next year from today (5 December 2026)
    expect(first.body.entry.occurrences).toEqual([{ start: '2026-12-25', end: null }]);
    const again = await api.post(`${C}/mark`, { catalogueId: 'christmas' });
    expect(again.status).toBe(200);
    expect(again.body.entry.id).toBe(first.body.entry.id);
    expect(await t.db.calendarEntry.count()).toBe(1);
    expect((await audits('calendar.mark')).map((a) => a.entityId)).toEqual([first.body.entry.id]);
    const sugg = await api.get(`${C}/suggestions?from=2026-12-01&to=2026-12-31`);
    expect(sugg.body.suggestions.find((s: { catalogueId: string }) => s.catalogueId === 'christmas')).toMatchObject({ marked: true, entryId: first.body.entry.id });
    // an id the country's calendar does not hold, or not an id at all
    expect((await api.post(`${C}/mark`, { catalogueId: 'thanksgiving' })).status).toBe(400);
    expect((await api.post(`${C}/mark`, { catalogueId: 'Christmas Day' })).status).toBe(400);
    expect((await api.post(`${C}/mark`, { catalogueId: 'christmas', companyId: 'x' })).status).toBe(400);
  });

  it('works a catalogue entry\'s dates out with the country it was marked for', async () => {
    const { api } = await admin('GB');
    const boxing = (await api.post(`${C}/mark`, { catalogueId: 'boxing-day' })).body.entry;
    // 26 December 2027 is a Sunday: the bank holiday moves to Tuesday 28 (Christmas takes Monday 27)
    expect((await api.get(`${C}?from=2027-12-01&to=2027-12-31`)).body.entries[0].occurrences).toEqual([{ start: '2027-12-26', end: '2027-12-28' }]);
    // the brand moves to the US, which has no Boxing Day: the entry keeps the country it was marked for
    expect((await api.put('/api/settings/brand', { ...SETTINGS, country: 'US' })).status).toBe(200);
    const days = await calendarFor(t.deps).days(t.scope, [boxing.id], [2027]);
    expect(days.get(boxing.id)!.occurrences.map((o) => o.start)).toEqual(['2026-12-26', '2027-12-26', '2028-12-26']);
  });

  it('expands an own yearly entry into every year from its first, and gives the checker the years either side', async () => {
    const { api } = await admin();
    const made = await api.post(C, own);
    expect(made.status).toBe(201);
    expect(made.body.entry).toMatchObject({ origin: 'own', kind: 'own', name: 'Open day', yearly: true, startDate: '2026-01-03', endDate: null, note: 'Doors open at ten.' });
    const id = made.body.entry.id;
    expect((await api.get(`${C}?from=2026-01-01&to=2026-01-31`)).body.entries[0].occurrences).toEqual([{ start: '2026-01-03', end: null }]);
    expect((await api.get(`${C}?from=2026-12-01&to=2027-01-31`)).body.entries[0].occurrences).toEqual([{ start: '2027-01-03', end: null }]);
    expect((await api.get(`${C}?from=2027-12-01&to=2028-01-31`)).body.entries[0].occurrences).toEqual([{ start: '2028-01-03', end: null }]);
    // a post on 29 December 2026 looks at 2026: the entry of 3 January 2027 is there, within its 7 lead days
    const days = await calendarFor(t.deps).days(t.scope, [id], [2026]);
    expect(days.get(id)).toEqual({ id, name: 'Open day', kind: 'own', leadDays: 7, occurrences: [{ start: '2026-01-03', end: null }, { start: '2027-01-03', end: null }] });
    // a yearly range keeps its length; 29 February falls on 28 February in other years
    const fair = (await api.post(C, { origin: 'own', name: 'Leap fair', startDate: '2028-02-29', endDate: '2028-03-02', yearly: true })).body.entry;
    expect((await calendarFor(t.deps).days(t.scope, [fair.id], [2029])).get(fair.id)!.occurrences).toEqual([
      { start: '2028-02-29', end: '2028-03-02' }, { start: '2029-02-28', end: '2029-03-02' }, { start: '2030-02-28', end: '2030-03-02' },
    ]);
    // a one-off entry has its one occurrence, whatever the year; the whole calendar is given when no ids are named
    const once = (await api.post(C, { origin: 'own', name: 'Launch', startDate: '2027-05-10' })).body.entry;
    const all = await calendarFor(t.deps).days(t.scope, undefined, [2030]);
    expect(all.get(once.id)!.occurrences).toEqual([{ start: '2027-05-10', end: null }]);
    expect([...all.keys()].sort()).toEqual([id, fair.id, once.id].sort());
    // a named id that is not the company's is left out (the checker then refuses: fail closed)
    expect((await calendarFor(t.deps).days(t.scope, ['00000000-0000-4000-8000-000000000000', 'nonsense'])).size).toBe(0);
    expect(await audits('calendar.create')).toHaveLength(3);
  });

  it('adds an occasion found on the web with its source, and holds every field to its limits', async () => {
    const { api } = await admin();
    const found = { origin: 'found', name: 'Winter Lights', kind: 'observance', startDate: '2026-12-04', endDate: '2026-12-14', sourceUrl: 'https://example.org/lights', note: 'Lights across the city.' };
    const made = await api.post(C, found);
    expect(made.status).toBe(201);
    expect(made.body.entry).toMatchObject({ origin: 'found', kind: 'observance', yearly: false, sourceUrl: 'https://example.org/lights', occurrences: [{ start: '2026-12-04', end: '2026-12-14' }] });
    const bad = [
      { ...found, sourceUrl: undefined },
      { ...found, sourceUrl: 'javascript:alert(1)' },
      { ...found, sourceUrl: `https://example.org/${'x'.repeat(600)}` },
      { ...found, kind: 'own' },
      { ...found, yearly: true },
      { ...own, name: 'x'.repeat(81) },
      { ...own, name: 'Two\nlines' },
      { ...own, note: 'x'.repeat(301) },
      { ...own, leadDays: 61 },
      { ...own, leadDays: -1 },
      { ...own, startDate: '2026-02-30' },
      { ...own, endDate: '2026-01-02' },
      { ...own, endDate: '2027-01-04' },
      { ...own, kind: 'holiday' },
      { origin: 'catalogue', name: 'Mine', startDate: '2026-01-01' },
    ];
    for (const body of bad) expect((await api.post(C, body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect((await api.post(C, { ...own, name: 'x'.repeat(80), note: 'x'.repeat(300), leadDays: 60 })).status).toBe(201);
  });

  it('lets each origin change only what it owns, and audits the change with its before and after', async () => {
    const { api } = await admin();
    const xmas = (await api.post(`${C}/mark`, { catalogueId: 'christmas' })).body.entry;
    const mine = (await api.post(C, own)).body.entry;
    expect((await api.patch(`${C}/${xmas.id}`, { leadDays: 14, note: 'Our quiet week.' })).body.entry).toMatchObject({ leadDays: 14, note: 'Our quiet week.', name: 'Christmas Day' });
    expect((await api.patch(`${C}/${xmas.id}`, { name: 'Xmas' })).status).toBe(400);
    expect((await api.patch(`${C}/${xmas.id}`, { startDate: '2026-12-20' })).status).toBe(400);
    expect((await api.patch(`${C}/${mine.id}`, { yearly: false, endDate: '2026-01-05' })).body.entry).toMatchObject({ yearly: false, endDate: '2026-01-05' });
    expect((await api.patch(`${C}/${mine.id}`, { endDate: '2025-12-31' })).status).toBe(400);
    expect((await api.patch(`${C}/${mine.id}`, { sourceUrl: 'https://example.org' })).status).toBe(400);
    expect((await api.patch(`${C}/${mine.id}`, { leadDays: 61 })).status).toBe(400);
    expect((await api.patch(`${C}/${mine.id}`, { companyId: 'x' })).status).toBe(400);
    const updates = await audits('calendar.update');
    expect(updates).toHaveLength(2);
    expect(updates[0]!.detail).toMatchObject({ fields: ['leadDays', 'note'], before: { leadDays: 7, note: '' }, after: { leadDays: 14, note: 'Our quiet week.' } });
    expect((await api.get(`${C}/${mine.id}`)).body.entry).toMatchObject({ id: mine.id, endDate: '2026-01-05' });
  });

  it('removing an entry takes it out of the rules that name it and unlinks its posts', async () => {
    const { user, api } = await admin();
    const xmas = (await api.post(`${C}/mark`, { catalogueId: 'christmas' })).body.entry;
    const mine = (await api.post(C, own)).body.entry;
    const fact = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Seed round', body: 'We raised a seed round.', status: 'confirmed', rule: { create: { when: 'occasions', calendarEntryIds: [xmas.id, mine.id], minGapDays: 30 } } } });
    const photo = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'photo', title: 'Team at the desk', status: 'confirmed', rule: { create: { when: 'occasions', calendarEntryIds: [mine.id], occasionKinds: ['own'], minGapDays: 30 } } } });
    const batch = await seedBatch(t, user, { posts: [{ key: 'a', images: [] }, { key: 'b', images: [] }] });
    await t.db.post.update({ where: { id: batch.posts[0]!.id }, data: { calendarEntryId: mine.id } });

    expect((await api.delete(`${C}/${mine.id}`)).status).toBe(200);
    expect(await t.db.calendarEntry.findFirst({ where: { id: mine.id } })).toBeNull();
    expect((await t.db.usageRule.findFirstOrThrow({ where: { vaultItemId: fact.id } })).calendarEntryIds).toEqual([xmas.id]);
    expect((await t.db.usageRule.findFirstOrThrow({ where: { vaultItemId: photo.id } })).calendarEntryIds).toEqual([]);
    expect((await t.db.post.findFirstOrThrow({ where: { id: batch.posts[0]!.id } })).calendarEntryId).toBeNull();
    const ruleAudits = await audits('rule.update');
    expect(ruleAudits).toHaveLength(2);
    expect(ruleAudits.map((a) => a.detail)).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: 'fact', targetId: fact.id, before: { calendarEntryIds: [xmas.id, mine.id] }, after: { calendarEntryIds: [xmas.id] } }),
      expect.objectContaining({ target: 'picture', targetId: photo.id, before: { calendarEntryIds: [mine.id] }, after: { calendarEntryIds: [] } }),
    ]));
    expect((await audits('calendar.delete'))[0]!.detail).toMatchObject({ name: 'Open day', rules: 2, posts: 1 });

    // Christmas is now the fact's only occasion, and the rule names no kind: removing it is refused, and nothing changes
    const refused = await api.delete(`${C}/${xmas.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/only occasion of the usage rule of fact "Seed round"/);
    expect(await t.db.calendarEntry.findFirst({ where: { id: xmas.id } })).not.toBeNull();
    expect((await t.db.usageRule.findFirstOrThrow({ where: { vaultItemId: fact.id } })).calendarEntryIds).toEqual([xmas.id]);
    expect(await audits('calendar.delete')).toHaveLength(1);
  });

  it('is read by every member and changed only by owners and admins', async () => {
    const { api } = await admin();
    const entry = (await api.post(C, own)).body.entry;
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    expect((await editor.get(C)).status).toBe(200);
    expect((await editor.get(`${C}/${entry.id}`)).status).toBe(200);
    expect((await editor.get(`${C}/suggestions?from=2026-12-01&to=2026-12-31`)).status).toBe(200);
    expect((await editor.post(`${C}/mark`, { catalogueId: 'christmas' })).status).toBe(403);
    expect((await editor.post(C, own)).status).toBe(403);
    expect((await editor.patch(`${C}/${entry.id}`, { name: 'Taken' })).status).toBe(403);
    expect((await editor.delete(`${C}/${entry.id}`)).status).toBe(403);
    const owner = t.api(await t.signIn(await t.createUser('owner')));
    expect((await owner.patch(`${C}/${entry.id}`, { name: 'Our open day' })).status).toBe(200);
    expect(await t.db.calendarEntry.count()).toBe(1);
  });

  it('answers another company\'s entry as a missing one, and never lists it', async () => {
    const { api } = await admin();
    const ours = (await api.post(C, own)).body.entry;
    const other = await t.makeCompany({ ownerEmail: 'owner-b@example.test', name: 'Company B' });
    const theirApi = t.api(await t.asMember(other.owner!, other));
    const theirs = (await theirApi.post(C, { ...own, name: 'Their day' })).body.entry;
    const missing = '00000000-0000-4000-8000-000000000000';
    for (const [method, call] of [
      ['GET', (id: string) => api.get(`${C}/${id}`)],
      ['PATCH', (id: string) => api.patch(`${C}/${id}`, { name: 'Taken' })],
      ['DELETE', (id: string) => api.delete(`${C}/${id}`)],
    ] as const) {
      const res = await call(theirs.id);
      expect(res.status, method).toBe(404);
      expect(res.body.error).toBe((await call(missing)).body.error);
    }
    expect((await api.get(C)).body.entries.map((e: { id: string }) => e.id)).toEqual([ours.id]);
    expect((await calendarFor(t.deps).days(t.scope, [theirs.id])).size).toBe(0);
    expect(await forCompany(t.prisma, other.id).calendarEntry.findFirst({ where: { id: theirs.id } })).toMatchObject({ name: 'Their day' });
  });

  it('refuses a company that is not active', async () => {
    const waiting = await t.makeCompany({ status: 'waiting' });
    const w = await t.createUser('owner', { company: waiting });
    const api = t.api(await t.asMember(w, waiting));
    expect((await api.get(C)).status).toBe(403);
    expect((await api.post(C, own)).status).toBe(403);
  });

  it('never overwrites a rule changed between reading it and rewriting it', async () => {
    const { user } = await admin();
    const api = t.api(await t.signIn(user));
    const xmas = (await api.post(`${C}/mark`, { catalogueId: 'christmas' })).body.entry;
    const other = (await api.post(C, own)).body.entry;
    const fact = await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'Seed round', body: 'We raised.', status: 'confirmed', rule: { create: { when: 'occasions', calendarEntryIds: [xmas.id], occasionKinds: ['holiday'], minGapDays: 30 } } } });
    const ruleOf = () => t.db.usageRule.findFirstOrThrow({ where: { vaultItemId: fact.id } });
    const actor = { id: user.id, email: user.email };

    // A: the read sees a kind, so removing Christmas would leave the rule valid; meanwhile a save drops the kind (valid: Christmas
    // is still named). Rewriting from the read would store "occasions" with no entry and no kind.
    const dropKind = interleaved('usageRule', 'findMany', () => t.db.usageRule.updateMany({ where: { vaultItemId: fact.id }, data: { occasionKinds: [] } }));
    await expect(calendarFor(dropKind).remove(t.scope, actor, xmas.id)).rejects.toMatchObject({ status: 409 });
    expect(await ruleOf()).toMatchObject({ when: 'occasions', calendarEntryIds: [xmas.id], occasionKinds: [] });
    expect(await t.db.calendarEntry.findFirst({ where: { id: xmas.id } })).not.toBeNull();

    // B: meanwhile a save adds another entry; rewriting from the read would lose it
    const addOne = interleaved('usageRule', 'findMany', () => t.db.usageRule.updateMany({ where: { vaultItemId: fact.id }, data: { calendarEntryIds: [xmas.id, other.id], occasionKinds: ['holiday'] } }));
    await expect(calendarFor(addOne).remove(t.scope, actor, xmas.id)).rejects.toMatchObject({ status: 409 });
    expect((await ruleOf()).calendarEntryIds).toEqual([xmas.id, other.id]);
    expect(await audits('rule.update')).toHaveLength(0);
    expect(await audits('calendar.delete')).toHaveLength(0);

    // tried again with nothing in between, it goes through and keeps the other entry
    await calendarFor(t.deps).remove(t.scope, actor, xmas.id);
    expect((await ruleOf()).calendarEntryIds).toEqual([other.id]);
    expect((await audits('rule.update'))[0]!.detail).toMatchObject({ before: { calendarEntryIds: [xmas.id, other.id] }, after: { calendarEntryIds: [other.id] } });
  });

  it('marking the same occasion twice at once keeps one entry and one audit', async () => {
    const { user, api } = await admin();
    const both = await Promise.all([api.post(`${C}/mark`, { catalogueId: 'christmas' }), api.post(`${C}/mark`, { catalogueId: 'christmas' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]!.body.entry.id).toBe(both[1]!.body.entry.id);
    // the other request's entry lands after this one found none: its own create meets the unique key, and it returns that entry
    const actor = { id: user.id, email: user.email };
    const racing = interleaved('calendarEntry', 'findFirst', () => calendarFor(t.deps).mark(t.scope, actor, 'boxing-day'));
    const late = await calendarFor(racing).mark(t.scope, actor, 'boxing-day');
    expect(late.created).toBe(false);
    expect(await t.db.calendarEntry.count({ where: { catalogueId: 'boxing-day' } })).toBe(1);
    expect(late.entry.id).toBe((await t.db.calendarEntry.findFirstOrThrow({ where: { catalogueId: 'boxing-day' } })).id);
    expect(await audits('calendar.mark')).toHaveLength(2);
  });

  it('counts an occasion as marked only for the country it was marked for', async () => {
    const { api } = await admin('GB');
    const xmas = (await api.post(`${C}/mark`, { catalogueId: 'christmas' })).body.entry;
    expect((await api.put('/api/settings/brand', { ...SETTINGS, country: 'IE' })).status).toBe(200);
    const sugg = await api.get(`${C}/suggestions?from=2026-12-01&to=2026-12-31`);
    expect(sugg.body.suggestions.find((s: { catalogueId: string }) => s.catalogueId === 'christmas')).toMatchObject({ marked: false, entryId: null });
    const again = await api.post(`${C}/mark`, { catalogueId: 'christmas' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/marked for GB/);
    expect((await api.get(`${C}/${xmas.id}`)).body.entry.country).toBe('GB');
  });

  it('refuses control characters, and treats an empty change as no change', async () => {
    const { api } = await admin();
    for (const body of [
      { ...own, name: 'Open\u0000day' },
      { ...own, note: 'Bell\u0007' },
      { origin: 'found', name: 'Fair', kind: 'observance', startDate: '2026-12-04', sourceUrl: 'https://example.org/a\u0000b' },
    ]) expect((await api.post(C, body)).status, JSON.stringify(body)).toBe(400);
    // a note is free text: two lines and a tab are kept, a NUL is refused
    const twoLines = await api.post(C, { ...own, name: 'Notes', note: 'Doors open at ten.\r\nBring\ta friend.' });
    expect(twoLines.status).toBe(201);
    expect(twoLines.body.entry.note).toBe('Doors open at ten.\r\nBring\ta friend.');
    expect((await api.post(C, { ...own, note: 'Doors\u0000open' })).status).toBe(400);
    const entry = (await api.post(C, own)).body.entry;
    const same = await api.patch(`${C}/${entry.id}`, {});
    expect(same.status).toBe(200);
    expect(same.body.entry).toMatchObject({ id: entry.id, name: 'Open day', updatedAt: entry.updatedAt });
    expect(await audits('calendar.update')).toHaveLength(0);
  });

  it('removing an entry locks it before reading the rules that name it', async () => {
    const { user, api } = await admin();
    const entry = (await api.post(C, own)).body.entry;
    // another transaction (a rule save) holds the entry FOR SHARE
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const taken = new Promise<void>((r) => { locked = r; });
    const holder = t.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM calendar_entries WHERE id = ${entry.id} FOR SHARE`;
      locked();
      await held;
    }, { timeout: 20_000 });
    await taken;
    let readRules = false;
    let done = false;
    const watched = interleaved('usageRule', 'findMany', async () => { readRules = true; });
    const removing = calendarFor(watched).remove(t.scope, { id: user.id, email: user.email }, entry.id).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 400));
    // waiting on the lock, before it has read a single rule
    expect(done).toBe(false);
    expect(readRules).toBe(false);
    release();
    await holder;
    await removing;
    expect(done && readRules).toBe(true);
    expect(await t.db.calendarEntry.findFirst({ where: { id: entry.id } })).toBeNull();
  });
});
