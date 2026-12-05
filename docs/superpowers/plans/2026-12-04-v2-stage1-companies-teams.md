# v2 Stage 1: companies and teams — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Tasks in the same wave run in parallel, each in its own worktree branched from the integrated branch at the start of that wave (see "Parallel waves").

**Goal:** One Qerr deployment serves many companies. People sign up, create a company that waits until Qerr staff approve it in a
separate staff app, invite teammates by email, and switch between the companies they belong to. Every company-owned row, file,
key, render and job belongs to exactly one company, and no company can read, change, render with, send through or detect another's.

**Architecture:** A `Company` and a `Membership` (role `owner | admin | editor`) replace the global `User.role`. The session carries
the active company; one middleware resolves `{ userId, companyId, role, status }` from the membership and refuses everything else.
Every service reaches the database through `forCompany(prisma, companyId)`, a Prisma client extension that adds `companyId` to every
`where` and every `data` of a company-owned model, so a query that forgets the scope is still scoped; composite foreign keys make a
child row unable to point at another company's parent. The engine and the AI library take the brand folder per call instead of
reading the process-wide `BRAND_DIR`, and the web app materialises each company's brand into `state/brands/<companyId>/<hash>/`.
Storage keys start with the company id. The render queue takes jobs round-robin by company. Staff use a separate app
(`apps/staff`) with its own `StaffUser` accounts, sessions, cookie, origin and port, sharing only the database, storage and engine.

**Tech Stack:** Node ≥ 22.18, TypeScript (type stripping for the engine and AI library, `tsc` for the apps), Hono, Better Auth,
Prisma 7 + Postgres, pg-boss, React, vitest, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-04-qerr-v2-design.md` (Stage 1; Constraints; "Decided in conversation"; "Calls made by the
designer"; "Left to the builder").

**Prerequisite:** Stage 0 is merged (the engine, the AI library and the scripts are `.ts`; looks are the only template format). Paths
below name `.ts` files; if a file is still `.mjs` when a task starts, stop and report rather than converting it.

This is the second of four plans.

## Global Constraints

- **No backwards compatibility.** The platform is not live. Edit the one baseline migration
  `apps/web/prisma/migrations/0001_baseline/migration.sql` in place (regenerate it with
  `npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script`); never add a second migration, never write a
  data migration, a default company, a `"brand"` fallback or a compatibility branch. `brandId`, `DEFAULT_BRAND_ID`, `brandScope`,
  `User.role`, `AppSetting`, `bootstrapAdmin` and `BOOTSTRAP_ADMIN_EMAIL` are deleted, not kept alongside.
- **Every company-owned row carries `companyId`** (non-null, foreign key to `Company`, `onDelete: Restrict`), and every query of a
  company-owned model goes through `forCompany(...)`. A child that points at a parent uses a composite foreign key
  `(parentId, companyId) → parent(id, companyId)`.
- **Another company's things answer 404, never 403**, with the same body as a missing id. A role refusal inside one's own company is 403.
- **A company that is not `active` gets nothing** on the server: no settings, keys, AI, renders, invites, sends, files or jobs. Only
  `/api/me`, `/api/companies` (list, create), `/api/session/company` and `/api/waitlist` answer for it.
- **Staff and company sessions never cross:** separate tables, separate cookie names, separate origins, separate Better Auth instances.
- **Keys** (Buffer, AI, search) are per company, encrypted with `APP_ENCRYPTION_KEY`, shown as last four, never returned (AGENTS.md
  rule 1). No key in a test, log, fixture, command line or this plan's examples; tests use obviously fake values built at run time.
- **AGENTS.md stays in force** (drafts first, explicit go-ahead for live, `unknown` handling, no routing around a refusal). Where a
  task changes an assumption AGENTS.md states, that task edits the named rule in the same commit (see each task's Files).
- **Engine and AI library stay dependency-free** (rule 9). `apps/staff` may have runtime dependencies; Task 14 updates rule 9 to say so.
- **One Chrome at a time** in development and agent work; `RENDER_CONCURRENCY=1` in every test.
- **Tests (rule 5):** each task runs the focused tests it names plus `npm run typecheck` before committing. The full `npm test` runs
  once per wave on the integrated branch, before the next wave branches and before anything is pushed. A behaviour change has a test
  that fails without it. No test is skipped, deleted or loosened, except tests of code a task deletes.
- No AI attribution in commits (rule 6). Conventional, imperative commit messages, one logical change per commit.
- Docs (`README.md`, `apps/web/README.md`, `docs/`) change in the same task as the code they describe.
- Shared files touched by several tasks of one wave (`apps/web/src/server/app.ts`, `apps/web/web/src/App.tsx`, `mail.ts`,
  `AGENTS.md`): each task adds its own lines only (a route mount, a page route, a template function, its own rule's paragraph) and
  does not reorder or reformat the rest, so merges stay mechanical. New test helpers go in the task's own `testing-<area>.ts`, not in
  `testing.ts` (Task 1 owns `testing.ts`).

## Review Focus

1. **A query that escapes the scope.** `forCompany` covers Prisma model operations only. `$queryRaw`/`$executeRaw`, a `deps.prisma`
   reached directly, a nested `include`/`connect` through a relation, or a lookup by an id taken from JSON (a vault id inside a post
   design, a series id, a look ref) can cross companies. Expected: none reach another company. Pinned by Task 1's
   `company-scope-lint.spec.ts` (no `deps.prisma.<companyModel>` and no raw SQL on company tables outside an allowlist), the composite
   foreign keys, and each wave-2 isolation spec; swept route by route in Task 17's `company-isolation-sweep.spec.ts`.
2. **The process-wide `BRAND_DIR`.** Today `syncBrand` sets `process.env.BRAND_DIR` and the engine reads it. With two companies
   rendering, one draws with the other's brand. Expected: no library code path the web app calls reads `process.env.BRAND_DIR`, and
   the web app never writes it. Pinned by Task 2's two-packs test and Task 9's interleaved-render test.
3. **A waiting, declined or disabled company doing anything.** Expected: every company route and every job refuses it on the
   server. Pinned by Task 12's route-matrix test and Task 11's job test.
4. **Existence leaks.** 403 for another company's id, a different error text, a timing-visible difference in invite acceptance or
   sign-up ("this email is taken") tells an outsider something exists. Expected: 404 with the missing-id body; sign-up answers the
   same for a new and a known email. Pinned by Tasks 4–8 and 12.
5. **Role escalation and orphaned companies.** An admin making themself owner, an editor inviting, the last owner leaving or being
   demoted. Expected: refused. Pinned by Task 8.
6. **Staff/company crossover.** A company cookie on the staff origin, a staff cookie on the company app, CORS or a shared
   `BETTER_AUTH_SECRET`. Expected: each app refuses the other's session. Pinned by Task 14.
7. **Jobs trusting their payload.** A job whose `companyId` does not match the row it names (stale, forged, or the company was
   disabled after enqueue) acts anyway. Expected: it refuses and records why. Pinned by Task 11.
8. **Storage keys.** A signed URL or the local-storage route serving a key of another company; the public prefix holding anything but
   media about to be posted. Pinned by Task 10.
9. **Fairness.** One company's 200-post batch starves another's single preview. Pinned by Tasks 3 and 15.

---

## Parallel waves

| Wave | Tasks (parallel within the wave) | Branches from | Needs |
|---|---|---|---|
| 1 | 1 Foundation · 2 Engine/AI brand folder per call · 3 Round-robin queue | integrated Stage 0 | — |
| 2 | 4 Vault · 5 Batches/sending · 6 Looks/series/references · 7 Keys and usage · 8 Team and invites · 9 Brand per company · 10 Storage · 11 Jobs · 12 Sign-up and waitlist · 13 Company switcher UI · 14 Staff app | wave-1 merge | 1 (all); 2 (Task 9 only) |
| 3 | 15 Render queue wiring · 16 Staff waitlist actions · 17 Isolation sweep and docs | wave-2 merge | 15: 3, 9, 11 · 16: 12, 14 · 17: all |

Critical path: Task 1 → Task 9 → Task 15 → Task 17. Task 1 is the largest task; start it first. Tasks 2 and 3 touch no file Task 1
touches (Task 3 owns `render-queue.ts` and its spec; Task 1 must not edit them, see its Files).

Known overlaps inside wave 2 (merge by hand, they are additive): `app.ts` (8, 12), `web/src/App.tsx` (8, 12, 13), `mail.ts`
(8, 12), `AGENTS.md` (9: rules 7, 10, 12, 14; 10: rule 13; 14: rule 9). Ownership of shared server files in wave 2:
`jobs/*` → 11; `services/render.ts`, `services/brand-settings.ts`, `brand.ts`, `ai.ts` → 9; `storage/*`, `routes/local-storage.ts` → 10;
`services/routing.ts`, `channels.ts`, `buffer-accounts.ts`, `ai-config.ts`, `ai-settings.ts` → 7. A task that needs a change in a file
another task owns writes it as a note in its report instead, and the controller applies it at merge.

Full `npm test` runs on the integrated branch after each wave merge.

---

### Task 1: Foundation — companies, memberships, the scoped client and the session's company

Wave 1. Blocks every wave-2 task.

**Files:**
- Modify: `apps/web/prisma/schema.prisma`; regenerate `apps/web/prisma/migrations/0001_baseline/migration.sql` in place
- Create: `apps/web/src/server/scope.ts` (`CompanyScope`, `COMPANY_MODELS`, `forCompany`, `companyScope(c)`, `scopedDeps(c)`)
- Create: `apps/web/src/server/routes/companies.ts` (`GET /api/companies`, `POST /api/session/company`)
- Modify: `apps/web/src/server/deps.ts` (`Role = 'owner' | 'admin' | 'editor'`; `SessionUser` without `role`; `AppEnv` variables
  `member: Member`), `middleware.ts` (`requireUser` no longer reads a role; new `requireMember`, `requireActiveCompany`,
  `requireRole(...)` reading `member.role`), `auth.ts` (drop the `role` user field; session `additionalFields.activeCompanyId`), `app.ts`
  (mount order, `/api/me` returns `{ user, companies, active }`)
- Modify: every route in `apps/web/src/server/routes/` and every service in `services/` mechanically: `deps.prisma.<companyModel>` →
  `db.<companyModel>` from `scopedDeps(c)`; service functions take `scope: CompanyScope` first (the `LookScope` pattern of
  `services/looks.ts`, renamed); each of the ~28 `create`/`createMany`/`upsert` calls sets `companyId: scope.companyId`;
  `privateKey(area, ...)` becomes `privateKey(scope, area, ...)` (`storage/types.ts`) returning `<companyId>/<area>/<random>/...`
- Modify: `services/schedule.ts`, `ai-config.ts`, `vault.ts`, `approval.ts`, `seed.ts`: `appSetting` → `companySetting` (company keys)
  or `platformSetting` (platform keys); render queue callers in `services/look-render.ts` pass `companyId: scope.companyId` (field
  added by Task 3; until then use the existing `brandId` key with the company id and leave a `// Task 3 renames` note — the merge
  resolves it)
- Delete: `DEFAULT_BRAND_ID`, `brandScope`, `LookScope` (`services/looks.ts`), `bootstrap.ts`, `bootstrap.spec.ts`,
  `BOOTSTRAP_ADMIN_EMAIL` (`config.ts`, `deploy/`, docs); the global users list in `routes/users.ts` is reduced to what Task 8 rebuilds
  (keep the file compiling: members of the active company, owner/admin only)
- Modify: `apps/web/src/server/testing.ts`: `createTestApp` gains `makeCompany({ status?, ownerEmail? })`, `addMember(company, user,
  role)`, `asMember(user, company)` (signs in and selects the company); existing specs switch to these
- Create: `apps/web/src/server/scope.spec.ts`, `company-scope-lint.spec.ts`, `companies.spec.ts`
- Do not touch: `services/render-queue.ts`, `render-queue.spec.ts` (Task 3)
- Modify docs: `apps/web/README.md` (data model and roles), `docs/` pages that name `brandId` or global roles

**Schema (names may be adjusted; the invariants may not):**
- `Company { id, name, slug @unique, website, status: 'waiting'|'active'|'declined'|'disabled' (String + CHECK constraint in the
  migration), statusChangedAt, createdById, createdAt }`, `@@unique([id])` is implied; children reference `(id)`.
- `Membership { id, userId, companyId, role (CHECK owner|admin|editor), createdAt; @@unique([userId, companyId]); @@index([companyId]) }`.
- `User`: drop `role`; keep `disabled` (account-wide, set by nobody in v2 except tests; staff disable companies, not users).
- `Session.activeCompanyId String?` (no FK action that deletes sessions; a stale id is treated as "none").
- `Invite`: `companyId`, `role` (CHECK admin|editor), `@@index([companyId, email])`.
- `companyId` + `@@unique([id, companyId])` on every parent; composite FKs: `Post(batchId, companyId) → Batch`, `Delivery(postId,
  companyId) → Post`, `ChannelRoute(accountId, companyId) → BufferAccount`, `BrandLookComposition(lookId, companyId) → BrandLook`.
- `companyId` on: `AuditLog` (nullable only for account-level events such as a password reset, never shown to any company),
  `BufferAccount` (`@@unique([companyId, name])`), `ChannelRoute` (`@@id([companyId, network])`), `AiProvider`, `AiCall` (`@@index([companyId,
  at])`), `SearchSetting` (`@@id([companyId])`), `VaultItem`, `Batch` (`@@unique([companyId, name])`), `Post`, `Delivery`, `ActivityRun`,
  `BrandProfile` (`@@id([companyId])`, one per company), `DesignReference`, `BrandLook` (`@@unique([companyId, slug])`),
  `BrandLookComposition`, `BrandSeries` (`@@unique([companyId, slug])`).
- `AppSetting` deleted; `PlatformSetting { key @id, value Json }`; `CompanySetting { companyId, key, value; @@id([companyId, key]) }`.
- `StaffUser`, `StaffSession`, `StaffAccount`, `StaffVerification` (tables `staff_users`, `staff_sessions`, …; same columns Better
  Auth needs; no relation to `User`); `StaffAuditLog { id, at, staffId, action, companyId?, detail }`.

**Interfaces:**
- Produces:
  ```ts
  export interface CompanyScope { companyId: string }
  export interface Member { userId: string; companyId: string; role: Role; status: CompanyStatus }
  export type CompanyStatus = 'waiting' | 'active' | 'declined' | 'disabled';
  export const COMPANY_MODELS: readonly string[];                    // Prisma model names that carry companyId
  export function forCompany(prisma: PrismaClient, companyId: string): ScopedDb; // $extends query extension
  export function companyScope(c: Context<AppEnv>): CompanyScope;    // from c.get('member'); throws 500 if middleware missing
  export function scopedDeps(c: Context<AppEnv>, deps: Deps): ScopedDeps;  // Deps & { scope; db: ScopedDb }
  export const requireMember: (deps) => MiddlewareHandler;           // 401 no session; sets 'member' or leaves it unset
  export const requireActiveCompany: MiddlewareHandler;              // 404 no company selected or not a member; 403 {waitlist:true} if not active
  export const requireRole: (...roles: Role[]) => MiddlewareHandler; // 403 inside one's own company
  ```
- `forCompany` adds `companyId` to `where` of `findUnique(OrThrow)`, `findFirst(OrThrow)`, `findMany`, `count`, `aggregate`, `groupBy`,
  `update`, `updateMany`, `delete`, `deleteMany`, `upsert`, and to `data` of `create`, `createMany`, `upsert.create`; a `data.companyId`
  or `where.companyId` that differs throws. Models outside `COMPANY_MODELS` pass through untouched.

- [ ] **Step 1: Write failing tests.**
  - `scope.spec.ts` (Postgres): with two companies A and B each holding one row of every model in `COMPANY_MODELS`, for each model
    and each operation listed above, `forCompany(prisma, A)` sees and changes only A's row (B's row unchanged after `updateMany`,
    `deleteMany`; `findUnique({ where: { id: bRow.id } })` is `null`); `create({ data: { companyId: B } })` through A's client throws;
    a `Post` whose `batchId` is B's batch cannot be created with `companyId: A` (composite FK error).
  - `company-scope-lint.spec.ts`: reads every `src/server/**/*.ts` (not specs) and fails on `prisma.<m>.` for `m` in `COMPANY_MODELS`
    outside `scope.ts`, and on `$queryRaw`/`$executeRaw` text naming a company table outside an explicit allowlist (each entry with a
    one-line reason, e.g. `healthz SELECT 1`). Assert the file list is non-empty.
  - `companies.spec.ts`: `GET /api/companies` lists only the caller's memberships with role and status; `POST /api/session/company`
    with a company the user is not a member of → 404 (same body as an unknown id); with a member company → 200 and `/api/me` shows it
    active; a second session of the same user keeps its own active company; a request to a company route with no company selected → 404;
    with a `waiting` company → 403 `{ waitlist: true }`; an editor on an owner/admin route → 403.
- [ ] **Step 2: Run them**: `npm test --workspace @qerr/web -- scope company-scope-lint companies`. Expected: fail (no `scope.ts`).
- [ ] **Step 3: Write the schema and regenerate the baseline** in place. Check the generated SQL has the CHECK constraints (add them
  by hand to the generated file and keep a comment pointing at `schema.prisma`) and the composite FKs.
- [ ] **Step 4: Write `scope.ts`, the middleware and `routes/companies.ts`**; mount: public routes → `requireUser` → `/api/me`,
  `/api/companies`, `/api/session/company` → `requireActiveCompany` → every company route family.
- [ ] **Step 5: Thread the scope mechanically** through routes and services (Files above). Map today's `requireRole('admin')` to
  `requireRole('owner', 'admin')`. No behaviour beyond scoping changes here; wave-2 tasks own the per-family edge cases.
- [ ] **Step 6: Move the existing specs onto `makeCompany`/`asMember`.** A spec that asserted a global admin now asserts an owner.
- [ ] **Step 7: Prove nothing is left**: `grep -rnE "brandId|DEFAULT_BRAND_ID|brandScope|LookScope|appSetting|bootstrapAdmin|BOOTSTRAP_ADMIN|user\.role" apps/web/src apps/web/prisma docs README.md apps/web/README.md deploy`
  Expected: no hits (except `render-queue.ts`, left to Task 3).
- [ ] **Step 8: Run** `npm test --workspace @qerr/web` (the whole web suite: this task touches every route) and `npm run typecheck`.
- [ ] **Step 9: Commit** `feat(web)!: scope every row to a company with memberships and roles`

### Task 2: The engine and the AI library take the brand folder per call

Wave 1. Touches only `packages/`.

**Files:**
- Modify: `packages/engine/lib/core.ts` (`brandDir()` stays for the CLI and tests only; comment says so), `lib/design/brand.ts`
  (`loadBrand/loadLook/loadDirection/loadEmoji({ root, dir })`: `dir` is required when no `file`; no default read of `BRAND_DIR`),
  `lib/design-render.ts` (`designBlockProblems`, `designGraphicNeeds`, `designScreenNeeds`, `renderDesignBlock` take `brandDir`),
  `lib/batch.ts` (validation takes `brandDir`), every CLI entry point in `packages/engine` and `scripts/` (passes `brandDir()` explicitly)
- Modify: `packages/ai/src/context.ts`, `prompts.ts`, `draft.ts`, `direction.ts` and every exported function that reads the brand or a
  brand prompt: take `brandDir` in their options; `packages/ai/src/index.ts` types
- Create: `packages/engine/test-brand-dir-per-call.ts`, `packages/ai/test-brand-dir-per-call.ts`
- Modify docs: `docs/design.md`, `docs/ai.md` (where they say the library reads `BRAND_DIR`)

**Interfaces:**
- Produces: every brand-reading export takes `{ brandDir: string }` (a path relative to the repository root, checked to stay inside it,
  as `brandDir()` checks today). The web wrappers that call them are updated by Task 9; until then Task 9's branch is the only caller
  that changes. To keep `apps/web` compiling on this branch, update the web call sites to pass `brandState().dir` (one-line changes in
  `services/render.ts`, `look-render.ts`, `ai-design.ts`, `ai.ts`); Task 9 replaces them.

- [ ] **Step 1: Write failing tests.** Engine: with `process.env.BRAND_DIR = 'brands/demo'`, `loadBrand({ dir: 'brands/pennyhive' })`
  returns Pennyhive's name; `designBlockProblems(design, { brandDir: 'brands/tallyho' })` judges against Tallyho's look; calling a
  brand loader with neither `dir` nor `file` throws (no silent default). A grep test: no file under `packages/engine/lib` or
  `packages/ai/src` except `core.ts` contains `BRAND_DIR` or `brandDir(`. AI: `draftBatch` with a fake provider and
  `brandDir: 'brands/pennyhive'` while `BRAND_DIR=brands/demo` sends Pennyhive's name and Pennyhive's prompt override if it has one.
- [ ] **Step 2: Run** `node --test packages/engine/test-brand-dir-per-call.ts packages/ai/test-brand-dir-per-call.ts`. Expected: fail.
- [ ] **Step 3: Thread `brandDir`** through the files listed; CLI entry points resolve it once with `brandDir()` and pass it down.
- [ ] **Step 4: Render one post with `brands/demo` and one with `brands/pennyhive`** in one process, one at a time, and look at both
  images: each carries its own brand.
- [ ] **Step 5: Run** `npm test --workspace @qerr/engine`, `npm test --workspace @qerr/ai`, `npm run test:scripts`, `npm run typecheck`.
- [ ] **Step 6: Commit** `refactor(engine,ai): take the brand folder per call instead of BRAND_DIR`

### Task 3: The render queue takes companies in turn

Wave 1. Owns `apps/web/src/server/services/render-queue.ts` and `render-queue.spec.ts` only.

**Files:**
- Modify: `services/render-queue.ts` (`RenderTicket.brandId` → `companyId`; selection order), `render-queue.spec.ts`

**Interfaces:**
- Produces: `RenderTicket { companyId: string; class: RenderClass; supersedeKey?: string; deadline?: number }`. Supersede keys are per
  `(companyId, supersedeKey)`. Selection (as ruled in the Task 15 review, replacing the posts-first order first planned here): the
  company whose last job was handed out longest ago first (never served counts as oldest); within that company, previews, then gate
  jobs, then posts; within a class, first come first served.
  `RENDER_QUEUE_MAX` stays global and adds a per-company cap `RENDER_QUEUE_MAX_PER_COMPANY` (default `ceil(max / 2)`), so one company
  cannot fill the queue: past it the company gets `{ status: 'busy' }`.

- [ ] **Step 1: Write failing tests** (fake `run`, `concurrency: () => 1`): A submits 5 `post` jobs, then B submits 1 `post` job → B's
  runs second, not sixth; A, B, C each with 3 → order A B C A B C A B C; a `preview` from B runs within one round of turns, not behind all of A's `post` jobs
  (company first, as ruled in the Task 15 review); a supersede key `x` from A does not supersede `x` from B; A filling its per-company cap gets `busy` while B is still queued.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- render-queue`. Expected: the new cases fail.
- [ ] **Step 3: Implement** the selection with a `lastServed: Map<companyId, seq>`; keep it O(n) per pick (n ≤ `RENDER_QUEUE_MAX`).
- [ ] **Step 4: Run** the focused spec and `npm run typecheck` (callers still pass `brandId` on this branch only if Task 1 has not
  merged; the wave-1 merge renames them — note it in the report).
- [ ] **Step 5: Commit** `feat(web): take render jobs round-robin by company`

---

### Task 4: Vault and library stay inside their company

Wave 2. Owns `routes/vault.ts`, `services/vault.ts`, `services/vault-rules.ts`, `services/ai-vault.ts`, `services/graphics.ts`,
`services/design-images.ts`, `services/screen-framing.ts` and the matching specs.

**Files:**
- Modify: the files above (remove the literal `BRAND_ID` filter in `routes/vault.ts`, now done by `forCompany`); any lookup of a vault
  id named inside a post design or a look (graphics, screens, avatars) goes through the scoped client
- Create: `apps/web/src/server/vault-isolation.spec.ts`

- [ ] **Step 1: Write failing tests**: company B's member, with A's vault item id, gets 404 on read, update, confirm, delete, file
  download and picture probe; B's vault list never includes A's items; a B post design naming A's vault id as a picture or graphic is
  refused at save and at render ("not found", same as a missing id); `staleFigureDays` set in A does not change B's stale figures.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- vault-isolation`. Expected: the design-reference cases fail (ids inside JSON
  are not scoped by the extension).
- [ ] **Step 3: Fix** every path the tests find.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- vault ai-vault graphics design-images screen vault-isolation` and `npm run typecheck`.
- [ ] **Step 5: Commit** `fix(web): keep vault items and pictures inside their company`

### Task 5: Batches, posts, review, scheduling and delivery stay inside their company

Wave 2. Owns `routes/batches.ts`, `review.ts`, `schedule.ts`, `overview.ts`, `activity.ts`, `audit.ts`, `post-kinds.ts`;
`services/batches.ts`, `posts.ts`, `post-view.ts`, `post-model.ts`, `approval*.ts`, `schedule.ts`, `delivery-state.ts`,
`currency-check.ts`, `activity.ts`; `audit.ts` (server root).

**Files:**
- Modify: the files above
- Create: `apps/web/src/server/batches-isolation.spec.ts`

- [ ] **Step 1: Write failing tests**: with A's batch, post and delivery ids, B's member gets 404 on every batches, posts, review,
  schedule, plan, send (draft and live), refresh and resolve-`unknown` route; B's overview, activity and audit lists hold nothing of
  A's; `allowDirectLive` turned on in A leaves B's live sends refused from drafts; a series id or post kind from A named in B's post
  is refused; two companies may each have a batch named "Week 1".
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- batches-isolation`. Expected: fail where JSON-held ids or per-company settings
  are read globally.
- [ ] **Step 3: Fix** what the tests find. The send refusals of AGENTS.md rules 2–4 keep their wording and order; only scoping changes.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- batches review schedule approval overview activity audit batches-isolation`
  and `npm run typecheck`.
- [ ] **Step 5: Commit** `fix(web): keep batches, posts and deliveries inside their company`

### Task 6: Looks, series, design references and previews stay inside their company

Wave 2. Owns `routes/looks.ts`, `series.ts`, `design-preview.ts`, `suggest.ts`, `setup.ts`; `services/looks.ts`, `look-copy.ts`,
`series.ts`, `design-preview.ts`, `ai-design.ts`, `google-fonts.ts`.

**Files:**
- Modify: the files above (look refs `own:<slug>` resolve within the scope; `activeLookRef` is read from the company's `BrandProfile`)
- Create: `apps/web/src/server/looks-isolation.spec.ts`

- [ ] **Step 1: Write failing tests**: B cannot read, copy, publish, activate or preview A's own look by slug or composition id (404);
  B may create a look with the same slug as A's; B's active look ref naming A's slug is refused; A's design references and series are
  invisible to B; the AI designer for B is never offered A's looks.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- looks-isolation`. Expected: fail where refs are resolved without the scope.
- [ ] **Step 3: Fix** what the tests find.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- looks looks-mix series design-preview ai-design setup suggest looks-isolation`
  and `npm run typecheck`.
- [ ] **Step 5: Commit** `fix(web): keep looks, series and references inside their company`

### Task 7: Keys and usage per company

Wave 2. Owns `routes/buffer-accounts.ts`, `routing.ts`, `ai-settings.ts`; `services/buffer-accounts.ts`, `routing.ts`, `channels.ts`,
`ai-config.ts`, `ai-settings.ts`, `ai-jobs.ts` (budget reads only); `engine/buffer.ts`.

**Files:**
- Modify: the files above. Budgets (`aiMonthlyBudgetUsd`) and research topics become `CompanySetting` keys; spend is summed from
  `AiCall` where `companyId` is the scope; every `AiCall` written records `companyId`.
- Create: `apps/web/src/server/keys-isolation.spec.ts`
- Modify docs: `docs/ai.md` (budgets per company), `apps/web/README.md` (Settings, Channels and AI are per company)

- [ ] **Step 1: Write failing tests**: B lists no Buffer account, route, AI provider or search setting of A's; B cannot test, edit or
  delete A's by id (404); B may name a Buffer account "Main" when A has one; a route for `linkedin` in A and one in B coexist and B's
  send resolves B's account only; B with no AI provider cannot draft even though A has one (the job says "add an AI provider", with no
  hint of A); A's spend does not count against B's budget; no response body contains a key beyond its last four (fake keys built at run
  time, asserted absent from every JSON body and log line captured).
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- keys-isolation`. Expected: fail (budget and spend are global today).
- [ ] **Step 3: Fix** what the tests find.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- buffer-accounts routing ai-settings ai-jobs keys-isolation` and `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(web): keep keys, routes and AI budgets per company`

### Task 8: Team — memberships, roles and email invites

Wave 2. Owns `routes/users.ts` (renamed `routes/team.ts`), `routes/invites.ts`, `routes/invite-tokens.ts`; web
`pages/Users.tsx` (renamed `pages/settings/Team.tsx`), `pages/AcceptInvite.tsx`.

**Files:**
- Modify/rename: the files above; `app.ts` mount `/api/team`; `App.tsx` route `/settings/team`; `mail.ts` adds `inviteEmail(company, role)`
- Create: `apps/web/src/server/team.spec.ts`, `testing-team.ts`
- Modify docs: `apps/web/README.md` (team and roles)

**Interfaces:**
- `GET /api/team` (members of the active company: name, email, role, joined); `POST /api/team/invites { email, role: 'admin'|'editor' }`;
  `DELETE /api/team/invites/:id`; `PATCH /api/team/members/:userId { role }`; `DELETE /api/team/members/:userId`;
  `GET /api/invites/:token` (public: company name, inviter name, role, whether the email has an account);
  `POST /api/invites/accept { token, name?, password? }` (new user: name and password; existing user: must be signed in as that email).
- Rules: owners and admins invite; only an owner grants or removes `admin` or `owner`; an admin removes editors only; nobody changes
  their own role; a company always keeps at least one owner (demoting or removing the last owner, or the last owner leaving, is refused);
  removing a member deletes their sessions' `activeCompanyId` for that company. Invites are bound to the company that made them; an
  invite for a company that is not `active` cannot be created or accepted.

- [ ] **Step 1: Write failing tests** for every rule above, plus: accepting an invite as an existing user adds a membership and keeps
  their other companies; accepting while signed in as a different email is refused; a revoked, expired or used token answers the same
  404; B's owner cannot list, revoke or accept A's invites; the invite email names the company and role and carries no key.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- team invites`. Expected: fail.
- [ ] **Step 3: Implement** the routes, the Team page (members, pending invites, role select limited to what the viewer may grant) and
  the accept page (two forms: new account; "sign in to accept" for an existing one).
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- team invites users` and `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(web): invite teammates to a company by email with owner, admin and editor roles`

### Task 9: The brand per company

Wave 2, after Tasks 1 and 2. Owns `services/brand-settings.ts`, `brand.ts`, `routes/brand.ts`, `services/render.ts`,
`services/look-render.ts`, `ai.ts`, `seed.ts`, `app.ts`'s `/api/app` and `/brand/logo-mark.png`.

**Files:**
- Modify: the files above. `syncBrand(deps)` → `brandDirFor(deps, scope): Promise<BrandState>` (materialises into
  `state/brands/<companyId>/<hash>/` when the profile or its files changed; never writes `process.env`); `brandInfo()` →
  `brandInfoFor(state)`; `/api/app` returns only `{ appName }`; the logo moves to `GET /api/brand/logo-mark.png` behind
  `requireActiveCompany`; a company with no saved brand renders with `brands/demo` read-only (`BRAND_DIR` default) until its first save,
  and that is shown in Settings, Brand.
- Modify: `seed.ts` → `seedCompany(deps, scope, pack)`: imports a pack's `vault.json` and settings into one named company; called only
  by `apps/web/scripts/seed-company.ts --company <slug> --pack brands/<name>` (no automatic seeding at start); `SEED_SECRETS_B64`
  seeds that company's keys only.
- Create: `apps/web/src/server/brand-per-company.spec.ts`
- Modify: `.gitignore` (`state/` already covers `state/brands/`; check), `AGENTS.md` rules 7, 10, 12 and 14 (`state/brands/<companyId>/`
  instead of `state/brand/`; `BRAND_DIR` only for the CLI and tests), `README.md`, `apps/web/README.md`, `docs/design.md`, `deploy/`

- [ ] **Step 1: Write failing tests**: A and B save different brand names and colours; `brandDirFor` gives two folders under
  `state/brands/<id>/`; rendering A's post, then B's, then A's (interleaved, one at a time, `RENDER_CONCURRENCY=1`) gives images whose
  recorded brand name matches each company; `process.env.BRAND_DIR` is unchanged after all three; B cannot fetch A's logo; a second
  save with no change reuses the folder; folders of an older hash are removed after the existing grace period; `/api/app` holds no
  brand; `seedCompany` into A leaves B empty.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- brand-per-company`. Expected: fail.
- [ ] **Step 3: Implement**; pass `brandDir` to every engine and AI call (replacing Task 2's `brandState().dir` stopgaps).
- [ ] **Step 4: Render** one post for two companies with different brands, one at a time, and look at both images.
- [ ] **Step 5: Run** `npm test --workspace @qerr/web -- brand brand-settings brand-style render look-render ai-design seed brand-per-company`
  and `npm run typecheck`.
- [ ] **Step 6: Commit** `feat(web)!: materialise each company's brand in its own folder`

### Task 10: Storage per company

Wave 2. Owns `storage/*`, `routes/local-storage.ts`, `services/image-header.ts`, the media copy step of sending (the function that
copies a file under the public prefix; if it lives in `engine/pipeline.ts` this task owns that file).

**Files:**
- Modify: the files above. Private keys are `<companyId>/<area>/<random>/...` (Task 1); `publicKeyFor(scope, ...)` returns
  `<S3_PREFIX><companyId>/...`; `assertCompanyKey(scope, key)` refuses (as not found) any private key not starting with
  `<companyId>/`, called by every read, presign and delete; the local-storage route resolves the company from the session and refuses
  others' keys with 404.
- Create: `apps/web/src/server/storage-isolation.spec.ts`
- Modify: `AGENTS.md` rule 13 (public prefix holds `<S3_PREFIX>/<companyId>/...`), `README.md`, `apps/web/README.md`, `deploy/README.md`

- [ ] **Step 1: Write failing tests** (memory and local storage): B cannot presign, read or delete a key of A's even when it knows it;
  the local-storage route answers 404 to B for A's key; sending A's post copies media only under `<prefix>A/`; nothing but files about to
  be posted appears under the public prefix after a draft send; `assertSafeKey` still refuses `..`.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- storage storage-isolation`. Expected: fail.
- [ ] **Step 3: Implement.** Bucket policy and ACLs are never changed (rule 13).
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- storage storage-isolation carousel-media render` and `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(web): prefix every stored file with its company`

### Task 11: Jobs carry and re-check the company

Wave 2. Owns `jobs/types.ts`, `jobs/handlers.ts`, `jobs/index.ts`, `jobs/fake.ts`, `services/activity.ts` (run creation only).

**Files:**
- Modify: the files above. Every payload in `JobPayloads` gains `companyId: string` (except `refresh-sweep`, which fans out per active
  company). Every handler starts with `const scope = await jobScope(deps, payload)`: loads the company, refuses unless `active`, loads the
  named row through `forCompany` and refuses if missing (the row belongs to another company or is gone); the refusal ends the
  ActivityRun with a reason and never retries. `send-batch` keeps `retryLimit: 0`; `unknown` handling is unchanged.
- Create: `apps/web/src/server/jobs-company.spec.ts`

- [ ] **Step 1: Write failing tests**: a `render-post` payload with A's `postId` and B's `companyId` does nothing and records "not found";
  a `send-batch` for A enqueued, then A disabled, sends nothing when run; `refresh-sweep` enqueues refreshes only for active companies;
  an `AiCall` written by a `draft-batch` job carries the job's company; a payload with no `companyId` is refused at enqueue (type) and
  at run (guard).
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- jobs-company`. Expected: fail.
- [ ] **Step 3: Implement**; enqueue sites pass `scope.companyId` (one-line changes in services owned by Tasks 4–7: write them as a
  list in the report if a merge conflict is likely; they are type errors after this task, so the merge cannot miss one).
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- jobs ai-jobs render schedule jobs-company` and `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(web): carry the company in every job and refuse a mismatch`

### Task 12: Sign-up, email verification, company creation and the waitlist

Wave 2. Owns `auth.ts` sign-up settings, `routes/signup.ts` (new), `routes/companies.ts` (`POST`), web `pages/SignUp.tsx`,
`pages/CreateCompany.tsx`, `pages/Waitlist.tsx`, `pages/Login.tsx`, `mail.ts` (verification, waitlist received/approved/declined
templates; Task 16 sends the last two).

**Files:**
- Modify: `auth.ts` (`disableSignUp: false`, `requireEmailVerification: true`, `emailVerification.sendVerificationEmail`; sign-in with an
  unverified email is refused), `config.ts` (no new secret), `app.ts`, `App.tsx`
- Create: `apps/web/src/server/signup.spec.ts`, `waitlist-gate.spec.ts`
- Modify docs: `README.md` (how people join), `apps/web/README.md` (sign-up, waitlist, `PlatformSetting` `waitlist`), `docs/` as needed

**Interfaces:**
- `POST /api/companies { name, website }` (signed-in, verified): creates the company (`slug` from the name, unique with a suffix),
  the owner membership, sets it active in the session; status `waiting`, or `active` when `PlatformSetting` `waitlist` is `false`.
  At most 3 companies created per user per day (rate limit).
- `GET /api/waitlist` → `{ status }` of the active company for the waiting page.

- [ ] **Step 1: Write failing tests.**
  - `signup.spec.ts`: sign-up sends a verification email (fake mailer) and answers the same for a new and an already-registered email;
    sign-in before verification is refused; after verification the user creates a company and is its owner, status `waiting`;
    with `waitlist=false` it starts `active`; a user may create a second company and switch between them.
  - `waitlist-gate.spec.ts`: builds the list of every company route from the Hono app's route table (assert non-empty) and, for a
    `waiting`, a `declined` and a `disabled` company's owner, calls each with a plausible method and asserts 403 `{ waitlist: true }`
    (or 404 for `declined`/`disabled`, as Task 1 decided — keep one rule and test it); `/api/me`, `/api/companies`,
    `/api/session/company`, `/api/waitlist` still answer.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- signup waitlist-gate`. Expected: fail.
- [ ] **Step 3: Implement** the server and the pages: sign up → check your email → create company → "You're on the waitlist" (company
  name, what happens next, sign out, create or switch company). No settings, keys or nav are reachable from the waiting page.
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- signup waitlist-gate companies mail rate-limit` and `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(web): let people sign up and create a company that waits for approval`

### Task 13: The company switcher and the company picker

Wave 2. Web client only: `web/src/` layout header, `api` client, `pages/PickCompany.tsx` (new), `App.tsx` (one route), the query cache.

**Files:**
- Modify: the app shell (header), the API client (`/api/me` shape from Task 1), `App.tsx`
- Create: `pages/PickCompany.tsx`, `apps/web/web/src/company-switch.spec.tsx` (vitest + testing-library if already a dev dependency;
  otherwise a pure test of the routing function that decides where a signed-in user lands)

- [ ] **Step 1: Write failing tests**: a user with no active company and several memberships lands on the picker; with one, it is
  selected automatically; switching calls `POST /api/session/company`, clears every cached company query and lands on Home; a waiting
  company in the list is marked and opens the waiting page.
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- company-switch`. Expected: fail.
- [ ] **Step 3: Implement** the switcher (company name with a menu listing the user's companies with role and status, plus "Create a
  company") and the picker.
- [ ] **Step 4: Run** the focused test and `npm run typecheck`; open the app with two companies and switch both ways.
- [ ] **Step 5: Commit** `feat(web): switch between companies and pick one after signing in`

### Task 14: The staff app

Wave 2. New workspace `apps/staff`; touches nothing in `apps/web/src` or `apps/web/web`.

**Files:**
- Create: `apps/staff/package.json` (`@qerr/staff`, `engines.node >=22.18`), `tsconfig*.json`, `prisma.config.ts` (schema path
  `../web/prisma/schema.prisma`; generates its own client; never runs `migrate`), `src/server/{index,app,auth,config,middleware,deps}.ts`,
  `src/server/testing.ts`, `src/server/staff-auth.spec.ts`, `scripts/create-staff.ts`, `web/` (sign-in page and an empty Companies page),
  `vitest.config.ts`
- Modify: root `package.json` (workspace, `test:staff` in `test`, typecheck includes `apps/staff`), `Dockerfile` (build both apps),
  `deploy/docker-compose.yml` (a `staff` service on its own port, its own `STAFF_URL`, `STAFF_AUTH_SECRET`), `deploy/README.md`,
  `README.md`, `AGENTS.md` rule 9 (`apps/web` and `apps/staff` have runtime dependencies) and rule 1 (`STAFF_AUTH_SECRET` is a secret)

**Interfaces:**
- Better Auth instance with `user.modelName: 'staffUser'`, `session.modelName: 'staffSession'`, `account.modelName: 'staffAccount'`,
  `verification.modelName: 'staffVerification'`, `disableSignUp: true`, `advanced.cookiePrefix: 'qerr-staff'`, its own secret
  (`STAFF_AUTH_SECRET`, refused at start if equal to `BETTER_AUTH_SECRET`), `trustedOrigins: [STAFF_URL]`; same security headers,
  origin check and rate limits as the company app (copied, not imported from `apps/web`).
- `scripts/create-staff.ts --email x --name y` reads the password from stdin without echo (never from argv or env), at least 12
  characters; prints nothing secret.

- [ ] **Step 1: Write failing tests** (`staff-auth.spec.ts`): a staff user created by the script's function can sign in; a company user's
  email and password do not sign in to staff; a company app session cookie sent to the staff app is 401; a staff cookie sent to the
  company app (built with `apps/web`'s `createTestApp`) is 401; sign-up is refused; a request from the company origin is refused by the
  origin check; start refuses equal secrets.
- [ ] **Step 2: Run** `npm test --workspace @qerr/staff`. Expected: fail.
- [ ] **Step 3: Implement** the app, the CLI and the deployment wiring.
- [ ] **Step 4: Run** `npm test --workspace @qerr/staff`, `npm run typecheck`; start both apps locally and sign in to each.
- [ ] **Step 5: Commit** `feat(staff): add the staff app with its own accounts and sessions`

---

### Task 15: Wire every render through the fair queue

Wave 3, after Tasks 3, 9 and 11.

**Files:**
- Modify: `services/render.ts` (the `render-post` job's draw goes through `submit({ companyId, class: 'post', supersedeKey: postId })`),
  `routes/design-preview.ts` and `services/design-preview.ts` (class `preview` instead of `withPreviewSlot`), the look gate (class
  `gate`), `services/render-limit.ts` (only the queue calls `withRenderSlot`), the header comment of `render-queue.ts` ("Not wired in yet"
  removed)
- Create: `apps/web/src/server/render-fair.spec.ts`

- [ ] **Step 1: Write failing tests**: with a fake drawer and `RENDER_CONCURRENCY=1`, A enqueues 10 `render-post` jobs and B one; B's
  post is drawn second; B's preview while A's posts wait is drawn after at most one of A's; a superseded or expired render leaves the
  post's state as "not rendered yet" and is retried by the next request, never marked failed; no code outside `render-queue.ts` calls
  `withRenderSlot` (grep assertion).
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- render-fair`. Expected: fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test --workspace @qerr/web -- render render-queue render-limit design-preview look-render render-fair` and
  `npm run typecheck`; render one real post for each of two companies, one at a time, and look at both.
- [ ] **Step 5: Commit** `feat(web): draw every render through the round-robin queue`

### Task 16: Staff approve, decline, disable and re-enable companies

Wave 3, after Tasks 12 and 14.

**Files:**
- Create: `apps/staff/src/server/routes/companies.ts`, `apps/staff/web/src/pages/Companies.tsx`, `apps/staff/src/server/companies.spec.ts`,
  `apps/staff/src/server/mail.ts` (or import the templates Task 12 wrote by copying them; the staff app imports nothing from `apps/web`)
- Modify docs: `deploy/README.md`, `README.md` (the staff app)

**Interfaces:**
- `GET /api/companies?status=waiting` → `[{ id, name, website, status, createdAt, owner: { name, email } }]` — exactly these fields;
  no counts, settings, keys, brand, posts or members beyond the owner.
- `POST /api/companies/:id/approve` (waiting → active), `/decline` (waiting → declined), `/disable` (active → disabled),
  `/enable` (disabled → active). Any other transition → 409. Each writes `StaffAuditLog` and a company `AuditLog` row ("Qerr staff").
  Approve and decline email every owner. Disabling ends nothing in Buffer; posts already in Buffer stay (rule 4: nothing is retried or
  deleted automatically), and the company's jobs refuse from then on (Task 11).
- `PlatformSetting` `waitlist` on/off (`GET/PUT /api/platform/waitlist`).

- [ ] **Step 1: Write failing tests**: each allowed transition and each refused one; the list's JSON keys are exactly the ones above
  (assert the key set); approve emails the owner (fake mailer) and the company's next request succeeds; disable makes the next company
  request 403/404 per Task 12's rule and the next job refuse; a staff route without a staff session is 401.
- [ ] **Step 2: Run** `npm test --workspace @qerr/staff`. Expected: fail.
- [ ] **Step 3: Implement** the routes and the page (waiting first, then all; approve/decline with a confirm).
- [ ] **Step 4: Run** `npm test --workspace @qerr/staff`, `npm test --workspace @qerr/web -- waitlist-gate jobs-company` and `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(staff): approve, decline, disable and re-enable companies`

### Task 17: The isolation sweep and the docs

Wave 3, after every other task.

**Files:**
- Create: `apps/web/src/server/company-isolation-sweep.spec.ts`
- Modify: `AGENTS.md` (read end to end: no rule still says one brand, `state/brand/`, global roles, admin/editor only, or a global
  `allowDirectLive`), `README.md`, `apps/web/README.md`, `docs/` (every page that names a removed route, env var or setting), `deploy/`

- [ ] **Step 1: Write the sweep**: two active companies A and B, each filled through the API with one of everything (vault item with a
  file, batch with a post and a render, delivery, look, composition, series, design reference, Buffer account, route, AI provider,
  search setting, invite, member). Enumerate the app's route table (assert non-empty); for every route with a path id, call it as B's
  owner with A's id: expect 404 with the missing-id body; for every list route as B, expect no A id anywhere in the JSON (string search
  over the body for every A id). Then enumerate `COMPANY_MODELS` and assert each has a row for A and B (so the sweep covers every model).
- [ ] **Step 2: Run** `npm test --workspace @qerr/web -- company-isolation-sweep`. Expected: pass; any failure is a real leak — fix it
  in the owning service with a focused test, never by changing the sweep.
- [ ] **Step 3: Update the docs** listed; `grep -rnE "state/brand/|BRAND_DIR|admin or editor|BOOTSTRAP_ADMIN" AGENTS.md README.md apps/*/README.md docs deploy`
  and resolve each hit (remaining `BRAND_DIR` mentions say "CLI and tests only").
- [ ] **Step 4: Run** the full `npm test` (engine, AI, scripts, web, staff) and `npm run typecheck`.
- [ ] **Step 5: Commit** `test(web): sweep every route for cross-company access` and `docs: describe companies, teams and the staff app`

---

## Open questions (for the owner before or during wave 1)

1. **A refused non-active company: 403 or 404?** The plan answers 403 `{ waitlist: true }` for the company's own members while
   `waiting` (so the app can show the waiting page) and treats `declined`/`disabled` the same way with their status. Confirm, or ask for
   404 on declined/disabled.
2. **Staff "publish packs".** The spec lists it in the staff portal's v2 scope, but packs are Stage 3. This plan leaves pack publishing
   to the Stage 3 plan.
3. **Ownership transfer and leaving.** The plan lets an owner promote another member to owner and then step down; there is no
   one-click transfer and no company deletion in Stage 1. Confirm that is enough.
4. **`AuditLog.companyId` nullable for account events** (password reset, sign-up): the plan keeps them out of every company's audit
   page. Alternative: a separate `AccountAuditLog`.
5. **Where the schema lives.** `apps/staff` generates its client from `apps/web/prisma/schema.prisma` and only `apps/web` migrates. A
   shared `packages/db` would be cleaner but moves every Prisma path; the plan does not do it.
6. **Seeding.** Automatic seeding at start is replaced by `scripts/seed-company.ts --company <slug>`. Confirm deployments do not need
   a company created at first start.
