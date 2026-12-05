// The staff pages: what the Companies page lists and asks, and the look it shares with the company app (Inter, served from the
// engine's own font files, never a font host).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { companyConfirmation, otherCompanies, waitlistConfirmation } from '../../web/src/companies-view.js';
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
