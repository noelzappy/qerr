import type { CompanyRole } from '../api';

/** Owners and admins run the company: what an admin may do, an owner may do. */
export const isCompanyAdmin = (role: CompanyRole | null | undefined): boolean => role === 'owner' || role === 'admin';
