// The usage rule's form (pages/library/rule-form.ts): every rule shape round-trips through the form and back to the request body,
// what a chosen "when" does not use is cleared, and the plain-words helpers say what a rule does.
import { describe, expect, it } from 'vitest';
import { describeRule, fromForm, placementsAfter, ruleBadges, sameRule, toForm, type UsageRuleBody } from '../web/src/pages/library/rule-form';

const ID = '3f2a8c1e-0000-4000-8000-000000000001';
const rule = (over: Partial<UsageRuleBody> = {}): UsageRuleBody => ({
  when: 'always', windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [], maxUses: null, minGapDays: 30, maxPerBatch: null, networks: [], ...over,
});

describe('rule form round trips', () => {
  const shapes: Array<[string, UsageRuleBody, 'fact' | 'picture' | 'template']> = [
    ['always, defaults', rule(), 'fact'],
    ['a window with both days', rule({ when: 'window', windowFrom: '2026-12-01', windowUntil: '2026-12-31' }), 'fact'],
    ['a window with only its last day', rule({ when: 'window', windowUntil: '2026-12-31' }), 'picture'],
    ['occasions by entry and by kind', rule({ when: 'occasions', calendarEntryIds: [ID], occasionKinds: ['holiday', 'own'] }), 'picture'],
    ['once, on two networks', rule({ maxUses: 1, minGapDays: 0, networks: ['instagram', 'linkedin'] }), 'fact'],
    ['a template with a batch limit', rule({ minGapDays: 0, maxPerBatch: 3, maxUses: 20 }), 'template'],
  ];
  for (const [name, r, target] of shapes) {
    it(name, () => {
      const body = fromForm(toForm(r, target), target);
      const { maxPerBatch, ...rest } = r;
      expect(body).toMatchObject(target === 'template' ? r : rest);
      expect('maxPerBatch' in body).toBe(target === 'template');
    });
  }

  it('starts a missing rule from the target default', () => {
    expect(toForm(null, 'fact')).toMatchObject({ when: 'always', minGapDays: '30', maxUses: '' });
    expect(toForm(null, 'template').minGapDays).toBe('0');
  });

  it('clears what the chosen "when" does not use', () => {
    const f = { ...toForm(rule({ when: 'occasions', calendarEntryIds: [ID] }), 'fact'), when: 'always' as const, windowFrom: '2026-01-01' };
    expect(fromForm(f, 'fact')).toMatchObject({ when: 'always', windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [] });
    const w = { ...toForm(rule(), 'fact'), when: 'window' as const, calendarEntryIds: [ID], windowFrom: '2026-01-01' };
    expect(fromForm(w, 'fact')).toMatchObject({ windowFrom: '2026-01-01', windowUntil: null, calendarEntryIds: [] });
  });

  it('sends a blank limit as no limit and a non-number as typed, so the server names the problem', () => {
    const f = { ...toForm(rule(), 'fact'), maxUses: ' ', minGapDays: 'soon' };
    expect(fromForm(f, 'fact')).toMatchObject({ maxUses: null, minGapDays: 'soon' });
    expect(sameRule(toForm(rule(), 'fact'), toForm(rule(), 'fact'))).toBe(true);
    expect(sameRule(toForm(rule(), 'fact'), f)).toBe(false);
  });
});

describe('plain words', () => {
  it('switches a placement on and off in the choices\' order', () => {
    expect(placementsAfter(['main', 'background'], 'main', false)).toEqual(['background']);
    expect(placementsAfter(['background'], 'main', true)).toEqual(['main', 'background']);
    expect(placementsAfter([], 'element', true)).toEqual(['element']);
  });

  it('describes a rule, naming the calendar entries it lists', () => {
    const lines = describeRule(rule({ when: 'occasions', calendarEntryIds: [ID], occasionKinds: ['season'], maxUses: 1, minGapDays: 7, networks: ['x'] }), 'picture', [{ id: ID, name: 'Eid' }]);
    expect(lines).toEqual(['Only for posts about Eid and any of seasons.', 'Used once, then not again.', 'At least 7 days between uses.', 'Only on X.']);
    expect(describeRule(null, 'fact')[0]).toMatch(/No rule is stored/);
    expect(describeRule(rule({ when: 'window', windowFrom: '2026-12-01' }), 'fact')[0]).toBe('May be used from 1 Dec 2026.');
  });

  it('badges only what limits an item', () => {
    expect(ruleBadges(rule())).toEqual([]);
    expect(ruleBadges(rule({ maxUses: 1 }))).toEqual(['once']);
    expect(ruleBadges(rule({ when: 'occasions', calendarEntryIds: [ID] }), ['main'])).toEqual(['occasion only']);
    expect(ruleBadges(rule(), ['background'])).toEqual(['background only']);
    expect(ruleBadges(rule(), ['main', 'background'])).toEqual([]);
  });
});
