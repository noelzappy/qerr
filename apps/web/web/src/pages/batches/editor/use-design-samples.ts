// A picture of each design of one kind of the brand's look, for the Design choice (GET /api/looks/designs/:kind). Kept for the page's life
// by look and kind, so a kind is asked for once; after a 501 (no renderer on this server) nothing is asked again for a minute, and the
// choice names the designs instead.
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../../api';

export interface DesignPicture { index: number; ok: boolean; image?: string; error?: string }
type Answer = { ref: string | null; designs: DesignPicture[]; superseded?: boolean; notice?: string };
// `notice`: one line the server says about every picture (a brand with no logo yet: they are drawn without one)
type Kept = { designs: DesignPicture[]; notice?: string };
const kept = new Map<string, Kept>();
let unavailableUntil = 0;
// The pictures are drawn with the company's brand (its colours, logo and name), and two companies on one shipped look share a key:
// switching company forgets them (lib/company-caches.ts).
export const resetDesignSamplesCache = (): void => { kept.clear(); unavailableUntil = 0; };

export function useDesignSamples(kind: string | undefined, lookRef: string | null | undefined): { pictures: Record<number, string>; notice?: string } {
  const key = kind && lookRef ? `${lookRef}|${kind}` : '';
  const [got, setGot] = useState<Kept>(() => kept.get(key) ?? { designs: [] });
  useEffect(() => {
    if (!key || !kind) { setGot({ designs: [] }); return; }
    const hit = kept.get(key);
    if (hit) { setGot(hit); return; }
    setGot({ designs: [] });
    if (Date.now() < unavailableUntil) return;
    let live = true;
    api.get<Answer>(`/api/looks/designs/${encodeURIComponent(kind)}`).then((a) => {
      if (a.superseded) return;
      const answer: Kept = { designs: a.designs, ...(a.notice ? { notice: a.notice } : {}) };
      kept.set(key, answer);
      if (live) setGot(answer);
    }).catch((err) => {
      if (err instanceof ApiError && err.status === 501) unavailableUntil = Date.now() + 60_000;
    });
    return () => { live = false; };
  }, [key, kind]);
  const pictures = Object.fromEntries(got.designs.filter((p) => p.ok && p.image).map((p) => [p.index, p.image!]));
  return got.notice ? { pictures, notice: got.notice } : { pictures };
}
