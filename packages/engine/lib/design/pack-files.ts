// The files of a template pack a brand draws with, read for a page. A look names a pack file only as pack:<sha256>; the brand lists the files it
// carries (brand.json packFiles, validated by packFilesProblems below, which validateBrand runs): the sha, the kind (picture or font) and where the app put the file
// (`<brand folder>/pack-files/<sha256>.<ext>`, or a run's own copy, relative to the repository root). This is the one place such a file is read:
// found through that list alone, kept inside the repository, its bytes held to the sha and its type (sniffed from the bytes) to the kind. A file
// the brand does not list, or that is not there, is a DesignError naming the sha: never a fallback font or an empty box.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../core.ts';
import { DesignError } from './errors.ts';
import { sniff, MAX_IMAGE_BYTES } from './assets.ts';
import { PACK_REF, packSha } from './look-desc.ts';
import type { LookPackFile } from './look-validate.ts';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- the files of a template pack the brand draws with (brand.json packFiles) ----
// [{ sha256, kind: 'picture' | 'font', file, weights?: [lighter, heavier], style?: 'normal' | 'italic' }]: the app writes each file the brand's
// looks name into `<brand folder>/pack-files/<sha256>.<ext>` (or a run's own copy of it) and lists it here. A look names a file only as
// pack:<sha256>; the renderer finds it through this list alone (pack-files.ts), checks its bytes against the sha and its type against the kind.
// `file` is relative to the repository root and stays inside it, in a folder named pack-files, named by its sha and its type's extension.
export const MAX_PACK_FILES = 64;
const PACK_SHA = /^[0-9a-f]{64}$/;
export const PACK_EXTS = Object.freeze({ picture: ['png', 'webp'], font: ['woff2'] });
const PACK_FILE_KEYS = ['sha256', 'kind', 'file', 'weights', 'style'];
const packFilePathOk = (p, sha, kind) => {
  if (typeof p !== 'string' || p.length > 300 || !/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(p) || p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) return false;
  const parts = p.split('/'), m = /^([0-9a-f]{64})\.([a-z0-9]+)$/.exec(parts[parts.length - 1]);
  return parts.length >= 2 && parts[parts.length - 2] === 'pack-files' && !!m && m[1] === sha && (PACK_EXTS[kind] ?? []).includes(m[2]);
};
export function packFilesProblems(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > MAX_PACK_FILES) return [`brand.json: packFiles must be a list of up to ${MAX_PACK_FILES} files of a template pack`];
  const e = [], seen = new Set();
  list.forEach((f, i) => {
    const w = `brand.json: packFiles[${i}]`;
    if (!isObj(f)) return e.push(`${w} must be an object { sha256, kind, file }`);
    const extra = Object.keys(f).filter((k) => !PACK_FILE_KEYS.includes(k));
    if (extra.length) e.push(`${w} has unknown entries (${extra.map((k) => (/^[A-Za-z0-9_]{1,24}$/.test(k) ? k : '?')).join(', ')})`);
    if (typeof f.sha256 !== 'string' || !PACK_SHA.test(f.sha256)) e.push(`${w}.sha256 must be the sha256 of the file (64 lowercase hex)`);
    else if (seen.has(f.sha256)) e.push(`${w} lists the same file twice`);
    else seen.add(f.sha256);
    if (f.kind !== 'picture' && f.kind !== 'font') e.push(`${w}.kind must be picture or font`);
    else if (!packFilePathOk(f.file, f.sha256, f.kind)) e.push(`${w}.file must be the relative path of the file inside the repository, in a pack-files folder, named by its sha256 and ${PACK_EXTS[f.kind].map((x) => `.${x}`).join(' or ')}`);
    if (f.weights !== undefined && !(f.kind === 'font' && Array.isArray(f.weights) && f.weights.length === 2 && f.weights.every((x) => Number.isInteger(x) && x >= 100 && x <= 900) && f.weights[0] <= f.weights[1])) e.push(`${w}.weights must be, for a font, the weights it covers: [lighter, heavier], each from 100 to 900`);
    if (f.style !== undefined && !(f.kind === 'font' && (f.style === 'normal' || f.style === 'italic'))) e.push(`${w}.style must be, for a font, normal or italic`);
  });
  return e;
}
export const PACK_TYPES = Object.freeze({ picture: ['image/png', 'image/webp'], font: ['font/woff2'] });
// A pack font is embedded in the page as base64: far smaller than a picture may be. The one limit for a pack font: the pack's own
// validator (PACK_LIMITS.fontBytes in pack.ts) reads it from here.
export const MAX_PACK_FONT_BYTES = 2 * 1024 * 1024;
const EXT_OF = { 'image/png': 'png', 'image/webp': 'webp', 'font/woff2': 'woff2' };

export type BrandPackFile = LookPackFile & { file: string };

// The brand's pack file with this sha, or a DesignError: the list must be well formed (validateBrand) and name the sha as `kind`.
export function packEntry(brand: Record<string, any>, sha: string, kind: 'picture' | 'font'): BrandPackFile {
  if (!/^[0-9a-f]{64}$/.test(String(sha))) throw new DesignError('a pack file is named by its sha256 (64 lowercase hex)');
  const list = brand?.packFiles;
  if (list === undefined || packFilesProblems(list).length) throw new DesignError(`pack file ${sha}: the brand lists no files of a template pack (or its list is not valid), so it cannot be drawn`);
  const f = list.find((x) => x.sha256 === sha);
  if (!f) throw new DesignError(`pack file ${sha} is not one of the brand's pack files, so it cannot be drawn`);
  if (f.kind !== kind) throw new DesignError(`pack file ${sha} is a ${f.kind}; it is used here as a ${kind}`);
  return f;
}

// Reads one pack file of the brand: { type, buf, entry }. The path is the list's (checked again here: relative, in a pack-files folder, named by
// the validated sha and the extension of its kind, inside the repository after links are followed); the bytes must hash to the sha and sniff as
// a type of the kind, matching the file's extension.
export function readPackFile(brand: Record<string, any>, sha: string, kind: 'picture' | 'font'): { type: string; buf: Buffer; entry: BrandPackFile } {
  const entry = packEntry(brand, sha, kind);
  const root = brand?.root ?? ROOT;
  const abs = path.resolve(root, entry.file);
  let real: string, realRoot: string;
  try { realRoot = fs.realpathSync(root); } catch { realRoot = root; }
  try { real = fs.realpathSync(abs); } catch { throw new DesignError(`pack file ${sha} is missing (the brand lists it, but it is not in its pack-files folder)`); }
  const inside = path.relative(realRoot, real);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) throw new DesignError(`pack file ${sha} is outside the repository`);
  const st = fs.statSync(real);
  if (!st.isFile()) throw new DesignError(`pack file ${sha} is not a file`);
  if (st.size > (kind === 'font' ? MAX_PACK_FONT_BYTES : MAX_IMAGE_BYTES)) throw new DesignError(`pack file ${sha} is too large`);
  const buf = fs.readFileSync(real);
  if (crypto.createHash('sha256').update(buf).digest('hex') !== sha) throw new DesignError(`pack file ${sha} does not match its sha256 (its bytes changed)`);
  const type = sniff(buf);
  if (!type || !PACK_TYPES[kind].includes(type)) throw new DesignError(`pack file ${sha} is not a ${kind} (it looks like ${type ?? 'something else'})`);
  if (!(PACK_EXTS[kind] as readonly string[]).includes(EXT_OF[type]) || !entry.file.endsWith(`.${EXT_OF[type]}`)) throw new DesignError(`pack file ${sha} is named with another type's extension`);
  return { type, buf, entry };
}

// A ref a look gives a graphic (pack:<sha256>) -> the sha, or null when it names no pack file.
export const packRefSha = (ref: unknown): string | null => (typeof ref === 'string' && PACK_REF.test(ref) ? packSha(ref) : null);
