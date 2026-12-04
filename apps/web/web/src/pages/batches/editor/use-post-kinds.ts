// What the server says about the `post` design: the look the brand draws with (null only when it could not be read), each kind's
// fields and looks, and the limits. The active look's brief (GET /api/looks/brief) wins: its kinds, variants and budgets; a kind
// without an enabled design is not offered. One request is shared by every editor on the page and kept for a short while, so a look
// chosen in Settings is seen soon (resetPostKindsCache makes it immediate). When the requests fail the editor says the look could not
// be read.
import { useEffect, useState } from 'react';
import { api } from '../../../api';
import { loadActiveBrief } from '@/hooks/use-active-look';
import type { PostKindInfo, PostLimits } from '../design-model';
import { applyLookBrief } from './look-brief';

export interface PostKinds { direction: string | null; kinds: PostKindInfo[]; limits: PostLimits | null; /** kinds the brand's look draws; null: all */ offered: string[] | null }
const NONE: PostKinds = { direction: null, kinds: [], limits: null, offered: null };
const KEEP_MS = 15_000;

let cached: { at: number; promise: Promise<PostKinds> } | null = null;
export const resetPostKindsCache = (): void => { cached = null; };

function load(): Promise<PostKinds> {
  if (cached && Date.now() - cached.at < KEEP_MS) return cached.promise;
  const promise = Promise.all([
    api.get<{ direction: unknown; kinds: PostKindInfo[]; limits: PostLimits | null }>('/api/posts/post-kinds'),
    loadActiveBrief(),
  ])
    .then(([r, brief]) => applyLookBrief({ direction: typeof r.direction === 'string' ? r.direction : null, kinds: Array.isArray(r.kinds) ? r.kinds : [], limits: r.limits ?? null, offered: null }, brief ?? null))
    .catch(() => NONE);
  cached = { at: Date.now(), promise };
  return promise;
}

// `loading` is true until the first answer; `direction` is then the brand's look, or null when it could not be read.
export function usePostKinds(): PostKinds & { loading: boolean } {
  const [data, setData] = useState<PostKinds | null>(null);
  useEffect(() => {
    let live = true;
    void load().then((r) => { if (live) setData(r); });
    return () => { live = false; };
  }, []);
  return { ...(data ?? NONE), loading: data === null };
}
