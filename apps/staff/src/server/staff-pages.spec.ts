// The staff pages: what the Companies page lists and asks, and the look it shares with the company app (Inter, served from the
// engine's own font files, never a font host).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { companyConfirmation, otherCompanies, waitlistConfirmation } from '../../web/src/companies-view.js';
import { runProgressText } from '../../web/src/pack-run-view.js';
import { staffChanges, staffConfirmation } from '../../web/src/staff-view.js';
import { staffRoot } from './static.js';

describe('the Companies page', () => {
  it('lists a waiting company once: in the waiting table, not again under all companies', () => {
    const rows = [{ id: 'w', status: 'waiting' }, { id: 'a', status: 'active' }, { id: 'd', status: 'disabled' }, { id: 'x', status: 'declined' }];
    expect(otherCompanies(rows).map((r) => r.id)).toEqual(['a', 'd', 'x']);
  });

  it('asks in the page before a change, naming the company, and marks the ones that take something away', () => {
    expect(companyConfirmation('approve', 'Kettleworks')).toEqual({ question: expect.stringContaining('Approve Kettleworks?'), confirmLabel: 'Yes, approve', danger: false });
    expect(companyConfirmation('disable', 'Kettleworks').danger).toBe(true);
    expect(companyConfirmation('decline', 'Kettleworks').danger).toBe(true);
    expect(waitlistConfirmation(false).danger).toBe(true);
    const page = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'pages', 'Companies.tsx'), 'utf8');
    expect(page).not.toMatch(/window\.confirm|\bconfirm\(/);
  });
});

describe('the Staff page', () => {
  it('offers an admin a role change for every account, and disabling every enabled account but their own', () => {
    expect(staffChanges({ id: 'me', role: 'admin', disabled: false }, 'me')).toEqual(['make-member']);
    expect(staffChanges({ id: 'a', role: 'admin', disabled: false }, 'me')).toEqual(['make-member', 'disable']);
    expect(staffChanges({ id: 'm', role: 'member', disabled: true }, 'me')).toEqual(['make-admin', 'enable']);
  });

  it('asks in the page before a change, naming the account, and marks the ones that take something away', () => {
    expect(staffConfirmation('make-admin', 'Ada', false)).toEqual({ question: expect.stringContaining('Make Ada a staff admin?'), confirmLabel: 'Yes, make admin', danger: false });
    expect(staffConfirmation('disable', 'Ada', false).danger).toBe(true);
    expect(staffConfirmation('make-member', 'Ada', true).question).toMatch(/^Make yourself a member\?/);
    const page = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'pages', 'Staff.tsx'), 'utf8');
    expect(page).not.toMatch(/window\.confirm|\bconfirm\(|dangerouslySetInnerHTML|innerHTML/);
    // a member sees it read-only, as the Storage page
    expect(page).toMatch(/canChange = me\.role === 'admin'/);
    const app = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'App.tsx'), 'utf8');
    expect(app).toMatch(/tab\('staff', 'Staff'\)/);
  });
});

describe('the staff look', () => {
  it('uses the company app\'s fonts, from files the engine holds, and the build copies them', () => {
    const css = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'styles.css'), 'utf8');
    const urls = [...css.matchAll(/url\('\/fonts\/([^']+)'\)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(0);
    expect(css).toMatch(/font-family:\s*'Inter'/);
    const engineFonts = path.join(staffRoot(), '..', '..', 'packages', 'engine', 'design', 'fonts');
    for (const f of urls) expect(fs.existsSync(path.join(engineFonts, f)), f).toBe(true);
    expect(fs.readFileSync(path.join(staffRoot(), 'vite.config.ts'), 'utf8')).toContain('design/fonts');
  });
});

describe('the Template packs page', () => {
  it('is reachable from the header, asks in the page before publishing, and shows pack text only as text', () => {
    const app = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'App.tsx'), 'utf8');
    expect(app).toMatch(/Template packs/);
    expect(app).toMatch(/<Packs \/>/);
    const page = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'pages', 'Packs.tsx'), 'utf8');
    expect(page).toMatch(/role="alertdialog"/);
    expect(page).not.toMatch(/window\.confirm|\bconfirm\(|dangerouslySetInnerHTML|innerHTML/);
  });
});

describe('a pack run on the Template packs page', () => {
  const progress = (looksDone: number, looksTotal: number, currentLook: string | null) => ({ looksDone, looksTotal, currentLook });
  it('says which look is being checked, of how many, and waits or starts in words', () => {
    expect(runProgressText({ kind: 'check', status: 'running', progress: progress(2, 8, 'Retail') })).toBe('Checking look 3 of 8: Retail');
    expect(runProgressText({ kind: 'publish', status: 'running', progress: progress(0, 2, 'Clean') })).toBe('Checking look 1 of 2: Clean');
    expect(runProgressText({ kind: 'check', status: 'queued', progress: progress(0, 8, null) })).toMatch(/^Waiting/);
    expect(runProgressText({ kind: 'check', status: 'running', progress: progress(0, 8, null) })).toBe('Starting the check…');
  });

  it('asks the server every 2 seconds and stops when the run is done or failed, with a progress bar', () => {
    const page = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'pages', 'Packs.tsx'), 'utf8');
    expect(page).toMatch(/const POLL_MS = 2000;/);
    expect(page).toMatch(/run\.status === 'done' \|\| run\.status === 'failed'\) return;/);
    expect(page).toMatch(/<progress /);
  });
});

describe('the Storage page', () => {
  it('shows a member the settings read-only, with the reason, and offers save and test only to an admin', () => {
    const app = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'App.tsx'), 'utf8');
    expect(app).toMatch(/<Storage canChange=\{staff\.role === 'admin'\} \/>/);
    const page = fs.readFileSync(path.join(staffRoot(), 'web', 'src', 'pages', 'Storage.tsx'), 'utf8');
    expect(page).toMatch(/Only a staff admin can change the storage/);
    expect(page.match(/<fieldset disabled=\{!canChange\}/g)).toHaveLength(2);
    expect(page).toMatch(/\{canChange && \(\s*<p className="row">\s*<button type="submit"/);
  });
});
