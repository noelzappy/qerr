// BRAND_DIR is for the command-line tools and the engine's tests, never the brand of the app's companies: with it set to another pack
// (here Pennyhive, a copy of the shipped Retail look), a company that has never saved a brand still draws with the fictional demo pack,
// and Settings, Looks, the post editor's brief, the kinds, the frame and the renderer all agree on it. A pack's own look is reported
// by packLookRef (below).
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Set before the modules load, so a module that read it at import would take it.
const before = process.env.BRAND_DIR;
process.env.BRAND_DIR = 'brands/pennyhive';
const { createTestApp } = await import('./testing.js');
const { brandDirFor, resetBrandState } = await import('./services/brand-settings.js');
const { pipelineEngine } = await import('./engine/pipeline.js');
const { packLookRef } = await import('./services/looks.js');

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); await t.reset(); resetBrandState(); });
afterAll(() => { resetBrandState(); if (before === undefined) delete process.env.BRAND_DIR; else process.env.BRAND_DIR = before; return t.close(); });

describe('a brand not saved yet', () => {
  it('draws with brands/demo whatever BRAND_DIR names', async () => {
    const admin = t.api(await t.signIn(await t.createUser('admin')));
    expect(await t.prisma.brandProfile.count()).toBe(0);
    expect(await brandDirFor(t.deps, t.scope)).toMatchObject({ dir: 'brands/demo', source: 'pack' });
    expect((await admin.get('/api/brand')).body).toMatchObject({ name: 'Acme Savings', source: 'pack' });
    expect((await admin.get('/api/settings/brand')).body.drawnWith).toEqual({ source: 'pack', pack: 'brands/demo' });
    // the demo pack names no look: the shipped Clean look, never Pennyhive's Retail
    expect((await admin.get('/api/settings/looks')).body.activeRef).toBe('shipped:clean');
    expect((await admin.get('/api/looks/brief')).body.look).toMatchObject({ ref: 'shipped:clean' });
    expect((await admin.get('/api/posts/post-kinds')).body.direction).not.toBe('retail');
    expect((await admin.get('/api/setup')).body.steps.templates.activeRef).toBe('shipped:clean');
    expect(process.env.BRAND_DIR).toBe('brands/pennyhive');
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
