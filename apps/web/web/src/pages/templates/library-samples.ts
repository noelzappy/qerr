// Live samples of the library's pack looks that store no previews (the starter pack is seeded with none): each look drawn with the
// company's own brand (GET /api/packs/:slug/versions/:v/looks/:lookId/samples, the renderer, render queue and sample cache that "Try with
// my brand" and the setup use). Nothing is drawn until a look is on screen: a card asks when it comes into view, the asks are answered
// one at a time in the order they came, and a card scrolled away before its turn is not asked for, so no more than the looks on screen
// wait to be drawn and only one is drawn at once. A look drawn whole is kept until the brand or the company changes (lib/company-caches.ts).
import { useEffect, useState, type RefObject } from 'react';
import { ApiError } from '../../api';
import { errorMessage } from '../../lib/errors';
import type { PreviewSample } from '../settings/looks/look-types';
import type { SampleState } from '../settings/looks/use-look-samples';
import { templatesApi } from './templates-api';

export interface LibraryLookTarget { slug: string; version: number; lookId: string }
type Fetch = (t: LibraryLookTarget) => Promise<{ samples: PreviewSample[]; superseded?: boolean }>;
export const IDLE: SampleState = { status: 'idle', samples: [], hash: '', error: '' };
export const libraryLookKey = (t: LibraryLookTarget): string => `${t.slug}@${t.version}:${t.lookId}`;

// The queue and its answers, apart from React so it can be tested with a stubbed fetch. `want` asks for a look's samples (the answer kept,
// or a place in the queue) and reports each state to `onState`; the function it returns withdraws the ask: a look still waiting for its
// turn is never asked for, one being drawn finishes and is kept for the next time it is on screen.
export function createLibrarySamples(fetch: Fetch) {
  const kept = new Map<string, SampleState>();
  const waiting: Array<{ key: string; target: LibraryLookTarget; listeners: Set<(s: SampleState) => void> }> = [];
  // the ask being drawn, and the generation it was asked in
  let running: { key: string; gen: number; listeners: Set<(s: SampleState) => void> } | null = null;
  // a server without a renderer (501): nothing more is asked for until the cache is reset
  let unavailable = false;
  // bumped by reset (a change of brand or company): an answer to an ask made before it is drawn with the brand, or for the company, as it
  // was, so it is never kept nor told to anyone; whoever waited for it asks again
  let generation = 0;
  const enqueue = (key: string, target: LibraryLookTarget, listeners: Iterable<(s: SampleState) => void>) => {
    let entry = waiting.find((w) => w.key === key);
    if (!entry) { entry = { key, target, listeners: new Set() }; waiting.push(entry); }
    for (const l of listeners) entry.listeners.add(l);
    return entry;
  };

  // An ask whose answer was dropped goes back to the head of the queue, as itself (so a card that leaves still withdraws it), or into the
  // newer ask for the same look
  const askAgain = (entry: (typeof waiting)[number]) => {
    if (!entry.listeners.size) return;
    const newer = waiting.find((w) => w.key === entry.key);
    if (newer) for (const l of entry.listeners) newer.listeners.add(l);
    else waiting.unshift(entry);
  };

  const pump = (): void => {
    if (running) return;
    const next = waiting.shift();
    if (!next) return;
    const asked = generation;
    running = { key: next.key, gen: asked, listeners: next.listeners };
    const tell = (s: SampleState) => { for (const l of next.listeners) l(s); };
    tell({ ...IDLE, status: 'loading' });
    fetch(next.target).then((r) => {
      // asked before a change of brand or company: dropped; those still waiting for it ask again (at the head of the queue)
      if (asked !== generation) {
        askAgain(next);
        return;
      }
      // replaced by a newer request for the same look (another tab, "Try with my brand"): the card can ask again
      if (r.superseded) { tell({ ...IDLE, status: 'error', error: 'A newer request for these samples replaced this one.' }); return; }
      const state: SampleState = { status: 'ready', samples: r.samples, hash: next.key, error: '' };
      // kept only when every picture was drawn: one refused for a busy queue or a time-out is asked for again next time
      if (r.samples.every((s) => s.ok)) kept.set(next.key, state);
      tell(state);
    }).catch((e) => {
      if (asked !== generation) { askAgain(next); return; }
      if (e instanceof ApiError && e.status === 501) { unavailable = true; tell({ ...IDLE, status: 'unavailable' }); return; }
      tell({ ...IDLE, status: 'error', error: errorMessage(e, 'The samples could not be drawn.') });
    }).finally(() => { running = null; pump(); });
  };

  function want(target: LibraryLookTarget, onState: (s: SampleState) => void): () => void {
    const key = libraryLookKey(target);
    const hit = kept.get(key);
    if (hit) { onState(hit); return () => {}; }
    if (unavailable) { onState({ ...IDLE, status: 'unavailable' }); return () => {}; }
    if (running?.key === key && running.gen === generation) {
      running.listeners.add(onState);
      onState({ ...IDLE, status: 'loading' });
      const r = running;
      return () => { r.listeners.delete(onState); };
    }
    const mine = enqueue(key, target, [onState]);
    onState({ ...IDLE, status: 'loading' });
    pump();
    return () => {
      mine.listeners.delete(onState);
      const at = waiting.indexOf(mine);
      if (at >= 0 && !mine.listeners.size) waiting.splice(at, 1);
    };
  }

  return {
    want,
    // the asks still waiting stay: they are drawn when their turn comes, with the brand and company as they are then; the one being
    // drawn finishes, and its answer is dropped
    reset: (): void => { kept.clear(); unavailable = false; generation++; },
    waiting: (): string[] => waiting.map((w) => w.key),
    running: (): string | null => running?.key ?? null,
  };
}

const shared = createLibrarySamples((t) => templatesApi.packSamples(t.slug, t.version, t.lookId));
// The samples are drawn with the company's brand: a change of brand or company forgets them.
export const resetLibrarySamplesCache = (): void => shared.reset();

// Whether the element is on screen (without IntersectionObserver, it counts as on screen).
export function useOnScreen(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) { setOn(false); return; }
    if (typeof IntersectionObserver === 'undefined') { setOn(true); return; }
    const io = new IntersectionObserver((entries) => { for (const e of entries) setOn(e.isIntersecting); }, { rootMargin: '120px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled]);
  return on;
}

// A pack look's live samples while `target` is set and the card is on screen, and `retry` to ask again after an error or a picture that
// could not be drawn.
export function useLibrarySamples(target: LibraryLookTarget | null, onScreen: boolean): { state: SampleState; retry: () => void } {
  const [state, setState] = useState<SampleState>(IDLE);
  const [attempt, setAttempt] = useState(0);
  const key = target ? libraryLookKey(target) : '';
  useEffect(() => {
    if (!target || !onScreen) return;
    return shared.want(target, setState);
  }, [key, onScreen, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, retry: () => setAttempt((n) => n + 1) };
}

// What the card says under its samples: that they are drawn with the brand once any is, or that they could not be drawn (with Try again).
export function liveSamplesNote(state: SampleState): 'drawn' | 'failed' | null {
  if (state.status === 'error') return 'failed';
  if (state.status !== 'ready') return null;
  return state.samples.some((s) => s.ok) ? 'drawn' : 'failed';
}
