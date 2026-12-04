// Whether the brand is saved in Settings, Brand yet (null while that is not known). A design cannot be added to the look in use before.
import { api } from '../../../api';
import { useLoad } from '../../../hooks';
import type { BrandView } from '../brand-types';

export function useBrandSaved(): boolean | null {
  const brand = useLoad(() => api.get<BrandView>('/api/settings/brand'), []);
  return brand.data ? brand.data.saved : null;
}
