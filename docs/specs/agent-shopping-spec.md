# Kroger Cart Builder — Future Feature Spec

**Status:** idea, not scheduled. Depends on the meal planning → Groceries bucket pipeline (already shipped) and a small data-model change described under [Prerequisite](#prerequisite-keep-structured-quantities-on-grocery-tasks).

## Overview

Take the items in the **Groceries** bucket and, for each one, find a matching Kroger product at the user's store, price it, and load the matches into a Kroger cart. The user reviews every match in the app first, then sends the cart to Kroger and finishes checkout and pickup scheduling there.

Most of this is a deterministic pipeline (parse, search, score, add to cart). An LLM is optional and only useful for ambiguous matches (see [Where an LLM helps](#where-an-llm-helps)). "Agent" is not a requirement of the design.

## Scope (v1)

- **Kroger only.** It has a public developer API (`developer.kroger.com`) with product search, per-store pricing, and cart add. No scraping.
- **Pickup only.** The store is chosen once from a zip code.
- **Review before send.** Nothing goes to the Kroger cart until the user approves the match list in the app.
- **The app never places an order.** The Kroger Cart API adds items to a cart; checkout and the pickup slot happen on kroger.com or in their app. The final step of the flow is a hand-off link, not "place order". *(Verify against current Kroger docs before building. If it turns out an order can be placed via API, we still don't want to.)*

### Out of scope for v1

- Multi-store comparison or optimization
- Delivery
- Placing orders from the app
- Brand preferences / auto-substitution
- Scheduled or recurring runs
- Sharing a Kroger connection or cart between users (each account connects its own, see below)

---

## How the app works today (context this feature builds on)

- **Per-user accounts.** Each person signs in with email and password and has a private space: every domain document carries `userId`, and services filter on the session's user ([v2-roadmap.md](v2-roadmap.md) Phase 1). So a Kroger connection, preferred store and shopping runs are **per user**, never app-level.
- **Stack:** Fastify + MongoDB backend, React/Vite frontend, Zod contracts in `packages/shared`. Backend features live in `apps/backend/src/modules/<name>/{routes,service,mapper}.ts`; collections are declared in [collections.ts](../apps/backend/src/db/collections.ts).
- **Shopping list generation** ([meal-plans/service.ts](../apps/backend/src/modules/meal-plans/service.ts)): the planned week's recipes are scaled and merged by `aggregateShoppingList` ([shopping-list.ts](../packages/shared/src/shopping-list.ts)), then written as `Todo` rows in the **Groceries** bucket (`source: "mealPlan"`). Each task has `title` = ingredient name (e.g. "Chicken thighs") and `notes` = a display string like `"3 lbs · Kroger"`.
- **Per-ingredient `bestStore`** is free text on each recipe ingredient. It is how a user already says "buy this at Kroger".
- **Pantry handling already exists in two forms:** `bulk` ingredients (spices, oil, milk) cap at the largest single-recipe request instead of summing, and the Shopping List panel lets the user exclude ingredients before generating.
- Users can also add Groceries tasks by hand (`source: "manual"`), as free text.

---

## Prerequisite: keep structured quantities on grocery tasks

Today the amount, unit, and store only survive as the `notes` string. `aggregateShoppingList` already computes them structurally (`numeric`, `unit`, `packaged`, `bestStore`) and then throws that away. Parsing `"3 lbs · Kroger"` back out of text is fragile and unnecessary.

Add an optional field to `TodoDocument` and the shared `todoSchema`, written during generation:

```typescript
shopping?: {
  amount: number | null;      // merged, un-rounded (e.g. 2.5); null for mixed-unit display overrides
  unit: string;               // "lbs", "bag", "" for unitless
  packaged: boolean;          // sold in whole packages; round up
  bestStore: string | null;
}
```

- Meal-plan tasks get this for free: no normalizer, no LLM.
- Manual tasks have no `shopping` field and take the slower path (best-effort parse of the title, otherwise `needsReview`).
- Mixed-unit merges (`"2 lbs + 8 oz"`, a `displayOverride` today) have `amount: null` and always go to `needsReview`. Unit reconciliation is already listed as a v2 concern in the PRD.
- Task selection: by default, send active Groceries tasks where `bestStore` matches Kroger (case-insensitive) or is empty. A toggle lets the user include everything.

---

## Pipeline

```
Groceries tasks (active)
        │
        ▼
┌─────────────────────┐
│ Select & Parse      │  Structured `shopping` field when present (meal-plan items);
│                     │  best-effort title parse for manual items; else needsReview.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Kroger Search       │  One product search per item at the preferred store.
│                     │  Top N candidates: name, size, price, promo price, stock.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Match & Select      │  Score candidates: (1) relevance to the item name,
│                     │  (2) unit price, (3) package size fit, (4) in stock.
│                     │  Decides package count; never buys extra packages
│                     │  when one is enough.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Review UI           │  Per item: matched product, size, price, surplus note.
│                     │  User can swap (pick another candidate / search),
│                     │  skip, or accept. Items needing attention are on top.
└────────┬────────────┘
         ▼
┌─────────────────────┐
│ Send to Kroger Cart │  On approval only. Then show a link to finish checkout
│                     │  on Kroger.
└─────────────────────┘
```

### Unit and package-size matching

- Compare on price-per-unit, not string similarity. `"3 lbs"` against `"Boneless Skinless Chicken Thighs, ~2.5 lb"` needs a common unit (oz is the natural base).
- Weight and volume convert within their own family. Count units (`bag`, `bunch`, `block`, `each`) match packages by count. A weight need against a volume-only package, or vice versa, is ambiguous → `needsReview`.
- **Round up to the nearest sellable package** and show the surplus ("buying 2 lb for a 1.5 lb need"). This mirrors how the shopping list already rounds `packaged` units up at render time.
- Prefer one larger package over several small ones only when unit price wins and surplus is small. Otherwise show both as candidates.

### Needs review (replaces "flagged")

An item is `needsReview` when there is no match, the best match is out of stock, units are ambiguous, the surplus is large, or the amount is null. These show at the top of the review screen. They never silently drop out of the run and never block the other items.

*(The draft called this "flagged". Renamed to avoid colliding with `isFlagged`, which the UI now calls Prioritize.)*

### Where an LLM helps

Optional, and not in the first slice. Two places where code alone is weak:
1. Choosing among candidates when relevance is unclear ("stock": broth or cattle feed?).
2. Parsing messy manual items ("a couple lemons, whatever's cheap").

If used: Claude via the Anthropic SDK with a small, cheap model, structured output validated by Zod, and only for items code could not resolve confidently. Scoring and package math stay in plain code so they are testable.

---

## Kroger connection

Each user has their own Kroger connection, keyed by `userId`. One user's tokens or store must never be used for another user's requests.

- **Search/pricing** works with app credentials alone (client-credentials flow, no user login). This is what makes a no-login dry run possible (see slices).
- **Cart** needs the user's Kroger login via the OAuth authorization-code flow. The backend hosts the redirect URI (e.g. `/api/kroger/callback`); a localhost redirect URI must be registered with Kroger for dev.
- New env vars in [.env.example](../apps/backend/.env.example): `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET`, `KROGER_REDIRECT_URI`, and a key used to encrypt stored tokens (`TOKEN_ENCRYPTION_KEY`).
- Preferred store comes from the Location API by zip code, chosen once in a settings screen.

*(Scope names, token lifetimes, and whether cart contents can be read back or items removed need to be confirmed from Kroger's docs. Assume they cannot be removed: that is why review comes first, and why a run must never be sent twice. Cart adds are additive, so a re-send would double the items.)*

---

## Data model

Two new Mongo collections, declared in `collections.ts`, with Zod contracts in a new `packages/shared/src/shopping-agent.ts`. Both carry `userId` and every query filters on it. The roadmap's index table names them `krogerTokens` and `cartRuns`; where it differs from this sketch, the roadmap wins.

```typescript
// One per user (unique index on userId).
type KrogerConnectionDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  accessTokenEnc: string;     // encrypted at rest
  refreshTokenEnc: string;    // encrypted at rest
  tokenExpiresAt: Date;
  preferredStoreId: string;   // from zip lookup
  preferredStoreName: string; // for display
  connectedAt: Date;
};

type ShoppingRunDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  createdAt: Date;
  updatedAt: Date;
  status: "building" | "needsApproval" | "sentToCart" | "discarded";
  items: ShoppingRunItem[];   // embedded: items never outlive their run
  estimatedTotal: number;
  sentToCartAt: Date | null;
};

type ShoppingRunItem = {
  id: string;
  todoId: ObjectId;                // the Groceries task this came from
  searchTerm: string;
  need: { amount: number | null; unit: string } | null;
  status: "matched" | "needsReview" | "skipped";
  reviewReason: "noMatch" | "outOfStock" | "ambiguousUnits" | "largeSurplus" | null;
  candidates: KrogerCandidate[];   // top N from search, so swapping needs no new call
  selectedProductId: string | null; // best match, or the user's swap
  packageCount: number;
  surplusNote: string | null;      // e.g. "buying 2 lb, need 1.5 lb"
};

type KrogerCandidate = {
  productId: string;               // Kroger UPC
  name: string;
  size: string;                    // "2 lb", "12 oz"
  price: number;
  promoPrice: number | null;
  inStock: boolean;
};
```

Differences from the earlier draft: `userId` on every document (the app now has per-user accounts); the status `placed` became `sentToCart`; run items are embedded instead of a separate collection; candidates are stored so the user can swap in review without another API call; `userOverrideProductId` is folded into `selectedProductId`.

## Backend and UI placement

- **Backend:** new module `apps/backend/src/modules/shopping-runs/` (`routes.ts`, `service.ts`, `mapper.ts`), plus a `kroger` client wrapper under `lib/` or the module. The pure scoring and unit math goes in `packages/shared` so it is unit-tested like `shopping-list.ts`.
- **Routes (sketch):** `GET/POST /kroger/connect`, `GET /kroger/callback`, `PUT /kroger/store`, `POST /shopping-runs` (build), `GET /shopping-runs/:id`, `PATCH /shopping-runs/:id/items/:itemId` (swap/skip), `POST /shopping-runs/:id/send`, `DELETE /shopping-runs/:id`.
- **Frontend:** an entry point from the Groceries bucket (and/or the Shopping List panel) opens a review screen. Settings gets a "Connect Kroger" and store picker. State follows the existing hook pattern (a `useShoppingRun` alongside `useMealPlanning`).
- **Staleness:** if the Groceries list changes after a run is built, mark the run stale and offer a rebuild rather than diffing. Prices and stock can also change, so show when the run was built.

---

## Suggested build slices

0. **Prerequisite:** add the `shopping` field to grocery tasks and write it in `generateShoppingListForWeek`. Independently useful, no Kroger needed.
1. **Dry run (no login):** app credentials only. Pick store by zip, build a run from the Groceries bucket, show matches and an estimated total. This proves the matching logic and the unit math, and it is a genuinely useful price estimate on its own.
2. **Cart hand-off:** Kroger OAuth, `send`, and the link out to Kroger checkout.
3. **Quality:** brand preferences remembered per ingredient, optional LLM for ambiguous items, optional "mark tasks complete once sent".

## Open questions

- Is the goal lowest cost or least effort? That sets how hard the matcher should optimize unit price versus just picking a sensible default.
- Should a Groceries task's `bestStore` be a controlled value (a store dropdown) instead of free text, so "Kroger" matches reliably?
- After sending to the cart, should the sent tasks be marked complete, or stay until the user actually shops?
- Brand memory ("always buy this one for this ingredient") may be worth pulling ahead of the other v2 ideas. It is probably the biggest quality-of-life win after the basic flow.

## Multi-store path (future)

Only Kroger has an open API. The table below came from the earlier draft and has **not been re-verified**.

| Store | API status |
|---|---|
| Kroger | Public developer API: product search, pricing, cart |
| Whole Foods | No public API (Amazon-owned); would need browser automation |
| Meijer | No public API; browser automation or an Instacart partner API |
| Aldi | Minimal online ordering; mostly Instacart-dependent |
| Instacart | No open developer API; partner access exists but isn't public |

Multi-store optimization would add per-item store assignment (minimize spend subject to a max-stores limit), a minimum-savings threshold to justify a second store, more than one simultaneous connection, and the cost of extra pickup trips, which the optimizer should show the user.
