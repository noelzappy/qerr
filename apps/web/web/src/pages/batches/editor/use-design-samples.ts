// A picture of each design of one kind of the brand's look, for the Design choice (GET /api/looks/designs/:kind). Kept by look and kind,
// so a kind is asked for once, until the brand changes (a save, a logo or a font: the app info's reload, lib/company-caches.ts
// forgetBrandPictures) or the company does; after a 501 (no renderer on this server) nothing is asked again for a minute, and the choice
// names the designs instead.
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../../api';

export interface DesignPicture { index: number; ok: boolean; image?: string; error?: string }
type Answer = { ref: string | null; designs: DesignPicture[]; superseded?: boolean; notice?: string };
// `notice`: one line the server says about every picture (a brand with no logo yet: they are drawn without one)
export type DesignSamples = { designs: DesignPicture[]; notice?: string };
const kept = new Map<string, DesignSamples>();
let unavailableUntil = 0;
// bumped by every reset: an answer to a request made before it (drawn with the brand as it was, or for the company before a switch) is
// dropped, never kept or shown
let generation = 0;
// The pictures are drawn with the company's brand (its colours, logo and name), and two companies on one shipped look share a key:
// switching company forgets them (lib/company-caches.ts), and so does a change of the brand (a picture drawn without a logo, and the
// notice that says so, is not shown again once the logo is uploaded).
export const resetDesignSamplesCache = (): void => { kept.clear(); unavailableUntil = 0; generation++; };

const keyOf = (kind: string, lookRef: string) => `${lookRef}|${kind}`;

// The pictures of one kind of the look `lookRef`: the kept answer, or one request (kept once it answers). null when nothing could be had
// (a newer request replaced this one, the brand or the company changed while it was asked, no renderer, a failed request).
export async function loadDesignSamples(kind: string, lookRef: string): Promise<DesignSamples | null> {
  const key = keyOf(kind, lookRef);
  const hit = kept.get(key);
  if (hit) return hit;
  if (Date.now() < unavailableUntil) return null;
  const asked = generation;
  try {
    const a = await api.get<Answer>(`/api/looks/designs/${encodeURIComponent(kind)}`);
    if (a.superseded || asked !== generation) return null;
    const answer: DesignSamples = { designs: a.designs, ...(a.notice ? { notice: a.notice } : {}) };
    kept.set(key, answer);
    return answer;
  } catch (err) {
    if (err instanceof ApiError && err.status === 501 && asked === generation) unavailableUntil = Date.now() + 60_000;
    return null;
  }
}

export function useDesignSamples(kind: string | undefined, lookRef: string | null | undefined): { pictures: Record<number, string>; notice?: string } {
  const key = kind && lookRef ? keyOf(kind, lookRef) : '';
  const [got, setGot] = useState<DesignSamples>(() => kept.get(key) ?? { designs: [] });
  useEffect(() => {
    if (!key || !kind || !lookRef) { setGot({ designs: [] }); return; }
    const hit = kept.get(key);
    if (hit) { setGot(hit); return; }
    setGot({ designs: [] });
    let live = true;
    void loadDesignSamples(kind, lookRef).then((answer) => { if (live && answer) setGot(answer); });
    return () => { live = false; };
  }, [key, kind, lookRef]);
  const pictures = Object.fromEntries(got.designs.filter((p) => p.ok && p.image).map((p) => [p.index, p.image!]));
  return got.notice ? { pictures, notice: got.notice } : { pictures };
}
