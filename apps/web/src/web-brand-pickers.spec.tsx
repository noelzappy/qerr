// Brand and look drawn as pictures (calmer forms, phase 2): photo treatments and the logo's place as pictures; the photo strength
// as presets; the colour roles as a grid of swatches; colours read from the logo;
// fonts named in their own face. Drawn as static markup, with no browser.
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ColourRoles, LookFields, TypeFields, styleSwatches } from '../web/src/pages/settings/style-fields';
import { emptyRoles, groundColours, GROUNDS, GROUND_LABEL, type StyleSettings } from '../web/src/pages/settings/brand-types';
import { paletteFromPixels } from '../web/src/lib/logo-colours';
import { offsetPresets } from '../web/src/pages/settings/brand/logo-offsets';
import { RolePicker } from '../web/src/pages/settings/looks/design-controls';
import { FontFaceChoice } from '../web/src/pages/settings/looks/settings/font-choice';

const strip = (html: string) => html.replace(/<!-- -->/g, '');
const inputs = (html: string) => [...html.matchAll(/<input([^>]*)>/g)].map((m) => Object.fromEntries([...m[1]!.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!])));
const checkedValues = (html: string) => inputs(html).filter((i) => i.type === 'radio' && 'checked' in i).map((i) => i.value);
// The words of each chosen choice (a radio button's label, its picture's text included).
const chosenWords = (html: string) => [...html.matchAll(/<label[^>]*><input[^>]*checked=""[^>]*\/?>(.*?)<\/label>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
const radioValues = (html: string) => inputs(html).filter((i) => i.type === 'radio').map((i) => i.value);

const COLOURS = { primary: '#2F6B5A', accent: '#FFB300', dark: '#1D2026', light: '#F3F1EC' };
const STYLE: StyleSettings = {
  type: { display: { weight: null, font: 'own' }, body: { weight: 600 }, label: { weight: null, font: 'mono' } },
  photo: { treatment: 'tint', strength: 0.5, colour: 'primary', shadows: 'dark', highlights: 'light' }, logo: 'bottom-right',
};

describe('Surfaces and photos as pictures', () => {
  const html = strip(renderToString(<MemoryRouter><LookFields style={STYLE} onChange={() => {}} swatches={styleSwatches(COLOURS, null, groundColours(COLOURS))} /></MemoryRouter>));
  it('has no dropdown and no bare number box left', () => {
    expect(html).not.toContain('role="combobox"');
    expect(html).not.toContain('inputmode="decimal"');
  });
  it('offers the four photo treatments as treated pictures, in plain words', () => {
    for (const v of ['none', 'tint', 'duotone', 'overlay']) expect(radioValues(html)).toContain(v);
    for (const w of ['As shot', 'Tinted', 'Duotone', 'Colour overlay']) expect(html).toContain(w);
    // The tinted picture is drawn in the brand's primary colour, at the strength set.
    expect(html).toMatch(/mix-blend-multiply" style="background:#2F6B5A;opacity:0.5"/);
  });
  it('offers the five logo places as page diagrams, and only what a look reads', () => {
    for (const v of ['auto', 'top-left', 'top-right', 'bottom-left', 'bottom-right']) expect(radioValues(html)).toContain(v);
    expect(checkedValues(html)).toEqual(expect.arrayContaining(['bottom-right', 'tint']));
    expect(html).toContain('As laid out');
    // the classic layouts' cards and panels, decoration and footer are gone
    for (const w of ['Cards and panels', 'Decoration', 'Beside the logo', 'artwork']) expect(html).not.toContain(w);
  });
  it('gives the photo strength as presets, each with its picture', () => {
    expect(chosenWords(html)).toEqual(expect.arrayContaining(['Medium', 'Tinted']));
    // Photo strength 0.5 is the Medium preset, drawn in the chosen colour
    expect(html).toMatch(/background:#2F6B5A;opacity:0.5/);
  });
});

describe('Type', () => {
  const html = strip(renderToString(<TypeFields style={STYLE} onChange={() => {}} fonts={{ body: null, display: null, label: null }} version="" busy="" onUpload={() => {}} onGoogle={() => {}} onRemove={() => {}} />));
  it('asks only where each role\'s font comes from: the look sets case, spacing, weight and size', () => {
    expect(html).not.toContain('role="combobox"');
    for (const w of ['Case', 'Letter spacing', 'Headline size', 'Second half', 'Ag']) expect(html).not.toContain(w);
    expect(checkedValues(html)).toEqual(expect.arrayContaining(['own', 'mono']));
  });
});

describe('the colour roles as a grid of swatches', () => {
  const roles = { ...emptyRoles(), text: { ink: '#000000' } };
  const html = strip(renderToString(<ColourRoles roles={roles} palette={null} onChange={() => {}} />));
  it('shows eighteen swatches (the classic myth and fact panels are gone), each Automatic or Set by you, with no hex box until one is opened', () => {
    expect(html.match(/aria-haspopup="dialog"/g)?.length).toBe(18);
    expect(html).not.toContain('hex code');
    expect(html).toContain('aria-label="Headlines on light: #000000, set by you. Change"');
    expect(html.match(/, automatic\. Change"/g)?.length).toBe(17);
  });
});

describe('a colour role picker', () => {
  it('is a group of swatches named by its label, the chosen one named beside it', () => {
    const html = renderToString(<RolePicker hideLabel label="Page colour of Tips" value="cool" roles={[...GROUNDS]} swatches={groundColours(COLOURS)} wordOf={(g) => GROUND_LABEL[g] ?? g} onChange={() => ''} />);
    expect(html).toContain('role="radiogroup" aria-label="Page colour of Tips"');
    expect(html).toMatch(/class="sr-only">Page colour of Tips/);
    expect(html.match(/role="radio"/g)?.length).toBe(6);
    expect(html).toMatch(/aria-checked="true" aria-label="Cool"/);
  });
});

describe('colours read from a logo', () => {
  const px = (list: Array<[number, number, number, number, number]>) => list.flatMap(([r, g, b, a, n]) => Array.from({ length: n }, () => [r, g, b, a]).flat());
  it('takes the main colours, biggest first, leaving out see-through pixels and white', () => {
    const data = px([[255, 255, 255, 255, 500], [0, 0, 0, 0, 500], [43, 122, 70, 255, 300], [242, 165, 65, 255, 100], [43, 122, 70, 120, 200]]);
    expect(paletteFromPixels(data)).toEqual(['#2B7A46', '#F2A541']);
  });
  it('folds near shades into one, and leaves out specks', () => {
    const data = px([[20, 40, 200, 255, 300], [24, 44, 205, 255, 300], [200, 30, 30, 255, 200], [10, 200, 10, 255, 2]]);
    const found = paletteFromPixels(data);
    expect(found).toHaveLength(2);
    expect(found[1]).toBe('#C81E1E');
  });
  it('finds nothing in a blank picture', () => expect(paletteFromPixels(px([[0, 0, 0, 0, 10], [255, 255, 255, 255, 10]]))).toEqual([]));
});

describe('the logo offsets', () => {
  it('offer the measured place first, then the fixed ones, without repeats', () => {
    expect(offsetPresets(212, [{ value: 0, label: 'Whole logo' }], () => null).map((p) => [p.value, p.label])).toEqual([[212, 'Measured'], [0, 'Whole logo']]);
    expect(offsetPresets(0, [{ value: 0, label: 'Whole logo' }], () => null).map((p) => p.label)).toEqual(['Whole logo']);
    expect(offsetPresets(null, [{ value: 0, label: 'No gap' }], () => null).map((p) => p.label)).toEqual(['No gap']);
  });
});

describe('a typeface of the font library', () => {
  it('is chosen from names set in their own face, not from a dropdown', () => {
    const fonts = [{ family: 'Fraunces', minWeight: 100, maxWeight: 900, italic: true, stretch: false, files: [] }, { family: 'Inter', minWeight: 100, maxWeight: 900, italic: false, stretch: false, files: [] }];
    const html = renderToString(<FontFaceChoice label="Typeface" value="Inter" fonts={fonts} onChange={() => {}} />);
    expect(html).not.toContain('role="combobox"');
    expect(checkedValues(html)).toEqual(['Inter']);
    expect(html).toContain('font-family:&#x27;Look Fraunces&#x27;, Georgia');
  });
});
