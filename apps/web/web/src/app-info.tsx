// The app's name (GET /api/app) and the brand of the active company (GET /api/brand: the brand saved in Settings, Brand, or the
// example pack until the company saves one). Signed out, or with no active company, there is no company brand: the frame shows the
// app's own name and Qerr's mark, never a company's. Until the answers arrive, or if they cannot be read, neutral defaults are shown
// so no page waits on them. reload() says the brand changed: it is read again, and the pictures drawn with it as it was are forgotten.
// The session announces a change of person or company (BRAND_CHANGED_EVENT), and the brand is read again.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';
import { forgetBrandPictures } from './lib/company-caches';

export interface AppBrand { name: string; website: string; timezone: string; logo: string | null }
export interface AppInfo {
  appName: string;
  // null: signed out, or no active company
  company: AppBrand | null;
  // What the frame shows: the company's brand, or the app's own name with no logo.
  brand: AppBrand;
}

export const BRAND_CHANGED_EVENT = 'qerr:brand-changed';
const appBrand = (appName: string): AppBrand => ({ name: appName, website: '', timezone: 'UTC', logo: null });
const DEFAULT_APP_INFO: AppInfo = { appName: 'Qerr', company: null, brand: appBrand('Qerr') };

const Ctx = createContext<AppInfo & { reload: () => void }>({ ...DEFAULT_APP_INFO, reload: () => {} });
export const useAppInfo = () => useContext(Ctx);

export function AppInfoProvider({ children }: { children: ReactNode }) {
  const [appName, setAppName] = useState('Qerr');
  const [company, setCompany] = useState<AppBrand | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    api.get<{ appName: string }>('/api/app').then((v) => { if (live) setAppName(v.appName); }).catch(() => { /* keep the default */ });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    let live = true;
    api.get<AppBrand>('/api/brand').then((v) => { if (live) setCompany(v); }).catch(() => { if (live) setCompany(null); });
    return () => { live = false; };
  }, [n]);
  useEffect(() => {
    const again = () => setN((x) => x + 1);
    window.addEventListener(BRAND_CHANGED_EVENT, again);
    return () => window.removeEventListener(BRAND_CHANGED_EVENT, again);
  }, []);
  // Every change of the brand (Settings, Brand and the setup's brand step: a save, a logo, a font) calls reload, so the name and the logo
  // in the frame follow at once, and the pictures drawn with the brand as it was are forgotten (forgetBrandPictures).
  const value = useMemo(() => ({ appName, company, brand: company ?? appBrand(appName), reload: () => { forgetBrandPictures(); setN((x) => x + 1); } }), [appName, company]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
