// DesignFields: a design the look does not draw (an old layout) is shown with a way to convert it to a post, and convertToPost maps it to
// a statement (words only), a photo (with a picture) or a figure; plus the Looks page's rule that "Add to my look" waits for a saved brand.
// Drawn as static markup (no browser).
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DesignFields } from '../web/src/pages/batches/DesignFields';
import { convertToPost } from '../web/src/pages/batches/design-model';
import { useBrandSaved } from '../web/src/pages/settings/looks/use-brand-saved';
import { canAddDesign } from '../web/src/pages/settings/looks/look-model';
import type { DesignBlock } from '../web/src/pages/batches/types';

const noop = () => {};
const draw = (design: DesignBlock | null, jsonError = '') =>
  renderToString(<TooltipProvider><DesignFields design={design} onChange={noop} jsonError={jsonError} /></TooltipProvider>).replace(/<!-- -->/g, '');

describe('convertToPost', () => {
  it('makes a statement of an old text layout, dropping empty words and copying only what a post carries', () => {
    const r = convertToPost({ template: 'text', label: 'Tip', headline: 'Save early', sub: '  ', extra: 'x', name: 'N' });
    expect(r).toEqual({ kind: 'statement', design: { template: 'post', kind: 'statement', label: 'Tip', headline: 'Save early', name: 'N' } });
  });
  it('makes a photo post when the old design has a picture, keeping the picture and its focus, and a statement when it has none', () => {
    const withPicture = convertToPost({ template: 'photo', headline: 'H', image: 'a.jpg', focal: '10% 10%', zoom: 2 });
    expect(withPicture).toEqual({ kind: 'photo', design: { template: 'post', kind: 'photo', headline: 'H', image: 'a.jpg', focal: '10% 10%', zoom: 2 } });
    expect(convertToPost({ template: 'photo', headline: 'H' })!.kind).toBe('statement');
  });
  it('makes a figure of a number design', () => {
    expect(convertToPost({ template: 'number', big: '12', line: 'accounts' })!.design).toEqual({ template: 'post', kind: 'figure', big: '12', sub: 'accounts' });
  });
  it('keeps only the feed size, and leaves a carousel or an unknown layout alone', () => {
    expect(convertToPost({ template: 'text', headline: 'H', sizes: ['feed'] })!.design.sizes).toEqual(['feed']);
    expect(convertToPost({ template: 'text', headline: 'H', sizes: ['feed', 'story'] })!.design.sizes).toBeUndefined();
    expect(convertToPost({ template: 'carousel', pages: [] })).toBeNull();
    expect(convertToPost({ template: 'mystery' })).toBeNull();
  });
});

describe('DesignFields, a design the look does not draw', () => {
  it('offers to convert an old text layout to a statement post', () => {
    const html = draw({ template: 'text', headline: 'Save early' });
    expect(html).toContain('Your look does not draw this design.');
    expect(html).toContain('Convert to a statement post');
  });
  it('offers a picture post when the old design has a picture', () => {
    expect(draw({ template: 'photo', headline: 'H', image: 'a.jpg' })).toContain('Convert to a picture post');
  });
  it('offers no conversion when there is no obvious mapping, and says to start again', () => {
    const html = draw({ template: 'mystery' });
    expect(html).not.toContain('Convert to a');
    expect(html).toContain('Start it again as a kind of post');
  });
  it('shows no conversion for a post design', () => {
    expect(draw({ template: 'post', kind: 'statement', headline: 'H' })).not.toContain('Convert to a');
  });
});

describe('Add to my look waits for a saved brand', () => {
  it('is allowed only for another look, once the brand is known to be saved', () => {
    expect(canAddDesign(true, true)).toBe(true);
    expect(canAddDesign(true, false)).toBe(false);
    expect(canAddDesign(true, null)).toBe(false);
    expect(canAddDesign(false, true)).toBe(false);
  });
  it('is held back on a page drawn before the brand answers (shared by the gallery and a look\'s own page)', () => {
    function Probe() { return <p>{String(canAddDesign(true, useBrandSaved()))}</p>; }
    expect(renderToString(<Probe />)).toContain('false');
  });
});
