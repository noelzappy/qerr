# Qerr

Qerr is a social posting tool for companies that post every month. Several companies share one deployment. Each company
keeps a vault of confirmed facts and pictures, sets its brand, and brings its own AI provider key and its own
[Buffer](https://buffer.com) accounts. The AI drafts a month of posts from the vault in the brand's voice, Qerr draws each
post's image in the brand's look, people review and approve every post, and the approved posts go to Buffer as drafts
first, then live.

No code is needed to set up a brand: the name, logos, colours, fonts, voice and visual direction are set in the app, and
a guided setup takes a new company from its website to its first batch.

Licence: MIT, see [LICENSE](LICENSE).

## Features

- **Guided setup.** The AI provider and a monthly budget, the brand (filled in from the website by the AI, or the website's
  colours read without AI), the templates (drafted from the website by the AI, or a look picked by hand), the channels, the
  occasions, a first fact and picture, and the first batch.
- **Library.** Facts and Pictures: the vault the AI may write from. The AI can describe uploaded pictures; a person
  confirms each picture before the AI may use it.
- **Batches.** Batches of posts, drafted by the AI or imported from a batch file. Each post goes through four steps: Write,
  Review, Send drafts to Buffer, Go live. In the editor a person picks the kind of post (statement, figure, list, quote,
  photo, event, offer, or one of the brand's named series) and its design, styles headline words and sets a picture's focus.
  The Publish tab shows every planned post on a calendar or a list, per channel, and the sends to Buffer.
- **Rendered images.** Every post is drawn by a look, as one page or a carousel of pages, and checked before it is kept:
  contrast on the real pixels, enlargement, text that fits, exact pixel size. A look can draw charts from a post's numbers,
  a device round a screenshot and a quote with a portrait.
- **Templates.** The set of designs a company draws with (its look): one of eleven shipped looks (below), a set the AI
  drafts from the company's website (each design is kept only when it passes every check), or a look imported from a
  template pack. Its In use tab shows the look in use with a sample of each design and its usage rule; its Library tab lists
  the template packs and the company's imports. Owners and admins try, import and update looks, tweak colours, typeface and
  which designs are on, and can open Advanced for the visual design editor.
- **Series and Inspiration.** Named recurring formats that AI drafts plan into each batch, and design references the AI
  turns into style briefs (Templates, Advanced).
- **Calendar.** The company's occasions: holidays of its country, its own days, and occasions found on the web.
- **Usage rules.** When and how often each fact, picture and design may be used, checked from drafting to sending.
- **Activity.** The background work: AI drafts, template drafts, renders, sends.
- **Settings.** Brand and look, the team, Buffer accounts and channels, AI providers with a monthly budget, activity and
  the audit log.
- **Several Buffer accounts.** Each network is routed to one Buffer account and channel. Instagram, LinkedIn, Facebook and
  X are supported.

Qerr is not a free-form design tool: every page is drawn from data the engine checks, never from markup or CSS. It talks
only to Buffer, never to the networks directly, and only creates, lists and deletes the posts it made.

### Looks

| Look | What it looks like |
| --- | --- |
| Clean (the default) | Plain and confident: the brand's own font, two-tone headlines, the logo top left and the web address top right. |
| Soft | Calm and rounded: one sans in medium weights, pale tints of the brand colour, rounded panels, pills and circles. |
| Bloom | Warm and organic: cream paper, arch and oval windows, big circles and a soft serif with italic emphasis. |
| Retail | A high-street campaign: heavy type, colour as a field, pictures breaking out of frames, stickers and hard shadows. |
| Swiss | An international-style poster: a visible grid, big grotesque type, one accent and nothing decorative. |
| Ledger | A neobank: deep grounds with a soft glow, big figures, change pills, white cards, phone screens and charts. |
| Loud | A community app: heavy condensed capitals on saturated colour, words in pills, round stickers, taped-on photos. |
| Studio | A product studio's feed: a tight bold grotesk on red, black or cream, numbered rows on thin rules. |
| Roast | A neighbourhood café: cream and espresso grounds, a soft serif, menu boards with dotted leaders, a stamp card. |
| Plate | A restaurant after dark: near-black grounds, full-bleed food pictures, a fine serif, menus with dotted leaders. |
| Guide | A city what's-on guide: a bright field, huge condensed capitals, round pictures, event posters on full photos. |

A newly saved brand starts on Clean. See "The post template" and "Looks as data: the schema" in [docs/design.md](docs/design.md).

### Template packs

A template pack is a set of looks, with the rules for their designs and the fonts and pictures they draw, that every company
can browse in Templates, try with its own brand and import. A pack is data: it carries no brand values (a company's own
colours, logo and name are always its own), every look in it is checked like any other, its fonts are OFL and its pictures
licensed, each with its source recorded. Qerr staff publish packs in the staff app; the company app seeds one more, the
starter pack, from the shipped looks. Packs live in the database and storage, not in `brands/`. A published version never
changes: an imported look is a draft of the company's own, published through the same checks, and a newer version is
applied only when an owner or admin asks for it (an edited look gets the new version as a new look beside it). See "Packs"
in [docs/design.md](docs/design.md).

## Quick start

### Docker Compose

[deploy/docker-compose.yml](deploy/docker-compose.yml) runs three containers from the repository's [Dockerfile](Dockerfile):
`app` (the company app, port 3000), `staff` (the staff app, port 3001) and `postgres` (16, with a named volume). No host
port is published: put both apps behind your HTTPS reverse proxy, each on its own address. The `app` container migrates
the database before it starts. [deploy/README.md](deploy/README.md) walks through a deployment on Dokploy: environment
variables, domains, the first login, seeding, backups, updates and Chromium's sandbox.

In short:

1. Generate `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `STAFF_AUTH_SECRET` and `APP_ENCRYPTION_KEY`
   (`openssl rand -base64 32` each). Keep a copy of `APP_ENCRYPTION_KEY` off the server: without it the stored keys cannot
   be read.
2. Set them in the platform's environment with `APP_URL`, `STAFF_URL` and mail
   (`ZEPTOMAIL_API_KEY` and `MAIL_FROM`, or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`), then deploy.
   Without mail, nobody can sign up.
3. In the `staff` container, from `/srv/qerr`, make a staff account
   (`npm run create-staff --workspace @qerr/staff -- --email <you> --name "<name>"`) and sign in at `STAFF_URL`. The first
   staff account is a staff admin; later ones are members until a staff admin makes them admins on the Staff page (or
   `set-staff-role` does).
4. In the staff app, open Storage and enter the bucket (endpoint, region, bucket, public base URL, public prefix, access key
   id and secret key), save, and test the connection. Until then a production server answers every upload, render and send
   with "Storage is not set up yet".
5. Sign up in the company app, create a company and approve it in the staff app (or turn the waitlist off there first).
   Then follow the guided setup.

### Local development

You need Node.js 22.18 or newer, Postgres 16, and Google Chrome or Chromium (set `CHROME_PATH` if neither is in the usual
place). From the repository root:

```sh
npm install                                        # every workspace
docker run -d --name qerr-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5432:5432 postgres:16
docker exec qerr-pg createdb -U postgres qerr      # wait a few seconds after starting the container

cd apps/web
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/qerr
export APP_URL=http://localhost:3000
export BETTER_AUTH_SECRET=$(openssl rand -hex 24)
export APP_ENCRYPTION_KEY=$(openssl rand -base64 32)   # keep it: stored keys cannot be read without it
npm run build && npm run migrate && npm start      # or `npm run dev` with `npm run dev:web` for Vite
```

Start from an empty database. There is no `.env` loader: the variables must be in the process environment.

With `NODE_ENV` unset, `APP_URL` on `localhost` and no mail set up, the app prints every email it would send (sign-up,
invites, password resets) on its console instead of sending it. Then:

1. Open `http://localhost:3000/signup`, enter a name and an email, and open the link from the console to choose a
   password. Sign in and create a company (`/companies/new`).
2. Start the staff app (below), make a staff account, sign in at `http://localhost:3001` and approve the company, or turn
   the waitlist off there before you create it.
3. Back in the company app, the guided setup starts: AI (a provider, a monthly budget and an optional search key), the brand
   (with its logo and colours), templates (drafted from the website by the AI, or a look picked by hand), channels (a Buffer
   account and a route per network), occasions, a first fact and picture, and the first batch. Everything stays editable later.

People belong to companies as owner, admin or editor, and work in one company at a time. A new company waits on the
waitlist until Qerr staff approve it, unless the waitlist is off; teammates join by invitation.

[apps/web/README.md](apps/web/README.md) has every command, the mail catcher set-up, the pages and the routes.

## The staff app

Qerr staff work in a separate app, `apps/staff` (`@qerr/staff`), on its own address (`STAFF_URL`, port 3001 by default).
It shares the database with the company app and nothing else: staff accounts, sessions, secret (`STAFF_AUTH_SECRET`) and
cookie are its own. A company account cannot sign in there, and a staff session is not accepted in the company app. There
is no sign-up; staff accounts are made on the server, and the password is typed at the prompt or piped in, never put on
the command line:

```sh
npm run create-staff --workspace @qerr/staff -- --email ops@example.com --name "Ops person"   # after npm run build
npm run disable-staff --workspace @qerr/staff -- --email ops@example.com                      # ends its sessions; --enable undoes it
npm run set-staff-role --workspace @qerr/staff -- --email ops@example.com --role admin         # or --role member
```

A staff account is a staff admin or a member. The first one made is an admin, later ones are members. Only an admin changes
the storage settings and staff accounts; the last enabled admin can be neither made a member nor disabled.

Its Companies page lists the companies waiting for approval, then the others. Staff approve or decline a waiting company
(which emails its owners), disable or re-enable a company, and turn the platform's waitlist on or off. Every action is
written to the staff audit log and to the company's own audit log. Disabling a company leaves its posts in Buffer as they
are and refuses its requests and jobs from then on.

Its Template packs page publishes template packs: a staff member uploads a pack file, the staff app checks it as the
company app will and draws every design over the fictional demo brand with sample, stress and short words (in the
background, one Chrome at a time, with a progress bar on the page), then publishes it as a new version once everything passed. A new pack starts hidden until staff list it. See
"Publishing a pack" in [deploy/README.md](deploy/README.md).

Its Storage page sets the deployment's storage, once, for both apps (a staff admin saves and tests it; a member sees it
read-only): an S3-compatible bucket (endpoint, region, bucket,
path-style addressing, public base URL, public prefix, access key id and secret key). The keys are stored encrypted with
`APP_ENCRYPTION_KEY` and shown afterwards only by their last four characters; leaving them empty on a later save keeps the
saved ones. The public prefix must end with `/` and must not start with `packs/`, `_probe/` or a company id. "Test the
connection" writes, reads back and deletes one file under `_probe/`. Each save and test is written to the staff audit log
(who, and which fields changed, never a value). The company app follows a save within a few seconds.

Its Staff page lists the staff accounts (name, email, role, enabled or disabled). A staff admin makes an account an admin
or a member and disables or enables it, as the `set-staff-role` and `disable-staff` commands do on the server; a member
sees the list read-only. Disabling ends the account's sessions at once; nobody can disable their own account, and the last
enabled admin is never made a member or disabled. Each change is written to the staff audit log. Accounts are still made
only on the server, with `create-staff`.

To run it locally, after the company app has migrated the database:

```sh
cd apps/staff
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/qerr
export STAFF_URL=http://localhost:3001 APP_URL=http://localhost:3000
export STAFF_AUTH_SECRET=$(openssl rand -hex 24)
export BETTER_AUTH_SECRET=<the company app's secret>   # read only to refuse an equal STAFF_AUTH_SECRET
export APP_ENCRYPTION_KEY=<the company app's key>      # the same key: both apps read the storage keys staff save
npm run build && npm start
```

It never migrates the database. It refuses to start when the migrations are not applied, when `STAFF_AUTH_SECRET` equals
`BETTER_AUTH_SECRET`, or when `STAFF_URL` is the company app's origin.

## Configuration

The apps are configured by environment variables, read once at start. A missing or invalid value stops the server with a
message that names the variable, never its value. The main ones:

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. The app and its pg-boss jobs share the database. |
| `APP_URL` | The company app's public address, for links in emails and the origin check. |
| `BETTER_AUTH_SECRET` | The company app's session secret. |
| `APP_ENCRYPTION_KEY` | 32 random bytes, base64. Encrypts the stored Buffer and AI keys and the storage keys. Rotation: `APP_ENCRYPTION_KEY_VERSION` and `APP_ENCRYPTION_KEY_OLD`. Both apps need the same values. |
| `CHROME_PATH` | The Chrome or Chromium binary the engine renders with (both apps: the staff app draws template pack previews). |
| `RENDERER_SOCKET` | The socket of the renderer, the separate process that draws the images the AI writes as web pages (set by the compose file). |
| `RENDER_CONCURRENCY` | How many images are drawn at once, 1 to 16, default 1. Each render runs its own Chrome (300 to 500 MB). |
| `RENDER_QUEUE_MAX`, `RENDER_QUEUE_MAX_PER_COMPANY` | How many previews may wait for a render, in all and per company, before the app answers "busy". |
| `QERR_APP_NAME` | The app's name in titles, emails and the sign-in page. Default `Qerr`. A host's own `APP_NAME` is ignored. |
| `ZEPTOMAIL_API_KEY`, `MAIL_FROM` or `SMTP_*` | Mail for sign-up, the waitlist, invites and password resets. Without it nobody can sign up. |
| `STAFF_URL`, `STAFF_AUTH_SECRET` | The staff app only: its public address (another origin than `APP_URL`) and its own session secret, never the same as `BETTER_AUTH_SECRET`. The staff app also needs the company app's `APP_ENCRYPTION_KEY` (and `APP_ENCRYPTION_KEY_VERSION`, `APP_ENCRYPTION_KEY_OLD` when set). |
| Storage | Not an environment variable: a staff admin sets it once in the staff panel, Storage (an S3-compatible bucket: endpoint, region, bucket, public base URL, public prefix, access key id and secret key, stored encrypted). With nothing saved, development and tests use the folder `apps/web/.data/storage` and production refuses every storage call with "Storage is not set up yet". |
| `BRAND_DIR` | The engine's command-line tools and tests only. Default `brands/demo`. The apps never read it. |

The full list, including rate limits, proxies and seeding, is in "Environment variables" in
[apps/web/README.md](apps/web/README.md).

**Keys are not environment variables.** Buffer keys (one per Buffer account) and AI and search provider keys are entered by
an owner or admin in Settings and stored encrypted with `APP_ENCRYPTION_KEY`. The app shows only their last four
characters and never returns them to the browser, logs them or puts them in a job payload. One company can be seeded with
its keys once through `SEED_SECRETS_B64` and the seed command's `--secrets` (section 4a of
[deploy/README.md](deploy/README.md)); remove the variable straight after. Buffer keys expire, so expect to replace them in
Settings, Channels.

## The brand and the design references

Each company sets its brand in Settings, Brand and look: identity, logos, colours (with contrast checks), fonts, voice and
visual direction. Every value passes the engine's `validateBrand` before it is saved. The app writes each company's saved
brand out as a pack under `state/brands/<companyId>/` and hands it to the engine and the AI on every call, so one company
never draws with another's brand. Until a company saves a brand it draws with the fictional demo pack, `brands/demo`.
Post images are refused until the logos are uploaded; the look samples are drawn without a logo until then. See "The brand" in [apps/web/README.md](apps/web/README.md).

Design references (Templates, Advanced, Inspiration) are pictures the team likes. The drafting model writes a style brief for
each, and the briefs that are on guide every draft. They are taste, not facts. See "Design references" in
[docs/ai.md](docs/ai.md).

### Brand packs

A brand can also live in files: a folder under `brands/` with `brand.json`, two logos (`logos/logo-full.png`,
`logos/logo-mark.png`), and optionally `vault.json` and `prompts/<name>.md`. A pack reaches one company through Settings,
Brand and look, Advanced, "Import a brand pack", or on the server with:

```sh
npm run seed --workspace @qerr/web -- --company <slug> --pack brands/<name>   # keys only with --secrets
```

The repository ships seven fictional packs, with no real organisation, person, place or amount: `brands/demo` (Acme
Savings, the default and the pack every test uses), `brands/pennyhive`, `brands/tallyho`, `brands/northbeam`,
`brands/kettleworks`, `brands/saltandember` and `brands/outabout`. The demo brand's example batches are the two files in
[batches/](batches); each other pack has its own in its `batches/` folder. Some use photos that are not committed and must
be added to `packages/engine/design/assets/photos/` (recorded in its `CREDITS.md`) before they render.

To start a pack of your own, copy `brands/demo`, delete its `make-assets.ts`, and edit `brand.json` and the logos. The
brand file's fields are in "The brand file" in [docs/design.md](docs/design.md). Keep a real brand's pack in a private
repository: `npm run export-public` makes a public copy of the repository with only the fictional packs.

## How it works

```
 vault (facts, figures, pictures)          design references
        |                                          |
        v                                          v
   draft-batch job: the AI writes a batch from the vault        (or: import a batch file)
        |
        v
   render-post job: the engine draws each post with Chrome and checks it  -> private storage
        |
        v
   review: people edit, re-render and approve each post
        |
        v
   plan: one row per post and channel, with the account and what will happen
        |
        v
   send-batch job, drafts: media copied to the public prefix and checked, then sent to Buffer as drafts
        |                  (you review the drafts in Buffer)
        v
   send-batch job, live: posts whose draft is in Buffer are sent live
        |
        v
   refresh-delivery job (and every 15 minutes): reads each account's posts and reconciles them
```

Roles are checked on the server: an editor works on the vault, batches, review, approval and drafts; sending live and
deleting from Buffer is for an admin or the person who made the batch. Every change goes into the audit log.

## Safety model

- **Approved posts only, drafts first.** A post goes live only from its draft in Buffer, unless the company's
  `allowDirectLive` setting is on (off by default; no page turns it on). Changing an approved post takes its approval away.
- **The plan is confirmed.** A send names the plan it was confirmed against. If anything changed since, nothing is sent.
- **Media checks.** A post is sent only when every file is in the public prefix and its URL answers with an image or
  video type.
- **Duplicate protection.** Each post and channel has a delivery with a hash of what was sent. The same post is not sent
  twice; a changed post is refused until the old one is deleted from Buffer.
- **No route, no send.** A post goes only through the Buffer account its network is routed to, never another.
- **No automatic retry after an uncertain answer.** A timeout, network error or unclear answer records the delivery as
  `unknown` and stops the run. Refresh the status and look in Buffer before anything else.
- **Rate limits.** Requests go one at a time, with a window per Buffer account, and a 429 waits for `Retry-After`.
- **Untrusted text.** AI output, fetched pages and batch values are validated and escaped, and pages render in a
  locked-down Chrome page. See "Untrusted text" in [docs/design.md](docs/design.md) and "Safety rules" in
  [docs/ai.md](docs/ai.md).
- **Secrets and storage.** Keys are encrypted at rest and masked in errors and logs. Private files live under keys that
  start with the company's id; only files about to be sent are copied to `<public prefix><companyId>/`. Storage and its keys are
  entered once in the staff panel and stored encrypted. The app never changes the bucket's policy or ACLs.

[AGENTS.md](AGENTS.md) has the rules for anyone who changes or runs Qerr.

## Usage rules and the company calendar

Every fact, every vault picture and every design of a company's own look has a usage rule: when it may be used (any time,
between two dates, or only for chosen occasions), how many times, how many days apart, and on which networks. A picture's
rule also says where it may be drawn and may tie it to topics. A new fact or picture can be used any time, at most once
every 30 days.

Occasions come from the company calendar (`/calendar`): the country's holidays, the company's own days and occasions found
on the web. A post can name the occasion it is for.

The rules are checked with no override at five points: what the AI is offered, each drafted post, approval, render and
before every send. Uses are counted from the posts, never stored. Change a rule in the app, never in the database.

Details: "Usage rules" and "The company calendar" in [apps/web/README.md](apps/web/README.md), and "Usage rules" in
[docs/ai.md](docs/ai.md).

## Tests

```sh
npm test                 # the engine, AI and script tests, then the web app's and the staff app's
npm run test:engine      # node --test in packages/engine, one file at a time (one Chrome)
npm run test:ai          # node --test in packages/ai
npm run test:scripts     # node --test for scripts/
npm run test:web         # vitest in apps/web; needs Postgres
npm run test:staff       # vitest in apps/staff; the same Postgres
npm run typecheck        # the engine, the AI library, the web app and the staff app
```

The tests need no keys and no network: Buffer, the AI providers and the bucket are faked, and a network guard refuses any
connection that is not to this machine. The render tests need Chrome or Chromium and are skipped without it. The web and
staff tests need Postgres 16 on `127.0.0.1:55440`:

```sh
docker run -d -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55440:5432 postgres:16
```

See "Tests" in [apps/web/README.md](apps/web/README.md).

## Repository layout

An npm workspaces monorepo.

| Path | What it is |
| --- | --- |
| `apps/web/` (`@qerr/web`) | The company app: a Hono server, Postgres through Prisma, pg-boss jobs and a React client. See [apps/web/README.md](apps/web/README.md). |
| `apps/staff/` (`@qerr/staff`) | The staff app: a Hono server with its own accounts on the shared database, and a React client. |
| `packages/engine/` (`@qerr/engine`) | Batch validation, the Buffer client and push loop, storage, the design renderer and the shipped looks. No dependencies, no build step. |
| `packages/ai/` (`@qerr/ai`) | Drafting, research, rewriting, brand suggestions from a website, template-set drafting and design-reference analysis, with versioned prompts. Depends only on the engine. |
| `brands/` | Brand packs, one folder each. |
| `batches/` | Example batch files for the demo brand. |
| `deploy/`, `Dockerfile` | The container image and the Docker Compose set-up, with `deploy/check.sh` to try it end to end. |
| `docs/` | The documentation. |
| `scripts/` | `export-public.ts` (`npm run export-public`) and the strict typecheck. |

At run time the app writes `state/brands/<companyId>/`, `out/` and, with local storage, `apps/web/.data/`. None of them is
in git.

## Documentation

- [apps/web/README.md](apps/web/README.md): the company app: install, commands, environment variables, the brand, seeding,
  roles, jobs, AI and known limits.
- [deploy/README.md](deploy/README.md): deploying with Docker Compose, with Dokploy as the example.
- [docs/design.md](docs/design.md): the images: the `post` template, looks as data, pictures, the checks and the photo rules.
- [docs/batch-format.md](docs/batch-format.md): every field of a batch.
- [docs/ai.md](docs/ai.md): the AI library: configuration, checks, safety rules, prompts and cost logging.
- [docs/buffer-api-notes.md](docs/buffer-api-notes.md): what Qerr relies on in Buffer's API, and what is unconfirmed.
- [docs/spec/web-app.md](docs/spec/web-app.md): the original design of the web app.
- [packages/engine/design/README.md](packages/engine/design/README.md): the stylesheets, fonts and asset folders.
- [AGENTS.md](AGENTS.md): rules for anyone, person or AI agent, who changes or runs this repository.
- [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
