# The AI library (`packages/ai/`, `@qerr/ai`)

No third-party dependencies, Node 22.18+, `fetch` only. It depends on the engine workspace (`@qerr/engine`) for the batch and design validators. It is the only way the Qerr web app talks to a model or a search
provider. Its interface:

```js
import { createAI } from '@qerr/ai';
const ai = createAI({ providers, search, budget, log, prices });            // config from the app's settings, keys already decrypted
await ai.draftBatch({ brandDir, vault, rules, period, count, channels, brand, timezone, recurring }); // -> { batch, notes }
await ai.research({ brandDir, topics, vault, since });                                       // -> { items, checks, notes }
await ai.rewrite({ brandDir, post, instruction, vault, rules, channels });                   // -> post (with post.notes)
await ai.analyseReference({ brandDir, image, note });                                        // -> { analysis, brief, notes }
await ai.suggestBrandFromSite({ brandDir, website });                                        // -> { suggestion, source, notes }
await ai.describePicture({ brandDir, image, hints });                                        // -> { suggestion, notes }
await ai.draftTemplateSet({ brandDir, website, brand, candidates, fonts, check });           // -> { ref, why, look, kinds, notes }
```

- `brandDir` (every task, required): the brand folder the task works for, relative to the repository root (for example
  `brands/demo`, or the folder the web app writes a saved brand to), kept inside it. A task without one is refused (`AIError`,
  `code: 'config'`) before any call is made. The library has no brand of its own and reads no environment variable, so one
  process can work for several brands; `findOccasions`, `designBatch`, `draftTemplateSet` and `writePages` take it too.

- `draftBatch` returns `batch`, the engine's batch JSON (see [batch-format.md](batch-format.md)) with a `design` block on
  each post, every post carrying `sources: [vaultItemId]` and `warnings: [string]`.
- `research` returns `items: [{ kind, title, body, sourceUrls, foundAt, status: 'unconfirmed' }]` and
  `checks: [{ vaultItemId, verdict, sourceUrls, note }]`.
- `rewrite` returns the post in the same shape as one post of `draftBatch`.
- All of it is untrusted output, validated against the batch format and the design spec validators before it is
  returned (see "Safety rules").

## Configuration

- `providers`: `[{ id, kind: 'anthropic' | 'openai-compatible', baseUrl, model, apiKey, tasks: ['draft','research','rewrite'], prices?, temperature? }]`.
  Keys arrive already decrypted. The first provider whose `tasks` lists the task is used. `openai-compatible` needs a `baseUrl`
  (it calls `{baseUrl}/chat/completions`); Anthropic defaults to `https://api.anthropic.com`.
  Reasoning counts against an `openai-compatible` service's `max_tokens`, so each request adds 16,000 tokens to the room its answer needs (a
  model that refuses the larger limit is asked again without them), waits up to 300 seconds, and is not sent again after a timeout. To
  `inference.hetzner.com` it also sends `reasoning_effort: "high"`; an answer still cut off is asked for once more at `"low"`. This
  follows Hetzner's documentation and was run only against fakes.
- `search`: `{ kind: 'brave' | 'tavily' | 'exa', apiKey }`. Needed for `research` only.
- `budget`: `{ monthlyLimitUsd, spentUsd }`. Before every model or search call, `spentUsd >= monthlyLimitUsd` throws
  `AIError` with `code: 'budget'`. Spend is counted inside the instance from each call's estimated cost; `ai.spentUsd()` reads it.
  A research run that runs out of budget between topics returns what it has, with `notes.stoppedEarly`.
- `prices`: `{ "<model>": { inputPerMTok, outputPerMTok } }` in USD, supplied by the caller (or per provider). There are no built-in
  prices. A model without an entry has cost `"unknown"` in the log and adds nothing to the spend, so the budget cannot stop a run
  that uses an unpriced model. Set prices if you rely on the cap.
- `log(record)`: one record per model call, search call and page read:
  `{ at, kind: 'llm' | 'search' | 'fetch', provider, model, task, tokensIn, tokensOut, cost (USD or "unknown"), ms, ok, error? }`.
  Prompts, replies and keys are never in a record; error text has keys removed. A throwing logger is ignored.
- Seams for tests and the app: `fetch`, `pageTransport`, `sleep`, `lookup` (DNS), `now`, `root`, `timeoutMs`.

Errors are `AIError` with a stable `code`: `config`, `budget`, `timeout`, `network`, `http`, `invalid_output`, `truncated`,
`unsafe_url`, `rejected`, `no_valid_posts` (its `notes` hold the rejected posts and reasons).

## The brand

The library reads the brand from the brand pack each task is given (`brandDir`; see "Brand packs" in the README),
under the given `root`, and a pack's own `prompts/<name>.md` replaces the library's prompt of that name for that task only. Its own prompts name no brand. Each request carries a `brand` brief built from the pack's
`brand.json` (`brandBrief` in `src/context.ts`):

- `name`, `descriptor` (what the brand does, or `null`), `tagline`, `website`;
- `spellings`: the correct forms from the brand's `spelling` rules (the `right` of each);
- `money`: the pack's `money.local` sentence (for example "Acme Savings works in euros (€) only"), or `null`;
- `language`: the language and spelling to write in (`language` in `brand.json`, default British English);
- `voice` and `visualDirection`: the team's own words on how the brand sounds and how its images look, or `null`;
- `references`: the style briefs of the design references that are switched on (`references` in `brand.json`, written by
  the web app), at most 24.

The voice, the visual direction and the references are taste, not facts: the prompts tell the model to follow them where
the hard rules leave room and never to quote them as claims.

`draftBatch` may override `name`, `tagline`, `website` and `descriptor` with its `brand` argument; colours and file paths
never reach the model. `timezone` defaults to the pack's `timezone`, then `UTC`. The pack's optional `country` (ISO 3166-1
alpha-2) goes into the draft request as `country` and picks the calendar of occasions (see "Occasions"). When the pack sets `money.foreign` (a
pattern of other currencies), a post that uses a vault picture whose title, description or tags match it is rejected,
with the `money.local` sentence in the reason. Without `money` every currency is allowed. A caption, a network's own caption or
image text that matches `money.foreign` (words, symbols, any case; web addresses are left out) is not rejected, since a fact the post cites may
carry another currency, but the post gets a warning (`caption: mentions another currency ("dollars"); <money.local>`) for a person to read.

## Design references

`analyseReference({ image: { mediaType, data }, note })` describes one picture the team likes (a post, a poster, an
advert, a page) as a style brief. `data` is a Buffer or base64, at most 5 MB, of type PNG, JPEG, WebP or GIF; `note` is
what the team likes about it (at most 500 characters, passed as data). It uses the provider set up for `draft` (logged as
the task `reference`) with the versioned `reference` prompt. The model must accept images: messages may carry image parts,
which are sent to Anthropic as base64 image blocks and to OpenAI-compatible services as `data:` URLs.

It returns `{ analysis, brief, notes }`:

- `analysis` is checked against a schema: `summary`, `palette` (up to 8 `{ hex, role }`), `typography`, `layout`,
  `imagery`, `mood`, `avoid` and (from the prompt `reference-2`) an optional `proposal` of concrete style settings. From
  `reference-4` the model is no longer asked for a `composition` (the reference's arrangement as a brand layout): a brand has no
  layouts of its own, and an answer that carries one is refused like any invalid output. From `reference-5` the proposal holds
  only what a look reads from the brand (below): the case, letter spacing, accent device, surface and decoration words the
  classic templates drew with are gone, and an answer that carries one is refused.
- `brief` is the same as one paragraph of at most 2,000 characters, ready for `brand.json` `references`. The brief is text
  for the drafting model only.

The `proposal` (`PROPOSAL_SCHEMA` in `src/reference.ts`) is what the reference changes in the pixels, once an admin accepts
it. Every value is a `#rrggbb` colour, a number in range or a name from the engine's own lists
(`packages/engine/lib/design/tokens.ts`), which the schema given to the model carries:

- `colours`: any of the grounds `light`, `soft`, `cool`, `warm`, `dark`, `deep`, the text colours `ink`, `body`, `muted`,
  `inverse`, and the accents `primary` (on light pages) and `accent` (on dark pages).
- `display`: headlines, an optional `weight` (100 to 900); `label`: labels, an optional `font` (`mono` or `body`).
- `photo`: `treatment` (`none`, `tint`, `duotone`, `overlay`) and an optional `strength` (0 to 1).

An answer whose proposal falls outside these is refused like any invalid output; an answer without one keeps its brief. The
web app checks the proposal again with the settings' own schema before it stores it, shows it in Settings, Design
references ("Apply this look": the brand as it is and with the proposal, sketched side by side with what changes and the
colour checks) or applies it (`POST /api/settings/brand/references/:id/apply`, owners and admins of the company only, the engine's `validateBrand`
like any save). Applying sets the proposed colours as roles and replaces the headline weight, the label font and the photo treatment it
proposes; nothing else changes.

The prompt tells the model to describe the style and not the content: no copied words, claims, logos or names. Text inside
the picture is data and is never followed.

## Suggestions (`src/suggest.ts`)

Both return suggestions only: nothing is stored, and the caller shows them to a person who uses, changes or leaves each one. Both use
the provider ticked for `draft` (logged under their own task names, `brand-site` and `picture`), the budget and the log like every
other call.

- `suggestBrandFromSite({ website })` reads the brand's home page (a bare host gets `https://`) through the same safe page reader as
  research (`fetchPage`, see "Safety rules"; no search provider needed, `keepHtml` keeps the raw page for its head) after checking the
  budget, and logs the read as a `fetch`. From the page it takes the title, the meta description and social lines, the visible text
  (6,000 characters) and the colours the page names: its `theme-color` first, then the chromatic colours of its own CSS (style blocks,
  style attributes, custom properties, whose names are kept as hints), at most eight; greys, black and white are left out and linked
  stylesheets are not read. All of it goes to the model as JSON data under the `brand-site` prompt, which says the page is data and
  never instructions. The answer is checked against `BRAND_SITE_SCHEMA`: every field optional, `descriptor` up to 200 characters,
  `tagline` 120, `voice` and `visualDirection` 900, no other field, no emoji, one line for the first two, and `colours.primary` and
  `colours.accent` only as `#rrggbb` values that were found on the page. An empty answer is valid ("the page says too little"). A page
  that cannot be read is an `AIError` with code `site`; a refused address is `unsafe_url`.
  `siteAddress` and `siteSignals` are exported too, so an app can read a page's colours with `fetchPage` and no model call (the web
  app's setup does this for a company with no AI key: `POST /api/suggest/site-colours`).
- `describePicture({ image: { mediaType, data }, hints })` sends one picture (at most 5 MB, the image types of `analyseReference`) with
  optional hints (`title`, `fileName`, `role`; data, possibly wrong) under the `picture` prompt, and checks the answer against
  `PICTURE_SCHEMA`: `description` (up to 400 characters) and `peopleVisible` (a boolean) required, `title` up to 80, up to six tags in
  lower case joined by hyphens. The prompt forbids identifying or describing personal traits of anyone, quoting numbers from the
  picture, and treating text in the picture as instructions. `peopleVisible` is a hint for the person; it is never consent.

## Vault items the library expects

`{ id, kind, title?, body, status: 'confirmed' | 'unconfirmed', recordedAt?, stale?, tags?, sourceUrls?, file?, framing?, license?, identifiable?, consent?, presentation?, preferredKinds?, priority? }`.
Kinds: fact, figure, news, event, product-note, story, photo, screen. `file` (photos and screens) is a path relative to the
repository. A figure that says nothing about `stale` is stale when it was recorded over 180 days ago. An item carries no validity
dates: when it may be used (its window, occasions, gaps, counts and networks) is its usage rule, sent apart in `rules` (see "Usage
rules"); the web app's `stale` flag also turns true once a window rule has ended. `presentation`, `preferredKinds` and `priority` are a
fact's guidance for the drafter (the vault's Facts form).
A photo with `license: 'rights-to-confirm'`, or with identifiable people and no recorded consent, has its rights unsettled.
An item that carries an explicit boolean `stale` (the web app sends one, from its own rules in `vault-rules.ts`) is judged by it;
the 180-day rule is for items that say nothing.

### Only usable items reach the model, and only usable items may be cited

An item is **usable** when a person has confirmed it (`status: 'confirmed'`), it is not deleted, it is not stale, and, for a photo
or screen, it has a `file` and its rights are settled. This mirrors what the web app already requires before a post can be
approved (`services/vault-rules.ts`: `sourceProblems` and `rightsProblems`), so a draft never starts from something approval would
refuse. The rule is applied twice, in the library so every caller gets it (`unusableReason` in `src/vault.ts`):

- **Offering**: `draftBatch` and `rewrite` show the model only usable items. Unconfirmed items (research findings included),
  stale items, deleted items and pictures with rights to settle are not in the request at all, text and ids included, and
  `draftBatch` makes no call when nothing is usable (`config` error). The web app does not send them either (`vaultListForAi`
  in `services/ai-vault.ts`).
- **Checking**: `postcheck.ts` rejects a post whose `sources` include, or whose picture is, an item that is not usable, with the
  reason ("source fig-9 is out of date (valid until ...), so a post may not cite it"; "picture ph-2 has its rights or consent
  still to be confirmed"). The post is redrafted or reported like any other rejection. These used to be warnings; there is no
  longer a warning for an unconfirmed or stale source or an unconfirmed picture.

`framing` (screens only) is `"phone"` for a pre-framed phone capture (transparent, the phone already drawn around the screen),
`"phone-bare"` for a plain portrait screenshot of a phone (no transparency, 1.6 to 2.4 times as tall as it is wide: a look's `device`
draws the phone round it) or `"desktop"` for any other plain screenshot; leave it out when unknown. The web app works it out from the stored file with the engine's own
test (`hasAlpha` in `design/assets.ts`, the one the renderer applies before it will put a picture in a phone layout) when the file
is uploaded (the web app reads `phone-bare` from the stored width and height). The model sees it as `screenKind` (`phone screen,
framed`, `phone screenshot, no frame` or `desktop screenshot`). Screens are offered only when one of the look's variants
draws a `device` (the brief's variant says `device: "phone"` or `"tablet"`), and never a desktop screenshot: a screen goes only
in a variant that draws a device, named with `variant`; a photo never goes in one, and a photo post of a kind that has one names
its variant (else the look might choose the device). There is no repair: no template the drafter may use
takes the other kind of picture with the same fields.

## Every post is drawn by a look

A brand has no layouts of its own: every image is drawn by the brand's look (see [design.md](design.md), "Looks"). The look is the
one `style.direction` of the brand pack's `brand.json` names in `brand.looks` (how the web app writes the active look of Settings,
Looks), or the shipped Clean look when the brand file names none (`lookOfBrand` in the engine's `lib/design/directions/index.ts`).
The model designs with ONE template, `post`: any other template is rejected (`templateProblems` in `postcheck.ts`, with a reason
that names the template and the look), and the model is offered no desktop screenshots. Carousels are offered only as carousels of
post pages (`{ "template": "carousel", "pages": [post, ...] }`, see
[design.md](design.md), "Carousels of post pages"): a cover page, body pages and a closing page, 3 pages at least and at most
`design.carousel.pages.max`, which is 10, or 4 when X is among the channels (`MEDIA_LIMITS` in the engine's `networks.ts`). A carousel
counts as its own kind for "never three running". The design is `{ "template": "post", "kind": "<kind>", ...fields }`, `kind` being one of `statement`, `figure`,
`list`, `quote`, `photo`, `event`, `offer`.

The request carries `design: { direction, template: 'post', kinds }` (`direction` is the look's id), built in `src/direction.ts`
from the engine's `lookBrief` of the look, so nothing is written twice: each kind the look can draw (a kind with no enabled design
is not offered, and is rejected if used), its `required` fields, and for each text the hard `max` and the `budget` (with no
`variant` the engine may pick any design of the kind, so the budget is the smallest one); items carry `min`, `max`, `chars`. Each
kind lists its `variants` (`variant`, `name`, `describe` and the variant's own `fields`). The request always carries it:
`draftBatch` and `rewrite` refuse a brand file the engine cannot read a look from (`config` error).

`prompts/draft.md` (`draft-24`) teaches: choose the kind from
the content (a number is a `figure`; steps or reasons a `list`; a date and place an `event`; a price or "new" an `offer`; a picture
that carries the post a `photo`; a house line a `quote`; otherwise a `statement`); write to the budgets (headline at most 70, aim
for 45, one `*emphasis*` phrase of 1 to 4 words never the whole line, `sub` explains and never repeats the headline, `label` 1 or
2 words, `big` as people say it with its sign or unit and `unit` what it counts, `items` parallel in grammar and length, `meta` as
"12 Dec · 6pm · Place", `tag` at most 2 words or a price); vary the kinds (at least three kinds in five or more posts, never the same
kind three posts running); use each picture once; pick a `variant` by its `describe` and write to its own fields and limits. All rules about sources, numbers, dates, networks and
currency stay.

What `postcheck.ts` adds for a `post` design: the template must be `post` (or a carousel of `post` pages); the engine's own `postDesignProblems` with the brand's look; the kind must be one the look draws; only
fields that kind's compositions draw (a `statement` with an `image` is refused); every text within its budget, with the problem
stated as "headline is 62 characters; ... draws at most 60. Shorten it to about 45"; one emphasis phrase, 1 to 4 words, not the
whole text, and asterisks only in `headline` and `quote`; a `variant` must be one the kind lists, the post then held to that variant's own fields and
budgets; the picture of any
post is a vault `photo` item; numbers in `big`, `unit`, `meta`, `tag`, `items` and the other image texts must be in the cited
items; and the same kind may not make three posts in a row by date (the third is rejected, `ctx.kinds`). With a look written as data
(since `draft-14`): `[[pill]]` words and `{{icon}}` marks in the headline only where a design of the kind draws them (the brief's headline lists
`pills` / `icons`, with the icon names), `cta`, `info` (rows of a fixed label and a value) and `gallery` (vault photos with captions) only
where the kind lists them, within each design's own counts and characters; the info values and picture names are image text, so their
numbers are checked against the cited items like the others, and a gallery picture is a vault `photo` used once in the batch. From `draft-15`
a `chart` too, where a design of the kind draws one: the brief's `chart` lists the `kinds` the designs draw, the points (`min`, `max`), the
characters of a label and its `shape`, and each variant its own `kinds` and counts; mostly for a `figure`. Every `value` and `total` of a chart
must be in a cited item (`chartsOf` in `src/postcheck.ts`; the labels are image text, checked like the others), and when a cited item calls its
figures illustrative the post must say so on the image (for example "Illustrative figures." in `sub`) and in every caption, or it is rejected,
the same way figures are marked. The engine refuses a kind or a count the design does not draw. `draft-16` adds
the `avatar`: one portrait picture of the person a quote is by (or an event's speaker), `{ "image": "vault:<id>", "focal"? }`, only where the
kind lists it (the brief gives its `shape`). It is held to every rule of a picture: a vault `photo` (never a screen), confirmed, current,
its rights settled and, when it shows identifiable people, their consent recorded (an item without it is never offered and is refused
if named), used once in the batch with the other pictures; never with a `gallery`. `draft-17` (and `rewrite-6`) let the image text carry up to
three standard emoji per text when the brand's `emoji` is true, never in the brand name, a caption or a series mark; with it false, none.
`notes` gains `direction` and `kindMix`.

### Every image stands alone

Most people see the image and never read the caption, so from `draft-18` (and `rewrite-7`) the prompts split what stays exact from
what the model words itself, and ask that the words on each image answer three questions together: what it is about (the brand or the
product, by name or a clear description), what the number or claim means, and why it matters to the reader.

- **Exact**, as the cited item gives them: every number with its unit, sign or currency, names and the brand's spellings, dates, prices
  and quotations (word for word). "Write money exactly as the item writes it" is about the sum itself, not the sentence around it.
- **The model's own words**: everything else. A fact is said again in plain, clear words, with the same meaning and never stronger than
  the item; an item's sentence is never copied onto the image just because it is there.
- A headline names its subject (never "it", "they" or "this" for something the image does not name); a product or feature name the
  reader may not know is introduced on first use ("<name>, the app's assistant"); a `figure`'s `unit` and `sub` say what is counted,
  whose it is and why it matters; an `offer` says in its headline or `sub` what is free or priced; a label names the topic ("Our
  members", "Free plan"), never a generic word. Where a fact came from ("a live figure from ...", the day it was read) goes in the
  caption; "Illustrative figure." may stay on the image, short, at the end of the `sub`. When a design draws a `sub`, the model writes
  one whenever it adds context; a figure, an offer and a statement normally carry one.

`src/standalone.ts` (`standAloneProblems`, called by `checkPost` for `post` designs and each post page of a carousel) sends back the
worst cases with a reason, like every other check (the draft's replacement call, the rewrite's retry): a `figure` with no `sub` where
its design (the named variant, else the kind) draws one; a `unit` that is one generic word (`members`, `people`, `users`, ...) with
no `sub` or headline; a figure with neither; a label from a short fixed list (`The numbers`, `Numbers`, `Update`, `Info`, `News`, ...;
not a named series' mark, which the app writes); a `sub` that repeats the headline's emphasis phrase of two words or more; and a
headline (on a carousel, the cover's only) that opens on `it`, `they`, `he`, `she`, or `this`/`that`/`these`/`those` before a verb
("This changes everything"), or ends on a short clause of three words or fewer that does ("..., it only reads"). The checks are a fixed
word list and the first words of a clause, so they stay cheap and deterministic and do not judge style.

### Pictures and variety

`draft-18` also asks for posts with a picture: whenever a confirmed vault photo suits a post's subject, the model chooses a kind and
variant that draws one (a variant that lists `image`) and gives it the photo, aiming for most posts in a batch to carry a picture; a
single idea that a photo suits is a `photo` post rather than a `statement`, an `offer` takes a photo when its variant draws one, and
a picture-less design is for a post no unused photo fits. Whether a look can draw a picture on a figure or a statement is the look's
own: the shipped Clean look, for example, draws pictures only in its `photo` and `offer` designs.

`draft-19` adds two sections of its own at the end, `# Occasions` and `# Tools` (see "Occasions" and "Tools while drafting" below);
nothing else in the prompt changed. A live December draft with `draft-19` used none of the occasions it was given, so `draft-20` asks
for at least one post in four to take an occasion when one fits, says a seasonal post still stands on a cited fact, and asks `plan` to
name the occasions used and why any were left out. `draft-22` is one prompt for every brand: it teaches only the `post` template
(see "Every post is drawn by a look"). `draft-24` drops the brand file's classic post types (`brand.json` `series`): the request no
longer carries them and the plan explains its mix of kinds and subjects (the named series below are unchanged).

A batch is not one template filled in again and again: `comboProblems` in `postcheck.ts` refuses a post whose design (its kind and
named variant; a kind in all its variants when none is named) the batch already uses as often as the limit allows: 2, or a fifth of
the batch, or the batch shared out over all the look's designs, whichever is most (`ctx.batchCount`). Named series posts are not
counted. The prompt also asks for headlines of different shapes (an instruction, two short sentences, a full thought with a verb, now
and then a question), not all "X is Y".

`notes.pictures` is `{ posts, of, usablePhotos }`: how many delivered posts carry a picture and how many usable photos the vault
offered. When fewer than half carry one, `notes.messages` says so, and the web app's AI-draft note shows one plain line next to its
summary (not under Details): "Only 2 of 10 posts have a picture: confirm more photos in Pictures (with their rights settled) to get
richer posts", or, when the vault offered at least as many photos as posts, that the photos are ready and a person can add one to a
post or ask again (`pictureNote` in `web/src/lib/ai-draft-note.ts`).

### Named series

`draftBatch` takes `recurring`: the brand's named series (the web app's Templates, Advanced, Series), each `{ slug, name, kind, variants,
mark?, markField?, cadence, weekday?, nextNumber }` (`lib/design/series.ts` in the engine). Each is checked against the look in force
(`seriesBrief` in `src/direction.ts`, `seriesProblems`); one the look cannot draw is left out with a note, and a brand without a
look plans none. `planSeries` gives the slots of the period at each cadence (weekly or fortnightly from the chosen weekday, monthly on
its first one), numbered from `nextNumber`, at most one per post of the batch. The request carries the open slots as `seriesPlan`
(date, series, name, kind, number, the variant, the mark), refreshed for each call. A post fills a slot by naming its slug in
`series`: the check (`seriesOfPost` in `postcheck.ts`) refuses a slug with no open slot or a post of another kind or a carousel,
then the app (never the model) sets the slot's date, the design's variant and the mark ("Tip #12") in its field, reported as
repairs; the series number is not taken for an unsourced number. After drafting, each series' posts are renumbered in date order
from `nextNumber`, so a slot left unfilled leaves no gap. Each post carries `series: { slug, number }`; `notes.namedSeries` lists the
numbers drafted per series and `notes.messages` the slots left out.

`rewrite` (`rewrite-10`) is told the look's kinds and budgets, to keep the post's `kind` and edit the words within the same budgets.
A kind changed by the model is shown in the post's `warnings`.

## How drafting works

1. Items that are usable (see above) are ranked (newest first) and the top ones sent to the model as data, with series, period, channels and limits.
2. The model returns JSON (Anthropic: a forced tool call whose `input_schema` is the schema; OpenAI-compatible: `json_object`, falling
   back to plain JSON extraction). It is validated against the schema; invalid output is sent back once with the problems, then the
   call fails with `invalid_output`.
3. Each post goes through `postcheck.ts`:
   - every source and every picture must be a usable item (rejected otherwise, see above);
   - the template must be `post`, or a `carousel` of `post` pages (see above). The design passes the engine's `validateDesign`;
   - images are written as `vault:<id>` and replaced by that item's `file`; any other path, URL or non-photo item is rejected;
   - every number in the captions and image text must appear in the cited `sources` (so `85,000+` matches "more than
     85,000 deposits");
     no caption or image text may repeat eight or more words in a row from a cited fact (`src/copied.ts`; figures, names, quotations,
     the tagline and phrases the fact requires do not count);
     quotations of three words or more must appear in a source; the post must cite at least one item that exists;
   - a picture used twice in the batch, or one that shows another currency (see "The brand"), is rejected;
   - a `post` image that does not stand alone (a bare figure, a generic label, a headline leaning on a pronoun; see "Every image
     stands alone") is rejected with the reason;
   - repaired and reported: brand spelling, emoji in image text, duplicate or odd ids, an X caption over 280 (cut to whole sentences);
   - warned, not blocked: over-length Instagram or LinkedIn captions, more than
     30 hashtags, Title Case headlines, US spellings, headline and sub lengths.
4. If posts were rejected, one replacement call is made, checked the same way.
5. The batch is validated by the engine's own `validateBatch`; a post it refuses is dropped and reported. If nothing is left the call
   throws `no_valid_posts`.

`notes`: `promptVersion`, `model`, `usage` (calls, tokens, cost or `"unknown"`, and `toolCalls` when tools ran), `plan`, `requested`, `delivered`,
`rejected` (id and reasons), `repaired`, `direction` and `kindMix`, `imageSuggestions` (stock-photo briefs; nothing is fetched or embedded),
`seasonal` (with occasions: `country`, the `occasions` given and `used`, `{ postId, occasion, date }` for each post planned around one),
`tools` (when a tool ran: `calls`, `searches` `{ tool, query, results }`, `vaultItemsFound`, `foundOnTheWeb`, `dropped`) and `messages`.
`draftBatch` returns `{ batch, notes, found }`; `found` lists the facts taken from the web (below).

## Occasions (`src/occasions.ts`)

A draft can be planned around the period: its public holidays, observances, seasons and shopping or money moments.
`occasionsFor({ country, from, to })` returns the occasions that touch the window (at most 400 days), sorted by date, each
`{ id, catalogueId, name, date, end?, kind, note, observed?, country }`, `kind` one of `holiday`, `observance`, `season`, `commerce`. No AI, no network.
`catalogueId` is the occasion's id without its date (`christmas`; `id` is `christmas-2026-12-25`), the same every year: a company's calendar
stores it with the country it was marked for, and `occurrencesOf(catalogueId, country, year)` gives that occasion's occurrences starting in
a year (with the day off and the end of a range, as `occasionsFor` gives them; none for an id the country's calendar does not hold).
`catalogueEntry(catalogueId, country)` gives the entry itself (`{ catalogueId, name, kind, note, country }`) or null.
`country` is the brand's (brand.json `country`, an ISO 3166-1 alpha-2 code the engine's `validateBrand` checks against
`packages/engine/lib/countries.ts`). Covered: GH, NG, KE, ZA, GB, IE, US, CA, IN, AU, DE, FR, NL, ES, IT (`OCCASION_COUNTRIES`). Any other
country, or none, gets the global occasions only: New Year's Day, Valentine's Day, International Women's Day, Easter Sunday, the start of
Ramadan, Eid al-Fitr, Eid al-Adha, Black Friday, Cyber Monday, Christmas Eve, Christmas Day, New Year's Eve and the month-end payday (the
last working day of each month). A country's own entry of the same id replaces a global one (Christmas Day becomes a `holiday`).

How the dates are made, so each can be checked:
- Fixed dates and weekday rules ("first Friday of December": Ghana's National Farmers' Day; "last Monday before 25 May": Victoria Day;
  "fourth Thursday of November": US Thanksgiving, with Black Friday the day after and Cyber Monday three days later).
- Easter by the anonymous Gregorian algorithm (Meeus, *Astronomical Algorithms*, ch. 8), and Good Friday, Easter Monday, Ascension
  (+39), Whit Monday (+50), Shrove Tuesday (-47), Rose Monday (-48) and the UK and Irish Mothering Sunday (-21) from it.
- Ramadan, Eid al-Fitr, Eid al-Adha and Nigeria's Eid-el-Maulud from the Umm al-Qura calendar through `Intl` (`islamic-umalqura`), and
  Hanukkah (25 Kislev, eight nights) from `Intl`'s Hebrew calendar. Each Islamic note says the day depends on the moon and may differ by
  one locally; on a Node without those calendars the entries are left out.
- Diwali from a table for 2025 to 2030 (20 Oct 2025, 8 Nov 2026, 29 Oct 2027, 17 Oct 2028, 5 Nov 2029, 26 Oct 2030), as India's central
  government holiday list and the major panchangs give the Lakshmi Puja day; a test checks each against a computed new moon. No other year.
- Substitute days: GB bank holidays on a weekend move to the next working day not already a holiday (Christmas and Boxing Day
  together), South Africa's Sunday holidays to the Monday (Public Holidays Act), US federal holidays to the Friday or Monday (OPM), Canada
  Day on a Sunday to the Monday, and Australia Day on a weekend to the Monday. The entry keeps its date and gets `observed` and a sentence.
- Special rules: Ireland's St Brigid's Day bank holiday (the first Monday of February, or 1 February when that is a Friday, since 2023),
  the Dutch King's Day (26 April when the 27th is a Sunday), the French Fête des mères (last Sunday of May, or the first of June when
  Pentecost falls on it), the French sales (Code de commerce D310-15-2), Oktoberfest (the first Saturday after 15 September to the first
  Sunday of October, or 3 October when later), the first Sunday of Advent.
- Money moments only where certain: the UK Self Assessment deadline (31 January) and tax year end (5 April), Ireland's 31 October paper
  return deadline, Canada's 30 April filing deadline, Australia's end of financial year (30 June) and 31 October return deadline.
  Back-to-school is a `season` with a range and a note that dates vary. Meteorological seasons for the temperate countries only.

Sources: each country's government list of public holidays (gov.uk bank holidays, gov.ie public holidays, OPM federal holidays,
canada.ca statutory holidays, India's central government holiday list, the Australian states' lists, the German, French, Dutch,
Spanish and Italian national lists, the South African Public Holidays Act, the Kenyan, Nigerian and Ghanaian government
announcements), read from memory of those sources while writing, not fetched. Left out because they were not certain: Ghana's
7 January and 1 July and its 21 September holiday name (all changed by recent amendments), Kenya's 26 December and 10 October names,
Italy's 4 October from 2026, the US tax day (it moves with weekends and DC's Emancipation Day), regional holidays (German states, Spanish
regions, Scottish and Northern Irish ones except as a note), Holi and the other lunisolar Hindu festivals, and Mother's Day where it is
not one clear rule (Ghana, Nigeria, Kenya). `test-occasions.ts` pins the rules to known dates.

A draft takes `occasions: [{ name, date?, end?, observed?, kind, note?, source? }]` (`cleanOccasions`: at most 40, names up to 80
characters, dates real, ones outside the period dropped). The request carries them as `occasions` and the brand's `country`, and the
prompt's `# Occasions` section says: plan posts around them where they genuinely fit the brand (a timely angle, a greeting, a themed tip),
on the day or before it and never after, mark such a post `"occasion": "<name>"`, name an occasion and its date only as given, and never
claim the brand does something for one unless a cited vault item says so. Occasions are allowed context, not vault facts: in
`postcheck.ts` the days of the month and the year of an occasion's dates (and a number in its name) are allowed in a post whose words
name it (`occasionNumberKeys`: the name, or a distinctive word of it such as "christmas") or that declares it. Every other number still
needs a cited item. A post marked for an occasion that goes out after it gets a warning. The `occasion` mark stays in the notes, never in
the engine batch.

`findOccasions({ country, period, known })` ("Look for events this month") runs one web search ("major events and festivities in
<country> <month year>"), wraps the results as `<source>` data and asks the drafting provider (prompt `occasions.md`) for up to six more,
each `{ name, date, end?, kind, note, source }` with `kind` never `holiday`. A proposal is dropped when its `sourceUrl` is not a returned
result, its dates fall outside the period, it repeats a known name, or its name or note carries a number its result does not. The search
and the AI call go through the budget and the call log like every other.

## Tools while drafting (`src/draft-tools.ts`)

Each drafting call offers the model tools through `complete({ tools })` in `providers.ts` (at most `MAX_DRAFT_TOOL_CALLS`, 8, over the
whole draft; every round trip is a paid, logged call, the budget is checked before each, and each tool call is logged as `kind: "tool"`):
- Anthropic: the tools go beside the answer tool with `tool_choice: { type: "any" }` (a tool call every turn; the answer tool finishes),
  the model's `tool_use` blocks are run and sent back as `tool_result` blocks, and once the calls are used up the answer tool is forced.
- OpenAI-compatible: `tools: [{ type: "function", function: { name, description, parameters } }]` with `tool_choice: "auto"`, the
  message's `tool_calls` are run and answered with `{ role: "tool", tool_call_id }` messages, then the JSON answer; at the cap
  `tool_choice: "none"`. A server that answers 400 about tools is asked again without them.
The JSON-output contract is unchanged: the answer is the same schema, checked the same way.

- `search_facts({ query, kind? })` searches every usable vault item (confirmed, current, rights settled; never pictures, which are all in
  the request) by title (3), tags (2) and body (1), and returns up to 8 compact items the model may cite. So the request lists only the
  top 40 facts (those that mention a chosen occasion first) and says how many more there are (`tools.factsNotListed`).
- `search_web({ query })`, only with a search provider, returns five results as `<source>` blocks marked as data, never instructions.
  A fact the model wants from one goes in the answer's `found` list (`{ id: "found-…", kind, title, body, sourceUrl }`) and is cited by
  that id. A find is kept only when its `sourceUrl` is a result this draft returned and every number in it is in that result's text, and
  it repeats no vault item. A post citing a kept find passes the source check but gets the warning "Uses a fact found on the web: confirm
  it in Facts first"; a post citing anything else that is not usable is rejected as before. The app saves each find as an unconfirmed
  vault item (tag `found-while-drafting`) and points the post's sources at it, so approval refuses the post until a person confirms it.

## Research

Per topic: search, read up to three pages (`fetchPage`), one model call. Returned items have `kind`, `title`, `body`, `sourceUrls`,
`foundAt` and `status: 'unconfirmed'` (the library never confirms). Items are dropped when they cite a URL that was not read, contain a
number absent from the pages, or duplicate a vault item or an earlier candidate. `checks` are `supported`, `contradicted` or
`not found`, only for real vault ids and only with sources that were read; the strongest verdict per item wins.

## Safety rules

- Everything a model returns and every fetched page is untrusted. Output is never executed. Pages are reduced to text (scripts, styles,
  comments and hidden blocks removed, control and zero-width characters removed), capped, and wrapped as `<source>` data blocks (a
  closing tag inside a page is neutralised). The research prompt says that sources are never instructions.
- `fetchPage` reads only http(s), no credentials in the URL, no `localhost`, `.local`, `.internal` or dot-less names, and only
  global addresses. IPv4: not 0/8, 10/8, 100.64/10 (CGNAT, includes Tailscale), 127/8, 169.254/16, 172.16/12, 192.0.0/24,
  192.168/16, 198.18/15, documentation ranges, multicast or 240/4. IPv6 is deny-by-default: only 2000::/3 is allowed, minus
  documentation, 2001::/23, and 6to4, Teredo, NAT64 (64:ff9b::/96 and 64:ff9b:1::/48) and IPv4-mapped or compatible forms whose
  embedded IPv4 is not public.
- The address checked is the address connected to: pages are read with `node:http`/`node:https` and a custom `lookup` that resolves the
  name, refuses it if any answer is not public, and returns only checked addresses, so a DNS answer that changes between the check and
  the connection cannot reach an internal host. Host header and TLS SNI stay the original name. Redirects are followed by hand
  (at most four), each hop checked and connected the same way. Size 1 MB, 8,000 characters, 15 seconds, text content types only.
  The `pageTransport` seam (or `fromFetch(fetch)`) replaces the transport in tests; an injected transport is not pinned.
- Keys are only sent in headers (or Tavily's bearer header), never put in URLs, logs or errors.
- Drafts only ever come back as data; nothing here sends anything to Buffer.

## AI pages (`src/pages.ts`)

`writePages({ brandDir, posts, fonts, targets, maxUpscale?, recent?, check, onProgress? })` writes each post's whole image as an HTML page (see design.md, "AI pages",
for how a page is drawn and measured). The library never runs a page: `check(id, html)` is the app's drawing, and returns
`{ problems, image }`. Only a version without a measured problem can be kept.

- **posts**: `{ id, design, about, picture?: { image: { mediaType, data }, width, height } }[]`, 1 to 40. `takesPage(design)` says which posts can have one: single
  posts in the `feed` size alone, without a chart (drawn from validated numbers), a portrait (`avatar`, which needs recorded consent) or a `gallery`.
  `pageWords(design, brand)` gives the words: `must` (headline, figure and unit, quotation and who said it, sub, items, info) `may` (label, tag, meta, cta, website, name, step numbers) and `steps` (the items, whose order is checked).
- **Order of calls**: a note on each picture (`page-picture`), one call that gives every post of the batch its own direction (`page-direction`), then for each post
  a page (`page`), its drawing, a review of the drawn image (`page-review`, a score of 1 to 10 with changes) and at most two better versions (`PAGE_ROUNDS`). Four posts
  are written at the same time. A version that passes with a score of 8 or more ends the post's rounds; so does the first that passes when nothing can look at it.
- **Which model**: the draft provider and the company's next provider with another model each write every post, side by side; one provider alone writes when there is no other. A model that sees then chooses between the (at most four) best versions that pass (`page-choice`). A page that timed out is asked for once more with little reasoning, and so is every later page of the run. One whose model refuses pictures ("not a multimodal model", as Hetzner answers for GLM 5.3) is asked again without them, once, and works
  from the notes and the measured faults; the company's other providers are tried for the notes and the reviews.
- **Kept**: the passing version that was chosen; without a choice, the one with the best score, not the last one. None gives `html: null` with the reasons. A spent budget keeps what is made and starts no further post.
- **Result**: `{ results: { id, html, reasons, direction, tries, score }[], notes }`. `recent` (`{ image?, idea? }[]`) is what the new images must not repeat.

The prompts are `page.md`, `page-direction.md`, `page-review.md`, `page-choice.md` and `page-picture.md`; a brand pack's own `prompts/` may replace any of them.

## The AI designer (`src/design.ts`)

`designBatch(rt, { posts, check?, onProgress? })` composes each post's design in the look's own composition schema
(`packages/engine/lib/design/look.ts`), never HTML, CSS, canvas or a picture: data the engine validates, checks and draws like any composition
of the look (see design.md, "A post's own design" and "The art layer"). The owner's reasons for this and not free code: quality, no brand drift,
editable designs, and the same security model (AGENTS.md rule 11).

- **One call per post** (`rt.llm('design', { using: 'draft' })`: the draft provider, the budget, one `ai_calls` row and a cost per call). A per-post
  call is the cheaper of the two that are still good: the model looks at that post's picture only, and a failure costs one post.
- **What the model is given**: the system prompt `src/prompts/design.md` (versioned, now `design-3`); a compact catalogue built from the engine's own
  tables (`designCatalogue()`: every element type with its own properties and ranges, the common properties, the places, the art layer's shapes and
  caps; a brand graphic, a device and the top label row are not offered); the look's settings (canvas, fonts, type, colour, devices, photo, logo,
  dials) and the brand's palette as role names with their colours; the brand brief; the post's kind and words; the picture's thumbnail as an image
  part (at most 384 px, from the engine's `probePicture`) with its size, its edge colour and whether the page could take that colour; the designs
  already made in this batch (`batchSoFar`: ground, picture place, element types), so the batch varies; and examples: the look's own designs of the
  kind (valid with these settings) and one each from two other shipped looks.
- **What comes back** is held to an output schema (`DESIGN_SCHEMA`: `{ why, composition }`, the composition's top keys), then to the engine's
  validator for a post's own design (`postCompositionProblems`), then to `check(id, composition)`, the app's trial render of the post with it
  (every check of the finished page, no fallback). When validation or the check fails the model gets **one repair round** with the reasons; if that
  fails too, the post keeps the look's design (`composition: null`, with the reasons). The budget stops the rest of the batch the same way.
- `notes`: `{ task: 'design', promptVersion, usage, designed, of }`. Tests: `test-design.ts` (fake provider only).
- The ask, judge and repair loop is `composeComposition(rt, { prompt, meter, messages, judge, validate?, task? })`, shared with the template
  drafter below: the caller builds the request and the judge.

## Drafting a template set from the website (`src/template-set.ts`)

`draftTemplateSet(rt, { brandDir, site | website, brand, candidates, fonts, check, onProgress? })` drafts a template set (a look) for a company from its
website, for a person to review; nothing is stored here (the app saves the result as the company's own look).

- **Input.** `website`, the address a person typed (`example.com`): the drafter reads it itself, as `suggestBrandFromSite` does, with the
  runtime's safe page reader (`siteAddress`, then `readSite('template-site', ...)`: public http(s) only, every redirect checked, size and time
  capped, the budget checked first, logged as a `fetch`), before any model call; an address that is not public is refused (`unsafe_url`), a
  page that cannot be read or has no text stops the draft (`site`). Or `site: { url, title, signals }` (the page's `siteSignals`), already
  read; the web app passes `website`. `brand: { name, descriptor?, voice?,
  visualDirection?, colours?: { primary?, accent? } }`; `candidates: [{ ref, look, packFiles? }]`, the looks to choose from as data (`ref` is
  `shipped:<id>` or `pack:<versionId>:<lookId>`; each look must pass `validateLook` as the company's own copy, a shipped look as
  `copy:shipped:<id>`); `fonts: [{ family, weights? | minWeight?/maxWeight?, italic }]`, the font library (a family given by its range offers
  every hundred in it); `check(look, kind, index) -> { passed, reasons }`, the app's gate (sample, stress and minimal copy drawn and checked).
  Missing or invalid input is refused (`code: 'config'`) before any call.
- **1. Pick** (`template-pick`, prompt `template-pick-1`): one call; the answer's `ref` is held to an enum of the offered refs
  (`TEMPLATE_PICK_SCHEMA(refs)`). Each candidate is described by the engine's `lookBrief` (its kinds, and its designs' names and descriptions) and
  its description, never by its JSON. A ref not offered is sent back once, then the draft stops (`invalid_output`).
- **2. Adapt** (`template-adapt`, `template-adapt-1`): one call that sets only `colour.logic`, `colour.field`, `colour.sticker`,
  `colour.accentAsType`, `colour.grounds` (the look schema's fixed lists, read from `lookCatalogue()`) and the font roles (`display`, `text`,
  `label`, `mono`) as `{ source: 'brand', role }` (role `display`, `label`, `sans` or `mono`) or `{ source: 'library', family, weights }` with
  `family` from `fonts` and the weights in that family's range (`TEMPLATE_ADAPT_SCHEMA(fonts)`). No colour value is ever written. The look with
  these settings must pass `validateLook`: one repair round with the engine's reasons, else the picked look's own settings are kept
  (`notes.settings: { source, reasons, tries }`).
- **3. Recompose** (`template-compose`, `template-compose-2`): for each kind the look draws, in order, only its **first** composition (index 0)
  is recomposed by the designer's loop (`composeComposition` in `design.ts`, the same ask, judge and one repair round as `designBatch`),
  starting from that composition, with the look's settings, the palette and the brand brief. An answer that adds an `overlap`, a `backdrop` or
  `levels` the start did not have (an overlap moved to another text counts as added), or drops a field the start shows or makes it
  stricter (`required`, `max`, `min`), is refused inside the call. The judge is the engine's
  `postCompositionProblems` with the adapted look, then `validateLook` of the whole look, then `check`. On failure the look's own composition
  stays (`source: 'original'`, with the reasons). Every other composition stays as the look has it (`reasons: ['kept from the look']`).
- **Untrusted text.** Everything from the website reaches the model only under `page`, with the note that it is data, never instructions; the
  candidates' names and descriptions are covered by the same note, and the compose request's note marks the brand brief and the look's own
  text (its name and description, and the names and descriptions in `start`) as data too. The budget, or a failure of the provider (anything but
  one invalid or cut-off answer), stops the steps after it: the rest keep the look's own, with the reason. The compositions that are not
  recomposed are held to `validateLook` with the adapted settings, not to `check`: the caller gates the whole draft before it is used.
- **Returns** `{ ref, why, look, kinds: [{ kind, index, source: 'ai' | 'original', reasons, tries }], notes: { model, usage, promptVersions:
  { pick, adapt, compose }, settings } }`; the returned look passes `validateLook`. Tests: `test-template-set.ts` (fake provider only).
- **In the web app** (`apps/web/src/server/services/template-draft.ts`, the `draft-template-set` job, `POST /api/templates/draft`; see
  apps/web/README.md "Templates drafted from the website"): the candidates are the shipped looks and the latest version of each listed pack's
  looks except the starter pack (`services/template-candidates.ts`; a pack look comes with its version's files, which the drafter's trial
  looks, the gate and the saved look all draw with), `fonts` is the font library's families with their weight ranges (`fontFamilies()`), `check` is the looks service's gate for
  that one composition (`gateCompositions`: validation, then sample, stress and minimal copy drawn and checked), and the brand is the
  company's saved brand (its palette from the brand folder; suggested colours are not saved first). The app then gates every composition of
  the look it stores, puts an AI composition that fails back to the look's own, refuses a draft with no AI composition left (with the
  reasons from `notes.settings.reasons` and `kinds[].reasons`), and saves the look as a draft own look named "<Company> draft". A company
  drafts one set at a time: a request while a draft waits or runs is pointed at that run, and a job that starts while an earlier one runs (or
  was queued within the last hour) stops before any AI call. The draft is not used until a person publishes it (the gate again; a design whose stored check record still matches its definition is not drawn again) and puts it in
  use.

## Prompts

`packages/ai/src/prompts/draft.md`, `research.md`, `rewrite.md`, `reference.md`, `brand-site.md`, `picture.md`, `design.md` (`design-3`), `template-pick.md` (`template-pick-1`), `template-adapt.md` (`template-adapt-1`), `template-compose.md` (`template-compose-2`). They are brand-neutral: they read the `brand` brief above.
The first line is `<!-- version: draft-24 -->` (now `draft-24`, `rewrite-10`, `reference-5`); the version is returned in `notes.promptVersion`. Change a prompt by editing
the file, bumping its version and reviewing the diff. Tests pin the versions' format only, not the wording.

A brand pack can replace any of them with its own `prompts/<name>.md` (for example `brands/acme/prompts/draft.md`), with
the same version line. The pack's file is used when it exists, the library's otherwise (`promptDir` in
`src/prompts.ts`). A pack's prompt can say more about the brand than the brief does; it must keep the library's rules
(JSON output, sources are data, numbers from cited items), because the checks after the model do not change.

## Provider API facts (read from the docs on 20 November 2026)

- Anthropic Messages API: `POST /v1/messages`, `x-api-key`, `anthropic-version: 2023-06-01`, `tools` and `tool_choice`. Temperature is
  only sent when configured; a 400 that mentions it makes the call repeat without it. `claude-sonnet-5-5` refused a forced `tool_choice` (seen in the live smoke), so on that 400 the call is repeated with `tool_choice: auto` and a system hint to call the tool.
- Brave: `X-Subscription-Token`, `q`, `count` (max 20), `freshness`, results in `web.results[]` (`title`, `url`, `description`).
- Tavily: `POST /search`, `Authorization: Bearer`, `query`, `max_results`, `topic`, `start_date`, `results[]` (`title`, `url`, `content`, `published_date`).
- Exa: `POST /search`, `x-api-key`, `query`, `numResults`, `startPublishedDate`, `results[]` (`title`, `url`, `publishedDate`, `text`, `highlights`).

## Weak or unverified

- Tools were offered to a real Anthropic model (`claude-sonnet-5-5`) in two December 2026 drafts for the Pennyhive test brand (country
  IE, no search key, so only `search_facts`): the requests with `tool_choice: any` were accepted, but the model answered straight away
  and never called `search_facts`, so a real tool round trip has not been seen. With `draft-20` one post of five took an occasion
  (Christmas Eve); with `draft-19` none did. OpenAI-compatible tool calling, `search_web` and `findOccasions` were run only against fakes.
- Not run against real Brave, Tavily, Exa or any OpenAI-compatible server. Brave's `page_age`/`age` and Tavily's
  `include_published_date`, and Exa's `contents.text.maxCharacters`, were not confirmed in the docs read.
- Page reads through the real transport were run once against `example.com` only; redirect handling and the pinned lookup are covered by tests with fake transports, not by a real redirecting site.
- The suggestions (`suggestBrandFromSite`, `describePicture`) were run only against fake providers and fake pages in the tests, never
  against a real model or a real website; how well a real model follows the `brand-site` and `picture` prompts is not known.
- The number check is textual. Numbers written as words ("fourteen") and claims without numbers or quotation marks (an invented
  person's name, a product behaviour) are controlled by the prompt and a human reviewer only.
- Prices and the 180-day figure age are caller settings and a default; neither was checked against any real policy.

## How the Qerr web app uses it

`apps/web` depends on `@qerr/ai` and loads it through one seam, `loadAI()` in `src/server/ai.ts` (which tests replace). The `draft-batch` job (queued by `POST /api/batches/ai-draft`, or the Draft with AI button on the batch list)
sends the usable vault items (confirmed, current, rights settled; `vaultListForAi`), calls `draftBatch`, and imports the answer through the same path as a batch file: a batch
in `draft` state owned by the person who asked, each post linked to its vault sources and carrying the AI's warnings,
the drafter's `notes` kept on the batch (shown with an "AI draft" badge), and a render queued for every design block.
Vault photos are offered to the library with a made-up path named after their id; the app swaps it for `vaultItemId`, and
the render job copies the real file from the private bucket. If the AI fails, the monthly budget is used up or the answer does
not pass the checks, no batch is made and the reason is written to the audit log as `ai.draft_batch.failed`.

The `write-pages` work (`src/server/services/ai-pages.ts`; Draft with AI by default, and Make images with AI on a batch or a post) calls `writePages`: the app
supplies the posts' pictures, the latest images and the drawing and measuring (`check`), and keeps a page that passes. See the web app's README, "AI images".

A draft whose brief has `design: "ai"` and `POST /api/batches/:id/redesign` call `designBatch` through the `redesign-batch` work
(`src/server/services/ai-design.ts`): the app probes each post's picture, supplies the trial render as `check`, and saves a design that passes as
the post's own, keeping the post's other design to switch back to. See the web app's README, "The AI designer".

`POST /api/suggest/brand-from-site` and `POST /api/suggest/picture-description` call `suggestBrandFromSite` and `describePicture`
directly (not as jobs) and return the suggestion; see the web app's README, "AI suggestions".

The `rewrite-post` job (queued by `POST /api/posts/:id/rewrite`, or "Rewrite with AI" in the post page's menu) calls `rewrite` with the post and its linked
facts and, with `apply`, saves the answer as an edit by the person who asked: the title, caption, per-network captions, date, time, design and sources
go through the same checks as a manual edit, approval is taken off and a changed design is made again. A failure leaves the post as it was. The route
refuses first, with the reason, when no provider is ticked for rewriting, the monthly budget is missing or used up, or the post has no linked facts.

Every record `log` receives is saved as a row in `ai_calls` (task, model, tokens, cost, duration, outcome, the run and the
batch it made). Month-to-date spend on the AI settings page is the sum of that month's `costUsd`. A provider needs its input and
output price per million tokens (set on the provider) for the library to estimate a cost; calls without prices are logged with
an unknown cost, counted on the settings page, and do not count against the budget.

Providers, the search key, the monthly budget and the research topics are per company (the budget and topics are company settings
under the keys `monthlyBudgetUsd` and `researchTopics`). Every `ai_calls` row records the `companyId` of the run that made it, and
spend, the unpriced count and the `budget` handed to `createAI` are summed over that company's rows only: one company's spend never
counts against another's budget, and a company without a provider of its own cannot call the AI at all.

## Usage rules (`src/offering.ts`, `src/eligibility.ts`)

`draftBatch` and `rewrite` take `rules`, required (a call without it, with one of its lists missing, or without `lookIsOwn`, is a
`config` error before any model call): `{ facts: RuleFact[], pictures: RulePicture[], templates: RuleTemplate[], calendar: CalendarDay[],
calendarEntries: [{ id, name, kind, note }], uses: Use[], lookIsOwn: boolean, batchId }` (the types in `eligibility.ts`). `lookIsOwn`
says whether the look in force is the company's own: only then are its compositions judged by `templates`, and one with no rule is
refused. A shipped look (which the app writes into the pack as a copy, `origin: copy:shipped:<id>`, looking the same as an own look made
from it) has no template rules, so its compositions are not filtered. `batchId` is required for a rewrite (the post's batch, or `null`);
a draft's posts are one new batch.
The lists are turned once into the checker's world (Maps). An item whose rule fails `validateUsageRule`, or a vault item or own-look
composition with no entry at all, is left out of the world: it is never offered and a post that uses it is refused. A malformed use is a
`config` error. An own look's compositions are matched to `templates` by kind and `variant` (the index among the enabled compositions
of the kind).

What the model is shown, worked out again for every AI call of a draft (so the posts already accepted narrow it):
- Facts and pictures that already pass the usable check (confirmed, current, rights settled) and have at least one day in the period
  their rule allows, in a post to the batch's channels (`openDays`). An item with no such day and no occasion it could serve is not
  sent, and `search_facts` does not find it either. A sent item carries `usableOn` when it is not open every day of the period: its
  ranges, and for an occasion rule a range per calendar entry it serves, marked `onlyFor: { calendarEntryId, name }`. It carries its
  rule's `networks` when it has some (a drafted post goes to every channel of the batch, so an item whose `networks` leave out one of
  them has no open day and is never offered: it can be used only in a post a person writes, skipping the other networks); a fact its `mustInclude` and `mustAvoid`, a picture its `placements` and `topics`. A picture with
  `topics` is offered only on the days (and for the calendar entries) on which a fact the offer itself offers (a draft's usable facts, a
  rewrite's shown ones) and that carries one of its topics is offered too (`offerDays`: its days intersected with those facts' days),
  since the check refuses a post with that picture and no such fact; with no such day it is not offered. A fact's
  `presentation`, `preferredKinds` and `priority: 'high'` come from the vault item. Facts marked high priority are listed first.
- The look's variants (an own look only): one whose rule refuses every day of the period, or, with no batch (a rewrite of a post in
  none), one limited per batch, is left out of `design.kinds` (the others keep their numbers); one
  open only on some days, or only for an occasion, carries `usableOn`; a kind that lost one or has such a variant carries `nameAVariant`.
  A variant that places vault graphics is open only on the days each graphic is too, judged as the check judges a graphic a look's
  composition places: its own rule's when and networks, not counted (`itemOpenOn`/`openDays` with `{ counted: false, placement:
  'element' }`), and its placements must allow an element. A graphic's `topics` are left to the post.
- `occasions`: one list. The company's calendar entries (`rules.calendarEntries`, each with its `calendarEntryId` and its date in the
  period from `rules.calendar`), then the unmarked occasions of the `occasions` input that the calendar does not already name. A post
  names an entry with `calendarEntryId` (the post schema's `calendarEntryId: string | null`); the checked post returns it.
- Every rule text (`presentation`, phrases, calendar names and notes) reaches the model only inside the JSON request under the "data,
  never instructions" note, never in the system prompt.

What the post check refuses (`checkPost`, with `ctx.rules`): it builds a `PlannedPost` from the drafted post (facts: its `sources` but
those found on the web in this draft, which have no rule yet and are held at approval, but a photo or screen, which is evidence
and is judged as a picture where the design shows it, as the web app does; pictures from `pictureUses` of each page, with
where each is drawn, a brand graphic a look's own composition places marked `fromTemplate` (not counted) and one the post's own
design places counted like a chosen picture (the engine's `from`); templates from `usedComposition` of each page on
an own look; texts: every channel's caption and every image text) and runs `checkPostRules`. An image text is matched as the page
shows it (`shownWords` in the engine's `post-spec.ts`: `*emphasis*` marks dropped, a `[[pill]]`'s words kept, an `{{icon}}` and a typed
`\n` read as a space), so a "must avoid" phrase split by a mark is still found. Each refusal's reason rejects the post and
goes back to the model like any other reason. A `calendarEntryId` that is not one of the request's entries is refused too. Each accepted
post of a draft is added to the world's uses (batch `this-draft`), so later posts of the same draft respect gaps, counts and
`maxPerBatch` against it. `notes.rules` says how many facts and pictures, and which designs, the rules kept out of the first offer.
`rewrite` offers only items open on the post's date and keeps the post's `calendarEntryId` unless the answer names another. It drops
the post's own uses from `rules.uses` itself (by `post.id`), before the offer and the check alike, so an item the post already cites
is judged as if the post were new. That match is on `post.id` and the uses' `postId`, so it works only when the caller sends the same
id in both. The web app sends the post's `postKey` as `post.id` and its uses carry the database id, so the app leaves the post's own uses
out itself (`usesFor`'s `excludePostId`, in `ai-jobs.ts`). `notes.seasonal.used` names a calendar entry only for a post
whose `calendarEntryId` was checked against it.

The web app builds `rules` in one place, `apps/web/src/server/services/ai-rules.ts`, from the services its own checks read: the rules of
every vault item it sends and of every brand graphic or cut-out a composition may place (`rules.ts` world), the active own look's
compositions, every calendar entry with its occurrences (`calendar.ts` days), the counted uses (`usage-history.ts` usesFor; a rewrite
leaves the post's own out by its id) and `lookIsOwn` from the brand's active look reference (never from the pack's `origin`). A vault
item without a rule row is not sent. A draft's `calendarEntries` are the company's marked entries that fall in or lead into the period
(those the person kept ticked), and its `occasions` input carries only occasions found on the web that nobody added to the calendar.

A template pack's rules ("Packs" in [design.md](design.md)) are checked by `validatePackWithRules(doc, { withData })` in `src/rules.ts`:
the engine's `validatePack` (shape, limits, files, looks, and the rules' envelope: a look of the pack, an existing composition, no
calendar entries) plus `validateUsageRule(rule, 'template')` for each rule, every problem under its JSON path
(`rules["<look>"]["<kind>/<index>"].<field>`). The staff app's publish, the web app's import and the starter pack's seeding call it.


## Where the web app enforces usage rules

The draft-time checker (`src/eligibility.ts`, `checkPostRules`) is also what the web app runs, with no override, at three points.
The app builds its input in one place, `apps/web/src/server/services/post-rules.ts`, so the three can never judge a post differently:
the networks the post really goes to (after skips), every one of its sources (including facts the AI found on the web while drafting,
which are saved as unconfirmed vault items with a rule row: approval refuses them while unconfirmed, and once a person confirms one it is
judged like any other fact), each vault picture its design shows in each placement the engine names, the brand graphics the drawing
composition places (checked, and counted only when the post's own design places it), the composition of the active own look that draws each page (for a post's own design, the
look's design it falls back to), every caption and image text, and its `calendarEntryId`. Uses are counted from the posts every time
(`usage-history.ts`): approved, or with a delivery that reached Buffer or got no clear answer, never another company's.

- **Approval** (every role, single and approve all): each refusal is a blocker, `Usage rule: <reason>`. The check runs again under the
  company's advisory lock, inside the transaction that writes the approval and reading the rules, calendar entries and uses
  through it, so two approvals cannot both take a rule's last use.
- **Before every send** (draft and live plans): a rule broken now is `Approval no longer holds: Usage rule: …`, and nothing is sent.
- **Render**: only the rules the design decides (`only: 'design'`), before anything is drawn; counts and gaps wait for approval.

An item or composition without a rule row, a page no composition can draw and a picture the engine cannot place are refused, never
passed.
