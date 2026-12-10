// The look samples cache (services/look-render.ts createSampleCache): bounded per company and in bytes, so one company's whole starter
// library fits (a second visit draws nothing new), and one company browsing never pushes another company's pictures out.
import { describe, expect, it } from 'vitest';
import { engineImport } from './engine/root.js';
import { createSampleCache, SAMPLE_CACHE_BYTES, SAMPLE_CACHE_PER_COMPANY, type Drawn } from './services/look-render.js';

const { shippedPack } = await engineImport<{ shippedPack(): { looks: Array<{ id: string; compositions: Array<{ kind: string }> }> } }>('design/pack');
// One key per picture the library draws: every starter look, one picture per kind it has (as renderer.preview keys them).
const libraryKeys = (company: string) => shippedPack().looks.flatMap((l) => [...new Set(l.compositions.map((c) => c.kind))].map((k) => `${company}|${l.id}-hash|brand|gk|${k}`));
// A large sample: a 1080x1350 JPEG as a data URI is a few hundred KB.
const picture = (): Drawn => ({ ok: true, image: `data:image/jpeg;base64,${'A'.repeat(400_000)}`, warnings: [], rects: [] });

// One visit: each picture asked for, drawn (put) only when it is not kept; how many were drawn.
function visit(cache: ReturnType<typeof createSampleCache>, keys: string[]): number {
  let drawn = 0;
  for (const k of keys) if (!cache.get(k)) { cache.put(k, picture()); drawn++; }
  return drawn;
}

describe('the look samples cache', () => {
  it('holds a whole starter library: a second visit draws nothing new', () => {
    const cache = createSampleCache({ perCompany: SAMPLE_CACHE_PER_COMPANY, maxBytes: SAMPLE_CACHE_BYTES });
    const keys = libraryKeys('company-a');
    expect(keys.length).toBeGreaterThan(64); // more than the old cache held for every company together
    expect(visit(cache, keys)).toBe(keys.length);
    expect(visit(cache, keys)).toBe(0);
  });

  it('keeps one company\'s library when others browse theirs, and holds each company to its own share', () => {
    const cache = createSampleCache({ perCompany: SAMPLE_CACHE_PER_COMPANY, maxBytes: SAMPLE_CACHE_BYTES });
    const a = libraryKeys('company-a');
    visit(cache, a);
    for (const other of ['company-b', 'company-c', 'company-d']) visit(cache, libraryKeys(other));
    expect(visit(cache, a)).toBe(0);
    // one company drawing far more than its share loses its own oldest pictures, never another company's
    const many = Array.from({ length: SAMPLE_CACHE_PER_COMPANY * 2 }, (_, i) => `company-e|look${i}|brand|gk|statement`);
    visit(cache, many);
    expect(visit(cache, a)).toBe(0);
    expect(visit(cache, many.slice(-SAMPLE_CACHE_PER_COMPANY))).toBe(0);
    expect(visit(cache, many.slice(0, 1))).toBe(1);
  });

  it('stays within its bytes: the company holding the most gives up its oldest first', () => {
    const cache = createSampleCache({ perCompany: 100, maxBytes: 10 * 400_300 });
    visit(cache, ['small|1|b|g|statement', 'small|2|b|g|statement']);
    visit(cache, Array.from({ length: 20 }, (_, i) => `big|${i}|b|g|statement`));
    expect(cache.bytes()).toBeLessThanOrEqual(10 * 400_300);
    expect(visit(cache, ['small|1|b|g|statement', 'small|2|b|g|statement'])).toBe(0);
  });
});
