# Making the post images

The design engine turns a post's texts and pictures into finished post images. It drives headless Google Chrome or Chromium, so
what you get is what the browser draws, at the exact pixel size, checked before it is saved.

Everything here is taken from the code in `packages/engine/lib/design/`. There is one template, `post` (or a carousel of post
pages), and every post is drawn by a look written as data (see "The post template" and "Looks as data: the schema"). Where something has not been proved, it
says so (see "What is weak or unverified" at the end).

## The short version

Each post can carry a `design` block: what kind of post it is, the words and the picture. The AI writes one for every post it
drafts, a batch file can carry them (see "Design blocks in a batch" below and [batch-format.md](batch-format.md)), and
people change them in review. Whenever a post's design is imported or changes, the web app's `render-post` job renders it
with the engine (`renderDesignBlock` in `packages/engine/lib/design-render.ts`) and keeps the images in private storage;
review shows them with every warning, and "Re-render" makes them anew.

**Looks are the design system.** Every post is drawn by a look (see "Looks as data: the schema"): a design is
`{ "template": "post", "kind": ... }` or a carousel of such pages, and the brand's look decides how it is drawn. A brand starts
on the shipped **Clean** look: the web app stores the active look as `BrandProfile.activeLookRef` (never empty, `shipped:clean`
by default) and writes it into the brand pack, and a pack whose `brand.json` names no look draws with Clean too
(`lookOfBrand` in `lib/design/directions/index.ts`).

**Where a company's look comes from** (the web app's Templates, and the guided setup's templates step): one of the shipped looks; a
template set the AI drafts from the company's website (the `draft-template-set` job: the AI picks a shipped or pack look, adapts its
settings and recomposes the first design of each kind; an AI design is kept only when it passes every check of the gate with sample,
stress and minimal words, otherwise the look's own design stays, with the reason, and the set is saved as a draft own look "<Company>
draft", see "Drafting a template set from the website" in [ai.md](ai.md)); or a look imported from a template pack (see "Packs"). A drafted or imported look is the
company's own draft and is drawn only after a person publishes it (the gate again) and puts it in use. Neither sets an allowance.

```json
{ "template": "post", "kind": "photo", "variant": 1, "headline": "Save together, *see every step.*", "sub": "Group savings, goals and records in one place.", "image": "design/assets/demo/object-jar.jpg" }
```

## Untrusted text

Everything in a `design` block, whether it came from a batch file, the AI or the review page, is **data, never
markup**. This matters because the texts may be written by a program from web research. What the engine does about it:

- **One escape helper.** All text and attribute values go through `esc()` / `fmt()` in `packages/engine/lib/design/html.ts`
  (and `fmtE()`, which marks the emphasis as an `<em>` instead). `fmt()` escapes first and only then adds
  `<br>` (for `\n`) and `<span class="gold">` (for `*accent*`), so those are the only tags text can ever produce.
- **Strict validation at the spec boundary** (`validateDesign`, run on import, on every edit, by batch validation and
  before every render): `template` must be `post` (or `carousel`, whose pages are posts); `kind` one of the fixed kinds, `variant` a
  whole number, `sizes` `feed`; every text field has its own limit and line rule (see "The fields"), `focal` must match `N% N%`, a
  keyword or numbers in range, `zoom` a number in range, `name` lowercase letters, digits and `. _ -`, a `chart` numbers and plain
  words (below). Any other template or key is rejected with the field named. CSS values are never passed through: the focal point
  is rebuilt from numbers.
- **Pictures are files, not addresses.** An `image` must have an allowed extension (`.jpg .jpeg .png .webp .gif`), exist
  as a regular file of at most 30 MB, and its first bytes must really be that kind of image (a renamed script or text file
  is refused; so are `javascript:`, `http:` and `file:` strings). It is read by the engine and embedded as a `data:` URI;
  the page never receives a path. The web app accepts only files under `design/assets/` or a vault photo (`vaultItemId`).
- **The page is locked down.** It carries a Content-Security-Policy (`default-src 'none'`; images and fonts from `data:` only;
  one inline script, allowed by a per-page nonce, which contains no spec data). Chrome runs without file-access flags, the
  page is loaded from a string (no file is opened), every request except `data:` is blocked through the DevTools protocol
  (and logged as a warning if a page ever tries one), and DNS is switched off. The fonts and logos are embedded too.
- **The brand file is checked as well**: colours must be `#rrggbb`, every shadow layer finite numbers in range with an alpha from 0 to 1, radii and the scale in range, `lint` holding only the feed's length guidance, the font families plain letters, weights numbers, unicode-ranges well formed, and asset paths must stay inside the repository. Its looks are checked in full by `validateLook`.
- **A chart is numbers and escaped words.** A post's `chart` is checked by `chartProblems` (`lib/design/chart.ts`: fixed kinds, units and
  highlights, finite values in range with at most two decimals, labels of plain words) and checked again when drawn (`chartOf` in
  `directions/kit.ts`: anything it refuses draws no chart). The marks are SVG paths whose every coordinate is a number the kit computed,
  their colours palette roles; the labels go through `esc()`. Neither a refusal nor a mark ever carries what the post gave.
- **Never add an element that interpolates a raw value.** A look's elements reach the page only through the interpreter and the kit's
  builders: `esc()`/`fmt()` for text, `ctx.image()` for pictures, and numbers or table values for sizes.
  `packages/engine/test-design-security.ts` feeds hostile values to every kind in every shipped look and fails if any shows up as markup.

## Requirements and how images are made

- **Google Chrome or Chromium.** Chrome is tried first, then Chromium: on macOS `/Applications/Google Chrome.app` then
  `/Applications/Chromium.app`; on Linux the usual `/usr/bin` names, then `/snap/bin/chromium`. Set `CHROME_PATH` to use another build; the container image sets it to its Chromium
  wrapper (see [deploy/README.md](../deploy/README.md)). Without Chrome the render fails with a message that says how to
  fix it.
- **One Chrome at a time, unless the deployment allows more.** By default the render job renders one post at a time, and one lock file
  for the whole machine (`qerr-chrome.lock` in the system's temporary folder, or the absolute path `QERR_CHROME_LOCK` names;
  `chromeLockFile` in `lib/design/chrome.ts`) makes every render wait while another Chrome runs, whichever checkout, worktree, test or
  script started it (up to `QERR_CHROME_LOCK_WAIT_MS`, 30 minutes by default, then it stops with the reason). The file is created
  atomically and holds the pid of the process using Chrome; a lock left by a process that is gone is taken over. A server may set
  `RENDER_CONCURRENCY` (1 to 16, `renderConcurrency`): there are then that many slot files (`chromeLockFiles`: the first, then
  `<file>.2` and on), a render takes a free one and waits only when every slot is taken, and the web app runs at most that many renders
  at once (its render-post jobs, previews and Looks pictures together). A post uses one Chrome for all its images.
- **How Chrome is driven.** Through the DevTools protocol over a pipe, using only Node's standard library. The page is
  built as a self-contained string, laid out at the exact size (no browser window is involved), measured by a small script
  inside the page, and screenshotted. It needs no file or network access (see "Untrusted text").
- **PNG to JPG.** The page is captured as PNG. A `.jpg` output is converted with `sips` (macOS) if it is there, else
  `ffmpeg` if it is there, else Chrome itself is asked for a JPEG. The last line of every run says which was used.
  Output is quality 92. Use a `.png` file name to keep the lossless PNG.
- **Nothing is sent anywhere.** Rendering needs no key and no network. The render job draws into a temporary folder
  under `out/` (ignored by git), stores the images in private storage under `<companyId>/renders/`, and removes the folder.

## AI pages

A single post's whole image can be a web page the AI wrote (`lib/design/ai-page.ts`; the design and its reasons are in
`docs/superpowers/specs/2026-12-29-ai-pages-design.md`). It does not go through a look. `drawAiPage(input)` takes the fragment, the fonts and
logo `aiPageKit(brand, words)` gives, the post's pictures as `data:` URIs, the words, and the brand's contrast targets, and returns
`{ ok, jpeg, problems }`: a 1080 by 1350 JPG, and every reason the page may not be used, in sentences the AI can act on.

What a page may use: HTML, CSS, SVG, canvas, WebGL, and Three.js when the caller passes its source. `{{picture}}`, `{{cutout}}`,
`{{logo:ink}}` and `{{logo:white}}` stand for the files; `PICTURE` and `CUTOUT` are the same in script; `FIT('#line', 900)` sets a line exactly
900 px wide. Chance and the clock are fixed and animation stops after a second, so a page is the same picture every time.

What is measured, on the finished picture:

- **Words.** The post's texts are there once and whole, its steps in their order, and nothing is added (the website and brand name may be). Figures keep
  their points, commas and signs. Words on a canvas, in a picture or added by CSS are refused. No text under 26 px, off the page, cut off, on
  another text, or touching the line below.
- **Contrast.** The page is drawn with its words, without them, and as words alone, so each letter's own pixels are compared with what is
  behind them, at the worst five percent. Faint, blended, covered and gradient-filled letters are judged as they are drawn. The target is the
  brand's, never below 3:1; the logo's wordmark needs 3:1.
- **Clutter.** At most 5% of the area behind a text may be sharp edges: enough contrast is not enough over a busy photo.
- **Files.** The post's picture is used, keeps its proportions and is not enlarged past the limit. The logo is upright, whole and at least 180 px
  wide. Every letter comes from an embedded font, asked of Chrome itself.
- **Safety.** Anything the page tries to load is refused and reported. The checks run where the page's own script cannot reach them.

Not measured: a picture enlarged on a canvas or in WebGL, the contrast of marks that are not words, and whether the design is any good.

## Sizes

A post and a carousel of post pages are drawn at one size, `feed` (1080 x 1350, 4:5), for the Instagram, Facebook and LinkedIn feeds.
`sizes` may be left out (it is `["feed"]`); any other size is refused with: "sizes must be from feed". `lib/design/sizes.ts` names
`feed` only.

## Your own photos and screenshots

- **In the vault.** Upload photos and screens to the vault in the app, with their source, their licence, whether
  identifiable people appear and whether their consent is recorded. A design names one with `vaultItemId` (the AI does
  this for the pictures it picks); the render copies the file from the private bucket for that render only. A photo whose
  rights are still to be confirmed, or with people and no recorded consent, blocks approval of the post.
- **Picture roles.** A vault picture is a photo (the default), a cut-out or a graphic, chosen when it is made and changed on
  its page in the app ("Use as"). A cut-out or graphic must be a PNG or WebP with transparency, at least 256 px on its longer
  side; only a graphic may be marked recolourable. A look's `graphic` piece names one by its vault id, and the engine draws
  it from the post's `graphics` (see "The fields" of the post template). The AI is offered photos only.
- **Files in the repository.** A picture written as `design/...` (for example `design/assets/photos/market.jpg`) is
  looked up under the repository root first, then in `packages/engine/design/`, where the fonts and the asset folders are.
  The web app accepts no other path. `packages/engine/design/assets/photos/` and `assets/screens/` are ignored by git
  except their `README.md`, `CREDITS.md` and `SOURCES.md`, and they are left out of the container image, so on a
  deployment use the vault.
- **Screenshots** can show real names and amounts: use test or demo data (an invented organisation, fake phone numbers),
  or blur anything real first.
- **The demo pictures** are in `packages/engine/design/assets/demo/`: `object-jar.jpg`, `scene-market.jpg`, `screen-desk.png`,
  `screen-phone.png` (a pre-framed phone capture) and `screen-app.png` (a bare phone screenshot of a made-up app, for a look's `device`),
  synthetic drawings made by `brands/demo/make-assets.ts` (no photograph, no real person, place or amount). They are committed
  so the example batches render on a fresh install; use them as `design/assets/demo/<file>`.
- **Size.** Give photos at least 1500 px on the long side. The engine measures how much each image is enlarged and warns
  above 1.3x, naming the file, its size and the width it needs. Phones and windows are checked the same way (a 660 px wide
  phone capture shown 470 px wide is fine).

### The photo rules

1. **The licence must allow commercial use** (a brand post is commercial). Free stock sites with a licence that allows
   it are fine; "free for personal use" is not.
2. **Record where every photo came from**: for a vault photo, its source and licence in the vault; for a file in the
   repository, a line in `packages/engine/design/assets/photos/CREDITS.md` (file, source page, author, licence, what is in
   it). That file is committed (it lists licences and holds no pictures); the photos themselves are not.
3. **Avoid tight portraits of identifiable people.** Crowds, hands, backs and wide market scenes are safer than faces. The one
   exception is a look's portrait picture (`avatar`) of the person a quote is by: it may show that person's face only when the vault
   item records their consent (approval is blocked until it does, and the AI is never offered such a picture without it).
4. **Never imply that the people pictured are customers.** Do not write "our members" or a testimonial over a stock
   photograph of strangers, and do not use a photo of a real person next to a quote or a number that is not theirs.
5. **Check what else is in the frame**: brand names, readable signs, children. Crop with `focal` or choose another.
6. A photo from another country than the brand's market can still be used as a mood image; do not caption it as local.
7. **No other currency.** When the brand pack sets `money`, do not use a picture that shows another currency's notes, coins
   or signs; the AI library refuses vault pictures described with one (see [ai.md](ai.md)).

## Design blocks in a batch

A batch carries one `design` block per post (see [batch-format.md](batch-format.md)):

```json
{
  "id": "01-tagline",
  "date": "2026-12-01",
  "caption": "Save together, see every step. ...",
  "design": {
    "template": "post",
    "kind": "photo",
    "image": "design/assets/demo/scene-market.jpg",
    "headline": "Save together, *see every step.*",
    "sub": "Group savings, goals and records in one place.",
    "focal": "60% 50%"
  }
}
```

Each image is named from the post id and the size (`01-tagline-feed.jpg`; a carousel `04-how-it-works-1.jpg`,
`04-how-it-works-2.jpg`... and `04-how-it-works.pdf`). Use `"name": "05-field-agents"` in the block to choose the stem. What the post sends:

- Each network gets the post's images (a carousel's pages in order); `networkSizes` may name `feed` per network.
- Files a person uploaded to the post by hand follow the rendered ones. A render replaces only the images an earlier
  render made; uploaded files are never changed or dropped.
- Changing the design drops the images the last render made and queues a new render. A failed render saves nothing,
  and the post shows why it failed; it cannot be approved until its images are ready.

Rendering again makes the same file names, so edit the words and render again. The `design` block is not part of the
duplicate-protection hash (the image file names are), but it is validated with the rest of the post.

## What the engine checks, by itself

Every image goes through these before it is saved. A failure fails the render and nothing is saved; warnings are kept on
the post and the image is kept.

| Check | How | What happens |
| --- | --- | --- |
| **Text fits** | Chrome measures the real text lines: inside the margins the composition is fitted to, no text on text, no text on a picture it does not belong to, single-line texts not wider than their box, every drawn element inside the page | The headline (and a big figure) shrinks in steps down to 82% of its designed size (`POST_MIN_SCALE`); a headline fitted line by line stays between its `floor` and `cap`. If it still does not fit, the image **fails** with a sentence that says what to shorten, with a character estimate, and nothing is written. |
| **Contrast** | The page is rendered with all text hidden; the pixels behind each text line are read. The worst case counts: the brightest part for light text (95th percentile, so a single speck does not decide), the darkest for dark text. Each text is held to the target of its role and size from the brand's `contrast` (see "Contrast of large display type"); text inside SVG is measured the same way | Anything below its target is a warning with the measured ratio, to one decimal, or to two (cut off, not rounded up) when one decimal would read as the target itself, so a warning never says "4.5:1 (needs 4.5:1)". A look's `scrim` element darkens a picture behind words by as much as they need, within its own bounds. |
| **Enlargement** | The shown size of every supplied image against its real pixel size | Above 1.3x: a warning naming the file, its size and the width it would need. |
| **Pixel size** | The captured image and the saved file are read back | A mismatch fails the image. |
| **Fonts and images load** | Every embedded font must load; every image must decode | A missing or unreadable image fails with its path. A missing font warns. |
| **Glyphs** | Once the fonts have loaded, the page lists every character it draws (each visible text, as its case transform draws it; spaces and invisible format marks left out), grouped by the font stack it is set in (`glyphs()` in `lib/design/runtime.ts`). Each character must be drawn by a font the page itself embeds: a face of its stack whose `unicode-range` takes it AND whose character map, read from the embedded file itself (`lib/design/font-cmap.ts`: the `cmap` of the woff2, through `node:zlib`'s Brotli), has a real glyph for it (glyph 0, the `.notdef` box, counts as none). The brand's fonts, the library's, the emoji font and the currency fallback all count; system fonts never do, because they differ from machine to machine (`glyphProblems` in `lib/design/glyphs.ts`). A face the engine cannot read is trusted for its range. | A character no font of its stack draws fails the render with a sentence that names the character and its code (`"₵" (U+20B5)`) and the kind of text it is in, never the text itself, and says to write it another way (a currency by its code, such as GHS) or to choose a look whose fonts have it. |
| **A look's device** | A look's `device` reads its screenshot's four corners in the page: see-through corners are a pre-framed capture, shown whole without the drawn frame; any other picture is a bare screenshot, held to the model's proportions (a phone 1.6 to 2.4 times as tall as it is wide, a tablet 1.15 to 1.6) | Outside them the image **fails** with the screenshot's size and what the device takes (never its file name). Inside them it is cropped to the screen: a note says by how much, a warning when more than 6% is cut away. |
| **Brand text** | The brand lint, run before every render | Warnings only, see below. |

The measured contrast uses the picture without the text's soft shadow, so it is a little stricter than what a viewer sees.

### Brand text rules

Warnings, never blockers (they come from the brand pack's `brand.json`, so you can add rules there):

- Spelling: each rule in `spelling` is `{ "wrong": "<pattern>", "flags": "", "right": "<correct form>" }`. The demo flags
  `Acme savings`, `Acmesavings`, `Acme-savings` and `ACME SAVINGS`, which should be `Acme Savings`. Write the pattern so it
  does not catch the website address, which is often lower case on purpose (the demo's `acmesavings.example` is not flagged).
- No emoji in image text, unless the brand turns them on (see "Emoji" below); with emoji on, the lint leaves them to the design checks.
- Headline length guidance (brand.json `lint`: `headlineMaxChars` and `subMaxChars`, each `{ feed }`, whole numbers of characters from 1
  to 1000; any other key, or a limit for another size, is refused): the statement (the words outside the `*continuation*`) up to 60
  characters, and the whole headline up to the sub line's guidance (110); sub line 110. Pills and
  check list items are linted for spelling and emoji too.

## The brand file

The brand file is `brand.json` in a brand pack (for example `brands/demo/brand.json`; see "Brand packs" in the README). The
engine never picks a pack itself: every function that reads a brand takes its folder per call (`loadBrand`, `loadLook`,
`loadDirection`, `loadEmoji`, `loadPackFiles` and `loadLookAndPackFiles` take `{ dir }` or `{ file }` and throw when given neither; `designBlockProblems`, `designGraphicNeeds`,
`designScreenNeeds`, `renderDesignBlock` and `validateBatch` take `brandDir`), relative to the repository root and kept inside it.
Only the command-line tools and the tests read `BRAND_DIR` (`brandDir()` in `lib/core.ts`), once, and pass the folder down. The web app never reads or writes `BRAND_DIR`: it gives each company's own folder (`state/brands/<companyId>/<hash>/`, or the
read-only demo pack `brands/demo` until the company first saves a brand) on every call. The file holds the name, website, tagline, descriptor, grounds, text colours, accents, surfaces,
fonts, logo paths, spelling rules, length guidance, the contrast targets
and the photo thresholds, the brand's `style` and its `looks`. A look takes its colours from these (`directions/colour.ts`
works its palette roles out of the grounds, `text.ink`, `text.inverse` and the accents), its logos and the brand's own fonts. A few
values no page draws with are still required and checked because the web app reads them: `text.body`, `text.muted`, `text.mutedInv`
and `text.invBody` (the readability checks in Settings) and `surfaces` (`panel`, `card`, `outline`: the colour fine-tuning and the
preview); the photo thresholds are checked too. The keys no look reads
(`poster`, `dots`, `glow`, `phone`, `window`, `gradient`, `figure`, `radius`, `shadows`, `scale`) are refused, as are the fields
nothing draws with (`font.tracking` and `font.leading`: a look sets its own tracking and leading; `text.hair`; `surfaces.line`), a
`layouts` list and a
`series` block (the named recurring series of the web
app are another thing; see [apps/web/README.md](../apps/web/README.md)). Every value is checked when the file is loaded (`validateBrand` in `packages/engine/lib/design/brand.ts`), and a
wrong one is refused with a list of every problem. A brand saved in Settings, Brand and look is written out as this file
(see [apps/web/README.md](../apps/web/README.md), "The brand"). The page carries only the brand variables something reads
(`brandCssVars`): the grounds (`--g-*`), `--ink`, `--inv`, `--gold` and `--primary` (brand.css, and the colours a photo treatment may
name), `--logo-full`, the four font families (`--font`, `--mono`, `--display`, `--label`: a look's brand font roles), `--h-scale` (the
fit loop) and the photo treatment (`--ph-*`).

- **Paths.** `logos.full` and `logos.mark` are PNG files, relative to the repository root and inside it (the demo:
  `brands/demo/logos/logo-full.png` and `logo-mark.png`). Font files are `design/fonts/...` paths, found in the engine's
  `packages/engine/design/fonts/` (Inter and IBM Plex Mono, SIL Open Font License, `OFL.txt`).
- **Ground names.** `grounds` holds six colours under neutral names: `light`, `soft`, `cool`, `warm`, `dark` and `deep`.
  The names used before (`white`, `tint`, `mint`, `gold-pale`, `ink`) still work in `grounds` (one name per ground, never
  both); they are read as `light`, `soft`, `cool`, `warm` and `dark`. Which grounds are dark (light type, the light logo) is
  worked out from their colours, not their names, so a brand may make any ground dark or a saturated full-bleed colour.
- **Colour roles.** Besides `grounds`, `text` (`ink`, `body`, `muted` on light grounds; `mutedInv`, `invBody` and the
  optional `inverse`, the headline colour on dark grounds, default the light ground or white), `accents` (`primary` on
  light grounds, `gold` on dark ones, `goldDeep`), `surfaces` (`panel`, `card`, `line` and the optional `outline`, default
  the ink). In Settings each can be set by hand; the ones left out are made from four
  colours and fitted for contrast; the ones set by hand are used as set and the checks say where they do not read.
- **Fonts by role.** `font.family` is the sans (body text, and headlines unless they have their own), `font.mono` the mono
  (figures in drawn artefacts, and labels unless they have their own). Optional `font.display` (headlines) and `font.label`
  (running heads, footers, eyebrows, the website) name a family: the sans, the mono, or one with files of role `display` or
  `label` in `font.files` (roles: `sans`, `mono`, `display`, `label`; each file a `.woff2` with the weight it is declared
  for, `"400"` or a range such as `"300 700"`, from 100 to 900, and its unicode range). Each file is its own `@font-face`
  rule with that `font-weight`. A file's path is relative, inside the repository, with no `..`; a brand has at most 64
  files, 18 per role. A name with no files is refused.
- **Weights by role.** The page draws each role at these weights (`roleWeights` in `lib/design/brand.ts`): body text
  (`sans`) at the body weight (`style.type.body.weight`, default 400), its bold words at the headline weight, and 400, 500
  (website, pills), 600 (tags) and 800 (the bold emphasis of `kit.css`); headlines (`display`) at the headline weight (`font.headlineWeight` or
  `style.type.display.weight`), the lighter accent and big figures at `font.accentWeight` (or the display weight minus
  300), 600 and 800 (the bold emphasis); labels
  at the label weight (`style.type.label.weight`, default 500); the mono of drawn figures at 400 and 500. A family that
  fills several roles (the sans for headlines too) is drawn at the weights of each (`familyWeights`).
  `test-design-fonts.ts` fails when the kit or a look's stylesheet sets a weight this list does not know.
- **Fonts in the web app.** In Settings, Brand and look, Type, each role's font is built in, a woff2 upload (one file
  declared for every character and every weight, `100 900`), or a family from a curated list of Google Fonts that the
  server downloads once and stores: every weight the brand draws that role's family at (with the saved settings), or,
  where the family lacks one, the nearest it has; each weight's `latin` and `latin-ext` files, listed in `font.files` with
  the unicode range Google gave them (as the demo pack lists Inter). Each file is declared for the weights it is the
  nearest to (`weightRanges`: with 400 and 700, `100 549` and `550 900`), so every weight is drawn with the true face
  nearest to it and the browser never makes a synthetic bold. A variable family's one file is declared for all the
  weights it draws. A Google font saved before fonts came in several weights keeps its one weight, declared `100 900`;
  Settings lists the weights the brand now uses that it lacks, and picking it again adds them. The engine sees only files
  in the pack folder; nothing is fetched while a page is rendered.
- **`style`** (optional). Every field is optional, a value from a fixed list or a number in range (`styleProblems`):
  - `type.display`, `type.body`, `type.label`: `weight` (100 to 900), the weight each role is drawn at (see "Weights by role").
  - `photo`: `treatment` `none` (default), `tint`, `duotone` or `overlay`, on photographs only (never screenshots), with
    `colour`, `shadows` and `highlights` naming brand colours (`primary`, `accent`, `ink`, `inverse` or a ground) and
    `strength` (0 to 1). The contrast checks measure the treated pixels, and a page that takes its colour from a picture
    reads the picture as treated (`lib/design/treatment.ts`), so the page, the photo and the type picked against it agree.
  - `logo`: `auto` (default), `top-left`, `top-right`, `bottom-left`, `bottom-right`: the corner a look's logo goes to when
    the look's `logo.default` is `corner`.
  - `direction`: the `id` of the entry of `looks` that draws the brand's posts. Left out, the brand draws with the shipped Clean
    look. Anything else is refused: "style.direction must name one of the brand's own looks". See "The post template".

  The keys no look reads (`type.*.case`, `type.*.tracking`, `type.scale`, `type.accent`, `surface`, `decoration`,
  `footer`) are refused with the key named.
- **`looks`** (optional): the brand's looks written as data, at most 20, each checked in full by `validateLook` (problems start
  `brand.json: looks[i]`), ids unique, origin `copy:...`. The web app writes the active look here (a shipped look as a copy of
  itself, `copy:shipped:<id>`). See "Looks as data: the schema".
- **`packFiles`** (optional): the files of a template pack the brand's looks may name, at most 64:
  `[{ "sha256", "kind": "picture" | "font", "file", "weights"?: [lighter, heavier], "style"?: "normal" | "italic" }]` (`packFilesProblems` in
  `lib/design/pack-files.ts`). `file` is relative to the repository root and inside it, in a folder named `pack-files`, named by the sha and the
  extension of its kind (`.png` or `.webp` for a picture, which must be transparent, `.woff2` for a font); `weights` and `style` are for a font only (400 and
  upright when left out). The looks are validated with this list (`validateLooks(looks, where, { packFiles })`), so a look that names a pack
  file the brand does not list, or as the wrong kind, is refused. See "Packs: pictures and fonts a look carries".
- **`timezone`** (optional): an IANA time zone such as `Europe/London`. The AI drafts in it and the web app shows it; a batch
  still names its own.
- **`country`** (optional): where the brand works, an ISO 3166-1 alpha-2 code in capitals such as `IE` (`lib/countries.ts`). AI drafts
  are offered that country's holidays and observances (docs/ai.md, "Occasions"). Nothing in an image uses it.
- **`money`** (optional): `{ "local": "...", "foreign": "..." }`. `local` is one sentence on what the brand's money is (the
  demo: "Acme Savings works in euros (€) only"); `foreign` is a regular expression, matched without case, of other
  currencies that pictures must not show and that texts are warned about: the brand lint (`lintText`, so image text in every
  render) and the AI library's caption check warn when a text matches it (`foreignMoneyWarning` in `lib/design/lint.ts`), and the
  web app's review page does the same for a caption a person wrote. The AI library uses both (see [ai.md](ai.md)).
- **`numbers`** (optional): how the numbers of a post's `chart` are written. `{ "decimal": "." | ",", "group": "," | "." | " " | "thin" | "none",
  "currency": one to four letters or currency signs ("€", "kr", "GH₵") or "", "currencyAt": "before" | "after", "currencySpace": bool,
  "percentSpace": bool }`, every key optional, the decimal mark and the thousands separator different (`numbersProblems` in `lib/design/chart.ts`).
  Without it a chart writes `1,234.5` and no currency sign. The fictional packs write euros: `{ "decimal": ".", "group": ",", "currency": "€",
  "currencyAt": "before" }`. Set in Settings, Brand and look, Identity, Numbers in charts.

## The post template

Every post is drawn by the brand's **look** (see "Looks as data: the schema"). A post
says **what it is**, and the look decides **how it is drawn**:

```json
{ "template": "post", "kind": "figure", "variant": 0, "big": "74%", "unit": "of our beans", "sub": "come straight from the farm.", "label": "Numbers" }
```

- **`kind`** is one of `statement`, `figure`, `list`, `quote`, `photo`, `event`, `offer`.
- **The look** is the entry of `brand.looks` that `style.direction` in `brand.json` names by its `id`. In the web app it is the active
  look (Templates), which the app writes into the pack; a newly saved brand starts on the shipped Clean look, and there is always
  a look in use. A pack whose `brand.json` carries no look draws with the shipped Clean look. Every fictional pack carries a copy of the
  shipped look it shows off.
- **`variant`** (a whole number from 0 to 9) picks one of the look's designs of that kind. Leave it out and the
  engine chooses one from a hash of the post's name and words (`chooseVariant`), so a batch varies but a re-render never
  changes. A variant the look does not have is refused with the number it does have.
- **Size**: `feed` (1080 x 1350) only (see "Sizes").
- **The logo and the website.** A look decides with its `logo.default`: `off` draws none, `corner` draws the logo in the corner `style.logo` names,
  and `top-left` draws it top left whatever the brand chose. A brand loaded with `loadBrand({ ..., withoutLogo: true })` has no logo
  (`logos` null, `--logo-full: none`, its logo files not read): every look leaves the logo out and the checks run on the page as drawn.
  Only the web app's look samples for a company that saved a brand but uploaded no logo yet use it; a post render never does. A look's `text` element with `source: "site"` draws the brand's
  web address (Soft and Clean do).

### The fields

Lengths count what is seen: the asterisks of an emphasis and line breaks do not count. Unknown keys are refused, and a text
that is empty, over its limit or on two lines where one is required is refused, all by `postProblems` in
`lib/design/post-spec.ts`, before Chrome starts. `image` is a picture file or a vault photo (see "Untrusted text"), `focal` and `zoom` crop it.

| Field | Limit | Notes |
|---|---|---|
| `label` | 28 | one line; the small line above or beside the page |
| `headline` | 70 | `*phrase*` marks the emphasis; `\n` breaks a line |
| `sub` | 140 | |
| `big` | 8 | the numeral of a figure, one line |
| `unit` | 24 | one line |
| `items` | 2 to 5 texts of 44 | one line each |
| `quote` | 160 | |
| `by` | 40 | one line |
| `meta` | 40 | one line, for example the date and place of an event |
| `tag` | 16 | one line, the words of a seal or sticker (on a figure, a small change pill such as "+12%") |
| `cta` | 24 | one line, the words of a button (a look's `button` element), for example "Book a seat" |
| `info` | 1 to 4 rows | `{ "key", "value" }`: `key` one of When, Where, Date, Time, Place, Book on, Tickets, Price, Entry, Who, Host, Call, Online, Starts, Ends, Open (`INFO_KEYS`, never free text), each once; `value` one line of up to 40, no marks |
| `gallery` | 2 to 5 pictures | `{ "image", "caption"? }`: each picture once, read and checked like `image`; `caption` one line of up to 24 (a name, a product) |
| `avatar` | one picture | `{ "image", "focal"? }`: the one portrait picture of the person a quote is by (or an event's speaker), read and checked like `image` (its enlargement too), cropped by the look's `avatar` element round `focal` (as for `image`). Nothing else may be in it; a refused key, path or focal point is never echoed. In the web app it may carry `vaultItemId` and is held to the vault's rules like any picture: a picture that shows identifiable people blocks approval until their consent is recorded |
| `image`, `focal`, `zoom` | as elsewhere | `.jpg .jpeg .png .webp .gif`; zoom 1 to 3 |
| `chart` | 2 to 12 points, or one value and its total | `{ "kind"?, "series": [{ "label"?, "value" }], "unit"?, "highlight"?, "total"? }` (`lib/design/chart.ts`): `kind` one of bar, hbar (bars across), line, area, spark (a sparkline), donut, progress; `value` a finite number from -1,000,000,000 to 1,000,000,000 with at most two decimals; `label` one line of plain words of up to 14 (no mark, bracket or control character); `unit` number, currency or percent (written the brand's way, `numbers` in the brand file); `highlight` the index of a point, or last, max, min, none; a donut or progress bar takes one point and `total` (100 when the unit is percent), the value at most the total and never below zero. Refused without repeating what it was given |
| `graphics` | up to 6 | `[{ ref, image, tintable? }]`: the brand graphics and cut-outs the look's `graphic` pieces name, by vault id (`ref`, a lowercase UUID), each a `.png` or `.webp` file (a path relative to the repository that stays inside it) read when the page is made and refused unless it has transparency. A piece whose `ref` is not listed is left out with a warning. The web app fills this from the vault for the composition that will draw the post (`designGraphicNeeds` in `lib/design-render.ts`; `lookCompositionGraphics` in `lib/design/look.ts` for one design of a look), with copies of the vault files in the run's own folder; it refuses a design that sets `graphics` itself (and holds any graphic file a design names to `design/assets/`). An entry may also name a picture of the template pack (`ref` `pack:<sha256>`), only to say whether it is recolourable: the file of a pack picture is always read through the brand's `packFiles` by its sha, never from `image` |

**Words in pills and inline icons.** Besides its `*emphasis*`, a headline (and only a headline) may mark up to two runs of one to three words as
`[[pill words]]` and place up to two icons as `{{name}}`, the name one of the engine's own icons (`lib/design/icons.ts`: arrow-right,
arrow-up-right, check, plus, star, spark, heart, bolt, leaf, calendar, clock, pin, ticket, tag, gift, phone, mail, user, play, dot, lock, shield, bowl). A pill holds
plain words only (no emphasis, icon or bracket), an emphasis holds no pill or icon, and a pill is never the whole headline. The brackets do
not count towards the length; an icon counts as two characters. A look draws the pills and icons only where its headline `text` says how
(`pills`, `icons`); anywhere else the pill words are set plainly and the icons are left out, so the same post reads in every look. Icons
are SVG paths from that fixed table, filled in the colour of the words; no SVG, path or URL ever comes from a post or a look. The
contrast check judges the words of a pill on the pill itself (their text rectangle clipped to the pill), so a face with a tall ascent, whose
text rectangle reaches past the pill, is not read against the page round it. A look's logo sits above every element layer, so a colour
laid over a full picture never covers it.
`cta`, `info` and `gallery` are drawn only by a look written as data, in its `statement`, `photo`, `event` and `offer` compositions (`cta` also in
`list`, `gallery` also in `quote`: the round pictures of the people quoted), within each composition's own counts (`fields.info.min`/`max`, `fields.gallery.min`/`max`, `fields.cta.max`).
`avatar` is drawn only by a look's `quote` and `event` compositions that declare it (`fields.avatar`); a post gives an `avatar` or a `gallery`,
and where a design draws both conditions, the avatar wins (the shipped ledger testimonial shows the row only when there is no avatar).

**Charts.** A `chart` is drawn only by a look written as data, in any kind but `quote`, by a composition with a `chart` element; the
composition declares it (`fields.chart`, with `min` and `max` points from 2 to 12) and the element lists the kinds it draws. A post's own
`kind` is drawn when the design lists it; with no kind, the first kind of the design that fits the data (a series, or one value and its
total). A post naming a kind or a count the look does not draw is refused before Chrome starts (`postProblems` against `lookBrief`). The
numbers are written as the brand writes them: `numbers` in the brand file (`decimal` `.` or `,`; `group` `,`, `.`, a space, `thin` or `none`;
`currency`, one to four letters or currency signs such as € or kr; `currencyAt` before or after; `currencySpace`, `percentSpace`), checked by
`validateBrand` and set in Settings, Brand and look, Identity, Numbers in charts. All the values of a chart take the same decimal places;
from a hundred thousand they are written compact (`€251k`, `12M`).

Required per kind: `statement` needs `headline`; `figure` `big`; `list` `headline` and `items`; `quote` `quote`; `photo`
`image` and `headline`; `event` `headline` and `meta`; `offer` `headline` and `tag`. A field the chosen composition does not
draw is left out of the image, with a warning. A text longer than the composition's own budget (`words`) gets a warning that it
may be set smaller than intended.

### Declining content

A composition of a look may declare what it `accepts` (a fixed list of conditions on the post's words, see "Looks as data: the schema").
When the chosen variant (named, or chosen by hash) does not accept the post, the next variant of the kind is used, wrapping round, and
the render's notes say which one was drawn instead; when none accepts it, the post is refused. The shipped retail look's Mantra uses it
for its 22 character rule.

### Picture placements

A vault picture's usage rule says where a design may draw it: `main` (the post's picture, framed, cropped to a shape, taped on, in a
phone, a portrait picture or a round picture of a gallery), `background` (a picture that fills the whole page) or `element` (a brand
graphic or cut-out the composition places). Each element type that draws a picture declares which picture it reads (`reads`: `image`,
`avatar`, `gallery` or `graphic`) and its placement (`picture` in `lib/design/look-elements.ts`): `photo-row`, `taped-photo`, `device`
and `avatar` are `main`; `graphic` is `element`; a slanted split (`seam`) whose upper part is the picture is `background`; a `photo` is
`by-place`: its box is worked out as the interpreter places it (pixels, anchors from any pair per axis such as left and width, the
grid, the look's margin and frame tokens, `dx`/`dy`, bleed (a place's least height is not handed to children), and inside a placed box measured from that box's
padding edge, inside its border, with the box's size less its padding, as the interpreter hands it to its children), and it is a
`background` when that box covers the whole page, else `main`. Where the look does not fix its box (it sits in a flowing box, which
grows with its content and least height, or it or a box round it is turned), it counts as both, so a rule must allow both, unless
what the look does fix keeps it off the page's edges (a set width or height smaller than the page; turned, a box narrower than the
page's narrow side). Over the whole page only a plain or rounded rectangle is a `background`: a `card` or `print` picture stops
short of the edges inside its mount, and one cut to a `circle`, `oval`, `pill` or `arch` leaves much of the page empty, so each
counts as both. Every picture of the shipped looks has exactly one placement. The check is mechanical: no scrim or overlay changes it. `test-design-rule-placements.ts` reads the code
of every element type and fails when one that draws a picture declares nothing.

`usedComposition(look, spec, { shipped })` (`directions/index.ts`) names the look's composition that draws a post,
`{ kind, variant, name, fellBackFrom?, own? }`, chosen by the same function as the renderer (`pickVariant`), so a variant passed over
for a post without a picture, or one that declines the words, is reported as the renderer reports it. A post with its own design
(`design.composition`) is judged on the look's variant it falls back to when a check on the page refuses its own design (`own: true`);
`null` when no composition of the look takes the post. `pictureUses(look, spec, { shipped })` lists each picture the post uses,
`{ field, ref, vaultId, placement, from? }`: `field` is `image`, `avatar`, `gallery[<index>]` or `graphic:<id>`; `vaultId` is the vault
item a `vault:<id>` ref or a graphic names; with an own design, the placements of both designs. A picture of the post that no design
draws has placement `null`, and a usage rule refuses it. A carousel is asked page by page. `postCompositionGraphics` and
`postCompositionDevice` use the same chooser (`postComposition`).

### Design usage rules

A design (composition) of a company's own look has a usage rule like a vault item: when it may be used (any time, a window of days,
or only for chosen occasions), most uses, days between uses, most in one batch and networks. It is edited under "When to use this
template" in the design editor and does not change the design or its checks. Only an own look has these rules; the engine's
shipped looks have none, and a copy of one is an own look. `usedComposition` names the design that draws each page, and that
design's rule is judged for the post. A look's rule never reaches the page: it decides whether a design may be chosen, not how it
is drawn, so no render changes. A brand graphic or cut-out a look's own design places is held to its own item's rule (where,
days, networks, topics) but is not counted as a use; one a post's own design (`design.composition`) places is counted like a picture
the post chose. `pictureUses` marks each graphic with the composition that placed it (`from: 'look'` or `'own'`; placed by both, it
is `'own'`). A picture of a template pack (`pack:<sha256>`) is template data, not a vault item: it carries no usage rule and is never a picture
use (`pictureUses`, `compositionGraphicRefs` and `compositionPictureUses` list vault ids only; `compositionPackRefs` lists the pack pictures).
The rules and where they are checked: "Usage rules" in [ai.md](ai.md).

### Carousels of post pages

A carousel may be made of post pages, drawn by the brand's look like single posts:

```json
{ "template": "carousel", "name": "tips", "pages": [
  { "template": "post", "kind": "statement", "label": "Tips", "headline": "Three ways to *save more*" },
  { "template": "post", "kind": "list", "headline": "Start small", "items": ["Set a weekly amount", "Save on pay day"] },
  { "template": "post", "kind": "statement", "headline": "Start *this week*", "sub": "Open the app and set a goal." } ] }
```

- 2 to 10 pages. Page 1 is the cover, the last page the closing page, the pages between are the body: a page's place is its role,
  and nothing else marks it. Each page names its own `kind` (and `variant`, if wanted) and is checked by `postProblems` exactly as a
  single post is, against the brand's look (`postCarouselProblems` in `lib/design/post-spec.ts`).
- Every page must be a post page. The carousel itself takes only
  `template`, `pages`, `sizes` (feed), `name` and `networkSizes`; `sizes`, `name` and `networkSizes` are refused on a page.
- The renderer makes one image per page, in order (`<stem>-1.jpg`, `<stem>-2.jpg`, ...), each drawn with its place in the
  carousel, so a look's folio reads "02/03", and **`<stem>.pdf`**, a PDF of the pages for LinkedIn documents, one page per image,
  each exactly 1080 x 1350 CSS px (810 x 1012.5 pt), no margins, written only when every page was made. Chrome snaps a printed page
  to a grid of about one point (1013.04 pt for this size), so the engine corrects the page box to the true 1012.5 pt without changing
  any byte offset; if it cannot, it warns with the size it got. The web app keeps the page images; it does not keep the PDF yet.

### What the engine checks on a post

Every check of "What the engine checks, by itself" runs: text fit, contrast measured on the pixels behind the text, the
pixel size, the loaded fonts and the glyphs (every character drawn by a font the page embeds). A post adds four, measured by the page itself (`postMetrics` in `lib/design/runtime.ts`) and
judged by `findPostProblems` in `lib/design/checks.ts`, with the numbers in `POST_LIMITS`. A failed check refuses the render
with a sentence that says what to change.

| Check | Rule |
|---|---|
| Emptiness | The largest rectangle that no text, picture or deliberate filled device covers is at most 45% of the page. A composition may declare a calm area (`calm: { maxShare }`, above 0.45 and up to 0.8) and is then held to that. A decorative pattern (a look's `backdrop`) covers the page only where its pixels show it: the renderer hides everything but the patterns, takes a picture of the page, and counts a 20 px cell as covered when, in a window round it (twice the pattern's spacing, inside the pattern's box), the brightest and darkest 5% of the pixels differ by at least 1.5:1 (`patternCover` in `lib/design/runtime.ts`). A quiet pattern, and the faded part of one, stays empty space. |
| Scale | The headline (or the big numeral) is at least 2.6 times the largest body text, judged at the size it was designed for, before the fit loop shrank it. |
| Levels | At most three sizes of type, sizes within 2 px counting as one. A headline fitted line by line counts as one level. A design written as data may allow four or five (its `levels`, below); the page is then held to a hierarchy instead. |
| Grid | Every text block's left edge (or right edge, or centre) sits on the margin, a column line or the page centre, within 2 px. A block marked `data-grid="skip"`, and a block inside `data-deco`, is not judged. |
| Edge | No line of text has its ink within 10 px of the edge of a straight filled shape (a block, a filled box, a sticker, a gradient area, a badge), nor crosses it, nor sits that close inside it. Turned text and turned shapes are left out; a shape is judged by its rectangle. A look may let one text cross the edge of one shape on purpose (`overlap`, below): only that pairing is skipped, every other shape is still judged, and the words are then measured for contrast part by part. |

**Words that cross a shape's edge on purpose** (approved by the owner on 22 Nov 2026). A headline breaking out of its panel or running across a circle
is allowed only when the look says so for that text: the shape carries a `key` (one of `a` to `f`), the text an `overlap: { with: <key> | "any-shape",
allow: true, outline? }`. It is author intent, never a default, and it changes only the edge check for that pairing (`crossesOnPurpose` in
`lib/design/checks.ts`). Everything else is still measured: the fit check, the overlap of text with other text (a headline's emphasised phrase now
counts with its headline there and at the margins), the enlargement and pixel size, and the contrast, which is judged on each part of the words on its
own: the runtime cuts the words' rectangles at the edges of the shapes they may cross and measures each side on its own pixels (`measure` in
`lib/design/runtime.ts`, `partContrast` in `lib/design/render.ts`), so words that run from a dark panel onto a light page must read on both, even
where only a sliver of them crosses. Words that cannot read on both may carry an outline (`overlap.outline: { colour, w }`, 2 to 12 px): a part then
passes when the letters reach the target on its pixels, or when the outline does AND the letters reach it on the outline, and only when the outline is
at least 3% of the type size. The look's static check holds the same rule by the ink table: the ink must read on the shape and on the ground, or the
outline on the one it does not and the ink on the outline.

A chart adds one more, with the layout checks (`findLayoutProblems`, kind `chart`): every mark of a chart (its stroke and dots included)
and every word of it stays inside the chart's box, measured on the page (`charts` in `measure()`); a mark or a word more than a pixel out is
refused. Its words are ordinary measured text: each label and value is a run in a cell (`data-cell`) as large as the chart's geometry made
room for, so a value too wide for its bar's slot is refused by the fit check (never drawn over its neighbour), and the contrast check reads
the pixels under each word with the bars, lines and grid drawn and only the words hidden. The chart's own words are exempt from the "text
meets the edge of a block" rule against its own box, because they sit at its edges by design (labels on its foot, values on its bars): they are
held to their cells instead (the fit check refuses a word that runs out of its slot) and their ink to the box (the `chart` check above). Every
other text keeps 10 px off a chart's box like off any block (the box is added to the shapes in `postMetrics()` with its index, and a word
inside it is matched to it). The data marks (bars, a line and its dots, a donut's share, a progress bar's fill, tagged `data-mark`; not the
grid, the baseline, a track or an area's light fill) need 3:1 against the surface behind them (WCAG 2.2, 1.4.11, `MARK_CONTRAST` in
`render.ts`): the page samples points inside each mark's fill or stroke, reads them as drawn (a see-through colour as it looks) and again
with the words and the marks hidden, and judges the worse side as for text; a mark below 3:1 is a warning that names it. The scale of bars, a donut and a progress bar always starts at zero (a bar's length is its value). A line, an area
or a sparkline starts at zero too, unless its look sets `trim` on the chart element (an explicit choice of the look, refused on a design that
draws bars): then the axis may start at the round value just below the lowest point, and never below zero for positive data.

**More sizes of type, in a hierarchy (`levels`, approved by the owner on 22 Nov 2026).** A composition of a look may declare
`levels: { max, ratio? }`: `max` 4 or 5 sizes of type (3, the rule above, when left out), `ratio` 1.2 to 2 (1.25 when left out). It is the
author's choice for that one design, never a default, and it is checked on the sizes the page really sets (`hierarchyProblems` in
`lib/design/checks.ts`, from `data-levels` and `data-ratio` on the page): at most `max` levels (sizes within 2 px are one; a block fitted
line by line is one level at its smallest line); each level at least `ratio` times the next smaller one (the smaller level's largest size
against the larger level's smallest), so a price badge, a label, a headline and a sub line can sit on one page but a scatter of near sizes
is refused; and the headline (or the big numeral) above every other text by more than 2 px. Scale, fit, contrast, enlargement and the grid
are checked exactly as on any page. `validateLook` holds the same rules on the sizes it knows (a ladder's first step, a fixed size) and
refuses `levels` outside those bounds, a `ratio` with three levels, and any other key. The design editor offers Three, Four or Five under
"More", the ratio under Fine-tune.

Two rules about fit. A post's headline may shrink to 82% of its designed size (`POST_MIN_SCALE` in `render.ts`); below that
the render is refused with "shorten the headline to about N characters", an estimate from how much of it fitted. And a
headline set by `fitLines` (a headline stacked so that each line fills the measure) is sized line by line between a `floor` and
a `cap`; if the words would need a line smaller than the floor, or more lines than the box allows, the render is refused with
the same kind of character estimate. Nothing is squeezed past these limits, and no check is weakened to make a picture pass.

### Contrast of large display type (`contrast.display`)

On a post the contrast check holds text to a target chosen by its **rendered size**, not by its role alone.
Text that is at least **64 px** on the 1080 px wide feed canvas (`LARGE_DISPLAY_PX` in `lib/design/checks.ts`; about 24 CSS px at
phone size, the large-text threshold of the accessibility standard) at a weight of 400 or more, and whose role is a headline, a
big figure (`stat`), an accent phrase or a label (a fitted headline and a sticker's words included), is judged against the brand's
`contrast.display`. The same role set smaller keeps its own target (`contrast.headline` 7:1 for a headline or figure, the body
target for body roles, `contrast.label`/`accent` as before), so a headline the fit loop shrinks under 64 px must then meet the
stricter target (`postContrastNeed`).

`contrast.display` is a number from 3 to 7, 4.5 when absent; `validateBrand` refuses anything outside it, so 3:1, the minimum for
large text, is a floor. It is a brand accessibility setting, not a design setting: a look cannot carry it, and every other
role is untouched. The palette of a post page (`colour.ts`) uses it instead of the old hard 7:1: the brand's primary
colour stays the field as it is whenever the light or the ink reads on it at the target, and is deepened (by the smallest step that
passes) only when neither does. A composition that sets small body text directly on the field (`bodyOnField`: retail's Stack and
Seam) needs the stricter of the display target and `contrast.sub` there, so its field is deepened as before; a low-contrast accent
still never becomes small text. The web app sets it in Settings, Brand and look, Colours ("Contrast for large headlines": Standard
4.5, High 7, or a custom value from 3 to 7, with a note under 4.5).

### Fonts

The engine ships the families the shipped looks use, under the SIL Open Font License 1.1, with the licence text (`OFL.txt`) in each
folder under `packages/engine/design/fonts/`: Fraunces (variable, weights 300 to 600, normal and italic), Source Serif 4
(400, 600, and 400 italic), Hanken Grotesk (400 to 800), JetBrains Mono (400 to 500), Archivo (variable weight and width) and Anton (a heavy condensed display face, one weight, 400).
Inter and IBM Plex Mono were already there. Noto Color Emoji (OFL, a COLRv1 colour font in eleven unicode-range slices, 2.1 MB in all) is
embedded only on a page whose words hold an emoji (see "Emoji"); `fonts/emoji.json` lists its slices and `emojiLibraryProblems()` checks
them. Several faces lack currency signs their `latin-ext` range names (Hanken Grotesk has no cedi, naira, rupee, won, shekel or lira; JetBrains
Mono lacks most), which a server without a matching system font drew as an empty box ("GH₵ 0" in a price pill). The currency fallback, a Noto Sans
subset of the currency signs (OFL, normal and italic, weights 100 to 900, `fonts/noto-sans/`, listed in `fonts/symbols.json`, checked by
`symbolsLibraryProblems()`), and a Noto Sans Symbols subset of the arrows U+2190 to U+2199 (`fonts/noto-sans-symbols/`, which Inter, Hanken
Grotesk and IBM Plex Mono lack), are embedded under the alias `VF Symbols` on any page
whose words hold a sign from U+20A0 to U+20C0 other than € or an arrow, and named in every font stack right after the role's own font and the emoji font; the role's font still draws
every sign it has. With it, € £ $ ¥ ₦ ₵ ₹ ₱ ₩ ₪ ₺ ₴ ₽ render in every shipped look (`test-design-glyphs.ts`), and the glyph check (see "What the
engine checks, by itself") refuses any character that no embedded font draws. Files are woff2, `latin` and `latin-ext` subsets only (and the
currency subset of the fallback). `fonts/library.json` lists
each file, and `fonts/README.md` gives each family's source URL, the fetch date, the axes and the file sizes; `libraryProblems()`
(`lib/design/font-library.ts`) checks that every listed file exists and is a woff2. A page embeds only what it uses: the faces
of the roles its composition draws in, the `latin-ext` file only when a character of its words needs it, each as one
`@font-face` with a `data:` URI under an alias (`VF Fraunces`, so a brand's own fonts of the same name never clash). A brand
that supplied its own display or label font keeps it where the look draws with the brand's fonts.

### The kit the interpreter draws with

A look's compositions are data (see "Looks as data: the schema"); the interpreter (`lib/design/directions/interpret.ts`) draws each
element with the builders of the kit, the context made by `makeContext` in `lib/design/directions/kit.ts`. Its stylesheet is the shared
`kit.css`. All positions are in feed pixels. What the kit offers:

- **Grid**: `col(i)`, `colR(i)`, `span(a, b)`, `gridLines()`, and `margin`, `grid`, `W`, `H`, `tokens`.
- **Words** (the only way spec text reaches the page): `has(f)`, `chars(f)`, `text(f)` (escaped, one line), `fmt(f, { highlight })`
  (escaped, `*phrase*` as emphasis, `\n` as a break, optionally on a highlight bar), `items()`, `brand`, `labelOrBrand()`,
  `folioText()`.
- **Type**: `type`, `label`, `body`, `display` (size-dependent tracking and leading), `fitLines` (each line as large as fills the
  width, between `floor` and `cap`), `group` with `flow: true` blocks, `flowBlock`, `folioMark`, `verticalLabel`.
- **Boxes and shapes** (generic): `box` (a container: fill, ink, `rot` with `origin`, hard `shadow`, `ring`, `border`, `pad`, `radius`, `clip` polygon, `flex`, `flow`, `grow`; a turned box carries `data-tilt`, so its text is measured in slices along its own direction), `band` (a turned full-width slab with overscan), `shape` (`circle`, `pill`, `tile`, `stamp`), `run` (a text run inside a box or shape), `echoStack` (a phrase repeated as outline rows around one solid row). `fitLines` also takes `valign`, `role`, `what`, `trail`, `flow` and `key`; a sub line with `data-dropsub="key:n"` is left out when the headline with that key sets in n lines or more; `fmt` takes `breakBefore`; `emphasisParts` splits a headline around its emphasis.
- **Devices and pictures**: `rule`, `block`, `sticker`, `highlight`, `wordmarkPattern`, `frame`, `keyline`, `photo` (shapes
  `rect`, `circle`, `arch`, `rounded`; treatments `grey`, `multiply`, `grain`), `print` (a framed print), `logoHtml`.
- **No free strings.** No builder takes a style, a class or an attribute written by a composition (`extra`, `cls` and `attrs` are refused).
  What they stood for is a validated parameter: `variant` (a name from the direction's `tokens.variants` or the kit's, mapped to a
  class), `nudge: { x, y }` (margin, within 96 px), `flexNone`, `alignSelf`, `minH`, `slant`, `split`, `band`, `key`, `follow`,
  `dropSub: { key, lines }`. Sizes and room are measured on the page, not estimated from a number of characters: `steps` (a ladder,
  largest first) with `maxLines` and/or `maxH` sets a text at the largest step it fits at; `fitLines` takes `h: 'auto'` (the height of
  its own flex slot) and `w: 'fit'` (its own natural width, between `minW` and `maxW`).
- **Element addresses.** Every element a builder makes carries `data-el`, its index path among the addressed elements (digits and
  dots, document order; `numberElements` in the kit), and the runtime's `postMetrics().els` lists a rectangle for each one. `renderImage` returns that list as `els` for a `post` (the web app's design editor reads it), and `designBlockProblems` holds a `post` to the brand's own look (`loadLook` in `lib/design/brand.ts`: the entry of `brand.looks` that `style.direction` names) when it has one.
- **Palette contract.** `palette(brand, need)` returns colour roles only (every value `#rrggbb` or `rgba(...)`); the non-colour facts
  of the derivation are `paletteFacts(brand)`: `{ accentInk: boolean, accentShift: number }`.
- **Colours** are names, never literals: `paper ink white dark primary field on-field gold gold-deep accent accent-dark
  on-accent on-primary body soft muted body-dark muted-dark rule rule-soft rule-dark rule-field accent-type body-field field-deep paper-warm light-tint field-text` (`COLOUR_NAMES` in the kit). `onColour(bg, light, dark)` picks the type colour with more measured contrast on a field, and `textSafe` moves a colour toward the ink until it reads on a ground.
  `lib/design/directions/colour.ts` works them out from the brand's own colours and deepens any that must carry type until it
  meets the brand's contrast target.
- **Data attributes** the checks read, written by the helpers: `data-role` (what a text is: headline, stat, sub, item, label,
  meta, folio, accent), `data-scaled` (a text the page scales with the headline), `data-grid` (`left`, `right`, `center`, `skip`), `data-fill` (a deliberate filled device, which counts as
  covered for Emptiness), `data-deco` (a texture, not type), `data-bleed` (an edge a block may leave the page by) and
  `data-calm`.

**The untrusted-text rule applies to the kit.** The words of a post may come from a program working from web research.
No element ever writes a spec value into HTML itself. Markup is a class (`Markup`) that only `ctx.fmt()`, `ctx.text()`,
`ctx.items()`, `ctx.brand` and the tag `m` (`` m`<b>${x}</b>` `` escapes every value) produce; every builder that takes HTML
refuses a plain string, and positions, sizes and colour names are checked (finite numbers, names from the list, class names
from a fixed alphabet). Never write a raw `${spec.x}` in the kit or the interpreter (rule 11 in `AGENTS.md`).

`test-design-directions.ts` checks the builders, the hostile-text cases over every shipped look, the sheet and its policy, and the
measured checks. To look at the shipped looks side by side, use the contact sheet:

```sh
node packages/engine/scripts/direction-sheet.ts [--content file.json] [--brand brands/demo] [--looks clean,loud] [--look file.json]
     [--kinds statement,figure] [--variants all|0|0,1] [--name "Brand name"] [--out out/directions] [--thumb 400] [--copy sample|stress|minimal]
```

It draws the same designs in every look with one brand pack, writes `out/directions/<look>/<kind>-<variant>.jpg` and one labelled
`out/directions/sheet.jpg` (rows are kinds and variants, columns are looks; a look without a variant shows a gap, a refused design
shows the reason). The default content, `packages/engine/testlib/direction-sample.json`, is a fictional coffee roaster with one design
per kind and only the synthetic demo pictures. The tool needs Chrome, runs one Chrome at a time, and writes only under the repository;
`out/` is ignored by git. Look at every picture it writes.

## What is weak or unverified

- A page that takes its background colour from a picture (`colour.fromPicture`) decides from three strips of the picture's edge,
  calibrated on one brand's photo library (`EDGE_LIMITS` in `lib/design/edge.ts`, checked on real files by `test-design-edge.ts` when
  they are present). A photo near a limit can go either way: look at every image, and move the crop with `focal` if it matters. A
  treated photo is judged on its treated pixels with the same limits, which were calibrated on untreated photos.
- The example batches (`batches/example-launch.json`, `batches/example-editorial.json`) are format examples for the demo brand,
  with synthetic pictures and invented figures, not sets to post. Every post in them is a `post` drawn by the Clean look, the demo
  pack's (`test-shipped-data.ts` checks them and every pack's example batches against their look).
- Contrast is measured, but a pass does not mean the picture is pleasant: busy backgrounds can pass under a scrim and
  still be hard to read. Look at every image.
- The carousel PDF's page box is corrected after Chrome prints it (see "Carousels of post pages"); it was read back with poppler's
  `pdfinfo` and macOS, not with every PDF reader.
- Chrome versions: the tests run with current Google Chrome on macOS and Linux. The container's Debian Chromium is
  checked by `deploy/check.sh` with one page only.
- Images are checked for pixel size and loaded fonts, not for correct language, facts or figures. Check the numbers.
- The edge check (text near or across the edge of a shape) judges a round shape on its real outline: the page reports each shape's corners
  as it resolved its `border-radius` (a circle, an ellipse, a pill, a rounded box; `radii()` in the runtime), and `inkGap` in `checks.ts`
  measures the words to the curve (inside: the room above and below them at every x they span; across: crossing; outside: the distance to
  the outline). Words that cross a rounded shape on purpose (`overlap`) are cut for the contrast check on its curve too, in 4 px cells. A
  shape turned with its box, or clipped to a polygon, is still left out of the check, as before.
- A pattern's cover (emptiness) is read against what is under it: the page with its words hidden, once with the patterns and once without
  them, so a pattern over a panel of its own colour covers nothing there.

## Looks as data: the schema

A **look** is a design system written as data, so that it can be
shown in the panel, copied, edited and checked without a developer: the tables, the validator, the catalogue the panel draws its controls
from, the brief the AI and the post editor read, and the renderer that draws a look (`directions/interpret.ts`, the primitives). The
engine's own retail, swiss, soft, bloom, clean, loud, ledger, studio, roast, plate and guide looks are shipped in this format (`lib/design/looks/*.look.json`). All of it is pure (no Chrome) and lives in `packages/engine/lib/design/`:

| File | What it holds |
|---|---|
| `look.ts` | the public API: `validateLook`, `validateLooks`, `lookCatalogue`, `lookBrief`, `normaliseLook`, `lookHash`, and the defaults |
| `look-elements.ts` | the tables: kinds and fields, fixed lists, limits, the common properties, the element types, the look-level sections |
| `look-validate.ts` | `validateLook`: guard pass, descriptor-driven checks, placement, composition rules |
| `look-desc.ts` | the descriptor builders and the fixed lists the tables are written with |
| `look-static.ts` | the static design checks (they need no picture) |

Two partial sample looks, `packages/engine/testlib/looks/retail.sample.json` (Frame pop, Stack, Mantra, Blocks) and `swiss.sample.json` (Grid photo,
Poster, Rows), are test fixtures only; the shipped looks are the full ones (see "The shipped looks and the engine's hooks"). `test-design-look.ts`
holds the fixtures, the catalogue and the validator together.

**What a look is.** `{ schema: 1, id, name, description, origin, canvas, fonts, type, colour, devices, photo, logo, dials, compositions }`.
The sections hold numbers in bounds and names from fixed lists: `canvas.feed` (margins, a grid of 1 to 24 columns, a gutter, rows, the
height of a top label row, extra text lines), `fonts` (four roles, each a library family with its weights, the brand's own font, or a font of the template pack),
`type` (display, body, item, label and numeral styles), `colour` (the logic, the field colour, the sticker colour, whether the accent may
be type, which page colours compositions may use), `devices` (rules, frame, highlight bar, hard shadow, six named angles, the top label
row, the folio, the brand-name pattern), `photo`, `logo` and `dials` (tilt 0 to 1.5, density, weight shift). A look names **no hex
colour, no CSS font name, no asset path, no URL, no brand id**: colours are palette roles, families come from `design/fonts/library.json`.
`origin` is `"shipped"` (only the engine's own looks, `validateLook(look, where, { shipped: true })`), `copy:shipped:<id>` / `copy:own:<slug>`, or
`"starter"` for a look started blank (below).

**The blank starter.** `look-starter.ts` holds the look a brand starts from when it starts blank, as data: `starterLook({ id, name })` (a fresh
copy, origin `"starter"`) and `starterComposition(kind)` (the plain design of one kind, for "Add a blank design"). It is not a shipped look: it is
not in `shippedLooks()` and never in the gallery. Its settings are neutral and take the brand's own fonts (every font role is `source: "brand"`)
and colours (palette roles): margins of 72, a six column grid without rows, tonal colour with the page colours most designs use (paper, dark,
tint, field, soft), the logo at the top left. It has one plain composition for every kind, on paper: a headline and a sub line (a statement), a
big figure with its unit and a sub line (a figure), a headline over numbered rows (a list), the quotation centred with who said it (a quote), a
headline and sub line over the picture (a photo), a headline, the event line and a sub line (an event), a headline, the tag on a pill and a sub
line (an offer). `test-design-look-starter.ts` holds it to `validateLook`, checks that a design of every kind from the shipped looks fits it,
and draws every composition from sample, stress and minimal copy in three sets of brand colours through every page check.

**A design brings no typefaces.** A composition names the look's font roles (`display`, `text`, `label`, `mono`, and a text element's `font`) and
palette roles, never a family, a size scale outside its own ladders, or a colour. Copied into another look, it is drawn in that look's fonts,
colours and type settings; there is no per-composition override of the look's fonts.

**A composition** is `{ kind, name, describe, ground, fields, accepts?, calm?, levels?, fit?, elements }` (`levels`: see "More sizes of type"). `kind` is one of the seven post kinds;
`fields` names the post fields it draws, each with `required` and `max` (never above what a post allows, and the kind's own required fields
must be required); `accepts` holds rules on the words it can draw (`{ field, part: all|pre|phrase, maxChars }` or `{ field: "items", min, max }`),
and when they fail the next variant of the kind is used. Its id is derived, `<kind>/<index>` among the look's compositions of that kind, never
stored. At most 21 compositions, at most 3 of a kind.

**The elements** (a composition's `elements` is a tree: at most 40 elements, at most 4 levels deep):

| Type | What it is |
|---|---|
| `box` | A container; items flow in it in a column or a row, or sit at places of their own; fill, padding, shadow, turn |
| `text` | A field of the post (or the brand name, the folio, an index) in one of the look's type styles; part, split, format, size or size ladder, emphasis |
| `fitted-stack` | A headline sized by the page to fill its box: `lines`, `fill` or `block` |
| `numeral` | A figure or date as large as the width allows, with an optional unit |
| `mantra-rows` | The first part of the headline repeated as outline rows, the emphasis once, solid |
| `rows` | One row per list item (or event part): number, tile, alternating fills and turns, rules, a dotted leader to a price. One per composition |
| `photo` | The post's picture: rect, circle, arch, rounded, card or print, with treatments |
| `seam` | The page cut by a slanted edge (picture or colour above, a colour role below); items flow in the colour below and one sticker may sit on the edge |
| `band` | A turned full-width band (wider than the page, so its ends never show) |
| `sticker` | A circle, pill, tile, stamp or seal carrying a short field or text items |
| `rule`, `block`, `frame`, `keyline` | Lines, solid blocks, the page frame, a thin outlined box |
| `glyph` | A decorative mark from a fixed list (opening and closing quotes, `&`, `№`, arrows) |
| `meta-row` | The top label row, built from the look's own cells |
| `wordmark-pattern`, `scrim`, `punch-hole` | The brand name as texture, a dark fade behind text over a picture, a punched hole |
| `gradient` | An area filled with a linear or radial blend of two or three colour roles |
| `overlay` | A colour role laid over a full picture (even, or strongest at the foot or the top), measured so the words on it read |
| `graphic` | One of the brand's graphics or cut-outs (vault id), at one of nine slots, sized, turned, mirrored, a recolourable one in a colour role |
| `info-rows` | The post's `info` rows (When, Where, Book on ...): a fixed label and its words on each row, beside or stacked |
| `button` | A call to action shaped like a button: the `cta` (or `tag`, `label`) on one line in a pill, rounded or square box, with an optional icon |
| `photo-row` | The post's `gallery`: two to five pictures in a row, each cropped to a circle, with optional names under them |
| `taped-photo` | The post's picture pasted on like a print: an optional paper mount, a line round the picture, strips of tape on two or four corners, turned as a whole |
| `paper-texture` | A light paper grain over the page or an area (decoration, never a fill the checks count) |
| `icon-badge` | One of the engine's own icons (`lib/design/icons.ts`) drawn large: bare, or on a round or rounded badge in a fill colour (a shield on a trust page, a tick, a small sticker beside a big figure) |
| `chart` | The post's `chart`: bars, bars across, a line, an area, a sparkline, a donut or a progress bar, in the brand's colour roles with one highlight colour |
| `ribbon` | A straight band across one corner of the page at 45 degrees, in a colour role, with an optional thin stripe of a second role on its corner side; no words |
| `avatar` | The post's `avatar`: one portrait picture of the person quoted, round, rounded or square, cropped round its focal point, with an optional ring in a colour role; beside the name in a row, or above it |
| `device` | The post's picture, a bare app screenshot, on a phone (camera island or notch, side buttons) or a tablet the engine draws round it in a light, dark or brand-colour finish, with a small lean and a soft shadow; a capture that already has its phone drawn is shown as it is |
| `backdrop` | A decorative background: dots, halftone, a grid, stripes, rings, waves, a soft blob mesh, confetti, plus marks, a checker or the page grain, in one or two colour roles, over the page, a panel's area or fading out |
| `art` | Decorative vector shapes behind or around the words: circles, ellipses, rounded rectangles, rings, arcs, lines, paths of M/L/Q/C/Z commands, dots and stripes, in colour roles or gradients of them; at most 24 shapes and 400 path points a composition (see "The art layer") |

A `text` with `source: "swipe"` writes "Swipe" and the engine's arrow icon, only on a carousel page that has a page after it (its place in the carousel); on a
single post, a post placed in a batch and the last page it is empty. A pill and the punctuation right after it (`[[an app]],`) are kept on one line, the mark snug against the pill (the pill drops its outer margin on that side and the page pulls the mark in by its own side bearing, so its ink starts 0.02 em after the pill's edge in any face), and a pill's
padding (0.08 em above, 0.14 em below) covers the whole height of its words, so the contrast check reads them on the pill.

A headline `text` also takes `pills` (`shape` pill, soft or outline; `fill`, a fill role, none for an outline; `ink`, which must read on the
fill, or on the page for an outline) and `icons` (`colour`, a role; the words' own colour when left out): how its `[[pill]]` words and `{{icon}}`
marks are drawn; `icons.badge`, a fill colour role, sets each icon in a small round disc of that colour, like a sticker in the line. Both are refused on any other field, on a part of the headline, with `tiltBar` or `vertical`, and they do not exist on a
`fitted-stack` (the page rebuilds a fitted headline from its words, so its marks are always plain).

**Swashes (`swash`, approved by the owner on 22 Nov 2026).** A headline `text` in display type (or a `fitted-stack` of the headline or the
quote, by lines or as a block) may carry a decorative flourish against one of its words: `swash: { shape, word?, colour?, weight?, overlap? }`.
`shape` is one of the engine's own: `underline` (a brush underline under the word), `swoosh` (dips under the word and flicks up past its
end), `tail` (from the last letter, out and curling back under the word) and `loop` (a loop from the first letter running on under the
word). `word` is `first`, `last` (the default), `phrase` (the emphasised phrase, on the line of its last word) or the nth word, 1 to 12 (a
shorter headline uses its last word); the punctuation that closes the word belongs to it. `colour` is a palette role (`accent` by default),
`weight` `fine`, `medium` or `bold` (0.035, 0.055 or 0.08 of the letters' size), `overlap` true lets it cross the headline's other words.
Why drawn flourishes and not a font's swash letters: no font the looks use has swash glyphs, a swash letter would tie a look to one family
(and a brand font may have none), and its ink would reach outside the box the checks measure. A drawn swash works with every font, takes
any brand colour, and is measured: the page (`placeSwashes` in `lib/design/runtime.ts`, after the fit) reads the word's box and baseline
from its own font, builds the curve from a fixed table of control points (numbers relative to the word's width and size), draws it as a
tapered SVG outline of numbers only behind the letters, and `swashProblems` in `lib/design/checks.ts` holds every point of the stroke
against the ink box of every word and punctuation mark on the page: it may touch only the word it is drawn against (and, with `overlap`, the
other words of its own headline), never other text, and it must stay on the page. The contrast check then measures the words on the pixels
with the swash under them. `validateLook` refuses a swash on anything but a whole display headline or quote, on a turned line or inside a
turned box, a sticker, band or seam, more than one per composition, and any value outside these lists. The design editor offers the shape
and the word as chips (Swash: Off, Underline, Swoosh, Tail, Loop; Against: First word, Last word, Emphasis), the rest under Fine-tune.
Bloom's Moon statement draws a tail under the headline's last word.

**Emoji (`emoji` in `brand.json`, approved by the owner on 22 Nov 2026).** Off by default: a post whose texts hold an emoji is refused
("emoji are off for this brand"). With `"emoji": true` (Settings, Brand, Voice and spelling: Emoji in post images) each text of a post
(every field, each list item, info value and picture caption) may carry at most three emoji, and only real ones: every character
cluster that looks like an emoji must be one of Unicode's recommended emoji (`\p{RGI_Emoji}`: single emoji, skin tones, flags, keycaps,
tag flags and ZWJ sequences); a stray joiner, a lone flag letter, a doubled skin tone or a tag run is refused (`lib/design/emoji.ts`). A plain
text symbol (©, ™, ☺ without the emoji selector) is text, as before. An emoji counts as two characters towards a field's limit. The brand's
name never takes an emoji. Emoji reach the page as text, escaped like every other letter, and are drawn with the engine's own colour emoji
font, Noto Color Emoji (OFL, a COLRv1 build in unicode-range slices, `design/fonts/noto-color-emoji/`, listed in `design/fonts/emoji.json`):
a page whose words hold an emoji embeds only the slices they need, as `data:` URIs, and puts `VF Emoji` in every font stack right after the
role's own font. Nothing is fetched. The fit, contrast and grid checks measure emoji like any letter. The AI is told `brand.emoji`; with it on
it may use up to three per image text (never in a caption, the brand name or a series mark), and its post checks take out emoji the brand
does not allow (all when off, broken ones and any past the third when on) before the design is checked. Tallyho turns emoji on; the loud
look's Letter statement shows them.

Common to most: `place` (exactly one of a grid position, pixels, an anchor, or an inset of the page, margins or frame; a flow child of a
box has none), `bleed`, `rot` (a named angle or -15 to 15), `origin` or `originPct`, `skew` (a plain block only), `z`, `when` (`{ present }` / `{ absent }`), `fill`, `ink`,
`shadow`, `ring`, `border`, `pad`, `radius`. Lengths are a bounded number or a token (`margin`, `gutter`, `col`, `frame`, `frame+pad`);
there is **no arithmetic, no reference between elements and no free string** (only `name`, `describe` and `description` carry text, one line, no
control characters). A key named `render`, `__proto__`, `constructor` or `prototype` is refused anywhere. `lookCatalogue()` lists every
element, property, range and fixed list with a label and a line of help in plain words; the validator is driven by the same tables.

**Properties that join others.** Each is a table entry, so it is in the catalogue and refused value by value like the rest; the rules that
need two properties are listed here.

| Where | Property | Rule |
|---|---|---|
| any element that lists it (`box`, `text`, `fitted-stack`, `numeral`, `mantra-rows`, `rows`, `sticker`, `rule`, `block`) | `before` | Whole pixels -40 to 120 of extra space above an item flowing in a box, on top of the box's gap. Like `grow`, `minH`, `w` and `h`, it is refused on an element placed at the top of a composition and on a child that has a place |
| `place` | `minH` | Whole pixels 0 to 600, with any form of place: the least height of what is placed (a box grows with its content). The static checks take it as the least extent |
| `place` | `square` | A grid place only. When true the height is the width (a `w` modifier, else the columns); with rows, `alignY: "bottom"` puts it at the foot of its rows, `center` in the middle, otherwise at the top. A square place may not also give `h` |
| `text` | `track`, `lead`, `font` | Letter spacing in em (-0.1 to 0.3), line height as a multiple of the size (0.8 to 1.6) and which of the look's fonts (`display`, `text`, `label`, `mono`); left out, the style's own |
| `text` | `weight` | A whole number 100 to 900 that the font of its role lists in `fonts.<role>.weights`: its own `font`, else the style's (display and numeral use `display`, body and item `text`, label `label` or `mono` as `type.label.role` says). Checked for library and pack fonts, as the type weights are |
| `text` | `dropWhenTight` | Leaves the text out when the composition's headline sets in three lines or more. At most one text of a composition may set it, and the composition needs another headline `text` (field `headline` or `quote`) or a `fitted-stack` on the headline to measure |
| `text`, `sticker` | `ladder.maxLines`, `ladder.maxH` | Optional: the page measures the words and takes the largest step at which they take at most `maxLines` lines (1 to 8) and are at most `maxH` pixels tall (40 to 900). The ladder rules (shortest text first, sizes never grow, the last step reaches the field's maximum) still apply |
| `text`, `numeral`, `glyph` | `textShadow` | `"hard"` (the look's hard shadow, no more needed) or `{ x, y, colour }`: a hard shadow behind the letters, no blur |
| `fitted-stack` | `maxLines` | 1 to 8; at most 5 in `lines` mode, 6 in `block` mode, up to 8 in `fill` mode |
| `fitted-stack` | `lead` | Line height 0.78 to 1.2, `lines` mode only; left out, the headline line height of the look. `h` and `minH` are allowed on a block-mode headline in a flow; nothing requires them |
| `numeral` | `cap`, `min`, `sizes`, `family`, `weight`, `format` | Either both `cap` and `min`, or `sizes` (1 to 8 whole numbers 24 to 900, each smaller than the one before), never both. `family` is `display` (default) or `mono`; `weight` is one the font of that role lists. The least height is `min`, else the last size. `format` is honoured for both fields (`pad2`, `roman` read the first digits; a date format needs `field: meta`, and a meta numeral needs a format) |
| `sticker` | `w` | A number of pixels 40 to 900, or `"hug"`: as wide as its words, between `minW` and `maxW` |
| `sticker` | `minW`, `maxW` | Whole pixels 40 to 900, only with `w: "hug"`, `minW` at most `maxW` |
| `sticker` | `fit` | `{ cap, floor, w?, h?, maxLines? }`: the page sizes the words of the sticker's `field` to fill a box, line by line (`floor` at most `cap`, `maxLines` 1 to 4). Only with a `field`, and never with `ladder` or `textSize` |
| `sticker` | `w: "hug"` rules | A hugging sticker is a `pill`, carries a `field`, has `fit`, and has a height (`h` or `size`) |
| `sticker` | `pad` | The space inside it, as for a box |
| `seam` | `leftY`, `rightY` | `leftY` must be more than `rightY`: the edge rises to the right (the renderer draws only that) |
| `seam` | `lower` | A colour role the panel can be filled with (the same list as `fill`), not a page colour name. Ink on the seam and on its items is checked against it |
| `seam` | `edge`, `gap`, `ink` | The thin edge in pixels, the space from the edge's lowest point to the words, and the ink of the items |
| `seam` | `children` | Items that flow in the colour below the edge, like the flowing children of a box: they take no `place` and no `z`, count as text on the seam's colour (no picture needs to back them) and may use `before`, `w` and the like |
| `seam` | `sticker` | At most one `sticker` element, given as the seam's own property (not in `children`). It is checked like any sticker and counts as an element, one level below the seam; its `place` is required and is an `anchor` or `px` place measured from the top edge of the split (a negative `top` lifts it above the edge); it takes no `z`. `normaliseLook` fills its defaults and `lookCatalogue()` lists it under the seam's `slots` |
| `type.display` | `wordSpace` | Extra space between the words of headlines, 0 to 0.2 em (default 0) |
| `box`, `gradient` | `gradient` | `{ kind: linear\|radial, stops, angle?, at?, shape?, mid? }`: two or three colour roles a panel can be filled with (never a hex), `angle` a whole number 0 to 359 (linear only, 180 when left out), `at` one of the nine points and `shape` circle or ellipse (radial only), `mid` 20 to 80 percent (three stops only). A box takes `fill` or `gradient`, not both. Text on a gradient (its own box, or a gradient area under it) must use an ink that reads on EVERY stop: the worst stop decides |
| `overlay` | `colour`, `from`, `need`, `floor`, `cap`, `fade` | A colour a panel can be filled with; `flat`, `bottom` or `top`; the contrast 3 to 7 the words must reach; the strength range (`floor` at most `cap`, `cap` at most 0.95); `fade` 0 to 800 px, not on a flat overlay. It backs words over a picture like a scrim (the words must lie inside it), and their ink must read on its colour. When the page is made the runtime reads the picture's own pixels under the words and raises the strength from `floor` until they reach `need` (light words: the brightest 5% are held to it; dark words: the darkest 5%), no further than `cap`; the render's contrast check then measures the finished pixels as for every page |
| `graphic` | `ref`, `at`, `size`, `edge`, `dx`, `dy`, `flip`, `tint`, `rot`, `z`, `when` | `ref` a vault id, or a picture of the template pack (`pack:<sha256>`, drawn only when the brand's `packFiles` lists it as a picture; see "Packs: pictures and fonts a look carries"); `at` one of `top-left`, `top`, `top-right`, `left`, `center`, `right`, `bottom-left`, `bottom`, `bottom-right`, inside the margins or, with `edge`, against the page edge; `size` `s`, `m`, `l`, `xl` (0.22, 0.34, 0.5, 0.72 of the page width) or 24 to 1350 px, the height from the picture's own proportions and never taller than the page; `dx` -540 to 540, `dy` -675 to 675; `tint` a fill colour role, drawn only for a graphic marked recolourable (else it keeps its colours, with a warning). It goes on the page, never in a box, and takes no `place`. The picture reaches the page only as the checked `data:` URI of the post's `graphics` (ctx.image); it is a user image, so the enlargement and emptiness checks read it. The text-over-a-picture rule does not judge it (its height is known only when drawn); the contrast check on the pixels does |
| `box`, `block`, `sticker`, `gradient`, `icon-badge` | `key` | One of `a` to `f`: names a filled shape so that a text may cross its edge. Unique in a composition; refused on a box with no fill or gradient, a seal and an icon without its badge (the edge check does not judge those) |
| `text`, `fitted-stack` | `overlap` | `{ with, allow, outline? }`: `with` a key of the same composition or `any-shape`, `allow` must be `true`, `outline` `{ colour, w }` (a colour role, 2 to 12 px). Refused when the key names no shape of the composition or the box the words sit in; at most three texts of a composition cross. The ink must read on the shape and on what the words stand on (or an outline carries a part, see Edge above) |
| `backdrop` | `pattern`, `colour`, `second`, `scale`, `density`, `opacity`, `angle`, `seed`, `mask`, `at`, `radius`, `corners`, `place`, `z`, `when` | Goes at the top of a composition (the place of the panel it decorates, and a layer). `colour` and `second` are colours a panel can be filled with (the accent when left out); `second` only for confetti and blobs, `seed` (0 to 9999) only for them, `at` (nine points) only for rings and halftone, `angle` (0 to 179) only for the patterns with a direction; the grain takes only `scale` (over 40: coarse), `opacity` and `mask` |

**What `validateLook` refuses** (every message says where, quotes only a short plain value, never echoes other input, and is at most 200
characters): unknown keys at every level, wrong types, out-of-range numbers, values outside a fixed list, a family not in the font
library or a weight or width the family lacks, fields a kind does not have, and the static design checks: each required field shown in
every branch of the conditions (the same way of showing a field twice is refused), at most three type levels (sizes within 2 px are one; a
fitted headline counts as one; up to five where the composition's `levels` allows, each step at least its ratio and the headline the largest), ink and fill pairs from a table, at most three turned elements, text turned at most 8 degrees outside a
sticker, text over a picture only with a filled box under it or a dark fade between, and an element running to a page edge only where it
touches that edge (a numeral aside). The render-time checks (fit, contrast, enlargement, pixel size, the four post checks) still run on
the pictures.

**The rule for growth.** No expressions, no references between elements, no free strings. A new capability is a named primitive with a
parameter table of at most about eight validated parameters (a new entry in `ELEMENTS`, and later `directions/primitives/<name>.ts` with its
CSS and runtime hook), never a new kind of value in an existing property.

**Limits.** 21 compositions, 3 per kind, 40 elements, 4 levels, description 300 characters, a serialised definition 256 KB, 20 looks per brand
(`validateLooks`, ids unique). `normaliseLook` returns a deep-frozen copy with the documented defaults filled and the ids derived; `lookHash` is
the sha256 of its canonical JSON (a look written with its defaults and one without hash the same); `lookBrief` gives the kinds, variants,
fields and budgets the AI and the post editor read, and for each variant which of the headline's marks it draws (`marks: { pills, icons }`:
a headline `text` element with `pills` or `icons`), so the post editor offers Pill and Icon only where a design draws them.

### The renderer: drawing a look from data

`lib/design/directions/interpret.ts` draws a composition of a look with the kit's builders (`kit.ts`): `renderComposition(look, comp, c)`
returns the same `{ html, classes }` a code composition returns. A look is validated first (`validateLook`), normalised (`normaliseLook`) and
only then drawn; `resolveLook(look, { shipped })` in `directions/index.ts` does both, memoised by the content of the look (no state per
brand), and `renderPostWithLook(look, spec, ctx, { shipped })` draws a post with it, refusing an invalid look with "this look cannot be
drawn" and the validator's problems. `renderPost` uses it when the brand object carries `looks` and `style.direction` names one of them
(an own look's origin is `copy:...`; only the engine's own shipped looks are `shipped`). A brand file carries `looks` (see "The shipped looks and the engine's hooks").

How the data becomes the page:

| Element | Drawn with | Notes |
|---|---|---|
| `box` | `c.box` | flow children get no place of their own (`flow: true`); `align: stretch` is the kit's `align-items: stretch`; `rot` turns the box and holds it straight while fitted lines inside it are measured |
| `text` | `c.display` (display), `c.body`, `c.label`, `c.type` (item, numeral), `c.run` inside a sticker | `data-role` comes from the field (`headline`/`quote` headline, `big` stat, `sub` sub, `items` item, `label`, `by`, `tag`, `unit` label, `meta` meta, folio, brand) and is never chosen; a ladder becomes the runtime's measured `steps` (the largest step that fits `maxLines` and `maxH`), the characters in a step are only for the editor |
| `photo` | `c.photo`, `c.print`, a box for card, turn, shadow or ring | treatments from the element or the look; `punch` is a kit class |
| `sticker` | `c.shape` with fitted or stepped words | `fit` is a fitted tag (`c.fitLines`), `w: "hug"` leaves the shape as wide as its words |
| `rule`, `block`, `frame`, `keyline`, `glyph` | `c.rule`/`c.flowBlock`, `c.block`/`c.box`, `c.frame`, `c.keyline`, `c.glyph` | |
| primitives | `directions/primitives/<name>.ts` | see below |

`place` is resolved to pixel numbers with the look's canvas: grid cells (`col`/`span`, `row`/`rowSpan` with the top label row `head`,
`alignY`, `square`, `w`/`h`/`dx`/`dy`/`minH` modifiers), pixels, anchors (both sides of an axis give a size), `inset` page, margins or
frame, and the length tokens `margin`, `gutter`, `col`, `frame`, `frame+pad`. `rot` is a number or a name from `devices.angles`, scaled
by `dials.tilt`. `data-grid="skip"` is written only for a turned element or one inside a turned box or a shape; a look's own text
lines (the frame inset, `extraLines`) are what the grid check holds text to. `data-el` index paths come from the kit.

**Tokens from the look** (`directions/look-tokens.ts`, `tokensFromLook`): the token object the kit and the checks read, from the look's
canvas, fonts (library families with their fallback stacks and metrics from `design/fonts/library.json`, or the brand's own roles), type
scale, devices and angles. Font files embedded are the union of the weights the composition's elements use (`fontUsage`), at most the
files the manifest has. Colours are palette roles (`palette()` with the brand's display contrast target); `colour.logic: one-accent`
sets the accent as type only where the brand's contrast targets allow (`accentPlan`, as the swiss look does).

**One stylesheet**: a look's page loads the `kit` sheet only. Its look-wide values reach the page as numeric custom properties on the root
(`--k-dstretch`, `--k-dcase`, `--k-dword`, `--k-hl-top`, `--k-hl-h`, `--k-hl-pr`, `--k-hl-pl`, `--k-hl-tilt`) and as enum classes
(`k-look`, `k-em-i`, `k-em-a`, `k-punch`, `k-v-fill`, `k-dfont`).

**Checks apply unchanged**: fit, contrast, enlargement, pixel size and the four post checks run on the same markup. One change: a headline
pulled left by its first letter's side bearing (`data-optical`) has its ink on the margin, so the fit check lets its box stand that far
outside the margin.

**Primitives and their parameters** (the tables in each module are the ones the validator and the editor read):

| Primitive | Parameters |
|---|---|
| `fitted-stack` | `field`, `mode` (lines, fill, block), `cap`, `floor`, `maxLines`, `gapEm`, `lead`, `valign`, `emphasis`, `emphasisOwnLine`, `trail`, `stretch`, `padBelowEm`, `sizes`, `align` |
| `numeral` | `field`, `format`, `cap`, `min` or `sizes`, `family`, `weight`, `baselineAt`, `unit` |
| `mantra-rows` | `field`, `rmin`, `rmax`, `cap`, `floor`, `outline` |
| `rows` | `each`, `number`, `numberStyle`, `numberSize`, `numberTile`, `numberSpan`, `textStyle`, `textSize`, `textTrack`, `altFill`, `altRot`, `rule`, `ruleEnd`, `sizeByCount`, `firstAccent`, `gap`, `rowMinH`, `valign`, `keys`, `icons` (one to five icon names: each row's tile shows an icon instead of a number, in turn; needs `numberTile` and numbering `none`), `numberInk` (the numbers' colour, checked against the page), `ruleColour` (`rule-dark` on a dark page, `rule-field` on the field), `leader` (none, dotted, solid: each list item is split at its last `·`, the words before it on the left and the rest, a price or the hours, at the right end of the row on one line, joined by a line in the rows' ink that sits on the words' baseline and keeps 14 px clear of them; an item without a `·` is drawn whole; list rows only) |
| `seam` | `leftY`, `rightY`, `edge`, `upper`, `lower`, `edgeFill`, `gap`; children flow in the colour below, optional `sticker` slot |
| `band` | `y`, `h`, `gap`, `rot`, `origin`, `fill`, `ink`, `pad`, `shadow`; children flow in it |
| `meta-row` | `tone`; the cells come from `devices.metaRow` |
| `wordmark-pattern` | `size`, `altItalic`, `fade`, `fadeFrom`, `colour` |
| `scrim` | `need`, `floor`, `cap`, `fade`, `colour` |
| `punch-hole` | `size` |
| `gradient` | `gradient` (see above), `radius`, `corners` |
| `overlay` | `colour`, `from`, `need`, `floor`, `cap`, `fade` |
| `graphic` | `ref`, `at`, `size`, `edge`, `dx`, `dy`, `flip`, `tint` |
| `info-rows` | `layout` (beside, stacked), `labelSpan` (1 to 6 grid columns; beside only), `valueStyle` (body, item, label), `valueSize` (20 to 60), `maxLines` (1 or 2; the words step down to 82% first), `labelInk`, `rule`, `gap`, `upper`. Each value sits in a cell as tall as its lines (`data-cell`): words that still run out are refused by the fit check |
| `button` | `field` (cta, tag, label), `shape` (pill, rounded, square), `size` (20 to 60), `font` (label, display, text), `upper`, `icon` (none or an icon name), `width` (hug, full), `align` (hugging only); `fill` and `ink` (default accent and on-accent, a pair from the ink table). The words never wrap; its place is their cell |
| `ribbon` | `corner` (top-left, top-right, bottom-left, bottom-right), `at` (40 to 480 px from the corner along each edge), `w` (16 to 200), `colour`, `edge` (a second role, optional), `edgeW` (4 to 40); its geometry is a clipped box computed from these numbers |
| `backdrop` | `pattern` (dots, halftone, grid, stripes, rings, waves, blobs, confetti, plus, checker, grain), `colour`, `second`, `scale` (12 to 240 px: the spacing, or a blob's size), `density` (0.1 to 1: dot size, line weight, how many marks), `opacity` (0.03 to 0.6), `angle` (0 to 179), `seed` (0 to 9999), `mask` (none, fade-down, fade-up, fade-left, fade-right, vignette, edges), `at`; `radius` and `corners` round a panel's pattern. The geometry is pure (`directions/backdrop-geom.ts`): one inline SVG of `<path>` elements whose path data is numbers rounded to a tenth of a pixel and whose colours are palette roles, or for the blob mesh two to four CSS radial gradients of palette roles at whole percentages; the masks are a fixed table. The same numbers draw the same pattern every time (a seeded generator); at most 5000 marks, the spacing grows when a box would hold more. Decoration (`data-deco`, `data-pattern`): the contrast check measures the words on the finished pixels, the pattern included; the emptiness check counts it only where its pixels show it. `PRESETS` in the primitive holds ready-made settings (the quiet ones: dots, grid, rings, waves, stripes and grain at 6 to 25% strength) |
| `photo-row` | `size` (80 to 400, the most a circle is across; smaller when the row needs the room, refused below 60), `gap`, `overlap` (needs gap 0 and a ring, no names), `align`, `captions`, `captionInk`, `treat`; `ring`, a soft `shadow`. It counts as a picture for the text-over-picture check |
| `taped-photo` | `mount` (0 to 40 px of paper border; `fill`, its colour, only with a mount), `keyline` (0 to 8 px) and `keylineColour`, `tapeOn` (`diagonal`, `other-diagonal`, `top`, `all`), `tapeColour` (a role; the tape is drawn see-through with torn ends by `kit.css`), `tapeLength` (60 to 260), `tapeWidth` (20 to 80), `treat`; `rot`, `shadow`. Its place needs a width and a height; the picture is read and checked like every picture and counts as one for the text-over-picture check. A post with no picture draws nothing |
| `paper-texture` | `strength` (0.05 to 0.6), `grain` (`fine`, `coarse`): the page's own grain (`--k-grain`) multiplied over the ground; `data-deco`, so the emptiness check does not count it, and the contrast check measures the finished pixels |
| `icon-badge` | `icon` (one of the engine's icons, never a path), `size` (the icon, 24 to 400 px), `shape` (circle, rounded, none), `badge` (the badge's side, 40 to 600 px, larger than the icon; about twice it when left out); `fill` (needed for a badge, refused on a bare icon) and `ink`, a pair from the ink table; `ring` and a soft `shadow` (`soft` or `lift`; a badge's only, refused on a bare icon), `rot`. It may flow in a box (a row beside a figure). Decoration (`data-deco`): no words of the post reach it |
| `chart` | `kinds` (1 to 7 of bar, hbar, line, area, spark, donut, progress, each once; the first is the default), `colours` (`mark`, `highlight`, `track`, `grid`: palette roles; one highlight colour for the highlighted point, a donut's share and a progress bar's fill), `axis` (none, baseline, grid: light lines at round values), `values` and `labels` (on or off), `radius` (0 to 40, the ends of bars and progress bars; a donut's ends are round above 0), `stroke` (1 to 16, a line's width; refused on a design with no line), `thickness` (2 to 200, a bar's, a ring's or a progress bar's), `trim` (line kinds only, see the checks), `marks` (a line's dots: none, end, minmax, all; refused with no line), `textSize` (14 to 60, the labels; the look's label size when left out), `valueSize` (14 to 200), `valueFont` (label, display, text, mono), `upper`; `ink` (labels and values; else labels in the body colour and values in the ink, both checked against the ground). Its place needs a width and a height. The marks are SVG paths the kit (`c.chartSvg`) builds from numbers and palette roles only (`data-deco`); the labels and values are the post's words, escaped, set as runs with roles in cells. A chart the post does not bring draws nothing; one of a kind the design does not draw is refused |
| `avatar` | `size` (48 to 400 px, its width and height), `shape` (`circle`, `rounded`: corners of 22% of its side, `square`), `treat` (the look's when left out); `ring` (`{ w: 0 to 16, colour: a role }`: the ring in the brand colour), a soft `shadow` (`soft` or `lift`). It flows in a box (a row beside the name and label, or a column above them) or takes a place of its own (a pixel place may give no width or height but its size). It shows the field `avatar`, which the composition must declare (`fields.avatar: {}`, quote and event only) and shows once; it counts as a picture for the text-over-picture check. The picture is drawn through the kit (`avatarPhoto`): an `img[data-user]` read from the checked `data:` URI, its focal point only as a checked percentage position; no avatar, nothing drawn |
| `device` | `model` (`phone`, `tablet`), `finish` (`dark`, `light`: silver, `brand`: the palette's `primary`), `cutout` (`island`, `notch`, `none`; a phone's only), `buttons` (side buttons, on by default), `tilt` (whole degrees, -6 to 6, scaled by the look's tilt dial like every angle; a non-zero lean counts towards the three turned elements), `align` (left, center, right: where it sits across a place wider than it); a soft `shadow` (`soft` or `lift`, a fixed drop shadow that follows the body). Its place needs a width and a height; the body is the largest that fits at the model's proportions (a phone 2.04 times as tall as it is wide, a tablet 1.4), never under 160 px wide. Every line of it (body, bezel, screen radius, camera, buttons) is whole pixels worked out from fixed shares of its width in `primitives/device.ts`; the finishes are fixed materials in `kit.css`. The screenshot fills the screen with `object-fit: cover` round the post's `focal` (and `zoom`), clipped by the screen's own corner radius. It shows `image` and counts as a picture. See "A device round a bare screenshot" below |

**A device round a bare screenshot.** The `device` element draws the phone (or tablet) itself, so a plain screenshot of the app is enough: the
demo pack has a synthetic one, `design/assets/demo/screen-app.png` (drawn without Chrome by `testlib/screens.ts`, bars for words, no real app).
The page decides what the picture is from its pixels, not its name or header (runtime `ready()`): a picture whose four corners are see-through
already has its device drawn round it, so the drawn body, camera and buttons are hidden (`data-framed`) and it is shown whole with
`object-fit: contain`, never framed twice; any other picture (a JPEG, or a PNG with an alpha channel and opaque corners) is a bare screenshot
in the drawn screen. A bare screenshot far from the model's proportions (a landscape or desktop screenshot, a scrolling capture) is refused;
one near them is cropped to the screen with a note, or a warning above 6%, naming sizes only. The web app calls a plain portrait screenshot
1.6 to 2.4 times as tall as it is wide a bare phone screenshot (`phone-bare`, from the width and height kept at upload) and lets it go in a
design that draws a device; a desktop screenshot or a photo there is refused before any render (`designScreenNeeds` in `lib/design-render.ts`
says which pictures a design draws on a device).

A primitive module may also export `bindings(el)`, `sizes(el, look)`, `inks(el)`, `inkPairs(el)`, `ownFill(el)`, `picture`, `fonts(el, look)`
and `rules(el, bad)`: the static checks (`look-static.ts`), the validator and the font embedding read these, so a new primitive is checked like
the built-in elements without a change to those files.

**What the schema grew to draw the two full looks.** Each is a table entry (catalogue, validator, fuzz) with a bounded value and a rule; none is an
expression, a reference or a free string. A property that validates has an effect: what the renderer does not draw is refused or not in the schema
(`shrinkFloor`, a photo's `caption` and a box's `skew` were removed; `skew` is drawn on a plain block; `bleed` is refused unless the element is at the top of
the composition and its place gives left, top, width and height; `origin` and `originPct` need `rot`).

| Where | Property | What it does |
|---|---|---|
| any flowing item | `alignSelf` (`start`, `center`, `end`, `stretch`) | how one item lines up across its box, whatever the box says for the others (the offer's column of stamp and sub stretches to the card's height) |
| any flowing item | `before` -40 to 120, `nudgeX` -120 to 120 | a small negative number pulls an item up; `nudgeX` moves it across |
| `box`, `sticker` | `originPct` `[x, y]` percentages 0 to 100 | the turning point as percentages (the price tag turns about 30% 50%); `origin` (the nine names) is mapped to the kit's origins; not both |
| `fitted-stack` | `field` may be `tag` or `big` too | the tag of the swiss offer and the figure of the retail price tag are fitted type (`big` takes the look's numeral tracking) |
| `fitted-stack` (lines) | `trail`, `stretch` 50 to 150, `padBelowEm` 0 to 0.3, `textShadow` | a negative tracking keeps its trailing space inside the width; the font width of this text; room under each line; a hard shadow |
| `fitted-stack` | `emphasis: accent` or `italic` | on `fill` and `block` headlines too: the emphasised rows take the accent (`.k-em-a .fb-em`) |
| `text` | `tiltBar` | a label line set on a bar in the accent colour turned by the look's highlight turn (a quote's source); its padding follows the size |
| `text` | `follow` | inside a sticker, the text takes the size the composition's headline is set at (the date of a poster follows its headline) |
| `text` | `format: not-date` | the first part of the meta line, only when it is not a date (the tile's fallback); `format` and `split` are not given together |
| `sticker` | `stretch` | the font width of the fitted words (84% for the retail stickers); `fit` now needs `h`, and `w` unless the sticker hugs |
| `glyph` | `stretch` | the font width of the mark |
| `numeral` | `weight`, `baselineAt: box` with `sizes` | the date numeral in mono 500; its baseline on the foot of its box |
| `rows` | `valign`, `ruleEnd`, `sizeByCount`, `textTrack`, `numberSpan` with `keys` | words at the top of tall rows; a rule closing the last row; smaller words from so many items on (`[[5, 44]]`: five points are set at 44 px, the number follows); letter spacing of label words; the key labels of an event table in their own columns |
| `rows` | each row grows only when the rows element has `grow` | a table of natural height no longer collapses |
| `seam` | `upper: photo` | draws the picture full page behind the slanted field |
| `devices.highlight` | | the highlight pad of retail is `[0.09, 0.12, 0.04, 0.12]` |

**Dark pages of a one-accent look (swiss).** A page on the dark ground keeps it only when the brand's accent reads on it (`accentPlan`): when it does
not but reads on paper, the page takes the light ground and every dark-page colour turns into its light-page one (`white` to the ink, `dark` and `field` to
paper, `on-field` to the ink, `body-dark` and `muted-dark` to the light greys), so the accent logic holds for any brand.

### The shipped looks and the engine's hooks

`shippedLooks()` (`directions/index.ts`) returns `{ retail, swiss, soft, bloom, clean, loud, ledger, studio, roast, plate, guide }`: the full looks of `lib/design/looks/*.look.json` (nine compositions each: two
statements, a figure, a list, a quote, two photos, an event and an offer; clean has ten (a second figure, over a photo), soft eleven (a third statement and a second figure over a photo), loud thirteen, ledger twelve, see below, studio seventeen, roast twelve, plate ten and guide ten), read once, validated with `{ shipped: true }`, deep frozen. Retail and swiss
are data like the others; swiss is held to its approved prototype by eye. Soft (one sans in medium weights on pale tints of the brand colour, the logo top
left and the web address top right, rounded panels and pills, pictures shown whole on a page that takes their background colour (`colour.fromPicture: "picture"`), a myth and fact page and a big
figure over a rounded panel, and a statement whose headline breaks out of a large white disc: `statement/2` Breakout, the shipped example of `overlap`) bloom (a serif with italics, arch, oval and circle windows, keylines and dotted rules) and clean (the classic poster pages as a look: the brand's own
fonts, two-tone headlines, a picture shown whole on a page that takes its background colour, myth and fact on rounded cards on the dark page, fine rings of the brand colour spreading from a corner of the dark quote page: a `backdrop`) and studio (an editorial product-studio feed in Inter: a tight bold grotesk in cream or near-black on a red,
black or cream page, one accent (`one-accent`: the brand's primary is the field and the coloured final word), numbered rows on thin rules, report covers with a
short red line and a red second line, a job post with a light title and a drawn phone outline, a speaker card with a picture on a colour block and a two-colour
footer of the meta line and When / Where rows, an application page with a corner ribbon and the date on a yellow pill, yellow highlight pills, the web address
and "Swipe" at the foot; three statements, two figures, three lists, two quotes, three photos, two events, two offers) and ledger (below) exist only as data. The fictional
Northbeam pack (`brands/northbeam`) is made to show studio off. Where it falls short of its reference: no cut-out person on the red field and no photo of a
speaker cut to a shape, the round picture row overlaps the demo pictures, and a brand whose primary does not read on its dark ground gets the light page
instead of the black one (the one-accent rule). Roast and plate exist only as data too. **Roast** (a neighbourhood café; twelve compositions: two statements, a figure, two lists, a quote, two photos, two events and two offers)
sets a friendly Fraunces (opsz 72, 600, italic emphasis) over Hanken Grotesk on cream, espresso and brown grounds with the brand's accent as round
badges and pills: menu boards whose items run to their price along a dotted leader (write an item as "Flat white · €3"), a drink of the week in a rounded
frame with a tilted round price badge, opening hours on info rows in a brown card, a tasting night with the date in a round badge, a stamp card of nine
round stamps and a badge carrying the tag, and a regular's quote. **Plate** (a grill restaurant after dark; ten compositions: two statements, a figure, a
list, a quote, two photos, two events and an offer) sets a fine Fraunces (opsz 144, 300) over small capitals in Inter on near-black (one pale page each
for a statement and an event): full-bleed pictures under the dark laid over them by measured overlays, thin keylines, a menu with dotted price leaders, a
huge figure between hairlines ("12 hour smoke"), a chef's quote, a reservation with When / Where / Book on rows and a button, a supper club with the
date on a dark tile and tonight's special with a round price badge. Their fictional brands are `brands/kettleworks` (Kettleworks Coffee) and
`brands/saltandember` (Salt & Ember); each pack carries its look as a copy (`looks`, `style.direction`), its drawn pictures (`make-assets.ts`) and an
example batch whose pictures are credited photos in `design/assets/photos/` (not committed).
So does **guide**, a city what's-on guide (ten compositions):
a bright field in the brand's primary colour with huge capitals in Anton, a heavy condensed face, one or two words of a headline in a black
pill (`[[plans]]`) and an icon of the engine's set as a sticker in it (`{{bowl}}`), a row of overlapping round pictures and a round arrow
button (statement 0, "Week cover"), a big line with an icon sticker and a row of round pictures (statement 1), a big count, a plans list on
hairlines with black round numbers, an overheard quote on the dark page, a full photograph darkened at the foot with a pill in the brand colour
(photo 0), a job post on a darkened photograph with a brand-colour block, labelled rows and an apply button (photo 1), an event poster on a full
photograph with the event's kind in a brand-colour tag, the title on a black block and a two-colour footer of When and Where on the paper
beside the booking button in the brand colour (event 0), a listing with the photograph in a rounded window (event 1) and tickets with the
price in a turned black sticker over a rounded photograph (offer 0). The week ("Week 48 · 23 Nov–29 Nov") is the post's `label`, top right on
the field and as a turned brand-colour chip over a photograph; the logo is top left on every page. What it cannot do: the decorative swash on
one letter of the reference (a pill or an icon stands in), and a highlight bar behind an emphasis in a face with a tall ascent such as Anton
(the bar is sized from the em box, so it sits high: the guide uses a soft pill instead of `emphasis: bar`).
`test-design-look-retail.ts`, `test-design-look-swiss.ts`, `test-design-look-soft.ts`, `test-design-look-bloom.ts`, `test-design-look-clean.ts`, `test-design-look-ledger.ts`, `test-design-look-studio.ts`, `test-design-look-roast.ts`, `test-design-look-plate.ts` and `test-design-look-guide.ts` accept no problem at all from the
validator, and `test-design-look-equivalence.ts` draws every shipped look from sample, stress and minimal copy in three sets of brand colours through every check.
The retail price tag (figure/0) sets its figure as large as the stage allows (up to 930 px, centred) with the unit fitted on a full-width accent block
under it, in the code composition and the look alike. A folio is written only from the post's real place (its position in its batch, or a carousel
page's); without one a page has no folio, never a number made up from the words or the date. The partial `testlib/looks/*.sample.json` stay as test fixtures.

**The art layer (`art`).** A composition may carry decorative vector shapes behind or around the words: `{ "type": "art", "place": ..., "z": 0,
"shapes": [...] }`, placed at the top of the composition (never in a box). A shape is one of `circle` (`cx`, `cy`, `r`), `ellipse` (`rx`, `ry`),
`rect` (`x`, `y`, `w`, `h`, `radius`), `ring` (`r`, `stroke`), `arc` (`r`, `from`, `sweep`, `stroke`, `cap`), `line` (`x1`, `y1`, `x2`, `y2`,
`stroke`, `cap`), `path` (`d`: a list of `["M", x, y]`, `["L", x, y]`, `["Q", x1, y1, x, y]`, `["C", x1, y1, x2, y2, x, y]`, `["Z"]`, starting with M,
up to 100 commands; filled, or a line with `stroke`), `dots` (a field of dots: `x`, `y`, `w`, `h`, `gap`, `size`) and `stripes` (`gap`, `width`,
`angle`). Positions are whole thousandths of the art's box (0 to 1000 is the box; -1000 to 2000 runs past it, where the box clips it), radii and
corners thousandths of its shorter side (a circle stays round when the box is resized), widths, gaps and dot sizes whole pixels. Every shape takes
`colour` (a colour role a panel can be filled with) or, for a circle, ellipse or rectangle, a `gradient` of two or three such roles (linear or
radial, as a box's), `opacity` 0.05 to 1, `rot` -180 to 180 (dots and stripes turn by their own angle) and `blend` (normal, multiply, screen,
overlay, soft-light). At most **24 shapes and 400 path points in a composition** (`directions/art-geom.ts` `ART_LIMITS`; a line counts two
points, every other shape one, a field at most 3000 marks). The geometry is pure (`artGeometry`): numbers rounded to a tenth of a pixel in one
`<path>` per shape, or a box of a palette colour or gradient for a circle, ellipse or rectangle; no `url(`, no id, no free string reaches the page.
On a page that takes its colour from the picture (`fromPicture`) the roles are the picture's own, so the art follows the picture's colours. It is
never text, and every check still applies: the contrast check measures the words on the finished pixels, art included; **the page refuses a shape
painted over any letter** (runtime `artCover` asks the browser what is painted at five points of every letter a shape reaches; checks.ts kind
`art`), so art goes behind the words (a lower layer, listed first) or beside them; and the emptiness check counts it as covering the page only
where its pixels show it, like a pattern (`data-pattern`). The design editor offers it under Shapes (Art): the shapes as chips, a colour, a
strength, moves, a size step and Delete, with the exact numbers under Fine-tune. Tests: `test-design-own.ts`, `test-design-look-render.ts`
(every shape through the style grammar), `test-design-look.ts` (the fuzz), `test-design-security.ts`.

**A post's own design (`composition`).** A `post` design may carry `composition`: one composition in this schema, for the post's kind. It is drawn
with the brand's look in use (its fonts, colours, type, logo, the picture-colour rule) in place of the look's variant (`renderPostWithLook`, the
page's `data-comp` ends in `/own`), and held to exactly what the look's own compositions are held to: the look with its compositions replaced by
this one passes `validateLook` (`look.ts postCompositionProblems`, `lookWithOwnDesign`; at most 64 KB). `validateDesign` refuses one without a
look, of another kind, or that the look refuses; a batch's validation holds it to the brand's look too (`validateBatch` passes `ownLook`). It
goes through every check on the rendered pixels. `renderDesignBlock` never lets it stop a post: when the look refuses it (the look changed
since) or a check of the finished page refuses it, the page is drawn with the look's own variant and a note names the reason; the result says
`ownDesign: { asked, used, reasons }`. `strictOwn: true` (the AI designer's trial render) refuses instead. A brand graphic the design names is
attached with the look's (`postCompositionGraphics` returns both). Who writes one: the AI designer (`packages/ai/src/design.ts`, docs/ai.md)
and a person in the design editor (the web app's "Edit this post's design"). `picture-probe.ts probePicture` reads a picture's thumbnail and the
colour of its edges for the AI, in one Chrome behind the lock.

**Pages that make sense without their caption, and without a picture** (22 Nov 2026). Where a design leaves a large pale shape, the shape holds
words (`test-design-look-context.ts`). The Clean (`offer/0` Product), Soft (`offer/0` Price pill) and Bloom (`offer/0` Badge) offers without a
picture no longer draw an empty card or disc with the price in it: the card hugs its words at the foot of the page, the price pill (Bloom: the
price badge) and the sub under it (Bloom: beside it) inside the card, so the sub says what the price buys; with a picture the sub stays under the
picture as before. Soft's `statement/0` Quiet sets its sub in a white rounded card at the foot, with a smaller pale dome rising behind the card's
right end; the big dome and the white circle are drawn only when the post has no sub. Clean and Soft set labels at 34 px (was 30),
the largest a label may take, so the label is readable at feed size; within 2 px of the 32 px body text, it adds no level of type.

**Page colours in turn (`colour.rotate`).** A look may list two or three light page colours (`paper`, `soft`, `tint`, each also in its
`colour.grounds`) that a batch takes in turn: a composition whose page colour is one of them is drawn on the one the post's own words pick
(an FNV-1a hash of its kind, headline, figure, quote, tag, label and sub: `rotatedGround` in `directions/index.ts`), so posts without
pictures do not all sit on one pale tint, and the same post always gets the same colour. Dark page colours never rotate in: a composition sets
its words in inks for a light page. The look's static ink table checks every text against every colour of the rotation, and every page check
runs on the colour the page really has. Clean rotates `paper` and `tint`, Soft `tint` and `soft` (its white pills and cards need a tinted page).
The look settings show it under Colour, Fine-tune ("Page colours in turn"), drawn from the catalogue like `colour.grounds`.

**A figure over a photo.** Clean's `figure/1` Number over photo and Soft's `figure/1` Big number over photo carry a figure with its unit line and sub on top and a
required picture at the foot melting into the page (as their photo designs: the page takes the picture's background colour and shows the
picture whole, see below; a picture with no background colour keeps the brand page and fades in at its top edge); a figure without a picture
keeps `figure/0`. A statement with a photo is the `photo` kind (Clean `photo/0` Object, Soft `photo/0` Foot photo): statement and list designs
take no picture.

**Page colour from the picture (`colour.fromPicture`, a design's `fromPicture`)** (22 Nov 2026). Where a page with a picture takes its colour:
`brand` (the default of a look): the brand's page colour, as before (a picture that melts into the page, `blend: "ground"`, lends its top edge
only when that edge is one flat colour and the type reaches the strictest text target on it); `auto`: the page takes the colour of the
picture's background whenever its edge is plain enough; `picture`: whenever the picture has a background colour at all. A composition may set
its own `fromPicture` over the look's. **Clean and Soft set `picture`**, so the owner's peg figures on orange or red get an orange or red page,
not the brand's sage over an orange band. The look settings show it under Colour as "Page colour from the picture" (Brand colour, Picture when
plain, Picture), and in the composition's properties. It applies to every picture of the look that is not turned, framed (print, card) or only
faded (`blend: "fade"`): the photo, figure-over-photo and offer designs of Clean and Soft, and any look's melting picture.
How the colour is read (`edge.ts pictureEdge`, the same source in the page script): the picture's top edge and the top 60% of its sides (the
crop as shown for a picture that does not melt) are cut into twenty segments; the background is the mean of the segments most of them agree
with (within 10 delta-E of one); `share` is the part that agrees and `grain` their texture. `auto` needs 75% to agree with a grain of at most
7, `picture` 60% and 12; below that (a market, a street, a pile of fruit) the page keeps the brand's colour. Why the owner's images kept the
sage page before: the old reading (`classifyEdge`) asks for a flat edge with no drift (studio light on a coloured backdrop drifts) and for one of
white or the ink to reach the brand's strictest text target (7:1 for most packs) on it; the bright orange gave the ink 5.0:1, so the page stayed
the brand's and the picture sat on it as a band.
The colours of such a page (`pictureColours`, all numbers computed from the picture's pixels, never a value from a spec): the type is the ink
or white, whichever reaches the text target (the higher when both do), else the ink deepened toward black until it does; the body and muted
greys are mixes from the page toward the type that still reach their targets; the emphasis (`accent-type`) is a deeper shade of the picture's
own hue on a light page, a lighter one on a dark page, moved no further than it must to reach the accent target, or for a picture without a hue
(white, grey) the first brand colour that reaches it, else the type colour; a pill (`field`, `primary`) takes the emphasis colour with the
page colour, white, ink or black on it, whichever reads; a label pill or panel (`paper`, `soft`, `tint`) is the page colour moved toward
white as far as the type still reads on it. If no type reaches the text target on the picture's colour, the page keeps the brand's colour.
Every page check still measures every text on its real pixels afterwards. A melting picture on such a page is shown whole (contained in its
box, at its foot, centred): no crop and no band. Where its edge is plain (every segment agrees, grain at most 2.5, spread at most 1.5) it
meets the page with no fade at all; otherwise its top, and its sides where they lie inside the page, fade softly into exactly the page's
colour, never another. The render notes say what the page decided ("the page takes the picture's colour (rgb(...)), with dark type and a
picture's own hue emphasis", or why it kept the brand's). `test-design-picture-colour.ts` holds the reading, the colours, the setting and,
with Chrome, a page that takes a studio colour and shows its subject whole, and a busy picture that keeps the brand page.

**Loud** (`loud.look.json`, thirteen compositions) is loud and friendly, like a community app: Anton (a heavy condensed display face, shipped
in the font library) in capitals with one or two words in a pill, on the brand colour (`field`), the accent or the dark colour, or over a darkened
photo; "letter" pages on the light grey `soft` ground under a paper texture, a greeting label (such as "Dear Founders,") and the headline as a
paragraph in Hanken Grotesk 500 with its `*emphasis*` in bold (`emphasis: "bold"`) and up to two `{{icons}}` in round badges; a big figure with two
round icon badges, a sentence and the picture taped on at an angle; series labels top left and top right; the brand name small at the foot or the
top. Shout carries halftone dots in the dark colour rising from the bottom right corner (a `backdrop`). Its designs: statement Shout, Letter, Centre stack; figure Truth metric (the only figure that shows a picture: `figure` compositions may
declare `image`; this one requires it, since without the picture its lower half stays empty), Big number; list Numbered; quote Loud quote, Letter quote; photo Dark photo, Taped on colour, Pasted note; event Poster; offer
Price sticker. Its test copy is `testlib/loud-copy.ts` and `test-design-look-loud.ts` holds it (with Chrome: every composition from sample,
stress and minimal copy in three sets of brand colours). The fictional `brands/tallyho` pack shows it off. What it cannot do yet: the
headline face is condensed where the reference's is a wide geometric black; a sticker's words follow the look's case (as typed), so a pill
of a unit or a source is not set in capitals; the accent page sets its type in the dark colour, because white on a bright orange does not reach
the contrast targets; inline stickers are the engine's icons, not pictures.

The bold emphasis (`.k-em-b em`, weight 800) needs a text font that has the weight (a variable family such as Hanken Grotesk, Archivo or Inter);
on a static family the browser draws a synthetic bold. A `text` in the display style now takes its `font` (it was ignored before; the swiss quote,
the one shipped use, names the same family for both roles). The page judges the words in a pill on the part of their text box that lies on the pill
(a display face with a tall ascent and descent, such as Anton, has a text box taller than its pill), and inside its ring when the pill is an outline
(the ring is drawn in the words' own colour), so neither the page round the pill nor its ring is read as their background; a pill's padding covers the whole height of its words, so nothing of them is left unmeasured. A phrase on a highlight bar is judged on the
middle band of its line, the band the bar covers.

**Ledger** (`ledger.look.json`) is a modern fintech look, in the manner of today's neobank, payment and savings apps (no brand copied): deep pages lit by a
radial glow of the brand colour (a `gradient` of the `field` and `dark` roles), Inter in calm medium weights with big confident figures, small change pills
(the figure's `tag` on a `button` with an arrow), white rounded cards with a soft shadow, rows with icons (`rows` `icons`), a shield or other icon on a
badge (`icon-badge`), a mark of fine rings round a brand-colour disc (keylines and round blocks) on the hero and offer pages, pill buttons in the accent colour for the `cta`, a phone screen and generous margins (80 px). Twelve compositions:

| Composition | Kind | Page |
|---|---|---|
| `statement/0` Gradient hero | statement | deep page with a glow and a mark above (two fine rings round a brand-colour disc, an accent dot); label chip, a big white headline at the foot, sub, optional button; also the cover and closing page of a carousel |
| `statement/1` Trust card | statement | pale page, one white card: a shield on a brand-colour badge, a two-tone headline and sub; the label under the card |
| `figure/0` Big number | figure | deep page with a glow; the figure fitted across the page, the unit beside a change pill (the tag), the sub under a hairline. With a `chart` (3 to 8 points) the figure sits higher and bars, an area or a line of the months behind it fill the middle: grey-green marks with the highlighted point in white, values and labels in the light body colour, a baseline, rounded bar ends; bars start at zero |
| `figure/1` Balance card | figure | pale page, a white card like an account balance: label, figure, unit and change pill; the sub under it |
| `figure/2` Step | figure | white page, centred: the step number on a brand-colour tile, a two-tone headline and sub, the page number top right; the body pages of a how-it-works carousel |
| `list/0` Features | list | white page, two-tone headline; each item on a ruled row with a tick on a round badge; optional button |
| `list/1` How it works | list | deep page with a glow; label chip and white headline; the items on ruled rows numbered on accent badges |
| `quote/0` Testimonial | quote | white page, a large opening mark, the quotation in medium weight; at the foot the portrait picture of the person quoted (the `avatar`, round, in a 6 px ring of the brand colour) or, with no avatar, two or three round pictures (the `gallery`, overlapping), beside the name and the label |
| `photo/0` Phone | photo | deep page with a glow; the picture, a bare app screenshot, on a dark phone the engine draws on the right (`device`: a camera island, side buttons, a soft lift; a capture with its phone already drawn is shown as it is) and the words on the left |
| `photo/1` Photo card | photo | white page; the picture in a large rounded window with the tag on a white pill, then the headline, sub and button |
| `event/0` Live session | event | white page; label chip, two-tone headline; the date, time and place of the meta line on ruled rows with a calendar, a clock and a pin; optional button |
| `offer/0` Gradient offer | offer | deep page with a glow and the same mark of rings above; at the foot the headline, the tag fitted very large under it (such as "€0 fees"), the sub and an accent button |

Its test copy is `testlib/ledger-copy.ts` (euros only); the Pennyhive pack's `batches/example-ledger.json` shows it off, with a five-page
how-it-works carousel (cover, three steps, closing page). What it cannot do yet: the figure has no chart or sparkline, and the emphasised phrase of a
headline on a deep page stays white (the accent-as-type colour is made for light pages). The soft look's `quote/0` Speech card also takes an `avatar`:
its pebbles then trail from the card to the portrait, and the source's pill sits beside it.

Where swiss differs from the prototype: the offer has the tag block top right in four columns and three rows with the headline at the foot (the
three-type-level rule: headline and tag are both fitted type), where the prototype puts the tag block bottom left; headlines are set in balanced lines
(the prototype leaves them ragged); a list takes three to five items and sets five at 44 px; the list numbers are muted grey where the prototype's are
the ink; photo/0 accepts a headline of up to 56 characters (else the Bar is used); the empty page the style is made of is declared as `calm` (0.55 to 0.75
of the page) on the six compositions that can be sparse. The swiss minimal copy (`testlib/swiss-copy.ts`) and the retail `MINIMAL_CHECKED`
(`testlib/retail-copy.ts`) carry the least a post of the kind needs to pass the checks (the code retail refuses the bare fields of the figure and the
second photo too).

**Hooks (the engine's public names, for the web app and the AI library):**

| Name | Where | What |
|---|---|---|
| `shippedLooks()` | `@qerr/engine/design/directions/index` | the frozen shipped looks, raw data `{ retail, swiss, soft, bloom, clean, loud, ledger, studio, roast, plate, guide }` |
| `resolveLook(raw, { shipped })` | same | `{ problems }` or `{ problems: [], look (normalised), comps }`, memoised by content, deep frozen |
| `renderPostWithLook(look, spec, ctx, { shipped })` | same | draws a post with a look written as data; any failure of the kit on a valid look is a `DesignError` |
| `postKinds(brand)` | same | `{ [kind]: { required, fields: { field: { max, budget? } or { min, max, chars } or {} }, variants: [{ variant, name, describe }] } }` for the brand's look (the shipped Clean look when it names none) |
| `lookOfBrand(brand)` | same | the entry of `brand.looks` `style.direction` names; the shipped Clean look (`defaultLook()`) when the brand names none; null when `style.direction` names none of its looks |
| `lookBrief(look)` | same, and `@qerr/engine/design/look` | the kinds, variants, fields and budgets of a raw look |
| `postCompositionDevice(look, spec)`, `compositionDevice(comp)`, `designScreenNeeds(design)` | `directions/index`, `look`, `lib/design-render.ts` | the device (`phone`, `tablet` or none) the composition that will draw a post draws round its picture; a variant of `lookBrief` and `postKinds` says `device` too |
| `usedComposition(look, spec, { shipped })`, `pictureUses(look, spec, { shipped })`, `PLACEMENTS` | `directions/index`, `design/placements` | the look's composition that draws a post (with an own design: the variant it falls back to) and each picture it uses with its placement (main, background, element; see "Picture placements") |
| `validateBrand(raw)` | `design/brand.ts` | validates `brand.looks` (at most `MAX_LOOKS` = 20, each through `validateLook`, problems prefixed `brand.json: looks[i]`, ids unique, origin `copy:...`) and accepts `style.direction` only as the id of one of the brand's looks |
| `validateDesign(d, where, { look })` | `design/spec.ts` | a `post` design held to the kinds, variants and budgets of a data look (`postProblems(d, where, { brief })`); without `look` only the post's own fields and limits are checked |
| `validateLook`, `validateLooks`, `lookCatalogue`, `normaliseLook`, `lookHash`, `MAX_LOOKS` | `design/look.ts` | as above |

`renderPost(spec, ctx)` draws with `lookOfBrand(ctx.brand)`: the brand's own look when `style.direction` names it, the shipped Clean look when it names none, and a refusal when it names a look the brand does not carry.
`test-design-security.ts` holds that a hostile look is refused by `validateBrand`; `test-design-look-hooks.ts` holds the hooks.

**Drawing a look as a sheet:** `node packages/engine/scripts/direction-sheet.ts --look packages/engine/lib/design/looks/retail.look.json,packages/engine/lib/design/looks/swiss.look.json
[--copy sample|stress|minimal] [--brand out/brand-a] [--content file.json] [--out out/lk/x]` draws every composition of the looks, one column per look;
with `--copy` each composition is drawn from the test copy written for it (`testlib/retail-copy.ts`, `testlib/swiss-copy.ts`; for soft and bloom pass
`--copy-lib testlib/soft-copy.ts,testlib/bloom-copy.ts,testlib/clean-copy.ts,testlib/loud-copy.ts,testlib/ledger-copy.ts,testlib/studio-copy.ts,testlib/roast-copy.ts,testlib/plate-copy.ts,testlib/guide-copy.ts`), without it from the
content file (the shipped looks are drawn as a brand's own copy). Tests: `test-design-look-render.ts` (hostile text through every binding, the
style grammar, class and attribute sets, validation first, no Chrome), `test-design-look-equivalence.ts` (Chrome: all 119 shipped compositions through every check, from three copies in three sets of colours, and two
retail pages that once failed), `test-design-look-hooks.ts` (the engine hooks, no Chrome).

## Packs

A pack is a portable set of looks that the Qerr library offers every company: one JSON document (no archive), versioned by the
library, imported by a company as its own looks. It is untrusted data (AGENTS.md rule 11): it reaches a company only through
`validatePack` (`packages/engine/lib/design/pack.ts`), `validateLook` and the interpreter. Nothing in a pack is written into HTML,
CSS, a URL or a script, and a file is stored and found by its sha256, never by the name the pack gives it. The staff app's publish,
the web app's import and the starter pack's seeding call the AI library's `validatePackWithRules`, which is `validatePack` plus each
rule checked as a template usage rule (`validateUsageRule(rule, 'template')`, "Usage rules" in [ai.md](ai.md)).

**The document** has exactly these keys, `format, slug, name, description, looks, rules, files` (`rules` may be left out); any other
key is refused:

| Key | What it holds |
|-----|---------------|
| `format` | `"qerr-pack/1"` (`PACK_FORMAT`) |
| `slug` | lowercase letters, digits and `-`, up to 40, starting with a letter or digit; `qerr-starter` is the starter pack's |
| `name`, `description` | plain words on one line: up to 60 and 400 characters, no `<` or `>`, no `url(`, no control or text-direction characters (they reach the library's pages and the AI's pick prompt) |
| `looks` | 1 to 12 looks, ids unique, each passing `validateLook` with the pack's files (`packFiles`). A look's `origin` is `starter` or `copy:shipped:<id>`, never `shipped` and never a copy of a company's own look. Look and composition `name`, `description` and `describe`, and each font role's `family`, are held to the same plain words. No look names a vault picture (a UUID anywhere in a look is refused): a pack's graphics are its own files, `pack:<sha256>` |
| `rules` | optional: `{ <look id>: { "<kind>/<index>": <template usage rule> } }`, keyed by a look of the pack and an existing composition of it. Rules name kinds of occasion (`occasionKinds`), windows, `always`, `maxUses`, `minGapDays`, `maxPerBatch` and networks; never calendar entries (`calendarEntryIds` must be absent or empty: entries are one company's data) |
| `files` | up to 64 files, each `{ sha256, kind, name, mediaType, licence, source, credit, weights?, style?, data? }` |

A pack has **no `version`** (the library numbers the versions it stores) and **no brand**: `colours`, `logos`, `logo`, `brand` and
`palette` are refused at the top, and a look holds palette roles, never colours, by its own schema. A look's `logo` section only says
where the importing company's own logo goes.

**Files.** `data` is the file's bytes in base64; `validatePack(doc, { withData: true })` (an upload) requires it on every file, and
without `withData` (a stored document whose files live in storage) it may be left out, but bytes that are present are always checked.
Each file is sniffed by its bytes, its sha256 recomputed and compared, and:

- a **picture** (`kind: "picture"`) is a PNG or WebP with an alpha channel (a graphic or cut-out on a transparent background; the
  engine draws a graphic only from such a file), at most 4 MB and 4096 px on each side, `mediaType` matching its bytes. A JPEG is
  refused: there are no photographs in packs. Licence `CC0-1.0`, `CC-BY-4.0` or `own-drawn`;
- a **font** (`kind: "font"`) is a woff2 file (the engine embeds woff2 only; TrueType and OpenType files are refused), at most 2 MB,
  under the SIL Open Font License (`OFL-1.1`, nothing else), with a character map the engine reads (`font-cmap.ts`; a font without
  one is refused, since every character a page draws is checked against it), its weight range `weights: [min, max]` (100 to 900) and
  `style` (`normal` or `italic`). The weight range is never taken on trust: with the bytes present, the file's own range is read
  (`fontWeightRange` in `lib/design/font-weights.ts`: a variable font's `wght` axis in its `fvar` table, else a static font's one
  `usWeightClass` in its `OS/2` table; neither table is transformed in a woff2, so nothing is rebuilt), and declared weights outside it are
  refused, naming what the file has. A file whose weights cannot be read (no weight axis and no `OS/2` table, a table cut short, a value out
  of range, a truncated file) is refused as a problem, never thrown out of the validator;
- `name` is a plain file name (`[A-Za-z0-9._-]`, up to 80, not starting with `.`); `source` says where the file came from (plain words,
  up to 300); `credit` (up to 200) is required for `OFL-1.1` and `CC-BY-4.0`.

The whole document is at most 24 MB of JSON (`PACK_LIMITS`). Allowances (`overlap`, `backdrop`, `levels`) in a pack look are design
decisions of the person who made it and are measured on every page like any look's; an import copies the look as it is and adds none.

**`packHash(doc)`** is the sha256 of the canonical JSON (`canonicalJson`, sorted keys) of the document without its files' `data`: the
same looks, rules and files give the same hash whether or not the bytes travel with the document, and one changed composition gives a
new hash. **`shippedPack()`** is the engine's shipped looks as the starter pack (`slug: "qerr-starter"`), each a copy
(`origin: "copy:shipped:<id>"`), with no rules and no files.

Tests: `packages/engine/test-design-pack.ts` (the starter pack passes; each attack and each limit is refused with its path; the hash),
the pack case in `test-design-security.ts` (hostile names and an SVG posing as a picture, never echoed) and
`packages/ai/test-pack-rules.ts` (the rules).

### Packs in the company app

The web app reads the library and imports from it; it never publishes (the staff app does). Its code: `apps/web/src/server/services/packs.ts`
and `routes/packs.ts` (`/api/packs`, see `apps/web/README.md`), and the own-look writes in `services/looks.ts`.

- **Seeding.** At every start the server writes the engine's shipped looks (`shippedPack()`) as the listed pack `qerr-starter`, a new
  version only when `packHash` is new. Two servers starting at once leave one pack and one version: the unique keys (`slug`;
  `[packId, hash]`) turn the loser's write into a read of the winner's row. No company's look changes.
- **Storage.** The staff app's publish stores a version's files under `packs/<packId>/<version>/files/<sha256>.<ext>` and its sample
  pictures under `packs/<packId>/<version>/previews/`; nothing else writes there. The publish is a background run in the staff process
  (checks and publishes one at a time, with progress and time caps; deploy/README.md, "Publishing a pack"); a publish of a new pack that
  fails after writing files deletes what it wrote under its own `packs/<packId>/` and nothing else. These keys are not secret: every active
  company may read them, they never change, and they hold no company's data, so unlike a company's private keys they carry no random
  segment. The company app reaches them only through `packStorage` (`storage/types.ts`: read, check and sign keys under `packs/`; no
  write, no delete), and the local driver's signed link serves a `packs/` key to a member of any active company. They are never under
  the public prefix: the staff panel's Storage page refuses to save a public prefix that starts with `packs/`, and so does the
  database (a CHECK on `platform_storage`).
- **Reading a file.** Every time a stored file is read (`readPackFile`), its sha256 is recomputed and its bytes sniffed against the
  kind and type its row records; a file changed in storage is refused, naming the pack and the file's hash, never its key.
- **Import.** The whole version is checked again first: the stored manifest against the hash it was published with, every file read
  as above, and the document with its bytes through `validatePackWithRules(doc, { withData: true })`. Any problem refuses the import and
  writes nothing. The look is copied as the pack has it: its definition keeps the pack's `origin` (`starter` or `copy:shipped:<id>`)
  and takes the company's slug as its id; no allowance is added. Provenance lives on the row only: `origin = 'pack:<slug>@<version>'`
  (display data, never parsed as a look reference), `packVersionId`, `packLookId`, `importedHash`. Each design gets the pack's rule
  for its slot (`<kind>/<index>`), validated by `validateUsageRule(rule, 'template')`, or the template default.
- **Updates** (Call 5) are a person's choice, never automatic. `importedHash` is the sha256 of the canonical JSON of the look's settings
  and every design in order, each with its draft when it has one, its `enabled` flag and its rule's columns. While it holds, an update
  puts the new version's designs into drafts (what is drawn changes only through publish and the gate); otherwise, or when a look in
  use would change its settings, the new version becomes a new own look beside it.
- **Trying** a pack look draws it with the company's own brand through the look preview renderer and stores nothing.
- **The Templates page** (`apps/web/web/src/pages/templates/`) is where people meet all this, in their own words: a **template** is one
  design of a kind of post, the **template set** is the look in use, and a **pack** is a set of ready-made looks. "In use" shows the
  look in use to every role (`GET /api/looks/in-use`: names, origins, designs and their rules, never a definition) with a sample of each
  switched-on design; "Library" lists the packs, the starter pack included, and the company's imports. A pack look with no stored
  previews (the starter pack stores none) is drawn there with the company's own brand, as trying draws it, once its card is on screen
  and one look at a time. Only owners and admins try,
  import, update, tweak or change a rule. An update is taken only through its confirm dialog, which says, for an edited look, that the
  new version comes in as a new look beside it; after an update in place the page lists the designs still waiting to be published,
  since "update available" clears at once.
- **Pack files in every render path** (`services/pack-files.ts`). A look validates with the files of the pack version it came from
  (`BrandLook.packVersionId`; a look sent whole is checked with the version of the company's own look of that id) wherever the app
  validates or gates a look, so an imported look that draws a pack file is never marked as needing attention. The files reach the engine
  only through a brand's `packFiles` list, in a folder named `pack-files`:
  - the **company folder** carries the active look's files in `state/brands/<companyId>/<hash>/pack-files/<sha>.<ext>`, listed in its
    `brand.json` (the folder's hash covers them); render-post and the AI library read them from there;
  - a **look preview, a pack try or a gate** copies the drawn look's files into its own run, `out/look-render/<uuid>/pack-files/`, and
    lists them on the brand in memory (the company folder's own are left out); the run folder is removed afterwards.

  Every copy is read from storage through `packStorage` and `readPackFile` (sha256 and sniff), only the files the look names and only from
  its own version; a sha that version does not carry is refused. Nothing is written to storage, the vault or under `brands/`. A refusal
  names the pack and the file's hash, never its key. The new company folder then cannot be written: the company keeps drawing with its last
  good folder, and only a company that has none draws nothing (`BrandUnavailable` says why). No other brand ever stands in. A copy of an imported look, or a look the template drafter made from a pack
  look, keeps drawing that version's files: it has `packVersionId` but no `packLookId` or `importedHash`, so it is not an import and is
  offered no update.

## Packs: pictures and fonts a look carries

A look may draw with files a template pack carries: a `graphic` whose `ref` is `pack:<sha256>` (a picture) and a font role with
`"source": "pack"`: `{ "source": "pack", "file": "pack:<sha256>", "family": "...", "weights": [...] }` (`family` is only the name people see;
it is never written into a page). A pack file is named by the sha256 of its bytes and nothing else (`PACK_REF` in `lib/design/look-desc.ts`).

- **Validation.** `validateLook(look, where, { packFiles })` (and `validateLooks`, `postCompositionProblems(comp, look, kind, { packFiles })`,
  `validateDesign(..., { look, packFiles })`) take the files the brand carries, `{ sha256, kind, weights?, style? }` (the `LookPackFile` type
  of `lib/design/look-validate.ts`; other keys of an entry are ignored). Without `packFiles`, a look that names any pack file is refused; with
  it, each must be listed as the kind its place takes: a graphic a picture, a font role a font. A pack font role's weights must lie within the
  weights the file covers (`weights` of the entry, 400 when it gives none, checked against the file itself when the pack was stored), the
  type styles and texts set in that role use only weights the role lists (as for a library font), and an italic file cannot be a role's face.
  The look's weight shift dial (`dials.weightShift`) moves every weight the page sets; a shift that would carry one of a pack font role's
  weights past the weights its file covers is refused at `dials.weightShift`, naming the weights it would set, so the look fails at
  validation rather than at every render. `validateBrand` passes the brand file's own `packFiles`.
- **Which files a look uses.** `lookPackFiles(look)` lists the shas (fonts first, then pictures); `compositionPackRefs(comp)` the pack
  pictures one composition places. `postComposition`, `postCompositionGraphics`, `postCompositionDevice`, `usedComposition`, `pictureUses`
  and `resolveLook` take `{ packFiles }` too; `lib/design-render.ts`, the batch validator and the AI library pass the brand file's.
- **Drawing.** The renderer finds a pack file only through the brand's `packFiles` (`brand.packFiles` of the loaded brand), by its sha
  (`readPackFile` in `lib/design/pack-files.ts`): the listed path is checked again (relative, in a `pack-files` folder, named by the sha,
  inside the repository after links are followed), the bytes must hash to the sha and sniff as the kind (a PNG or WebP picture; a woff2 of at most 2 MB, the pack's own limit, for a
  font). A pack picture placed as a graphic must be a PNG or WebP with transparency; it reaches the page through `ctx.image()` as a checked
  `data:` URI like any graphic, and the enlargement, emptiness and contrast checks read it. A pack font is embedded as one `@font-face` under a
  fixed alias, `VF Pack <n>` (n counting the look's pack font files in role order from 1), declared for the weights the file covers, and the
  role's stack names that alias; nothing of the pack but its checked bytes reaches the CSS. Its character map must be readable, so the glyph
  check reads it like any embedded font (a character it lacks fails the render; it is never left to a system font or an empty box). A page that
  sets a pack font at a weight the file does not cover is refused.
- **Refusals.** A pack file the brand does not list, or that is missing, changed (its bytes no longer match the sha) or of the wrong type is a
  `DesignError` naming the sha; the page is never drawn with a fallback font or without the picture. Every pack font of the look is read
  (a missing one refuses the page even where this composition does not set it); only those the composition sets are embedded.
- **Where the files come from.** The engine does not copy them: the app writes the active look's files into the company's brand folder
  (`<folder>/pack-files/<sha256>.<ext>`) and lists them in `brand.json` `packFiles`, and a preview or gate of another look copies that look's
  files into its run folder and lists those in the brand it hands the engine. Tests: `test-design-look-packfiles.ts` (fixtures built at run
  time: a transparent PNG drawn by code and a copy of a library font).
