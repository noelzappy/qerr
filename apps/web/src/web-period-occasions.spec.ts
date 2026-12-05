// "This period" in Draft with AI (period-occasions.ts) and the batch's seasonal and tool notes (ai-draft-note.ts).
import { describe, expect, it } from 'vitest';
import { addWeb, chipDate, chosenForBrief, foundEntryBody, fromPeriod, mergePeriod, onCalendar, removeChip, toggle, type PeriodOccasion } from '../web/src/pages/batches/period-occasions';
import { seasonalLines, toolLines } from '../web/src/lib/ai-draft-note';

const FAIR = '11111111-1111-4111-8111-111111111111';
const XMAS = '22222222-2222-4222-8222-222222222222';
const PERIOD: PeriodOccasion[] = [
  { marked: true, entryId: FAIR, origin: 'own', name: 'Our winter fair', kind: 'own', note: 'In the square.', date: '2026-12-12' },
  { marked: false, entryId: null, catalogueId: 'christmas', name: 'Christmas Day', date: '2026-12-25', kind: 'holiday', note: 'A public holiday.' },
  { marked: false, entryId: null, catalogueId: 'winter', name: 'Winter', date: '2026-12-01', end: '2027-02-28', kind: 'season', note: 'Short days.' },
];
const DEC = { from: '2026-12-01', to: '2026-12-31' };

describe('this period: the calendar\'s occasions as chips', () => {
  it('ticks the marked entries by default; a suggestion cannot be ticked; the brief gets the ticked entries\' ids', () => {
    let chips = fromPeriod(PERIOD);
    expect(chips.map((c) => [c.origin, c.ticked])).toEqual([['calendar', true], ['suggestion', false], ['suggestion', false]]);
    expect(toggle(chips, 'cat:christmas')).toEqual(chips);
    expect(chosenForBrief(chips)).toEqual({ calendarEntryIds: [FAIR] });
    chips = toggle(chips, `entry:${FAIR}`);
    // unticking every entry sends none, rather than leaving the server to take them all
    expect(chosenForBrief(chips)).toEqual({ calendarEntryIds: [] });
    expect(chosenForBrief(fromPeriod(PERIOD.slice(1)))).toEqual({});
  });

  it('marks a suggestion on the calendar: it becomes the entry\'s chip, ticked, in its place', () => {
    const chips = onCalendar(fromPeriod(PERIOD), 'cat:christmas', { id: XMAS, name: 'Christmas Day', kind: 'holiday', note: 'A public holiday.', occurrences: [{ start: '2025-12-25', end: null }, { start: '2026-12-25', end: null }] }, DEC);
    expect(chips.map((c) => c.key)).toEqual([`entry:${FAIR}`, `entry:${XMAS}`, 'cat:winter']);
    expect(chips[1]).toMatchObject({ origin: 'calendar', entryId: XMAS, date: '2026-12-25', ticked: true });
    expect(chosenForBrief(chips)).toEqual({ calendarEntryIds: [FAIR, XMAS] });
  });

  it('adds web finds unticked, with their source; a ticked one goes as context, and "add to calendar" turns it into an entry', () => {
    let chips = addWeb(fromPeriod(PERIOD), [
      { name: 'Winter Lights', date: '2026-12-04', kind: 'observance', note: 'Lights.', source: 'https://visit.example/' },
      { name: 'Christmas Day', date: '2026-12-25', kind: 'observance', note: 'Again.', source: 'https://x.example/' },
    ]);
    const web = chips.filter((c) => c.origin === 'web');
    expect(web).toEqual([expect.objectContaining({ key: 'web:winter lights', name: 'Winter Lights', ticked: false, source: 'https://visit.example/' })]);
    chips = toggle(chips, 'web:winter lights');
    expect(chosenForBrief(chips)).toEqual({ calendarEntryIds: [FAIR], occasions: [{ name: 'Winter Lights', date: '2026-12-04', kind: 'observance', note: 'Lights.', source: 'https://visit.example/' }] });
    expect(foundEntryBody(web[0]!)).toEqual({ origin: 'found', name: 'Winter Lights', kind: 'observance', startDate: '2026-12-04', note: 'Lights.', sourceUrl: 'https://visit.example/' });
    const added = onCalendar(chips, 'web:winter lights', { id: XMAS, name: 'Winter Lights', kind: 'observance', note: 'Lights.', occurrences: [{ start: '2026-12-04', end: null }] }, DEC);
    expect(added.filter((c) => c.origin === 'web')).toEqual([]);
    expect(chosenForBrief(added)).toEqual({ calendarEntryIds: [FAIR, XMAS] });
    // only a web find is removed by hand
    expect(removeChip(chips, 'web:winter lights').map((c) => c.key)).toEqual([`entry:${FAIR}`, 'cat:christmas', 'cat:winter']);
    expect(removeChip(chips, `entry:${FAIR}`)).toHaveLength(chips.length);
  });

  it('keeps the person\'s ticks and the web finds still in the period when the dates change', () => {
    let chips = addWeb(fromPeriod(PERIOD), [{ name: 'Winter Lights', date: '2026-12-04', kind: 'observance', note: 'Lights.', source: 'https://visit.example/' }]);
    chips = toggle(toggle(chips, 'web:winter lights'), `entry:${FAIR}`);
    const next = mergePeriod(chips, [...PERIOD, { marked: true, entryId: XMAS, origin: 'catalogue', name: "New Year's Eve", date: '2026-12-31', kind: 'observance', note: 'x' }], DEC);
    expect(next.map((c) => [c.name, c.ticked])).toEqual([['Our winter fair', false], ['Christmas Day', false], ['Winter', false], ["New Year's Eve", true], ['Winter Lights', true]]);
    expect(mergePeriod(chips, [], { from: '2027-01-01', to: '2027-01-31' })).toEqual([]);
    expect(chipDate({ date: '2026-12-25' })).toBe('25 Dec');
    expect(chipDate({ date: '2026-12-01', end: '2027-02-28' })).toBe('1 Dec – 28 Feb');
  });
});

describe('the batch\'s seasonal note', () => {
  it('lists each occasion with its date and the posts planned around it; the tools say what they searched and found', () => {
    const notes = {
      seasonal: { occasions: [{ name: 'Christmas Day', date: '2026-12-25' }, { name: 'Winter Lights', date: '2026-12-04', end: '2026-12-31', source: 'https://visit.example/' }], used: [{ postId: '01-xmas', occasion: 'Christmas Day' }] },
      tools: { searches: [{ tool: 'search_facts', query: 'savings day', results: 1 }, { tool: 'search_web', query: 'events', results: 3 }], foundOnTheWeb: [{ title: 'Market', sourceUrl: 'https://news.example/', citedBy: ['02-market'] }] },
    };
    expect(seasonalLines(notes)).toEqual(['Christmas Day (25 Dec): 01-xmas', 'Winter Lights (4 Dec – 31 Dec), from the web: no post']);
    expect(toolLines(notes)).toEqual(['Searched the facts once and the web once: "savings day", "events"', 'Found on the web, waiting in Facts to be confirmed: Market (https://news.example/), used by 02-market']);
    expect(seasonalLines({})).toEqual([]);
    expect(toolLines({})).toEqual([]);
  });
});
