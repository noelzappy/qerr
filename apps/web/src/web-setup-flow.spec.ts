// The guided first setup's rules (web/src/pages/setup/flow.ts and logo-colours.ts): where a person lands and picks up again,
// what the first save of the brand keeps, the typing kept across a reload, how a suggestion fills the form, and the logo's colours.
import { describe, expect, it } from 'vitest';
import {
  aiDraftBlocker, applySuggestion, brandSettingsFor, clearDraft, cleanWebsite, countryFromZone, draftFailure, withZone, DRAFT_KEY, emptyDraft, initialChoice, kindRows, languageFor, loadDraft,
  loadDraftRun, loadSiteColours, lookChoices, nextStep, occasionWindow, prevStep, providerBody, readBudget, readSiteColours, readSuggestion, resumeStep, saveDraft, saveDraftRun, saveSiteColours, takeLook,
  scopedStore, setupLinkForHomeStep, shouldLandOnSetup, STEPS, stepStates, templatesStart, typeInDraft, websiteHelp, type SetupStatus, type TemplateDraftResult,
} from '../web/src/pages/setup/flow';
import { coloursBeyond, dominantColours, guessRoles } from '../web/src/lib/logo-colours';
import { colourHint, drawnLogoColours } from '../web/src/pages/setup/LogoColours';
import type { BrandSettings } from '../web/src/pages/settings/brand-types';

function status(over: { brandSaved?: boolean; done?: Partial<Record<keyof SetupStatus['steps'], boolean>>; skipped?: SetupStatus['progress']['skipped']; left?: boolean; finished?: boolean } = {}): SetupStatus {
  const done = over.done ?? {};
  return {
    brandSaved: over.brandSaved ?? false,
    steps: {
      ai: { done: done.ai ?? false, missing: done.ai ? null : 'provider', providers: 0 },
      brand: { done: done.brand ?? over.brandSaved ?? false, logo: false },
      templates: { done: done.templates ?? false, activeRef: 'shipped:clean', ownActive: false },
      channels: { done: done.channels ?? false, accounts: 0, routes: 0 },
      occasions: { done: done.occasions ?? false, entries: 0 },
      library: { done: done.library ?? false, facts: 0, pictures: 0 },
      batch: { done: done.batch ?? false },
    },
    progress: { done: [], skipped: over.skipped ?? [], left: over.left ?? false, finished: over.finished ?? false },
  };
}

// A memory stand-in for sessionStorage.
function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

describe('where a person lands', () => {
  it('sends an admin with no saved brand to the setup', () => {
    expect(shouldLandOnSetup('admin', status())).toBe(true);
  });
  it('leaves editors, saved brands, a setup left for later and a finished one alone', () => {
    expect(shouldLandOnSetup('owner', status())).toBe(true);
    expect(shouldLandOnSetup('editor', status())).toBe(false);
    expect(shouldLandOnSetup('admin', status({ brandSaved: true }))).toBe(false);
    expect(shouldLandOnSetup('admin', status({ left: true }))).toBe(false);
    expect(shouldLandOnSetup('admin', status({ finished: true }))).toBe(false);
    expect(shouldLandOnSetup('admin', null)).toBe(false);
  });
  it('links Home\'s checklist into the matching step, and keeps the other links', () => {
    expect(setupLinkForHomeStep('brand', '/settings/brand')).toBe('/setup/brand');
    // the logo is part of the brand step
    expect(setupLinkForHomeStep('logo', '/settings/brand#logos')).toBe('/setup/brand');
    expect(setupLinkForHomeStep('templates', '/templates')).toBe('/setup/templates');
    expect(setupLinkForHomeStep('occasions', '/calendar')).toBe('/setup/occasions');
    expect(setupLinkForHomeStep('library', '/library')).toBe('/setup/library');
    expect(setupLinkForHomeStep('channels', '/settings/channels')).toBe('/setup/channels');
    expect(setupLinkForHomeStep('ai', '/settings/ai')).toBe('/setup/ai');
    expect(setupLinkForHomeStep('batch', '/create')).toBe('/setup/batch');
    expect(setupLinkForHomeStep('toString', '/x')).toBe('/x');
    expect(setupLinkForHomeStep('team', '/settings/team')).toBe('/settings/team');
  });
});

describe('picking up after a reload', () => {
  it('lists the steps with the AI key first and the first batch last', () => {
    expect(STEPS.map((x) => x.key)).toEqual(['ai', 'brand', 'templates', 'channels', 'occasions', 'library', 'batch']);
  });
  it('lands a new company on the AI step', () => {
    expect(resumeStep(status())).toBe('ai');
  });
  it('goes to the brand once the AI is done or put off, and keeps there until the brand is saved', () => {
    expect(resumeStep(status({ done: { ai: true } }))).toBe('brand');
    expect(resumeStep(status({ skipped: ['ai'] }))).toBe('brand');
    // put off everything after the brand: still the brand, since nothing after it can be saved without it
    expect(resumeStep(status({ skipped: ['ai', 'channels', 'occasions', 'library'], done: { templates: true } }))).toBe('brand');
  });
  it('goes to the first step neither done nor skipped', () => {
    expect(resumeStep(status({ brandSaved: true, done: { ai: true } }))).toBe('templates');
    expect(resumeStep(status({ brandSaved: true, skipped: ['ai'] }))).toBe('templates');
    expect(resumeStep(status({ brandSaved: true, done: { ai: true, templates: true }, skipped: ['channels'] }))).toBe('occasions');
    // the AI put off earlier is picked up again only after every other open step
    expect(resumeStep(status({ brandSaved: true, done: { templates: true, channels: true, occasions: true, library: true } }))).toBe('ai');
  });
  it('ends on the first batch when every step is settled', () => {
    expect(resumeStep(status({ brandSaved: true, done: { ai: true, templates: true, channels: true, occasions: true, library: true, batch: true } }))).toBe('batch');
    expect(resumeStep(status({ brandSaved: true, done: { templates: true, batch: true }, skipped: ['ai', 'channels', 'occasions', 'library'] }))).toBe('batch');
  });
  it('walks the steps in order and marks each one for the progress line', () => {
    expect(nextStep('ai')).toBe('brand');
    expect(nextStep('brand')).toBe('templates');
    expect(nextStep('library')).toBe('batch');
    expect(nextStep('batch')).toBeNull();
    expect(prevStep('ai')).toBeNull();
    expect(prevStep('templates')).toBe('brand');
    expect(stepStates(status({ brandSaved: true, skipped: ['ai'] }), 'templates')).toEqual({ ai: 'skipped', brand: 'done', templates: 'current', channels: 'todo', occasions: 'todo', library: 'todo', batch: 'todo' });
  });
  it('keeps the typing of the brand step in the tab, and drops anything malformed', () => {
    const store = memory();
    const d = { ...emptyDraft('Europe/Dublin', 'British English'), name: 'Fernhill', website: 'fernhill.example', colours: ['#112233'] };
    saveDraft(store, d);
    expect(loadDraft(store)).toEqual(d);
    store.setItem(DRAFT_KEY, JSON.stringify({ name: 7, website: 'x', suggested: ['voice', 'evil'], colours: ['red', '#ABCDEF'] }));
    expect(loadDraft(store)).toMatchObject({ name: '', website: 'x', suggested: ['voice'], colours: ['#ABCDEF'] });
    store.setItem(DRAFT_KEY, '{not json');
    expect(loadDraft(store)).toBeNull();
    clearDraft(store);
    expect(loadDraft(store)).toBeNull();
    expect(loadDraft(null)).toBeNull();
  });
  it('keeps the website\'s colours for the logo and colours part of the brand step', () => {
    const store = memory();
    saveSiteColours(store, ['#0A7B4F', 'nope']);
    expect(loadSiteColours(store)).toEqual(['#0A7B4F']);
  });
  it('keeps one draft and one set of website colours per company and person, so another company\'s typing never fills the form', () => {
    const tab = memory();
    const inA = scopedStore(tab, { id: 'u', active: { id: 'a' } });
    const inB = scopedStore(tab, { id: 'u', active: { id: 'b' } });
    const otherPerson = scopedStore(tab, { id: 'v', active: { id: 'a' } });
    const d = { ...emptyDraft('Europe/Dublin', 'British English'), name: 'Alpha Co', voice: 'Warm', colours: ['#112233'] };
    saveDraft(inA, d);
    saveSiteColours(inA, ['#0A7B4F']);
    expect(loadDraft(inA)).toEqual(d);
    expect(loadSiteColours(inA)).toEqual(['#0A7B4F']);
    for (const other of [inB, otherPerson]) {
      expect(loadDraft(other)).toBeNull();
      expect(loadSiteColours(other)).toEqual([]);
    }
    // Nothing under the bare keys an older page used.
    expect(tab.getItem(DRAFT_KEY)).toBeNull();
    clearDraft(inB);
    expect(loadDraft(inA)).toEqual(d);
    clearDraft(inA);
    expect(loadDraft(inA)).toBeNull();
    // No company chosen: nothing is kept.
    expect(scopedStore(tab, { id: 'u', active: null })).toBeNull();
    expect(scopedStore(null, { id: 'u', active: { id: 'a' } })).toBeNull();
  });
});

describe('what the brand step saves', () => {
  const example = {
    name: 'Acme Savings', website: 'acmesavings.example', tagline: 'Save together', descriptor: 'A fictional brand', timezone: 'Europe/London', language: 'British English',
    money: { local: 'Euros only', foreign: '\\$' }, colours: { primary: '#2F6B5A', accent: '#FFB300', dark: '#14213D', light: '#F5F7FB' },
    roles: { grounds: { soft: '#EEEEEE' }, text: {}, accents: {}, surfaces: {} }, headlineWeight: 600, contrastDisplay: null,
    style: {} as unknown as BrandSettings['style'],
    spellings: [{ wrong: 'acme', right: 'Acme' }],
    voice: 'Warm and plain', visualDirection: 'Green fields', logo: { wordmarkFrom: 0, markGap: 0 },
  } as BrandSettings;
  const typed = { ...emptyDraft('Europe/Dublin', 'British English'), name: ' Fernhill Bakery ', website: 'https://fernhill.example/', tagline: 'Bread every morning' };

  it('on the first save keeps none of the example brand\'s words', () => {
    const s = brandSettingsFor(example, typed, true);
    expect(s).toMatchObject({ name: 'Fernhill Bakery', website: 'fernhill.example', tagline: 'Bread every morning', descriptor: '', voice: '', visualDirection: '', timezone: 'Europe/Dublin', money: null, spellings: [] });
    expect(s.roles.grounds).toEqual({});
    // the neutral start: colours and type stay until the logo and look steps change them
    expect(s.colours).toEqual(example.colours);
    expect(s.headlineWeight).toBe(600);
  });
  it('on a later visit changes only the fields of the step', () => {
    const s = brandSettingsFor(example, { ...typed, voice: 'Friendly' }, false);
    expect(s).toMatchObject({ name: 'Fernhill Bakery', voice: 'Friendly', money: example.money, spellings: example.spellings, visualDirection: 'Green fields' });
  });
  it('fills the country in from the time zone, follows a new zone until the person picks one, and saves it', () => {
    expect(typed.country).toBe('IE');
    expect(countryFromZone(typed)).toBe(true);
    expect(brandSettingsFor(example, typed, true).country).toBe('IE');
    const moved = withZone(typed, 'Africa/Accra');
    expect([moved.country, countryFromZone(moved)]).toEqual(['GH', true]);
    const chosen = withZone({ ...typed, country: 'GB' }, 'Africa/Accra');
    expect([chosen.country, countryFromZone(chosen)]).toEqual(['GB', false]);
    expect(emptyDraft('UTC', 'British English').country).toBe('');
    expect(brandSettingsFor(example, { ...typed, country: '' }, true).country).toBeNull();
  });
  it('tidies the website as posts print it', () => {
    expect(cleanWebsite(' HTTPS://www.fernhill.example/// ')).toBe('www.fernhill.example');
  });
  it('detects the language of the posts from the browser', () => {
    expect(languageFor('en-GB')).toBe('British English');
    expect(languageFor('en-US')).toBe('American English');
    expect(languageFor('fr-FR')).toBe('French');
    expect(languageFor('ja')).toBe('British English');
    expect(languageFor(undefined)).toBe('British English');
  });
});

describe('suggestions from the website', () => {
  it('reads only well-formed values and cuts them to the form\'s limits', () => {
    const s = readSuggestion({ tagline: '  Fresh bread  ', descriptor: 'x'.repeat(300), voice: 42, colours: { primary: '#0a7b4f', accent: 'teal', dark: '#111111' } });
    expect(s).toEqual({ tagline: 'Fresh bread', descriptor: 'x'.repeat(200), voice: undefined, colours: ['#0A7B4F', '#111111'] });
    expect(readSuggestion(null)).toEqual({ tagline: undefined, descriptor: undefined, voice: undefined, colours: [] });
    expect(readSuggestion({ colours: ['#ABCDEF', '#abcdef', 'x'] }).colours).toEqual(['#ABCDEF']);
  });
  it('fills empty fields and marks them, and never overwrites what a person typed', () => {
    const d = { ...emptyDraft('UTC', 'British English'), tagline: 'My own line' };
    const { draft, filled } = applySuggestion(d, { tagline: 'AI line', descriptor: 'We bake', voice: 'Warm', colours: ['#0A7B4F'] });
    expect(draft.tagline).toBe('My own line');
    expect(draft.descriptor).toBe('We bake');
    expect(draft.voice).toBe('Warm');
    expect(filled).toEqual(['descriptor', 'voice']);
    expect(draft.suggested).toEqual(['descriptor', 'voice']);
    expect(draft.colours).toEqual(['#0A7B4F']);
  });
  it('replaces an earlier suggestion, but not once the person typed in that field', () => {
    let d = applySuggestion(emptyDraft('UTC', 'British English'), { descriptor: 'First', voice: 'One', colours: [] }).draft;
    d = typeInDraft(d, 'voice', 'One, edited');
    const again = applySuggestion(d, { descriptor: 'Second', voice: 'Two', colours: [] });
    expect(again.draft.descriptor).toBe('Second');
    expect(again.draft.voice).toBe('One, edited');
    expect(again.draft.suggested).toEqual(['descriptor']);
  });
});

describe('without an AI key', () => {
  it('the brand step offers the website\'s colours, and with one a suggestion of the words', () => {
    expect(websiteHelp(status())).toBe('colours');
    expect(websiteHelp(status({ skipped: ['ai'] }))).toBe('colours');
    expect(websiteHelp(status({ done: { ai: true } }))).toBe('suggest');
  });
  it('the templates step offers picking a look by hand, and with a key a set drafted from the website', () => {
    expect(templatesStart(status({ brandSaved: true }))).toBe('pick');
    expect(templatesStart(status({ brandSaved: true, done: { ai: true } }))).toBe('draft');
  });
  it('reads the website\'s colours defensively', () => {
    expect(readSiteColours({ colours: ['#7a3e1d', '#7A3E1D', 'red', 5, '#E8B04B'] })).toEqual(['#7A3E1D', '#E8B04B']);
    expect(readSiteColours({ colours: Array.from({ length: 12 }, (_, i) => `#0000${String(i).padStart(2, '0')}`) })).toHaveLength(8);
    expect(readSiteColours(null)).toEqual([]);
    expect(readSiteColours({ colours: 'x' })).toEqual([]);
  });
});

describe('the templates step', () => {
  const shipped = [{ ref: 'shipped:clean', name: 'Clean', description: 'Calm' }, { ref: 'shipped:loud', name: 'Loud', description: 'Bold' }];
  const packs = [
    { slug: 'qerr-starter', name: 'Starter', starter: true, version: 3, looks: [{ id: 'clean', name: 'Clean', description: 'Calm' }] },
    { slug: 'harbour', name: 'Harbour', starter: false, version: 2, looks: [{ id: 'tide', name: 'Tide', description: 'Blue' }] },
  ];
  it('"Pick another look" offers the shipped looks and the listed packs\' looks, never the starter pack', () => {
    const choices = lookChoices(shipped, packs);
    expect(choices.map((c) => c.key)).toEqual(['shipped:clean', 'shipped:loud', 'pack:harbour@2:tide']);
    expect(choices[2]).toMatchObject({ source: 'pack', pack: { slug: 'harbour', version: 2 }, lookId: 'tide', name: 'Tide' });
    // the starter by its flag or by its slug
    expect(lookChoices([], [{ ...packs[0]!, starter: false }]).length).toBe(0);
  });
  it('preselects the look in use when it is offered, else Clean', () => {
    const choices = lookChoices(shipped, packs);
    expect(initialChoice('shipped:loud', choices)).toBe('shipped:loud');
    expect(initialChoice('own:mine', choices)).toBe('shipped:clean');
    expect(initialChoice(null, [])).toBeNull();
  });
  it('a look picked by hand becomes the company\'s own: a shipped look is copied and a pack look imported, never used as it is (F26)', async () => {
    const calls: string[] = [];
    const io = {
      duplicate: async (ref: string, name: string) => { calls.push(`duplicate ${ref} as ${name}`); return { slug: 'clean', name }; },
      importPack: async (slug: string, version: number, lookId: string) => { calls.push(`import ${slug}@${version}:${lookId}`); return { slug: 'tide', name: 'Tide' }; },
    };
    const [clean, , tide] = lookChoices(shipped, packs);
    expect(await takeLook(clean!, io)).toEqual({ slug: 'clean', name: 'Clean' });
    expect(await takeLook(tide!, io)).toEqual({ slug: 'tide', name: 'Tide' });
    expect(calls).toEqual(['duplicate shipped:clean as Clean', 'import harbour@2:tide']);
    // picked again on the same screen: the copy already made is shown, not a second one
    const taken = new Map();
    await takeLook(clean!, io, taken);
    await takeLook(clean!, io, taken);
    expect(calls.filter((c) => c.startsWith('duplicate'))).toHaveLength(2);
  });
  it('lists the stop reasons of a draft that saved nothing', () => {
    const f = draftFailure('The AI drafted no template that passed its checks, so nothing was saved. settings: the contrast; statement: the text did not fit');
    expect(f).toEqual({ message: 'The AI drafted no template that passed its checks, so nothing was saved.', reasons: ['settings: the contrast', 'statement: the text did not fit'] });
    expect(draftFailure('The budget is used up')).toEqual({ message: 'The budget is used up', reasons: [] });
    expect(draftFailure(null).message).toMatch(/stopped/);
  });
  it('reports each kind: the AI\'s design kept, or the look\'s own with the reason', () => {
    const r = { kinds: [
      { kind: 'statement', index: 0, source: 'ai', reasons: [], tries: 1 },
      { kind: 'figure', index: 0, source: 'original', reasons: ['the check of the whole set: contrast'], tries: 2 },
      { kind: 'figure', index: 1, source: 'original', reasons: [], tries: 0 },
    ] } as unknown as TemplateDraftResult;
    expect(kindRows(r)).toEqual([{ kind: 'statement', ai: true, reasons: [] }, { kind: 'figure', ai: false, reasons: ['the check of the whole set: contrast'] }]);
  });
  it('shows a reason the repair did not change once', () => {
    const r = { kinds: [{ kind: 'quote', index: 0, source: 'original', tries: 2, reasons: ['validation: ground must be one of paper, dark', 'after the repair, validation: ground must be one of paper, dark', 'after the repair, render: too empty'] }] } as unknown as TemplateDraftResult;
    expect(kindRows(r)[0]!.reasons).toEqual(['validation: ground must be one of paper, dark', 'render: too empty']);
  });
  it('keeps the drafting run of this tab for this person and company only', () => {
    const tab = memory();
    const inA = scopedStore(tab, { id: 'u', active: { id: 'a' } });
    const inB = scopedStore(tab, { id: 'u', active: { id: 'b' } });
    const id = '0b6f3c1e-1111-4222-8333-944455556666';
    saveDraftRun(inA, id);
    expect(loadDraftRun(inA)).toBe(id);
    expect(loadDraftRun(inB)).toBeNull();
    inA!.setItem('qerr.setup.templateDraft', '../evil');
    expect(loadDraftRun(inA)).toBeNull();
    saveDraftRun(inA, null);
    expect(loadDraftRun(inA)).toBeNull();
  });
});

describe('the occasions, the AI and the first batch', () => {
  it('suggests occasions for the year ahead', () => {
    expect(occasionWindow(new Date('2027-01-10T09:00:00Z'))).toEqual({ from: '2027-01-10', to: '2028-01-09' });
  });
  it('sends the provider with the chosen model and its prices', () => {
    expect(providerBody({ kind: 'anthropic', apiKey: ' k-123456789 ', model: 'claude-opus-5-5', input: 4, output: 20 }))
      .toEqual({ name: 'Anthropic', kind: 'anthropic', model: 'claude-opus-5-5', apiKey: 'k-123456789', tasks: ['draft', 'rewrite', 'research'], enabled: true, inputPricePerMTok: 4, outputPricePerMTok: 20 });
    expect(providerBody({ kind: 'openai-compatible', apiKey: 'k-123456789', model: 'm', baseUrl: ' https://api.example.com/v1 ', input: null, output: null }))
      .toMatchObject({ name: 'AI provider', baseUrl: 'https://api.example.com/v1', inputPricePerMTok: null });
  });
  it('reads a custom budget', () => {
    expect(readBudget('40')).toBe(40);
    expect(readBudget('$12.505')).toBe(12.51);
    expect(readBudget('0')).toBeNull();
    expect(readBudget('lots')).toBeNull();
  });
  it('says why the AI draft cannot run yet', () => {
    expect(aiDraftBlocker('provider')).toMatch(/provider/);
    expect(aiDraftBlocker('budget')).toMatch(/budget/);
    expect(aiDraftBlocker(null)).toBeNull();
  });
});

describe('colours read from a logo', () => {
  // Pixels as a canvas gives them: RGBA, four numbers each.
  const px = (list: Array<[number, number, number, number, number]>) => list.flatMap(([r, g, b, a, n]) => Array.from({ length: n }, () => [r, g, b, a]).flat());

  it('finds the main colours, coloured ones first, and ignores transparent pixels', () => {
    const data = px([[255, 255, 255, 255, 50], [10, 123, 79, 255, 30], [240, 128, 40, 255, 15], [0, 0, 0, 0, 500], [9, 9, 9, 255, 5]]);
    const found = dominantColours(data);
    expect(found[0]).toBe('#0A7B4F');
    expect(found[1]).toBe('#F08028');
    expect(found).toContain('#FFFFFF');
    expect(found).toContain('#090909');
  });
  it('drops colours too rare to matter, and gives nothing for an empty picture', () => {
    expect(dominantColours(px([[10, 123, 79, 255, 100], [200, 30, 30, 255, 1]]))).toEqual(['#0A7B4F']);
    expect(dominantColours(px([[0, 0, 0, 0, 20]]))).toEqual([]);
  });
  it('reads a logo drawn from the name like an uploaded one, and finds in it only the colours it was drawn with', () => {
    const colours = { primary: '#2F6B5A', accent: '#FFB300', dark: '#14213D', light: '#F5F7FB' };
    // simpleLogos: a rounded square in the main colour with a white letter, then the name in the dark colour; the rest transparent, and the
    // letters' edges blended (too few of each to count)
    const drawn = px([[47, 107, 90, 255, 400], [255, 255, 255, 255, 90], [20, 33, 61, 255, 300], [0, 0, 0, 0, 900], [151, 181, 172, 255, 6], [90, 100, 120, 255, 5]]);
    const found = dominantColours(drawn);
    expect(found).toEqual(expect.arrayContaining(['#2F6B5A', '#14213D', '#FFFFFF']));
    expect(coloursBeyond(found, [colours.primary, colours.dark, ...Object.values(colours), '#FFFFFF'])).toEqual([]);
    // an uploaded logo with a colour of its own: that one is offered
    expect(coloursBeyond(['#2F6B5A', '#E0115F', '#14213D'], Object.values(colours))).toEqual(['#E0115F']);
    // a colour a few steps off one of the brand's (a blended edge, a rounding) is the brand's
    expect(coloursBeyond(['#306C5B'], Object.values(colours))).toEqual([]);
  });
  it('judges a drawn logo against the colours as they are now: its old main colour is offered once another is picked', () => {
    const colours = { primary: '#2F6B5A', accent: '#FFB300', dark: '#14213D', light: '#F5F7FB' };
    const found = ['#2F6B5A', '#14213D', '#FFFFFF'];
    expect(drawnLogoColours(found, colours)).toEqual({ fromLogo: [], drawnOwn: true });
    // the person picks another main colour: the logo on file still holds the old one, so the hint no longer says it is all theirs
    expect(drawnLogoColours(found, { ...colours, primary: '#E0115F' })).toEqual({ fromLogo: ['#2F6B5A'], drawnOwn: false });
  });
  it('says a drawn logo holds only the brand\'s own colours, rather than asking for a logo or offering them back', () => {
    expect(colourHint({ offered: 0, drawnOwn: true })).toMatch(/^Your logo was drawn in your own main and dark colours, so it has no others to offer\. Read your website/);
    expect(colourHint({ offered: 0, drawnOwn: true })).not.toMatch(/Upload your logo or/);
    // the website's colours are offered: the line says only where the logo's are
    expect(colourHint({ offered: 3, drawnOwn: true })).toBe('Your logo was drawn in your own main and dark colours, so it has no others to offer.');
    expect(colourHint({ offered: 0, drawnOwn: false })).toBe('Upload your logo or read your website to see its colours here.');
    expect(colourHint({ offered: 2, drawnOwn: false })).toBeNull();
  });
  it('guesses the roles, keeping a role the logo has nothing for', () => {
    const current = { primary: '#2F6B5A', accent: '#FFB300', dark: '#14213D', light: '#F5F7FB' };
    expect(guessRoles(['#0A7B4F', '#F08028', '#FFFFFF', '#090909'], current)).toEqual({ primary: '#0A7B4F', accent: '#F08028', dark: '#090909', light: '#FFFFFF' });
    expect(guessRoles(['#0A7B4F'], current)).toEqual({ ...current, primary: '#0A7B4F' });
  });
});
