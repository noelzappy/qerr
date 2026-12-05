// The pack tables (global, no companyId): a version and its files are immutable once written, a pack holds each document once, a
// version a company's look was imported from cannot be deleted, and the CHECKs on status, kind and licence hold.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMPANY_MODELS } from './scope.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const IMMUTABLE = /A published pack version is immutable/;
const sha = (n: number) => String(n).padStart(64, '0');

async function seedPack(hash = 'h1') {
  const pack = await t.prisma.pack.create({ data: { slug: 'starter', name: 'Starter', description: 'A first pack' } });
  const version = await t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash, manifest: { slug: 'starter' }, previews: [] } });
  const file = await t.prisma.packFile.create({
    data: { versionId: version.id, sha256: sha(1), kind: 'picture', name: 'a.png', mediaType: 'image/png', size: 10, licence: 'own-drawn', source: 'drawn', credit: 'Qerr', storageKey: `packs/${pack.id}/1/${sha(1)}.png` },
  });
  return { pack, version, file };
}

describe('pack tables', () => {
  it('stores a pack, a version and a file; a pack starts hidden and a seeded version has no staff user', async () => {
    const { pack, version, file } = await seedPack();
    expect(pack.status).toBe('hidden');
    expect(version.publishedByStaffId).toBeNull();
    expect(file.versionId).toBe(version.id);
  });

  it('refuses every update of a version (its manifest) and of a file (its storage key) with the trigger message', async () => {
    const { version, file } = await seedPack();
    await expect(t.prisma.packVersion.update({ where: { id: version.id }, data: { manifest: { slug: 'changed' } } })).rejects.toThrow(IMMUTABLE);
    await expect(t.prisma.packFile.update({ where: { id: file.id }, data: { storageKey: 'packs/other' } })).rejects.toThrow(IMMUTABLE);
    expect((await t.prisma.packVersion.findUniqueOrThrow({ where: { id: version.id } })).manifest).toEqual({ slug: 'starter' });
  });

  it('refuses a second version with the same hash for one pack, but allows it for another pack', async () => {
    const { pack } = await seedPack('same');
    await expect(t.prisma.packVersion.create({ data: { packId: pack.id, version: 2, hash: 'same', manifest: {}, previews: [] } })).rejects.toThrow(/Unique constraint/);
    await expect(t.prisma.packVersion.create({ data: { packId: pack.id, version: 1, hash: 'other', manifest: {}, previews: [] } })).rejects.toThrow(/Unique constraint/);
    const second = await t.prisma.pack.create({ data: { slug: 'second', name: 'Second', description: 'd' } });
    await expect(t.prisma.packVersion.create({ data: { packId: second.id, version: 1, hash: 'same', manifest: {}, previews: [] } })).resolves.toBeTruthy();
  });

  it('refuses a duplicate file (same sha) in one version', async () => {
    const { version } = await seedPack();
    await expect(t.prisma.packFile.create({
      data: { versionId: version.id, sha256: sha(1), kind: 'picture', name: 'b.png', mediaType: 'image/png', size: 1, licence: 'CC0-1.0', source: 's', credit: 'c', storageKey: 'k' },
    })).rejects.toThrow(/Unique constraint/);
  });

  it('refuses to delete a version a company look was imported from, and to delete a pack that has versions', async () => {
    const { pack, version } = await seedPack();
    const look = await t.db.brandLook.create({
      data: { companyId: t.company.id, slug: 'imported', name: 'Imported', definition: {}, origin: 'pack:starter', engineSchema: 1, packVersionId: version.id, packLookId: 'bold', importedHash: 'abc' },
    });
    expect(look.packVersionId).toBe(version.id);
    await expect(t.prisma.packVersion.delete({ where: { id: version.id } })).rejects.toThrow();
    await expect(t.prisma.pack.delete({ where: { id: pack.id } })).rejects.toThrow();
    expect(await t.prisma.packVersion.count({ where: { id: version.id } })).toBe(1);
  });

  it('holds the CHECKs on status, kind and licence', async () => {
    await expect(t.prisma.pack.create({ data: { slug: 'x', name: 'X', description: 'd', status: 'draft' } })).rejects.toThrow(/packs_status_check/);
    const { version } = await seedPack();
    const base = { versionId: version.id, name: 'n', mediaType: 'm', size: 1, source: 's', credit: 'c', storageKey: 'k' };
    await expect(t.prisma.packFile.create({ data: { ...base, sha256: sha(2), kind: 'video', licence: 'CC0-1.0' } })).rejects.toThrow(/pack_files_kind_check/);
    await expect(t.prisma.packFile.create({ data: { ...base, sha256: sha(3), kind: 'font', licence: 'proprietary' } })).rejects.toThrow(/pack_files_licence_check/);
  });

  it('keeps the pack tables global: none is a company model', () => {
    for (const m of ['Pack', 'PackVersion', 'PackFile']) expect(COMPANY_MODELS).not.toContain(m);
  });
});
