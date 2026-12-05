// Publishing template packs (the Qerr library every company can import from). The only place a pack version is written: the company app
// never publishes (it seeds its starter pack, `qerr-starter`, which is reserved here).
//
//   check(doc)            validatePackWithRules (with the files' bytes), then the gate: every composition of every look drawn over the
//                         fictional demo brand (brands/demo) with sample, stress and minimal copy. Stores nothing. The answer of the gate
//                         is kept in memory for a while by the document's packHash, so publishing right after an upload draws nothing again.
//   publish(staff, doc)   check again; refuses unless every composition passed. Files first, rows last: the pack's files go to storage
//                         under packs/<packId>/<version>/files/<sha256>.<ext> and the sample pictures under .../previews/<sha256>.jpg
//                         (named by their bytes, so a publish that loses a race can only write the same bytes over a file), then, in one
//                         transaction, the Pack (for a new slug), the PackVersion (version = max + 1), its PackFile rows and the staff audit row. Publishing the
//                         same document again (same packHash) is a conflict; two publishes racing for one version number meet the
//                         [packId, version] unique key and the loser is a conflict.
//   setStatus             listed (offered to companies; refused for a pack with no version) or hidden; audited.
//
// A pack is untrusted data (AGENTS rule 11): it reaches the renderer only through validatePack/validateLook and the interpreter, and
// nothing here writes markup. Each file's bytes are checked against its sha256 and sniffed (validatePack, then again before they are
// copied into a render run); a stored preview is sniffed again when it is read back.
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { StaffDeps, StaffMember } from '../deps.js';
import { aiImport, engineImport } from '../engine.js';
import { HttpError } from '../middleware.js';
import { gatePack, type CompositionGate, type GateFile, type GateRequest } from '../render.js';
import { pinStorage } from '../storage/index.js';

type Json = Record<string, unknown>;

// Slugs staff never publish to: `qerr-starter`, the company app's seeded starter pack (the engine's shippedPack()), and `imports`, a
// segment of the company app's own pack routes (/api/packs/imports/...), which a pack's slug would collide with.
export const RESERVED_SLUGS: readonly string[] = Object.freeze(['qerr-starter', 'imports']);
export const PACK_STATUSES = ['listed', 'hidden'] as const;
export type PackStatus = (typeof PACK_STATUSES)[number];
// How long, and how many, gate answers are kept for a publish that follows an upload.
export const GATE_CACHE_MS = 60 * 60_000;
export const GATE_CACHE_MAX = 4;

export type PackGate = (req: GateRequest) => Promise<CompositionGate[]>;
// Gate answers by packHash (created with the app: StaffDeps.packGateCache).
export type PackGateCache = Map<string, { at: number; gates: CompositionGate[] }>;

export interface PackFileDoc {
  sha256: string;
  kind: 'picture' | 'font';
  name: string;
  mediaType: string;
  licence: string;
  source: string;
  credit: string;
  weights?: [number, number];
  style?: 'normal' | 'italic';
  data?: string;
}
export interface PackDoc {
  format: string;
  slug: string;
  name: string;
  description: string;
  looks: Json[];
  rules?: Json;
  files: PackFileDoc[];
}

// What staff see of one composition after the gate: the sample picture (a data: URI, JPEG) and each check.
export interface PreviewView {
  lookId: string;
  kind: string;
  index: number;
  name: string;
  passed: boolean;
  checks: Array<{ name: string; passed: boolean; message?: string }>;
  image?: string;
}

interface AiMod { validatePackWithRules(doc: unknown, opts?: { withData?: boolean }): string[] }
interface PackMod { packHash(doc: unknown): string }
interface AssetsMod { sniff(buf: Buffer): string | null }

const EXT: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/webp': 'webp', 'font/woff2': 'woff2' };
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const isUniqueViolation = (e: unknown) => (e as { code?: unknown })?.code === 'P2002';

export const packKey = (packId: string, version: number, area: 'files' | 'previews', name: string) => `packs/${packId}/${version}/${area}/${name}`;

// The problem sentence of a composition that failed the gate.
const gateProblem = (g: CompositionGate) =>
  `looks[${JSON.stringify(g.lookId)}] ${g.kind} ${g.index + 1} ("${g.name}"): ${g.checks.filter((c) => !c.passed).map((c) => c.message ?? c.name).join('; ')}`.slice(0, 600);

export function createPackPublisher(deps: Pick<StaffDeps, 'prisma' | 'storage' | 'now' | 'packGate' | 'packGateCache' | 'config'>) {
  const runGate: PackGate = deps.packGate ?? gatePack;
  const cache = deps.packGateCache;

  // Gate runs in progress by packHash: a second upload of the same pack (a retry, a double click) joins the run instead of queuing
  // another one behind it on the one Chrome.
  const running = new Map<string, Promise<CompositionGate[]>>();

  async function gateOf(hash: string, doc: PackDoc): Promise<CompositionGate[]> {
    const now = deps.now().getTime();
    for (const [k, v] of cache) if (now - v.at > GATE_CACHE_MS) cache.delete(k);
    const hit = cache.get(hash);
    if (hit) return hit.gates;
    const inFlight = running.get(hash);
    if (inFlight) return inFlight;
    const files: GateFile[] = doc.files.map((f) => ({
      sha256: f.sha256, kind: f.kind, mediaType: f.mediaType, bytes: Buffer.from(f.data ?? '', 'base64'),
      ...(f.weights ? { weights: f.weights } : {}), ...(f.style ? { style: f.style } : {}),
    }));
    // The Chrome CHROME_PATH names (config.chromePath), else the one the engine finds
    const run = runGate({ looks: doc.looks, files, chromePath: deps.config.chromePath ?? null }).then((gates) => {
      // Only a whole answer is kept; a run the renderer could not finish (no Chrome, a file that lies) is drawn again next time.
      if (gates.length && !gates.some((g) => g.incomplete)) {
        if (cache.size >= GATE_CACHE_MAX) cache.delete(cache.keys().next().value!);
        cache.set(hash, { at: deps.now().getTime(), gates });
      }
      return gates;
    });
    running.set(hash, run);
    try {
      return await run;
    } finally {
      running.delete(hash);
    }
  }

  // validatePackWithRules (with the files' bytes) and the reserved slug. -> the problems, and the packHash when there are none.
  async function validate(doc: unknown): Promise<{ problems: string[]; hash: string | null }> {
    const ai = await aiImport<AiMod>();
    const problems = ai.validatePackWithRules(doc, { withData: true });
    const d = doc as PackDoc;
    if (d && typeof d === 'object' && RESERVED_SLUGS.includes(d.slug)) problems.push(`slug: "${d.slug}" is reserved (${d.slug === 'qerr-starter' ? 'the pack the app seeds from its own looks' : 'a word of the company app\'s own routes'}); choose another slug`);
    if (problems.length) return { problems, hash: null };
    return { problems, hash: (await engineImport<PackMod>('design/pack')).packHash(d) };
  }

  // The gate of a valid pack: problems for every composition that failed (empty when all passed).
  async function gated(hash: string, d: PackDoc): Promise<{ problems: string[]; gates: CompositionGate[] }> {
    const gates = await gateOf(hash, d);
    if (gates.length !== d.looks.reduce((n, l) => n + (Array.isArray(l.compositions) ? l.compositions.length : 0), 0)) {
      return { problems: ['gate: not every composition was drawn; upload the pack again'], gates };
    }
    return { problems: gates.filter((g) => !g.passed).map(gateProblem), gates };
  }

  // -> { problems, gates, hash }. problems is empty only when the pack is sound and every composition passed the gate. The gate runs only
  // for a pack that validates (it draws nothing that validatePack refuses).
  async function check(doc: unknown): Promise<{ problems: string[]; gates: CompositionGate[]; hash: string | null }> {
    const v = await validate(doc);
    if (!v.hash) return { problems: v.problems, gates: [], hash: null };
    return { ...(await gated(v.hash, doc as PackDoc)), hash: v.hash };
  }

  const view = (g: CompositionGate): PreviewView => ({
    lookId: g.lookId, kind: g.kind, index: g.index, name: g.name, passed: g.passed, checks: g.checks,
    ...(g.preview ? { image: `data:image/jpeg;base64,${g.preview.toString('base64')}` } : {}),
  });

  const raced = (slug: string) => ({ ok: false as const, status: 409 as const, problems: [`Another publish of "${slug}" got there first; reload and check the versions before publishing again`] });

  async function publish(staff: StaffMember, doc: unknown) {
    const valid = await validate(doc);
    if (!valid.hash) return { ok: false as const, status: 422 as const, problems: valid.problems, previews: [] };
    const d = doc as PackDoc;
    const hash = valid.hash;
    // The same document again is answered before anything is drawn.
    const existing = await deps.prisma.pack.findUnique({ where: { slug: d.slug } });
    if (existing) {
      const same = await deps.prisma.packVersion.findUnique({ where: { packId_hash: { packId: existing.id, hash } }, select: { version: true } });
      if (same) return { ok: false as const, status: 409 as const, problems: [`This document is already published as version ${same.version} of "${d.slug}"`] };
    }
    const checked = await gated(hash, d);
    if (checked.problems.length) return { ok: false as const, status: 422 as const, problems: checked.problems, previews: checked.gates.map(view) };
    // A new pack's id is chosen here and its row written last, with the version: a publish that fails while writing files leaves no Pack.
    const packId = existing?.id ?? randomUUID();
    const top = existing ? await deps.prisma.packVersion.aggregate({ where: { packId }, _max: { version: true } }) : null;
    const version = (top?._max.version ?? 0) + 1;

    // Files first: the pack's files and the sample pictures, each named by the sha256 of its bytes, all to one storage (a storage
    // save during the publish cannot split the version across two buckets).
    const storage = await pinStorage(deps.storage);
    const files: Prisma.PackFileCreateManyVersionInput[] = [];
    for (const f of d.files) {
      const bytes = Buffer.from(f.data!, 'base64');
      if (sha256(bytes) !== f.sha256) throw new HttpError(400, 'A pack file does not match its sha256');
      const storageKey = packKey(packId, version, 'files', `${f.sha256}.${EXT[f.mediaType]}`);
      await storage.putObject(storageKey, bytes, f.mediaType);
      files.push({ sha256: f.sha256, kind: f.kind, name: f.name, mediaType: f.mediaType, size: bytes.length, licence: f.licence, source: f.source, credit: f.credit, storageKey });
    }
    const previews: Array<{ lookId: string; kind: string; index: number; key: string }> = [];
    for (const g of checked.gates) {
      if (!g.preview) continue;
      const key = packKey(packId, version, 'previews', `${sha256(g.preview)}.jpg`);
      await storage.putObject(key, g.preview, 'image/jpeg');
      previews.push({ lookId: g.lookId, kind: g.kind, index: g.index, key });
    }

    // Rows last, in one transaction: the Pack (made, or its name and description brought up to date), the version, its files, the audit.
    const manifest = { ...d, files: d.files.map(({ data: _data, ...rest }) => rest) };
    try {
      const { pack, row } = await deps.prisma.$transaction(async (tx) => {
        const pack = existing
          ? await tx.pack.update({ where: { id: packId }, data: { name: d.name, description: d.description } })
          : await tx.pack.create({ data: { id: packId, slug: d.slug, name: d.name, description: d.description } });
        const row = await tx.packVersion.create({
          data: {
            packId, version, hash, manifest: manifest as unknown as Prisma.InputJsonValue, previews: previews as unknown as Prisma.InputJsonValue,
            publishedByStaffId: staff.id, publishedAt: deps.now(), files: { createMany: { data: files } },
          },
        });
        await tx.staffAuditLog.create({ data: { staffId: staff.id, action: 'pack.publish', detail: { slug: d.slug, packId, version, hash } } });
        return { pack, row };
      });
      return { ok: true as const, pack: { slug: pack.slug, status: pack.status }, version: row.version, hash };
    } catch (e) {
      // the slug taken by a pack made meanwhile, or the version number by another publish
      if (!isUniqueViolation(e)) throw e;
      return raced(d.slug);
    }
  }

  // -> the pack, null when there is none, or 'empty' when it would be listed with no version to import.
  async function setStatus(staff: StaffMember, slug: string, status: PackStatus) {
    return deps.prisma.$transaction(async (tx) => {
      const pack = await tx.pack.findUnique({ where: { slug }, include: { _count: { select: { versions: true } } } });
      if (!pack) return null;
      if (status === 'listed' && pack._count.versions === 0) return 'empty' as const;
      const changed = await tx.pack.update({ where: { id: pack.id }, data: { status } });
      await tx.staffAuditLog.create({ data: { staffId: staff.id, action: 'pack.status', detail: { slug, packId: pack.id, from: pack.status, to: status } } });
      return changed;
    });
  }

  // Every pack with its versions (newest first) and links to each version's stored sample pictures.
  async function list() {
    const packs = await deps.prisma.pack.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        slug: true, name: true, description: true, status: true, createdAt: true,
        versions: { orderBy: { version: 'desc' }, select: { version: true, hash: true, publishedAt: true, publishedByStaffId: true, previews: true, _count: { select: { files: true } } } },
      },
    });
    return packs.map((p) => ({
      slug: p.slug, name: p.name, description: p.description, status: p.status, createdAt: p.createdAt,
      versions: p.versions.map((v) => ({
        version: v.version, hash: v.hash, publishedAt: v.publishedAt, publishedByStaffId: v.publishedByStaffId, files: v._count.files,
        previews: (Array.isArray(v.previews) ? (v.previews as Json[]) : []).map((x, n) => ({
          lookId: String(x.lookId), kind: String(x.kind), index: Number(x.index), url: `/api/packs/${p.slug}/versions/${v.version}/previews/${n}`,
        })),
      })),
    }));
  }

  // One stored sample picture, found by its place in the version's preview list (the storage key comes from the row, never the URL),
  // sniffed again before it is served. null when there is no such picture.
  async function preview(slug: string, version: number, n: number): Promise<Buffer | null> {
    const row = await deps.prisma.packVersion.findFirst({ where: { pack: { slug }, version }, select: { previews: true } });
    const list = Array.isArray(row?.previews) ? (row.previews as Json[]) : [];
    const key = list[n]?.key;
    if (typeof key !== 'string' || !key.startsWith('packs/')) return null;
    const bytes = await deps.storage.getObject(key).catch(() => null);
    if (!bytes) return null;
    const assets = await engineImport<AssetsMod>('design/assets');
    if (assets.sniff(bytes) !== 'image/jpeg') throw new HttpError(500, 'A stored preview is not a JPEG picture');
    return bytes;
  }

  return { check, view, publish, setStatus, list, preview };
}
export type PackPublisher = ReturnType<typeof createPackPublisher>;
