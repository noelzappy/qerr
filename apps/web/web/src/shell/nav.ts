// The one place the navigation is defined. Add a page here (and a <Route> in App.tsx) or it has no menu entry.
//   MAIN      the sidebar's five pages: Home, Batches, Library, Templates, Calendar (Settings is the shell's own entry)
//   SETTINGS  the settings pages, in groups; admin-only groups and items are hidden from editors
import { Activity, Building2, History, House, Images, Layers, LayoutTemplate, CalendarHeart, Palette, Route, SlidersHorizontal, Sparkles, Users, type LucideIcon } from 'lucide-react';

export interface NavItem { to: string; label: string; icon: LucideIcon; end?: boolean; adminOnly?: boolean }
export interface NavSection { title: string; adminOnly?: boolean; items: NavItem[] }

export const MAIN: NavItem[] = [
  { to: '/home', label: 'Home', icon: House },
  { to: '/batches', label: 'Batches', icon: Layers },
  { to: '/library', label: 'Library', icon: Images },
  { to: '/templates', label: 'Templates', icon: LayoutTemplate },
  { to: '/calendar', label: 'Calendar', icon: CalendarHeart },
];

export const SETTINGS: NavSection[] = [
  { title: 'You', items: [{ to: '/settings/preferences', label: 'Preferences', icon: SlidersHorizontal }] },
  {
    title: 'Brand',
    adminOnly: true,
    items: [{ to: '/settings/brand', label: 'Brand and look', icon: Palette }],
  },
  {
    title: 'Organisation',
    adminOnly: true,
    items: [
      { to: '/settings/company', label: 'Company', icon: Building2 },
      { to: '/settings/team', label: 'Team', icon: Users },
      { to: '/settings/channels', label: 'Channels', icon: Route },
      { to: '/settings/ai', label: 'AI and search', icon: Sparkles },
    ],
  },
  // Activity is open to every role (its paths stay /activity and /activity/:id); the audit log is for admins.
  {
    title: 'Records',
    items: [
      { to: '/activity', label: 'Activity', icon: Activity },
      { to: '/settings/audit', label: 'Audit log', icon: History, adminOnly: true },
    ],
  },
];

// The settings groups a person sees: admin-only groups and items only for admins.
export function visibleSettings(isAdmin: boolean): NavSection[] {
  return SETTINGS.filter((s) => !s.adminOnly || isAdmin)
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.adminOnly || isAdmin) }))
    .filter((s) => s.items.length > 0);
}

// The look editor lives under Templates, Advanced (owners and admins); it takes the whole content width.
export const ADVANCED_PATH = '/templates/advanced';
export const isAdvancedPath = (pathname: string) => pathname === ADVANCED_PATH || pathname.startsWith(`${ADVANCED_PATH}/`);

// Pages that take the whole content area instead of the normal reading width: the look editor.
export const WIDE_SETTINGS_PATHS = [/^\/templates\/advanced(\/.*)?$/];
export const isWideSettingsPath = (pathname: string) => WIDE_SETTINGS_PATHS.some((r) => r.test(pathname));
