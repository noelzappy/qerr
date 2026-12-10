// Everything the web app keeps between requests that belongs to one company. Switching company forgets all of it.
import type { Me } from '../api';
import { refreshActiveLook } from '@/hooks/use-active-look';
import { resetDesignSamplesCache } from '../pages/batches/editor/use-design-samples';
import { resetPostKindsCache } from '../pages/batches/editor/use-post-kinds';
import { resetSwatchesCache } from '../pages/settings/looks/design-colours';
import { resetEngineProblemsCache } from '../pages/settings/looks/settings/fine-tune';
import { resetSampleCache } from '../pages/settings/looks/use-look-samples';
import { resetLibrarySamplesCache } from '../pages/templates/library-samples';
import { sameTabState, tabStateOf } from './tab-session';

// Add every new module-level cache of company data here (a `let cached` or a module `Map`); company-switch.spec.tsx fails on a
// module-level variable in a file that is neither listed here nor named there as holding no company data.
export const COMPANY_CACHE_RESETS: ReadonlyArray<() => void> = [
  refreshActiveLook, resetPostKindsCache, resetDesignSamplesCache, resetSwatchesCache, resetEngineProblemsCache, resetSampleCache, resetLibrarySamplesCache,
];

export function clearCompanyCaches(): void {
  for (const reset of COMPANY_CACHE_RESETS) reset();
}

// The caches of pictures and colours drawn with the company's brand: the post editor's design pictures (and their "no logo yet" notice),
// the look samples, the library's samples of pack looks and the brand's swatches. A change of the brand (a save, a logo, a font) forgets
// them, so nothing drawn with the brand as it was is shown again; the app info's reload (app-info.tsx), which every brand change calls,
// does it.
export const BRAND_PICTURE_RESETS: ReadonlyArray<() => void> = [resetDesignSamplesCache, resetSampleCache, resetLibrarySamplesCache, resetSwatchesCache];

export function forgetBrandPictures(): void {
  for (const reset of BRAND_PICTURE_RESETS) reset();
}

/** The session provider calls this on every change of who the tab works as: when the person or their company is not the same
 * (a switch, a sign-out or a lost session, another person signing in, the only company chosen automatically, an invite accepted,
 * a company left), every company cache is forgotten. True when it cleared. */
export function forgetOnSessionChange(before: Pick<Me, 'id' | 'active'> | null, after: Pick<Me, 'id' | 'active'> | null, clear: () => void = clearCompanyCaches): boolean {
  if (sameTabState(tabStateOf(before), tabStateOf(after))) return false;
  clear();
  return true;
}
