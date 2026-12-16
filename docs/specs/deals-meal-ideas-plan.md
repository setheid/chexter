# Weekly Savers & Try Something New — Development Plan

**Status:** superseded. The [roadmap](v2-roadmap.md)'s Phase 5 built Phase 0 below and a form of Weekly Savers (2026-12-07; [phase-5-tasks.md](phase-5-tasks.md)), differently:
- **No price snapshots.** Kroger's Acceptable Use Policy rules them out. Searches run when the user opens Meal planning and are cached in memory for an hour.
- **Marks, not dollars saved.** Saved recipes are marked by their main ingredients on sale and ranked by how many are, not by the dollars they save.

The roadmap's Phase 6 built Try Something New (2026-12-16; [phase-6-tasks.md](phase-6-tasks.md)), differently:
- **Asked for, never scheduled.** **Suggest meals** in Meal planning writes a batch, kept for seven days, with at most two refreshes a week. Nothing is written in the background (Kroger's policy rules out searches the user didn't start).
- **Three dinners:** two close to home and one new, in a row above "Good this week". No other meal types.
- **Marks only.** Ideas are marked by their main ingredients on sale, as recipes are, with no estimated cost or savings; that needs Phase 7's package math.
- **Tastes are worked out on read** from planned meals, saved recipes and feedback on ideas, fading over time, not stored as a preference profile; Preferences shows them, each removable.
- **Cuisine is the only trait the model extracts** (a tag on each recipe). There's no `recipeSuggestions` collection or extracted recipe traits: batches are kept in `mealIdeaBatches`, and a saved idea is an ordinary recipe.

Where this plan and the roadmap or a phase task doc differ, they win. Shares its Kroger pricing foundation with the [Kroger Cart Builder spec](agent-shopping-spec.md).

**Per-user data:** this plan predates per-user accounts. Every collection below that holds a user's data (`krogerSettings`, the pinned ingredient → product mappings, `weeklySavers`, `preferenceOverrides`, `recipeSuggestions`) carries `userId` and every query filters on the session's user. Only Kroger's own price data (the candidates in `priceSnapshots`) may be shared across users. The [roadmap](v2-roadmap.md)'s index table wins where it differs.

## Goals

1. **Weekly Savers.** Each week, rank the recipes already saved in the app by how much they save at current Kroger sale prices, and badge the best ones so they're easy to pick when planning the week.
2. **Try Something New.** On request, suggest three recipes that are *not* in the library. They should be personalized (learned from saved recipes, what actually gets planned, and feedback on past suggestions) and should lean on what's on sale.

Weekly Savers is deterministic: no LLM, fully testable. Try Something New is where the agent behaviour lives. It needs a preference profile and recipe generation.

## Context: what exists today

- **Recipes** ([recipes.ts](../packages/shared/src/recipes.ts)): `name`, `servings`, `instructions[]`, optional `slot` (breakfast/lunch/dinner), and `ingredients[]` with `name`, `quantity` (cooking amount), `storeQuantity` (how you buy it, e.g. "2 lbs"), free-text `bestStore` (removed in Phase 4 T13: each item now remembers where it's bought, Kroger unless set), and `bulk` (pantry staple). There are no tags, ratings, cuisines, or cook times.
- **Meal plan history** ([meal-plans.ts](../packages/shared/src/meal-plans.ts)): every planned meal is a `mealPlans` row with `recipeId`, `weekOf`, day, slot and servings, kept across weeks. This is the best existing signal of what actually gets cooked.
- **Shopping math** ([shopping-list.ts](../packages/shared/src/shopping-list.ts)): parses and scales `storeQuantity`, merges across recipes, and rounds packaged units up. Pricing a recipe reuses this.
- **Per-user accounts** (email + password, invite-only signup); every domain document carries `userId` and services filter on the session's user. Fastify + Mongo backend with `modules/<name>/{routes,service,mapper}.ts`; Zod contracts in `packages/shared`.
- **No LLM** anywhere in the stack yet.
- The app runs locally with no scheduler, so anything "weekly" is computed on demand and cached.

---

## Phase 0 — Kroger pricing foundation (shared with the Cart Builder)

Size: **M**. Same work as the Cart Builder's "dry run" slice; build it once.

### What it delivers

- Kroger API client using app credentials (client-credentials flow; no user login needed for search and prices).
- Store picker by zip code (Location API). One preferred store per user.
- `priceIngredient(name)` → ranked Kroger candidates with regular price, promo price, size, and stock, plus a match confidence.
- A price cache so a week's worth of lookups isn't repeated.

### How "deals" are discovered

Assume Kroger has **no "everything on sale this week" endpoint** (verify; if one exists, use it). Instead, deals are found by searching a bounded set of terms and keeping results where `promoPrice < regularPrice`:

- **Library terms:** every unique normalized ingredient name across saved recipes, excluding `bulk` staples. This is what Weekly Savers needs. Likely 50–200 searches; run them in parallel with a concurrency limit and respect Kroger rate limits.
- **Seed terms:** a curated list (~40–60) of common proteins, produce, and staples. This lets Try Something New find deals on things you *don't* already cook with.

### Ingredient → product mapping

The weak point of the whole feature: if "chicken thighs" matches a frozen breaded product, the savings are fiction.

- Reuse the Cart Builder's matcher (relevance, unit price, size fit, stock).
- Store the chosen mapping per normalized ingredient name. Let the user correct it once ("not that one, this one"); a pinned mapping is used from then on.
- Only matches above a confidence threshold count toward badges. Low-confidence ingredients are listed as "couldn't price" rather than guessed.

### Data

```typescript
// Collection: krogerSettings (one per user). Store choice; OAuth tokens get added later by the Cart Builder.
type KrogerSettingsDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  preferredStoreId: string;
  preferredStoreName: string;
  zip: string;
  updatedAt: Date;
};

// Collection: priceSnapshots. One row per (store, ingredient term), refreshed when stale.
type PriceSnapshotDocument = {
  _id?: ObjectId;
  storeId: string;
  term: string;                 // normalized ingredient name or seed term
  fetchedAt: Date;              // treat as stale after ~3 days (configurable)
  candidates: Array<{
    productId: string;
    name: string;
    size: string;
    regularPrice: number;
    promoPrice: number | null;
    inStock: boolean;
  }>;
  selectedProductId: string | null;
  confidence: number;           // 0–1 from the matcher
  pinned: boolean;              // user confirmed this mapping
};
```

Pinned mappings should outlive refreshes: a refresh updates prices but keeps `selectedProductId` when `pinned` is true.

### Code placement

- `apps/backend/src/modules/pricing/` (routes, service, mapper) plus a Kroger client wrapper.
- Matching and unit math in `packages/shared` as pure functions, unit-tested like `shopping-list.ts`.
- New env vars: `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET`.

### Done when

- Picking a store and pressing "Refresh prices" prices every library ingredient, with a visible list of matches and "couldn't price" items.
- Correcting a match persists across refreshes.
- Tests cover matching and unit conversion with hand-written fixtures in the Kroger API's shape (recorded responses
  stay out of the repo); no test calls the real API.

---

## Phase 1 — Weekly Savers (existing recipes)

Size: **M**. No LLM.

### Scoring

For each saved recipe, at its default `servings`:

1. Scale each ingredient's `storeQuantity` with the existing shopping-list parser.
2. Skip `bulk` ingredients (assumed on hand), and skip ingredients that couldn't be priced. Track the skipped count.
3. For priced ingredients, work out packages needed (round up, as the shopping list does) and compute:
   - `regularCost` = packages × regular price
   - `saleCost` = packages × (promo price ?? regular price)
4. Recipe `savings = regularCost − saleCost`, and `savingsPct = savings / regularCost`.

A recipe is a **Weekly Saver** when its savings clear a threshold (start with **≥ $3 or ≥ 20%**, both configurable) *and* most of its non-bulk ingredients were priced (start with ≥ 70%). That coverage rule stops a recipe from being badged because of one lucky match while the rest is unknown. Cap the badge at the top ~5 recipes so it stays meaningful.

Keep scoring as a pure function in `packages/shared` (input: recipes + price snapshots; output: per-recipe results) so it's tested without Mongo or Kroger.

### Data

```typescript
// Collection: weeklySavers. One per (userId, weekOf, storeId); recomputed when prices refresh.
type WeeklySaversDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  weekOf: Date;
  storeId: string;
  computedAt: Date;
  results: Array<{
    recipeId: ObjectId;
    regularCost: number;
    saleCost: number;
    savings: number;
    savingsPct: number;
    pricedCoverage: number;       // fraction of non-bulk ingredients priced
    isSaver: boolean;
    dealIngredients: Array<{ name: string; regularPrice: number; promoPrice: number }>;
  }>;
};
```

### UI

- **Badge** on recipe cards in [RecipeLibrary.tsx](../apps/frontend/src/components/RecipeLibrary.tsx) and in the recipe picker of [MealPlanningView.tsx](../apps/frontend/src/components/MealPlanningView.tsx): "Weekly saver · save $4.20". Hover or tap shows the sale ingredients and their prices.
- **"Best for this week" strip** at the top of Meal Planning: saver recipes sorted by savings, one tap to add to a day.
- **Shopping list preview** gets an "estimated cost" and "estimated savings" line for the planned week (same math, applied to the merged list).
- **Freshness:** show when prices were fetched. Opening Meal Planning refreshes automatically if the snapshot is stale; a "Refresh deals" button forces it.

### Done when

- With a store set, the library shows badges on recipes that meet the threshold, with correct savings for a known fixture set.
- Recipes with poor price coverage are never badged.
- Planning a saver recipe updates the shopping list's estimated savings.

---

## Phase 2 — Preference profile

Size: **M**. Small LLM use (trait extraction), everything else deterministic.

### Can preferences be extracted from saved recipes?

Yes, with a caveat. Saved recipes show **what you cook**, not what you'd want next, and there are no ratings. Three signals, from strongest to weakest:

1. **Feedback on suggestions** (from Phase 3): saved, "more like this", "not for me" with a reason. Explicit, but starts empty.
2. **Meal plan history:** how often and how recently each recipe gets planned. A recipe planned eight times is a favourite; one saved but never planned is a weak negative. Available today, no new UI needed.
3. **Library content:** cuisines, proteins, techniques, and effort level across saved recipes. Recipes have no tags, so these traits are extracted (below).

The profile combines all three, with history and feedback weighted above raw library content.

### Recipe trait extraction

- On recipe create or update, a small, cheap model reads name, ingredients, and instructions and returns structured traits, validated with Zod:

```typescript
type RecipeTraits = {
  cuisine: string;              // "Mexican", "Italian", "American comfort", ...
  mainProtein: string | null;   // "chicken", "beef", "beans", ...
  dishType: string;             // "soup", "sheet-pan", "pasta", "salad", ...
  techniques: string[];         // "grill", "slow-cook", "stir-fry", ...
  activeMinutes: number | null; // estimated hands-on time
  dietary: string[];            // "vegetarian", "gluten-free", ...
};
```

- Stored on the recipe as `traits` plus a hash of the inputs, so it re-runs only when the recipe changes. A one-time backfill covers existing recipes.
- Traits are shown on the recipe and are editable, so a wrong guess can be fixed.

### Profile aggregation (deterministic)

`buildTasteProfile(recipes, mealPlanHistory, feedback)` in `packages/shared`:

- Each recipe contributes weight = base (it's in the library) + plan count with recency decay.
- Each feedback event adds positive or negative weight to the suggestion's traits.
- Output: weighted likes per trait value (cuisines, proteins, dish types, techniques), dislikes, ingredients to avoid, typical active time, typical servings.

The profile is computed on demand, not stored as truth. Only explicit user overrides are stored.

### "Your preferences" screen

Shows the profile in plain terms ("You mostly cook: Mexican, Italian · chicken, beef · under 30 min") and allows explicit overrides: never suggest an ingredient, always or never a cuisine, max active time, dietary rules. Overrides always beat learned weights. This keeps personalization transparent and fixable.

### Data

```typescript
// Added to RecipeDocument
traits?: RecipeTraits;
traitsInputHash?: string;
origin?: "manual" | "suggested";   // lets the profile learn from suggestions you kept

// Collection: preferenceOverrides (one per user)
type PreferenceOverridesDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  avoidIngredients: string[];
  cuisines: { always: string[]; never: string[] };
  maxActiveMinutes: number | null;
  dietary: string[];
  updatedAt: Date;
};
```

### Done when

- Every recipe has traits; editing a recipe refreshes them.
- The preferences screen reflects the library and plan history, and overrides persist.
- Profile aggregation is unit-tested with fixture recipes and history.

---

## Phase 3 — Try Something New (three new recipes)

Size: **L**. The agentic part.

### Flow

1. The user presses **Try something new** in Meal Planning.
2. Backend gathers context:
   - Taste profile and overrides (Phase 2)
   - Current deals from price snapshots, especially seed terms (Phase 0)
   - Names and traits of existing recipes (to avoid near-duplicates)
   - Recently dismissed suggestions and their reasons (to avoid repeats)
3. **Generate:** one LLM call returns three recipe drafts in the existing `createRecipeRequestSchema` shape, plus `traits`, `rationale` ("uses chicken thighs on sale; like your Chicken Tinga but sheet-pan"), and the deal ingredients it relied on.
4. **Validate:** Zod-check every draft. Check that each `storeQuantity` parses with the shopping-list parser, and that no avoided ingredient or banned cuisine appears.
5. **Price:** run the drafts through Phase 1 scoring. If a draft relies on a deal that doesn't actually price, or breaks a rule, send it back with the reason and ask for a replacement. Bound this to **two revision rounds**; after that, show what passed.
6. Show the three cards.

### Mix

Pick **two close to your profile and one stretch**: a cuisine or technique you haven't tried that still respects the overrides. Without exploration, the profile collapses into suggesting the same handful of things. Make the ratio configurable.

### Cards and actions

Each card shows: name, rationale, estimated cost and savings, deal chips, active time, and a recipe preview.

- **Save to library:** creates a real recipe with `origin: "suggested"`. Strong positive signal.
- **Add to this week:** saves it and creates a meal plan entry on a chosen day.
- **More like this:** positive signal on its traits; replaces nothing.
- **Not for me:** reason chips (too much effort, don't like an ingredient, not my cuisine, other). Negative signal; replaces that card.
- **Refresh all:** a new batch of three.

### Data

```typescript
// Collection: recipeSuggestions
type RecipeSuggestionDocument = {
  _id?: ObjectId;
  userId: ObjectId;
  batchId: string;
  weekOf: Date;
  createdAt: Date;
  draft: CreateRecipeRequest;        // same shape as a saved recipe
  traits: RecipeTraits;
  rationale: string;
  kind: "close" | "stretch";
  estimate: { saleCost: number; savings: number } | null;
  status: "pending" | "saved" | "dismissed";
  feedback: {
    signal: "moreLikeThis" | "notForMe";
    reason: "effort" | "ingredient" | "cuisine" | "other" | null;
    note: string | null;
    at: Date;
  } | null;
  savedRecipeId: ObjectId | null;
};
```

The latest pending batch for the week is cached and shown again on revisit, so the LLM isn't called on every page load.

### Done when

- Pressing the button returns three valid, priced suggestions that respect every override.
- Save and Add to this week produce a normal recipe or meal plan entry with no special cases downstream (the shopping list just works).
- Feedback changes the next batch in a visible way (tested with a mocked LLM: dismissing a cuisine removes it from the next prompt context).

---

## LLM infrastructure (introduced in Phase 2)

- Anthropic TypeScript SDK in the backend, behind a small `lib/llm.ts` wrapper with an interface tests can mock. **No test calls the real API.**
- Env: `ANTHROPIC_API_KEY`, `LLM_MODEL_GENERATION` (default `claude-sonnet-5-5`), `LLM_MODEL_EXTRACTION` (default `claude-haiku-5-5`).
- Structured output via tool use or JSON schema, always validated with Zod before anything is stored.
- Prompts live in versioned files next to the module, so prompt changes show in diffs.
- Rough cost: trait extraction is one cheap call per recipe edit; suggestions are one to three calls per batch. Personal-use volume should be cents per week.
- Feature-flag the whole thing: with no API key, Phase 2 falls back to a history-only profile and Phase 3 is hidden.

## Build order

| Phase | Ships | Needs LLM | Depends on |
|---|---|---|---|
| 0. Pricing foundation | Store picker, priced ingredients, match correction | No | Kroger developer account |
| 1. Weekly Savers | Badges, "Best for this week", savings on shopping list | No | 0 |
| 2. Preference profile | Recipe traits, preferences screen, overrides | Small | — (can run in parallel with 0–1) |
| 3. Try Something New | Three personalized, deal-aware suggestions with feedback | Yes | 0, 1, 2 |

Phases 0 and 1 deliver the savings value on their own. Phase 2 can start any time because it only needs recipes and meal plan history.

## Risks

- **Deal coverage.** Without a sale-items endpoint, you only see deals on terms you search. Library plus seed terms is a reasonable bound; widen the seed list if suggestions feel repetitive.
- **Match accuracy.** A wrong product match produces fake savings. Mitigated by the confidence threshold, the coverage rule for badges, and pinned mappings.
- **Loyalty-card prices.** Unknown whether the API's promo price reflects card-only deals. That affects whether savings figures are real. Verify early in Phase 0.
- **Thin history.** With few recipes or weeks of planning, the profile is weak. The preferences screen and the stretch slot cover the cold start.
- **LLM recipe quality.** Quantities or `storeQuantity` formats may be off. Mitigated by parser validation, the revision loop, and the fact that nothing enters the library without the user saving it.

## Open questions

- Badge threshold: is $3 / 20% the right bar, and should it scale with servings?
- Should Try Something New *require* using a deal, or only prefer one?
- Which slots should suggestions cover: dinners only, or breakfast and lunch too?
- Is there a regular planning moment (e.g. Sunday) worth designing around, such as pre-fetching prices when Meal Planning first opens that day?
