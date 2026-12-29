# Qerr web app

The web app for a team that runs a brand's social media. A small team keeps a vault of confirmed facts and photos (Facts and Pictures in the app), imports or drafts a
month of posts, reviews and approves each one, renders its images with the design engine, and sends the approved posts
to Buffer as drafts, then live. It is a Hono server, Postgres through Prisma, pg-boss jobs and a React web app built into
`dist/web` and served by the same server. The engine (`packages/engine`, `@qerr/engine`) is its library: batch
validation, the duplicate guard and push loop, the Buffer client, the design renderer and storage. The server loads its
modules by subpath (`engineImport('batch')` is `@qerr/engine/batch`, see `src/server/engine/`) and the AI library through
`src/server/ai.ts`.

Each company's brand is set by its admin in Settings, Brand and look, and kept in the database: no file to edit. Until a
company saves one it draws, read-only, with the demo pack `brands/demo` (the fictional Acme Savings; `BRAND_DIR` does not change it; `brands/pennyhive`
is a second fictional test brand, a savings-club app, and `brands/northbeam` a third, a product studio for the studio look). The seed
command imports a pack's brand and `vault.json` into one named company. See "The brand" below.

The tests run against a fake Buffer and local or fake storage. In December 2026 the owner reported a production run with a
real bucket and real Buffer drafts that worked, and on 23 December 2026 that Qerr publishes live posts to SusuPaa's channels. What those runs confirmed, and what is still
unconfirmed, is in [docs/buffer-api-notes.md](../../docs/buffer-api-notes.md).

## Requirements

- Node 22.18 or newer (the machine used for development has Node 24).
- Postgres 16. The app and pg-boss share one database (pg-boss keeps its tables in the `pgboss` schema).
- Google Chrome or Chromium, for rendering post images. Set `CHROME_PATH` if neither is in the usual place. JPG conversion uses `sips`
  (macOS) or `ffmpeg`.
- The npm workspaces at the repository root: the server imports `@qerr/engine` and `@qerr/ai` from `packages/`, so install from the root.

## Install and local run

```bash
npm install   # from the repository root: installs every workspace
cd apps/web
createdb qerr                                   # or any empty Postgres database

export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/qerr
export APP_URL=http://localhost:3000
export BETTER_AUTH_SECRET=$(openssl rand -hex 24)
export APP_ENCRYPTION_KEY=$(openssl rand -base64 32)   # keep it: stored Buffer keys cannot be read without it
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"   # macOS

npm run build
npm run migrate
npm start                                              # or `npm run dev` (reload) with `npm run dev:web` for Vite
```

Start from an empty database. The server refuses to start on one built by the migrations of a version from before
companies: the baseline (`0001_baseline`) was rewritten in place, so `npm run migrate` applies nothing to such a database
and its recorded checksum no longer matches.

There is no `.env` loader: the variables must be in the process environment. Do not put real keys in a file in the
repository. The server listens on `PORT` (default 3000) and answers `GET /healthz` with 200 and `{"ok":true}` once the
database is reachable. Accounts belong to companies: a person is an owner, admin or editor of each company they are in, and works in one company at a time. People join by signing up (`/signup`: name and email), confirming their email by choosing a password from the link sent to them, signing in, and creating a company (`/companies/new`), which they own. A new company waits on the waitlist (`/waiting`) until Qerr staff approve it, unless the platform's `waitlist` setting is off; teammates join by invitation. Sign-up needs email (ZeptoMail or SMTP) to be set up.

**The first account on your machine.** With `NODE_ENV` unset (it defaults to `development`), `APP_URL` on `localhost` and no mail
set up, the app prints every email it would send (sign-up, invites, password resets) on its console, with the link, instead of
sending it (the dev outbox; never in production or on any other address). To see real emails instead, run a local mail catcher such as
Mailpit (`docker run -d -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit`) and start the app with
`SMTP_HOST=127.0.0.1 SMTP_PORT=1025 MAIL_FROM=noreply@example.com`; its inbox is at `http://localhost:8025`. Then:

1. Open `http://localhost:3000/signup`, enter a name and an email, and open the link from the console (or the catcher) to choose a
   password. Sign in and create a company (`/companies/new`).
2. The company waits for approval. Start the staff app (see "The staff app" in the [root README](../../README.md)), make a staff account with `create-staff`, sign in at
   `http://localhost:3001` and approve the company, or turn the platform's waitlist off on the same page before you create it.
3. Back in the company app, the company opens and the guided setup starts.

Then, as an admin, go through the guided setup. After the first sign-in an admin whose brand was never saved lands on it
(`/setup/<step>`); Home's setup steps open the matching step, and the rest of the app stays the place to change things later:

1. AI: the provider (the model and its prices follow the choice), a monthly budget and an optional search key. It comes
   first because the AI fills in the brand and drafts the templates; without it everything below is done by hand.
2. Your brand: the name and the website, with the tagline, the description and the voice offered from the website when the AI
   is set up (without it, "Read colours from your website" reads the site's colours with no AI); the time zone and the
   language come from the browser, and the country from the time zone (marked "From the time zone" until changed; it picks
   the holidays the occasions step suggests). Once the brand is saved the same step takes the logo (upload it, the small mark
   is cut from its left when it has one, or draw a simple pair from the name) and the colours by role, picked from the ones
   read from the logo and the website. A logo drawn from the name is read the same way, but it holds only the main and dark
   colours it was drawn with (and a white letter), so the step says so instead of offering them back.
3. Templates: with the AI, "Draft my templates" drafts a look of the company's own from the website (`POST /api/templates/draft`)
   and shows what the AI made per kind of post, why a kind kept the look's own design, and any design that did not pass its
   checks (which blocks using the look until it is fixed or switched off); a draft that kept nothing shows the AI's stop
   reasons. "Use it" publishes the look (its checks run again) and puts it in use; "Tweak" changes its colours, colour
   logic, typeface and which designs are on. Without the AI, or with "Pick another look", one of the shipped looks or a look
   from a listed pack (not the starter pack) is picked by hand. Either becomes the company's own (a shipped look is copied with
   `POST /api/settings/looks/duplicate`, a pack look imported) and is then offered like a drafted one: Tweak, then "Use it". Until the
   brand has a logo, the step says that the samples are drawn without one.
4. Channels: add a Buffer account and run Check on it, then choose the account and channel for each network.
5. Occasions: the holidays and dates of the brand's country for the year ahead are suggested, none added until chosen, and the
   brand's own dates can be added.
6. Facts and pictures: a first fact (confirmed by the person who writes it) and a first picture with its licence and who is
   in it (confirmed only when its rights are settled).
7. The first batch: draft it with AI, or start empty. The team is added from Home's steps.

Every step can also be done later in Settings (Brand and look, Channels, AI and search), Templates, the Calendar and the Library.

Storage is not set by an environment variable: a staff admin sets it once in the staff app's Storage page (the one
`platform_storage` row, its key id and secret encrypted with `APP_ENCRYPTION_KEY`). The server reads that row
(`src/server/storage/settings.ts`), builds the S3 or local driver from it and looks at the row again at most every five
seconds, so a staff save reaches it within a few seconds. With nothing saved, development and tests write the files under
`apps/web/.data/storage` (git-ignored, public prefix `public/`); in production every storage call is refused with 503 and
"Storage is not set up yet. A staff admin sets it in the staff panel, Storage." (an upload, a render or a send stops with
that message; nothing has reached Buffer). With local storage, private files are opened through signed, expiring app URLs;
the public prefix is served unsigned at `/_local-public/`, like a public bucket. Local storage is for development and tests
only: the staff panel refuses to save it in production.

The public prefix (default `public/`) holds only what is about to be sent, copied in the company's own folder
(`<public prefix><companyId>/<batch>/...`); Buffer is given URLs under the public base URL. Vault files, renders and brand
files stay private. The bucket is publicly readable, so private objects are protected only by an unguessable key:
`<companyId>/vault/<random>/<id>/<name>` and `<companyId>/renders/<random>/<batchId>/<postKey>/<sha>-<name>` (every key
starts with the company id; a read, signed link or delete of another company's key answers as not found, and the
local-storage route needs the session's active company), where `<random>` is 32 random bytes in base64url (43 characters)
drawn per object and stored in the database. The template library's files and previews sit under `packs/<packId>/<version>/` (shared by every
company, read only in this app, written only by the staff app), so the Storage page refuses a public prefix that starts
with `packs/` (and the database refuses such a row).

## The web app

The pages are in `web/src/pages`, the shared pieces in `web/src/components` and `web/src/shell` (see
`web/README-ui.md` for the kit and the conventions).

- **Calendar (`/calendar`).** Every member reads it; owners and admins change it. "Your occasions" lists the company's calendar entries
  (marked, own, found) by month for the next year, then, under "Not in the next year", every entry with no date in that year (a
  past one-off, one more than a year ahead), so each can still be changed or removed. "Suggested" lists the occasions of the brand's
  country, none marked until someone marks one. An occasion marked before the brand's country changed stays, for the old country,
  until it is removed; marking it again is refused (409) until then, and the page says to remove it first. Own occasions have a
  first and last day, days of notice and may repeat yearly; found ones need a kind and a source address. Removing an entry that a
  usage rule needs answers 409; the page shows the server's reason under "That could not be done" and offers a reload.
- **Template usage rules.** The design editor (`/templates/advanced/:slug/designs/:id`) ends with "When to use this template", the shared
  rule editor with "most in one batch". Owners and admins save it (`PATCH /api/settings/looks/:slug/compositions/:id/rule`, the whole
  rule; field problems come back as 400 `details`); editors see it as sentences. It saves apart from the design's draft and does not
  publish the design.
- **Navigation.** The sidebar holds five pages (`web/src/shell/nav.ts`, `MAIN`): Home, **Batches** (`/batches`), **Library** (`/library`),
  **Templates** (`/templates`) and Calendar (`/calendar`); Settings is the shell's own entry (the account menu). Home lists the week's
  planned posts first. Batches has two tabs, Batches and Publish (`/batches?tab=publish`, with `&network=` as the one-channel filter); Library has
  Pictures and Facts (`/library?tab=facts`; a fact's page stays `/vault/:id`, a picture's `/library/:id` and `/library/upload`). Templates
  has "In use" and "Library" tabs (**The Templates page** below) and, for owners and admins only, an **Advanced** link to the look editor at
  `/templates/advanced` (tabs Looks, Series `/templates/advanced/series`, Inspiration `/templates/advanced/inspiration`; the pages
  `/templates/advanced/add-design`, `/templates/advanced/:slug` and `/templates/advanced/:slug/designs/:id`), guarded for admins
  (`isAdvancedPath`). Settings groups: You (Preferences), Brand (Brand and look), Organisation (Company, Team, Channels, AI and search) and
  Records (Activity, for every role, at `/activity` and `/activity/:id`; Audit log, admins only). Old addresses redirect inside the app:
  `/create` to `/batches`, `/publish` to `/batches?tab=publish`, `/vault` to `/library?tab=facts`, `/settings/looks...` to
  `/templates/advanced...`, `/settings/references` to `/templates/advanced/inspiration`. Settings has a "Back to the app" link. Ctrl/Cmd+K opens a
  palette that searches pages, actions, batches, facts and pictures. The router is `createBrowserRouter` with one catch-all route.
- **Unsaved changes.** Editors use `useUnsavedGuard` and `confirmDiscard` from `web/src/hooks/use-unsaved-guard.tsx`: leaving
  or closing with edits that are not saved asks first; a save that succeeds does not.
- **The guided setup** (`web/src/pages/setup/`, routes `/setup/ai|brand|templates|channels|occasions|library|batch`; `/setup`
  opens the step to pick up at: the first one neither done nor put off, the brand first while it was never saved). One screen
  per step with a progress line, Back, and "Skip for later" on the AI, channels, occasions and library steps; "Finish later"
  leaves it. Each step saves through the routes the rest of the app uses (`/api/settings/ai/*`, `PUT /api/settings/brand`,
  the logo uploads, `POST /api/suggest/site-colours`, `POST /api/templates/draft`, `/api/settings/looks/*` (publish,
  `PUT .../active`, `PUT .../:slug/settings`, `PATCH .../compositions/:id`), `/api/packs`, `/api/buffer-accounts`,
  `/api/routing`, `/api/calendar/*`, `/api/vault/*`). `GET /api/setup` (admins) says where each step stands, read from what
  is saved: `ai` `{ done, missing: 'provider'|'budget'|null, providers }` (done with a provider ticked for drafting and a
  monthly budget), `brand` `{ done, logo }`, `templates` `{ done, activeRef, ownActive }` (done with a look of the company's
  own in use, or once the step was marked done; a stored `look` from the earlier setup reads as `templates`), `channels` `{ done, accounts, routes }`,
  `occasions` `{ done, entries }` (one calendar entry), `library` `{ done, facts, pictures }` (a confirmed fact and a
  picture with its file) and `batch` `{ done }`, plus `brandSaved` and `progress` (`done`, `skipped`, `left`, `finished`);
  `PUT /api/setup/progress` takes `{ step, state: 'done'|'skipped' }`, `{ left: true }` or `{ finished: true }`. An admin with
  no saved brand who has neither left nor finished the setup is sent to it from Home. The first save of the brand keeps none of
  the example brand's words (tagline, description, voice, spellings, currency). The brand step keeps its typing in
  the tab's sessionStorage across a reload, under keys that name the person and the company, so one company's typing never
  fills another company's form; the templates step keeps the running draft's id the same way. Its "Fill in from your
  website" button calls `POST /api/suggest/brand-from-site` (`{ website, name }` in, `{ descriptor?, tagline?, voice?,
  colours? }` out) only while the AI is ready, hides itself when the route answers 404, 405 or 501, fills only empty fields
  (or earlier suggestions) and marks what it filled; without the AI it offers "Read colours from your website" instead. The
  logo's main colours are read in the browser with a canvas (`lib/logo-colours.ts`, shared with Brand and look, Colours).
- **Home.** The setup checklist is one card. `GET /api/overview/home` returns each step as `{ key, title, detail, to, done }`
  and, on the AI step, `missing` (`'provider'`, `'budget'` or `null`); the merged "Connect your channels" step carries `missing` too (`'account'`, `'routes'` or `null`). The
  steps, in order, are `ai`, `brand`, `logo`, `templates` (to `/templates`), `channels`, `occasions` (to `/calendar`), `library`
  (to `/library`), `team` and `batch`: nine in all, read the same way as `GET /api/setup` (`services/setup-status.ts`).
- **A batch** is Writing, In review, Scheduled or Done. Its page is a four-step flow: Write, Review, Send drafts to Buffer,
  Go live. Steps 1 and 2 show the posts (`/batches/:id`); steps 3 and 4 show the plan, the sending and the Buffer status
  (`/batches/:id/schedule`, and `/batches/:id/schedule?step=live`). `?post=<id>` opens the batch at that post; the calendar
  uses it. The batch list's import tab is "Import a batch file", marked Advanced.
- **A post** is Writing, Approved, Draft in Buffer, Scheduled or Sent. Problems are flags on top of that, never a step of
  their own: Image could not be made, Has warnings, Needs a look, Failed to send, Deleted from Buffer, Removed.
- **The post page** replaces the old side sheet: a post is added at `/batches/:id/posts/new` and edited at
  `/batches/:id/posts/:postId`, a page with breadcrumbs, the form on the left and a live preview on the right. Network choices
  and captions are edited there and saved with the post: the networks are a row of icon chips (`web/src/components/network-toggles.tsx`,
  also used by New batch, Draft with AI and, as a one-channel filter, Publish), and the caption is tabs, "Same for all" plus one tab per
  network that is on, each with its character counter. Wording typed for a network that is then switched off is kept and saved with the
  post (never sent), and a note says so. The title follows the headline (else the first words of the caption) until someone types
  one, marked "From the headline"; a new post starts with its designed image on, marked "Auto", when the brand has a look. It has a picture picker and structured editors for figures, lists, carousel
  pages, tables and cards; a carousel's pages are listed one by one, each made with a built-in page layout, whose fields the page then
  shows (`web/src/pages/batches/design-model.ts`); the raw design JSON is under "Advanced". The post card on the batch page is one row: a thumbnail, the title (a link to the
  post page), date, the networks it goes to, two lines of the caption, one status chip (plus a problem chip, whose popover lists
  what is wrong), one action (Approve, or Fix when something stops approval) and a More menu (Edit, Take approval off, the image,
  upload, Remove). The preview calls `POST /api/posts/preview-design`
  (`src/server/routes/design-preview.ts`, every member: owners, admins and editors): the body is `{ design, size? }`, and the answer is
  `{ ok, image, images, size, warnings, notes }` (`ok: false` with an `error` when the design was fine but could not be
  drawn). A design that saving would refuse is a 422 `{ error, details }`, in the same words as saving; a brand without its
  logos is a 409. A design whose only problem is a vault photo that is no longer in Facts answers `ok: false` with that `error` (nothing is
  drawn; saving it is still refused). Nothing is stored. The drawing waits for its turn in the render queue (class `preview`): a newer
  preview of the same person replaces one still waiting (that one answers `{ ok: false, superseded: true }`), and a full queue is a 503.
- **Facts and Pictures.** A fact has its own page, `/vault/:id` (`/vault/new` adds one). A picture has `/library/:id`; uploading
  is the page `/library/upload` (`/library?upload=1` redirects there). List filters live in the URL.
  Pictures has a Photos / Cut-outs / Graphics switch (`?role=cutout|graphic`; counts from `GET /api/vault/counts`). A picture
  item's `role` is chosen when it is made and may be changed on the picture's page ("Use as"; `PATCH /api/vault/:id` with `role`,
  which checks the stored file and makes the item unconfirmed again; only a graphic may be marked recolourable, `tintable`). A
  cut-out or graphic must be a PNG or WebP with an alpha
  channel, at least 256 px on its longer side (`services/image-header.ts`, which reads only the file header). Any picture, whatever its
  role, is refused above 16384 px on a side or 100 megapixels (a small file claiming a huge canvas would make Chrome decode it). The upload page
  asks `POST /api/vault/file-check?role=` (multipart, nothing stored) before it makes an item, so a refused file leaves no empty
  item; `POST /api/vault/:id/file` checks again. `GET /api/vault/graphics` is the compact list of cut-outs and graphics the
  look editor offers; a cut-out or graphic a post or look still uses cannot be deleted (`services/graphics.ts`). The AI is
  offered photos only.
  Each upload card shows the title (from the file name, marked so until edited), the kind (guessed from the file name), the
  description (required for photos), the licence and who is in the picture; tags, licence notes and the source link are under
  More details. With two or more files, "For all pictures" sets the licence, the people and tags on every card; a card that
  chose its own keeps it (`pages/library/upload-rows.ts`). A new fact's "Recorded on" starts as today and its title follows
  the first words of the text until a title is typed, each marked as filled in (`pages/vault/fact-form.ts`); the three dates
  fold into one "Dates" line. Small choices and the list filters are segmented buttons or chips (`SegmentedField` in the kit),
  tags are chips everywhere (`TagInput`), and the batch page's Show menu gives a count beside each choice.
- **Usage rules in the pages.** `RuleEditor` (`web/src/pages/library/RuleEditor.tsx`, form model in `rule-form.ts`) is the shared
  "How it may be used" section: when (any time, between two days, only for an occasion from `GET /api/calendar` or a kind of
  occasion), most uses, days between uses, networks. Owners and admins edit it and save with the rule route; everyone else reads it
  as sentences. A server problem (400 `details`) shows next to its field. An edited rule has its own unsaved-changes guard (the
  page's guard sees only the page's form), and when the stored rule changes underneath an edited form the edits are kept and a
  notice ("This rule changed since you opened it") offers to reload it. The fact page (`/vault/:id`) adds "How to use it"
  (presentation, preferred post kinds, priority; "Must include" and "Must avoid" for owners and admins only); the picture page
  (`/library/:id`) adds "Where it may be used" (Main picture, Behind text, Placed in a design) and topics, owner or admin only. A
  picture tile shows small "once", "occasion only" and "background only" badges. The post page has an "Occasion" picker
  (`calendarEntryId` on `PATCH /api/posts/:id`); rule refusals reach it as approval blockers like any other.
- **Usage rules** (`src/server/services/rules.ts`; the contract is `packages/ai/src/rules.ts`). Every vault item and every own-look
  composition has one usage rule row (`usage_rules`): `when` (`always`, `window` with `windowFrom`/`windowUntil`, either open, or
  `occasions` with `calendarEntryIds` and/or `occasionKinds`), `maxUses`, `minGapDays`, `maxPerBatch` (compositions only) and
  `networks`. It is created with its target in the same write, by every path: `POST /api/vault` (and so every upload), research
  (`createVaultItemFromSystem`), the seed, and in `services/looks.ts` a look's copy, a blank look, a design copied or added in and
  "Add to my look". Defaults: a fact or picture `always` with a 30-day gap; a composition `always` with no gap. A copy of an own
  look copies its compositions' rules; a shipped look's start with the default. A soft-deleted item keeps its rule. A vault item
  reads with its `rule` (null when the row is missing, which every check refuses), and a look's compositions with theirs.
  `PATCH /api/vault/:id/rule` and `PATCH /api/settings/looks/:slug/compositions/:id/rule` change a rule: owner or admin (an editor
  gets 403), keys left out keep their stored value, the whole rule passes `validateUsageRule` (400 with `details: [{ path,
  message }]`), and every calendar entry it names must be the company's own, locked `FOR SHARE` while the rule is written (another
  company's or a missing one is 404, "not one of your calendar entries"). Each change is audited `rule.update` with `changed`,
  `before` and `after`. A rule change does not touch approved posts; the checks before every send refuse a post that no longer
  passes. A vault item's other rule fields are fields of `POST /api/vault` and `PATCH /api/vault/:id`: a fact's `presentation`
  (at most 500 characters), `preferredKinds` and `priority` (`normal` | `high`) follow the vault's edit roles; its `mustInclude` and
  `mustAvoid`, and a picture's `placements` (`main`, `background`, `element`; a photo starts `main, background`, a cut-out or graphic
  `element`, a screen `main`) and `topics`, are owner or admin only (403). A picture whose kind or role changes takes the new
  role's default placements; an editor may do that only while the placements are still the old role's default. Fact fields on a
  photo or screen, or picture fields on a fact, are a 422. These changes are audited `vault.update` with `changed`, `before` and
  `after`, and, like any edit of the item, take the approval off posts that cite it.
- **Where the rules refuse a post** (`src/server/services/post-rules.ts`, `usage-history.ts`). One function turns a stored post into the
  checker's input (`packages/ai/src/eligibility.ts`): the networks it really goes to (after skips), every one of its sources (a fact the AI found on the web is judged too: unconfirmed, it
  is refused for that as well; once confirmed, by its rule like any other; a photo or screen cited
  as a source is judged only where its design shows it), each vault picture its design shows in each placement the engine names, the
  brand graphics the drawing design places (checked; counted only when the post's own design places one), the active own look's design that draws each page (for a post's
  own design, the look's design it falls back to), every caption and every text of the image (as the page shows it, its inline
  marks taken out), and its occasion (`calendarEntryId`).
  Uses are counted from the posts every time, never stored: a post approved, or with a delivery in Buffer or whose answer was unknown
  (even once removed), counts once as a use of each of its facts, chosen pictures and designs; another company's posts never count.
  A past post's designs are worked out with today's look, like everything derived: a design it was drawn with that the look no longer
  has does not count. A brand graphic a look's own design places is part of that template: it is checked (where it is drawn, its
  days and networks) but never counted. One a post's own design (`design.composition`) places is counted like a picture the post
  chose, so its count and gap hold. The count reads only the posts that count and can use what is asked (those
  citing the facts, and those with a design when pictures or designs are asked), their ids, dates, sources and designs only, and reads
  the brand's look once per count.
  - **Approval** (`POST /api/posts/:id/approve`, `POST /api/posts/batches/:batchId/approve-all`, every role): each broken rule is a
    blocker, `Usage rule: <reason>`, shown on the post page with the others. Both routes approve through one function that works out
    the post's rule check once, shows it in the report, then takes the company's advisory lock
    (`pg_advisory_xact_lock(<class>, hashtext(companyId))`) in a transaction and checks again with the rules, calendar entries and
    uses as they are then, all read through that transaction, before it writes the approval; so two approvals cannot both take a
    rule's last use or land inside one gap. Approve all goes one post at a time. The approval is written only if the post is still
    the one the report and the final check read (same status and `updatedAt`); a post edited while it was being approved is
    refused ("This post changed while it was being approved"). An edit, an upload and a file removal (`PATCH /api/posts/:id`,
    `POST /api/posts/:id/media`, `DELETE /api/posts/:id/media/:rel`) are likewise written only over the post they read, and answer
    409 ("This post changed while you were changing it") when an approval or another change landed in between. No role or setting approves past a rule. A fact the rules refuse for
    its window is not also listed as "only valid until". What cannot be checked is refused: an item or design with no rule row
    ("This is a fault in the app: tell an admin", logged as `rules.missing`), a page no design of the look can draw, a picture the
    design draws nowhere, and a page drawn by a design the active own look's rules do not have (logged as `rules.template_missing`).
    A picture drawn in two places (a post's own design and the design it falls back to) needs both allowed.
  - **Before every send** (the send plan, draft and live): a rule broken now (a rule tightened, a gap filled by another post) is one
    more `Approval no longer holds: Usage rule: …` problem on each of the post's rows, and nothing is sent for it. Nothing already
    in Buffer is changed, deleted or sent again because a rule changed.
  - **Render** (the `render-post` job): only the rules the design decides: where each picture is drawn, a picture's topics, and the
    drawing design's `when` and `networks`. It runs after the pictures are found and copied to the run's scratch folder (a missing
    or deleted one keeps its own error) and before anything is drawn. The post fails with `renderError` "The design breaks a usage
    rule: …". Counts and gaps wait for approval, so a draft can be seen while its date is fixed.
  - **A post's occasion**: `PATCH /api/posts/:id`, `POST /api/batches/:id/posts` and the posts of `POST /api/batches` take
    `calendarEntryId` (one of the company's calendar entries, or null; another company's or a missing one answers 404). Changing it,
    like the date, takes an approval back.
- **Dialogs.** New batch and Draft with AI open as centred dialogs (`/batches/new`, `/batches/ai-draft` still open them). Both
  take the period as one tap (Next week, next month, the month after, or Custom with two dates; next month first). New batch
  names the batch from the dates ("December 2026", "Week of 30 November") until someone types a title, and keeps the time zone,
  the brand's, under "More". Draft with AI takes the number of posts as one tap too (5, 10, 15, 20, 30, or Custom).
  Draft with AI first asks `GET /api/batches/ai-draft` (`{ ready, missing: 'provider' | 'budget' | null, search }`) and, when drafting
  cannot run, says what is missing and where to add it instead of queuing a job that would fail; `POST /api/batches/ai-draft`
  refuses with a 409 in the same two cases. Under the dates, "This period" shows the occasions of those dates as chips, all from the
  company's calendar (`GET /api/batches/ai-draft/occasions?from=&to=`, no AI runs: `{ country, covered, occasions }`, first the company's
  marked entries that fall in the period or lead into it, `{ marked: true, entryId, origin, name, kind, note, date, end? }`, then the
  calendar's other occasions for the brand's country, `{ marked: false, entryId: null, catalogueId, name, kind, note, date, end?, observed? }`;
  both from `services/calendar.ts`). The marked entries come ticked and go into the brief as `calendarEntryIds` (the ones kept ticked; left
  out, every marked entry of the period; an id that is not one of the company's entries answers 404). A suggestion is not sent: an owner or
  admin adds it to the calendar from its chip (`POST /api/calendar/mark`), and it becomes a ticked entry. With a search key, "Look for events
  this month" calls `POST /api/batches/ai-draft/occasions/web` (`{ periodStart, periodEnd, known }`): one web search and one AI call through
  the drafting provider, with the budget, the call log and the cost, answering up to six more, each with its source, added unticked and
  marked "from the web" (409 without a search provider or a brand country; nothing is saved). An owner or admin adds one to the calendar from
  its chip (`POST /api/calendar` with `origin: 'found'` and its `sourceUrl`); one left off the calendar and ticked goes into the brief as
  `occasions: [{ name, date, end?, kind, note?, source }]`, context only (a post cannot name it). The draft job sends the AI library the
  company's usage rules with the calendar (`services/ai-rules.ts`: see docs/ai.md, "Usage rules"), and a drafted post keeps the calendar
  entry it names (`calendarEntryId`) when it is one of the company's; another company's id, or a missing one, is saved as null with a
  warning on the post. The Team
  and AI provider forms are dialogs too. The AI provider dialog fills what follows from the kind (`lib/ai-presets.ts`): Anthropic
  gets its address and a choice of model (Recommended `claude-sonnet-5-5`, Best quality `claude-opus-5-5`, Faster, cheaper
  `claude-haiku-5-5`) whose prices per million tokens come with it; OpenAI-compatible gets OpenAI's address and a model to type. The
  exact model id, the address and the prices are under Fine-tune, marked "Auto" or "From the model" while they are the filled ones, and
  a value a person typed is never replaced. The server checks them as before. Settings, Channels is one page with two sections: the Buffer accounts (compact rows, their forms are dialogs; `/settings/accounts`, `/admin/accounts` and `/admin/routing` redirect there, `#accounts` scrolls to the accounts) and a table with a row per network (where it posts). On load it asks the server for each account's channels, and that calls Buffer: local screenshot servers: add no Buffer accounts (the tests fake every outbound call and refuse any they did not expect, so they never reach Buffer). In the account dialog the
  Buffer organisation is a choice of the organisations the key check listed (from the row's Check key, or the dialog's own Check key
  button, which calls the same `POST /api/buffer-accounts/:id/check`); before a check it shows what is set, and the typed id is a
  fallback under Fine-tune. The caption limits are under Fine-tune too, each box showing the network's own limit.
- **Conventions.** Field help is behind an info icon (kit `Hint`, `hintMode`); pages use `PageHeader` with `crumbs`; small forms
  use `FormPanel variant="dialog"`; secondary and destructive actions sit in `MoreMenu`; on a desktop only the content area and the
  sidebar scroll. See `web/README-ui.md`.

## The brand

An admin sets the brand in **Settings, Brand and look** (`/api/settings/brand`, `src/server/routes/brand.ts`):

- **Identity:** name, website, tagline, what the brand does, time zone, country (brand.json `country`, ISO 3166-1 alpha-2, checked by the engine; a brand that names none gets the country its time zone means, `lib/countries.ts`, marked "From the time zone" until saved or changed, and the AI drafts are offered its holidays and observances), language, an optional single currency, and how the numbers of a chart are written (Numbers in charts: the decimal mark, the thousands separator, the currency sign before or after, a space before it or before %; brand.json `numbers`). The time zone
  is the shared picker (`components/kit/time-zone-picker.tsx`, over the one list of zones in `lib/time-zones.ts`): the zone with its
  offset and time now, a short list of likely zones (the one chosen, this browser's, places on the same clock, UTC) and a search over
  every zone by city or offset; "From this browser" marks the zone the browser is in.
- **Design direction:** the old "Design direction" tab is gone: choosing how kinds of post are drawn is **Templates, Advanced** (below). The
  brand settings hold no direction: the pack's `style.direction` is written by the app only to name the active look, and a stored or
  imported `direction` or `series` is dropped. `GET /api/posts/post-kinds` (every member) tells the post editor the brand's look,
  each kind's fields and required fields, the names of the look's designs of each kind, and the field limits, all read from the engine's
  looks; the editor also reads `GET /api/looks/brief` (see Templates, Advanced). The limits also give the counted lists (`items`, `info`,
  `gallery`: `{ min, max, chars }`), the fixed `infoKeys`, the `icons` a headline may name and the `chart` limits (`{ min, max, chars, kinds,
  units }`). The post editor then shows only what the look's designs draw: Pill and Icon on the headline (stored as `[[words]]` and
  `{{name}}`), the Button words (`cta`), Info rows (a fixed label, added by tapping it, and a short line each), Round pictures (2 to 5 from the Pictures page, each
  with an optional name), a Portrait picture (`avatar`: one picture of the person a quote is by, from the same picker, with its position) and a Chart: what it is drawn as (the kinds the chosen design draws, or the design's choice), whether its numbers
  are a number, money or a percentage, which point stands out, a small table of points (a label and a number each; add, move, remove) and,
  for a donut or progress bar, what the one value is out of (`editor/ChartEditor.tsx`, `editor/chart-model.ts`). A gallery picture and the portrait are
  design nodes like the post's own picture: the same path rule, vault copy and rights checks, a face blocking approval until its consent
  is recorded (`services/design-images.ts`). A screen in Pictures is a framed phone capture, a bare phone screenshot (`phone-bare`: a plain
  one 1.6 to 2.4 times as tall as it is wide, read from its size at upload; the item page says so) or a desktop screenshot; a look's design
  that draws a phone round its picture (`device`) takes the first two and refuses a desktop screenshot or a photo before any render
  (`designScreenNeeds`). The
  `POST /api/settings/brand/direction-samples` route and its service were removed with the tab.
  The post editor's Design offers **Single image** or **Carousel**: a carousel is a cover, body pages and a closing page, each a
  post page of its own kind (moved, added before the closing page, removed; 2 to 10), drawn as one image per page and sent in that order. It
  warns when a network the post goes to takes fewer images (Instagram 10, X 4), and approval is blocked until pages are removed or that network
  is left out. The post editor speaks of two things only: the **Kind of post** (statement, figure, list and so on; each of the brand's named
  series is one too, such as "Tip of the week", which sets the kind, its design in turn by number and the mark in its label or tag, with its
  number beside it) and the **Design** (which of the look's designs draws it: cards with a picture of each design from
  `GET /api/looks/designs/:kind` when the server can draw one, else named cards, and Automatic). The stored fields are unchanged (`kind`,
  `variant`, `post.series`). A new designed image starts as a statement post. A design the look does not draw (any template but `post`
  or a carousel of post pages) is named as such, with **Convert** when it can be converted, and stays editable under Advanced.
- **Logos:** the full logo and the mark, as PNGs. The page measures where the wordmark starts. "Draw a simple logo from the
  name" makes a plain pair in the browser.
- **Colours:** four colours (primary, accent, dark, light), the headline weight and **contrast for large headlines**
  (`contrastDisplay`: null = the engine's standard 4.5; 3 to 7, anything else is refused with a 400; written to the pack as
  `contrast.display` only when set, and only when the engine's `validateBrand` knows the key (`withoutUnreadContrast` drops it, and logs
  `brand.contrast_display_unsupported` once, for an engine that does not); read back from a pack's `contrast.display`). While people pick
  colours, the page asks `POST /api/settings/brand/preview` (nothing is saved). The answer gives the colours posts will
  use, which colours were adjusted, and 24 contrast checks: headlines, sub lines, labels and accent words on every page
  colour, against the brand's contrast limits.
- **Type:** each role's font (headlines, body, labels): built in (Inter for
  the body; headlines in the body or label font; labels in IBM Plex Mono or the body font), a family from the curated
  Google Fonts list (in every weight the role is drawn at), or a woff2 file of your own. See "Google Fonts" below.
- **Logo placement and photo look** (Surfaces and photos): the corner the logo goes to in a look that places it in the brand's corner,
  and the photo treatment, whose colour is judged on the photo as treated. See "The brand file" in [docs/design.md](../../docs/design.md).
- Choices on this page are drawn as pictures (photo treatments, the logo's place), and the photo strength is a preset with
  "Custom…" for the exact value. The look sets case, letter spacing, headline size, cards and panels, decoration and what goes
  beside the logo, so the brand stores none of them: a brand saved before, or a pack imported, that carries them is read without
  them, and the brand file the app writes never holds them (the uploaded decoration artwork went with them). With a logo uploaded, Colours offers the logo's own colours (read in the
  browser; nothing is sent anywhere), and Fine-tune shows the 18 colour roles as swatches, each Automatic or Set by you, with its hex code
  one click away. The logo's offsets can be measured from the uploaded logo.
- **Voice and visual direction:** in the team's own words, with names to spell exactly, and the switch for emoji in post images
  (off by default; on, each text on an image may carry up to three standard emoji, never the brand name).

The page has seven sections, each with its own address: `/settings/brand/<identity|logos|colours|type|surfaces|voice|advanced>` (`/settings/brand#logos`, used by the setup checklist, still opens Logos; `#series` and `#post-types`, the removed post types section's old addresses, open Colours: the brand file has no `series` any more (the engine's brand check refuses one, and so do the brand settings: a request that sends one is refused, and a stored brand that still carries one is not read); `/settings/brand/direction` and `#direction` go to Templates, Advanced). Uploads (logos, fonts) and Advanced save the moment they are done; everything else is one form that waits for Save, and asks before it is left with changes. "Other currencies to flag" is a list of words; a stored pattern that the list cannot show is edited under Advanced. Type and Surfaces and photos open on one line, "Your look lays out the posts", pointing to Templates, Advanced, and show what a look reads: each role's font and font file (a look such as Clean takes its fonts from the brand), the photo treatment and the logo's place.
- **Advanced:** a `brand.json` fragment merged over the rest, and "Import a brand pack", which moves a pack's
  `brand.json` and logos in at once and keeps its exact colours and rules.

**Templates, Advanced, Inspiration** (the design references; `/templates/advanced/inspiration`, and `/settings/references` redirects there) takes pictures the team likes. A background job (`analyse-reference`) sends each one to
the drafting provider's model with the versioned `reference` prompt. The model writes a style brief (summary, palette,
type, layout, imagery, mood, what to avoid) that people can edit or switch off. The briefs that are switched on reach
every draft and rewrite as `brand.references`, next to `brand.voice` and `brand.visualDirection`. The drafting model must
be able to read images. On each described picture "Apply this look" proposes brand settings, and "Find the closest look" suggests a shipped look from the stored analysis alone (no AI call; "We can't tell from this picture yet" when the text settles fewer than two traits or no look is clearly closer).

How it reaches the engine (`src/server/services/brand-settings.ts`):

- **Expanding the settings.** The four colours are spread over the engine's grounds, text, accents and
  surfaces. Each text colour is then fitted to the page colours it is set on (`fitContrast`). A colour that already
  reads is kept exactly; one that does not is moved towards black on light pages, or towards white on dark ones, only as
  far as the contrast limits need. The page says which colours moved. The other values (shadows, fonts, lint and contrast limits, photo rules) come from the
  demo pack. Then the Advanced fragment is merged. Everything is checked by the engine's own `validateBrand` before it is
  saved.
- **Writing the pack folder.** `brandDirFor(deps, scope)` (`services/brand-settings.ts`) writes the result, the uploaded
  logos and font as a pack folder of that company, `state/brands/<companyId>/<hash>/`, when the profile, its files or the
  reference briefs changed, and returns it. Every render, check, preview and AI call of the company asks it first and passes
  the folder to the engine and the AI library (`brandDir`); the engine wrappers in `engine/pipeline.ts` refuse a call without
  one. One write runs at a time per company, never across companies. The app never reads or writes `BRAND_DIR`. A folder with the
  same hash is reused (a save that changes nothing writes nothing); a company's older folders are removed an hour after a
  newer one is written, so a render that started on one never loses it. `brandInfoFor(state)` (`brand.ts`) reads the name,
  website, time zone, country, money and logo mark of a company's folder. When the active look came from a template pack and
  draws its files (`pack:<sha256>`), they are read from storage (`packStorage`, sha-checked), written into the folder's
  `pack-files/<sha>.<ext>` and listed in its `brand.json` `packFiles` (`services/pack-files.ts`); a look preview, a pack try or a gate
  copies the drawn look's files into its own run instead. A stored file that no longer matches its sha refuses the folder, naming the pack.
- **Before the logos exist.** Post images (renders, the post preview, a post's own design and Redesign with AI) are refused until the
  logos are uploaded. The folder still lists the demo pack's logo files, only so that `brand.json` stays valid; the look samples (previews,
  the setup and Templates strips, the post editor's design pictures, a drafted set's and a pack's tries) load the brand `withoutLogo` and
  are drawn with no logo at all, saying so. No page ever shows the demo logo for a company that saved its own brand.
- **Without a saved brand.** With no saved brand and no reference briefs, the company draws with the demo pack
  (`brands/demo`, whatever `BRAND_DIR` says) as it is, read-only; Settings, Brand says so (`drawnWith` in `GET /api/settings/brand`).
- **A saved brand that cannot be written out.** When a company's saved brand cannot be written (storage or the database
  fails, or it no longer passes `validateBrand`), the company keeps its own last good folder; without one, `brandDirFor`
  refuses (`BrandUnavailable`, 409, naming the company's own brand as the problem). Renders fail with that reason, AI jobs
  and approval stop, `GET /api/brand` answers 409 and the logo 404; Settings, Brand still opens and shows why
  (`drawnWith.source: 'unavailable'`). It is never drawn with the demo pack or another company's brand.

### Google Fonts

An admin can give each type role (body, headlines, labels) a family from a curated list of about fifty Google Fonts
(`src/server/services/google-fonts.ts`: sans, serif, display, condensed, mono and handwriting families, each with the
weights it really has, its licence, SIL OFL 1.1 or Apache 2.0, and a one-line note). No API key is involved.

The server downloads the font once, when the admin picks it, and stores it like an uploaded font. The browser never talks
to Google: the render page blocks every request and embeds the stored files as `data:` URIs, and the app's own CSP allows
fonts from the app only. The picker lists the names in the app's font; the font in force for each role is shown in its
own face from the server's copy.

| Route (owners and admins) | Does |
|---|---|
| `GET /api/settings/brand/google-fonts` | the curated list: `{ categories, fonts: [{ family, category, weights, licence, note }] }` |
| `POST /api/settings/brand/google-font` | `{ role, family }` (and an optional `weight`, which older pages send: it must be one the family offers and is brought as well): the family must be on the list (no address is made from free text). The server works out the weights the brand draws that role's family at with the saved settings (the engine's `familyWeights`, see [docs/design.md](../../docs/design.md), "Weights by role") and, for each, the weight the family has or the nearest it has; asks `https://fonts.googleapis.com/css2?family=<Family>:wght@<w1>;<w2>;...&display=swap` once with a browser User-Agent; keeps each weight's `latin` and `latin-ext` faces; downloads each distinct woff2 file once from `https://fonts.gstatic.com/` only (no redirects, 2 MB per file and 8 MB for all files of a pick, at most nine weights, the `wOF2` signature checked) and stores them with their unicode ranges and weights. A headline or label font is switched on for its role. Audited as `brand.font.google` (family, weights, licence, files, subsets, bytes). Google refusing the family or a weight, failing, or being unreachable gives a 502 with a plain message and nothing is stored; an oversize file or pick gives 413. |
| `GET /api/settings/brand/font/:role` | the stored font of a role (the latin file of its regular weight, or the nearest), for the page's preview |

Each stored weight is its own `@font-face` rule, declared for the weights it is the nearest to, so bold text in that role
is drawn with the family's true bold (or the nearest weight it has) and the browser never draws a synthetic bold. The
brand view's `fontSources.<role>.google` says `{ family, weights, missing }`: the weights brought, and the weights the brand
now draws the role at that the font was stored without (after the headline weight changed, or for a Google font saved
with one weight before fonts came in several). The form lists both; picking the font again adds the missing ones, and until
then the nearest stored weight stands in. Change the weights and save before picking a font. An uploaded font stays one
file, declared for every weight.

**Outbound hosts.** Only when an admin picks a Google font does the server connect to `fonts.googleapis.com` and
`fonts.gstatic.com` (HTTPS). A deployment with an egress allowlist must allow both for the feature; nothing else needs them,
and rendering never does. Uploading a woff2 file needs no outbound access.

**Templates, Advanced** (`/api/settings/looks`, `src/server/routes/looks.ts`, `src/server/services/looks.ts`, owners and admins) holds the
brand's looks: whole ways of composing a post, as data the engine's look module checks (`packages/engine/lib/design/look.ts`;
`validateLook`, `lookBrief`, `lookHash`). Every post is drawn by the active look; a brand has no layouts of its own.
A look is named by a reference everywhere: `shipped:<id>` (the engine's own looks: global, read only, never rows; loaded by one
adapter, `shippedLooks()` over the engine's `shippedLooks()`) or `own:<slug>` (a slug is lowercase letters, digits and `-`, never contains `:`, and
never equals a shipped id). Tables `brand_looks` (the look without compositions, `origin`, `engineSchema`, `status` draft or ready,
`gate`) and `brand_look_compositions` (`definition` is what is drawn, `draft` holds unpublished edits and never affects drawing,
`enabled`, `gate`); the active look is a pointer, `brand_profiles.activeLookRef` (`shipped:<id>` or `own:<slug>`, never empty: the column is
`NOT NULL` with the default `shipped:clean`), so it can only be changed once the brand is saved in Settings, Brand. A newly saved
brand starts on the shipped Clean look, and a brand not saved yet reads as `shipped:clean` too. A brand's own look starts from `POST /duplicate` (a deep copy of a
shipped look or one of its own, a draft) or blank, from `POST /blank` (the engine's starter, `packages/engine/lib/design/look-starter.ts`:
neutral settings in the brand's own fonts and colours and one plain design of every kind; its origin is `starter` and it is never a shipped
look). **A new design is checked before it is drawn:** a design added to a look (from another look, a blank one, or "Add to my look") is
stored with its gate record (validation, then with a renderer sample, stress and minimal copy) and switched on only when that passed; on a
look's page one that did not pass is kept switched off with the reason, and "Add to my look" refuses it and stores nothing. **Add to my
look** puts a design of any look into the look IN USE (`POST /add-design`): it is drawn in that look's fonts, colours and type (a design names
the look's font and colour roles, never a family or a colour, so its typefaces do not travel with it); when the kind already has three, the
person picks one to replace (it keeps its place, so posts that name its number get the new design); a shipped look in use is read only, so
with the person's agreement (`copy`) the brand's own copy, "<name> (yours)", is made first, and only when the person also says so (`use`) is
the copy published (its checks run) and made the look in use; an own look that was ready is published again so it stays ready. Posts already
drawn keep their images. The audit log has each step (`look.duplicate`, `look.composition.add` or `look.composition.replace` with `toActive`,
`look.publish`, `look.activate`; `look.create_blank`, `look.composition.add_blank`). **The scope rule:** looks belong to a company like every
other row (see "Companies and roles"): a look is found by (companyId, slug) or by uuid within the company, a composition carries its
look's companyId (a composite foreign key), and no route reads a company id from a request. Limits per company: 20 looks,
21 compositions per look (3 per kind), a look up to 256 KB. A look the installed engine refuses is left out of drawing and logged
once (`look.skipped`) and the list marks it `needsAttention`. The active look can be edited like any other (every change is
validated whole first; a design's edits still go through its draft, and publishing it runs the gate); only deleting it is refused
(409), so the brand is never left drawing nothing. An edit to the active look marks it Draft until it is published again, and it stays
in use meanwhile. What an edit changes: every post drawn from then on uses the look as it is. Images already made are stored files and
do not change; a post is drawn again only when its design changes or someone asks for it (nothing re-renders by itself). A post that
names a design by number (`variant`) keeps the number, so moving, switching off or removing a design of that kind can change which
design the number names, or put it out of range (that post's next render then says so). Copying a look (Duplicate) stays the way to
try changes without touching posts.

| Route | Does |
|---|---|
| `GET /api/settings/looks` | `{ activeRef, shipped, own, catalogue, limits, fonts }` (`activeRef`: the company's look in use; before its brand is saved, the look the configured pack draws with: `shipped:<id>` when the pack holds that shipped look unchanged, `null` when the pack's look is its own; another company's looks are never listed or reachable, 404; `fonts`: the font library's families with their lowest and highest weight and whether they have an italic and a width axis, for the typeface pickers) |
| `GET /api/settings/looks/:ref` | one look in full; an own look with its drafts and gate records |
| `POST /api/settings/looks/duplicate` | `{ source, name?, slug? }` |
| `POST /api/settings/looks/blank` | `{ name, slug? }`: a look started blank from the engine's starter, a draft of the brand's own; the slug is derived from the name when not given (`-2`, `-3`... when taken; the panel's page addresses `new`, `add-design`, `inspiration` and `series` are never one) |
| `POST /api/settings/looks/add-design/plan` | `{ source, kind, index, replace? }`, nothing stored: `{ source, target, designs, full, perKind, candidate, candidateIndex, replace, typefaces }`: the design (`index` among all of the source look's designs of the kind), the look in use (`null` with none; `shipped` and `copyName` when a copy is needed), its designs of the kind, whether the kind is full, and `candidate`, the look in use with the design in it (after the last of its kind, or in place of the `replace`th), to send whole to `/preview-design` with `index: candidateIndex` (null while the kind is full and nothing is chosen to replace); `typefaces.travel` is false |
| `POST /api/settings/looks/add-design` | `{ source, kind, index, replace?, copy?, use? }`: adds the design to the look in use as planned above. 409 with no look in use, a design of the look itself, a full kind without `replace`, or a shipped look in use without `copy`; 400 with the reasons when the design does not fit the look or its checks fail (nothing stored, no copy). Answers `{ look, activeRef, copied, used, published, publishProblems? }` and writes the brand pack |
| `POST /api/settings/looks/validate` | `{ problems }` for a whole look, nothing stored (the Settings tab's Fine-tune asks it before writing a grouped value) |
| `POST /api/settings/looks/preview` | `{ ref }` or `{ look }` (a whole look as the panel holds it, validated first) and optionally `kinds`: `{ hash, samples: [{ kind, ok, image, error, warnings }] }`, one picture per kind (the first design of the kind, sample copy), drawn by `lookRenderer()` (`services/look-render.ts`, connected at start with `setLookRenderer`; 501 when none is connected, as in tests that do not connect one); `superseded: true` with no samples when a newer request from the same person for the same look replaced this one while it waited |
| `POST /api/settings/looks/preview-design` | one design on its own, for the design editor: `{ ref }` or `{ look }`, `kind`, `index` (among all the look's compositions of the kind, enabled or not), optionally `draft` (an own look's unsaved composition swapped in), `scenario` (`sample`, `stress` = the longest copy it accepts, `minimal` = only what it needs) and `withRects`: `{ hash, image, rects: [{ el, x, y, w, h, rot }], warnings, problems }`. `el` is the element's address in the composition (digits and dots: `2`, `2.0`; a seam's sticker is the child after its children). An unfinished draft is not drawn: `problems` come back with status 200 so the editor keeps its sketch. Drawn by `lookRenderer().previewComposition` (optional on the renderer, so a renderer that only draws samples answers 501 here too); `rects` come from the page's own `postMetrics().els`; a refusal of the engine's page checks comes back as `problems` with status 200, never a 500 |
| `POST /api/settings/looks/:slug/gate` | the render checks: every enabled design is drawn with sample, stress (the longest copy that holds, down to half of the limit its brief states) and minimal copy under the engine's own page checks (class `gate` of the render queue, one Chrome run, at most 150 s once running; a design not reached fails with "ran out of time"), and a record `{ passed, checks: [validate, render:sample, render:stress, render:minimal] }` is stored on each design; answers `{ look }`. Without a renderer it validates only |
| `GET /api/settings/looks/fonts/:family/:file` | a shipped font file (woff2) for the typeface cards: only a `family` and `file` the engine's `design/fonts/library.json` lists are served (a lookup in a map built from it; nothing from the request reaches the file system), `cache-control: private, max-age=31536000, immutable`; owners and admins; the page's CSP already has `font-src 'self'`. `GET /api/settings/looks` lists each family's `files` (`file`, `style`, `weight`, `range`) |
| `PUT /api/settings/looks/active` | `{ ref }`: a shipped look or an own look that is ready (anything else, `null` included, is refused); writes the brand pack |
| `PUT /api/settings/looks/:slug/settings` | `{ definition }`: the look without compositions, checked with the compositions it has; resets the gate |
| `POST /api/settings/looks/:slug/compositions` | `{ source, kind, index }`: copy one composition from a shipped or an own look; `{ look, added: { id, enabled, passed, message? } }` (switched off when its checks did not pass) |
| `POST /api/settings/looks/:slug/compositions/blank` | `{ kind }`: add the starter's plain design of the kind ("Add a blank design"), checked like any new design; the same answer |
| `POST /api/settings/looks/:slug/compositions/:id/validate` | `{ definition }`: `{ problems: [{ path, message }] }` for a draft swapped into its look, nothing stored (the design editor's check as it is edited; paths read `compositions[n].elements[i].children[j].size`) |
| `PUT` / `DELETE /api/settings/looks/:slug/compositions/:id/draft` | save (the whole look must validate with it) or discard a draft |
| `POST /api/settings/looks/:slug/compositions/:id/publish` | the draft becomes the composition, once the gate passes (validation and the render checks above; `runGate` replaces them in tests) |
| `PATCH` / `DELETE /api/settings/looks/:slug/compositions/:id` | `{ enabled?, position? }` (position among its kind); remove (never the last of its kind) |
| `PATCH /api/settings/looks/:slug/compositions/:id/rule` | the composition's usage rule (see Usage rules above); answers `{ look }` |
| `POST /api/settings/looks/:slug/publish` | the look is `ready`: it validates and every enabled composition has a passing gate record for its current definition (the checks are run now for any that has none, in one Chrome run; a failure names the design and the reason) |
| `DELETE /api/settings/looks/:slug` | refused while active (the only change that is) |
| `GET /api/looks/brief` | any signed-in person: `{ look }`, the active look's kinds, variants, fields and budgets (`lookBrief`), or `{ look: null }` |
| `GET /api/looks/in-use` | any member: `{ look }`, the look in use for the Templates page, or `{ look: null }` (no reference names a look): `{ ref, source, slug, name, origin, status, needsAttention, pack: { slug, name, version } \| null, basedOn: { ref, name } \| null, compositions: [{ id, kind, position, name, enabled, hasDraft, rule }] }` in drawing order (`rule` as `publicRule` gives it; a shipped look's designs have `id: null` and no rule; `origin` is the row's display origin, `shipped` for a shipped look; `basedOn` names the look a copy or a website draft started from, its origin `<ref>`, `copy:<ref>` or `ai-draft:<ref>`). Never a definition or a draft; only the caller's company |
| `GET /api/looks/designs/:kind` | any member: a picture of each switched-on design of one kind of the look in use (sample copy), `{ ref, designs: [{ index, ok, image?, error? }], notice? }` (`index` among the kind's switched-on designs; `notice` for a brand with no logo yet, shown under the pictures: they are drawn without one); 501 without a renderer |

**The template library** (`/api/packs`, `src/server/routes/packs.ts`, `src/server/services/packs.ts`; docs/design.md, "Packs in the
company app") offers every company the same template packs: portable sets of looks the staff app publishes (tables `packs`,
`pack_versions`, `pack_files`, global, read only; files in storage under `packs/<packId>/<version>/files/<sha>.<ext>`, previews
under `packs/<packId>/<version>/previews/<sha>.jpg`). At every start
(`index.ts`, after the migration check) the server seeds the **starter pack** `qerr-starter` (the engine's shipped looks,
`shippedPack()`, listed): a new version only when the shipped looks changed (`packHash`), one version however many servers start at once,
and no company's look changes (a failure is logged, `pack.seed_failed`, and the server starts anyway). Any member reads the library; owners
and admins try a pack look with their brand, import it and update it. An **import** checks the whole version again (the manifest's hash,
every stored file's sha256 and bytes, `validatePackWithRules` with the bytes) and makes a **draft own look**: the look as the pack has it
(its definition's `origin` as the pack wrote it, nothing added), a free slug from its name (`clean-2`: a shipped id is never an own slug),
the row's `origin` `pack:<slug>@<version>` (display only), `packVersionId`, `packLookId` and `importedHash`, and one usage rule per design:
the pack's rule for that slot (`<kind>/<index>`) or the template default. It is drawn only once published (the gate) and made active, like
any own look. An **update** is only ever a person's (`{ confirm: true }`); publishing or seeding a new version changes nothing in a
company. `importedHash` is the sha256 of the look's settings and every design in order with its draft (when it has one), `enabled` flag
and rule columns, so a changed rule or a design switched off is an edit too. Unedited: in place, each design gets the new version's
design for its slot as its **draft** (nothing changes in what is drawn until it is published through the gate), a slot the look lacks
is added switched off with the pack's rule, rules are kept, the settings become the version's and the look is a draft again. Edited, or in
use while the version changes its settings: the version becomes a new look beside it (`<slug>-2`), a draft; the edited look stays as it
was. Audited `look.import` and `look.pack_update` (`mode`, `from`, `to`). Packs are named by slug and versions by number; no row id of
the library is ever answered. `createOwnLook(scope, actor, { settings, compositions: [{ kind, definition, enabled, rule?, gate? }],
rowOrigin, provenance? })` in `services/looks.ts` is the one creator of an own look made whole (the import here, the template drafter).

| Route | Does |
|---|---|
| `GET /api/packs` | any member: `{ packs: [{ slug, name, description, starter, version, publishedAt, looks: [{ id, name, description, kinds }], previews: [{ lookId, kind, index, url }] }] }`, the listed packs with their latest version (`kinds`: designs per kind; `previews`: the stored previews with signed links, none for the starter pack, whose looks the library draws live, below) |
| `GET /api/packs/:slug/versions/:version` | any member: `{ pack: { ..., latest, looks: [{ id, name, description, origin, kinds: { <kind>: [{ index, name, describe }] }, rules }], files: [{ sha256, kind, name, licence, source, credit }], previews } }`; 404 for a hidden pack or a version it does not have |
| `POST /api/packs/:slug/versions/:version/try` | owner or admin: `{ lookId, kinds? }`, the look drawn with the company's brand by the look preview renderer: `{ samples }`, nothing stored; 501 without a renderer |
| `GET /api/packs/:slug/versions/:version/looks/:lookId/samples` | any member: a look with no stored previews (the starter pack's) drawn with the company's brand for the library, exactly as `try` draws it (the look preview renderer, the render queue's `preview` class and the sample cache): `{ samples }`, nothing stored; 409 for a look with stored previews, 404 for a look the version does not have, 501 without a renderer |
| `POST /api/packs/:slug/versions/:version/import` | owner or admin: `{ lookId }`: 201 `{ look }`, the new draft own look; 422 with `details` when the version does not pass its checks (nothing is written), 409 at 20 looks |
| `GET /api/packs/imports` | any member: `{ imports: [{ slug, name, status, pack: { slug, name }, version, lookId, edited, waiting, updateAvailable, latestVersion }] }`: `updateAvailable` when a newer listed version of the pack holds the same look; `waiting` the designs whose draft is not published yet (an update in place leaves the new version's designs there, and clears `updateAvailable` at once) |
| `POST /api/packs/imports/:slug/update` | owner or admin: `{ confirm: true }`: `{ mode: 'in-place' \| 'new', look, reason? }` (above); 409 when nothing newer holds the look or the look was not imported; 404 for a look the company does not have |

**The Templates page** (`/templates`, `web/src/pages/Templates.tsx` and `web/src/pages/templates/`). In people's words a **template** is one
design of a kind of post (a composition), the **template set** is the look in use (all the designs posts are drawn with) and a **pack** is
a set of ready-made looks from the template library. Every role reads both tabs; editors change nothing (the server refuses every write
below to them, and the page shows them no control for it).

- **In use** (`InUse.tsx`): the look in use from `GET /api/looks/in-use`: its name, where it came from (`originText`: "From the Starter
  pack, version 2", "Based on Clean" for a copy, "Drafted from your website, starting from Clean"), and per kind of post each design with a sample picture
  (`GET /api/looks/designs/:kind`; a kind whose request was replaced by a newer one, failed, or drew no picture says so and offers
  **Try again**; while the company has no logo the tab says once, above the kinds, that the samples are drawn without one, with a link
  to Settings, Brand, Logos for owners and admins), whether it is switched off or has a draft waiting, and its "when to use it" rule as sentences. Owners
  and admins also get: **Tweak** (`SimpleTweaks`, as in the setup: the brand's colours by role, colour logic, typeface, designs on or off;
  the colours only once the brand is saved, since they are saved with it) for an own look; **Make a copy to tweak** for a shipped look
  (`POST /api/settings/looks/duplicate`, then the copy's samples, tweaks and "Use it": publish, then `PUT .../active`); **Draft again
  from the website** (`POST /api/templates/draft` with the saved brand's website, then the setup's templates step shows the run; off,
  with a link to the brand step, until the brand is saved); **Check and publish** after a change made the look a draft again; and **Edit rule** per design (the
  `TemplateRule` editor, `PATCH /api/settings/looks/:slug/compositions/:id/rule`).
- **Library** (`PackLibrary.tsx`): the listed packs from `GET /api/packs`, the starter pack among them (for browsing and import; it is left
  out only of the drafter's candidates and the setup's "pick another look"), each look with its stored previews or, for a look with none
  (the starter pack stores none), samples drawn with the company's brand (`.../looks/:lookId/samples`, `library-samples.ts`): nothing
  is drawn at server start or for a card off screen; a card asks once it is on screen, the asks are answered one look at a time in the
  order they came (the server's render queue still draws one Chrome at a time), a card scrolled away before its turn is not asked for,
  and a look drawn whole is kept until the brand or the company changes; and the company's
  imported looks (`GET /api/packs/imports`) with how many designs wait to be published. Owners and admins also get **Try with my brand**
  (`POST .../try`), **Import** and **Update to version N**. An update is taken only through its confirm dialog (`templates-api.ts`
  `update` refuses without the dialog's confirmation for that look and version): for an edited look the dialog says the new version comes
  in as a new look beside it, otherwise that its designs come in as drafts (and, for the look in use, that a version changing its colours
  or type comes in beside it instead; while the page does not know which look is in use it says "if"); afterwards the page lists the designs that wait.

**Templates drafted from the website** (`/api/templates`, `src/server/routes/templates.ts`, `src/server/services/template-draft.ts`,
`src/server/services/template-candidates.ts`; docs/ai.md, "Drafting a template set from the website"). An owner or admin gives the
company's website and the `draft-template-set` job asks the AI library's template drafter to pick one of the **candidates** (the engine's
shipped looks, then the latest version of each listed pack's looks, never the starter pack `qerr-starter`, which copies the shipped looks; a
pack look comes with the files of its version, which the drafter and the gate check and draw it with), adapt its colour and font settings to the brand
(fonts from the font library, the palette from the company's saved brand) and recompose the first composition of each kind. Each recomposed
composition is held to the looks service's gate (validation, then sample, stress and minimal copy drawn and checked); a kind that fails keeps
the look's own composition, and the report says why. The job then gates every composition of the look as it is stored (an AI composition that
fails there goes back to the look's own) and saves it with those gate records as an **own look**, a **draft**, named "<Company> draft" (the
company's name cut to fit 40 characters), row `origin` `ai-draft:shipped:<id>` or `ai-draft:pack:<slug>@<version>`, one usage rule per
composition (a pack look's rule for that slot, `<kind>/<index>`, else the template default) and no pack provenance (a look drafted from a
pack look keeps that version's `packVersionId`, so it draws its files, but no `packLookId`: it is offered no update). It is never made the look
in use: a person publishes it (the gate) and makes it active. A draft with no AI composition left saves nothing and fails with the
reasons. Refused before any AI call: a company that is not active (every route, and the job again), an editor (403), no provider ticked for
drafting or no budget (409), and a company already holding 20 looks (409; the job checks these again, and that the person is still an owner or
admin). The AI calls go through the company's provider and budget and are logged in `ai_calls` with the company, the run and the person.
Audited `ai.template_draft_requested`, `ai.draft_template_set` and `ai.draft_template_set.failed`.

| Route | Does |
|---|---|
| `POST /api/templates/draft` | owner or admin: `{ website }` (an address such as `example.com`, at most 300 characters): `202 { queued, alreadyQueued, activityId }` (one draft per company at a time: a request while one waits or runs answers that run, `alreadyQueued: true`, and queues nothing); 409 with the reason when the company has not saved its brand yet (nothing is drafted for the example brand), when no provider or budget is ready, or when the company holds 20 looks |
| `GET /api/templates/draft/:activityId` | owner or admin: `{ activityId, status, progress, error, createdAt, finishedAt, result? }`; when `done`, `result` is `{ look: { slug, name }, picked: { from, name }, why, settings, kinds: [{ kind, index, source: 'ai' \| 'original', reasons, tries }], aiCompositions, notPassed, model, promptVersions, usage }`; 404 for another company's run, another kind of run or none |

**Named series** (`/api/settings/series`, `src/server/routes/series.ts`, `src/server/services/series.ts`, owners and admins; table `brand_series`,
in the baseline migration `0001_baseline`). A series is a recurring format of the brand ("Tip of the week"): a `kind` of post, up to three of the
active look's designs of that kind (`variants`, remembered with the look they were chosen in, `lookRef`, and ignored while another look is in
use), an optional `mark` with `{n}` or `{nn}` for the number (`Tip #{n}`) written into the post's `label` or `tag` (`markField`), a `cadence`
(`weekly`, `fortnightly`, `monthly`), an optional `weekday` (0 Monday) and a `firstNumber`. Every create and change is checked by the engine's
`seriesProblems` against the look in use (no look: 400); at most 12 per brand. The next number is worked out, never stored: one more than the
highest `seriesNumber` of a live post of the series, or `firstNumber`. A post links to a series with `Post.seriesId` and `Post.seriesNumber`
(`PATCH /api/posts/:id { series: { id, number } | null }`, also on new posts; a change does not take an approval back, since the reader sees
only the design's own label); deleting a series keeps its posts and drops the link. An imported batch links a post's `series: { slug, number }`
by slug and warns about a slug the brand has none of. The AI draft job passes the enabled series with their next numbers (`forDrafting`) to
`draftBatch` as `recurring`, and a rewrite of a series post keeps its mark. In Templates, Advanced, Series a series is added and edited in a centred
dialog (with the unsaved-changes guard); its mark is chosen from No mark, Tip #12, No. 12 and Part 12 (`looks/series-marks.ts`), or
Custom for a mark typed with `{n}`; where the mark goes and the first number are under Fine-tune.

| Route | What it does |
| --- | --- |
| `GET /api/settings/series` | `{ series: [{ id, slug, name, kind, variants, lookRef, mark, markField, cadence, weekday, firstNumber, enabled, position, nextNumber, posts, nextMark, designsInLook, problems }], look: { ref, name, kinds: { kind: [{ index, name, fields }] } } \| null, limits }` |
| `POST /api/settings/series` | `{ name, kind, variants?, mark?, markField?, cadence, weekday?, firstNumber?, enabled? }` (201) |
| `PATCH /api/settings/series/:id` | any of those, or `{ enabled }` / `{ position }` alone |
| `DELETE /api/settings/series/:id` | remove it; its posts lose the link and keep their words |
| `GET /api/series` | every member (owners, admins and editors): `{ series }`, the same rows, for the post editor |

**The company calendar** (`/api/calendar`, `src/server/routes/calendar.ts`, `src/server/services/calendar.ts`; table `calendar_entries`). The
occasions a company marks, so a usage rule can say "only for these occasions" (`UsageRule.calendarEntryIds`, `occasionKinds`) and a post can
name the occasion it is for (`Post.calendarEntryId`). An entry is `catalogue` (an occasion of the AI library's calendar for the brand's
country, stored by its `catalogueId`, such as `christmas`, and the `country` it was marked for; its dates are worked out each year with
`occurrencesOf`, so a later change of the brand's country does not move it), `own` (a day or a range of the company's, optionally `yearly`:
it then recurs every year from its first, the same length, 29 February on 28 February in other years) or `found` (an occasion found on the
web, with its `sourceUrl`, its kind one of the catalogue's `OCCASION_KINDS`). The catalogue is suggested, never marked by default; an
occasion counts as marked only for the country it was marked for, and marking it again after the brand's country changed is refused (409)
until the old entry is removed. Names and source addresses refuse control characters; a note keeps line breaks and tabs and refuses the rest. Every member reads the calendar; owners and admins change
it, each change audited (`calendar.mark`, `calendar.create`, `calendar.update`, `calendar.delete`). Names are at most 80 characters, notes
300 (`OCCASION_LIMITS`), `leadDays` 0 to 60 (`RULE_LIMITS`), an entry at most 366 days long, a calendar at most 500 entries, a range asked
for at most 400 days. Another company's entry id answers 404. Removing an entry takes it out of every usage rule that names it in the
same transaction, each rule checked again by `validateUsageRule` and audited as `rule.update` with its before and after; while a rule
would be left with no occasion at all (`occasions` with no entry and no kind) the removal is refused (409, naming the facts, pictures and
templates). Each rule is rewritten only if it is still what the removal read (its `updatedAt`, `when`, entries and kinds): a rule saved in
the meantime makes the removal answer 409 and change nothing, so it never stores an emptied rule or loses that save. Posts that named it
lose the link. The removal first locks the entry (`FOR UPDATE`), so a rule save naming it (which holds it `FOR SHARE`) either finishes first or waits and then finds it gone. An empty `PATCH` changes nothing and writes no audit row. `calendarFor(deps).days(scope, ids?, years?)` is the eligibility checker's input: each entry
with its occurrences in the year before, the year and the year after each year asked for (this year by default), so a lead window across
New Year is never missed.

| Route | What it does |
| --- | --- |
| `GET /api/calendar?from&to` | `{ entries: [{ id, origin, catalogueId, country, name, kind, startDate, endDate, yearly, leadDays, note, sourceUrl, occurrences: [{ start, end }] }] }`, the occurrences that touch the range (both days or neither; the next year by default) |
| `GET /api/calendar/suggestions?from&to` | `{ country, covered, suggestions: [{ id, catalogueId, name, date, end?, kind, note, observed?, country, marked, entryId }] }` |
| `GET /api/calendar/:id` | `{ entry }` |
| `POST /api/calendar/mark` | owners and admins: `{ catalogueId }`, an occasion of the brand country's calendar (201; 200 with the same entry when already marked) |
| `POST /api/calendar` | owners and admins: `{ origin: 'own', name, startDate, endDate?, yearly?, leadDays?, note? }` or `{ origin: 'found', name, kind, startDate, endDate?, leadDays?, note?, sourceUrl }` (201) |
| `PATCH /api/calendar/:id` | owners and admins: a catalogue entry's `leadDays` and `note`; an own entry's `name`, `startDate`, `endDate`, `yearly`, `leadDays`, `note`; a found entry's `name`, `kind`, `startDate`, `endDate`, `leadDays`, `note`, `sourceUrl` |
| `DELETE /api/calendar/:id` | owners and admins: removes it and takes it out of the rules that name it (409 when a rule would be left with no occasion) |

**The design editor** (`/templates/advanced/:slug/designs/:id`, `apps/web/web/src/pages/settings/looks/`, a folder that keeps its old name; see `web/README-ui.md`) edits one composition
visually: the layers and a library of pieces, a canvas, and the settings of the selected piece, with the JSON under Advanced. Every control edits the
composition through `design-model.ts` (pure; `src/web-design-editor.spec.ts` loads, edits and checks every composition of every shipped look). It checks the
draft as it is edited with the `validate` route, draws it with `preview-design` and falls back to a sketch drawn in the browser while that answers 501, saves
with `PUT .../draft` and publishes with `POST .../publish`.
A look in use is edited there like any other; the page says that only a published design reaches posts.
A **Chart** piece (the post's `chart`) is added bound to the field, as bars in the brand colour with the highlighted point in the accent (on a coloured
or dark ground it takes an ink that reads there). Its choices come first as chips (`design/parts.tsx`, `design/chart-choices.ts`): what it is drawn as
(bars, bars across, line, area, sparkline, donut, progress bar), the axis (none, a baseline, a light grid), the corners, values and labels on or off and, for
a line kind only, "Start the axis near the data"; the colours, the dots, the line width, the thickness and the type sizes are under Fine-tune.
A **Pattern** piece (`backdrop`) is chosen from thumbnails (`design/surfaces.tsx`: one per pattern, and a row of ready-made settings whose quiet ones keep
words easy to read), with its colours as swatches and its strength and fade as chips; scale, density, strength, angle, seed and centre are under
Fine-tune. A text or a fitted headline has a **Crosses a shape** group: No, one of the design's filled shapes by name, or Any shape; choosing a shape names
it (its `key`) and sets the text's `overlap` in one step, and an outline for words that cross two grounds is under Fine-tune.

**Drawing a look** (`services/look-render.ts`, connected in `src/server/index.ts` with `connectLookRenderer`). Everything goes through the render queue
(`services/render-queue.ts`: companies take turns, and within a company's turn previews go first, then gate jobs, then posts, under the engine's single Chrome lock; a newer request with the same key, one per person
and look, replaces one still waiting; a preview that waits over 60 s is dropped; a gate over 5 minutes). The brand is the company's own (its folder from
`brandDirFor`: its colours, fonts and logo; the sample cache is kept per company: at most `SAMPLE_CACHE_PER_COMPANY` (160) pictures each, enough for one whole starter library with room for the company's other samples, and `SAMPLE_CACHE_BYTES` (192 MB) in all, the company holding the most bytes giving up its oldest first; so each company keeps a fair share: one company browsing loses its own pictures before another's, though at the byte cap the company holding the most may lose some), with the look asked for as its direction; a saved brand with no logo yet is drawn with no logo at all (the engine's `loadBrand` `withoutLogo`: the look's logo is left out of the page and every check runs on the page as drawn; never the demo pack's logo) and each sample says "The brand has no logo yet, so the samples are drawn without one (Settings, Brand)". The gate's checks, which show no picture, still measure the page with the folder's stand-in logo in the look's corner, as a post will have once the company's own logo is uploaded. The words are
neutral sample copy made from the look's own brief (`services/look-copy.ts`: no customer's text; the stress copy is tried at 100%, 85%, 70%, 60% and 50% of each limit and
the longest that the engine accepts is the one drawn), the picture of a photo, event or offer is a synthetic one the engine ships
(`design/assets/demo/`). The look and the design are validated by the engine (`resolveLook`, `validateDesign`) before any drawing; nothing here builds markup.
**Brand graphics and cut-outs** a design places (its `graphic` pieces name a vault item by `ref`) are found by the app, never taken from a request: for a
design of a look, the composition being drawn (`lookCompositionGraphics`, the draft when one is swapped in); for a post (the render job and
`POST /api/posts/preview-design`), the composition the engine will choose for it, or for each post page of a carousel (`designGraphicNeeds`: the named or
hashed variant, then the next that accepts the words). Each item must be in the vault, of this brand, not deleted, a picture whose role is `cutout` or
`graphic`, with a PNG or WebP file (`services/design-images.ts` `graphicProblem`; being confirmed is not needed to draw, as for a post's photo). Its file is
copied into the run's own folder like a post's vault photo (`copyVaultFile`) and the spec gets `graphics: [{ ref, image, tintable }]` (`tintable` only for a
graphic marked recolourable); the copy is removed afterwards. A graphic that is missing, deleted, has changed role or has no usable file refuses the drawing
with a message that names the design and the graphic ("The design "Stack" places the brand graphic "Leaf mark", which was deleted from Pictures ...", a
carousel's prefixed with its page), before Chrome starts: the render job fails with it, the post preview answers `ok: false` with it, and the design editor
and the gate show it as the design's problem. A design that sets `graphics` itself is refused like any invalid design.
**What is cached:** sample pictures only, in memory, at most 64, by look hash + brand hash + the state of the vault graphics the look places + kind (the brand
hash is the pack's files and brand file without its looks and direction, so changing the active look does not empty it); a design preview is never cached (a draft changes at every key) and neither is a
refusal caused by a busy or broken Chrome. A gate record is stored on each design and goes stale with the design's definition; it does not know the brand, so a
changed brand is not rechecked until the checks are run again.
The brand pack carries the active look (`looks: [<the look>]`, `style.direction` = its id; a shipped look is written as a copy of itself, `copy:shipped:<id>`), so
the render job and `POST /api/posts/preview-design` draw `template: "post"` designs with it, a post is held to the look's own designs and budgets before drawing
(`designBlockProblems` reads the look), and `GET /api/posts/post-kinds` answers from the engine's `postKinds(brand)` for it.
Every render goes through the render queue (`src/server/services/render-queue.ts`), companies taking turns within each class: the render-post job and the AI designer's trial drawings (class `post`), the post editor's and the design editor's previews (`preview`) and the look checks (`gate`). It is the only caller of the render limit (`withRenderSlot`).

The public routes:

| Route | Sign-in needed | Answers |
|---|---|---|
| `GET /api/app` | no | `{ appName }` and nothing else: no company's brand. Signed out, the frame shows the app's name and Qerr's own mark. |
| `GET /api/brand` | a member of the active company | `{ name, website, timezone, logo, source }`: the company's brand for the app's frame. `logo` is `/api/brand/logo-mark.png?v=<folder>`, or `null` while the saved brand has no logos; `source` is `database` or `pack` (nothing saved yet). |
| `GET /api/brand/logo-mark.png` | a member of the active company | The company's logo mark; 404 when there is none. Another company's mark is never reachable: the folder is the session's active company's. |

`appName` is `QERR_APP_NAME`, or `Qerr`. A vault that has already been seeded is never replaced.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the server with reload (the variables below must be in the environment) |
| `npm run dev:web` | Runs the Vite dev server on :5173, proxying `/api` to :3000 |
| `npm run build` | Generates the Prisma client, compiles the server to `dist/server`, builds the web app to `dist/web` |
| `npm start` | Runs the built server |
| `npm run migrate` | `prisma migrate deploy` |
| `npm test` | Vitest, one file at a time, against a real Postgres (see below) |
| `npm run typecheck` | Server, tests and web |

## Tests

Tests need Postgres and run one file at a time against a real database (no mocked database; Buffer is faked through the
injectable `fetchImpl`, storage through the local or memory driver). Start a throwaway Postgres 16 and run them:

```bash
docker run -d --name qerr-test-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55440:5432 postgres:16
npm test                            # database qerr_test on 127.0.0.1:55440, created and migrated on first use
TEST_DB_NAME=qerr_other npm test   # another database, so two runs do not clash
```

The tests refuse to start when `@qerr/engine` or `@qerr/ai` resolves to another checkout of the repository (a git worktree
without its own install finds the main checkout's packages by walking up the folders, and would test this app against
another engine). Run `npm install` in the checkout, or link `node_modules/@qerr/engine` and `node_modules/@qerr/ai` to its
own `packages/engine` and `packages/ai`.

Set `TEST_DB_NAME` for another database name and `TEST_DATABASE_ADMIN_URL` for another server (default
`postgresql://postgres:postgres@127.0.0.1:55440/postgres`). Test files are named `*.spec.ts` so the repository's root
`node --test` does not pick them up. Helpers are in `src/server/testing.ts` and `src/server/testing-batches.ts`.
The render specs launch real Chrome or Chromium (`CHROME_PATH`), one at a time. `npm run typecheck` covers the server, the tests and the web app.

## Environment variables

Settings are read once at start (`src/server/config.ts`). A missing or invalid value stops the server with a message
that names the variable, never its value.

| Variable | Meaning |
|---|---|
| `NODE_ENV` | `development` (default), `test` or `production`. Production turns the rate limits on unless `RATE_LIMIT` says otherwise. In `development`, with `APP_URL` on `localhost` (or `127.0.0.1`) and no mail set up, the dev outbox prints each email on the console instead of sending it (`src/server/mail.ts`); never in production. |
| `PORT` | HTTP port, default 3000 |
| `DATABASE_URL` | Postgres connection string |
| `APP_URL` | Public address, used for invite and reset links and the origin check |
| `BETTER_AUTH_SECRET` | Session secret, 32 or more random characters |
| `APP_ENCRYPTION_KEY` | Base64 of 32 random bytes; encrypts stored Buffer and AI keys and the storage keys staff save (the staff app needs the same key) |
| `APP_ENCRYPTION_KEY_VERSION`, `APP_ENCRYPTION_KEY_OLD` | Key rotation: the current key's version (default 1) and older keys as `version:base64,version:base64` |
| `BRAND_DIR` | Not read by the web app. Only the engine's command-line tools and tests read it (a folder under `brands/`, default `brands/demo`). A company that has never saved a brand draws with `brands/demo`; a saved brand is written to `state/brands/<companyId>/<hash>/`. |
| `QERR_APP_NAME` | The name in page titles, emails and the sign-in page. Default: `Qerr`. A host's own `APP_NAME` is ignored. |
| `SEED_VAULT`, `SEED_BRAND`, `SEED_SECRETS_B64` | Read by the seed command (`npm run seed -- --company <slug> --pack brands/<name> [--secrets]`): `SEED_VAULT=0` leaves the vault out; `SEED_BRAND=0` leaves the pack's brand out; `SEED_SECRETS_B64` is read only with `--secrets`, a one-off for one company, removed from the environment straight after the run (see Seeding a new deployment) |
| `TRUSTED_ORIGINS` | Extra origins allowed to make changes, comma separated (for the Vite dev server) |
| `TRUSTED_PROXY_HOPS` | How many proxies in front of the app append to `X-Forwarded-For`, default 1 (Traefik on Dokploy). The client address is the Nth entry from the end; everything before it is caller-written and ignored. With no header the socket address is used. |
| `RATE_LIMIT` | `on` or `off`. Default: on in production, off elsewhere. Set `on` to try the limits locally or in a spec. |
| `CHROME_PATH` | Path to the Chrome or Chromium executable, read by the design engine. Unset, it looks for Chrome, then Chromium, in the usual places. Without either, rendering fails with a message that says so. |
| `RENDERER_SOCKET` | Absolute path of the socket of the renderer (`src/server/renderer/`), the separate process that draws the images the AI writes as web pages. In production no such page is drawn without it; on a development machine without it the app draws them itself. Start one with `RENDERER_SOCKET=... node dist/server/renderer/main.js`. |
| `RENDER_CONCURRENCY` | How many images are drawn at the same time, each in its own Chrome: a whole number from 1 to 16, default 1. It caps every render together, through the render queue (`services/render-queue.ts`, `services/render-limit.ts`): the render-post job, the AI designer's trial drawings, the post and design editors' previews, the Templates pages' pictures and the look checks. The job runner holds up to eight times that many render-post jobs, at most that many of one company (a pg-boss group per company), so the others of a busy company wait in the database while another company's are taken; the queue then hands them out company by company, and the engine's machine-wide lock has as many slots. Allow about 300 to 500 MB of memory for each. Any other value stops the server at start with a message that names the variable. |
| `RENDER_QUEUE_MAX` | How many previews may wait for a free render: 0 to 10000, default 50. A preview that would be one more is refused at once with 503 and "The server is busy drawing other pictures. Try again in a moment", and a Templates page picture or check shows that message; post renders are never refused. |
| `RENDER_QUEUE_MAX_PER_COMPANY` | How many of one company's previews may wait at once: 1 to 10000, default half of `RENDER_QUEUE_MAX` rounded up. A company past it is refused at once like a full queue, so one company cannot fill it. Jobs are handed out company by company in turn and, within a company's turn, previews first, then look checks, then posts, so a preview is drawn within one round of turns even while several companies' batches render. |
| `QERR_CHROME_LOCK` | Optional. The absolute path of the machine-wide lock that keeps Chromes to `RENDER_CONCURRENCY` (one by default); default `qerr-chrome.lock` in the system's temporary folder, with `.2`, `.3` ... beside it for the further slots. Every checkout on the machine must use the same one. |
| `QERR_CHROME_LOCK_WAIT_MS` | Optional. How long a render waits for another one's Chrome before it stops with the reason; default 1800000 (30 minutes). |

Buffer keys and AI and search provider keys are not environment variables: an admin enters them in Settings (Buffer
accounts; AI and search), and they are stored encrypted with `APP_ENCRYPTION_KEY` (AES-256-GCM, a fresh nonce per value,
with the key version). The pages show only their last four characters; keys are never returned to the browser, logged or
put in a job payload. A new deployment can be seeded with them once (see "Seeding a new deployment").

Settings, Channels and AI and search are per company. Buffer accounts (a name is unique within a company: two companies may both
have "Main"), channel routes (one per network per company), AI providers, the search key, the monthly budget
(`monthlyBudgetUsd`) and the research topics (`researchTopics`) belong to the active company; the last two are `CompanySetting`
keys. Month-to-date spend is the sum of that month's `ai_calls` rows of the company (every call written records its
`companyId`), so one company's spend never counts against another's budget. A company with no AI provider cannot draft, research
or rewrite, whatever other companies have; the message says to add one and names nothing of another company's. Another
company's account, route or provider by id answers 404 with the missing-id body. Pinned by `src/server/keys-isolation.spec.ts`.

### Client address and rate limits

The client address is worked out in one place (`clientIp` in `src/server/middleware.ts`). A middleware that runs first
removes any `x-qerr-client-ip` header the caller sent and sets it from the trusted address; Better Auth reads that header
only, so a spoofed or rotating `X-Forwarded-For` cannot get past its limiter or ours.

When `RATE_LIMIT` is on, each of these answers 429 with `Retry-After` once a bucket is full (15-minute window):

| Where | Counts | Limit |
|---|---|---|
| Sign-in | failures per email and address; per address; per email | 5; 20; 20 |
| Password reset request | every request, per email; per address | 5; 20 |
| Password reset confirm | failures per address (token guessing) | 10 |
| Invite lookup and accept | failures per address (token guessing) | 20 |
| Sign-up | every request, per email; per address | 5; 20 |
| AI suggestions (`/api/suggest/*` POSTs) | every request, per person; at most 3 at once per person | 60 |

The per-email buckets mean someone who knows an address can lock that person out of sign-in for 15 minutes. Buckets are in memory and clear on restart. Test apps default to `RATE_LIMIT=off`; pass
`createTestApp({ config: { RATE_LIMIT: 'on' } })` to test the limits.

### Email

Sign-up confirmation, waitlist, invite and password-reset emails go through the first transport that is configured:

1. **ZeptoMail** (primary): set `ZEPTOMAIL_API_KEY` and `MAIL_FROM`.
2. **SMTP** (optional alternative): set `SMTP_HOST` (and `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).
3. **Neither:** nothing is sent; sign-up is refused (503), and the team page shows the invite link, or a member's reset link, to copy.

If both are set, ZeptoMail is used.

| Variable | Meaning |
|---|---|
| `ZEPTOMAIL_API_KEY` | ZeptoMail send-mail token. Sent as `Authorization: Zoho-enczapikey <key>` to `https://api.zeptomail.com/v1.1/email`. Never logged. |
| `MAIL_FROM` | Sender address, for example `noreply@example.com`. Required with `ZEPTOMAIL_API_KEY`, also used by SMTP. Without it the sender is `no-reply@localhost`. |
| `MAIL_FROM_NAME` | Sender name. Default: the app's name (`QERR_APP_NAME`, default `Qerr`). Mail is the platform's, not one company's, so no company's brand name is used. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | The SMTP alternative; port defaults to 587. A send fails after 30 seconds at most (10 to connect or to be greeted, 15 of silence on the socket: `SMTP_LIMITS` in `mail.ts`) |

The invite link is returned to the inviter only when no email carried it: once the email is sent (`emailed: true`), the
answer has no `link`, so only the invitee's inbox holds it. When an invite's send fails, the invite link is still created and returned. The response has `emailed: false` and
`emailFailed: true`, so the page can show "email not sent" next to the link. `emailed: false` without `emailFailed`
means no transport is set up. The error from ZeptoMail carries the status and a short excerpt with the key removed.
Every value placed in the HTML body (names, links, addresses) is escaped.

## Seeding a new deployment

`seedCompany(deps, scope, pack)` (`src/server/seed.ts`) seeds one named company from one brand pack, run by hand on the server
through `scripts/seed-company.ts` (it never runs on start-up: which company a seed is for is a person's decision):
`npm run seed --workspace @qerr/web -- --company <slug or id> --pack brands/<name> [--secrets]` (after `npm run build`). Nothing
reaches another company. Without `--secrets` it seeds the pack only (brand, vault, examples) and never reads a key, even when
`SEED_SECRETS_B64` or a search key variable is still set (it logs a `seed.note` saying so). With `--secrets` it also imports
`SEED_SECRETS_B64` and `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY` or `EXA_API_KEY`, and only into a company that holds no Buffer
account, channel route, AI provider or search key: otherwise it refuses before writing anything. `SEED_SECRETS_B64` is a
one-off for one company: remove it from the environment straight after the run. The pack parts only fill what is empty, so a
second run without `--secrets` changes nothing. It logs counts, names and field paths, never a key (`seed.done {vault: 13, ...}`
for the demo pack; a start with nothing to do logs nothing).

| Variable | What it does |
|---|---|
| (none; `SEED_BRAND=0` turns it off) | While the company has saved no brand, imports the pack's `brand.json`, its two logos and its first body font file as the company's brand, as Settings, Brand, Import does (`importBrandPack` in `routes/brand.ts`); notes about fonts it cannot carry are logged as `seed.note`. |
| (none; `SEED_VAULT=0` turns it off) | On a run where the company's vault has never held an item, imports the pack's `vault.json` (`brands/demo/vault.json` holds invented facts only) and, when no research topics were ever saved, its `research.topics`. A marker setting (`seedVaultImportedAt`) records the import, so it never returns, even after every item is deleted. |
| `SEED_SECRETS_B64` | Read only with `--secrets`. Base64 of `{ bufferAccounts: [{ name, apiKey, keyExpiresAt?, organizationId?, captionLimits? }], routing: [{ network, account, channelId }], aiProviders: [{ kind, baseUrl?, model, apiKey, tasks, priceInPerMTok?, priceOutPerMTok? }], search?: { kind, apiKey }, aiMonthlyBudgetUsd? }`. A one-off for one company: remove it from the environment after the run (`seed.remove_env` reminds you). |

The secrets go through the same service functions as the admin pages (`services/buffer-accounts.ts`,
`services/routing.ts`, `services/ai-settings.ts`) and the same validators, so keys are encrypted with
`APP_ENCRYPTION_KEY` as usual. The company must hold no keys yet (checked before anything is written); a route goes only to
an account the same seed made; the budget only when unset. An invalid part is skipped with `seed.invalid {part, field, problem}`; the other parts still run.

Vault items keep the `status` the file gives them, with no creator and no confirming user: whoever wrote the pack's
`vault.json` vouches for the confirmed ones, and each item has an audit entry `seed.vault_import` by actor `system` (with a
`confirmedBy` note on a confirmed item). The file is `{ note?, vault: [...], research?: { topics: [...] } }`. Field
mapping: `kind` (`product` becomes `product_note`), `title`, `body`, `sourceUrl`, `sourceNote` to `sourceNotes`, `status`,
`tags`; the pack file's first and last day of use (days, either may be left out) become the item's usage rule as a window
(`when: 'window'`, `windowFrom`, `windowUntil`; an item with neither gets the default rule, `always`), and a figure's first day is
also its `recordedAt`, the day its age is counted from. The vault item itself has no such date fields. Every item is created with its usage rule in the same transaction; a pair of days
the rule check refuses (the last before the first) stops the import with `seed.invalid` naming the field.

Build the secrets on your own machine with `scripts/make-seed-secrets.ts` (plain Node, from the repository root):

```bash
node apps/web/scripts/make-seed-secrets.ts --anthropic-env <env file holding AI_ANTHROPIC_API_KEY>
```

It reads two files at the repository root, both git-ignored, prints only which parts it included, and writes
`SEED_SECRETS_B64=...` to `deploy/staging.env.local` (git-ignored, mode 600), replacing earlier `SEED_` lines:

- `accounts.json`: the Buffer accounts and the routing. Each account names the environment variable that holds its key
  (`keyEnv`), never the key:

  ```json
  {
    "accounts": [
      { "name": "main", "keyEnv": "BUFFER_KEY_MAIN", "organizationId": "", "captionLimits": { "x": 280 } },
      { "name": "second", "keyEnv": "BUFFER_KEY_SECOND" }
    ],
    "routing": {
      "x": { "account": "main", "channelId": "..." },
      "instagram": { "account": "second", "channelId": "..." }
    }
  }
  ```

- `.env`: `KEY=value` lines with the keys `accounts.json` names (for example `BUFFER_KEY_MAIN=...`) and, optionally, one
  of `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY` or `EXA_API_KEY` for search.

An account whose key is missing is left out, and so is any route to it or to a network the app does not support.
Options: `--anthropic-env <file>` (an env file with `AI_ANTHROPIC_API_KEY`), `--root <dir>` and `--out <file>` (for
tests). See `deploy/README.md` section 4a for the deployment steps.

## Companies and roles

Every row the app keeps for a brand (the vault, batches, posts, deliveries, Buffer accounts and routes, AI providers and
calls, search, settings, the brand profile, looks, series, design references, activity, invites and the audit log) carries a
`companyId`. A **membership** ties an account to a company with a role; one account may belong to several companies and works
in one at a time, the session's **active company** (`sessions.activeCompanyId`), chosen with `POST /api/session/company`
`{ companyId }` (404 for a company the person is not in, alike for an unknown one). `GET /api/companies` lists the person's
companies with their role and the company's status; `GET /api/me` answers `{ user, companies, active }`.
`GET /api/companies/current` answers `{ company: { id, name, slug, website } }` for the active company (any member of an active
company). `PATCH /api/companies/current { name?, website? }` (owners and admins; at least one field, no other; the same name rule and
website normalisation as creating a company; an empty `website` clears it; 403 for an editor or a company that is not active, 404
with no company chosen) changes them and answers the same shape. The slug never changes. A value equal to the stored one is a no-op;
otherwise one `company.update` audit row records the changed fields as `{ changes: { name?: { from, to }, website?: { from, to } } }`.
It is a path on `/api/companies` because that family already answers about the person's companies, and `current` names the session's
one, as `/api/session/company` does; unlike the list and `POST /api/companies`, it is a company route and is checked by the
`x-qerr-company` header like the others. The page is Settings, Company (`/settings/company`, owners and admins:
`web/src/pages/settings/Company.tsx`); after a save the session is read again, so the company switcher shows the new name.

A company is `waiting`, `active`, `declined` or `disabled` (a CHECK constraint in the migration). Every company route sits
behind `requireCompany(deps, ...roles)` (`src/server/middleware.ts`): no session 401; no active company, or one the person
has left, 404 `{ error: 'Not found' }`; a waiting company 403 `{ error, waitlist: true }`; a declined or disabled one 403
`{ error, status }`; a role the route does not allow 403. There is no company deletion.

**Several tabs.** The active company belongs to the session, so every tab of one browser shares it. The web app sends the id of
the company its page shows in an `X-Qerr-Company` header on every request. When the header is present and the session now works
in another company, or in none (another tab switched, created or joined a company, or left one), `src/server/company-header.ts`
answers 409 `{ error, companyChanged: true }` before any route runs, so a tab left open on one company never reads or writes
another. `GET /api/me`, `/api/auth/*`, `POST /api/session/company`, `/api/companies` and `/api/invites/*` are not checked; a
request without the header (a script) keeps the usual rules. Tabs also tell each other about a switch or a sign-out on a
`BroadcastChannel` (`qerr-session`): a tab that shows another company or person then stays as it is, with a notice asking the
person to reload, and a tab that shows no company follows at once. After any 403, or a 404 whose body is only
`{ error: 'Not found' }`, the web app asks `GET /api/me` again (at most every five seconds): a company disabled or declined
since the page loaded sends its people to the waiting page, a person removed from it goes to the picker, and a changed role
hides what it no longer allows, without a reload.

**The scope rule.** Server code reaches a company's rows only through `dbFor(deps, scope)` or `forCompany(prisma, companyId)`
(`src/server/scope.ts`), a Prisma client extension that adds the company to the `where` of every read, update and delete and
to the `data` of every create, and throws on a `companyId` that names another company. Children point at their parent with a
composite foreign key on `(id, companyId)` (a post at its batch, its series and its calendar entry, a delivery at its post, a
route at its account, a composition at its look, a run at its batch and post, a usage rule at its vault item or composition;
`ON UPDATE RESTRICT`, so no row moves company), so a row cannot hang off another company's parent. Through the scoped client a
link to company rows is written as its scalar id, never as a nested `connect`, `create` or `set` (the exceptions, listed in
`NESTED_CREATES`: a look's compositions created with it, and a vault item's or a composition's usage rule created with it). `company-scope-lint.spec.ts` refuses `prisma.<companyModel>`
outside `scope.ts` and raw SQL outside a short allowlist. Routes take the scope from the session's member
(`companyScope(c)`), never from the request; jobs carry `companyId` in their payload. Stored files live under
`<companyId>/<area>/<random>/...`.

| Role | Can do |
|---|---|
| `owner` | Everything an admin can, plus granting and removing `admin` and `owner` and inviting admins. |
| `admin` | Everything in the company: the team (inviting editors, removing editors), Buffer accounts, channel routing, AI and search settings, audit log, plus all editor work. Can schedule live and delete from Buffer on any batch. |
| `editor` | The vault, batches, posts, review and approval, the plan, sending drafts, refreshing status, reading routing. Schedules live and deletes from Buffer only on batches they own. |

Roles are per company. Every route checks the role on the server; the web app only hides what a role cannot do.

### The team and invites

Settings, Team (`/settings/team`, owners and admins) lists the members and the open invitations. The routes
(`src/server/routes/team.ts`, all behind `requireCompany`):

| Route | Who | Does |
|---|---|---|
| `GET /api/team` | owner, admin | `{ members: [{ id, name, email, role, joined }] }` of the active company |
| `GET /api/team/invites` | owner, admin | the company's invites (never the token or its hash) |
| `POST /api/team/invites { email, role: 'admin'\|'editor' }` | owner; admin for `editor` only | makes a 7-day, one-use link, emails it when mail is set up (`inviteEmail` in `mail.ts`: the company, the role and the link), withdraws an older open invite for the same email; returns the link only when no email was sent; 409 for someone already in the company |
| `DELETE /api/team/invites/:id` | owner, admin | withdraws an invite |
| `PATCH /api/team/members/:userId { role }` | owner; admin only editor to editor | changes a role |
| `DELETE /api/team/members/:userId` | owner; admin for editors; anyone for themself (leaving) | removes the membership and takes the company off every session of theirs that works in it |
| `POST /api/team/members/:userId/reset-link { send? }` | owner for admins and editors; admin for editors | a 24-hour, one-use password reset link (emailed with `send: true`), only for someone who belongs to no other company, never for oneself or an owner. Every reset link of an account is deleted when it joins or leaves a company (an invite accepted, a removal, leaving, a company created), and a company-made link is checked again when used: the person must still be in that company alone, and the company still active (`src/server/member-reset.ts`) |

The rules: nobody changes their own role; only an owner grants or removes `admin` or `owner`; a company always keeps at least
one owner (demoting or removing the last owner, or the last owner leaving, is refused with 409). Every change to the members
runs in one transaction that locks the company's owner rows, so two owners demoting each other at once leave one owner.
Ownership passes by an owner promoting another member to owner; the new owner can then change the first one's role, or the
first one leaves. There is no company deletion. Someone of another company asking for a member or invite gets 404.

An invite is bound to the company that made it and works only while that company is `active`. The public routes
(`src/server/routes/invites.ts`):

- `GET /api/invites/:token` answers `{ email, role, expiresAt, companyName, inviterName, hasAccount }`.
- `POST /api/invites/accept { token, name?, password? }`: for an email with no account, `name` and `password` make one
  (the email counts as verified) and add the membership; for an email that has one, the person must be signed in as that
  email (401 otherwise), and accepting adds the membership, keeps their other companies and makes the new one the session's
  active company. Signed in as any other email: 403.

An unknown, used, withdrawn or expired token, or one for a company that is not active, all answer the same 404. The error log never shows a token: request paths are logged through `redactPath` (`src/server/log.ts`).

An account's own state (its password, `disabled`) belongs to its person: a reset link from the team page is refused for someone
who is also in another company, and a self-service password reset is audited as an account event (`companyId` null), which no
company's audit log shows. Accounts come from sign-up (below) or from an invite to a company.

### Sign-up, companies and the waitlist

- **Sign-up** (`/signup`, `POST /api/auth/sign-up/email` `{ name, email }`, `src/server/routes/signup.ts` in front of Better
  Auth): answers 200 `{ ok: true }` alike for a new and a known email, and signs nobody in. Sign-up takes no password. The
  account is made with a random password nobody knows, and the address is emailed a link (`/reset-password?token=...&welcome=1`,
  a password-reset token valid one hour) to confirm it by choosing the password. Setting it marks the email verified, writes the
  account audit event `user.signup` (`companyId` null) and, like every password reset, ends all of the account's sessions; the
  person then signs in and lands on `/companies/new`. So someone who signs up with another person's address never gets a way
  in. Signing up again with an unconfirmed address sends a fresh link; with a confirmed one it sends an "you already have an
  account" email and changes nothing. Sign-in with an unconfirmed email is refused (403, code `EMAIL_NOT_VERIFIED`). Without a
  mail transport sign-up answers 503. Invited people are confirmed by their invite. Unconfirmed accounts are not deleted.
  Better Auth's own email confirmation is not used: `/api/auth/verify-email` and `/api/auth/send-verification-email` answer 404.
  Only the Better Auth endpoints the app calls are mounted (`src/server/app.ts`): `sign-in/email`, `sign-up/email` (through
  `signup.ts`), `sign-out`, `request-password-reset` and `reset-password`, all `POST`. Every other path under `/api/auth/`
  (`get-session`, `list-sessions`, `update-user`, `change-email`, `delete-user` and the rest) answers 404.
- **Creating a company** (`/companies/new`, `POST /api/companies` `{ name, website? }`, signed in with a confirmed email): makes
  the company (its `slug` from the name, made unique with `-2`, `-3`...), the caller its `owner`, sets it as the session's active
  company and answers 201 `{ company: { id, name, slug, role, status } }`. The status is `waiting`, or `active` when the
  `PlatformSetting` `waitlist` is `false` (any other value, or none, means the waitlist is on; staff change it). At most 3
  companies per person in any 24 hours (429 with `Retry-After`), counted in the database. A waiting company's owner is emailed
  that the request arrived; the company audit log records `company.create`.
- **The waiting page** (`/waiting`): for a session whose company is waiting, declined or disabled. It shows the company, its
  state and what happens next (`GET /api/waitlist` → `{ status }` of the active company, 404 with none), and offers only the
  company switcher, creating another company and signing out. When the person has active companies besides (one was approved
  while they work in another that waits), it lists them under "Ready to use" to open. Such a company gets nothing else from the
  server (above).
  The approved and declined emails (`waitlistApprovedEmail`, `waitlistDeclinedEmail` in `mail.ts`) are sent by the staff app.

## Jobs

Background work runs in pg-boss, started with the server (`src/server/jobs/`). Payloads hold ids only, never secrets; every payload but `refresh-sweep`'s carries the `companyId` the work belongs to, and
the handler works through that company's scope. Each handler first checks that company again, from the database: the company
must still exist and be `active`; the person who started the job (`actorId`) must still be a member of it with an account that
is not disabled (`send-batch`, `draft-batch`, `redesign-batch`, `write-pages` and `draft-template-set` must name one; `rewrite-post`, `research-run` and
`analyse-reference` are checked when they do; `render-post`, `refresh-delivery` and the `refresh-sweep` timer have no actor and
skip this check); and the row the job names (the post, batch or design reference) must be that company's. A job
that fails the check does nothing: its run ends as failed with the reason ("Refused: the company is not active (disabled)",
"Refused: the post was not found in this company"), and the handler returns without throwing, so the queue never retries it. A refused `send-batch` also ends the batch's send record
(state `refused`, with the reason), so the schedule pages stop showing a send as running; a refused `render-post` marks its
post's queued render as failed. Only records the job's own company holds are changed. A `send-batch` must also quote the plan
the person confirmed (`planToken`), and a `live` one is checked again for the right to go live (an owner or admin, or the
batch's own author): a person demoted while the send waited sends nothing live ("Refused: the person who started this is no
longer allowed to send this batch live").
`send-batch`, `draft-batch`, `research-run`, `rewrite-post`, `analyse-reference`, `redesign-batch`, `write-pages` and `draft-template-set` are sent in a pg-boss group
per company: the process works four companies' jobs of each queue at once and one job of a company at a time, so one company's
long redesigns or sends never hold another company's; in one process two sends of one batch never run at once. A send also takes
the batch's claim (company setting `sendlock:<batchId>`, naming the send's run and so its pg-boss job) before it reads the plan, and a
second send that finds it held sends nothing. The running send beats its claim every 30 seconds and after each post; the claim's times are taken from the database's clock and aged against it, so processes with different clocks agree. A claim is
given up only when pg-boss shows its job is no longer active (completed, failed, cancelled, expired or gone) and the claim has not
beaten for 5 minutes; a claim whose job cannot be told (pg-boss errors included) is kept, unless it has not beaten for an hour.
`send-batch` jobs expire after 4 hours. The send's `queued` record is written before its job is queued (a worker may start it at
once), names the job only while it is still unchanged, and goes back to the previous record if the job cannot be queued. On start-up and on every refresh sweep, and when a
new send meets a stale claim, the app removes that claim, ends a `running` send record whose job is no longer active as
interrupted, and ends a `queued` one whose job is gone as refused (nothing was sent). After a crash pg-boss fails the send's job
once its worker has missed its heartbeat for 2 minutes (the `send-batch` queue's `heartbeatSeconds`), and the claim goes 5 minutes
after the send's last beat, at the next sweep or send.
A payload with no `companyId` is refused when it is queued and again when it runs. "One waiting job per key" is per company:
the queue keys each job by `<companyId>:<key>`, so one company's waiting job never stands in for another's. The
handlers are plain functions (`src/server/jobs/handlers.ts`), so tests call them directly.

| Job | Payload | Does |
|---|---|---|
| `render-post` | `{ companyId, postId }` | Renders the post's `design` block with the real design engine and Chrome into private storage under `<companyId>/renders/<random>/<batchId>/`. One waiting job per post; each company's jobs are taken `RENDER_CONCURRENCY` at a time (a pg-boss group per company) and drawn in the company's turn of the render queue (class `post`). A render that a newer one of the same post replaced while it waited, or that waited over 5 minutes, draws nothing and leaves the post waiting for its images, never failed (the one that waited too long queues the post again). Queued when a batch is imported and when a post's design changes. |
| `send-batch` | `{ batchId, mode, actorId, planToken }` | Copies the media about to be sent to the public prefix, then runs the engine's push loop against Buffer as `draft` or `live`. Never retried: an unclear answer is stored as `unknown` for a person to resolve, and each create is stored as `unknown` before it is sent, so one cut short by a stop is refused until a person has looked in Buffer. |
| `refresh-delivery` | `{ batchId }` | Lists scheduled and draft posts in each Buffer account and reconciles the deliveries. |
| `refresh-sweep` | none | Cron, every 15 minutes: for each active company, enqueues `refresh-delivery` for batches that have deliveries to check. |
| `draft-batch` | `{ actorId, brief }` | Asks the AI for a batch and imports it as a draft batch owned by `actorId`, marked as an AI draft, with a render queued for each design (see AI, below). Queued by `POST /api/batches/ai-draft`. |
| `research-run` | `{ actorId?, topics? }` | Calls the AI adapter (below). |
| `redesign-batch` | `{ batchId, actorId, postIds? }` | The AI designer (below): composes a new design for each single post of the batch (or the ones named), keeping the words; one at a time per batch. Queued by `POST /api/batches/:id/redesign`, and run inside `draft-batch` when the brief's `design` is `ai`. |
| `write-pages` | `{ batchId, actorId, postIds? }` | AI images (below): the AI writes the whole image of each single post of the batch (at most 40, or the ones named) as a page; one that passes the checks becomes the post's image. One at a time per batch. Queued by `draft-batch` (unless the brief's `design` is `look` or `ai`), by `POST /api/batches/:id/pages`, and by an edit of the words or picture of a post whose AI image is in use. |
| `draft-template-set` | `{ actorId, website }` | The AI drafts a template set from the website and saves it as a draft own look (see "Templates drafted from the website"); one per company at a time (a job that starts while an earlier draft runs, or was queued within the last hour, stops before any AI call). Queued by `POST /api/templates/draft`. |
| `rewrite-post` | `{ postId, instruction, apply?, actorId? }` | Asks the AI to rewrite one post from its linked facts, with the usage rules on the post's day (`services/ai-rules.ts`: the rules of its sources, the calendar entries of that day and the one it names, the post's batch, and the counted uses of every other post). With `apply` (what `POST /api/posts/:id/rewrite` sets) the answer is saved as an edit by `actorId` through the same checks as `PATCH /api/posts/:id`: title, caption, per-network captions, date, time, design, sources and occasion (`calendarEntryId`); approval is taken off and a changed design is made again. The run keeps the caption before and after. Without `apply` it only returns the answer. |

## Rewrite a post with AI

`POST /api/posts/:id/rewrite` (every member; in `src/server/routes/review.ts`) takes `{ instruction }` (1 to 500 characters, trimmed;
the post page's dialog builds it from quick asks such as Shorter or Fix the facts and optional words of one's own, `pages/batches/rewrite-asks.ts`)
and queues the `rewrite-post` job with `apply: true`, answering `202 { queued: true, activityId }`. It answers `409` with the reason, and queues
nothing, when the post is removed, no enabled provider is ticked for "Rewriting posts", the monthly budget is missing or used up, the post has
no linked facts that still exist, or a rewrite of the post is already queued or running; `404` for an unknown post, `400` for a bad instruction.
Editing rules are the ones of `PATCH /api/posts/:id` (a removed post is refused; there is no other guard, so a post already in Buffer is
changed in Qerr only, as with a manual edit). `GET /api/posts/:id` carries `rewrite: { available, reason }` so the post page can say why the
action cannot start without exposing provider details. The run is titled "Rewrite: <post>" (kind "Rewrite a post" in Activity).

## AI images

The AI writes a single post's whole image as an HTML page (`src/server/services/ai-pages.ts`, the library's `writePages`, `docs/ai.md` "AI pages",
`docs/design.md` "AI pages"). A post with a chart, a portrait or a row of pictures, a carousel and a story keep the look's design.

- **By default.** Draft with AI takes `design: "page" | "look" | "ai"` in its brief (`draftBriefSchema`; the sheet's Images choice: Made by AI, the
  default, or The look's designs). With `page` each post is drawn by the look at once and a `write-pages` job follows; without a saved logo it is not queued.
- **Asking.** `POST /api/batches/:id/pages` (admin, editor) takes `{ postIds? }` and answers `202 { queued, alreadyQueued, activityId }`: Make images
  with AI on a batch, Make an AI image, Make another or Try again on a post. `409` when no provider is ticked for drafting, no budget is set, no post can
  have one, or the brand has no logo. The job stops before any AI call when the page renderer is not running.
- **What is kept.** `posts.aiPage`: the page, a hash of the words and picture it was written for, whether it is in use, its idea, and why the last try
  gave none. The `render-post` job draws a page in use in the page renderer (`services/page-draw.ts`) and measures it again each time; one that no
  longer passes gives way to the look's design with a warning ("the AI's image was not used"). A new page takes an approval back.
- **Editing.** Other words or another picture put the page out of use and queue a new one (only when the AI can run). Choosing another design of the
  look puts it aside. A post changed while its page is written keeps none of it.
- **Switching.** `POST /api/posts/:id/page/switch` `{ on }` (admin, editor) switches between the AI image and the look's design and draws the post
  again; an approval is taken back. `409` when there is no page, or it was made for other words.
- **What people see.** `GET /api/posts/:id` and a batch's post summaries carry `aiPage: { state, reasons, idea, savedAt } | null`, `state` being `on`,
  `off`, `stale`, `failed` or `refused`. The page itself is never sent to a browser.

## The AI designer

The AI composes each single post's design in the look's own composition schema; the engine validates it, checks it and draws it
(`src/server/services/ai-design.ts`, the library's `designBatch`, `docs/ai.md` "The AI designer", `docs/design.md` "A post's own design").

- **Draft with AI** with `design: "ai"` in its brief (the API only; the sheet offers AI images instead, above): the drafted batch is designed before the job ends; its result carries `aiDesign: { designed, of }`.
- **Redesign with AI** (the API only): `POST /api/batches/:id/redesign` (admin, editor) takes `{ postIds? }` and queues `redesign-batch` (`202 { queued,
  alreadyQueued, activityId }`); `409` when no provider is ticked for drafting, no budget is set, the batch has no single post the look
  draws, or the company's saved brand has no logo yet (the job checks that again before it starts). For each post the job copies its vault photos next to the run, has the engine probe its picture (a small thumbnail and its edge
  colour, `probePicture`), and asks the AI; the AI's design is checked by the engine's validator and by a trial render of the post with it
  (`renderDesignBlock` with `strictOwn`), with one repair round. A design that passes is saved through the same edit as a person's
  (`patchPost`: the batch checks, an approval taken back, the images made again); a post the AI could not design well keeps the look's
  design, and the run's result lists it with the reason. Every call goes through the AI service (budget, `ai_calls`, cost per call).
- **Two designs per post**: the design a post had before (the look's, or the AI's) is kept on the post (`posts.designAlt`: `{ design, media,
  warnings, savedAt }`), its images copied under keys of their own (`<companyId>/renders/.../alt-<random>-...`) so a later render never overwrites them.
  `POST /api/posts/:id/design/switch` (admin, editor) switches to it: the words stay as they are now, the other design's images are used when
  the words are the same as when they were made (else the post is drawn again), the design it leaves becomes the other one, and an approval is
  taken back as for every edit. `GET /api/posts/:id` carries `aiDesigned`, `ownDesignUsed` (false when a check refused the post's own design
  and the look's design drew it; the warning starts "the post's own design was not used") and `otherDesign: { aiDesigned, media, savedAt }`;
  a batch's post summaries carry `aiDesigned`, `ownDesignUsed` and `hasOtherDesign`. The post page shows both designs side by side with the
  switch; post cards show an "AI-designed" tag (or "AI design not used").
- **Edit this post's design** (`/batches/:id/posts/:postId/design`, `pages/batches/PostDesignPage.tsx`) opens the post's own design in the
  design editor (layers, canvas, properties, the art layer's own pane): `GET /api/posts/:id/own-design` (the catalogue, the look's settings and
  the design to start from), `POST /api/posts/:id/own-design/check` `{ definition }` (the engine's problems), `POST /api/posts/:id/own-design/preview`
  `{ definition }` (the real picture of this post with its words and picture, every check, and the rectangle of each element; drawn in its turn of the render queue, class `preview`, 503 when it is full, 409 while the saved brand has no logo, as `POST /api/posts/preview-design`) and
  `PUT /api/posts/:id/own-design` `{ definition }` (saves it; the post is drawn again; a post that had the look's design keeps it to switch back to).
- **Rendering**: when the look in use no longer takes a post's own design, or a check of the finished page refuses it, the render job still
  makes the post's images, with the look's design, and adds a design warning naming the reason (`OWN_DESIGN_NOT_USED`). Approval rules are unchanged.

## AI suggestions

Suggestions a person reviews; nothing is saved by these routes (`src/server/routes/suggest.ts`):

- `GET /api/suggest` (admin, editor): `{ available, reason }`, whether suggestions can run now and, if not, why in words for the page.
- `POST /api/suggest/brand-from-site` (admin) takes `{ website, name? }` (the address as typed, up to 300 characters; a bare host gets `https://`; `name`, which the guided setup sends, is accepted and not used) and
  answers `{ descriptor?, tagline?, voice?, visualDirection?, colours?: { primary?, accent? }, source: { url } }`. The home page is read
  on the server by the AI library's safe page reader (public http(s) only, no private, loopback or link-local address, every redirect
  checked again, the connection pinned to the checked address, 1 MB and 15 seconds); the library's `brand-site` prompt treats the page
  as data, and the answer is checked by the library's schema and again by strict shapes here (lengths 200, 120, 900, 900; colours
  `#RRGGBB` found on the page). `422` when the address is not public or the page cannot be read, with the reason.
- `POST /api/suggest/site-colours` (admin) takes `{ website }` and answers `{ colours: ['#RRGGBB', ...], source: { url } }`: the colours
  the home page names (its theme colour first, then the chromatic colours of its own CSS, at most eight), read with the same safe page
  reader and no AI at all (no provider, no budget, no `ai_calls` row). The guided setup offers them on the brand step to a company with no
  AI key yet. `422` when the address is not public or the page cannot be read; counted by the same rate limit as the AI suggestions;
  audited `suggest.site_colours` (the host and how many colours, no page text).
- `POST /api/suggest/picture-description` (admin, editor) takes `{ vaultItemId }` (a photo or screen with a file) as JSON, or a picture
  as multipart (`file`, optional `title` and `role`), for the upload page before the item exists. It answers
  `{ title?, description, tags?, peopleVisible }`. The type is read from the bytes; over 5 MB is `413` (the upload page scales pictures
  down first). `peopleVisible` is a hint shown to the person and never sets "People can be recognised" or consent.

The two AI suggestions use the provider ticked for drafting, answer `409` with the reason before anything is fetched or sent when there is none, no
budget is set or the budget is used up, save one `ai_calls` row per call with the person who asked (a page read is a `fetch` row),
write `ai.suggest_brand_from_site` or `ai.describe_picture` to the audit log (no page text, no picture), and answer `503` when the
AI's answer could not be used after one retry, or with the kind of refusal (no credit, a refused key, a rate limit, an unknown
model, the provider down) when the provider refused the call; the provider's own text stays in the server log. They never answer `502`: a proxy in front of the app may replace an origin `502` with its own page, and the reason with it. In the web app, Brand and look, Voice and spelling has "Suggest from website"
(`components/suggest/BrandSiteSuggest.tsx`), and the upload page has "Describe with AI" on each picture and "Describe all with AI"
(`components/suggest/PictureSuggest.tsx`); a used suggestion fills the editable field and is marked as the AI's.

## AI

The app never imports `@qerr/ai` directly. `src/server/ai.ts` is the seam: if the `@qerr/ai` workspace package is installed
it is loaded and its `createAI({ providers, search, budget, log })` must return `{ draftBatch, research, rewrite, analyseReference, suggestBrandFromSite, describePicture, findOccasions, designBatch }`
(and the module's `occasionsFor`, the calendar, is loaded with `loadOccasions()`)
(the input and result types are in `ai.ts`). The library is an ordinary dependency of the app. Providers (Anthropic or OpenAI-compatible), the search provider and the
monthly budget are set by an admin under AI and search (a provider's prices per million tokens too, which the budget needs to see its cost); their keys are encrypted at rest and only the last four
characters are ever shown.

## Known limits

- Local storage is for development; production uses an S3 bucket set in the staff panel. Private files are copied to the public prefix only when sent.
- Single instance. Rate-limit buckets and the channel-list cache are in memory and clear on restart.
- Buffer's API is not fully documented. The post delete mutation (`deletePost`) and the `draft` status filter are
  assumptions that have only run against a fake Buffer (see `docs/buffer-api-notes.md`); try them with one real draft
  before relying on them.
- Posts are published to a network only through Buffer; the app does not talk to Instagram, LinkedIn, Facebook or X.
- Chrome or Chromium is needed on the machine that runs the server, and rendering is one post at a time (a batch of seven takes
  about a minute on a laptop).
- Without ZeptoMail or SMTP, invite links are shown to the owner or admin to copy rather than emailed, and a forgotten password
  is reset only with a link an owner or admin makes on the team page, which is refused for someone who also belongs to another
  company.
- Deleting a post from Buffer removes it there and marks the delivery deleted; a live send after a delete asks for the
  drafts to be sent again first.

Every AI call is saved in `ai_calls`; month-to-date spend on the AI settings page is the sum of this month's costs. `draft-batch`
makes a real batch in `draft` state (`Batch.aiDraft` holds the drafter's notes and shows the "AI draft" badge): the posts
carry their vault sources and the AI's warnings, and vault photos are rendered by copying the file from the bucket. The batch's
AI-draft note says in plain sight when fewer than half the posts carry a picture (`aiDraft.pictures`), and whether to confirm more
photos in Pictures or to add the photos that are already there. Its Details list the occasions the batch was planned around and the
posts that took each (`aiDraft.seasonal`), and what the drafting tools searched (`aiDraft.tools`; each tool call and web search is an
`ai_calls` row). A fact the AI took from a web search while drafting is saved as an unconfirmed vault item tagged
`found-while-drafting` with its source, the post cites it and carries "Uses a fact found on the web: confirm it in Facts first", and
approval refuses the post until a person confirms the fact. If the
AI fails, the budget is used up or the answer is not valid, nothing is created and the audit log gets `ai.draft_batch.failed`.
Details: [../../docs/ai.md](../../docs/ai.md).

### The Looks pages (web)

`/templates/advanced` has three tabs, **Looks**, **Series** (`/templates/advanced/series`) and **Inspiration** (`/templates/advanced/inspiration`).
Series sits in Looks because a series is drawn by the look in use: its list shows each series with a one-line summary ("Statement · weekly
on Tuesdays · next Tip #15"), an On switch (only switched-on series are planned into AI drafts), a flag when its designs belong to another
look or the look cannot draw it, and Edit and Delete; Add and Edit open a side panel of visual choices (kind, the look's designs, how often,
which day), the mark with a live "Reads: Tip #15", and Fine-tune for where the mark goes and the first number. When the look in use cannot be read the
tab points to Looks. Looks shows "In use" (the active look), "Looks we ship" (**Use this look**, with a confirm saying new images use it and
posts already made keep theirs, and **Customise**, which duplicates into the brand and opens the copy; while a look is in use each sample picture
has a small **+** and its enlarged view **Add to my look**) and "Your looks" (**New look**: a dialog with the name, its derived address and the
start, **Blank** or **From a look**; the new look opens on its page; status Draft,
Ready or Needs attention with the first problem, origin, last changed; Open, Use when Ready, and a menu with Duplicate and Delete, whose
refusal while active shows the server's reason). `/templates/advanced/:slug` is a wide page, crumbs `Templates / Advanced / <name>`, with the name
editable in the header, a status chip, Save (with "You have changes that are not saved" and the unsaved guard), **Publish** (a dialog listing the
check of every design, with a link to each failing design) and, when Ready and not active, **Use this look**. A look that is ACTIVE can be
edited: the page says that saved changes reach posts drawn from then on while images already made stay as they are, shows Publish when
the edits have not been checked, and **Duplicate** still offers a copy to try changes on.
Tabs: **Settings** (drawn from `lookCatalogue().sections`, so a setting the engine adds appears without UI work: Dials, Typefaces, Type,
Page, Colour, Devices, Pictures, Logo; numbers show their range and an inline error, never clamped; server problems are mapped to the control
by path), **Designs** (per kind: reorder, On/Off, status, Edit, which opens the design editor, Duplicate within this look, Remove, **Add to my look** while
another look is in use, "Add a design": a blank one ("Start blank") or one from any shipped or own look, at most three per kind) and **Check** (the stored gate records; "Run the checks" draws every design with sample, stress and minimal copy and shows what each check said). `/templates/advanced/:slug/designs/:id` is the design editor (see "The design editor" above).
`/templates/advanced/add-design?source=<ref>&kind=<kind>&index=<n>` is **Add a design** (crumbs `Templates / Advanced / Add a design`), reached from
any "Add to my look" (also in the enlarged sample pictures of a look's own page while another look is in use): the design as its own look draws
it beside the same design in the look in use (both through `/preview-design`), a plain line saying it takes that look's fonts, colours and type,
a choice of the design to replace when the kind is full, and for a shipped look in use the sentence "Clean is a shipped look, so we'll make your
own copy, 'Clean (yours)', add the design to it and use it from now on" with **Make the copy and use it** and **Make the copy only**; a refusal
shows the checks' reasons.
Sample pictures: `useLookSamples` asks `POST /api/settings/looks/preview` (debounced, stale requests cancelled, cached by the hash the server
returns); while it answers 501 (no renderer connected) the strips show quiet placeholders named by kind and one line. The post editor reads `GET /api/looks/brief` when a look is active: kinds without an enabled design are not offered, the "Design"
choice lists the look's designs, and the field counters follow the chosen design's budgets (`editor/look-brief.ts`). Each design in the brief
also says which of the headline's marks it draws (`marks: { pills, icons }`), so the headline offers Pill and Icon only where a design of the
kind draws them. `GET /api/looks/designs/:kind` (any signed-in person) draws each design of a kind of the active look with sample copy, one
Chrome run in the render queue's `preview` class, cached like the samples; `{ ref: null, designs: [] }` with no look and 501 without a
renderer, when the Design cards are named instead. The browser keeps each kind's answer for the session (`editor/use-design-samples.ts`)
until the brand changes: every brand save, logo or font upload calls the app info's `reload` (`web/src/app-info.tsx`), which forgets the
pictures drawn with the brand as it was (`forgetBrandPictures` in `web/src/lib/company-caches.ts`: these, the look samples and the
swatches), so a "no logo yet" notice does not outlive the upload; a switch of company forgets them too. Logic that needs no
browser is in `web/src/pages/settings/looks/look-model.ts` (the look pages' folder keeps its old name) (specs `src/web-look-model.spec.ts`, `web-look-brief.spec.ts`,
`web-inspiration-fit.spec.ts`, `web-nav.spec.ts`).
