// The rules of the simple tweaks (SimpleTweaks.tsx), kept apart from the screen so they can be tested: which colours changed, which
// designs may be switched off, and the designs of a look by kind. Pure (no React).
import type { Composition } from '../settings/looks/look-types';

// The brand's four colours by role, as Settings, Brand names them. Every look draws with them.
export const COLOUR_ROLES = [
  { key: 'primary', label: 'Main' },
  { key: 'accent', label: 'Accent' },
  { key: 'dark', label: 'Dark' },
  { key: 'light', label: 'Light' },
] as const;
export type ColourRole = (typeof COLOUR_ROLES)[number]['key'];
export type RoleColours = Record<ColourRole, string>;

const HEX = /^#[0-9a-f]{6}$/i;

// The roles whose colour differs from the saved one (case aside). A value that is not #RRGGBB is never counted as a change to save.
export function changedRoles(saved: RoleColours, next: RoleColours): ColourRole[] {
  return COLOUR_ROLES.map((r) => r.key).filter((k) => HEX.test(next[k]) && next[k].toLowerCase() !== saved[k].toLowerCase());
}

// A look keeps at least one design switched on (the server refuses the last one): that one cannot be switched off.
export function canSwitchOff(comps: Pick<Composition, 'id' | 'enabled'>[], id: string): boolean {
  const comp = comps.find((c) => c.id === id);
  if (!comp || !comp.enabled) return true;
  return comps.some((c) => c.enabled && c.id !== id);
}

// The designs of a look by kind, in the catalogue's order of kinds, then by position; kinds the catalogue does not name come last.
export function designsByKind<T extends Pick<Composition, 'kind' | 'position'>>(comps: T[], order: string[]): Array<{ kind: string; designs: T[] }> {
  const kinds = [...order.filter((k) => comps.some((c) => c.kind === k)), ...[...new Set(comps.map((c) => c.kind))].filter((k) => !order.includes(k))];
  return kinds.map((kind) => ({ kind, designs: comps.filter((c) => c.kind === kind).sort((a, b) => a.position - b.position) }));
}
