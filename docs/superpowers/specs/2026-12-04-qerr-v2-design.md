# Qerr v2: a rules-driven social tool for startups

Status: design, agreed in conversation on 4 Dec 2026. Not built.

## Intent and why

Qerr today is a self-hosted design-and-scheduling tool for one brand per server, with a deep design toolkit (looks, compositions,
art layers, type levels, overlap allowances) exposed to the person using it. v2 turns it into a product **startups sign up for**:
companies that cannot yet afford a designer or a social media manager. A company sets its brand up once as **rules** (its layouts,
facts, pictures and occasions, each saying how and when it may be used) and the AI and the engine produce consistent, on-brand posts
from those rules. The person using it is a founder or a small team, not a designer.

Success: a startup signs up, is approved, connects its AI key and Buffer, lets the AI draft its brand and layouts from its website, tweaks them,
adds facts and pictures with simple usage rules, and gets weekly batches that respect every rule, without touching expert controls.

## Goals

- Many companies on one deployment; people sign up and create a company, which waits on a waitlist until Qerr staff approve it;
  the owner invites teammates; one person may belong to several companies
  and switches between them.
- Each company brings its own AI keys and its own Buffer accounts.
- One template format. Templates come from three places: AI-drafted from the company's website, layout packs the Qerr team
  publishes (importable, Canva-like), and later a public library people contribute to.
- A rules layer on facts, pictures, layouts and occasions, enforced in code, not only asked of the AI.
- A simple default experience; expert design controls still exist but are tucked away.
- The whole repository in TypeScript.

## Non-goals (for v2)

- Billing, plans, hosted AI keys. (Later: Qerr provides the AI with usage plans. v2 only records usage per company so that is possible.)
- Opening the public template library to outside contributors (v2 ships the pack format, import and staff publishing; contribution
  and review come after).
- Rewriting in another language. Go was considered and rejected (see Approaches).
- Removing the engine's design checks or any safety rule in AGENTS.md.

## Anti-goals (failure even if it technically works)

- One company can read, render with, send through or even detect another company's data, keys or files.
- A rule (use once, occasion-only, background-only, must-include wording) is only a prompt hint and can be broken by the AI.
- The founder has to understand looks, compositions or art layers to get a good post.
- Live sending or any refusal in AGENTS.md (drafts first, explicit go-ahead, `unknown` handling) is weakened by the refactor.
- An imported or contributed pack can run code, reach the network or bypass validation.

## Constraints

- **No backwards compatibility.** The platform is not live: v2 starts from a fresh schema (migrations squashed into a new
  baseline), with no data migration, no conversion of stored batches and no compatibility code paths. Anything v2 replaces is
  deleted, not kept alongside.
- AGENTS.md stays in force; where v2 changes an assumption it states (one brand on disk under `state/brand/`, `BRAND_DIR`, global
  roles and settings), AGENTS.md and the docs are updated in the same change, never silently contradicted.
- Engine and AI library stay dependency-free at runtime (rule 9). TypeScript is run by Node's built-in type stripping, so only
  erasable syntax (no `enum`, `namespace`, parameter properties); `typescript` is a root dev dependency used only to type-check.
  Node minimum becomes 22.18 for every package (this server has 22.23).
- Keys stay encrypted with the platform `APP_ENCRYPTION_KEY`, shown as last four characters, never returned to the browser.
- One render Chrome at a time in development and agent work (rule 10).
- Templates, packs and post designs are data validated by the engine and reach the page only through the interpreter (rule 11).

## Approaches considered

- **A. Evolve this repository in stages (chosen).** TypeScript, then companies and teams, then the rules layer, then the startup
  experience and template library. The app keeps working and every test stays green at each stage; all safety work carries over.
- **B. A fresh web app reusing the engine.** Cleaner UI from day one, but auth, Buffer delivery, approval and refusal logic, the
  riskiest parts, would be rebuilt. Rejected: risk without matching gain.
- **C. Rewrite in Go.** Rendering is headless Chrome drawing HTML/CSS and the checks live around it, so Go would still drive Chrome
  and keep templates in HTML/CSS; ~100 engine test files of design fixes would be lost until ported; nothing in v2's goals is a
  language problem. Rejected.

## Stages and design

### Stage 0: TypeScript and one template format

**TypeScript.** Convert `packages/engine`, `packages/ai` and `scripts` (about 230 `.mjs` files, 38k lines including tests) to `.ts`.
Pass 1: rename, fix imports, `tsc --noEmit` passing with loose settings (`strict: false`, `allowJs` off), every test green. Pass 2:
turn on `strict` module by module, starting with what v2 changes most: `design/spec`, `design/look*`, `design/layout*`,
`ai/src/vault`, `ai/src/postcheck`. Root `npm run typecheck` checks all three workspaces and becomes part of rule 5.

**One template format.** Today four things describe a design: classic built-in layouts (`builtin-layouts.mjs`, a brand with
`activeLookRef: null`), own layouts (`BrandLayout`, `layout.mjs`), looks with compositions (`BrandLook`, `BrandLookComposition`,
`look.mjs`) and a post's own composition from the AI designer. v2 keeps the **look and composition** format as the only template
format: it is data, validated by `look-validate`, and already what the AI designer writes. Classic layouts and own layouts are
deleted: their code paths, tables, UI, prompts, tests and docs go. The engine's shipped looks remain as the source of the first
Qerr pack (see Packs). No converter is written.

Vocabulary for people: a **template** is one composition; a **template set** is a look (its compositions plus its type, colours
by role and spacing); a **pack** is one or more template sets published for import.

### Stage 1: companies and teams

**Data.** New `Company` (id, name, slug, createdAt) and `Membership` (userId, companyId, role `owner | admin | editor`, unique per
pair). `User.role` is replaced by membership roles. Staff are not users of the app at all (see Staff portal). `Invite` gains `companyId`. The existing `brandId` column
(today always `"brand"`) becomes `companyId` and is added to every company-owned table that lacks it: `BufferAccount`,
`ChannelRoute` (key becomes `[companyId, network]`), `AiProvider`, `AiCall`, `SearchSetting`, `AppSetting` (split into platform and
company settings), `VaultItem`, `Batch`, `Post` (via batch), `Delivery`, `ActivityRun`, `AuditLog`, `BrandProfile` (one per
company), `DesignReference`, `BrandLook`, `BrandLookComposition`, `BrandSeries`, plus the new rules tables. Unique constraints that
are global today (`BufferAccount.name`, `BrandLayout.slug`) become per company.

**Scoping.** The session carries the active company; every request resolves `{ userId, companyId, role }` from the membership (a
request for a company the user is not a member of is refused, 404 not 403). Every service takes this scope and filters by it;
the existing `LookScope` in `services/looks.ts` is the pattern. Jobs (render, send, AI) carry `companyId` and re-check it. Tests:
for each route family, a test that a second company's ids are invisible and unchangeable.

**Sign-up, the waitlist and switching.** Anyone can sign up (email verification) and create a company; they become its owner.
`Company.status` is `waiting | active | declined | disabled`; a new company starts `waiting`. While waiting, the owner can sign in
and sees only a "you're on the waitlist" page: no settings, no keys, no AI, no renders, no invites, no sending. Every company-scoped
route and job refuses a company that is not `active`, on the server. Staff approve or decline in the staff portal; the owner is
emailed either way. Owners and admins of an active company invite teammates; accepting an invite adds a membership to a new or
existing user. A user in several companies picks one at login and switches with a company switcher; the active company is per
session. Turning the waitlist off later is a platform setting that makes new companies start `active`.

**Staff portal.** A separate web app (`apps/staff`) in the monorepo, served on its own origin and port, sharing the database,
storage and engine but nothing else: its own `StaffUser` accounts and sessions (separate tables, separate cookie), its own routes,
its own build. A company user's session can never reach it, and a staff session grants nothing in the company app. v2 scope: staff
sign-in (staff accounts created by a CLI script, no self-registration), the waitlist (approve or decline a company, seeing only what
the owner entered at sign-up: company name, website, owner name and email), disable or re-enable a company, and publish packs. Staff do not browse company data; anything that needs it later is a separate decision.

**The brand per company.** The brand's source of truth is the company's `BrandProfile` and its uploads in storage. For rendering,
the app materialises the company's pack into a cache directory `state/brands/<companyId>/<hash>/` (the hash of the profile and
files, as the single-brand app does today) and passes that path to the engine per render, instead of the process-wide
`BRAND_DIR`. `brands/` packs remain demos and test fixtures; `BRAND_DIR` remains only for the CLI and tests.

**Keys and usage.** AI providers, search settings and Buffer accounts are per company, entered by an owner or admin. `AiCall` records
`companyId` with tokens and cost so plans can be built later. Budgets are per company.

**Storage.** One bucket; every key is prefixed with the company id (`<companyId>/vault/...`, `<companyId>/renders/...`), and only
files about to be posted are copied under the public prefix, as `<public prefix><companyId>/...` (the prefix a staff member sets in the staff panel, Storage).

**Fair rendering.** All companies share one render queue held to `RENDER_CONCURRENCY`; jobs are taken round-robin by company so one
company's large batch cannot hold everyone else's renders.

### Stage 2: the rules layer

**One rule shape** (`UsageRule`), stored on facts, pictures and templates:

- `when`: `always` | `window` (`from`, `until`) | `occasions` (a list of calendar entries or occasion kinds, such as "any holiday
  we mark"). Facts keep their existing `validFrom`/`validUntil`, which become the `window`.
- `maxUses`: null (unlimited) or a number.
- `minGapDays`: default 30 for facts and pictures, 0 for templates.
- `networks`: optional subset.

**Facts** (vault items of kind fact, figure, news, event, product note, story) add: `presentation` (free text for the AI, up to
500 characters), `preferredKinds` (post kinds), `mustInclude` (exact wording, checked word for word in the caption or image text the
builder decides, at least the caption), `mustAvoid` (words or phrases, checked case-insensitively), `priority` (`normal | high`).
Confirmation stays: unconfirmed facts never reach the AI.

**Pictures** add `placements`: any of `main` (the post's picture), `background` (behind text; may be dimmed or blurred), `element`
(a cutout or graphic placed in a design, such as the piggy bank). Defaults from the existing role: photo → main and background;
cutout and graphic → element. Optional `topics` (tags): the picture is used only in posts citing a fact with one of those tags.
Licence and consent rules are unchanged. The engine's composition elements declare which placement they draw (the picture slot is
`main`, a full-bleed or backdrop picture is `background`, an icon or cutout element is `element`), so the check is mechanical.

**Templates** (compositions) add: `when` (always, window or occasions, e.g. a holiday template), `maxPerBatch` (default none) and
`networks`. The post kinds a template fits are already its composition kind.

**Company calendar.** A `CalendarEntry` table per company: entries the company **marks**, either picked from `occasionsFor` for its
country (suggested, not on by default) or its own (launch, anniversary, campaign; one date, a range, or yearly). `findOccasions`
proposals can be added to it. Occasion rules point at calendar entries or at kinds.

**Enforcement.** One pure rule checker in `packages/ai` (`eligibility.ts`, dependency-free) answers: given a company's items, the
post's planned date, network and occasion, and the usage history, which facts, pictures and templates are eligible, and if not,
why. It is used three times, extending what the app already does for usable vault items:

1. **Offering**: the AI is shown only eligible items and templates for each planned date.
2. **Post check**: `postcheck` rejects a post that cites an ineligible fact, uses a picture in a placement it does not allow, uses an
   ineligible template, or misses `mustInclude` / contains `mustAvoid`, with the reason fed back to the model.
3. **Approval**: approval re-runs the check (dates may have moved) and refuses with the reason.

**Occasions on posts.** `Post` stores `calendarEntryId` (nullable), set by the AI when it plans an occasion post and by a person
in the editor. An occasion-only rule matches when the post names a matching entry (or an entry of a matching kind) and the post's
planned date is within the entry's **lead window**: from 7 days before its start (`leadDays`, per entry, default 7) to its end
(its date for a one-day entry). A yearly entry matches its date in the post's year. After the end, never.

**The unit is the post.** A post goes to several networks with a caption each. A network restriction refuses the post if it targets
a network the fact, picture or template does not allow (the person removes the network or changes the post; nothing is skipped
silently). A post counts as one use whatever its networks. `mustInclude` and `mustAvoid` are checked on every network's caption and
on the image text.

**Counting uses.** `maxUses` is a lifetime count. `minGapDays` is measured between **planned post dates**, in both directions: a
post is refused if another counted post using the same item is planned fewer than `minGapDays` before or after it. A use is counted from **approval**: a post that is approved, sent or in Buffer counts; a post removed or
un-approved before sending releases its use. Counts and last-use dates are derived from posts every time (as series numbers are),
never stored, so they cannot drift.

**No overrides.** No one can approve past a rule. To break one, an owner or admin edits the rule (audited) and the post is
checked again. Rules apply to vault items, including pictures picked by hand; a file uploaded straight to a post is not a vault
item and carries no usage rules (the existing rights checks still apply). The checker also runs **before every send** (draft or
live); a post that no longer passes (a rule edited, a window closed) is refused with the reason and must be changed and approved
again. Posts already in Buffer are not touched by a rule change. Defaults (the 30-day gap, placements from role) apply when an
item is created and can be changed on it.

### Stage 3: the startup experience and the template library

**Setup flow.** Sign up → create company → wait for approval → paste website: the AI suggests brand name, colours, voice (existing
`suggestBrandFromSite`) and drafts a template set from the site: the AI picks the shipped or pack look that fits the site best, then adapts it (palette roles
from the suggested colours, type choice from the font library, and one composition per post kind written by the AI designer starting
from that look's own compositions); every composition must pass every check or it keeps the look's original. Writing a whole look
from blank is out of scope for v2
→ the founder tweaks → connect AI key → connect Buffer and route networks → mark occasions → add a first few facts and pictures.

**Default navigation** for a company: Home (this week), Batches, Library (facts and pictures with their rules), Templates (the
active set and packs), Calendar, Settings (brand, channels, AI, team). Look, composition, art-layer and type-level editing stay
available under Templates, behind an "advanced" entry, for owners and admins.

**Packs.** Packs live in the database and storage, published by staff in the staff portal (not committed to the repository, so
rules 7 and 14 are untouched). The engine's shipped looks are seeded as the first Qerr pack at startup. A pack version is
immutable; its bundled files live in pack-owned storage (`packs/<packId>/<version>/...`), read-only and shared, never copied into a
company's vault. An imported copy is frozen at its version; a newer version is offered as an update the company may take, never
applied automatically. A pack is a versioned, portable file: one or more template sets, their template rules, and any bundled pictures and
fonts, each with a licence that allows reuse (OFL fonts; pictures drawn by code or licensed for redistribution, recorded like
`CREDITS.md`). A pack carries **no brand colours or logos**: compositions refer to palette roles and brand slots, so an imported pack
takes on the importing company's brand. Staff publish packs; companies browse and import them (a copy into their own template sets,
recording the pack and version it came from). Import validates every composition with the engine and refuses the pack if any fails.
The public contribution flow (anyone submits, staff review, then it is listed) is designed for, not built, in v2.

## Decided in conversation

- Waitlist: anyone signs up and creates a company; it is inactive until staff approve it. The staff portal is a separate app
  from the company app.
- No backwards compatibility: the platform is not live, so v2 starts clean.
- Evolve in place, staged (A). No Go. Whole project in TypeScript.
- Several companies per person, with a switcher.
- Bring-your-own AI keys now; hosted AI and plans later.
- Templates: AI drafts from the website, the company tweaks; Qerr publishes importable packs; public contributions later.
- The rules layer as described in Stage 2, including counting from approval and the 30-day default gap.

## Calls made by the designer (check these)

- Look/composition is the single template format; classic and own layouts are converted and removed.
- Materialised per-company pack directories instead of rewriting the engine to take brand data in memory.
- Roles: owner, admin, editor per company. Staff are separate accounts in a separate staff portal app on its own origin, created
  by a CLI script; staff see no company data in v2.
- Storage prefixed by company id; public prefix per company.
- Calendar occasions from the country list are suggested, not marked by default.
- Node 22.18 minimum everywhere.
- Occasion posts carry a calendar entry; occasion rules match in a 7-day lead window up to the entry's end.
- The rule unit is the post: a disallowed network refuses the post; one post is one use; wording checks run on every caption.
- `minGapDays` between planned dates in both directions; `maxUses` lifetime.
- No rule overrides; the checker runs at offering, post check, approval and before every send.
- Packs in the database and storage via the staff portal; shipped looks seeded as the first pack; imported copies frozen, updates offered.
- The AI adapts the best-fitting existing look from the website; it does not write a whole look from blank in v2.
- Round-robin render queue across companies.

## Left to the builder

- The exact TypeScript strictness order beyond the first modules, and tsconfig layout.
- Table and column naming, index choices, and whether `UsageRule` is columns or a validated JSON column.
- The sign-up email provider wiring (the app already sends mail for invites and resets).
- UI details of the simplified navigation and setup flow.
