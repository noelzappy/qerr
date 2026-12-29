# Engine cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the look system (looks, templates, packs, the design editor and the AI designer), so that the AI page is the one way Qerr makes an image.

**Architecture:** Three releases, each safe to roll back to the one before. A: the app stops using looks, with the database untouched. B: the
unused code leaves the engine, the AI library and the repository. C: the database tables and columns go. What a post *is* (its kind, its
fields, their limits) stays in the engine as one fixed description; what a post *looks like* belongs to the AI page alone.

**Tech Stack:** Node 22.18+ type stripping (engine, AI library), Hono, Prisma, pg-boss, React, vitest, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-29-ai-pages-design.md`, "Cleanup" and step 6 of "Order of work".

## Gates

Nothing starts before its gate. Each is the owner's to open.

| Gate | Before | What must be true |
|---|---|---|
| 1 | Release A | AI pages run in production, and the owner is happy with at least one real batch of them |
| 2 | Release A | Carousels, charts, portraits and rows of pictures have AI pages (a plan of its own), or the owner has chosen to drop them |
| 3 | Release B | Release A has run in production for two weeks without going back |
| 4 | Release C | A database backup was made and a restore of it was tried, and the owner says yes to the database step by itself |

Gate 2 is wider than the spec, which names carousels only. Today `takesPage` (`packages/ai/src/pages.ts`) also refuses a post with a chart, a
portrait or a row of pictures. Those posts would lose their only way to an image.

## Global Constraints

- `packages/engine` and `packages/ai` stay dependency-free, erasable TypeScript only, imports written `./x.ts`.
- Focused tests and `npm run typecheck` per commit; the full `npm test` before a push. No AI attribution in commits.
- A test is deleted only in the commit that deletes the thing it tests. A test of kept behaviour that happens to draw with a look is rewritten, never dropped.
- Kept whole: sending to Buffer, batches, schedule, accounts, media checks, vault and its usage rules, occasions, named series, design
  references, the brand (name, colours, fonts, logos, voice), the Chrome driver and lock, and the page checks (contrast, glyphs, enlargement, size).
- Images already made are stored files: no release changes, moves or deletes one, or takes back an approval.
- Nothing is sent to Buffer by this work.

## Review Focus

- A post drafted before the cleanup, whose stored design still has `composition`, `variant` or `graphics`: opens, edits, approves and sends as before (Task 1).
- A post whose AI page fails after the brand changed: keeps its last image, says why, and is never drawn some other way (Task 2).
- A company whose saved brand or imported pack still carries `looks`, `packFiles` or `style.direction`: loads and draws, with those left out (Tasks 4, 6).
- A "Redesign with AI" or template job queued just before the deploy: ends as failed with a reason, not running for ever (Task 4).
- A bookmark to `/templates/...` or `/settings/looks/...`: lands on a page that exists (Task 3).

## Size

Measured on 29 Dec 2026, before the move of what is kept: engine drawing code about 8,500 lines and its look tests about 8,800; AI library 630;
web services and routes 3,500; the looks and templates screens 9,300; staff pack publishing 1,200.

---

# Release A: the app stops using looks

### Task 1: What a post is, without a look

**Files:** Create `packages/engine/lib/design/post-brief.ts`, `packages/engine/test-post-brief.ts`. Modify `packages/engine/lib/design/{spec,post-spec,series}.ts`,
`packages/engine/lib/{batch,design-render}.ts`, `packages/ai/src/{direction,offering,draft,postcheck,rewrite,context}.ts`, `packages/ai/src/prompts/draft.md`,
`apps/web/src/server/services/{series,post-rules,usage-history,ai-rules}.ts`, `apps/web/web/src/pages/batches/editor/{look-brief,use-post-kinds}.ts`. Tests beside them.

**Interfaces:** Produces `POST_BRIEF: { kinds: Record<PostKind, { required: string[]; fields: Record<string, { max: number } | { min: number; max: number }> }> }`, made from
`POST_REQUIRED`, `POST_FIELDS` and `POST_LISTS`, and `GET /api/post-kinds`, which returns it. `validateDesign(d, where, opts)` keeps its signature and no longer
reads `opts.look`. `cleanDesign(d: unknown): unknown` drops `composition`, `variant`, `graphics` and `networkSizes` from a stored design and its pages.

- [ ] **Step 1: Failing tests.** Engine: every kind in `POST_KINDS` has a brief whose `required` fields are all in `fields`; `validateDesign` accepts a `figure` with no look given and
  refuses one with no `big`, naming the field; `cleanDesign` leaves a design without those keys equal to what it was. AI: the drafting request holds the seven
  kinds with their limits and none of the words `look`, `variant` or `composition`; a photo may go with any kind that has `image`; a phone screenshot is
  allowed wherever a photo is; a picture whose rule allows only `background` may be a post's `image`, one that allows only `element` may not. Web: a post stored with a `composition` can be edited and approved; a fact's and a picture's usage rules still refuse.
- [ ] **Step 2:** Run `node --test test-post-brief.ts` in `packages/engine`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Readers of `lookBrief`, `lookOfBrand`, `usedComposition` and `pictureUses` read `POST_BRIEF` and the post's own `image`, `avatar` and `gallery`. For a
  picture's usage rule, `image` is allowed where the rule allows `main` or `background` (the AI decides which it is), `avatar` and gallery entries where it allows `element`;
  `PLACEMENTS` moves to `post-brief.ts`. Series lose their choice of designs; name, kind, mark and rhythm stay.
- [ ] **Step 4:** Focused tests, then `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `refactor(engine): describe the kinds of post without a look`.

### Task 2: The AI page is the only image

**Files:** Modify `apps/web/src/server/services/{render,ai-pages,ai-page-model,post-view,posts,approval,ai-jobs}.ts`, `routes/{review,batches}.ts`; UI `AiImage.tsx`, `PostPage.tsx`,
`PostCard.tsx`, `BatchReview.tsx`, `AiDraftSheet.tsx`. Tests `ai-pages.spec.ts`, `render.spec.ts`, `batches.spec.ts`, `web-ai-image.spec.tsx`.

**Interfaces:** Consumes `drawPostPage` (exists). `aiPageView` state becomes `'on' | 'stale' | 'failed' | 'none'`. `POST /api/posts/:id/page/switch` and the brief's `design` field are removed;
a request that still sends `design` is accepted and the field ignored.

- [ ] **Step 1: Failing tests.** A drafted post with no page has no image, `renderStatus` `none`, and approval answers `This post has no image yet. Make one with AI, or upload one`; an
  uploaded image alone is enough to approve; a page that fails keeps the post's present images and approval untouched and shows its reasons; "make images again" on a post with no page
  queues `write-pages`, not `render-post`; a post drawn by a look before the deploy keeps its image, and can be approved and sent; a post switched to the look's design keeps that image.
- [ ] **Step 2:** Run the four specs. Expected: the new tests fail, because the look still draws.
- [ ] **Step 3: Implement.** `renderNow` draws only `pageInUse(post)`; `PAGE_NOT_USED`, `OWN_DESIGN_NOT_USED`, `attachGraphics` and the `renderDesignBlock` branch go. A page that no longer
  passes leaves `media` alone and records its reasons in `aiPage.failed`.
- [ ] **Step 4:** Focused tests and typecheck. Expected: pass. **Commit** `feat(web): make the AI page a post's only image`.

### Task 3: The screens

**Files:** Delete `apps/web/web/src/pages/{Templates.tsx,templates/,settings/looks/}`, `batches/PostDesignPage.tsx`, `setup/StepTemplates.tsx`, `settings/ApplyLook.tsx`, `hooks/use-active-look.ts`
and their specs. Create `settings/brand/{choices.tsx,swatches.ts,fonts.ts}`, `settings/{Inspiration,Series}.tsx`. Modify `App.tsx`, the shell's navigation, `CommandPalette.tsx`,
`lib/company-caches.ts`, `setup/{flow.ts,SetupPage.tsx}`, `settings/style-fields.tsx`; server `services/setup-status.ts`, `routes/overview.ts`.

- [ ] **Step 1: Move first, in a commit of its own:** `CardChoice`, `PictureThumb`, `RolePicker` to `choices.tsx`; `swatchOf`, `Swatches` to `swatches.ts`; `cardFontFamily`, `ensureFamily`, `FontFamilyInfo` to
  `fonts.ts`; Inspiration to `/settings/brand/inspiration`; series to `/settings/series`. All web specs pass unchanged but for import paths.
- [ ] **Step 2: Failing tests.** Navigation and the command palette have no Templates entry; `/templates`, `/templates/advanced/x/designs/y` and `/settings/looks/x` go to `/settings/brand`,
  `/templates/advanced/inspiration` and `/templates/advanced/series` to their new pages; set-up has six steps, and a company that stopped at `templates` continues at `channels`.
- [ ] **Step 3:** Delete the files and add the redirects. The brand style fields keep type weights and lose photo treatment and logo place, which only looks read.
- [ ] **Step 4:** All web UI specs and typecheck. Expected: pass. Open Home, Brand, Set-up, a batch and a post in a browser and look at them.
- [ ] **Step 5: Commit** `feat(web): remove the templates and design screens`.

### Task 4: The services, the jobs and the staff app

**Files:** Delete in `apps/web/src/server`: `services/{looks,look-render,look-copy,packs,pack-files,template-draft,template-candidates,ai-design,design-preview}.ts`, `routes/{looks,packs,templates,design-preview}.ts`
and their specs. In `apps/staff`: `src/server/{render,look-copy}.ts`, `services/pack-publish.ts`, `routes/packs.ts`, `web/src/pages/Packs.tsx` and their specs. Modify `app.ts`, `index.ts`, `jobs/{handlers,index,types}.ts`,
`services/{brand-settings,rules,usage-history,design-images,render-queue}.ts`, `apps/staff/src/server/app.ts`.

**Interfaces:** Produces `retireJobs(deps: Deps): Promise<number>` in `jobs/index.ts`, run at start.

- [ ] **Step 1: Failing tests.** `retireJobs` ends waiting and active runs of `redesign-batch` and `draft-template-set` as failed with `This feature was removed from Qerr`, deletes both queues, and does nothing the
  second time; `brandDirFor` writes a `brand.json` without `looks`, `packFiles` or `style.direction` for a company whose profile names an own look; importing a pack that carries
  them succeeds and says they were left out; usage rules that belong to a composition are neither read nor written; the company isolation sweep and scope lint pass with the routes gone.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.** The Prisma schema and the tables stay as they are; only the code stops reading them.
- [ ] **Step 4:** Rewrite `startup-e2e.spec.ts` to go from approval to an approved batch with an AI page. Rewrite, not delete, the parts of `render-fair`, `sample-cache`, `brand-per-company`, `scope` and
  `vault-isolation` specs that test fairness, isolation and storage through a look.
- [ ] **Step 5:** Full `npm test` and typecheck. Expected: pass. **Commit** the web app and the staff app separately: `refactor(web): remove looks, packs and the AI designer`, `refactor(staff): remove pack publishing`.
- [ ] **Step 6:** Update `README.md`, `apps/web/README.md`, `docs/ai.md` and AGENTS.md rules 3, 10, 13 and 14 for what release A changes. Release A ships here.

---

# Release B: the unused code goes

### Task 5: The AI library

**Files:** Delete `packages/ai/src/{design,template-set}.ts`, `prompts/{design,template-adapt,template-compose,template-pick}.md`, `test-design.ts`, `test-template-set.ts`. Modify `src/{index,rules,reference}.ts` and their tests.

- [ ] **Step 1: Failing test** in `test-ai.ts`: `Object.keys(createAI(...))` has no `designBatch` and no `draftTemplateSet`, and every file in `prompts/` is loaded by some source file.
- [ ] **Step 2:** Delete, and move the picture-reading helpers `design.ts` shares with `pages.ts` (`cleanReason`) to `src/errors.ts`. `rules.ts` keeps its rule logic and loses `validatePack`.
- [ ] **Step 3:** AI suite and typecheck. Expected: pass. **Commit** `refactor(ai): remove the designer and the template drafter`.

### Task 6: The engine

**Files:** Delete `packages/engine/lib/design/{look,look-validate,look-static,look-elements,look-desc,look-starter,pack,pack-files,placements,runtime,edge,treatment,page,render,pdf}.ts`, `directions/`,
`design/{brand.css,directions/}`, and the tests and `testlib/*-copy.ts` that only test them. Modify `lib/design/{brand,checks,spec,post-spec,tokens,picture-probe}.ts`, `lib/design-render.ts`.

- [ ] **Step 1: Failing test** `test-engine-surface.ts`: starting from the modules the web app, the staff app, the AI library and the scripts import, every file under `packages/engine/lib` is
  reached (a list of names in the test is the only exception, and it starts empty); and a `brand.json` with `looks` loads with the looks left out.
- [ ] **Step 2:** Run it. Expected: FAIL, listing the look files.
- [ ] **Step 3: Delete, keeping what others use:** `checks.ts` keeps `luminance`, `contrastRatio`, `ratioBelow`, `LARGE_DISPLAY_PX`, `imageSize` and the upscale helpers; `edge.ts`'s `pictureEdge` and `PICTURE_LIMITS`
  move into `picture-probe.ts`; `design-render.ts` keeps `designBlockProblems` alone; `chart.ts` keeps its validation and number formats, and its layout only if gate 2's
  plan draws charts with it; `icons.ts` stays while `{{icon}}` is allowed in a headline.
- [ ] **Step 4:** Keep every hostile-text case of `test-design-security.ts` that concerns fields which still exist, aimed at `pageSource` and `validateDesign`. `test-ai-page.ts` stays green, untouched.
- [ ] **Step 5:** Engine suite and typecheck. Expected: pass. **Commit** `refactor(engine): remove looks and their renderer`.

### Task 7: Brand packs and documents

**Files:** Delete `brands/{tallyho,northbeam,kettleworks,saltandember,outabout}`; each exists to show off one look. Keep `brands/demo` and `brands/pennyhive`, without `looks`. Modify `scripts/export-public.ts` and its test, `README.md`,
`apps/web/README.md`, `docs/{ai,design,batch-format}.md`, `docs/handoff/`, AGENTS.md rules 10, 11 and 14.

- [ ] **Step 1:** Change the export test to expect two public packs; run it and see it fail; then delete.
- [ ] **Step 2:** Cut `docs/design.md` to AI pages, the brand file, photos and untrusted text. Delete `docs/handoff/LOOKS.md` and `DIRECTIONS.md`. AGENTS.md loses the rules on looks, packs, `overlap`, `backdrop`,
  `levels`, `swash` and the art layer, and keeps every rule on AI pages, brands, consent and photo licences. The owner reviews that diff.
- [ ] **Step 3:** `grep -rniE "\b(template pack|shipped look|composition)\b" README.md docs apps packages AGENTS.md --exclude-dir=node_modules`. Expected: only the dated specs and plans.
- [ ] **Step 4:** Full `npm test`, typecheck, build. Expected: pass. **Commit** `chore: remove the look packs and their documents`. Release B ships here.

---

# Release C: the database (cannot be undone)

### Task 8: Drop the tables

**Files:** Create `apps/web/prisma/migrations/0005_drop_looks/migration.sql` (the next free number then), `apps/web/scripts/remove-pack-files.ts`, `apps/web/src/server/drop-looks.spec.ts`. Modify `schema.prisma`.

Dropped: `brand_look_compositions`, `brand_looks`, `pack_files`, `pack_versions`, `packs`, `pack_publish_runs` and the function `pack_immutable()`; `posts.designAlt`; `brand_profiles.activeLookRef`; `brand_series.variants` and
`lookRef`; `usage_rules.compositionId` and `maxPerBatch`, after deleting the rules whose `compositionId` is set.

- [ ] **Step 1: Failing test** on a database migrated to the version before and filled with one row of each: after the migration every post, its media, approval, deliveries and series link are
  unchanged; vault usage rules are unchanged; composition rules are gone; `usage_rules_one_target_check` is replaced by `vaultItemId` NOT NULL; the tables do not exist.
- [ ] **Step 2:** Write the migration as one transaction, children before parents. Run the test. Expected: pass.
- [ ] **Step 3: `remove-pack-files.ts`** lists what is under `packs/` in storage and deletes it only with `--delete`. Tests: without the flag nothing is deleted; a key outside `packs/` is never touched. The picture copies
  kept only for `designAlt` are listed by the migration's notes and removed by the same script, only when no post's `media` names them.
- [ ] **Step 4:** Full `npm test` and typecheck. **Commit** `feat(web): drop the tables of the look system`.
- [ ] **Step 5: Ship, with the owner present.** Ask for the go-ahead at gate 4. Back up, restore the backup into a scratch database and count posts and deliveries in both. Deploy. Check a sent, an approved and a draft post.
  Run the script without `--delete`, show the owner the list, and delete only on their yes. Going back means restoring the backup: anything made since is lost.
