// The style layer in Settings: colour roles set one by one, the type roles' fonts and weights, the photo treatment and the logo's
// place, and the fonts they upload. The keys only the classic layouts drew are refused, never stored or written. Every value is checked by the form's schema and by the engine's validateBrand.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pipelineEngine } from './engine/pipeline.js';
import { brandStateFor, applyProposal, brandSettingsSchema, contrast, contrastChecks, currentSettings, engineStyle, explicitRoles, expandBrand, paletteChanges, resetBrandState, settingsFromBrand, splitPackBrand, type BrandSettings } from './services/brand-settings.js';
import { createTestApp, type TestApp } from './testing.js';

let t: TestApp;
let root: string;
beforeAll(async () => {
  t = await createTestApp();
  root = (await pipelineEngine()).root;
});
afterAll(() => { resetBrandState(); return t.close(); });
beforeEach(async () => { await t.reset(); resetBrandState(); });

const engine = await import('@qerr/engine/design/brand' as string) as { validateBrand(b: unknown): string[] };
const DEMO = (f: string) => fs.readFileSync(path.join(root, 'brands', 'demo', f));
const INTER = () => fs.readFileSync(path.join(root, 'packages', 'engine', 'design', 'fonts', 'inter-v20-latin.woff2'));
const activeBrand = () => JSON.parse(fs.readFileSync(path.join(root, brandStateFor(t.scope).dir, 'brand.json'), 'utf8'));
const BEFORE = {
  name: 'Globex Garden', website: 'globex.example', tagline: 'Grow with us.', descriptor: '', timezone: 'Europe/London', language: 'British English', money: null,
  colours: { primary: '#2E7D32', accent: '#F9A825', dark: '#1B2A1E', light: '#F3F7F2' }, headlineWeight: 500,
  spellings: [], voice: '', visualDirection: '',
  logo: { wordmarkFrom: 0, markGap: 0 },
};
const S = (extra: Record<string, unknown> = {}): BrandSettings => brandSettingsSchema.parse({ ...BEFORE, ...extra });
const STYLE = {
  type: { display: { font: 'body', weight: 700 }, body: { weight: null }, label: { font: 'body', weight: 600 } },
  photo: { treatment: 'duotone', strength: 0.5, colour: 'primary', shadows: 'dark', highlights: 'warm' }, logo: 'bottom-right',
};
// The classic post types (brand.json `series`, gone with the classic templates; not the brand's named series).
const CLASSIC_SERIES = [{ key: 'tips', name: 'Tips', ground: 'gold-pale', accent: 'colour' }, { key: 'dark', name: 'Dark', ground: 'ink', accent: 'muted' }];
// What the classic layouts alone drew, and the code design direction a brand once picked.
const CLASSIC = {
  type: { display: { font: 'body', case: 'upper', tracking: 0.02, weight: 700 }, body: { case: 'as-typed', tracking: null, weight: null }, label: { font: 'body', case: 'as-typed', tracking: 0, weight: 600 }, scale: 1.1, accent: 'none' },
  surface: 'outline', decoration: { kind: 'grid', on: 'all', alpha: 0.1, fit: 'cover', opacity: 1 },
  photo: { treatment: 'duotone', strength: 0.5, colour: 'primary', shadows: 'dark', highlights: 'warm' }, logo: 'bottom-right', footer: 'pill', direction: 'swiss',
};
const STYLE_WRITTEN = { type: { display: {}, body: {}, label: {} }, photo: { treatment: 'none', strength: 0.5, colour: 'primary', shadows: 'dark', highlights: 'light' }, logo: 'auto' };

async function admin() { return t.api(await t.signIn(await t.createUser('admin'))); }
function upload(api: ReturnType<TestApp['api']>, url: string, name: string, body: Buffer, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(body)], name));
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return api.post(url, form);
}

describe('the style settings', () => {
  it('fill in to the look before the style layer, so settings saved before it (with the older ground names) keep working', async () => {
    const s = S();
    expect(s.roles).toEqual({ grounds: {}, text: {}, accents: {}, surfaces: {} });
    // the myth and fact slabs of the classic poster pages are no colour role: a request that sets one is refused
    expect(brandSettingsSchema.safeParse({ ...BEFORE, roles: { slabs: { myth: '#16161E' } } }).success).toBe(false);
    expect(s.style).toEqual({ type: { display: { font: 'body', weight: null }, body: { weight: null }, label: { font: 'mono', weight: null } }, photo: { treatment: 'none', strength: 0.5, colour: 'primary', shadows: 'dark', highlights: 'light' }, logo: 'auto' });
    const b = expandBrand(s);
    expect(engine.validateBrand(b)).toEqual([]);
    expect(b.style).toEqual(STYLE_WRITTEN);
    // a row saved before: stored as it was, read with the defaults
    await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: BEFORE } });
    const read = currentSettings(await t.prisma.brandProfile.findUniqueOrThrow({ where: { companyId: t.company.id } }));
    expect(read.name).toBe('Globex Garden');
    expect('surface' in read.style).toBe(false);
    const api = await admin();
    expect((await api.put('/api/settings/brand', BEFORE)).status).toBe(200);
    expect(activeBrand()).not.toHaveProperty('series');
  });

  it('check every field against its list or range and refuse anything else', async () => {
    expect(engine.validateBrand(expandBrand(S({ style: STYLE })))).toEqual([]);
    const bad: Array<Record<string, unknown>> = [
      { style: { photo: { treatment: 'sepia' } } }, { style: { photo: { colour: '#FF0000' } } }, { style: { photo: { shadows: 'var(--x)' } } }, { style: { photo: { strength: 3 } } },
      { style: { logo: 'centre' } }, { style: { css: 'x' } }, { style: { type: { display: { font: 'Comic Sans' } } } }, { style: { type: { label: { font: 'serif' } } } },
      { style: { type: { body: { weight: 950 } } } }, { style: { type: { display: { size: 3 } } } }, { style: { type: { label: { colour: 'red' } } } },
      { roles: { grounds: { light: 'white' } } }, { roles: { grounds: { white: '#FFFFFF' } } }, { roles: { text: { ink: 'red;}</style>' } } }, { roles: { accents: { neon: '#00FF00' } } }, { roles: { css: {} } },
    ];
    for (const extra of bad) expect(brandSettingsSchema.safeParse({ ...BEFORE, ...extra }).success, JSON.stringify(extra)).toBe(false);
    const api = await admin();
    expect((await api.put('/api/settings/brand', { ...BEFORE, style: { logo: 'centre' } })).status).toBe(400);
    expect((await api.post('/api/settings/brand/preview', { ...BEFORE, roles: { text: { ink: 'url(x)' } } })).status).toBe(400);
    expect(await t.prisma.brandProfile.count()).toBe(0);
  });

  it('refuse the classic post types (series) in a request, and never read a row saved with them', async () => {
    expect(brandSettingsSchema.safeParse({ ...BEFORE, series: CLASSIC_SERIES }).success).toBe(false);
    expect(expandBrand(S())).not.toHaveProperty('series');
    const api = await admin();
    expect((await api.put('/api/settings/brand', { ...BEFORE, series: CLASSIC_SERIES })).status).toBe(400);
    expect(await t.prisma.brandProfile.count()).toBe(0);
    // a row that still carries them is not the settings in force: the configured pack is
    await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: { ...BEFORE, series: CLASSIC_SERIES } } });
    expect(currentSettings(await t.prisma.brandProfile.findUniqueOrThrow({ where: { companyId: t.company.id } })).name).not.toBe('Globex Garden');
    // the engine refuses a brand file that still names them
    expect(engine.validateBrand({ ...expandBrand(S()), series: { posts: { name: 'Posts', ground: 'light', accent: 'muted' } } }).join('; ')).toMatch(/"series" is no longer read/);
  });

  it('refuse the keys only the classic layouts drew, from a request or a row saved before, and never store or write them', async () => {
    expect(brandSettingsSchema.safeParse({ ...BEFORE, style: CLASSIC }).success).toBe(false);
    const one: Array<Record<string, unknown>> = [
      { surface: 'outline' }, { decoration: { kind: 'grid', on: 'all' } }, { footer: 'pill' }, { direction: 'swiss' },
      { type: { scale: 1.1 } }, { type: { accent: 'none' } }, { type: { display: { case: 'upper' } } }, { type: { label: { tracking: 0 } } },
    ];
    for (const extra of one) expect(brandSettingsSchema.safeParse({ ...BEFORE, style: { ...STYLE, ...extra, type: { ...STYLE.type, ...(extra.type as object) } } }).success, JSON.stringify(extra)).toBe(false);
    const api = await admin();
    expect((await api.put('/api/settings/brand', { ...BEFORE, style: CLASSIC })).status).toBe(400);
    expect((await api.post('/api/settings/brand/preview', { ...BEFORE, style: { ...STYLE, surface: 'outline' } })).status).toBe(400);
    expect(await t.prisma.brandProfile.count()).toBe(0);
    await t.db.brandProfile.create({ data: { companyId: t.company.id, settings: { ...BEFORE, style: CLASSIC } } });
    expect(currentSettings(await t.prisma.brandProfile.findUniqueOrThrow({ where: { companyId: t.company.id } })).name).not.toBe('Globex Garden');
    // the settings a look reads are written as given, and nothing else
    expect((await api.put('/api/settings/brand', { ...BEFORE, style: STYLE })).status).toBe(200);
    const written = activeBrand().style;
    for (const k of ['surface', 'decoration', 'footer']) expect(written, k).not.toHaveProperty(k);
    expect(written.type.display).toEqual({ weight: 700 });
    expect(engine.validateBrand(activeBrand())).toEqual([]);
  });

  it('write the style block a look reads: the type roles\' weights, the photo treatment and the logo', () => {
    const b = expandBrand(S({ style: STYLE }));
    expect(b.style).toEqual({
      type: { display: { weight: 700 }, body: {}, label: { weight: 600 } },
      photo: { treatment: 'duotone', strength: 0.5, colour: 'primary', shadows: 'dark', highlights: 'warm' }, logo: 'bottom-right',
    });
    // an imported pack's style comes back into the form, not into the Advanced fragment
    const pack = JSON.parse(DEMO('brand.json').toString('utf8'));
    pack.style = { surface: 'flat', decoration: { kind: 'lines', on: 'all' }, type: { label: { case: 'as-typed', weight: 600 } }, photo: { treatment: 'tint' }, logo: 'top-right' };
    const split = splitPackBrand(pack);
    expect(split.advanced.style).toBeUndefined();
    expect(split.settings.style).toMatchObject({ type: { label: { font: 'mono', weight: 600 } }, photo: { treatment: 'tint' }, logo: 'top-right' });
    expect('surface' in settingsFromBrand(pack).style).toBe(false);
  });
});

describe('the code design direction (gone with the classic templates)', () => {
  it('is never a setting: a request that names one is refused, a pack\'s style.direction names its look, and the style block never carries it', async () => {
    expect(brandSettingsSchema.safeParse({ ...BEFORE, style: { direction: 'swiss' } }).success).toBe(false);
    expect(JSON.stringify(engineStyle(S().style))).toBe(JSON.stringify(STYLE_WRITTEN));
    expect(JSON.stringify(expandBrand(S()).style)).toBe(JSON.stringify(STYLE_WRITTEN));
    // a pack's style.direction names the look it draws with (Settings, Looks), so it is not a form setting
    const pack = JSON.parse(DEMO('brand.json').toString('utf8'));
    pack.style = { ...pack.style, direction: 'clean' };
    expect(splitPackBrand(pack).settings.style).not.toHaveProperty('direction');
    expect(splitPackBrand(pack).advanced.style).toBeUndefined();
    const proposal = { colours: {}, display: {}, label: {}, photo: { treatment: 'none' } };
    expect(applyProposal(S(), proposal as never).style).not.toHaveProperty('direction');
    const api = await admin();
    expect((await api.put('/api/settings/brand', { ...BEFORE, style: { direction: 'swiss' } })).status).toBe(400);
    // a newly saved brand starts on the Clean look
    const put = await api.put('/api/settings/brand', S());
    expect(put.status).toBe(200);
    expect(put.body.settings.style).not.toHaveProperty('direction');
    expect(activeBrand().style.direction).toBe('clean');
    expect(engine.validateBrand(activeBrand())).toEqual([]);
  });
});

describe('colour roles', () => {
  it('start from the four colours: with no role set the brand is exactly what the four colours make', () => {
    const b = expandBrand(S());
    expect(b.grounds).toMatchObject({ light: '#FFFFFF', soft: '#F3F7F2', dark: (b.text as Record<string, string>).ink });
    expect(contrastChecks(b).filter((c) => !c.ok)).toEqual([]);
    expect(contrastChecks(b).some((c) => c.set)).toBe(false);
  });

  it('use a role that is set exactly as it is, never fitted, and mark the pairs it fails in', () => {
    // a saturated full-bleed ground and a colour people chose for the headline that does not read on it
    const s = S({ roles: { grounds: { cool: '#FF8A50' }, text: { ink: '#7A7A7A' }, accents: { primary: '#FFD400' } } });
    const b = expandBrand(s);
    expect((b.grounds as Record<string, string>).cool).toBe('#FF8A50');
    expect((b.text as Record<string, string>).ink).toBe('#7A7A7A');
    expect((b.accents as Record<string, string>).primary).toBe('#FFD400');
    expect(engine.validateBrand(b)).toEqual([]);
    expect(explicitRoles(s)).toEqual(['grounds.cool', 'text.ink', 'accents.primary']);
    const failing = contrastChecks(b, explicitRoles(s)).filter((c) => !c.ok);
    expect(failing.length).toBeGreaterThan(0);
    expect(failing.filter((c) => !c.set).map((c) => c.label)).toEqual([]);
    expect(failing.map((c) => c.label)).toContain('Headline on the cool ground');
    // nothing set is listed as moved, even though it does not read
    expect(paletteChanges(s, b)).toEqual([]);
    // the derived text colours are fitted to the grounds as set: the body text still reads on the orange ground
    expect(contrast((b.text as Record<string, string>).body!, '#FF8A50')).toBeGreaterThanOrEqual(7);
  });

  it('let every ground be dark: the inverse, sub line and accent colours are fitted to the dark grounds people set', () => {
    const s = S({ roles: { grounds: { light: '#0B0B0F', soft: '#111117', cool: '#16161E', warm: '#1B1B24', dark: '#000000', deep: '#0D0D13' }, text: { inverse: '#F5F5F5' } } });
    const b = expandBrand(s);
    expect(engine.validateBrand(b)).toEqual([]);
    const checks = contrastChecks(b);
    expect(checks.find((c) => c.label === 'Headline on the light ground')).toMatchObject({ ok: true });
    expect(checks.find((c) => c.label === 'Accent words on the soft ground')).toMatchObject({ ok: true });
    expect(checks.find((c) => c.label === 'Sub line on the warm ground')).toMatchObject({ ok: true });
  });

  it('come back from the preview with every role, which ones are set, and which pairs fail', async () => {
    const api = await admin();
    const res = await api.post('/api/settings/brand/preview', { ...BEFORE, roles: { text: { ink: '#BBBBBB' } } });
    expect(res.status).toBe(200);
    expect(res.body.explicit).toEqual(['text.ink']);
    expect(res.body.palette.text.ink).toBe('#BBBBBB');
    expect(res.body.palette.surfaces).toMatchObject({ panel: '#F3F7F2', card: '#FFFFFF' });
    expect(res.body.checks.filter((c: { ok: boolean; set?: boolean }) => !c.ok && c.set).length).toBeGreaterThan(0);
  });
});

describe('the files of the style layer', () => {
  it('take a display and a label font of their own (woff2, a name of their own) and write them into the pack', async () => {
    const api = await admin();
    await api.put('/api/settings/brand', S({ style: { ...STYLE, type: { ...STYLE.type, display: { ...STYLE.type.display, font: 'own' }, label: { ...STYLE.type.label, font: 'own' } } } }));
    expect((await upload(api, '/api/settings/brand/font?role=heading', 'f.woff2', INTER(), { family: 'Brand Display' })).status).toBe(400);
    expect((await upload(api, '/api/settings/brand/font?role=display', 'f.woff2', Buffer.from('<svg/>'), { family: 'Brand Display' })).status).toBe(415);
    expect((await upload(api, '/api/settings/brand/font?role=display', 'f.woff2', INTER(), { family: 'Inter' })).status).toBe(400);
    expect((await upload(api, '/api/settings/brand/font?role=display', 'f.woff2', INTER(), { family: "x';}</style>" })).status).toBe(400);
    const d = await upload(api, '/api/settings/brand/font?role=display', 'f.woff2', INTER(), { family: 'Brand Display' });
    expect(d.status).toBe(200);
    expect(d.body.fonts).toEqual({ body: null, display: 'Brand Display', label: null });
    expect((await upload(api, '/api/settings/brand/font?role=label', 'f.woff2', INTER(), { family: 'brand display' })).status).toBe(400);
    const l = await upload(api, '/api/settings/brand/font?role=label', 'f.woff2', INTER(), { family: 'Brand Label' });
    expect(l.body.fonts).toEqual({ body: null, display: 'Brand Display', label: 'Brand Label' });
    const written = activeBrand();
    expect(written.font.display).toBe('Brand Display');
    expect(written.font.label).toBe('Brand Label');
    const files = written.font.files.filter((f: { role: string }) => f.role === 'display' || f.role === 'label');
    expect(files.map((f: { file: string }) => f.file)).toEqual([`${brandStateFor(t.scope).dir}/fonts/label.woff2`, `${brandStateFor(t.scope).dir}/fonts/display.woff2`]);
    expect(fs.readFileSync(path.join(root, brandStateFor(t.scope).dir, 'fonts', 'display.woff2')).equals(INTER())).toBe(true);
    // removing the display font: headlines go back to the body font
    const off = await api.delete('/api/settings/brand/font?role=display');
    expect(off.body.fonts.display).toBeNull();
    expect(activeBrand().font.display).toBeUndefined();
    const editor = t.api(await t.signIn(await t.createUser('editor')));
    expect((await upload(editor, '/api/settings/brand/font?role=label', 'f.woff2', INTER(), { family: 'X' })).status).toBe(403);
  });
});
