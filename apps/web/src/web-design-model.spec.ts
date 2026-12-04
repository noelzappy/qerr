// The post editor's design form (web/src/pages/batches/design-model.ts and editor/catalogue.ts): the engine's numbers and the
// post kinds a person chooses from.
import { describe, expect, it } from 'vitest';
import { MAX_PAGES } from '../web/src/pages/batches/design-model';
import { POST_KIND_CATALOGUE, postKindName } from '../web/src/pages/batches/editor/catalogue';
import { engineImport } from './server/engine/root.js';

describe('a carousel of post pages', () => {
  it('takes as many pages as the engine', async () => {
    expect(MAX_PAGES).toBe((await engineImport<{ MAX_PAGES: number }>('design/spec')).MAX_PAGES);
  });
});

describe('the post kinds a person chooses from', () => {
  it('has plain names and purposes for the engine\'s seven kinds', async () => {
    const e = await engineImport<{ POST_KINDS: string[] }>('design/post-spec');
    expect(POST_KIND_CATALOGUE.map((k) => k.value)).toEqual(e.POST_KINDS);
    expect(POST_KIND_CATALOGUE.map((k) => k.name)).toEqual(['Statement', 'Number', 'List', 'Quote', 'Picture', 'Event', 'Offer']);
    expect(postKindName('figure')).toBe('Number');
    expect(postKindName('other')).toBe('other');
  });
});
