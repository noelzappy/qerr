// Everything the web app keeps between requests that belongs to one company. Switching company forgets all of it.
import { refreshActiveLook } from '@/hooks/use-active-look';
import { resetPostKindsCache } from '../pages/batches/editor/use-post-kinds';
import { resetSwatchesCache } from '../pages/settings/looks/design-colours';
import { resetEngineProblemsCache } from '../pages/settings/looks/settings/fine-tune';
import { resetSampleCache } from '../pages/settings/looks/use-look-samples';

// Add every new module-level cache of company data here (a `let cached` or a module `Map`).
export const COMPANY_CACHE_RESETS: ReadonlyArray<() => void> = [refreshActiveLook, resetPostKindsCache, resetSwatchesCache, resetEngineProblemsCache, resetSampleCache];

export function clearCompanyCaches(): void {
  for (const reset of COMPANY_CACHE_RESETS) reset();
}
