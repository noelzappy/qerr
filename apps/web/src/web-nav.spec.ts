// The navigation (web/src/shell/nav.ts): the five main pages, the settings menu and the Templates page's Advanced link.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createElement } from 'react';
import { MAIN, SETTINGS, isAdvancedPath, isWideSettingsPath, visibleSettings } from '../web/src/shell/nav';
import { AdvancedLink } from '../web/src/pages/Templates';
import { displayMode, displayNote, displayProblem } from '../web/src/pages/settings/brand/contrast-logic';

const labels = (admin: boolean) => visibleSettings(admin).map((s) => [s.title, s.items.map((i) => i.label)]);

describe('the main navigation', () => {
  it('holds the five pages in order, and Settings stays the shell\'s own entry', () => {
    expect(MAIN.map((i) => [i.label, i.to])).toEqual([
      ['Home', '/home'], ['Batches', '/batches'], ['Library', '/library'], ['Templates', '/templates'], ['Calendar', '/calendar'],
    ]);
    expect(MAIN.map((i) => i.label)).not.toContain('Settings');
  });
});

describe('the settings menu', () => {
  it('reads You, Brand, Organisation, Records, with no menu entry for Buffer accounts, Design references or Looks', () => {
    expect(labels(true)).toEqual([
      ['You', ['Preferences']],
      ['Brand', ['Brand and look']],
      ['Organisation', ['Company', 'Team', 'Channels', 'AI and search']],
      ['Records', ['Activity', 'Audit log']],
    ]);
    const tos = SETTINGS.flatMap((s) => s.items.map((i) => i.to));
    for (const gone of ['/settings/accounts', '/settings/references', '/settings/looks', '/settings/layouts']) expect(tos).not.toContain(gone);
    expect(tos).toContain('/activity');
  });
  it('keeps Brand and Organisation, and the audit log, from editors; Activity stays visible to them', () => {
    expect(labels(false)).toEqual([['You', ['Preferences']], ['Records', ['Activity']]]);
  });
  it('gives the look editor under Templates, Advanced the whole width', () => {
    for (const p of ['/templates/advanced', '/templates/advanced/inspiration', '/templates/advanced/mine', '/templates/advanced/mine/designs/abc']) {
      expect(isWideSettingsPath(p)).toBe(true);
      expect(isAdvancedPath(p)).toBe(true);
    }
    expect(isWideSettingsPath('/settings/brand')).toBe(false);
    expect(isAdvancedPath('/templates')).toBe(false);
    expect(isAdvancedPath('/templates/advancedx')).toBe(false);
    expect(isAdvancedPath('/settings/looks')).toBe(false);
  });
});

describe('the Templates page advanced link', () => {
  const html = (isAdmin: boolean) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AdvancedLink, { isAdmin })));
  it('points owners and admins at /templates/advanced', () => {
    expect(html(true)).toContain('href="/templates/advanced"');
  });
  it('is absent for an editor', () => {
    expect(html(false)).toBe('');
  });
});

describe('contrast for large headlines', () => {
  it('is Standard when unset or 4.5, High at 7, Custom otherwise', () => {
    expect([null, 4.5, 7, 3.2, 6].map(displayMode)).toEqual(['standard', 'standard', 'high', 'custom', 'custom']);
  });
  it('refuses a ratio outside 3 to 7 and says when it is below the standard', () => {
    expect([2.9, 7.1, Number.NaN].map(displayProblem).every(Boolean)).toBe(true);
    expect([null, 3, 4.5, 7].map(displayProblem)).toEqual(['', '', '', '']);
    expect(displayNote(3.5)).toBe('Below the standard for normal text; fine for large headlines only.');
    expect(displayNote(4.5)).toBe('');
    expect(displayNote(null)).toBe('');
  });
});
