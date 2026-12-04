// Before anyone saves a brand, the configured pack (BRAND_DIR) draws every post. The app reports the look that pack draws with, so
// Settings, Looks, the post editor's brief, the kinds and the renderer all agree: here the Pennyhive pack, a copy of the shipped Retail look.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Read when the modules load (brand-settings.ts and looks.ts take the configured pack then), so it is set before they are imported.
const before = process.env.BRAND_DIR;
process.env.BRAND_DIR = 'brands/pennyhive';
const { createTestApp } = await import('./testing.js');
const { resetBrandState } = await import('./services/brand-settings.js');
const { pipelineEngine } = await import('./engine/pipeline.js');

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); await t.reset(); resetBrandState(); });
afterAll(() => { resetBrandState(); if (before === undefined) delete process.env.BRAND_DIR; else process.env.BRAND_DIR = before; return t.close(); });

describe('a brand not saved yet', () => {
  it('reports the look its configured pack draws with, the same the renderer reads', async () => {
    const root = (await pipelineEngine()).root;
    const loadLook = (await import('@qerr/engine/design/brand' as string) as { loadLook(o: { root: string; file: string }): { id: string; origin: string } | null }).loadLook;
    const drawn = loadLook({ root, file: path.join(root, 'brands', 'pennyhive', 'brand.json') });
    expect(drawn).toMatchObject({ id: 'retail', origin: 'copy:shipped:retail' });
    expect(fs.existsSync(path.join(root, 'brands', 'pennyhive', 'brand.json'))).toBe(true);

    const admin = t.api(await t.signIn(await t.createUser('admin')));
    expect(await t.prisma.brandProfile.count()).toBe(0);
    expect((await admin.get('/api/settings/looks')).body.activeRef).toBe('shipped:retail');
    expect((await admin.get('/api/looks/brief')).body.look).toMatchObject({ ref: 'shipped:retail', id: 'retail' });
    expect((await admin.get('/api/posts/post-kinds')).body.direction).toBe('retail');
    expect(process.env.BRAND_DIR).toBe('brands/pennyhive');
    expect((await admin.get('/api/setup')).body.steps.look.activeRef).toBe('shipped:retail');
  });
});
