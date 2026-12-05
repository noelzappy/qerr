// The files of a template pack (pictures and fonts) in every place the app draws a look. A look names a pack file only as `pack:<sha256>`;
// the engine reads it only through the brand's `packFiles` list (brand.json, or a brand held in memory), from a folder named `pack-files`,
// by its sha (packages/engine/lib/design/pack-files.ts). The app puts the files there:
//
//   the company's folder   materialise (brand-settings.ts): the active look's files in state/brands/<companyId>/<hash>/pack-files/, listed in
//                          its brand.json (the folder's hash covers them); render-post and the AI read them from there
//   a look-render run      drawJobs (look-render.ts): a previewed, tried or gated look's files in out/look-render/<uuid>/pack-files/, listed
//                          on the brand in memory; removed with the run
//
// Every copy is read from storage through packStorage (services/packs.ts readPackFile: keys under packs/ only, sha256 recomputed, bytes
// sniffed against the file's kind) every time. Only the files the look names are copied, and only from the pack version the look came
// from (BrandLook.packVersionId); a sha that version does not carry is refused. Nothing is written to storage, the vault or under brands/;
// a refusal names the pack and the file's hash, never its storage key.
import fs from 'node:fs';
import path from 'node:path';
import type { Deps } from '../deps.js';
import { engineImport } from '../engine/root.js';
import { HttpError } from '../http.js';
import { packFilesOf, type Json, type LookPackFile } from './looks.js';
import { readPackFile } from './packs.js';

// A pack file as brand.json `packFiles` lists it: `file` relative to the repository root, `<...>/pack-files/<sha256>.<ext>`.
export type BrandPackFile = LookPackFile & { file: string };
// One file read and checked, ready to be written.
export interface PackFileCopy { entry: LookPackFile; ext: string; bytes: Buffer }

const EXT: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/webp': 'webp', 'font/woff2': 'woff2' };

// Refused: a file of a template pack a look draws could not be brought in (not carried by the look's pack version, unreadable, or its
// bytes no longer match its sha or kind). The message names the pack and the sha's start, never a storage key.
export class PackFileRefused extends HttpError {
  constructor(message: string) {
    super(422, message);
    this.name = 'PackFileRefused';
  }
}

const lookPackShas = async (look: unknown): Promise<string[]> => (await engineImport<{ lookPackFiles(l: unknown): string[] }>('design/look')).lookPackFiles(look);

// The files of `packVersionId` that `look` names (fonts and pictures, each once), read from storage and checked. None when the look names no
// pack file. A look that names one without a pack version, or a sha its version does not carry, is refused.
export async function packFilesForLook(deps: Pick<Deps, 'prisma' | 'storage'>, packVersionId: string | null | undefined, look: Json): Promise<PackFileCopy[]> {
  const used = [...new Set(await lookPackShas(look))];
  if (!used.length) return [];
  if (!packVersionId) throw new PackFileRefused(`This look names a file of a template pack (${used[0]!.slice(0, 12)}), but it was not imported from one, so it cannot be drawn`);
  const v = await deps.prisma.packVersion.findUnique({ where: { id: packVersionId }, include: { files: true, pack: { select: { name: true } } } });
  if (!v) throw new PackFileRefused('The template pack this look came from is no longer in the library, so its files cannot be drawn');
  const listed = packFilesOf(v.manifest);
  const out: PackFileCopy[] = [];
  for (const sha of used) {
    const entry = listed.find((f) => f.sha256 === sha);
    const row = v.files.find((f) => f.sha256 === sha);
    if (!entry || !row || row.kind !== entry.kind) throw new PackFileRefused(`The ${v.pack.name} pack does not carry a file this look draws (${sha.slice(0, 12)})`);
    const ext = EXT[row.mediaType];
    if (!ext) throw new PackFileRefused(`A file of the ${v.pack.name} pack (${sha.slice(0, 12)}) is of a type that cannot be drawn`);
    let bytes: Buffer;
    try { bytes = await readPackFile(deps, v.pack.name, row); } catch (e) { throw new PackFileRefused((e as Error).message); }
    out.push({ entry, ext, bytes });
  }
  return out;
}

// The name of a pack file inside a `pack-files` folder, as the engine requires it: `<sha256>.<ext>`.
export const packFileName = (f: Pick<PackFileCopy, 'entry' | 'ext'>): string => `${f.entry.sha256}.${f.ext}`;

// Writes the files into `dir` (an absolute folder named pack-files, inside the repository) and lists them for a brand (`packFiles`), their
// paths relative to `root`.
export function writePackFiles(root: string, dir: string, files: PackFileCopy[]): BrandPackFile[] {
  if (path.basename(dir) !== 'pack-files') throw new Error('Pack files go in a folder named pack-files');
  if (!files.length) return [];
  fs.mkdirSync(dir, { recursive: true });
  return files.map((f) => {
    const abs = path.join(dir, packFileName(f));
    fs.writeFileSync(abs, f.bytes);
    return { ...f.entry, file: path.relative(root, abs).split(path.sep).join('/') };
  });
}
