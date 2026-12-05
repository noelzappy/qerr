// The staff preview renderer: one shipped look composition, drawn by the engine's renderer over brands/demo in Chrome. Needs Chrome
// (the container image has it). Nothing is written under brands/.
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { renderLookPreview, shippedLook } from './render.js';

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
