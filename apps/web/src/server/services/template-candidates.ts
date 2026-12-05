// The looks the template drafter may pick from (services/template-draft.ts): the engine's shipped looks, then the latest version of each
// listed pack's looks, never the starter pack's (`qerr-starter` is a copy of the shipped looks, so each would be offered twice: preflight F26).
//
//   candidateLooks(deps, scope) -> Array<{ ref, label, look, rules? }>
//     ref    `shipped:<id>` or `pack:<versionId>:<lookId>`: internal to the drafter and the job, never a look reference (parseRef) and never
//            answered to a page
//     label  what a person may read about where it came from: `shipped:<id>` or `pack:<slug>@<version>` (no library row id)
//     look   the look as data (the drafter describes it by its brief and copies it as the company's own)
//     rules  a pack look's template rules by slot (`<kind>/<index>`), as the pack has them; the job's createOwnLook validates each
//     packVersionId, packFiles   a pack look's version and the files it carries (packFilesOf(manifest)): the look is validated with them, the
//            drafter checks its trial looks with them, the gate copies them into its run, and the saved look keeps drawing them
//
// A pack is untrusted data: a version is offered only when its manifest still has the hash it was published with, and each look only when the
// engine's validateLook passes it as the company's own copy, with the files of its version (a pack: ref that version does not carry is refused). Nothing here is company data (the library is global); `scope` is taken so the
// list can depend on the company later (a company's own packs) without changing callers.
import type { Deps } from '../deps.js';
import { engineImport } from '../engine/root.js';
import { logger } from '../log.js';
import type { CompanyScope } from '../scope.js';
import { lookEngine, packFilesOf, shippedLooks, type Json, type LookPackFile } from './looks.js';
import { STARTER_SLUG } from './packs.js';

export interface TemplateCandidateLook { ref: string; label: string; look: Json; rules?: Json; packVersionId?: string; packFiles?: LookPackFile[] }
// The drafter's limit on candidates (packages/ai template-set.ts MAX_CANDIDATES): shipped looks first, then pack looks.
export const MAX_TEMPLATE_CANDIDATES = 40;
const LOOK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export async function candidateLooks(deps: Pick<Deps, 'prisma'>, _scope: CompanyScope): Promise<TemplateCandidateLook[]> {
  const eng = await lookEngine();
  const out: TemplateCandidateLook[] = [];
  for (const l of await shippedLooks()) out.push({ ref: `shipped:${String(l.id)}`, label: `shipped:${String(l.id)}`, look: clone(l) as Json });
  const { packHash } = await engineImport<{ packHash(doc: unknown): string }>('design/pack');
  const packs = await deps.prisma.pack.findMany({
    where: { status: 'listed', slug: { not: STARTER_SLUG } }, orderBy: { createdAt: 'asc' }, take: 100,
    include: { versions: { orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, hash: true, manifest: true } } },
  });
  for (const p of packs) {
    const v = p.versions[0];
    if (!v) continue;
    if (!isObj(v.manifest) || packHash(v.manifest) !== v.hash) { logger.warn('template.candidate_refused', { pack: p.slug, reason: 'manifest hash' }); continue; }
    const rules = isObj(v.manifest.rules) ? v.manifest.rules : {};
    const packFiles = packFilesOf(v.manifest);
    for (const look of Array.isArray(v.manifest.looks) ? v.manifest.looks : []) {
      if (out.length >= MAX_TEMPLATE_CANDIDATES) return out;
      if (!isObj(look) || typeof look.id !== 'string' || !LOOK_ID.test(look.id)) continue;
      // as the drafter takes it: the company's own copy, so the engine's own origin is refused and every other check applies
      const problems = eng.validateLook({ ...look, origin: look.origin === 'shipped' ? `copy:shipped:${look.id}` : look.origin }, 'look', { packFiles });
      if (problems.length) { logger.warn('template.candidate_refused', { pack: p.slug, look: look.id, reason: problems[0]!.slice(0, 200) }); continue; }
      out.push({ ref: `pack:${v.id}:${look.id}`, label: `pack:${p.slug}@${v.version}`, look: clone(look), packVersionId: v.id, packFiles, ...(isObj(rules[look.id]) ? { rules: clone(rules[look.id] as Json) } : {}) });
    }
  }
  return out.slice(0, MAX_TEMPLATE_CANDIDATES);
}
