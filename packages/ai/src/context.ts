// Builds the context that post checks need: brand file, vault lookups.
import path from 'node:path';
import { ROOT, packPath, readJson, validTimeZone } from '@qerr/engine/core';
import { AIError } from './errors.ts';
import { NETWORKS } from '@qerr/engine/networks';
import { normaliseVault } from './vault.ts';
import { directionOf } from './direction.ts';
import type { PostCheckContext } from './postcheck.ts';
import type { VaultItemForAi } from './vault.ts';

// The brand folder a task works for (`brandDir`, relative to the repository root, kept inside it), as an absolute path. Every task
// takes it per call: the library has no brand of its own, so one process can work for several brands.
export function brandFolder({ root = ROOT, brandDir }: any = {}) {
  if (typeof brandDir !== 'string' || !brandDir.trim()) throw new AIError('brandDir is required: the brand folder the task works for, for example brands/demo', { code: 'config' });
  try { return packPath(brandDir, root); } catch (e) { throw new AIError(e.message, { code: 'config' }); }
}

export function readBrand({ root = ROOT, brandDir, override }: any = {}) {
  const dir = brandFolder({ root, brandDir });
  const b = readJson(path.join(dir, 'brand.json'), null);
  if (!b) throw new AIError(`the brand pack's brand.json could not be read (${path.relative(root, dir)})`, { code: 'config' });
  return { ...b, ...(override && typeof override === 'object' ? Object.fromEntries(['name', 'tagline', 'website', 'descriptor'].filter((k) => typeof override[k] === 'string').map((k) => [k, override[k]])) : {}) };
}

// What the model is told about the brand, so the library's prompts stay brand-neutral: the brand pack's own prompts may
// say more. Names, lines, spellings, the language, the voice and the visual direction (with the style briefs of the design
// references); no colours or file paths.
export const brandBrief = (b) => ({
  name: b.name, descriptor: b.descriptor ?? null, tagline: b.tagline, website: b.website,
  spellings: [...new Set((b.spelling ?? []).map((r) => r.right).filter((x) => typeof x === 'string'))],
  money: typeof b.money?.local === 'string' ? b.money.local : null,
  language: typeof b.language === 'string' && b.language.trim() ? b.language.trim() : 'British English',
  voice: typeof b.voice === 'string' && b.voice.trim() ? b.voice.trim() : null,
  visualDirection: typeof b.visualDirection === 'string' && b.visualDirection.trim() ? b.visualDirection.trim() : null,
  references: Array.isArray(b.references) ? b.references.filter((r) => typeof r === 'string' && r.trim()).slice(0, 24) : [],
  // whether the image text may carry emoji (the brand's setting; at most three standard emoji per text, never in the brand's name)
  emoji: b.emoji === true,
});

// The context checkPost and the drafters share: the vault indexed, the channels, the period and the brand's look.
export type DraftContext = PostCheckContext & { items: VaultItemForAi[] };
export function makeCtx({ vault, channels, period = null, brand, now }: { vault: unknown; channels: any; period?: any; brand: any; now?: any }): DraftContext {
  const items = normaliseVault(vault);
  const byId = new Map(items.map((i) => [i.id, i]));
  const byFile = new Map(items.filter((i) => typeof i.file === 'string' && i.file).map((i) => [i.file as string, i]));
  return { items, byId, byFile, channels, period, brand, now, direction: directionOf(brand), takenIds: new Set<string>() };
}

export function parseChannels(channels, fallback = ['instagram', 'linkedin', 'facebook']) {
  const list = channels === undefined ? fallback : channels;
  if (!Array.isArray(list) || !list.length || list.some((n) => !NETWORKS.includes(n))) throw new AIError(`channels must be a non-empty list of ${NETWORKS.join(', ')}`, { code: 'config' });
  return [...new Set(list)];
}

// period: { from, to } | { start, end } | "YYYY-MM"
export function parsePeriod(p) {
  let from, to;
  if (typeof p === 'string' && /^\d{4}-\d{2}$/.test(p)) {
    from = `${p}-01`;
    const d = new Date(`${p}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0);
    to = d.toISOString().slice(0, 10);
  } else if (p && typeof p === 'object') { from = p.from ?? p.start; to = p.to ?? p.end; }
  const ok = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
  if (!ok(from) || !ok(to) || from > to) throw new AIError('period must be "YYYY-MM" or { from, to } with real YYYY-MM-DD dates, from before to', { code: 'config' });
  return { from, to };
}

export const checkTimezone = (tz = 'UTC') => {
  if (!validTimeZone(tz)) throw new AIError(`timezone "${tz}" is not a valid IANA time zone`, { code: 'config' });
  return tz;
};
