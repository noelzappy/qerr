// Where a company's first setup stands, read from what it saved: the guided setup (/api/setup) and Home's checklist (/api/overview/home)
// both read it here, so the two never disagree. Every count goes through the company's scope (dbFor), so company B's data never moves
// company A's steps.
import type { Deps } from '../deps.js';
import { dbFor, type CompanyScope } from '../scope.js';
import { aiReadiness, getSetting } from './ai-config.js';
import { packLookRef } from './looks.js';

// The steps in the order the setup walks them. The AI key comes first (owner's ruling): with it, the brand step and the templates step
// read the website for the company.
export const SETUP_STEPS = ['ai', 'brand', 'templates', 'channels', 'occasions', 'library', 'batch'] as const;
export type SetupStepKey = (typeof SETUP_STEPS)[number];
export const SETTING_SETUP = 'setupProgress';

export interface SetupProgress { done: SetupStepKey[]; skipped: SetupStepKey[]; left: boolean; finished: boolean }
const EMPTY: SetupProgress = { done: [], skipped: [], left: false, finished: false };

// Steps of the earlier setup whose recorded decision still means something: its "look" step was the choice of a look, which the
// templates step now holds, so a company that settled it keeps it settled. The earlier "logo" step is dropped without loss: the logo
// is read from the brand.
const RENAMED: Record<string, SetupStepKey> = { look: 'templates' };

// The stored record, read defensively: an unknown step (one of an earlier list, too) or a wrong type is dropped, never trusted.
export function readProgress(v: unknown): SetupProgress {
  if (!v || typeof v !== 'object') return { ...EMPTY };
  const o = v as Record<string, unknown>;
  const steps = (x: unknown) => (Array.isArray(x)
    ? [...new Set(x.map((s) => (typeof s === 'string' && Object.hasOwn(RENAMED, s) ? RENAMED[s] : s))
      .filter((s): s is SetupStepKey => (SETUP_STEPS as readonly string[]).includes(s as string)))]
    : []);
  const done = steps(o.done);
  // a step both done and put off (an old "look" next to a new "templates") counts as done
  return { done, skipped: steps(o.skipped).filter((s) => !done.includes(s)), left: o.left === true, finished: o.finished === true };
}

// One step marked: done takes it off the skipped list and the other way round.
export function markStep(p: SetupProgress, step: SetupStepKey, state: 'done' | 'skipped'): SetupProgress {
  const without = (list: SetupStepKey[]) => list.filter((s) => s !== step);
  return state === 'done'
    ? { ...p, done: [...without(p.done), step], skipped: without(p.skipped) }
    : { ...p, skipped: [...without(p.skipped), step], done: without(p.done) };
}

const PICTURE_KINDS = ['photo', 'screen'];

export async function setupStatus(scope: CompanyScope, deps: Pick<Deps, 'prisma' | 'now'>) {
  const db = dbFor(deps, scope);
  const [brand, accounts, routes, providers, ai, entries, facts, pictures, batches, stored] = await Promise.all([
    db.brandProfile.findUnique({ where: { companyId: scope.companyId }, select: { logoFullKey: true, logoMarkKey: true, activeLookRef: true } }),
    db.bufferAccount.count(),
    db.channelRoute.count(),
    db.aiProvider.count({ where: { enabled: true } }),
    aiReadiness(scope, deps, 'draft'),
    db.calendarEntry.count(),
    db.vaultItem.count({ where: { deletedAt: null, status: 'confirmed', kind: { notIn: PICTURE_KINDS } } }),
    db.vaultItem.count({ where: { deletedAt: null, kind: { in: PICTURE_KINDS }, fileKey: { not: null } } }),
    db.batch.count(),
    getSetting<unknown>(scope, deps, SETTING_SETUP, null),
  ]);
  const progress = readProgress(stored);
  const activeRef = brand?.activeLookRef ?? await packLookRef();
  const ownActive = !!activeRef?.startsWith('own:');
  return {
    brandSaved: !!brand,
    steps: {
      ai: { done: ai.ready, missing: ai.missing, providers },
      // The logo is part of the brand step, but the step is done once the brand is saved: Home lists the logo on its own line.
      brand: { done: !!brand, logo: !!brand?.logoFullKey && !!brand.logoMarkKey },
      // Done with a look of the company's own in use, or once the person settled it here (a shipped look picked by hand, with no AI key).
      templates: { done: ownActive || progress.done.includes('templates'), activeRef, ownActive },
      channels: { done: accounts > 0 && routes > 0, accounts, routes },
      occasions: { done: entries > 0, entries },
      library: { done: facts > 0 && pictures > 0, facts, pictures },
      batch: { done: batches > 0 },
    },
    progress,
  };
}
export type SetupStatus = Awaited<ReturnType<typeof setupStatus>>;
