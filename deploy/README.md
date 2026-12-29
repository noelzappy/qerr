# Deploying Qerr with Docker Compose

The stack is three containers from `deploy/docker-compose.yml`: `app` (built from the `Dockerfile` at the repository
root on Node 22: the npm workspaces `apps/web`, `apps/staff`, `packages/engine` and `packages/ai`, the brand packs in
`brands/`, and Chromium), `staff` (the staff app, from the same image) and `postgres` (official image, major version 16,
named volume). The app runs `npm run migrate` and then `npm start` in `apps/web` (`deploy/entrypoint.sh`), listens on port
3000 and answers `GET /healthz`. The staff app (`deploy/entrypoint.sh staff`) runs `npm start` in `apps/staff` once the app is
healthy, listens on port 3001 and answers `GET /healthz`; it never migrates the database.

Any host that runs Docker Compose behind an HTTPS reverse proxy will do. The steps below use
[Dokploy](https://dokploy.com) as the worked example; the compose file joins Dokploy's external `dokploy-network` so its
proxy can reach the app. On another platform, keep the service name `app` and port `3000` and wire the proxy your way.

Deploy it on a server of its own or a staging server, not next to production systems: the app runs Chromium (see
"Chromium and the sandbox").

## 1. Create the project

1. In Dokploy, open the server, create a project, then **Create Service > Compose**.
2. Source: **GitHub**, repository `<your-org>/<your-repo>`, branch `main`, compose path `deploy/docker-compose.yml`.
   Compose type: Docker Compose.
3. Open the **Environment** tab and paste the variables below.

## 2. Environment variables

Generate the secrets on your own machine:

```sh
openssl rand -base64 32   # run once each for BETTER_AUTH_SECRET, STAFF_AUTH_SECRET, APP_ENCRYPTION_KEY and POSTGRES_PASSWORD
```

| Variable | Required | Meaning |
|---|---|---|
| `POSTGRES_PASSWORD` | yes | Password of the `social` database user. Used by both containers. |
| `BETTER_AUTH_SECRET` | yes | Session secret, 32+ random bytes. |
| `APP_ENCRYPTION_KEY` | yes | 32 random bytes, base64. Encrypts the stored Buffer and AI keys and the storage keys staff save. The compose file gives it to both containers. **Keep a copy outside the server: without it the stored keys cannot be read, and changing it breaks them.** |
| `APP_URL` | yes | The public address, for example `https://qerr.example.com`. Used for invite and reset links and the origin check. The compose file refuses to start without it. |
| `STAFF_URL` | yes | The staff app's public address, for example `https://staff.qerr.example.com`: another origin than `APP_URL` (the staff app refuses to start on the same one). The only origin the staff app trusts. |
| `STAFF_AUTH_SECRET` | yes | The staff app's own session secret, 32+ random bytes. Never the same as `BETTER_AUTH_SECRET`: the staff app refuses to start when they are equal, which is why the compose file gives it `BETTER_AUTH_SECRET` too. |
| `BRAND_DIR` | no | Not read by the app; leave it unset. It is for the engine's command-line tools and tests. Each company's brand is set in Settings (see "Your own brand"), and a company that has never saved one draws with the demo pack, `brands/demo`. |
| `QERR_APP_NAME` | no | The name in page titles, emails and the sign-in page. Default: `Qerr`. A variable named `APP_NAME`, which some hosting panels set to their own internal app name, is ignored. |
| `SEED_SECRETS_B64` | seeding only | A one-off secrets seed for one company, read only by the seed command with `--secrets` (section 4a). Remove it from the environment straight after that run. `SEED_VAULT=0` leaves the vault out of the seed. |
| `ZEPTOMAIL_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME` | **for sign-up** | Mail. Sign-up, invites, password resets and the emails staff send when they approve or decline a company go through ZeptoMail's HTTP API, or through SMTP (next row) when there is no ZeptoMail key. The compose file gives these to the staff container too, with `QERR_APP_NAME`. `MAIL_FROM` is the sender address, for example `noreply@example.com`; `MAIL_FROM_NAME` defaults to the app's name (`QERR_APP_NAME`, default `Qerr`), never a company's. **Without mail (neither ZeptoMail nor SMTP), sign-up answers 503, so no first account can be made**; the team page then shows each invite link to copy instead of emailing it. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | for sign-up, instead of ZeptoMail | An SMTP server for the same mail, used when `ZEPTOMAIL_API_KEY` is unset. `SMTP_PORT` defaults to 587; `SMTP_USER` and `SMTP_PASS` are optional. Needs `MAIL_FROM` too. The compose file gives these to both containers. |
| `RENDER_CONCURRENCY` | no | How many images the app draws at the same time, 1 to 16, default 1. Each runs its own Chromium, which takes about 300 to 500 MB of memory, so raise `mem_limit` (and `shm_size`) in the compose file with it: about 1.5 GB for 1, plus 500 MB for each one more. Render jobs beyond it wait their turn in the database queue, company by company, so a burst of work slows down instead of running the server out of memory, and one company's batch does not hold another's. |
| `RENDERER_SOCKET` | set by the compose file | The socket of the `renderer` service, which draws the images the AI writes as web pages. Without it (or when that service is down) no AI page is drawn: the posts keep their look's design and say why. |
| Staff previews | for pack publishing | The staff container draws template pack previews with its own Chromium (same image, `CHROME_PATH`, `shm_size` 512m, `mem_limit` 1536m). It draws **one preview at a time**: its render lock files are its own (inside the container), `RENDER_CONCURRENCY` is not passed to it, and previews wait in a queue in the process, so it never runs more than one Chrome. Previews are drawn over the fictional demo brand, never a company's. |
| `RENDER_QUEUE_MAX` | no | How many previews (the post editor, the layout editor and the Templates pages) may wait for a free render, 0 to 10000, default 50. One more is answered at once with "The server is busy drawing other pictures. Try again in a moment" (HTTP 503) instead of queuing. Post renders are never refused. |
| `RENDER_QUEUE_MAX_PER_COMPANY` | no | How many of one company's previews may wait at once, 1 to 10000, default half of `RENDER_QUEUE_MAX` rounded up. Past it that company is answered "busy" at once while others can still queue. |

**Private files rely on unguessable URLs.** The bucket is publicly readable, so `<companyId>/vault/` and `<companyId>/renders/` objects are not access-controlled. What protects them is the key: every new private object gets a random 43-character segment (32 random bytes, base64url) in its path, for example `<companyId>/vault/<random>/<id>/<sha>-<name>`, kept in the database and never shown to the browser; the app hands out short-lived signed URLs only. Bucket listing is denied, so an object can be reached only by someone who was given its exact URL. Anyone who obtains a URL (a log, a screenshot, a forwarded link) can read that file until it is deleted, so treat the URLs as secrets and do not put anything in the vault that must stay confidential. Every private key also starts with the company's id; a key without it (written before companies) answers as not found. Moving private files to a bucket that is not publicly readable would remove this limit; that is not set up.

**Storage is set in the staff app, not here.** No variable configures it. After the first staff sign-in (the first staff
account is a staff admin, the only kind that can change storage), open Storage in the staff app and enter the S3-compatible bucket (Hetzner Object Storage was the target): endpoint (for example
`https://fsn1.your-objectstorage.com`), region (`fsn1`, the location; found from a Hetzner endpoint when left empty),
bucket (for example `example-bucket`), public base URL (for example `https://example-bucket.fsn1.your-objectstorage.com`),
the public prefix (for example `public/`; it must end with `/` and must not start with `packs/`, `_probe/` or a company id),
the access key id and the secret key. Save, then "Test the connection" (it writes, reads back and deletes one file under
`_probe/`). The key id and secret are stored encrypted with `APP_ENCRYPTION_KEY` and shown afterwards only by their last
four characters. Both apps (company and staff) use the same row; the company app follows a save within a few seconds.
Set it before the deployment is in use: a later change of endpoint, bucket or prefix moves no file, so every picture, render
and template pack already stored stays in the old place and can no longer be found (copy the files across first).
Until storage is saved, the company app answers every upload, render and send with "Storage is not set up yet. A staff
admin sets it in the staff panel, Storage." Allow public read on the public prefix only (each company's media sits in
`<public prefix><companyId>/`), in the bucket policy: the apps never change the bucket's policy or ACLs. The owner has
used a real bucket in production (Test connection, then real Buffer drafts), reported in December 2026.

Not normally variables: Buffer keys and AI provider keys are entered in the app's admin page and stored encrypted (or seeded once, section 4a).
`DATABASE_URL`, `PORT` and `CHROME_PATH` are set by the compose file.

### Your own brand

You do not need to build anything for a brand. Each company's admin sets its brand in Settings, Brand and look (or
imports an existing brand pack there), and the app keeps it in the database. The app writes each company's brand out under
`state/brands/<companyId>/` inside the container when it is needed; nothing there needs a volume, because the database holds
the brand. To start one company from a pack, run the seed command for it (below) with `--pack brands/<name>`.

A company that has never saved a brand draws with the fictional demo pack, `brands/demo`, read-only. Do not point `BRAND_DIR`
at your own pack: the app does not read it, and a company's own brand reaches only that company, through Settings, Brand
(import) or the seed command with `--company`. A private pack belongs in a private repository or fork: anything in `brands/`
is in the image.

## 3. Domain and HTTPS

Point DNS for your address (for example `qerr.example.com`) at the server. In the compose service's **Domains** tab add:
host `qerr.example.com`, service `app`, container port `3000`, HTTPS on, certificate Let's Encrypt. No port is
published on the host; only the platform's proxy reaches the app. The `app` service is also attached to the external
`dokploy-network` so the proxy can reach it; if your Dokploy version wires compose domains differently, keep the
service name and port and adjust the network accordingly.

The staff app needs a domain of its own as well (point its DNS at the same server): add host `staff.qerr.example.com`
(the address in `STAFF_URL`), service `staff`, container port `3001`, HTTPS on. Keep it off the company app's domain; you may also restrict it to your own
addresses in the proxy.

Then **Deploy**.

## 4. First login

Accounts belong to companies: a person is an owner, admin or editor of each company they are in, and works in one company at a time. The first account is made by signing up on the company app (`/signup`: a name and an email; the email holds a link to choose a password, so mail must be set up first), then creating a company (`/companies/new`), which the person owns. While the platform's waitlist is on (the default) the company waits until Qerr staff approve it in the staff app, so make a staff account first (below). Once a company has an owner, its owners and admins invite the others from the team page.

### Staff accounts

Qerr staff sign in to the staff app with accounts of their own, made on the server; the staff app has no sign-up. In the
`staff` container (`docker exec -it <staff container> sh`), from `/srv/qerr`:

```sh
npm run create-staff --workspace @qerr/staff -- --email ops@example.com --name "Ops person"
```

It asks for the password twice without showing it (at least 12 characters), or reads the first line of a pipe; it never
takes the password from the command line or the environment, and prints only the email of the account it made and its role. A company
account cannot sign in to the staff app, and a staff account cannot sign in to the company app.

A staff account is a staff admin or a member. Only a staff admin can change the storage settings (Storage page: save and
test the connection) and staff accounts (Staff page); a member sees both pages read-only, with the storage keys masked, and
everything else in the staff app works the same for both. The first staff account made is an admin (so is one made while
every admin is disabled); every later one is a member.

A staff admin changes roles on the staff app's Staff page, which lists every staff account (name, email, role, enabled or
disabled): **Make admin**, **Make member**, **Disable** and **Enable**, each asked in the page first. The same changes can be
made on the server, which is the way back in when no admin can sign in:

```sh
npm run set-staff-role --workspace @qerr/staff -- --email ops@example.com --role admin   # or --role member
npm run disable-staff --workspace @qerr/staff -- --email ops@example.com                 # --enable turns it back on
```

The page and the commands share one function and one lock on the staff table, so two changes at once are made one after
the other: the last enabled admin can be neither made a member nor disabled (make another account an admin first), and
nobody can disable their own account on the page. Each change is written to the staff audit log (on the page, with the
admin who made it). The new role counts from the account's next request. Accounts that existed before roles were added
became admins.

Disabling ends every session the account has at once. The staff app also refuses, on every request (its own routes and
the sign-in library's, such as changing the password), a session whose account is disabled however it was disabled, and
ends that account's sessions when it sees one.

### Approving companies

The staff app's Companies page lists the companies waiting for approval first, then every company. Staff see only what
the owner entered at sign-up: the company's name and website and the owner's name and email. Each action asks for
confirmation:

- **Approve** (waiting to active) and **Decline** (waiting to declined) email every owner of the company. If mail is not
  set up, or a send fails, the change still happens and the page says who was not emailed, so you can tell them yourself.
- **Disable** (active to disabled) stops the company at once: its people get nothing but the waitlist page, and its jobs
  refuse to run. It ends nothing in Buffer: posts already sent there stay there, and nothing is deleted or retried.
- **Re-enable** (disabled to active) lets it back in.

Any other change (for example approving an active company) is refused. Every action writes a row in the staff audit
log (`staff_audit_logs`, naming the staff member) and one in the company's own audit log, which names the actor only as
"Qerr staff". The page also turns the waitlist on or off (the platform setting `waitlist`): off, a new company starts
active without review.

### Publishing a pack

Template packs are the looks every company can browse and import from the library. Staff publish them in the staff app,
page **Template packs**; nothing else writes one (the company app only seeds its own starter pack, whose slug
`qerr-starter` staff cannot use; nor can a pack take the slug `imports`, a word of the company app's pack routes). Set up
storage in the staff panel (**Storage**) first: publishing writes the pack's files and pictures there, and with no storage
saved a production server refuses the upload with "Storage is not set up yet".

1. **Upload** one `.json` pack file (format `qerr-pack/1`, at most 24 MB, its pictures and fonts inside it in base64) and
   press **Check**. The staff app checks it as the company app will (every look, rule and file: pictures are transparent
   PNG or WebP, fonts OFL woff2, each checked against its sha256 and by its bytes); a pack with problems there is
   answered at once with them. A sound pack is then checked in the background: the staff app draws every composition of
   every look over the fictional demo brand (`brands/demo`) with sample, stress and short copy, under the same page checks
   as the company app's (fit, contrast, emptiness, glyphs and the rest). It draws one picture at a time with its own
   Chrome, so a large pack takes minutes; the page shows a progress bar ("Checking look 3 of 8: Retail"), asks for news
   every 2 seconds, and at the end shows each problem and the sample picture of each composition. Nothing is stored.
2. **Publish** sends the same file again (and asks first). It runs in the background like a check, and draws nothing
   again when the same file was checked within the hour. It is refused unless the pack has no problems and every
   composition passed. The files go to storage first, under `packs/<packId>/<version>/files/<sha256>.<ext>` and the sample
   pictures under `packs/<packId>/<version>/previews/`, then the rows (the pack itself, for a new slug, the version and its files) are written together; the version number is the
   pack's last one plus one. Publishing the same document again is refused before anything is drawn, as is a publish that loses the race for a
   version number to another staff member's (reload and look). A published version never changes. Each publish writes a
   row in the staff audit log with the staff member's id.

Checks and publishes run in the staff process, one at a time (one Chrome), each recorded as a run with its status
(queued, running, done or failed) and progress; up to four more wait their turn, and a fifth is refused until one has
finished. Uploading the same file while its run is still going joins that run. A run stops and fails with a message
saying so when it takes more than an hour in all or more than ten minutes on one look; its Chrome is closed. A publish of
a new pack that fails after writing files (a time cap, storage, or another pack taking the slug meanwhile) waits for its
uploads still in flight (up to a minute), then deletes the files it wrote under its own `packs/<packId>/` and nothing else.
It keeps them when the database holds a row for that pack (the commit went through but its answer was lost) or cannot be
read. A failed new version of an existing pack leaves its files, which may share names with another publish's. Stopping the
staff app fails the run in progress and the waiting ones ("The staff app stopped during the check; upload the pack again")
and closes its Chrome, waiting (up to ten seconds) for a Chrome still starting so that none is left running (the compose
file gives the `staff` container 30 seconds to stop, and the `app` container 60); an upload or publish that arrives once
the stop has begun is refused (503) and starts nothing. If the process ends without that, the run is marked failed ("The
staff app restarted during the check; upload the pack again") when it starts again. The staff app is meant to run as one
process: a second one starting would mark the first one's runs failed.
3. A new pack starts **hidden**. **List** offers it to companies (a pack with no version cannot be listed); **Hide** takes it out of the library again. Both are audited.

Publishing writes only the pack's own rows and files: it changes no company's looks.

## 4a. Seeding a new deployment

A company can start with the vault already filled, and also with the Buffer accounts, channel routing and the AI
provider in place, without any key passing through chat or the repository. The pack parts only fill what is empty in that
company, so a second run changes nothing; the keys go in once, for one company, and only when you ask with `--secrets`.

The **vault** is the brand pack's `vault.json` (with its research topics, if it has any), imported into one company by the seed
command whenever that company's vault has never held an item. It needs no variable; `SEED_VAULT=0` turns it off. It never returns
once it has run, even if items are deleted later. The demo pack's `vault.json` holds invented facts only; write your own
for a real brand. The **secrets** are opt-in with `SEED_SECRETS_B64` and `--secrets`, for one company at a time:

1. On your own machine, from the repository root, build the secrets. It reads `.env`, `accounts.json` (both
   git-ignored; their format is in [apps/web/README.md](../apps/web/README.md), "Seeding a new deployment") and, for the AI
   key, another env file you point it at, and prints only which parts it included, never a value:

   ```sh
   node apps/web/scripts/make-seed-secrets.ts --anthropic-env <path to the env file with AI_ANTHROPIC_API_KEY>
   ```

   It writes `SEED_SECRETS_B64=...` to `deploy/staging.env.local` (git-ignored, mode 600),
   replacing earlier `SEED_` lines. Buffer accounts come from `accounts.json` with their keys from the variables it names;
   routing is the networks in `accounts.json` the app supports; the AI provider is Anthropic `claude-sonnet-5-5` for
   draft, research and rewrite; a search provider is included only when `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY` or
   `EXA_API_KEY` is in `.env`.
2. Paste the line into the compose service's **Environment**, deploy, and run the seed for the company in the `app`
   container: `npm run seed --workspace @qerr/web -- --company <slug or id> --pack brands/<name> --secrets`. It imports the pack's brand
   and vault into that company (only what is empty) and the secrets, and refuses before writing anything if the company
   already holds a Buffer account, a route or an AI or search key (keys are
   encrypted with `APP_ENCRYPTION_KEY` like any saved key), then logs `seed.done` with counts and `seed.remove_env`. A part
   that is invalid is skipped with a `seed.invalid` line that names the field, never the value.
3. **Remove `SEED_SECRETS_B64` (and any search key variable) from the environment** and redeploy, so the encoded keys do not
   stay in the platform's settings. It was for that one company: without `--secrets` a later seed never reads it, but do not
   leave it there. Check the Buffer accounts and routing on the admin pages (use the check button on each account).

Vault items from the seed keep the `status` the file gives them (`confirmed` or `unconfirmed`). A confirmed one has no
confirming user: whoever wrote the pack's `vault.json` vouches for it, and the audit log records each item as
`seed.vault_import` by `system`. Edit them in the app afterwards; editing a confirmed item's facts makes it unconfirmed
again, as usual.

## 5. Backups

All state is in the Postgres volume `social_pgdata` (the app keeps nothing else; media live in the bucket). Take a dump
from the host:

```sh
docker exec "$(docker ps -qf name=postgres -f label=com.docker.compose.project=<project-name>)" \
  pg_dump -U social -Fc social > social-$(date +%F).dump
```

Schedule that (in Dokploy: Schedules on the server) and copy the files off the server, or use the platform's volume
backups for `social_pgdata` to an S3 destination. Restore with `pg_restore -U social -d social --clean`. Back up
`APP_ENCRYPTION_KEY` separately. Test a restore before relying on a backup.

## 6. Updating

Push to `main` and press **Redeploy** (or turn on auto-deploy for the branch). The new image starts, runs the
migrations and then the server; if a migration fails the container stops and the old data is untouched. Migrations
should be additive so a rollback to the previous image still works.

A deployment made before companies (Stage 0) cannot be updated in place: its database was built by an earlier text of the
baseline migration, and the app refuses to start on it ("This database was made by an earlier baseline ..."). Start it
from an empty database.

## Chromium and the sandbox

The design engine launches Chromium without any sandbox flag. Inside a container as a non-root user Chromium's own
sandbox cannot start (it needs user namespaces, which Docker's default seccomp profile blocks), so the image sets
`CHROME_PATH` to a wrapper, `/usr/local/bin/chromium-container`, that adds `--no-sandbox` and
`--disable-dev-shm-usage`. The engine itself is unchanged.

Trade-off: keeping the sandbox would need `--cap-add SYS_ADMIN` or a custom seccomp profile, which gives the whole
container more power than this job deserves. Chromium here only renders pages the engine builds itself: a
Content-Security-Policy of `default-src 'none'`, pictures as checked `data:` files, every non-`data:` request blocked
and DNS switched off, all text escaped. It never browses the web. The container runs as the non-root `node` user, the
database is on a separate container and nothing but the proxy can reach the app. Risk accepted: a Chromium exploit
through a rendered page would not be contained by the browser sandbox, only by the container.

That reasoning does not cover the pages the AI writes ("AI pages" in `docs/design.md`): they run script the engine did not build. They are drawn
only in the `renderer` service: no network (`network_mode: none`), no keys or other settings, no database or storage, a read-only disk with a
small `/tmp`, no Linux capabilities, a process and memory limit, and a fresh Chromium for every page, stopped after 20 seconds. The app reaches
it through a Unix socket on the `renderer_socket` volume and gets a JPG and a list of problems back. It takes up to 1.5 GB of memory while it
draws. Never give this service another variable, volume or network.

`shm_size` is 512 MB and the app is limited to 1.5 GB (`mem_limit`); raise it if renders are killed.

## Checking the set-up

`deploy/check.sh` (needs Docker) lints the compose file with throwaway values, builds the real image, starts the stack
under the project name `qerr-local` (containers `qerr-local-app-1`, `qerr-local-staff-1` and `qerr-local-postgres-1`,
no host ports) and checks that the app runs as non-root, Chromium starts, the engine renders a `text` page, `/healthz`
answers 200 and the login page loads, that the staff app becomes healthy and serves its page, and that the renderer has no network
and no keys and draws a page for the app. It passes in
nothing from any `.env` file, and it removes the containers, the volume and the network it made when it ends. Its render
check draws with the demo pack.
