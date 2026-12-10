// The Templates page (web/src/pages/Templates.tsx, templates/InUse.tsx, templates/PackLibrary.tsx, templates/templates-api.ts): every
// role sees the look in use and the library; editors get none of the import, update, try or advanced controls (the server refuses them
// too); an update is never taken without its confirm dialog; and the dialog says an edited look gets the new version as a new look
// beside it. Drawn as static markup from loaded data; the requests are checked against a stubbed api.
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ post: [] as Array<{ url: string; body: unknown }> }));
vi.mock('../web/src/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../web/src/api')>();
  return {
    ...real,
    api: {
      ...real.api,
      get: async () => { throw new Error('no GET in these tests'); },
      post: async (url: string, body?: unknown) => { calls.post.push({ url, body }); return { mode: 'in-place', look: { slug: 'clean', name: 'Clean', compositions: [] } }; },
    },
  };
});
const session = vi.hoisted(() => ({ role: 'editor' as 'owner' | 'admin' | 'editor' }));
vi.mock('../web/src/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../web/src/session')>()),
  useSession: () => ({ me: { id: 'u1', role: session.role, active: { id: 'c1', status: 'active' }, companies: [] }, loading: false, notice: '', clearNotice() {}, companyMoved: false, refresh: async () => {}, signOut: async () => {} }),
}));

const { Templates } = await import('../web/src/pages/Templates');
const { InUseView, kindPictures, picturesNotice } = await import('../web/src/pages/templates/InUse');
const { ApiError } = await import('../web/src/api');
const { LibraryView, updateFlow } = await import('../web/src/pages/templates/PackLibrary');
const { BrandColours } = await import('../web/src/pages/templates/SimpleTweaks');
const { BRAND_NOT_SAVED } = await import('../web/src/pages/templates/InUse');
const { confirmUpdate, lookPreviews, pictureIndex, templatesApi, updateMessage, waitingDesigns } = await import('../web/src/pages/templates/templates-api');
type InUseLook = import('../web/src/pages/templates/templates-api').InUseLook;
type ImportedLook = import('../web/src/pages/templates/templates-api').ImportedLook;
type LibraryPack = import('../web/src/pages/templates/templates-api').LibraryPack;

afterEach(() => { calls.post = []; session.role = 'editor'; });

const rule = { when: 'always' as const, windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [], maxUses: null, minGapDays: 0, maxPerBatch: 2, networks: [] };
const look: InUseLook = {
  ref: 'own:clean', source: 'own', slug: 'clean', name: 'Clean', origin: 'pack:qerr-starter@2', status: 'ready', needsAttention: false,
  pack: { slug: 'qerr-starter', name: 'Starter', version: 2 }, basedOn: null,
  compositions: [
    { id: 'c1', kind: 'statement', position: 0, name: 'Big words', enabled: true, hasDraft: false, rule },
    { id: 'c2', kind: 'statement', position: 1, name: 'Holiday words', enabled: true, hasDraft: true, rule: { ...rule, when: 'occasions', occasionKinds: ['holiday'] } },
    { id: 'c3', kind: 'quote', position: 0, name: 'Pull quote', enabled: false, hasDraft: false, rule },
  ],
};
const packs: LibraryPack[] = [
  { slug: 'qerr-starter', name: 'Starter', description: 'The looks Qerr ships', starter: true, version: 2, looks: [{ id: 'clean', name: 'Clean', description: 'Calm and clear', kinds: { statement: 2, quote: 1 } }], previews: [] },
  { slug: 'autumn', name: 'Autumn', description: 'Warm colours', starter: false, version: 1, looks: [{ id: 'harvest', name: 'Harvest', description: '', kinds: { statement: 1 } }],
    previews: [{ lookId: 'harvest', kind: 'statement', index: 0, url: '/api/_local-storage/packs/p/1/a.png?sig=x' }] },
];
const imports: ImportedLook[] = [
  { slug: 'clean', name: 'Clean', status: 'ready', pack: { slug: 'qerr-starter', name: 'Starter' }, version: 1, lookId: 'clean', edited: false, waiting: 2, updateAvailable: true, latestVersion: 2 },
  { slug: 'harvest', name: 'Harvest', status: 'draft', pack: { slug: 'autumn', name: 'Autumn' }, version: 1, lookId: 'harvest', edited: true, waiting: 0, updateAvailable: true, latestVersion: 3 },
];

// Every handler is given whatever the role, so what an editor does not see is held back by the role, not by a missing handler.
const noop = () => {};
const text = (html: string) => html.replaceAll('<!-- -->', '');
const inUse = (isAdmin: boolean, l: InUseLook | null = look) => text(renderToString(<MemoryRouter>
  <InUseView look={l} isAdmin={isAdmin} pictures={{}} onTweak={noop} onCopy={noop} onDraftAgain={noop} onPublish={noop} onEditRule={noop} />
</MemoryRouter>));
const library = (isAdmin: boolean) => text(renderToString(<MemoryRouter>
  <LibraryView packs={packs} imports={imports} isAdmin={isAdmin} onTry={noop} onImport={noop} onUpdate={noop} />
</MemoryRouter>));
const ADMIN_ONLY = ['Tweak', 'Make a copy to tweak', 'Draft again from the website', 'Edit rule', 'Check and publish', 'Try with my brand', '>Import<', 'Update to version', 'href="/templates/advanced'];

describe('what an editor sees', () => {
  it('shows In use and the library tabs, and no Advanced link', () => {
    const html = renderToString(<MemoryRouter initialEntries={['/templates']}><Templates /></MemoryRouter>);
    expect(html).toContain('In use');
    expect(html).toContain('Library');
    expect(html).not.toContain('href="/templates/advanced"');
  });

  it('reads the look in use, its designs and their rules, with no control that changes them', () => {
    const html = inUse(false);
    expect(html).toContain('Clean');
    expect(html).toContain('From the Starter pack, version 2');
    for (const name of ['Big words', 'Holiday words', 'Pull quote']) expect(html).toContain(name);
    expect(html).toContain('At most 2 in one batch.');
    expect(html).toContain('Only for posts about any of');
    expect(html).toContain('1 design waits');
    expect(html).toContain('Only an owner or admin changes templates.');
    for (const s of ADMIN_ONLY) expect(html, s).not.toContain(s);
  });

  it('browses the library, the starter pack included, with no import, try or update control', () => {
    const html = library(false);
    expect(html).toContain('Starter');
    expect(html).toContain('Qerr&#x27;s own looks');
    expect(html).toContain('Harvest');
    expect(html).toContain('src="/api/_local-storage/packs/p/1/a.png?sig=x"');
    expect(html).toContain('Version 2 is available. An owner or admin can update it.');
    expect(html).toContain('2 designs wait to be published');
    // a static line, not announced on load
    expect(html).not.toMatch(/role="status"[^>]*>2 designs wait/);
    // the import in use is marked (two imports of one pack look share its name)
    const marked = text(renderToString(<MemoryRouter><LibraryView packs={packs} imports={imports} isAdmin={false} inUseSlug="clean" /></MemoryRouter>));
    expect(marked.match(/>In use</g)).toHaveLength(1);
    expect(html).not.toContain('>In use<');
    for (const s of ADMIN_ONLY) expect(html, s).not.toContain(s);
  });
});

describe('what an owner or admin sees', () => {
  it('gets the Advanced link, the tweaks, drafting again and the rule editor', () => {
    session.role = 'admin';
    expect(renderToString(<MemoryRouter initialEntries={['/templates']}><Templates /></MemoryRouter>)).toContain('href="/templates/advanced"');
    const html = inUse(true);
    for (const s of ['Tweak', 'Draft again from the website', 'Edit rule']) expect(html, s).toContain(s);
    expect(html).not.toContain('Only an owner or admin');
    // a shipped look cannot be tweaked itself: a copy is offered instead
    const shipped = inUse(true, { ...look, ref: 'shipped:clean', source: 'shipped', slug: null, origin: 'shipped', pack: null, compositions: look.compositions.map((c) => ({ ...c, id: null, rule: null, hasDraft: false })) });
    expect(shipped).toContain('Make a copy to tweak');
    expect(shipped).not.toContain('Edit rule');
    expect(shipped).toContain('Any post of this kind may use it.');
  });

  it('names the look a copy or a website draft in use started from', () => {
    const copied = { ...look, ref: 'own:clean-copy', slug: 'clean-copy', name: 'Clean (copy)', origin: 'shipped:clean', pack: null, basedOn: { ref: 'shipped:clean', name: 'Clean' } };
    expect(inUse(false, copied)).toContain('Based on Clean');
    expect(inUse(false, { ...copied, origin: 'copy:shipped:clean' })).toContain('Based on Clean');
    expect(inUse(false, { ...copied, origin: 'ai-draft:shipped:clean' })).toContain('Drafted from your website, starting from Clean');
  });

  it('gets try, import and update in the library; drawing it sends nothing', () => {
    const html = library(true);
    for (const s of ['Try with my brand', '>Import<', 'Update to version 2', 'Update to version 3']) expect(html, s).toContain(s);
    // an update button only opens its dialog
    expect(html).toMatch(/aria-haspopup="dialog"[^>]*>.*?Update to version 2/);
    expect(calls.post).toEqual([]);
  });
});

describe('an update', () => {
  const imp = imports[0]!;
  it('is never taken without the confirmation its dialog makes for that look and version', async () => {
    await expect(templatesApi.update(imp, undefined)).rejects.toThrow(/confirmed in its dialog/);
    await expect(templatesApi.update(imp, null)).rejects.toThrow(/confirmed in its dialog/);
    await expect(templatesApi.update(imp, confirmUpdate(imports[1]!))).rejects.toThrow(/confirmed in its dialog/);
    await expect(templatesApi.update(imp, { ...confirmUpdate(imp), version: 1 })).rejects.toThrow(/confirmed in its dialog/);
    await expect(templatesApi.update(imp, { slug: 'clean', version: 2, confirmed: false as unknown as true })).rejects.toThrow(/confirmed in its dialog/);
    expect(calls.post).toEqual([]);
    await templatesApi.update(imp, confirmUpdate(imp));
    expect(calls.post).toEqual([{ url: '/api/packs/imports/clean/update', body: { confirm: true } }]);
  });

  it('is asked for by the library only from its dialog: the Update button opens the dialog and posts nothing', async () => {
    session.role = 'admin';
    const opened: Array<ImportedLook | null> = [], outcomes: unknown[] = [];
    const flow = updateFlow({ open: (i) => opened.push(i), done: (o) => outcomes.push(o) });
    // the library drawn with the handler PackLibrary gives it
    const html = text(renderToString(<MemoryRouter><LibraryView packs={packs} imports={imports} isAdmin onTry={noop} onImport={noop} onUpdate={flow.onUpdate} /></MemoryRouter>));
    expect(html).toMatch(/aria-haspopup="dialog"[^>]*>.*?Update to version 2/);
    flow.onUpdate(imp);
    expect(opened).toEqual([imp]);
    expect(calls.post).toEqual([]);
    flow.onCancel();
    expect(opened).toEqual([imp, null]);
    expect(calls.post).toEqual([]);
    // the dialog's confirm posts once, with its confirmation, then closes and reports what happened
    flow.onUpdate(imp);
    const result = await flow.onConfirm(imp);
    expect(calls.post).toEqual([{ url: '/api/packs/imports/clean/update', body: { confirm: true } }]);
    expect(opened.at(-1)).toBeNull();
    expect(outcomes.at(-1)).toEqual({ result, from: imp });
  });

  it('says "a new look beside it" for an edited look, and drafts for an unedited one', () => {
    const edited = updateMessage(imports[1]!);
    expect(edited.title).toBe('Update Harvest to version 3?');
    expect(edited.lines.join(' ')).toContain('a new look beside it');
    expect(edited.lines.join(' ')).toContain('Harvest stays exactly as it is');
    expect(edited.confirmLabel).toBe('Add the new look');
    const unedited = updateMessage(imp);
    expect(unedited.lines[0]).toContain('added to Clean as drafts');
    expect(unedited.lines[0]).not.toContain('a new look beside it');
    expect(unedited.confirmLabel).toBe('Update');
  });

  it('says what happens to a look in use only when the page cannot tell whether it is', () => {
    const imp = imports[0]!;
    expect(updateMessage(imp).lines.join(' ')).toContain('If Clean is in use and version 2 changes its colours or type');
    expect(updateMessage(imp, false).lines.join(' ')).not.toContain('in use');
    const used = updateMessage(imp, true).lines.join(' ');
    expect(used).toContain('Clean is in use, so if version 2 changes its colours or type, version 2 comes in as a new look beside it instead.');
    expect(used).not.toContain('If Clean is in use');
    // an edited look comes in beside it whatever is in use
    expect(updateMessage(imports[1]!, true)).toEqual(updateMessage(imports[1]!, false));
  });

  it('lists the designs an update in place left waiting to be published', () => {
    const after = { compositions: [{ id: 'a', kind: 'statement', name: 'Big words', hasDraft: true }, { id: 'b', kind: 'quote', name: 'Pull quote', hasDraft: false }] };
    expect(waitingDesigns(after as never)).toEqual([{ id: 'a', kind: 'statement', name: 'Big words' }]);
  });
});

describe('pictures', () => {
  it('turns a kind\'s answer into its pictures, and a replaced, failed or refused request into one that can be asked again', () => {
    const ok = { index: 0, ok: true, image: 'data:image/png;base64,AA' }, bad = { index: 1, ok: false, error: 'busy' };
    expect(kindPictures({ designs: [ok, bad] })).toEqual({ status: 'ready', pictures: [ok, bad] });
    // replaced by a newer request (another tab): not left drawing for good
    expect(kindPictures({ designs: [], superseded: true }).status).toBe('error');
    // every picture of the kind failed (a busy queue, a time-out)
    expect(kindPictures({ designs: [bad, { ...bad, index: 0 }] })).toMatchObject({ status: 'error' });
    expect(kindPictures(null, new ApiError(501, 'off'))).toEqual({ status: 'unavailable', pictures: [] });
    expect(kindPictures(null, new Error('network'))).toEqual({ status: 'error', pictures: [] });
  });

  it('says a kind\'s samples could not be drawn and offers to try again', () => {
    const html = text(renderToString(<MemoryRouter>
      <InUseView look={look} isAdmin={false} pictures={{ statement: { status: 'error', pictures: [] }, quote: { status: 'ready', pictures: [] } }} onRetry={noop} />
    </MemoryRouter>));
    expect(html).toContain('The samples could not be drawn');
    expect(html.match(/>Try again</g)).toHaveLength(1);
  });

  it('says once that the samples are drawn without a logo while the company has none, and not once both logos are uploaded', () => {
    const NO_LOGO = 'The brand has no logo yet, so the samples are drawn without one (Settings, Brand)';
    const ok = { index: 0, ok: true, image: 'data:image/png;base64,AA' };
    // every kind's answer carries the same line: the tab says it once, not once per kind
    const noLogo = { statement: kindPictures({ designs: [ok], notice: NO_LOGO }), quote: kindPictures({ designs: [ok], notice: NO_LOGO }) };
    expect(noLogo.statement.notice).toBe(NO_LOGO);
    expect(picturesNotice(noLogo)).toBe(NO_LOGO);
    const drawn = (pictures: Record<string, import('../web/src/pages/templates/InUse').KindPictures>, isAdmin = false) => text(renderToString(<MemoryRouter>
      <InUseView look={look} isAdmin={isAdmin} pictures={pictures} onRetry={noop} />
    </MemoryRouter>));
    expect(drawn(noLogo).split('The brand has no logo yet')).toHaveLength(2);
    // an owner or admin gets the way to the logos
    expect(drawn(noLogo, true)).toContain('href="/settings/brand/logos"');
    // both logos uploaded: the server's answers carry no notice, and the tab says nothing about a logo
    const withLogos = { statement: kindPictures({ designs: [ok] }), quote: kindPictures({ designs: [ok] }) };
    expect(picturesNotice(withLogos)).toBeNull();
    expect(drawn(withLogos)).not.toContain('no logo');
    expect(drawn(withLogos, true)).not.toContain('href="/settings/brand/logos"');
  });

  it('numbers a design\'s picture among the switched-on designs of its kind, and gives a switched-off design none', () => {
    const designs = [...look.compositions, { ...look.compositions[0]!, id: 'c4', position: 2, enabled: false }, { ...look.compositions[0]!, id: 'c5', position: 3 }];
    expect(designs.map((d) => pictureIndex(designs, d))).toEqual([0, 1, null, null, 2]);
  });
  it('shows a pack look\'s stored previews one per kind, in the kinds\' order', () => {
    const pack = { previews: [
      { lookId: 'x', kind: 'quote', index: 1, url: 'q1' }, { lookId: 'x', kind: 'quote', index: 0, url: 'q0' }, { lookId: 'x', kind: 'statement', index: 0, url: 's0' }, { lookId: 'y', kind: 'list', index: 0, url: 'l0' },
    ] };
    expect(lookPreviews(pack, 'x', ['statement', 'list', 'quote']).map((p) => p.url)).toEqual(['s0', 'q0']);
  });
});

describe('a company whose brand is not saved yet', () => {
  // The button's own tag, as drawn.
  const draftButton = (html: string) => /<button[^>]*>(?:(?!<\/button>).)*Draft again from the website<\/button>/s.exec(html)?.[0] ?? '';

  it('cannot draft again from the website: the button is off and says to save the brand first, with the way to the brand step', () => {
    const html = text(renderToString(<MemoryRouter>
      <InUseView look={look} isAdmin pictures={{}} onTweak={noop} onCopy={noop} onDraftAgain={noop} draftBlocked={BRAND_NOT_SAVED} onPublish={noop} onEditRule={noop} />
    </MemoryRouter>));
    expect(draftButton(html)).toMatch(/disabled=""/);
    expect(html).toContain('Your brand is not saved yet');
    expect(html).toContain('href="/setup/brand"');
    // a saved brand: the button is on
    expect(draftButton(inUse(true))).not.toMatch(/disabled=""/);
  });

  const colours = { primary: '#112233', accent: '#445566', dark: '#000000', light: '#FFFFFF' };
  const changed = { ...colours, primary: '#AA0000' };
  const brandColours = (saved: boolean) => text(renderToString(<MemoryRouter>
    <BrandColours brand={{ saved, settings: { colours } as never }} colours={changed} off={false} saving={false} onChange={noop} onSave={noop} onUndo={noop} />
  </MemoryRouter>));

  it('offers no colour save in the simple tweaks, so a first save never carries the example brand\'s name and words', () => {
    const html = brandColours(false);
    expect(html).not.toContain('Save colours');
    expect(html).not.toContain('type="color"');
    expect(html).toContain('Your brand is not saved yet');
    expect(html).toContain('href="/settings/brand"');
    // a saved brand: the changed colours can be saved
    expect(brandColours(true)).toContain('Save colours');
  });
});
