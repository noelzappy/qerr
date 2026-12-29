// The AI interface of Qerr (see docs/ai.md).
//   createAI({ providers, search, budget, log, prices }) -> { draftBatch, research, rewrite, analyseReference, suggestBrandFromSite, describePicture, findOccasions, designBatch, draftTemplateSet, writePages }
//   Every task's input takes `brandDir`, the brand folder it works for (relative to the repository root, e.g. brands/demo): its brand.json
//   and its own prompts/. It is required: the library has no brand of its own, so one process can work for several brands.
//   occasionsFor({ country, from, to }) -> the calendar's occasions in a window (no AI, no network)
import { draftBatch } from './draft.ts';
import { research } from './research.ts';
import { analyseReference } from './reference.ts';
import { rewrite } from './rewrite.ts';
import { describePicture, suggestBrandFromSite } from './suggest.ts';
import { createRuntime } from './runtime.ts';
import { findOccasions } from './find-occasions.ts';
import { designBatch } from './design.ts';
import { draftTemplateSet } from './template-set.ts';
import { writePages } from './pages.ts';

// Extra seams for tests and the app: fetch, pageTransport, sleep, lookup (DNS), now, root.
export function createAI({ providers, search, budget, log, prices, ...seams }: any = {}) {
  const rt = createRuntime({ providers, search, budget, log, prices, ...seams });
  return {
    draftBatch: (input) => draftBatch(rt, input),
    research: (input) => research(rt, input),
    rewrite: (input) => rewrite(rt, input),
    analyseReference: (input) => analyseReference(rt, input),
    suggestBrandFromSite: (input) => suggestBrandFromSite(rt, input),
    describePicture: (input) => describePicture(rt, input),
    findOccasions: (input) => findOccasions(rt, input),
    designBatch: (input) => designBatch(rt, input),
    draftTemplateSet: (input) => draftTemplateSet(rt, input),
    writePages: (input) => writePages(rt, input),
    spentUsd: () => rt.spentUsd(),
  };
}

export { AIError } from './errors.ts';
export { complete, estimateCost, IMAGE_MEDIA_TYPES } from './providers.ts';
export { referenceBrief, MAX_REFERENCE_BYTES } from './reference.ts';
export { createSearch } from './search.ts';
export { fetchPage, assertPublicUrl, isPrivateAddress } from './safe-fetch.ts';
export { BRAND_SITE_SCHEMA, BRAND_SITE_LIMITS, PICTURE_SCHEMA, PICTURE_LIMITS, siteAddress, siteSignals } from './suggest.ts';
export { VAULT_KINDS, RESEARCH_KINDS } from './vault.ts';
export { occasionsFor, cleanOccasions, OCCASION_COUNTRIES, OCCASION_KINDS, OCCASION_LIMITS } from './occasions.ts';
export { DESIGN_SCHEMA, designCatalogue } from './design.ts';
export { pageWords, takesPage, PAGE_ROUNDS } from './pages.ts';
export { TEMPLATE_PICK_SCHEMA, TEMPLATE_ADAPT_SCHEMA } from './template-set.ts';
export type { TemplateSetDraft, TemplateKindResult, TemplateFont } from './template-set.ts';
export {
  RULE_WHEN, PLACEMENTS, CALENDAR_KINDS, PRIORITIES, RULE_LIMITS, defaultRule, defaultPlacements, validateUsageRule, validateFactFields,
  validatePictureFields, validatePackWithRules,
} from './rules.ts';
export type { RuleWhen, Placement, CalendarKind, Priority, UsageRule, RuleTarget, RuleProblem, FactFields, PictureFields } from './rules.ts';
export { checkPostRules, itemOpenOn, openDays, wordingProblems, occasionMatches, dayDiff } from './eligibility.ts';
export type {
  RuleFact, RulePicture, RuleTemplate, CalendarDay, Use, PlannedPicture, PlannedPost, RuleWorld, RuleContext, RefusalTarget, RefusalRule, Refusal,
} from './eligibility.ts';
export { occurrencesOf, catalogueEntry, MAX_OCCASION_DAYS } from './occasions.ts';
export type { Occasion, OccasionKind } from './occasions.ts';
