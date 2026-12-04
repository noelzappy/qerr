// The sections of Brand and look: their order and addresses (web/src/pages/settings/brand/model.ts).
import { describe, expect, it } from 'vitest';
import { SECTIONS, isSection, sectionFromHash, sectionOfPath, sectionPath } from '../web/src/pages/settings/brand/model';
import { engineImport } from './server/engine/root.js';

describe('the settings a look reads', () => {
  it('include the fonts: the Clean look (every new brand\'s) takes every font from the brand', async () => {
    const dirs = await engineImport<{ shippedLooks(): Record<string, unknown> }>('design/directions/index');
    const tokens = await engineImport<{ tokensFromLook(l: unknown, b: unknown): { fonts: Record<string, { brandVar?: string }> } }>('design/directions/look-tokens');
    const fonts = tokens.tokensFromLook(dirs.shippedLooks().clean, { font: { family: 'Brand Sans', display: 'Brand Display', label: 'Brand Sans', mono: 'Brand Mono' } }).fonts;
    for (const role of ['display', 'text', 'label', 'mono']) expect(fonts[role]?.brandVar, role).toBeTruthy();
  });
});

describe('brand sections', () => {
  it('no longer has a Design direction tab (its job moved to Settings, Looks) or the classic Post types', () => {
    const ids = SECTIONS.map((s) => s.id) as string[];
    expect(ids).toEqual(['identity', 'logos', 'colours', 'type', 'surfaces', 'voice', 'advanced']);
    expect(isSection('direction')).toBe(false);
    expect(isSection('post-types')).toBe(false);
    expect(sectionFromHash('#post-types')).toBe('colours');
    expect(sectionFromHash('#series')).toBe('colours');
  });
  it('gives sections their address and maps server paths', () => {
    expect(sectionPath('logos')).toBe('/settings/brand/logos');
    expect(sectionOfPath('style.type.display')).toBe('type');
    expect(sectionOfPath('style.photo.treatment')).toBe('surfaces');
    expect(sectionOfPath('contrastDisplay')).toBe('colours');
  });
});
