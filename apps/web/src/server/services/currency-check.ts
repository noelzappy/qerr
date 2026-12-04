// Another currency in the words of a post. The brand's money.foreign (Settings, Brand: the other currencies list, stored as one
// pattern) names the currencies the brand does not use; money.local says what its money is. The caption, each network's own
// caption and the text on the image are scanned with the engine's own function (design/lint.ts foreignMoneyWarning), so a
// post a person wrote gets the same warning as one the AI drafted. It is a warning: a person decides.
import path from 'node:path';
import type { Post } from '@prisma/client';
import { readBrandInfo, type BrandInfo } from '../brand.js';
import type { Deps } from '../deps.js';
import { engineImport } from '../engine/root.js';
import type { CompanyScope } from '../scope.js';
import { syncBrand } from './brand-settings.js';
import { splitNetworks } from './post-model.js';

interface EngineLint {
  foreignMoneyWarning(where: string, text: string, brand: { money: { local: string; foreign: string } }): string | null;
  textFieldsOf(spec: unknown): Array<{ field: string; text: string }>;
}
interface EngineSpec { normaliseDesign(design: unknown): unknown }

const core = await engineImport<{ ROOT: string }>('core');

// The company's own brand (name, time zone, money), read from the folder its brand is written to: never the process-wide brand
// in force, which is whichever company synced last.
export async function companyBrandInfo(scope: CompanyScope, deps: Deps): Promise<BrandInfo> {
  const { dir } = await syncBrand(scope, deps);
  return readBrandInfo(path.join(core.ROOT, dir, 'brand.json'));
}

// `money` is the post's own company's (companyBrandInfo(...).money).
export async function currencyWarnings(post: Pick<Post, 'caption' | 'networks' | 'design'>, money: BrandInfo['money']): Promise<string[]> {
  if (!money) return [];
  const [lint, spec] = await Promise.all([engineImport<EngineLint>('design/lint'), engineImport<EngineSpec>('design/spec')]);
  const brand = { money };
  const texts: Array<{ where: string; text: string }> = [{ where: 'caption', text: post.caption }];
  for (const [n, o] of Object.entries(splitNetworks(post.networks).overrides)) if (o.caption) texts.push({ where: `${n} caption`, text: o.caption });
  if (post.design && typeof post.design === 'object') {
    // A design the engine cannot read is reported by its own checks; there are no words to scan here.
    try {
      for (const f of lint.textFieldsOf(spec.normaliseDesign(post.design))) texts.push({ where: `image text (${f.field})`, text: f.text });
    } catch { /* see above */ }
  }
  return [...new Set(texts.flatMap((t) => lint.foreignMoneyWarning(t.where, t.text, brand) ?? []))];
}
