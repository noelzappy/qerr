// No brand of the process: every engine and AI call of the web app is given the company's own brand folder (brandDirFor). This keeps it
// that way. The server code (specs and test helpers aside) never reads a process-wide brand in force, never writes BRAND_DIR, and reads
// BRAND_DIR only where the configured pack (the read-only default for a company with no saved brand) is named. The engine wrappers
// refuse a call that names no brand folder.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';

const SERVER = import.meta.dirname;
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') && !/^testing(-.*)?\.ts$/.test(e.name) ? [p] : [];
  });
}
const files = sources(SERVER).map((f) => ({ rel: path.relative(SERVER, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }));
// Comments may name the old API to explain why it is gone; only code counts.
const code = (text: string) => text.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');

// What a process-wide brand looked like: the old in-force state, its sync, its info cache, and writing BRAND_DIR.
const FORBIDDEN: Array<[string, RegExp]> = [
  ['brandState() (the brand in force of the process)', /\bbrandState\s*\(\s*\)/],
  ['syncBrand (one brand for the process)', /\bsyncBrand\b/],
  ['brandInfo() (the brand info of the process)', /\bbrandInfo\s*\(\s*\)/],
  ['setBrandInfo', /\bsetBrandInfo\b/],
  ['writing BRAND_DIR', /process\.env\.BRAND_DIR\s*=[^=]|process\.env\[['"]BRAND_DIR['"]\]\s*=[^=]|delete\s+process\.env\.BRAND_DIR/],
  ['the engine\'s brandFile() (reads BRAND_DIR)', /\bbrandFile\s*\(/],
];
// The configured pack is named in these two files only (read once, never written).
const READS_BRAND_DIR = new Set(['services/brand-settings.ts', 'services/looks.ts']);

describe('the brand folder per call', () => {
  it('finds the server files', () => {
    expect(files.some((f) => f.rel === 'services/render.ts')).toBe(true);
  });

  for (const [what, re] of FORBIDDEN) {
    it(`no server code uses ${what}`, () => {
      expect(files.filter((f) => re.test(code(f.text))).map((f) => f.rel)).toEqual([]);
    });
  }

  it('reads BRAND_DIR or the engine\'s brandDir() only where the configured pack is named', () => {
    const readers = files.filter((f) => /process\.env\.BRAND_DIR|\bcore\.brandDir\s*\(|BRAND_DIR:\s/.test(code(f.text))).map((f) => f.rel);
    expect(readers.filter((r) => !READS_BRAND_DIR.has(r))).toEqual([]);
  });

  it('the engine wrappers refuse a call that names no brand folder', async () => {
    const engine = await pipelineEngine();
    const design = { template: 'post', kind: 'statement', headline: 'Hello' };
    const none = { root: engine.root } as unknown as { root: string; brandDir: string };
    expect(() => engine.designBlockProblems(design, none)).toThrow(/brand folder/);
    expect(() => engine.designGraphicNeeds(design, none)).toThrow(/brand folder/);
    expect(() => engine.designScreenNeeds(design, none)).toThrow(/brand folder/);
    expect(() => engine.validateBatch({ posts: [] }, none)).toThrow(/brand folder/);
    await expect(Promise.resolve().then(() => engine.renderDesignBlock({ root: engine.root, design } as never))).rejects.toThrow(/brand folder/);
    expect(engine.designBlockProblems(design, { root: engine.root, brandDir: 'brands/demo' })).toEqual([]);
  });
});
