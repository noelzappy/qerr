# Qerr

Qerr is an open-source social media desk for an organisation that posts every month. A small team keeps a vault of
confirmed facts and photos; the AI drafts a month of posts from it in the brand's voice; Qerr renders every image in the
brand's look; people review and approve each post; and the approved posts go to [Buffer](https://buffer.com), drafts
first. It works for any organisation without writing code: the brand, its logos, colours, voice and visual direction are
set in the admin panel, and the team can upload design references whose style the AI learns from.

Qerr is a web app (`apps/web`). Home, Create, Facts, Pictures, Publish, Activity and Settings, in light and dark:

- **Home** shows the week, what waits for approval, the setup steps and what goes out next.
- **Create** holds the batches. A batch is drafted by the AI or imported from a batch file; each post is written, reviewed,
  edited, given its image again if needed and approved one by one, in a four-step flow: Write, Review, Send drafts to Buffer,
  Go live. The post editor asks for two things only, the **Kind of post** (statement, figure, list, quote, photo, event,
  offer, or one of the brand's named series) and the **Design** (cards with a picture of each of the look's designs, or
  Automatic). Headline words are styled by selecting them and pressing Colour, Pill, Plain or Icon, and a picture's focus
  is set by clicking or dragging on the picture itself.
- **Facts** and **Pictures** hold what the AI may write from and the photos and screens posts may use. The AI can describe
  uploaded pictures ("Describe with AI", "Describe all with AI"); a person confirms each picture before the AI may use it.
- **Activity** lists what the app does in the background: AI drafts, images, sends to Buffer.
- **Publish** shows every planned post on a calendar or a list, per channel, and sends approved posts to Buffer.
- **Settings** covers:
  - Brand and look: identity, logos (or a simple logo drawn from the name), colours with a live preview and contrast
    checks, fonts, photo treatment and logo place, voice, visual direction, and the import of an existing brand pack.
  - Looks: how every kind of post is drawn (the eleven shipped looks listed under "Looks" below, or the brand's own
    copies, each design edited in a visual design editor), with two more tabs: Series, the brand's
    named recurring formats ("Tip of the week": a kind of post, the look's designs, a numbered mark, how often), which AI drafts
    plan into each batch, and Inspiration, pictures the AI describes as style briefs that guide every draft. With a look, a post
    may be a carousel of post pages (a cover, body pages and a closing page), one image per page. A newly saved brand starts on
    the Clean look.
  - The team, the Buffer accounts, the channels, the AI providers with a monthly budget, and the audit log.

Under it are two libraries with no dependencies, which the app imports:

- **The engine** (`packages/engine`, `@qerr/engine`). It renders finished, on-brand post images with headless Google
  Chrome or Chromium: every post is drawn by a look, as a single page or a carousel of pages with a PDF (see
  [docs/design.md](docs/design.md)). A look can also draw bar, line, area, donut and progress charts and sparklines from a post's
  numbers, a phone or tablet round a bare screenshot, a quote with one portrait, decorative letter swashes, up to five sizes
  of type on a page, words that cross a shape's edge on purpose, pattern backgrounds and, where the brand turns them on,
  emoji. Every image is checked before it is kept (contrast on the real pixels, enlargement, text that fits, pixel size).
  The engine also
  turns each approved post into one Buffer post per channel (Instagram, LinkedIn, Facebook and X) through Buffer's GraphQL
  API, with the duplicate guard, the media checks and the rate limits. The channels can belong to one Buffer account or
  to several.
- **The AI library** (`packages/ai`, `@qerr/ai`). It drafts, researches and rewrites from the vault only, and describes
  design references. It uses any Anthropic or OpenAI-compatible model. See [docs/ai.md](docs/ai.md).

The repository ships a fictional demo brand, Acme Savings (`brands/demo`), so a fresh install has a brand to show and
render with until an admin sets the real one, and six more invented brands, one per kind of business, to try the looks
with: Pennyhive (a savings-club app), Tallyho (a community app), Northbeam (a design studio), Kettleworks Coffee (a
café), Salt & Ember (a grill restaurant) and Outabout (a city what's-on guide). See "Brand packs" below.

Licence: MIT, see [LICENSE](LICENSE).

## Status: no post sent through the real Buffer API yet

Qerr has been tested against a fake Buffer and fake or local storage. Against the real Buffer API it has run once, a
read-only check on 22 Nov 2026: the account check's two queries (organisations, then channels), which confirmed the
endpoint, the bearer authentication, those two queries and that Buffer calls X `twitter`. No post, draft or other
mutation has been sent. Everything else it knows about Buffer (the mutations, field names, enum values) comes from
Buffer's public documentation and has not been confirmed on a live account. Read
[docs/buffer-api-notes.md](docs/buffer-api-notes.md) for what is confirmed and the full list of unverified points, and
follow "The first run against real Buffer" below before trusting it with a month of posts.

The routing across several Buffer accounts, sending to X and the copy of media to S3-compatible storage (Hetzner Object
Storage was the target) are tested against fakes only. **No post has been sent to a real Buffer account, and nothing
has run against a real Hetzner bucket yet.** The S3 signer is checked against AWS's published signing examples, which
proves the signature maths, not that Hetzner accepts it.

## What it is and is not

It is:

- A desk for one brand per deployment: a vault of facts and pictures, batches of posts, review and approval, a calendar.
- An image maker for the brand's posts: the words and pictures in, finished images out in the brand's look, checked by
  the engine (contrast, enlargement, text that does not fit, exact pixel size).
- A careful Buffer client: approved posts only, drafts before live, one Buffer post per post and channel, never sent
  twice by accident.

It is not:

- A free-form design tool. Every page is drawn from data the engine checks: a look's designs, edited in the
  admin panel from fixed lists of pieces and bounded settings, never as markup or CSS. The brand sets the colours, fonts
  and logos, and people choose the words, the picture and a few options.
- A general social media manager. It only creates, lists and deletes the posts it made, through Buffer. It never talks
  to Instagram, LinkedIn, Facebook or X directly.
- A media host for anyone else. Buffer takes media by public URL only, so the app copies the files of each post it sends
  to the public prefix of a bucket you own. It does not create or configure the bucket.
- A WhatsApp tool (WhatsApp is not a Buffer channel), and not wired to TikTok (Buffer supports it; Qerr knows Instagram,
  LinkedIn, Facebook and X).

Every post is drawn by a **look** (Settings, Looks): a post uses the `post` template, says what it is (`kind`: statement,
figure, list, quote, photo, event or offer) and the look decides how it is drawn, with its own fonts, grid, devices and checks.
A look is data (`brand.looks`, named by `style.direction` in the pack the app writes); the engine ships several, and a brand
may copy one and change it. **Clean** is the default: a newly saved brand starts on the shipped Clean look, there is always a
look in use, and a pack whose `brand.json` carries no look draws with Clean too. Every fictional pack carries a copy of the
shipped look it shows off, and until a brand is saved the app reports and draws that look. A brand has no layouts of its own.
See "The post template" and "Looks as data" in [docs/design.md](docs/design.md).

### Looks

Looks are the design system: every post is a `post` (or a carousel of them) drawn by a look, and there are no other templates.
The engine ships eleven looks, 123 designs in all. A brand picks one in the guided setup or in Settings, Looks, and may
copy it and change any design in the visual design editor.

| Look | Designs | What it looks like |
| --- | --- | --- |
| Clean (the default) | 9 | Plain and confident: the brand's own font, two-tone headlines, the logo top left and the web address top right, pictures that melt into the page. |
| Soft | 10 | Calm and rounded: one sans in medium weights, pale tints of the brand colour, rounded panels, pills and circles. |
| Bloom | 10 | Warm and organic: cream paper, arch and oval windows, big circles and a soft serif with italic emphasis. |
| Retail | 9 | A high-street campaign: heavy type, colour as a field, pictures breaking out of frames, stickers and hard shadows. |
| Swiss | 9 | An international-style poster: a grid you can feel, big grotesque type, one accent and nothing decorative. |
| Ledger | 12 | A neobank: deep grounds with a soft glow, big confident figures, change pills, white cards, phone screens and charts. |
| Loud | 13 | A community app: heavy condensed capitals on saturated colour, words in pills, round stickers, photos taped on at an angle. |
| Studio | 17 | A product studio's feed: a tight bold grotesk on red, black or cream, one coloured final word, numbered rows on thin rules. |
| Roast | 12 | A neighbourhood café: cream and espresso grounds, a friendly soft serif, menu boards with dotted leaders, a stamp card. |
| Plate | 10 | A restaurant after dark: near-black grounds, full-bleed food pictures, a fine serif with italics, menus with dotted leaders. |
| Guide | 10 | A city what's-on guide: a bright field, huge condensed capitals, a row of round pictures, event posters on full photos. |

## Quick start

### On a server: Docker Compose

`deploy/docker-compose.yml` runs three containers: `app` (the `Dockerfile` at the repository root: the web app, the staff
app, the engine, the AI library, the brand packs and Chromium, on Node 22), `staff` (the staff app, from the same image) and
`postgres` (16, with a named volume). The app migrates the database, then starts on port 3000 behind your HTTPS reverse
proxy; the staff app starts on port 3001, on an address of its own; the compose file publishes no host port.
[deploy/README.md](deploy/README.md) walks through it on Dokploy: the environment variables, the domain, the first
login, seeding, backups, updating and why Chromium runs without its sandbox.

The short version, on a host with Docker and a proxy:

1. Generate `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `STAFF_AUTH_SECRET` and `APP_ENCRYPTION_KEY` (`openssl rand -base64 32`
   each) and keep a copy of `APP_ENCRYPTION_KEY` outside the server: without it the stored keys cannot be read.
2. Set them with `APP_URL`, `STAFF_URL`, `STORAGE_DRIVER=s3`, the `S3_*` values and mail (`ZEPTOMAIL_API_KEY` and `MAIL_FROM`,
   or `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`) in the platform's environment, then deploy. Without
   mail, sign-up answers 503 and no first account can be made.
3. Make a staff account in the `staff` container, from `/srv/qerr` (`npm run create-staff --workspace @qerr/staff -- --email <you> --name "<name>"`,
   see "The staff app" below) and sign in to the staff app at `STAFF_URL`.
4. Sign up on the company app, create your company, approve it in the staff app (or turn the waitlist off there first), then
   sign in as an owner or admin of a company and follow the guided setup. Accounts belong to companies: a person is an owner, admin or editor of each company they are in, and works in one company at a time. People join by signing up (`/signup`: name and email), confirming their email by choosing a password from the link sent to them, signing in, and creating a company (`/companies/new`), which they own. A new company waits on the waitlist (`/waiting`) until Qerr staff approve it, unless the platform's `waitlist` setting is off; teammates join by invitation. Sign-up needs email (ZeptoMail or SMTP) to be set up.

### On your machine: local development

You need Node.js 22.18 or newer, Postgres 16 and Google Chrome or Chromium (set `CHROME_PATH` if neither is in the usual place).
From the repository root:

```sh
npm install                                        # every workspace
docker run -d --name qerr-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5432:5432 postgres:16
docker exec qerr-pg createdb -U postgres qerr      # or any empty database (wait a few seconds after the first line)

cd apps/web
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/qerr
export APP_URL=http://localhost:3000
export BETTER_AUTH_SECRET=$(openssl rand -hex 24)
export APP_ENCRYPTION_KEY=$(openssl rand -base64 32)   # keep it: stored keys cannot be read without it
export STORAGE_DRIVER=local
npm run build && npm run migrate && npm start      # or `npm run dev` with `npm run dev:web` for Vite
```

The app refuses to start on a database built by the migrations of a version from before companies (the baseline,
`0001_baseline`, was rewritten in place, so `npm run migrate` would apply nothing to it). Start from an empty database.

Accounts belong to companies: a person is an owner, admin or editor of each company they are in, and works in one company at a time. People join by signing up (`/signup`: name and email), confirming their email by choosing a password from the link sent to them, signing in, and creating a company (`/companies/new`), which they own. A new company waits on the waitlist (`/waiting`) until Qerr staff approve it, unless the platform's `waitlist` setting is off; teammates join by invitation. Sign-up needs email (ZeptoMail or SMTP) to be set up.

**The first account on your machine.** With `NODE_ENV` unset (it defaults to `development`), `APP_URL` on `localhost` and no mail
set up, the app prints every email it would send (sign-up, invites, password resets) on its console, with the link, instead of
sending it (the dev outbox; never in production or on any other address). To see real emails instead, run a local mail catcher such as
Mailpit (`docker run -d -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit`) and start the app with
`SMTP_HOST=127.0.0.1 SMTP_PORT=1025 MAIL_FROM=noreply@example.com`; its inbox is at `http://localhost:8025`. Then:

1. Open `http://localhost:3000/signup`, enter a name and an email, and open the link from the console (or the catcher) to choose a
   password. Sign in and create a company (`/companies/new`).
2. The company waits for approval. Start the staff app (below), make a staff account with `create-staff`, sign in at
   `http://localhost:3001` and approve the company, or turn the platform's waitlist off on the same page before you create it.
3. Back in the company app, the company opens and the guided setup starts.

Signed in as an owner or admin of a company whose brand was never saved, you land on the guided setup (`/setup`), one screen per step; the logo, channels and AI steps can be left for later:

1. Your brand: the name and the website (the AI offers the rest from the website once it is set up). Saving it starts the
   brand on the Clean look.
2. Your logo: upload it or draw a simple pair from the name, and pick the colours read from it.
3. Your look: one of the shipped looks.
4. Channels: add a Buffer account and run Check on it, then choose the account and channel for each network.
5. AI: a provider and a monthly budget, and optionally a web search key.
6. The first batch: draft it with AI, or start empty.

Home's setup steps lead back into it, and add the team's facts and invite the team. Everything stays editable in Settings
(Brand and look, Looks, Channels, AI and search). The two files in `batches/` are example batches for the demo brand.

The details, every command and the test set-up are in [apps/web/README.md](apps/web/README.md).

### The staff app

Qerr staff work in a separate app, `apps/staff` (`@qerr/staff`), on an address and port of their own (`STAFF_URL`, port 3001
by default). It shares the database with the company app and nothing else: staff accounts (`StaffUser`) and their sessions
are their own tables, signed with their own secret (`STAFF_AUTH_SECRET`) and kept in their own cookie (`qerr-staff.*`).
A company account cannot sign in there, a company session is not accepted there and a staff session is not accepted in the
company app. Of Better Auth's endpoints the staff app mounts only sign-in and sign-out (`POST /api/auth/sign-in/email`,
`/api/auth/sign-out`); every other `/api/auth/` path answers 404. The staff app has no sign-up: a staff account is made on the
server, and the password is typed at the prompt (nothing is shown) or piped in, never put on the command line:

```sh
npm run create-staff --workspace @qerr/staff -- --email ops@example.com --name "Ops person"   # after npm run build
npm run disable-staff --workspace @qerr/staff -- --email ops@example.com                      # ends its sessions; --enable undoes it
```

Its Companies page lists the companies waiting for approval first, then every other company (a waiting one is listed once), showing only what the owner
entered at sign-up (company name, website, owner name and email). Staff approve (waiting to active) or decline (waiting to
declined) a waiting company, which emails every owner, and disable (active to disabled) or re-enable (disabled to active)
one, each after a confirmation in the page; any other change answers 409. Disabling ends nothing in Buffer (posts already there stay), and the company's requests
and jobs are refused from then on. Every action is written to the staff audit log and to the company's own audit log
(as "Qerr staff"). The page also turns the platform's `waitlist` setting on or off. The routes are `GET /api/companies`
(`?status=waiting` for the queue), `POST /api/companies/:id/approve|decline|disable|enable` and
`GET`/`PUT /api/platform/waitlist`, for staff sessions only (401 otherwise). Locally, after the company app has migrated the
database:

```sh
cd apps/staff
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/qerr
export STAFF_URL=http://localhost:3001 APP_URL=http://localhost:3000
export STAFF_AUTH_SECRET=$(openssl rand -hex 24)
export BETTER_AUTH_SECRET=...                      # the company app's, read only to refuse an equal STAFF_AUTH_SECRET
npm run build && npm start
```

It never migrates the database (only `apps/web` does) and refuses to start when the migrations are not applied, when
`STAFF_AUTH_SECRET` equals `BETTER_AUTH_SECRET`, or when `STAFF_URL` is the company app's origin. It generates its Prisma
client from `apps/web/prisma/schema.prisma`.

## Configuration

The deployment is configured by environment variables, read once at start; a missing or invalid value stops the server
with a message that names the variable, never its value. The main ones:

| Variable | What it is |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. The app and its pg-boss jobs share the database. |
| `APP_URL` | The public address, for invite and reset links and the origin check. |
| `BETTER_AUTH_SECRET` | The session secret. |
| `APP_ENCRYPTION_KEY` | 32 random bytes, base64. Encrypts the stored Buffer and AI keys. Rotation: `APP_ENCRYPTION_KEY_VERSION` and `APP_ENCRYPTION_KEY_OLD`. |
| `STORAGE_DRIVER` and `S3_*` | `local` (a folder, for development and tests) or `s3` with `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_BASE_URL` and `S3_PREFIX` (default `public/`). |
| `CHROME_PATH` | The Chrome or Chromium binary the engine renders with. |
| `RENDER_CONCURRENCY` | How many images are drawn at the same time, 1 to 16, default 1. Each render runs its own Chrome (about 300 to 500 MB of memory), so raise it only on a server with the memory. Renders beyond it wait their turn in one queue, company by company, so one company's large batch cannot hold another's renders: post renders wait in the database's job queue (each company's taken that many at a time), previews in memory. |
| `RENDER_QUEUE_MAX` | How many previews may wait for a free render, 0 to 10000, default 50. One more is answered at once with "busy, try again" (HTTP 503), so a burst of traffic cannot pile up on the server. Post renders are never refused. |
| `RENDER_QUEUE_MAX_PER_COMPANY` | How many of one company's previews may wait at once, 1 to 10000, default half of `RENDER_QUEUE_MAX` rounded up. A company past it is answered "busy" at once, so one company cannot fill the queue. Waiting renders are handed out company by company in turn. |
| `BRAND_DIR` | The engine's command-line tools and tests only: the pack they draw with. Default `brands/demo`. The web app never reads it: a company that has never saved a brand draws with `brands/demo`, and a company's own brand comes from Settings, Brand or the seed command. |
| `APP_NAME` | The app's name in titles, emails and the sign-in page. Default `Qerr`. |
| `ZEPTOMAIL_API_KEY`, `MAIL_FROM` or `SMTP_*` | Sign-up confirmation, waitlist (including the staff app's approve and decline emails), invite and reset emails. Without them nobody can sign up, and the team page shows invite links to copy. An SMTP send gives up after 30 seconds (10 to connect or to be greeted, 15 of silence), so a stalled mail server never holds a request. |
| `STAFF_URL`, `STAFF_AUTH_SECRET` | The staff app only: its public address (another origin than `APP_URL`) and its own session secret, 32+ characters, never the same as `BETTER_AUTH_SECRET`. The staff app also reads `DATABASE_URL`, `BETTER_AUTH_SECRET` (to compare), `APP_URL` (to compare origins, and for the link in the approval email; required when mail is set up), `PORT` (default 3001), `TRUSTED_PROXY_HOPS`, `RATE_LIMIT`, and the mail settings (`ZEPTOMAIL_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME`, `SMTP_*`, `APP_NAME`) for the approve and decline emails. |

The full list (rate limits, proxies, seeding, mail) is in [apps/web/README.md](apps/web/README.md).

**Keys are not environment variables.** Buffer keys (one per Buffer account) and the AI and search provider keys are
entered by an admin in Settings and stored encrypted with `APP_ENCRYPTION_KEY` (AES-256-GCM, with a key version so the
key can be rotated). After saving, the app shows only their last four characters; they are never returned to the
browser, logged or put in a job payload. One company can be seeded with them once through `SEED_SECRETS_B64` and the seed command's `--secrets` (see
section 4a of [deploy/README.md](deploy/README.md)); the variable is a one-off for that company, removed straight after. Buffer keys expire (30 days by default), so expect to replace them
in Settings, Channels, under Buffer accounts.

## The brand and the design references

**The brand is set in Settings, Brand and look**, and the app keeps it in its database: identity (name, website,
tagline, what the brand does, time zone, language, currency), logos, colours, type (each role's font built in, picked
from a curated list of Google Fonts that the server downloads once in every weight the role uses, or uploaded),
voice, visual direction, and an Advanced section with a `brand.json` fragment and the import of a brand
pack. While people pick
colours, the page shows the colours posts will use and the contrast checks. Every value passes the engine's own
`validateBrand` before it is saved. Each company has its own brand. Behind the scenes the app writes a company's saved brand out as a pack
folder under `state/brands/<companyId>/<hash>/` and hands that folder to the engine and the AI on every call, so the renders
and the AI of that company read the same brand, and two companies working at once never draw with each other's. A company
that has never saved a brand draws with the fictional demo pack (`brands/demo`), read-only; Settings, Brand says so. A company
whose saved brand cannot be written out is refused (renders, AI work and approval stop and say why), never drawn with another brand. Images are refused until the
logos are uploaded. [apps/web/README.md](apps/web/README.md) ("The brand") says how the four colours are spread over the
engine's tokens and fitted for contrast.

**Design references** (Settings, Looks, Inspiration) are pictures the team likes: a post, a poster, an advert, a page. A
background job sends each to the drafting provider's model, which writes a style brief (summary, palette, type, layout,
imagery, mood, what to avoid). People can edit a brief or switch it off; the briefs that are on reach every draft and
rewrite as part of the brand. They are taste, not facts: the prompts tell the model to follow them where the hard rules
leave room and never to quote them as claims. The drafting model must be able to read images.

**Looks** (Settings, Looks) decide how each kind of post is drawn: pick a shipped look, or customise a copy of one, its
settings (dials, typefaces, type, page, colour, devices, pictures, logo) and its designs (at most three per kind), each edited in
a visual design editor and checked by the engine with sample, stress and minimal copy before it is published. Series and
Inspiration are tabs of the same page. See "Looks as data" in [docs/design.md](docs/design.md).

### Brand packs

A brand can also live in files: a **brand pack**, one folder under `brands/`. Until a company's admin saves a brand, the
company draws with the demo pack (`brands/demo`), read-only. An existing pack moves into one company
through Settings, Brand and look, Advanced, "Import a brand pack" (choose its `brand.json` and its two logos), or on the
server with `npm run seed --workspace @qerr/web -- --company <slug> --pack brands/<name>`, which imports the pack's brand and
`vault.json` into that one company (keys only with `--secrets`). The pack's exact colours and rules are kept.

| File | Needed | What it is |
| --- | --- | --- |
| `brand.json` | yes | Name, website, tagline, descriptor, colours (grounds, text, accents, surfaces), fonts, logo paths, spelling rules, length guidance, contrast targets and photo thresholds, the `style` (type weights, photo treatment, logo place, the look in use) and the brand's `looks`. Optional `timezone`, `country` (ISO 3166-1 alpha-2: the AI's calendar of holidays), `money` and `emoji` (true lets post images carry up to three standard emoji per text). Every value is checked on load; a wrong one stops with the full list. See "The brand file" in [docs/design.md](docs/design.md). |
| `logos/logo-full.png`, `logos/logo-mark.png` | yes | The full colour logo (the mark, then the wordmark) and the mark alone, transparent PNGs. `brand.json` names them by paths relative to the repository root, for example `brands/demo/logos/logo-full.png`. |
| `vault.json` | no | The first vault: facts, figures and research topics the seed command imports once, into one company's empty vault (see [apps/web/README.md](apps/web/README.md)). |
| `prompts/<name>.md` | no | Replaces the AI library's `draft`, `research`, `rewrite` or `reference` prompt for this brand (see [docs/ai.md](docs/ai.md)). |

**Choosing the pack for the command-line tools.** `BRAND_DIR` names the pack the engine's command-line tools and tests draw
with, relative to the repository root (a blank value counts as unset; it must be a folder inside the repository). Without it
the default is `brands/demo`. The web app does not read it: there, a pack reaches a company through Settings or the seed command.

**The demo pack** (`brands/demo`) is a fictional brand, Acme Savings: website `acmesavings.example`, time zone
`Europe/London`, money in euros. Its `vault.json` holds invented facts and
figures only. `brands/demo/make-assets.ts` draws its logos and three synthetic demo pictures
(`packages/engine/design/assets/demo/object-jar.jpg`, `scene-market.jpg`, `screen-desk.png`) with the engine's Chrome
helper; those files are committed, so the example batches render on a fresh install. Run
`node brands/demo/make-assets.ts` again only after changing a drawing (it needs Chrome).

**The Pennyhive pack** (`brands/pennyhive`) is a second fictional brand, for testing with a finance brand: Pennyhive, a
savings-club app (website `pennyhive.example`, time zone `Europe/Dublin`, money in euros). Deep green and teal grounds
with a honey accent, Hanken Grotesk with JetBrains Mono, drawn with its copy of the shipped Retail look (`looks`, named by `style.direction`), so
every `post` kind draws. Its `vault.json` holds invented facts with round, illustrative figures.
`brands/pennyhive/make-assets.ts` draws its logos (`logos/*.svg` as the source and the `logos/*.png` the engine reads)
with the standard library only, no Chrome. It draws no pictures of its own: its example batch,
`brands/pennyhive/batches/example-posts.json` (seven `post` designs, one per kind), uses the demo pictures above;
`batches/example-ledger.json` (eleven posts with a five-page how-it-works carousel, for the shipped Ledger look) uses them and
three photos recorded in `packages/engine/design/assets/photos/CREDITS.md` (not committed: put them there before rendering). Use it
with `BRAND_DIR=brands/pennyhive` on the command line; the app ignores `BRAND_DIR`, so there it goes into a company (seed `--pack
brands/pennyhive`, or Settings, Brand, Import). `test-brand-pennyhive.ts` keeps the pack and both batches valid. The demo stays the
default and the pack every test and example uses.

**The Tallyho pack** (`brands/tallyho`) is a third fictional brand, made to show off the loud look: Tallyho, a polls and
community app (website `tallyho.example`, time zone `Europe/Dublin`, money in euros). A saturated blue primary, an orange
accent and a deep purple dark ground, Hanken Grotesk, invented facts with round figures in `vault.json`, and logos (a
speech bubble with a tick and a heavy monoline "tallyho") drawn by `brands/tallyho/make-assets.ts` with the standard library
only. Its `brand.json` names no direction: choose the Loud look in Settings, Brand and look. Its example batch,
`brands/tallyho/batches/example-posts.json` (eleven `post` designs over every kind), uses photos of the engine's photo library
(`packages/engine/design/assets/photos/`, recorded in its `CREDITS.md`): those files are git-ignored, so on a fresh clone the
picture posts are refused until the photos are put there. `test-brand-tallyho.ts` keeps the pack and its batch valid.

**The Northbeam pack** (`brands/northbeam`) is a fourth fictional brand, made to show off the shipped studio look: Northbeam,
a product and design studio (website `northbeam.example`, time zone `Europe/London`, money in pounds). A red primary, a
near-black dark ground, a cream light ground and a yellow accent, set in Inter with JetBrains Mono, with contrast targets
(display 3.5, accent 3.5) under which the red is the field as it is and the red final word reads on both the dark page and
cream. It carries a copy of the shipped Studio look (`looks`, named by `style.direction`), which draws its example batch.
`brands/northbeam/make-assets.ts` draws its logos with the standard library only (a yellow tile crossed by a beam, and a
heavy lowercase wordmark with a red full stop). Its example batch, `brands/northbeam/batches/example-posts.json` (twelve posts,
every kind, a carousel of three pages), has invented, illustrative figures and points at photos in
`packages/engine/design/assets/photos/` (the owner's and CC0 pictures, recorded in its `CREDITS.md`; the files are not
committed, so put them there before rendering it);
`test-brand-northbeam.ts` keeps the pack valid and the batch within the studio look.

**The Kettleworks pack** (`brands/kettleworks`) is a fictional café, made to show off the shipped roast look: Kettleworks
Coffee, a neighbourhood roaster in the invented town of Brookmere (website `kettleworks.example`, time zone `Europe/Dublin`,
prices in euros). Espresso brown, cream and one bright accent, Fraunces for headlines over Hanken Grotesk, and
`style.direction` set to `roast` with its own copy of the look. `brands/kettleworks/make-assets.ts` draws its logos and three
synthetic pictures (a latte from above, beans, a mug) in the engine's Chrome; they are committed with the pack. Its example
batch, `brands/kettleworks/batches/example-posts.json` (twelve posts over every kind), uses credited photos in
`packages/engine/design/assets/photos/` (not committed). `test-brand-kettleworks.ts` keeps the pack and its batch valid.

**The Salt & Ember pack** (`brands/saltandember`) is a fictional grill restaurant, made to show off the shipped plate look:
Salt & Ember, in the invented city of Cindervale (website `saltandember.example`, time zone `Europe/Dublin`, prices in
euros), with `style.direction` set to `plate` and its own copy of the look. Its `make-assets.ts` draws its logos and
synthetic pictures the same way. Its example batch, `brands/saltandember/batches/example-posts.json` (ten posts), uses credited
photos that are not committed. `test-brand-saltandember.ts` keeps the pack and its batch valid.

**The Outabout pack** (`brands/outabout`) is a fictional brand, made to show off the shipped guide look: Outabout,
a what's-on guide for Tallowmere, an invented city (website `outabout.example`, time zone `Europe/London`, prices in
pounds). A bright orange field, near-black ink and a cream paper, Archivo for text, and `style.direction` set to `guide`
with its own copy of the shipped guide look in `looks`. Its `vault.json` holds invented plans and round, illustrative
figures. `brands/outabout/make-assets.ts` draws its logos with the standard library only. Its example batch,
`brands/outabout/batches/example-posts.json` (ten `post` designs, one for every composition of the guide look), uses CC0
photos recorded in `packages/engine/design/assets/photos/CREDITS.md`; the photos themselves are not committed, so put
them in that folder before rendering it. Use it with `BRAND_DIR=brands/outabout`; `test-brand-outabout.ts` keeps the
pack and its batch valid.

**Starting your own pack.**

1. Copy the demo: `cp -r brands/demo brands/<your-brand>`, then delete `make-assets.ts` from the copy (it writes the demo's
   files).
2. Edit `brand.json`: `name`, `website`, `tagline`, `descriptor`, the colours (keep the slot names, such as `gold` or
   `mint`, and give them your colours), the `spelling` rules
   (each `{ "wrong": "<pattern>", "flags": "", "right": "<correct form>" }`) and the logo paths, which must point into your
   folder.
3. Replace the two logos with your own transparent PNGs. Set `logos.fullSize` to the full logo's pixel size,
   `logos.wordmarkFrom` to the x where its wordmark starts, and `logos.markGap` to the gap between mark and wordmark (they
   are used to set the wordmark in white on dark grounds). Fonts: the engine ships Inter, Hanken Grotesk, Archivo, Anton,
   Fraunces, Source Serif 4, IBM Plex Mono, JetBrains Mono and an emoji font in `packages/engine/design/fonts/` (all under
   the OFL); another woff2 font may live in your pack, named by its repository path.
4. Set `timezone` to the brand's IANA time zone (the AI drafts in it, the app shows it; batches name their own). Set
   `money.local` to one sentence on the brand's currency and `money.foreign` to a pattern of the currencies pictures must
   not show and texts are warned about, or remove `money` to allow every currency.
5. Write `vault.json` with the brand's own confirmed facts, in the demo's format.
6. Optionally add `prompts/draft.md`, `research.md`, `rewrite.md` or `reference.md` (start from `packages/ai/src/prompts/`,
   keep the version line).
7. Import the pack in Settings, Brand and look, Advanced (or seed a company from it with the seed command),
   render one post and look at the image.

A pack can hold private facts (`vault.json`) and the brand's own artwork. Keep a real brand's pack in a private repository
or fork, not in a public one; `npm run export-public` makes a public copy of the repository that leaves out every pack
but the fictional ones, `brands/demo`, `brands/pennyhive`, `brands/tallyho`, `brands/northbeam`, `brands/kettleworks`, `brands/saltandember` and `brands/outabout` (`PUBLIC_PACKS` in `scripts/export-public.ts`).

## How it works

```
 vault (facts, figures, photos, screens)          design references
        |                                                |
        v                                                v
   draft-batch job: the AI writes a batch from the vault, in the brand's voice    (or: import a batch file)
        |
        v
   render-post job: the engine renders each post's design block with Chrome, then checks it
        |            (contrast, enlargement, text that fits, exact pixel size)  -> private storage
        v
   review: people edit, re-render and approve each post; warnings and sources on every card
        |
        v
   plan: one row per post x channel, with the account, the channel and what will happen
        |
        v
   send-batch job, drafts: the files about to be sent are copied to the public prefix and checked
        |                  (HEAD: 200 and image/* or video/*), then createPost with saveToDraft
        |                  you review the drafts in Buffer
        v
   send-batch job, live: createPost without saveToDraft, for posts whose draft is in Buffer
        |
        v
   refresh-delivery job (and every 15 minutes): lists each account's scheduled and draft posts and reconciles them
```

Everything a person does is checked on the server by role: an `editor` works on the vault, batches, review, approval
and drafts; sending live and deleting from Buffer is for an `admin` or the person who made the batch. Every change goes
into the audit log. A post's deliveries (one per channel) are the app's record of what is in Buffer; they are the only
thing that stops a second send from creating a duplicate.

## Safety model

- **Approved posts only, drafts first.** Only approved posts go out. A send is drafts unless a person chooses live, and a
  post goes live only from its draft in Buffer, unless the company's own `allowDirectLive` setting is on (per company, off by default; no page turns it on).
  Changing an approved post (its text, its date, a file) takes its approval away.
- **The plan is confirmed.** A send names the plan it was confirmed against (the number of posts times channels and a
  token over every row). If anything changed since the plan was shown, nothing is sent.
- **Media checks.** A post is refused unless every media file has been copied to the public prefix and its URL answers
  a HEAD request with 200 and an `image/*` or `video/*` type. Other posts in the run carry on.
- **Duplicate protection by hash.** For each post and channel the delivery stores a SHA-256 hash of the text, media
  (kind, path, thumbnail offset), due time, type and metadata. Same hash and same mode: skipped. Same hash, draft in
  Buffer, live asked: created live (the draft stays in Buffer; delete it there). Different hash: refused until the old
  post is deleted from Buffer.
- **Past times.** A live send refuses a post whose due time has already passed.
- **No route, no send.** A post on a network with no route (Settings, Channels), no channel id or no key is not sent,
  and never through another account. A record made in one account is not honoured in another: if a network is routed to
  a different account than the one that made the post, the plan refuses it until the old post is deleted from Buffer.
- **No automatic retry after an uncertain result.** A network error, timeout, 5xx answer, a 200 answer that is not JSON
  or not a recognised result: the delivery is recorded as `unknown`, the run stops, and nothing is retried. The post may
  or may not exist in Buffer. Refresh the status: an `unknown` delivery is resolved only when exactly one Buffer post in
  that account, on the delivery's own channel and listed as the kind it was sent as (draft or scheduled), has the same due
  time and the same text, and no other delivery of the company holds that post's id. (The channel on Buffer's posts list
  is unconfirmed against real Buffer: if Buffer refuses it, the list is read without it, posts known by id are still checked,
  and nothing is guessed.) Otherwise look in Buffer and resolve it by hand in the app.
- **A create in flight is already `unknown`.** Before each create is sent, its delivery is stored as `unknown` ("the send
  stopped before Buffer answered"), and the request waits for that write. If the server stops before Buffer's answer is
  stored, the row stays `unknown` and every plan refuses it; once pg-boss shows the send's job is no longer active, the send is
  ended as interrupted ("look in Buffer and refresh the status before sending again"). The status refresh never takes an
  `unknown` row for a post it already names (the draft a promote was made from) or for a post of the other kind (draft or
  scheduled). A clear refusal from Buffer turns the row into `failed`
  (nothing was created), or back into the draft it was being made live from.
- **Other errors stop the run.** A `MutationError` from Buffer, an HTTP 4xx or a GraphQL error stops the whole run.
  Posts already created stay recorded, and the run says which account and channel it stopped at and what was not sent.
- **Rate limits.** Requests go one at a time. Each Buffer account has its own client: its own window (under 140 requests
  in any 15 minutes) and its own `Retry-After` handling. A 429 waits for `Retry-After` (60 seconds if absent) and repeats
  the same request, up to three times; a 429 means the request was rejected, so repeating it cannot duplicate a post.
- **Untrusted text.** Everything the AI writes, every fetched page and every batch value is data: validated against the
  batch format and the design spec, escaped before it reaches a render page, and rendered in a locked-down page (a
  strict Content-Security-Policy, pictures as checked `data:` files, every other request blocked). See "Untrusted text"
  in [docs/design.md](docs/design.md) and "Safety rules" in [docs/ai.md](docs/ai.md).
- **Secrets.** Keys are encrypted at rest, shown by their last four characters only, and masked out of every error and
  log line. Private files (vault pictures and renders) live under unguessable keys and are read through short-lived
  signed URLs, and every key starts with its company's id (another company's key answers as not found); only the files about to be sent are copied under the public prefix, in the company's own folder, `<S3_PREFIX><companyId>/`. The app never changes the bucket's
  policy or ACLs.

## The first run against real Buffer

Do this once, before the first real batch, because no post has been sent through real Buffer yet.

1. Add one Buffer account in Settings, Channels, and run Check. It must list the organisation and the channels you
   expect; route one network to one channel in Settings, Channels.
2. Make a batch with one post, approve it, and send it as a draft to that channel only.
3. Open Buffer and look at the draft: the text with its line breaks and hashtags, the date and time in the right time
   zone, the media in the right order (and a video's thumbnail), the post type and first comment, and the channel.
4. Refresh the status in the app. The delivery must show as a draft in Buffer. If the draft is not listed, or the refresh
   fails, note the message: the `draft` status value is one of the unverified points.
5. The first time you use several accounts, X or the bucket: send one draft through each account and look at each in
   the right Buffer login; for X, compare the text length with the plan; open one public media URL in a private browser
   window (it must show without a login).
6. Write what you confirmed into [docs/buffer-api-notes.md](docs/buffer-api-notes.md). If anything was wrong, delete the
   test draft in Buffer (from the app or in Buffer) and stop until it is fixed.

## Current status and known unverified points

Verified by the tests, against a fake Buffer and a fake bucket: batch validation, time zone conversion, request bodies,
hashing and duplicate protection (including records that carry no account), error handling, rate-limit handling per
account, routing a post across two accounts, X caption limits, secret masking, status reconciliation, the SigV4 signer
(against the examples AWS publishes), upload key naming, idempotent upload and refusal of files outside the send folder,
and the web app's routes, roles, jobs and pages against a real Postgres.

Confirmed against real Buffer by the read-only check of 22 Nov 2026: the endpoint and bearer authentication, the
`organizations` and `channels` queries, and that an X channel's `service` is `twitter`. Not verified against real Buffer
(see [docs/buffer-api-notes.md](docs/buffer-api-notes.md)): the `createPost` and `deletePost` mutations and their input
and result types, every enum value, `saveToDraft`, video thumbnail offsets, the `posts` query, the draft status value,
the order and number of images Buffer keeps in a carousel, whether Buffer fetches media from the bucket, and the real
rate-limit behaviour. Also not verified against anything real: that Hetzner Object Storage accepts the signed requests
and serves the copied files publicly under the bucket policy you set; whether Buffer's `createPost` takes X posts with
the fields Qerr sends; whether one person may run several
free Buffer accounts (a question about Buffer's terms, see [docs/spec/web-app.md](docs/spec/web-app.md)); and whether
Buffer's rate limits are per key, per account or per organisation (Qerr treats them as per account).

Also open: X counts a link as 23 characters and some characters as two, and Qerr counts plain characters; no alt text
for images, no Instagram stories, no per-network times, and a status refresh reads only the first page of Buffer's
results.

## Tests

```sh
npm test                 # the engine tests, the AI tests, the script tests, then the web app's and the staff app's
npm run test:engine      # node --test in packages/engine (test.ts and every test-*.ts file, one at a time: one Chrome)
npm run test:ai          # node --test in packages/ai
npm run test:scripts     # node --test for scripts/ (the public export)
npm run test:web         # vitest in apps/web; needs Postgres, see apps/web/README.md
npm run test:staff       # vitest in apps/staff; the same Postgres (it builds the company app's test database too)
npm run typecheck        # the engine, the AI library, the web app and the staff app
```

`npm test` needs no keys and no network: Buffer, the AI providers and the bucket are faked. It also cannot reach them: the engine, AI
and script runs load `packages/engine/testlib/network-guard.ts` (every test file imports it first, so a focused
`node --test test-x.ts` is guarded too), and the web and staff runs `apps/web/src/server/test-network-guard.ts`, which remove key,
mail, storage, seed and proxy variables, and anything named like a key, secret, token or password, from the environment, and
refuse any fetch, connection, name lookup or DNS query that is not to this machine (only `localhost`, `127.0.0.1` and `::1`:
`network is blocked in tests`). The render tests need Google
Chrome or Chromium (`CHROME_PATH`) and are skipped with a message without it; the web app's tests need Postgres 16 on
`127.0.0.1:55440` (a throwaway `docker run -d -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55440:5432 postgres:16` will do).

The engine tests, in `packages/engine/`:

- `test.ts`: the push loop against a fake Buffer: time zones, the hash and the duplicate guard, request bodies, drafts
  and live, a 429 and `Retry-After`, an unclear answer recorded as `unknown` and never retried, media checks, media that
  was not uploaded, past times, status reconciliation and the example launch batch.
- `test-accounts.ts`: account names, a post fanned out across two accounts, per-account rate limits, failure reporting,
  the pinned hashes, records that carry no account, X, and status per account.
- `test-storage.ts`: the SigV4 signer against AWS's published examples, S3 settings, put and head against a fake bucket
  that verifies every signature, upload keys, idempotence, refusal outside the media folder, secret masking, and push
  using the uploaded URLs. `test-presign.ts`: query-string presigning (`lib/storage/presign.ts`).
- `test-buffer-delete.ts`: `deletePost` (`lib/buffer-delete.ts`, an unverified mutation) against a fake Buffer.
- `test-design-render.ts`: `renderDesignBlock` (`lib/design-render.ts`, the render job's entry point).
- `test-design.ts`, `test-design-website.ts`, `test-design-edge.ts`: spec validation (one template, `post`), file names,
  enlargement and contrast maths, brand lint, layout checks, the brand tokens, the picture edge, and real renders of
  posts.
- `test-design-security.ts`: hostile text in every field of every kind, in every shipped look, stays inert; the page's
  Content-Security-Policy and request blocking.
- `test-design-directions.ts`, `test-design-look*.ts`, `test-design-post-carousel.ts`, `test-design-series.ts`: the
  `post` template, looks as data (the schema, the renderer, every shipped look through every check,
  the hooks the web app and the AI library use), carousels of post pages and named series.
- `test-design-find-chrome.ts`: finding Chrome, then Chromium, and the message when neither is there.
- `test-brand-pack.ts`: `BRAND_DIR`, the demo pack and the brand file's optional fields.
- `test-brand-pennyhive.ts`: the Pennyhive pack loads, its spelling rules hold, and its example batch passes the post
  checks of its copy of the Retail look and its Ledger batch those of the shipped Ledger look.
- `test-brand-tallyho.ts`: the Tallyho pack loads, its spelling rules hold, its example batch passes the post checks in the
  loud look, and its vault holds round, invented figures. `test-design-look-loud.ts`: the loud look (pure, and with Chrome
  every composition through every check). `test-design-look-paste.ts`: the taped picture, paper texture, icon badges, bold
  emphasis and badged icons, with hostile values. `test-design-look-surfaces.ts`: text that crosses a shape's edge on purpose (only the named
  pairing skipped, each part of the words measured for contrast) and the pattern backgrounds (bounded, the same every time,
  counted as cover only where their pixels show them), with hostile values and, with Chrome, through every check. `test-design-look-type.ts`: swashes (validation, hostile values, the
  collision check, and with Chrome bloom's Moon and four sizes of type on its Price card). `test-design-emoji.ts`: emoji
  off by default, at most three real ones when the brand turns them on, the bundled emoji font, and a render in Chrome.
- `test-brand-northbeam.ts`: the Northbeam pack loads, its colours carry the studio look, its spelling rules hold, and
  its example batch passes the post checks of the studio look.
- `test-brand-outabout.ts`: the Outabout pack loads in its copy of the guide look, its spelling rules hold, and its example
  batch covers every composition of the look within its budgets. `test-brand-kettleworks.ts` and
  `test-brand-saltandember.ts` do the same for the café and the restaurant in their copies of the roast and plate looks.
- `test-design-look-<name>.ts` (one per shipped look): every composition of that look through every check.
  `test-design-look-capabilities.ts`: gradients, colour over a full picture, brand graphics and cut-outs.
  `test-design-look-pictures.ts`: the portrait quote and the device round a bare screenshot. `test-design-look-nopicture.ts`: each design whose picture is optional, drawn without one.
- `test-design-chart.ts`, `test-design-chart-render.ts`: chart and sparkline validation with hostile values, the brand's
  number format, and with Chrome the 3:1 rule for chart marks and every mark inside the chart's box.
- `test-design-chrome-lock.ts`: the machine-wide lock that keeps Chromes to `RENDER_CONCURRENCY` (one by default; `QERR_CHROME_LOCK`).

The AI tests are in `packages/ai/test-ai.ts` (fake fetch, no network), the export tests in
`scripts/test-export-public.ts`, the web app's specs in `apps/web/src/**/*.spec.ts` and the staff app's in
`apps/staff/src/**/*.spec.ts` (`staff-auth.spec.ts`: staff and company accounts, sessions, cookies and origins never cross;
no sign-up; the rate limit; the equal-secret refusal; `staff-sessions.spec.ts`: a disabled staff account's open session is
refused everywhere and ended; `companies.spec.ts`: every allowed and refused status change, the
list's exact fields, both audit rows, the owners' emails, the company's next request and job after a change, the waitlist
setting, and 401 without a staff session).

## Repository layout

An npm workspaces monorepo.

| Path | What it is |
| --- | --- |
| `apps/web/` (`@qerr/web`) | The web app: a Hono server, Postgres through Prisma, pg-boss jobs, and a React client built into `dist/web` (see [apps/web/README.md](apps/web/README.md)). One of the two workspaces with dependencies. |
| `apps/staff/` (`@qerr/staff`) | The staff app: a Hono server with its own Better Auth accounts and sessions on the shared database, a React sign-in page and Companies page built into `dist/web`, and `scripts/create-staff.ts`. The other workspace with dependencies. |
| `packages/engine/` (`@qerr/engine`) | The engine: `lib/` (batch validation, the Buffer client, the push loop, storage, the design renderer) and `design/` (the brand and kit stylesheets, fonts and the asset folders, including the committed demo pictures in `design/assets/demo/`), and its tests. TypeScript that Node runs as it is (type stripping: no build step), no dependencies. The app imports its modules as `@qerr/engine/<module>` (`lib/<module>.ts`), for example `@qerr/engine/batch`. |
| `packages/ai/` (`@qerr/ai`) | Drafting, research, rewriting and design-reference analysis (`src/`, with the versioned prompts) and its tests. No third-party dependencies; it uses the engine's validators. |
| `brands/` | Brand packs, one folder each; `brands/demo` (the fictional Acme Savings) is the default, `brands/pennyhive` (the fictional Pennyhive, with its own example batch) a second test brand, `brands/tallyho` (the fictional Tallyho) the loud look's brand, `brands/northbeam` (the fictional Northbeam) the studio look's, `brands/kettleworks` (the fictional Kettleworks Coffee) the roast look's, `brands/saltandember` (the fictional Salt & Ember) the plate look's and `brands/outabout` (the fictional Outabout, a what's-on guide) the guide look's. |
| `batches/` | Two example batch files for the demo brand, to import in the app (Create, New batch, the "Import a batch file" tab, marked Advanced) or to start from. |
| `deploy/`, `Dockerfile` | The container image and the Docker Compose set-up, with `deploy/check.sh` to try it end to end. |
| `docs/` | The documentation (below). |
| `scripts/` | `export-public.ts`: a public copy of the repository without private brand packs (`npm run export-public`). |

At run time the app writes `state/brands/<companyId>/` (each company's saved brand as a pack) and `out/` (temporary renders) at the repository
root, and `apps/web/.data/` with the local storage driver. None of them is in git. The lock that keeps Chromes to
`RENDER_CONCURRENCY` (one by default) is machine-wide, `qerr-chrome.lock` in the system's temporary folder, with one more file
per further slot (`QERR_CHROME_LOCK` moves it).

## Usage rules and the company calendar

Every fact, every picture in the vault and every design of a company's own look has one usage rule. A rule says when the item
may be used (any time, between two days, or only for chosen occasions or kinds of occasion), how many times in all, how many
days must pass between two uses, how many times in one batch (designs only) and on which networks. A picture's rule also says
where it may be drawn (main picture, behind the text, or placed in a design), and may name topics: it then goes only with a
fact that carries one of them. A fact may carry wording for the AI too (how to present it, preferred kinds of post, phrases it
must include or avoid). A new item starts with a default rule: any time, with a 30-day gap for a fact or picture and no gap for
a design. A shipped look has no design rules; they apply to a company's own looks only (a copy of a shipped look is an own look).

Occasions come from the company calendar (page Calendar). An owner or admin marks occasions of the brand's country, adds the
company's own days (which may repeat every year) or adds an occasion found on the web. A post can name the occasion it is for.
Removing an entry that a rule needs is refused.

The rules are checked, with no override and for every role, at five points:

1. **The offer.** The AI is shown only the facts, pictures and designs whose rule leaves at least one day open in the period and
   for the batch's networks. An item limited to some networks is therefore never drafted into a post that goes to all of them;
   it can be used only in a post a person writes.
2. **The post check.** Each drafted post is held to the rules, uses already taken in the same draft included. A refused post goes
   back to the AI with the reason. A fact the AI finds on the web has no rule yet, so it skips this check and waits at approval.
3. **Approval.** A broken rule is a blocker (`Usage rule: ...`). The check runs again inside the approval's own transaction, so
   two approvals cannot both take a rule's last use.
4. **Render.** Only what the design itself decides is checked: where a picture is drawn, a picture's topics, and the design's days
   and networks.
5. **Before every send.** A rule that is broken now (tightened, or its last use taken by another post) stops the send with
   `Approval no longer holds`. Nothing already in Buffer is changed because a rule changed.

Uses are counted from the posts each time, never stored: an approved post, or one with a delivery in Buffer or without a clear
answer, counts once for each fact, chosen picture and design it uses. A change to a rule never edits an approved post; the checks
above catch it. Do not edit rules, dates or deliveries in the database to make a post pass: change the rule in the app (each
change is audited) and have the post checked again.

The details: the routes, fields and refusals are in "Usage rules" and "The company calendar" in
[apps/web/README.md](apps/web/README.md); what the AI is offered and what its post check refuses is in "Usage rules" in
[docs/ai.md](docs/ai.md); a post's `calendarEntryId` is not a batch-file field ([docs/batch-format.md](docs/batch-format.md)).

## Documentation

- [apps/web/README.md](apps/web/README.md): the web app: install, commands, environment variables, the brand, seeding,
  roles, jobs, AI and known limits.
- [deploy/README.md](deploy/README.md): deploying with Docker Compose (Dokploy as the worked example).
- [docs/design.md](docs/design.md): the images: the `post` template and looks as data,
  pictures and screenshots, the automatic checks, the photo rules.
- [docs/batch-format.md](docs/batch-format.md): every field of a batch, including the `design` block.
- [docs/ai.md](docs/ai.md): the AI library: its interface, configuration, checks, safety rules, prompts and cost logging.
- [docs/buffer-api-notes.md](docs/buffer-api-notes.md): what Qerr relies on in Buffer's API, and what is unconfirmed.
- [docs/spec/web-app.md](docs/spec/web-app.md): the original design of the web app.
- [packages/engine/design/README.md](packages/engine/design/README.md): the stylesheets, the fonts and the asset folders.
- [AGENTS.md](AGENTS.md): rules for anyone, person or AI agent, who changes or runs this repository.
- [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
