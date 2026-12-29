// The AI image's part of the screens, drawn as static markup (no browser): what a person reads for each state, and what they can do.
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RunResult, runSummary } from '../web/src/components/activity-parts';
import { AiImage, AiImageTag, aiImageShown } from '../web/src/pages/batches/AiImage';
import type { AiPageView, PostView } from '../web/src/pages/batches/types';

const draw = (node: React.ReactNode) => renderToString(<MemoryRouter><TooltipProvider>{node}</TooltipProvider></MemoryRouter>).replace(/<!-- -->/g, '');
const post = (aiPage: AiPageView | null, design: Record<string, unknown> | null = { template: 'post', kind: 'statement', headline: 'Save' }) => ({ id: 'p1', batchId: 'b1', title: 'T', design, media: [], aiPage, status: 'draft' }) as unknown as PostView;
const page = (state: AiPageView['state'], more: Partial<AiPageView> = {}): AiPageView => ({ state, reasons: [], idea: 'A coin as the sun', savedAt: '', ...more });
const image = (p: PostView, dirty = false) => draw(<AiImage post={p} dirty={dirty} onChanged={() => {}} />);

describe('the AI image of a post', () => {
  it('offers the look\'s design and a new try when it is in use', () => {
    const html = image(post(page('on')));
    expect(html).toContain('In use');
    expect(html).toContain('A coin as the sun');
    expect(html).toContain('Use the look&#x27;s design');
    expect(html).toContain('Make another');
  });
  it('can be put back when the look\'s design is in use, but not when it was made for other words', () => {
    expect(image(post(page('off')))).toContain('Use the AI image');
    const stale = image(post(page('stale')));
    expect(stale).toContain('other words or another picture');
    expect(stale).not.toContain('Use the AI image');
    expect(stale).toContain('Make a new one');
  });
  it('says why there is none, or why it was not used, in the measured words', () => {
    const failed = image(post(page('failed', { reasons: ['the logo is missing'] })));
    expect(failed).toContain('the logo is missing');
    expect(failed).toContain('Try again');
    expect(image(post(page('refused', { reasons: ['the logo is hard to see'] })))).toContain('the logo is hard to see');
  });
  it('can be asked for on a single post, and is not shown for a carousel or a post without a design', () => {
    expect(image(post(null))).toContain('Make an AI image');
    expect(image(post(null, { template: 'carousel', pages: [] }))).toBe('');
    expect(image(post(null, null))).toBe('');
  });
  it('waits for unsaved changes', () => {
    expect(image(post(page('on')), true).match(/disabled=""/g)?.length).toBe(2);
  });
  it('is what the preview shows, until the design is changed', () => {
    const made = { rel: 'a.jpg', url: 'https://x/a.jpg', kind: 'image', source: 'render' };
    const p = { ...post(page('on')), media: [made] } as unknown as PostView;
    expect(aiImageShown(p, p.design)).toEqual(made);
    expect(aiImageShown(p, { ...p.design, headline: 'Other' })).toBeNull();
    expect(aiImageShown({ ...p, aiPage: page('off') }, p.design)).toBeNull();
  });
  it('is named on the card', () => {
    expect(draw(<AiImageTag page={page('on')} />)).toContain('AI image');
    expect(draw(<AiImageTag page={page('failed')} />)).toContain('No AI image');
    expect(draw(<AiImageTag page={page('off')} />)).toBe('');
    expect(draw(<AiImageTag page={null} />)).toBe('');
  });
});

describe('a finished AI images run', () => {
  const run = { kind: 'write-pages', status: 'done', result: { made: 1, of: 2, skipped: [{ postKey: 'two', reasons: ['the logo is missing'] }] } } as never;
  it('says how many were made and why the others were not', () => {
    expect(runSummary(run)).toBe('1 of 2 images made');
    const html = draw(<RunResult run={run} />);
    expect(html).toContain('two');
    expect(html).toContain('the logo is missing');
  });
});
