# Kroger Cart Builder — Spec

**Status:** built 2026-12-24 as [v2-roadmap.md](v2-roadmap.md) Phase 7. [phase-7-tasks.md](phase-7-tasks.md) says what was built, and wins wherever it differs from this spec; the README's "Kroger cart" section describes how it works now. This spec is kept for the reasoning. Where the build differs most:
- **The data model:** a run is `building`, `needsApproval`, `sending`, `sentToCart`, `sendStopped` or `failed`, never `discarded`. A user has one open run, rebuilt in place. Candidates are deleted at the first send, all but each line's chosen product, and a run goes 180 days after its last build or send. The indexes are in the roadmap's collections table. The contracts are `packages/shared/src/cart-runs.ts`.
- **A refused call of several items** leaves them `unknown` until the live probe (C2) shows that a refusal adds nothing, since retrying could add the good ones twice.
- **A sign-in in progress** is a `krogerSignIns` document: one per user, used once, good for 10 minutes.
- **More review reasons:** `notSearched`, `chooseOne`, `byWeight` and `capped`. A line can also be skipped without a reason, and a product turned down or avoided can be picked for one cart.
- **Not built:** the model reading messy amounts (item 2 of [Where an LLM helps](#where-an-llm-helps)).

Revised 2026-11-23 to match the roadmap, the [Kroger deep dive](kroger-api-deep-dive.md)'s live probes, and the Phase 4 plan. Where this spec and the roadmap differ, the roadmap wins. The prerequisites are built in earlier phases:
- Phase 4 ([phase-4-tasks.md](phase-4-tasks.md)): structured grocery lines, item keys, the store remembered per item, the purchase ledger, and the preference profile.
- Phase 5 ([phase-5-tasks.md](phase-5-tasks.md), built 2026-12-07): store selection (`krogerLocationId` on the profile), the Kroger adapter with its in-memory cache, and the matching functions. There are no price snapshots: Kroger's Acceptable Use Policy rules them out. [What Phase 5 built for this](#what-phase-5-built-for-this-2026-12-07) says what to build on.

**Acceptable use (read 2026-12-01):** this spec predates Kroger's Acceptable Use Policy, which conflicts with its purchase signal from sent carts, its stored `cartRuns`, and marking sent products tried. The roadmap's Phase 7 lists the conflicts. The owner asked Kroger about them on 2026-12-02 and decided on 2026-12-16 to assume yes, so all three are built. The task doc lists [what changes on a no](phase-7-tasks.md#decided-with-the-owner-2026-12-16). The [deep dive](kroger-api-deep-dive.md#acceptable-use-read-2026-12-01) has the policy.

## Overview

Take the Groceries tasks for items bought at Kroger and, for each one, find a matching Kroger product at the user's store, price it, and load the matches into a Kroger cart. The user reviews every match in the app first, then sends the cart to Kroger and finishes checkout and pickup scheduling there.

Most of this is a deterministic pipeline (parse, search, score, add to cart). An LLM is optional and only useful for ambiguous matches (see [Where an LLM helps](#where-an-llm-helps)). "Agent" is not a requirement of the design.

## Scope (v1)

- **Kroger only.** It has a public developer API with product search, per-store pricing, and cart add. No scraping.
- **Pickup only.** The store is chosen once from a zip code (Phase 5's store picker). Only products available for curbside pickup are matched.
- **Only items bought at Kroger.** That is any item whose store isn't set (Phase 4 T13). A toggle includes the rest.
- **Review before send.** Nothing goes to the Kroger cart until the user approves the match list in the app.
- **The app never places an order.** The public API has no checkout or order endpoint; the cart API only adds items. Checkout and the pickup slot happen on kroger.com or in Kroger's app, and the flow ends with a link there.

### Out of scope for v1

- Multi-store comparison or optimization. Where an item is bought is the user's setting, not something the app works out.
- Delivery.
- Placing orders from the app.
- Swapping one item for another (thighs for breasts). Preference rules change which *product* an item becomes ("pasta" → gluten-free pasta), never the item.
- Scheduled or recurring runs.
- Reading, syncing or removing from the Kroger cart: the API has no read endpoint (see [Kroger connection](#kroger-connection)).
- Sharing a Kroger connection or cart between users. Each account connects its own.

---

## How the app works after Phase 4 (context this feature builds on)

- **Per-user accounts.** Each person signs in with email and password and has a private space. Every domain document carries `userId`, and services filter on the session's user ([v2-roadmap.md](v2-roadmap.md) Phase 1). So a Kroger connection, store and cart runs are **per user**, never app-level.
- **Stack:** Fastify + MongoDB backend, React/Vite frontend, Zod contracts in `packages/shared`. Backend features live in `apps/backend/src/modules/<name>/{routes,service,mapper}.ts`; collections are declared in [collections.ts](../../apps/backend/src/db/collections.ts). External services sit behind adapter interfaces in `apps/backend/src/lib/adapters/`, with a real and a fake implementation chosen by `KROGER_MODE` (roadmap "External-service adapters").
- **Shopping list generation** ([meal-plans/service.ts](../../apps/backend/src/modules/meal-plans/service.ts)): the planned week's recipes are scaled and merged by item key in `aggregateShoppingList` ([shopping-list.ts](../../packages/shared/src/shopping-list.ts)). The result is written as `Todo` rows in the **Groceries** bucket (`source: "mealPlan"`). Each task has `title` = ingredient name (e.g. "Chicken thighs") and `notes` = the quantity (e.g. `"3 lbs"`). It also carries a server-side `shopping` field (see the [Prerequisite](#prerequisite-structured-grocery-lines-phase-4-t3)).
- **Item identity:** every Groceries task has an item key. It is `shopping.itemKey`, or `groceryItemKey(title)` for a task added by hand (Phase 4 T2, T13). The ledger, the preferences and this feature all join on it.
- **Where you buy it** is remembered per item (`itemSettings.store`, Phase 4 T7 and T13): `null` means Kroger. Recipes don't carry a store.
- **Brand memory:** the purchase ledger counts the products bought for each item, by UPC and brand (`purchaseItems.products`, Phase 4 T7). Counts don't decide what may be auto-picked; approvals do (see [Choosing the product](#choosing-the-product-decided-2026-11-23)).
- **Preferences** (Phase 4 T5) hold the product-type rules and the quality tier. A rule can **require** tags (always gluten-free pasta), **prefer** tags or brands, or **avoid** them. `effectiveRule(profile, productTypeKey)` merges the rules that apply to an item.
- **Pantry handling already exists in two forms:** `bulk` ingredients (spices, oil, milk) cap at the largest single-recipe request instead of summing, and the Shopping List panel lets the user exclude ingredients before generating.
- Users can also add Groceries tasks by hand (`source: "manual"`), as free text.

## What Phase 5 built for this (2026-12-07)

- **Search live, through the cached adapter.** Every Kroger call goes through `KrogerClient` (`apps/backend/src/lib/adapters/kroger`), which the app holds as `app.kroger` (`null` when `KROGER_MODE` is `off`).
  - In `real` mode it caches each search by store, term and limit for an hour, in memory only, so a rebuilt run within the hour costs no calls. It also counts every call against the daily budget.
  - It runs at most 4 calls at once, and holds off after failures.
  - A failure arrives as a `KrogerError` with a `kind`; `sendKrogerFailure` in `modules/kroger/replies.ts` turns it into the same replies the Phase 5 routes give.
  - The cart run searches through it, and keeps candidates only as far as the Acceptable Use Policy allows (roadmap Phase 7).
  - `searchProducts` caps `limit` at 50 and refuses a term outside 3–127 characters.
- **Build the matcher on Phase 5's pure functions** in `@todo-app/shared/deals`:
  - **`matchProductToItem(itemKey, product, itemTypeKey?)`** answers `exact`, `close` or `null`. It's backed by the reviewed table in `packages/shared/test/fixtures/product-matches.ts`; add the cart's cases there.
  - **`productTags(product)`** reads the label tags (`PRODUCT_TAGS`) from a product's claims, declarations and allergens, using the strings in `kroger-vocabulary.ts`. A rule's required, preferred and avoided tags are checked against it.
  - **Also there:** `productItemKey` and `productBrand` (an item key and brand for a product), `toDealProduct`, and `detectDeal` (whether a sale price counts).
- **The store id comes from the profile:** `profile.krogerLocationId`, set through `PUT /api/kroger/store` once Kroger confirms the store. `getStore` (cached an hour) gives its time zone and whether it lists a Pickup department. A store whose chain's cart isn't Kroger's (Harris Teeter) can't be chosen.
- **Stock and pickup:** a product carries `stockLevel` and `fulfillment.curbside`. Phase 5 never counts a `TEMPORARILY_OUT_OF_STOCK` product as a deal, and the cart's eligibility reads it the same way.
- **Prices:** `price.regular` and `price.promo` as Kroger returns them. A by-weight product (`soldBy: "WEIGHT"`) is priced per pound.

---

## Prerequisite: structured grocery lines (Phase 4 T3)

Generation keeps the amount and item key it computes, as a server-side `shopping` field on each generated task. It is not on the API's `todoSchema`.

```typescript
shopping: {
  itemKey: string;          // "chicken thigh"
  weekIso: string;          // the plan's Monday, "2026-11-23"
  occurrenceKey: string;    // "week:2026-11-23:chicken thigh"
  quantity: { numeric: number; unit: string; packaged: boolean } | null;  // null for a mixed-unit line
  quantityText: string;     // what the note shows
  fromRecipeIds: ObjectId[];
}
```

- Meal-plan tasks get this for free: no normalizer, no LLM.
- Tasks added by hand have no `shopping`. Their item key comes from the title. Their amount comes from a best-effort parse of the title; failing that, the line is `needsReview`.
- `quantity.numeric` is the amount the note shows: whole packages already rounded up, measures rounded to 2 decimals (Phase 4 T3). A typed amount on the pending list is stored as typed when it is one amount ("1 1/2 lbs", "3 bags"); anything else ("2 lbs + 8 oz", "none", "1/2 bag") has `quantity: null` and goes to `needsReview`.
- Mixed-unit merges (`"2 lbs + 8 oz"`) have `quantity: null` and always go to `needsReview`. Unit reconciliation is a v2 concern in the PRD.
- **Task selection:** by default, every active Groceries task whose item is bought at Kroger (no store set). That means the week's generated lines plus any added by hand. A toggle includes everything.
- Each run line keeps its task's `occurrenceKey`. The purchase event a send writes and the one completing the task writes are then the same event, so a purchase is never counted twice (see [After send](#after-send-the-purchase-ledger)).

The earlier draft's shape (`amount`, `unit`, `packaged`, `bestStore`, on the API's `todoSchema`) is replaced by this one.

---

## Pipeline

```
Groceries tasks (active, bought at Kroger)
        │
        ▼
┌─────────────────────┐
│ Select & Parse      │  Structured `shopping` field when present (meal-plan items);
│                     │  best-effort title parse for manual items; else needsReview.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Kroger Search       │  One product search per item at the user's store, through
│                     │  Phase 5's adapter (cached an hour). Top N candidates:
│                     │  description, brand, size, price, promo, stock, pickup.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Match & Select      │  Eligible: relevant, in stock, pickup, meets "always" rules.
│                     │  Auto-picks only approved products: the cheapest per unit
│                     │  among them and their sizes, if the surplus stays small.
│                     │  A cheaper unapproved product becomes an offer, never a
│                     │  pick. Decides package count; never buys extra packages
│                     │  when one is enough.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Review UI           │  Per item: matched product, size, price, surplus note.
│                     │  User can swap (pick another candidate / search), skip
│                     │  ("already have it"), buy elsewhere, take a cheaper
│                     │  option, rate a product tried last time, or accept.
│                     │  Lines needing attention are on top.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Send to Kroger Cart │  On approval only, in chunks, each recorded as added,
│                     │  rejected or unknown. Then a link to finish on Kroger.
└─────────────────────┘
```

### Choosing the product (decided 2026-11-23)

Only products the user has approved are picked automatically. Price can move the pick between approved products and their other sizes. It never moves the pick to a product the user hasn't approved; review offers that one instead. Approval is per product (UPC), not per brand. A brand like "Kroger" covers both 2% and chocolate milk, so having bought one mustn't make the other an automatic pick.

**Approval** is kept per item and per product in the item's settings (`itemSettings.products`, which Phase 7 adds to Phase 4's collection). Each product is in one of three states:
- **Approved.** The user gave it a thumbs up, or confirmed it in review as the product for a brand already in their history (see "A brand with no product yet"). Its other sizes count as approved too: same brand, and the same description once size words are removed ("Kroger® 2% Reduced Fat Milk" as Gallon, Half Gallon and 16 fl. oz.).
- **Tried.** It was bought without being approved: a cheaper option the user switched to, a product they swapped to in review, or the pick for an item with nothing approved. **Buying it doesn't approve it.**
  - The next time the item comes up in review, its line asks: "You tried Simple Truth Organic 2% last time. Keep it? 👍 👎".
  - A tried product is never auto-picked. It is asked about again on later runs until the user answers.
- **Rejected.** The user gave it a thumbs down. It is never auto-picked and never offered as a cheaper option, but it stays among the candidates, so it can still be chosen by hand.

Two more rules:
- **A brand with no product yet.** Purchase history from before cart runs records a brand but no UPC: manual adds, the cold-start checklist, pasted receipts. Such a brand counts as approved for its item. The first run picks a product of that brand and asks the user to confirm; confirming approves that product.
- **Ratings vs. counts.** Ratings can be changed at any time, per product, on the Purchase history screen. Approval decides only what may be auto-picked: a tried product is still a purchase in the ledger, and its counts and staple scores are unaffected.

**Picking, per item,** with `effectiveRule` for the item's product type:

1. **Eligible:** relevant to the item (Phase 5's `matchProductToItem`), in stock (`stockLevel`), available for pickup (`fulfillment.curbside`), and meeting every tag the rule **requires**. Tags are read from the product's `organicClaimName`, `manufacturerDeclarations` and `allergens` by Phase 5's `productTags`. Gluten-free is shown as "labeled gluten-free", never as a guarantee.
2. **Never auto-picked:** products that are tried, rejected, or not approved, and products whose brand or tags an **avoid** rule names. An avoid rule wins over an approval. These all stay among the candidates.
3. **The default pick, from approved products and their other sizes:** the cheapest per unit, counting sale prices, as long as the surplus stays small. The surplus limit is tighter for perishable types (produce, dairy, meat, seafood). Ties go to the product bought most often. So two half gallons on sale can beat the usual gallon.
4. **Nothing approved** (a new item, or only tried and rejected products): the best by **prefer** tags and brands, then the quality tier (the type's, else the default), then unit price and package fit. The line is marked "new for you", and the product sent becomes tried.
5. **A cheaper option:** an eligible product that is neither approved nor rejected, and that beats the default pick by at least 10% per unit and at least $0.50 on the line.
   - Review offers it: "Simple Truth Organic 2% is $0.80 cheaper this week (on sale). Switch?", with **Keep usual** and **Switch this time**.
   - Each line shows at most one offer, the one with the biggest saving.
   - A switch sends that product this once, and it becomes tried.
   - If the product to rate is also this week's cheaper option, one line carries both the question and the offer.

The thresholds are named constants, to be tuned after real use. Review lists the lines in three groups:
- lines that need review;
- lines with a question for the user: a cheaper option, a product to rate, or a brand's first product to confirm;
- everything else.

### Unit and package-size matching

- Compare on price-per-unit, not string similarity. `"3 lbs"` against `"Boneless Skinless Chicken Thighs, ~2.5 lb"` needs a common unit (oz is the natural base).
- Weight and volume convert within their own family. Count units (`bag`, `bunch`, `block`, `each`) match packages by count. A weight need against a volume-only package, or vice versa, is ambiguous → `needsReview`.
- **Round up to the nearest sellable package** and show the surplus ("buying 2 lb for a 1.5 lb need"). This mirrors how the shopping list already rounds `packaged` units up at render time.
- Prefer one larger package over several small ones only when unit price wins and surplus is small. Otherwise show both as candidates.
- **Items sold by weight** (`soldBy` other than `UNIT`, e.g. meat and produce): what `quantity` means in a cart add is not verified yet. The matcher works out the amount, but the sender must not guess a `quantity` for these until the probe below settles it.

### Needs review

A line is `needsReview` when:
- there is no match (`noMatch`);
- the best match is out of stock or not available for pickup (`unavailable`);
- the units are ambiguous (`ambiguousUnits`);
- the surplus is large (`largeSurplus`);
- the amount is unknown (`noAmount`);
- no candidate meets a rule's required tags, e.g. no gluten-free pasta at this store (`ruleUnmet`);
- every relevant candidate is on an avoid rule (`onlyAvoided`).

These show at the top of the review screen. They never silently drop out of the run and never block the other lines.

*(The first draft called this "flagged". Renamed to avoid colliding with `isFlagged`, which the UI calls Prioritize.)*

### Where an LLM helps

Optional, and not in the first slice. Item keys for messy manual lines are already deterministic (Phase 4 T2), which leaves two places where code alone is weak:
1. Choosing among candidates when relevance is unclear ("stock": broth or cattle feed?). Phase 6 built this check for
   Meal planning's sale marks ([v2-roadmap.md](v2-roadmap.md#ambiguous-product-matches)); the cart builder reuses it.
   *Built 2026-12-16 (Phase 6 T10):* `matchProductToItem` answers `ambiguous` where a type leaves it undecided, and
   `createProductChecks` (`apps/backend/src/modules/kroger/product-checks.ts`, also reachable as `saleChecks.dealsFor`)
   asks the extraction model about those pairs and keeps its verdicts in memory, per user, for an hour, keyed by
   `(productId, itemKey)`, which is what a cart line needs too. It runs only with `LLM_PRODUCT_CHECK=on` as well as
   `LLM_MODE`, since it sends Kroger's product descriptions and categories to Anthropic: Kroger hasn't answered
   whether that's allowed (the Phase 6 task doc's C1), and the owner turned it on while the app has only invited
   users. Its eval set is the `ambiguous` rows of `packages/shared/src/product-matches.ts`.
2. Parsing an amount out of a messy manual item ("a couple lemons, whatever's cheap").

If used: Claude through Phase 6's model adapter (`apps/backend/src/lib/adapters/llm`, built in T1), so `LLM_MODE`, the per-user `llmUsage` metering and the monthly budgets apply: $3 a user and $20 for the whole app each UTC month, in estimated dollars (`LLM_USER_MONTHLY_BUDGET_USD`, `LLM_TOTAL_MONTHLY_BUDGET_USD`), each call's worst case checked before it's sent. A new kind of call adds its kind to `LLM_KINDS`, a fake answer to `FAKE_RESPONDERS`, and an eval suite. Use a small, cheap model (`LLM_MODEL_EXTRACTION`, Haiku 5.5) with structured output validated by Zod, and only for items code could not resolve confidently. Scoring and package math stay in plain code so they are testable.

---

## Kroger connection

Each user has their own Kroger connection, keyed by `userId`. One user's tokens or store must never be used for another user's requests. Facts marked *verified* come from the deep dive's live probes.

- **Search and pricing** use app credentials alone (client-credentials flow, no user login). This is what makes a no-login dry run possible. *Verified:* tokens last 30 minutes, so cache one and refresh at about 25. Prices appear only when the search carries `filter.locationId`. `filter.limit` is at most 50. Phase 5 built this adapter.
- **Store:** chosen from the Locations API by zip, and saved as `krogerLocationId` on the user's profile (Phase 5). It is not stored on the connection: the dry run needs a store before any Kroger sign-in.
- **Cart** needs the user's Kroger sign-in, with an authorization code and PKCE, for the scope `cart.basic:write` (*verified*).
  - Requesting a scope the app isn't registered for fails the whole sign-in.
  - The callback is `/api/kroger/callback`. Register `https://app.example.com/api/kroger/callback` and, for development, `http://localhost:3001/api/kroger/callback`. The probe scripts' `http://localhost:3001/kroger/callback` stays registered while they exist (roadmap "Deployment topology").
- **Tokens** (*verified*):
  - Access tokens last 30 minutes, and refresh tokens **rotate on every refresh**. Persist the new refresh token, encrypted, before using the new access token, and serialize refreshes per user.
  - If a refresh fails, mark the link `needsRelink` and show "Reconnect Kroger" instead of failing the send.
  - The refresh token's own lifetime is unknown.
- **Cart add** (*verified*): `PUT /v1/cart/add` with `{ items: [{ upc, quantity }] }` returns `204` with an empty body. There is no read-back (`/cart` is 404; `/carts` is 403 for a scope we don't hold). So:
  - a 204 is the only confirmation;
  - nothing can be removed from the cart from the app;
  - re-sending a run **adds again**. The app warns before a second send and never syncs.
- **Sending** (roadmap Phase 7 step 4):
  - Send in chunks and record each line as `added`, `rejected` or `unknown`.
  - **Never auto-retry an ambiguous failure** (timeout, 5xx, dropped connection): the add may have gone through. Only a definite 4xx rejection is safe to retry.
  - An `unknown` chunk stops the run. The app names the items to check in the Kroger cart and offers a manual "send these again".
- **Environment:**
  - Existing: `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET` and `KROGER_REDIRECT_URI` (see [.env.example](../../apps/backend/.env.example)).
  - From Phase 5: `KROGER_MODE` (`real` | `fake` | `off`) and the two daily budgets, `KROGER_PRODUCTS_DAILY_BUDGET` and `KROGER_LOCATIONS_DAILY_BUDGET`.
  - New (roadmap names): `TOKEN_ENC_KEY` (AES-256-GCM, a fresh IV per record).
- **To verify** (deep dive "Still unverified"). *The sender was built on assumed answers, and C2 in the task doc checks them:*
  - how many items one cart call accepts;
  - what `quantity` means for items sold by weight;
  - what a duplicate send does.

---

## Data model

Two new Mongo collections, declared in `collections.ts`, with Zod contracts in `packages/shared/src/cart-runs.ts`. Both carry `userId`, and every query filters on it. Names follow the roadmap's collections table.

```typescript
// krogerTokens: one per user (unique index on userId).
type KrogerTokensDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  accessTokenEnc: string;          // AES-256-GCM, fresh IV per record
  refreshTokenEnc: string;         // replaced on every refresh (rotation)
  accessTokenExpiresAt: Date;
  status: "linked" | "needsRelink";
  linkedAt: Date;
  updatedAt: Date;
};

// cartRuns: index (userId, weekIso, status).
type CartRunDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  weekIso: string;                 // the planned week it was built for
  locationId: string;              // the store it was priced at
  status: "needsApproval" | "sending" | "sentToCart" | "sendStopped" | "discarded";
  lines: CartRunLine[];            // embedded: lines never outlive their run
  estimatedTotal: number;          // ours, shown on the success screen; Kroger's total may differ
  builtAt: Date;                   // prices and stock change: the review shows when it was built
  stale: boolean;                  // the Groceries list changed after building
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type CartRunLine = {
  id: string;                      // also the ref of its cartRunSent purchase signal
  todoId: ObjectId;                // the Groceries task it came from
  itemKey: string;
  occurrenceKey: string;           // the task's, so send and completion are one purchase
  searchTerm: string;
  need: { numeric: number; unit: string; packaged: boolean } | null;
  status: "matched" | "needsReview" | "skipped";
  reviewReason: "noMatch" | "unavailable" | "ambiguousUnits" | "largeSurplus" | "noAmount" | "ruleUnmet" | "onlyAvoided" | null;
  skipReason: "haveIt" | "elsewhere" | null;  // "elsewhere" also sets the item's store
  candidates: KrogerCandidate[];   // top N from search, so swapping needs no new call
  pick: "approved" | "confirmBrand" | "newForYou" | null;  // how the default was chosen
  selectedUpc: string | null;      // the default pick, a taken offer, or the user's swap
  chosenBy: "default" | "offer" | "swap" | null;
  offer: { upc: string; savingPerLine: number } | null;   // the cheaper option, if any
  rateUpc: string | null;          // a product tried last time, to ask about on this line
  packageCount: number;
  surplusNote: string | null;      // e.g. "buying 2 lb, need 1.5 lb"
  sendResult: "added" | "rejected" | "unknown" | null;
};

type KrogerCandidate = {
  upc: string;                     // what the cart add takes (equal to productId in every fixture so far)
  description: string;
  brand: string | null;
  size: string;                    // "1/2 gal"
  soldBy: string;                  // "UNIT", or a by-weight value
  price: number;                   // price.regular
  promoPrice: number | null;       // price.promo; absent when nothing is on sale
  promoEndsAt: string | null;      // the price's expirationDate; years out means "no stated end"
  stockLevel: string;              // inventory.stockLevel
  curbside: boolean;               // fulfillment.curbside
  tags: string[];                  // the Phase 4 product tags it's labeled with
  approval: "approved" | "tried" | "rejected" | null;  // from the item's settings when the run was built
};

// Added to Phase 4's itemSettings (one per user per item): the user's decisions about products, the source of
// truth for approval. Unlike purchaseItems.products, which is derived counts, this is never rebuilt.
products: Array<{
  upc: string;
  brand: string | null;
  description: string;
  status: "approved" | "tried" | "rejected";
  updatedAt: Date;
}>;
```

The PKCE verifier and OAuth `state` for a sign-in in progress are short-lived; where they're kept (a short-TTL document or a signed cookie) is decided in Phase 7. *Decided (T2): a short-lived document, `krogerSignIns`.*

Differences from the first draft:
- Every document has `userId`.
- The status `placed` became `sentToCart`.
- Run lines are embedded instead of a separate collection.
- Candidates are stored, so the user can swap in review without another API call.
- `userOverrideProductId` became `selectedUpc`. Products are identified by UPC, the field the cart add takes.
- Added in this revision:
  - The collection names are the roadmap's (`krogerTokens`, `cartRuns`).
  - The store moved to the profile.
  - Runs carry `weekIso`, `locationId`, `builtAt` and `stale`.
  - Lines carry `itemKey`, `occurrenceKey`, `skipReason` and `sendResult`, and have the two rule-based review reasons.
  - Candidates carry what matching needs (brand, `soldBy`, stock level, pickup, tags, approval).
  - Product approvals on the item's settings, and the line fields behind cheaper options and ratings (`pick`,
    `chosenBy`, `offer`, `rateUpc`).

## Backend and UI placement

- **Backend:**
  - `apps/backend/src/modules/cart-runs/` (`routes.ts`, `service.ts`, `mapper.ts`).
  - `modules/kroger/` holds the OAuth flow and tokens. Phase 5 put the store routes and recipe deals there, behind the `KrogerClient` adapter in `lib/adapters/kroger`.
  - The pure scoring and unit math goes in `packages/shared`, so it is unit-tested like `shopping-list.ts`.
- **Routes**, all under `/api`:
  - `POST /kroger/connect` → the Kroger sign-in URL, which the page navigates to. It's a POST because starting a sign-in writes the PKCE state, and a GET must have no side effects.
  - `GET /kroger/callback` checks `state` against the signed-in user's pending sign-in, then stores the tokens.
  - `POST /kroger/disconnect`.
  - `POST /cart-runs` (build for a week), `GET /cart-runs/:id`, `PATCH /cart-runs/:id/lines/:lineId` (swap, skip, buy elsewhere, package count), `POST /cart-runs/:id/send`, `DELETE /cart-runs/:id`.
  - `/api/kroger/*` responses are `Cache-Control: no-store`, like `/api/auth/*` (Phase 3 T1). The callback is a top-level navigation to `/api`, which the service worker already passes to the network.
  - Store selection is Phase 5's, through the profile (`krogerLocationId`).
- **Frontend:**
  - "Build Kroger cart" appears on a planned week with a generated list (roadmap step 1): in the Shopping List panel, and in the Groceries bucket view.
  - "Connect Kroger" sits on the Preferences screen (Phase 4 T8), beside Phase 5's store picker.
  - The review screen is fully keyboard operable and follows the README's accessibility rules. State lives in a `useCartRun` hook beside `useMealPlanning`.
- **Staleness:** if the Groceries list changes after a run is built, mark the run stale and offer a rebuild rather than diffing. Prices and stock can also change, so show when the run was built.

## After send: the purchase ledger

Each `added` line writes a purchase signal to the Phase 4 ledger:
- source `cartRunSent`, with ref = the line's id;
- the line's `occurrenceKey`;
- the selected product's UPC, brand and description.

Completing the task writes the same occurrence key, so the purchase counts once, whichever comes first. The UPC credits brand memory either way. Each `added` line whose product isn't approved also marks that product tried on its item, so the next run asks about it. `rejected` and `unknown` lines write nothing. The success screen offers "Mark these done". Otherwise tasks stay open until shopped (roadmap step 5). A sent cart can't be un-sent, so its signal stays even if the user removes the item in Kroger's app; the Purchase history screen is where that's corrected.

---

## Suggested build slices

0. **Prerequisites**, built in earlier phases:
   - Phase 4: structured grocery lines (T3), stores per item (T13), the ledger (T7), preferences (T5).
   - Phase 5: the store picker, the Kroger adapter and its cache, the matching functions.
1. **Dry run (no login):** app credentials only. Build a run from the Groceries tasks, and show matches with the approval rule and preference layers applied, the cheaper options, and an estimated total. Confirming a brand's first product and the thumbs up and down work here too. This proves the matching logic and the unit math, and it is a useful price estimate on its own.
2. **Cart hand-off:** first the probes listed under [Kroger connection](#kroger-connection). Then:
   - Kroger sign-in with PKCE, and token storage and rotation;
   - the chunked send;
   - the ledger signals, and marking products tried;
   - the success screen, with its link and "Mark these done";
   - per-product ratings on the Purchase history screen.
3. **Quality:** the optional LLM for ambiguous items.

## Open questions

- ~~**Lowest cost or least effort?**~~ Decided 2026-11-23 (see [Choosing the product](#choosing-the-product-decided-2026-11-23)):
  - A cheaper unit price, including another size on sale, may change the pick among approved products.
  - A product the user hasn't approved is never picked automatically. Review offers it as a cheaper option.
  - Buying a product doesn't approve it. The next run asks for a thumbs up or down.
- ~~Should a Groceries task's `bestStore` be a controlled value (a store dropdown) instead of free text, so "Kroger" matches reliably?~~ Decided 2026-11-23: the store is remembered per item, Kroger by default, and names are compared through `storeKey()`, which also treats Kroger's other store names as Kroger ([phase-4-tasks.md](phase-4-tasks.md) T13).
- ~~After sending to the cart, should the sent tasks be marked complete, or stay until the user actually shops?~~ Decided (roadmap step 5): they stay open until shopped, and the success screen offers "Mark these done". Either way the purchase counts once.
- ~~Brand memory ("always buy this one for this ingredient") may be worth pulling ahead.~~ Decided: it is the Phase 4 ledger's per-item product counts, and the matcher uses it from slice 1.

## Multi-store path (future)

Only Kroger has an open API. The table below came from the earlier draft and has **not been re-verified**.

| Store | API status |
|---|---|
| Kroger | Public developer API: product search, pricing, cart |
| Whole Foods | No public API (Amazon-owned); would need browser automation |
| Meijer | No public API; browser automation or an Instacart partner API |
| Aldi | Minimal online ordering; mostly Instacart-dependent |
| Instacart | No open developer API; partner access exists but isn't public |

Per-item store assignment now exists as a user setting (Phase 4 T13). Multi-store optimization would *suggest* those assignments: minimize spend subject to a max-stores limit, with a minimum-savings threshold to justify a second store. It would also need more than one simultaneous connection, and the optimizer should show the user the cost of extra pickup trips.
