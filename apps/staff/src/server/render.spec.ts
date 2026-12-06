// The staff preview renderer: one shipped look composition, drawn by the engine's renderer over brands/demo in Chrome. Needs Chrome
// (the container image has it). Nothing is written under brands/.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { gatePack, renderLookPreview, shippedLook } from './render.js';

const PNG_MAGIC = '89504e470d0a1a0a';
const statusOfBrands = () => execFileSync('git', ['status', '--porcelain', '--', 'brands'], { encoding: 'utf8' });

describe('the staff preview renderer', () => {
  it('draws one composition of a shipped look as a PNG over the demo brand, and writes nothing under brands/', async () => {
    const before = statusOfBrands();
    const look = await shippedLook('retail');
    const p = await renderLookPreview({ look, kind: 'statement', index: 0, copy: { headline: 'Roasted in small batches, *never in a hurry.*' } });
    expect(p.png.subarray(0, 8).toString('hex')).toBe(PNG_MAGIC);
    expect(p.width).toBe(1080);
    expect(p.height).toBe(1350);
    expect(p.png.length).toBeGreaterThan(5_000);
    expect(statusOfBrands()).toBe(before);
  });

  it('refuses copy the design does not take, before any Chrome starts', async () => {
    const look = await shippedLook('retail');
    await expect(renderLookPreview({ look, kind: 'statement', index: 0, copy: { headline: '' } })).rejects.toThrow();
  });

  it('refuses a look the engine does not ship', async () => {
    await expect(shippedLook('nope')).rejects.toThrow(/no shipped look/);
  });
});

// A pack look as staff upload it: a copy of the engine's clean look with one composition, so a real gate run stays short.
async function oneDesignLook(extra: Record<string, unknown>[] = []) {
  const look = structuredClone(await shippedLook('clean')) as Record<string, any>; // any: a look is data
  const comp = (look.compositions as Array<Record<string, any>>).find((c) => c.kind === 'statement')!;
  comp.elements = [...comp.elements, ...extra];
  return { ...look, origin: 'copy:shipped:clean', compositions: [comp] };
}

describe('the staff gate of a pack (gatePack)', () => {
  it('draws a composition with sample, stress and minimal copy over the demo brand, and keeps the sample picture', async () => {
    const before = statusOfBrands();
    const [g, ...rest] = await gatePack({ looks: [await oneDesignLook()], files: [] });
    expect(rest).toEqual([]);
    expect(g).toMatchObject({ lookId: 'clean', kind: 'statement', index: 0, passed: true });
    expect(g!.checks.map((c) => [c.name, c.passed])).toEqual([['render:sample', true], ['render:stress', true], ['render:minimal', true]]);
    expect(g!.preview!.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(statusOfBrands()).toBe(before);
  }, 120_000);

  it('draws a composition that places the pack\'s own picture, copied into the run only, and keeps its sample picture', async () => {
    const before = statusOfBrands();
    const png = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../../packages/engine/testlib/png.ts')).href);
    // a transparent picture drawn by code: a deep teal disc on nothing
    const bytes: Buffer = png.pngBytes(240, 240, (x: number, y: number) => ((x - 120) ** 2 + (y - 120) ** 2 < 100 ** 2 ? [20, 90, 100, 255] : [0, 0, 0, 0]), { alpha: true });
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const look = await oneDesignLook([{ type: 'graphic', ref: `pack:${sha}`, at: 'bottom-right', size: 's' }]);
    const [g] = await gatePack({ looks: [look], files: [{ sha256: sha, kind: 'picture', mediaType: 'image/png', bytes }] });
    expect(g!.checks.map((c) => [c.name, c.passed, c.message ?? ''])).toEqual([['render:sample', true, ''], ['render:stress', true, expect.any(String)], ['render:minimal', true, '']]);
    expect(g!.passed).toBe(true);
    expect(g!.preview!.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    // kept for a person to look at (out/ is ignored by git)
    const out = path.resolve(import.meta.dirname, '../../../../out/staff-render-spec');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'pack-picture-statement.jpg'), g!.preview!);
    expect(statusOfBrands()).toBe(before);
  }, 120_000);

  it('refuses every composition, before Chrome starts, when a pack file does not match its sha256 or its type', async () => {
    const png = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../../packages/engine/testlib/png.ts')).href);
    const bytes: Buffer = png.pngBytes(2, 2, () => [10, 20, 30, 0], { alpha: true });
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const look = await oneDesignLook();
    for (const file of [{ sha256: '0'.repeat(64), mediaType: 'image/png' }, { sha256: sha, mediaType: 'image/webp' }]) {
      const gates = await gatePack({ looks: [look], files: [{ ...file, kind: 'picture', bytes }], chromePath: '/nonexistent/chrome' });
      expect(gates).toHaveLength(1);
      expect(gates[0]!.passed).toBe(false);
      expect(gates[0]!.checks[0]!.message).toMatch(/does not match its sha256 or its type/);
    }
  });

  it('tells each look as it starts, and when its signal is aborted closes Chrome at once and rejects with the reason', async () => {
    const look = await oneDesignLook();
    const ac = new AbortController();
    const heard: Array<[number, number, string]> = [];
    const run = gatePack({
      looks: [look, { ...look, id: 'clean-again', name: 'Clean again' }], files: [], signal: ac.signal,
      onLook: (done, total, name) => {
        heard.push([done, total, name]);
        // while the first look is being drawn
        if (done === 0) setTimeout(() => ac.abort(new Error('Stopped by the test')), 300);
      },
    });
    await expect(run).rejects.toThrow('Stopped by the test');
    expect(heard).toEqual([[0, 2, 'Clean']]);
    // Chrome's lock is free again: the next gate starts its own Chrome at once and draws
    const started = Date.now();
    const [g] = await gatePack({ looks: [look], files: [] });
    expect(g!.passed).toBe(true);
    expect(Date.now() - started).toBeLessThan(60_000);
  }, 180_000);
});
