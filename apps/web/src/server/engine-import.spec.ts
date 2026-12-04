import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineImport } from './engine/root.js';
import { curatedCopyFile } from './services/look-render.js';
describe('engine modules written in TypeScript', () => {
  it('loads a .ts engine module through the package name', async () => {
    const m = await engineImport<{ COUNTRY_CODES: unknown }>('countries');
    expect(m.COUNTRY_CODES).toBeTruthy();
  });
  // look-render loads the engine's own test copy by file name and treats a missing file as no copy, so a renamed file would go unnoticed
  it('finds the shipped looks\' curated copy that look-render loads by file name', async () => {
    const repo = path.resolve(import.meta.dirname, '..', '..', '..', '..');
    for (const id of ['retail', 'swiss']) {
      const file = curatedCopyFile(repo, id);
      expect(fs.existsSync(file), file).toBe(true);
      const m = await import(/* @vite-ignore */ file) as { NORMAL?: Record<string, unknown> };
      expect(Object.keys(m.NORMAL ?? {}).length).toBeGreaterThan(0);
    }
  });
});
