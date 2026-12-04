// What the web app shows of a company's brand, read from that company's brand folder (brandDirFor in
// services/brand-settings.ts: state/brands/<companyId>/<hash>/, or the configured pack until it saves one): the name, website
// and time zone, and the file of the logo mark. Colours and fonts stay with the design engine, which is given the same folder
// when it renders. There is no brand of the process: every caller names the company's folder.
import fs from 'node:fs';
import path from 'node:path';
import { engineImport } from './engine/root.js';

export interface BrandInfo {
  name: string;
  website: string;
  tagline: string;
  timezone: string;
  // Where the brand works (brand.json "country", ISO 3166-1 alpha-2), or null when the brand does not say.
  country: string | null;
  logoMarkFile: string | null;
  // The brand's money (brand.json "money"): what it is, and a pattern (matched without regard to case) of other currencies.
  money: { local: string; foreign: string } | null;
}

interface EngineCore {
  ROOT: string;
  repoPath(rel: string): string;
}

const core = await engineImport<EngineCore>('core');

const text = (v: unknown, fallback: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fallback);

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function readBrandInfo(file: string): BrandInfo {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`The brand pack is not usable: ${path.relative(core.ROOT, file)} could not be read (${(e as Error).message}). Set BRAND_DIR to a folder under brands/.`);
  }
  const tz = text(raw.timezone, 'UTC');
  const mark = (raw.logos as { mark?: unknown } | undefined)?.mark;
  let logoMarkFile: string | null = null;
  if (typeof mark === 'string' && mark.endsWith('.png')) {
    const abs = core.repoPath(mark);
    const inside = path.relative(core.ROOT, abs);
    if (!inside.startsWith('..') && !path.isAbsolute(inside) && fs.existsSync(abs)) logoMarkFile = abs;
  }
  const m = raw.money as { local?: unknown; foreign?: unknown } | undefined;
  return {
    name: text(raw.name, 'Qerr'),
    website: text(raw.website, ''),
    tagline: text(raw.tagline, ''),
    timezone: validTimeZone(tz) ? tz : 'UTC',
    country: typeof raw.country === 'string' && /^[A-Z]{2}$/.test(raw.country) ? raw.country : null,
    logoMarkFile,
    money: typeof m?.foreign === 'string' && m.foreign ? { local: typeof m.local === 'string' ? m.local : '', foreign: m.foreign } : null,
  };
}

// The brand of one company's folder (a BrandState from brandDirFor). A written folder never changes (its name is the hash of what
// it holds), so what was read is kept by folder; the configured pack is read again each time, as tests may change it.
const byDir = new Map<string, BrandInfo>();
export function brandInfoFor(state: { dir: string }): BrandInfo {
  const hashed = /^state\/brands\//.test(state.dir);
  const known = hashed ? byDir.get(state.dir) : undefined;
  if (known) return known;
  const info = readBrandInfo(core.repoPath(`${state.dir}/brand.json`));
  if (hashed) {
    if (byDir.size > 200) byDir.clear();
    byDir.set(state.dir, info);
  }
  return info;
}
