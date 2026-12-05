// The Calendar page's pure rules: months, who may write, and the own and found entry forms.
import { describe, expect, it } from 'vitest';
import { canEdit, datedOccurrences, notInTheNextYear, REMARK_NOTE, yourMonths, emptyForm, entryBody, groupByMonth, monthLabel, validateEntry, type CalendarEntry } from '../web/src/pages/calendar/calendar-model';
import { MAIN } from '../web/src/shell/nav';

describe('suggestions by month', () => {
  it('groups by month in date order, then name', () => {
    const items = [
      { name: 'B', date: '2027-03-02' }, { name: 'A', date: '2027-03-02' }, { name: 'C', date: '2027-01-09' }, { name: 'D', date: '2027-03-30' },
    ];
    const groups = groupByMonth(items, (i) => i.date, (i) => i.name);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.name)])).toEqual([['January 2027', ['C']], ['March 2027', ['A', 'B', 'D']]]);
    expect(monthLabel('2026-12')).toBe('December 2026');
  });
  it('lays an entry out once for each occurrence', () => {
    const e = { id: 'e1', name: 'Anniversary', occurrences: [{ start: '2027-02-01', end: null }, { start: '2028-02-01', end: null }] } as unknown as CalendarEntry;
    expect(datedOccurrences([e]).map((d) => d.start)).toEqual(['2027-02-01', '2028-02-01']);
  });
});

describe('your occasions', () => {
  it('lists a marked entry of another country, so it can be removed', () => {
    const marked = { id: 'm1', origin: 'catalogue', country: 'GB', name: 'Easter', occurrences: [{ start: '2027-03-28', end: null }] } as unknown as CalendarEntry;
    const own = { id: 'o1', origin: 'own', country: null, name: 'Open day', occurrences: [{ start: '2027-03-01', end: null }] } as unknown as CalendarEntry;
    expect(yourMonths([marked, own])[0]!.items.map((d) => d.entry.id)).toEqual(['o1', 'm1']);
  });
  it('lists an entry with no date in the next year (a past own entry, a marked one) apart, so it can be removed', () => {
    const past = { id: 'p1', origin: 'own', country: null, name: 'Old launch', startDate: '2025-04-01', occurrences: [] } as unknown as CalendarEntry;
    const marked = { id: 'm2', origin: 'catalogue', country: 'GB', name: 'Bank holiday', startDate: null, occurrences: [] } as unknown as CalendarEntry;
    const dated = { id: 'o1', origin: 'own', country: null, name: 'Open day', occurrences: [{ start: '2027-03-01', end: null }] } as unknown as CalendarEntry;
    expect(yourMonths([past, marked, dated]).flatMap((m) => m.items.map((d) => d.entry.id))).toEqual(['o1']);
    expect(notInTheNextYear([past, marked, dated]).map((e) => e.id)).toEqual(['m2', 'p1']);
  });
  it('says what the server does when the country changed: remove the old entry, then mark again', () => {
    expect(REMARK_NOTE).toMatch(/stays until you remove it/);
    expect(REMARK_NOTE).toMatch(/remove it, then mark it again/i);
    expect(REMARK_NOTE).not.toMatch(/makes a new entry/);
  });
});

describe('who may change the calendar', () => {
  it('lets owners and admins write and keeps the write buttons from editors', () => {
    expect([canEdit('owner'), canEdit('admin'), canEdit('editor'), canEdit(null)]).toEqual([true, true, false, false]);
  });
  it('lists Calendar in the main menu for every member', () => {
    expect(MAIN.map((i) => i.label)).toContain('Calendar');
    expect(MAIN.find((i) => i.label === 'Calendar')?.to).toBe('/calendar');
  });
});

describe('an own entry', () => {
  const ok = { ...emptyForm(), name: 'Shop birthday', startDate: '2027-05-04' };
  it('is fine with a name and a first day', () => {
    expect(validateEntry(ok, 'own')).toEqual({});
    expect(entryBody({ ...ok, yearly: true, endDate: '2027-05-06' }, 'own')).toEqual({ origin: 'own', name: 'Shop birthday', startDate: '2027-05-04', endDate: '2027-05-06', leadDays: 7, note: '', yearly: true });
  });
  it('refuses a missing name, a false date and a last day before the first', () => {
    expect(validateEntry({ ...ok, name: ' ' }, 'own').name).toBeTruthy();
    expect(validateEntry({ ...ok, startDate: '2027-02-30' }, 'own').startDate).toBeTruthy();
    expect(validateEntry({ ...ok, endDate: '2027-05-01' }, 'own').endDate).toBe('The last day is before the first day');
    expect(validateEntry({ ...ok, endDate: '2028-06-01' }, 'own').endDate).toMatch(/at most 366 days/);
  });
  it('holds the days of notice to 0 to 60 whole days', () => {
    for (const bad of ['', '-1', '61', '2.5', 'x']) expect(validateEntry({ ...ok, leadDays: bad }, 'own').leadDays).toBeTruthy();
    expect(validateEntry({ ...ok, leadDays: '60' }, 'own')).toEqual({});
  });
});

describe('a found entry', () => {
  it('needs a web address as its source and never repeats yearly', () => {
    const f = { ...emptyForm(), name: 'Tea day', startDate: '2027-04-21', yearly: true };
    expect(validateEntry(f, 'found').sourceUrl).toBeTruthy();
    const withSource = { ...f, sourceUrl: 'https://example.org/tea' };
    expect(validateEntry(withSource, 'found')).toEqual({});
    expect(entryBody(withSource, 'found')).not.toHaveProperty('yearly');
    expect(entryBody(withSource, 'found')).toMatchObject({ origin: 'found', kind: 'observance', sourceUrl: 'https://example.org/tea' });
  });
});
