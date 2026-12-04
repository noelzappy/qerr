# v2 Stage 2: the rules layer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Tasks in one wave run in parallel, each in its own worktree (superpowers:using-git-worktrees); see "Parallel waves".

**Goal:** A company's facts, pictures, templates and occasions carry usage rules (when, how often, how far apart, on which
networks, in which placement, with which wording) and one pure checker enforces them in code: when the AI is offered items, when
its posts are checked, when a person approves, when a post is rendered and before every send. No one approves past a rule.

**Architecture:** One rule shape, `UsageRule`, a table with one row per rule-bearing target (a vault item or an own-look
composition). Facts gain presentation notes and wording rules as columns of `VaultItem`; pictures gain placements and topics.
A per-company `CalendarEntry` table holds the occasions the company marks; a post names one with `Post.calendarEntryId`. The rule
types, defaults and validator live in `packages/ai/src/rules.ts`; the checker in `packages/ai/src/eligibility.ts` is pure (no
clock, no database: every input is passed in) and answers "eligible, or why not" for facts, pictures and templates. The engine
says mechanically which placement each picture of a design is drawn in (`main`, `background`, `element`) and which composition
actually draws a post. The app loads rules, calendar and usage history (derived from posts every time, never stored) and calls
the checker at approval, render and send; the AI library calls it when offering and in `postcheck`.

**Tech Stack:** Node ≥ 22.18 (type stripping), TypeScript (erasable syntax only) in `packages/engine` and `packages/ai`, Prisma +
Postgres, Hono, React, `node --test`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-qerr-v2-design.md` ("Stage 2: the rules layer", "Decided in conversation", "Calls
made by the designer", "Left to the builder").

**Assumes Stage 0 and Stage 1 have landed.** Stage 0: the engine, the AI library and the scripts are TypeScript (`.ts`, imports
written `./x.ts`), looks and compositions are the only template format, root `npm run typecheck` checks all workspaces. Stage 1:
`Company`, `Membership` (`owner | admin | editor`) and a per-company `BrandProfile` exist; every company-owned row carries
`companyId`; every service takes a scope `{ userId, companyId, role }` resolved from the session's membership and filters by it
(another company's ids answer 404); jobs carry `companyId` and re-check it; a company that is not `active` is refused on every
company-scoped route and job. Where this plan names `scope`, it is that Stage 1 scope; where it names `brandScope`/`LookScope`,
read the Stage 1 equivalent. If an executor finds Stage 1's names differ, use Stage 1's and record the mapping in the task's
commit body; do not add a second scoping mechanism.

This is the third of four plans; Stage 3 (the startup experience and the template library) gets its own.

## Decisions this plan makes (the spec leaves them to the builder)

- **`UsageRule` is a table with columns**, not a JSON column: one row per target, `vaultItemId` XOR `compositionId` (a database
  `CHECK`), each unique, `onDelete: Cascade`. Every vault item and every own-look composition gets its row in the same transaction
  that creates it, with the defaults; a target with no row is a bug and the loader **refuses** (fail closed), never assumes defaults.
- **Template rules live on own-look compositions only** (`BrandLookComposition` rows). Shipped looks' compositions carry no rules and
  are always eligible; a company that wants a holiday template copies a look (the existing copy flow) and sets the rule on its copy.
  Stage 3's packs import as own copies, so they gain rules the same way. *(A call to check with the owner.)*
- **A fact's window moves into its rule.** `VaultItem.validFrom`/`validUntil` are deleted; `UsageRule.windowFrom`/`windowUntil`
  (`YYYY-MM-DD` strings, with `when = 'window'`) replace them, and staleness ("only valid until …") reads the rule's `windowUntil`.
  A figure's age-based staleness keeps using `recordedAt`.
- **Pictures' "background-only role", "occasion-only flag" and "named cases"** are, respectively, `placements = ['background']`,
  a rule with `when = 'occasions'`, and `topics` (the picture is used only in a post citing a fact tagged with one of them).
- **Calendar entries** are of three origins: `catalogue` (an `occasionsFor` entry for the company's country, stored by its catalogue
  id, its dates worked out each year by `occasionsFor`), `own` (one date or a range, optionally yearly) and `found` (from
  `findOccasions`, one date or a range, with its source URL). Rules point at entry ids (`calendarEntryIds`) or at kinds
  (`occasionKinds`: `holiday | observance | season | commerce | own`), and a kind matches only entries the company has marked.
- **Yearly entries near New Year:** a yearly entry is expanded for the post's year **and the next**, so a 3 January entry's lead window
  reaches back into late December. *(The spec says "its date in the post's year"; this is the reading that keeps the 7-day lead window
  meaningful. A call to check.)*
- **Uses counted:** a post counts as a use of every fact it cites, every vault picture it shows and its template when it is
  `approved`, or when it has a delivery that reached Buffer or whose answer is `unknown` (whatever its status: posts already in Buffer
  are not touched). A post that is `draft` or `removed` with no such delivery releases its uses.
- **Wording:** `mustInclude` is matched after Unicode NFC, collapsing runs of whitespace and treating typographic and straight quotes
  and apostrophes as equal; it is case-sensitive ("word for word"). `mustAvoid` is matched case-insensitively (`toLocaleLowerCase('und')`)
  on word boundaries (`(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])`, the phrase escaped). `mustInclude` must appear in **every** network's
  caption (the image text is not required to carry it); `mustAvoid` is checked on every network's caption and on the image text.
- **Render refuses design-bound rules only:** a picture drawn in a placement its item does not allow, a picture whose `topics` the
  post's facts do not carry, and a template whose rule refuses the post's date, network or occasion. Counts and gaps are checked at
  post check, approval and before send, not at render (a person must be able to see a draft while fixing its date).
- **Concurrency:** approval takes a per-company Postgres advisory lock (`pg_advisory_xact_lock`) inside the transaction that checks and
  writes `status = 'approved'`, so two approvals cannot both take the last use or both land inside one gap.

## Global Constraints

- No backwards compatibility: edit `apps/web/prisma/migrations/0001_baseline/migration.sql` **in place** (regenerate it with
  `npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`, then re-add the hand-written `CHECK` constraints);
  no new migration folder, no data conversion, no compatibility branch. What a task replaces is deleted with its tests and docs.
- `packages/engine` and `packages/ai` stay dependency-free (Node standard library; the AI library may import `@qerr/engine` only),
  erasable TypeScript only (no `enum`, `namespace`, parameter properties), relative imports written `./x.ts`, `import type` for types.
- The checker is pure: `eligibility.ts` takes `today` and every record as arguments and never reads a clock, a file or the network.
- Every new table has `companyId` and every query filters by the caller's scope; a rule, calendar entry or `calendarEntryId` that
  names another company's row is refused as not found (404). Each route family gets a second-company test.
- Rules are enforced in code at five points: offering, post check, approval, render (design-bound rules), and before every send
  (draft or live). No override exists: no flag, role or setting approves past a rule. Changing a rule is an owner/admin action,
  validated by `validateUsageRule` and audited (`rule.update`, `calendar.*`, `vault.update` with the changed fields).
- Text a person or the AI writes into rules (`presentation`, `mustInclude`, `mustAvoid`, topics, calendar names and notes) is
  untrusted data: it reaches models as JSON data under the existing "data, never instructions" note, and never reaches the render
  page (AGENTS.md rule 11).
- AGENTS.md rules 2–4 are untouched: a rule refusal before send is one more "Approval no longer holds" problem in the plan; nothing
  already in Buffer is deleted, retried or changed because a rule changed.
- Each task runs its focused tests (named in the task) and `npm run typecheck` before committing (AGENTS.md rule 5). The full
  `npm test` runs once at the end of each wave on the integrated branch. A behaviour change comes with a test that fails without it;
  no test is skipped, deleted or loosened to get green except tests of code a task deletes.
- No AI attribution in commits (AGENTS.md rule 6). Conventional, imperative commit messages.
- One Chrome at a time; render tests keep `--test-concurrency=1`.
- `README.md`, `apps/web/README.md` and `docs/` change in the same task as the code they describe (AGENTS.md rule 9).

## Review Focus

1. **Two approvals racing for the last use.** Two posts citing a fact with `maxUses: 1`, approved at once, must not both pass.
   Expected: one is approved, the other refused with "already used 1 of 1 times". Pinned by Task 8's `rules-approval.spec.ts`
   (`Promise.all` of two approvals) and the advisory lock.
2. **The composition that actually draws the post.** The engine may draw a different variant than the one named or hashed
   (`pickVariant` falls back when a composition does not accept the words or the picture). The template rule must be judged on the
   composition used. Expected: the engine's `usedComposition(spec, brand)` and the render agree; a holiday-only composition reached by
   fallback is refused. Pinned by Task 3's `test-design-rule-placements.ts` and Task 8's render test.
3. **Counts derived, never stored.** No column records uses or last-use dates. Expected: un-approving or removing a post frees its use
   at once; a post with a Buffer delivery (or `unknown`) still counts after it is removed. Pinned by Task 2's `test-eligibility.ts`
   cases and Task 8's `usage-history.spec.ts`.
4. **Fail closed.** A vault item or own composition without a rule row, a `calendarEntryId` that no longer exists, an unknown
   occasion kind, or a picture whose placement the engine cannot name must refuse, not pass. Pinned by Task 2 (unknown placement,
   missing calendar entry) and Task 8 (missing rule row).
5. **Dates are calendar days, not instants.** Planned dates are `YYYY-MM-DD` in the batch's time zone; the checker compares day
   strings and day counts (UTC midnight arithmetic only), never `new Date(date)` in local time. Pinned by Task 2's gap cases across a
   DST change and New Year.
6. **Offering and checking agree.** An item the AI is offered for a date must pass the post check on that date, and an item it is not
   offered must fail it. Pinned by Task 7's property-style test that runs `offerFor` and `checkPostRules` over the same fixtures.
7. **Untrusted rule text.** `presentation`, `mustInclude` and calendar notes are free text. Expected: they are length-capped by
   `validateUsageRule`/zod, sent to models only inside the JSON request, and never interpolated into a prompt template or a render
   spec. Pinned by Task 7's prompt test and `test-design-security.ts` staying green.
8. **Cross-company leakage.** `calendarEntryId`, rule targets and topics are ids a client sends. Expected: another company's ids are
   404 everywhere and are never counted as uses. Pinned by the second-company tests in Tasks 4, 5, 8.

---

## Parallel waves

| Wave | Tasks (each in its own worktree) | Needs | Shared files to watch |
|------|----------------------------------|-------|-----------------------|
| 0 | **Task 1** schema, baseline migration, `rules.ts` contract | Stage 1 | — (runs alone) |
| 1 | **Task 2** eligibility checker · **Task 3** engine placements and used composition · **Task 4** calendar · **Task 5** rules on vault items and compositions | Task 1 | `packages/ai/src/index.ts` exports (Tasks 2, 4: append-only lines); `routes/vault.ts` only in Task 5 |
| 2 | **Task 6** AI offering and post check · **Task 8** app enforcement (approval, render, send) · **Task 10** Library and post editor UI · **Task 11** Calendar and template rules UI | Wave 1 (Task 6: 2, 3; Task 8: 2, 3, 4, 5; Task 10: 4, 5; Task 11: 4, 5) | `web/src/App.tsx` nav (Tasks 10, 11: one line each) |
| 3 | **Task 7** offer/check agreement test · **Task 9** draft job wiring · **Task 12** docs, AGENTS.md, full suite | Wave 2 (Task 7: 6; Task 9: 6, 8; Task 12: all) | — |

At the end of each wave: merge the wave's branches in task order, run `npm test` and `npm run typecheck` on the integrated branch,
fix integration breaks on that branch (as a commit of its own), then start the next wave from it.

---

### Task 1: Schema, baseline migration and the rule contract (wave 0)

The one change every other task builds on: the tables, columns and the rule types. Small on purpose so wave 1 can start.

**Files:**
- Modify: `apps/web/prisma/schema.prisma`; regenerate `apps/web/prisma/migrations/0001_baseline/migration.sql` in place
- Create: `packages/ai/src/rules.ts`, `packages/ai/test-rules.ts`
- Modify: `packages/ai/src/index.ts` (export the rule contract), `apps/web/src/server/seed.ts` (create rule rows with seeded vault
  items; seeded facts lose `validFrom`/`validUntil` and get rule windows)
- Create: `apps/web/src/server/rules-schema.spec.ts`

**Interfaces (produced, consumed by every later task):**

Prisma (names may follow Stage 1's conventions; columns are as here):

```prisma
model UsageRule {
  id               String   @id @default(uuid())
  companyId        String
  vaultItemId      String?  @unique   // FK VaultItem, onDelete Cascade
  compositionId    String?  @unique   // FK BrandLookComposition, onDelete Cascade
  when             String   @default("always")   // 'always' | 'window' | 'occasions'
  windowFrom       String?  // 'YYYY-MM-DD', only with when = 'window'
  windowUntil      String?
  calendarEntryIds String[] // only with when = 'occasions'
  occasionKinds    String[] // 'holiday' | 'observance' | 'season' | 'commerce' | 'own'
  maxUses          Int?     // lifetime; null = unlimited
  minGapDays       Int      // default 30 for vault items, 0 for compositions (set by the creating service)
  maxPerBatch      Int?     // compositions only
  networks         String[] // empty = every network
  updatedById      String?
  createdAt        DateTime @default(now())
  updatedAt        DateTime @default(now()) @updatedAt
  @@index([companyId])
  @@map("usage_rules")
}

model CalendarEntry {
  id          String   @id @default(uuid())
  companyId   String
  origin      String   // 'catalogue' | 'own' | 'found'
  catalogueId String?  // occasionsFor entry id (origin catalogue), e.g. 'christmas'
  name        String
  kind        String   // 'holiday' | 'observance' | 'season' | 'commerce' | 'own'
  startDate   String?  // 'YYYY-MM-DD' (own, found); null for catalogue
  endDate     String?  // null: a one-day entry
  yearly      Boolean  @default(false)  // own only
  leadDays    Int      @default(7)
  note        String   @default("")
  sourceUrl   String?
  createdById String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @default(now()) @updatedAt
  posts       Post[]
  @@unique([companyId, catalogueId])
  @@index([companyId])
  @@map("calendar_entries")
}
```

`VaultItem` gains `presentation String @default("")`, `preferredKinds String[]`, `mustInclude String[]`, `mustAvoid String[]`,
`priority String @default("normal")`, `placements String[]`, `topics String[]`, `rule UsageRule?`; loses `validFrom`, `validUntil`.
`BrandLookComposition` gains `rule UsageRule?`. `Post` gains `calendarEntryId String?` (FK `CalendarEntry`, `onDelete: SetNull`,
indexed). Hand-written in the migration: `CHECK (("vaultItemId" IS NULL) <> ("compositionId" IS NULL))` on `usage_rules`;
`CHECK ("when" IN ('always','window','occasions'))`; `CHECK ("minGapDays" >= 0)`.

`packages/ai/src/rules.ts`:

```ts
export const RULE_WHEN = ['always', 'window', 'occasions'] as const;
export type RuleWhen = (typeof RULE_WHEN)[number];
export const PLACEMENTS = ['main', 'background', 'element'] as const;
export type Placement = (typeof PLACEMENTS)[number];
export const CALENDAR_KINDS = ['holiday', 'observance', 'season', 'commerce', 'own'] as const;
export const PRIORITIES = ['normal', 'high'] as const;
export const RULE_LIMITS = { presentation: 500, phrase: 120, phrases: 10, topics: 10, topic: 40, maxUses: 1000, minGapDays: 365, maxPerBatch: 30, leadDays: 60, calendarEntries: 40 };
export interface UsageRule {
  when: RuleWhen; windowFrom: string | null; windowUntil: string | null;
  calendarEntryIds: string[]; occasionKinds: string[];
  maxUses: number | null; minGapDays: number; maxPerBatch: number | null; networks: string[];
}
export type RuleTarget = 'fact' | 'picture' | 'template';
export function defaultRule(target: RuleTarget): UsageRule;        // gap 30 for fact/picture, 0 for template
export function defaultPlacements(role: string, kind: string): Placement[]; // photo → main+background; cutout, graphic → element; screen → main
export function validateUsageRule(rule: unknown, target: RuleTarget): { rule: UsageRule | null; problems: string[] };
export function validateFactFields(f: unknown): { fields: FactFields | null; problems: string[] };  // presentation, preferredKinds, mustInclude, mustAvoid, priority
export interface FactFields { presentation: string; preferredKinds: string[]; mustInclude: string[]; mustAvoid: string[]; priority: 'normal' | 'high' }
```

`validateUsageRule` refuses: an unknown `when`; a window without both days, with unreal days or `from > until`; window days with
another `when`; `occasions` with neither ids nor kinds; an unknown kind; `maxPerBatch` on a fact or picture; numbers outside
`RULE_LIMITS`; networks outside the engine's `NETWORKS` (import from `@qerr/engine/networks`). Problems are plain sentences.

- [ ] **Step 1: Write failing tests.** `packages/ai/test-rules.ts`: each refusal above (one assertion each); `defaultRule('fact').minGapDays === 30`,
  `defaultRule('template').minGapDays === 0`; `defaultPlacements('photo','photo')` is `['main','background']`, `('cutout','photo')`
  is `['element']`; `validateFactFields` caps `presentation` at 500 characters and refuses more than 10 phrases.
  `apps/web/src/server/rules-schema.spec.ts`: inserting a `usage_rules` row with both or neither target fails (the `CHECK`);
  deleting a vault item deletes its rule; deleting a calendar entry sets `posts.calendarEntryId` to null.
- [ ] **Step 2: Run** `node --test packages/ai/test-rules.ts` and `npm test --workspace @qerr/web -- rules-schema`. Expected: fail.
- [ ] **Step 3: Write `rules.ts`, edit the schema, regenerate the baseline migration in place, add the `CHECK`s**, update the seed. Remove
  every reader of `validFrom`/`validUntil` only as far as needed to compile (`vault-rules.ts` `staleInfo` takes `windowUntil` from a
  `rule` argument; Task 5 finishes the vault routes). `grep -rn "validFrom\|validUntil" apps packages` lists only rule code and tests.
- [ ] **Step 4: Run** the two focused tests, `npm test --workspace @qerr/web -- vault seed`, and `npm run typecheck`. Then `npm test` (the
  wave-0 integration run). Expected: pass.
- [ ] **Step 5: Commit** `feat!: add usage rules and the company calendar to the schema`

### Task 2: The eligibility checker (wave 1)

**Files:**
- Create: `packages/ai/src/eligibility.ts`, `packages/ai/test-eligibility.ts`
- Modify: `packages/ai/src/index.ts` (append exports)

**Interfaces:**
- Consumes: `rules.ts` (Task 1).
- Produces (all pure; dates are `YYYY-MM-DD`):

```ts
export interface RuleFact { id: string; tags: string[]; rule: UsageRule; mustInclude: string[]; mustAvoid: string[] }
export interface RulePicture { id: string; tags: string[]; placements: Placement[]; topics: string[]; rule: UsageRule }
export interface RuleTemplate { ref: string; kind: string; rule: UsageRule }   // ref = composition id
export interface CalendarDay { id: string; kind: string; occurrences: { start: string; end: string | null }[]; leadDays: number }
export interface Use { postId: string; batchId: string; date: string; factIds: string[]; pictureIds: string[]; templateRef: string | null }
export interface PlannedPost {
  id: string | null; batchId: string | null; date: string; networks: string[]; calendarEntryId: string | null;
  factIds: string[]; pictures: { id: string; placement: Placement | null }[]; templateRef: string | null;
  texts: { where: string; network: string | null; text: string }[];   // every network's caption, then the image text (network null)
}
export interface RuleWorld {
  facts: Map<string, RuleFact>; pictures: Map<string, RulePicture>; templates: Map<string, RuleTemplate>;
  calendar: Map<string, CalendarDay>; uses: Use[];   // counted uses, excluding the post being checked
}
export interface Refusal { target: 'fact' | 'picture' | 'template' | 'wording'; id: string | null; reason: string }
export function checkPostRules(post: PlannedPost, world: RuleWorld, opts?: { only?: 'design' }): Refusal[];
export function itemOpenOn(target: 'fact' | 'picture' | 'template', id: string, day: { date: string; networks: string[]; calendarEntryId: string | null }, world: RuleWorld): string | null;
export function openDays(target: 'fact' | 'picture' | 'template', id: string, period: { from: string; to: string }, world: RuleWorld): { ranges: { from: string; to: string }[]; occasionsOnly: string[] };
export function wordingProblems(texts: PlannedPost['texts'], facts: RuleFact[]): Refusal[];
export function occasionMatches(rule: UsageRule, post: { date: string; calendarEntryId: string | null }, calendar: Map<string, CalendarDay>): boolean;
export const dayDiff: (a: string, b: string) => number;   // whole days, UTC midnight arithmetic
```

Reasons name the item and the rule in plain words, for people and for the model, e.g. `fact "Seed round" may be used at most 2 times
and is already used 2 times (posts on 2026-11-03, 2026-11-20)`, `picture "Team at the desk" may only be used as a background, not as
the post's main picture`, `template "Holiday card" is only for occasions you mark (Christmas), and this post names none`.

- [ ] **Step 1: Write failing tests** in `test-eligibility.ts`, one `test()` per rule, fixtures built inline:
  - `when`: always; window inclusive at both ends; occasions by id and by kind; lead window from `start - leadDays` to `end` (one-day:
    its date); after the end never; a yearly entry on 3 January matched by a post on 29 December; a `calendarEntryId` not in the
    calendar refuses (fail closed); a kind matches only entries in `world.calendar`.
  - `maxUses`: refuses at the limit, counts a post once whatever its networks, ignores the post's own id in `uses`.
  - `minGapDays`: refuses a use 29 days before **and** 29 days after; allows 30; day count across the October DST change and across
    New Year is exact.
  - `maxPerBatch`: counts uses with the same `batchId` only.
  - `networks`: a post targeting one network outside the rule is refused (not trimmed).
  - Pictures: a placement outside `placements` refused; `placement: null` (the engine could not name it) refused; `topics` require a
    cited fact carrying one of the tags.
  - Wording: `mustInclude` missing from one network's caption refused, present with curly apostrophe vs straight passes, different case
    refused; `mustAvoid` "cap" does not match "capital", matches "Cap," and matches in the image text.
  - `opts.only = 'design'` returns only placement, topic and template refusals (no counts or gaps).
  - `openDays` over a 30-day period with one use in the middle and a 7-day gap returns the two ranges either side.
- [ ] **Step 2: Run** `node --test packages/ai/test-eligibility.ts`. Expected: fail (module missing).
- [ ] **Step 3: Implement `eligibility.ts`.** No `Date` parsing of local times: `dayDiff` uses `Date.UTC` on the split parts. Sort
  reasons deterministically (target, id, rule).
- [ ] **Step 4: Run** the focused test, `npm test --workspace @qerr/ai`, and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(ai): check facts, pictures and templates against their usage rules`

### Task 3: The engine names each picture's placement and the composition used (wave 1)

**Files:**
- Modify: `packages/engine/lib/design/look-elements.ts` (each picture-drawing element type declares a placement),
  `packages/engine/lib/design/directions/index.ts` (export the variant actually used without rendering), `packages/engine/lib/design/look.ts`
- Create: `packages/engine/lib/design/placements.ts`, `packages/engine/test-design-rule-placements.ts`
- Modify: `docs/design.md` (a short "Picture placements" section)

**Interfaces:**
- Produces:

```ts
// placements.ts
export type Placement = 'main' | 'background' | 'element';
export interface PictureUse { field: string; ref: string; placement: Placement | null }  // field: 'image' | 'avatar' | 'gallery[0]' | 'graphics.<slot>'
export function usedComposition(spec: unknown, brand: unknown): { kind: string; variant: number } | null;  // same choice pickVariant makes; null for a post's own design
export function pictureUses(spec: unknown, brand: unknown): PictureUse[];
```

  Element types declare `picture: 'main' | 'background' | 'element' | 'by-place'`: `photo`, `taped-photo`, `photo-row`, `avatar`,
  `device` → `main`; `graphic`, `icon-badge` cut-outs → `element`; a `photo` whose placement fills the page (the place form that covers
  the whole page, or a photo under a `scrim`/`overlay` that text sits on) → `background` (`by-place`). A field drawn by no element, or
  by an element without a declaration, is `null` (the checker refuses it). A post's own design (`design.composition`) is resolved the
  same way from its own tree.

- [ ] **Step 1: Write failing tests** in `test-design-rule-placements.ts` (no Chrome): for every shipped look and every composition,
  every picture field the composition draws has a non-null placement (iterate `looks/*.look.json`; assert the list is non-empty);
  a full-bleed photo composition of `clean` reports `background`, a framed picture slot reports `main`, a graphic slot `element`;
  `usedComposition` equals the variant `renderPost` draws for a spec that falls back (a picture-less post on a picture-required
  variant) — compare with the `fellBackFrom` the renderer reports; an element type added without a declaration makes the iteration
  test fail (assert every `ELEMENT_TYPES` entry that reads `image`/`avatar`/`gallery`/`graphics` declares `picture`).
- [ ] **Step 2: Run** `node --test packages/engine/test-design-rule-placements.ts`. Expected: fail.
- [ ] **Step 3: Implement.** Extract `pickVariant`'s choice into a function both the renderer and `usedComposition` call (one code
  path, so they cannot disagree). Do not change any render.
- [ ] **Step 4: Run** the focused test, `node --test packages/engine/test-design-look.ts packages/engine/test-design-look-render.ts`
  (one Chrome), `npm run typecheck`. Expected: pass, renders unchanged.
- [ ] **Step 5: Commit** `feat(engine): name the placement each picture is drawn in`

### Task 4: The company calendar (wave 1)

**Files:**
- Modify: `packages/ai/src/occasions.ts` (each occasion carries `catalogueId`, the entry id without the date; add
  `occurrencesOf(catalogueId, country, year)`), `packages/ai/test-occasions.ts`, `packages/ai/src/index.ts` (append exports)
- Create: `apps/web/src/server/services/calendar.ts`, `apps/web/src/server/routes/calendar.ts`, `apps/web/src/server/calendar.spec.ts`
- Modify: `apps/web/src/server/app.ts` (`app.route('/api/calendar', calendarRoutes(deps))`), `apps/web/README.md` (routes)

**Interfaces:**
- Consumes: Task 1 schema.
- Produces:

```ts
// services/calendar.ts
export function calendarFor(deps): {
  list(scope, range?: { from: string; to: string }): Promise<CalendarEntryView[]>;   // with resolved occurrences in range
  suggestions(scope, range): Promise<SuggestedOccasion[]>;   // occasionsFor(company country), each marked: boolean
  mark(scope, actor, catalogueId: string): Promise<CalendarEntry>;      // idempotent (unique companyId+catalogueId)
  addOwn(scope, actor, input: OwnEntryInput): Promise<CalendarEntry>;
  addFound(scope, actor, input: FoundEntryInput): Promise<CalendarEntry>;  // from findOccasions results
  update(scope, actor, id, patch): Promise<CalendarEntry>;
  remove(scope, actor, id): Promise<void>;   // also removes the id from every UsageRule.calendarEntryIds of the company, in one transaction
  days(scope, ids?: string[], years?: number[]): Promise<Map<string, CalendarDay>>;  // the checker's input (Task 2 shape)
};
```

  Routes: `GET /api/calendar?from&to`, `GET /api/calendar/suggestions?from&to`, `POST /api/calendar/mark`, `POST /api/calendar`,
  `PATCH /api/calendar/:id`, `DELETE /api/calendar/:id`. Read: every member; write: owner and admin. All audited (`calendar.mark`,
  `calendar.create`, `calendar.update`, `calendar.delete`). zod caps: name 80, note 300, leadDays 0–60, a range at most 400 days.

- [ ] **Step 1: Write failing tests.** `test-occasions.ts`: `occasionsFor` items carry `catalogueId`; `occurrencesOf('easter-sunday','GB',2027)`
  gives 2027's date. `calendar.spec.ts`: suggestions are not marked by default; mark twice gives one row; an own yearly entry resolves in
  2026 and 2027; removing an entry clears it from a rule's `calendarEntryIds` and nulls posts' `calendarEntryId`; an editor cannot write
  (403); a second company's entry id is 404 on read, patch and delete; a waiting company is refused (Stage 1 rule).
- [ ] **Step 2: Run** `node --test packages/ai/test-occasions.ts` and `npm test --workspace @qerr/web -- calendar`. Expected: fail.
- [ ] **Step 3: Implement** the service, routes and the `occasions.ts` additions.
- [ ] **Step 4: Run** the focused tests and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): let a company mark occasions on its own calendar`

### Task 5: Rules on vault items and compositions (wave 1)

**Files:**
- Create: `apps/web/src/server/services/rules.ts`, `apps/web/src/server/rules.spec.ts`
- Modify: `apps/web/src/server/services/vault.ts`, `routes/vault.ts` (create rows with their rule and default placements; fact fields;
  `PATCH /api/vault/:id/rule`), `services/vault-rules.ts` (staleness from the rule window), `services/looks.ts` (create a rule row
  with each own composition, copy rules when a look is copied, `PATCH /api/settings/looks/:slug/compositions/:id/rule`),
  `services/look-copy.ts`, `services/ai-vault.ts` (found facts created with a default rule), `vault.spec.ts`, `looks.spec.ts`
- Modify: `apps/web/README.md` (routes and fields)

**Interfaces:**
- Consumes: `rules.ts` (`validateUsageRule`, `defaultRule`, `defaultPlacements`, `validateFactFields`), Task 1 schema.
- Produces:

```ts
// services/rules.ts
export function rulesFor(deps): {
  setVaultRule(scope, actor, vaultItemId: string, rule: unknown): Promise<UsageRule>;          // owner/admin; audited rule.update {before, after}
  setCompositionRule(scope, actor, compositionId: string, rule: unknown): Promise<UsageRule>;
  setFactFields(scope, actor, vaultItemId: string, fields: unknown): Promise<VaultItem>;      // owner/admin/editor as vault edits today
  setPictureFields(scope, actor, vaultItemId: string, f: { placements?: unknown; topics?: unknown }): Promise<VaultItem>;
  world(scope, opts: { factIds?: string[]; pictureIds?: string[]; lookRef: string }): Promise<Omit<RuleWorld, 'uses' | 'calendar'>>;  // throws when a target has no rule row
};
```

  Calendar ids in a rule must be the company's own entries (checked in the same query). Rule writes are owner/admin only (the spec's
  "an owner or admin edits the rule"); fact and picture fields follow the existing vault edit roles. A rule or field edit that changes
  eligibility does **not** touch approved posts here; Task 8's checks refuse them at send.

- [ ] **Step 1: Write failing tests** (`rules.spec.ts`, plus cases in `vault.spec.ts`, `looks.spec.ts`): a new fact has a rule with gap
  30 and `when: 'always'`; a new photo has placements `main, background`, a cutout `element`; a new own composition has gap 0; a copied
  look copies its compositions' rules; a window rule makes a fact stale after `windowUntil`; an editor setting a rule gets 403; a rule
  naming another company's calendar entry is 400 with "not one of your calendar entries"; `PATCH` on another company's item is 404;
  `world()` throws for an item whose rule row was deleted by hand; every write leaves an audit row with before and after.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- rules vault looks`. Expected: fail.
- [ ] **Step 3: Implement.** Remove the last `validFrom`/`validUntil` reads from the vault routes and their zod schemas.
- [ ] **Step 4: Run** the focused tests and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): keep usage rules on facts, pictures and templates`

### Task 6: The AI is offered only eligible items and its posts are checked against the rules (wave 2)

**Files:**
- Modify: `packages/ai/src/draft.ts`, `postcheck.ts`, `vault.ts` (`forPrompt` carries `presentation`, `preferredKinds`, `priority`,
  `mustInclude`, `mustAvoid`, `openDays`), `context.ts`, `draft-tools.ts` (`search_facts` hides ineligible facts), `rewrite.ts`,
  `standalone.ts`, `prompts/draft.md` and `prompts/rewrite.md` (bump their version names), `packages/ai/test-ai.ts`,
  `packages/ai/test-draft-period.ts`
- Create: `packages/ai/test-draft-rules.ts`
- Modify: `docs/ai.md` ("Usage rules": what the model is shown and what the post check refuses)

**Interfaces:**
- Consumes: Task 2 (`checkPostRules`, `openDays`, `wordingProblems`), Task 3 (`pictureUses`, `usedComposition`), Task 1 types.
- Produces: `draftBatch` input gains `rules: { facts: RuleFact[]; pictures: RulePicture[]; templates: RuleTemplate[]; calendar:
  CalendarDay[]; calendarEntries: { id, name, kind, note }[]; uses: Use[] }` (required: a draft without it is a `config` error, so no
  caller drafts without rules). The post schema gains `calendarEntryId: string | null`. `checkPost` ctx gains `rules` and returns
  `post.calendarEntryId`. Facts with `priority: 'high'` are listed first.

  Offering: an item with no open day in the period (`openDays` empty and no occasion it could serve) is not sent; a sent item carries
  `usableOn` (its ranges, or "only for: <entry names>") and its network limits. Templates (own compositions whose rule refuses every
  day of the period) are removed from the look brief's variant list for the period; a variant open only on some days is listed with
  its days. The post check builds a `PlannedPost` from the drafted post (facts = `sources`, pictures from the design with
  `pictureUses`, template = `usedComposition` mapped to its composition id, texts = every network caption and `textFieldsOf`) and
  rejects with each refusal's reason (fed back to the model as other reasons are). Accepted posts of the same draft are added to
  `world.uses` (with the draft's batch id) so later posts respect gaps, counts and `maxPerBatch` against them.

- [ ] **Step 1: Write failing tests** in `test-draft-rules.ts` (fake provider, as `test-ai.ts` does): a fact used up is not in the
  request; a fact open only 1–10 of the period carries those days; a post citing it on day 20 is rejected with the gap reason, and the
  retry prompt contains that reason; a post missing `mustInclude` in its LinkedIn caption is rejected; a background-only picture used as
  the main picture is rejected; two posts of one draft citing a 30-day-gap fact 5 days apart: the second is rejected; an occasion-only
  template is offered only with its entry, and a post using it with `calendarEntryId: null` is rejected; `draftBatch` without `rules`
  throws a `config` error; `presentation` text appears only inside the JSON request, never in the system prompt.
- [ ] **Step 2: Run** `node --test packages/ai/test-draft-rules.ts`. Expected: fail.
- [ ] **Step 3: Implement.** Keep `unusableReason` (confirmation, staleness, rights) as is; rules come on top. Update existing tests'
  inputs to pass an empty-rules world built with `defaultRule` (no assertion is loosened).
- [ ] **Step 4: Run** `npm test --workspace @qerr/ai` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(ai): offer only eligible items and refuse posts that break a usage rule`

### Task 7: Offering and the post check agree (wave 3)

**Files:**
- Create: `packages/ai/test-rules-agreement.ts`

- [ ] **Step 1: Write the test.** A seeded pseudo-random generator (fixed seeds, no dependency) builds 200 worlds (facts, pictures,
  templates with random rules, a calendar, uses) and, for every day of a 60-day period and every item, asserts
  `openDays(...)` contains the day ⇔ `itemOpenOn(...)` is null ⇔ a one-item `PlannedPost` on that day passes `checkPostRules`
  (wording off). On failure, print the seed and the minimal world.
- [ ] **Step 2: Run** `node --test packages/ai/test-rules-agreement.ts`. Fix any disagreement in `eligibility.ts` (the checker is the
  truth; `openDays` must be derived from it, not re-implemented).
- [ ] **Step 3: Run** `npm test --workspace @qerr/ai` and `npm run typecheck`. Expected: pass.
- [ ] **Step 4: Commit** `test(ai): prove the offer and the post check agree on usage rules`

### Task 8: The app enforces the rules at approval, render and before every send (wave 2)

**Files:**
- Create: `apps/web/src/server/services/usage-history.ts`, `apps/web/src/server/services/post-rules.ts`,
  `apps/web/src/server/usage-history.spec.ts`, `apps/web/src/server/rules-approval.spec.ts`
- Modify: `services/approval.ts` (`approvalReport` adds rule blockers), `services/posts.ts` (`approvePost` in a transaction with
  `pg_advisory_xact_lock(hashtext(companyId))`; `patchPost` accepts `calendarEntryId`), `services/schedule.ts` (no change in logic: it
  already turns approval blockers into "Approval no longer holds"; add a test), `services/render.ts` / the `render-post` job handler
  (refuse design-bound rules before drawing), `review.spec.ts`, `schedule.spec.ts`, `render.spec.ts`
- Modify: `apps/web/README.md` (approval and send refusals), `docs/ai.md` (where rules are enforced)

**Interfaces:**
- Consumes: Task 2 (`checkPostRules`), Task 3 (`pictureUses`, `usedComposition`), Task 4 (`calendar.days`), Task 5 (`rules.world`).
- Produces:

```ts
// usage-history.ts: counted uses, derived from posts every call, never stored
export async function usesFor(deps, scope, opts: { factIds: string[]; pictureIds: string[]; templateRefs: string[]; excludePostId?: string }): Promise<Use[]>;
// counted: status 'approved', or any delivery whose state reached Buffer or is 'unknown' (delivery-state.ts decides), status 'removed' included then
// post-rules.ts: one place that turns a stored post into the checker's input and runs it
export async function plannedPostOf(deps, scope, post: PostWithBatch): Promise<PlannedPost>;
export async function ruleProblems(deps, scope, post: PostWithBatch, opts?: { only?: 'design' }): Promise<string[]>;
```

  `plannedPostOf`: networks from `itemsForPosts` (the networks the post will really go to), facts = `post.sources`, pictures =
  `photosOfDesign` + graphics + gallery + avatar with `pictureUses` placements, template = `usedComposition` → the active own look's
  composition id (the same order the materialised pack lists them; reuse that function, do not re-sort), texts = every network's caption
  and the image text. A file uploaded straight to a post (no vault item) carries no rule. A post's `calendarEntryId` must be the
  company's (404 otherwise in `patchPost`).

- [ ] **Step 1: Write failing tests.**
  - `usage-history.spec.ts`: approved counts; draft does not; removed with a Buffer delivery counts; un-approving releases; `unknown`
    counts; another company's posts never count.
  - `rules-approval.spec.ts`: approval refuses with the rule's reason (each of window, occasion, maxUses, gap both directions,
    maxPerBatch, network, placement, topic, mustInclude, mustAvoid — one case each, reusing Task 2's fixtures via the database); two
    concurrent approvals for a `maxUses: 1` fact approve exactly one; an approved post whose rule is then tightened is refused in
    `buildPlan` with "Approval no longer holds: …" for both draft and live modes, and its Buffer delivery is not touched; no route or
    role approves past it (owner included); a missing rule row refuses with a server error logged, not an approval.
  - `render.spec.ts`: a render of a design using a background-only picture as the main picture fails with the reason in `renderError`
    and draws nothing (no Chrome launched); a holiday-only template reached by variant fallback is refused.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- usage-history rules-approval review schedule render`. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the focused tests and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): refuse approval, render and send of posts that break a usage rule`

### Task 9: The draft job sends rules and stores the occasion (wave 3)

**Files:**
- Modify: `apps/web/src/server/services/ai-jobs.ts` (draft, rewrite and standalone jobs build `rules` from `rules.world`,
  `calendar.days`, `usesFor`; the draft's `occasions` come from the company's marked calendar entries in the period instead of the
  ad-hoc list; saved posts keep `calendarEntryId` when it is the company's), `routes/batches.ts` (`/ai-draft/occasions` returns marked
  entries and suggestions; `/ai-draft/occasions/web` results can be added to the calendar), `ai-jobs.spec.ts`, `period-occasions.spec.ts`
- Modify: `web/src/pages/batches/AiDraftSheet.tsx`, `PeriodOccasions.tsx`, `period-occasions.ts` (pick from the calendar; "add to
  calendar" for a found one), `web-period-occasions.spec.ts`

- [ ] **Step 1: Write failing tests.** `ai-jobs.spec.ts` (fake AI): the draft request contains only eligible facts; a drafted post with
  `calendarEntryId` of the company is saved with it, one of another company's is saved with null and a warning; the rewrite job passes
  the post's own id as `excludePostId`. `period-occasions.spec.ts`: the period's marked entries come back marked, suggestions unmarked.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- ai-jobs period-occasions web-period-occasions`. Expected: fail.
- [ ] **Step 3: Implement.** Remove the ad-hoc "own occasions" path that the calendar replaces (no compatibility branch).
- [ ] **Step 4: Run** the focused tests and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): draft from the company's rules and calendar`

### Task 10: Library rules and the post's occasion in the UI (wave 2)

**Files:**
- Create: `apps/web/web/src/pages/library/RuleEditor.tsx`, `apps/web/web/src/pages/library/rule-form.ts`, `apps/web/src/web-rule-form.spec.ts`
- Modify: `web/src/pages/library/LibraryItemPage.tsx` (a "How it may be used" section: when, max uses, gap, networks; facts:
  presentation, preferred kinds, must include, must avoid, priority; pictures: placements as three plain choices "Main picture",
  "Behind text", "Placed in a design", and topics), `LibraryTile.tsx` (a small "rules" badge: "once", "occasion only", "background
  only"), `web/src/pages/batches/PostPage.tsx` (occasion picker from the calendar; rule refusals shown as blockers in plain words),
  `web-library-forms.spec.tsx`
- Modify: `apps/web/README.md` (Library section)

**Interfaces:** consumes Task 5 routes and Task 4 `GET /api/calendar`. `rule-form.ts` is pure: `toForm(rule)`, `fromForm(form)` →
the API body; it refuses nothing itself (the server's `validateUsageRule` decides) but shows the server's problems next to fields.

- [ ] **Step 1: Write failing tests**: `web-rule-form.spec.ts` round-trips every rule shape through `toForm`/`fromForm`;
  `web-library-forms.spec.tsx`: an editor sees the rule read-only, an admin can edit; picking "Behind text" only sends
  `placements: ['background']`; a server problem shows next to its field.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- web-rule-form web-library-forms`. Expected: fail.
- [ ] **Step 3: Implement.** Plain words, no look/composition vocabulary on these pages.
- [ ] **Step 4: Run** the focused tests and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): show and edit usage rules in the library and a post's occasion`

### Task 11: The Calendar page and template rules in the UI (wave 2)

**Files:**
- Create: `apps/web/web/src/pages/Calendar.tsx`, `apps/web/web/src/pages/calendar/calendar-model.ts`, `apps/web/src/web-calendar.spec.ts`
- Modify: `web/src/App.tsx` and the nav (Calendar entry), the look settings composition panel (a "When to use this template" section
  reusing Task 10's `RuleEditor` with `maxPerBatch`; if Task 10 has not merged, build against its `rule-form.ts` interface and merge
  after it), `web-nav.spec.ts`
- Modify: `apps/web/README.md` (Calendar page)

- [ ] **Step 1: Write failing tests**: `web-calendar.spec.ts` groups suggestions by month, marks and unmarks, validates an own entry's
  range and yearly flag in the model; `web-nav.spec.ts` lists Calendar for every member and hides its write buttons from editors.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- web-calendar web-nav`. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the focused tests and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): add the company calendar and template usage rules`

### Task 12: Docs, AGENTS.md and the full suite (wave 3, last)

**Files:**
- Modify: `docs/ai.md`, `docs/design.md`, `docs/batch-format.md` (a post's `calendarEntryId` is app-only, not a batch file field —
  say so), `README.md` (the rules layer in one section), `apps/web/README.md`
- Modify: `AGENTS.md` rule 4 — **only with the owner's approval in the conversation**: add "Never get past a usage rule by hand: change
  the rule in the app (audited) and have the post checked again; never edit rule rows, posts' dates or deliveries in the database to make
  a post pass." If the owner has not approved, list the proposed sentence in the report instead.

- [ ] **Step 1: Check the docs against the code**: every route, field and refusal added in Tasks 1–11 is described once; `grep -rn
  "validFrom\|validUntil" docs README.md apps/web/README.md` prints nothing.
- [ ] **Step 2: Run** `npm test` and `npm run typecheck` on the integrated branch. Expected: pass. Render one post per shipped look with
  `brands/demo` (one Chrome) and look at each image: unchanged by this stage.
- [ ] **Step 3: Commit** `docs: describe usage rules and the company calendar`
