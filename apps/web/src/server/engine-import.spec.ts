import { describe, expect, it } from 'vitest';
import { engineImport } from './engine/root.js';
describe('engine modules written in TypeScript', () => {
  it('loads a .ts engine module through the package name', async () => {
    const m = await engineImport<{ COUNTRY_CODES: unknown }>('countries');
    expect(m.COUNTRY_CODES).toBeTruthy();
  });
});
