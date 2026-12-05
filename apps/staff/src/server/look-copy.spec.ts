// The staff gate holds a pack to the same copy and attempts as the company app's gate. The staff app imports nothing from apps/web, so
// look-copy.ts is a copy of apps/web's (and render.ts drawScenario follows apps/web's look-render.ts drawOne): this keeps them in step.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const web = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../../../web/src/server/services', f), 'utf8');
const staff = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, f), 'utf8');
// Everything from the first line after the brief's type: the module's own code.
const body = (src: string) => src.slice(src.indexOf('export type CopyScenario'));

describe('the staff copy of the company app’s gate copy', () => {
  it('look-copy.ts is the same as apps/web’s below its header, import and type lines', () => {
    expect(body(staff('look-copy.ts')).length).toBeGreaterThan(1000);
    expect(body(staff('look-copy.ts'))).toBe(body(web('look-copy.ts')));
  });

  it('render.ts draws each scenario as apps/web’s look-render.ts does', () => {
    const w = web('look-render.ts');
    const s = staff('render.ts');
    // [apps/web, staff]: the same scenarios and attempts, the same refusal of copy the engine drew with another design, the same curated
    // fallback for copies of retail and swiss, and the same words for a failed check
    const pairs: Array<[string, string]> = [
      ["const scenarios: CopyScenario[] = ['sample', 'stress', 'minimal'];", "const SCENARIOS: readonly CopyScenario[] = ['sample', 'stress', 'minimal'];"],
      ['const attempts = ATTEMPTS[job.scenario];', 'for (const a of ATTEMPTS[j.scenario])'],
      ['if (r.post && (r.post.fellBackFrom || r.post.variant !== job.index))', 'if (r.post && (r.post.fellBackFrom || r.post.variant !== j.index))'],
      ["if (!shipped || !/^(retail|swiss)$/.test(shipped)) return null;", "if (!shipped || !/^(retail|swiss)$/.test(shipped)) return null;"],
      ["(scenario === 'minimal' ? m.MINIMAL_CHECKED ?? m.MINIMAL : scenario === 'stress' ? m.STRESS : m.NORMAL)", "(scenario === 'minimal' ? m.MINIMAL_CHECKED ?? m.MINIMAL : scenario === 'stress' ? m.STRESS : m.NORMAL)"],
      ["{ name: `render:${s}`, passed: true, ...(s === 'stress' && d.fill !== undefined && d.fill < 1", "{ name: `render:${scenario}`, passed: true, ...(scenario === 'stress' && d.fill !== undefined && d.fill < 1"],
    ];
    for (const [inWeb, inStaff] of pairs) {
      expect(w, inWeb).toContain(inWeb);
      expect(s, inStaff).toContain(inStaff);
    }
  });
});
