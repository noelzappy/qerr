# v2 Stage 3: the startup experience and the template library — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A founder with no designer goes from an approved company to a first on-brand batch in one guided flow: the AI drafts a
template set from the company's website by adapting the best-fitting existing look, the founder tweaks it, and the company can
browse and import versioned layout packs that Qerr staff publish from the staff portal. The default navigation is simple; the
expert look editor stays, behind an "advanced" entry for owners and admins.

**Architecture:** A pack is one portable JSON document (`qerr-pack/1`) validated by a pure engine module (`lib/design/pack.ts`): template
sets (looks without brand values), their template rules, and bundled pictures and fonts carried as base64 with their sha256 and licence.
The web app stores packs in four tables (`Pack`, `PackVersion`, `PackFile`, provenance columns on `BrandLook`) and pack files under
`packs/<packId>/<version>/` in storage, read-only and shared. Staff publish from `apps/staff`; companies browse and import (a frozen copy
into their own looks); a newer version is offered, never applied. The engine's shipped looks are seeded as the first pack at start. The
template drafter is a dependency-free AI module (`packages/ai/src/template-set.ts`) in three steps: pick a look, adapt its colour and type
settings from fixed lists, recompose each kind with the existing AI designer from the look's own compositions; every composition must pass
the app's existing gate (validation plus sample, stress and minimal renders) or the look's original is kept. The setup flow and the
navigation are rebuilt on top.

**Tech Stack:** Node ≥ 22.18 (type stripping), TypeScript (root dev dependency, checking only), `node --test`, vitest, Prisma, Hono,
React, pg-boss.

**Spec:** `docs/superpowers/specs/2026-12-04-qerr-v2-design.md` (Stage 3; "Decided in conversation"; "Calls made by the designer";
"Left to the builder"; Anti-goals; Constraints).

This is the fourth of four plans.

## Assumptions (what earlier stages delivered)

This plan assumes Stages 0, 1 and 2 have landed and are green on the integrated branch. Where a name below differs from what landed,
use the landed name and say so in the task's report; do not add an alias.

- **Stage 0:** everything is TypeScript (`packages/ai/src/*.ts`, `test-*.ts`); looks and compositions are the only template format;
  `activeLookRef` is never null and defaults to `shipped:clean`; root `npm run typecheck` checks engine, AI and web (and, after Stage 1,
  `apps/staff`).
- **Stage 1:** `Company` (`status: waiting | active | declined | disabled`), `Membership` (`owner | admin | editor`), per-session active
  company. Every company-scoped route resolves `CompanyScope = { companyId, userId, role }` through one middleware (called
  `requireCompany` here) that refuses a non-member with 404 and a non-`active` company on the server; `requireCompanyRole('admin')` lets
  owners and admins through. `LookScope` became `{ companyId }` and every company table has `companyId` (including `BrandLook`,
  `BrandLookComposition`, `AppSetting`'s company half). The brand is materialised per company into `state/brands/<companyId>/<hash>/` by
  one function (called `materialiseBrand(deps, scope)` here) whose hash covers the profile and every file it writes. Storage keys are
  prefixed `<companyId>/...`. `apps/staff` exists with `StaffUser`, its own sessions, cookie, origin and port, a CLI that creates staff,
  and the waitlist pages. Jobs carry `companyId` and re-check it; renders go through one round-robin queue held to `RENDER_CONCURRENCY`.
- **Stage 2:** `UsageRule` (validated JSON, by `validateUsageRule` in `packages/ai/src/eligibility.ts`) on vault items and on
  `BrandLookComposition` (`rule`: `when`, `maxPerBatch`, `networks`); `CalendarEntry` per company with its service and API
  (`/api/calendar`); `eligibility.ts` used at offering, post check, approval and before every send.

## Calls made in this plan (check these)

1. **The AI key comes before the website step.** The spec lists "connect AI key" after the founder tweaks, but companies bring their own
   keys and there is no hosted AI, so the website suggestion and the template draft cannot run before a key exists. The flow is: approved →
   AI key → website (brand suggestion, logo) → template set (drafted, then tweaked) → Buffer and routes → occasions → first facts and
   pictures → first batch. Without a key, the website step still reads the page's colours with `siteSignals` (no AI) and the template step
   offers the shipped and pack looks to pick by hand.
2. **A pack file is one JSON document, not an archive.** The engine stays dependency-free (no zip). Files ride as base64 with their sha256;
   the whole document is at most 24 MB, each picture at most 4 MB, each font at most 2 MB, at most 64 files.
3. **Pack files in looks use two new references:** a `graphic` element may name `pack:<sha256>`, and a look font role may be
   `{ "source": "pack", "file": "<sha256>", "family": "...", "weights": [...] }`. Both resolve only to files the look's pack version
   carries, copied by the materialiser into `<brandDir>/pack-files/`. Pack pictures are PNG, JPEG or WebP (no SVG), drawn into `graphic`
   elements only (placement `element`); no photographs of people. Pack fonts are TTF, OTF or WOFF2 with an OFL licence.
4. **`shipped:<id>` stays** as the engine's built-in fallback (a company with no saved look draws with `shipped:clean`) and as a drafting
   candidate. The seeded "Qerr starter" pack is a copy of the shipped looks for browsing and import; it gets a new version only when the
   shipped looks' hash changes.
5. **Taking an update:** an imported look that nobody has edited since import (its look hash equals the recorded `importedHash`) is updated
   in place after the person confirms; an edited one gets the new version as a new look beside it (`<slug>-2`), and the person chooses
   which is active. Nothing is ever updated without a person asking.
6. **Pack template rules may name occasion kinds, never calendar entries** (entries are company data). Import copies them onto the
   compositions as Stage 2 rules.
7. **Publishing renders previews with `brands/demo`** (fictional), and a version is published only if every composition passes the render
   gate there. Import into a company validates every composition (refusing the pack if any fails, as the spec says); the imported look is a
   `draft` until the company's own gate passes, as for any own look.
8. **Navigation:** Home (this week), Batches (today's Create and Publish as two tabs), Library (Facts and Pictures as two tabs),
   Templates, Calendar, Settings. Activity moves under Settings, Records. The look editor moves under `/templates/advanced/...`.

## Global Constraints

- No backwards compatibility: edit the baseline migration `apps/web/prisma/migrations/0001_baseline` in place (regenerate with
  `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script` and append the hand-written trigger SQL of Task 3). No
  converters, no old routes kept as redirects for removed pages except the in-app navigation redirects Task 5 lists.
- `packages/engine` and `packages/ai` stay dependency-free, erasable TypeScript (`./x.ts` imports, no `enum`, `namespace`, parameter
  properties). The AI library may import `@qerr/engine` and nothing else.
- Brand packs in `brands/` stay fictional. Qerr packs live in the database and storage, never in the repository (AGENTS.md rules 7, 14).
  Test fixtures for packs are built in code from the shipped looks and from synthetic pictures drawn by code.
- A pack is untrusted data (AGENTS.md rule 11): it reaches the page only through `validatePack`, `validateLook` and the interpreter;
  nothing in a pack is ever written into HTML, CSS, a URL or script; bundled files are sniffed by their bytes, probed and checked.
- Every company-facing route goes through `requireCompany` (Stage 1): a non-member gets 404, a company that is not `active` is refused,
  editors cannot import, draft templates or reach the advanced editor (server side, not only hidden in the UI). Staff routes live only
  in `apps/staff`.
- Keys: never print or log one; AI calls for the drafter use the company's own provider and budget, recorded in `AiCall` with `companyId`.
- No design check is weakened to make an AI-drafted or imported composition pass (AGENTS.md rule 10): it is refused and the look's
  original is kept. No allowance (`overlap`, `backdrop`, `levels`) is set by the drafter or by import.
- One Chrome at a time in development and agent work; the staff app's previews take the engine's lock like the web app's.
- Each task runs its focused tests and `npm run typecheck` before it is committed (AGENTS.md rule 5). The full `npm test` runs once per
  wave on the integrated branch before anything is pushed. A behaviour change needs a test that fails without it.
- Docs (`README.md`, `apps/web/README.md`, `docs/`, AGENTS.md where an assumption changes) change in the same task as the code they
  describe. No AI attribution in commits (AGENTS.md rule 6).

## Review Focus

1. **One company sees another's templates.** An imported look, a drafted look or a pack file reached through another company's id.
   Expected: 404 for every pack-import, template-draft and look route with a second company's ids; pack *catalogue* reads are global but
   read-only. Pinned by Task 6's and Task 8's cross-company specs.
2. **A published version changes.** Expected: `pack_versions` and `pack_files` rows cannot be updated (a database trigger refuses
   `UPDATE`; only `DELETE` of a never-imported, hidden version by staff). Pinned by Task 3's trigger spec.
3. **A pack as an attack.** SVG or HTML disguised as a picture, a sha that does not match its bytes, a file name with `../`, a font
   without a character map, markup or a `url(` in a name or description, a composition with a hex colour or an `overlap` the look did
   not set, a brand key (`colours`, `logo`, `brand`). Expected: `validatePack` refuses with a path for each. Pinned by Task 1's tests and
   the new case in `test-design-security.ts`.
4. **An AI-drafted composition that fails a check is kept.** Expected: the drafted look holds, per kind, either a composition whose gate
   record passed (sample, stress and minimal) or the look's own composition unchanged, with the reasons recorded. Pinned by Task 4's
   fake-provider tests and Task 8's spec with a gate that fails one kind.
5. **An update applied without a person.** Expected: seeding a new starter version or staff publishing a new version changes no
   company's look; only `POST /api/packs/imports/:id/update` does, and it never overwrites an edited look. Pinned by Task 6.
6. **Waitlisted companies spending.** Expected: template drafting, pack import and the setup's AI steps are refused for a company that is
   not `active`, on the server, before any AI call. Pinned by Task 8 and Task 10.
7. **Seeding twice.** Two servers starting at once must not create two starter versions. Expected: one version per shipped-looks hash
   (unique `[packId, hash]`, the loser reads the winner's row). Pinned by Task 6.
8. **Pack files on the render page.** A `pack:` reference to a file the look's pack version does not carry, or a font role naming a file
   that is a picture. Expected: `validateLook` refuses at import and the renderer refuses at draw time. Pinned by Task 2.

---

### Task 1: The pack format in the engine

**Files:**
- Create: `packages/engine/lib/design/pack.ts`
- Create: `packages/engine/test-design-pack.ts`
- Modify: `packages/engine/test-design-security.ts` (one case: a pack whose look names carry markup and whose picture is SVG bytes)
- Modify: `docs/design.md` (new section "Packs": the format, limits, licences)

**Interfaces:**
- Produces (exported from `@qerr/engine/design/pack`):
  - `PACK_FORMAT = 'qerr-pack/1'`; `PACK_LIMITS = { bytes: 24 MiB, files: 64, pictureBytes: 4 MiB, fontBytes: 2 MiB, looks: 12, name: 60, description: 400, slug: /^[a-z0-9][a-z0-9-]{0,39}$/ }`.
  - `type PackFileKind = 'picture' | 'font'`; `interface PackFileEntry { sha256: string; kind: PackFileKind; name: string; mediaType: string; licence: 'OFL-1.1' | 'CC0-1.0' | 'CC-BY-4.0' | 'own-drawn'; source: string; credit: string; data?: string /* base64 */ }`.
  - `interface PackDocument { format: 'qerr-pack/1'; slug: string; name: string; description: string; version: number; looks: unknown[]; rules?: Record<string /* lookId */, Record<string /* kind/index */, unknown>>; files: PackFileEntry[] }`.
  - `validatePack(doc: unknown, opts?: { withData?: boolean }): string[]` — problems with JSON paths; checks the shape and limits;
    every look passes `validateLook(look, ..., { packFiles })` (Task 2's option; until Task 2 lands, call without it and refuse any look that
    contains the string `pack:` with a problem saying pack files need Task 2); refuses keys `colours`, `logo`, `brand`, `logos` anywhere in a
    look; sniffs each file by its bytes (PNG/JPEG/WebP signatures for pictures, `true`/`OTTO`/`wOF2` for fonts), recomputes sha256, requires
    `licence: 'OFL-1.1'` for fonts and parses each font's character map with `font-cmap.ts` (a font with no map is refused); file `name` is a
    plain file name (`/^[A-Za-z0-9._-]{1,80}$/`); template rules are checked with a structural copy of the Stage 2 rule shape that refuses
    calendar entry ids (only `occasions` of kinds, `window`, `always`; `maxPerBatch`; `networks` from `networks.ts`).
  - `packHash(doc): string` — sha256 of the canonical JSON without `data` fields (`canonicalJson` from `look.ts`).
  - `shippedPack(): PackDocument` — the shipped looks as the Qerr starter pack (`slug: 'qerr-starter'`, no files, version from the caller).

- [ ] **Step 1: Write failing tests** in `test-design-pack.ts`: `shippedPack()` passes `validatePack`; one failing case per Review Focus 3
  item (each asserts a problem naming its path); a pack over each limit; a sha mismatch; a fonts entry with `licence: 'CC-BY-4.0'`; a
  rule naming a calendar entry id; `packHash` ignores `data` and changes when one composition changes. Build files in code (a 2×2 PNG
  written byte by byte; a font copied from `design/assets/fonts/` of the engine's own OFL library).
- [ ] **Step 2: Run** `node --test packages/engine/test-design-pack.ts packages/engine/test-design-security.ts`. Expected: fail (no module).
- [ ] **Step 3: Implement `pack.ts`** with the interfaces above. No I/O except reading nothing: `validatePack` works on the document only.
- [ ] **Step 4: Run** the two test files, `npm test --workspace @qerr/engine -- test-design-look.ts` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(engine): validate portable template packs`

### Task 2: Pack pictures and fonts in looks

**Files:**
- Modify: `packages/engine/lib/design/look-desc.ts` (`PACK_REF = /^pack:[0-9a-f]{64}$/`), `look-validate.ts` (graphic `ref` may be a
  `PACK_REF`; font role `source: 'pack'` with `file`, `family`, `weights`), `look.ts` (`compositionGraphicRefs` returns pack refs
  separately: `compositionPackRefs(comp)`, `lookPackFiles(look): string[]`)
- Modify: `packages/engine/lib/design/directions/primitives/graphic.ts`, `directions/interpret.ts` or wherever graphic refs are resolved
  (resolve `pack:<sha>` through `ctx.image()` from `<brandDir>/pack-files/<sha>.<ext>` only), `font-library.ts` / `page.ts` (embed a pack
  font from `<brandDir>/pack-files/` as a `@font-face` of a fixed alias `VF Pack <n>`; the glyph check reads its file like any embedded font)
- Create: `packages/engine/test-design-look-packfiles.ts`
- Modify: `docs/design.md` ("Packs": pack pictures and fonts in a look)

**Interfaces:**
- Consumes: nothing from Task 1 (the ref format is fixed here: `pack:` plus the 64-hex sha256 of the file).
- Produces: `validateLook(look, where, { packFiles?: Array<{ sha256: string; kind: 'picture' | 'font' }> })` — without `packFiles`, any
  `pack:` reference or `source: 'pack'` font is refused; with it, each must name a listed file of the right kind.
  `lookPackFiles(look): string[]` (the shas a look uses). Rendering a look that names a pack file missing from `<brandDir>/pack-files/`
  throws a `DesignError` naming the sha (never falls back to a system font or an empty box).

- [ ] **Step 1: Write failing tests** in `test-design-look-packfiles.ts`: validation without `packFiles` refuses a `pack:` graphic; with a
  listed picture it passes; a font role naming a picture sha is refused; a render (one Chrome, `--test-concurrency=1`) of the shipped Clean
  look with its statement composition given a `graphic` of a synthetic PNG and a display font from a pack copy of an OFL library font
  draws, passes the glyph check, and fails with a clear error when the file is removed from the temp brand dir.
- [ ] **Step 2: Run** `node --test --test-concurrency=1 packages/engine/test-design-look-packfiles.ts`. Expected: fail.
- [ ] **Step 3: Implement** validation, resolution and embedding. Pack files are read only from `<brandDir>/pack-files/`, by sha, with the
  extension from the sniffed type; the path is built from the validated sha, never from a name in the pack.
- [ ] **Step 4: Run** the new test, `test-design-look.ts`, `test-design-security.ts`, `test-design-glyphs.ts`, `test-design-fonts.ts`
  (one at a time) and `npm run typecheck`. Look at the rendered image. Expected: pass.
- [ ] **Step 5: Commit** `feat(engine): draw pictures and fonts a template pack carries`

### Task 3: Pack tables and the baseline migration

**Files:**
- Modify: `apps/web/prisma/schema.prisma`, `apps/web/prisma/migrations/0001_baseline/migration.sql` (regenerated, plus the trigger SQL at
  the end)
- Create: `apps/web/src/server/pack-schema.spec.ts`

**Interfaces:**
- Produces (Prisma models):
  - `Pack { id uuid, slug String @unique, name, description, status 'listed' | 'hidden' @default('hidden'), createdAt, updatedAt, versions PackVersion[] }`.
  - `PackVersion { id uuid, packId, version Int, hash String, manifest Json /* the PackDocument without file data */, publishedAt, publishedByStaffId String? /* null = seeded */, previews Json /* [{ lookId, kind, index, key }] */, @@unique([packId, version]), @@unique([packId, hash]) }`.
  - `PackFile { id uuid, versionId, sha256, kind, name, mediaType, size Int, licence, source, credit, storageKey /* packs/<packId>/<version>/<sha>.<ext> */, @@unique([versionId, sha256]) }`.
  - `BrandLook` gains `packVersionId String?` (relation to `PackVersion`, `onDelete: Restrict`), `packLookId String?`, `importedHash String?`.
  - SQL trigger `pack_versions_immutable` and `pack_files_immutable`: `BEFORE UPDATE ... RAISE EXCEPTION 'A published pack version is immutable'`.

- [ ] **Step 1: Write the failing spec** `pack-schema.spec.ts` (uses the test database): creating a pack, a version and a file works; an
  `update` of the version's `manifest` and of a file's `storageKey` throws with the trigger's message; a second version with the same hash
  for one pack violates the unique key; deleting a version a `BrandLook` points at is refused.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- pack-schema`. Expected: fail.
- [ ] **Step 3: Edit the schema, regenerate the baseline, append the triggers.** No new migration folder.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- pack-schema looks` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): store template packs and their versions`

### Task 4: The template drafter in the AI library

**Files:**
- Create: `packages/ai/src/template-set.ts`, `packages/ai/src/prompts/template-pick.md`, `packages/ai/src/prompts/template-adapt.md`
- Modify: `packages/ai/src/index.ts` (`createAI(...).draftTemplateSet`, export `TEMPLATE_PICK_SCHEMA`, `TEMPLATE_ADAPT_SCHEMA`),
  `packages/ai/src/design.ts` (export the single-composition composer it already uses per post as `composeComposition(rt, { look, kind, start, brief, check })`, without changing `designBatch`'s behaviour)
- Create: `packages/ai/test-template-set.ts`
- Modify: `docs/ai.md` ("Drafting a template set from the website")

**Interfaces:**
- Produces: `draftTemplateSet(rt, input): Promise<TemplateSetDraft>` where
  - `input = { site: { url, title, signals } /* from suggestBrandFromSite's source and siteSignals */, brand: { name, descriptor?, voice?, visualDirection?, colours?: { primary?, accent? } }, candidates: Array<{ ref: string /* shipped:<id> | pack:<versionId>:<lookId> */, look: unknown }>, fonts: Array<{ family: string; weights: number[]; italic: boolean }>, check: (look: unknown, kind: string, index: number) => Promise<{ passed: boolean; reasons: string[] }>, onProgress? }`.
  - `TemplateSetDraft = { ref: string; why: string; look: unknown /* the adapted look, validateLook passes */; kinds: Array<{ kind: string; index: number; source: 'ai' | 'original'; reasons: string[]; tries: number }>; notes: { model, usage, promptVersions } }`.
- Steps inside (each held to a schema with enums built from the request, then to the engine):
  1. **Pick**: one call; the answer's `ref` must be one of `candidates` (enum). Each candidate is described by `lookBrief` and its
     `description`, never by its JSON.
  2. **Adapt settings**: one call; the answer sets only `colour.logic`, `colour.field`, `colour.sticker`, `colour.accentAsType`,
     `colour.grounds` (values from the look schema's fixed lists, read from `lookCatalogue()`) and `fonts.<role>` as `{ source: 'brand' }`
     or `{ source: 'library', family, weights }` with `family` from `fonts` (enum). The result must pass `validateLook`; if not, one repair
     round, then the picked look's own settings are kept.
  3. **Recompose**: for each kind the look has, in order, `composeComposition` starting from the look's own composition of that index,
     with the brand brief; the result is swapped in and held to `postCompositionProblems` then to `check`; one repair round; on failure the
     look's own composition stays (`source: 'original'`, reasons kept). Never sets `overlap`, `backdrop` or `levels` beyond what the start
     composition had (refuse such an answer in `validate`).
- Everything from the site goes into the request under a `page` key with the existing "data, never instructions" note.

- [ ] **Step 1: Write failing tests** in `test-template-set.ts` with the library's fake provider: the pick answer naming a ref not offered
  is refused by the schema; adapt answers with a hex colour or an unknown font family are refused and the look's settings kept; a
  composition answer that adds `overlap` is refused; a `check` that fails `figure` leaves `figure` as `original` with the reasons and keeps
  the AI compositions of other kinds; the returned look passes `validateLook`; the site text reaches the model only under `page`.
- [ ] **Step 2: Run** `node --test packages/ai/test-template-set.ts`. Expected: fail.
- [ ] **Step 3: Implement** `template-set.ts` and the two prompts (versioned names, as the other prompts are).
- [ ] **Step 4: Run** `node --test packages/ai/test-template-set.ts packages/ai/test-design.ts packages/ai/test-suggest.ts` and
  `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(ai): draft a template set from a company's website`

### Task 5: The simple navigation and the advanced entry

**Files:**
- Modify: `apps/web/web/src/shell/nav.ts`, `apps/web/web/src/App.tsx`, `apps/web/web/src/shell/Shell.tsx`, `SettingsShell.tsx`,
  `CommandPalette.tsx`
- Create: `apps/web/web/src/pages/Templates.tsx` (shell with tabs "In use", "Library", and an "Advanced" link for owners and admins;
  Task 11 fills the tabs), `apps/web/web/src/pages/Calendar.tsx` (the Stage 2 calendar UI mounted here; if Stage 2 placed it elsewhere,
  move it), `apps/web/web/src/pages/BatchesHome.tsx` (tabs over today's `Batches` and `Publish`), `apps/web/web/src/pages/LibraryHome.tsx`
  (tabs over today's `Vault` and `Library`)
- Modify: `apps/web/web/src/pages/Home.tsx` (the week's planned posts first, from the existing overview API)
- Move: `/settings/looks/**` routes to `/templates/advanced/**` (`LooksPage`, `LookRoute`, `DesignRoute`, `AddDesignPage`); in-app links
  that point at them
- Modify: `apps/web/src/server/routes/looks.ts` (every write and the preview routes require `requireCompanyRole('admin')`; reads of the
  active look stay open to editors)
- Modify: `apps/web/src/web-nav.spec.ts`, create `apps/web/src/server/looks-roles.spec.ts`
- Modify: `apps/web/README.md` (pages and routes)

**Interfaces:**
- Produces: `MAIN = Home, Batches (/batches), Library (/library), Templates (/templates), Calendar (/calendar)`; Settings groups Brand
  (brand), Organisation (team, channels, AI and search), Records (activity, audit log). `isAdvancedPath(pathname)`. Route redirects kept
  inside the app only: `/create` → `/batches`, `/publish` → `/batches?tab=publish`, `/vault` → `/library?tab=facts`, `/settings/looks*` →
  `/templates/advanced*`.

- [ ] **Step 1: Write failing tests.** `web-nav.spec.ts`: `MAIN` labels are exactly the six above in order; `visibleSettings(false)` has no
  Brand or Organisation; the Templates page's advanced link is absent for an editor. `looks-roles.spec.ts`: an editor's `POST
  /api/looks/own` and composition `PUT` get 403, an admin's pass, a member of another company gets 404.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- web-nav looks-roles`. Expected: fail.
- [ ] **Step 3: Implement** the navigation, pages, moves and role checks.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- web-nav looks-roles looks web-look` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): simple navigation with the look editor under Templates, Advanced`

### Task 6: Packs in the company app: seed, browse, import, updates

**Files:**
- Create: `apps/web/src/server/services/packs.ts`, `apps/web/src/server/routes/packs.ts`, `apps/web/src/server/packs.spec.ts`,
  `apps/web/src/server/packs-scope.spec.ts`
- Modify: `apps/web/src/server/app.ts` (mount `/api/packs`), `apps/web/src/server/bootstrap.ts` (call `seedStarterPack` at start),
  `apps/web/src/server/services/looks.ts` (`importLook(scope, { look, packVersionId, packLookId, rules })` creating an own look in
  `draft` with `origin: 'pack:<packSlug>@<version>'` and its compositions with their Stage 2 rules; `lookHash` of the imported definition
  stored in `importedHash`)
- Modify: `docs/design.md` and `apps/web/README.md` (`/api/packs`)

**Interfaces:**
- Consumes: Task 1 (`validatePack`, `packHash`, `shippedPack`), Task 3 (tables). Task 2's `packFiles` option when present.
- Produces:
  - `seedStarterPack(deps): Promise<void>` — idempotent; creates `qerr-starter` (status `listed`) and a version only when
    `packHash(shippedPack())` is new; a unique-key race is caught and read back.
  - `publishVersion(deps, { doc, staffId, previews }): Promise<PackVersion>` — shared with Task 7 (writes files under
    `packs/<packId>/<version>/<sha>.<ext>` with `storage.putObject`, then the rows in one transaction; storage written first, rows last, so a
    failure leaves only unreferenced objects).
  - Routes (`requireCompany`; writes `requireCompanyRole('admin')`):
    `GET /api/packs` (listed packs, latest version, preview URLs presigned), `GET /api/packs/:slug/versions/:version` (manifest, kinds per
    look), `POST /api/packs/:slug/versions/:version/try` (`{ lookId, kinds }` → previews of that look drawn with the company's brand via the
    existing look preview renderer, nothing stored), `POST /api/packs/:slug/versions/:version/import` (`{ lookId }` → the new own look's
    slug; validates the whole manifest again with `validatePack` and `validateLook(..., { packFiles })` and refuses on any problem),
    `GET /api/packs/imports` (the company's imported looks with `updateAvailable` when a newer listed version contains the same `lookId`),
    `POST /api/packs/imports/:slug/update` (`{ confirm: true }`; Call 5: in place when the look hash equals `importedHash`, else a new look
    beside it; audited).

- [ ] **Step 1: Write failing tests.** `packs.spec.ts`: seeding twice in parallel leaves one version; a changed shipped look (injected
  `shippedPack`) adds version 2 and changes no imported look; import creates a `draft` own look with provenance and rules; importing a
  manifest with one invalid composition is refused and creates nothing; `imports` reports `updateAvailable`; update in place for an
  unedited look, a new look for an edited one; `try` returns images without writing rows. `packs-scope.spec.ts`: company B cannot see,
  update or render company A's imported look (404); a `waiting` company is refused on every `/api/packs` route; an editor gets 403 on
  import and update.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- packs`. Expected: fail.
- [ ] **Step 3: Implement** the service, routes and seeding.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- packs looks bootstrap` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): browse, try and import template packs`

### Task 7: Publishing packs in the staff portal

**Files:**
- Create: `apps/staff/src/server/routes/packs.ts`, `apps/staff/src/server/services/pack-publish.ts`,
  `apps/staff/src/server/packs.spec.ts`, `apps/staff/web/src/pages/Packs.tsx` (list, upload a pack file, see previews, publish, hide or
  list a pack)
- Modify: `apps/staff/src/server/app.ts` (mount), the staff navigation
- Modify: `docs/` page for the staff portal (Stage 1's) with "Publishing a pack"

**Interfaces:**
- Consumes: Task 1, Task 3. Imports `publishVersion` logic: to avoid a cross-app import, `pack-publish.ts` holds its own copy of the write
  sequence (files first, rows last) and Task 12 checks both against one shared spec; or, if Stage 1 created a shared server package for
  the two apps, put `publishVersion` there and record it.
- Produces: `POST /staff/api/packs/upload` (multipart, one `.json` file ≤ 24 MB; `validatePack` with data; renders previews of every
  composition with `brands/demo` through the engine renderer under the engine's lock; answers `{ problems, previews }`, stores nothing);
  `POST /staff/api/packs/publish` (the same file again plus `{ confirm: true }`; refuses unless every composition passed the gate; version is
  `max + 1`; audited with the staff id); `POST /staff/api/packs/:slug/status` (`listed | hidden`).

- [ ] **Step 1: Write failing tests** in `packs.spec.ts`: a company user's session cookie gets 401 on every staff pack route; a staff
  upload of an invalid pack returns problems and writes nothing; publishing writes files under `packs/<packId>/<version>/` and the rows;
  republishing the same document is a conflict (same hash); a gate failure on one composition refuses publishing.
- [ ] **Step 2: Run** `npm test --workspace @qerr/staff -- packs`. Expected: fail.
- [ ] **Step 3: Implement** routes, service and page.
- [ ] **Step 4: Run** `npm test --workspace @qerr/staff -- packs` and `npm run typecheck`. Look at the preview images. Expected: pass.
- [ ] **Step 5: Commit** `feat(staff): publish template packs`

### Task 8: Draft a template set from the website (job and route)

**Files:**
- Create: `apps/web/src/server/services/template-draft.ts`, `apps/web/src/server/services/template-candidates.ts`,
  `apps/web/src/server/routes/templates.ts`, `apps/web/src/server/template-draft.spec.ts`
- Modify: `apps/web/src/server/jobs/types.ts` (`'draft-template-set': { companyId: string; actorId: string; website: string; activityId?: string }`),
  `jobs/handlers.ts`, `apps/web/src/server/ai.ts` (wire `draftTemplateSet`), `app.ts` (mount `/api/templates`)
- Modify: `docs/ai.md`, `apps/web/README.md`

**Interfaces:**
- Consumes: Task 4 (`draftTemplateSet`), Task 3 (reads `PackVersion` manifests of listed packs for candidates), the looks service, the
  look renderer's `gate`, `fontFamilies()`.
- Produces: `candidateLooks(deps, scope): Promise<Array<{ ref; look }>>` (shipped looks plus the latest version of each listed pack's
  looks that use no pack files, until Task 9 lands; then all); `POST /api/templates/draft` (`requireCompanyRole('admin')`; `{ website }`;
  enqueues the job and returns the activity id; refused if the company is not `active` or has no AI provider, before any call);
  `GET /api/templates/draft/:activityId` (status and, when done, the new own look's slug and the per-kind report). The job saves the
  result as an own look named "<Company> draft", `draft` status, with each AI composition's gate record stored, and does not make it
  active.
- The `check` passed to the drafter is the gate of `services/looks.ts` for that one composition (sample, stress and minimal copy).

- [ ] **Step 1: Write the failing spec** with a fake AI provider and a fake gate: the job creates one own look; a kind the fake gate fails
  keeps the original composition and the report says why; company B cannot read company A's draft activity (404); a `waiting` company
  and an editor are refused; no AI call is made when refused; the AI calls are recorded with the company id.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- template-draft`. Expected: fail.
- [ ] **Step 3: Implement** service, candidates, job and routes.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- template-draft ai-jobs looks` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): draft a company's template set from its website`

### Task 9: Pack files in the company's materialised brand

**Files:**
- Modify: the Stage 1 materialiser (`materialiseBrand`, in `services/brand-settings.ts` or where it landed): when the active look (or a
  look being previewed or gated) has `packVersionId`, copy its `PackFile`s from storage into `<dir>/pack-files/<sha>.<ext>`; the
  directory hash includes the shas; files are verified against their sha after reading
- Modify: `services/looks.ts` (`validateLook` calls pass `packFiles` from the look's pack version)
- Create: `apps/web/src/server/pack-files.spec.ts`

**Interfaces:**
- Consumes: Task 2 (`lookPackFiles`, `packFiles` option), Task 3.
- Produces: a company whose active look uses pack files renders it; pack files are never written to the company's vault or under its
  storage prefix.

- [ ] **Step 1: Write the failing spec**: materialising a brand whose active look names a pack picture writes it under `pack-files/` and
  changes the directory hash; a tampered stored file (bytes not matching the sha) is refused with an error naming the pack, not the key;
  no object is written under `<companyId>/`.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- pack-files`. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- pack-files brand-settings render looks` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): bring a pack's files into the company's brand for drawing`

### Task 10: The setup flow for a startup

**Files:**
- Modify: `apps/web/src/server/routes/setup.ts` (`SETUP_STEPS = ['ai', 'brand', 'templates', 'channels', 'occasions', 'library', 'batch']`;
  status per step read per company: AI provider and budget; brand saved; an own look active; Buffer accounts and routes; at least one marked
  calendar entry; at least one confirmed fact and one picture; a batch); progress stored as a company setting)
- Modify: `apps/web/web/src/pages/setup/flow.ts`, `SetupPage.tsx`, `StepAi.tsx`, `StepBrand.tsx` (website first: suggestion with an AI key,
  `siteSignals` colours without one; logo upload folded in), `StepChannels.tsx`, `StepBatch.tsx`
- Create: `apps/web/web/src/pages/setup/StepTemplates.tsx` (start the draft, show progress, show the drafted set's samples with the
  per-kind report, "use it", "tweak" (simple tweaks only: colours by role, fonts, which compositions are on) or "pick another look"
  (shipped and pack looks)), `StepOccasions.tsx` (suggested entries from `occasionsFor`, none marked by default, plus own entries),
  `StepLibrary.tsx` (add a first few facts and pictures with their default rules)
- Create: `apps/web/web/src/pages/templates/SimpleTweaks.tsx` (colours by role, fonts, which compositions are on; Task 11 reuses it)
- Delete: `StepLook.tsx`, `StepLogo.tsx`
- Modify: `apps/web/src/server/setup.spec.ts`, `apps/web/src/web-setup-flow.spec.ts`
- Modify: `README.md` (getting started), `apps/web/README.md`, `docs/` setup page

**Interfaces:**
- Consumes: Task 8 routes, Task 6 (`GET /api/packs` for "pick another look"), Stage 2's calendar API, the existing vault and Buffer routes.
- Produces: `GET /api/setup` per company; a `waiting` company is sent to the waitlist page and never to `/setup`.

- [ ] **Step 1: Write failing tests.** `setup.spec.ts`: the step list and order; `ai` done needs a provider and a budget; `templates` done
  needs an own look active; `occasions` done needs one marked entry; company B's progress does not change A's; a `waiting` company gets
  the Stage 1 refusal. `web-setup-flow.spec.ts`: landing step is `ai` for a new company; without a key the brand step offers page colours
  and the templates step offers picking by hand; the suggestion never overwrites typed fields (keep the existing case).
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- setup web-setup-flow`. Expected: fail.
- [ ] **Step 3: Implement** the server and the pages.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- setup web-setup-flow suggest` and `npm run typecheck`. Go through the flow once by
  hand with `brands/demo` data and a fake AI provider; look at the drafted samples. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): a guided setup from website to first batch`

### Task 11: The Templates page

**Files:**
- Modify: `apps/web/web/src/pages/Templates.tsx`
- Create: `apps/web/web/src/pages/templates/InUse.tsx` (the active set's samples per kind, the template rules per composition from
  Stage 2, simple tweaks as in setup, "draft again from the website"), `templates/PackLibrary.tsx` (listed packs with previews; "try with
  my brand"; import; imported looks with "update available" and the Call 5 choice), `templates/templates-api.ts`
- Create: `apps/web/src/web-templates.spec.tsx`
- Modify: `apps/web/README.md`, `docs/design.md` (people's vocabulary: template, template set, pack)

**Interfaces:**
- Consumes: Task 5 (page shell), Task 6 routes, Task 8 routes, Stage 2 composition rules API.

- [ ] **Step 1: Write failing tests** in `web-templates.spec.tsx`: an editor sees "In use" and the library but no import, update or
  advanced controls; an update is never taken without the confirm dialog; the update dialog says "a new look beside it" for an edited look.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- web-templates`. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- web-templates web-nav` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): Templates: the set in use and the pack library`

### Task 12: Docs, AGENTS.md and the end-to-end check

**Files:**
- Modify: `AGENTS.md` (rule 10: a company's brand comes from its profile, materialised per company; templates may come from packs, which
  are data validated like any look, carry no brand values, and whose fonts are OFL and pictures licensed and recorded in the pack; rule 14:
  Qerr packs live in the database and storage, not in `brands/`), `README.md`, `docs/design.md`, `docs/ai.md`
- Create: `apps/web/src/server/startup-e2e.spec.ts`

- [ ] **Step 1: Write the end-to-end spec** (fake AI provider, fake Buffer, memory storage, one Chrome): a company is approved, adds a
  provider, gets a brand suggestion and a drafted template set, imports a look from the starter pack, marks one occasion, adds a fact and a
  picture, and drafts a first batch whose posts are drawn with the drafted look and pass approval; a second company sees none of it.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- startup-e2e`. Expected: pass once Tasks 1–11 are merged (fails before).
- [ ] **Step 3: Update the docs** listed; check `grep -rn "settings/looks\|StepLook\|StepLogo" apps docs README.md` prints nothing.
- [ ] **Step 4: Run** the full `npm test` and `npm run typecheck` on the integrated branch. Expected: pass.
- [ ] **Step 5: Commit** `docs: the startup setup, templates and packs`

## Parallel waves

Each task runs in its own worktree from the integrated branch of the previous wave. Within a wave, tasks touch disjoint files except
where noted; merge them in the order listed and rerun the focused tests of the later one after each merge. One Chrome at a time across
worktrees: render tests of parallel tasks are run one task after another, never at once.

| Wave | Tasks (in parallel) | Needs | Shared files to watch |
|---|---|---|---|
| 1 | 1 (engine pack format), 2 (engine pack files in looks), 3 (tables and baseline), 4 (AI drafter), 5 (navigation) | Stages 0–2 | 1 and 2 both touch `docs/design.md` ("Packs" section: Task 1 writes it, Task 2 adds a subsection); 1 calls `validateLook` without `packFiles` until 2 is merged, then the merge adds it |
| 2 | 6 (company packs), 7 (staff publishing), 8 (template draft job), 9 (pack files in the brand) | 1, 3 (6, 7); 3, 4 (8); 2, 3 (9) | 6, 8 and 9 touch `services/looks.ts` (6: `importLook`; 8: none, reads only; 9: `packFiles` in `validateLook` calls): merge 6 before 9; 6 and 8 both mount routes in `app.ts` (one line each) |
| 3 | 10 (setup flow), 11 (Templates page) | 5, 6, 8 (both); 9 for drawing pack looks in the flow | both add types to the web API client; 10 and 11 both reuse the simple-tweak component, which 10 creates in `pages/templates/SimpleTweaks.tsx` and 11 consumes (start 11 from 10's branch after 10's Step 3 if they run together) |
| 4 | 12 (docs, AGENTS.md, end to end) | all | — |

After each wave: the full `npm test` and `npm run typecheck` on the integrated branch, then push.
