// The seam to the @qerr/ai workspace package: the types the app uses and loadAI(), which the specs replace with a fake.
// Nothing else in the app imports the package directly.
import { aiImport } from './engine/root.js';

export interface AiProviderInput {
  id: string; kind: 'anthropic' | 'openai-compatible'; baseUrl: string; model: string; apiKey: string; tasks: string[];
  // USD per million tokens, keyed by model name; without it the library reports a call's cost as unknown.
  prices?: Record<string, { inputPerMTok: number; outputPerMTok: number }>;
}
export interface AiSearchInput { kind: 'brave' | 'tavily' | 'exa'; apiKey: string }

export interface CreateAiOptions {
  providers: AiProviderInput[];
  search?: AiSearchInput | null;
  budget?: { monthlyLimitUsd: number; spentUsd: number };
  log?: (record: Record<string, unknown>) => void;
  // The fetch every provider and search call goes through: the app's own (deps.fetchImpl), so tests fake or block it.
  fetch?: typeof fetch;
}

export type AiProgress = { step: string; done?: number; total?: number };
// Every task takes the brand folder it works for (`brandDir`, relative to the repository root); the library has no brand of its own.
export interface BrandFolder { brandDir: string }
// An occasion of the batch's period (packages/ai occasions.ts): from the calendar, or found on the web (source).
export interface Occasion { name: string; date?: string; end?: string; observed?: string; kind: 'holiday' | 'observance' | 'season' | 'commerce'; note?: string; source?: string }
// The usage rules a draft or a rewrite is given (packages/ai src/offering.ts RulesInput; services/ai-rules.ts builds them). `lookIsOwn`: the
// look in force is the company's own (its compositions carry rules); `batchId`: a rewritten post's batch, or null.
export interface AiRulesInput {
  facts: RuleFact[]; pictures: RulePicture[]; templates: RuleTemplate[]; calendar: CalendarDay[];
  calendarEntries: Array<{ id: string; name: string; kind: string; note: string }>; uses: Use[]; lookIsOwn: boolean; batchId: string | null;
}
// `occasions`: only those found on the web and not added to the calendar; the calendar's reach the library through `rules`.
export interface DraftBatchInput extends BrandFolder { vault: unknown[]; period: unknown; count: number; channels: string[]; brand: unknown; timezone: string; recurring?: unknown[]; occasions?: Occasion[]; rules: AiRulesInput; onProgress?: (p: AiProgress) => void }
// A fact the model took from a web search while drafting: the app saves it as an unconfirmed vault item and points the posts
// that cite `id` at the new item.
export interface FoundFact { id: string; kind: string; title: string; body: string; sourceUrls: string[]; citedBy?: string[] }
// notes: what the drafter reports (prompt version, model, usage, rejected posts, repairs, image suggestions, messages, seasonal, tools).
export interface DraftBatchResult { batch: Record<string, unknown>; notes?: Record<string, unknown>; found?: FoundFact[] }
export interface FindOccasionsInput extends BrandFolder { country: string; period: { from: string; to: string }; known?: Array<{ name: string }> }
export interface FindOccasionsResult { occasions: Occasion[]; notes?: Record<string, unknown> }
export interface ResearchInput extends BrandFolder { topics: string[]; vault: unknown[]; since?: string; onProgress?: (p: AiProgress) => void }
export interface ResearchResult {
  items: Array<{ kind: string; title: string; body: string; sourceUrls: string[]; foundAt: string }>;
  checks: Array<{ vaultItemId: string; verdict: string; sourceUrls: string[]; note: string }>;
  // What the library searched, read, skipped and dropped (topics, dropped, windowStart, model). Absent in test fakes.
  notes?: Record<string, unknown>;
}
export interface AnalyseReferenceInput extends BrandFolder { image: { mediaType: string; data: Buffer }; note?: string | null }
export interface AnalyseReferenceResult { analysis: Record<string, unknown>; brief: string; notes?: Record<string, unknown> }
// Suggestions a person reviews; nothing is saved by the library (src/suggest.ts in @qerr/ai).
export interface SuggestBrandFromSiteInput extends BrandFolder { website: string }
export interface BrandSiteSuggestion { descriptor?: string; tagline?: string; voice?: string; visualDirection?: string; colours?: { primary?: string; accent?: string } }
export interface SuggestBrandFromSiteResult { suggestion: BrandSiteSuggestion; source?: { url: string; title: string | null }; notes?: Record<string, unknown> }
export interface DescribePictureInput extends BrandFolder { image: { mediaType: string; data: Buffer }; hints?: { title?: string; fileName?: string; role?: string } }
export interface PictureSuggestion { title?: string; description: string; tags?: string[]; peopleVisible: boolean }
export interface DescribePictureResult { suggestion: PictureSuggestion; notes?: Record<string, unknown> }
// The AI designer (packages/ai src/design.ts): a composition in the look's schema for each post, or null with the reasons it was not kept.
export interface DesignPostInput { id: string; design: unknown; picture?: { w: number; h: number; thumb: { mediaType: string; data: string }; edge: unknown } }
export interface DesignBatchInput extends BrandFolder { posts: DesignPostInput[]; check?: (id: string, composition: Record<string, unknown>) => Promise<string[]>; onProgress?: (p: AiProgress) => void }
export interface DesignResult { id: string; composition: Record<string, unknown> | null; reasons: string[]; why?: string; tries: number }
export interface DesignBatchResult { results: DesignResult[]; notes?: Record<string, unknown> }
// The page writer (packages/ai src/pages.ts): each post's whole image as an HTML page, or null with the reasons. `check` draws and measures one.
export interface PageImage { mediaType: string; data: string }
export interface WritePagesInput extends BrandFolder {
  posts: Array<{ id: string; design: unknown; about: string; picture?: { image: PageImage; width: number; height: number } }>;
  fonts: Array<{ family: string; weights: string; italic: boolean }>;
  targets: { large: number; body: number };
  maxUpscale?: number;
  recent: Array<{ image?: PageImage; idea?: string }>;
  check: (id: string, html: string) => Promise<{ problems: string[]; image: PageImage | null }>;
  onProgress?: (p: AiProgress) => void;
}
export interface PageResult { id: string; html: string | null; reasons: string[]; direction: { idea?: string } | null; tries: number; score?: number | null }
export interface WritePagesResult { results: PageResult[]; notes?: Record<string, unknown> }
// The template drafter (packages/ai src/template-set.ts): a look picked from `candidates` for the website, its settings adapted and the first
// composition of each kind recomposed, each held to `check` (the app's gate); nothing is stored by the library. `ref` is `shipped:<id>` or
// `pack:<versionId>:<lookId>`, internal to the job. `website` is read by the library's safe page reader.
// `packFiles`: a pack look's files (sha256, kind, weights?, style?), which the drafter validates its trial looks with
export interface TemplateCandidate { ref: string; look: Record<string, unknown>; packFiles?: ReadonlyArray<{ sha256: string; kind: 'picture' | 'font'; weights?: readonly [number, number]; style?: 'normal' | 'italic' }> }
export interface TemplateFontInput { family: string; minWeight: number; maxWeight: number; italic: boolean }
export interface DraftTemplateSetInput extends BrandFolder {
  website: string;
  brand: { name: string; descriptor?: string; voice?: string; visualDirection?: string; colours?: { primary?: string; accent?: string } };
  candidates: TemplateCandidate[];
  fonts: TemplateFontInput[];
  check: (look: Record<string, unknown>, kind: string, index: number) => Promise<{ passed: boolean; reasons: string[] }>;
  onProgress?: (p: AiProgress) => void;
}
export interface TemplateKindResult { kind: string; index: number; source: 'ai' | 'original'; reasons: string[]; tries: number }
export interface TemplateSetDraft {
  ref: string; why: string; look: Record<string, unknown>; kinds: TemplateKindResult[];
  notes: { model: string | null; usage: unknown; promptVersions: { pick: string; adapt: string; compose: string }; settings: { source: 'ai' | 'original'; reasons: string[]; tries: number } };
}
export interface RewriteInput extends BrandFolder { post: Record<string, unknown>; instruction: string; vault: unknown[]; series?: unknown[]; rules: AiRulesInput }

export interface AI {
  draftBatch(input: DraftBatchInput): Promise<DraftBatchResult>;
  research(input: ResearchInput): Promise<ResearchResult>;
  rewrite(input: RewriteInput): Promise<Record<string, unknown>>;
  analyseReference(input: AnalyseReferenceInput): Promise<AnalyseReferenceResult>;
  suggestBrandFromSite(input: SuggestBrandFromSiteInput): Promise<SuggestBrandFromSiteResult>;
  describePicture(input: DescribePictureInput): Promise<DescribePictureResult>;
  findOccasions(input: FindOccasionsInput): Promise<FindOccasionsResult>;
  designBatch(input: DesignBatchInput): Promise<DesignBatchResult>;
  draftTemplateSet(input: DraftTemplateSetInput): Promise<TemplateSetDraft>;
  writePages(input: WritePagesInput): Promise<WritePagesResult>;
}

export interface AiModule {
  createAI(options: CreateAiOptions): AI;
}

export async function loadAI(): Promise<AiModule> {
  const { createAI } = await aiImport<AiModule>();
  return { createAI };
}

// Which posts can have a page of their own and the words such a page shows (packages/ai src/pages.ts; no AI and no network, never faked).
interface PageRulesModule { takesPage(design: unknown): boolean; pageWords(design: unknown, brand: { name?: string; website?: string }): { must: string[]; may: string[]; steps: string[] } }
export async function loadPageRules(): Promise<PageRulesModule> {
  const { takesPage, pageWords } = await aiImport<PageRulesModule>();
  return { takesPage, pageWords };
}

// The library's safe page reader with no AI at all: a website read (public http(s) only, every redirect checked, the connection pinned to
// the checked address, size and time capped) and the signals of its page, its colours among them. No provider, budget or call log: no
// model is asked. The specs replace it with a fake website behind the library's real address checks.
export interface SitePage { url: string; finalUrl: string; title: string; text: string; truncated: boolean; html?: string }
export interface SiteColour { hex: string; namedAs?: string[] }
export interface SiteReaderModule {
  siteAddress(raw: string): string;
  fetchPage(url: string, opts?: { keepHtml?: boolean; maxChars?: number }): Promise<SitePage>;
  siteSignals(page: SitePage): { address: string; title: string | null; colours: SiteColour[] };
}
export async function loadSiteReader(): Promise<SiteReaderModule> {
  const { siteAddress, fetchPage, siteSignals } = await aiImport<SiteReaderModule>();
  return { siteAddress, fetchPage, siteSignals };
}

// The calendar of occasions (no AI and no network, so it is never faked): the holidays, observances, seasons and money moments of
// a country in a window.
// `catalogueId` is the occasion's id without its date ('christmas'), the same every year: a company's calendar stores it.
export interface CalendarOccasion extends Occasion { id: string; catalogueId: string; date: string; country: string | null }
export interface CatalogueEntry { catalogueId: string; name: string; kind: Occasion['kind']; note: string; country: string | null }
interface OccasionsModule {
  occasionsFor(input: { country: string | null; from: string; to: string }): CalendarOccasion[];
  occurrencesOf(catalogueId: string, country: string | null, year: number): CalendarOccasion[];
  catalogueEntry(catalogueId: string, country: string | null): CatalogueEntry | null;
  OCCASION_COUNTRIES: string[];
  OCCASION_KINDS: readonly string[];
  OCCASION_LIMITS: { max: number; name: number; note: number; source: number };
  MAX_OCCASION_DAYS: number;
}
export async function loadOccasions(): Promise<OccasionsModule> {
  const { occasionsFor, occurrencesOf, catalogueEntry, OCCASION_COUNTRIES, OCCASION_KINDS, OCCASION_LIMITS, MAX_OCCASION_DAYS } = await aiImport<OccasionsModule>();
  return { occasionsFor, occurrencesOf, catalogueEntry, OCCASION_COUNTRIES, OCCASION_KINDS, OCCASION_LIMITS, MAX_OCCASION_DAYS };
}

// The usage-rule contract (packages/ai src/rules.ts; no AI and no network, so it is never faked): every rule and every fact's
// wording fields pass these validators before they are stored.
export type RuleTarget = 'fact' | 'picture' | 'template';
export interface UsageRuleInput {
  when: 'always' | 'window' | 'occasions'; windowFrom: string | null; windowUntil: string | null;
  calendarEntryIds: string[]; occasionKinds: string[];
  maxUses: number | null; minGapDays: number; maxPerBatch: number | null; networks: string[];
}
export interface FactFieldsInput { presentation: string; preferredKinds: string[]; mustInclude: string[]; mustAvoid: string[]; priority: 'normal' | 'high' }
export type Placement = 'main' | 'background' | 'element';
export interface PictureFieldsInput { placements: Placement[]; topics: string[] }
// `path` names the field ('' for the whole object); `message` is a plain sentence. A 400's details take them as they are.
export interface RuleProblem { path: string; message: string }
export interface RulesModule {
  RULE_WHEN: readonly string[]; PLACEMENTS: readonly Placement[]; CALENDAR_KINDS: readonly string[]; PRIORITIES: readonly string[];
  RULE_LIMITS: Record<'presentation' | 'phrase' | 'phrases' | 'topics' | 'topic' | 'maxUses' | 'minGapDays' | 'maxPerBatch' | 'leadDays' | 'calendarEntries', number>;
  defaultRule(target: RuleTarget): UsageRuleInput;
  defaultPlacements(role: string, kind: string): Placement[];
  validateUsageRule(rule: unknown, target: RuleTarget): { rule: UsageRuleInput | null; problems: RuleProblem[] };
  validateFactFields(f: unknown): { fields: FactFieldsInput | null; problems: RuleProblem[] };
  validatePictureFields(f: unknown, role: string, kind: string): { fields: PictureFieldsInput | null; problems: RuleProblem[] };
}
export async function loadRules(): Promise<RulesModule> {
  const m = await aiImport<RulesModule>();
  const { RULE_WHEN, PLACEMENTS, CALENDAR_KINDS, PRIORITIES, RULE_LIMITS, defaultRule, defaultPlacements, validateUsageRule, validateFactFields, validatePictureFields } = m;
  return { RULE_WHEN, PLACEMENTS, CALENDAR_KINDS, PRIORITIES, RULE_LIMITS, defaultRule, defaultPlacements, validateUsageRule, validateFactFields, validatePictureFields };
}

// The usage-rule checker (packages/ai src/eligibility.ts; pure, never faked). These types are that file's, the same shapes (its
// UsageRule is UsageRuleInput here): the app cannot import the package's types (its sources are type-stripped .ts), so keep them in
// step when eligibility.ts changes. The rules-approval spec runs the real checker on what the app builds with them.
export interface RuleFact { id: string; title: string; tags: string[]; rule: UsageRuleInput; mustInclude: string[]; mustAvoid: string[] }
export interface RulePicture { id: string; title: string; tags: string[]; placements: Placement[]; topics: string[]; rule: UsageRuleInput }
/** `ref` is the composition's row id; `variant` its index among the enabled compositions of its kind in the materialised look. */
export interface RuleTemplate { ref: string; name: string; kind: string; variant: number; rule: UsageRuleInput }
/** A calendar entry with its occurrences worked out (a yearly entry: one per year asked for); a one-day occurrence has `end` null. */
export interface CalendarDay { id: string; name: string; kind: string; occurrences: { start: string; end: string | null }[]; leadDays: number }
export interface Use { postId: string; batchId: string; date: string; factIds: string[]; pictureIds: string[]; templateRefs: string[] }
export interface PlannedPicture { id: string; placement: Placement | null; fromTemplate?: boolean }
export interface PlannedPost {
  id: string | null; batchId: string | null; date: string; networks: string[]; calendarEntryId: string | null;
  factIds: string[]; pictures: PlannedPicture[]; templateRefs: string[];
  texts: { where: string; network: string | null; text: string }[]; // every network's caption, then the image text (network null)
}
export interface RuleWorld {
  facts: Map<string, RuleFact>; pictures: Map<string, RulePicture>; templates: Map<string, RuleTemplate>;
  calendar: Map<string, CalendarDay>; uses: Use[]; // counted uses, excluding the post being checked
}
export type RefusalTarget = 'fact' | 'picture' | 'template' | 'wording';
export type RefusalRule = 'missing' | 'when' | 'networks' | 'maxUses' | 'minGapDays' | 'maxPerBatch' | 'placement' | 'topics' | 'mustInclude' | 'mustAvoid';
/** `reason` is a plain sentence naming the item and the rule, for people and for the model. */
export interface Refusal { target: RefusalTarget; id: string | null; rule: RefusalRule; reason: string }
export interface EligibilityModule {
  checkPostRules(post: PlannedPost, world: RuleWorld, opts?: { only?: 'design' }): Refusal[];
}
export async function loadEligibility(): Promise<EligibilityModule> {
  const { checkPostRules } = await aiImport<EligibilityModule>();
  return { checkPostRules };
}
