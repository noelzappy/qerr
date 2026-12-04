// Everything the web app keeps between requests that belongs to one company. Switching company forgets all of it.
import { refreshActiveLook } from '@/hooks/use-active-look';
import { resetPostKindsCache } from '../pages/batches/editor/use-post-kinds';

export function clearCompanyCaches(): void {
  refreshActiveLook();
  resetPostKindsCache();
}
