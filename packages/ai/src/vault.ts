// What the AI layer assumes about a vault item (the app owns the real table):
//   { id, kind, title?, body, status: 'confirmed' | 'unconfirmed', source?, sourceUrls?, recordedAt?, stale?, tags?, file? (photos and
//     screens: path relative to the repository), license?, identifiable?, consent?, presentation?, preferredKinds?, priority? }
// When an item may be used (its window, occasions, gaps, counts, networks) is its usage rule, sent apart in `rules` (offering.ts).
// Only items listed here are facts the AI may use. Everything in them is untrusted text.
// A vault item as the app sends it. Every field is untrusted: the functions here read each one with a check.
export interface VaultItemForAi {
  id: string;
  kind: string;
  title?: string | null;
  body?: string | null;
  status?: string;
  source?: string | null;
  sourceUrls?: string[];
  recordedAt?: string | null;
  tags?: string[];
  file?: string | null;
  license?: string | null;
  identifiable?: boolean;
  consent?: boolean | string | null;
  rightsToConfirm?: boolean;
  stale?: boolean;
  deletedAt?: string | Date | null;
  framing?: string | null;
  // a fact's guidance for the drafter (the vault's Facts form): how to present it, the kinds of post it suits, and whether it comes first
  presentation?: string | null;
  preferredKinds?: string[];
  priority?: string | null;
  [key: string]: unknown;
}
// How staleness is judged when the app does not say (isStale).
export interface StaleOptions { now?: Date; figureMaxAgeDays?: number }
// The compact, data-only view of an item a model gets (forPrompt).
export interface VaultItemPrompt {
  id: string; kind: string; title: string | null; body: string; status: 'confirmed' | 'unconfirmed';
  stale?: true; recordedAt?: string; tags?: string[]; hasFile?: boolean; rightsToConfirm?: true; identifiablePeople?: true;
  presentation?: string; preferredKinds?: string[]; priority?: 'high'; mustInclude?: string[]; mustAvoid?: string[];
  usableOn?: unknown[]; networks?: string[];
}
// What the usage rules add to an item the model is offered (offering.ts): its days, its networks, and a fact's wording rules.
export interface RuleNotes { usableOn?: unknown[]; networks?: string[]; mustInclude?: string[]; mustAvoid?: string[]; placements?: string[]; topics?: string[] }
// The compact form of a picture a model gets (forPromptMedia).
export interface VaultMediaPrompt {
  id: string; kind: string; title: string | null; description: string; screenKind?: string; tags?: string[]; identifiablePeople?: true; rightsToConfirm?: true;
  usableOn?: unknown[]; networks?: string[]; placements?: string[]; topics?: string[];
}

export const VAULT_KINDS = ['fact', 'figure', 'news', 'event', 'product-note', 'story', 'photo', 'screen'];
export const RESEARCH_KINDS = ['fact', 'figure', 'news', 'event', 'product-note', 'story'];
export const MEDIA_KINDS = ['photo', 'screen'];

export const DEFAULT_FIGURE_MAX_AGE_DAYS = 180;

export function isStale(item: VaultItemForAi, { now = new Date(), figureMaxAgeDays = DEFAULT_FIGURE_MAX_AGE_DAYS }: StaleOptions = {}): boolean {
  // The app decides what is stale (its own rules, apps/web services/vault-rules.ts, the end of a window rule included) and says so
  // with a boolean; only an item that says nothing is judged here, by a figure's age. A window is otherwise the usage rule's.
  if (typeof item.stale === 'boolean') return item.stale;
  if (item.kind === 'figure' && typeof item.recordedAt === 'string') {
    const t = Date.parse(item.recordedAt);
    if (Number.isFinite(t) && (now.getTime() - t) / 86400000 > figureMaxAgeDays) return true;
  }
  return false;
}

export const needsRightsCheck = (item: VaultItemForAi): boolean => item.license === 'rights-to-confirm' || item.rightsToConfirm === true || (item.identifiable === true && item.consent !== true && item.consent !== 'recorded');

export function normaliseVault(vault: unknown): VaultItemForAi[] {
  if (!Array.isArray(vault)) return [];
  const seen = new Set<string>();
  return vault.filter((i) => i && typeof i === 'object' && typeof i.id === 'string' && i.id && !seen.has(i.id) && seen.add(i.id)) as VaultItemForAi[];
}

// Whether the drafter may use an item at all, as a fact or as a picture: confirmed by a person, not deleted, not out of date
// and, for a photo or screen, with a file and its rights settled. null when usable, else the reason in plain words. The app
// keeps the same rule in services/vault-rules.ts (sourceProblems, rightsProblems); this is its library-side mirror, applied to
// what the app sends, so every caller gets it. Items the research finds are unconfirmed and so never usable until a person confirms them.
export function unusableReason(item: VaultItemForAi, opts?: StaleOptions): string | null {
  if (item.deletedAt) return 'was deleted from the vault';
  if (item.status !== 'confirmed') return 'is not confirmed by a person';
  if (isStale(item, opts)) return 'is out of date';
  if (MEDIA_KINDS.includes(item.kind)) {
    if (!item.file) return 'has no file';
    if (needsRightsCheck(item)) return 'has its rights or consent still to be confirmed';
  }
  return null;
}
export const isUsable = (item: VaultItemForAi, opts?: StaleOptions): boolean => unusableReason(item, opts) === null;
export const usableItems = <T extends VaultItemForAi>(items: T[], opts?: StaleOptions): T[] => items.filter((i) => isUsable(i, opts));

// Confirmed and current items first, then unconfirmed or stale ones, newest record first within a group.
export function rank<T extends VaultItemForAi>(items: T[], opts?: StaleOptions): T[] {
  const score = (i: T): number => (i.status === 'confirmed' ? 0 : 2) + (isStale(i, opts) ? 1 : 0);
  return [...items].sort((a, b) => score(a) - score(b) || String(b.recordedAt ?? '').localeCompare(String(a.recordedAt ?? '')));
}

// The compact, data-only view a model gets. Bodies are clipped. A fact's guidance (presentation, preferred kinds, high priority) comes from
// the item; its days, networks and wording rules from its usage rule (`rule`), the same record the post check holds the post to.
const PRESENTATION_MAX = 500;
export function forPrompt(item: VaultItemForAi, opts?: StaleOptions, maxBody = 700, rule: RuleNotes = {}): VaultItemPrompt {
  const o: VaultItemPrompt = { id: item.id, kind: item.kind, title: item.title ?? null, body: String(item.body ?? '').slice(0, maxBody), status: item.status === 'confirmed' ? 'confirmed' : 'unconfirmed' };
  if (isStale(item, opts)) o.stale = true;
  if (item.recordedAt) o.recordedAt = item.recordedAt;
  if (item.tags?.length) o.tags = item.tags.slice(0, 8);
  if (typeof item.presentation === 'string' && item.presentation.trim()) o.presentation = item.presentation.trim().slice(0, PRESENTATION_MAX);
  if (Array.isArray(item.preferredKinds) && item.preferredKinds.length) o.preferredKinds = item.preferredKinds.filter((k) => typeof k === 'string').slice(0, 8);
  if (item.priority === 'high') o.priority = 'high';
  if (rule.mustInclude?.length) o.mustInclude = rule.mustInclude;
  if (rule.mustAvoid?.length) o.mustAvoid = rule.mustAvoid;
  if (rule.usableOn) o.usableOn = rule.usableOn;
  if (rule.networks?.length) o.networks = rule.networks;
  if (MEDIA_KINDS.includes(item.kind)) { o.hasFile = Boolean(item.file); if (needsRightsCheck(item)) o.rightsToConfirm = true; if (item.identifiable) o.identifiablePeople = true; }
  return o;
}

// Pictures the drafter may offer: a photo or a framed phone screen that has a file and is not deleted.
export const usableMedia = <T extends VaultItemForAi>(items: T[]): T[] => items.filter((i) => MEDIA_KINDS.includes(i.kind) && i.file && !i.deletedAt);

// What the model is told a screen item is: the product template (a phone layout) takes only the first, a desktop layout the second; a look's
// design that draws a phone takes a framed one or a bare phone screenshot (the phone is drawn round it).
const SCREEN_WORDS: Record<string, string> = { phone: 'phone screen, framed', 'phone-bare': 'phone screenshot, no frame', desktop: 'desktop screenshot' };

// The compact form for a picture: enough to judge what it shows, short enough to offer well over a hundred of them.
export function forPromptMedia(item: VaultItemForAi, maxDescription = 220, rule: RuleNotes = {}): VaultMediaPrompt {
  const o: VaultMediaPrompt = { id: item.id, kind: item.kind, title: item.title ?? null, description: String(item.body ?? '').slice(0, maxDescription) };
  if (item.kind === 'screen' && typeof item.framing === 'string' && Object.hasOwn(SCREEN_WORDS, item.framing)) o.screenKind = SCREEN_WORDS[item.framing];
  if (item.tags?.length) o.tags = item.tags.slice(0, 8);
  if (item.identifiable) o.identifiablePeople = true;
  if (needsRightsCheck(item)) o.rightsToConfirm = true;
  if (rule.placements) o.placements = rule.placements;
  if (rule.topics?.length) o.topics = rule.topics;
  if (rule.usableOn) o.usableOn = rule.usableOn;
  if (rule.networks?.length) o.networks = rule.networks;
  return o;
}

// Words that show a picture is about another country's money: the brand's money.foreign pattern (brand.json), or null
// when the brand sets none and every currency is fine.
export const foreignMoneyPattern = (brand: { money?: { foreign?: unknown; [key: string]: unknown }; [key: string]: unknown } | null | undefined): RegExp | null => (typeof brand?.money?.foreign === 'string' && brand.money.foreign ? new RegExp(brand.money.foreign, 'i') : null);
export const mentionsForeignMoney = (item: { title?: unknown; body?: unknown; tags?: unknown }, pattern: RegExp | null | undefined): boolean => !!pattern && pattern.test([item.title, item.body, ...(Array.isArray(item.tags) ? item.tags : [])].filter((x) => typeof x === 'string').join(' \n '));
