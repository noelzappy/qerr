// Packs in the company app (services/packs.ts, routes/packs.ts): the starter pack seeded once per shipped-looks hash, the library read
// by any member, a pack look tried with the company's brand (nothing stored), imported as a draft own look with its pack's rules, and an
// imported look updated only by a person: in place (into drafts and the gate) when it is unedited, as a new look beside it otherwise.
import { deflateSync, crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { engineImport } from './engine/root.js';
import { dbFor } from './scope.js';
import { seedStarterPack, STARTER_SLUG } from './services/packs.js';
import { compositionHash, createLooks, setLookRenderer, type GateRecord, type LookRenderer } from './services/looks.js';
import { currentSettings } from './services/brand-settings.js';
import { createTestApp, type TestApp } from './testing.js';

type Json = Record<string, any>;
interface PackEngine { shippedPack(): Json; packHash(doc: Json): string }
const pe = await engineImport<PackEngine>('design/pack');
const { validateLook } = await engineImport<{ validateLook(look: unknown, where?: string): string[] }>('design/look');

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());
afterEach(() => setLookRenderer(null));

type Api = ReturnType<TestApp['api']>;
const admin = async (): Promise<Api> => t.api(await t.signIn(await t.createUser('admin')));

// A test pack: two of the shipped looks, with a template rule on Clean's second statement design.
function testPack(change: (d: Json) => void = () => {}): Json {
  const d = structuredClone(pe.shippedPack());
  d.slug = 'test-pack';
  d.name = 'Test pack';
  d.description = 'Two looks for the tests';
  d.looks = d.looks.filter((l: Json) => l.id === 'clean' || l.id === 'loud');
  d.rules = { clean: { 'statement/1': { when: 'occasions', occasionKinds: ['holiday'] } } };
  change(d);
  return d;
}

// What the staff app publishes (Task 7), written here for the tests: the pack row, the version (its manifest without file bytes) and
// each file in storage under packs/<packId>/<version>/<sha>.<ext>.
async function publish(doc: Json, opts: { status?: 'listed' | 'hidden'; previews?: Json[]; files?: Array<{ entry: Json; bytes: Buffer }> } = {}) {
  const pack = await t.prisma.pack.upsert({
    where: { slug: doc.slug }, create: { slug: doc.slug, name: doc.name, description: doc.description, status: opts.status ?? 'listed' }, update: { status: opts.status ?? 'listed' },
  });
  const version = ((await t.prisma.packVersion.aggregate({ where: { packId: pack.id }, _max: { version: true } }))._max.version ?? 0) + 1;
  const manifest = { ...doc, files: (doc.files as Json[]).map(({ data: _d, ...f }) => f) };
  const row = await t.prisma.packVersion.create({ data: { packId: pack.id, version, hash: pe.packHash(doc), manifest: manifest as object, previews: (opts.previews ?? []) as object[] } });
  for (const f of opts.files ?? []) {
    const key = `packs/${pack.id}/${version}/${f.entry.sha256}.png`;
    await t.storage.putObject(key, f.bytes, f.entry.mediaType);
    await t.prisma.packFile.create({ data: { versionId: row.id, sha256: f.entry.sha256, kind: f.entry.kind, name: f.entry.name, mediaType: f.entry.mediaType, size: f.bytes.length, licence: f.entry.licence, source: f.entry.source, credit: f.entry.credit, storageKey: key } });
  }
  return { pack, version: row };
}

// A small transparent PNG drawn by code (RGBA, one colour), for a pack file.
function transparentPng(side = 4): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0); ihdr.writeUInt32BE(side, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 4, 0x40)]);
  const raw = Buffer.concat(Array.from({ length: side }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function pictureFile(bytes = transparentPng()) {
  const entry = { sha256: createHash('sha256').update(bytes).digest('hex'), kind: 'picture', name: 'dot.png', mediaType: 'image/png', licence: 'own-drawn', source: 'Drawn by code for the tests', credit: '' };
  return { entry, bytes };
}

const lookRows = () => dbFor(t.deps, t.scope).brandLook.findMany({ orderBy: { createdAt: 'asc' }, include: { compositions: { include: { rule: true }, orderBy: [{ kind: 'asc' }, { position: 'asc' }] } } });

describe('seeding the starter pack', () => {
  it('seeds one listed pack and one version, even when two servers start at once', async () => {
    await Promise.all([seedStarterPack(t.deps), seedStarterPack(t.deps), seedStarterPack(t.deps)]);
    await seedStarterPack(t.deps);
    const packs = await t.prisma.pack.findMany({ include: { versions: true } });
    expect(packs).toHaveLength(1);
    expect(packs[0]!.slug).toBe(STARTER_SLUG);
    expect(packs[0]!.status).toBe('listed');
    expect(packs[0]!.versions).toHaveLength(1);
    const v = packs[0]!.versions[0]!;
    expect(v.version).toBe(1);
    expect(v.hash).toBe(pe.packHash(pe.shippedPack()));
    expect(v.publishedByStaffId).toBeNull();
    expect(v.previews).toEqual([]);
  });

  it('adds version 2 when the shipped looks change, and changes no imported look', async () => {
    await seedStarterPack(t.deps);
    const api = await admin();
    const imported = await api.post(`/api/packs/${STARTER_SLUG}/versions/1/import`, { lookId: 'clean' });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    const before = JSON.stringify(await lookRows());
    const changed = () => { const d = pe.shippedPack(); d.looks[0].description = 'A changed description'; return d; };
    await Promise.all([seedStarterPack(t.deps, { shippedPack: changed }), seedStarterPack(t.deps, { shippedPack: changed })]);
    const versions = await t.prisma.packVersion.findMany({ orderBy: { version: 'asc' } });
    expect(versions.map((v) => v.version)).toEqual([1, 2]);
    expect(versions[1]!.hash).toBe(pe.packHash(changed()));
    expect(JSON.stringify(await lookRows())).toBe(before);
  });

  it('keeps a hidden starter pack hidden', async () => {
    await seedStarterPack(t.deps);
    await t.prisma.pack.update({ where: { slug: STARTER_SLUG }, data: { status: 'hidden' } });
    await seedStarterPack(t.deps, { shippedPack: () => { const d = pe.shippedPack(); d.description = 'Changed'; return d; } });
    expect((await t.prisma.pack.findUniqueOrThrow({ where: { slug: STARTER_SLUG } })).status).toBe('hidden');
  });
});

describe('the library', () => {
  it('lists listed packs with their latest version and signed preview links; a hidden pack is not shown', async () => {
    await seedStarterPack(t.deps);
    const { pack } = await publish(testPack());
    await publish(testPack((d) => { d.looks[0].description = 'Second version'; }), { previews: [{ lookId: 'clean', kind: 'statement', index: 0, key: `packs/${pack.id}/2/preview-clean-statement-0.jpg` }] });
    await publish({ ...testPack(), slug: 'hidden-pack', name: 'Hidden pack' }, { status: 'hidden' });
    const api = t.api(await t.signIn(await t.createUser('editor')));
    const res = await api.get('/api/packs');
    expect(res.status).toBe(200);
    const slugs = res.body.packs.map((p: Json) => p.slug);
    expect(slugs.sort()).toEqual([STARTER_SLUG, 'test-pack']);
    const test = res.body.packs.find((p: Json) => p.slug === 'test-pack');
    expect(test.version).toBe(2);
    expect(test.looks.map((l: Json) => l.id)).toEqual(['clean', 'loud']);
    expect(test.looks[0].description).toBe('Second version');
    expect(test.looks[0].kinds.statement).toBe(2);
    expect(test.previews).toEqual([{ lookId: 'clean', kind: 'statement', index: 0, url: expect.stringContaining(`packs/${pack.id}/2/preview-clean-statement-0.jpg`) }]);
    const starter = res.body.packs.find((p: Json) => p.slug === STARTER_SLUG);
    expect(starter.previews).toEqual([]);
    // no row id of the library's versions reaches a company (packs are named by slug, versions by number)
    for (const v of await t.prisma.packVersion.findMany()) expect(JSON.stringify(res.body)).not.toContain(v.id);
  });

  it('reads one version: its looks with their designs per kind, its rules and its files, never the files\' bytes', async () => {
    const file = pictureFile();
    await publish(testPack((d) => { d.files = [{ ...file.entry, data: file.bytes.toString('base64') }]; }), { files: [file] });
    const api = t.api(await t.signIn(await t.createUser('editor')));
    const res = await api.get('/api/packs/test-pack/versions/1');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const clean = res.body.pack.looks.find((l: Json) => l.id === 'clean');
    expect(clean.kinds.statement.map((v: Json) => v.index)).toEqual([0, 1]);
    expect(clean.rules['statement/1']).toMatchObject({ when: 'occasions', occasionKinds: ['holiday'] });
    expect(res.body.pack.files).toEqual([{ sha256: file.entry.sha256, kind: 'picture', name: 'dot.png', licence: 'own-drawn', source: file.entry.source, credit: '' }]);
    expect(JSON.stringify(res.body)).not.toContain(file.bytes.toString('base64'));
    expect((await api.get('/api/packs/test-pack/versions/9')).status).toBe(404);
    expect((await api.get('/api/packs/no-such-pack/versions/1')).status).toBe(404);
  });
});

describe('trying a pack look', () => {
  it('draws the look with the company\'s brand and stores nothing', async () => {
    await publish(testPack());
    const drawn: Json[] = [];
    setLookRenderer({ preview: async (req) => { drawn.push(req); return { samples: req.kinds.map((kind) => ({ kind, ok: true, image: `data:image/jpeg;base64,${kind}`, warnings: [] })) }; } } as LookRenderer);
    const api = await admin();
    const rows = async () => ({ looks: await dbFor(t.deps, t.scope).brandLook.count(), comps: await dbFor(t.deps, t.scope).brandLookComposition.count(), rules: await dbFor(t.deps, t.scope).usageRule.count(), audit: await dbFor(t.deps, t.scope).auditLog.count(), objects: t.storage.objects.size });
    const before = await rows();
    const res = await api.post('/api/packs/test-pack/versions/1/try', { lookId: 'loud', kinds: ['statement', 'quote'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.samples.map((s: Json) => s.kind)).toEqual(['statement', 'quote']);
    expect(res.body.samples[0].image).toMatch(/^data:image\/jpeg/);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.scope).toEqual(t.scope);
    expect(drawn[0]!.look.name).toBe('Loud');
    expect(await rows()).toEqual(before);
    expect((await api.post('/api/packs/test-pack/versions/1/try', { lookId: 'retail' })).status).toBe(404);
  });

  it('answers 501 without a renderer', async () => {
    await publish(testPack());
    expect((await (await admin()).post('/api/packs/test-pack/versions/1/try', { lookId: 'clean' })).status).toBe(501);
  });
});

describe('the library\'s samples of a look with no stored previews', () => {
  const stub = (drawn: Json[]) => setLookRenderer({ preview: async (req) => { drawn.push(req); return { samples: req.kinds.map((kind) => ({ kind, ok: true, image: `data:image/jpeg;base64,${kind}`, warnings: [] })) }; } } as LookRenderer);

  it('draws a starter pack look with the company\'s brand for any member, one picture per kind it has, and stores nothing', async () => {
    await seedStarterPack(t.deps);
    const drawn: Json[] = [];
    stub(drawn);
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    const { packs } = (await editor.get('/api/packs')).body;
    const starter = packs.find((p: Json) => p.slug === STARTER_SLUG);
    // the starter pack stores no previews: the library asks for samples
    expect(starter.previews).toEqual([]);
    const look = starter.looks[0];
    const before = { objects: t.storage.objects.size, looks: await dbFor(t.deps, t.scope).brandLook.count() };
    const res = await editor.get(`/api/packs/${STARTER_SLUG}/versions/${starter.version}/looks/${look.id}/samples`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.scope).toEqual(t.scope);
    expect(drawn[0]!.look.id).toBe(look.id);
    expect(drawn[0]!.packVersionId).toBeTruthy();
    expect([...drawn[0]!.kinds].sort()).toEqual(Object.keys(look.kinds).sort());
    expect(res.body.samples.map((x: Json) => x.kind)).toEqual(drawn[0]!.kinds);
    expect({ objects: t.storage.objects.size, looks: await dbFor(t.deps, t.scope).brandLook.count() }).toEqual(before);
    // a look the version does not have, or a malformed id
    expect((await editor.get(`/api/packs/${STARTER_SLUG}/versions/${starter.version}/looks/no-such-look/samples`)).status).toBe(404);
    expect((await editor.get(`/api/packs/${STARTER_SLUG}/versions/${starter.version}/looks/Bad_Id/samples`)).status).toBe(404);
    expect(drawn).toHaveLength(1);
  });

  it('refuses a look whose previews are stored (the library shows those), and draws one of the same version that has none', async () => {
    // a published version never changes: the pack row first, so its version is published with a preview under its own key
    const pack = await t.prisma.pack.create({ data: { slug: 'test-pack', name: 'Test pack', description: 'Two looks for the tests', status: 'listed' } });
    await publish(testPack(), { previews: [{ lookId: 'loud', kind: 'statement', index: 0, key: `packs/${pack.id}/1/loud-statement-0.jpg` }] });
    const drawn: Json[] = [];
    stub(drawn);
    const api = await admin();
    expect((await api.get('/api/packs/test-pack/versions/1/looks/loud/samples')).status).toBe(409);
    expect(drawn).toHaveLength(0);
    expect((await api.get('/api/packs/test-pack/versions/1/looks/clean/samples')).status).toBe(200);
    expect(drawn).toHaveLength(1);
  });

  it('answers 501 without a renderer', async () => {
    await seedStarterPack(t.deps);
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    expect((await editor.get(`/api/packs/${STARTER_SLUG}/versions/1/looks/clean/samples`)).status).toBe(501);
  });
});

describe('importing a pack look', () => {
  it('makes a draft own look with the pack\'s provenance, the look as the pack has it and the pack\'s rules per design', async () => {
    const doc = testPack();
    const { version } = await publish(doc);
    const api = await admin();
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.look.slug).toBe('clean-2'); // "clean" is a shipped look's id
    expect(res.body.look.status).toBe('draft');
    expect(res.body.look.origin).toBe('pack:test-pack@1');
    const [row] = await lookRows();
    expect(row!.packVersionId).toBe(version.id);
    expect(row!.packLookId).toBe('clean');
    expect(row!.importedHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.gate).toBeNull();
    const source = doc.looks.find((l: Json) => l.id === 'clean');
    const { compositions, ...settings } = source;
    // the definition keeps the pack's own origin; only id and schema are the company's
    expect(row!.definition).toEqual({ ...settings, id: 'clean-2' });
    // every design as the pack has it (nothing added: no allowance), in order, switched on, never gated yet
    const sorted = [...row!.compositions].sort((a, b) => compositions.findIndex((c: Json) => c.kind === a.kind) - compositions.findIndex((c: Json) => c.kind === b.kind) || a.position - b.position);
    expect(sorted.map((c) => c.definition)).toEqual(compositions);
    expect(sorted.every((c) => c.enabled && c.gate === null && c.draft === null)).toBe(true);
    // the rule of statement/1 is the pack's, every other design's the template default
    const statements = sorted.filter((c) => c.kind === 'statement');
    expect(statements[1]!.rule).toMatchObject({ when: 'occasions', occasionKinds: ['holiday'], calendarEntryIds: [], minGapDays: 0 });
    expect(statements[0]!.rule).toMatchObject({ when: 'always', occasionKinds: [], minGapDays: 0, maxUses: null });
    expect(sorted.every((c) => c.rule)).toBe(true);
    const audit = await dbFor(t.deps, t.scope).auditLog.findFirst({ where: { action: 'look.import' } });
    expect(audit?.detail).toMatchObject({ look: 'clean-2', origin: 'pack:test-pack@1', packLookId: 'clean' });
    // a second import takes the next free slug
    expect((await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' })).body.look.slug).toBe('clean-3');
  });

  it('can be published through the gate and made the look in use', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = (await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'loud' })).body.look.slug;
    expect((await api.post(`/api/settings/looks/${slug}/publish`)).status).toBe(200);
  });

  it('refuses a version with one invalid design, and creates nothing', async () => {
    await publish(testPack((d) => { d.looks[0].compositions[0].elements = [{ type: 'text', field: 'headline', colour: '#ff0000' }]; }));
    const api = await admin();
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'loud' });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body.details)).toContain('looks[0].compositions[0]');
    expect(await lookRows()).toEqual([]);
    expect(await dbFor(t.deps, t.scope).usageRule.count()).toBe(0);
  });

  it('refuses a stored file whose bytes no longer match its sha, naming the pack and not the key', async () => {
    const file = pictureFile();
    const { pack } = await publish(testPack((d) => { d.files = [{ ...file.entry, data: file.bytes.toString('base64') }]; }), { files: [file] });
    const api = await admin();
    const key = `packs/${pack.id}/1/${file.entry.sha256}.png`;
    await t.storage.putObject(key, transparentPng(5), 'image/png');
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' });
    expect(res.status).toBe(422);
    expect(res.body.error).toContain('Test pack');
    expect(JSON.stringify(res.body)).not.toContain(key);
    expect(await lookRows()).toEqual([]);
    // and one whose bytes are another kind of file
    await t.storage.putObject(key, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png');
    expect((await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' })).status).toBe(422);
  });

  it('imports a version whose files are intact', async () => {
    const file = pictureFile();
    await publish(testPack((d) => { d.files = [{ ...file.entry, data: file.bytes.toString('base64') }]; }), { files: [file] });
    expect((await (await admin()).post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' })).status).toBe(201);
  });

  // A look that places the pack's own picture (pack:<sha256>) on its statement designs.
  const withPicture = (file: { entry: Json; bytes: Buffer }, ref = `pack:${file.entry.sha256}`) => testPack((d) => {
    d.files = [{ ...file.entry, data: file.bytes.toString('base64') }];
    for (const c of d.looks.find((l: Json) => l.id === 'clean').compositions) if (c.kind === 'statement') c.elements.push({ type: 'graphic', ref, at: 'bottom-right', size: 's' });
  });

  it('imports a look that places a pack picture: it is validated with the version\'s files, reads as sound and publishes', async () => {
    const file = pictureFile();
    await publish(withPicture(file), { files: [file] });
    const api = await admin();
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.look.needsAttention).toBe(false);
    expect(JSON.stringify(res.body.look.compositions)).toContain(`pack:${file.entry.sha256}`);
    const list = await api.get('/api/settings/looks');
    expect(list.body.own.find((l: Json) => l.slug === res.body.look.slug)).toMatchObject({ needsAttention: false });
    setLookRenderer({ preview: async () => ({ samples: [] }), gate: async (req) => req.targets.map(() => [{ name: 'render:sample', passed: true }]) } as LookRenderer);
    const pub = await api.post(`/api/settings/looks/${res.body.look.slug}/publish`);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body.look.status).toBe('ready');
  });

  it('refuses a look that names a pack file its version does not carry, at import and at try; nothing is created', async () => {
    const file = pictureFile();
    const unknown = `pack:${'ab'.repeat(32)}`;
    await publish(withPicture(file, unknown), { files: [file] });
    const api = await admin();
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('does not carry');
    expect(await lookRows()).toEqual([]);
    setLookRenderer({ preview: async () => { throw new Error('must not draw'); }, gate: async () => [] } as unknown as LookRenderer);
    const tried = await api.post('/api/packs/test-pack/versions/1/try', { lookId: 'clean' });
    expect(tried.status).toBe(422);
  });

  it('refuses a version whose manifest no longer matches its hash', async () => {
    const { version } = await publish(testPack());
    await t.prisma.$executeRawUnsafe('ALTER TABLE pack_versions DISABLE TRIGGER USER');
    try { await t.prisma.packVersion.update({ where: { id: version.id }, data: { hash: '0'.repeat(64) } }); } finally { await t.prisma.$executeRawUnsafe('ALTER TABLE pack_versions ENABLE TRIGGER USER'); }
    expect((await (await admin()).post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' })).status).toBe(422);
    expect(await lookRows()).toEqual([]);
  });

  it('refuses an import from a hidden pack, a look the pack does not hold, and a company that holds the most looks', async () => {
    await publish(testPack(), { status: 'hidden' });
    const api = await admin();
    expect((await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' })).status).toBe(404);
    await t.prisma.pack.update({ where: { slug: 'test-pack' }, data: { status: 'listed' } });
    expect((await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'retail' })).status).toBe(404);
    const { MAX_LOOKS } = await engineImport<{ MAX_LOOKS: number }>('design/look');
    for (let i = 0; i < MAX_LOOKS; i++) await dbFor(t.deps, t.scope).brandLook.create({ data: { companyId: t.company.id, slug: `filler-${i}`, name: `Filler ${i}`, definition: {}, origin: 'starter', engineSchema: 1 } });
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'clean' });
    expect(res.status).toBe(409);
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(MAX_LOOKS);
  });
});

describe('createOwnLook', () => {
  const loud = () => structuredClone(pe.shippedPack().looks.find((l: Json) => l.id === 'loud'));

  it('writes one usage rule per design and the enabled flags, and refuses a rule naming calendar entries', async () => {
    const looks = createLooks(t.deps);
    const actor = await t.createUser('admin');
    const { compositions, ...settings } = loud();
    const made = await looks.createOwnLook(t.scope, actor, {
      settings: { ...settings, name: 'Drafted' },
      compositions: compositions.map((c: Json, i: number) => ({ kind: c.kind, definition: c, enabled: i !== 1, ...(i === 0 ? { rule: { maxUses: 4 } } : {}) })),
      rowOrigin: 'drafted',
    });
    expect(made.slug).toBe('drafted');
    expect(made.origin).toBe('drafted');
    const [row] = await lookRows();
    expect(row!.compositions).toHaveLength(compositions.length);
    expect(row!.compositions.every((c) => c.rule)).toBe(true);
    expect(row!.packVersionId).toBeNull();
    expect(row!.importedHash).toBeNull();
    const first = row!.compositions.find((c) => c.kind === compositions[0].kind && c.position === 0)!;
    expect(first.rule).toMatchObject({ maxUses: 4, minGapDays: 0 });
    expect(row!.compositions.filter((c) => !c.enabled)).toHaveLength(1);
    await expect(looks.createOwnLook(t.scope, actor, {
      settings: { ...settings, name: 'Other' }, compositions: [{ kind: compositions[0].kind, definition: compositions[0], enabled: true, rule: { when: 'occasions', calendarEntryIds: ['00000000-0000-4000-8000-000000000001'] } }], rowOrigin: 'drafted',
    })).rejects.toMatchObject({ status: 400 });
    expect(await dbFor(t.deps, t.scope).brandLook.count()).toBe(1);
  });

  it('keeps a gate record only when the gate made it in this process for that very design; any other is dropped and publish runs the gate again', async () => {
    const actor = await t.createUser('admin');
    const looks = createLooks(t.deps); // the real gate (validation; no renderer in tests)
    const gated: string[] = [];
    const counting = createLooks(t.deps, { runGate: async ({ definitionHash }) => { gated.push(definitionHash); return { engineVersion: 'another-engine', definitionHash, at: new Date().toISOString(), passed: true, checks: [{ name: 'validate', passed: true }] }; } });
    const { compositions, ...settings } = loud();
    const [record] = await looks.gateCompositions(t.scope, { ...settings, compositions }, [{ kind: compositions[0].kind, definition: compositions[0] }]);
    expect(record!.passed).toBe(true);
    const [otherEngine] = await counting.gateCompositions(t.scope, { ...settings, compositions }, [{ kind: compositions[0].kind, definition: compositions[0] }]);
    const make = (name: string, gates: Array<GateRecord | Json | undefined>) => looks.createOwnLook(t.scope, actor, {
      settings: { ...settings, name }, rowOrigin: 'drafted',
      compositions: compositions.map((c: Json, i: number) => ({ kind: c.kind, definition: c, enabled: true, ...(gates[i] ? { gate: gates[i] as GateRecord } : {}) })),
    });
    // the gate's own record for design 0 (kept), given also to design 1 (another definition: dropped)
    const kept = await make('Kept', [record, record]);
    // a copy with every field right, the same through JSON (an AI answer, a job payload), and the gate's record under another engine
    const forged = await make('Forged', [structuredClone(record)]);
    const viaJson = await make('Via json', [JSON.parse(JSON.stringify(record))]);
    const other = await make('Other engine', [otherEngine]);
    const firstOf = async (slug: string) => {
      const row = (await lookRows()).find((r) => r.slug === slug)!;
      const at = (k: string, p: number) => row.compositions.find((c) => c.kind === k && c.position === p)!;
      return { first: at(compositions[0].kind, 0), second: at(compositions[1].kind, compositions[1].kind === compositions[0].kind ? 1 : 0) };
    };
    expect((await firstOf(kept.slug)).first.gate).toEqual(record);
    expect((await firstOf(kept.slug)).second.gate).toBeNull();
    for (const l of [forged, viaJson, other]) expect((await firstOf(l.slug)).first.gate, l.slug).toBeNull();
    // publishing: the forged look's first design is gated again; the kept record is reused
    const firstHash = await compositionHash(compositions[0]);
    gated.length = 0;
    await counting.publishLook(t.scope, actor, forged.slug);
    expect(gated).toContain(firstHash);
    gated.length = 0;
    await counting.publishLook(t.scope, actor, kept.slug);
    expect(gated).not.toContain(firstHash);
    expect(gated.length).toBeGreaterThan(0);
  });
});

describe('imports and updates', () => {
  async function imported(api: Api, lookId = 'clean') {
    const res = await api.post('/api/packs/test-pack/versions/1/import', { lookId });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.look.slug as string;
  }
  const v2 = () => testPack((d) => { d.looks[0].compositions[0].name = 'Statement, again'; d.looks[0].compositions.push(structuredClone(d.looks[0].compositions[0])); d.looks[0].compositions.at(-1).name = 'Statement, third'; d.rules.clean['statement/2'] = { maxUses: 9 }; });

  it('reports updateAvailable only when a newer listed version holds the same look', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    let list = (await api.get('/api/packs/imports')).body.imports;
    expect(list).toEqual([expect.objectContaining({ slug, pack: { slug: 'test-pack', name: 'Test pack' }, version: 1, lookId: 'clean', edited: false, updateAvailable: false })]);
    await publish(testPack((d) => { d.looks = d.looks.filter((l: Json) => l.id === 'loud'); d.rules = {}; }));
    expect((await api.get('/api/packs/imports')).body.imports[0].updateAvailable).toBe(false);
    await publish(v2());
    list = (await api.get('/api/packs/imports')).body.imports;
    expect(list[0]).toMatchObject({ updateAvailable: true, latestVersion: 3 });
    await t.prisma.pack.update({ where: { slug: 'test-pack' }, data: { status: 'hidden' } });
    expect((await api.get('/api/packs/imports')).body.imports[0].updateAvailable).toBe(false);
    // editors read the list too
    expect((await t.api(await t.signIn(await t.createUser('editor'))).get('/api/packs/imports')).status).toBe(200);
  });

  it('updates an unedited look in place: new designs wait in drafts for the gate, what is drawn does not change', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    const before = (await lookRows())[0]!;
    const { version } = await publish(v2());
    expect((await api.post(`/api/packs/imports/${slug}/update`, {})).status).toBe(400);
    const res = await api.post(`/api/packs/imports/${slug}/update`, { confirm: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.mode).toBe('in-place');
    expect(res.body.look.slug).toBe(slug);
    const rows = await lookRows();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.packVersionId).toBe(version.id);
    expect(row.origin).toBe('pack:test-pack@2');
    expect(row.status).toBe('draft');
    const statements = row.compositions.filter((c) => c.kind === 'statement').sort((a, b) => a.position - b.position);
    const old = before.compositions.filter((c) => c.kind === 'statement').sort((a, b) => a.position - b.position);
    // the changed design: its definition (what is drawn) as it was, the new one in its draft, its rule kept
    expect(statements[0]!.definition).toEqual(old[0]!.definition);
    expect((statements[0]!.draft as Json).name).toBe('Statement, again');
    expect(statements[0]!.rule!.id).toBe(old[0]!.rule!.id);
    // an unchanged design gets no draft
    expect(statements[1]!.draft).toBeNull();
    // a new slot: added switched off, with the pack's rule for it
    expect(statements).toHaveLength(3);
    expect(statements[2]!.enabled).toBe(false);
    expect(statements[2]!.rule).toMatchObject({ maxUses: 9 });
    expect(row.importedHash).not.toBe(before.importedHash);
    // nothing new is drawn until the drafts pass the gate; then the look still counts as unedited
    // updateAvailable clears at once; the designs still waiting to be published are counted until they are
    expect((await api.get('/api/packs/imports')).body.imports[0]).toMatchObject({ version: 2, updateAvailable: false, waiting: 1 });
    for (const c of statements.filter((x) => x.draft)) expect((await api.post(`/api/settings/looks/${slug}/compositions/${c.id}/publish`)).status).toBe(200);
    expect((await api.get('/api/packs/imports')).body.imports[0]).toMatchObject({ edited: false, version: 2, updateAvailable: false, waiting: 0 });
    const audit = await dbFor(t.deps, t.scope).auditLog.findFirst({ where: { action: 'look.pack_update' } });
    expect(audit?.detail).toMatchObject({ look: slug, mode: 'in-place', from: 'pack:test-pack@1', to: 'pack:test-pack@2' });
  });

  it('makes a new look beside an edited one, which stays as it was', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    const look = (await api.get(`/api/settings/looks/own:${slug}`)).body.look;
    expect((await api.put(`/api/settings/looks/${slug}/settings`, { definition: { ...look.definition, description: 'Ours now' } })).status).toBe(200);
    const edited = JSON.stringify((await lookRows())[0]);
    await publish(v2());
    expect((await api.get('/api/packs/imports')).body.imports[0]).toMatchObject({ edited: true, updateAvailable: true });
    const res = await api.post(`/api/packs/imports/${slug}/update`, { confirm: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.mode).toBe('new');
    expect(res.body.look.slug).toBe(`${slug}-2`);
    expect(res.body.look.status).toBe('draft');
    expect(res.body.look.origin).toBe('pack:test-pack@2');
    const rows = await lookRows();
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows.find((r) => r.slug === slug))).toBe(edited);
  });

  it('counts a changed usage rule or a design switched off as an edit', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    const comp = (await lookRows())[0]!.compositions[0]!;
    expect((await api.patch(`/api/settings/looks/${slug}/compositions/${comp.id}/rule`, { maxUses: 3 })).status).toBe(200);
    await publish(v2());
    expect((await api.post(`/api/packs/imports/${slug}/update`, { confirm: true })).body.mode).toBe('new');
    const other = await imported(api, 'loud');
    const loud = (await lookRows()).find((r) => r.slug === other)!.compositions[0]!;
    expect((await api.patch(`/api/settings/looks/${other}/compositions/${loud.id}`, { enabled: false })).status).toBe(200);
    expect((await api.get('/api/packs/imports')).body.imports.find((i: Json) => i.slug === other).edited).toBe(true);
  });

  // the look in use: published and made active (a saved brand first)
  async function inUse(api: Api, slug: string) {
    await dbFor(t.deps, t.scope).brandProfile.create({ data: { companyId: t.company.id, settings: currentSettings(null) as object } });
    expect((await api.post(`/api/settings/looks/${slug}/publish`)).status).toBe(200);
    await createLooks(t.deps).setActiveLook(t.scope, await t.createUser('admin'), `own:${slug}`);
  }
  const activeRef = async () => (await dbFor(t.deps, t.scope).brandProfile.findUniqueOrThrow({ where: { companyId: t.company.id } })).activeLookRef;

  it('never changes what the look in use draws: a version that changes its settings becomes a new look beside it', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    await inUse(api, slug);
    const before = JSON.stringify((await lookRows()).find((r) => r.slug === slug));
    await publish(testPack((d) => { d.looks[0].description = 'Version two says otherwise'; }));
    const res = await api.post(`/api/packs/imports/${slug}/update`, { confirm: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.mode).toBe('new');
    expect(res.body.reason).toMatch(/in use/);
    expect(res.body.look.slug).toBe(`${slug}-2`);
    expect(JSON.stringify((await lookRows()).find((r) => r.slug === slug))).toBe(before);
    expect(await activeRef()).toBe(`own:${slug}`);
  });

  it('updates the look in use in place when only its designs change: drafts only, nothing drawn changes', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    await inUse(api, slug);
    const before = (await lookRows())[0]!;
    await publish(v2());
    const res = await api.post(`/api/packs/imports/${slug}/update`, { confirm: true });
    expect(res.body.mode).toBe('in-place');
    const after = (await lookRows())[0]!;
    expect(after.definition).toEqual(before.definition);
    const drawn = (r: typeof before) => r.compositions.filter((c) => c.enabled).map((c) => c.definition);
    expect(drawn(after)).toEqual(drawn(before));
    expect(await activeRef()).toBe(`own:${slug}`);
  });

  it('makes a new look when the new version\'s settings do not fit the look\'s designs as they are', async () => {
    const swiss = () => structuredClone(pe.shippedPack().looks.find((l: Json) => l.id === 'swiss'));
    await publish(testPack((d) => { d.looks = [swiss()]; d.rules = {}; }));
    const api = await admin();
    const slug = (await api.post('/api/packs/test-pack/versions/1/import', { lookId: 'swiss' })).body.look.slug;
    const before = JSON.stringify((await lookRows())[0]);
    // version 2: the text face loses its 500 weight, and the designs that set 500 drop it; the old designs do not fit those settings
    const next = swiss();
    next.fonts.text.weights = [400];
    next.type.item.weight = 400;
    for (let n = 0; n < 20; n++) {
      const found = validateLook(next, 'look').map((p) => /compositions\[(\d+)\]\.elements\[(\d+)\]\.weight/.exec(p)).filter((m): m is RegExpExecArray => !!m);
      if (!found.length) break;
      for (const [, i, j] of found) delete next.compositions[Number(i)].elements[Number(j)].weight;
    }
    expect(validateLook(next, 'look')).toEqual([]);
    const { compositions: _c, ...nextSettings } = next;
    expect(validateLook({ ...nextSettings, compositions: swiss().compositions }, 'look').length).toBeGreaterThan(0);
    await publish(testPack((d) => { d.looks = [next]; d.rules = {}; }));
    const res = await api.post(`/api/packs/imports/${slug}/update`, { confirm: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.mode).toBe('new');
    expect(res.body.reason).toMatch(/do not fit/);
    expect(JSON.stringify((await lookRows()).find((r) => r.slug === slug))).toBe(before);
  });

  it('refuses an update with nothing newer, and for a look that was not imported', async () => {
    await publish(testPack());
    const api = await admin();
    const slug = await imported(api);
    expect((await api.post(`/api/packs/imports/${slug}/update`, { confirm: true })).status).toBe(409);
    const own = (await api.post('/api/settings/looks/duplicate', { source: 'shipped:retail', slug: 'mine' })).body.look.slug;
    expect((await api.post(`/api/packs/imports/${own}/update`, { confirm: true })).status).toBe(409);
    expect((await api.post('/api/packs/imports/no-such-look/update', { confirm: true })).status).toBe(404);
  });
});
