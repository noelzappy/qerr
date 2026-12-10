// The library's live samples of pack looks that store no previews (web/src/pages/templates/library-samples.ts, PackLibrary.tsx): the
// starter pack's looks are drawn with the company's brand, only once a card is on screen, one look at a time, a look scrolled away before
// its turn is never asked for, and a look drawn whole is not asked for again until the brand changes. The renderer is a stub: no Chrome.
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../web/src/api';
import { createLibrarySamples, liveSamplesNote, type LibraryLookTarget } from '../web/src/pages/templates/library-samples';
import { LibraryView } from '../web/src/pages/templates/PackLibrary';
import type { LibraryPack } from '../web/src/pages/templates/templates-api';
import type { PreviewSample } from '../web/src/pages/settings/looks/look-types';
import type { SampleState } from '../web/src/pages/settings/looks/use-look-samples';

const look = (lookId: string): LibraryLookTarget => ({ slug: 'qerr-starter', version: 1, lookId });
const drawn = (kinds: string[]): PreviewSample[] => kinds.map((kind) => ({ kind, ok: true, image: `data:image/jpeg;base64,${kind}`, warnings: [] }));
const tick = () => new Promise((r) => setTimeout(r, 0));

// A stubbed renderer whose answers the test hands out one by one.
function stubRenderer() {
  const asked: string[] = [];
  const pending: Array<{ id: string; answer: (s: PreviewSample[]) => void; fail: (e: unknown) => void }> = [];
  const fetch = (t: LibraryLookTarget) => new Promise<{ samples: PreviewSample[] }>((resolve, reject) => {
    asked.push(t.lookId);
    pending.push({ id: t.lookId, answer: (samples) => resolve({ samples }), fail: reject });
  });
  return { asked, pending, fetch };
}
const watch = () => {
  const seen: SampleState[] = [];
  return { seen, on: (s: SampleState) => { seen.push(s); }, last: () => seen.at(-1)! };
};

describe('drawing the library\'s samples', () => {
  it('draws one look at a time, in the order the cards came on screen', async () => {
    const r = stubRenderer();
    const q = createLibrarySamples(r.fetch);
    const a = watch(), b = watch(), c = watch();
    q.want(look('clean'), a.on);
    q.want(look('loud'), b.on);
    q.want(look('studio'), c.on);
    // one is being drawn, the others wait their turn
    expect(r.asked).toEqual(['clean']);
    expect(q.waiting()).toEqual(['qerr-starter@1:loud', 'qerr-starter@1:studio']);
    expect([a.last().status, b.last().status, c.last().status]).toEqual(['loading', 'loading', 'loading']);
    r.pending.shift()!.answer(drawn(['statement', 'quote']));
    await tick();
    expect(a.last()).toMatchObject({ status: 'ready', samples: drawn(['statement', 'quote']) });
    expect(r.asked).toEqual(['clean', 'loud']);
    r.pending.shift()!.answer(drawn(['statement']));
    await tick();
    expect(r.asked).toEqual(['clean', 'loud', 'studio']);
  });

  it('never asks for a look scrolled away before its turn', async () => {
    const r = stubRenderer();
    const q = createLibrarySamples(r.fetch);
    q.want(look('clean'), watch().on);
    const gone = q.want(look('loud'), watch().on);
    const c = watch();
    q.want(look('studio'), c.on);
    gone();
    expect(q.waiting()).toEqual(['qerr-starter@1:studio']);
    r.pending.shift()!.answer(drawn(['statement']));
    await tick();
    expect(r.asked).toEqual(['clean', 'studio']);
    r.pending.shift()!.answer(drawn(['statement']));
    await tick();
    expect(c.last().status).toBe('ready');
    expect(r.asked).toEqual(['clean', 'studio']);
  });

  it('keeps a look drawn whole until reset (a change of brand or company), and asks again for one with a picture missing', async () => {
    const r = stubRenderer();
    const q = createLibrarySamples(r.fetch);
    q.want(look('clean'), watch().on);
    r.pending.shift()!.answer(drawn(['statement']));
    await tick();
    const again = watch();
    q.want(look('clean'), again.on);
    expect(again.last().status).toBe('ready');
    expect(r.asked).toEqual(['clean']);
    // a busy queue left one picture undrawn: not kept
    q.want(look('loud'), watch().on);
    r.pending.shift()!.answer([{ kind: 'statement', ok: false, error: 'The server is busy', warnings: [] }]);
    await tick();
    q.want(look('loud'), watch().on);
    expect(r.asked).toEqual(['clean', 'loud', 'loud']);
    r.pending.shift()!.answer(drawn(['statement']));
    await tick();
    q.reset();
    q.want(look('clean'), watch().on);
    expect(r.asked).toEqual(['clean', 'loud', 'loud', 'clean']);
  });

  it('drops an answer that was on its way when the brand changed: the card is not told it, and asks again', async () => {
    const r = stubRenderer();
    const q = createLibrarySamples(r.fetch);
    const a = watch();
    q.want(look('clean'), a.on);
    q.reset();
    r.pending.shift()!.answer(drawn(['statement']));
    await tick();
    // the answer drawn with the brand as it was is neither told nor kept: the card still waits, and is asked for again
    expect(a.seen.every((s) => s.status !== 'ready')).toBe(true);
    expect(r.asked).toEqual(['clean', 'clean']);
    r.pending.shift()!.answer(drawn(['quote']));
    await tick();
    expect(a.last()).toMatchObject({ status: 'ready', samples: drawn(['quote']) });
  });

  it('never shows company A\'s pictures on company B\'s card after a switch', async () => {
    const r = stubRenderer();
    const q = createLibrarySamples(r.fetch);
    // company A's card asks; its request is being drawn with A's brand
    const cardA = watch();
    const leave = q.want(look('clean'), cardA.on);
    // the person switches to company B: the caches are forgotten, A's card goes away and B's card for the same starter look asks
    q.reset();
    leave();
    const cardB = watch();
    q.want(look('clean'), cardB.on);
    expect(q.waiting()).toEqual(['qerr-starter@1:clean']);
    r.pending.shift()!.answer([{ kind: 'statement', ok: true, image: 'data:image/jpeg;base64,COMPANY-A', warnings: [] }]);
    await tick();
    expect(JSON.stringify(cardB.seen)).not.toContain('COMPANY-A');
    expect(r.asked).toEqual(['clean', 'clean']);
    r.pending.shift()!.answer([{ kind: 'statement', ok: true, image: 'data:image/jpeg;base64,COMPANY-B', warnings: [] }]);
    await tick();
    expect(cardB.last().samples[0]!.image).toContain('COMPANY-B');
    // and A's answer was not kept for B either
    const again = watch();
    q.want(look('clean'), again.on);
    expect(again.last().samples[0]!.image).toContain('COMPANY-B');
  });

  it('says a request replaced by a newer one could not be drawn, so the card offers to ask again, and says so when no picture was drawn', async () => {
    const asked: string[] = [];
    const q = createLibrarySamples(async (t) => { asked.push(t.lookId); return { samples: [], superseded: true }; });
    const a = watch();
    q.want(look('clean'), a.on);
    await tick();
    expect(a.last().status).toBe('error');
    expect(liveSamplesNote(a.last())).toBe('failed');
    q.want(look('clean'), watch().on);
    expect(asked).toEqual(['clean', 'clean']);
    const ready = (samples: PreviewSample[]): SampleState => ({ status: 'ready', samples, hash: 'x', error: '' });
    expect(liveSamplesNote(ready([{ kind: 'statement', ok: false, error: 'The server is busy', warnings: [] }]))).toBe('failed');
    expect(liveSamplesNote(ready(drawn(['statement'])))).toBe('drawn');
    expect(liveSamplesNote({ status: 'loading', samples: [], hash: '', error: '' })).toBeNull();
  });

  it('stops asking on a server without a renderer, and says why on a failed request', async () => {
    const r = stubRenderer();
    const q = createLibrarySamples(r.fetch);
    const a = watch();
    q.want(look('clean'), a.on);
    r.pending.shift()!.fail(new ApiError(501, 'Previews are not available on this server yet'));
    await tick();
    expect(a.last().status).toBe('unavailable');
    const b = watch();
    q.want(look('loud'), b.on);
    expect(b.last().status).toBe('unavailable');
    expect(r.asked).toEqual(['clean']);
    q.reset();
    const c = watch();
    q.want(look('loud'), c.on);
    r.pending.shift()!.fail(new Error('Network down'));
    await tick();
    expect(c.last()).toMatchObject({ status: 'error' });
  });
});

describe('the library\'s cards', () => {
  const packs: LibraryPack[] = [
    { slug: 'qerr-starter', name: 'Starter', description: '', starter: true, version: 1, previews: [],
      looks: [{ id: 'clean', name: 'Clean', description: '', kinds: { statement: 2, quote: 1 } }, { id: 'loud', name: 'Loud', description: '', kinds: { statement: 1 } }] },
    { slug: 'autumn', name: 'Autumn', description: '', starter: false, version: 1, looks: [{ id: 'harvest', name: 'Harvest', description: '', kinds: { statement: 1 } }],
      previews: [{ lookId: 'harvest', kind: 'statement', index: 0, url: '/stored/harvest.png' }] },
  ];
  const html = (isAdmin: boolean) => renderToString(<MemoryRouter>
    <LibraryView packs={packs} imports={[]} isAdmin={isAdmin} live={(p, l) => <i data-live={`${p.slug}:${l.id}`} />} />
  </MemoryRouter>);

  it('draws each starter look with the company\'s brand, for every role, and keeps stored previews where a pack has them', () => {
    for (const isAdmin of [false, true]) {
      const page = html(isAdmin);
      expect(page).toContain('data-live="qerr-starter:clean"');
      expect(page).toContain('data-live="qerr-starter:loud"');
      expect(page).not.toContain('data-live="autumn:harvest"');
      expect(page).toContain('src="/stored/harvest.png"');
      expect(page).not.toContain('No previews are stored');
    }
  });
});
