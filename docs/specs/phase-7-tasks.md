# Phase 7 Task Breakdown — Load my Kroger cart

**Status:** planned 2026-12-16; built 2026-12-24 (T1 and T2 2026-12-17, T3 and T4 2026-12-18, T5 2026-12-21, T6
2026-12-22, T7 2026-12-23, T8 2026-12-24). Eight tasks in five batches, one PR per task, plus three checks the owner runs
by hand (C1–C3). At close-out none of the three is recorded as done and no reply from Kroger is recorded, so everything
is tested on the fakes only and the assumptions stand ([The owner's checks](#the-owners-checks)). The owner decided on
2026-12-16 to assume Kroger answers yes to every open question and to go ahead
([Decided with the owner](#decided-with-the-owner-2026-12-16)). The open questions at the end each say how they ended.
Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 7). Executes the [cart-builder spec](agent-shopping-spec.md), which the
roadmap overrides where they differ, and this doc overrides both. Phases 1–6 are built (Phase 6 on 2026-12-16). Builds
on Phase 5's Kroger adapter, store and deal math ([phase-5-tasks.md](phase-5-tasks.md)), Phase 6's product check
([phase-6-tasks.md](phase-6-tasks.md), T10), and Phase 4's Groceries lines, ledger, item settings and profile
([phase-4-tasks.md](phase-4-tasks.md)). Written so it can be picked up with no prior conversation context.

**Goal:** after planning the week, the user presses **Build Kroger cart**. The server takes every Groceries task for an
item bought at Kroger, searches the user's Kroger store for each, and picks a product per line. It picks only
products the user has approved, and among those the cheapest per unit once package sizes are counted. The review
screen lists every line with its product, size, price and package count:
- lines that need a look come first, then lines with a question (a cheaper option, a product to rate, a brand to
  confirm), then the rest;
- the user can swap a product, skip a line, buy an item elsewhere, change a count, or take a cheaper option this once.

**Send to Kroger cart** signs the user in to Kroger once (OAuth with PKCE) and adds the lines to their Kroger cart in
chunks, recording each line as added, rejected or unknown. The success screen links to the Kroger app. The app never
checks out. Each added line is recorded as a purchase in the ledger. A product sent that the user hadn't approved is
marked **tried**, and the next cart asks for a thumbs up or down.

**Roadmap done-when:** finish planning Sunday night, tap one button, review the lines in under two minutes, and the
cart is waiting in the Kroger app. Built and tested on the fakes; C3 is the owner's real week.

## Decided with the owner (2026-12-16)

- **Assume Kroger answers yes, and go ahead.** The app has no users beyond the owner's invites, so waiting on Kroger's
  developer support (asked 2026-12-02, no reply) blocks nothing worth protecting. The roadmap's three conflicts with
  the Acceptable Use Policy's Cart section are assumed allowed and built as planned:
  - each added line writes a `cartRunSent` purchase signal with the product's UPC, brand and description;
  - cart runs are kept after the send, with each line's product and send result;
  - a sent product the user hadn't approved is marked **tried** on the item's settings.

  Product approvals by thumbs up store Kroger UPCs, and are assumed allowed too.
- **The API unknowns are assumed favorable as well** (deep dive, "Still unverified"). Each assumption is a named
  constant, and C2 checks it by hand when convenient, without blocking:
  - one `PUT /v1/cart/add` accepts `CART_CHUNK_SIZE` (25) items;
  - for a product sold by weight (listed as "1 lb"), `quantity` is a whole number of pounds;
  - adding an item already in the cart raises its quantity, which the Cart section calls acceptable;
  - refresh tokens last long enough that relinking is rare. Their expiry is handled with **Reconnect Kroger**;
  - a call Kroger refuses with a 4xx adds none of its items, so a refused chunk can be split and sent again
    (`CART_REJECT_ADDS_NOTHING`). Unlike the others, this one starts **false** and is turned on only once C2
    confirms it. A wrong guess here would silently add good items to the cart several times, and that breaks
    "Sending never guesses". While it's false, a refused chunk of more than one line is marked `unknown` (T5).
- **Data is still kept to what's needed** (decided in this plan; the owner's assumption doesn't ask for more):
  - candidates, the products searched for a line with their prices, live only on an open run, and are removed when
    the run is sent;
  - a sent run keeps each line's chosen product and result, and expires 180 days after the send;
  - nothing from Kroger is logged.
- **If Kroger says no later**, each part is a small, contained change, recorded here so no one has to work it out
  then:
  - *Purchase signal:* stop passing `upc`, `brand` and `description` to `recordSignal` from the sender (T5). The
    occurrence and the count stay, so staple scores still work.
  - *Kept runs:* delete a run's lines once it's settled, keeping only its counts (T5's strip step, widened).
  - *Tried:* stop calling `markTried` (T5). A product sent stays unrated and is offered as a cheaper option again.
  - *Approvals:* keep the thumbs on the device instead (a larger change: T3's storage and T4's reads).

  Record the reply under Findings when it comes. (*T8, 2026-12-24: none recorded yet.*)

## Decisions (made in this plan; challenge them in review, not mid-task)

- **One open run per user, rebuilt in place.** A user has at most one run that isn't sent, enforced by a partial
  unique index on `{ userId }` where `open: true`. **Build** rebuilds that document: it keeps the previous lines long
  enough to carry the user's choices over (skips, swaps, counts, a cheaper option taken), matched by task id. A sent
  run is never rebuilt; the next build makes a new document. A run that isn't wanted is deleted, so there's no
  `discarded` status.
- **Statuses:**
  - `building` and `needsApproval` (open);
  - `sending`, `sentToCart` and `sendStopped` (sent);
  - `failed` (a first build that found nothing to show: Kroger down or busy, the store gone, or interrupted).

  The roadmap's list gains `building` and `failed` and loses `discarded`. A **rebuild** that fails doesn't become
  `failed`: the run goes back to `needsApproval` with its previous lines, and the failure shows as a banner (T4), so a
  Kroger outage never throws away a review.
- **Stuck work is told apart from slow work by a heartbeat.** While a build or send runs, its process bumps the run's
  `heartbeatAt` every `CART_HEARTBEAT_MS` (30 s) on a timer, and `app.cartRuns` keeps the ids of the runs it's working
  on. A run is stuck only when it isn't in this process's set **and** its `heartbeatAt` is older than `CART_STUCK_MS`
  (2 minutes), which means the server restarted. A stuck build is repaired on read to `failed: "interrupted"` (or, on
  a rebuild, to `needsApproval` with that failure), and a stuck send on read and by the sweep to `sendStopped`. A live
  build or send can take minutes (45 s of searches, up to 60 lookups, the product check; a send of 100 lines), and
  that is never repaired.
- **A build runs in the background of the request that asked for it**, like Phase 6's idea batches.
  `POST /api/cart-runs` answers 202 with the run `building`. The screen polls `GET /api/cart-runs/:id`, with the id
  the 202 returned, until it's `needsApproval` or `failed`. A send works the same way (202, then `sending` until it
  settles). `GET /current` is only for opening the view. No `jobs` collection: the work runs in the process that took
  the request.
- **Searches go through Phase 5's shared runs.** A build calls `app.saleChecks.searches(userId, locationId, terms,
  { kind: "cart" })`, so a term Meal planning searched within the hour costs nothing. It takes the run's answer after
  `CART_SEARCH_TIME_LIMIT_MS` (45 s). A line whose term didn't finish by then is `needsReview` with the new reason
  `notSearched`, and can be searched again from the review.
- **Which tasks:** every active task in the user's Groceries bucket (the system one) whose item has no store set, so
  it's bought at Kroger. Item keys are those of the ledger: `shopping.itemKey` for a generated line, else
  `groceryItemKey(title)`, then the user's merges. The review's **Include items you buy elsewhere** toggle rebuilds
  with every active Groceries task. Generated lines from other weeks are included: Groceries holds what's left to buy.
  At most `CART_RUN_LINES_MAX` (100) lines, by the tasks' order (`priorityOrder`). The run records how many were left
  out, and the review says so. A run carries `weekIso`, the Monday of the week the screen was showing, for display
  and metrics only.
- **Not for a user who turned Kroger off** (`krogerOptOut`), a user with no store, or a store that lists no pickup
  (`pickup: false`). Each is refused in `onRequest`, before any body is read, with a message the screen shows. The
  store checks need only the profile and `getStore` (cached an hour), never the body. With
  `KROGER_MODE=off` the routes don't exist (404), as Phase 5's don't.
- **Approvals are the user's decisions, kept per item on its settings** (`itemSettings.products`, T3): each
  `{ upc, brand, description, status: approved | tried | rejected, updatedAt }`, under the item's key after merges, so
  they sit with its purchases. Only the user sets `approved` and `rejected` (a thumbs up or down, or confirming a
  brand's first product). Only a send sets `tried`, and it never overrides the other two. When an item reaches its cap
  of entries, `tried` marks go first: an automatic mark never pushes out the user's own decision. Purchase history
  shows them and lets the user change any.
- **Other sizes count as approved** when two products have the same `productLineKey`: the same brand (from
  `productBrand`) and the same description once size and package words are removed. Every other word and number is
  kept. "Kroger® 2% Reduced Fat Milk" in a gallon and in a half gallon are one product line. Chocolate milk of the same
  brand isn't, and neither is 1% milk, ground turkey 85/15 beside 93/7, or boneless thighs beside bone-in. Approval is
  by product, never by brand: one "Kroger" approval mustn't make every Kroger milk a pick.
- **Picking is pure code in the shared package** (T1: `@todo-app/shared/package-math` and
  `@todo-app/shared/cart-picking`), so every rule in the spec's "Choosing the product" is a table test. The backend
  only feeds it products, verdicts, ratings and history. The model never picks a product. It only settles whether an
  ambiguous product is the item (Phase 6 T10's check, reused).
- **A product the user has rated, or bought before, is relevant to the item whatever the matcher says.** The user
  has already said what it is. Otherwise relevance is Phase 5's `matchProductToItem`: `exact` and `close` count, and
  `ambiguous` counts only with the model's yes.
- **Approved products are looked up even when a search misses them.** A rated UPC that isn't in the line's search
  results is fetched with `getProduct(upc, locationId)`: at most 3 a line and 60 a build. The cache wrapper starts
  caching `getProduct` for an hour, as it does searches (T4).
- **Prices.** A line is priced at the product's current price: `promo` when present, below `regular` and not
  expired, else `regular`. That is not Phase 5's deal threshold, which decides only what's marked as a deal. The
  estimated total is ours, worked out on read, and always shown with "Kroger's total may differ. Digital coupons
  aren't included." `SHOW_SAVINGS` hides regular prices as it does in Phase 5. Kroger's strings and prices are shown
  unchanged, and unit prices are never shown (they'd be our figure, not Kroger's).
- **What's shown as the store** comes from `getStore` (cached an hour) on each read. A run stores the store's id and
  nothing else about it, as the profile does.
- **Sending never guesses** (roadmap step 4, made precise; T5):
  - When a send starts, every line it will send is marked `queued`, so another run can see what this one is about to
    add. A queued line has had no call yet: a stop or a crash puts it back to not sent.
  - Lines go in chunks of `CART_CHUNK_SIZE`, one at a time. Each chunk's lines are marked `pending` before the call,
    so a crash leaves an exact record.
  - A 204 marks the chunk's lines `added`.
  - A 4xx other than 401 and 429 on a single line marks it `rejected`, with Kroger's error code. On a chunk of more
    than one line, it's split in halves and sent again until each rejected line is found, but only once C2 has
    confirmed that a refused call adds nothing (`CART_REJECT_ADDS_NOTHING`). Until then the chunk's lines are
    `unknown`, and the send goes on with the next chunk: a 4xx isn't an outage.
  - A 401 refreshes the token and sends the chunk once more.
  - A 429 or a spent budget stops the send with the chunk's lines not sent. Nothing ambiguous happened, so they can be
    sent later.
  - A timeout, 5xx or dropped connection marks the chunk's lines `unknown` and stops the send. The user is told which
    items to check in their Kroger cart before sending them again. The cart client never retries a `PUT`, unlike the
    GETs, which retry.
- **Sending again warns.** "Send these again" (for `unknown` lines) and sending a line whose task's occurrence was
  sent in another run within `SENT_BEFORE_DAYS` (14) both need `again: true`. A line counts as sent there when it is,
  or may soon be, in the Kroger cart: its `sendResult` is `added`, `unknown`, `pending` or `queued`. A line that was
  skipped, rejected or never tried doesn't count. The window is on each line's `queuedAt`, set when a send marks it
  `queued`, not on `sentAt`, which is set only when a send settles: a send still running, or interrupted by a
  restart, has no `sentAt` and must still count. It's per line, not the run's `sendStartedAt`, because a follow-up
  send moves `sendStartedAt`, and that would stretch the window for the lines the first send added. The screen asks
  for `again` with a dialog
  saying the Kroger cart doesn't sync with the app and these will be added again. "Send the rest" (lines never
  attempted) needs no warning.
- **Lines that need review aren't sent until they're looked at.** A `needsReview` line with a product is sent once
  the user confirms it, changes its count, swaps it, or takes an offer. Until then Send leaves it out, and the dialog
  before sending says how many are left out. A line whose task was completed or deleted after the build is left out
  too, and shown as done.
- **Kroger sign-in** (T2): the authorization-code flow with PKCE (S256), scope `cart.basic:write` only.
  - The pending sign-in (an encrypted verifier, the state's SHA-256, where to return) is a `krogerSignIns`
    document: one per user, used once, gone after 10 minutes.
  - Tokens are in `krogerTokens`, one per user, each sealed with AES-256-GCM. A fresh 12-byte IV is used per seal,
    and the user's id and field name are the additional data, so a ciphertext can't be moved to another user or
    field.
  - Refreshes are serialized per user with an in-process lock and a compare-and-swap on the stored refresh token. The
    new refresh token is saved before the new access token is used.
  - A refused refresh (`invalid_grant` in the body) marks the link `needsRelink`, and so does a stored token that
    no longer decrypts (a lost or changed key). A Kroger outage, or Kroger refusing the app's own credentials
    (`invalid_client`), leaves it linked: the user can't fix either by reconnecting.
  - The callback redirects to the app with an outcome and never takes a return address from the request.
- **The cart sign-in is a feature of its own:** `features.krogerCart`. It's on in `fake` mode, and in `real` mode
  only when both `TOKEN_ENC_KEY` and `KROGER_REDIRECT_URI` are set. A real deploy without them still starts, logs a
  warning, and offers the dry run (build and review) without Send. The connect routes 404 then.
- **Every run, sign-in and token route answers `no-store`** (`registerNoStore`), so neither the browser nor the
  service worker keeps Kroger's data. `/api/kroger/*` is already logged by route pattern (`request-log.ts`), so the
  callback's code and state never reach a log line.
- **Ledger effects follow the send, and can't be lost** (T5).
  - Each added line records `cartRunSent` on its task's occurrence key: the generated line's
    `groceryOccurrenceKey`, else `taskOccurrenceKey`, which is what completing the task records.
  - A key worked out again later can differ: editing a generated line's title sets `shopping: null`, so completion
    would fall back to `taskOccurrenceKey`. The sender therefore writes the key it used onto the task
    (`todos.cartOccurrenceKey`), and completion and the next build both prefer it. A title edit doesn't clear it. So
    sending and then completing count one purchase, in either order, even with a rename in between.
  - Generating a week's list does clear it. Generation reuses an item's still-active generated task and writes the
    new week's `shopping` onto it ([meal-plans/service.ts](../../apps/backend/src/modules/meal-plans/service.ts)), so
    the task now stands for a new week's purchase. Left in place, the old week's key would make the next build warn
    "sent before" and record the new week's purchase on the old week's event, counting two purchases as one. (*T5
    built: only another week's key is cleared. Making the same week's list again keeps it, since the task still
    stands for the purchase sent; see [T5's findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - The run carries `effectsPendingSince` until its signals and tried marks are written. A `startSweep` loop repeats
    the writes for any run still pending after a minute, as the completion effects do.
  - These are the app's record of a purchase, like a completed task's, so the record limits don't refuse them
    (`user-limits.ts`). Sends are rate-limited, need a linked Kroger account, and are deduplicated by occurrence.
- **Record limits** (CLAUDE.md):
  - A build writes one document per user, rebuilt in place. A sent run expires 180 days after the send, and a failed
    one after 7 days or at the user's next build. Builds and sends are rate-limited, so `cartRuns` gets no entry in
    `USER_LIMITS`.
  - A line action that writes an item setting (buy elsewhere, a rating) first checks that the run is reviewable and
    the line exists, then goes through the items service, which checks `itemSettings` before writing (T4).
- **Bundle:** the review screen, its hook and dialogs are a lazy chunk (`KrogerCartView`). The Kroger account section
  loads with Preferences, and ratings with Purchase history. The entry chunk gains only:
  - the `cart` view and its nav item;
  - the Groceries list's button;
  - reading `?kroger=` on return from Kroger;
  - T2's `features.krogerCart` in the session schema;
  - T3's change to the item-setting contract (`productRatingSchema`, `products`, `productRating`), which the entry
    loads (Phase 6's Findings).

  The Shopping List panel's button loads with Meal planning. The entry is at 128.35 kB of its 129 kB budget, so keep
  these small. T2, T3, T6 and T7 each record the entry's size before and after in their PR. Raise the budget only
  with a reason written here.
- **Logs:** counts, codes, durations and statuses. Never logged: a UPC, product, term, item key, task title, token,
  code, state, verifier or price.

**Rule for every task:** never read, print or commit `.env` values. `TOKEN_ENC_KEY`, the Kroger credentials and any
token live only in the local `.env` and in Railway; `apps/backend/.env.example` has placeholders. No test, CI job or
e2e spec calls Kroger's token or cart endpoints: the fake user client answers them. `pnpm kroger:auth-probe` is run by
the owner by hand and prints statuses only. No real cart, product, receipt, store or account data goes in the repo, a
test, a CI artifact or this doc. The fake catalog is invented (CLAUDE.md, "Never commit").

## What exists today (read before starting)

- **The Kroger adapter** ([lib/adapters/kroger](../../apps/backend/src/lib/adapters/kroger)): `KrogerClient` with app
  credentials only (`product.compact`). `searchProducts` is cached an hour by `withKrogerCache`; `getProduct(idOrUpc,
  locationId)` exists but isn't cached. `KrogerError` kinds: `rateLimited`, `unavailable`, `badRequest`, `budget`.
  Daily budgets per endpoint in `krogerUsage` (`products`, `locations`, `token`). The real client retries GETs and
  holds off after outages. The fake (`fake.ts`, `fake-catalog.ts`) has three stores (00000002 has no pickup), about 60
  invented products, one size each, and `failNext`. New products go **last** in the catalog, so no UPC moves.
- **Sale checks** ([sale-checks.ts](../../apps/backend/src/modules/kroger/sale-checks.ts)): `searches(userId,
  locationId, terms, { kind })` shares one run per user and set of terms ([searches.ts](../../apps/backend/src/modules/kroger/searches.ts):
  4 at a time, answer at a time limit, the rest keep going to fill the cache). `RunKind` is
  `recipes | exploration | ideas`.
- **The product check** ([product-checks.ts](../../apps/backend/src/modules/kroger/product-checks.ts), Phase 6 T10):
  `verdicts(userId, pairs, log, { reserveMicros })` settles `ambiguous` pairs with the extraction model. It keeps
  verdicts per user for an hour and waits `AMBIGUOUS_CHECK_TIME_LIMIT_MS` (3 s) while its call carries on for up to
  30 s. It's created in `app.ts` only when `LLM_MODE` and `LLM_PRODUCT_CHECK` are on, and passed into `createSaleChecks`.
- **Deal math** ([deals.ts](../../packages/shared/src/deals.ts)): `toDealProduct` (item key, type, tags),
  `matchProductToItem` (`exact | close | ambiguous | null`), `productTags`, `productBrand`, `productItemKey`,
  `searchTermFor`, `detectDeal`. The relevance table is
  [product-matches.ts](../../packages/shared/src/product-matches.ts) (also the product check's eval set). It was built
  for main ingredients; the cart buys everything (milk, eggs, coffee, paper towels).
- **Profile** ([profile.ts](../../packages/shared/src/profile.ts)): product-type rules, `effectiveRule(profile,
  typeKey)` (require, prefer and avoid tags and brands, quality tier), `defaultQualityTier` (`storeBrand | nameBrand |
  organic`; null picks the cheapest), `krogerLocationId`, `krogerOptOut`. Kroger's own brands: `KROGER_OWN_BRANDS` in
  [items.ts](../../packages/shared/src/items.ts).
- **Groceries tasks** ([collections.ts](../../apps/backend/src/db/collections.ts), `TodoShopping`): a generated line
  carries `shopping: { itemKey, weekIso, occurrenceKey, quantity: { numeric, unit, packaged } | null, quantityText,
  fromRecipeIds }`. A task added by hand has none, and one whose title was edited has `shopping: null`. The Groceries
  bucket is found by `system: "groceries"`, never by name. Amount parsing: `parseTypedQuantity`, `parseLeadingAmount`,
  `isPackagedUnit` ([shopping-list.ts](../../packages/shared/src/shopping-list.ts), [amounts.ts](../../packages/shared/src/amounts.ts)).
- **Item settings** ([item-settings.ts](../../packages/shared/src/item-settings.ts),
  [items/service.ts](../../apps/backend/src/modules/items/service.ts)): store (null is Kroger), name, type, `mergeInto`,
  `distinctFrom`. `PATCH /api/items` saves the fields sent, and `distinctFrom` is changed one mark at a time with a
  pipeline update; copy that pattern for ratings. The record limit is checked before writing.
- **The ledger** ([purchases/service.ts](../../apps/backend/src/modules/purchases/service.ts)): `recordSignal(userId,
  { source, ref, at, occurrenceKey, rawText, itemKey, upc, brand, description, quantity })` is idempotent per
  `(source, ref)`. `cartRunSent` is already the strongest source, and its product fields win in either order.
  `recordTaskPurchase` uses `shopping.occurrenceKey ?? taskOccurrenceKey(id)`. `purchaseItems.products` holds each
  item's products bought, with `upc`, `brand` and `count` (receipts and manual adds often have a brand and no UPC).
- **Routes and limits** (CLAUDE.md, "Limiting requests"): the API-wide limiter is on the `/api` scope. Phase 5's
  Kroger routes set their own limit with `config.rateLimit` and `PER_USER`
  ([replies.ts](../../apps/backend/src/modules/kroger/replies.ts)), which runs as a preHandler, after the body is read.
  **Phase 7 doesn't copy that.** Each of its route limits follows Phase 6's pattern
  ([meal-ideas/routes.ts](../../apps/backend/src/modules/meal-ideas/routes.ts), also combine suggestions and receipt
  photos): `app.createRateLimit`, keyed through `getSessionIdentity`, and checked in `onRequest`, so a request over its
  limit is refused before its body is read. `sendKrogerFailure` turns a `KrogerError` into a reply. Refusals that need
  no body go in `onRequest`. The Origin check covers every non-GET. `registerNoStore` sets `no-store` on a plugin's
  routes.
- **Background work:** Phase 6's meal ideas run in-process with `close()` in `preClose` and `idle()` in `onClose`
  ([app.ts](../../apps/backend/src/app.ts)); copy that wiring. `startSweep` ([sweep.ts](../../apps/backend/src/lib/sweep.ts))
  for repair loops.
- **Session features** ([auth.ts](../../packages/shared/src/auth.ts)): `kroger`, `llm`, `receiptPhotos`, each
  defaulted so an older cached session parses.
- **Env** ([env.ts](../../apps/backend/src/config/env.ts)): `KROGER_REDIRECT_URI` is validated as an optional string
  and unused. `.env.example` sets it to the probe's `http://localhost:3001/kroger/callback`. There's no
  `TOKEN_ENC_KEY` yet.
- **Frontend:** no router; `App.tsx` switches views (`lib/views.ts`), and screens load lazily through `lazyScreen`.
  - `ShoppingListPanel.tsx` generates the week's list and links to Groceries. `BucketBoard.tsx` shows a list, with
    `storeOfTodo` for store labels.
  - `KrogerStoreSection.tsx` is in Preferences. `PurchaseItemDetails.tsx` shows an item's purchases.
  - `useMealIdeas.ts` is the polling pattern to copy (the newest GET wins, offline asks once). `useCanWrite`
    disables writes offline, and `useAnnouncer` makes live announcements.
- **Probes:** `pnpm kroger:auth-probe` already did PKCE, a refresh and a one-item cart add (deep dive, third run).
- **Tests:** the isolation suite runs every endpoint as two users, and `collections.indexes.test.ts` checks
  `ensureIndexes`. Playwright runs offline on the fakes (`e2e/env.ts`: `KROGER_MODE=fake`, `LLM_MODE=fake`), with the
  axe scan (`e2e/a11y`), keyboard-only specs and the contrast test. Specs share one admin account and run serially.

## How the work is batched

Eight tasks in five batches. **Every task is its own branch and its own PR** into `main`. Tasks in a batch touch mostly
different files and can run at the same time. A batch starts once every PR in the previous one has merged, except
where noted. The owner does C1 with batch 1; C2 follows T5; C3 follows T7.

| Batch | Tasks (one PR each) | Needs |
|---|---|---|
| 1 — Groundwork | **T1** Cart contracts, package math and picking ∥ **T2** Kroger sign-in and tokens ∥ **T3** Product ratings | Phase 6. T3 merges after T1 (`upcKeys`; see Known overlaps) |
| 2 — Runs | **T4** Cart runs API: build and review | T1, T3. T6's prototype can start now, from T1's contract |
| 3 — Send and review | **T5** Sending to the cart ∥ **T6** Build and review screens | T5: T2, T4. T6: T4 and the owner's approval of its prototype |
| 4 — Hand-off | **T7** Connect, send and success screens | T2, T5, T6 |
| 5 — Close-out | **T8** Docs, roadmap, smoke spec | All; C2 if run |

Known overlaps:
- T1 creates `@todo-app/shared/cart-runs`, `package-math` and `cart-picking`. T4–T7 read them; a change a later task
  needs is made in that task's PR and noted under Findings.
- T1 adds `upcKeys` to `purchases.ts`. T3's rating writes match entries through it, so T3 merges after T1. If T3 is
  ready first, it adds the helper exactly as T1 specifies it, and T1 rebases onto that copy.
- T2 adds env variables, `krogerTokens`, `krogerSignIns` and the `cart` usage endpoint in `collections.ts`, the user
  client beside the adapter, and `features.krogerCart`. T5 calls its `withAccessToken`; T7 shows its connection.
- T3 changes the item-setting contract, `items/service.ts` and `PurchaseItemDetails.tsx`. T4 reads the ratings, T5
  calls `markTried`, and T6 shows them.
- T4 adds `cartRuns` and `app.cartRuns`, `RunKind: "cart"`, the `getProduct` cache, a per-call time limit on
  `verdicts`, and `app.productChecks`. T5 adds the send and the effects sweep to the same module.
- T4 adds the optional `cartOccurrenceKey` to `TodoDocument`, and its builder reads it. T5 writes it and makes
  `recordTaskPurchase` prefer it, and makes list generation (`meal-plans/service.ts`) unset it whenever it writes a
  new `shopping` onto an existing task. Until T5 merges, nothing sets it.
- T6 adds the `cart` view to `App.tsx`, `views.ts` and `Sidebar.tsx`, and buttons to `ShoppingListPanel.tsx` and
  `BucketBoard.tsx`. T7 adds the Preferences section, the return from Kroger in `App.tsx`, and Send to T6's screen.

**Rules for every PR** (Phase 6's, plus the cart's):
- `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm e2e` are green, and CI is green.
- A new endpoint is added to the isolation suite. A new collection's indexes are in `ensureIndexes` and its test.
- A new view, dialog or state is in the axe scan, has a keyboard-only spec, and disables its writes offline. New
  colors go into the contrast test.
- A stepper at its bound is `aria-disabled`, ignores the press and isn't styled with `opacity` (CLAUDE.md).
- The bundle budget passes.
- Each new route has a captured-log test that finds no UPC, product description, search term, item key, task title,
  token, code, state or verifier in any line. A test reads raw `krogerTokens` and `krogerSignIns` documents and finds
  no plaintext token or verifier.
- No test reaches the network: the real user client is tested through its `fetch` seam.
- A refusal that needs no body is an `onRequest` hook, with a test that the body isn't read. That includes each
  route's own rate limit ("Rate limit N an hour per user" below always means `app.createRateLimit` in `onRequest`,
  keyed through `getSessionIdentity`).
- Keep the PR to its task. Anything found for a later task goes under Findings with that task's number. Anything built
  differently from this doc is written into the doc in the same PR, under Findings, and linked from the task's own
  section: a note under its heading naming the departures, and a mark on any bullet the build contradicts.

## The owner's checks

### C1 — Kroger portal and keys (with batch 1; needed before production, not before merging)
- In Kroger's developer portal, register the app's callbacks: `https://app.example.com/api/kroger/callback` (the real
  host, not this placeholder) and `http://localhost:3001/api/kroger/callback`. Keep the probe's
  `http://localhost:3001/kroger/callback` until the probes move to the new one (T2 points `.env.example` there).
  Confirm the Cart product is still on the app.
- Generate a `TOKEN_ENC_KEY` for local development and a separate one for production
  (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`). Put them in the local `.env` and in
  Railway's variables, never anywhere else. Set `KROGER_REDIRECT_URI` per environment, to the new
  `/api/kroger/callback` path: once T2 merges, a value with the probe's old path turns the cart sign-in off in `real`
  mode (it's ignored in `fake` mode), so update the local `.env` and any Railway variable set for the Phase 5 probe.
- Losing the production key logs every user out of Kroger: each link reads as `needsRelink` and the user reconnects.
  It loses no other data.

Record the date under Findings, with no values.

**Record (T8, 2026-12-24):** not recorded as done. Until production has both settings, users there can build and review a
cart but not send it. The README's Deployment section has the steps.

### C2 — Live cart probe (local, after T5; doesn't block)
`pnpm kroger:auth-probe -- --cart-probe --location <your store's id>` (T5 adds the flags) signs in, then:
1. adds three ordinary products in one call;
2. adds one by-weight product at quantity 2;
3. adds one of the first three again;
4. with the cart emptied of step 1's items first, adds two other ordinary products and one invented UPC that matches
   no product, in one call.

It prints statuses only. Check the Kroger app and answer:
- Did all three appear from one call?
- What amount did quantity 2 of the by-weight product show?
- Did the repeated add raise the quantity or add a second line?
- Was step 4's call refused (it prints the status), and did either of its two good products appear in the cart?
  (*Built: it prints Kroger's code too. Note whether it was a `CART-` code: T5's sender takes a refusal with none,
  before Kroger has taken anything in the send, as the request's; see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
- Does `CART_SITE_URL` open the cart on a phone and on a desktop?

Then empty those items from the cart in Kroger's app.
- **What goes in the repo:** the date and the five answers, in words. No product names, UPCs or store.
- **Outcome**, applied by T8 or whenever it runs:
  - If more than one item per call fails, lower `CART_CHUNK_SIZE`.
  - If step 4 was refused and neither good product appeared, set `CART_REJECT_ADDS_NOTHING` to true, so a refused
    chunk is split to find its bad line. If either appeared, or Kroger accepted the call, leave it false.
  - If quantity isn't pounds, change the by-weight rule in `package-math.ts`. The fallback is: by-weight lines are
    `needsReview` (`byWeight`) and aren't sent.
  - If a repeated add makes a second line, nothing changes. The warning already says the item is added again.
  - If step 4's refusal named no `CART-` code, a send whose first call meets a bad item stops as `unavailable` and
    sends that chunk's lines one at a time next time. That works, but costs a send: have `refusalOf` (sender.ts) take
    the code Kroger did print as a line's.

**Record (T8, 2026-12-24):** not run yet, so nothing was applied. `CART_CHUNK_SIZE` stays 25,
`BY_WEIGHT_QUANTITY_IS_POUNDS` true, `CART_REJECT_ADDS_NOTHING` false and `CART_SITE_URL`
`https://www.kroger.com/cart`, each still an assumption. Whoever runs C2 applies its outcome, and updates "What's assumed"
in the README's "Kroger cart" section and the deep dive.

### C3 — Production check (after T7; the roadmap's done-when)
With `KROGER_MODE=real` and C1 done in production: plan a real week, generate the list, build the cart, and review it,
timing the review. Then send it and check the Kroger app. Record the date, the review's time, and the run's counts:
lines by pick (`approved`, `confirmBrand`, `newForYou`), by review reason, skipped, and by send result. No items or
products.

**Record (T8, 2026-12-24):** not run yet, and still recommended. It needs C1 first, and C2 is best run before it: until
then a real week's first send is also the first test of 25 items in a call.

## Batch 1 — Groundwork

### T1 — Cart contracts, package math and picking (shared, pure)

> **Built differently in places:** see [T1's findings](#from-the-cart-picking-work-t1-2026-12-17), which win where they and this section
> disagree. Chiefly: a `Need` is one shape for every family; `describeSurplus` takes no size; `productLineKey` also
> removes sizes with no number and package phrases; new-for-you ranks a small surplus before price; costs per unit
> compare only within one size family; a need over 24 packages is a `capped` review; `pickLine` takes the store's
> `timezone`; `repickLine` takes the item's data as a third argument and refuses some choices; a by-weight line is never
> sent while `BY_WEIGHT_QUANTITY_IS_POUNDS` is false; and `upcKeys` gives a code with a valid check digit one key.

Everything that decides a line, as pure functions with table tests. No backend or screen yet. Three new subpaths,
declared in `packages/shared/package.json`'s exports like `./deals`. Only the backend and the lazy cart screen import
them.

**`@todo-app/shared/package-math`** (`package-math.ts`):
- `parseProductSize(size, soldBy)` → `{ family: "weight" | "volume" | "count"; amount: number; byWeight: boolean } |
  null`.
  - Base units: ounces for weight, fluid ounces for volume, items for count.
  - Forms: "16 oz", "1 lb", "2.5 lb", "1/2 gal", "1 gal", "17 fl oz", "16.9 fl oz", "1 qt", "1 pt", "1 l", "500 ml",
    "1 kg", "454 g", "12 ct", "1 each", "1 ea", "6 pk", and a size followed by a package word ("3 lb bag").
  - "oz" alone is weight: Kroger writes "fl oz" for volume.
  - `soldBy: "WEIGHT"` is `{ family: "weight", amount: 16, byWeight: true }` whatever the size says. Phase 5's T1
    found every by-weight product listed as "1 lb", priced per pound.
  - Anything else is null.
- `needAmount(quantity)`, from `TodoShopping.quantity` (`{ numeric, unit, packaged }`):
  - weight and volume units → their base;
  - no unit → a count;
  - a package unit (bag, can, jar, box, block, bunch, head, pack, package, pkg, bottle, carton, container, loaf,
    tub, and plurals) → `{ family: "package", count }` (*built: `{ family: "package", amount, unit, quantity }`, the
    shape every need has; see [findings](#from-the-cart-picking-work-t1-2026-12-17)*);
  - a part that isn't sold alone ("clove", "slice", "stalk") → null.
  - Unit tables are exported constants, documented, with a row per alias.
- `manualNeed(title, notes)`, for a task added by hand:
  - first `parseTypedQuantity(notes)`;
  - else the title's leading amount and a unit word it knows ("2 lbs chicken thighs" is 2 lb, "3 lemons" is a count
    of 3, "a bag of spinach" is 1 bag) (*built: "24 pack water" is a count of 24, not 24 packages, and a number that's
    part of the name, "7 grain bread", is no amount; see [findings](#from-the-cart-picking-work-t1-2026-12-17)*);
  - else null.
- `packageFit(need, size)`:
  - like families: `packageCount = ceil(need ÷ size)` (with a small epsilon), and `bought`, `surplus`,
    `surplusShare`;
  - a package need: `packageCount = ceil(count)`, surplus unknown;
  - a count need against a count size: `ceil(n ÷ ct)`;
  - a count need against weight or volume, a weight need against a count size, and weight against volume:
    `{ ambiguous: true }`, with `packageCount: 1`;
  - a null need: `{ noAmount: true }`, with `packageCount: 1`;
  - a by-weight product: `packageCount = ceil(pounds)`, the assumed meaning of `quantity`
    (`BY_WEIGHT_QUANTITY_IS_POUNDS = true`, C2), with a count need ambiguous.
  - `packageCount` is capped at `CART_PACKAGE_COUNT_MAX` (24).
- `upcKeys(code)` (in `purchases.ts`, beside the purchase schemas, since T3's service uses it too): the 13-digit forms
  a stored code may take in Kroger's API, whose `upc` is 13 digits, zero-padded, with no check digit. Ratings, history
  and lookups compare codes only through it, never as plain strings. Receipts save 4–14 digits (phase-4 T11), PLUs
  included.
  - A code that isn't all digits has no keys.
  - Up to 13 digits: zero-padded to 13 ("4011" → "0000000004011").
  - 14 digits with a leading zero: that zero dropped.
  - 12 or 14 digits whose last digit is a valid GS1 check digit for the rest: also the code without its last digit,
    zero-padded. A receipt may print a UPC-A or a GTIN-14 with its check digit ("012345678905" →
    "0001234567890"). (*Built: only the code without it. Padded with its check digit, the code reads as a different
    product's Kroger code; see [findings](#from-the-cart-picking-work-t1-2026-12-17).*)
  - **Not 13 digits.** That is Kroger's own form, which has no check digit, and about 1 code in 10 ends in a digit
    that happens to be valid. Dropping it would give that code a second key matching a different product, which
    step 1 of picking would then count as relevant because it looks rated. A 13-digit code has one key: itself.
  - Two codes are the same product when they share a key. The order of keys is the order lookups try them: the
    check-digit-dropped form first for 12 and 14 digits, the plain form first otherwise.
  - Which form a real order receipt prints isn't known yet. T3 checks one locally and records the form under
    Findings, in words, with no codes. If it's an EAN-13 with its check digit (13 digits, which the rule above
    can't tell from Kroger's), T3 doesn't widen the 13-digit rule. Instead it stores where a rating's code came from
    (`codeSource: "kroger" | "receipt"`) and drops a check digit only from a 13-digit receipt code, and notes this
    under Findings for T1.
- `currentPrice(price, now)`: the promo when it's present, below regular and not expired, else regular; null when
  unpriced. `lineCost(price, packageCount)`. `describeSurplus(need, size, fit)`, for example "Buying 2 lb for 1.5 lb",
  in the need's unit, or null. *Built: `describeSurplus(need, fit)`, null too for a surplus that rounds away
  ([findings](#from-the-cart-picking-work-t1-2026-12-17)).*
- **Constants** (named, to be tuned after C3):
  - `SURPLUS_SMALL_SHARE` 0.5 (perishable 0.25): the most surplus that lets price move the pick;
  - `LARGE_SURPLUS_FACTOR` 3 (perishable 2): buying more than this times the need is `largeSurplus`;
  - `PERISHABLE_TYPES`: produce, milk, cheese, yogurt, butter, cream, egg, chicken, beef, pork, turkey, seafood,
    tofu, bread.

**`@todo-app/shared/cart-picking`** (`cart-picking.ts`): the spec's "Choosing the product", one function per step.
- `productLineKey(product)`: `productBrand` lowercased, plus the description folded with size and package words
  removed. It has its own list (`PRODUCT_LINE_SIZE_WORDS`): a number followed by a unit of the size forms above ("16
  oz", "1/2 gal", "12 ct"), and package words ("bag", "box", "jar", "pack", "bottle", "carton", and the package units
  of `needAmount`). Every other word and number is kept (*built: also sizes with no number, such as "Half Gallon", and
  package phrases, such as "Family Pack"; see [findings](#from-the-cart-picking-work-t1-2026-12-17)*). It doesn't reuse what `deals.ts` strips: `PRODUCT_NAME_TAILS`
  holds cut words (bone-in, boneless, skin-on, on the vine, crown) and `stripTails` drops a trailing ratio or percent,
  and each of those makes a different product.
- `pickLine(input)`. The input: `{ itemKey, itemTypeKey, need, products: DealProduct[], sameItem, ratings, history,
  rule: EffectiveRule, now }`, where `history` is the item's `purchaseItems.products` (*built: also `timezone`, the
  store's, for `promoEndsDay`, and `showSavings`; see [findings](#from-the-cart-picking-work-t1-2026-12-17)*). It returns `{ status,
  reviewReason, candidates, defaultUpc, pick, offer, rate, packageCount, surplusNote }`. The steps:
  1. **Relevant** (every UPC comparison here and below goes through `upcKeys`):
     - a product rated for the item (any status), or a size of an approved one;
     - a product whose UPC is in the item's history;
     - else `matchProductToItem` `exact` or `close`, or `ambiguous` with `sameItem` true.

     Everything else is dropped. Relevance is the user's word first, then the matcher's.
  2. **Eligible:**
     - relevant and priced;
     - not `TEMPORARILY_OUT_OF_STOCK`;
     - `fulfillment.curbside === true`;
     - carrying every tag the rule requires.

     A candidate that isn't eligible says why: `outOfStock`, `noPickup`, `unpriced` or `ruleUnmet`.
  3. **Approval** per product: its own rating; else `sizeApproved` when it shares a `productLineKey` with an approved
     product; else none.
  4. **Never auto-picked:** tried, rejected, unrated, or avoided (its brand in `rule.avoidBrands` by `productBrand`,
     case aside, or a tag in `rule.avoidTags`). An avoid rule beats an approval.
  5. **The default pick, from the eligible approved and size-approved:** each one's `packageFit` and `lineCost`.
     - Keep those with a small surplus; if none has one, keep those with the least surplus.
     - Take the lowest cost per base unit, at current prices. Ties go to the most bought (the history count by UPC),
       then fewer packages, then UPC. So two half gallons on sale can beat the usual gallon.
     - `pick: "approved"`.
  6. **Else a brand from history:** eligible, unrated and not avoided products whose UPC, or whose brand, is in the
     item's history are chosen as in step 5, as `pick: "confirmBrand"`. The review asks "Is this your usual …?".
  7. **Else new for you:** eligible products that are neither tried, rejected nor avoided, ranked by:
     - prefer tags and brands matched;
     - then the quality tier: `organic` has the tag; `storeBrand` is a brand in `KROGER_OWN_BRANDS`; `nameBrand` is
       any other brand;
     - then cost per base unit, then package fit (*built: a small surplus first, then cost per base unit, then the least
       surplus; see [findings](#from-the-cart-picking-work-t1-2026-12-17)*).

     `pick: "newForYou"`.
  8. **The cheaper option:** an eligible product that is neither approved, size-approved, tried, rejected nor avoided.
     A tried product is asked about instead (step 9), so a line never both offers it and asks "Keep it?". It
     must beat the default by at least `CHEAPER_MIN_SHARE` (10%) per base unit, and at least `CHEAPER_MIN_DOLLARS`
     ($0.50) on the line, each priced with its own package count. Only the biggest saving is offered, as
     `{ upc, savingPerLine }`. (*Built: only a product whose size is in the default's family, and none for a default
     whose units don't compare with the need or that's capped; see [findings](#from-the-cart-picking-work-t1-2026-12-17).*)
  9. **To rate:** the item's most recently updated `tried` rating, with its stored brand and description, so the
     line can ask about it even when the store no longer has it.
  10. **No pick:** the review reason is, in this order:
      - `noMatch`: nothing relevant;
      - `unavailable`: relevant, but nothing in stock with pickup (*built: or with a price; see
        [findings](#from-the-cart-picking-work-t1-2026-12-17)*);
      - `ruleUnmet`: in stock, but nothing carries the required tags;
      - `onlyAvoided`: every eligible product is avoided, rejected or tried.
  11. **A pick that needs review:** `noAmount`, `ambiguousUnits`, then `largeSurplus`, one reason per line, with the
      pick kept. (*Built: `byWeight` first, only while `BY_WEIGHT_QUANTITY_IS_POUNDS` is false, and `capped` before
      `largeSurplus`; see [findings](#from-the-cart-picking-work-t1-2026-12-17).*)
  12. **Candidates**, at most `CART_CANDIDATES_MAX` (8), in this order:
      - the default, the offer and the product to rate;
      - other approved and size-approved products;
      - other eligible products, by cost;
      - relevant products that aren't eligible, each with its reason.

      Each candidate carries its fit and line cost for this line's need.
- `repickLine(line, change)`: after a rating, a count, a swap or a search, the line worked out again. A product the
  user chose stays chosen while it's a candidate. *Built: `repickLine(line, change, context)`, since a rating moves the
  pick, and every line action is a `change`; see [findings](#from-the-cart-picking-work-t1-2026-12-17).*
- `reviewGroup(line)` (*built: a line with no product, or a `byWeight` reason, stays `needsReview` once confirmed; an
  offer or `confirmBrand` is a `question` only until the line is reviewed; see [findings](#from-the-cart-picking-work-t1-2026-12-17);
  and since T6, `confirmBrand` only while the default stands, see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22)*):
  - `needsReview` (a reason not yet confirmed);
  - `question` (an offer, a product to rate, or `confirmBrand`);
  - `ready`;
  - `skipped`;
  - `done` (the task is no longer active).
- `estimatedTotal(lines)`: the lines that Send would send.

**`@todo-app/shared/cart-runs`** (`cart-runs.ts`), the API's contracts:
- `cartCandidateSchema`, with Kroger's strings unchanged:
  - `productId`, `upc`, `brand`, `description`, `size`, `soldBy`, `byWeight`;
  - `price` (current), `promoPrice`, `regularPrice` (null when `SHOW_SAVINGS` is false and a promo shows),
    `promoEndsDay`;
  - `stockLevel`, `tags`, `approval`, `bought` (in the history), `avoided`, `eligible`, `unavailableReason`;
  - `packageCount` and `lineCost`.
- `cartLineSchema`:
  - `id`, `todoId`, `title`, `itemKey`, `need`, `needText`;
  - `status` (`matched | needsReview | skipped`), `reviewReason`, `reviewed`;
  - `skipReason` (`haveIt | elsewhere`), `pick`, `chosenBy` (`default | offer | swap | search`);
  - `selectedUpc`, `offer`, `rate`, `packageCount`, `countSetByUser`, `surplusNote`, `searchTerm`;
  - `candidates` (empty once sent), `selected` (from the first send, the line's chosen product, sent or not), `sendResult`
    (`queued | pending | added | rejected | unknown` or null), `rejectCode`, `taskActive`.
- `cartRunSchema`:
  - `id`, `status`, `weekIso`, `store` (as `getStore` returns it, or null), `includeOtherStores`, `leftOut`;
  - `builtAt`, `pricesAsOf`, `pricesStale`, `stale`;
  - `lines`, `estimatedTotal`, `sentAt`, `sendSummary` (added, rejected, unknown and not sent);
  - `sentBefore` (`{ count, lastSentAt } | null`);
  - `failure` (a code or null): why a `failed` run failed, why a `needsApproval` run's last rebuild failed (shown as
    a banner over its kept lines), or why a send stopped.
- Requests:
  - `buildCartRunRequestSchema`: `{ weekOf: Day, includeOtherStores?: boolean }`.
  - `updateCartLineRequestSchema`, a union of strict objects, one action each:
    - `{ choose: { upc } }`, `{ keepUsual: true }`;
    - `{ skip: "haveIt" }`, `{ unskip: true }`, `{ buyElsewhere: { store } }` (through `storeNameSchema`; Kroger's
      names refused);
    - `{ packageCount }` (1–`CART_PACKAGE_COUNT_MAX`), `{ confirm: true }`;
    - `{ rate: { upc, rating: "up" | "down" } }`.
  - `searchCartLineRequestSchema`: `{ term }`, 3–127 characters after trimming.
  - `sendCartRunRequestSchema`: `{ requestId: uuid, lineIds?: string[], again?: boolean }`.
- Values that may grow (statuses, reasons, codes) are read as plain strings in the response schemas, so a tab on an
  older build still parses a new value (the lesson of #18). The server writes them from typed constants.
- The messages the screen shows for each reason and failure, in one table (`CART_REASON_LABELS`), so the API and the
  screen agree.

**The relevance table:** add the cart's broader items to `product-matches.ts`, with real cases and near misses. Items:
milk, egg, butter, cheddar cheese, bread, rice, olive oil, coffee, banana, yogurt, cereal, paper towel, dish soap. Near
misses: milk chocolate for milk, egg noodle for egg, peanut butter and butter cracker for butter, rice vinegar for rice,
breadcrumb for bread. Where the matcher fails one, fix it narrowly (`DISTINCT_ITEMS`, a type) and note it. New
`ambiguous` rows join the product check's eval set; run `pnpm llm:eval -- --kind productCheck` if any are added.

**Tests:** table tests for each function. Picking cases, one per rule:
- approved is cheapest per unit; two half gallons beat the gallon;
- a cheaper unapproved product is offered, never picked, just under and just over each threshold;
- tried is never auto-picked and is asked about, and is never the offer, even when it's the cheapest;
- a receipt's PLU and 12-digit UPC with its check digit match Kroger's 13-digit form, through ratings and history;
- rejected is never offered but stays a candidate;
- avoid beats approval;
- size siblings count as approved;
- ties go to the most bought;
- nothing approved: prefer, then tier, then price; a brand from history becomes `confirmBrand`;
- a required tag with none available is `ruleUnmet`; out of stock and no curbside are `unavailable`;
- an ambiguous product counts only with a yes; a rated product counts despite a null match;
- perishable against pantry surplus; `ambiguousUnits`; `noAmount`.

Also tests for size parsing, `manualNeed`, `reviewGroup` and `estimatedTotal`; for `upcKeys` (a PLU, 12 and 14
digits with and without a valid check digit, a 13-digit code ending in a valid check digit keeping one key, a
leading-zero 14-digit code, a non-digit code); and for
`productLineKey`: one gallon and a half gallon of the same milk share a key; near misses of one brand don't (93/7 and
85/15 ground turkey, boneless and bone-in thighs, 0% and 2% yogurt, whole and chocolate milk, tomatoes and tomatoes on
the vine).

**Done when:** the tests pass; nothing outside the shared package imports the new modules yet.

**Metrics** (for Phase 8): none here. Picks and reasons are stored on each line as codes (T4).

### T2 — Kroger sign-in and tokens

> **Built differently in places:** see [T2's findings](#from-the-kroger-sign-in-work-t2-2026-12-17), which win where
> they and this section disagree. Chiefly: token calls are counted and never refused, so `KrogerAuthError` has no
> `budget` kind; `withAccessToken` also throws `notLinked`, and takes no signal; the contract is a new subpath,
> `@todo-app/shared/kroger-connection`; the app decorates `krogerUser` and `krogerConnections`; the fake's unconfirmed
> crackers add the call's items before answering `unknown`; the callback rule also refuses a query, fragment or
> credentials, a value not in normal form, and one on another host than `FRONTEND_ORIGIN`'s; `fake` mode ignores
> `TOKEN_ENC_KEY`, and `e2e/env.ts` sets none; an `invalid_grant` waits up to 2 seconds for another process's save
> before marking `needsRelink`; the callback links nothing for a user who has turned Kroger off, and Disconnect cancels
> a pending sign-in; and the callback has no HEAD route.

Per-user Kroger sign-in, the encrypted tokens, the refresh rule, and the user client that T5 sends carts through. No
cart is sent in this task.
- **Env** (`env.ts`, `.env.example` with a comment for each):
  - `TOKEN_ENC_KEY`: base64 of exactly 32 bytes, refused otherwise.
  - `KROGER_REDIRECT_URI`, when set, is used only if it's an absolute URL whose path is `/api/kroger/callback`, on
    `https` unless its host is `localhost` or `127.0.0.1`. A value that breaks the rule never stops startup, since
    today's `.env.example` value (the probe's `/kroger/callback`) breaks it and is in every local `.env`. In `real`
    mode it turns the cart sign-in off with a warning, as a missing value does. In `fake` mode it's ignored with a
    warning, and the default below applies. (*Built: the value must also be in normal form and on `FRONTEND_ORIGIN`'s
    host; see [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*) `.env.example` moves to
    `http://localhost:3001/api/kroger/callback`; the
    auth probe reads the same variable and listens there (stop the dev server first, as now). The PR description
    tells developers to update their local `.env`, and the owner to update Railway (C1).
  - `KROGER_CART_DAILY_BUDGET` (default 4,000, under the reported 5,000).
  - In `real` mode the cart sign-in is on only with both `TOKEN_ENC_KEY` and `KROGER_REDIRECT_URI`. Without them,
    startup logs a warning and continues. In `fake` mode the redirect defaults to `${FRONTEND_ORIGIN}/api/kroger/callback`
    (Vite proxies `/api` in development). The key defaults to a random one per process, with a warning, so fake links
    don't outlive a restart. `e2e/env.ts` sets both (an invented key, and `${BASE_URL}/api/kroger/callback`). (*Built:
    `fake` always makes its own key, ignoring `TOKEN_ENC_KEY`, with no warning, and `e2e/env.ts` sets only the
    callback; see [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*)
- **Token cipher** (`lib/token-cipher.ts`): `createTokenCipher(key)` → `seal(plain, aad)` and `open(sealed, aad)`.
  AES-256-GCM, a random 12-byte IV per seal, output `v1.<iv>.<tag>.<ciphertext>` in base64url. `aad` is
  `${userIdHex}:${field}`. A tampered value, the wrong key or the wrong `aad` throws, and the error carries no input.
  The version prefix leaves room for key rotation (Phase 8).
- **Collections** (`collections.ts`, `ensureIndexes`):
  - `krogerTokens`: `{ userId, accessTokenEnc, refreshTokenEnc, accessTokenExpiresAt, status: "linked" |
    "needsRelink", linkedAt, refreshedAt, updatedAt }`, unique on `userId`.
  - `krogerSignIns`: `{ userId, stateHash, verifierEnc, returnTo: "cart" | "preferences", createdAt }`. Unique on
    `userId` (a new sign-in replaces the last) and on `stateHash`. TTL 15 minutes on `createdAt`, and 10 minutes
    checked in code, since the TTL monitor runs about once a minute.
  - `krogerUsage`'s endpoint gains `"cart"`, with its budget.
- **User client** (`lib/adapters/kroger/user-client.ts`, with `user-real.ts` and `user-fake.ts`; picked by
  `KROGER_MODE`, and a test seam on `buildApp({ krogerUser })`):
  ```ts
  type KrogerUserTokens = { accessToken: string; refreshToken: string; expiresInSeconds: number };
  type CartAddOutcome =
    | { outcome: "added" }
    | { outcome: "rejected"; status: number; code: string | null }   // a 4xx other than 401/429: nothing added
    | { outcome: "unauthorized" }                                     // 401: nothing added
    | { outcome: "rateLimited"; retryAfterMs: number | null }         // 429 or the day's budget: nothing added
    | { outcome: "unknown"; cause: "timeout" | "network" | "server" }; // may have been added
  interface KrogerUserClient {
    authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
    exchangeCode(input: { code: string; codeVerifier: string; redirectUri: string }, signal?: AbortSignal): Promise<KrogerUserTokens>;
    refresh(refreshToken: string, signal?: AbortSignal): Promise<KrogerUserTokens>;
    addToCart(accessToken: string, items: { upc: string; quantity: number }[], signal?: AbortSignal): Promise<CartAddOutcome>;
  }
  class KrogerAuthError extends Error { kind: "invalidGrant" | "unavailable" | "budget" }
  ```
  (*Built: `kind: "invalidGrant" | "unavailable"`. Token calls are never refused for budget; see
  [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*)
  - **Real:** the authorize URL is `KROGER_API_BASE/connect/oauth2/authorize` with `scope=cart.basic:write`,
    `response_type=code`, `client_id`, `redirect_uri`, `state`, `code_challenge` and `code_challenge_method=S256`.
    - Token calls: Basic auth, a 10 s timeout, counted as `token`.
    - `exchangeCode` and `refresh` are never retried: a code is single use, and a refresh that timed out may already
      have rotated the token.
    - The answer is read from the body's `error` field, not the status alone. Only `invalid_grant` is
      `invalidGrant`: the user's grant is gone, and reconnecting fixes it. Anything else is `unavailable`, which
      leaves every link alone: a 401 or `invalid_client` (the app's own credentials, such as a rotated secret not yet
      in Railway), another 4xx such as `invalid_request` (our bug), a network error, a timeout or a 5xx. A 401,
      `invalid_client` or other 4xx is logged at error level as a configuration problem, with the status and the
      error code only.
    - `addToCart`: `PUT KROGER_API_BASE/cart/add` with the user's bearer token, `{ items }`, a 15 s timeout, counted
      as `cart`, and never retried. A 204 is `added`, and the other outcomes are as typed. Kroger's error code
      (`CART-…`) is read from the body when present.
    - Logs carry the endpoint, status and duration only.
  - **Fake:** codes come from its sign-in page and are good once. Tokens are `fake-…`, their lifetime can be set,
    and refreshes rotate.
    - `failNext({ call, as })`, a call log, and each token family's cart contents, for tests.
    - Two products appended to the fake catalog drive e2e: adding "Example Unconfirmed Crackers" answers `unknown`
      (a timeout), and adding "Example Refused Soda" answers `rejected` (400, an invented code `CART-9999`). A
      refused call adds none of its items to the fake cart, so tests can check `CART_REJECT_ADDS_NOTHING` either way.
- **Connection service** (`modules/kroger/connection.ts`):
  - `startSignIn(userId, returnTo)` makes a 32-byte state and verifier and replaces the user's pending sign-in. It
    stores the state's SHA-256 and the verifier sealed, and returns the authorize URL.
  - `finishSignIn(userId, { code, state, error })`:
    - finds and deletes the pending sign-in by the state's hash **and** the session's user, so one user's state can't
      finish another's sign-in, and a used or expired one fails;
    - exchanges the code and seals both tokens;
    - returns `linked | declined | failed` and the pending `returnTo`.
    - (*Built: it also fails, before spending the code, for a user who has turned Kroger off since pressing Connect;
      see [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*)
  - `getConnection(userId)` → `{ status: "none" | "linked" | "needsRelink", linkedAt }`. A `linked` record whose
    refresh token doesn't `open` (sealed under another key: a fake-mode restart, or a lost production key) is set to
    `needsRelink` and read as such, so Preferences offers **Reconnect Kroger** rather than "Connected".
  - `disconnect(userId)` deletes the tokens. Kroger has no revoke endpoint that we know of. (*Built: it also deletes the
    user's pending sign-in; see [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*)
  - `withAccessToken(userId, fn, { forceRefresh })`: an access token with under 5 minutes left is refreshed first.
    - Refreshes are serialized per user: an in-process lock, and a compare-and-swap on the stored
      `refreshTokenEnc`. A loser reads the stored tokens again.
    - The new refresh token is persisted before the new access token is used.
    - `invalidGrant` sets `needsRelink` and throws `needsRelink`. `unavailable` leaves the link alone and throws
      `unavailable`. (*Built: `invalidGrant` first waits up to 2 seconds for another process to save new tokens; see
      [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*)
    - A stored token that fails to `open` is handled the same as `invalidGrant`: set `needsRelink`, log the kind
      only (`undecryptable`), and throw `needsRelink`. The cipher's error never leaves this function, so a send
      stops cleanly with `needsRelink` instead of failing in the background.
- **Routes** (a plugin at `/api/kroger`, registered when `features.krogerCart` is on; `registerNoStore`):
  - `POST /connect` `{ returnTo }` → `{ authorizeUrl }`.
    - `requireSession`, then an `onRequest` refusal for `krogerOptOut` (409).
    - Rate limit 10 an hour per user.
  - `GET /callback?code&state` or `?error&state` → a 302 to `${FRONTEND_ORIGIN}/?kroger=<outcome>&return=<returnTo>`.
    (*Built: with no HEAD route; see [findings](#from-the-kroger-sign-in-work-t2-2026-12-17).*)
    - It's in a plugin of its own, without `requireSession`: a top-level navigation should land in the app, not
      on a JSON 401. It reads the session with `getSessionIdentity`, and with none it redirects with `failed`.
    - `error=access_denied` is `declined`. The outcome and `returnTo` come from the server, never from the query.
  - `POST /disconnect` → 204. `GET /connection` → the connection.
  - **Fake only:** `GET /fake-sign-in?state=` serves a plain HTML page with no script or inline style. It reads
    "Example Kroger sign-in (fake)" and has two links: **Allow** goes to the callback with a fake code, and **Deny**
    with `error=access_denied`. In `real` mode the route doesn't exist.
- **`features.krogerCart`** on `GET /api/auth/session`, defaulted to false in `sessionFeaturesSchema`.
- **Tests:**
  - the cipher: round trip, tamper, wrong key, wrong `aad`, distinct IVs;
  - env: each rule of the key and the redirect; `real` without them, or with the old `/kroger/callback` redirect
    (feature off, startup continues); `fake` with the old redirect (ignored, the default used);
  - on the fake: connect → fake page → callback; denied; a state that's wrong, expired, used, or another user's;
    no session; tokens sealed in the raw document;
  - refreshes: rotation persisted before use (the fake records the order), two at once sharing one, a
    compare-and-swap loser reading again, `invalidGrant` → `needsRelink`, `unavailable` → still linked;
  - the token endpoint's answers through `fetch`: 400 `invalid_grant` → `invalidGrant`; 401 `invalid_client`,
    400 `invalid_request`, 500 and a timeout → `unavailable`, the link still `linked`;
  - a token sealed under another key: `getConnection` reads `needsRelink`, and `withAccessToken` sets it and throws
    `needsRelink`, with no cipher error escaping;
  - disconnect; `cart` and `token` calls counted and refused past the budget (*built: both counted, and only `cart`
    refused; see [findings](#from-the-kroger-sign-in-work-t2-2026-12-17)*);
  - the real client through `fetch`: the authorize URL's parameters, the exchange and refresh bodies, each
    `addToCart` outcome, and exactly one `fetch` for a timeout, a 500 or a dropped connection (never retried);
  - captured logs; isolation for `/connect`, `/connection`, `/disconnect` and `/callback`; the indexes.
- **Bundle:** `features.krogerCart` lands in the entry chunk with the session schema. Record the entry's size before
  and after.

**Done when:** the tests pass; on the fake, a user can connect and disconnect through the API; nothing sends a cart
yet.

**Metrics** (for Phase 8): sign-ins started, and finished by outcome (`linked`, `declined`, `failed`); refreshes by
outcome; links marked `needsRelink`; disconnects. Counts only; the log line for each names its outcome.

### T3 — Product ratings

> **Built differently in places:** see [T3's findings](#from-the-product-ratings-work-t3-2026-12-18), which win where they
> and this section disagree. Chiefly: `recordSignal` had no length rule, so `savedProductWords` is that rule and
> `recordSignal` applies it too; the brand and description limits moved to `item-settings.ts`; queries match codes
> with a new `upcForms`; `productRating` comes alone, with an optional `from`; taking a merge back, or pointing it
> elsewhere, removes the ratings it copied, and each copy keeps the item it came from through chained merges; a merged
> item's decision replaces a `tried` mark on the target; a rating or tried mark is written only to an item that isn't
> merged, so one saved during a merge lands on the target; `rateProduct` logs
> its own metric, and only for a rating it saved; `markTried` isn't refused by the settings limit; a malformed entry is
> left out on read rather than failing the setting; Purchase history shows the ratings saved under the item a merged
> item is merged into; approved and rejected products show a status line too; and the axe scan has no `tried` state
> until T5 can make one.

The user's thumbs up and down on products, kept on the item's settings, and shown on Purchase history. T4 reads them
and T5 marks tried ones.
- **Contract** (`item-settings.ts`):
  - `productRatingSchema`: `{ upc: /^\d{1,14}$/, brand: string | null, description: string | null, status:
    "approved" | "tried" | "rejected", updatedAt }`, with the lengths of `purchases.ts` (brand 60, description 240).
    Both are nullable because a purchase can carry a UPC with no description (a bulk add with no receipt line, or a
    cart signal whose description was too long). (*Built: the lengths are now `item-settings.ts`'s, which
    `purchases.ts` aliases; see [findings](#from-the-product-ratings-work-t3-2026-12-18).*)
  - `itemSettingSchema.products`, defaulted to `[]` so a cached setting still parses.
  - `ITEM_PRODUCT_RATINGS_MAX` (30).
  - `updateItemSettingRequestSchema.productRating?: { upc, brand, description, rating: "up" | "down" | null }`, one
    product at a time, like `distinctFrom`. Null takes the rating back. (*Built: sent with no other field, and with an
    optional `from`; see [findings](#from-the-product-ratings-work-t3-2026-12-18).*)
- **Service** (`items/service.ts`):
  - Every write of a product's text (a rating, `markTried`, a merge) applies `recordSignal`'s rule first: a brand or
    description longer than its limit is stored as null, never cut short. (*Built: `recordSignal` had no such rule.
    `savedProductWords` is the rule, and `recordSignal` applies it too; see [findings](#from-the-product-ratings-work-t3-2026-12-18).*) Kroger's text is never trusted to fit, and
    one entry over a limit would fail `itemSettingSchema`, which skips the whole setting on read: store, name and
    merge included.
  - A product's entry is found by T1's `upcKeys`, not by the plain string: a rating given from the cart carries
    Kroger's 13-digit code, and one from Purchase history carries the code as the receipt printed it. An entry stores
    the code it was given.
  - A rating is saved with one pipeline update, so two at once both land. It replaces the product's entry and puts it
    newest. Past the cap, it drops the oldest `tried` entry, and only when there's none, the oldest entry.
  - `markTried(userId, itemKey, product)`, for T5: adds `tried` only when the product has no entry, and never touches
    `approved` or `rejected`. At the cap it drops the oldest `tried` entry to make room. When every entry is
    `approved` or `rejected`, it writes nothing: a tried mark never pushes out a decision the user made.
  - `ratingsFor(userId, itemKeys)`, for T4.
  - Ratings are saved under the item's key after merges (`resolveItemKey`). A merge copies the source's ratings onto
    the target, where the target's own rating for a UPC wins, then trims the result to the cap by the same rule
    (oldest `tried` first). (*Built: taking the merge back, or pointing it elsewhere, removes the copies the target
    still holds; see [findings](#from-the-product-ratings-work-t3-2026-12-18).*)
  - A rating on an item with no setting makes one, so it's counted against `itemSettings` before writing.
- **Purchase history** (`PurchaseItemDetails.tsx`, the lazy chunk): a **Products** section in an item's details.
  - It lists the products bought (`item.products`: brand, description, count) and any rated but never bought, with
    Kroger's words as stored.
  - Each with a UPC has **👍** and **👎** toggle buttons with `aria-pressed`. Their accessible names say what they
    do: "Pick Kroger® 2% Reduced Fat Milk for my cart", "Don't pick …". A product with no description is named by
    its brand, else as "this product".
  - A tried one reads "Tried. Rate it so your cart knows." Products with no UPC (a brand from a receipt) show no
    buttons.
  - One line explains: "Products you approve are picked for your Kroger cart. Others are offered, never picked."
  - Hidden when Kroger is off for the user. Disabled offline.
- **Tests:**
  - the contract: a setting without `products` parses;
  - the service: up, down, back, two ratings at once, `markTried` never overriding, the merge carrying ratings, the
    record limit;
  - a rating from Purchase history on a PLU, then one from the cart on its 13-digit form, leaves one entry;
  - the cap: a rating drops the oldest `tried` before any decision; `markTried` at a cap of 30 approvals and
    rejections writes nothing; a merge of two full lists is trimmed to 30 with every decision kept that fits;
  - text over a limit: a 260-character description through `markTried`, a rating and a merge is stored as null,
    and the setting still parses on `GET /api/items`; a rating with a null description is accepted;
  - the route;
  - e2e: bulk-add a purchase with a UPC from the fake catalog, rate it on Purchase history, reload, still pressed;
  - axe states (products with and without ratings); a keyboard-only spec. (*Built: no `tried` state, which nothing
    but a send makes; a component test covers it; see [findings](#from-the-product-ratings-work-t3-2026-12-18).*)
- **Bundle:** the contract change lands in the entry chunk. Record the entry's size before and after.

**Done when:** the tests pass; a product can be approved, rejected and cleared on Purchase history.

**Metrics** (for Phase 8): ratings by kind (up, down, cleared), and where they were given (Purchase history now; cart
review in T6, through the same request with a `from` field the request may carry). Counts only.

## Batch 2 — Runs

### T4 — Cart runs API: build and review

> **Built differently in places:** see [T4's findings](#from-the-cart-runs-work-t4-2026-12-18), which win where they
> and this section disagree. Chiefly: a failed build's codes are T1's (`unavailable`, `rateLimited`, `budget`); a line
> the user searched in their own words is searched with their words again on a rebuild, and nothing from such a search
> is picked unless approved, then or later (a new reason, `chooseOne`); a search with the item's own term runs as a
> build does; both line routes answer `{ line, estimatedTotal }`; a search run reports each term's own products
> (`foundByTerm`); approved lookups are for `approved` ratings only, and not for a line whose search didn't finish or
> that the user searched in their own words; a stuck first build is repaired to `failed` and deleted, so the next build
> is a new document; and line ids are task ids. From the code review: choices carry over only to a line for the same
> item, and a count only while the need is the same; a rebuild that fails puts back the store it was built at; a build
> already running is answered only at the same store; unskipping a line bought elsewhere puts its item's store back;
> and `pricesAsOf` counts the approved lookups too.

The dry run: building a run from the Groceries list, and every review action, with app credentials only. No sign-in.
Module `apps/backend/src/modules/cart-runs/`: `routes.ts`, `service.ts`, `builder.ts`, `mapper.ts`, `staleness.ts`.
- **Collection `cartRuns`** (the document; the API's shape is T1's):
  - `userId`, `open` (`true` while building or awaiting approval; unset once sent or failed), `status`, `buildId`,
    `heartbeatAt` (see the Decisions);
  - `weekIso`, `locationId`, `includeOtherStores`, `leftOut`;
  - `lines`: embedded, each with `baseItemKey` (before merges, what `recordSignal` takes), `occurrenceKey` and
    `purchaseQuantity` (the task's `shopping.quantity` as a `PurchaseQuantity`, `{ numeric, unit }`, else null: what
    completing the task records) and `queuedAt` (when a send last marked it `queued`, T5; the `sentBefore` window)
    as well as T1's fields;
  - `sourceHash`, `builtAt`, `pricesAsOf`, `failure`;
  - `sendStartedAt` (set when each send starts, T5), `sentAt` (set when a send settles), `sendRequestId`,
    `estimatedTotal` (written at send), `effectsPendingSince` (T5);
  - `createdAt`, `updatedAt`, `expiresAt`.

  `expiresAt` is set by each state change, not by `createdAt`, since the open run is rebuilt in place and keeps its
  `createdAt` for months:
  - each build sets it 180 days after `builtAt`, so only an open run nobody has rebuilt in 180 days goes;
  - a send sets it 180 days after `sentAt`;
  - a first build that becomes `failed` sets it 7 days ahead;
  - a rebuild that fails or is interrupted leaves it as it was. The run is still open, with the user's lines and
    choices, and must not expire a week later.

  Indexes:
  - `{ userId: 1, createdAt: -1 }`;
  - unique `{ userId: 1 }` where `{ open: true }`;
  - `{ userId: 1, sendStartedAt: -1 }` (the `sentBefore` helper);
  - `{ effectsPendingSince: 1 }` where it's a date (T5's sweep);
  - TTL on `expiresAt` (`expireAfterSeconds: 0`).

  The roadmap's `(userId, weekIso, status)` index is replaced: nothing queries by week.
- **Service, decorated as `app.cartRuns`** (`createCartRuns({ kroger, saleChecks, productChecks, log, now })`, with
  `close()` in `preClose` and `idle()` in `onClose`, as `mealIdeas` has).
  - `app.ts` decorates `app.productChecks` (null while the model or `LLM_PRODUCT_CHECK` is off) and passes it to both
    the sale checks and the cart runs.
- **Routes** (at `/api/cart-runs`, registered when `app.kroger` exists; `requireSession`; `registerNoStore`):
  - `POST /` `{ weekOf, includeOtherStores }` → 202 with the run `building`.
    - A build already running with the same `includeOtherStores` is answered as it stands (202), so a double press
      starts one build. (*Built: and at the same store; a press after the store changed starts a build there. See
      [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
    - A `building` run that is stuck (see the Decisions), or one building with a different `includeOtherStores`, is
      superseded: the same document gets a new `buildId` and a new build starts. The old build's save then matches
      nothing. So **Try again** after a restart, and the include toggle pressed mid-build, both work. (*Built: a stuck
      build is repaired first, as on read: a first build to `failed`, which the new build deletes, so it starts a new
      document; a rebuild to its lines, which are rebuilt in place. See [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
    - A new build deletes the user's `failed` runs, so retries don't pile up documents.
    - `onRequest` refusals, none of which needs the body, in this order: the session; the route's rate limit, so a
      request over it costs no Kroger call; `krogerOptOut` (409, `KROGER_TURNED_OFF_MESSAGE`); no store (409); and
      last the store through `getStore` (cached an hour), the only one that may call Kroger. A store unlisted or
      with no time zone is a 409, and so is one with `pickup: false` ("Your store doesn't offer pickup. Choose
      another in Preferences."). A `KrogerError` from `getStore` goes through `sendKrogerFailure`. (*Built: a store
      with no time zone has its own words, not "no longer lists"; see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
    - In the handler, since it depends on the body's `includeOtherStores`: no line to build is a 409 ("Nothing on
      your Groceries list is bought at Kroger").
    - Rate limit 10 an hour per user.
  - `GET /current`, for opening the view: the open run; else the user's newest run by `createdAt` when it's
    `failed`, or its `sendStartedAt` is in the last 7 days (for the sending, failed, success and stopped screens);
    else `{ run: null }`. A first send unsets `open` when it starts and sets `sentAt` only when it settles. A send a
    restart interrupted never gets a `sentAt`, and a failed build has neither. So "newest run" and `sendStartedAt`
    are what find them, not `open` or `sentAt`. (*T7: a recent send comes before a `failed` build, which would
    otherwise hide a cart with items left to check, send or mark done; see
    [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23).*)
  - `GET /:id`: what the screen polls while a run is `building` or `sending`, with the id from the 202.
  - `PATCH /:id/lines/:lineId` → `{ line, estimatedTotal }`. A run that isn't `needsApproval` is a 409. Rate-limited
    only by the API-wide limit.
  - `POST /:id/lines/:lineId/search` `{ term }` → `{ line }`. Rate limit 30 an hour per user. (*Built: `{ line,
    estimatedTotal }`, as the PATCH, since a search can change the product sent; see [findings](#from-the-cart-runs-work-t4-2026-12-18). It's
    also refused, before the body is read, for a user who has turned Kroger off since building.*)
  - `DELETE /:id`: an unsent run, 204; a sent one, 409. (*Built: it stops a build that started between its read and
    its delete too; see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
- **The build** (`builder.ts`, in the background):
  1. **Read** the profile (store, rules, tier), item settings (stores, types, merges, ratings), purchase items (each
     item's products), the active tasks in the Groceries bucket, and the open run's lines (for carrying over).
  2. **Lines**, one per task, in `priorityOrder`:
     - `baseItemKey` is `shopping.itemKey ?? groceryItemKey(title)`, and `itemKey` the same with merges followed;
     - leave the task out when its item has a store, unless `includeOtherStores`;
     - `need` is `needAmount(shopping.quantity)`, else `manualNeed(title, notes)`;
     - `needText` is `shopping.quantityText`, else `notes`;
     - `occurrenceKey` is `cartOccurrenceKey ?? shopping.occurrenceKey ?? taskOccurrenceKey(todoId)`, so a task
       sent before and renamed since keeps the key its send recorded (see the Decisions);
     - `purchaseQuantity` is `shopping.quantity`'s `{ numeric, unit }`, else null;
     - at most `CART_RUN_LINES_MAX`, with the rest counted in `leftOut`;
     - a title that names no item is a `noMatch` line.
  3. **Search** each line's `searchTermFor(itemKey)` once: `saleChecks.searches(…, { kind: "cart" })` (add `cart`
     to `RunKind`), answered at `CART_SEARCH_TIME_LIMIT_MS`. (*Built: a line the user searched in their own words is
     searched with their words, in the same run, and each line takes only its own term's products (`foundByTerm`);
     see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
     - A line with no usable term is `noMatch`, with a search box in review.
     - A term not finished is `notSearched`.
     - A run stopped by a spent budget or a rate limit leaves its unsearched lines `notSearched`.
     - The build fails only when at least one term was asked for and none finished, with the code from the run's
       `everyTermFailedWith` (`krogerUnavailable` or `krogerBusy`) (*built: T1's codes, `unavailable`, `rateLimited`
       or `budget`; see [findings](#from-the-cart-runs-work-t4-2026-12-18)*). With no term to ask for (every line
       `noMatch`, such as a list holding only "TP"), Kroger was never called: the run is saved as `needsApproval`
       with its `noMatch` lines and their search boxes.
  4. **Approved lookups:** (*built: `approved` ratings only, newest first, and not for a line whose search didn't
     finish; see [findings](#from-the-cart-runs-work-t4-2026-12-18).*) Rated UPCs none of whose `upcKeys` is among a
     line's results go through `getProduct`, with each key tried in order until one is found. Each try counts toward
     the caps: at most 3 a line, 60 a build and 4 at a time; a failure is ignored. `withKrogerCache` starts caching `getProduct` by (store, id) for
     `PRODUCT_CACHE_TTL_MS`, with "not found" kept and concurrent misses shared, as `getStore`'s are.
  5. **The product check**, when `app.productChecks` exists:
     - the `ambiguous` pairs whose product would otherwise be eligible, at most `AMBIGUOUS_CHECK_MAX`, lines in
       order;
     - through `verdicts(…, { timeLimitMs })`, which gains a per-call time limit. The build is in the background, so
       it waits the call's full `PRODUCT_CHECK_CALL_TIMEOUT_MS` rather than a page load's 3 seconds.
  6. **Pick** each line with T1's `pickLine`, then carry over the open run's choices by `todoId`:
     - a skip;
     - a chosen product still among the candidates, with its `chosenBy`;
     - a count the user set;
     - `reviewed`, when the reason and the product are the same.

     (*Built: only while the task names the same item, and a count only while the need is the same; a carried count
     isn't a review. A skip and `reviewed` carry over only to the same purchase (occurrence key), not to a new
     week's list on the same task. See [findings](#from-the-cart-runs-work-t4-2026-12-18). Since T6, a chosen product
     the user has turned down since choosing it isn't carried over; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
  7. **Save** when the document's `buildId` is still this build's (a newer build wins). Set `status:
     "needsApproval"`, the lines, `builtAt`, `pricesAsOf` (the run's `oldestReadAt`) (*built: or an approved lookup's
     read time, if older; see [findings](#from-the-cart-runs-work-t4-2026-12-18)*), `sourceHash`, `expiresAt`, and `failure: null`. A failure depends on what the
     run had:
     - **A rebuild** (the run has lines from an earlier build): the previous lines are kept unchanged, with their
       skips, swaps, counts and offers taken, and the run goes back to `needsApproval` with `failure` set. The review
       shows it as a banner ("Couldn't rebuild: Kroger isn't answering. Try again"), and `open` stays set.
       `expiresAt` isn't touched. (*Built: the week, store and include choice the lines were built with are put back
       too; see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
     - **A first build** (nothing to show): `status: "failed"` with its code, `open` unset and `expiresAt` 7 days
       ahead, so the next build starts a new document. It has no lines, so no candidates or prices outlive it.
- **Review actions** (PATCH), each through T1's `repickLine` and one `findOneAndUpdate` on the line (`arrayFilters`
  by line id, the filter requiring `status: "needsApproval"` and the same `buildId`):
  - `choose`: a UPC among the line's candidates (else 400). `chosenBy` is `offer` for the offer, `default` for the
    default, and `swap` otherwise. A product that misses only the rule's required tags (`ruleUnmet`) may be chosen
    (the spec's "chosen by hand"). One with no price, out of stock, or with no pickup is refused: the cart is pickup
    only.
  - `keepUsual`: back to the default. (*Built: on a line that still needs a look, the offer goes too, so it isn't asked
    again; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
  - `skip: "haveIt"` and `unskip`. (*Built: unskipping a line bought elsewhere puts back the store its item had before;
    see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
  - **The actions that write an item setting** (`buyElsewhere` and `rate`) first read the run and refuse, as the
    other actions would, a run that isn't `needsApproval` (409) or a line that isn't on it (404). Only then does the
    items service check the record limit and write (CLAUDE.md: the limit comes after every other check). A rebuild
    can still start between that read and the line's update. The 409 then says the choice was saved and the list is
    being rebuilt: the setting is what the user asked for, and the next build reads it. (*Built: a rebuild that has
    already finished takes the action on its own line; see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
  - `buyElsewhere: { store }`: saves the item's store through `updateItemSetting`. `limit-reached` is a 409, and
    nothing changes on the line. Then the line is skipped as `elsewhere`. Kroger's own names are refused (400):
    that's not elsewhere. (*Built: the store it had before is kept for unskipping, the line's built store when an
    earlier press already saved this one; see [findings](#from-the-cart-runs-work-t4-2026-12-18).*)
  - `packageCount`: sets the count, `countSetByUser`, and counts as reviewed.
  - `confirm`: marks a `needsReview` line with a product as reviewed.
  - `rate`: saves through T3's service, with the candidate's brand and description (Kroger's text, so T3's rule
    applies: one over its limit is stored as null). Then the line is picked again with the new ratings. A thumbs
    down on the default moves the pick; a thumbs up on a `confirmBrand` pick makes it `approved`. The request carries
    `from: "cart"` for T3's metric.
- **Search** (`/search`) (*built: a term that is the item's own, case and spacing aside, searches as a build does;
  from the user's own words, nothing unapproved is picked then or after, and such a line is `chooseOne`; see
  [findings](#from-the-cart-runs-work-t4-2026-12-18)*): searches the user's term at the store (through the cache) and replaces the line's
  candidates. Relevance is waived, since the user named it, but eligibility isn't. Nothing is auto-picked unless an
  approved product is among them. `searchTerm` is the user's, and a product chosen from it has `chosenBy: "search"`.
- **Worked out on read** (the mapper):
  - `stale`: the eligible Groceries tasks' ids, `updatedAt` and status, and their items' stores, hashed and compared
    with `sourceHash`;
  - `taskActive` per line;
  - `pricesStale`: `pricesAsOf` older than an hour;
  - `estimatedTotal`;
  - `sentBefore`: lines whose occurrence key is on a line of another run of the user's, whose `sendResult` there is
    `added`, `unknown`, `pending` or `queued`, and whose `queuedAt` there is in the last `SENT_BEFORE_DAYS`. The
    runs to look in are found by `sendStartedAt` in the window (a line's `queuedAt` is never later than its run's
    newest `sendStartedAt`), then each line is checked by its own `queuedAt`. That includes a run still `sending`
    and one a restart left `sendStopped` (`interrupted`), neither of which has a `sentAt`. A line there that was
    skipped, rejected or never tried (a send that stopped on `krogerBusy` or `needsRelink` puts its lines back to not
    sent) isn't in the Kroger cart, and doesn't count. `lastSentAt` is the newest counted line's `queuedAt`. T5's 409
    uses the same helper;
  - a stuck `building` run (see the Decisions) is repaired on read, written back with a filter on its `buildId`:
    to `failed: "interrupted"`, or, when it has lines from an earlier build, to `needsApproval` with those lines and
    `failure: "interrupted"`, so its review actions work again;
  - the store, through `getStore`.
- **Tests:**
  - building on the fake: an approved product picked; two half gallons beating the gallon (the fake catalog gains
    "Kroger® 2% Reduced Fat Milk" in "1/2 gal" on sale, appended last); an offer; `newForYou`; `confirmBrand` from a
    bulk-added brand; each review reason;
  - the include toggle; the cap and `leftOut`; carrying over;
  - each refusal (opt-out, no store, no pickup at store 00000002, unlisted, nothing to buy), and that the `onRequest`
    ones don't read the body;
  - interrupted and superseded builds: a build slower than `CART_STUCK_MS` but still beating its heartbeat isn't
    read as interrupted; `POST /` on a stuck build, and with the other `includeOtherStores` mid-build, starts a new
    build whose save wins; a new build deletes earlier `failed` runs;
  - a rebuild that fails (`failNext` on every search) keeps the previous lines and choices, stays open, shows its
    `failure`, and keeps its `expiresAt`, as an interrupted rebuild repaired on read does; a first build that fails is
    `failed`;
  - a list of only `noMatch` lines saves a `needsApproval` run without calling Kroger;
  - `GET /current` returning a failed first build, a run `sending`, and a send a restart left `sendStopped`
    (`interrupted`, no `sentAt`), each ahead of an older sent run (*T7: but a failed build after a recent one; see
    [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23)*);
  - `expiresAt` set by a build, a send and a failed first build;
  - approved lookups finding a product rated under a receipt's PLU or check-digit form (the fake catalog's 13-digit
    UPCs);
  - `notSearched` after `failNext`; a spent budget;
  - the product check settling an ambiguous product (fake model); approved lookups through `getProduct`, and the
    cache test for it;
  - each PATCH action, its 400s and 409s; `choose` refusing an unpriced, out-of-stock or no-pickup product and
    accepting a `ruleUnmet` one; `buyElsewhere` and `rate` on a run that's `building` answering 409 with no item
    setting written, and at the record limit on such a run answering the run's 409, not `limit-reached`;
  - search; delete; `stale` after a task is added or completed;
  - `sentBefore` counting `added`, `unknown`, `pending` and `queued` lines, and not skipped, rejected or never-sent
    ones; counting a run still `sending` and one repaired to `sendStopped` (`interrupted`), neither with a `sentAt`;
  - isolation for every route; the indexes; captured logs; rate limits.

**Done when:** the tests pass; on the fakes, a build turns a generated list into a run whose lines follow every
picking rule, and every review action works through the API.

**Metrics** (for Phase 8): builds by outcome (`needsApproval`, each `failure` code); lines by `pick` and by
`reviewReason`; terms searched, skipped and not searched; approved lookups; product-check pairs sent (already counted
by T10's log line); review actions by kind (`chosenBy`, `skipReason`, `countSetByUser` and `reviewed` are on each
line, so a sent run's choices can be counted after the fact).

## Batch 3 — Send and review

### T5 — Sending to the Kroger cart

> **Built differently in places:** see [T5's findings](#from-the-cart-send-work-t5-2026-12-21), which win where they and this section
> disagree. Chiefly: the failure codes are T1's (`uncertain` for `unconfirmed`, `rateLimited` for `krogerBusy`, plus
> `unavailable` and `interrupted`); a refused send's body carries a `code` and `count`, with a new `sendAgain`; a send
> is also refused for a user who turned Kroger off, for a run not there, building or failed (all before the body is
> read), and while the server is closing (503); a line sent again stays `unknown` until its chunk's call; a first send
> names no lines; a line whose task a newer week's list has reused is left out, as done; a follow-up that confirms
> every `unknown` line, with others still left, settles `interrupted`, not `uncertain`; a second 401 stops as
> `needsRelink` without marking the link; the task's key is a filtered `bulkWrite` that can't put an old week's key
> back, and list generation keeps a key for the same week; a signal's `at` is when its chunk was added; `mark-done`
> takes `{ today }`, is refused before the body is read while sending or before any send, and completes only the
> tasks still standing for the purchase sent; and `--cart-probe` needs `--location <id>`. From the second code review:
> a `sentBefore` refusal is confirmed with `sentBefore: true`, `again` only a `sendAgain` one; a refusal of the request
> or the account (a 403, a 404, or one with no `CART-` code before Kroger has understood an add) stops the send with
> the chunk not sent; a line refused with others goes alone in every later send; a line no cart call can carry is
> `rejected` before the first call; a task with a cart key stands for that key alone; an `unknown` line whose task is
> done leaves nothing to confirm; and the effects sweep clears its mark only while the run is as it read it.

The send, its records, and what follows it, in `modules/cart-runs/sender.ts`.
- **`POST /api/cart-runs/:id/send`** `{ requestId, lineIds?, again? }` → 202 with the run `sending`. (*Built: also
  `sentBefore?`; see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - `onRequest` refusals: no Kroger link (409, code `notLinked`), and `needsRelink` (409, code `needsRelink`).
    (*Built: also Kroger turned off, after the rate limit; then the run: not there (404), the server closing (503),
    or building or failed (409); the body is `{ message, code?, count? }`; see
    [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - Rate limit 10 an hour per user.
  - **First send:** `needsApproval` → `sending`, in one `findOneAndUpdate` on the status, so two tabs or a double
    press can't both send. `sendRequestId` and `sendStartedAt` are saved in that same update. A follow-up send sets
    `sendStartedAt` again when it starts. A retry with the same `requestId` answers the run as it stands.
    A different one while sending is a 409. (*Built: a first send sends every line Send would send, and `lineIds`
    on it is a 400; see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - **Follow-up send** (a run `sendStopped`): `lineIds` names lines whose result is null or `unknown`. An `unknown`
    line needs `again: true`. (*Built: without it, a 409 with code `sendAgain` and the count; see
    [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - **Lines sent:** a selected product; `matched`, or `needsReview` and reviewed; not skipped; the task still active
    (checked now); and no result yet, or named in a follow-up. (*Built: the task must also still stand for the line's
    purchase: one a newer week's list has reused is left out, as done, and so is one a send has given another key;
    see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - A line whose occurrence was sent in another run within `SENT_BEFORE_DAYS` needs `again: true`. Without it the
    answer is 409, code `sentBefore`, with the count. (*Built: it needs `sentBefore: true`, its own confirmation, so
    confirming the `unknown` lines with `again` never skips this; see [findings](#from-the-cart-send-work-t5-2026-12-21).*) "Sent" means T4's helper: a line there whose `sendResult` is
    `added`, `unknown`, `pending` or `queued`, whose `queuedAt` is in the window.
- **At the start of the first send:** each line's chosen product is copied to `selected` (`upc`, `brand`,
  `description`, `size`, current price), and every line's candidates are removed. `open` is unset, so the next build
  starts a new run.
- **At the start of every send**, in the same write that sets `sendStartedAt`: every line the send will send is
  marked `queued`, with `queuedAt` set to that time. (*Built: a line sent again stays `unknown` until its chunk's
  call, with the new `queuedAt`; see [findings](#from-the-cart-send-work-t5-2026-12-21).*) From then on another run's `sentBefore` counts them, even though
  no call has been made for them yet. A line goes from `queued` to `pending` when its chunk's call is about to be
  made. Lines a follow-up doesn't send keep their `queuedAt`, so the first send's lines stay in the window they had.
- **Chunks** of `CART_CHUNK_SIZE`, one at a time, each sent through `withAccessToken`. Before each call, its lines are
  marked `pending` and saved. The quantity is the line's `packageCount` (for a by-weight product, pounds; T1).
  - While the send runs, the run's id is in `app.cartRuns`' in-flight set and its `heartbeatAt` is bumped on the
    timer (see the Decisions), so a long send is never taken for a stuck one.
  - Every write the sender makes filters on `status: "sending"` and its `sendRequestId`. If the run was repaired as
    stuck anyway (another process's sweep, during a deploy), the write matches nothing and the sender stops, rather
    than writing over the repaired state.

  Each `addToCart` outcome:
  - `added`: the chunk's lines are `added`, and their effects follow (below).
  - `unauthorized`: refresh with `forceRefresh` and send the chunk once more. A second `unauthorized`, or
    `needsRelink`, puts the lines back to not sent and stops the run (`needsRelink`).
  - Whenever the run stops, the lines still `queued` go back to not sent (null) in the same write: no call was made
    for them.
  - `rejected` on a single line: the line is `rejected`, with Kroger's code.
  - `rejected` on more than one line depends on `CART_REJECT_ADDS_NOTHING` (see Decided with the owner):
    - **false** (the default until C2 confirms it): Kroger may have added the chunk's good items, so resending them
      could add them again. The chunk's lines are `unknown` (with Kroger's code kept as `rejectCode`), and the send
      goes on with the next chunk, since a 4xx isn't an outage. The run settles as `sendStopped` (`unconfirmed`), and
      the user checks those items in the Kroger cart. (*Built: the code is T1's `uncertain`; see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
    - **true:** split the chunk in halves and send each, recursively, down to single lines. A send makes at most twice
      as many calls as it has lines.
  - `rateLimited`, or a spent budget: the lines go back to not sent and the run stops (`krogerBusy`).
  - `unknown`: the chunk's lines are `unknown` and the run stops (`unconfirmed`). Never retried.
  - (*Built: the codes are T1's, `rateLimited` and `uncertain`; a refresh Kroger didn't answer stops as `unavailable`,
    and a second `unauthorized` leaves the link `linked`; see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - (*Built: a `rejected` answer that refuses the request or the account, not the lines (a 403, a 404, or one with no
    `CART-` code before Kroger has understood an add of the send), stops the send with the chunk not sent; a line
    refused with others goes alone in every later send; and a line whose item no cart call can carry is `rejected`
    before the first call; see [findings](#from-the-cart-send-work-t5-2026-12-21).*)
- **Settling:** `sentToCart` when every line sent is `added` or `rejected` and none is left; else `sendStopped`, with
  its `failure` code. (*Built: a follow-up that leaves an earlier stop's lines keeps that stop's code, unless it was
  `uncertain` and no line is `unknown` now, which settles `interrupted`; an `unknown` line whose task is done or reused
  leaves nothing to confirm; see [findings](#from-the-cart-send-work-t5-2026-12-21). T7: a `needsRelink` isn't kept
  either; see [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23).*) `sentAt` is set, `expiresAt` is 180 days after it, and `estimatedTotal` is the added lines'.
  - A stuck `sending` run (not in this process's in-flight set, and no heartbeat for `CART_STUCK_MS`: the server
    restarted) is repaired on read and by the sweep: `pending` lines become `unknown`, `queued` lines go back to not
    sent, and the run `sendStopped` (`interrupted`). It keeps its `sendStartedAt` and its lines' `queuedAt`, so its
    `unknown` lines still count for `sentBefore` and `GET /current` still finds it. It never settles, so the repair
    sets `expiresAt` itself: 180 days after `sendStartedAt`.
- **Effects** (`effectsPendingSince` set before the first chunk; cleared once every added line's effects are written)
  (*built: a follow-up keeps an earlier send's mark, which only the sweep clears; see [findings](#from-the-cart-send-work-t5-2026-12-21)*):
  - `recordSignal(userId, { source: "cartRunSent", ref: line.id, at: sentAt, occurrenceKey, rawText: title,
    itemKey: baseItemKey, upc, brand, description, quantity })`. (*Built: `at` is when the chunk was added; see
    [findings](#from-the-cart-send-work-t5-2026-12-21).*)
    - `brand` is Kroger's field, else `productBrand`.
    - A description longer than `PURCHASE_DESCRIPTION_MAX_LENGTH` is stored as null, never cut short. (*T3:
      `recordSignal` now does this itself, for the brand too; see [T3's findings](#from-the-product-ratings-work-t3-2026-12-18).*)
    - `quantity` is the line's stored `purchaseQuantity` (`{ numeric, unit }` or null), the same value completing
      its task records. Never the line's `need`, which is in base units and isn't a `PurchaseQuantity`.
  - `cartOccurrenceKey: line.occurrenceKey` on the line's task (one `updateMany` per chunk, filtered on the user),
    written before its signal. (*Built: one `bulkWrite` per chunk, each write filtered on the task still standing for
    that purchase; see [findings](#from-the-cart-send-work-t5-2026-12-21).*) `recordTaskPurchase` uses `todo.cartOccurrenceKey ?? shopping?.occurrenceKey ??
    taskOccurrenceKey(id)`, so a rename between the send and the completion can't split one purchase into two.
  - List generation (`meal-plans/service.ts`) adds `$unset: { cartOccurrenceKey: "" }` to the update that writes a
    new `shopping` onto an existing generated task (see the Decisions). A renamed task (`shopping: null`) is never
    reused by generation, so the rename case keeps its key. (*Built: only a key for another week is unset, in its own
    write filtered on the key; making the same week's list again keeps it; see
    [findings](#from-the-cart-send-work-t5-2026-12-21).*)
  - `markTried(userId, itemKey, selected)` when the product wasn't approved or size-approved when sent.
  - A sweep (`startSweep`, every minute) runs the effects for any run still pending after a minute. It skips a run
    still `sending`: the sender writes those effects itself, and clearing `effectsPendingSince` before its later
    chunks are added would lose their effects if the process then died. A stuck send is repaired first, and then
    swept. Both writes are idempotent. (*Built: it clears the mark only while the run is as it read it; see
    [findings](#from-the-cart-send-work-t5-2026-12-21).*)
- **`POST /api/cart-runs/:id/mark-done`** → `{ completed }`: completes the still-active tasks of the added lines
  through the todos service, so each completion's own effects run. (*Built: `{ today }` in the body; refused, before
  the body is read, while sending or before any send; only tasks still standing for the purchase sent are completed,
  and only those this call completed are counted; see [findings](#from-the-cart-send-work-t5-2026-12-21).*) Its signal lands on the same event, and the
  purchase counts once.
- **`kroger:auth-probe -- --cart-probe`** (for C2): after signing in, it searches the owner's store at run time
  (*built: named with `--location <id>`; see [findings](#from-the-cart-send-work-t5-2026-12-21)*):
  1. three ordinary products in one call;
  2. a by-weight product at quantity 2;
  3. one of the three again;
  4. after the owner empties the cart and presses Enter, two other ordinary products and an invented UPC in one call.

  It prints statuses and counts, never products or UPCs.
- **Tests** (fake user client):
  - every line added, with one ledger event per line from `cartRunSent` on the task's occurrence key; completing a
    task later adds a signal to the same event, not a second event, and so does completing a generated line renamed
    after the send (`shopping: null`);
  - a generated task sent in week 1 and never completed, then reused by week 2's list: its `cartOccurrenceKey` is
    gone, the week 2 build uses week 2's key with no `sentBefore` warning, and sending it makes a second ledger event;
  - the signal's `quantity` equal to the one completing the task records: a generated line's `{ numeric, unit }`,
    and null for a task added by hand;
  - `tried` marked only for products that weren't approved; candidates removed; `open` unset;
  - the same `requestId` answering without sending again; a second send refused without `again`; `sentBefore`;
  - while run A is `sending` (its later chunks still `queued`), a new run B built from the same tasks is refused
    without `again`; so is B after a restart repaired A to `sendStopped` (`interrupted`);
  - `queued` lines back to not sent when a send stops on a rate limit and when a stuck send is repaired; the repair
    setting `expiresAt` from `sendStartedAt`;
  - a follow-up send 10 days after the first: a new run 5 days later is warned about the follow-up's lines only, not
    the first send's, and `lastSentAt` is the follow-up's;
  - an `unknown` chunk stopping the run, with exactly one call for it in the fake's log; a follow-up for the lines
    never sent without `again`, and for `unknown` lines only with it;
  - a rejected single line; a rejected chunk with `CART_REJECT_ADDS_NOTHING` false (its lines `unknown`, exactly one
    call for it, the next chunk still sent, the run `unconfirmed`) and true (split down to its one bad line);
  - `unauthorized` → refresh → sent; `invalidGrant` → `needsRelink` and the lines not sent; a token that won't
    decrypt → `needsRelink`; a rate limit; a spent budget;
  - a task completed after the build left out;
  - stuck and slow sends: a send slower than `CART_STUCK_MS` that keeps its heartbeat isn't repaired, and the effects
    sweep leaves it alone; a send with no heartbeat (a simulated restart) is repaired; a sender whose run was
    repaired under it writes nothing more; the effects sweep after a repair;
  - `mark-done` completing tasks, with the ledger counting each once;
  - isolation; captured logs; the rate limit; the `onRequest` refusals not reading the body.

**Done when:** the tests pass; on the fakes, a built run is sent, its lines recorded as added, rejected or unknown, and
the ledger shows each purchase once.

**Metrics** (for Phase 8): sends by outcome (`sentToCart`, each `sendStopped` code); follow-ups; chunks by outcome;
lines by `sendResult`; Kroger's reject codes (codes only); `mark-done` uses and tasks completed; the time from build to
send. All are on the run, except the time.

### T6 — Build and review screens (frontend; the dry run)

> **Built differently in places:** see [T6's findings](#from-the-build-and-review-screens-work-t6-2026-12-22), which win where they and this section disagree.
> Chiefly: the owner chose the prototype's receipt layout, with ready lines under **In your cart**; a needs-a-look line
> carries **Skip** in its strip, and a plain Skip gives no reason (a new skip reason, `noReason`), with **Have it** for
> "already have it"; Swap offers **Pick this time** for a product turned down or avoided (a server change: T1 and T4
> refused them); a search shows its progress, and a line that leaves its group folds away, held first with a green
> check after a search, a Swap choice or the stepper; the tag notes don't say the rule requires them; the Shopping List
> tab's button shows once the Groceries list has something to buy; and the entry's JS budget went up by 1 kB.
> From the code review: the total is worked out from the lines on screen, not taken from each answer; a line with a
> request out takes only the stepper's presses, and a dialog says so and stays open; a rebuild drops a product turned
> down since it was chosen; and focus goes to the page title when Build, Rebuild, Try again or Discard takes its button
> away.

> **Start with the `ui-feature` skill:** a clickable prototype in `prototype/` with mock data typed from T1's
> contract. It covers the whole flow, including T7's states (connect, sending, success, stopped, the send dialogs), so
> the owner approves it once. It can start in batch 2. Record what the owner chose under Findings; then build T6's part.

- **Entry:**
  - The **Shopping List** tab shows **Build Kroger cart** once the week's list is generated. It's in the Meal planning
    chunk. (*Built: once the Groceries list has something left to buy; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
  - The **Groceries** list's header shows **Build Kroger cart**. It's in the entry chunk, so keep it to a button.
  - With no store chosen, each reads **Choose your Kroger store** and opens Preferences. Each is hidden when Kroger is
    off on the server or for the user.
  - A press builds (`POST /api/cart-runs`, with the screen's `weekOf`) and opens the cart view. (*Built: the press opens
    the view, which builds with Meal planning's week once the current run is known; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
- **The view** (`cart`, "Kroger cart" in `views.ts`, with a nav item while Kroger is on for the user):
  - It's a lazy screen, `KrogerCartView.tsx`, with `useCartRun.ts` and `lib/cartRunsApi.ts` in its chunk.
  - The view opens on `GET /current`. While the run is `building` or `sending`, the hook polls `GET /:id` every
    1.5 s, with the id from the 202 (or from `/current`), as `useMealIdeas` polls. The newest GET wins, and offline it
    asks once.
  - With no run: "Nothing to review. Build a cart from your Groceries list." and the button.
- **Review:**
  - **Header:** the store as Kroger lists it, "Prices as of 3:41 PM", the estimated total with "Kroger's total may
    differ. Digital coupons aren't included.", and counts.
  - **Banners:**
    - stale: "Your Groceries list changed. Rebuild";
    - prices over an hour old: "Prices may have changed. Rebuild";
    - `leftOut`: "12 more items weren't included. A cart takes up to 100.";
    - a failed build, with its reason and Try again;
    - a failed rebuild over the kept lines: "Couldn't rebuild: <reason>. Try again", with the review still usable.
  - **Include items you buy elsewhere:** a switch that rebuilds.
  - **Groups,** each a heading with a count, in T1's `reviewGroup` order.
- **A line:**
  - the task's title and need ("Need 1.5 lb");
  - the product verbatim (brand · description · size), with its price and promo as Kroger returns them, "/lb" for by
    weight, and its sale end;
  - the package count stepper (1–24; `aria-disabled` at each end, no opacity);
  - the surplus note, "New for you", and the tag notes ("Labeled gluten-free, as your rule requires"); (*built: "Labeled
    gluten-free" alone; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22)*)
  - **actions:** **Swap** (a dialog of the candidates, eligible first; one that isn't eligible says why, and avoided
    and rejected ones can still be chosen), **Skip — already have it**, and **Buy elsewhere** (a dialog with the store
    field and the user's stores as suggestions); (*built: **Pick this time** for an avoided or rejected product, and
    **Skip** and **Have it**; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22)*)
  - **rows:**
    - the offer: "Simple Truth Organic® Whole Milk is $0.80 cheaper this week (on sale)", with **Keep usual** and
      **Switch this time**;
    - to rate: "You tried … last time. Keep it?", with 👍 and 👎 (*built: Solar's Like and Dislike icons, with Yes and
      No; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22)*);
    - a brand to confirm: "Is this your usual Meadowbrook?", with 👍 and 👎;
    - needs review: the reason's words, and **Looks right** when a product is selected;
    - no product: a **Search Kroger** field.
- **Focus and announcements:**
  - An action that moves a line to another group keeps focus at the same place in the list, as `BucketBoard` does.
    (*Built: the line folds away where it is, and focus moves on as the fold starts; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
  - Each action is announced with the new total ("Skipped milk. Estimated total $54.20."). (*Built: the total of the
    lines on screen, worked out with `estimatedTotal`, not the answer's; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
  - Dialogs return focus to the button that opened them. (*Built: or on to the next line, when the dialog's action
    folded the opener's line away; see [findings](#from-the-build-and-review-screens-work-t6-2026-12-22).*)
- **Discard cart** deletes the open run, after a confirmation.
- **Offline:** every write is disabled, and the run shown is the last one fetched (no-store, so only while the page is
  open).
- **No Send yet.** T7 adds the footer. Until then the footer says "Sending to Kroger comes next."; remove it in T7.
- **Bundle:** record the entry and the new chunk's sizes before and after.
- **Tests:**
  - the hook: polling, newest wins, offline;
  - each line variant;
  - e2e `e2e/kroger-cart.spec.ts`: a recipe planned with chicken thighs, milk and spaghetti → generate → build →
    review shows the groups; swap a line; skip one; buy one elsewhere (the Groceries task gets the store label, and
    the next build leaves it out); switch to a cheaper option; rate a product;
  - a keyboard-only spec;
  - axe states in `e2e/a11y`: building, a review with every group, stale, prices old, nothing to review, failed, a
    failed rebuild, and the swap and buy-elsewhere dialogs;
  - the contrast test for any new color.

**Done when:** the tests pass; on the fakes, a planned week becomes a reviewed cart in the app, every review action
works by keyboard, and nothing is sent.

**Metrics** (for Phase 8): none beyond T4's: the screen's choices are stored on the lines.

## Batch 4 — Hand-off

### T7 — Connect, send and success screens

> **Built differently in places:** see [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23), which
> win where they and this section disagree. Chiefly: `main.tsx`, not `App.tsx`, reads the return from Kroger, and a
> failed sign-in shows in the error banner; the send dialog says how many were sent before only when every line is
> going, and otherwise the server's refusal asks that, in a second dialog if items need a look too; confirming it
> sends `sentBefore: true`, not `again`; a sent cart offers **Build a new cart**; a stopped run with nothing left to
> confirm or send reads as finished; and what went wrong with a send is said beside its button. From the code review:
> two changes to T5's server code (a follow-up that gets through drops `needsRelink`, and a repaired send's total is
> its added lines') and one to T4's (`GET /current` prefers a recent send to a failed build); nothing else changes the
> cart while a send starts, and no send or second build starts while one is on its way; a sent cart stays sent when a
> task is reopened; a failed build and a discard lead back to the sent cart; and Connect can be pressed again if the
> page never leaves.

Build what T6's approved prototype shows for these states.
- **Preferences, Kroger account** (`KrogerAccountSection.tsx`, beside the store section):
  - "Not connected", with **Connect Kroger**;
  - "Connected on Dec 16", with **Disconnect** (confirmed);
  - "Kroger needs you to sign in again", with **Reconnect Kroger**.

  One line explains what connecting allows: "Chexter adds items to your Kroger cart when you ask. It can't check out
  or see your orders." Hidden when `features.krogerCart` is off or Kroger is off for the user.
- **Connecting:** `POST /api/kroger/connect { returnTo }`, then `window.location.assign(authorizeUrl)`.
  - On return, `App.tsx` reads `?kroger=` and `return=` once, removes them with `history.replaceState`, opens the
    return view (`cart` or `preferences`), and announces the outcome: "Kroger connected." / "You didn't connect
    Kroger." / "Kroger couldn't be connected. Try again." (*T7: `main.tsx` reads them before the first render, as it
    does an invite's token, and passes them to `App`; see
    [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23).*)
  - Kept tiny: it's in the entry chunk.
- **Send** (the review's footer):
  - **Send to Kroger cart (17 items)**. Not connected, it reads **Connect Kroger to send** and connects with
    `returnTo: "cart"`. With `needsRelink`, it reads **Reconnect Kroger**.
  - **Before sending,** one dialog when either applies (*T7: one for each, so two when both do; see
    [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23)*):
    - `needsReview` lines not looked at: "3 items need a look and won't be sent. Send the other 17?";
    - `sentBefore`: "You sent 12 of these on Sunday. Your Kroger cart doesn't sync with Chexter, so sending adds them
      again." The send then carries `again: true`. (*T5 gave this its own confirmation, `sentBefore: true`, and T7
      sends that; see [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23).*)
  - **Sending:** progress ("Adding to your Kroger cart…"), polled.
- **Success** (`sentToCart`):
  - "Added 17 items to your Kroger cart", with our estimated total and Kroger's caveat;
  - rejected lines, each with "Kroger didn't accept this item";
  - **Open Kroger** (`CART_SITE_URL`, `https://www.kroger.com/cart`, checked in C2) and **Mark these done**, which
    marks the added tasks complete and announces how many;
  - the sent lines, read-only.
- **Stopped** (`sendStopped`) (*T5 built these with T1's codes: `uncertain` for `unconfirmed`, `rateLimited` for
  `krogerBusy`, and `unavailable` besides; see [T5's findings](#from-the-cart-send-work-t5-2026-12-21)*):
  - `unconfirmed`: "Kroger didn't confirm these 8 items. Check your Kroger cart before sending them again.", with the
    list, **Send these again** (a dialog: they may already be in the cart, and this adds them again) and **Send the
    rest** for lines never sent.
  - `krogerBusy`: "Kroger is busy. Send the rest later."
  - `needsRelink`: **Reconnect Kroger**, then **Send the rest**.
  - `interrupted`: as `unconfirmed`. (*T5: an `interrupted` run with no `unknown` lines has only lines left to send,
    so show it as a stop with **Send the rest**; see [T5's findings](#from-the-cart-send-work-t5-2026-12-21).*)
- **Tests:**
  - e2e:
    - connect on the fake page with **Allow**, then **Deny**;
    - send → success → Mark these done → the tasks completed in Groceries;
    - build again after sending → the send dialog warns;
    - a list with "Example Unconfirmed Crackers" → stopped with that chunk's items to check → **Send these again**
      after the dialog;
    - tried, then rated: switch to a cheaper option, send, build again, and the line asks "You tried … Keep it?";
  - unit tests for the return from Kroger (each outcome, the query removed, the announcement);
  - axe states: the account section's three states, both send dialogs, sending, success, stopped;
  - a keyboard-only spec.

**Done when:** the tests pass; on the fakes, the whole flow runs by keyboard: connect, review, send, success, mark
done, and recovery from an unconfirmed chunk.

**Metrics** (for Phase 8): from T2 and T5. The screen adds none.

## Batch 5 — Close-out

### T8 — Docs, roadmap, smoke spec

> **Built differently in places:** see [T8's findings](#from-the-close-out-t8-2026-12-24), which win where they and
> this section disagree. Chiefly: nothing from C1, C2, C3 or Kroger is recorded, so no outcome was applied and the
> assumptions are marked as such; the smoke spec also completes a sent item's task and finds one purchase; and the
> brand-swap prefer-rule offer, which Phase 4 left to this phase, is under Deferred.

- **C2's answers**, if in: record them under Findings and apply their outcome (chunk size, the by-weight rule,
  `CART_REJECT_ADDS_NOTHING`, `CART_SITE_URL`). If not, leave the assumptions marked as such.
- **Kroger's reply**, if it has come: record it, and apply any change from
  [Decided with the owner](#decided-with-the-owner-2026-12-16).
- **README:**
  - **Configuration:** `TOKEN_ENC_KEY`, `KROGER_REDIRECT_URI` (now the app's callback), `KROGER_CART_DAILY_BUDGET`.
  - **A "Kroger cart" section:**
    - the flow;
    - how a product is picked, and approvals;
    - what's stored, for how long, and what's removed at send;
    - tokens sealed, and refreshes;
    - sending, and what each result means;
    - the fakes, including the two magic products;
    - the assumptions;
    - where the code is.
  - **Purchase history:** ratings.
  - **Testing, End-to-end tests and Accessibility scan:** the new specs and states.
  - **Deployment:** C1's portal registration, the key per environment, and that the cart sign-in stays off until both
    are set.
- **`e2e/smoke.spec.ts`** gains: build a cart from the list it already generated, send it on the fake, and see the
  success screen.
- **`v2-roadmap.md`:**
  - Phase 7's status, what landed and its departures;
  - the collections table (`cartRuns` with its real indexes, `krogerTokens`, `krogerSignIns`);
  - the env list;
  - Key libraries ("Token crypto": built);
  - open questions 3 and 5;
  - Owner metrics' Kroger line, with which cart counts are kept, now that Kroger's answers are assumed yes.
- **Cart-builder spec:** status, and a pointer here.
- **Deep dive:** C2's answers in "Verified", if run; the Acceptable use section's Phase 7 bullet.
- **This doc:** the status line, the owner's checks, and each Findings item closed with the task that handled it.
- **The production check (C3)** stays recommended; record it here when run.

**Done when:** the docs say what the phase built and how it departed from the roadmap; CI is green.

## Deferred or ruled out

- **Reading, syncing or removing from the Kroger cart:** the API has no read endpoint (deep dive). Sending is
  fire-and-record.
- **Checkout, delivery and pickup slots:** never from the app; the flow ends at Kroger's site.
- **The cart's `modality` field:** the plain payload works (deep dive); not sent.
- **Kroger's banner sites** (Ralphs, King Soopers…) for **Open Kroger**: one link to kroger.com, checked in C2. A link
  per chain (`KROGER_CHAINS`) can follow if a banner's user needs it.
- **Multi-store comparison** (spec, "Multi-store path"): out of scope, and Kroger's policy forbids comparing prices with
  other retailers.
- **Pricing a whole meal idea** ("est. cost/serving", deferred from Phase 6): the package math exists now, but it
  needs a search per ingredient for each idea. Later, if wanted.
- **Stock on an idea card** (deferred from Phase 6): later, on the same footing.
- **Brand swaps feeding learned tastes** (deferred from Phase 6): ruled out. Ratings are the brand memory, per item and
  product. Learned tastes are about recipes (ingredients, proteins, cuisines), and a brand says nothing about what to
  cook.
- **The brand-swap prefer-rule offer** (left to this phase by Phase 4, and by the roadmap's 4c: two swaps to one brand
  offer to save it as a prefer rule). This plan missed it, and nothing built it; found at close-out (T8). A thumbs up
  already makes a product the pick, so an offer would add only the brand's other products. Later, if wanted.
- **The model parsing messy manual amounts** ("a couple lemons, whatever's cheap"; spec, "Where an LLM helps" item 2):
  deferred. `noAmount` puts the line in review, where a count is one press.
- **Merging two lines for one item** (a task added by hand beside a generated one): each task is its own line, as it
  is its own purchase. Revisit if C3 shows duplicates.
- **Key rotation for `TOKEN_ENC_KEY`** (a previous key for decrypting): Phase 8's security work. The ciphertext's
  version prefix leaves room for it.
- **Kroger's Identity API** (which account is connected): not requested. It needs another scope, and the policy forbids
  using the profile id to map or store data about the customer.
- **A scheduled or recurring cart:** ruled out. The policy forbids adding items without the customer's explicit
  request.

## Open questions

Each has a recommended answer that the plan assumes. None blocked a task. How each stood at close-out (T8, 2026-12-24)
is in italics.

1. **Items per cart call.** Recommended: 25 (`CART_CHUNK_SIZE`), assumed accepted. C2 checks three in one call; a
   failure lowers it. *Open until C2.*
2. **`quantity` for items sold by weight.** Recommended: whole pounds of a "1 lb" item, assumed. C2 checks it; the
   fallback is `needsReview` (`byWeight`) and not sent. *Open until C2.*
3. **Surplus and offer thresholds** (T1's constants). Recommended: as listed. Tune from C3's run. *Open until
   C3.*
4. **The review as a view or a dialog.** Recommended: a view with its own nav item, since a run can be returned to
   until it's sent. T6's prototype settles it. *Settled 2026-12-22 (T6): a view, with its own nav item.*
5. **How long runs are kept.** Recommended: 180 days, with candidates removed at send. Phase 8's metrics read sent
   runs' codes. *Built as recommended.*
6. **Lines a run takes.** Recommended: 100, by the Groceries list's order, with the rest counted and shown. *Built as
   recommended.*
7. **The "sent before" window.** Recommended: 14 days, longer than a week's plan, shorter than a month of reorders. *Built as
   recommended.*
8. **Kroger's answers.** Assumed yes to all, by the owner on 2026-12-16
   ([Decided with the owner](#decided-with-the-owner-2026-12-16)). *Still assumed: no reply is recorded.*
9. **Whether a refused cart call adds nothing.** Recommended: don't assume it (`CART_REJECT_ADDS_NOTHING` false), so
   a refused chunk of several lines is `unknown` and the user checks it. C2's step 4 settles it; true lets the sender
   split the chunk to find its bad line. *Open until C2.*

## Findings

Each task adds its own section here ("From the … work (Tn, date)"), as in Phases 4–6:
- what it found for later tasks, with their numbers;
- where the build differs from this doc;
- under "Metrics", the events Phase 8 should count (counts and codes only, never a product, item, term or UPC).

Each departure is also linked from the task's own section: a note under its heading naming the departures and linking
its section here, and a mark on any bullet the build contradicts, so no one builds on the task's text alone.

### From the cart picking work (T1, 2026-12-17)

- **Built as planned:** `@todo-app/shared/package-math`, `@todo-app/shared/cart-picking` and
  `@todo-app/shared/cart-runs`, declared in the package's exports, with a table of cases for each, and `upcKeys` (with
  `sameUpc`) in `purchases.ts`. Only the tests import the new modules; the relevance table's fixes below are the one
  change to live behavior.
- **Where it differs from this doc, or adds to it:**
  - **A `Need` is one shape:** `{ family, amount, unit, quantity }`. `amount` is in the family's base unit (ounces,
    fluid ounces, items) or packages; `unit` and `quantity` are the amount as the line wrote it, with the unit's short
    name ("lb", "fl oz", "bag", "" for a count), which the surplus note needs. `cartNeedSchema` reads it, and a test
    checks the two agree.
  - **`needAmount`** also reads count words (each, whole, large, medium, small, piece, ear, and dozen as 12) and more
    parts not sold alone (sprig, leaf, stick, pinch, dash, handful). A unit it doesn't know is null, so the line asks
    for a count. **`manualNeed`** reads the notes' first line, and "a couple", "a few", "some" and the like are no
    amount. In a title, "N pack" or "N pk" is the product's own size, a count ("24 pack water" is 24, met by one
    24-pack), while "2 packs" stays two packages. A number followed by a word that makes it part of the name
    (`TITLE_NAME_WORDS`: grain, percent, calorie, cheese, spice, bean, layer, minute, seed, ply and a few more) is no
    amount, so "7 grain bread" and "2 percent milk" aren't counts of 7 and 2. **`parseProductSize`** takes a leading
    "~", more package words after the amount (tub, pouch, tray, clamshell, container), and "dozen" as 12 items
    (`SIZE_COUNT_UNITS` is a table of how many items each unit is).
  - **`packageFit(need, size, count?)`**: `count` works out the fit for a count the user set, and the result says when
    the count was `capped`. A size it can't read is `ambiguous`. A need in packages is that many packages even for a
    product sold by weight.
  - **`describeSurplus(need, fit)`** takes no size: the fit carries what it needs. A surplus that rounds away at two
    places (454 g for a pound) is null, not "Buying 1 lb for 1 lb".
  - **More named helpers:** `isPerishable`, `hasSmallSurplus`, `isLargeSurplus`, `isPromoCurrent`, and
    `SURPLUS_SMALL_SHARE_PERISHABLE` and `LARGE_SURPLUS_FACTOR_PERISHABLE` as constants of their own.
  - **`productLineKey`** also removes sizes with no number ("Half Gallon", "Gallon", "Quart", "Pint") and package
    phrases ("Family Pack", "Value Pack", "Family Size", "Party Size", "Jumbo Pack"), and the brand the description
    leads with. Without the first, a gallon titled "… Milk Gallon" and a half gallon titled "… Milk Half Gallon" would
    be two products. "Dozen" and "N dozen" are removed too, so a dozen eggs and 18 of the same are siblings.
  - **`pickLine` takes `timezone`** (the store's, from `getStore`; null leaves `promoEndsDay` out) and `showSavings`
    (default `SHOW_SAVINGS`). `sameItem` takes a product id.
  - **Costs per base unit compare only within one size family:** the need's, when it's a weight, volume or count;
    with a need in packages or none, the family every option shares, else only line costs compare. Dollars an ounce
    never beat dollars an item, so a 2 lb bag of lemons never wins "3 lemons" over lemons by the each.
  - **The default pick and new for you rank what fits first:** options whose units compare with the need before
    those that don't (`ambiguous`), then options that cover it before those capped short of it, then a small surplus,
    then price. Without a small surplus, the one nearest the need wins. New for you applies these within prefer and
    tier, so a line with nothing approved doesn't default to a 5 lb bag for a 1 lb need when a 1 lb bag is there.
  - **The cheaper option** is never a product whose units don't compare with the need, nor one whose size is in a
    different family from the default's (a 2 lb bag against a 6-count), nor one that's capped. A default whose units
    don't compare with the need, or that's capped, gets no offer: its line cost isn't for the need. Where a cost per
    base unit can't be worked out (a size it can't read), the 10% applies to the line's cost.
  - **No pick:** an unpriced product counts as `unavailable`, and its label says so. **A pick that needs review:**
    `byWeight` comes first, and only while `BY_WEIGHT_QUANTITY_IS_POUNDS` is false. A new reason, `capped`, comes
    before `largeSurplus`: the need takes more than `CART_PACKAGE_COUNT_MAX` packages, so the line buys less.
    `hasSmallSurplus` is false for a capped fit.
  - **Candidates:** ineligible ones are ordered by reason (`ruleUnmet`, `unpriced`, `noPickup`, `outOfStock`), so the
    eight kept give a repick the same no-pick reason. The user's choice is kept among the first.
  - **`repickLine(line, change, context)`** takes the item's data (`PickContext`: ratings, history, rule, need), since
    a rating or a rule moves the pick. Every line action is a `LineChange`: `refresh`, `choose`, `count`, `confirm`,
    `keepUsual`, `skip`, `unskip` and `search`. A rating is T4 writing it, then `refresh` with the new ratings; buy
    elsewhere is T4 saving the store, then `skip` with `elsewhere`. A choice that isn't a candidate returns the line
    unchanged, so T4 checks it first with `findCandidate` and refuses it. A product moved by a repick, not by the user,
    clears `reviewed`. And:
    - **Who may be chosen:** `isChoosable` says a candidate can be sent (in stock, with pickup and a price) and isn't
      rejected or avoided. `choose` ignores any other, so T4 refuses it too. A product missing a required tag can be
      chosen: otherwise a user with an organic rule could never buy milk at a store with no organic milk. To choose a
      rejected product, the user rates it up first.
    - **A user's choice is dropped** when a later rating rejects it or a rule avoids it, back to the default.
      `keepUsual` drops it on purpose: keep usual after taking the offer goes back to the usual.
    - **A count the user set stays while the size does.** A swap, keep usual or repick to a product of another size
      works out that product's own count.
    - **`choose` and `keepUsual` review the line only when its product needs no look.** A swap to a 5 lb pack for a
      1 lb need is `largeSurplus`, unreviewed, until the user confirms it. Keep usual on a `noAmount` or `largeSurplus`
      line answers the offer but leaves the amount to confirm. Either keeps an earlier review when the product doesn't
      change.
    - **A refused choice is judged by the item's data now.** `choose` annotates the stored candidate afresh before
      `isChoosable`, so a product avoided or rated down since the line was built is refused, and the line comes back
      as the same object. T4's own check on the stored candidate can be stale, so it treats `result === line` as
      refused too.
    - **`capped` survives a repick.** Unless the user set the count, the line keeps the picker's own fit; a fixed
      count of 24 can't tell it's short of the need.
    - **`notSearched` stays until a search.** T4 sets it with no candidates; only `search` brings new ones, so no
      other change turns it into `noMatch`.
    - **No offer once the user's own choice stands** (a swap, the offer taken, a search result): the offer and its
      saving are against the default, which isn't in the cart. Keep usual brings it back, answered.
    - **No clock:** `PickContext` has no `now`, and a candidate keeps the price its build worked out. A promo that ends
      before Send isn't noticed by a repick; T4 searches again (see below).
  - **More exports:** `lineFromPick` (a new line from its task and its pick), `findCandidate`, `isChoosable`,
    `selectedCandidate`, `wouldSend` (the lines Send sends when no lines are named), `REVIEW_GROUPS`,
    `UNSENDABLE_REVIEW_REASONS` and `TITLE_NAME_WORDS`.
  - **`reviewGroup`:** a line with no product stays `needsReview` even once confirmed; a product to rate is a
    `question` until it's rated, and an offer or a brand to confirm until the line is reviewed.
  - **A by-weight line is never sent while `BY_WEIGHT_QUANTITY_IS_POUNDS` is false**, even once confirmed:
    `UNSENDABLE_REVIEW_REASONS` holds `byWeight`, `wouldSend` refuses it and `reviewGroup` keeps it in `needsReview`.
    Its label tells the user to add it in the Kroger app. While the constant is true, the reason never comes up.
  - **The contract:** `CART_REASON_LABELS` is one table by kind (`review`, `unavailable`, `skip`, `failure`), read
    through `cartLabel(kind, code)`, which says `CART_UNKNOWN_LABEL` for a code a newer server wrote. The words are a
    first draft for T6's prototype to settle. `CART_FAILURES` starts as `unavailable`, `rateLimited`, `budget`,
    `storeGone`, `interrupted`, `needsRelink` and `uncertain`; T4 and T5 add what they need. Also:
    `cartRunResponseSchema` and `currentCartRunResponseSchema`, `CART_RUN_LINES_MAX` and `CART_LINE_ID_MAX_LENGTH`.
    A candidate's `tags` are plain strings too, `needText` and `builtAt` may be null, and `estimatedTotal` is 0 with
    nothing to send.
  - **`upcKeys`:** a 12- or 14-digit code with a valid check digit has one key, the code without it, zero-padded; not
    also the code padded whole, as planned. Padded with its check digit, "012345678905" reads as "0012345678905",
    another product's Kroger code, which ratings and history would then make look rated or bought. A 14-digit code
    without a valid check digit drops a leading zero; with neither, or a longer code, it keys as itself, so it still
    matches its own copy (and never a 13-digit code). Spaces around a code are ignored. What this gives up: a
    12-digit code that is a Kroger code missing its leading zero, and happens to end in a valid check digit, no
    longer matches. T3 checks the receipt form (below).
  - **The relevance table** gains 35 rows for the cart's items. Fixed narrowly where the matcher failed:
    - `DISTINCT_ITEMS` adds chocolate, strawberry, almond, oat, soy, coconut, condensed and evaporated milk, which
      aren't milk, and bread crumb, which isn't bread. It works either way round, so "chocolate" doesn't match
      chocolate milk, nor "almond" almond milk, nor "coconut" coconut milk.
    - `PRODUCT_NAME_TAILS` adds "block" (a cheese or tofu block), "double roll" and "mega roll" (paper towels).
      Never "roll" alone, which would make a dinner roll "dinner".
    - The item map types "butter stick" as butter, "creamer" as cream and "candy bar" as a snack.
    - **This changes live behavior** in these places:
      - A tofu product titled "… Block" now has tofu as its item, so a sale on it can mark a recipe's tofu.
      - "milk" no longer matches the milks above, nor "coconut" coconut milk, for recipe deals as for the cart.
      - The new types feed the purchase ledger's item type and the type rules (`effectiveRule`). Creamer now shows
        as Cream in purchase history and takes the user's Cream rule: a Cream rule requiring organic makes every
        non-organic creamer `ruleUnmet` on the cart. Butter sticks take the Butter rule, and candy bars the Snack rule.
        The owner confirmed this (2026-12-17): creamer follows Cream rules. A user who wants it ruled apart can give
        creamer a type of its own.
      - The other fixes are to types that aren't main ingredients, so recipe deals don't change.
    - No `ambiguous` rows were added, so the product check's eval set is unchanged and `llm:eval` wasn't run.
  - **Not fixed:** the matcher needs an item's words together, so "greek yogurt" doesn't match "Greek Nonfat Plain
    Yogurt". A rating or a purchase makes such a product relevant anyway; C3 will show whether it matters.
    **Still open (T8):** C3 hasn't run.
- **For later tasks:**
  - **T3:** `RatingLike` in `cart-picking.ts` is the shape picking reads. T3's `productRatingSchema` must fit it, and
    can replace it. `updatedAt` is compared as an ISO string. When T3 checks a real receipt's code form, it also
    checks whether a 12-digit code with a valid check digit can be a Kroger code missing its leading zero; if so,
    `upcKeys` needs the code's source (as for 13 digits) rather than its old second key. **Closed by T3.**
  - **T4:** build each line with `pickLine` and `lineFromPick`, passing the store's `timezone`. Refuse a `choose` that
    `findCandidate` doesn't find, whose candidate isn't `isChoosable`, or that `repickLine` returns as the same line
    (refused by a rating or rule newer than the stored candidate). Carrying a rebuilt line's choices over isn't here:
    T4 applies the previous line's choices to the new one with `repickLine` (`choose`, `count`, `skip`). Phase 5's
    `ingredientDeals` now compares a user's usual products through `upcKeys` too (switched in T1), so the deals screen
    and the cart agree on what's usual. A repick keeps each candidate's built price, so T4 should count a run's prices
    stale once a candidate's `promoEndsDay` has passed, as well as after `pricesStale`'s age. **Closed by T4.**
  - **T5:** `wouldSend` is "the lines Send would send"; `estimatedTotal` sums them. A send that names lines must
    refuse a `byWeight` one too (`UNSENDABLE_REVIEW_REASONS`). **Closed by T5.**
  - **T6:** group lines with `reviewGroup` in `REVIEW_GROUPS` order, and take the words from `cartLabel`. **Closed by
    T6.**
- **Metrics** (for Phase 8): none here, as planned.

### From the Kroger sign-in work (T2, 2026-12-17)

- **Built as planned:** `TOKEN_ENC_KEY`, `KROGER_REDIRECT_URI` and `KROGER_CART_DAILY_BUDGET` in `env.ts` and
  `.env.example`; the token cipher (`lib/token-cipher.ts`); `krogerTokens` and `krogerSignIns` with their indexes;
  `cart` in `krogerUsage`; the user client (`user-client.ts`, `user-real.ts`, `user-fake.ts`) with the two magic
  products appended last (UPCs 0000000000060 and 0000000000061); the connection service
  (`modules/kroger/connection.ts`); the routes (`connection-routes.ts`); and `features.krogerCart`. On the fake a user
  can connect, refresh and disconnect through the API. Nothing sends a cart.
- **Where it differs from this doc, or adds to it:**
  - **Token calls are counted and never refused** (by the usage counter), so `KrogerAuthError` has no `budget` kind
    and only `cart` calls are refused past their budget. Phase 5 decided the token is never refused
    (`kroger.usage.test.ts`, "never refuses the token"), since every other call needs one. A budget on `token` would
    let users' refreshes lock the app's own token out of product search. A user's token calls are bounded anyway: by
    connect's limit (10 an hour) and, from T5, by the send limit.
  - **The settings live in `config/kroger-cart.ts`** (`krogerCartSettings`, `redirectUriProblem`,
    `KROGER_CALLBACK_PATH`). The callback rule also refuses a query, a fragment or credentials in the URL: the
    callback adds its own query, and OAuth forbids a fragment. Warnings name the setting and the rule, never the
    value. `buildApp` takes `krogerUser` and `krogerCart` (the key and callback) as test seams. With a `krogerUser`
    given and no `krogerCart`, it makes a random key and uses `FRONTEND_ORIGIN`'s callback, as fake mode does.
  - **The callback must also be in normal form and on `FRONTEND_ORIGIN`'s host** (added after code review):
    - Normal form is its origin and path exactly as the URL parser writes them: no trailing `?` or `#`, dot segment,
      default port, capitals in the host or surrounding spaces. The raw value is what Kroger receives and compares
      with the registered one, and the parser forgives what that comparison may not.
    - The session cookie is host-only (`__Host-` in production), so a callback on another host never receives it and
      every sign-in would end `noSession`. Only the hostname is compared, since a cookie ignores the port:
      development's `localhost:3001` callback serves the app on `localhost:5173`. `localhost` and `127.0.0.1` are
      different hosts.
    - Either problem turns `real` mode's sign-in off with a warning, and `fake` mode ignores the value with one, as
      the rest of the rule does.
  - **`fake` mode ignores `TOKEN_ENC_KEY`** and always makes a key for the process, with no warning (added after code
    review). The fake keeps its tokens in memory, so a link sealed under a lasting key would still open after a
    restart, read `linked`, and fail on first use (unauthorized, then `invalidGrant`, then `needsRelink`). Under the
    process's own key it reads `needsRelink` at once. `e2e/env.ts` sets no key.
  - **`createKrogerUserClient` is in the adapter's `index.ts`**, beside `createKrogerClient`, not in
    `user-client.ts`, so the three user-client files don't import one another in a circle.
  - **The app decorates two things:** `app.krogerUser` (the user client) and `app.krogerConnections` (the service).
    Both are null while the cart sign-in is off. The session's `krogerCart` is `app.krogerConnections !== null`.
  - **The contract is a subpath of its own,** `@todo-app/shared/kroger-connection`: `connectKrogerRequestSchema`
    (strict, `returnTo` only), `connectKrogerResponseSchema`, `krogerConnectionResponseSchema` (`status` read as a
    plain string, `linkedAt` an ISO time or null), `KROGER_RETURN_TO`, `KROGER_SIGN_IN_OUTCOMES`,
    `KROGER_CONNECTION_STATUSES`, and the redirect's query names (`KROGER_OUTCOME_PARAM`, `KROGER_RETURN_PARAM`).
  - **`withAccessToken(userId, fn, { forceRefresh, log })`** throws `KrogerLinkError` with kind `notLinked` (no
    record: never connected, or disconnected mid-send), `needsRelink` or `unavailable`. `fn`'s own errors pass
    through. It takes no abort signal: a refresh, once started, runs to the end and is saved, since stopping it
    midway could spend the refresh token without keeping its replacement.
  - **Races with another process,** beyond the lock and the compare-and-swap:
    - A refresh Kroger answers with `invalid_grant` marks the link `needsRelink` only while the stored refresh token
      is still the one it sent. If another process has saved new tokens since (its refresh spent this one), the mark
      matches nothing and the tokens are read again.
    - Before that mark it waits up to `REFRESH_RACE_GRACE_MS` (2 seconds), reading the stored refresh token every
      100 ms, for another process whose refresh Kroger answered first but whose save hasn't landed yet (added after
      code review). Without the wait, the loser threw `needsRelink` and logged a relink for a link that was `linked`
      again a moment later. Only a link that really needs signing in again pays the wait, and the in-process lock is
      held through it. `buildApp({ krogerRefreshGraceMs })` and the service's `refreshGraceMs` are its test seams.
    - A refresh's save compares the refresh token alone, not the status. So a link another process has just marked
      `needsRelink` (its own refresh lost to this one at Kroger) is set back to `linked` with the good tokens.
  - **Token answers:** a refresh whose 200 leaves out `refresh_token` keeps the one sent; an exchange without one is
    `unavailable`. A 429 from the token endpoint is `unavailable`. The OAuth `error` code is logged only when it looks
    like one (`[a-z_]`); anything else is logged as `other`.
  - **Cart answers:** any 2xx is `added`, not only 204. Redirects aren't followed, and a 3xx is `unknown` (`server`).
    Kroger's code is kept only when it has a code's shape (`CART-2216`); free text is never kept. A 4xx whose body
    fails to arrive is still `rejected`, with no code. `addToCart` throws only when nothing was sent: malformed
    items (none, a UPC that isn't digits, a quantity that isn't a whole number of 1 or more), a usage counter that
    failed, or a caller that aborted before the call. A caller's abort during the call is `unknown` (`network`).
  - **The fake's unconfirmed crackers** add the call's items to the fake cart and then answer `unknown` (a timeout):
    the answer was lost, which is what the warning before "Send these again" is about. The refused soda adds nothing,
    as planned. `fake.cartOf(token)` reads a sign-in's cart by any token it has had; `fake.issued` lists every token
    pair given out; `fake.beforeReply` lets a test act between a call's effect and its answer.
  - **The fake stays bounded on a long-running server** (added after code review). A used code, and the sign-in it
    finished, are forgotten; a started sign-in or code older than `KROGER_SIGN_IN_MAX_AGE_MS` is too. It keeps at most
    `FAKE_SIGN_INS_MAX` (1,000) finished sign-ins, dropping the oldest. The app builds it with `keepHistory: false`,
    which keeps no `calls` or `issued` and only each sign-in's current tokens; tests keep the default, `true`.
  - **The fake sign-in page** is in the callback's plugin, so it needs no session, as Kroger's own page doesn't. It's
    served on the callback's origin, has one line saying it isn't Kroger besides its two links, and answers 404 for a
    state the fake never started.
  - **The callback** reads `code`, `state` and `error` only as single strings of at most 2,048 characters. A callback
    that finds no pending sign-in of its own returns to `preferences`. A pending sign-in sealed under another key (a
    fake-mode restart) fails without calling Kroger. An unexpected error (a database write) is logged and still
    redirects, as `failed`. Added after code review:
    - It fails as `optedOut`, before spending the code, for a user who has turned Kroger off since pressing Connect
      (in another tab, or while on Kroger's page). Connect's own refusal can't catch that.
    - It's registered with `exposeHeadRoute: false`. Fastify would otherwise give it a HEAD route running the same
      handler, and a HEAD with the user's cookie (a link checker, a prefetch) would use the sign-in up and link the
      account, leaving the browser's GET to land as `failed`.
  - **Disconnect also deletes the user's pending sign-in** (added after code review), so a callback still on its way
    after the user pressed Disconnect finds none and links nothing.
  - **`getConnection`** gives `linkedAt` for a `needsRelink` link too; it's null only with no link.
  - **README:** the three settings are in its Configuration table, and the adapter paragraph no longer calls
    `KROGER_REDIRECT_URI` unused. T8 still writes the "Kroger cart" section and checks these rows. **Closed by T8.**
  - **Tests pin** `TOKEN_ENC_KEY` and `KROGER_REDIRECT_URI` blank (`vitest.config.ts`), so a developer's `.env` can't
    hand a test its key or callback. `e2e/env.ts` sets no key, since `fake` mode ignores it.
- **Bundle:** the entry's JS went from 128.35 kB to 128.37 kB of its 129 kB budget (`features.krogerCart` in the
  session schema). Its CSS is unchanged at 7.01 kB.
- **For later tasks:**
  - **T5:** send each chunk as `app.krogerConnections.withAccessToken(userId, (token) =>
    app.krogerUser.addToCart(token, items, signal))`, and after `unauthorized` once more with `{ forceRefresh: true }`.
    `KrogerLinkError` `needsRelink` and `notLinked` both stop the send as `needsRelink` (nothing was sent). An
    `unavailable` refresh sent nothing either, so its lines go back to not sent. `addToCart` throwing also means
    nothing was sent. A spent cart budget is `rateLimited` with `retryAfterMs: null`. The send route's `onRequest`
    refusal can call `getConnection`, which marks a link whose tokens don't open as `needsRelink`. On the fake,
    `fake.cartOf(token)` shows what a send added, and a chunk holding `FAKE_REFUSED_UPC` adds none of its items, so
    `CART_REJECT_ADDS_NOTHING` can be tested both ways. `--cart-probe` goes on the existing `kroger:auth-probe`,
    which already reads `KROGER_REDIRECT_URI`. **Closed by T5.**
  - **T7:** the shapes are in `@todo-app/shared/kroger-connection`. Reading `?kroger=` and `return=` happens in the
    entry chunk, and that module builds zod schemas when it loads. So the entry should take only the constants:
    move them to a module of their own, or compare against the literal strings. POST `/connect` answers 429 past 10
    an hour and 409 with `KROGER_TURNED_OFF_MESSAGE`. The fake page's links read "Allow" and "Deny". **Closed by T7**
    (`krogerReturn.ts`).
  - **T8:** the deep dive still names the probe's old `http://localhost:3001/kroger/callback` as "ours". It's
    history now: the app's callback is `/api/kroger/callback` (C1). **Closed by T8.**
- **Metrics** (for Phase 8): each a log line naming its outcome, with no code, state, verifier or token:
  - "Kroger sign-in started" (`returnTo`);
  - "Kroger sign-in finished" (`outcome`: `linked`, `declined` or `failed`). Its `reason` is one of `linked`,
    `kroger` (an error from Kroger's page, `access_denied` included), `noSession`, `noState`, `unknownState`,
    `expired`, `optedOut`, `noCode`, `undecryptable`, `invalidGrant` or `unavailable`;
  - "Kroger token refresh" (`outcome`: `refreshed`, `lostRace`, `invalidGrant` or `unavailable`);
  - "Kroger link needs relink" (`reason`: `invalidGrant` or `undecryptable`), once per link;
  - "Kroger disconnected" (`outcome`: `disconnected` or `notLinked`);
  - "Kroger refused the app's token request; check its configuration" (error level: `status`, `error`);
  - the day's `token` and `cart` calls, in `krogerUsage`.

### From the product ratings work (T3, 2026-12-18)

- **Built as planned:** `productRatingSchema`, `itemSettingSchema.products` (defaulted to `[]`),
  `ITEM_PRODUCT_RATINGS_MAX` and `updateItemSettingRequestSchema.productRating` in `item-settings.ts`; the ratings
  service (`items/ratings.ts`: `rateProduct`, `markTried`, `ratingsFor`, the merge's copies), re-exported from
  `items/service.ts`; and the **Products** section in an item's details on Purchase history
  (`PurchaseProducts.tsx`). A product can be approved, rejected and cleared there.
- **Where it differs from this doc, or adds to it:**
  - **The receipt's code form is settled** (T1's question), by the owner on 2026-12-18: a paper receipt prints no
    codes, and an order receipt's "UPC:" lines always show 13 digits. A 12-digit code that is Kroger's with a leading
    zero dropped doesn't come from a receipt, so `upcKeys` stays as it is.
  - **The length rule is `savedProductWords`** (`purchases.ts`): a brand over 60 characters or a description over
    240 is saved as null, never cut short, and so is empty text. `recordSignal` had no such rule, so the owner
    decided (2026-12-18) that it applies `savedProductWords` too, to every signal. No input path exceeds the limits
    today, so nothing changes now. **T5** needn't apply it in the sender, and the brand is covered as well.
  - **The limits live in `item-settings.ts`** (`PRODUCT_BRAND_MAX_LENGTH`, `PRODUCT_DESCRIPTION_MAX_LENGTH`), and
    `purchases.ts`'s names alias them. `purchases.ts` imports `item-settings.ts`, so the reverse would be a cycle, and
    would pull the ledger's schemas into the entry chunk.
  - **Codes are matched in queries with `upcForms(code)`** (beside `upcKeys`): every code of up to 14 digits that
    shares the code's key, the code itself first. A pipeline update can't run `upcKeys`, so a rating removes or finds
    the product's entry with `$in` on these. A seeded test checks it holds exactly the codes `sameUpc` matches.
  - **`productRating` comes alone.** A request with it and any other field is a 400 ("Rate a product with no other
    change"): the rating is saved under the key after merges, the other fields under the key itself. Its brand and
    description are trimmed and held to the limits (a 400 over them): only Purchase history sends this request, with
    words already stored. Kroger's words reach `rateProduct` through T4's line action, which saves them by the rule.
  - **`from`** is `purchaseHistory` or `cart`, optional (left out, `purchaseHistory`). It's only for the log line.
  - **Taking a merge back removes its copies** (decided with the owner, 2026-12-18). Each copied entry carries
    `copiedFrom` (the merging item; never sent to the client). Taking the merge back (`mergeInto: null`), or pointing
    it at another item, pulls those entries from the old target. A product rated on the target since has an entry of
    its own and stays. The source keeps its own ratings throughout, so nothing needs restoring. Without this, Undo on
    a suggested combine would leave the target approving the other item's products, and T4 would look them up and
    pick them. The copy is a read and a compare-and-swap on the target's list, retried, not one pipeline; merges are
    rare. If the process dies between saving the merge and copying, the target lacks the copies (no sweep); the source
    still has them. The same if every try loses its race to other writes: the merge request still succeeds, finishes
    its rebuild, and logs a warning. The source then keeps the copies it holds from items merged into it (see chained
    merges), so saving its merge again copies them; once its merge is taken back or pointed elsewhere they're dropped,
    since those items are merged into the old target, not into it. A merge change answers the source's setting as it
    is once the copies are settled.
  - **A copy that gave way comes back** (from the second code review). When two items merged into one target rated a
    product, the first copy is kept and the second gives way. Taking back the first item's merge copies, for each
    product it removes, the newest own rating among the items still merged into the target, so the target doesn't
    lose a rating one of them still holds.
  - **Chained merges keep each copy's origin** (from the code review). Merges stay one hop, so merging B into C moves
    an item A already merged into B over to C. A copy B holds from A keeps `copiedFrom: A` on C, and B's copies are
    removed from B, which keeps only its own. Taking A's merge back then removes A's copies from C, and taking B's
    back removes only B's.
  - **A merged item's decision replaces a `tried` mark on the target** (from the code review). The target's own
    rating still wins over a copy, except a `tried` mark, which a send made, not the user. If the merge is taken
    back, the copy goes and the `tried` mark doesn't come back: the product is offered, unrated, as before it was
    tried. A copy from the same item also replaces that item's older copy.
  - **A rating saved during a merge lands on the target** (from the code reviews). A rating or a tried mark resolves
    the key, then writes only while that item isn't merged (`mergeInto` isn't a non-empty string). The merge saves
    `mergeInto` and reads the source's ratings in one write, so either the merge reads the rating and copies it, or
    the rating's write finds the item merged and starts again from the item it's merged into, limit check and all.
    Nothing is written where no merge would copy it, a rating is never refused once written, and it replaces the
    target's entry as the user's own, as if the merge came first. The first review's fix copied it from the source
    after the fact instead, which could refuse a rating already saved, or lose it to the target's own entry.
  - **A rating through a merged item is the target's own** (kept, from the second code review). Purchase history shows
    a merged item's row with the target's ratings, so a thumb pressed there rates the combined item, and the rating
    stays on the target if the merge is taken back. Saving it on the source too, as a copy, would make a rating taken
    back there ambiguous between the two items.
  - **The settings limit:** a merge whose source has ratings counts the target's setting when it would make one, as a
    merge carrying a store already did. `markTried` isn't refused by the limit, even when it makes the setting: it's
    part of recording a purchase (Decisions, "Ledger effects"). It ignores a code that isn't 1–14 digits. CLAUDE.md's
    rule on record limits now says the app's own records of what already happened are never refused, as
    `lib/user-limits.ts` did.
  - **The metric is logged by `rateProduct`** (from the code review), given a log, and only for a rating it saved:
    taking back a rating that isn't there writes nothing and logs nothing. `PATCH /api/items` passes `request.log`
    through `updateItemSetting`.
  - **A malformed stored entry is left out on read** (`storedProducts`), and a `products` that isn't a list reads as
    empty, so a bad entry never hides the item's store, name or merge. A rewrite (a rating, a merge) drops it.
  - **`markTried` writes nothing at all** when the product has an entry, or when every entry is a decision: not even
    the setting's `updatedAt` moves.
  - **`RatingLike`** in `cart-picking.ts` is now `ProductRating`.
  - **Purchase history:**
    - Approved and rejected products show a status line too ("Picked for your cart.", "Never picked for your
      cart."), so a pressed thumb doesn't rest on its fill alone. A tried one reads as planned.
    - A product with no description shows its brand; with neither, "Product code …".
    - The section is left out for an item with no products.
    - A press shows at once and is sent once while it's in flight. A failed save goes back and reports. A successful
      one clears the error banner and reloads the settings, so other screens have it. One product bought under two
      codes (a receipt's and Kroger's) is two rows with one rating, so a press on either shows and locks both.
    - An item merged into another shows that item's ratings (`followMerges`, as its store does), since that's where
      they're saved. Purchase history can still list it on its own until its purchases move. An answer saved under an
      item the screen doesn't know it's merged into yet is shown all the same.
    - A product rated but never bought stays in its place, unrated, when its rating is taken back, until the dialog
      closes, so the focused thumb isn't removed. Products rated but never bought are ordered by when they were rated.
    - The list scrolls past 260px. While it overflows it takes focus itself (`tabIndex={0}`, named "Products"), since
      a row with no code has no button to reach it by. `eslint.config.mjs` allows `tabIndex` on `<ul>` for this.
    - Its styles are in `components/PurchaseProducts.css`, which loads with the lazy chunk, not `styles.css`. They use
      only existing tokens.
  - **No `tried` state in the axe scan:** only a send makes one, so e2e can't reach it until T5. A component test
    covers its text. **T6** (or T5) adds it to the scan. **Closed by T6,** in the cart's review.
  - **e2e fixtures:** `addPurchaseOf` takes the product's `brand` and `rawText` (its description), and
    `listItemSettings` types `products`. The specs use the fake catalog's "Kroger® 2% Reduced Fat Milk"
    (0000000000052).
- **Bundle:** the entry's JS went from 128.37 kB to 128.56 kB of its 129 kB budget: the rating schemas in the
  item-setting contract, which the entry loads. That leaves 0.44 kB for T6 and T7's entry changes. The section, its
  styles, `upcForms` and `savedProductWords` load with the lazy Purchase history chunk (14.50 kB to 15.63 kB, and
  15.75 kB after the code review's fixes, gzipped as `pnpm size` does). The entry's CSS is unchanged at 7.01 kB.
- **For later tasks:**
  - **T4:** `ratingsFor(userId, itemKeys)` takes keys already followed through merges. The `rate` action calls
    `rateProduct(userId, itemKey, { upc, brand, description, rating, from: "cart" })`. It answers the setting or
    `"limit-reached"`, follows merges itself, and applies the length rule. Pass the request's log as its fourth
    argument, as `PATCH /api/items` does: it logs the metric itself, only for a rating it saved. **Closed by T4.**
  - **T5:** `markTried(userId, itemKey, { upc, brand, description })`. `recordSignal` already nulls an over-long brand
    or description. **Closed by T5.**
  - **T6:** the thumbs' words ("Pick … for my cart", "Don't pick … for my cart") and status lines are in
    `PurchaseProducts.tsx`; the review can reuse them. Add a `tried` product to the axe scan once a send can make one.
    **Closed by T6.**
- **Metrics** (for Phase 8): "Product rated", with `rating` (`up`, `down` or `cleared`) and `from` (`purchaseHistory`
  or `cart`). No product, code or item.

### From the cart runs work (T4, 2026-12-18)

- **Built as planned:** the `cartRuns` collection and its indexes; `app.cartRuns` (`modules/cart-runs/`: `routes.ts`,
  `service.ts`, `builder.ts`, `mapper.ts`, `staleness.ts`), with `close()` in `preClose` and `idle()` in `onClose`;
  `app.productChecks`, shared by the sale checks and the cart runs; `cart` in `RunKind`; the `getProduct` cache; a
  per-call `timeLimitMs` on `verdicts`; the optional `todos.cartOccurrenceKey`, which the builder reads; and the fake
  catalog's "Kroger® 2% Reduced Fat Milk" in "1/2 gal", on sale, appended last (UPC 0000000000062). On the fakes, a
  build turns the Groceries list into a run whose lines follow the picking rules, and every review action works
  through the API. Nothing on the frontend changed, so the bundle is unchanged.
- **Where it differs from this doc, or adds to it:**
  - **Searching in the user's own words** (decided with the owner, 2026-12-18):
    - **A rebuild searches a line the user searched with their words again**, in the same shared run, so a product
      they chose from that search carries over. Without this, the include toggle or **Rebuild** after searching
      "TP" as "toilet paper" would lose the pick and put the line back to "Nothing matched".
    - **A search whose term is the item's own** (`searchTermFor(itemKey)`, case and spacing aside) runs as a build
      does: relevance applies, picking runs as usual, the line's approved products are looked up, the product check
      settles what's ambiguous (at its page-load time limit), and the line keeps no `searchTerm`. That's how review
      retries a `notSearched` line: with relevance waived, "milk" would list chocolate and almond milk and pick
      nothing.
    - **From the user's own words, nothing they haven't approved is picked, then or after.** `pickLine` takes
      `relevance: "waived"`, and `PickContext.approvedOnly` limits picking to approved products and their sizes.
      `repickLine` sets it for any line with a `searchTerm`, so a later rating or refresh can't auto-pick a "new for
      you" product from the search's results either. The search change's `term` may be null (the item's own term).
    - **A new review reason, `chooseOne`** ("Choose the one you want."): such a line has products the user may
      choose and none approved. Without it, the line read "Only products you avoid or turned down." `CART_REVIEW_REASONS`
      and `CART_REASON_LABELS` gain it; T1's search test now expects nothing picked.
  - **Failure codes are T1's** (`unavailable`, `rateLimited`, `budget`, `interrupted`), not `krogerUnavailable` or
    `krogerBusy`. Kroger refusing a search as malformed counts as `unavailable`; a build that throws (a bug, a
    database error) saves as `interrupted`.
  - **Both line routes answer `{ line, estimatedTotal }`** (`cartLineResponseSchema`, new in the contract): a search
    can change the product sent, and so the total. T1's comment on `cartRunResponseSchema` no longer claims the line
    actions.
  - **A search run reports each term's own products** (`SearchRun.foundByTerm`, product ids by finished term). A line
    takes only its own term's products (and its lookups), not the whole run's: the user's own words need exactly
    their results, and running the matcher over every product for every line would cost a hundred lines a hundred
    terms' worth. A term missing from it didn't finish, which is how a line is `notSearched`.
  - **A spent budget or a rate limit answers at once** (Phase 5's runs already did): the lines whose searches were
    still in flight are `notSearched` too, and with none finished the build fails with that code. The searches in
    flight still fill the cache.
  - **Approved lookups are for `approved` ratings only**, newest first: a tried or rejected product is never picked,
    so fetching it would spend a lookup on nothing. A line whose search didn't finish has none: it's searched again
    from review.
  - **A stuck build is repaired before a new one starts**, by the same rule as a read: a first build to `failed`,
    which the new build then deletes, so it starts a new document; a rebuild to `needsApproval` with its lines,
    which are rebuilt in place. Superseding in place happens only for a build that isn't stuck, with the other
    `includeOtherStores`; the older build, if it's in this process, is stopped.
  - **Line ids are task ids** (hex), stable across rebuilds of the run. **T5:** if a `cartRunSent` signal's `ref` must
    differ between runs, make it `${runId}:${lineId}`.
  - **A new run's `expiresAt`** is 180 days ahead from its creation, before its first build saves, since the TTL
    needs one; each build then sets it as planned.
  - **Review actions are conditional on the run's `updatedAt`**, which every write to its lines moves (the heartbeat
    doesn't). One that loses to another write reads the run again and works the line out again, up to 5 times, then
    answers 409 ("Your cart changed meanwhile."). Two quick presses on one line both land, in order.
  - **Refusals and their words:** `confirm` or `packageCount` on a line with no product is a 400; `choose` explains
    why a product can't be chosen (out of stock, no pickup, no price, turned down, avoided); `rate` takes a candidate
    or the line's product to rate, else a 400; buy elsewhere and a rating refuse an item key longer than an item
    setting holds. A malformed run id is a 400 ("Invalid id"), as on every route.
  - **The store:** `pickup: null` (Kroger lists no departments) isn't refused; only `false` is. A store lookup that
    fails on a read shows the run with `store: null` rather than failing it.
  - **The Groceries list** is the system bucket's active tasks whether or not the bucket is archived, as the ledger
    finds it. `needText` is `shopping.quantityText`, else the task's notes, trimmed.
  - **`stale`** hashes the tasks to build (before the cap), sorted by id: their ids, `updatedAt`, status and their
    items' stores after merges. Reordering the list moves each task's `updatedAt`, so it reads as stale too, as the
    plan's hash implies. **`sentBefore`** is worked out for open runs only; a sent run
    answers null. **`sendSummary`** is counted for a run a send started (`pending` counts as unknown); T5 may refine
    it.
  - **The search from review** waits up to 15 seconds (`CART_LINE_SEARCH_TIME_LIMIT_MS`) and goes through the cache.
    A Kroger failure is a 503 (`sendKrogerFailure`).
  - **`expiresAt` set by a send** isn't tested here: T5 writes it.
  - **From the code review** (2026-12-19):
    - **Choices carry over only to a line for the same item**: the previous line's `baseItemKey` or `itemKey` is the
      task's. A title edit clears `shopping`, so a task renamed from "TP" to "Paper towels" is a new item, and its
      line gets none of the old one's search words, chosen product or skip. Without this, a rebuild searched the old
      words and sent the old item's product.
    - **A count carries over only while the need is the same**, and carrying one over isn't a review: the line is
      `reviewed` only by the rule for the reason and the product. A count short of the need has no review reason
      (T1: the user set it), so a count set for "Butter" with no amount, carried to "5 lb", would have sent two
      pounds without asking.
    - **A line searched in the user's own words gets no approved lookups on a rebuild**, as `searchOneLine` gives it
      none: a looked-up approved product would be picked, and the line switch back to the usual product after the
      user searched for another.
    - **A rebuild that fails, or is interrupted and repaired, puts back the week, store and include choice its lines
      were built with.** A rebuild writes its own when it starts, so a double press and the screen see them, and keeps
      the old ones in `linesBuiltWith` until it saves. Otherwise the kept lines showed under the new store, and a
      search from review went there.
    - **A build already running is answered as it stands only at the same store** too: a press after the store
      changed supersedes it, as the other `includeOtherStores` does.
    - **Unskipping a line bought elsewhere puts back the store its item had before** (null for Kroger), kept on the
      stored line as `storeBefore` while it's skipped that way, through a second Buy elsewhere and a rebuild that
      keeps the skip. Left saved, the store made the run stale at once, and the next build left the item out. It's an
      item setting write, like Buy elsewhere's, after the run's checks and skipped when the store is already right.
    - **A saved setting's line action, when the run changed meanwhile:** a rebuild that has finished (the run is
      `needsApproval` under a new `buildId`) takes the action on its own line, since it may have read the settings
      before the write; a run deleted meanwhile is a 404 that says the choice was saved; any other refusal says so
      too ("Your choice was saved. This cart was already sent to Kroger.").
    - **`pricesAsOf` is the oldest product the build used, searched or looked up.** The cache keeps a `getProduct`
      answer up to an hour, and `getProductWithTime` (the cache's, as `searchProductsWithTime`) says when it was read.
      A build whose lookups found nothing and that searched nothing has no `pricesAsOf`.
    - **A build stopped before it starts calls Kroger for nothing** (one started while the server closes, or
      superseded while it read the user's data). A search wait or a product check that throws, rather than being
      stopped, is logged as "A cart build failed" and saved as `interrupted`, not logged as a stop.
  - **From the second code review** (2026-12-20):
    - **A skip and a review carry over only to the same purchase**: the previous line's `occurrenceKey` is the
      task's. Generating a new week's list rewrites the same Groceries task with a new occurrence key, so without
      this an open run's "have it" from last week came back on this week's rebuild and kept the item out of the
      cart. A chosen product, a count and the user's search words still carry over: they're about the item, not
      the week.
    - **A line keeps `builtStore`**, the item's store when the build read the settings. Buy elsewhere takes it as the
      store before when the saved setting already names the store asked for and the line isn't skipped: an earlier
      press saved the setting and its line write was refused (the run was rebuilding, and the rebuild read the
      settings first). Read live, unskipping then "put back" the store just asked for, so the item stayed bought
      elsewhere. Lines built before it was kept have none and read the setting as before.
    - **The search from review is refused for a user who turned Kroger off** (409, `KROGER_TURNED_OFF_MESSAGE`), in
      `onRequest` after its rate limit, as every other Kroger path is. Only the build checked before.
    - **A delete is conditional on the `buildId` it read**, and reads again on a miss, so it stops the build it
      deleted, even one a Rebuild started between its read and its delete. A second delete that loses to the first
      still answers 204.
    - **A store Kroger lists with no time zone** is refused with its own words ("Kroger doesn't list your store's
      time zone, which the cart needs for sale dates. Choose another in Preferences."), not "no longer lists your
      store".
- **For later tasks:**
  - **T5:** `sentBefore(userId, excludeRunId, occurrenceKeys, now)`, `sentBeforeSummary` and `IN_CART_RESULTS` are in
    `staleness.ts`, with `isStuck`. Register a send in the service's `working` map and beat its heartbeat as
    `launch` does for a build, so a send isn't read as stuck. `remove` already refuses a run with a `sendStartedAt`.
    The mapper's `SENT_STATUSES` decides when `sendSummary` and the stored `estimatedTotal` are used. **Closed by T5.**
  - **T6:** poll `GET /api/cart-runs/:id` while `building`. Both line routes answer `{ line, estimatedTotal }`. Show
    `chooseOne` from `cartLabel`, and offer the search box on `notSearched` with the item's own term, which then picks
    as a build does. `failure` on a `needsApproval` run is the rebuild banner. **Closed by T6.**
  - **T8:** the README's "Kroger cart" section lists the routes, the rate limits (10 builds and 30 searches an hour)
    and the time limits. **Closed by T8.**
- **Metrics** (for Phase 8): each a log line with counts and codes only:
  - "Cart run built": `outcome` (`needsApproval`, `failed`, `rebuildFailed`, `interrupted` or `superseded`),
    `failure`, `rebuild`, `lines`, `picks` and `reasons` (counts by code), `termsAsked`, `termsChecked`,
    `termsSkipped`, `notSearched`, `lookupsTried`, `lookupsFound`, `checkPairs`, `durationMs`;
  - "Cart line changed": `action` (the action's kind) and `outcome`;
  - "Cart line searched": `ownTerm`, `found`, `candidates`, `outcome`;
  - "Repaired an interrupted cart build": `rebuild`;
  - the product check's pairs, by T10's "Product matches checked".

### From the cart send work (T5, 2026-12-21)

- **Built as planned:** `modules/cart-runs/sender.ts` (choosing the lines, the chunked send, settling, and the ledger
  effects); `send`, `markDone` and `sweepEffects` on `app.cartRuns`, with a stuck send repaired on read and by the
  sweep; `POST /api/cart-runs/:id/send` (rate limit 10 an hour per user, in `onRequest`) and `POST /:id/mark-done`;
  `startCartEffectsSweep`, started in `index.ts` while Kroger is on; `recordTaskPurchase` preferring
  `todos.cartOccurrenceKey`; list generation unsetting it on a reused task; and `--cart-probe` on
  `kroger:auth-probe`. On the fakes, a built run is sent, each line is recorded as added, rejected or unknown, and the
  ledger shows each purchase once. Nothing on the frontend changed, so the bundle is unchanged.
- **Where it differs from this doc, or adds to it:**
  - **Failure codes are T1's,** as T4's are: `uncertain` where this doc says `unconfirmed`, and `rateLimited` where it
    says `krogerBusy`. A 429 and a spent cart budget both stop as `rateLimited`: the user client answers both as
    `rateLimited`, and a 429 without `Retry-After` has no wait either (`retryAfterMs: null`), so the two can't be told
    apart. A send also stops as `unavailable` (a refresh Kroger didn't answer: nothing was sent) and as `interrupted`
    (the server closing, or a cart call that threw before it was sent). `CART_FAILURES` already held all five, so the
    contract's failures are unchanged.
  - **A refused send's body carries a code** (`cartSendRefusalSchema`: `{ message, code?, count? }`, read as plain
    strings), with `CART_SEND_REFUSAL_CODES`: `notLinked` and `needsRelink` (from `onRequest`), `sentBefore` (with
    the count), and a new one, `sendAgain`: named `unknown` lines without `again`, with their count. Other refusals
    are `{ message }` as everywhere else: 409 for a run that's building, failed, sending or already sent, or has
    nothing to send; 400 for `lineIds` on a first send, and for a named line that isn't on the run, was sent, was
    rejected by Kroger (in its own words: "Kroger didn't accept that item…"), or can't be sent (no product,
    unreviewed, skipped, `byWeight`); and 503 while the server is closing. A named line whose task is done is left
    out, as Send leaves it out.
  - **The run's refusals that need no body are in `onRequest`** (CLAUDE.md, "Refuse before reading the body"), through
    `refusalBeforeBody`: for a send, after the link check, a run not there (404, as is an id that names no run), the
    server closing (503), and a run building or failed (409); for `mark-done`, a run not there, still sending, or
    never sent. A send to a run `sending` or already sent is refused in the handler: whether it's a retry, which
    answers the run, depends on the body's `requestId`. Each is checked again as the request runs.
  - **A send is refused for a user who turned Kroger off** (409, `KROGER_TURNED_OFF_MESSAGE`), in `onRequest` after
    the rate limit and before the link check, as T4's search is.
  - **Only the send route needs the cart sign-in.** `mark-done` calls no Kroger endpoint, so it's registered with the
    cart runs and answers 404 for a run that isn't there.
  - **A line sent again keeps `unknown` until its chunk's call,** rather than turning `queued`. It may already be in
    the cart, so a stop or a restart before its call leaves it `unknown` (still counted by `sentBefore`), not "not
    sent". Its `queuedAt` still moves to the new send's start, so the window follows the latest send.
  - **A first send names no lines** (400, `FIRST_SEND_NAMES_LINES_MESSAGE`): it sends every line Send would send, and
    an item is left out by skipping it in review. Otherwise a line left by choice couldn't be told from one a stop
    left: "Send the rest" would send it, and a first send that finished would count it as not sent while any
    follow-up was refused as already sent. T7's first send names none.
  - **Settling:** a follow-up that leaves an earlier stop's lines unsent (Send these again, with the rest still
    waiting) settles `sendStopped` with that earlier send's failure. When that was `uncertain` and no line is
    `unknown` now, it settles `interrupted` instead: `uncertain` described lines the follow-up has confirmed. (*T7: a
    `needsRelink` settles `interrupted` too; see [T7's findings](#from-the-connect-and-send-screens-work-t7-2026-12-23).*)
  - **A line whose task a newer week's list has reused is done on this run.** List generation writes the new week's
    `shopping` onto a still-active generated task, so the task stands for that week's purchase. Sending the old line
    would add the old week's purchase while completing the task records the new week's: two purchases for one. So the
    run reads each line's task through `standingTodoIds` (`standsFor`, the code twin of the effects' filter, now
    `standsForFilter`): the line is `taskActive: false`, isn't sent or counted as left, and isn't in
    `sendSummary.notSent`. The new week's build sends it as that week's purchase.
  - **List generation keeps a key for the same week.** It unsets `cartOccurrenceKey` only when the key differs from
    the new `shopping.occurrenceKey`, in its own write filtered on the key, after the one that writes `shopping`.
    Making a week's list again after a send leaves the task standing for the purchase sent: dropping its key would
    split one purchase in two once the task was renamed and completed. A send writing this week's key meanwhile keeps
    it; once `shopping` is the new week's, a late write of the old week's key matches nothing.
  - **A second 401 after a forced refresh stops as `needsRelink`** with the chunk not sent, but leaves the link
    `linked`. Only a refused refresh, or tokens that no longer open, mark the link: Kroger refusing a token it has
    just issued is its own fault, which signing in again may or may not fix.
  - **The task's occurrence key is one `bulkWrite` per chunk,** not an `updateMany` (each line has its own key).
    Each write is filtered on the task still standing for that purchase: a key it already has, the generated line's
    key while the task is that line or was renamed since (`shopping: null`), or the task's own key while it has no
    generated line. Without the filter, the sweep's late write could put the old week's key back on a task a new
    week's list had reused. It doesn't move the task's `updatedAt`, so an open run doesn't read as stale.
  - **A signal's `at` is when its chunk was added,** not `sentAt`, which is set only when the send settles. The sweep
    uses `sentAt`, else `sendStartedAt`. The signal's `ref` stays the line id (the task's id): the ledger dedupes per
    occurrence, so a later run sending the same occurrence again adds no second signal, and another week's
    occurrence makes an event of its own.
  - **Effects:** a follow-up keeps an earlier send's `effectsPendingSince` when it's still set. The sender clears the
    mark only when every effect it wrote succeeded and none was inherited; the sweep writes every added line's again
    and clears it only while no send has started since.
  - **`mark-done` takes `{ today }`** (`markCartRunDoneRequestSchema`), the client's day, as completing a task does.
    It's refused while the run is `sending` and for a run no send has started (409), before the body is read. It
    writes the send's effects first when they're still pending, so each completion lands on the send's event. It
    completes only the tasks still active and still standing for the purchase sent (`standsForFilter`, also in the
    write that completes each), so a task a newer week's list has reused is left to that week. It completes each
    through the todos service's `completeActiveTodo`: the same write and effects as completing a task, without the
    repeat offer nobody sees, and true only when this call completed it. So it answers how many tasks it completed,
    and two presses together count each task once.
  - **A send whose database write fails stops at once,** as a restart would leave it (`pending` lines `unknown`,
    `queued` ones not sent, `interrupted`), rather than waiting for its heartbeat to go stale. That repair checks the
    run's version but not its heartbeat: the sender has stopped saving, and a beat still in flight could otherwise make
    the repair miss, leaving the run `sending` until it read as stuck.
  - **Closing stops a send before its next call.** A call already out runs to its answer (at most 15 seconds), so its
    result is known; aborting it would only turn it `unknown`. A send asked for once closing has begun is refused
    (503, `CLOSING_MESSAGE`), in `onRequest` and again just before the write that starts it, so its run stays under
    review rather than leaving it for a send that would stop before its first call.
  - **`sendSummary.notSent`** counts the lines Send can still send (`queued`, or not sent and sendable, with the task
    still standing for the line), not every line with a product: a line left needing a look can't be sent from a sent
    run.
  - **`GET /current` repairs a stuck send** too, as `GET /:id` does.
  - **The run keeps two counters for Phase 8:** `sendCount` (sends started; follow-ups are the rest) and `sendCalls`
    (cart calls by outcome: `added`, `rejected`, `refused` for a chunk refused whole and marked unknown, `split`,
    `requestRefused` for a refusal of the request or the account, `unknown`, `stopped`, and `unauthorized` for a call
    made again after a refresh).
  - **Test seams:** `buildApp({ cartRuns: { chunkSize, rejectAddsNothing, effectsGraceMs } })`.
  - **`--cart-probe` needs `--location <id>`**, the store to search. It finds the products with the app's own token,
    and uses `0000000000001` as the invented UPC. It prints the step, the status and Kroger's code in a code's shape
    (`cartErrorCode`), never a product, a UPC or a body, and never retries a call.
  - **From the second code review** (2026-12-21):
    - **Each refusal that may add an item twice has its own confirmation:** `again: true` for `sendAgain` (the
      `unknown` lines named), and a new `sentBefore: true` for `sentBefore`. One `again` used to confirm both, so a
      follow-up naming an `unknown` line and a line another run had sent lately sent the second with no warning once
      the first was confirmed. A request that meets both is refused for `sendAgain` first, then, with `again`, for
      `sentBefore`.
    - **A refusal of the request or the account stops the send** with the chunk not sent (`requestRefused` in
      `sendCalls`), rather than marking its lines and going on to meet the same answer in every chunk: a 403 (the
      account, or the sign-in's scope) stops as `needsRelink`, a 404 as `unavailable`, and so does a 4xx with no
      `CART-` code before Kroger has understood an add of this send (added one, or refused one with a `CART-` code).
      After that, a refusal without a code is taken as the lines', as before. This rests on Kroger naming a refused
      line with a `CART-` code, which C2's step 4 shows.
    - **A line refused with others goes alone in every later send** (`sendAlone` on the stored line, never in the
      API), after the send's chunks. A chunk refused whole with `CART_REJECT_ADDS_NOTHING` false left all its lines
      `unknown`, and Send these again sent the same chunk, which Kroger refused again: the run could never send them.
      Alone, Kroger takes the good ones and the bad one is `rejected` with its code. The lines of a chunk stopped as
      the request's refusal without a code go alone too: if the refusal was a line's after all, sent alone it's that
      line's, even before Kroger has taken anything, so a run can't stop on the same chunk every time.
    - **A line no cart call can carry is `rejected` before the first call,** with no code: a UPC that isn't 1 to 14
      digits (products are parsed with any non-empty UPC) or a count that isn't a whole number of 1 or more
      (`cartItemProblem`, which `checkCartItems` uses). `addToCart` threw for its whole call, which stopped the send as
      `interrupted`, and every Send the rest stopped on it again.
    - **A task with a cart key stands for that key alone** (`standsFor`, `standsForFilter`). A task renamed after one
      run's line was built (under the week's key) and before another's (under its own key) stood for both, so both
      runs could add it with no "sent before" warning, and the second key write replaced the first, splitting one
      purchase across two events. Once one run sends it, the other's line reads as done. Both also read `shopping`
      and the key as a build does (`storedShopping`, an empty key is none), so a malformed `shopping` no longer makes
      the line the build keyed by the task's own id read as done.
    - **An `unknown` line whose task is done or reused leaves nothing to confirm.** It doesn't keep the run
      `uncertain` when a send settles (`standingTodoIds` is on the job), nor count in `sendSummary.unknown`, as it
      already didn't in `notSent`. Before, a user who found an item in their cart and checked it off couldn't leave
      `uncertain`, and the screen offered a Send these again the server refused.
    - **The effects sweep clears its mark only while the run is as it read it** (its `updatedAt`). A follow-up that
      inherited the mark could start and settle while the sweep wrote the lines it had read, and the clear then
      matched, losing the follow-up's lines' effects. Now the clear misses and the next sweep writes them.
    - **`--location` takes only a store id** (8 digits), so the next flag isn't taken for one; it's checked before
      signing in.
    - **The fake user client has `reset()`** (calls, queued faults, `beforeReply`), called before each test of the
      files that share one, so a fault one test queued and never used can't fail the next.
- **For later tasks:**
  - **T6:** a `tried` product can now be made by a send, so the axe scan's `tried` state (T3's note) can come from a
    real send on the fake, or from a seeded rating. **Closed by T6.**
  - **T7:**
    - Send with `POST /api/cart-runs/:id/send` `{ requestId, lineIds?, again?, sentBefore? }` and poll `GET /:id`
      while `sending`. A 409's `code` says what to show: `notLinked` → Connect Kroger to send; `needsRelink` →
      Reconnect Kroger; `sentBefore` → the "sent before" dialog, with `count`, which sends again with
      `sentBefore: true`; `sendAgain` → the Send these again dialog, which sends again with `again: true`. Keep a
      confirmation already given: Send these again can meet `sendAgain`, then `sentBefore`.
    - The first send names no `lineIds` (a 400 otherwise). **Send the rest** sends none either (every line never
      tried). **Send these again** names the `unknown` lines with `again: true`. A 503 means the server is
      restarting: try again in a moment.
    - The stopped screen's codes are T1's: `uncertain` (shown as this doc's `unconfirmed`), `rateLimited` (its
      `krogerBusy`), `needsRelink` (also a 403 from the cart), `interrupted` (as `uncertain` while lines are
      `unknown`; with none, a stop with lines left: **Send the rest**), and `unavailable` (Kroger didn't answer the
      sign-in's refresh, or refused the request: as `rateLimited`, send the rest later). A `sendStopped` run can hold
      `unknown` lines whatever its code, so show them whenever `sendSummary.unknown` is above 0. It doesn't count a
      line whose task is done, so a run stopped `uncertain` whose `unknown` lines are all done has none to confirm.
    - A line with `taskActive: false` on a sent run is done or now belongs to a newer week's list: show it as done,
      not as left to send.
    - **Mark these done** sends `{ today: localDay() }` and gets `{ completed }`.
    - **Closed by T7,** all of the above.
  - **T8:** the README's "Kroger cart" section: the send and mark-done routes, the send limit (10 an hour), the
    effects sweep, `--cart-probe --location <id>`, and what each `sendResult` and failure means. **Closed by T8.**
- **Metrics** (for Phase 8): each a log line with counts and codes only:
  - "Cart run sent": `outcome` (`sentToCart`, `sendStopped` or `superseded`), `failure`, `followUp`, `lines`,
    `results` (this send's lines by `sendResult`), `calls` (by outcome), `rejectCodes` (Kroger's codes, by code),
    `effectsFailed`, `durationMs`, and `sinceBuildMs` (build to first send);
  - "Repaired an interrupted cart send": `pending`, `queued`;
  - "Kroger refused a cart call as a whole": `status`, `rejectCode` (a refusal of the request or the account);
  - "Cart lines no cart call can carry were rejected without a call": `lines`;
  - "Cart run marked done": `added`, `completed` (the tasks this call completed);
  - "Ran pending cart send effects": `ran`, `failed`;
  - on the run: `sendCount`, `sendCalls`, each line's `sendResult` and `rejectCode`, `sendStartedAt` and `builtAt`.

### From the build and review screens work (T6, 2026-12-22)

- **Built as planned:** the `cart` view ("Kroger cart", a lazy screen: `KrogerCartView.tsx`, `CartRow.tsx`,
  `CartLineParts.tsx`, `CartFrame.tsx`, `CartDialogs.tsx`, `KrogerCart.css`, with `hooks/useCartRun.ts`,
  `lib/cartRunsApi.ts` and `lib/cartFormat.ts` in its chunk); its nav item after Meal planning, while Kroger is on for
  the user; **Build Kroger cart** on the Groceries list's header (entry chunk) and on the Shopping List tab (Meal
  planning chunk), each reading **Choose your Kroger store** with no store chosen and opening Preferences. The hook
  opens on `GET /current`, polls `GET /:id` every 1.5 s while `building` or `sending`, keeps the newest `GET`, and
  offline asks once. Every review action works by keyboard; nothing is sent. The footer reads "Sending to Kroger comes
  next." in the summary.
- **What the owner chose, from the prototype** (decided 2026-12-22, the prototype's spec kept with this phase's work):
  - **The receipt layout:** each line one row (the item and need, the product as Kroger lists it, the count and the
    line's cost, the prices lined up); what a line asks always shows in a strip under its row, and **Change** opens
    the stepper and the line's actions, open from the start when the answer is a count. From a 1400px window the
    summary sits in a sticky column, its top level with the first card on the left; below that it goes on top. The
    sticky column needs `.app-shell` to clip without scrolling (`overflow: clip` while the cart shows); Safari 15.5
    has no `clip`, and there the summary scrolls with the page.
  - **Groups:** **Needs a look** (with "These aren't sent until you look at them."), **Quick questions**, **In your
    cart** (not "Ready"), **Skipped** and **Done on your list**.
  - **Skip:** every needs-a-look line has **Skip** in its strip; other lines have it under Change, beside **Have it**.
    A plain Skip shows nothing beside the line in Skipped; Have it shows "You have it"; Buy elsewhere shows "Buying it
    at …".
  - **Pick this time:** Swap lists the products picked as usual first, then those turned down or avoided, each saying
    why, with **Pick this time** (this cart only: the rating and the rule stay), then those Kroger can't sell for
    pickup, with no choice. A line with such a product notes "You turned this down. Picked this time".
  - **Search shows its progress:** **Searching…** with a spinner (aria-disabled, so focus stays; the field
    read-only); then a product that leaves Needs a look holds with a green check ("Found it. … is in your cart.") for
    3 s and folds away; one that still needs a look stays, "Found …" above its new reason; products for the user's
    words say "Found 3 products for “…”." with focus on **Choose from 3**; nothing says "Nothing matched “…”. Try other
    words." with focus on the field.
  - **Every move folds away:** any action that takes a line out of its group folds it where it is (450 ms, inert),
    then it joins its group; focus moves to the next line as the fold starts, and reduced motion moves it at once. A
    Swap choice and the stepper on a line that needs a look hold the line first with the green check, as a search
    does; each stepper press restarts the 3 s, and the line never folds while a request is out for it.
  - **Thumbs** are Solar's Like and Dislike (Linear), with the words beside them; the check is Solar's bold
    check-circle in a new `--success` (#1e7b3c) on `--success-tint` (#e7f5ec), in `styles.css`'s `:root` and the
    contrast test.
- **Where it differs from this doc, or adds to it:**
  - **Two server changes, in this task at the owner's word:**
    - **A plain skip:** `CART_SKIP_REASONS` gains `noReason` (its label is empty), and the line action's `skip` takes
      `"haveIt" | "noReason"`. A rebuild carries it over like the others.
    - **Pick this time:** `isSendable` (in stock, with pickup and a price) is what the user may choose; `isChoosable`
      keeps its meaning, what the picker picks and Swap lists first. `choose` takes any sendable candidate, and
      `repickLine` keeps the user's choice while it can be sent, even rejected or avoided, until the user changes it:
      keep usual, another choice, or a thumbs down on it (a rating is now a `rate` change, not a `refresh`, so it
      knows which product). A rule that starts avoiding the user's choice no longer drops it. A rebuild of the open
      run carries the choice over, unless the product was turned down after it was chosen (see the code review's
      changes below). T4 refuses only a product that can't be sent ("That product can't be added: …").
  - **From the code review** (2026-12-22):
    - **A rebuild drops a choice turned down since.** A thumbs down in Purchase history, or on another line for the
      item, takes the choice back at the next rebuild, as one on the line itself does at once: `carryOver` compares the
      new candidate's rating with the previous line's. One already turned down when it was picked (Pick this time)
      stays. A count or a skip on the line between the thumbs down and the rebuild refreshes the stored rating, and
      then the choice stays too, with its "You turned this down" note.
    - **Keep usual answers the offer on a line that still needs a look:** `offer` becomes null, since `reviewed` stays
      false until the reason is confirmed. It isn't asked again while the line keeps that product; a search or a
      rebuild works it out anew.
    - **"Is this your usual …?" is only about the default** (`asksUsualBrand`, used by `reviewGroup` and the screen):
      `pick` says how the default was picked, so a product swapped to isn't asked about.
    - **Search again searches `searchTermFor(itemKey)`**, not the title: the server takes any other words, the title's
      plural included, as the user's own, and then picks nothing unapproved.
    - **The estimated total is worked out from the lines on screen** (`estimatedTotal`), not taken from an action's
      answer: answers for two lines can land in either order. The API still sends its own.
    - **A line action's answer that drops a `GET` still out asks for the run again:** the `GET` was for more than that
      line (a reconnect, another line's 404 or 409).
    - **One request at a time per line.** A stepper press made meanwhile is sent after it, or dropped when the answer
      changed the product or skipped the line. Any other press is ignored; Swap and Buy elsewhere say "This item is
      still being updated. Try again in a moment." and stay open.
    - **Item stores are reloaded after a 404 or 409 too**, on Buy elsewhere and on Add back: the server saves the store
      before it writes the line.
    - **Building on open** keeps "Include items you buy elsewhere" from any unsent run (`needsApproval`, `building` or
      `failed`), waits for a first answer that failed, and is dropped when the user leaves the view first. With Meal
      planning's week field empty, a build is for this week.
    - **Focus never drops to the page.** When Build, Rebuild, Try again or Discard takes its button away, focus goes to
      the page title; when an answered question goes and its line stays, to the line's next question, or its Change. A
      held line that folds after it was scrolled off screen moves focus without scrolling the page.
    - **`toErrorMessage` gives the fallback for a `ZodError`**, everywhere: its message is JSON.
  - **The Shopping List tab's button** shows once the Groceries list has something left to buy, which is always so
    after Generate: no record says which week a list was generated for.
  - **A press opens the view, which builds** once the current run is known, with Meal planning's week and the open
    run's "Include items you buy elsewhere". The entry chunk holds no cart contract.
  - **Tag notes** say "Labeled organic" without "as your rule requires": a candidate carries its tags, not the rule.
  - **`Dialog` returns focus through `returnFocus`** when the opener is inert, as well as when it's gone: Buy
    elsewhere's line folds away under the dialog, and focus goes on to the next line.
  - **A sent run** (from `/current`) shows "Your last cart was sent to Kroger. Build a new one…", until T7's screens.
  - **The profile fields the entry reads** now include `krogerLocationId` (`getKrogerChoice`), so the entry buttons
    know whether a store is chosen; Preferences reloads them when the store changes.
  - **The contrast test** reads `KrogerCart.css`, tests `--success` on its tint and on white, and exempts
    `.cart-row.leaving`'s fade: the row is inert and on its way off the screen, like a disabled control.
- **Bundle:** the entry's JS went from 128.57 kB to 129.68 kB: the nav item and its icon, the Groceries button, the
  view's loader, the store field, and Solar's icon base, which the cart's icons now share, split into a chunk of its
  own (0.73 kB) that the first load fetches. **The JS budget went from 129 kB to 130 kB** (`check-bundle-size.mts`):
  none of it can be lazy, since it's how the cart is reached. That leaves 0.32 kB for T7's entry changes. The entry's
  CSS went from 7.01 kB to 7.03 kB (the two tokens). The cart chunk is 14.64 kB of JS and 2.42 kB of CSS, gzipped;
  Preferences went from 9.22 kB to 7.79 kB and Meal planning from 16.11 kB to 15.23 kB, as the code they share with
  the cart moved into shared chunks.
- **Tests:** `useCartRun.test.tsx` (opening, polling, newest wins, offline, line answers, discard),
  `CartRow.test.tsx` (each line variant, the stepper's bounds, search states, the check and the fold, offline),
  `KrogerCartView.test.tsx` (the groups, a fold with focus and the total announced, a plain skip, a search held then
  folded, a search still flagged, nothing matched, the stepper's presses in order, Buy elsewhere, Swap's order,
  notices, a failed build, building on open, and each of the code review's cases), `App.krogerCart.test.tsx` (a Build
  left behind doesn't build later), `errors.test.ts`, and the Build buttons in `BucketBoard`, `ShoppingListPanel`, `Sidebar`
  and `offlineControls`; `e2e/kroger-cart.spec.ts`, the keyboard flow in `e2e/a11y/flows.spec.ts`, and eleven cart
  states in `e2e/a11y/views.spec.ts` (nothing to review, building, every group with the list changed, searching,
  nothing matched, Swap, Buy elsewhere with an error, a product tried and not rated, prices old, a failed rebuild,
  failed). The keyboard flow ends with Discard and Build, for where a browser leaves focus. Shared and backend tests
  cover `noReason`, Pick this time, the answered offer and the choice turned down since.
- **For later tasks:**
  - **T7:**
    - Send goes where "Sending to Kroger comes next." is, in `CartSummary`. Below 1400px the approved design puts Send
      in a bar stuck to the foot of the page, with the total; it shares the summary's `overflow: clip` (Safari 15.5:
      at the end of the page).
    - The sent screens, the two send dialogs and Preferences' Kroger account section are in the approved prototype
      (its states `sending`, `success`, `stopped-*`, `send-confirm`, `send-again`, `account-*`); the placeholder for
      a sent run in `EmptyRun` goes.
    - `useCartRun` already polls while `sending`. The entry has 0.32 kB left.
    - **Closed by T7,** all of the above.
  - **T8:** the README's Testing, End-to-end tests and Accessibility scan sections: T6's unit tests, spec, keyboard
    flow and scan states (listed above), and `components/KrogerCart.css` among the stylesheets the contrast check
    reads. **Closed by T8.**
- **Metrics** (for Phase 8): none new as events. On the lines: a plain skip is `skipReason: "noReason"`, and a product
  picked this time is a user's choice (`chosenBy`) whose candidate is `rejected` or `avoided`.

### From the connect and send screens work (T7, 2026-12-23)

- **Built as planned,** to the approved prototype's states: Preferences' **Kroger account** (`KrogerAccountSection.tsx`
  and its stylesheet, in the Preferences chunk); **Send** in the review (`CartFooter` in `CartFrame.tsx`), in the
  summary's column from 1400px and in a bar at the foot of the screen below that; the two send dialogs
  (`CartDialogs.tsx`); and sending, sent and stopped (`CartSent.tsx`). `hooks/useKrogerConnection.ts` and
  `lib/krogerConnectionApi.ts` serve both screens, `useCartRun` gains `send` and `markDone`, `lib/cartFormat.ts` sorts
  a sent run's lines (`sentLines`), and `lib/krogerReturn.ts` reads the way back. No contract change; the
  code reviews changed the server's sender in two places and `GET /current` (below).
- **Where it differs from this doc or the prototype, or adds to them:**
  - **The return from Kroger is read in `main.tsx`**, before the first render, and passed to `App`, as an invite's token
    is: read while rendering, StrictMode's second run would find it gone. A **failed** sign-in shows in the error
    banner, not only to screen readers, since nothing else on the screen would say so. Signed out meanwhile, it's said
    after signing in.
  - **The outcome isn't talked over:** the cart view, opened that way, doesn't announce that it's loading.
  - **How many were sent before:** `run.sentBefore` counts over all the run's lines, so it speaks for the items being
    sent only when every line is going. Otherwise the dialog asks only about the lines that need a look, or there's
    none, and Send sends without `sentBefore: true`: the server refuses with the exact count if there are any, and a
    dialog opens with it. Its date is the run's when the two counts match, which makes them the same lines; else, and
    for a follow-up, it says "in the last two weeks". (*Until the second code review it said "You sent some of these
    on …", which could be said of a skipped line alone.*)
  - **Each confirmation is its own** (T5): the dialog's sends `sentBefore: true`, Send these again's `again: true`, and
    one that meets the other keeps the first.
  - **What a sent run says comes from its lines first, then its status.** Unconfirmed lines show whatever stopped it;
    a stopped run whose unconfirmed and unsent lines are all done reads as finished, with **Mark these done**. Added
    and rejected lines stay in their groups once their tasks are done (the prototype's sorting dropped them after Mark
    these done); a line done without being added shows under **Done on your list**.
  - **An unconfirmed line can be settled without sending it again:** the group's hint says to check it off on the
    Groceries list if it's in the Kroger cart.
  - **Build a new cart**, at the foot of a sent cart: the approved design had no way on from there but the Groceries
    list's button, since the nav item opens the sent cart.
  - **A sign-in Kroger refused that still reads as good** (a 403, T5) offers **Reconnect Kroger** until there's one
    newer than the send.
  - **What went wrong with a send, a connect or Mark these done is said beside its button** (`role="alert"`), not in
    the error banner at the top of the page, which a long cart scrolls away.
  - **A lost answer is safe to retry:** the request id is kept until the run is next heard about, so pressing Send
    again repeats the same send. It says the cart may have been sent, not "Changes can't be saved".
  - **A sent row** shows its result where the count was, as approved, and the count beside the price ("2 packages";
    not a weight that only repeats the size), to check against the Kroger cart.
  - **With the cart sign-in off on the server** (`features.krogerCart`), the review says "Sending to your Kroger cart
    isn't set up yet.", with no bar, and a sent cart offers nothing that sends.
  - **The account's year** shows when it isn't this one ("Connected on Dec 16, 2025"). The section also has loading,
    offline and couldn't-load states.
- **Focus:** the send button is one element through Connect, Reconnect and Send, so focus stays on it; a send that
  starts, and Mark these done, take their buttons away, and focus goes to the page title. The bar never hides the
  focused control (`scroll-padding-bottom`, and `focusSmoothly` counts the bar), and gives way to the update and Make
  it repeat bars, which are pinned to the same place on a narrow screen.
- **From the code review** (2026-12-23):
  - **Server: a follow-up that gets through drops `needsRelink`** (`SETTLED_FAILURES` in `sender.ts`), as it did
    `uncertain`, so lines still left settle `interrupted`. Kept, the screen asked for a second sign-in right after a
    good one.
  - **Server: a repaired send's `estimatedTotal` is its added lines'** (`repairedSend`), as a send that settles sets
    it. It kept every line's, which a sent cart then showed.
  - **Nothing else changes the cart while a send starts:** Rebuild, the "Include items you buy elsewhere" switch,
    Discard and the lines' actions wait for its answer. A rebuild landing just after the send would have started a
    second cart with the same items.
  - **An answer that comes after the user has left the view** is said in the app's banner: beside its button, or in a
    dialog, nobody would see it.
  - **A send that settles is announced however it's heard of:** the view compares `sentAt` as well as the status, so a
    follow-up found settled after a lost answer, or stopped again, is said, and the lost connection's message goes.
  - **Mark these done whose answer is lost** (or a 5xx) says it can't tell whether they were marked done, and asks for
    the run and the tasks again.
  - **Connect stops waiting** once the page is seen again (a sign-in closed over an installed app) or after 10 seconds
    (`CONNECT_WAIT_MS`): no event says that a page's way out was stopped.
  - **The send dialog's warnings are its description** (`Dialog`'s `describedBy`), so a screen reader reads them as it
    opens on Cancel.
  - **The bar's own height sets `scroll-padding-bottom`** (`--send-bar`, from a `ResizeObserver` in `CartFrame.tsx`): a
    note or a problem makes it taller than any fixed number. `focusSmoothly` scrolls to a control below the window
    even when the bar is further down.
- **From the second code review** (2026-12-24):
  - **Server: `GET /current` prefers a recent send to a failed first build.** The failed build is the newest run, so it
    hid a stopped cart on every visit, with its unconfirmed items, **Send the rest** and **Mark these done**. A failed
    build still shows as it fails, and on the next visit when there's no send in the last 7 days.
  - **A failed build offers Back to your last cart** when it took a sent cart's place.
  - **Discard cart opens on the current run** (`reopen` in `useCartRun.ts`), which may be a cart sent before it, not on
    "Nothing to review". How that send went isn't announced again: the view announces changes to the run it was
    already showing.
  - **A sent cart stays sent.** On a `sentToCart` run, an unconfirmed or unsent line whose task is reopened shows under
    **Still on your Groceries list**, with nothing that sends: the server refuses any other send of that run.
  - **No send while a build is on its way:** from a press on Rebuild, the "Include items you buy elsewhere" switch or
    Build a new cart until its answer, Send and the follow-ups wait, and another build press is ignored (`building` in
    `useCartRun.ts`). The run on screen doesn't read `building` until then, so Send could start as the build made a
    second cart of the same items.
  - **Build Kroger cart while a cart is being sent** shows the send, and says a new one can be built once it's done.
  - **Connect leaves the app only from the screen that asked:** the address can come after the user has gone to another
    screen, and may be typing there.
- **Bundle:** the entry's JS went from 128.40 kB to 128.75 kB of its 130 kB budget (reading the return, its message,
  and the props passed on), and its CSS stayed at 7.04 kB. The budget is unchanged. The cart chunk went from 14.55 kB
  to 19.43 kB of JS and from 2.42 kB to 2.97 kB of CSS, gzipped; Preferences from 7.72 kB to 8.39 kB of JS and from
  0.70 kB to 0.83 kB of CSS.
- **Tests:** `krogerReturn.test.ts` (each outcome and place, an unknown one, the rest of the address kept),
  `App.krogerReturn.test.tsx` (connected, declined, failed, signed out meanwhile, any other load),
  `KrogerAccountSection.test.tsx` (the three states, a refused connect and disconnect, offline, couldn't load, Back
  from Kroger's page, the switch off), `KrogerCartView.send.test.tsx` (each dialog and when there's none, connect and
  reconnect, a send that doesn't start, the bar, success, each stopped state, Mark these done, the switch off),
  `cartFormat.test.ts` (how a sent run's lines sort), and sending in `useCartRun.test.tsx` and `CartRow.test.tsx`;
  `e2e/kroger-send.spec.ts` (Deny, Allow and Disconnect from Preferences; connect from the cart, send, build again with
  the warning and the tried product's question, Mark these done; the unconfirmed item, sent again), a second
  keyboard-only flow in `e2e/a11y/flows.spec.ts` (connect, send, recover, mark done), and fifteen states in
  `e2e/a11y/views.spec.ts` (the account's three and its dialog; connect to send, both send dialogs, a send that
  couldn't start, sending, sent, sent and marked done, and stopped three ways). Focus after a dialog is checked from
  the keyboard: Safari doesn't focus a clicked button. The code review's changes each have a test that fails without
  them, the server's in `cart-runs.send.test.ts` and `cart-runs.routes.test.ts`; the bar's height is checked in
  `views.spec.ts`.
- **For later tasks:**
  - **T8:** the README's Testing, End-to-end tests and Accessibility scan sections: T7's unit tests, spec, keyboard
    flow and scan states (listed above). `CART_SITE_URL` is in `CartSent.tsx`, for C2's answer. **Closed by T8**
    for the README; `CART_SITE_URL` waits for C2.
  - **Running e2e on a Mac:** while the display is asleep, Playwright's WebKit gets no mouse events, and every
    `mobile-webkit` click times out. `caffeinate -d -u -t 1800 pnpm e2e` keeps it awake (the whole suite took 17
    minutes). Awake, two specs still fail there on this machine, at the same lines on `main`: `meal-ideas.spec.ts:65`
    and `recipe-deals.spec.ts:128`, each focus after a dialog opened with a click. **Not a task:** both steps pass in
    CI.
- **Found, not T7's, fixed here:** `meal-ideas.spec.ts` failed in CI on PR 47, at its third batch: 2 ideas, not 3. The
  fake model had eight cuisines for a week's nine ideas, so the ninth was always dropped as the same dish as the first.
  The spec passed whenever it counted the second batch's cards before they cleared. The fake has a ninth cuisine, the
  spec waits for "Writing ideas…" before it counts, and a test in `meal-ideas.routes.test.ts` fills all three batches.
- **Found, not T7's:** Preferences' **Turn Kroger off** shows as an unstyled browser button until Meal planning has been
  opened: the part of `.text-link` that resets a button is in `MealPlanning.css`, which Preferences doesn't load.
  **Still open (T8):** a small fix to the styles, for a PR of its own.
- **Metrics** (for Phase 8): none new.

### From the close-out (T8, 2026-12-24)

- **Built as planned:** the README (a "Kroger cart" section; Configuration's three settings and the sign-in probe;
  Purchase history's ratings and sends; Testing, End-to-end tests and Accessibility scan; Deployment; Current scope), the
  smoke spec's cart step, the roadmap's Phase 7 (status, what landed, departures), its modules tree, Key libraries,
  adapters, Jobs, collections table, env list, Owner metrics and open questions 3 and 5, the cart-builder spec's status,
  the deep dive's callback, unverified list and Phase 7 bullet, and this doc's status, owner's checks, open questions and
  Findings.
- **Where it differs from this doc, or adds to it:**
  - **Nothing from the owner's checks or Kroger was applied,** since nothing is recorded: no C1 date, no C2 answers, no C3
    run, no reply. Each check has a dated record above, and the assumptions are listed as assumptions in the README, the
    roadmap and the deep dive.
  - **The smoke spec checks more than the success screen.** It builds from the Shopping List tab, connects the fake
    account from the review, and sends. Then it completes the sent chicken thighs' task and finds "Bought 1×" in Purchase
    history, so a purchase sent and then completed counts once in the whole app, not only in the backend's tests. After
    the reload, the Kroger cart view opens on the sent cart.
  - **The brand-swap prefer-rule offer** was left to this phase by Phase 4 and the roadmap's 4c, and this plan missed it.
    It's under [Deferred](#deferred-or-ruled-out), and both of those now say it isn't built.
  - **Two README rules needed an exception.** "Kroger prices and deals" said that nothing derived from searches is stored,
    and that items bought elsewhere are never searched. An open cart stores up to 8 products a line, and **Include items
    you buy elsewhere** searches those items. Both bullets now say so.
  - **The metrics to keep** are listed by name in the roadmap's Owner metrics, with the two that a no from Kroger on cart
    data would drop.
- **Bundle:** unchanged, since no app code changed: the entry's JS is 128.75 kB of 130, its CSS 7.04 kB.
- **Still open, with no task:** C1, C2, C3 and Kroger's reply (the owner's); **Turn Kroger off**'s missing button style in
  Preferences (T7's findings); and the matcher's word order (T1's findings), which waits for C3.
- **Metrics** (for Phase 8): none new.
