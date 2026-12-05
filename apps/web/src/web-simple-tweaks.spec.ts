// The simple tweaks of a look (web/src/pages/templates/simple-tweaks.ts): which brand colours changed, which designs may be switched
// off, and a look's designs by kind.
import { describe, expect, it } from 'vitest';
import { canSwitchOff, changedRoles, designsByKind } from '../web/src/pages/templates/simple-tweaks';

const saved = { primary: '#2F6B5A', accent: '#FFB300', dark: '#14213D', light: '#F5F7FB' };

describe('the brand colours by role', () => {
  it('counts only the roles that differ, whatever the case', () => {
    expect(changedRoles(saved, { ...saved })).toEqual([]);
    expect(changedRoles(saved, { ...saved, primary: '#2f6b5a' })).toEqual([]);
    expect(changedRoles(saved, { ...saved, accent: '#E8B04B', light: '#FFFFFF' })).toEqual(['accent', 'light']);
  });
  it('never counts a value that is not #RRGGBB as a change to save', () => {
    expect(changedRoles(saved, { ...saved, dark: 'red' })).toEqual([]);
  });
});

describe('which designs are on', () => {
  const comps = [{ id: 'a', enabled: true }, { id: 'b', enabled: false }, { id: 'c', enabled: true }];
  it('lets any design off while another stays on', () => {
    expect(canSwitchOff(comps, 'a')).toBe(true);
    expect(canSwitchOff(comps, 'b')).toBe(true);
  });
  it('keeps the last design on, as the server does', () => {
    expect(canSwitchOff([{ id: 'a', enabled: true }, { id: 'b', enabled: false }], 'a')).toBe(false);
  });
  it('lists the designs by kind in the catalogue\'s order, then by position, unknown kinds last', () => {
    const list = [
      { id: '1', kind: 'quote', position: 1 }, { id: '2', kind: 'statement', position: 0 }, { id: '3', kind: 'quote', position: 0 }, { id: '4', kind: 'odd', position: 0 },
    ];
    expect(designsByKind(list, ['statement', 'figure', 'quote']).map((g) => [g.kind, g.designs.map((d) => d.id)])).toEqual([['statement', ['2']], ['quote', ['3', '1']], ['odd', ['4']]]);
  });
});
