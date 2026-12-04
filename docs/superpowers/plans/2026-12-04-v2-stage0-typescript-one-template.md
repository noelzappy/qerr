# v2 Stage 0: TypeScript and one template format — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every part of the repository is TypeScript run directly by Node, and the look/composition format (`template: "post"`) is the
only way a post is designed; classic built-in templates and a brand's own layouts are gone.

**Architecture:** First delete what v2 removes (own layouts, then classic templates) so nothing dead gets converted. Then rename the
engine, the AI library and the scripts from `.mjs` to `.ts`, run by Node's built-in type stripping with no build step, and checked
by `tsc --noEmit` with erasable-only syntax. Last, turn on `strict` for the modules later stages change most.

**Tech Stack:** Node ≥ 22.18 (type stripping on by default; this server has 22.23), TypeScript 6 as a root dev dependency (type
checking only), `node --test`, vitest, Prisma, React.

**Spec:** `docs/superpowers/specs/2026-12-04-qerr-v2-design.md` (Stage 0, Constraints, "No backwards compatibility").

This is the first of four plans; Stages 1–3 each get their own plan when this one is done.

## Global Constraints

- No backwards compatibility: no converters, no compatibility branches, no migrations of old data. What is removed is deleted with
  its tests, prompts, UI and docs.
- Engine (`packages/engine`) and AI library (`packages/ai`) have no runtime dependencies; `typescript` is a root `devDependency` only.
- Only erasable TypeScript: `erasableSyntaxOnly: true` (no `enum`, `namespace`, parameter properties, `import =`). Relative imports
  name the real file, `./x.ts`; type-only imports use `import type`.
- Node engines field `>=22.18` in the root, engine, AI and web `package.json`.
- Every task ends with `npm test` and `npm run typecheck` green (AGENTS.md rule 5); no test is skipped, deleted or loosened to get
  green except tests of the code a task deletes.
- No AI attribution in commits (AGENTS.md rule 6). Conventional, imperative commit messages.
- One Chrome at a time: never run render tests in parallel (`--test-concurrency=1` stays).
- Docs (`README.md`, `apps/web/README.md`, `docs/`) change in the same task as the code they describe (AGENTS.md rule 9).

## Review Focus

1. **Workspace packages imported through `node_modules`.** Node refuses to strip types in a file whose path is inside
   `node_modules`. The web server reaches the engine as `@qerr/engine/...`; it works only because the workspace link resolves to
   `packages/engine`. Expected: the server, the tests and the Docker image load `.ts` engine modules. Pinned by Task 1's
   `engine-import.spec.ts` and Task 5's link check.
2. **Non-erasable syntax** written later (an `enum`, a constructor parameter property) breaks only when the file is loaded.
   Expected: `npm run typecheck` fails first. Pinned by Task 1's `erasable.ts` check fixture.
3. **Tests that find files by extension** (`readdirSync(...).filter(f => f.endsWith('.mjs'))`, `import(\`./testlib/${id}-copy.mjs\`)`)
   pass vacuously after a rename. Expected: they still check every file. Pinned in Task 5 by non-empty assertions.
4. **Example data still naming removed designs** (`batches/*.json`, brand packs, the web seed) fails only when someone loads it.
   Expected: every shipped batch and pack validates. Pinned by Task 3's `test-shipped-data.ts`.
5. **A brand with no look chosen** has no way to draw a post once classic templates are gone. Expected: it draws with the shipped
   Clean look. Pinned by Task 3's tests on `activeLookRef` and on a pack without `looks`.

---

### Task 1: TypeScript tooling and one module end to end

**Files:**
- Modify: `package.json` (root: `devDependencies.typescript`, `scripts.typecheck`, `engines.node`)
- Modify: `packages/engine/package.json`, `packages/ai/package.json`, `apps/web/package.json` (`engines.node: ">=22.18"`)
- Create: `tsconfig.base.json`, `packages/engine/tsconfig.json`, `packages/ai/tsconfig.json`
- Create: `packages/engine/testlib/erasable-check/bad.ts`, `packages/engine/test-typecheck-erasable.mjs`
- Rename: `packages/engine/lib/countries.mjs` → `lib/countries.ts`, `packages/engine/test-brand-country.mjs` → `test-brand-country.ts`
- Modify: every importer of `countries.mjs` (find with `grep -rln "countries.mjs" packages apps scripts`)
- Modify: `packages/engine/package.json` `exports` (add `"./countries": "./lib/countries.ts"` before `"./*"`)
- Create: `apps/web/src/server/engine-import.spec.ts`
- Modify: `AGENTS.md` rules 5 and 9

**Interfaces:**
- Produces: `npm run typecheck` (root) = `tsc -p packages/engine && tsc -p packages/ai && npm run typecheck --workspace @qerr/web`;
  `tsconfig.base.json` that later tasks extend; engine and AI `test` scripts that run both `test-*.mjs` and `test-*.ts`.

- [ ] **Step 1: Write the failing web test** `apps/web/src/server/engine-import.spec.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { engineImport } from './engine/root.js';
describe('engine modules written in TypeScript', () => {
  it('loads a .ts engine module through the package name', async () => {
    const m = await engineImport<{ COUNTRIES: unknown }>('countries');
    expect(m.COUNTRIES).toBeTruthy();
  });
});
```
  (Use the module's real export name; check `lib/countries.mjs` for it.)

- [ ] **Step 2: Write the erasable-syntax check.** `testlib/erasable-check/bad.ts` holds `export enum Bad { A }` and has its own
  `tsconfig.json` extending `../../../../tsconfig.base.json`. `test-typecheck-erasable.mjs` runs
  `npx tsc -p testlib/erasable-check --noEmit` with `child_process.spawnSync` and asserts exit code ≠ 0 and stdout contains
  `erasableSyntaxOnly`. Exclude `testlib/erasable-check` from `packages/engine/tsconfig.json`.

- [ ] **Step 3: Run both and see them fail**: `npm test --workspace @qerr/web -- engine-import` fails (no export `./countries` to a
  `.ts`, or file missing); `node --test packages/engine/test-typecheck-erasable.mjs` fails (no `tsconfig.base.json`).

- [ ] **Step 4: Add the tooling.** `tsconfig.base.json`:
  `target ES2023`, `module/moduleResolution NodeNext`, `noEmit`, `allowImportingTsExtensions`, `erasableSyntaxOnly`,
  `verbatimModuleSyntax`, `allowJs: true`, `checkJs: false`, `strict: false`, `skipLibCheck`, `resolveJsonModule`, `types: ["node"]`.
  Package tsconfigs extend it and include `lib/**/*`, `src/**/*`, `test-*`, `testlib/**/*`, `scripts/**/*`. Move `typescript` and
  `@types/node` to the root `devDependencies` at the versions `apps/web` uses; run `npm install`. Engine and AI `test` scripts become
  `node --test --test-concurrency=1 "test-*.mjs" "test-*.ts"` (verify Node expands both globs; if a glob matching nothing is an
  error, keep only the patterns that exist at each task's end).

- [ ] **Step 5: Convert `countries`**: `git mv` both files to `.ts`, rewrite importers to `./countries.ts` (or
  `../countries.ts`), add the explicit `exports` entry, add parameter and return types to its exported functions.

- [ ] **Step 6: Run everything**: `npm test` and `npm run typecheck`. Expected: all pass, including the two new tests.

- [ ] **Step 7: Update AGENTS.md.** Rule 5: the root `npm run typecheck` replaces the web-only one. Rule 9: engine and AI library
  are TypeScript run by Node's type stripping, erasable syntax only, `./x.ts` imports, no runtime dependencies; `typescript` is a
  root dev dependency. Node ≥ 22.18 in README's requirements.

- [ ] **Step 8: Commit** `build: run TypeScript directly with Node and type-check the packages`

### Task 2: Remove a brand's own layouts

The brand's own layouts (Settings, Layouts; `BrandLayout`; `brand.json` `layouts`; `{ "template": "layout" }`) are deleted. The
layout engine modules that classic templates still use (`layout.mjs`, `layout-render.mjs`, `layout-*.mjs`) stay until Task 4.

**Files:**
- Modify: `packages/engine/lib/design/brand.mjs` (drop `layouts` and `validateLayouts` use), `lib/design/render.mjs` (drop the
  `template === 'layout'` branch and `findLayout`), `lib/design/spec.mjs` (refuse `template: "layout"`)
- Delete: `lib/design/layout-starters.mjs` and any test only of own layouts (`test-design-layout.mjs` cases about brand layouts;
  keep cases of the shared layout renderer for Task 4 to delete)
- Modify: `packages/ai/src/context.mjs`, `draft.mjs`, `postcheck.mjs`, `reference.mjs`, `prompts/draft.md` (remove `layouts` from the
  request, the layout-variety notes, the `layout` checks and the prompt section; bump the draft prompt's version name)
- Delete web: `apps/web/src/server/services/layouts.ts`, `routes/layouts.ts`, `layouts.spec.ts`, `web-layout-model.spec.ts`,
  `web-layout-carousel.spec.ts`, `web/src/pages/settings/Layouts.tsx`, `LayoutEditor.tsx`, `LayoutSketch.tsx`,
  `ReferenceLayout.tsx`, `layout-controls.tsx`, `layout-model.ts`, `layout-types.ts`, `settings/layouts/`,
  `pages/batches/editor/LayoutChooser.tsx`; their routes in `App.tsx` and `app.ts`, nav entries, and layout fields in
  `DesignFields.tsx`, `PageFields.tsx`, `PagesEditor.tsx`, `ImageOptions.tsx`, `image-options-support.ts`, `brand-settings.ts`
- Modify: `apps/web/prisma/schema.prisma` (delete `BrandLayout`); replace all migrations with one new baseline migration
  (`prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`) — no data is kept
- Modify docs: `docs/design.md` ("Your own layouts"), `docs/ai.md` ("The brand's own layouts"), `docs/batch-format.md`, `README.md`,
  `apps/web/README.md`

**Interfaces:**
- Produces: `validateDesign` refuses `template: "layout"`; `validateBrand` refuses a `layouts` key; the draft request has no `layouts`.

- [ ] **Step 1: Write failing tests.** In `packages/engine/test-design.mjs`:
  `validateDesign({ template: 'layout', layout: 'x' })` returns a problem naming `template`. In `test-brand-pack.mjs`: a copy of
  `brands/demo/brand.json` plus `"layouts": []` fails `validateBrand` with a problem naming `layouts`. In `packages/ai/test-ai.mjs`:
  the request `draftBatch` sends (captured by the existing fake provider) has no `layouts` key even when the brand has one.
- [ ] **Step 2: Run them**: `npm test --workspace @qerr/engine` and `--workspace @qerr/ai`. Expected: the three new cases fail.
- [ ] **Step 3: Delete the code, UI, schema model and docs listed above**; replace migrations with the baseline.
- [ ] **Step 4: Prove nothing is left**: `grep -rniE "brandLayout|template: ?['\"]layout['\"]|services/layouts|LayoutChooser|validateLayouts" packages apps docs README.md`
  Expected: no hits outside the classic-template modules Task 4 deletes.
- [ ] **Step 5: Run** `npm test` and `npm run typecheck`. Expected: pass.
- [ ] **Step 6: Commit** `refactor!: remove a brand's own layouts`

### Task 3: Every post is drawn by a look

Callers stop using classic templates; the engine code for them still exists, unused, until Task 4.

**Files:**
- Modify: `apps/web/prisma/schema.prisma` (`BrandProfile.activeLookRef String @default("shipped:clean")`, not nullable; fold into the
  baseline migration), `services/brand-settings.ts`, `services/looks.ts`, `routes/setup.ts`, `services/render-queue.ts`, the
  Settings look picker (remove the "classic layouts" choice), the post editor (no classic template picker)
- Modify: `packages/ai/src/context.mjs`, `draft.mjs`, `direction.mjs`, `rewrite.mjs`, `standalone.mjs`, `postcheck.mjs`, prompts
  (`draft.md`, `rewrite.md`): drafts always carry a look brief and every post design is `{ "template": "post", ... }`
- Modify: `batches/example-editorial.json`, `batches/example-launch.json`, `apps/web/src/server/seed.ts`, every `brands/*/brand.json`
  example and `vault.json` that names a classic template
- Create: `packages/engine/test-shipped-data.mjs`
- Modify docs: `docs/batch-format.md`, `docs/design.md`, `docs/ai.md`, `README.md` (looks are the only design system; Clean is the
  default)

**Interfaces:**
- Consumes: Task 2's `validateDesign`.
- Produces: `activeLookRef: string` everywhere (never null); a pack without `looks` draws with `shipped:clean`.

- [ ] **Step 1: Write failing tests.**
  - `test-shipped-data.mjs`: for every `batches/*.json` and every `brands/*/` pack, `validateBrand` passes and every post's design
    has `template === 'post'` and passes `validateDesign` with that brand.
  - Web `brand-settings.spec.ts`: saving the brand with `activeLookRef: null` is refused (400) and a new profile reads
    `activeLookRef === 'shipped:clean'`.
  - AI `test-ai.mjs`: with a brand that has no own looks, `draftBatch`'s request includes the Clean look brief; `postcheck` rejects a
    post whose design is `{ template: 'number' }` with a reason naming `template`.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Switch every caller and data file** listed above to the look path.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `refactor!: draw every post with a look`

### Task 4: Delete classic templates from the engine

**Files:**
- Create: `packages/engine/lib/design/html.mjs` holding `esc`, `fmt`, `fmtE`, `hs`, `px` and any other helper from
  `design/templates/common.mjs` that `directions/` or `page.mjs` still import
- Delete: `packages/engine/design/templates/` (all), `lib/design/builtin-layouts.mjs`, `lib/design/builtin/`, `lib/design/layout.mjs`,
  `layout-render.mjs`, `layout-parts.mjs`, `layout-cover.mjs`, `layout-editorial.mjs`, `layout-photo.mjs`, `layout-poster.mjs`, and
  `testlib/builtin-markup.json`, `testlib/CONVERTING.md` and other testlib files only they use
- Delete tests: `test-design-builtin*.mjs`, `test-design-layout*.mjs`, `test-design-editorial.mjs`, `test-design-poster.mjs`; remove the
  classic-template cases from `test-design.mjs`, `test-design-directions.mjs`, `test-design-fonts.mjs`, `test-design-look-capabilities.mjs`,
  `test-design-security.mjs` (keep every look-path case), `test-design-style.mjs`, `test-design-website.mjs`
- Modify: `lib/design/render.mjs` (only `renderPost`), `lib/design/spec.mjs` (`TEMPLATES = ['post']`), `checks.mjs` (drop
  `findLayoutProblems` if now unused), `look-validate.mjs`, `brand.mjs`, `directions/kit.mjs`, `page.mjs` (import from `html.mjs`)
- Modify docs: `docs/design.md` (remove the template catalogue), `README.md` ("Looks" section is the design system)

**Interfaces:**
- Produces: `lib/design/html.mjs` exports the HTML helpers; `TEMPLATES` is `['post']`.

- [ ] **Step 1: Write the failing test** in `test-design.mjs`: `validateDesign({ template: 'number', value: '1' })` returns a problem
  saying the template must be `post`; `import('./lib/design/builtin-layouts.mjs')` rejects with `ERR_MODULE_NOT_FOUND`.
- [ ] **Step 2: Run** `npm test --workspace @qerr/engine`. Expected: the new case fails.
- [ ] **Step 3: Create `html.mjs`, repoint importers, delete the files and cases listed.** `test-design-security.mjs` must still cover
  every escape path the look path uses; do not delete a security case that exercises `directions/`.
- [ ] **Step 4: Prove nothing is left**: `grep -rnE "builtin-layouts|layout-render|design/templates|TEMPLATE_FNS|builtinLayoutFor" packages apps docs`
  Expected: no hits.
- [ ] **Step 5: Run** `npm test` and `npm run typecheck`. Then render one post of each look kind with `brands/demo` (one at a time) and
  look at every image. Expected: tests pass; images match the look renders before this task.
- [ ] **Step 6: Commit** `refactor!: remove classic templates from the engine`

### Task 5: Convert the engine to TypeScript

**Files:**
- Rename: every remaining `packages/engine/**/*.mjs` → `.ts` (`git mv`)
- Modify: every relative import specifier `.mjs` → `.ts` in `packages/engine`, `packages/ai` (imports of the engine), `scripts/`,
  `apps/web/scripts/`, `brands/*/make-assets.mjs`; dynamic and string references (`endsWith('.mjs')`, `` `${id}-copy.mjs` ``)
- Modify: `packages/engine/package.json` `exports` `"./*": "./lib/*.ts"` (drop Task 1's explicit entry); test script `"test-*.ts"`
- Modify: `deploy/check.sh`, `Dockerfile` comments, docs naming `.mjs` engine paths (`grep -rn "\.mjs" docs README.md apps/web/README.md`)
- Create: `apps/web/src/server/workspace-links.spec.ts`

**Interfaces:**
- Produces: `@qerr/engine/<path>` resolves to `lib/<path>.ts`.

- [ ] **Step 1: Write the failing tests.**
  - `workspace-links.spec.ts`: `fs.realpathSync(require.resolve('@qerr/engine/package.json'))` does not contain `node_modules`
    (type stripping is refused inside `node_modules`); `engineImport('design/render')` loads.
  - In `test-design-fonts` and `test-design-look-render` (still `.mjs` now): assert the file lists they build are non-empty before
    using them (`assert.ok(INTERPRETER_FILES.length > 1)`).
- [ ] **Step 2: Run them.** Expected: `engineImport('design/render')` passes now and must still pass after the rename; the non-empty
  assertions pass now and guard the rename.
- [ ] **Step 3: Rename and rewrite.** Rewrite specifiers with
  `grep -rlE "\.mjs['\"\`]" <dirs> | xargs sed -i -E "s#(\./[^'\"\`]*|\.\./[^'\"\`]*)\.mjs(['\"\`])#\1.ts\2#g"`, then fix by hand
  what remains in `grep -rn "\.mjs" packages/engine`. Typecheck with loose settings; fix only errors that are real (add a type or an
  `as` cast; never `// @ts-ignore` without a reason on the line).
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`. Expected: pass, with the same number of engine tests as before minus none.
  (Compare `node --test` totals before and after the rename.)
- [ ] **Step 5: Commit** `refactor(engine): convert the engine to TypeScript`

### Task 6: Convert the AI library and the scripts to TypeScript

**Files:**
- Rename: `packages/ai/**/*.mjs`, `scripts/*.mjs`, `apps/web/scripts/*.mjs`, `brands/*/make-assets.mjs` → `.ts`
- Modify: `packages/ai/package.json` (`exports "." : "./src/index.ts"`, test globs), root `test:scripts` (`node --test scripts/test-*.ts`),
  `scripts/export-public.ts` (copy rules that name `.mjs`), docs naming these paths
- Modify: `apps/web/src/server/engine/root.ts` comment ("plain .mjs" no longer true)

- [ ] **Step 1: Write the failing test** in `scripts/test-export-public.mjs`: the exported public tree contains
  `packages/ai/src/index.ts` and no `.mjs` file under `packages/`.
- [ ] **Step 2: Run** `npm run test:scripts`. Expected: fails.
- [ ] **Step 3: Rename and rewrite** as in Task 5 Step 3.
- [ ] **Step 4: Run** `npm test` and `npm run typecheck`; `find . -name "*.mjs" -not -path "*/node_modules/*"` prints nothing.
- [ ] **Step 5: Commit** `refactor: convert the AI library and scripts to TypeScript`

### Task 7: Strict types for the modules v2 changes next

**Files:**
- Create: `tsconfig.strict.json` (extends base, `strict: true`, `noImplicitAny: true`, `files`: `packages/engine/lib/design/spec.ts`,
  `post-spec.ts`, `look.ts`, `look-validate.ts`, `look-static.ts`, `look-desc.ts`, `look-elements.ts`, `packages/ai/src/vault.ts`,
  `postcheck.ts`, `occasions.ts`)
- Modify: those files (types for parameters, returns, the look and spec shapes); root `typecheck` adds `tsc -p tsconfig.strict.json`
- Modify: `apps/web/src/server` wrappers that cast engine results to local interfaces for these modules may now import the types
  (`import type { Look } from '@qerr/engine/design/look'`); do it only where the local interface duplicates the exported one

**Interfaces:**
- Produces: exported types `Look`, `Composition`, `PostDesign`, `VaultItemForAi`, `PostCheckResult` (names as the implementer finds
  them in the code; Stage 2's plan uses these names, so record them in this task's commit message body).

- [ ] **Step 1: Run** `npx tsc -p tsconfig.strict.json`. Expected: errors (this is the failing check).
- [ ] **Step 2: Type the listed modules** until it passes; behaviour does not change (no test changes needed).
- [ ] **Step 3: Run** `npm test` and `npm run typecheck`. Expected: pass.
- [ ] **Step 4: Commit** `refactor: type the look, spec, vault and post-check modules strictly`

### Task 4b: Remove the classic brand fields

Added during execution (controller ruling after Task 4's review): the classic templates' brand-level fields have no reader left on the
look path. Run before Task 5 so dead code is not converted.

**Files:** `packages/engine/lib/design/brand.mjs` (`validateBrand` required fields), `lib/design/tokens.mjs` / `brandCssVars`, every
`brands/*/brand.json`, `apps/web/src/server/services/brand-settings.ts` (`baseBrand`, `expandBrand`), `packages/ai/src/reference.mjs` and
`prompts/reference.md` (proposal vocabulary), docs.

- [ ] **Step 1: Confirm each field is unused on the look path.** For each of `poster`, `dots`, `glow`, `phone`, `window`, `gradient`,
  `figure`, and the proposal's `case`, `tracking`, `surface`, `decoration`: grep its readers under `lib/design/directions/`, `look*.mjs`,
  `checks.mjs`, `render.mjs`, `page.mjs`. A field a look reads stays; list the result in the report.
- [ ] **Step 2: Write the failing tests**: `validateBrand` refuses a brand carrying each removed field (one assertion per field); the
  reference proposal schema refuses each removed vocabulary key.
- [ ] **Step 3: Remove** the unused fields from the validator, CSS variables, packs, web brand building, AI proposal schema and prompt
  (bump its version) and docs.
- [ ] **Step 4: Run** the focused engine, AI and web tests for the changed modules and `npm run typecheck`; render one post per shipped
  look and `cmp` against Task 4's after renders (identical).
- [ ] **Step 5: Commit** `refactor!: remove the classic templates' brand fields`
