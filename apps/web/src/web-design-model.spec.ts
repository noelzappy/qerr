// The post editor's design form (web/src/pages/batches/design-model.ts): a carousel's pages, each made with a built-in page
// template, as pages the engine accepts.
import { describe, expect, it } from 'vitest';
import {
  addPage, chooseLayout, MAX_PAGES, movePage, PAGE_TEMPLATES, pagesOf, removePage, withField, withPage,
} from '../web/src/pages/batches/design-model';
import { LAYOUT_CATALOGUE, POST_KIND_CATALOGUE, postKindName } from '../web/src/pages/batches/editor/catalogue';
import { engineImport } from './server/engine/root.js';

const engine = () => engineImport<{ PAGE_TEMPLATES: string[]; MAX_PAGES: number; validateDesign(d: unknown, where?: string): string[] }>('design/spec');

describe('the post editor\'s carousel pages', () => {
  it('offers the engine\'s page templates', async () => {
    const e = await engine();
    expect(PAGE_TEMPLATES.map((t) => t.value).sort()).toEqual([...e.PAGE_TEMPLATES].sort());
    expect(MAX_PAGES).toBe(e.MAX_PAGES);
    // a page: the page templates only (no photo post, no carousel)
    const values = PAGE_TEMPLATES.map((t) => t.value);
    expect(values).not.toContain('carousel');
    expect(values).not.toContain('photo');
    // a post may use every layout the editor lists, the photo post and the carousel too
    expect(LAYOUT_CATALOGUE.map((t) => t.value)).toEqual(expect.arrayContaining(['photo', 'carousel', ...values]));
  });

  it('makes a carousel of built-in pages, which the engine accepts', async () => {
    const e = await engine();
    let d = chooseLayout({ template: 'cover', headline: 'Hi' }, 'carousel');
    expect(pagesOf(d)).toEqual([{ template: 'closing' }, { template: 'closing' }]);
    d = withPage(d, 0, withField(chooseLayout(pagesOf(d)[0]!, 'myth-fact'), 'myth', 'Saving is hard to track.'));
    d = withPage(d, 0, withField(pagesOf(d)[0]!, 'fact', 'Every member sees the same ledger.'));
    d = withPage(d, 0, withField(pagesOf(d)[0]!, 'factLead', 'In fact,'));
    expect(e.validateDesign(d)).toEqual([]);
    // a template's own variant ("layout" of the product page) goes when the page becomes another template
    expect(chooseLayout({ template: 'product', layout: 'side', headline: 'Kept' }, 'closing')).toEqual({ template: 'closing', headline: 'Kept' });
  });

  it('adds, removes and moves pages within the engine\'s 2 to 10', () => {
    let d = { template: 'carousel', pages: [{ template: 'closing' }, { template: 'text', headline: 'B' }] };
    expect(pagesOf(removePage(d, 0))).toHaveLength(2);
    d = addPage(d);
    expect(pagesOf(d)).toHaveLength(3);
    expect(pagesOf(removePage(d, 0))[0]).toEqual({ template: 'text', headline: 'B' });
    expect(pagesOf(movePage(d, 1, -1))[0]).toEqual({ template: 'text', headline: 'B' });
    expect(movePage(d, 0, -1)).toBe(d);
    for (let i = 0; i < 20; i++) d = addPage(d);
    expect(pagesOf(d)).toHaveLength(MAX_PAGES);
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
