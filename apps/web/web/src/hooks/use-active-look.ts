// The brand's look in force, for the places that depend on it: the post editor's kinds and budgets. One request to GET
// /api/looks/brief (any signed-in person may read it) is shared by every caller and kept for a short while; refreshActiveLook()
// forgets it, so the next caller asks again. A failed request reads as "not known" (undefined).
import { api } from '../api';
import type { Brief } from '@/pages/settings/looks/look-types';

export type ActiveBrief = ({ ref: string } & Brief) | null;
const KEEP_MS = 15_000;
let cached: { at: number; promise: Promise<ActiveBrief | undefined> } | null = null;

export function loadActiveBrief(): Promise<ActiveBrief | undefined> {
  if (cached && Date.now() - cached.at < KEEP_MS) return cached.promise;
  const promise = api.get<{ look: ActiveBrief }>('/api/looks/brief').then((r) => r.look ?? null).catch(() => undefined);
  cached = { at: Date.now(), promise };
  return promise;
}

// Call after anything that changes which look is in force (Use this look, adding a design to the look in use).
export function refreshActiveLook(): void {
  cached = null;
}
