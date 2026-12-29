# AI pages: the AI writes each post's image as a web page

Status: approved by the owner on 29 Dec 2026, starting with the trial; after two trials the owner said to start building. The owner chose the whole-page approach on 29 Dec 2026.

## Intent and why

The owner finds the engine's images repetitive, sparse and worse than a polished page written in HTML. The AI should write the whole
page of a post in HTML and CSS, with canvas, WebGL or Three.js where they help, good enough that it does not look AI-generated. Facts are
also reaching posts in the vault's own wording; they should be said afresh.

Success: the owner looks at a batch of AI pages next to today's images and would publish the AI pages.

## Goals

- Each single post's page is composed by the AI: layout, type, colour, art. No template decides it.
- Posts in a batch, and next to the recent ones, look like one brand but not like one template.
- What the image says is still the post's approved words, readable and uncut.
- Vault facts are reworded; figures, names, prices, dates and quotations stay exact.
- The look system is removed once AI pages have replaced it (asked for by the owner on 29 Dec 2026).

## Non-goals

- Video or animation: the page is drawn to one still image.
- Carousels, in the first version. They keep today's designs until step 5.

## Anti-goals

- A page that silently falls back to a stock design.
- A page that can reach the network, a key, the database or another company's files.
- Stock "AI" styling: purple gradients, glowing orbs, glass cards, emoji icons, everything centred.

## Approaches

1. **The AI writes the whole page (chosen).** Most freedom and most variety. Needs isolation and new checks, because the page is now code.
2. **The AI draws only the artwork, the engine sets the words.** Safer and simpler, but the layouts stay alike, which is the complaint.
3. **Improve today's designer.** No new risk, but it can only arrange the look's fixed elements. Rejected for the same reason.

## How a page is made

1. **Direction.** One call per batch gives each post its own creative direction (idea, layout, type scale, use of picture, technique). It sees
   small images of the company's recent posts and must differ from them.
2. **Page.** One call per post returns the page. It gets the direction, the post's words, the brand's colours, fonts, logo and visual
   direction, and the picture. It names pictures and fonts by placeholder; the app puts the checked files in.
3. **Draw and check** (below).
4. **Look and improve.** The model sees its own render with the check results and returns a better page. At most two such rounds.
5. If no version passes, the post says so on its card, with the reason and a "Try again" button. Until the cleanup it keeps the look's design
   meanwhile; after it, the post has no image and cannot be approved until one is made or uploaded.

Steps 1 and 4 need a model that reads images. Hetzner documents that for GLM 5.3 Flash and Qwen4 35B; it refuses pictures for GLM 5.3 (seen on 29 Dec 2026). With a model
that cannot, step 4 uses the check results only.

"Draft with AI" makes AI pages by default. Until the cleanup, the post page can switch between the AI page and the look's design. Changing
a post's words asks the AI to fit the page to them again and takes an approval back.

## Pictures

The AI may edit the post's picture to fit its design, with CSS, canvas or WebGL: crop, mask, cut out by colour or edge, recolour, grade, blend,
blur, add grain or depth, and place type behind or in front of it (asked for by the owner on 29 Dec 2026). The file in the vault never
changes; only the page's image does. It may also draw its own illustrations and scenes in code. My call, for the owner to correct: it must
not change what a photograph says is true, so no altered faces or bodies, no changed screens, documents or amounts, nobody added or removed.
A person still approves every post.

## Checks

Kept: contrast measured on the pixels, no cut-off words and none covered beyond reading, picture enlargement, a glyph for every character, exact image size, the
logo present and undistorted.

New: every visible word must come from the post's words or the brand's name and address, and the post's headline, figure or quotation and
its sub must appear whole. Text is real HTML text: drawing text on a canvas is switched off, so it can always be read and checked.

Colour (asked for by the owner on 29 Dec 2026): the engine measures and the AI judges.

- The engine draws the page twice, with and without its words, and compares each text's colour with the pixels really behind it, photograph
  and art included. Targets stay the brand's own (never below 3:1). White on white, or amber on white, fails with the text, its ratio and
  the ratio it needs, and goes back to the AI to fix. The logo and any mark that carries meaning are held to 3:1.
- Words over a busy picture fail even when their colours differ enough: at most 5% of the area behind a text may be sharp edges.
- A text the engine cannot measure (a gradient fill, a blend mode, near-transparent words) fails too; it is never passed unmeasured.
- The AI looks at the drawn page for what numbers miss: clashing colours, a muddy grade, a photo that does not sit in the palette, ragged
  cut-out edges, large areas that melt into each other.
- The page kept is the best one that passes every measured check, not the last one written. If none passes, no image is attached and the
  post says why. The AI's opinion can never overrule a failed measurement.

Dropped for AI pages: the grid, three sizes of type, fixed colour roles and the emptiness limit. The look-and-improve step judges those.

## Safety

The page runs code a model wrote after reading text from the web, so it is treated as hostile.

- It is drawn in a separate renderer container with no network, no environment secrets, no database, no storage and a read-only disk. The app
  hands it one self-contained page over a local socket and gets back an image and measurements.
- One fresh Chrome per page, killed after 20 seconds, with memory and process limits.
- The page's policy allows inline code and `data:` files only; every other request is refused, as now.
- Three.js is a copy pinned in the web app and added when a page asks for it. The engine and the AI library stay dependency-free.
- `Math.random` and the clock are fixed, so the same page always draws the same image.
- A page is never shown as live HTML in anyone's browser: people only see its image.

AGENTS.md rules 10 and 11 forbid AI-written HTML today. They change with the first commit that needs it, with the owner's approval recorded.

## Rewording facts

The drafting prompt already asks for this, but nothing checks it. A new check compares each caption and image text with the facts it cites and
sends back a post that repeats eight or more words in a row. Figures, names, quotations and phrases a fact's own rules require do not count.

## Cleanup

The engine draws every image today, so nothing is removed before its replacement works in production.

Removed:

- Engine: the look interpreter, its validator, elements, shipped looks, packs, series marks, chart drawing and the page checks only looks use
  (about 7,000 lines), with their tests.
- AI library: the composition designer and the template drafter, with their prompts.
- App: the Templates and Looks pages, the design editor and their services (about 13,000 lines).
- Staff app: publishing template packs. Companies, staff accounts and storage stay.
- Database: the tables for looks, their compositions, packs and pack files, and usage rules on templates.

Kept: everything that sends to Buffer, batches, accounts, media checks, the brand (name, colours, fonts, logos, voice), the Chrome driver, and the
checks for contrast, glyphs, enlargement and size. Named series stay as a planning feature; only the way looks drew their marks goes.

Images already made are stored files and are untouched. A post not yet sent keeps its image, but making it again gives an AI page. The database step
cannot be undone, so it ships last, in a release of its own, after a backup and the owner's separate go-ahead.

## Order of work

1. **Trial, thrown away afterwards:** the five January posts, made with the owner's Hetzner models and shown beside today's images. It
   answers whether these models are good enough. If they are not, the trial is repeated with another model before anything is built.
2. The rewording check.
3. The renderer container and the checks.
4. The page writer, then the app's screens.
5. Carousels, as a design of their own.
6. The cleanup, once the owner is happy with AI pages in production: screens and services first, then the engine and AI library, the
   database last.

## Left to the builder

The socket's message format, where the page is stored, the exact limits, and the wording of the prompts. Calls made here that the owner may
change: two improvement rounds, eight words, 20 seconds, AI pages as the default.
