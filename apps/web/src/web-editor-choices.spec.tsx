// The post editor's small choices, drawn as static markup (no browser): two to four options are one row of radio buttons (one tab
// stop, arrow keys move) rather than a dropdown: the info rows are added from chips, the headline's icons are a grid, and no native
// <select> is left. How they behave under the pointer was not run here; see the screenshots of phase 1.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DesignFields } from '../web/src/pages/batches/DesignFields';
import { HeadlineField } from '../web/src/pages/batches/editor/HeadlineField';
import { InfoEditor } from '../web/src/pages/batches/editor/InfoEditor';

const noop = () => {};
const draw = (node: React.ReactNode) => renderToString(<TooltipProvider>{node}</TooltipProvider>).replace(/<!-- -->/g, '');
// Native selects a person would see (the kit's select keeps a hidden one for forms, marked aria-hidden).
const nativeSelects = (html: string) => (html.match(/<select(?![^>]*aria-hidden="true")/g) ?? []).length;
describe('info rows', () => {
  it('adds a row by tapping its label; a label in use is not offered again', () => {
    const html = draw(<InfoEditor value={[{ key: 'When', value: '12 Dec' }]} onChange={noop} keys={['When', 'Where', 'Price']} min={1} max={4} maxChars={40} />);
    expect(nativeSelects(html)).toBe(0);
    expect(html).toContain('aria-label="Add a Where row"');
    expect(html).toContain('aria-label="Add a Price row"');
    expect(html).not.toContain('aria-label="Add a When row"');
    expect(html).toContain('aria-label="Remove the When row"');
  });
  it('offers no label once the rows are full', () => {
    const html = draw(<InfoEditor value={[{ key: 'When', value: 'a' }, { key: 'Where', value: 'b' }]} onChange={noop} keys={['When', 'Where', 'Price']} min={1} max={2} maxChars={40} />);
    expect(html).not.toContain('Add a Price row');
  });
});

describe('the headline', () => {
  it('offers its icons from a button, not a dropdown', () => {
    const html = draw(<HeadlineField value="Hi" onChange={noop} marks icons={['arrow-right', 'star']} />);
    expect(nativeSelects(html)).toBe(0);
    expect(html).toContain('aria-label="Put an icon at the cursor"');
    expect(html).toContain('aria-haspopup="dialog"');
  });
});

describe('the designed image switch', () => {
  it('is a switch, marked Auto while it is on for a new post', () => {
    const html = draw(<DesignFields design={{ template: 'post', kind: 'statement' }} jsonError="" onChange={noop} autoOn />);
    expect(html).toContain('role="switch"');
    expect(html).toContain('data-filled-tag');
    expect(html).toContain('On for a new post because the brand has a look.');
  });
  it('has no Auto mark once it is the choice of the person', () => {
    const html = draw(<DesignFields design={{ template: 'post', kind: 'statement' }} jsonError="" onChange={noop} />);
    expect(html).toContain('role="switch"');
    expect(html).not.toContain('data-filled-tag');
  });
});
