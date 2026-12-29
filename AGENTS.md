# Rules for people and AI agents

These apply to anyone who changes or runs this repository or a Qerr deployment.

1. **Never print or commit a key or secret.** That means every Buffer API key, every AI and search provider key, the S3
   secret access key, `APP_ENCRYPTION_KEY`, `BETTER_AUTH_SECRET`, `STAFF_AUTH_SECRET` (the staff app's own session secret), the
   mail keys and `SEED_SECRETS_B64`. Buffer and AI keys
   live encrypted in the database: an owner or admin enters them in Settings (Buffer accounts; AI and search), and the app shows
   only their last four characters. The storage access key id and S3 secret access key live encrypted in the database too: a
   staff admin enters them once in the staff panel (Storage) (approved by the owner on 5 Dec 2026: a staff member who is not an
   admin sees the storage settings but cannot change them), and the staff panel shows only their last four characters. Never put a
   key in a file git tracks, a command line, a message, a test, a log line, a batch or a document, and never return one to the
   browser. Errors and logs are masked by the app and the engine; keep it that way.
2. **Never send a batch live without the owner's explicit go-ahead in the conversation.** An earlier "yes" for drafts is
   not a go-ahead for live. Going live schedules real posts on real accounts. The same goes for turning on direct live
   sends (`allowDirectLive`), which skips the drafts step.
3. **Drafts first.** Approve the posts, send them to Buffer as drafts, review the drafts in Buffer, and only then send the
   batch live. The app enforces this (a post goes live only from its draft unless `allowDirectLive` is on); do not route
   around it.
4. **Never get past a refusal by hand.** The plan refuses a post whose content changed after it reached Buffer, a post
   whose network now routes to another account, and a post whose last send got no clear answer (`unknown`). Read why. After
   an `unknown`, refresh the status and look in Buffer before anything else; resolve it in the app only once you have
   seen what Buffer holds. Never delete deliveries, edit the database or change the duplicate-protection hash to make a
   post send again. Nothing that may already have reached Buffer is ever retried automatically.
5. **Run the tests.** Each change runs the focused tests that cover it and `npm run typecheck` (the engine, the AI library,
   the web app and the staff app) before it is committed. The full `npm test` (the engine and AI tests with `node --test`, the script tests,
   then the web app's vitest, which needs Postgres, and the staff app's tests) runs once per batch of related changes (two to four tasks or commits),
   on the integrated branch, before anything is pushed. A change in behaviour needs a test that fails without it. Do not
   skip, delete or loosen a test to get green.
6. **No AI attribution in commits or pull requests.** No `Co-Authored-By`, no `Generated with ...`, no mention of an AI
   tool. A commit message ends with the last line of its body.
7. **Media, data and state are never committed.** `media/`, `state/` (each company's saved brand the app writes out under
   `state/brands/<companyId>/`), `out/` (render scratch space), `apps/web/.data/` (local storage), `.env` files and
   `deploy/*.env.local` stay ignored. Do not add them to git, even for a test. The same goes for rendered images, stock
   photos (`packages/engine/design/assets/photos/*` except its `README.md` and `CREDITS.md`), app screenshots
   (`packages/engine/design/assets/screens/*` except its `README.md` and `SOURCES.md`) and database dumps: they can show
   real people, names and amounts. The one exception is synthetic pictures drawn by code, with no photograph, real person,
   place, organisation or amount in them: `packages/engine/design/assets/demo/` (drawn by `brands/demo/make-assets.ts`)
   and the pictures a fictional brand pack's own `make-assets.ts` draws inside that pack's folder (such as
   `brands/kettleworks/pictures/`). Never commit a photograph into a pack.
8. **Do not claim what you have not seen.** The owner runs Qerr in production with a real bucket (Test
   connection) and real Buffer drafts, and it publishes live posts to SusuPaa's social channels (reported by the owner on
   23 December 2026 as every network linked in Buffer; the code sends to Instagram, LinkedIn, Facebook and X); nothing else has been tried for real. Do not write that something
   else works with Buffer or Hetzner, or mark a point confirmed in `docs/buffer-api-notes.md`, unless a real run showed it.
9. **Keep the engine (`packages/engine`) and the AI library (`packages/ai`) dependency-free** (Node 22.18+, standard
   library only; the AI library may depend on `@qerr/engine` and nothing else). They are TypeScript run directly by Node's
   type stripping: erasable syntax only (no enums, namespaces or parameter properties), imports written `./x.ts`, no
   build step and no runtime dependencies; `typescript` is a root dev dependency that only checks. Only the two apps,
   `apps/web` and `apps/staff`, have runtime dependencies. Keep
   `README.md`, `apps/web/README.md` and the `docs/` folder consistent with the code when you change a page, a route, an
   environment variable, a batch field or a design option.
10. **Design rules.** Images are made by the engine's renderer (`packages/engine/lib/design-render.ts`, run by the web
    app's `render-post` job) from the brand and the templates. Each company's brand is the one it saved in Settings, Brand and
    look, which the app writes out as a pack under `state/brands/<companyId>/` and hands to the engine and the AI library on every
    call; until a company first saves one, it draws with the fictional demo pack `brands/demo` (`brand.json`, logos), read-only,
    and a company whose saved brand cannot be written out keeps drawing with its own last good folder (approved by the owner on
    5 Dec 2026), or, without one, is refused; it is never drawn with another brand. A company's brand is its
    profile (the settings, logos and fonts it saved), written out for that company alone; never let one company
    render or draft with another's brand folder. Templates (looks) may come from template
    packs: a pack is data, validated like any look (`validatePack`, `validateLook`, the gate) and carries no brand values (no
    colours, logo or brand name); every font it carries is OFL and every picture licensed for commercial use, each with its
    licence and source recorded in the pack. `BRAND_DIR` is for the command-line tools and the tests only: the app never
    reads or writes it. Change a brand in Settings or in its pack, never as literals
    in the templates, the CSS, the AI library or the web app. Every brand value, from a file or from the Settings forms,
    passes the engine's `validateBrand`; never bypass it. A photo needs a licence that allows commercial use and a record
    of where it came from (a vault photo's source and licence, or a line in
    `packages/engine/design/assets/photos/CREDITS.md`); do not use tight portraits of identifiable people or imply that
    pictured people are customers. The one exception (approved by the owner on 22 Nov 2026) is a look's portrait picture
    (`avatar`) of the person a quote is by: it may show that person's face only when the vault item records their consent,
    which approval enforces; it is still read, enlarged and checked like every picture. Brand names are written as the brand's
    spelling rules say and never take an emoji; image text carries emoji only where the brand turns them on (`"emoji": true`,
    Settings, Brand), then at most three standard emoji per text, drawn with the engine's own emoji font. Every character
    an image draws must have a glyph in a font the page embeds (the glyph check reads each embedded file's character map;
    system fonts never count); a missing one is fixed with a bundled OFL font, stored and credited like the others, or with
    other words, never by letting a system font or an empty box through. Never weaken a design check (contrast,
    enlargement, text fit, pixel size, glyphs) to make an image pass: change the words, the picture or the crop. A chart (a post's `chart`, the look's `chart` element) is drawn only from the post's validated numbers; its labels and
    values are text held to their cells and measured for contrast on the pixels behind them, its data marks reach 3:1 against
    what is behind them, every mark stays inside the chart's box, and its scale starts at zero. Only a line, area or sparkline
    may start its axis near its data, and only when the look's chart element sets `trim` (approved by the owner on 22 Nov
    2026); a design that draws bars never trims.
    Two allowances the owner approved on 22 Nov 2026 exist only as explicit, opt-in properties of a look, and stay
    measured: a text may cross the edge of one shape the look names (`overlap` naming a shape's `key`, or `any-shape`), and
    then the edge check skips only that pairing while the contrast check judges every part of the words on its own pixels
    (an outline counts only where it reaches the target too); and a decorative pattern (`backdrop`) counts as covering the
    page for the emptiness check only where its pixels show it. Never set either by default or to get a render past a
    check. A page sets at most three sizes of type unless its design (a look's composition) declares `levels` of four or
    five; it is then held, on the sizes it really sets, to a hierarchy (each size at least the design's ratio, 1.2 or
    more, times the next smaller one, and the headline the largest). Add `levels` only as a design decision, never to get
    one failing page through. A decorative `swash` is drawn only against a headline word and never covers other text
    (the page checks every point of it), unless its design sets `overlap`, which lets it cross only its own headline.
    The art layer (a look's or a post's `art` element) is decorative vector shapes only: palette roles or gradients of them, bounded
    numbers and fixed lists, at most 24 shapes and 400 path points in a composition, never text; it never covers a letter (the page
    refuses it), the words are measured for contrast on it, and it counts against emptiness only where its pixels show. A post's own
    design (`design.composition`, written by the AI designer or a person) is one composition of the look's schema, held to the same
    validator as the look's own compositions and to every check on the finished page; when a check refuses it, the post is drawn with
    the look's design and says why. Never let either skip a check or set an allowance (`overlap`, `backdrop`, `levels`) to pass.
    An AI page (approved by the owner on 29 Dec 2026) is a single post's whole image written by the AI as HTML, CSS and script, canvas,
    WebGL and Three.js included; it may crop, grade and blend the post's own picture. It is drawn and measured by
    `packages/engine/lib/design/ai-page.ts`: words, contrast on the pixels, clutter, overlap, enlargement, fonts and the logo. A page that
    fails is never a post's image, and no model's opinion overrules a measurement. Never loosen one to get a page through.
    Look at every rendered image before you call it done. One Chrome at a time: do not run renders in parallel. A
    deployment may set `RENDER_CONCURRENCY` above 1 (approved by the owner on 22 Nov 2026) so its server draws several images at
    once, held to that many by the engine's lock; leave it at 1 on development machines and in agent work. A
    render replaces only the images a render made; never overwrite or drop files a person uploaded to a post by hand.
11. **Spec text is untrusted data.** Texts for images may come from the AI, working from web research. All spec, batch
    and brand values reach the render page only through `esc()`/`fmt()` (text, attributes), `ctx.image()` (pictures:
    checked files embedded as `data:` URIs) or validated numbers and fixed lists. Never write a raw `${spec.x}` into HTML,
    a style, a URL or script, never add a template that does, never loosen the validation in
    `packages/engine/lib/design/spec.ts`, the page's Content-Security-Policy or the request blocking in
    `packages/engine/lib/design/chrome.ts`, and keep `packages/engine/test-design-security.ts` green. A post's own design and its art
    are data too: they reach the page only through the interpreter, after validation, as numbers, palette roles and fixed lists; the AI
    designer never writes HTML, CSS, script or a picture. The one place where HTML and script the AI wrote may run is an AI page
    (approved by the owner on 29 Dec 2026), and only like this: drawn by `drawAiPage` in a fresh Chrome that is stopped after a time limit,
    under a policy that loads nothing but `data:` files, and in production only inside the renderer, a process with no network, no
    secrets, no database and no storage. It is never shown as live HTML in anyone's browser and never put in another page. Keep
    `packages/engine/test-ai-page.ts` green.
12. **Keep paths relative to the repository.** No absolute paths, no references to other projects or folders on one
    machine. `BRAND_DIR`, every company's brand folder (`state/brands/<companyId>/<hash>/`) and every brand file path are relative to
    the repository root and stay inside it.
13. **Several accounts and storage.** Each post goes only through the Buffer account its network is routed to (Settings,
    Channels); never route around a missing key or route. Buffer fetches media only from storage's public prefix: the app
    keeps vault files and renders under private keys that start with the company's id (`<companyId>/<area>/<random>/...`), and
    copies only the files about to be sent under `<public prefix><companyId>/...`; every read, signed link and delete of a private key
    refuses a key of another company as not found. It
    never changes the bucket's policy or ACLs; the public prefix must hold nothing but media meant to be posted. Storage is
    platform wide and configured once, by a staff admin in the staff panel (Storage) (approved by the owner on 5 Dec 2026); no
    environment variable configures it.
    Never print the S3 secret or put it anywhere but the staff panel, which stores it encrypted in the database. The files of
    template packs live under `packs/<packId>/<version>/...`: shared by every company, read-only, written only by the staff app
    when it publishes a pack version, never under the public prefix and never copied into a company's vault; the app reads them
    through its pack storage, checking each file's sha256 and type on every read, and copies them only into a company's brand
    folder or a render's run folder as render inputs.
14. **Brand packs.** A brand that lives in files (name, colours, logos, prompts, facts, example batches, known photos)
    lives in its folder under `brands/`. Tests and examples use the fictional demo pack, `brands/demo`. The fictional
    packs, `brands/demo`, `brands/pennyhive` (for trying the app and its looks), `brands/tallyho` (the loud look),
    `brands/northbeam` (studio), `brands/kettleworks` (roast), `brands/saltandember` (plate) and `brands/outabout` (guide),
    are invented, with no real organisation, person, place or amount, and are the only packs `scripts/export-public.ts`
    copies into a public repository. A private pack holds a company's own data and is never copied into a public repository.
    A pack reaches a company only through Settings, Brand (import) or `apps/web/scripts/seed-company.ts --company <slug> --pack
    brands/<name>`, which seeds that one named company (its keys only with `--secrets`, into a company that holds none); the brand the app writes for a company under `state/brands/<companyId>/`
    is that company's data, never shared with another company and never committed. Template packs (Qerr's packs of looks: the
    starter pack the app seeds from the shipped looks and the packs staff publish in the staff panel) are not brand packs: they live
    in the database and storage, never in `brands/` or anywhere in the repository, and a published version never changes. A
    company gets a look from one only when an owner or admin asks: by importing it (Templates), or by asking the AI to draft a
    template set, which may start from a pack look; either way the result is a draft of the company's own, drawn only after a
    person publishes it through the gate and puts it in use. An update is applied only when a person asks for it.

Commit messages: imperative, conventional, one logical change per commit, for example `fix(web): refuse live sends in
the past`.
