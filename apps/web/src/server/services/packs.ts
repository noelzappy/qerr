// Template packs in the company app: the Qerr library (packs, their versions and files) that every active company reads alike, and the
// looks a company imports from it. A pack is untrusted data (AGENTS.md rule 11): it reaches a company only through the AI library's
// validatePackWithRules (the engine's validatePack plus each rule), validateLook and the interpreter. See docs/design.md ("Packs").
//
//   seedStarterPack(deps)    at start (index.ts): the engine's shipped looks as the listed pack `qerr-starter`, one version per hash
//   packsFor(deps)           the library (list, one version), a pack look tried with the company's brand (nothing stored), the
//                            library's samples of a look with no stored previews (drawn the same way, for every role), import, the
//                            company's imports with `updateAvailable`, and the update a person asks for (services/looks.ts does the writes)
//   readPackFile(deps, ...)  one stored pack file, its sha256 recomputed and its bytes sniffed every time it is read
//
// TENANCY. The pack tables (packs, pack_versions, pack_files) are global: no companyId, the same for every company, never written here
// except by seeding (the staff app publishes). Every company row (the imported looks) is read and written by services/looks.ts through the
// company's scope. Pack files are read only through packStorage (keys under packs/, read-only); nothing a company sends becomes a key.
// No row id of the library is ever answered: packs are named by slug and versions by number.
import { createHash } from 'node:crypto';
import type { PackFile, PackVersion, Pack } from '@prisma/client';
import type { Deps } from '../deps.js';
import { aiImport, engineImport } from '../engine/root.js';
import { conflict, HttpError, notFound } from '../http.js';
import { describeError, logger } from '../log.js';
import type { CompanyScope } from '../scope.js';
import { packStorage, type PackStorage } from '../storage/types.js';
import { lookEngine, lookRenderer, looksFor, packFilesOf, type Json, type Looks, type PreviewSample } from './looks.js';

export const STARTER_SLUG = 'qerr-starter';
// How long a signed link to a stored preview lasts.
const PREVIEW_TTL_SECONDS = 15 * 60;
const SHA = /^[0-9a-f]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

interface PackDocument { format: string; slug: string; name: string; description: string; looks: Json[]; rules?: Record<string, Json>; files: Json[] }
interface PackEngine { packHash(doc: unknown): string; shippedPack(): PackDocument }
const packEngine = () => engineImport<PackEngine>('design/pack');
const validatePackWithRules = async (doc: unknown, opts: { withData?: boolean }) => (await aiImport<{ validatePackWithRules(doc: unknown, opts: { withData?: boolean }): string[] }>()).validatePackWithRules(doc, opts);
const sniffOf = async (buf: Buffer) => (await engineImport<{ sniff(b: Buffer): string | null }>('design/assets')).sniff(buf);

// The one way to the library's files: read-only, keys under packs/ only.
const library = (deps: Pick<Deps, 'storage'>): PackStorage => packStorage(deps.storage);
const withoutData = (doc: PackDocument): PackDocument => ({ ...doc, files: (doc.files ?? []).map(({ data: _data, ...f }) => f) });
const isUnique = (e: unknown) => (e as { code?: string }).code === 'P2002';
// A problem sentence of the validators starts with the JSON path it is about (`files[0].data: ...`); a look's sentence names the look and
// then the path inside it (`looks[1] "loud": compositions[0].elements[0] ...`).
const details = (problems: string[]) => problems.slice(0, 30).map((message) => {
  const m = /^([^\s:]+)(?: "[^"]*": ([A-Za-z0-9_.[\]]+))?/.exec(message);
  return { path: m ? (m[2] ? `${m[1]}.${m[2]}` : m[1]!) : 'pack', message };
});

// ---- seeding ---------------------------------------------------------------------------------------------------------------

// The starter pack: the engine's shipped looks as the listed pack `qerr-starter` (Call 4), so a company can browse and import them. Run at
// every start; idempotent: a version is added only when packHash(shippedPack()) is new (the shipped looks changed), and no company's look
// changes (an update is a person's choice). Two servers starting at once write one pack and one version: the unique keys (slug; packId +
// hash) turn the loser's insert into a read of the winner's row, and a version number taken meanwhile is tried again. A starter pack staff
// hid stays hidden.
export async function seedStarterPack(deps: Pick<Deps, 'prisma'>, opts: { shippedPack?: () => unknown } = {}): Promise<void> {
  const pe = await packEngine();
  const raw = (opts.shippedPack ?? pe.shippedPack)();
  const problems = await validatePackWithRules(raw, {});
  if (problems.length) throw new Error(`The starter pack is not valid: ${problems.slice(0, 3).join('; ')}`);
  const doc = raw as PackDocument;
  if (doc.slug !== STARTER_SLUG) throw new Error(`The starter pack's slug is ${STARTER_SLUG}`);
  const hash = pe.packHash(doc);
  let pack = await deps.prisma.pack.findUnique({ where: { slug: STARTER_SLUG } });
  if (!pack) {
    try { pack = await deps.prisma.pack.create({ data: { slug: STARTER_SLUG, name: doc.name, description: doc.description, status: 'listed' } }); }
    catch (e) { if (!isUnique(e)) throw e; pack = await deps.prisma.pack.findUniqueOrThrow({ where: { slug: STARTER_SLUG } }); }
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await deps.prisma.packVersion.findUnique({ where: { packId_hash: { packId: pack.id, hash } }, select: { id: true } })) return;
    const max = (await deps.prisma.packVersion.aggregate({ where: { packId: pack.id }, _max: { version: true } }))._max.version ?? 0;
    try {
      await deps.prisma.packVersion.create({ data: { packId: pack.id, version: max + 1, hash, manifest: withoutData(doc) as object, previews: [], publishedByStaffId: null } });
      logger.info('pack.seeded', { pack: STARTER_SLUG, version: max + 1 });
      return;
    } catch (e) {
      // another server wrote this hash (the next turn finds it) or took the number (the next turn takes the one after)
      if (!isUnique(e)) throw e;
    }
  }
  throw new Error('The starter pack could not be seeded: its version number kept being taken');
}

// Seeding at start: a failure is logged and the server starts anyway (the library then lacks the starter pack until the next start).
export async function seedStarterPackAtStart(deps: Pick<Deps, 'prisma'>): Promise<void> {
  try { await seedStarterPack(deps); } catch (e) { logger.error('pack.seed_failed', describeError(e)); }
}

// ---- reading stored files --------------------------------------------------------------------------------------------------

const MEDIA: Readonly<Record<string, readonly string[]>> = { picture: ['image/png', 'image/webp'], font: ['font/woff2'] };
// One stored file of a pack version: read through packStorage, its sha256 recomputed and its bytes sniffed every time, so a file changed
// in storage after it was published is never used. A refusal names the pack and the file's hash, never the storage key.
export async function readPackFile(deps: Pick<Deps, 'storage'>, packName: string, file: Pick<PackFile, 'sha256' | 'kind' | 'mediaType' | 'storageKey'>): Promise<Buffer> {
  const which = `a file of the ${packName} pack (${file.sha256.slice(0, 12)})`;
  let bytes: Buffer;
  try { bytes = await library(deps).getObject(file.storageKey); } catch { throw new HttpError(422, `${which} cannot be read from storage`); }
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new HttpError(422, `${which} does not match its sha256: it changed after it was published`);
  const type = await sniffOf(bytes);
  if (!type || type !== file.mediaType || !(MEDIA[file.kind] ?? []).includes(type)) throw new HttpError(422, `${which} is not the ${file.kind} it says it is`);
  return bytes;
}

// ---- the library -----------------------------------------------------------------------------------------------------------

type VersionWithFiles = PackVersion & { files: PackFile[] };
const lookList = (doc: unknown): Json[] => (isObj(doc) && Array.isArray(doc.looks) ? doc.looks.filter(isObj) : []);
const kindCounts = (look: Json) => {
  const out: Record<string, number> = {};
  for (const c of Array.isArray(look.compositions) ? look.compositions.filter(isObj) : []) out[String(c.kind)] = (out[String(c.kind)] ?? 0) + 1;
  return out;
};
const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function packsFor(deps: Pick<Deps, 'prisma' | 'storage'>, opts: { looks?: Looks } = {}) {
  const looks = opts.looks ?? looksFor(deps);

  // The stored previews of a version ([{ lookId, kind, index, key }], drawn by the staff app with the demo brand) that name a file of the
  // version, unsigned.
  function storedPreviews(pack: Pack, v: PackVersion): Json[] {
    const own = `packs/${pack.id}/${v.version}/`;
    const list = (Array.isArray(v.previews) ? (v.previews as unknown[]) : []).filter(isObj).slice(0, 200);
    return list.filter((p) => typeof p.key === 'string' && p.key.startsWith(own) && typeof p.lookId === 'string' && typeof p.kind === 'string' && Number.isInteger(p.index));
  }
  // The stored previews of a version, each with a signed link.
  async function previewsOf(pack: Pack, v: PackVersion) {
    const out: Array<{ lookId: string; kind: string; index: number; url: string }> = [];
    for (const p of storedPreviews(pack, v)) {
      try { out.push({ lookId: String(p.lookId), kind: String(p.kind), index: Number(p.index), url: await library(deps).presignGet(String(p.key), PREVIEW_TTL_SECONDS) }); } catch { /* a preview that cannot be signed is left out */ }
    }
    return out;
  }

  // A listed pack by slug and one of its versions by number; 404 for anything else (a hidden pack reads as none).
  async function listedVersion(slug: string, version: number): Promise<{ pack: Pack; version: VersionWithFiles; latest: number }> {
    if (!SLUG.test(slug) || !Number.isInteger(version) || version < 1) throw notFound('Pack not found');
    const pack = await deps.prisma.pack.findUnique({ where: { slug } });
    if (!pack || pack.status !== 'listed') throw notFound('Pack not found');
    const v = await deps.prisma.packVersion.findUnique({ where: { packId_version: { packId: pack.id, version } }, include: { files: true } });
    if (!v) throw notFound('Pack version not found');
    const latest = (await deps.prisma.packVersion.aggregate({ where: { packId: pack.id }, _max: { version: true } }))._max.version ?? version;
    return { pack, version: v, latest };
  }

  // A version checked whole before a look of it becomes a company's: its manifest still has the hash it was published with, every file it
  // lists is stored, intact (sha256 and bytes) and the kind it says, and the whole document with its bytes passes validatePackWithRules.
  // Any problem refuses (422), naming the pack; nothing is written.
  async function checkedVersion(pack: Pack, v: VersionWithFiles): Promise<PackDocument> {
    const refuse = (problems: string[]) => new HttpError(422, `This version of the ${pack.name} pack did not pass its checks, so nothing was imported`, details(problems));
    const pe = await packEngine();
    const manifest = v.manifest as unknown as PackDocument;
    if (!isObj(manifest) || pe.packHash(manifest) !== v.hash) throw refuse(['pack: does not match the hash it was published with']);
    const files: Json[] = [];
    for (const [i, f] of (Array.isArray(manifest.files) ? manifest.files : []).entries()) {
      const row = isObj(f) && typeof f.sha256 === 'string' && SHA.test(f.sha256) ? v.files.find((x) => x.sha256 === f.sha256) : undefined;
      if (!row || row.kind !== f.kind || row.mediaType !== f.mediaType) throw refuse([`files[${i}]: is not stored with this version`]);
      let bytes: Buffer;
      try { bytes = await readPackFile(deps, pack.name, row); } catch (e) { throw refuse([`files[${i}]: ${(e as Error).message}`]); }
      files.push({ ...f, data: bytes.toString('base64') });
    }
    const problems = await validatePackWithRules({ ...manifest, files }, { withData: true });
    if (problems.length) throw refuse(problems);
    return manifest;
  }
  const lookOf = (doc: unknown, lookId: string) => {
    const look = lookList(doc).find((l) => l.id === lookId);
    if (!look) throw notFound('That look is not in this version of the pack');
    return look;
  };
  const rowOrigin = (slug: string, version: number) => `pack:${slug}@${version}`;

  // The listed packs, each with its latest version: its looks (id, name, description, designs per kind) and its stored previews (signed
  // links; the starter pack has none: the library draws its looks with the company's brand instead, sampleLook).
  async function listPacks() {
    const packs = await deps.prisma.pack.findMany({ where: { status: 'listed' }, orderBy: { createdAt: 'asc' }, take: 100, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    const out = [];
    for (const p of packs.sort((a, b) => Number(b.slug === STARTER_SLUG) - Number(a.slug === STARTER_SLUG))) {
      const v = p.versions[0];
      if (!v) continue;
      out.push({
        slug: p.slug, name: p.name, description: p.description, starter: p.slug === STARTER_SLUG, version: v.version, publishedAt: v.publishedAt,
        looks: lookList(v.manifest).map((l) => ({ id: text(l.id), name: text(l.name), description: text(l.description), kinds: kindCounts(l) })),
        previews: await previewsOf(p, v),
      });
    }
    return out;
  }

  // One version: its looks with their designs per kind (index, name, describe) and the pack's rules for them, its files (never their bytes).
  async function getVersion(slug: string, version: number) {
    const { pack, version: v, latest } = await listedVersion(slug, version);
    const doc = v.manifest as unknown as PackDocument;
    const rules = isObj(doc.rules) ? doc.rules : {};
    return {
      slug: pack.slug, name: pack.name, description: pack.description, starter: pack.slug === STARTER_SLUG, version: v.version, latest: v.version === latest, publishedAt: v.publishedAt,
      looks: lookList(doc).map((l) => {
        const kinds: Record<string, Array<{ index: number; name: string; describe: string }>> = {};
        for (const c of Array.isArray(l.compositions) ? l.compositions.filter(isObj) : []) (kinds[String(c.kind)] ??= []).push({ index: kinds[String(c.kind)]?.length ?? 0, name: text(c.name), describe: text(c.describe) });
        return { id: text(l.id), name: text(l.name), description: text(l.description), origin: text(l.origin), kinds, rules: isObj(rules[text(l.id)]) ? rules[text(l.id)] : {} };
      }),
      files: (Array.isArray(doc.files) ? doc.files.filter(isObj) : []).map((f) => ({ sha256: text(f.sha256), kind: text(f.kind), name: text(f.name), licence: text(f.licence), source: text(f.source), credit: text(f.credit) })),
      previews: await previewsOf(pack, v),
    };
  }

  // A pack look drawn with the company's own brand by the look preview renderer (one picture per kind asked for, or per kind it has). Nothing
  // is stored. The pack files it names are read from storage through readPackFile (sha256 and bytes checked) and copied into the render run
  // only (pack-files.ts). The caller checks there is a renderer (501 otherwise).
  async function tryLook(scope: CompanyScope, userId: string, slug: string, version: number, input: { lookId: string; kinds?: string[] }): Promise<{ samples: PreviewSample[]; superseded?: boolean }> {
    const { version: v } = await listedVersion(slug, version);
    return drawPackLook(scope, userId, v, input);
  }

  // The library's samples of a pack look whose version stores no previews of it (the starter pack is seeded with none), for every role:
  // the look drawn with the company's own brand exactly as tryLook draws it (the same renderer, render queue and sample cache), one picture
  // per kind it has, nothing stored. A look with stored previews is refused (409): the library shows those. The caller checks there is a
  // renderer (501 otherwise).
  async function sampleLook(scope: CompanyScope, userId: string, slug: string, version: number, lookId: string): Promise<{ samples: PreviewSample[]; superseded?: boolean }> {
    const { pack, version: v } = await listedVersion(slug, version);
    if (storedPreviews(pack, v).some((p) => p.lookId === lookId)) throw conflict('This look has stored previews');
    return drawPackLook(scope, userId, v, { lookId });
  }

  async function drawPackLook(scope: CompanyScope, userId: string, v: VersionWithFiles, input: { lookId: string; kinds?: string[] }): Promise<{ samples: PreviewSample[]; superseded?: boolean }> {
    const renderer = lookRenderer();
    if (!renderer) throw new HttpError(500, 'No renderer');
    const look = structuredClone(lookOf(v.manifest, input.lookId));
    const eng = await lookEngine();
    const problems = eng.validateLook(look, 'look', { packFiles: packFilesOf(v.manifest) });
    if (problems.length) throw new HttpError(422, 'This look of the pack cannot be drawn', details(problems));
    const own = Object.keys(kindCounts(look));
    const kinds = input.kinds ?? eng.KINDS.filter((k) => own.includes(k));
    const bad = kinds.find((k) => !eng.KINDS.includes(k));
    if (bad) throw new HttpError(400, `Unknown kind of post: ${bad.slice(0, 20)}`);
    return renderer.preview({ scope, look, kinds, userId, packVersionId: v.id });
  }

  // Imports one look of a listed version as a draft of the company's own (services/looks.ts importLook), after the whole version is checked.
  async function importLook(scope: CompanyScope, actor: Parameters<Looks['importLook']>[1], slug: string, version: number, lookId: string) {
    const { pack, version: v } = await listedVersion(slug, version);
    lookOf(v.manifest, lookId);
    const doc = await checkedVersion(pack, v);
    return looks.importLook(scope, actor, { look: lookOf(doc, lookId), rules: isObj(doc.rules?.[lookId]) ? doc.rules[lookId] : undefined, rowOrigin: rowOrigin(pack.slug, v.version), provenance: { packVersionId: v.id, packLookId: lookId } });
  }

  // The listed versions of each pack asked for that are newer than the oldest version imported from it (with the look ids each holds),
  // newest first: one query per pack, so one pack's many versions never hide another's.
  async function newerVersions(items: Array<{ packId: string; version: number; lookId: string }>) {
    const byPack = new Map<string, Array<{ version: number; lookIds: string[]; id: string }>>();
    const oldest = new Map<string, number>();
    for (const i of items) oldest.set(i.packId, Math.min(oldest.get(i.packId) ?? i.version, i.version));
    for (const [packId, after] of oldest) {
      const rows = await deps.prisma.packVersion.findMany({
        where: { packId, version: { gt: after }, pack: { status: 'listed' } },
        select: { id: true, version: true, manifest: true }, orderBy: { version: 'desc' }, take: 100,
      });
      byPack.set(packId, rows.map((r) => ({ id: r.id, version: r.version, lookIds: lookList(r.manifest).map((l) => text(l.id)) })));
    }
    return byPack;
  }
  const newestFor = (byPack: Awaited<ReturnType<typeof newerVersions>>, item: { packId: string; version: number; lookId: string }) =>
    (byPack.get(item.packId) ?? []).find((v) => v.version > item.version && v.lookIds.includes(item.lookId)) ?? null;

  // The company's imported looks: their pack and version, whether they were edited since, and whether a newer listed version of the pack
  // holds the same look (`updateAvailable`, `latestVersion`).
  async function listImports(scope: CompanyScope) {
    const mine = await looks.importedLooks(scope);
    const byPack = await newerVersions(mine.map((m) => ({ packId: m.packId, version: m.version, lookId: m.packLookId })));
    return mine.map((m) => {
      const newer = newestFor(byPack, { packId: m.packId, version: m.version, lookId: m.packLookId });
      return { slug: m.slug, name: m.name, status: m.status, pack: { slug: m.pack.slug, name: m.pack.name }, version: m.version, lookId: m.packLookId, edited: m.edited, waiting: m.waiting, updateAvailable: !!newer, latestVersion: newer?.version ?? null };
    });
  }

  // Updates one imported look to the newest listed version that holds it (services/looks.ts updateImportedLook: in place when unedited,
  // a new look beside it otherwise). Only a person asks for this; seeding and publishing never change a company's look.
  async function updateImport(scope: CompanyScope, actor: Parameters<Looks['importLook']>[1], slug: string) {
    const imp = await looks.importedRow(scope, slug);
    const current = await deps.prisma.packVersion.findUnique({ where: { id: imp.packVersionId }, select: { packId: true, version: true } });
    if (!current) throw conflict('This look\'s pack version is no longer in the library');
    const newer = newestFor(await newerVersions([{ ...current, lookId: imp.packLookId }]), { ...current, lookId: imp.packLookId });
    if (!newer) throw conflict('There is no newer version of this look in the library');
    const pack = await deps.prisma.pack.findUniqueOrThrow({ where: { id: current.packId } });
    const { version: v } = await listedVersion(pack.slug, newer.version);
    const doc = await checkedVersion(pack, v);
    return looks.updateImportedLook(scope, actor, slug, { look: lookOf(doc, imp.packLookId), rules: isObj(doc.rules?.[imp.packLookId]) ? doc.rules[imp.packLookId] : undefined, rowOrigin: rowOrigin(pack.slug, v.version), provenance: { packVersionId: v.id, packLookId: imp.packLookId } });
  }

  return { listPacks, getVersion, tryLook, sampleLook, importLook, listImports, updateImport };
}
export type Packs = ReturnType<typeof packsFor>;
