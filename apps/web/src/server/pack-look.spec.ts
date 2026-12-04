// Before anyone saves a brand, the configured pack (BRAND_DIR) draws every post. The app reports the look that pack draws with, so
// Settings, Looks, the post editor's brief, the kinds and the renderer all agree: here the Pennyhive pack, a copy of the shipped Retail look.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Read when the modules load (brand-settings.ts and looks.ts take the configured pack then), so it is set before they are imported.
const before = process.env.BRAND_DIR;
process.env.BRAND_DIR = 'brands/pennyhive';
const { createTestApp } = await import('./testing.js');
const { resetBrandState } = await import('./services/brand-settings.js');
const { pipelineEngine } = await import('./engine/pipeline.js');
const { packLookRef } = await import('./services/looks.js');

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

describe('the look a pack draws with', () => {
  // A pack of its own under out/ (render scratch space), the Pennyhive brand with its look changed or not.
  const scratch: string[] = [];
  afterAll(async () => { for (const d of scratch) await fs.promises.rm(d, { recursive: true, force: true }); });
  async function packWith(change: (look: Record<string, any>) => void): Promise<string> {
    const root = (await pipelineEngine()).root;
    const rel = `out/pack-look-${randomUUID()}`;
    const brand = JSON.parse(await fs.promises.readFile(path.join(root, 'brands', 'pennyhive', 'brand.json'), 'utf8'));
    change(brand.looks[0]);
    await fs.promises.mkdir(path.join(root, rel), { recursive: true });
    scratch.push(path.join(root, rel));
    await fs.promises.writeFile(path.join(root, rel, 'brand.json'), JSON.stringify(brand));
    return rel;
  }

  it('is the shipped look only when the pack holds it unchanged, not because its origin says so', async () => {
    expect(await packLookRef(await packWith(() => {}))).toBe('shipped:retail');
    // an edited copy still labelled "copy:shipped:retail" draws a look no reference names
    const edited = await packWith((look) => { look.name = 'Retail, our way'; look.compositions = look.compositions.slice(1); });
    expect(await packLookRef(edited)).toBeNull();
  });

  it('reads a pack once', async () => {
    const dir = await packWith(() => {});
    const read = vi.spyOn(fs.promises, 'readFile');
    expect(await packLookRef(dir)).toBe('shipped:retail');
    expect(await packLookRef(dir)).toBe('shipped:retail');
    expect(read.mock.calls.filter(([file]) => String(file).includes(dir)).length).toBe(1);
    read.mockRestore();
  });
});
