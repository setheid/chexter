# Phase 5 Task Breakdown — Kroger pricing foundation

**Status:** planned 2026-12-01, and revised the same day after the owner read Kroger's Acceptable Use Policy (C1,
done). Revised twice on 2026-12-02:
- to assume Kroger answers the owner's questions favorably ([Assumed answers](#assumed-answers-2026-12-02));
- to show sales through the user's recipes in Meal planning instead of on a Deals screen
  ([Deals through recipes](#deals-through-recipes-2026-12-02)).

Built 2026-12-07:
- batch 1 (T0, T1 and T2) merged 2026-12-02;
- batch 2 (T3 and T4) merged 2026-12-03, and so did T6;
- T5 merged 2026-12-04, completing batch 3;
- batch 4 (T7) merged 2026-12-05;
- batch 5 (T8, the close-out) was built 2026-12-07.

Nine tasks in five batches, one PR per task. Still open, and the owner's:
- C2, the loyalty-card week: not yet run;
- the production check under T8: Kroger is still off in production;
- Kroger's reply to the questions of 2026-12-02: none yet.

The open questions at the end each have a decided or recommended answer, and none blocks work.
Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 5). Phases 1–4 are done (Phase 4 closed 2026-12-01). Grounded by the
[Kroger deep dive](kroger-api-deep-dive.md), including its [Acceptable use](kroger-api-deep-dive.md#acceptable-use-read-2026-12-01)
section. Written so it can be picked up with no prior conversation context.

**Goal:** a user chooses their Kroger store. When they open **Meal planning**, the server searches Kroger's products
at that store, right then, for the main ingredients of their saved recipes, and the app marks what's on sale:
- a chip on each recipe card ("2 on sale");
- the on-sale ingredients in a recipe's details, each with its deal;
- a "Good this week" row of the recipes with the most on sale.

There is no list of deals to browse: a sale shows up as a reason to cook something. No LLM and no Kroger sign-in yet:
this phase uses app credentials only. Phase 6 adds meal ideas built around sales beyond the user's recipes. Phase 7
uses the store, the adapter and the matching to build carts.

**Roadmap done-when (revised):** opening Meal planning marks which of your saved recipes' main ingredients are on sale
at your store this week, spot-check-verified, and "Good this week" puts the recipes with the most on sale first.

## Why the plan changed (C1, 2026-12-01)

The first draft of this plan, and the roadmap, had a nightly job that searched 150–400 terms per store and kept the
results for a week. Kroger's Acceptable Use Policy prohibits, for both Products and Locations, "systematically scraping
or gathering response data to create a database", including with bots or crawlers. A nightly crawl into a snapshot
collection is that. It also prohibits changing product data (descriptions must be shown exactly as returned),
comparing prices with other retailers, storing data derived from customer searches, and storing data about a
customer's location. The deep dive's [Acceptable use](kroger-api-deep-dive.md#acceptable-use-read-2026-12-01) section
summarizes the policy and what it changes for each phase. The reading below is ours; the owner asked
Kroger about the uncertain parts on 2026-12-02 (open question 6).

What the redesign drops: the nightly snapshot, the `priceSnapshots`, `storeDeals` and `snapshotRuns` collections, the
lease-based `jobs` collection (nothing in this phase needs it), the stored store records, and the Kroger-categories
cache for item types.

### Assumed answers (2026-12-02)

The owner emailed Kroger's developer support on 2026-12-02 with twelve questions about the uncertain parts. Until they
reply, this plan assumes each answer is the favorable one. The app has one user today and is a personal and portfolio
project. What the plan assumes:
- **A one-hour in-memory cache of search results is acceptable** (open question 4).
- **Showing the promo price beside the regular price is acceptable**, both as returned (open question 3).
- **`price.promo` includes loyalty-card prices.** Savings show from the start, and C2 becomes a check that can turn
  them off rather than a gate (open question 3).
- **Saving the user's chosen store id on the server is acceptable.** It's kept on the profile and follows the user
  across devices (open question 5).
- **Phase 7 may record what a user sent to their cart** (UPC and brand) and save thumbs-up products. That is the
  roadmap's Phase 7, not this phase.

What doesn't change: the nightly crawl, stored prices and price history stay out. The policy prohibits them outright,
and they weren't among the questions. If Kroger answers no to one of the assumptions, the change is small and
contained:
- **The store:** move it back to the device. That touches T3's two store routes, T5's storage, and T6 reading it from
  the profile.
- **The savings:** set `SHOW_SAVINGS` to `false`.
- **The cache:** set the cache lifetime to Kroger's figure.

Record the reply under Findings when it comes.

### Deals through recipes (2026-12-02)

The first version of this plan had a **Deals** screen with three sections: your staples on sale, your recipes'
ingredients, and up to 40 other deals marked "new for you". The owner decided against it: it made the app feel like
shopping, when the app is for planning meals. Sales now appear only where they help decide what to cook:
- **on the user's recipes, in Meal planning** (T7, this phase);
- **in meal ideas built around sales**, including things not in the user's recipes (Phase 6).

What the owner decided:
- **Only main ingredients count:** produce, proteins and pasta. Pasta is bought for specific meals. Dairy and eggs
  are on-hand items, like pantry basics: you keep them stocked rather than buy them for a recipe. An ingredient marked
  `bulk` never counts.
- **Meal planning loads lazily** (T0), like Purchase history and Preferences.
- **Exploration comes with Phase 6.** Phase 6 checks a few ideas outside the user's usual meals for sales, to leave
  room for something new. Phase 5's functions take any recipe-shaped input so those ideas can go through them (open
  question 11).
- **Staples on sale are dropped.** Milk or eggs on sale don't fit a meal-based view.
- **Opening Meal planning runs the searches.**
- **A recipe is marked only on a confident match:** `exact`, or `close` with the same product type.

What that removes from the first version:
- the Deals view and its nav item;
- the staples and "Other deals" sections;
- `topStaples` as a source of search terms;
- the exploration terms, which move to Phase 6 for its meal ideas.

## Decisions (made in this plan; challenge them in review, not mid-task)

- **Searches happen when the user asks.** Each time the user goes to Meal planning, the app asks the server for that
  user's recipe deals. The server searches at their store, at that moment, while the screen shows without waiting.
  There is no background job and no bot. The number of searches per load is bounded (open question 11).
- **Results live only in a short-lived in-memory cache.** Search results are cached in the server process by
  `(locationId, term)` for `PRODUCT_CACHE_TTL_MS` (recommended 1 hour; open question 4), so two users at one store, or
  a reload, don't repeat the calls. The cache is never written to Mongo or disk, and a restart empties it. API
  responses about Kroger data are `Cache-Control: no-store`, so the service worker keeps none of it either.
- **Kroger's data is shown exactly as returned.** Brand, description, size, store name and address are displayed
  verbatim: never shortened (no CSS ellipsis either), reworded, re-cased or mapped to our own names. Prices are shown
  as the numbers returned, formatted as dollars, never rounded or recomputed. Normalizing a description to match it
  to an item is internal and never displayed. Our own labels ("On sale", "Your usual") sit beside the data, never
  in it.
- **The store id is saved on the profile** (assumed acceptable; open question 5). `profile.krogerLocationId` holds the
  chosen `locationId` and nothing else about the store: its name and address are fetched through the cache when
  shown. It's set and cleared only through T3's store routes, which check it with Kroger first. The recipe-deals request and
  Phase 7's cart read it from there, so it follows the user across devices. The ZIP code typed into the picker is never kept.
- **No price comparison, ever.** The app keeps where each item is bought (Phase 4), but never shows another store's
  price beside Kroger's. Items bought elsewhere aren't searched at all.
- **Nothing derived from searches is stored.** The server doesn't record which deals a user saw or what was searched.
  Logs carry counts, timings and route patterns only: never terms, ZIP codes or store ids, and never a raw Kroger
  route URL (T3). The daily usage counter stores call counts per endpoint and
  nothing else.
- **Savings show from the start; C2 can turn them off.** Wherever a deal is shown, it has the sale price and the
  regular price, both as Kroger returns them, with no computed "% off". `SHOW_SAVINGS` in shared is `true`; if C2's outcome is C, T8 sets it
  to `false`, and the server then leaves the regular price out of the JSON. Detection and ranking use the discount
  either way.
- **A product is a deal on an item only by a deterministic match.** `matchProductToItem` compares the product's
  normalized name and type with the item's (T4), backed by a reviewed fixture table. No LLM in this phase.
- **Only a recipe's main ingredients are searched and marked.**
  - An ingredient counts when it isn't `bulk` and its product type is in `DEAL_INGREDIENT_TYPES`: `produce`,
    `chicken`, `beef`, `pork`, `turkey`, `seafood`, `tofu`, `pasta`.
  - Dairy (`milk`, `cheese`, `yogurt`, `butter`, `cream`), `egg`, pantry types (spices, oils, flour, sauces, canned
    goods), bread, rice and tortillas don't count.
  - An ingredient with no known type is searched anyway. It counts only if Kroger's categories give its matched
    product a listed type (T4).

  `DEAL_INGREDIENT_TYPES` is one constant, so the list is easy to change.
- **Every Kroger call goes through one adapter that counts it.** It refuses calls past a daily budget
  (`KROGER_PRODUCTS_DAILY_BUDGET`, default 8,000 of the reported 10,000), and the recipe-deals request is rate limited per
  user.
- **`KROGER_MODE` is `real | fake | off`, default `off`.** Off hides the store section and every on-sale mark, and
  404s every Kroger route. `.env.example` sets `fake` for local development. Tests and e2e use the fake adapter and its
  invented catalog. Production can move to `real` as soon as T6 merges: nothing stored depends on it.
- **The app's Kroger token lives in memory only.** Never stored or logged. Per-user OAuth and the cart are Phase 7.
- **Meal planning becomes a lazy screen** (T0, owner decision 2026-12-02). Today it's in the entry chunk, which was
  130.40 kB of 132.0 kB at Phase 4's close. T0 moves it into its own chunk, so the on-sale marks, the request and its
  contract (`lib/recipeDealsApi.ts`) land there, not in the entry chunk. The store picker is in the lazy Preferences
  chunk.

**Rule for every task:** never read, print, or commit `.env` values; `apps/backend/.env.example` has the names. No
real Kroger data in the repo, in tests, in CI artifacts or in this doc: no API responses, product lists with prices, or
real store or location ids (the owner's store says where they live). Local recordings and the C2 comparison sheet
stay in `apps/backend/test/fixtures/kroger/`, which is gitignored, and stay small. The fake catalog is invented. The
hostname anywhere in the repo is `app.example.com`. No test and no CI job calls the real Kroger API.

## What exists today (read before starting)

- **Kroger code:** only the probe scripts in `apps/backend/scripts` (`kroger-probe.ts`, `kroger-auth-probe.ts`,
  `kroger-promos.ts`, `kroger-types.ts`). They load `apps/backend/.env` with `process.loadEnvFile` and call
  `https://api.kroger.com/v1` with `fetch`. The server reads none of the `KROGER_*` variables, and
  [env.ts](../../apps/backend/src/config/env.ts) doesn't validate them (README "Configuration").
- **What the live probes settled** ([deep dive](kroger-api-deep-dive.md), "Verified"):
  - Client-credentials tokens last 30 minutes.
  - Product search returns prices only with `filter.locationId`. `filter.limit` is 1–50, `filter.start` 1–250, and
    `filter.term` 3–127 characters.
  - `price = { regular, promo?, effectiveDate, expirationDate }`, and `promo` is absent when nothing is on sale.
  - The dates are UTC instants: convert them to the store's `hours.timezone` before taking a day. Far-future
    expirations (2099) mean "no stated end". `kroger-promos.ts` already does both.
  - Products carry `categories`, `brand`, `upc`, `organicClaimName`, `nonGmoClaimName`, `manufacturerDeclarations`,
    `allergens`, `receiptDescription`, and `items[]` with `size`, `soldBy`, `inventory.stockLevel` and `fulfillment`.
  - Reported only, not verified: 10,000 Products calls a day and 1,600 Locations calls a day per endpoint.
- **Ledger** ([ledger.ts](../../apps/backend/src/modules/purchases/ledger.ts)): `purchaseItems` per user per item,
  with `stapleScore`, `lapsed` and `usualBrand` derived on read, and `topStaples(items, n)`. Each item keeps its 50
  most-bought products with UPC and brand, from what the user entered. `itemSettings` holds the store (missing or
  `null` means Kroger), a merge (`mergeInto`) and overrides; `resolveItemKey` follows merges.
- **Item identity:** `normalizeItem`, `splitBrand` (with `KROGER_OWN_BRANDS`) and `groceryItemKey` in `items.ts`;
  `productTypeKeyFor` in the `product-types` subpath returns `null` for unmapped items.
- **Profile** (`@todo-app/shared/profile`): product-type rules, `effectiveRule(profile, productTypeKey)`, and
  `PRODUCT_TAGS`, a closed list chosen so each tag can be checked against Kroger's label fields.
- **Stores** (`stores.ts`): `KROGER_STORE_NAMES` and `isKroger`, for the store the user types on an item. Phase 4 T7
  asked this phase to check the list against the chain names the Locations API returns.
- **Routes:** each module registers under `/api` with `requireSession`. `@fastify/rate-limit` is configured per route.
  Every `/api` reply is `private, no-cache` with `Vary: Cookie` unless a route sets its own `Cache-Control`.
- **Recipes and Meal planning:** [MealPlanningView.tsx](../../apps/frontend/src/components/MealPlanningView.tsx) has
  three tabs, and it's in the entry chunk:
  - **Recipes** (`RecipeLibrary`): a grid of recipe cards, and a details dialog listing the ingredients.
  - **Weekly Plan** (`MealPlanBoard`): has a recipe picker dialog.
  - **Shopping List.**

  An ingredient (`recipes.ts`) has `id`, `name`, `quantity`, `storeQuantity` and `bulk`. `bulk` marks a pantry staple,
  which the shopping list caps rather than sums. An ingredient's item is `groceryItemKey(name)`, as in the shopping
  list.
- **Frontend:** no router; [views.ts](../../apps/frontend/src/lib/views.ts) holds the `View` union. Purchase history
  and Preferences are lazy (`LazyScreen`), and their calls live in `lib/profileApi.ts` and `lib/purchasesApi.ts` so
  their contracts stay out of the entry chunk. New UI goes through the repo's prototype-first workflow (the
  `ui-feature` skill).
- **Offline:** the service worker caches API `GET`s per user (NetworkFirst, 24 h) unless the reply is `no-store`.
- **Tests:** the isolation suite runs every endpoint as two users; `collections.indexes.test.ts` checks
  `ensureIndexes`; Playwright runs fully offline, with the axe scan and keyboard-only specs.

## How the work is batched

Nine tasks in five batches. **Every task is its own branch and its own PR** into `main`. Tasks in a batch touch
mostly different files and can run at the same time. A batch starts once every PR in the previous one has merged. C2
starts with batch 1 and takes one full Wednesday-to-Tuesday ad cycle.

| Batch | Tasks (one PR each) | Needs |
|---|---|---|
| 1 — Groundwork | **T0** Lazy Meal planning ∥ **T1** Probes ∥ **T2** Kroger adapter; owner starts **C2** | Phase 4 |
| 2 — Stores and math | **T3** Store lookup API ∥ **T4** Deal math | T3: T2, T1's chain names. T4: T1's vocabulary, T2's product type |
| 3 — Pipeline | **T5** Store picker ∥ **T6** Recipe deals API | T5: T3. T6: T2, T3 (the profile field), T4 |
| 4 — On sale in Meal planning | **T7** Recipe marks and "Good this week" | T0, T5, T6 (its prototype can start in batch 3 from T4's contract) |
| 5 — Close-out | **T8** Docs, roadmap, smoke spec, savings decision | All, C2 |

Known overlaps: T2 and T4 add subpath exports to `packages/shared/package.json` (`kroger`, `deals`). T2 adds env
variables and `krogerUsage` to `collections.ts`. T3 adds `features.kroger` to the session response and
`krogerLocationId` to the profile contract and mapper; T5, T6 and T7 read it. T7 touches `App.tsx`,
`MealPlanningView.tsx`, `RecipeLibrary.tsx` and `MealPlanBoard.tsx`.

**Rules for every PR** (Phase 4's, plus Kroger's). `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm e2e` are green,
and CI is green. A new endpoint is added to the isolation suite. A new collection's indexes are in `ensureIndexes` and
its test. A new view, dialog or state is in the axe scan, has a keyboard-only spec, and disables its writes offline.
New colors go into the contrast test. The bundle budget passes; raise it only with a reason written into this doc.
Nothing calls the real Kroger API outside the probe and smoke scripts. Nothing stores Kroger response data outside the
in-memory cache. Logs never contain a token, a credential, a search term or a response body. Keep the PR to its task;
anything found for a later task goes under Findings with that task's number, and anything built differently from this
doc is written into the doc in the same PR.

## The owner's checks

### C1 — Acceptable Use Policy (done 2026-12-01)
Read in a browser and summarized in the deep dive. It led to this revision. It states no rate limits and no cache
lifetime for product data; open questions 4 and 6 cover those.

### C2 — Loyalty-card week (deep-dive checklist item 6)
Does the API's `promo` price match what a card holder pays? The plan assumes it does and shows savings from the start;
this week confirms it, or turns savings off.
- **When:** one ad cycle, Wednesday to Tuesday. Check on Wednesday, Saturday and Tuesday.
- **How:** run `pnpm kroger:promos -- --location <your store> --terms "<about 15 items you buy>" --csv` (T1 adds `--csv`).
  It writes a sheet to `apps/backend/test/fixtures/kroger/` (gitignored) with the API's prices and empty columns. Fill
  them in from the Kroger app, signed in with your card, set to the same store: the shelf price, the card price, and
  whether a digital coupon is offered. Delete the sheet once the outcome is recorded.
- **What goes in the repo:** the dates, the number of items checked, how many API promo prices equaled the card price,
  how many card-only or digital-coupon prices the API lacked, and the outcome. No prices, product names, or store.
- **Outcomes**, applied by T8, or, since C2 runs after T8, by the change that records it (see C2's record below):
  - **A:** the API promo equals the card price for at least 14 of 15 items: show savings.
  - **B:** the API promo matches when present but misses digital coupons: show savings, with "Digital coupons aren't
    included" on the screen.
  - **C:** the API promo is the non-card price, or is often wrong: turn savings off and show sale prices only.

#### C2 record

Not run yet (2026-12-07). The next ad cycle starts Wednesday 2026-12-09. When it's done, fill this in with counts only:
no prices, product names or store.

| What | Result |
|---|---|
| Dates checked | |
| Items checked | |
| API promo equal to the card price | |
| Card-only or digital-coupon prices the API lacked | |
| Outcome (A, B or C) | |

Then apply the outcome:
- **A or B:** no change. T7 already shows "Prices come from Kroger for your store. Digital coupons aren't included."
  under every list of deals. Under A, keep that line unless the week found the API's sale prices include digital
  coupons.
- **C:** set `SHOW_SAVINGS = false` in `packages/shared/src/recipe-deals.ts`, so the regular price is left out.

## Batch 1 — Groundwork

### T0 — Meal planning loads lazily
Frees room in the entry chunk before T7 adds to Meal planning. No Kroger code; it can merge at any time.
- **The screen:** `MealPlanningView` (with `RecipeLibrary`, `MealPlanBoard` and `ShoppingListPanel`) loads through
  `lazyScreen`, as Preferences and Purchase history do. `useMealPlanning` stays in `App.tsx`: the data still loads at
  sign-in, and only the screen's code waits.
- **Their own modules:** anything only Meal planning uses moves into the chunk with it, such as recipe colors and
  shopping-list helpers. Code the entry chunk still needs stays put.
- **Tests:**
  - the existing Meal planning e2e specs pass unchanged, with the loading state in between;
  - the screen works offline once it has been opened online, as the other lazy screens do;
  - the axe scan covers the loading state.
- **Bundle:** record the entry chunk's size before and after in Findings, and lower the budget to fit with the usual
  margin.

**Done when:** Meal planning is its own chunk, the entry chunk is smaller by about its size, and the tests pass.

### T1 — Probes: store chains, label and category vocabulary, prices by weight, latency
Settles what T3 and T4 need to map and what T6 needs to size. Probe code, deep-dive updates, and Findings; no app
behavior changes. The surveys are one-off development runs, kept small, not a crawl.
- **`kroger:probe -- --locations-survey --zips <zip,zip,…>`:** for each ZIP (one per banner region; the person running
  it passes them, and the script holds none), call `/locations?filter.zipCode.near=<zip>&filter.limit=10`. Tally:
  - the distinct `chain` values, and the store `name` each comes with;
  - how often `hours.timezone` is missing or not a valid IANA zone;
  - the `departments` names, looking for one that means pickup;
  - whether `filter.chain` and `filter.radiusInMiles` are accepted, and the result order (nearest first?);
  - whether Harris Teeter stores appear.
- **`kroger:probe -- --catalog-survey --location <id> [--terms …]`:** about 30 terms across departments. Tally:
  - distinct `categories` values;
  - distinct `manufacturerDeclarations`, `organicClaimName` and `nonGmoClaimName` values, and allergen names with
    their containment levels (how gluten and wheat are named);
  - `soldBy` values, and for by-weight items what `price.regular` is (per pound, or per package estimate), and any
    per-unit price fields;
  - how often a product has more than one entry in `items[]`, and whether they differ in price;
  - whether `effectiveDate` is the promo's start or the price's, and how many promos carry a far-future expiry;
  - **latency:** each search's time, at concurrency 1 and 4, to size T6's per-load term count and time limit.
- Both print their tallies and write them to the gitignored directory; raw responses are not kept.
- **`kroger:promos -- --csv`:** writes C2's comparison sheet.
- **Deep dive:** add the findings to "Verified", and close the questions they settle.
- **Findings for T3 and T4** (in this doc): the chain codes, the category and label vocabulary, the by-weight pricing
  answer and the latencies. Only taxonomy strings and counts go in the repo, never products or prices (open question
  7).

**Done when:** the surveys have run, the deep dive and this doc's Findings carry the vocabulary, and C2 has its sheet.

### T2 — Kroger adapter
The testing seam the roadmap names (`KrogerClient` in `apps/backend/src/lib/adapters/`), the env, the in-memory
cache and the usage counter. Nothing calls it until T3.
- **Contracts** (`packages/shared/src/kroger.ts`, the subpath `@todo-app/shared/kroger`). Every string field holds
  Kroger's value unchanged; a value that's missing is `null`, never filled in.
  ```ts
  krogerStoreSchema = z.object({
    locationId: z.string().regex(/^[0-9A-Za-z]{8}$/),   // T1 confirms the pattern
    chain: z.string(), name: z.string(),
    address: z.object({ addressLine1: z.string(), city: z.string(), state: z.string(), zipCode: z.string() }),
    timezone: z.string().nullable(),   // null when Kroger's is missing or not a real zone
    pickup: z.boolean().nullable(),    // null when T1 finds no way to tell
  });
  krogerProductSchema = z.object({
    productId: z.string(), upc: z.string(), brand: z.string().nullable(), description: z.string(),
    categories: z.array(z.string()), size: z.string().nullable(), soldBy: z.string().nullable(),
    price: z.object({ regular: z.number().positive(), promo: z.number().positive().nullable(),
                      effectiveAt: z.string().datetime().nullable(),
                      expiresAt: z.string().datetime().nullable() }).nullable(),
    stockLevel: z.string().nullable(),
    fulfillment: z.object({ curbside: z.boolean(), delivery: z.boolean(), inStore: z.boolean(),
                            shipToHome: z.boolean() }).nullable(),
    labels: z.object({ organicClaim: z.string().nullable(), nonGmoClaim: z.string().nullable(),
                       declarations: z.array(z.string()),
                       allergens: z.array(z.object({ name: z.string(), level: z.string() })) }),
  });
  ```
- **Interface** (`lib/adapters/kroger/client.ts`):
  ```ts
  interface KrogerClient {
    findStores(q: { zip: string; limit?: number }, signal?: AbortSignal): Promise<KrogerStore[]>;
    getStore(locationId: string, signal?: AbortSignal): Promise<KrogerStore | null>;
    searchProducts(q: { term: string; locationId: string; limit?: number }, signal?: AbortSignal)
      : Promise<KrogerProduct[]>;
    getProduct(idOrUpc: string, locationId: string, signal?: AbortSignal): Promise<KrogerProduct | null>; // Phase 7
  }
  class KrogerError extends Error { kind: "rateLimited" | "unavailable" | "badRequest" | "budget"; retryAfterMs? }
  ```
- **Parsing** (`parse.ts`): each raw record is checked on its own and mapped to the contract, leaving out the fields
  the app doesn't use (the policy allows omitting irrelevant parts). A record that fails is skipped and counted, and
  the call logs the count once, never the body. A product's price comes from its first item that has one (T1 says
  whether that's enough). Dates that don't parse, and timezones `Intl.DateTimeFormat` refuses, become `null`.
- **Real client** (`real.ts`):
  - Base URL `https://api.kroger.com/v1`, a constant.
  - The token: client credentials with scope `product.compact`, cached in memory, refreshed when under 5 minutes
    remain. Single flight: callers waiting on a refresh share one request. A 401 drops the token and retries that
    call once.
  - Each request times out after 10 s (`AbortSignal.timeout`, combined with the caller's signal via `AbortSignal.any`).
  - Every call is a GET: a network error, a timeout or a 5xx is retried twice with jittered backoff (about 0.5 s,
    then 2 s), then thrown as `unavailable`. A 429 is never retried: it throws `rateLimited` with `Retry-After` when
    given, and the client refuses further calls until then. Other 4xx throw `badRequest`.
  - At most 4 requests in flight across the process.
  - Logs: the endpoint name (`products`, `locations`, `token`), status and duration only.
- **In-memory cache** (`cache.ts`): wraps any client. `searchProducts` results by `(locationId, term)` and
  `getStore` results by `locationId`, for `PRODUCT_CACHE_TTL_MS` and `STORE_CACHE_TTL_MS` (both 1 hour, open
  question 4), at most `CACHE_MAX_ENTRIES` (5,000, least recently used out). Concurrent misses for one key share one
  request. Errors aren't cached. Never persisted.
- **Usage and budget** (`usage.ts`): every request, the token's included, does `$inc` on
  `krogerUsage { day: utcDay(), endpoint, count }` (unique `(day, endpoint)`, TTL 35 days). A Products call past
  `KROGER_PRODUCTS_DAILY_BUDGET`, or a Locations call past `KROGER_LOCATIONS_DAILY_BUDGET`, throws `budget`. Kroger's
  reset time is unknown, so the UTC day is a conservative stand-in. Cache hits don't count.
- **Fake client** (`fake.ts`, `fake-catalog.ts`), served in `fake` mode and used by every test:
  - Three invented stores: one in `America/New_York`, one in `America/Los_Angeles`, one with no time zone. ZIP codes
    `00001`–`00003`, ids `00000001`–`00000003`, addresses on "Example St".
  - About 60 invented products over about 20 terms, with invented brands plus "Kroger" and "Simple Truth" for
    `splitBrand`'s own-brand rule. They cover: a promo; no promo; a promo not below regular; an expired promo; a
    not-yet-started one (if T1 finds promos have a start); a far-future expiry; a by-weight item; an out-of-stock item;
    gluten-free and plain pasta; an organic claim; a brand to avoid; cheese, eggs
    and olive oil on sale (which must not count); an organic and a plain onion, both on sale; a near miss for relevance ("chicken thigh
    seasoning"); and a second store with different promos.
  - Promo windows are offsets from the fake's clock (`now()`, injectable), so tests and e2e never go stale. An expiry
    lands at 23:59:59.999 store-local, as Kroger's do.
  - Search matches the term's words against descriptions and categories, deterministically. Without a `locationId` it
    returns no prices, like the real API. An optional delay per call, for loading states in e2e.
  - Fault injection (`failNext({ kind })`) and a call log.
- **Env** (`env.ts`; `.env.example` gets each with a comment):
  - `KROGER_MODE`: `real | fake | off`, default `off`. `.env.example` sets `fake`.
  - `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET`: required when the mode is `real`, and refused while they hold the
    example values, as `COOKIE_SECRET` is.
  - `KROGER_PRODUCTS_DAILY_BUDGET` (default 8,000) and `KROGER_LOCATIONS_DAILY_BUDGET` (default 1,200).
  - `KROGER_REDIRECT_URI` stays for Phase 7.
  - `buildApp({ kroger })` takes a client, as a test seam; otherwise the mode picks one.
- **Live smoke** (`pnpm kroger:smoke -- --zip <zip>`): the real adapter end to end (find stores, get one, three
  searches). Prints counts, skipped-record counts and timings only. Opt-in; never in CI.
- **Tests** (every one with an injected `fetch`; none touches the network):
  - Parsing: hand-written raw records in the API's shape, covering a missing price, an absent promo, bad dates, extra
    fields, a bad timezone and a malformed record that is skipped. Strings come through unchanged.
  - Token: single flight, refresh before expiry with an injected clock, a 401 refreshes and retries once.
  - Retries: 5xx twice then `unavailable`; 429 not retried, carries `retryAfterMs`, and blocks calls until then; a
    timeout.
  - Cache: a hit makes no call and isn't counted; expiry; concurrent misses share a call; errors aren't cached; the
    size cap.
  - Usage: counts per endpoint; the budget refusals.
  - Env: `real` without credentials or with the example values stops startup; `off` needs nothing.
  - The fake: no prices without a store; promo windows follow its clock.
  - Indexes test: `krogerUsage`.

**Done when:** the tests pass; `kroger:smoke` works against the real API on the owner's machine; nothing in the app
calls the adapter yet.

## Batch 2 — Stores and math

### T3 — Store lookup API
Roadmap "Store selection: Locations API by zip; `krogerLocationId` saved on the profile" (see Decisions).
- **Routes** (`modules/kroger/routes.ts`, under `/api/kroger`, with `requireSession`; 404 when the mode is `off`;
  every reply `Cache-Control: no-store`):
  - `GET /stores?zip=12345` → `{ stores: [{ ...KrogerStore, selectable, reason }] }`, at most 10, in the API's order.
    - The ZIP must be five digits (400 "Enter a 5-digit ZIP code"). It isn't logged or stored.
    - A store with no usable time zone isn't selectable ("Kroger doesn't list this store's time zone, so its sale
      dates can't be shown").
    - A chain whose cart isn't Kroger's (Harris Teeter, if T1 finds it) is left out (open question 8).
    - Rate limit: 20 a day per user. Past the Locations budget: 503 "Store search is busy; try again later".
  - `GET /store` → `{ locationId, store }`: the id on the user's profile, and that store through the cache, for
    showing it. `store` is null when none is chosen (`locationId` null too, without a call) or Kroger stopped listing
    it, so the two are told apart; T5's review found a single 404 for both left the section unable to tell "removed
    on another device" from "gone". Only the user's own: no route looks a store up by id. Rate limit: 10 a minute per
    user.
  - `PUT /store { locationId }` → `{ store }`. Checks the id's pattern (400), gets the store through the cache (404
    when Kroger doesn't know it), refuses one that isn't selectable (400 with its reason), then sets
    `profile.krogerLocationId`. Rate limit: 20 a day per user.
  - `DELETE /store` → 204, and clears it.
- **The profile** (`profile.ts`, the mapper): `krogerLocationId: string | null`, `null` for existing profiles. It's in
  `profileSchema` so `GET /api/profile` returns it, but not in `updateProfileRequestSchema`: only the routes above
  write it, so it's always an id Kroger knew. No store record is kept outside the adapter's cache.
- **Chains** (`KROGER_CHAINS` in `kroger-vocabulary.ts`, used by `stores.ts`): the chain codes T1 found, used only to decide which stores can be chosen
  and to check `KROGER_STORE_NAMES`. A test checks that each chain's stores are covered by `isKroger` or are one of the
  generic banners Phase 4 left out on purpose (Phase 4 T7's findings). Store names are shown as Kroger returns them,
  never through this map.
- **Request logs** (`app.ts`): Fastify's request logger records each request's URL. Here that would put the ZIP
  (`?zip=`) in the logs, even though the handlers log nothing.
  - For `/api/kroger/*` and `/api/recipe-deals`, a `req` serializer logs the route pattern
    (`request.routeOptions.url`, such as `/api/kroger/stores`) with no query string, in place of the URL.
  - Error logs from `setErrorHandler` use the same serialized request.
  - `PUT /store` carries the id in its body, and bodies aren't logged.
  - Other routes keep logging as they do today.
- **`features.kroger`** on `GET /api/auth/session`: `true` unless the mode is `off`. The frontend shows the store
  section (T5) and the on-sale marks (T7) by it.
- **Tests:** ZIP validation; the fake's stores come back verbatim; the no-timezone store isn't selectable and `PUT`
  refuses it; an unknown id is a 404 on both; `PUT` then `GET /api/profile` shows the id, and `DELETE` clears it;
  `PATCH /api/profile` with `krogerLocationId` is refused; the rate limits; the budget's 503; `no-store` on the
  lookups; mode `off` 404s and sets `features.kroger` to `false`; isolation (user A's store never appears on B's
  profile); a captured-log test (the logger writing to a test stream) that runs a ZIP search, a lookup by id and a
  failing lookup, then finds neither the ZIP nor the id in any line, only the route patterns.

**Done when:** the tests pass; the API finds stores by ZIP, returns one by id, and saves the chosen id on the profile
and nothing else about it.

### T4 — Deal math (shared, pure)
Everything that decides what a deal is and how it ranks, as pure functions with tables of cases, in
`packages/shared/src/deals.ts` and `kroger-vocabulary.ts` (the subpath `@todo-app/shared/deals`).
- **Recipe-shaped input:** the term selection and recipe ranking take `{ id, ingredients: { id, name, bulk }[] }`, not
  only saved recipes, so Phase 6's ideas can go through them unchanged.
- **Product labels → tags:** `productTags(product): ProductTag[]`, through `KROGER_DECLARATION_TAGS` (T1's vocabulary).
  - `organic`: an organic claim, or an "Organic" declaration. `nonGmo`: a non-GMO claim, or a "GMO Free"-type
    declaration. `kosher`, `vegan`, `vegetarian`, `dairyFree`, `nutFree`, `lowSodium`, `noSugarAdded`: their
    declarations, as T1 names them.
  - `glutenFree`: a gluten-free declaration, and no allergen that "Contains" gluten or wheat.
  - A tag is present only on a positive label. Its absence means unknown, never "doesn't have": a rule that requires a
    tag is met only by a product that declares it. Tags are shown as our labels beside the product ("labeled
    gluten-free"), never written into its description (deep dive: best effort, not a medical guarantee).
- **A product's item and type** (internal, never displayed):
  - `productItemKey(product)`: `normalizeItem` of the description with the brand taken off (`splitBrand`, or the
    `brand` field when it leads the description without a mark).
  - `productTypeForProduct(itemKey, categories)`: `productTypeKeyFor(itemKey)`, else the first category in
    `KROGER_CATEGORY_TYPES` (from T1), else `null`. Categories that span types stay unmapped. Computed per request,
    never stored.
- **Relevance:** `matchProductToItem(itemKey, product): "exact" | "close" | null`.
  - `exact`: the product's item key equals the item key.
  - `close`: the item key's words appear in order, as whole words, in the product's item key, and the two product
    types agree. Where the item's type is unknown, the product's key must end with the item key.
  - Fixtures (`packages/shared/test/fixtures/product-matches.ts`): at least 60 **invented** product titles in Kroger's
    style, each against one or more item keys, with the expected result. Near misses must be `null` ("chicken thigh
    seasoning" for `chicken thigh`, "tomato sauce" for `tomato`, "egg noodles" for `egg`). The table is reviewed in the
    PR, as Phase 4 T2's was.
- **Deal detection:** `detectDeal(price, { now, timezone })` → `{ discount, expiresAt, endsDay, noStatedEnd } | null`.
  - A deal needs a promo below a positive regular price, a discount of at least `DEAL_MIN_DISCOUNT` (0.10) and an
    amount off of at least `DEAL_MIN_AMOUNT_OFF` ($0.25) (open question 2), and a promo that hasn't ended (and has
    started, if T1 finds `effectiveDate` is its start).
  - `endsDay`: the expiry's calendar day in the store's time zone (a display of Kroger's date, not a change to it). An
    expiry more than `NO_STATED_END_DAYS` out (180; T1's tally may change it) is `noStatedEnd` with no day.
  - `calendar.ts` gains `dayInZone(instant, timezone)`.
- **Which ingredients count:** `DEAL_INGREDIENT_TYPES` (see Decisions) and
  `ingredientCounts(ingredient, productTypeKey)`, which returns:
  - `false` when the ingredient is `bulk`;
  - `true` when the type is listed;
  - `"unknown"` when the type is `null`. Such an ingredient is searched, and each matched product's type settles it.
- **Terms for one load:** `selectRecipeTerms({ recipes, settings })`.
  - `searchTermFor(itemKey)`: the key when it is 3–127 characters and `normalizeItem(key) === key`, else `null`.
  - Every saved recipe's ingredients go through `groceryItemKey(name)`, resolved through merges.
  - Kept: those that count or are unknown, minus items bought elsewhere and duplicates.
  - Ordered by the number of recipes using them, at most `RECIPE_TERMS_MAX` (40) (open question 11).
  - Returns the terms, and `ingredientItems`: a map from each counted ingredient's id to its resolved item key. It
    includes ingredients whose term fell past the cap, which simply have no deals. Merges are resolved here, once,
    and nothing after this re-derives an ingredient's item from its name.
- **Deals per ingredient:** `ingredientDeals({ products, terms, purchaseItems, settings, profile, now, timezone })` →
  `Map<itemKey, Deal[]>`.
  - **Which products count for an item:** `matchProductToItem` gives `exact`, or `close` (which already needs the
    types to agree); `productTypeForProduct` gives a type in `DEAL_INGREDIENT_TYPES`; and `detectDeal` finds a deal.
    A product counts for every item it matches this way, so a red onion on sale can mark both a "red onion" recipe
    and an "onion" one. Within one item's deals, a product appears once.
  - **Left out:** products of an avoided brand or tag, and products missing a tag the item's type requires. They
    don't make an ingredient "on sale".
  - **Order within an item:**
    1. a product the user has bought before (its UPC is in the item's products), labeled "Your usual";
    2. products a rule prefers ("prefers organic produce");
    3. `exact` matches before `close` ones;
    4. the rest, by discount.
  - Notes are built here, in plain language, so the screen and Phase 6's prompt read the same words.
- **Ranking recipes:** `rankRecipesOnSale({ recipes, ingredientItems, dealsByItem })` →
  `[{ recipeId, updatedAt, onSale: [{ ingredientId, itemKey }], onSaleCount, mainCount }]`. An ingredient's item
  comes from `ingredientItems`, so a recipe's "red onion" merged into `onion` is marked by an onion deal.
  - Only recipes with at least one ingredient on sale.
  - Counts are of items, not lines. `mainCount` is the number of the recipe's items that count, unknown ones
    included. `onSaleCount` is the number of those on sale, and is the chip's number. A recipe that lists onion on
    two lines has one onion: `onSale` lists both lines, so each is marked, but it counts once.
  - Ordered by `onSaleCount`, then the share of `mainCount` on sale, then the best discount, then the name (open
    question 13).
  - "Good this week" is the first `GOOD_THIS_WEEK_MAX` (4).
- **Contract:** `recipeDealsResponseSchema` (T6 fills it) and `SHOW_SAVINGS = true` (C2 may turn it off).
- **Tests:**
  - **Tags:** the tag table.
  - **Categories:** the category mapping.
  - **Relevance:** the relevance table.
  - **Detection:** the detection table:
    - each threshold;
    - promo absent, equal and above;
    - expired;
    - far-future;
    - the zone cases: `04:59:59.999Z` is the previous day in New York, and `07:59:59Z` is Dec 1 in Los Angeles but
      Dec 2 in New York.
  - **Which ingredients count:** `bulk`, dairy, eggs, pantry, produce, proteins, pasta, unknown.
  - **Term selection:** the cap; order by recipe count; merges resolved; items bought elsewhere left out; bad terms
    dropped; duplicates merged.
  - **Deals per ingredient:**
    - a product matching both `red onion` and `onion` counts for both, once in each;
    - within an item, `exact` comes before `close`;
    - avoided and rule-failing products are left out;
    - your usual comes first;
    - a cheese product matched to an unknown-type ingredient doesn't count.
  - **Ranking:** count, then share, then discount; a recipe with nothing on sale is left out; an ingredient merged
    into another item is marked by that item's deal.

**Done when:** the tests pass and the relevance table has been reviewed. No app behavior changes.

## Batch 3 — Pipeline

### T5 — Store picker (frontend)
In the Preferences screen, so it's in that lazy chunk. Prototype it first (`ui-feature`).
- **Saved on the profile:** the screen reads `krogerLocationId` from the profile it already loads, and writes through
  `PUT` and `DELETE /api/kroger/store` (T3).
- **"Your Kroger store"** section, first on the screen, shown when `features.kroger` is on:
  - With a store: its name and address as Kroger returns them (`GET /api/kroger/store`), and "Meal planning checks this
    store's sales for your recipes." Buttons: **Change store** and **Remove**.
  - Without: "Choose the Kroger store you shop at to see its sales." and **Choose a store**.
  - Offline: "Store details need a connection" without its details (the lookup is `no-store`), and the buttons
    disabled.
- **The dialog** (`Dialog`):
  - A ZIP code field (`inputMode="numeric"`, `autocomplete="postal-code"`), validated as the API does, and **Search**.
  - The results as a list under the heading "Stores near 12345": each store shows Kroger's name and address, in full
    (no truncation; long ones wrap), and its own **Use this store** button (owner decision 2026-12-03, from the
    prototype, over a radio group and a confirm button). A store that can't be chosen has no button and shows its
    reason; the saved store is tagged "Your store" and has no button either.
  - **Use this store** saves that store (`PUT /api/kroger/store`) and closes; a refusal shows in the dialog.
  - Announced: "4 stores found", "No Kroger stores found near 12345", and the chosen store's name. Errors go to the
    field, or into the dialog, since the app's `ErrorBanner` is behind the modal.
- API calls in `lib/krogerApi.ts`, imported only by lazy chunks.
- **Tests:**
  - Unit: ZIP validation; results with a disabled store; a save error shows in the dialog.
  - e2e (fake mode): search `00001`, choose a store, reload, and it's there; change it; remove it; sign out and in as
    another user, and there's no store; sign back in as the first, and it's there. A keyboard-only spec.
  - axe states: no store; a store chosen; the dialog empty, with results, with a ZIP error, and with no results.

**Done when:** the tests pass; the section is in the Preferences chunk, and the entry chunk is unchanged.

### T6 — Recipe deals API
- **`GET /api/recipe-deals`** (`modules/kroger/recipe-deals.ts`, `requireSession`; 404 when the mode is `off`;
  `Cache-Control: no-store`):
  1. Read the user's `krogerLocationId`, and get the store through the cache.
     - The id is `null`: 409 "Choose your Kroger store first".
     - Kroger doesn't know the store, or it has no time zone: 409 "Your store is no longer listed; choose it again".
  2. Read the user's recipes, item settings, purchase items (for "Your usual") and profile. `selectRecipeTerms`.
  3. Search each term through the cached adapter, at most 4 at a time, and answer within `DEALS_TIME_LIMIT_MS`
     (8 s, from T1's latencies; owner decision 2026-12-03). Terms not finished in time are counted as skipped, and
     their searches carry on after the answer, so the cache holds every term for the next visit. A failed term is
     counted, not retried.
     - `budget` or `rateLimited`: stop searching and answer with what's done, `partial: true`.
  4. Add `productItemKey`, `productTypeForProduct` and `productTags` to each product, then `ingredientDeals` with the
     store's time zone and the current time, then `rankRecipesOnSale` with `selectRecipeTerms`' `ingredientItems`.
  5. Answer. Nothing from steps 3–4 is written anywhere.
- **Response** (`recipeDealsResponseSchema`):
  ```ts
  { store: { name: string },                 // as Kroger returns it
    checkedAt: string,                       // when the prices were read (the oldest cache entry used)
    partial: boolean, termsChecked: number, termsSkipped: number,
    showSavings: boolean,
    recipes: { recipeId: string; updatedAt: string;   // the recipe version these marks were computed from
               onSale: { ingredientId: string; itemKey: string }[];   // every line, for marking
               onSaleCount: number; mainCount: number }[],            // items, each once; the chip shows onSaleCount
                                             // ranked; only recipes with something on sale
    deals: Record<string, Deal[]> }          // by itemKey; only items with a deal
  Deal = { productId, brand: string | null, description: string, size: string | null, soldBy: string | null,
           promoPrice: number, regularPrice: number | null,    // regularPrice null unless showSavings
           endsDay: Day | null, tags: ProductTag[], notes: string[], usual: boolean, stockLevel: string | null }
  ```
  The response names ingredients by id, so the screen marks them without normalizing names itself. `brand`, `description`, `size` and the prices are Kroger's values unchanged. There is no
  percentage field.
- **Rate limit:** 20 a minute per user. A second request from the same user while one is running waits for it rather
  than searching again.
- **Tests:**
  - **Ranking:** a recipe with chicken thighs and an onion on sale ranks above one with only an onion.
  - **What never marks a recipe:** a sale on cheese, eggs or olive oil, or on a `bulk` ingredient.
  - **Rules:** with "pasta: always gluten-free", only the gluten-free pasta's sale marks a pasta recipe.
  - **Order within an item:** the usual brand comes first.
  - **Kroger's data:** the fake's description and brand come through byte for byte.
  - **Savings:** the regular price is in the JSON, and is `null` when `SHOW_SAVINGS` is false (the test flips it).
  - **The cache:** a second request within its life makes no Kroger calls; two users at one store share it.
  - **Partial answers:** the time limit and a `budget` stop answer `partial` with counts.
  - **Nothing stored:** nothing is written to Mongo but the usage counter (a test lists the collections before and
    after).
  - **Store problems:** no store chosen, and a stored id Kroger no longer knows, are 409s.
  - **The rest:** `no-store`; the rate limit; isolation (user B's recipes and store never change A's results).

**Done when:** the tests pass; in fake mode, `GET /api/recipe-deals` ranks a seeded user's recipes by their on-sale
main ingredients and stores nothing.

## Batch 4 — On sale in Meal planning

### T7 — Recipe marks and "Good this week"
Prototype first (`ui-feature`) from T4's contract and the fake catalog; the prototype can start during batch 3. Sales
appear as notes on the user's recipes, never as a list of products to browse.
- **When it loads:**
  - Each time the user goes to Meal planning (and on first load when that's the view), the app requests
    `GET /api/recipe-deals` in the background, if `features.kroger` is on and a store is saved.
  - The screen renders at once, and the marks appear when the answer arrives.
  - The answer is kept in memory for the session and replaced on the next visit. The server's cache makes a repeat
    within the hour cheap.
  - **After a recipe is created, edited or deleted, it requests again.** Saving a recipe rebuilds its ingredients
    with new ids (`updateRecipe` in `modules/recipes/service.ts`), even for a rename, so the old marks can't be
    reused.
  - **Only the newest answer applies:** each request takes a sequence number, and an answer from an older request is
    dropped.
  - **Marks must match the recipe's version:** a recipe's marks show only while its `updatedAt` equals the one in the
    answer. Until the new answer arrives, an edited recipe shows no chip and no markers rather than stale ones.
  - Nothing is requested on other views, and the service worker caches nothing.
- **Recipe cards** (Recipes tab): a chip, "2 on sale", on each recipe with on-sale ingredients. It's text, not color
  alone.
- **"Good this week,"** at the top of the Recipes tab:
  - Up to 4 recipes from the top of the ranking, each with its chip and its on-sale ingredients named ("Chicken
    thighs, onion"). Choosing one opens its details.
  - Under the heading: "Sales at {store name} · checked 10:42 AM".
  - Left out when nothing is on sale.
- **Recipe details** (the existing dialog): each on-sale ingredient gets an "On sale" marker. A disclosure under it
  ("See the deal", `aria-expanded`) shows its deals, as a lazy component. Each deal shows:
  - brand, description and size in full, as Kroger returns them (wrapping, never truncated);
  - "Sale $3.99 · Regular $4.29";
  - "Sale ends Tue, Dec 8", formatted with `timeZone: "UTC"` as `formatDueLabel` does, and nothing for no stated end;
  - our labels beside it: "Your usual", "labeled organic", low stock.

  Under the deals: "Prices come from Kroger for your store. Digital coupons aren't included." Final wording in review.
- **Weekly Plan's recipe picker:** the same chip on each row, so what's on sale shows while choosing what to cook. The
  order doesn't change.
- **States:**
  - **No store saved:** in place of "Good this week", one line: "Choose your Kroger store in Preferences to see which
    ingredients are on sale", linking there.
  - **Loading:** no spinner over the recipes. "Checking sales at your store…" appears in the row's place, announced
    once.
  - **Partial:** the marks found, and "Some ingredients couldn't be checked." under the heading.
  - **Error or offline:** no marks. An error leaves "Sales couldn't be checked right now" in the row's place; offline
    relies on the app's offline banner.
- **Money and announcements:** money goes through `Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })`.
  When ready, it announces once: "3 recipes have ingredients on sale this week."
- **Tests:**
  - **Unit:**
    - chips and the row render from a response; a recipe not in it has no chip;
    - after an edit, the recipe's marks are hidden until a new answer arrives, and a late answer from an older
      request is ignored;
    - a recipe whose `updatedAt` differs from the answer's shows no marks;
    - the details mark the right ingredients by id;
    - descriptions render in full with no ellipsis style;
    - no "Regular" text when `showSavings` is false;
    - end days in three zones;
    - the disclosure; each state.
  - **e2e** (fake mode):
    1. Save two recipes: one with chicken thighs and onion, one with cheese, eggs and olive oil.
    2. Choose store `00000001` and open Meal planning.
    3. The first recipe is in "Good this week" with "2 on sale"; the second has no chip.
    4. Its details show the chicken deal with the usual brand first. A "prefers organic produce" rule puts the
       organic onion first.
    5. Leaving Meal planning and coming back requests again. Renaming the first recipe hides its chip, which comes
       back with the next answer.
    6. Offline shows no marks.

    Plus a keyboard-only spec.
  - **axe states:** no store, loading, partial, marks shown, details with a deal expanded. New colors go in the
    contrast test.
- **Bundle:** the additions land in Meal planning's chunk (T0); record that the entry chunk is unchanged.

**Done when:** the tests pass; opening Meal planning marks a seeded user's recipes from the real API route on the
fake adapter.

## Batch 5 — Close-out

### T8 — Docs, roadmap, smoke spec, savings decision
- **Savings:** apply C2's outcome. A: nothing changes. B: add the digital-coupon line. C: `SHOW_SAVINGS = false`.
  Record C2's counts and outcome under Findings (counts only).
- **Kroger's reply:** if it has come, record it under Findings and undo any assumption it rejects (see
  [Assumed answers](#assumed-answers-2026-12-02)). If not, leave the assumptions marked as such.
- **README:**
  - "Configuration": `KROGER_MODE` and the two budgets; the server now reads the credentials in `real` mode.
  - A "Kroger prices and deals" section: the acceptable-use rules the app follows (searches only when asked, an
    in-memory cache of an hour, data shown as returned, only the store id kept, no price comparison), the budget, and
    the savings flag.
  - "Current scope", "Testing" (the fake adapter, the new specs) and "Accessibility scan" (the new states).
- **`e2e/smoke.spec.ts`** gains: choose a store in Preferences, then Meal planning marks a recipe's ingredient on
  sale.
- **`v2-roadmap.md`:**
  - the Phase 5 status line and its departures (sales through recipes, not a Deals screen);
  - the collections table (`krogerUsage` added; `priceSnapshots` dropped);
  - the env list;
  - the Jobs section;
  - open questions 2 and 3.
- **Cart-builder spec:** Phase 7 searches live through the cached adapter; `productTags` and `matchProductToItem` are
  the functions to build its matcher on; the store id comes from the profile.
- **This doc:** the status line, and each Findings item closed with the task that handled it.
- **Production check (recommended, doesn't block):** with `KROGER_MODE=real`, choose your store, open Meal planning:
  the marked ingredients make sense, and five of the deals agree with the Kroger app. Record the date and the counts here.

#### Production check record

Not run yet: Kroger is still off in production (2026-12-07). To run it, set `KROGER_MODE=real`, `KROGER_CLIENT_ID`
and `KROGER_CLIENT_SECRET` on Railway (README "Deployment"). Then record the date and each line's result, with counts
only: no store, prices or product names.

| Line | Check | Result |
|---|---|---|
| 1 | Choose your store in Preferences; it's still there after a reload | |
| 2 | Open Meal planning: the marked ingredients make sense for your recipes | |
| 3 | Five of the deals shown agree with the Kroger app at the same store (how many of 5) | |

**Done when:** the docs say what the phase built and how it departed from the roadmap; CI is green.

## Deferred or ruled out

- **Ruled out by the Acceptable Use Policy:** nightly snapshots and any stored price data; price history and
  stock-up alerts; comparing Kroger's prices with another store's; a stored cache of Kroger categories for item types
  (Phase 4's deferral; an item's type comes from the curated map or the user's own setting).
- **The `jobs` collection:** nothing needs it now. Phase 6 brings it only if it gets background work the policy allows.
- Matching pasted receipt lines to products by `receiptDescription` (Phase 4's deferral): it would need a live lookup
  per line, not snapshots. Revisit with Phase 7's live search.
- Pricing whole recipes and the shopping list: Phase 6 prices drafts live, and the cart builder prices lists.
- A live product search screen, and lookup by UPC (Phase 7).
- **A Deals screen, or any list of sales to browse** (owner decision, 2026-12-02). Sales show up only through recipes,
  and through Phase 6's meal ideas.
- **Staples on sale** (milk, eggs, anything bought without a recipe): dropped by the owner. If it's missed, the way
  back is a quiet "on sale" mark on Groceries list items.
- **Exploration** (sales outside the user's recipes): moved to Phase 6, where the model proposes a few ideas outside
  the user's usual meals and up to 10 searches a load check them for sales (open question 11).
- **Widening the item map** (`product-types.ts`), from T4's Findings. Today:
  - a recipe's "jalapeño pepper" types as `spice`, so fresh chiles never count;
  - "chicken breast tenderloin", "pork tenderloin" and "pork shoulder roast" have no type, so those products never
    match.

  Each addition widens what's marked, so add them with rows in the relevance table. Moved here at close-out (T8).

## Open questions

Each has a recommended answer that the plan assumes. **Blocks** names the task that needs the owner's answer first.

1. ~~**Where do deals live?**~~ **Decided 2026-12-02:** in Meal planning, on the user's recipes, with no Deals screen
   (see [Deals through recipes](#deals-through-recipes-2026-12-02)).
2. ~~**What counts as a deal?**~~ **Built as recommended (T4):** at least 10% off and at least $0.25 off
   (`DEAL_MIN_DISCOUNT` and `DEAL_MIN_AMOUNT_OFF` in `deals.ts`), easy to change.
3. ~~**Before C2 is decided, what shows?**~~ **Assumed 2026-12-02:** both prices from the start, as Kroger returns
   them; C2's outcome C turns the regular price off.
4. ~~**How long may search results be cached?**~~ **Assumed 2026-12-02:** in memory only, one hour, gone on restart.
   If Kroger names a different limit, change `PRODUCT_CACHE_TTL_MS`.
5. ~~**Where does the chosen store live?**~~ **Assumed 2026-12-02:** `profile.krogerLocationId` on the server, so it
   follows the user across devices. If Kroger says no, move it back to `localStorage` (see
   [Assumed answers](#assumed-answers-2026-12-02)).
6. ~~**Should we ask Kroger?**~~ **Asked 2026-12-02**: twelve questions on caching, showing prices, the store id,
   Phase 7's purchase signal and approvals, cart limits, rate limits, loyalty prices and refresh tokens. The plan
   assumes favorable answers until they reply.
7. ~~**Is committing Kroger's taxonomy strings acceptable?**~~ **Decided 2026-12-02: yes**, strings only, never with
   products or prices. To keep backing out cheap, every Kroger string lives in one file,
   `packages/shared/src/kroger-vocabulary.ts`, which holds:
   - `KROGER_CHAINS`;
   - `KROGER_DECLARATION_TAGS`;
   - `KROGER_CATEGORY_TYPES`.

   Tests and the fake catalog use invented strings, except one test that checks this file's own tables. To back out:
   - move the file out of the repo (gitignored, loaded from a local path or an env variable at startup);
   - point that test at invented tables.

   Git history keeps what was committed, unless it's rewritten.
8. ~~**Which stores can be chosen?**~~ **Built as recommended (T3, T5).** The recommendation: leave out chains whose
   cart isn't Kroger's (Harris Teeter, if T1 finds it), and list stores without pickup but say so, since Phase 7's
   cart is pickup only. **T1 (2026-12-02):** Harris Teeter is chain `HART`; 19 of 138 stores list no "Pickup"
   department, all of Food 4 Less among them; and six records aren't stores at all (no departments), which should
   never be listed. The adapter drops the facilities (T2), the store search leaves out `HART` (T3), and the picker
   says "No pickup at this store" (T5).
9. ~~**`KROGER_MODE` in local development.**~~ **Built as recommended (T2):** `fake` in `.env.example`, `off` as the
   schema default, `real` set by hand for a live check.
10. ~~**The exploration terms.**~~ Moved to Phase 6 (2026-12-02).
11. ~~**How many searches per load?**~~ **Decided 2026-12-02:** up to 40 for the user's recipes (`RECIPE_TERMS_MAX`),
    the main ingredients used in the most recipes. Plus, from Phase 6, up to 10 more for exploration: a few ideas
    outside the user's usual meals, checked for sales, shown labeled as something new. Phase 5 builds no exploration
    of its own, since without the model there's no idea to attach a sale to; its functions take recipe-shaped input
    so Phase 6's ideas can use them.
12. **C2's logistics.** Which 15 items, and which Wednesday the week starts. Recommended: start the next Wednesday so
    the result is in before T8. **Still open (2026-12-07):** C2 didn't run before T8, which closed without it. The
    next cycle starts Wednesday 2026-12-09, and the outcome goes in C2's record when it's in.

13. ~~**How "Good this week" ranks recipes.**~~ **Decided 2026-12-02:** the number of main ingredients on sale, then
    the share of the recipe's main ingredients on sale, then the best discount; the top 4.

## Findings

Each task adds its own section here ("From the … work (Tn, date)"), as in Phase 4: what it found for later tasks (with
their numbers), and where the build differs from this doc.

### From the lazy Meal planning work (T0, 2026-12-02)

- **Built as planned, with these additions:**
  - **The screen:** `MealPlanningView` is its module's default export, loaded through `lazyScreen` and shown through
    `ScreenLoader` as Preferences and Purchase history are.
    - While the code loads: "Loading meal planning…". A failed load: "The Meal planning screen couldn't load. Check
      your connection, then try again."
    - `useMealPlanning` stays in `App.tsx`.
    - The screen renders its own `board single-column meal-layout` section, as the other lazy screens do.
  - **Modules:** besides the four components, the shopping-list helpers moved.
    - `shopping-list.ts` is now the subpath `@todo-app/shared/shopping-list` and is no longer in the index. The
      entry imports the index, and Rolldown keeps every module the index re-exports that builds something at load
      (this one builds a `Set`), as Phase 4 T3 found. The backend, its tests and the shared tests import the subpath.
    - `mealPlanLabels.ts` stays: `useMealPlanning` and `repeat.ts` use it from the entry.
    - Recipe colors are stored on each recipe; there is no constant to move.
  - **Styles:** Meal planning's rules are in `components/MealPlanning.css`, which the screen imports, so they load
    with its chunk, as T11's `AddFromListForm.css` does.
    - The rules it shares with other screens stay in `styles.css`: `.slot-tag`, `.detail-section-label`,
      `.danger-button`, `.dashed-add-line`, `input.check-box` and `.empty-note`.
    - Rules no element uses were deleted: `.meal-section` and its header, `.meal-subsection`, `.ingredient-grid`,
      `.ingredient-list`, `.recipe-list`, `.meal-entry-list` and `.meal-entry-card`. The two `.recipe-card` rules are
      now one, with the same values.
    - Every Meal planning axe state was screenshotted before and after, on both projects. They match, except the
      seeded recipes' colors, which are random per account.
  - **The contrast test reads every stylesheet under `apps/frontend/src`**, not only `styles.css`, and fails if it
    stops finding the lazy ones. `AddFromListForm.css` had been outside it since T11; its colors were already tested
    pairs.
- **Bundle** (gzipped):
  - The entry's JS went from 130.40 to 125.79 kB (−4.61 kB): −3.96 kB for the screen, and −0.65 kB more for the
    shopping-list subpath. The Meal planning chunk is 5.59 kB; separate files gzip less well than one, so the entry
    saves less than the chunk weighs.
  - The entry's CSS went from 7.59 to 6.33 kB (−1.26 kB). The chunk's stylesheet is 1.86 kB.
  - **The JS budget is lowered from 132.0 to 128.0 kB:** the new size plus 2 kB, rounded up to the half kB. "The
    usual margin" as Phase 3 set it (plus 10%, at least 2 kB) would raise both budgets here, so the 2 kB floor is the
    margin. The CSS budget stays at 7.885 kB, below 6.33 + 2 kB.
- **Tests:**
  - The existing Meal planning e2e specs pass unchanged.
  - `e2e/pwa/offline.spec.ts` already opens Meal planning after an offline reload, so there the chunk and its
    stylesheet come from the worker's precache.
  - New: the axe state "meal planning: loading" in `e2e/a11y/views.spec.ts` (the chunk's request is held, with
    service workers blocked), and a unit test in `App.structure.test.tsx` that the screen shows once its code loads.
- **For T7:** its styles go in `components/MealPlanning.css`, which the contrast test now covers. Its code and
  `lib/recipeDealsApi.ts` must be imported only from inside the Meal planning chunk. **Closed by T7**, whose deal
  list also brought `components/DealList.css` into the chunk.
- **For T8:** the README's "Accessibility scan" gains "meal planning: loading". The README's contrast-test line is
  already updated. **Closed by T8.**

### From the probe work (T1, 2026-12-02)

- **Built:** the two surveys (`scripts/kroger-survey.ts`, run through `kroger:probe`) and `kroger:promos -- --csv`.
  A unit test (`test/kroger-survey.test.ts`) runs both surveys against an invented in-memory API, so their tallies
  are checked without a call to Kroger.
  - **Locations:** the flag is `--locations-survey --zips <zip,…>`. Per ZIP, one `/locations` call with
    `filter.limit=10`.
    - **Order:** the response carries no distance, and a ZIP's own center isn't known. So, per ZIP, the survey
      searches again with `filter.latLong.near` at the first store's `geolocation` and measures each result's
      distance from that point. Rising distances mean nearest first. A step back of up to 0.05 miles counts as a
      tie, since coordinates are rounded and co-located records share a point. This checks coordinate searches
      only: a ZIP search's results can't be measured, since the point it measures from isn't known.
    - Then, once, on the first ZIP that answered: `filter.chain` with that ZIP's first chain, and
      `filter.radiusInMiles` at 5 and 50. A radius list checks membership, not order. When it comes back
      non-empty and under the limit of 10, its stores must be the default list's first k. A full, empty or
      failed radius list is reported as inconclusive.
    - It also tallies `locationId` shapes ("8 digits", never the ids), missing address fields, and stores with a
      pickup-like department.
  - **Catalog:** the flag is `--catalog-survey --location <id> [--terms …]`, with 34 default terms across
    departments. Each term is searched with `filter.limit=50`, once at concurrency 1 for the tallies and timings, then
    again at concurrency 4 for timings only. The second pass may hit warmer caches on Kroger's side, so read its
    latencies as a lower bound. Besides the plan's list, it tallies:
    - every key seen on items, prices and price dates, which would show a per-unit price field if one exists;
    - products whose price is only on a later item;
    - `productId` and UPC shapes.

    It keeps up to 15 by-weight samples, in the local file only, so `price.regular` can be read by eye for per
    pound versus per package.
  - **C2's sheet:** `kroger:promos -- --location <id> --terms "…" --csv [--per-term 5]`. It writes
    `c2-sheet-<location id>-<store-local date>.csv`, and refuses to overwrite one that exists, since it holds
    hand-entered prices. The sheet has the first results for each term, on sale or not, since a card price the
    API lacks only shows up on an item the API has no promo for. Columns: term, brand, description, size, UPC, the
    API's regular, promo and last day, then empty `app_shelf_price`, `app_card_price`, `app_digital_coupon` and
    `notes`.
- **Ran 2026-12-02** with the app's credentials, from `apps/backend`:
  - the locations survey over 16 public city-center ZIPs, one per banner region (144 distinct records);
  - the catalog survey at the deep dive's downtown Cincinnati store, over the 34 default terms (1,526 distinct
    products).

  Before the second locations run, two checks changed. The survey now counts records with no departments. It also
  compares result lists as sets, since records at the same distance come back in no fixed order. That second run
  is the one recorded here. After review, the set comparison turned out to say nothing about order: both radius
  lists came back full. A third run, over the same ZIPs with the distance check added, settled the order of
  coordinate searches (not ZIP searches), and every other tally matched the second run's.
  `kroger:promos -- --csv` was checked with two terms, and the sheet deleted. C2's own sheet is the owner's, at
  their store.
- **Stores (for T2 and T3):**
  - **Chain codes:** `KROGER`, `HART`, `QFC`, `DILLONS`, `FRYS`, `KINGSOOPERS`, `MARIANOS`, `SMITHS`, `BAKERS`,
    `FRED`, `PICK N SAVE`, `FOOD4LESS`, `CITYMARKET`, `RALPHS`, `METRO MARKET`, `GERBES`. Not seen: Jay C, Ruler,
    Pay Less, Owen's.
  - **Names** read "<Banner> - <store>", such as "Kroger - <neighborhood>".
  - **Harris Teeter is `HART`**, in Charlotte and also near Cincinnati (open question 8: leave it out).
  - **Not every record is a store.** Six of 144 have no `departments` and names like "Forecast Shed", "Spoke
    Forecast", "Zero Warehouse" or "Unused Spoke". Those six are exactly the records whose `locationId` holds a
    letter. Every real store's id is 8 digits.
  - **Pickup:** 119 of the 138 stores list a department named exactly "Pickup", and no other pickup-like name
    appears. The 19 without include all 6 Food 4 Less stores. So `pickup` can be read from the departments: `true`
    with "Pickup", `false` without.
  - **Time zones:** every record has a valid IANA `hours.timezone`. Five zones appeared, including `America/Phoenix`.
  - **Addresses:** no address field is ever missing.
  - **Filters:** `filter.chain` works: 10 returned, all of that chain. `filter.radiusInMiles` is accepted at 5 and 50.
  - **Order:** coordinate searches (`filter.latLong.near`) come back nearest first. At all 16 ZIPs, the distances
    from the search point never fell from one result to the next, so the tie allowance was never used. ZIP
    searches (`filter.zipCode.near`), which T3 uses, are unverified: the point they measure from isn't known. T3
    lists stores in the API's order, so it doesn't depend on that order being nearest first. The radius
    membership checks were inconclusive, since the 5-mile and 50-mile lists both came back full (10 stores).
  - **For T3:** `KROGER_STORE_NAMES` lacks City Market, Food 4 Less, Metro Market and Harris Teeter. T3's chain test
    should say which are generic banners left out on purpose (Phase 4 T7) and which to add. **Closed by T3**
    (`KROGER_GENERIC_BANNERS`, and six names added).
- **Products (for T2, T4 and T6):**
  - **Items:** every product has exactly one entry in `items[]`, so "the first item with a price" is enough.
  - **Unpriced products:** 29 of 1,526 have no price and no `soldBy`.
  - **Price fields:** `regular`, `promo` (on 339), `effectiveDate`, `expirationDate`, and on some by-weight items
    `regularPerUnitEstimate` and `promoPerUnitEstimate`.
  - **By weight:** 128 products are `soldBy: "WEIGHT"`, every sample with size "1 lb", and their `regular` is the
    price per pound. The `…PerUnitEstimate` fields sometimes equal it and sometimes don't, so they aren't used.
  - **Dates:** `{ value, timezone }`, with timezone `"Z"`. `effectiveDate` is on regular prices too, so it's when
    the price took effect, not when a promo started. No promo started in the future. Regular prices expire at a
    `9999-12-31` sentinel. Of the promos, 111 end within a week and none has a far-future end.
  - **Promos not below regular:** 15 of 339.
  - **Stock:** `HIGH` 944, `TEMPORARILY_OUT_OF_STOCK` 293, `LOW` 137, missing 152. Out of stock is common: about
    one product in five.
  - **Ids:** `productId` and `upc` are both 13 digits. `brand` is missing on 86 products.
  - **Vocabulary** for T4's `kroger-vocabulary.ts`:
    - **Categories** (20): Produce, Meat & Seafood, Natural & Organic, Dairy, "Pasta, Sauces, Grain", Frozen, Canned &
      Packaged, International, Beverages, Baking Goods, Bakery, Deli, Snacks, Breakfast, Beauty, Personal Care,
      Condiment & Sauces, Baby, Candy, Health.
    - **`manufacturerDeclarations`** (26): GMO Free, Live Naturally, Kosher, Gluten Free, Vegan, Soy Free, Free from
      Peanuts, Fish Free, Tree Nuts Free, Dairy Free, Egg Free, Organic, Paleo, Vegetarian, No Transfat, Low Fat,
      Shellfish Free, Keto Friendly, Low Sodium, No Fat, No Sugar, Lactose Free, Halal, No Sodium, Plant-Based, Carbon
      Neutral.
    - **`organicClaimName`:** "ORGANIC CLAIM AND PRINTED ON PACKAGE", "ORGANIC CLAIM AND NOT PRINTED ON PACKAGE",
      "NO", or missing.
    - **`nonGmoClaimName`:** "PRODUCT LABELED WITH NON-GMO CLAIM", "PRODUCT MADE WITH 99% NON-GMO INGREDIENTS",
      "NO NON-GMO CLAIM", "CONTACT SUPPLIER FOR ADDITIONAL INFORMATION", or missing.
    - **Allergen levels:** Contains, May contain, Free from, Undeclared, "Not intentionally nor inherently included",
      Derived From, Not Derived From.
    - **Gluten-related allergen names:** "Wheat and Their Derivatives", "Cereals and Their Derivatives", "Barley  and
      Barley Products" (with two spaces), "Oats", "Other Gluten Containing Grain And Gluten Containing Grain
      Products.". Gluten-free tagging should rest on the "Gluten Free" declaration. Allergen absence ("Free from") is
      too patchy: wheat is "Free from" on 181 products, while "Gluten Free" is declared on 257.
  - **Latency** (34 searches of `filter.limit=50`):
    - one at a time: p50 1.4 s, p90 3.1 s, max 4.8 s (57 s in all);
    - four at a time: p50 0.8 s, p90 1.0 s, max 1.5 s (7.2 s in all). The second pass may have been helped by warm
      caches.

    **For T6:** 40 terms at 4 in flight take roughly 8–15 s cold, longer at the tail. That's too long to wait on,
    so T6 should either answer with what it has at a time limit (about 8 s) and finish filling the cache behind it,
    or let the screen poll. With the hour-long cache, a second load is near-instant. **Closed by T6**, which answers
    at 8 s and finishes the visit's searches after the answer.

### From the Kroger adapter work (T2, 2026-12-02)

- **Built as planned:** the contracts (`@todo-app/shared/kroger`) and the adapter in
  `apps/backend/src/lib/adapters/kroger`: `client.ts`, `parse.ts`, `real.ts`, `cache.ts`, `usage.ts`, `fake.ts`,
  `fake-catalog.ts`, and `index.ts`, which picks a client by mode. Also the env settings, `krogerUsage`, and
  `pnpm kroger:smoke`.
  - `buildApp({ kroger })` takes a client or `null`. Otherwise the mode picks one, and the app holds it as
    `app.kroger`. Nothing calls it yet.
  - vitest pins `KROGER_MODE=off`, so a developer's `.env` can't switch on the real client. The e2e server runs
    `fake`.
- **Where it differs from this doc, or adds to it:**
  - **`krogerUsage` rows carry `createdAt`,** the time of the day's first call. A TTL index needs a date field, and
    `day` is a string.
  - **The budget check:** a call counts only while the day is under budget. The upsert's filter includes
    `count < budget`, so a refused call isn't counted, and concurrent calls stop exactly at the budget. The token
    endpoint is counted but never refused.
  - **A 429 without `Retry-After`** holds calls off for 60 seconds.
  - **Validation before a call:** the real client refuses a malformed ZIP, a malformed store id, or a term outside
    3–127 characters after trimming, as `badRequest`, without calling or counting. `getStore` returns `null` for a
    malformed id, and on a 404.
  - **Limits:** `searchProducts` caps `limit` at 50. `findStores` defaults to 10 and caps at 200.
  - **A refused token request** (bad credentials) is `unavailable`, not `badRequest`. It's the server's problem, not
    the caller's.
  - **Parsing:**
    - a `promo` of `0` is read as no promo;
    - price dates come back as ISO instants (`new Date(value).toISOString()`). They aren't shown as returned, so
      normalizing them is internal.
    - A product's size, `soldBy`, stock level and fulfillment come from the same item as its price.
  - **The cache:**
    - it caches a `getStore` miss (`null`) too, so a bad id can't spend calls;
    - `findStores` isn't cached, but the stores it returns fill `getStore`'s entries, so T3's `PUT /store` after a
      search costs no call;
    - the search key holds the store, the term lowercased and trimmed (assuming Kroger's search ignores case), and
      the limit;
    - a caller that aborts stops waiting without cancelling a request others share.
  - **`fake` mode isn't wrapped in the cache,** so `failNext` and the call log behave the same in dev and tests. `real`
    is.
  - **The fake catalog** has 58 products over about 25 terms. Beyond the plan's list, it has:
    - a promo too small to count (about 1% off);
    - a brand to avoid that is the cheapest on sale ("Valuemax");
    - produce with no brand (`brand: null`), a `LOW` stock level;
    - pantry near misses under produce terms (diced tomatoes, garlic powder);
    - rice and bread on sale.

    Regular prices took effect 30 days back and expire at `9999-12-31`, as Kroger's do. One promo ends tonight, and none
    has a future start: T1 found none, so the plan's not-yet-started case is dropped. Pickup: the New York and
    no-time-zone stores have it, and the second store (`00000002`) doesn't. `findStores` returns the stores within 5 of
    the ZIP read as a number, so `00001`–`00003` find all three and any other ZIP finds none. At a well-formed store id
    it doesn't know, a search returns products with no price.
  - **`KROGER_REDIRECT_URI`** is validated as an optional string, unused until Phase 7.
- **`kroger:smoke`** counts calls in memory (no database), and finishes by repeating the first search to show the
  cache answers it with no call. **Ran 2026-12-02** against the live API with a downtown ZIP:
  - `findStores` returned 4 stores, all with a time zone, in 486 ms;
  - `getStore` was answered by the cache;
  - the three searches took 0.7–1.2 s, all but one product priced;
  - the repeat came from the cache;
  - calls: 3 Products, 1 Locations, 1 token; no record skipped.
- **From T1's surveys:**
  - **Store ids** are 8 digits (`KROGER_LOCATION_ID_PATTERN = /^\d{8}$/`).
  - **`pickup`** is whether the store lists a department named "Pickup". It's `null` only when Kroger lists no
    departments.
  - **Facilities aren't stores.** Records with no departments are dropped by `findStores`, without counting as
    skipped, and `getStore` returns `null` for one.
  - **The price** still comes from the first item that has one; every product T1 saw had a single item.
- **For T3:**
  - routes reach Kroger through `app.kroger`, which is `null` when the mode is `off`;
  - failures arrive as `KrogerError` with a `kind`. The plan fixes only `budget` → 503; the recommendation is
    `rateLimited` and `unavailable` → 503 too, and `badRequest` → 400;
  - tests pass `new FakeKrogerClient()` to `startTestServer({ kroger })`, use ZIPs `00001`–`00003`, and use
    `00000003` as the store with no time zone and `00000002` as the one without pickup;
  - `findStores` drops facilities after Kroger's limit is applied. In the smoke test, 10 records near a downtown ZIP
    held 4 stores, so `GET /stores` should ask for more than it shows (say 20, then keep 10).
  - **Closed by T3**, which asks for 20 and shows 10.
- **For T4:** the fake uses invented strings. Its categories read "Example …". Its declarations are "Organic" and
  "Gluten Free", and organic products also carry the claim "Example organic claim". Its allergens are "Example
  Wheat", "Example Milk" and "Example Egg", each "Contains". T4's tables hold Kroger's real strings, so tests that
  need tags from the fake either pass tables of their own or read the fake's strings. **Closed by T4.**

### From the store lookup work (T3, 2026-12-02)

- **Built as planned, with these choices the plan left open:**
  - **Kroger failures:** a spent budget or Kroger's 429 is a 503 "Store search is busy; try again later" (a 429
    passes Kroger's `Retry-After` on). Kroger down is a 503 "Kroger isn't answering right now; try again later", and
    Kroger refusing a request the route had already checked is a 502 "Kroger couldn't answer that request", which
    doesn't suggest a retry. Not a 400: Kroger answers a well-formed ZIP it doesn't know (00000, 99999) with an empty
    list, checked against the live API on 2026-12-03, so a refusal is this server's fault, not the user's input.
    Only the failure's kind is logged.
  - **Outages:** every attempt counts against the budget, so the real client holds off an endpoint whose call failed
    with its retries spent: its calls fail at once as `unavailable`, unsent and uncounted, for 30 s, doubling per
    failure in a row up to 10 minutes, and any answer ends the hold. A day-long outage costs at most about 450 calls
    an endpoint, not the whole budget.
  - **Search asks for 20, shows 10:** facilities and `HART` stores are dropped after Kroger's limit applies, so
    `GET /stores` asks for twice what it shows.
  - **Chains:** a store of a chain whose cart isn't Kroger's (`HART`) is left out of search results. `PUT` refuses one
    with 400 "This store's chain doesn't use Kroger's cart". A chain `KROGER_CHAINS` doesn't list can be chosen, so a
    banner Kroger adds later doesn't lock its shoppers out. `isChoosableKrogerChain` in `stores.ts` decides.
  - **No lookup by id:** the plan's `GET /stores/:locationId` became `GET /store`, the user's own store. A route that
    took any id let one user spend the shared budget on cache misses, and the screen only shows the user's own.
  - **The profile:** `PUT` and `DELETE` leave `updatedAt` alone, as a repeat dismissal does: it means the last save
    of the preferences. `DELETE` creates no profile when there is none. A stored id that fails the pattern reads as
    `null` and is reported as skipped, like any other bad profile field.
  - **`features.kroger`** is on every signed-in session response (session, login and signup), not only
    `GET /api/auth/session`. It defaults to `false` when missing, so a session the service worker cached before this
    change still parses offline.
  - **Request logs:** `lib/request-log.ts` gives Fastify a `req` serializer. It matches the quiet routes on the
    lowercased path with repeated slashes folded and each ASCII escape decoded on its own, so an encoded or oddly
    spelled URL is caught too, even with a malformed escape elsewhere in it. A quiet
    request that matched no route (every one while the mode is `off`) is logged as `/api/(kroger route)`. The error
    handler logs the error with the request id only, never the request. For a client error (a 4xx, such as a body
    that isn't JSON) on a quiet route it logs only the error's code and name, since a message can quote the request.
    The captured-log test covers a 500, a malformed body and Kroger's failures.
  - **Rate limits** are per user: `@fastify/rate-limit` runs as a `preHandler` after `requireSession`, keyed on the
    user id. T6 can reuse the pattern. They're sized to real use, since each new ZIP or id spends a call from the
    Locations budget every user shares (1,200 a day):
    - search and `PUT` are setup, done a few times at most, so 20 a day each;
    - `GET /store` runs on every Preferences visit, so 10 a minute; the cache keeps the store an hour, so it costs at
      most 24 calls a day;
    - one user can spend at most about 64 calls a day. Counts are in memory, so a restart starts them again.
  - **`profile.krogerLocationId`** defaults to `null` when missing, as `features.kroger` does, so a profile the
    service worker cached before T3 still parses offline.
  - **Fake mode isn't cached:** `createKrogerClient` serves the fake unwrapped, so in `fake` mode each lookup reaches
    the fake. A test wraps the fake in the cache to check that choosing a store from the search costs no call.
- **Chains** (`KROGER_CHAINS` in `kroger-vocabulary.ts`, its own subpath `@todo-app/shared/kroger-vocabulary`): each of
  T1's 16 codes with the banners its store names start with. Checked against `KROGER_STORE_NAMES`:
  - added "Quality Food Center" (QFC's stores are named so, and the list had only "Quality Food Centers"), "Ralphs
    Fresh Fare", "Fry's Mercado", "Smith's Express", "Smith's Marketplace" and "Dillons Marketplace";
  - City Market, Metro Market and Food 4 Less stay out on purpose, as Phase 4 T7 decided. They're now a constant,
    `KROGER_GENERIC_BANNERS`, which the chain test reads;
  - Harris Teeter stays out of `isKroger`, since its cart isn't Kroger's.
- **Bundle:** the entry's JS went from 125.79 to 125.86 kB (the new store names and the session field). The chain
  table isn't in the entry: nothing there calls `isChoosableKrogerChain`.
- **For T5:**
  - `useAuth` keeps only the user, so `features` has to be carried through to the screens.
  - A store whose `pickup` is `false` is selectable with a null `reason`. The picker should say so from `pickup`
    (open question 8: list it, but say so).
  - The dialog's "Use this store" can get a 400 with the store's reason, or a 404 if Kroger stopped listing it.
  - **Closed by T5.**
- **For T6:** `lib/request-log.ts` already treats `/api/recipe-deals` as quiet. **Closed by T6**, whose tests check
  its logs carry neither the store id nor a term.

### From the deal math work (T4, 2026-12-02)

- **Built as planned, with these additions and choices:**
  - **Modules:**
    - `deals.ts` (`@todo-app/shared/deals`) holds the math.
    - The contract is its own module, `recipe-deals.ts` (`@todo-app/shared/recipe-deals`), which `deals` re-exports:
      `dealSchema`, `recipeDealsResponseSchema`, `SHOW_SAVINGS` and `GOOD_THIS_WEEK_MAX`. That way the Meal planning
      chunk can check an answer without loading the matcher, the item map or the profile's schemas.
    - For the same reason, `PRODUCT_TAGS` and `productTagLabel` moved to `product-tags.ts`. `profile` re-exports
      them, so nothing that imported them changes.
    - `items.ts` now exports `singularize`.
    - T4's tables join T3's `KROGER_CHAINS` in `kroger-vocabulary.ts` (`@todo-app/shared/kroger-vocabulary`), and
      their test joins T3's in `kroger-vocabulary.test.ts`.
  - **`toDealProduct(product)`** adds `itemKey`, `productTypeKey` and `tags` to a copy of a Kroger product (a
    `DealProduct`). That's the shape `ingredientDeals` takes, and T6 calls it on each search result.
  - **`productItemKey`:**
    - Besides the brand, it takes packaging words off the end of a name: "family pack", "clamshell", "bunch",
      "crown", "on the vine", a size or count ("1 pt"), a ratio ("93/7"), and the like (`PRODUCT_NAME_TAILS`).
      `normalizeItem` keeps them, since in a recipe line they'd be part of the item. Without this, "Chicken Breasts
      Family Pack" and "Baby Spinach Clamshell" had no type and never matched. Cut words at the end ("Pork Chops
      Bone-In", "Skin-On") come off the same way. When words come off, the key is normalized again, so an alias
      they hid applies: "Scallions Bunch" is `green onion`.
    - A "with …" clause is cut: "Chicken Thighs with Example Glaze Red Onions" is `chicken thigh`. Without this,
      the item map typed it by its ending, and a glazed chicken product marked onion recipes.
    - Only a **leading** brand comes off. The text before the first ® or ™ is the brand when it's the `brand`
      field; else the `brand` field when the description starts with it; else, with no `brand` field, one of
      Kroger's own brands. With no field, a mark alone doesn't end a brand, since a mark further in ("… with
      Example Rub® Seasoning") is part of the name. Brand rules read `productBrand`, which is looser: the `brand`
      field, else the text before the first mark, else one of Kroger's own brands. A wrong guess there only fails
      to equal a brand the user named, and an avoided brand Kroger left out of the field is still avoided.
    - A first draft typed a product by its leading words when its full name had none. It was dropped: "chicken
      noodle soup" came out as pasta and "apple pie" as produce.
  - **`matchProductToItem(itemKey, product, itemTypeKey?)`:**
    - The third argument is the item's type: the user's own for the item (`itemSettings.productTypeKey`), else
      `productTypeKeyFor`.
    - Words are compared singularized, so "chicken breasts …" contains `chicken breast`.
    - **Produce must end with the item**, as an unknown type does. A grape tomato is a tomato, not a grape, while
      meat and pasta names lead with what they are ("chicken thigh" is chicken, "penne rigate" is penne). So
      `onion` matches "red onion" but `grape` doesn't match "grape tomato".
    - **`DISTINCT_ITEMS`** lists items that end with or contain another item's name but are something else:
      "green onion", "sweet potato" and "turkey bacon". A product that is one of them never matches the shorter
      item.
  - **The relevance table** (`test/fixtures/product-matches.ts`) has 70 invented titles and 172 item pairs, with invented brands only. It
    covers the plan's three near misses and more: onion powder, onion rings and green onions for `onion`, apple pie
    for `apple`, cream of mushroom soup for `mushroom`, canned tuna for `tuna`, and spaghetti squash and sauce for
    `spaghetti`. **Review it in the PR.**
  - **`detectDeal`:**
    - There's no promo start to check: T1 found `effectiveDate` is when the price took effect.
    - Amounts are compared in cents, so $0.30 − $0.05 counts as $0.25 off.
    - A promo with no expiry, or one that doesn't parse, counts as no stated end, the same as a far-future one.
    - The discount (0–1) is for ranking only, and is never in a `Deal`.
  - **Tags:**
    - `KROGER_DECLARATION_TAGS` maps each tag to alternatives, and an alternative is met only when the product
      declares every declaration in it. `nutFree` needs both the peanut and the tree-nut declarations. `lowSodium`
      takes "Low Sodium" or "No Sodium". `noSugarAdded` takes "No Sugar".
    - Non-GMO counts only "PRODUCT LABELED WITH NON-GMO CLAIM", not the "99% non-GMO ingredients" one.
    - Gluten-free fails on a "Contains" allergen of wheat, cereals, barley or other gluten grains. Oats are left
      out, since gluten-free oats are labeled with oats.
    - Labels compare ignoring case, runs of spaces and a final period, since Kroger writes "Barley  and Barley
      Products" with two spaces.
  - **Categories:** `KROGER_CATEGORY_TYPES` maps only Produce, Beverages, Snacks and Candy. Meat & Seafood, Dairy
    and "Pasta, Sauces, Grain" each span several types. As a result, a meat ingredient the item map doesn't know
    never counts, even though every meat type is a main-ingredient type. The user can set the item's type to fix
    that: a product with no type of its own that matches the item `exact` takes the item's type in
    `ingredientDeals`. A longer untyped name ("pork tenderloin rub") still doesn't count.
  - **`selectRecipeTerms`:**
    - A line that names no item ("2 lbs") is skipped.
    - An item bought at another store isn't searched and isn't in `ingredientItems`, so it doesn't count toward a
      recipe's `mainCount`.
    - Ties in recipe count are broken by key.
  - **`ingredientDeals`:**
    - It returns `ItemDeal { deal, discount, match }` per item, and T6 sends only `deal`.
    - A rule's preferred brand counts as "a rule prefers" too.
    - A UPC is compared without leading zeros, since Kroger pads to 13 digits and entered ones may not be.
    - The notes, in order: "Your usual"; "A brand you prefer"; each tag as "Labeled organic", with ", which you
      prefer" or ", as your rule requires" when a rule names it; "Low stock".
    - **Out of stock is ignored** (owner decision, 2026-12-02): a product whose `stockLevel` is
      `TEMPORARILY_OUT_OF_STOCK` is never a deal, so it marks no ingredient and isn't listed. A sale the user can't
      buy is no reason to cook. A product with no stock level is taken as in stock.
    - `showSavings` defaults to `SHOW_SAVINGS`, and false sends `regularPrice: null`.
  - **`rankRecipesOnSale`** takes recipes with `name` and `updatedAt`. Ties after the discount go by name, then id.
- **Bundle:** T4 leaves the entry unchanged, at 125.86 kB after T3. Nothing in it imports the new modules.
- **For T6:**
  - Run `toDealProduct` on each product.
  - Pass the store's time zone. T3 guarantees one, and `dayInZone` throws on a zone `Intl` refuses.
  - `ingredientDeals` dedupes products by `productId` across searches.
  - **Closed by T6.**
- **For Phase 6** (owner decision, 2026-12-02): meal ideas built around sales must weigh stock too. An idea that
  leans on an out-of-stock product shouldn't be recommended for it, and Phase 6's live pricing of drafts should
  read `stockLevel` the same way `ingredientDeals` does. **Carried to the roadmap's Phase 6** ("Stock counts").
- **For the item map (`product-types.ts`, outside this phase):**
  - A recipe's "jalapeño pepper" types as `spice`, since a bare "pepper" is black pepper, so fresh chiles never
    count.
  - "Chicken breast tenderloin", "pork tenderloin" and "pork shoulder roast" have no type, so those products never
    match.
  - Adding them would widen what's marked.
  - **Moved to Deferred at close-out (T8).**
- **For T7:**
  - Import the contract from `@todo-app/shared/recipe-deals`, not `deals`, to keep the matcher out of the Meal
    planning chunk.
  - `GOOD_THIS_WEEK_MAX` is there too.
  - **Closed by T7.**

### From the recipe deals work (T6, 2026-12-03)

- **Built as planned** in `modules/kroger/recipe-deals.ts`, with the searches in `modules/kroger/searches.ts`. These
  choices and departures:
  - **The time limit is 8 s, and the searches go on after it** (owner decision, 2026-12-03, from T1's latencies).
    - It times the product searches only: it starts once the store lookup and the reads of the user's recipes,
      rules and purchases are done. The store lookup is cached for an hour, so it's a Kroger call at most once an
      hour per store.
    - At the limit the route answers with what's done, `partial: true`, and counts the rest as skipped.
    - The unfinished searches keep going, and the ones not yet started start, 4 at a time, so the hour-long cache
      holds every term when the user next opens Meal planning. They're the same visit's searches, for the same
      recipes, so nothing runs that a visit didn't ask for, and what they find is only cached.
    - A spent budget or Kroger's rate limit stops the run, after the answer too. Closing the server stops it, and
      also aborts the cache's shared requests (the new optional `KrogerClient.close`), which no caller's signal
      can, so none retries or counts against the budget after Mongo closes.
    - When they finish after the answer, the server logs one line of counts.
  - **Nothing checked is a 503, not an empty partial answer.** When there were terms and not one search finished,
    the route answers as the store routes do: "Sale checks are busy; try again later" for a spent budget or rate
    limit (with Kroger's `Retry-After` when it gave one), "Kroger isn't answering right now; try again later" for
    an outage or the time limit, and a 502 only when Kroger refused every search. A time limit passed with
    searches still going is a 503 whatever one term met, and when every term failed, one outage among them makes
    it a 503 whichever failed last. T7 shows "Sales couldn't be checked right now" for these, not "Some ingredients
    couldn't be checked."
  - **A store lookup that fails** (Kroger down, or the budget spent) gets the same replies, before any search.
  - **`checkedAt`:** the adapter's cache gained `searchProductsWithTime(query)`, which answers with the result
    and when it was read from Kroger, together, so the time can't be lost if the entry expires in between.
    `checkedAt` is the oldest of those among the searches used. A product two terms found (an "onion" and a "red
    onion" search) is used once, as the newer read has it, so an older cached result can't bring back a gone sale. A client with no cache (`fake` mode) reads at the
    call, and an answer with no searches says now. `searchProductsWithTime` is optional on `KrogerClient`.
  - **"Waits for it rather than searching again"** is kept per user, store and set of terms (in any order: a
    recipe save can reorder the same terms, which are ranked by how many recipes use each), for as long as any
    of the run's searches is in flight, after its first answer too. A second request joins the run and takes its
    own answer: when the run is done or stopped, or at its own time limit, with whatever the run has by then. So
    one user never has more than 4 searches in flight for one set of terms. Each request reads the user's
    recipes, rules and purchases itself and does its own math, so a recipe saved in between is ranked by its new
    version. In `real` mode the cache already shares a search two requests make at once; this also covers `fake`
    mode, which isn't cached.
  - **Each run has its own abort signal**, which closing the server aborts, so no one signal collects a listener
    for every search in flight on the server.
  - **Shared replies:** `PER_USER` and `sendKrogerFailure` moved from the store routes to `modules/kroger/replies.ts`,
    and both routes use them.
  - **Test seams:** `buildApp({ recipeDeals: { timeLimitMs, now, showSavings } })`. The savings test builds an app
    with `showSavings: false` rather than editing the constant.
  - **Logs:** one line per answer with `termsChecked`, `termsSkipped` and `recipesOnSale`. A search that fails for
    a reason other than Kroger's logs the error's name only.
  - The rate limit is 20 a minute per user.
- **Tests** (`test/recipe-deals.routes.test.ts`, the isolation suite, and the cache's `searchProductsWithTime`): every case in
  the plan, plus:
  - a store lookup that fails;
  - a user with no recipes, or none with a main ingredient;
  - a failed term, skipped and not retried;
  - a budget spent before any search finishes (the 503), and a rate limit, whose 503 carries `Retry-After`;
  - a time limit passed with one term refused and the rest still searching (a 503, not a 502);
  - two requests at once, which search once, and a request during a run that has already answered, which joins it,
    also with the same terms in another order;
  - `test/searches.test.ts`: a product two terms found, kept as the newer read has it, and an outage among
    failures, which wins whichever failed last;
  - the cache's `close`, which stops its shared requests;
  - the request logs, which carry neither the store id nor a term.

  "Nothing stored" compares every document in every collection before and after, not only the collection names.
- **For T7:**
  - A 409 means no store, or a store that's gone. Its message says which.
  - A 503 or 502 means sales couldn't be checked: show "Sales couldn't be checked right now".
  - After a `partial` answer, the next visit's request comes back fuller, since the searches went on after the
    answer.
  - `checkedAt` can be up to an hour old (the cache's life). "checked 10:42 AM" is when Kroger was asked, not when
    the screen asked.
  - **Closed by T7.**
- **For T8:** the README's "Kroger prices and deals" section should say that a visit's searches can go on after
  its answer, to fill the cache, and never past the visit's own terms. **Closed by T8.**

### From the store picker work (T5, 2026-12-03)

- **Built from an approved prototype** (the `ui-feature` workflow; the prototype stayed local, as `prototypes/` is
  gitignored). In `components/KrogerStoreSection.tsx` (the section, its lookup, save and remove),
  `StorePickerDialog.tsx` and `StoreAddress.tsx`, with the calls in `lib/krogerApi.ts`. These choices and departures:
  - **A button on each store, not a radio group** (owner decision 2026-12-03). One click saves. Each button is named
    "Use this store {store name}" (its own text, then the name, through `aria-labelledby`, so voice control still
    matches the visible words) and described by the address and any note, so a list of ten buttons read on its own
    says which store each saves. While a save runs every button and Search are disabled and Esc doesn't close the
    dialog; after a refusal, focus goes back to the button that was pressed.
  - **No pickup:** such a store can be chosen, and the results and the section say "No pickup at this store"
    (open question 8).
  - **The section's states beyond the plan's:** "Loading your store…"; a lookup that failed (a 503 or 502) says "Your
    store's details couldn't load." with Kroger's message and **Try again**, and Change and Remove still work; a
    stored id Kroger no longer lists (`GET /store` with a `locationId` and a null `store`) says "Kroger no longer lists the store you chose. Choose your
    store again to see its sales." with **Choose a store** and **Remove**. Back online, the lookup runs again.
  - **No second lookup after a save:** `PUT` answers with the store, which the section shows as is. A lookup still
    running when a save or removal finishes is dropped.
  - **The server's id wins:** when `GET /store`'s `locationId` differs from the profile's copy (a change on another
    device, or a stale cached profile), the section takes the server's, store and all; a null one means no store.
    A `PATCH /api/profile` reply doesn't overwrite a store saved while it ran.
  - **Kroger turned off while the dialog is open** (a reconnect's session check): the section stays until the dialog
    closes, since unmounting an open dialog drops focus.
  - **Focus:** Choose a store and Change store are one button whose label changes, so the dialog returns focus to it
    after a save. After Remove, focus moves to it too, and after Try again (which goes while the lookup runs). A failed
    removal gives Remove focus back.
  - **`features` on the session:** `useAuth`'s authenticated state now carries `features`, and `App` passes
    `features.kroger` to `PreferencesView` as `krogerEnabled`. T7 can read `session.features.kroger` the same way.
  - **Styles** are in `components/KrogerStoreSection.css`, imported by the section, so they load with the
    Preferences chunk. No new colors: the contrast test is unchanged.
  - **e2e helpers:** `signUp` and `signInThroughForm` moved from `e2e/pwa/isolation.spec.ts` to `e2e/fixtures.ts`, for
    the store spec's two users.
- **Tests:** `test/KrogerStoreSection.test.tsx` (24: the plan's cases, plus each section state, offline with the
  lookup after reconnecting, the save that waits, a dialog left open when the connection drops, and the review's
  races: a server id that differs, none saved on the server, a PATCH in flight during a save, a reconnect's failed
  lookup in the same tick as a save, focus after a failed removal and after Try again, a ZIP+4, and Kroger turned
  off with the dialog open);
  `e2e/kroger-store.spec.ts` (the plan's flow, with two users in one browser); a keyboard-only spec in
  `e2e/a11y/forms.spec.ts`; six axe states in `e2e/a11y/views.spec.ts` (no store, a store chosen, the dialog empty,
  with a ZIP error, with no results, and with results including one that can't be chosen).
- **Bundle:** the entry's JS went from 125.86 to 125.90 kB, from carrying `features` through `useAuth` and `App`;
  the entry's CSS is unchanged at 6.33 kB. The section, the dialog and their styles are in the Preferences chunk.
- **For T7:**
  - The "no store saved" line links to Preferences, where the section is first on the screen.
  - `lib/krogerApi.ts` holds only the store calls; T7's request goes in `lib/recipeDealsApi.ts`, as planned, so the
    store schemas stay out of the Meal planning chunk.
  - **Closed by T7.**
- **For T8:** the README's "Accessibility scan" list gains the six store states. **Closed by T8.**

### From the recipe marks work (T7, 2026-12-04)

- **Built from an approved prototype** (the `ui-feature` workflow; the prototype stayed local). The marks are in
  `components/RecipeDeals.tsx` (the chip and "Good this week"), `IngredientDeals.tsx` (the details' disclosure) and
  `DealList.tsx`; the request in `hooks/useRecipeDeals.ts` and `lib/recipeDealsApi.ts`; the pure parts in
  `lib/recipeMarks.ts` and `lib/dealFormat.ts`. `RecipeLibrary` and `MealPlanBoard` take the marks as optional props.
  These choices and departures:
  - **"Good this week" is a compact list** (owner decision 2026-12-04, over a row of tiles, which looked like the
    recipe grid under it): one row per recipe with its name, the chip and the on-sale ingredients.
  - **The chip is mint** (`#bfe8cf`, ink text and border; owner decision 2026-12-04, over the accent yellow, which
    read as a button, and ink, green and coral). The "On sale" tag in the details matches. A new color: it's in the
    contrast test as a surface that carries ink only (muted text on it would be 4.4:1). **Since changed (2026-12-14,
    UX polish):** the chip and the tag are deep red, `#9b1c2c`, a sale tag's color, with white text (8.1:1) and the
    ink border; the contrast test lists it with the surfaces only white text sits on.
  - **Owner-confirmed details:** the chip ends a card's top row, after "N serv", and sits before "N serv" in the
    picker; an edited recipe also leaves "Good this week" until the next answer, and the next ranked one takes its
    place; the disclosure reads "See the deal" or "See N deals" (named "… for {ingredient}"); a by-weight deal
    (`soldBy: "WEIGHT"`) shows "/lb" after both prices (T1: its price is per pound); the description comes first,
    with "{brand} · {size}" under it; "Prices come from Kroger for your store. Digital coupons aren't included." is
    under each opened list.
  - **No store is the server's 409,** not the profile: Meal planning doesn't load the profile, so it asks whenever
    `features.kroger` is on, and a 409 shows the line that links to Preferences. Any other failure (a 503, a 502,
    or no answer at all while the app thinks it's online) shows "Sales couldn't be checked right now."
  - **The answer is kept for the visit,** not across visits: each visit mounts the screen again, shows "Checking
    sales at your store…" and asks; the server's hour-long cache makes that quick. A request made while an answer is
    shown (after a recipe save) keeps it until the new one replaces it, and keeps it if that request fails (only a
    409 takes it away). Asking again with no answer showing (after an error, or back online) shows the checking line
    until the reply. A newer request aborts the one before it, and leaving the screen aborts what's in flight.
  - **It asks again after a save that succeeded** (create or edit) and after any delete; a failed save asks nothing.
    Back online, it asks again.
  - **Offline asks nothing** and shows nothing, not even the checking line; the app's banner says why.
  - **Partial with nothing found** shows the heading and "Some ingredients couldn't be checked." with no rows.
  - **Announcements:** "Checking sales at your store…" once a visit, then the visit's first answer: "N recipes have
    ingredients on sale this week.", the no-store line, or "Sales couldn't be checked right now." Nothing is announced
    for none. A later answer (after a save or a reconnect) isn't announced, so it can't talk over "Recipe … saved".
  - **Focus:** when a recipe's details or editor close and the control that opened them is gone (a deleted card, or a
    "Good this week" row that left the band on a save or going offline), focus goes to the recipe's card, or "+ New
    recipe". A focused "See the deal" that goes with its marks moves focus to the details' heading.
  - **The chip counts what the marks keep,** not the answer's `onSaleCount`, so it matches the names and the details'
    tags if an item is skipped.
  - **The deal list isn't a lazy chunk.** In a chunk of its own it cost the entry 0.8 kB: Rolldown split the JSX
    runtime out of the shared chunk the entry loads, which is more than the list weighs. It loads with Meal
    planning, and renders only while its disclosure is open.
  - **`deals` in the shared contract is `z.object({}).catchall(…)`, not `z.record`:** the same shape and type, but
    `z.record` added 1.1 kB to the Zod chunk the entry loads. The backend's tests are unchanged and pass.
  - **The no-store line's link is a button on a 26px line,** so its target passes the 24×24 check (which exempts
    only real links in a sentence); WebKit measured 24px as 23.98.
  - **A screen reader name fix found by the tests:** a space inside the `.sr-only` span is trimmed by the name
    computation ("See 2 dealsfor Chicken thighs"), so it sits outside the span.
- **Tests:** `test/recipeMarks.test.ts` (15: marks by id and `updatedAt`, names, the chip's count, the announcements,
  money, the sale's end in three zones, the checked time); `test/MealPlanningDeals.test.tsx` (31: chips and the row, at
  most four, the details by id, focus when the row that opened them goes or a focused deal toggle goes, the disclosure
  in full with "/lb" and no end line for no stated end, no "Regular" with savings off, the picker's chips in the same
  order, every state, Kroger off, offline and back, asking again after each kind of save and not after a failed one, an
  edited recipe's marks hidden until the next answer, an older answer dropped, a request aborted by a newer one and on
  leaving, marks kept when asking again fails but not on a 409, the checking line when asking again after an error, the
  no-store and error announcements, and only the first answer announced; plus a check that no deal style truncates).
  `e2e/recipe-deals.spec.ts` (the plan's flow on the fake adapter, with the usual product made by a purchase of its UPC,
  read from the route; service workers blocked, since `page.route` holds the request after the rename). A keyboard-only
  spec in `e2e/a11y/flows.spec.ts` (the store link, a recipe from the row, the disclosure, Escape back to the row). Five
  axe states in `e2e/a11y/views.spec.ts` (no store, checking, marks shown, details with a deal expanded, partial), on a
  seeded member. The e2e `Api` gained `listRecipes`, `deleteRecipe`, `setKrogerStore`, `recipeDeals`, `addPurchaseOf`
  and `setProductRules`, and `createRecipe` takes ingredients.
- **Bundle:** the entry's JS went from 125.90 to 125.95 kB, from `App` passing `krogerEnabled` and
  `onOpenPreferences` to the screen; the Zod chunk is byte-for-byte the same; the entry's CSS is unchanged at 6.33
  kB. Everything else is in the Meal planning chunk.
- **For T8:**
  - The README's "Accessibility scan" list gains the five sales states, and "Testing" the recipe deals spec.
  - The smoke spec's Meal planning step can use the seeded recipes: on store 00000001 in fake mode, "Sheet-Pan
    Chicken Thighs" is marked for its chicken thighs.
  - **Closed by T8.**

### From the close-out (T8, 2026-12-07)

- **Built as planned:**
  - **README:**
    - A new "Kroger prices and deals" section: what's marked and what counts as on sale; the acceptable-use rules the
      app follows, including T6's searches after the answer; the budgets and per-user limits; the savings flag; and
      where the code is.
    - "Configuration" points to it, and "Deployment" says how to turn Kroger on.
    - "Current scope" and "Purchase history" say what Phase 5 reads.
    - "Unit tests" and "End-to-end tests" name Phase 5's test files, specs and the fake adapter.
    - "Accessibility scan" lists the 12 new states and the two keyboard specs, and its contrast line names all four
      lazy stylesheets.
  - **`e2e/smoke.spec.ts`:**
    - It chooses Example Market Exampleton in Preferences (ZIP 00001 on the fake adapter).
    - In Meal planning, the seeded "Sheet-Pan Chicken Thighs" has a chip, and its details mark the chicken thighs
      "On sale", with their deals.
    - After the reload, the chip is there again, so the store was kept.
    - `openPreferences` and `chooseStore` moved from `kroger-store.spec.ts` to `e2e/fixtures.ts`, so both specs use
      them.
  - **The roadmap:**
    - Phase 5's status, what landed, and both sets of departures;
    - Phase 6's pricing and Phase 7's matching through the live search;
    - the modules tree, the adapters line, the Jobs paragraph, the `krogerUsage` row, the env list, and open
      questions 2 and 3.
  - **The cart-builder spec:** "What Phase 5 built for this" (the cached adapter, `matchProductToItem` and
    `productTags`, the store id from the profile), and its three snapshot mentions replaced.
  - **Beyond the plan:** the Weekly Savers plan's status says Phase 5 built its Phase 0 differently, and the deep
    dive's checklist item 6 points to C2.
  - **This doc:**
    - the status line;
    - C2's record and the production check record, both still empty;
    - open questions 2, 8 and 9, marked built as recommended;
    - each Findings item closed. The one with no task, widening the item map, is under Deferred.
- **Savings (C2):** not run at close-out (the owner, 2026-12-07). The next ad cycle starts 2026-12-09.
  - `SHOW_SAVINGS` stays `true`, and no user sees a Kroger price until production's `KROGER_MODE` is `real`.
  - T7 already shows the digital-coupon line, so of the three outcomes only C changes code. C2's record says what
    to do for each.
- **Kroger's reply:** none as of 2026-12-07. The assumptions stand, marked as assumed.
- **Production check:** not run, since Kroger is off in production. Its record is under T8.
- **Bundle:** T8 changes no app code. The entry's JS is 126.00 kB of 128.00 kB, and its CSS 6.33 kB of 7.88 kB.

