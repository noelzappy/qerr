// The guided first setup's rules, kept apart from the screens so they can be tested: the steps and their order, where a person
// lands and where they pick up again, what the first save of the brand keeps from the example brand, the typing kept across a
// reload, and how an AI suggestion fills the form without overwriting what a person typed.
import type { BrandSettings } from '../settings/brand-types';
import { COUNTRY_CODES, countryForZone } from '../../lib/countries';
import { isCompanyAdmin } from '../../lib/company';
import type { CompanyRole } from '../../api';

export const STEPS = [
  { key: 'ai', title: 'AI', skippable: true },
  { key: 'brand', title: 'Your brand', skippable: false },
  { key: 'templates', title: 'Templates', skippable: false },
  { key: 'channels', title: 'Channels', skippable: true },
  { key: 'occasions', title: 'Occasions', skippable: true },
  { key: 'library', title: 'Facts and pictures', skippable: true },
  { key: 'batch', title: 'First batch', skippable: false },
] as const;
export type StepKey = (typeof STEPS)[number]['key'];

export const isStep = (v: string | undefined): v is StepKey => STEPS.some((s) => s.key === v);
export const stepPath = (k: StepKey) => `/setup/${k}`;
export const stepIndex = (k: StepKey) => STEPS.findIndex((s) => s.key === k);
export const stepOf = (k: StepKey) => STEPS[stepIndex(k)]!;
export const nextStep = (k: StepKey): StepKey | null => STEPS[stepIndex(k) + 1]?.key ?? null;
export const prevStep = (k: StepKey): StepKey | null => (stepIndex(k) > 0 ? STEPS[stepIndex(k) - 1]!.key : null);

// GET /api/setup (apps/web/src/server/routes/setup.ts, services/setup-status.ts).
export interface SetupProgress { done: StepKey[]; skipped: StepKey[]; left: boolean; finished: boolean }
export interface SetupStatus {
  brandSaved: boolean;
  steps: {
    ai: { done: boolean; missing: 'provider' | 'budget' | null; providers: number };
    brand: { done: boolean; logo: boolean };
    templates: { done: boolean; activeRef: string | null; ownActive: boolean };
    channels: { done: boolean; accounts: number; routes: number };
    occasions: { done: boolean; entries: number };
    library: { done: boolean; facts: number; pictures: number };
    batch: { done: boolean };
  };
  progress: SetupProgress;
}

export const isComplete = (s: SetupStatus, k: StepKey): boolean => s.steps[k].done;

// Steps that save something of the brand's need the brand saved first; the AI key does not (it comes first so the brand step can read
// the website with it).
export const needsBrand = (k: StepKey): boolean => stepIndex(k) > stepIndex('brand');

// Where a person picks up: the first step that is neither done nor put off for later (a new company lands on the AI key). Nothing after
// the brand can be saved without it, so an unsaved brand comes before any of those. With every step settled, the last one (the first
// batch) is where the setup ends.
export function resumeStep(s: SetupStatus): StepKey {
  const open = STEPS.find((x) => !isComplete(s, x.key) && !s.progress.skipped.includes(x.key))?.key ?? 'batch';
  return !s.brandSaved && needsBrand(open) ? 'brand' : open;
}

// After signing in, an admin whose brand was never saved lands on the setup, unless they left it for later or finished it.
// Editors never do: they cannot change settings.
export function shouldLandOnSetup(role: CompanyRole | null | undefined, s: SetupStatus | null): boolean {
  if (!isCompanyAdmin(role) || !s) return false;
  return !s.brandSaved && !s.progress.left && !s.progress.finished;
}

// The lines of Home's checklist (apps/web/src/server/routes/overview.ts) that the setup covers open the matching step; the logo is part
// of the brand step. The others (the team) keep their own page.
const HOME_TO_SETUP: Record<string, StepKey> = {
  ai: 'ai', brand: 'brand', logo: 'brand', templates: 'templates', channels: 'channels', occasions: 'occasions', library: 'library', batch: 'batch',
};
export const setupLinkForHomeStep = (key: string, fallback: string): string => (Object.hasOwn(HOME_TO_SETUP, key) ? stepPath(HOME_TO_SETUP[key]!) : fallback);

// The progress line's state of each step, for the indicator.
export type StepState = 'done' | 'current' | 'skipped' | 'todo';
export function stepStates(s: SetupStatus | null, current: StepKey): Record<StepKey, StepState> {
  const out = {} as Record<StepKey, StepState>;
  for (const x of STEPS) {
    out[x.key] = x.key === current ? 'current'
      : s && isComplete(s, x.key) ? 'done'
      : s && s.progress.skipped.includes(x.key) ? 'skipped' : 'todo';
  }
  return out;
}

// ---- the brand ------------------------------------------------------------------------------------------------

// What a person types on the first step. `suggested` names the fields the AI filled (and nobody has typed in since), so a later
// suggestion may replace them and the page can mark them; `colours` are the website's colours, offered beside the logo's.
export interface BrandDraft {
  name: string; website: string; tagline: string; descriptor: string; voice: string; timezone: string; language: string;
  // ISO 3166-1 alpha-2, or empty; filled in from the time zone until the person picks one
  country: string;
  suggested: Array<'tagline' | 'descriptor' | 'voice'>;
  colours: string[];
}
export const DRAFT_TEXT = ['name', 'website', 'tagline', 'descriptor', 'voice', 'timezone', 'language'] as const;

export function emptyDraft(timezone: string, language: string): BrandDraft {
  return { name: '', website: '', tagline: '', descriptor: '', voice: '', timezone, language, country: countryForZone(timezone) ?? '', suggested: [], colours: [] };
}

// The draft a saved brand gives: the words it has, for editing them again.
export function draftFromSettings(s: BrandSettings): BrandDraft {
  return { name: s.name, website: s.website, tagline: s.tagline, descriptor: s.descriptor, voice: s.voice, timezone: s.timezone, language: s.language, country: s.country ?? countryForZone(s.timezone) ?? '', suggested: [], colours: [] };
}

// The country is still the one filled in from the time zone (the page marks it so).
export const countryFromZone = (d: BrandDraft): boolean => !!d.country && d.country === countryForZone(d.timezone);
// A new time zone: the country follows it while it is still the one filled in (or empty); a country the person chose stays.
export const withZone = (d: BrandDraft, timezone: string): BrandDraft => ({ ...d, timezone, country: !d.country || countryFromZone(d) ? countryForZone(timezone) ?? d.country : d.country });

// A person typed in a field: it is theirs from now on, so no suggestion replaces it.
export function typeInDraft(d: BrandDraft, field: (typeof DRAFT_TEXT)[number], value: string): BrandDraft {
  return { ...d, [field]: value, suggested: d.suggested.filter((f) => f !== field) };
}

// Typing survives a reload (sessionStorage: this tab only, gone when it closes). Nothing secret is ever in it.
export const DRAFT_KEY = 'qerr.setup.brand';
type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const HEX = /^#[0-9a-f]{6}$/i;
export function saveDraft(store: KV | null, d: BrandDraft): void {
  try { store?.setItem(DRAFT_KEY, JSON.stringify(d)); } catch { /* storage full or blocked: the form still works */ }
}
export function loadDraft(store: KV | null): BrandDraft | null {
  let raw: unknown;
  try { raw = JSON.parse(store?.getItem(DRAFT_KEY) ?? 'null'); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const text = (k: string, max: number) => (typeof o[k] === 'string' ? (o[k] as string).slice(0, max) : '');
  return {
    name: text('name', 80), website: text('website', 120), tagline: text('tagline', 160), descriptor: text('descriptor', 200), voice: text('voice', 4000),
    timezone: text('timezone', 60), language: text('language', 60), country: COUNTRY_CODES.includes(text('country', 2)) ? text('country', 2) : countryForZone(text('timezone', 60)) ?? '',
    suggested: Array.isArray(o.suggested) ? o.suggested.filter((f): f is BrandDraft['suggested'][number] => f === 'tagline' || f === 'descriptor' || f === 'voice') : [],
    colours: Array.isArray(o.colours) ? o.colours.filter((c): c is string => typeof c === 'string' && HEX.test(c)).slice(0, 8) : [],
  };
}
export function clearDraft(store: KV | null): void {
  try { store?.removeItem(DRAFT_KEY); } catch { /* nothing to clear */ }
}

// The website's colours, kept after the brand is saved so the logo and colours part of the step can offer them beside the logo's own.
export const SITE_COLOURS_KEY = 'qerr.setup.siteColours';
export function saveSiteColours(store: KV | null, colours: string[]): void {
  try { if (colours.length) store?.setItem(SITE_COLOURS_KEY, JSON.stringify(colours)); } catch { /* optional */ }
}
export function loadSiteColours(store: KV | null): string[] {
  try {
    const v = JSON.parse(store?.getItem(SITE_COLOURS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string' && HEX.test(c)).slice(0, 8) : [];
  } catch { return []; }
}
// The tab's sessionStorage, or null where the browser refuses it.
export function sessionStore(): KV | null {
  try { return typeof window !== 'undefined' ? window.sessionStorage : null; } catch { return null; }
}
// The setup's own corner of a store: one person's typing for one company. Every key is suffixed with both ids, so a draft typed
// for one company never fills another company's form (or another person's, in a shared tab). Null with no company chosen.
export function scopedStore(store: KV | null, owner: { id: string; active: { id: string } | null } | null): KV | null {
  if (!store || !owner?.active) return null;
  const k = (key: string) => `${key}.${owner.id}.${owner.active!.id}`;
  return { getItem: (key) => store.getItem(k(key)), setItem: (key, value) => store.setItem(k(key), value), removeItem: (key) => store.removeItem(k(key)) };
}

// The website as posts print it: no scheme, no "www." kept as typed, no trailing slash.
export const cleanWebsite = (v: string) => v.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');

// POST /api/suggest/brand-from-site answers { descriptor?, tagline?, voice?, colours? }. Read defensively: only strings, cut to
// what the brand form accepts, and colours as #RRGGBB whether they come as a list or as named roles.
export interface BrandSuggestion { tagline?: string; descriptor?: string; voice?: string; colours: string[] }
export function readSuggestion(raw: unknown): BrandSuggestion {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const text = (k: string, max: number) => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim().slice(0, max) : undefined);
  const c = o.colours;
  const list = Array.isArray(c) ? c : c && typeof c === 'object' ? Object.values(c as object) : [];
  const colours = [...new Set(list.filter((x): x is string => typeof x === 'string' && HEX.test(x.trim())).map((x) => x.trim().toUpperCase()))].slice(0, 8);
  return { tagline: text('tagline', 160), descriptor: text('descriptor', 200), voice: text('voice', 4000), colours };
}

// A suggestion fills a field only when it is empty or still holds an earlier suggestion; what a person typed stays.
export function applySuggestion(d: BrandDraft, s: BrandSuggestion): { draft: BrandDraft; filled: Array<BrandDraft['suggested'][number]> } {
  const next = { ...d, suggested: [...d.suggested] };
  const filled: Array<BrandDraft['suggested'][number]> = [];
  for (const k of ['tagline', 'descriptor', 'voice'] as const) {
    const v = s[k];
    if (!v) continue;
    if (d[k].trim() && !d.suggested.includes(k)) continue;
    next[k] = v;
    if (!next.suggested.includes(k)) next.suggested.push(k);
    filled.push(k);
  }
  if (s.colours.length) next.colours = s.colours;
  return { draft: next, filled };
}

// The first save of the brand: until then the form holds the example brand. Its words (tagline, description, voice, spellings,
// currency, colour roles set one by one) belong to that example and are not carried over; its colours,
// type and shapes are a neutral start that the logo and look steps change. A brand that was saved before keeps everything except
// the fields this step edits.
export function brandSettingsFor(base: BrandSettings, d: BrandDraft, firstSave: boolean): BrandSettings {
  const words = { name: d.name.trim(), website: cleanWebsite(d.website), tagline: d.tagline.trim(), descriptor: d.descriptor.trim(), voice: d.voice.trim(), timezone: d.timezone, language: d.language, country: d.country || null };
  if (!firstSave) return { ...base, ...words };
  return {
    ...base, ...words,
    money: null,
    spellings: [],
    roles: { grounds: {}, text: {}, accents: {}, surfaces: {} },
    visualDirection: '',
  };
}

// What the browser says about where and in which language the person works; both stay editable.
export function detectZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}
export const LANGUAGES = ['British English', 'American English', 'Australian English', 'Canadian English', 'French', 'German', 'Spanish', 'Portuguese', 'Dutch', 'Italian'];
export function languageFor(tag: string | undefined): string {
  const t = (tag ?? '').toLowerCase();
  const region = t.split('-')[1] ?? '';
  if (t.startsWith('en')) return region === 'us' ? 'American English' : region === 'au' ? 'Australian English' : region === 'ca' ? 'Canadian English' : 'British English';
  const byLang: Record<string, string> = { fr: 'French', de: 'German', es: 'Spanish', pt: 'Portuguese', nl: 'Dutch', it: 'Italian' };
  return byLang[t.split('-')[0] ?? ''] ?? 'British English';
}

// How the brand step reads the website: with the AI ready, a suggestion of the words (and two colours); without a key, only the colours
// the page names (POST /api/suggest/site-colours, no AI call).
export type WebsiteHelp = 'suggest' | 'colours';
export const websiteHelp = (s: SetupStatus): WebsiteHelp => (s.steps.ai.done ? 'suggest' : 'colours');

// POST /api/suggest/site-colours answers { colours: ['#RRGGBB', ...] }. Read defensively: only #RRGGBB, upper case, each once, at most 8.
export function readSiteColours(raw: unknown): string[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { colours?: unknown }).colours) ? (raw as { colours: unknown[] }).colours : [];
  return [...new Set(list.filter((x): x is string => typeof x === 'string' && HEX.test(x.trim())).map((x) => x.trim().toUpperCase()))].slice(0, 8);
}

// ---- the templates ---------------------------------------------------------------------------------------------------

// How the templates step starts: with the AI ready, a set drafted from the website; without a key, a look picked by hand.
export type TemplatesStart = 'draft' | 'pick';
export const templatesStart = (s: SetupStatus): TemplatesStart => (s.steps.ai.done ? 'draft' : 'pick');

// GET /api/templates/draft/:activityId (apps/web/src/server/services/template-draft.ts).
export interface TemplateKindReport { kind: string; index: number; source: 'ai' | 'original'; reasons: string[]; tries: number }
export interface TemplateDraftResult {
  look: { slug: string; name: string };
  picked: { from: string; name: string };
  why: string;
  kinds: TemplateKindReport[];
  aiCompositions: number;
  notPassed: Array<{ kind: string; name: string; reasons: string[] }>;
}
export interface TemplateDraftRun {
  activityId: string; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: { step?: string; done?: number; total?: number } | null; error: string | null; result?: TemplateDraftResult;
}

// A draft that stopped: the sentence that says so, and the drafter's stop reasons (the job joins them with "; " after "nothing was
// saved."), so the page can list them.
export function draftFailure(error: string | null): { message: string; reasons: string[] } {
  const text = (error ?? '').trim();
  if (!text) return { message: 'The draft stopped without saying why. Try again, or pick a look by hand.', reasons: [] };
  const cut = text.indexOf('nothing was saved.');
  if (cut < 0) return { message: text, reasons: [] };
  const message = text.slice(0, cut + 'nothing was saved.'.length);
  const reasons = text.slice(cut + 'nothing was saved.'.length).split(/;\s+/).map((r) => r.trim()).filter(Boolean);
  return { message, reasons };
}

// The report of a drafted set, per kind of post: whether the AI's design was kept or the look's own one, and why.
export function kindRows(r: TemplateDraftResult): Array<{ kind: string; ai: boolean; reasons: string[] }> {
  // "after the repair, <same reason>" says only that the repair did not help: shown once
  const reasonsOf = (list: string[]) => [...new Set(list.map((x) => x.replace(/^after the repair, /, '')))];
  return r.kinds.filter((k) => k.index === 0).map((k) => ({ kind: k.kind, ai: k.source === 'ai', reasons: reasonsOf(k.reasons) }));
}

// The drafting run of this tab, so a reload shows it again (this person and company only; see scopedStore).
export const TEMPLATE_DRAFT_KEY = 'qerr.setup.templateDraft';
export function saveDraftRun(store: KV | null, activityId: string | null): void {
  try { if (activityId) store?.setItem(TEMPLATE_DRAFT_KEY, activityId); else store?.removeItem(TEMPLATE_DRAFT_KEY); } catch { /* optional */ }
}
export function loadDraftRun(store: KV | null): string | null {
  try { const v = store?.getItem(TEMPLATE_DRAFT_KEY) ?? null; return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null; } catch { return null; }
}

// "Pick another look": the looks Qerr ships, then the looks of every listed pack except the starter pack (a copy of the shipped looks,
// which would offer each twice). GET /api/settings/looks and GET /api/packs.
export interface PackSummary { slug: string; name: string; starter: boolean; version: number; looks: Array<{ id: string; name: string; description: string }> }
export type LookChoice =
  | { key: string; source: 'shipped'; ref: string; name: string; description: string }
  | { key: string; source: 'pack'; pack: { slug: string; name: string; version: number }; lookId: string; name: string; description: string };
export function lookChoices(shipped: Array<{ ref: string; name: string; description: string }>, packs: PackSummary[]): LookChoice[] {
  return [
    ...shipped.map((l) => ({ key: l.ref, source: 'shipped' as const, ref: l.ref, name: l.name, description: l.description })),
    ...packs.filter((p) => !p.starter && p.slug !== 'qerr-starter').flatMap((p) => p.looks.map((l) => ({
      key: `pack:${p.slug}@${p.version}:${l.id}`, source: 'pack' as const, pack: { slug: p.slug, name: p.name, version: p.version }, lookId: l.id, name: l.name, description: l.description,
    }))),
  ];
}
// What picking a look by hand does (F26): it becomes a look of the company's own, whatever its source. A shipped look is copied (the
// duplicate route, under the shipped look's own name) and a pack's look is imported; either is then shown like a drafted look, with Tweak,
// and is used only through "Use it" (publish, which runs the checks, then make it active). A look already copied on this screen is
// shown again rather than copied twice (`taken`, keyed by the choice).
export interface OwnLookRef { slug: string; name: string }
export interface LookTaker {
  duplicate: (ref: string, name: string) => Promise<OwnLookRef>;
  importPack: (slug: string, version: number, lookId: string) => Promise<OwnLookRef>;
}
export async function takeLook(choice: LookChoice, io: LookTaker, taken?: Map<string, OwnLookRef>): Promise<OwnLookRef> {
  const known = taken?.get(choice.key);
  if (known) return known;
  const look = choice.source === 'shipped'
    ? await io.duplicate(choice.ref, choice.name)
    : await io.importPack(choice.pack.slug, choice.pack.version, choice.lookId);
  const out = { slug: look.slug, name: look.name };
  taken?.set(choice.key, out);
  return out;
}

// The choice shown as chosen at first: the look in use when it is offered, else Clean, else the first one.
export function initialChoice(activeRef: string | null, choices: LookChoice[]): string | null {
  if (activeRef && choices.some((c) => c.key === activeRef)) return activeRef;
  return choices.find((c) => c.key === 'shipped:clean')?.key ?? choices[0]?.key ?? null;
}

// ---- the occasions ---------------------------------------------------------------------------------------------------

// The window the step suggests occasions in: today and the year after it.
export function occasionWindow(today: Date): { from: string; to: string } {
  const from = today.toISOString().slice(0, 10);
  const end = new Date(today.getTime());
  end.setUTCDate(end.getUTCDate() + 364);
  return { from, to: end.toISOString().slice(0, 10) };
}

// ---- the AI -------------------------------------------------------------------------------------------------------

// The choices behind "Model": the model id and its prices (US dollars per million tokens) follow the choice, so nobody types
// them. Exact values stay editable under Fine-tune. One table for the setup and Settings, AI (lib/ai-presets.ts).
export { ANTHROPIC_MODELS } from '../../lib/ai-presets';
export { BUDGET_PRESETS, DEFAULT_BUDGET } from '../../lib/ai-presets';

// The provider body the setup sends (the same POST /api/settings/ai/providers as Settings, AI).
export function providerBody(o: { kind: 'anthropic' | 'openai-compatible'; apiKey: string; model: string; baseUrl?: string; input: number | null; output: number | null }) {
  return {
    name: o.kind === 'anthropic' ? 'Anthropic' : 'AI provider',
    kind: o.kind,
    model: o.model.trim(),
    apiKey: o.apiKey.trim(),
    tasks: ['draft', 'rewrite', 'research'],
    enabled: true,
    inputPricePerMTok: o.input,
    outputPricePerMTok: o.output,
    ...(o.baseUrl?.trim() ? { baseUrl: o.baseUrl.trim() } : {}),
  };
}

// A budget typed as Custom: a number of dollars above zero, else null.
export function readBudget(v: string): number | null {
  const n = Number(v.trim().replace(/^\$/, ''));
  return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? Math.round(n * 100) / 100 : null;
}

// ---- the first batch ------------------------------------------------------------------------------------------

// Why "Draft my first month with AI" cannot run yet, or null when it can.
export function aiDraftBlocker(missing: 'provider' | 'budget' | null): string | null {
  if (missing === 'provider') return 'Add an AI provider first.';
  if (missing === 'budget') return 'Set a monthly budget first.';
  return null;
}
