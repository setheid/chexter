# Phase 6 Task Breakdown — Claude meal ideas

**Status:** planned 2026-12-08; built 2026-12-16 (T1 and T2 2026-12-08, T3 and T4 2026-12-09, T5 2026-12-11, T6
2026-12-14, T7, T8 and T9 2026-12-15, T10 and T11 2026-12-16). Eleven tasks in five batches, one PR per task, plus
three checks the owner runs by hand (C1–C3). At close-out Kroger hadn't answered C1, and the owner chose to assume
yes to both questions ([C1](#c1--ask-kroger-a-follow-up-to-the-questions-of-2026-12-02)); C2's read of input
retention, C3 and the production check are still the owner's. The owner settled the roadmap's open scope and UX questions on 2026-12-08
([Decided with the owner](#decided-with-the-owner-2026-12-08)), and limited ideas to three batches a week on
2026-12-14 ([three batches a week](#three-batches-a-week)). The open questions at the end each have a recommended
answer, and none blocks work.
Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 6). Phases 1–5 are built (Phase 5 on 2026-12-07; its loyalty-card week
and production check are still the owner's, and Kroger is off in production). Builds on Phase 5's Kroger adapter and
deal math ([phase-5-tasks.md](phase-5-tasks.md)) and Phase 4's ledger and profile
([phase-4-tasks.md](phase-4-tasks.md)). Written so it can be picked up with no prior conversation context.

**Goal:** in Meal planning, a user presses **Suggest meals** and gets three dinner ideas that aren't among their
recipes, in a row that scrolls sideways above "Good this week":
- two close to home, built from what they cook and buy;
- one new, built around something outside their usual meals.

With a Kroger store chosen, the ideas are built around what's on sale there and marked the way recipes are. Saving an
idea opens the recipe editor, filled in. "More like this" and "Not for me" teach the app, and Preferences shows what it
has learned, each item removable. The same model adapter reads receipt photos on Purchase history, suggests items to
combine there, tags each recipe's cuisine, and (behind its own switch) settles product matches code can't decide.

**Roadmap done-when (revised):** "Suggest meals" writes three dinner ideas, built around your store's sales when you
have one and marked like your recipes. Your product rules decide which sales count: with "pasta: always gluten-free",
only a gluten-free pasta's sale anchors an idea. Two weeks of "Not for me" visibly shift what appears, and Preferences
shows why.

## Decided with the owner (2026-12-08)

The roadmap left these open, or planned them in a way that didn't fit once the details were looked at:
- **The prompt carries item names only from Kroger.** Ideas are built sale-first: the prompt names the items on sale
  in our own words ("chicken thigh"), and never Kroger's descriptions, brands, prices, product ids or the store.
  Kroger's Acceptable Use Policy prohibits "sharing data derived from customer searches", and this might count, so
  it's assumed allowed until Kroger answers (C1), as Phase 5's assumed answers were. If Kroger says no,
  `IDEAS_SALE_CONTEXT` turns off and ideas become idea-first: written without sales, then marked by the same check as
  recipes (T6).
- **Ideas are asked for, and kept for the week.** "Suggest meals" writes a batch. It's kept for seven days and shown
  again on every visit. "New ideas" replaces it, at most twice a week (*changed 2026-12-14: was "after a cooldown";
  see [three batches a week](#three-batches-a-week)*). Nothing is written without a press.
- **Where:** a horizontal, scrolling row of idea cards above "Good this week" on the Recipes tab. The prototype (T8)
  settles its look.
- **Marks only, no cost per serving.** Cards say which main ingredients are on sale and show their deals as Kroger
  returns them, as recipe cards do. Pricing a whole recipe needs the package math Phase 7 builds.
- **Three dinners a batch:** two close to home, one new.
- **Spend:** at most $3 a user and $20 in all each month, metered in estimated dollars. Past either cap, model calls
  are refused until the month turns (UTC). A spend limit on the Anthropic Console workspace backs it up (C2).
- **Ideas without a store.** With no store chosen, or Kroger off, ideas are written from tastes and history alone,
  and the cards say nothing about sales. Ideas can go live in production before Kroger does.
- **Suggested combines, not a global alias cache.** In place of the roadmap's `itemAliases` (Claude proposing a key
  for unfamiliar text, cached for every account), the small model looks over one user's own Purchase history items
  and suggests ones that seem to be the same thing. The user confirms each, and it becomes an ordinary combine (T7).
  No typed text is shared between accounts, and no key changes without the user.
- **Save opens the recipe editor**, filled in from the idea, so amounts are checked before anything enters the
  library.
- **"Not for me" hides the card**, with no replacement. The next batch takes the feedback into account.
- **Cuisine on saved recipes:** the small model tags each recipe's cuisine when it's saved, once per version, and the
  user can change it (T3).
- **Kroger can be off for one user (2026-12-09).** Someone with no Kroger near them turns it off from Meal planning's
  no-store line or in Preferences (the profile's `krogerOptOut`). For them, "Kroger off" above applies as it does when
  the server has Kroger off: T4's `saleItemsFor` answers `off` without searching, T6 writes ideas without sales, and
  T8 shows neither marks nor the "Choose your Kroger store" line ("No store, Kroger on" needs Kroger on for the user
  too). `GET /api/recipe-deals` already refuses them with a 409 and asks Kroger nothing.
- <a id="three-batches-a-week"></a>**Three batches a week, not a cooldown (2026-12-14).** A user gets at most
  `IDEA_BATCHES_PER_WEEK` (3) batches a week: the first and two refreshes. The week resets at Monday 00:00 UTC, the
  same week `explorationSeed` uses (Sunday evening in the US). A batch that fails doesn't count. This replaces the
  2-minute cooldown (`IDEA_COOLDOWN_MINUTES`).
  - **Why:** the sale list and the exploration items don't change during the week, so each press draws from the same
    pool. With a 2-minute cooldown, a few days of pressing could use up the good ideas the week's sales allow, and
    the month's budget with them. The repeat check (titles of the last 4 batches) also let the same dish come back
    under another name, or under the same one by the fifth press. At 5–15¢ a batch, three a week is about 65¢–$2 a
    month, inside the $3 cap.
  - **No repeats within the week:** a refresh is checked against every idea written since the week's Monday, by title
    and by dish (same cuisine and at least half the main ingredients shared). The prompt lists the sale items
    this week's ideas already anchored on, so the model builds on the others first. An anchor may still repeat; a
    dish may not.
  - **A batch still lasts seven days** from when it was written (open question 2), so a batch written late in the week
    stays after the reset, and "New ideas" is offered again from Monday.
  - T2 built the cooldown constant and `checkDraft` before this; T6 makes the changes (see T2's note), and T8 shows
    what's left.
- **Metrics come in Phase 8 (2026-12-14).** The owner wants an admin-only Metrics screen with app-wide totals of how
  ideas and the models perform ([v2-roadmap.md, Owner metrics](v2-roadmap.md#owner-metrics-decided-2026-12-14)).
  So they're easy to hook up then, each task from T7 on keeps its outcomes in what it already stores, as codes and
  counts (as T6's batches keep their check codes and feedback), and lists under its findings the events Phase 8
  should count ("Metrics: …"). Counts and codes only: never a title, item, prompt, answer or product.

## Decisions (made in this plan; challenge them in review, not mid-task)

- **One model adapter for every call** (`lib/adapters/llm/`, T1): `LlmClient.call(request, context)`, where a request
  names its kind (`ideas`, `ideasRevision`, `cuisine`, `receipt`, `combines`, `productCheck`), its model tier, its
  prompt, its output schema and its limits. Each feature builds its own request next to its module, and its prompt
  lives in a file there with a version string, so prompt changes show in diffs. `LLM_MODE` is `real | fake | off`,
  default `off`, and `.env.example` sets `fake`. Off hides every model feature and 404s its routes, as `KROGER_MODE`
  does.
- **Models:** `LLM_MODEL_GENERATION` (default `claude-sonnet-5-5`, the roadmap's choice) writes and revises ideas.
  `LLM_MODEL_EXTRACTION` (default `claude-haiku-5-5`) makes the small calls: cuisine tags, combines and product
  checks. `LLM_MODEL_RECEIPTS` (default the extraction model) reads receipts, so C3 can move it on its own. A model is
  a setting, and its prices must be in `LLM_PRICES` (T1).
- **Structured outputs, not a tool schema.** Every call asks for JSON through `output_config.format`
  (`client.messages.parse` with `zodOutputFormat`), and the answer is checked again with the shared Zod schema before
  use. The roadmap's "structured output via a tool schema" predates this, and forced tool choice is refused on
  Sonnet 5.5. A refusal (`stop_reason: "refusal"`), an answer cut off at `max_tokens`, or one that fails the schema is
  a failure of that call, never partly used. The generation calls opt into the API's server-side refusal fallback.
- **Metered in dollars, not tokens.** `llmUsage` keeps, per user and UTC month, the calls by kind, the tokens and the
  estimated cost, plus one row for the whole app. Cost is the call's `usage` priced by `LLM_PRICES`, a table in code
  with the date its prices were read. Before a call, the adapter checks that the call's worst case (its estimated
  input plus `max_tokens`, at its model's prices) fits under both caps; after it, it records the real cost, failed
  calls included. At most one call per user and kind is in flight, so a cap is overrun by a call or two at most.
  `LLM_USER_MONTHLY_BUDGET_USD` (3) and `LLM_TOTAL_MONTHLY_BUDGET_USD` (20) replace the roadmap's
  `LLM_MONTHLY_TOKEN_BUDGET`, since one token of Sonnet costs 20 of Haiku.
- **What reaches Anthropic:**
  - The user's own data, for their own ideas: their recipes' names and main ingredients, meals planned lately, their
    rules phrased as preferences (`describeRule`), servings, time budget, learned tastes, never-suggest list, staples
    from the ledger, and feedback on past ideas.
  - From Kroger, only which items are on sale, as our item names (above).
  - Product descriptions and categories, for the ambiguous-match check only (T10). It's behind its own switch,
    `LLM_PRODUCT_CHECK`, off until Kroger answers C1, as the roadmap already said.
  - Receipt images (T5), sent and not kept.
- **What's stored:** idea batches (the drafts, the checks they went through, the feedback), cuisine tags, usage
  counts, and the user's own decisions (never-suggest, forgotten tastes, items that aren't the same). Never a prompt,
  an image, a model answer beyond the drafts, or anything from Kroger. A batch keeps its sale anchors as item keys,
  not product ids: its marks are worked out again whenever they're shown (T6), so it holds no Kroger data. That's
  stricter than the roadmap's "drafts keep the deal's item and product id".
- **Ideas are marked by Phase 5's route.** `GET /api/recipe-deals` gains `ideas`: the current batch's ideas, as
  recipe-shaped input through the same `ingredientDeals` (rules, stock and avoided brands all apply), with their
  extra main ingredients searched within the 10-search exploration allowance the roadmap set (T6). One request, one
  set of searches and one time limit mark both recipes and ideas, and the ideas API never returns Kroger data.
- **The model never names item keys.** It writes ingredient lines as a person would (`name`, `quantity`,
  `storeQuantity`, `bulk`), and code works out each line's item with `groceryItemKey`, as for any recipe. A draft's
  sale anchors are names from the list it was given, checked by item key.
- **A draft is checked by code, and corrected rather than rejected** (`checkDraft`, T2): amounts parse, no
  never-suggest item or cuisine, the time budget, real anchors, no repeats. A failing draft goes back with its reasons,
  at most twice as the roadmap says, and the batch keeps what passes. A batch with nothing passing has failed.
- **A batch is written in the background of the request that asked for it.** `POST /api/meal-ideas` answers 202 with
  the batch `writing`. The server writes it in-process, and the screen polls `GET /api/meal-ideas` until it's `ready`
  or `failed`. Leaving the screen doesn't stop it, and coming back finds it. A batch still `writing` after 5 minutes
  (the server restarted) reads as `failed`. No `jobs` collection: like Phase 5's searches, the work runs in the
  request that asked for it.
- **Learned tastes are worked out on read, from what's already stored** (T2's math, T9's route), as purchase items
  are from events. The signals: feedback in the batches; recipes saved; meals planned (`mealPlans` is kept across
  weeks); each read through the recipe's or idea's main ingredients, proteins (their product types) and cuisine. Each
  signal fades with a half-life of 90 days. The user's corrections live on the profile: `forgottenTastes` (a taste's
  signals from before it was forgotten are ignored) and `neverSuggest` (ingredients or cuisines). The profile's
  `likes` and `dislikes`, which nothing ever wrote, leave the contract (T9). The ledger feeds familiarity (staples in
  the prompt, "You buy 5 of these 7" on a card), not tastes: buying milk every week isn't a taste.
- **Saved ideas are ordinary recipes.** Saving maps a draft into `createRecipeRequestSchema`'s strings, the shape every
  recipe has. The roadmap's "keep the structured values and `itemKey` alongside" is dropped: Phase 4's shopping lines
  already parse `storeQuantity`, and a second shape would only drift from the first. The create request carries the
  idea's reference, so the batch records which recipe it became.
- **AI-written text is labeled.** Under the row: "Ideas are written by AI. Check the ingredients for allergies."
  (final wording in review). A gluten-free rule decides which sales count, not whether a recipe is safe.
- **Logs:** per call, the kind, model, token counts, cost, duration and stop reason. Never a prompt, an answer, a
  recipe, an item name, a receipt or an image.
- **Bundle:** the ideas row and its contract load with Meal planning, the learned section with Preferences, and the
  photo tab and combines with Purchase history. The entry chunk gains only `features.llm`.

**Rule for every task:** never read, print or commit `.env` values. `ANTHROPIC_API_KEY` lives only in the local `.env`
and in Railway, and `apps/backend/.env.example` has a placeholder. No test, CI job or e2e spec calls the real Anthropic
API: the fake adapter answers them. The opt-in scripts (`pnpm llm:smoke`, `pnpm llm:eval`) are run by hand and print
counts, costs and timings only. No real receipt, receipt image, or model answer from real data goes in the repo, a
test, a CI artifact or this doc: test images are rendered from invented text. Phase 5's Kroger rules still hold, and
nothing from a Kroger response reaches the adapter except as listed above.

## What exists today (read before starting)

- **No model anywhere.** No `@anthropic-ai/sdk`, and [env.ts](../../apps/backend/src/config/env.ts) knows no
  `ANTHROPIC_*` or `LLM_*` variable. The session's `features` has only `kroger` (`sessionFeaturesSchema` in
  `packages/shared/src/auth.ts`, defaulted so a session the service worker cached earlier still parses).
- **Kroger** (Phase 5): the adapter in `lib/adapters/kroger` with its in-memory cache (`searchProductsWithTime`) and
  daily budgets. [recipe-deals.ts](../../apps/backend/src/modules/kroger/recipe-deals.ts) reads the user's store,
  recipes, item settings and purchase items; picks at most 40 terms (`selectRecipeTerms`); searches through
  `runSearches` ([searches.ts](../../apps/backend/src/modules/kroger/searches.ts): 4 at a time, an 8 s answer, the
  rest finishing afterwards to fill the cache); and shares one run per user, store and set of terms through a map
  inside the route plugin. The deal math (`@todo-app/shared/deals`) takes recipe-shaped input (`RecipeLike`:
  `{ id, ingredients: { id, name, bulk }[] }`), so ideas can go through it unchanged. `ingredientDeals` leaves out
  avoided and rule-failing products and out-of-stock ones. The screen's contract is `@todo-app/shared/recipe-deals`.
- **Recipes** ([recipes.ts](../../packages/shared/src/recipes.ts)): name, servings, instructions, ingredients (`name`,
  `quantity`, `storeQuantity`, `bulk`) and `slot`, a `recipeTypeSchema` (breakfast, lunch, dinner, side or dessert,
  from #18). No cuisine, time or tags. Saving rebuilds ingredient ids. At most 500 per user (`USER_LIMITS`). When #18
  added two values to that enum, a tab still on the old build failed to load Meal planning until it reloaded: a value
  that may grow is read as a plain string in response schemas.
- **Meal plans** ([meal-plans.ts](../../packages/shared/src/meal-plans.ts)): every planned meal is a `mealPlans` row
  with `recipeId`, `weekOf`, day, slot and servings, kept across weeks.
- **Profile** ([profile.ts](../../packages/shared/src/profile.ts)): product-type rules (`describeRule` phrases one;
  its comment says Phase 6 puts it in the prompt), `defaultQualityTier`, `servingsDefault`,
  `weeknightTimeBudgetMinutes` (both "Phase 6's suggestions read it"), empty and unwritable `likes` and `dislikes`,
  `recurrenceDismissals` (written by its own POST, not PATCH), `krogerLocationId`, and `krogerOptOut` (written by
  PATCH; App reads it at sign-in through `useKrogerChoice`, and passes it to the screens).
- **Ledger and items:** `purchaseItems` with `stapleScore`, `lapsed` and `topStaples(items, n)`
  ([ledger.ts](../../apps/backend/src/modules/purchases/ledger.ts)). `PATCH /api/items` sets a user's name, type,
  store and `mergeInto` for an item, and `resolveItemKey` follows merges.
- **Purchase history's "Add several"** ([AddFromListForm.tsx](../../apps/frontend/src/components/AddFromListForm.tsx)):
  tabs for common items and a pasted receipt (`parseReceipt`), a preview of rows (`ReceiptRows.tsx`) the user fixes,
  and `POST /api/purchases/bulk` with a request id.
- **Meal planning** ([MealPlanningView.tsx](../../apps/frontend/src/components/MealPlanningView.tsx), a lazy chunk):
  tabs Recipes, Weekly Plan and Shopping List. The Recipes tab
  ([RecipeLibrary.tsx](../../apps/frontend/src/components/RecipeLibrary.tsx)) shows "Good this week" (`RecipeDeals.tsx`)
  above the recipe grid, and holds the recipe editor and the details dialog with Phase 5's `IngredientDeals`.
  `useRecipeDeals` asks on each visit and after each save.
- **Limits** (CLAUDE.md, "Limiting requests"): the API-wide limiter on the `/api` scope; a route's own limit through
  `config.rateLimit` with `PER_USER` ([replies.ts](../../apps/backend/src/modules/kroger/replies.ts), a `preHandler`,
  so it runs after the body is read); refusals that need no body in `onRequest`; record limits in the service that
  writes. `BODY_LIMIT` is 1 MB.
- **CSP** (`contentSecurityPolicy` in [app.ts](../../apps/backend/src/app.ts)): `img-src 'self' data:`.
- **Sweeps:** `startSweep` ([sweep.ts](../../apps/backend/src/lib/sweep.ts)) runs one at startup and on an interval.
- **Tests:** the isolation suite runs every endpoint as two users; `collections.indexes.test.ts` checks
  `ensureIndexes`; Playwright runs offline on fake adapters, with the axe scan and keyboard-only specs. The entry's JS
  was 126.00 kB of its 128.00 kB budget at Phase 5's close, and 127.37 kB after the per-user Kroger switch.

## How the work is batched

Eleven tasks in five batches. **Every task is its own branch and its own PR** into `main`. Tasks in a batch touch
mostly different files and can run at the same time. A batch starts once every PR in the previous one has merged. The
Purchase history tasks (T5, T7) need only T1 and can move a batch either way. The owner starts C1 and C2 with batch 1;
C3 follows T5.

| Batch | Tasks (one PR each) | Needs |
|---|---|---|
| 1 — Groundwork | **T1** Model adapter, metering and budget ∥ **T2** Idea contracts and taste math | Phase 5 |
| 2 — Inputs | **T3** Cuisine tags ∥ **T4** Sales for ideas ∥ **T5** Receipt photos | T3: T1, T2. T4: T2. T5: T1 |
| 3 — Ideas | **T6** Meal ideas API ∥ **T7** Suggested combines | T6: T1–T4. T7: T1 |
| 4 — On screen | **T8** Ideas row ∥ **T9** What Chexter has learned ∥ **T10** Ambiguous product matches | T8: T6 (its prototype can start in batch 2 from T2's contract). T9: T2, T3, T6. T10: T1, T4 |
| 5 — Close-out | **T11** Docs, roadmap, smoke spec | All; C1's reply if in; C3 |

Known overlaps:
- T1 adds the env variables, `llmUsage` in `collections.ts` and `features.llm` on the session; every later task reads
  them.
- T3 changes the recipe contract, mapper and service and the editor in `RecipeLibrary.tsx`. T6 adds `fromIdea` to
  `POST /api/recipes`, and T8 opens the editor from an idea.
- T4 moves the shared search runs out of `recipe-deals.ts`. T6 adds ideas to that route, and T10 adds its check to
  the service T4 creates.
- T5 changes the CSP in `app.ts` and `AddFromListForm.tsx`. T7 changes `PurchaseHistoryView.tsx` and the item-setting
  contract (`distinctFrom`).
- T6 adds `neverSuggest` to the profile. T9 adds `forgottenTastes`, removes `likes` and `dislikes`, and changes
  `PreferencesView.tsx`.

**Rules for every PR** (Phase 5's, plus the model's). `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm e2e` are
green, and CI is green. A new endpoint is added to the isolation suite. A new collection's indexes are in
`ensureIndexes` and its test. A new view, dialog or state is in the axe scan, has a keyboard-only spec, and disables
its writes offline. New colors go into the contrast test. The bundle budget passes; raise it only with a reason
written into this doc. A new kind of model call has a fake answer, is metered, and has a test that a spent budget
refuses it. Each route that calls the model has a captured-log test (as Phase 5's T3 has) that finds no prompt,
answer, item name or image in any line. A test reads the fake's call log to check that nothing from Kroger reached
the model beyond item names, except T10's pairs. Keep the PR to its task. Anything found for a later task goes under
Findings with that task's number, and anything built differently from this doc is written into the doc in the same
PR.

## The owner's checks

### C1 — Ask Kroger (a follow-up to the questions of 2026-12-02)
Two questions to add:
1. May the app send which items are on sale at the customer's chosen store, named in the app's own words rather than
   Kroger's descriptions or prices, to an AI service that writes recipe ideas for that customer?
2. May it send product descriptions and categories from search results to the same service, to decide whether a
   product is the item that was searched for?

Until Kroger answers, the plan assumes yes to the first and no to the second, so `IDEAS_SALE_CONTEXT` is on and
`LLM_PRODUCT_CHECK` stays off in production. Record the reply under Findings when it comes. A no to the first turns
`IDEAS_SALE_CONTEXT` off (T11, or whenever it arrives).

**Record (T11, 2026-12-16):** no reply yet. The owner decided to assume yes to both, and turned `LLM_PRODUCT_CHECK`
on in production: the app has only invited users, not customers at large. Its eval passed 23 of 23 that day (T10's
findings). The defaults don't change (`IDEAS_SALE_CONTEXT` on, `LLM_PRODUCT_CHECK` off), so a new deploy sends
product descriptions only when it's set on purpose. A no to either question turns its switch off.

### C2 — Anthropic account
- An API key for production, kept only in Railway's variables, and a separate key for local development.
- A monthly spend limit on the production key's workspace, a little above the app's $20 cap (say $25), so the app
  refuses first and the Console stops anything the app misses.
- Read the account's terms for how long API inputs are kept, before receipt photos are turned on in production (T5,
  `LLM_RECEIPT_PHOTOS`).
  Note in Findings what they say, in a sentence.

**Record (T11, 2026-12-16):** the production key is in Railway's variables with a separate local key, and the spend
limit is set. The read of input retention isn't done yet, so `LLM_RECEIPT_PHOTOS` stays off in production.

### C3 — Receipt accuracy (local, after T5)
On your own machine, with `LLM_MODE=real`, read three paper receipts (photos) and two screenshots of Kroger's receipt
page. Compare each row with the receipt.
- **What goes in the repo:** the date, and per image the rows right, wrong, missed and invented, with the cost. No
  images, items, prices or stores. Delete the images once the counts are recorded.
- **Outcome**, applied by T11: if more than 1 row in 10 is wrong, missed or invented, set `LLM_MODEL_RECEIPTS` to the
  generation model's default and run C3 again.

**Record (T11, 2026-12-16):** not run yet, so `LLM_MODEL_RECEIPTS` stays unset (Haiku 5.5). The eval's three invented
receipts passed 3 of 3 on 2026-12-11 (T5's findings). Whoever runs C3 applies its outcome.

## Batch 1 — Groundwork

### T1 — Model adapter, metering and budget

> **Built differently in places:** see [T1's findings](#from-the-model-adapter-work-t1-2026-12-08), which win where they
> and this section disagree. Chiefly: calls are sent with `beta.messages.create`, not `parse`; a transport (real or
> fake) sits behind one metered client; `LlmClient` also has `worstCaseMicros`; and `close()` runs in `preClose`, not
> `onClose`.

The testing seam the roadmap names (`SuggestionModel` there; `LlmClient` here, since it serves more than
suggestions), the env, metering and the budget. Nothing calls it until batch 2.
- **Dependency:** `@anthropic-ai/sdk` in the backend only.
- **Interface** (`lib/adapters/llm/client.ts`):
  ```ts
  type LlmKind = "ideas" | "ideasRevision" | "cuisine" | "receipt" | "combines" | "productCheck";
  type LlmTier = "generation" | "extraction" | "receipts";
  type LlmRequest<T> = {
    kind: LlmKind; tier: LlmTier;
    system: string;
    content: ({ type: "text"; text: string } | { type: "image"; mediaType: "image/jpeg"; data: string })[];
    schema: z.ZodType<T>;          // the answer's shape; checked again after the API's own check
    maxTokens: number; effort: "low" | "medium" | "high"; timeoutMs: number;
  };
  interface LlmClient {
    call<T>(request: LlmRequest<T>, context: { userId: ObjectId; signal?: AbortSignal }): Promise<LlmResult<T>>;
    close(): void;
  }
  type LlmResult<T> = { value: T; model: string; inputTokens: number; outputTokens: number; costMicros: number };
  class LlmError extends Error {
    kind: "budget" | "busy" | "unavailable" | "refused" | "invalid" | "timeout"; resetsOn?: string;
  }
  ```
- **Real client** (`real.ts`):
  - `client.messages.parse` with `output_config: { format: zodOutputFormat(schema), effort }` (check the SDK's
    current names when building; the skill reference and the SDK's own docs win over this sketch).
  - Generation requests opt into the API's server-side refusal fallback (its current form, checked when building).
    The call is priced by the models its usage says served it.
  - The SDK's own retries (`maxRetries: 2`) cover 429, 529 and 5xx. Then: a rate limit or overload is `busy`; a
    connection error or 5xx is `unavailable`; `stop_reason: "refusal"` is `refused`; `max_tokens`, or an answer that
    fails `schema`, is `invalid`; the request's `timeoutMs` or the caller's signal is `timeout`. Nothing refused or
    invalid is retried.
  - Thinking is left adaptive, the models' default. Depth is set by `effort` per request: recommended `medium` for
    ideas, `low` for everything else (open question 5).
- **Prices** (`prices.ts`): `LLM_PRICES`, per model id, input, output, cache-read and cache-write dollars per million
  tokens, with the date they were read from Anthropic's pricing page. In `real` mode, startup refuses a configured
  model that has no row.
- **Metering and budget** (`usage.ts`):
  - `llmUsage` documents: `{ month: "2026-12", userId: ObjectId | null, calls: { [kind]: n }, inputTokens,
    outputTokens, costMicros, createdAt, updatedAt }`, unique on `(month, userId)`. `userId: null` is the app's total.
    TTL 400 days on `createdAt`.
  - Before a call: the worst case is the request's characters ÷ 3 plus 3,000 tokens per image as input, and
    `maxTokens` as output, at the tier's model's prices. If the user's month plus that is over their cap, or the
    total plus that is over the app's, the call is refused with `budget` and the first day of next month as
    `resetsOn`.
  - After a call, success or not, both rows `$inc` by the real usage.
  - One call per user and kind at a time (an in-process lock): a second is refused with `busy`.
  - `budgetLeft(userId, worstCaseMicros)`, for routes to refuse in `onRequest` before any body is read (T5, T6).
- **Fake client** (`fake.ts`): answers each kind through a responder that the task adding the kind registers,
  deterministically from the request. Each answer reports invented usage (1,000 tokens in, 500 out), so metering and
  budgets run in tests and e2e. `failNext({ kind, as })` for each error kind, an optional delay per kind for loading
  states, and a call log (kind and request) for tests.
- **Env** (`env.ts`, and `.env.example` with a comment for each):
  - `LLM_MODE`: `real | fake | off`, default `off`; `.env.example` sets `fake`.
  - `ANTHROPIC_API_KEY`: required when the mode is `real`, and refused while it holds the example value, as
    `COOKIE_SECRET` is.
  - `LLM_MODEL_GENERATION` (`claude-sonnet-5-5`), `LLM_MODEL_EXTRACTION` (`claude-haiku-5-5`), `LLM_MODEL_RECEIPTS`
    (unset means the extraction model).
  - `LLM_USER_MONTHLY_BUDGET_USD` (3) and `LLM_TOTAL_MONTHLY_BUDGET_USD` (20).
  - `buildApp({ llm })` takes a client, as a test seam. The e2e server runs with `LLM_MODE=fake`.
  - `close()` runs in `onClose`, aborting calls in flight. *Built: in `preClose`, since `onClose` waits for requests in
    flight ([findings](#from-the-model-adapter-work-t1-2026-12-08)).*
- **`features.llm`** on `GET /api/auth/session`: `true` unless the mode is `off`. `sessionFeaturesSchema` defaults it to
  `false`.
- **Scripts:** `pnpm llm:smoke` makes one tiny call on each tier with the real key and prints model, tokens, cost and
  time. `pnpm llm:eval -- --kind <kind>` is the scaffolding later tasks add cases to (T3, T6, T10): it runs a kind's
  invented cases against the real model and prints pass counts, cost and time. Both are opt-in, never in CI.
- **Tests** (the real client through the SDK's `fetch` option, with responses in the API's shape; nothing touches the
  network):
  - a good answer; a refusal; `max_tokens`; an answer that fails the schema; 429, 529 and 500 after the SDK's
    retries; a timeout; an aborted signal;
  - metering per model and on both rows, a failed call still metered, a fallback model priced as itself;
  - the budget refused at each cap, by the worst case, and `resetsOn`; one call per user and kind;
  - env: `real` without a key, with the example key, or with a model not in `LLM_PRICES` stops startup; `off` needs
    nothing;
  - `features.llm` in each mode; the fake's responders, failures and delay;
  - the indexes test: `llmUsage`.

**Done when:** the tests pass; `llm:smoke` works against the real API on the owner's machine; nothing in the app calls
the adapter yet.

### T2 — Idea contracts and taste math (shared, pure)

> **Built differently in places:** see [T2's findings](#from-the-idea-contracts-work-t2-2026-12-08), which win where
> they and this section disagree. Chiefly: the item map types ten more items, which changes live deal searches; the
> exploration list has 40 items; an idea's ingredient line requires `bulk`; with no sales given, `checkDraft` drops a
> draft's anchors rather than refusing it; and `TASTE_FLOOR` is 1.5.
>
> **Changed after it was built (2026-12-14):** [three batches a week](#three-batches-a-week) replaces the cooldown.
> T6 makes the shared changes: `IDEA_COOLDOWN_MINUTES` becomes `IDEA_BATCHES_PER_WEEK` (3); a repeated dish is
> refused beside `checkDraft`, by `repeatedDishReason` in `tastes.ts` (*built differently: see
> [T6's findings](#from-the-meal-ideas-api-work-t6-2026-12-14)*); the batch contract gains `refreshesLeft`, and
> `nextAllowedAt` becomes the week's reset once refreshes run out. `neverSuggestEntrySchema` moved to
> `never-suggest.ts` and `ideaRefSchema` to `recipes.ts`, both still exported here. The bullets this changes are
> marked.

Everything about an idea and a taste that can be a pure function, with tables of cases. In
`packages/shared/src/meal-ideas.ts` (the subpath `@todo-app/shared/meal-ideas`, the contract the Meal planning chunk
imports) and `tastes.ts` (`@todo-app/shared/tastes`), kept apart from `deals` so the screen's contract doesn't pull in
the matcher.
- **Cuisines:** `CUISINES`, a closed list of keys with labels, for example American, Southern, Cajun, Tex-Mex,
  Mexican, Caribbean, Latin American, Italian, French, Spanish, Greek, Mediterranean, Middle Eastern, North African,
  Indian, Thai, Vietnamese, Chinese, Japanese, Korean, Filipino, German, Eastern European, British. The tagger and the
  writer choose from it. Request schemas take the enum; response schemas read a cuisine as a string, so a key added
  later can't break an older tab (see "What exists today").
- **Exploration items:** `EXPLORATION_ITEMS`, about 40 everyday main ingredients across produce, proteins and pasta
  (bok choy, butternut squash, fennel, leek, cod, shrimp, ground turkey, orzo, and the like). Each must be a key that
  `normalizeItem` keeps and that `productTypeKeyFor` types as one of `DEAL_INGREDIENT_TYPES`; a test checks every
  one, since Phase 5 found main ingredients the item map doesn't type ("pork tenderloin").
  `selectExplorationTerms({ recipes, purchaseItems, settings, seed })` keeps the ones not in the user's recipes and
  not bought in the last 6 months, ordered by a hash of the seed (the user's id and the week), at most
  `EXPLORATION_TERMS_MAX` (10). A user gets the same ones all week and different ones the next. The list is reviewed
  in the PR.
- **What the model writes** (`ideaDraftSchema`, which is also the output schema; bounds are checked again by Zod,
  since the API's schema check may not enforce every one):
  ```ts
  ideaDraftSchema = z.object({
    title: z.string().min(1).max(160), description: z.string().min(1).max(300),
    cuisine: cuisineSchema, kind: z.enum(["close", "new"]),
    totalMinutes: z.number().int().min(5).max(240), servings: z.number().int().min(1).max(RECIPE_SERVINGS_MAX),
    ingredients: z.array(ingredientInputSchema).min(1).max(40),
    steps: z.array(z.string().min(1).max(2000)).min(1).max(30),
    anchors: z.array(z.string()).max(3),     // names from the on-sale list it was given
    why: z.string().max(160),                // "Like your Sheet-Pan Chicken Thighs, with a smoky glaze"
  });
  ideasOutputSchema = z.object({ ideas: z.array(ideaDraftSchema).min(1).max(IDEAS_PER_BATCH) });
  ```
- **Checking a draft:** `checkDraft(draft, { saleItems, explorationItems, neverSuggest, timeBudgetMinutes,
  savedTitles, recentTitles, settings })` → `{ ok: true, anchors: itemKey[] } | { ok: false, reasons: string[] }`.
  Each reason is a plain sentence the revision prompt quotes ("'some' isn't an amount to buy for basil").
  - Each line names an item (`groceryItemKey` isn't empty) and its `storeQuantity` parses (`parseTypedQuantity`).
  - No line's item (through merges) and not the cuisine is on the never-suggest list.
  - `totalMinutes` is within the weeknight time budget when one is set.
  - When sales were given, each anchor is a name on the list and the item of one of the draft's lines. A `close` idea
    has at least one, from the user's items, when any are on sale. The `new` idea has one from the exploration items
    when any of those are on sale, and needs none otherwise.
  - The title isn't a saved recipe's or a recent idea's, compared normalized.
  - *Added by T6 ([three batches a week](#three-batches-a-week)), beside `checkDraft` rather than in it
    ([findings](#from-the-meal-ideas-api-work-t6-2026-12-14)):* the dish isn't one of this week's ideas
    (`sameDish` and `repeatedDishReason` in `tastes.ts`, over `recipeTraits`): the same cuisine and at least half the
    smaller set of main ingredients shared. Its reason names the earlier idea.
- **To a recipe:** `draftToRecipeRequest(draft)` → a `CreateRecipeRequest` with `slot: "dinner"`, the steps as
  `instructions` and the lines as written. The editor opens with it (T8).
- **Traits:** `recipeTraits({ ingredients, cuisine }, settings)` →
  `{ ingredients: itemKey[], proteins: ProductTypeKey[], cuisine: string | null }`: main ingredients only (`ingredientCounts` is `true`, through merges), and proteins as
  their types among chicken, beef, pork, turkey, seafood and tofu. It works for recipes and drafts alike.
- **Learned tastes:** `learnedTastes({ signals, forgotten, now })` → `{ likes: Taste[], dislikes: Taste[] }`, where
  `Taste = { kind: "ingredient" | "cuisine" | "protein"; key: string; weight: number }`.
  - Signals, each over the traits it names (recommended weights; open question 1): a meal planned +1; a recipe saved
    +1; an idea saved +2; More like this +1.5; Not for me with an ingredient or cuisine −2 on that one; Not for me for
    another reason −0.5 on each of the idea's traits. "Takes too long" moves no taste; T6 reads it as a time hint.
  - Each signal's weight halves every `TASTE_HALF_LIFE_DAYS` (90).
  - A forgotten taste ignores its signals from before the moment it was forgotten.
  - Likes are those above `TASTE_FLOOR`, dislikes those below its negative, each the top 20 of its kind.
- **Words:** `describeTaste(taste, label)` for the screen: "You often cook with chicken thighs", "Mexican dishes come up
  a lot", "You've passed on cilantro".
- **Familiarity:** `familiarity(traits, purchaseItems)` → `{ bought, of }`: how many of the main ingredients the user
  has bought in the last 6 months.
- **Contracts:**
  - `mealIdeaSchema`: an idea as the API returns it, `{ id, ...draft, anchors: itemKey[], familiarity, feedback,
    savedRecipeId }`.
  - `mealIdeaBatchSchema`: `{ id, status: "writing" | "ready" | "failed", createdAt, expiresAt, nextAllowedAt,
    saleContext: "sales" | "noStore" | "off", ideas, failure: string | null }`. *Changed by T6
    ([three batches a week](#three-batches-a-week)): it gains `refreshesLeft` (0–2), and `nextAllowedAt` is null
    while a refresh is left, else the next Monday 00:00 UTC.*
  - `mealIdeasResponseSchema`: `{ batch: MealIdeaBatch | null, budget: { exhausted: boolean, resetsOn: Day | null } }`.
  - The feedback request (T6's shape) and `ideaRefSchema` (`{ batchId, ideaId }`).
  - Constants: `IDEAS_PER_BATCH` (3), `IDEAS_CLOSE` (2), `IDEA_BATCH_DAYS` (7), `IDEA_COOLDOWN_MINUTES` (2),
    `NEVER_SUGGEST_MAX` (200). *`IDEA_COOLDOWN_MINUTES` is replaced by `IDEA_BATCHES_PER_WEEK` (3) in T6.*
- **Tests:** a table for each function:
  - `checkDraft`: each reason, and a clean draft;
  - exploration: the user's items left out, the same list all week, a different one the next, the cap, every item
    typed;
  - traits: main ingredients only, proteins, merges;
  - learned tastes: each signal kind, the decay, forgetting, the floors, the top 20;
  - familiarity;
  - `draftToRecipeRequest`: its result passes `createRecipeRequestSchema`.

**Done when:** the tests pass, and the cuisine and exploration lists have been reviewed. The only app behavior that
changes is from the item-map additions (see the T2 findings).

## Batch 2 — Inputs

### T3 — Cuisine tags on recipes

> **Built differently in places:** see [T3's findings](#from-the-cuisine-tags-work-t3-2026-12-09), which win where they
> and this section disagree. Chiefly: a rename is tagged again, so the test below that a rename-only edit isn't doesn't
> hold; a cleared cuisine (`cuisine: null`) is the user's; a tag doesn't change `updatedAt`; and a failed tag waits
> longer each time instead of being retried every pass, with the sweep taking recipes that never failed first.

- **The fields:** `cuisine: string | null` and `cuisineSource: "model" | "user" | null` on `recipeSchema` (null on
  recipes saved before this); `cuisine` (the enum, or null) optional on the create and update requests. One the user
  sends is `user`, and the model never replaces it.
- **Tagging:** after a recipe is created or saved with no user-set cuisine and a changed `cuisineInputHash` (of its
  name and ingredient names), the server asks the extraction model (`cuisine` kind), after the save has answered. It
  writes the tag only if the recipe's hash is still the one it asked about and no user-set cuisine has arrived. A
  failed, refused or budget-refused call leaves it as it was, for the sweep.
- **Backfill sweep** (`startSweep`, hourly): recipes whose hash differs from the one last tagged, at most 50 a run,
  oldest first, each counted against its owner's budget, skipping a user whose budget is spent. It covers existing
  recipes once and retries failures. *Built: recipes that never failed first, and a failed one waits half an hour,
  doubling, at most a week ([findings](#from-the-cuisine-tags-work-t3-2026-12-09)).*
- **Screen:** the recipe editor gets a **Cuisine** select ("Not set" first); the details dialog shows the cuisine
  under the name. Choosing one in the editor makes it the user's. With the model off, the select still works.
- **Fake:** tags by keywords (tortilla or taco: Mexican; pasta or parmesan: Italian; soy sauce or ginger: Chinese;
  otherwise American).
- **Eval cases** (`llm:eval -- --kind cuisine`): the seeded recipes and 20 invented ones with their expected cuisine.
- **Tests:** a new recipe is tagged; an edit that changes ingredients is tagged again and a rename-only edit isn't
  (the hash; *built: a rename is tagged again, see [findings](#from-the-cuisine-tags-work-t3-2026-12-09)*); a user-set
  cuisine is never replaced; a tag for a version since edited isn't written; the sweep's backfill, cap and budget; the
  model off; a recipe saved before this reads `null`; the editor's field; isolation.

**Done when:** the tests pass; in fake mode, saving a recipe tags its cuisine and the user can change it.

### T4 — Sales for ideas

> **Built differently in places:** see [T4's findings](#from-the-sales-for-ideas-work-t4-2026-12-09), which win where
> they and this section disagree. Chiefly: the recipe terms and the exploration terms are two runs, not one, and each
> list is judged by its own run; one time limit covers the store lookup and the searches; and `app.saleChecks` is
> decorated even with Kroger off, answering `off`.

What T6 needs to know about sales, without going through the screen's route. No model.
- **A shared search service** (`modules/kroger/sale-checks.ts`, decorated on the app): the per-user run sharing moves
  out of the recipe-deals plugin, so the route and the idea writer share runs as well as the cache. The route behaves
  as before, and Phase 5's tests pass unchanged.
- **`saleItemsFor(userId, { exploration: true })`** → `{ status: "off" | "noStore" | "unlisted" | "failed" | "ok",
  yours: itemKey[], exploration: itemKey[], termsChecked, termsSkipped }`:
  - the user's recipe terms (`selectRecipeTerms`) and the exploration terms (`selectExplorationTerms`, at most 10),
    through the shared run, within Phase 5's time limit; *built: two runs, the exploration one starting after the recipe
    run's last search, under one time limit for the whole check
    ([findings](#from-the-sales-for-ideas-work-t4-2026-12-09))*;
  - `ingredientDeals` over what's found, with the user's rules, purchases and settings, so a rule-failing, avoided or
    out-of-stock product never counts;
  - `yours`: items from the user's recipes with a deal, best discount first; `exploration`: exploration items with a
    deal, the same order.
  - Item keys only. Nothing is stored or logged but counts.
- **Tests:** a plain pasta on sale isn't listed under a gluten-free rule, and a gluten-free one is; out of stock isn't
  listed; exploration terms are searched, listed apart, and capped; each status; a recipe-deals request followed by
  `saleItemsFor` searches once; nothing stored (every collection compared before and after, but the usage counter).

**Done when:** the tests pass; Meal planning's marks are unchanged; `saleItemsFor` lists a seeded user's on-sale items
on the fake adapter.

### T5 — Receipt photos and screenshots

> **Built differently in places:** see [T5's findings](#from-the-receipt-photos-work-t5-2026-12-11), which win where
> they and this section disagree. Chiefly: receipt photos have a switch of their own, `LLM_RECEIPT_PHOTOS` (default
> off), as well as `LLM_MODE`, and the Photo tab follows `features.receiptPhotos`; one reading at a time is the route's
> own 409, refused in `onRequest`; and closing the dialog doesn't stop a reading.

The roadmap's section (moved from Phase 4 T11): rows from a photo of a paper receipt, or screenshots of Kroger's
receipt page, into the same preview and save as a paste.
- **Screen:** "Add several" gains a **Photo** tab when `features.llm` is on (*built: `features.receiptPhotos`, true only
  with `LLM_RECEIPT_PHOTOS` on as well; see [findings](#from-the-receipt-photos-work-t5-2026-12-11)*). The user chooses
  up to 4 photos or screenshots (`<input type="file" accept="image/*" multiple>`; on a phone it offers the camera too).
  Each shows as a thumbnail with Remove. **Read receipt** sends them, and the rows come into the same preview as a
  paste, then `POST /api/purchases/bulk` as before. States: reading ("Reading your receipt…", announced), an error, no
  items found, and a spent budget.
- **In the browser, before sending:** each image is decoded (`createImageBitmap`), scaled to at most 2,000 px on its
  long edge and encoded as JPEG (quality 0.85) on a canvas. That:
  - turns HEIC into JPEG where the browser can decode it (iOS Safari can). Where it can't (desktop Chrome), the user
    sees "This photo's format can't be read here. Take a screenshot of it, or save it as JPEG.";
  - keeps each image well under 1 MB;
  - drops the photo's metadata, its location included.

  Thumbnails are `blob:` URLs, so the CSP's `img-src` gains `blob:`.
- **Route:** `POST /api/purchases/receipt-photo` `{ images: string[] }`: base64 JPEG, 1–4 images, each at most 1.5 MB
  decoded.
  - Its own body limit (8 MB), since four photos don't fit the app-wide 1 MB.
  - Refused before the body is read (CLAUDE.md), in `onRequest`: no session, the model off (404; *built: or
    `LLM_RECEIPT_PHOTOS` off*), a spent budget, and the route's rate limit, 10 an hour per user. The limit is a
    `createRateLimit` check keyed through `getSessionIdentity`, not `PER_USER`, whose `preHandler` runs after the 8 MB
    is read.
  - Each image must start with JPEG's bytes. One reading at a time per user (*built: a 409, refused in `onRequest`
    before the body is read; see [findings](#from-the-receipt-photos-work-t5-2026-12-11)*).
  - Answers `{ rows: ReceiptRow[] }`, `no-store`.
- **The call** (`receipt` kind, `LLM_MODEL_RECEIPTS`): the images, treated as one receipt, and an instruction to list
  the items bought (name as printed, brand when shown, quantity, UPC or PLU when printed) and to leave out the store,
  its address, card digits, the loyalty number, totals, taxes, coupons and dates. An item seen in two overlapping
  screenshots is listed once. The rows go through `parseReceipt`'s normalizing (abbreviations spelled out,
  `normalizeItem`, a capital first letter), and a row naming no item is dropped.
- **Nothing kept:** the images are never written to disk, Mongo or a log. The route logs the number of images and
  rows, and the cost.
- **Fake:** canned rows (invented items, one with a UPC, one by weight).
- **Eval cases** (`llm:eval -- --kind receipt`): receipt images rendered by a script from invented text (an invented
  store, invented items), committed with the text they came from.
- **Tests:**
  - unit: the scaling helper's sizes and type; the Photo tab's states;
  - route: the count and size limits; a PNG refused; a spent budget and the rate limit refuse an 8 MB body without
    reading it (the answer is theirs, not a 413); the model off is a 404; isolation; `no-store`; nothing stored but
    the usage counter; the captured-log test;
  - e2e (fake): choose two invented receipt images, read them, fix a row in the preview, save, and Purchase history
    shows the items;
  - axe states: the Photo tab empty, with photos, reading, and an error. A keyboard-only spec.

**Done when:** the tests pass; in fake mode, photos give rows in the preview that save as purchases; C3 can run.

## Batch 3 — Ideas

### T6 — Meal ideas API

> **Built differently in places:** see [T6's findings](#from-the-meal-ideas-api-work-t6-2026-12-14), which win where
> they and this section disagree. Chiefly: the dish check sits beside `checkDraft`, in `tastes.ts`; a revision call
> the model refuses or answers unusably drops only the drafts it was fixing; the route's rate limit is checked
> first; feedback answers `{ idea }`; the fake's bad amount is an option tests pass, not a switch; and the eval
> checks that every draft passes first time. After review: the writer checks the batch's kinds (`kinds`); a failed
> refresh leaves the earlier ready batch on screen, with `lastFailure`; recipe-deals' idea run waits behind the
> recipe run and doesn't mark recipes; and deleting a recipe clears the idea it was saved from.

`modules/meal-ideas/` (routes, service, prompts, mapper), under `/api/meal-ideas` with `requireSession`, and 404 while
the model is off.
- **Shared changes first** ([three batches a week](#three-batches-a-week), decided after T2 was built): in
  `meal-ideas.ts`, `IDEA_COOLDOWN_MINUTES` becomes `IDEA_BATCHES_PER_WEEK` (3); `checkDraft` takes `recentDishes`
  (*built as `sameDish` and `repeatedDishReason` in `tastes.ts`, called beside it:
  [findings](#from-the-meal-ideas-api-work-t6-2026-12-14)*) (a table of cases: same cuisine and half the main
  ingredients refused, a different cuisine or fewer shared allowed, a vegetarian dish compared the same way);
  `mealIdeaBatchSchema` gains `refreshesLeft`, and `nextAllowedAt` means the week's reset. A helper beside
  `explorationSeed` gives a moment's UTC week start (`ideaWeekStart`), so both use one week.
- **`mealIdeaBatches`:** `{ userId, status, createdAt, expiresAt (createdAt + 7 days), promptVersion, saleContext,
  explorationItems: itemKey[], ideas: [{ id, ...draft, anchors: itemKey[], checks: { round, reasons }[], feedback:
  { kind, reason, trait, at } | null, savedRecipeId }], failure, costMicros }`. Indexes: `(userId, createdAt)`; TTL
  365 days on `createdAt`, since batches are the taste signals and the eval set. No record limit: the weekly
  allowance, the rate limit and the budget bound them.
- **`POST /api/meal-ideas`** → 202 `{ batch }`, `status: "writing"`. Refused first, in `onRequest`:
  - 409 "Ideas are still being written" while one is;
  - 429 "You've had this week's new ideas. More on Monday." with `Retry-After` to the next Monday 00:00 UTC, when
    `IDEA_BATCHES_PER_WEEK` batches have been started since this week's Monday and didn't fail (a `writing` batch
    counts; a stale one reads as failed and doesn't) ([three batches a week](#three-batches-a-week); *was a 2-minute
    cooldown*);
  - 429 "This month's meal ideas are used up. They come back on January 1." when a batch's worst case doesn't fit the
    budget (both caps);
  - the route's limit: 10 an hour per user.

  Then it writes the batch, in the background of the request:
  1. **Context**, the user's own data: servings (the default, else 4); the weeknight time budget; rules through
     `describeRule`; learned likes and dislikes (the top 8 of each kind); never-suggest; the top 15 staples
     (`topStaples`); saved recipe names (at most 200, most recently planned first); meals planned in the last 4
     weeks; the titles and feedback of every batch since this week's Monday, or of the last 4 if that's more; and
     the sale items this week's ideas already anchored on, which the prompt asks to build on after the others.
  2. **Sales**, when `IDEAS_SALE_CONTEXT` is on (`saleItemsFor`, T4): up to 12 of the user's items on sale and up to
     6 exploration items on sale, as names. `saleContext` records `sales`, `noStore` (Kroger on, no store) or `off`.
     A failed sale check writes the batch without sales (`off`).
  3. **Write** (`ideas` kind, the generation model): three dinners. Two `close`, built on the user's items, staples
     and likes. One `new`, built on an exploration item on sale, or with no sales on an ingredient or cuisine they
     haven't cooked lately. Dislikes and the never-suggest list are named as things to avoid.
  4. **Check** each draft (`checkDraft`), with `recentTitles` from the batches in the context and `recentDishes` from
     this week's ideas (`recipeTraits`, so a dish is refused however it's titled). The failing ones go back with
     their reasons (`ideasRevision`), at most twice; the batch keeps what passes. Nothing passes: `failed`.
  5. **Order:** the close ideas by number of anchors, then by the sum of the learned weights of their traits; the new
     idea last.
  6. Save it `ready`, with its cost.

  A call that fails ends the batch `failed`: "Ideas couldn't be written right now", or the budget's message. Closing
  the server aborts a batch being written and marks it failed. *Built: a revision the model refuses or answers
  unusably drops only the drafts it was fixing ([findings](#from-the-meal-ideas-api-work-t6-2026-12-14)).*
- **`GET /api/meal-ideas`** → `mealIdeasResponseSchema`: the newest batch that hasn't expired (`writing` reads as
  `failed` after 5 minutes; *built: a failed one gives way to the newest ready one, with `lastFailure`, see
  [findings](#from-the-meal-ideas-api-work-t6-2026-12-14)*), with each idea's `familiarity` worked out on read, its `refreshesLeft` and
  `nextAllowedAt` worked out on read from this week's batches, and the budget. No Kroger data, so the
  service worker caches it as other GETs, and offline shows the last batch.
- **Feedback:** `POST /api/meal-ideas/:batchId/ideas/:ideaId/feedback` takes `{ kind: "moreLikeThis" }`, or
  `{ kind: "notForMe", reason: "ingredient" | "cuisine" | "tooLong" | "other", trait?: string, never?: boolean }`, or
  `{ kind: null }` to undo. One per idea, the latest kept. `trait` must be one of the idea's main ingredients or its
  cuisine. `never: true` adds it to `profile.neverSuggest` (added to the profile contract here, read-only through
  PATCH, at most `NEVER_SUGGEST_MAX`, past which it's a 409 the screen avoids). Another user's batch is a 404.
- **Saving:** `POST /api/recipes` takes an optional `fromIdea: { batchId, ideaId }`. The recipes service checks that the
  batch is the user's and the idea is in it, among its other checks; then the record limit, as always; then saves the
  recipe and sets the idea's `savedRecipeId`. A failure after the recipe is saved is logged, and the recipe stands.
- **Marks:** `GET /api/recipe-deals` gains `ideas: RecipeOnSale[]` (`.default([])` in the contract): the current ready
  batch's ideas not passed on, as recipe-shaped input. Their main ingredients not among the recipe terms are searched
  too, at most `EXPLORATION_TERMS_MAX`, anchors first. The deals map is shared, and "Good this week" is unchanged.
  (*Built: the ideas' run waits behind the recipe run, recipes are marked by their own run only, and `partial` is
  the recipes', see [findings](#from-the-meal-ideas-api-work-t6-2026-12-14).*)
  With the model off, `ideas` is empty.
- **`IDEAS_SALE_CONTEXT`** (`on | off`, default `on`): off, ideas are written without sales and marked afterwards by
  recipe-deals like any recipe. C1's switch.
- **Prompts** in `modules/meal-ideas/prompts.ts`, with `PROMPT_VERSION` saved on each batch, so feedback can be
  compared across versions.
- **Fake:** three ideas built from the context: a close idea from each of the first two sale items ("Example Chicken
  Thigh Skillet" with "1.5 lbs chicken thighs"), the new one from the first exploration item; from staples without
  sales. It takes the sale items not yet anchored on this week first, so a refresh gives different ideas. It honors
  never-suggest and dislikes, so the e2e can see feedback change a batch. A switch returns one bad amount, so the
  revision path runs (*built as an option, `fakeIdeas(request, { badAmount: true })`, that a test passes through
  `respond`*).
- **Eval cases** (`llm:eval -- --kind ideas`): invented profiles (a gluten-free household, a vegetarian one, one with
  no sales, one with a never-suggest list), each reporting drafts passing first time, after a revision, and never,
  with cost and time. *Built: a case passes when every draft passes first time; the revision counts are in each
  batch's log line ([findings](#from-the-meal-ideas-api-work-t6-2026-12-14)).*
- **Tests:**
  - the pipeline on the fake: two close and one new; anchors from the list; a gluten-free rule with only plain pasta
    on sale gives no pasta anchor; out of stock gives none; no store gives `noStore`, no anchors and three ideas;
    Kroger off and `IDEAS_SALE_CONTEXT` off;
  - the prompt, from the fake's log: it has the sale items' names and none of Kroger's descriptions, brands, prices,
    product ids, or the store's name or id; it has the rules as `describeRule` words, the never-suggest list and the
    recent titles, this week's titles and the anchors already used;
  - checking: a draft revised once and kept, one failing twice and dropped, a batch with none passing; a draft that
    repeats one of this week's dishes under a new title is revised; last week's dish is allowed again;
  - the week's allowance: a fourth batch refused with `Retry-After` at Monday 00:00 UTC; a failed or stale batch not
    counted; a new week allowed at Monday 00:00 UTC; `refreshesLeft` and `nextAllowedAt` on read, including a batch
    written before the reset; one at a time, both budget caps, the rate limit, shutdown;
  - feedback: each kind, replaced, undone, `never` added, a trait not in the idea refused, another user's batch;
  - saving with `fromIdea`: `savedRecipeId` set; another user's batch refused; the recipe limit still applies;
  - recipe-deals: marks for ideas, the extra terms capped, passed-on ideas left out, empty with the model off;
  - isolation; indexes; no batch document holds a product id, description or price.

**Done when:** the tests pass; in fake mode, `POST /api/meal-ideas` writes three ideas for a seeded user, anchored on
their store's sales, and `GET /api/recipe-deals` marks them.

### T7 — Suggested combines

> **Built differently in places:** see [T7's findings](#from-the-suggested-combines-work-t7-2026-12-15), which win
> where they and this section disagree. Chiefly: the list is a dialog, "Items to combine", and each pair handled can
> be undone while it's open; `distinctFrom` in a request adds or removes one key, and past 50 the oldest goes; the
> model is also told the pairs marked Not the same, and each item is in at most one pair shown; and the budget is
> the call's own check, not one in `onRequest`.

The owner's replacement for the roadmap's `itemAliases`.
- **Purchase history** gains **Find items to combine** when `features.llm` is on. It asks
  `POST /api/items/combine-suggestions`, which sends the user's purchase items (display name, item key and product
  type; at most 300, most bought first) to the extraction model (`combines` kind) and answers with pairs
  `{ from, into, fromName, intoName }`. Nothing is stored. (*Built: the model is also sent the pairs marked Not the
  same, so they don't take its places; see [findings](#from-the-suggested-combines-work-t7-2026-12-15).*)
- **Each pair is checked:** both items exist; neither is already merged; `into` doesn't merge back (`item-merges.ts`'s
  rules); the pair isn't marked "Not the same". At most 10 pairs. (*Built: also each item in at most one pair shown,
  but for several folded into one, so no pair shown undoes or chains another; and nothing is combined into `from`, so
  Undo can put back all a combine moved. See [findings](#from-the-suggested-combines-work-t7-2026-12-15).*)
- **The list:** "Chix breast bnls and Chicken breast may be the same item." with **Combine** (the existing
  `PATCH /api/items` with `mergeInto`, exactly as a manual combine) and **Not the same** (`PATCH /api/items` with
  `distinctFrom`, a new item-setting field, at most 50 keys per item). Empty: "No items look alike." (*Built: in a
  dialog, each handled pair with **Undo** while it's open; a request's `distinctFrom` adds or removes one key, and a
  51st mark takes the oldest's place. See [findings](#from-the-suggested-combines-work-t7-2026-12-15).*)
- The route's limit: 5 an hour per user, one at a time. Budget as always. (*Built: the route reads no body, so the
  budget is the call's own check, on the real request, before it reaches the model; an ask refused as one already
  running isn't counted against the 5. See [findings](#from-the-suggested-combines-work-t7-2026-12-15).*)
- **Fake:** pairs from a small table (plurals, receipt abbreviations, a brand left in a name).
- **Tests:** bad pairs dropped by each check; "Not the same" is never suggested again; Combine goes through the
  existing route; the budget; isolation; the captured-log test; e2e (fake): two purchases of near-duplicate names,
  find, combine, and the history shows one item; axe states (the list, nothing found, all handled) and a
  keyboard-only spec.

**Done when:** the tests pass; in fake mode, a suggested pair becomes a combine the user can undo as any other.

## Batch 4 — On screen

### T8 — Ideas row (frontend)

> **Built differently in places:** see [T8's findings](#from-the-ideas-row-work-t8-2026-12-15), which win where they
> and this section disagree. Chiefly: ideas answer their `mainIngredients` (Not for me's choices), added to T6's
> read path here; a saved idea keeps its cuisine as the model's; familiarity reads "You buy 4 of these ingredients";
> Previous/Next show only while the row overflows; and Meal planning's tabs wrap at 360px and below.

Prototype first (`ui-feature`), from T2's contract and the fake; the prototype can start in batch 2. The owner wants a
horizontal, scrolling row above "Good this week"; the prototype settles its look.
- **Where:** the Recipes tab, above "Good this week", when `features.llm` is on.
- **States:**
  - **None yet:** "Ideas for this week", a line ("Three dinner ideas built around this week's sales and what you
    like"; without a store, "…built around what you like"), and **Suggest meals**.
  - **Writing:** three placeholder cards and "Writing ideas… this can take up to a minute.", announced once. It polls
    `GET /api/meal-ideas` every 2 seconds while the screen is open; leaving stops the polling, and coming back takes
    it up.
  - **Ready:** the cards; **New ideas**, with "2 more this week" (or "1 more"; *built: "1 more this week"*) as its
    description; and the AI line.
    With none left it's `aria-disabled` (CLAUDE.md's rule for a control at its bound), described by
    `nextAllowedAt` in the user's own time ("New ideas from Sunday, 7 PM"), since Monday 00:00 UTC is Sunday
    evening in the US ([three batches a week](#three-batches-a-week); *was a 2-minute cooldown*).
  - **Failed:** "Ideas couldn't be written right now." with **Try again**.
  - **Budget spent:** the month's message, and no button.
  - **Offline:** the last batch, read-only, with every action disabled, as other writes are.
  - **No store, Kroger on:** cards without marks, and Phase 5's "Choose your Kroger store in Preferences" line, shown
    once for both rows.
- **A card:** the title; the cuisine and time ("Mexican · 35 min"); Phase 5's chip ("2 on sale", from recipe-deals'
  `ideas`), and "Something new" on the new idea; the `why` line; possibly familiarity ("You buy 5 of these 7"), if it
  earns its place in the prototype (*built: kept, as "You buy 5 of these ingredients", nothing when none are bought;
  see [findings](#from-the-ideas-row-work-t8-2026-12-15)*). Actions: **Save**, **More like this**, **Not for me**. The title opens the details.
- **Details** (a `Dialog`): the description, the ingredients with "On sale" tags and "See the deal" (Phase 5's
  `IngredientDeals`), the steps, and the actions.
- **Save** opens the recipe editor filled from `draftToRecipeRequest` ("Save idea as a recipe"), with one extra
  field, **Also plan it for** ("Not yet", or a day of the week shown in Weekly Plan). Saving sends `fromIdea`, and a
  chosen day adds a dinner entry. This is the roadmap's "Add to this week". The card then says "Saved" with **Open
  recipe**.
- **More like this:** the card says "More like this next time", with **Undo**.
- **Not for me:** a small dialog, "What's not for you?": **An ingredient** (then the idea's main ingredients to choose
  from; *built: `mainIngredients` on each idea, added to the contract here, see
  [findings](#from-the-ideas-row-work-t8-2026-12-15)*), **The cuisine** (named), **Takes too long**, **Something else**. For an ingredient or the cuisine, a checkbox
  "Never suggest cilantro again". Done hides the card and announces "Hidden. Ideas like it will come up less.", with
  **Undo** for the visit.
- **The row's access:**
  - a list in a labeled region, with each card's controls in tab order; focusing one scrolls it into view;
  - a visible way to scroll (a scrollbar, or Previous and Next buttons; the prototype decides), not swipe alone
    (*built: Previous and Next under the row, only while it overflows*);
  - no card text that needs scrolling both ways at 320 px wide or 200% zoom (*built: Meal planning's tabs now wrap at
    360px and below, which this needed; see [findings](#from-the-ideas-row-work-t8-2026-12-15)*);
  - smooth scrolling off under `prefers-reduced-motion`;
  - axe's `scrollable-region-focusable` passes.
- **Requests** in `lib/mealIdeasApi.ts` and `hooks/useMealIdeas.ts`. When a batch becomes ready, the screen asks
  recipe-deals again, for the ideas' marks.
- **Tests:**
  - unit: each state; polling starts and stops; a batch becoming ready asks recipe-deals again; marks matched by idea
    id; Save opens the editor filled in, sends `fromIdea`, and plans a chosen day; each feedback path and its undo;
    "2 more this week" and "1 more"; none left `aria-disabled` with the reset in local time; offline read-only; each
    announcement once;
  - e2e (fake model and Kroger): choose a store; Suggest meals; three cards, the close ones marked on sale and the new
    one "Something new"; Not for me, an ingredient, never; New ideas gives a batch without that ingredient and
    "1 more this week"; a third press leaves New ideas `aria-disabled`; Save, plan for Wednesday, and the recipe is
    in the grid and on Wednesday in Weekly Plan;
  - a keyboard-only spec through the row, the details, Not for me and Save;
  - axe states: none yet, writing, ready with marks, details, the Not for me dialog, no refreshes left, failed,
    budget spent.
- **Bundle:** all of it in the Meal planning chunk; record that the entry chunk is unchanged (*built: +0.03 kB, the
  prop App passes; see [findings](#from-the-ideas-row-work-t8-2026-12-15)*).

**Done when:** the tests pass; in fake mode, a user gets three ideas, saves one into their recipes and their week, and
passes on another.

### T9 — What Chexter has learned

> **Built differently in places:** see [T9's findings](#from-the-learned-tastes-work-t9-2026-12-15), which win where
> they and this section disagree. Chiefly: the section was redesigned with the owner from a prototype, as
> **Meal ideas**: chips under More of, Less of and Never, each with ×, and Undo; a protein an ingredient stands for
> isn't shown, and is forgotten with it; two Undo routes; the routes exist only while the model is on, and each
> change answers with the whole section; the idea writer now honors forgotten tastes too; and the e2e passes on
> chicken thighs, which the fake writes, not cilantro.

The roadmap's section (moved from Phase 4, 4c), on T2's math.
- **`GET /api/tastes`** (`modules/tastes`): `learnedTastes` over the user's batch feedback, recipes (with their
  cuisine tags) and meal plans, less the profile's `forgottenTastes`; with the never-suggest list. Each taste comes
  with its words (`describeTaste`). Cached by the service worker as other GETs.
- **`POST /api/tastes/forget` `{ kind, key }`** adds to `profile.forgottenTastes` (`{ kind, key, at }`, at most 500, a
  409 past that). **`DELETE /api/tastes/never-suggest` `{ kind, key }`** takes one off the list. (*Built: each answers
  200 with the whole section, as `GET` does, and `POST /unforget` and `POST /never-suggest` undo them; see
  [findings](#from-the-learned-tastes-work-t9-2026-12-15).*)
- **The profile contract:** `forgottenTastes` is added, read-only through PATCH. `likes` and `dislikes` are removed;
  the mapper ignores them on stored documents (none was ever written).
- **Preferences** gains **What Chexter has learned**, after Product rules, when `features.llm` is on (*built as
  **Meal ideas**, with chips, after a prototype with the owner; the bullets below are the plan it replaced, see
  [findings](#from-the-learned-tastes-work-t9-2026-12-15)*):
  - "You often choose" and "You tend to pass on": each taste as its sentence, with **Forget** ("Forget chicken
    thighs");
  - "Never suggested": each entry, with **Remove** (*built: a dislike also on this list shows only here, and comes
    back under "You tend to pass on" once removed; see [findings](#from-the-learned-tastes-work-t9-2026-12-15)*);
  - where it comes from: "From the meals you plan, the recipes you save, and what you say about ideas.";
  - empty: "Nothing yet. Chexter learns from the meals you plan and the ideas you save or pass on."
- **Tests:** each signal shows up; Forget hides a taste, and later signals bring it back; Remove takes one off the
  never list and the next batch's prompt (from the fake's log) no longer has it; the caps; isolation; e2e: pass on an
  idea's cilantro with "never" in Meal planning, then Preferences lists it, and Remove takes it off (*built: chicken
  thighs, which the fake writes; see [findings](#from-the-learned-tastes-work-t9-2026-12-15)*); axe states (empty,
  with tastes) and a keyboard-only spec.

**Done when:** the tests pass; Preferences says in plain words what the app has learned, and each item can be removed.

### T10 — Ambiguous product matches

> **Built differently in places:** see [T10's findings](#from-the-ambiguous-product-matches-work-t10-2026-12-16),
> which win where they and this section disagree. Chiefly: only pairs that would be deals if confirmed are sent, and
> a confirmed product with no type takes the item's; the 60 is on pairs sent; a load waits 3 seconds while the call
> carries on to fill the cache; verdicts are kept per user, a user's checks queue, and a failure holds its pairs off;
> the pairs are numbered, with no product id; and the relevance table moved into the shared package's source, so the
> eval script can read it.

The roadmap's "Ambiguous product matches" section, as written there, with these choices:
- `matchProductToItem` gains `ambiguous`, by the roadmap's definition. `ingredientDeals` treats it as `null` unless a
  verdict says the product is the item, and then as `close` (*built: with the item's type when the product has
  none, see [findings](#from-the-ambiguous-product-matches-work-t10-2026-12-16)*).
- The check runs in T4's sale-check service, after the searches, for both Meal planning's marks and the idea writer:
  one `productCheck` call with every ambiguous pair (the item key, and the product's description and categories), at
  most `AMBIGUOUS_CHECK_MAX` (60), items in the most recipes first, within 3 seconds. Verdicts are cached in memory
  by `(productId, itemKey)` for the search cache's life, and counted against the user whose request made the call.
  (*Built: only the pairs that would be deals are sent, the 60 is on pairs sent, the call outlives a load's 3
  seconds to fill the cache, and verdicts are kept per user, by `(userId, productId, itemKey)`; see
  [findings](#from-the-ambiguous-product-matches-work-t10-2026-12-16).*)
- **`LLM_PRODUCT_CHECK`** (`on | off`, default `off`) gates it, as well as `LLM_MODE`. It stays off in production until
  Kroger answers C1's second question.
- **Eval cases** (`llm:eval -- --kind productCheck`): Phase 5's relevance table's new `ambiguous` rows, with the
  verdict each should get. (*Built: the table moved to `@todo-app/shared/product-matches`; see
  [findings](#from-the-ambiguous-product-matches-work-t10-2026-12-16).*)
- **Tests:** the roadmap's list (the table's `ambiguous` rows; with the fake, `true` counts as `close`; a timeout, a
  spent budget and `LLM_MODE` off each give Phase 5's results), plus: the switch off gives Phase 5's results; verdicts
  are cached; the pairs sent carry no store id or price.

**Done when:** the tests pass; with the switch on in fake mode, an ambiguous product the fake confirms marks its
recipe.

## Batch 5 — Close-out

### T11 — Docs, roadmap, smoke spec

> **Built differently in places:** see [T11's findings](#from-the-close-out-t11-2026-12-16), which win where they and
> this section disagree. Chiefly: Kroger hadn't answered C1, and the owner assumed yes to both questions and turned
> `LLM_PRODUCT_CHECK` on in production; C3 and the production check hadn't run, so nothing was applied from them; the
> README's ideas row and learned tastes are in a "Meal ideas and the model" section, since it has no "Meal planning"
> or "Preferences" section; and the ideas prompt changes from the owner's last eval runs land here.

- **C1's reply:** if it has come, record it under Findings. A no to the first question turns `IDEAS_SALE_CONTEXT` off
  by default; a yes to the second lets the owner turn on `LLM_PRODUCT_CHECK`. If it hasn't, leave the assumptions
  marked as such.
- **C3's outcome:** keep `LLM_MODEL_RECEIPTS` or move it, and record the counts.
- **README:**
  - "Configuration": the `LLM_*` settings (`LLM_RECEIPT_PHOTOS` among them), `ANTHROPIC_API_KEY`,
    `IDEAS_SALE_CONTEXT`, `LLM_PRODUCT_CHECK`.
  - A "Meal ideas and the model" section: what goes to Anthropic and what doesn't, what's stored, the budgets and
    their refusals, the switches, the fake, and where the code is.
  - "Purchase history": photos and suggested combines. "Testing" and "Accessibility scan": the new specs and states.
  - "Deployment": turning the model on, and C2's spend limit.
- **`e2e/smoke.spec.ts`** gains: in Meal planning, Suggest meals gives three cards on the fake; one is saved through
  the editor; after the reload it's in the recipe grid.
- **`v2-roadmap.md`:** Phase 6's status, what landed, and its departures; the collections table (`mealIdeaBatches` in
  place of `suggestions`, `llmUsage`, and `itemAliases` dropped); the env list; the Key libraries row for the model;
  open question 4.
- **Cart-builder spec**, "Where an LLM helps": the adapter, its dollar budgets, and `LLM_PRODUCT_CHECK` for item 1.
- **Weekly Savers plan**, status: Phase 6 built Try Something New, differently (asked for, three dinners, marks only,
  tastes worked out on read, cuisine the only extracted trait).
- **This doc:** the status line, and each Findings item closed with the task that handled it.
- **Production check** (recommended, doesn't block): with `LLM_MODE=real` in production (Kroger may still be off),
  suggest meals each week for two weeks. In the first, pass on two ideas, giving a reason for each. The second week's
  batch avoids them, and Preferences shows them. Record the dates, the counts, and the month's cost from `llmUsage`.

**Done when:** the docs say what the phase built and how it departed from the roadmap; CI is green.

## Deferred or ruled out

- **A global `itemAliases` cache** (owner decision, 2026-12-08): replaced by suggested combines (T7). Item keys stay
  deterministic, and a user's own combine is the only correction.
- **Pricing a whole idea** ("est. cost/serving") and the package math it needs (owner decision): Phase 7.
- **Replacing a passed-on card** (owner decision): New ideas writes a new batch.
- **Ideas for other meals** (lunch, breakfast, sides, desserts): dinners only. A type picker could come later.
- **A weekly batch written without asking:** ruled out by the owner, and by Kroger's policy (no search the user
  didn't start).
- **Stock on a card**, the roadmap's "down-ranking a draft whose main ingredients are out of stock … and saying so":
  with marks only, an out-of-stock product is never on the sale list (Phase 5's rule), so no idea is anchored on one.
  Saying so on a card needs Phase 7's product resolution.
- **The roadmap's four-factor ranking** (savings × likes × familiarity × novelty): with three ideas of fixed kinds,
  T6 orders the close ones by anchors and likes. Revisit if batches grow.
- **Brand swaps feeding tastes:** Phase 7, with cart review. *Ruled out there (2026-12-16): a brand says nothing about
  what to cook.*
- **Prompt caching:** one user's calls are minutes or days apart, past the cache's life. Revisit if a stable prefix
  grows past the minimum size.
- **The Message Batches API** for the cuisine backfill (half price): a few dozen recipes aren't worth the waiting.
- **Recipe import from a URL** (roadmap, "Other useful features"): the adapter makes it cheap later.
- **Where each taste came from** ("Planned 6 times · 2 recipes"), the roadmap's "Preferences shows why" in full: the
  third direction of T9's prototype. It needs signal counts on each taste; it could come back as a detail on a chip.
  Moved here at close-out (T11).

## Open questions

Each has a recommended answer that the plan assumes. None blocks a task.

1. **Taste weights** (T2). Recommended: as listed under T2, with a 90-day half-life. Tuned from the production check.
2. **How long a batch lasts.** Recommended: seven days from when it was written, rather than a calendar week, so no
   time zone is needed and Sunday-night planning keeps its batch through the week.
3. **The cooldown and the rate limit.** *Settled 2026-12-14:* three batches a week, reset Monday 00:00 UTC, and 10
   an hour ([three batches a week](#three-batches-a-week)). The budget still bounds the month.
4. **Revision rounds.** Recommended: at most two, as the roadmap says. T6 records how often each runs; if the second
   rarely saves a draft, drop to one. *Open at close-out:* each batch's log line counts its revisions, but there are
   no real batches yet to read; the production check gives the first.
5. **Effort levels.** Recommended: `medium` for writing ideas, `low` for the rest. T1 and T6 record time and cost,
   and `llm:eval` compares levels.
6. **The generation model.** *Settled 2026-12-16 (T11, from `llm:eval -- --kind ideas`):* Sonnet 5.5, the roadmap's
   choice, at $2 in and $10 out per million tokens. On prompt `ideas-2026-12-16b` it passed 4 of 4 for $0.10 in 50 s;
   Opus 5.5 passed 3 of 4 for $0.30 in 103 s ([T6's findings](#from-the-meal-ideas-api-work-t6-2026-12-14)). That's
   about 2.6¢ a batch, under the plan's estimate of 5–15¢ (up to about 25¢ with revisions); each batch's
   `costMicros` records real ones.
7. **The cuisine and exploration lists** (T2): reviewed in its PR.
8. **The AI line's wording:** *Settled 2026-12-15 (T8's review):* "Ideas are written by AI. Check the ingredients for
   allergies."
9. **Kroger's answers** (C1): assumed yes to item names, no to product descriptions, until they reply. *Changed
   2026-12-16 (owner, T11):* assumed yes to both, and `LLM_PRODUCT_CHECK` is on in production while the app has only
   invited users.

## Findings

Each task adds its own section here ("From the … work (Tn, date)"), as in Phases 4 and 5: what it found for later
tasks (with their numbers), and where the build differs from this doc. Each departure is also linked from the task's
own section: a note under its heading naming the departures and linking its section here, and a mark on any bullet
the build contradicts, so no one builds on the task's text alone.

### From the model adapter work (T1, 2026-12-08)

- **Built as planned:** the adapter in `apps/backend/src/lib/adapters/llm` (`client.ts`, `prices.ts`, `usage.ts`,
  `metered.ts`, `real.ts`, `fake.ts`, `fake-responders.ts`, and `index.ts`, which picks a client by `LLM_MODE`), the
  env settings, `llmUsage`, `features.llm`, and `pnpm llm:smoke` and `pnpm llm:eval` (in the backend package, as
  `kroger:smoke` is). `buildApp({ llm })` takes a client or `null`, the app holds it as `app.llm`, and `preClose`
  aborts its calls. Nothing calls it yet.
- **Where it differs from this doc, or adds to it:**
  - **Sent with `beta.messages.create`, not `parse`.** The SDK's `parse` helper throws on a refusal or a cut-off
    answer before the usage can be read, and a failed call is metered too. So the request sends the schema's JSON
    format (`betaZodOutputFormat`), the transport checks `stop_reason` and parses the JSON itself, and the metered
    client checks the answer against the request's schema, the same check for the real model and the fake.
  - **A transport behind one metered client.** `LlmTransport` (real.ts, fake.ts) only sends. `createMeteredLlmClient`
    holds the lock, the budget check, the time limit, the schema check, the metering and the log, so the fake runs
    every one of them. `FakeLlmClient` is the metered client over the fake transport, with its controls (`respond`,
    `failNext`, `setDelay`, `calls`). The task adding a kind adds its responder to `FAKE_RESPONDERS`; a kind with
    none fails as `unavailable`.
  - **`LlmClient` also has `worstCaseMicros(request)`**, for a route to pass to `budgetLeft` in `onRequest` (T5, T6)
    and for the cuisine sweep's per-user check (T3).
  - **The refusal fallback** is `fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta, on generation
    requests only. For Sonnet 5.5 it retries `cyber` and `frontier_llm` refusals on Claude Sonnet 5, so
    `LLM_PRICES` has a row for `claude-sonnet-5`; Haiku 5.5 has no server-side fallback. Each model's tokens come
    from `usage.iterations` and are priced as that model: the requested model's attempts as the id sent (the API
    can leave an attempt's `model` null, and the top-level `model` is whichever model answered), a fallback's as
    the id it reports. The answer is the text after the last `fallback` block.
  - **The worst case** also counts the output schema the request sends (its JSON's characters ÷ 3), and for a
    generation call the dearest model its refusal fallback can run (`REFUSAL_FALLBACKS`), which bills the prompt
    and up to `maxTokens` again on top. Opus 5.5's fallbacks (Opus 5 and Opus 4.8) have rows too. In `real` mode
    the generation model must be in `REFUSAL_FALLBACKS`, so its worst case can't leave the fallback out.
  - **A call cut off part way** (its time limit, the caller's signal, the server closing) may already be billed
    but reports no usage, so it's metered at its worst case, with no tokens, and logged with `costEstimated`. So is
    a call whose transport throws. An error the API answered (a 4xx, or a 5xx or 429 after retries) costs nothing.
  - **`close()` runs in `preClose`**, not `onClose`: Fastify runs `onClose` only once every request in flight has
    finished, so it could never abort a call a request is waiting on. Each call has its own `AbortController`, so
    no long-lived signal collects every call's listener.
  - **Prices** were read from Anthropic's pricing page on 2026-12-08: Sonnet 5.5 $2 / $10, Sonnet 5 $2 / $10,
    Haiku 5.5 $0.10 / $0.50, and Opus 5.5 $4 / $20 per million tokens in and out, each with its cache rates. Haiku
    5.5 costs more past 100,000 prompt tokens ($0.50 / $2.50), and the table carries that tier. A model the API
    reports that isn't in the table is priced at the dearest row, so it's never under-counted; a dated snapshot of
    a model in the table (`claude-haiku-5-5-20261101`) is priced as that model. Cache reads are 0.05x input on
    Opus 5.5 and Sonnet 5.5 and 0.1x on the others, as the page says.
  - **Errors:** a `stop_reason` other than `end_turn` and `refusal` (`max_tokens`, a full context window) is
    `invalid`, and another 4xx from the API is `unavailable`. A failure to read the month's spending fails the call
    as `unavailable`, so `call` fails only with an `LlmError`. A failure to record usage is logged and doesn't fail
    the call; the Console's spend limit (C2) backs it.
  - **Rows' `inputTokens`** include cache reads and writes.
  - **The key** goes only from `ANTHROPIC_API_KEY`: the client is built with `authToken: null`, so no token or
    profile on the machine is used. (SDK 1.18 sends it as `Authorization: Bearer`.)
  - **`features.llm`** defaults to `false` on the field itself, so a session the service worker cached as
    `{ kroger: true }` still parses.
  - **`llm:eval`** stops a run at `--max-usd` (default 2; anything but a positive number is refused) and prints the
    cost of every call, failed ones included. The suites live in `scripts/llm-evals.ts`.
  - **Env:** a budget is a positive number of dollars (at most 10,000). Models are checked against `LLM_PRICES` in
    `real` mode only. A blank `LLM_MODEL_*` means unset, as the scripts read it. vitest pins `LLM_MODE=off`, and the
    e2e server runs `fake`.
- **Against the real API** (the owner's run, 2026-12-16): `llm:smoke` answered on every tier. Generation (Sonnet
  5.5) 245 in / 16 out, $0.000650, 2.0 s; extraction and receipts (Haiku 5.5) 245 in / 16 out, $0.000033 each, 1.2 s
  and 1.0 s.

### From the idea contracts work (T2, 2026-12-08)

- **Built as planned:** `@todo-app/shared/meal-ideas` (cuisines, exploration items, the draft and output schemas,
  `checkDraft`, `draftToRecipeRequest`, the API contracts and constants) and `@todo-app/shared/tastes`
  (`recipeTraits`, `learnedTastes`, `describeTaste`, `familiarity`), with a table of cases for each. Nothing calls
  them yet; the item-map additions below are the one change to live behavior.
- **Where it differs from this doc, or adds to it:**
  - **The item map types ten more items** (`product-types.ts`): artichoke, bok choy, chard, fennel, okra and parsnip
    (produce), gnocchi (pasta), pork tenderloin (pork), catfish and halibut (seafood), so every exploration item is a
    main ingredient. This closes Phase 5's "pork tenderloin has no type" for that item; "chicken breast tenderloin" and
    "pork shoulder roast" are still untyped. Phase 5's test of an untyped product named as its item moved to "lamb
    shank". **This changes live behavior:** recipe lines with these items now count as main ingredients, so they're
    searched for deals (under the 40-term cap) and Kroger products with those names take the type ahead of their
    category. "ground fennel" and "fennel seed" are listed as spice and "marinated artichoke" as canned, so the new
    produce keys don't catch them.
  - **The exploration list** has 40 items: 20 produce, 15 proteins, 5 pastas. Each is its own key, a usable search
    term and typed as a deal ingredient, which a test checks.
  - **`selectExplorationTerms`** also leaves out the user's never-suggest ingredients, and takes `now` (for "the last 6
    months", `RECENT_PURCHASE_DAYS` = 182). `explorationSeed(userId, now)` makes the seed from the UTC week's Monday.
  - **An idea's ingredient line requires `bulk`** (`ideaIngredientSchema`), so the model decides it rather than
    leaving it out.
  - **"Names an item"** in `checkDraft` is `normalizeItem(name) !== ""`, as `selectRecipeTerms` skips a line:
    `groceryItemKey` is never empty, since it falls back to the name itself.
  - **With no sales given, `checkDraft` drops a draft's anchors** rather than refusing it.
  - **`familiarity(traits, purchaseItems, now)`** takes `now`, as the other functions do, to stay pure.
  - **`TASTE_FLOOR` is 1.5** (open question 1): one planned meal isn't a like and two are; one "Not for me" naming an
    ingredient or cuisine (−2) is a dislike for about five weeks. Tuned from the production check.
  - **The never-suggest entry's shape** (`neverSuggestEntrySchema`, `{ kind: "ingredient" | "cuisine", key }`) is
    defined here, for T6 to add to the profile.
  - **The feedback request** refuses a `trait` or `never` on "Takes too long" or "Something else", and needs a
    `trait` for an ingredient or the cuisine. The server still checks that the trait is one of the idea's (T6).
  - **Response schemas read loosely** the values that may grow: an idea's `cuisine`, a batch's `saleContext` and
    feedback's `reason` are strings. `status` and an idea's `kind` stay enums.
  - **`ideaRefSchema`** takes the batch's ObjectId and an idea id of at most 64 characters.
- **For later tasks:**
  - **T6:** the prompt should ask for an ingredient's `name` as the item alone ("fennel", with "1 bulb" as its
    quantity): "1 bulb fennel" keys as `bulb fennel`, so its anchor "fennel" fails the check and costs a revision. **Closed by T6**, whose prompt asks for the item alone.
  - **T6, T9:** a recipe saved from an idea is one `ideaSaved` signal, not also a `recipeSaved` (see `TasteSignal`). **Closed by T6 and T9.**
  - **T9:** `tastes.ts` imports the deal math (`ingredientCounts`), so it's for the server. Preferences' response
    contract should live in a module of its own, or in `meal-ideas.ts`, not in `tastes.ts`. **Closed by T9** (`@todo-app/shared/learned-tastes`).

### From the cuisine tags work (T3, 2026-12-09)

- **Built as planned:** `cuisine` and `cuisineSource` on recipes (each a string, or null, in the response, so a value
  added later can't fail an older tab's whole list), with the enum on the create and
  update requests; the tagger in `modules/recipes/cuisine.ts` (its prompt in `cuisine-prompt.ts`), asked once a save
  has answered and writing only onto the version it asked about; the hourly sweep (`startCuisineSweep`, 50 a pass);
  the editor's **Cuisine** select and the cuisine in the details' line under the name; the fake's keywords; and
  `llm:eval -- --kind cuisine` (the 6 seeded recipes and 20 invented ones, each with the cuisines that count as right).
- **Where it differs from this doc, or adds to it:**
  - **A rename is asked about again.** The doc defines the hash as the name and ingredient names, and also tests that
    "a rename-only edit isn't" tagged again; the two can't both hold. The name is the strongest clue the model has,
    so it stays in the hash. What isn't asked about again: an edit to amounts, steps, servings or type, a rename that
    changes only case or spacing, and the same ingredients in another order.
  - **A cleared cuisine is the user's too.** `cuisine: null` in a request is the user saying "none", so it's
    `cuisineSource: "user"` and the model leaves it. The editor sends a cuisine only when the select was changed, so
    saving a recipe the model tagged doesn't make the model's tag the user's.
  - **Stored:** `cuisineInputHash` (written by every save) and `cuisineTaggedHash` (the version the model's tag is
    for). A recipe saved before T3 has neither, and their absence is the version check for the sweep's write. The model
    may answer null (nothing names a dish), which is stored as its tag, so the recipe isn't asked about again.
  - **One call per user at a time,** in turn: the tagger queues a user's tags rather than letting the adapter refuse
    the second as `busy`. A recipe already waiting isn't queued twice, and each reads the recipe when its turn comes.
  - **A tag doesn't change `updatedAt`,** so Phase 5's marks, matched to a recipe's version, stay valid. The screen
    sees a tag on its next load of recipes: the save's own answer comes before the tag.
  - **A failed tag waits to be asked again,** rather than every pass: half an hour after the first failure, doubling
    with each in a row, at most a week (`cuisineRetryDelayMs`), stored as `cuisineFailures` and `cuisineRetryAt`. A
    recipe the model always refuses or cuts off costs its owner about a dozen calls in the first month and four a
    month after, not 720. A tag clears them, and so does a save that changes the version, which is asked about straight
    away. A spent budget, or a call stopped by the sweep or the server closing, isn't the recipe's failure.
  - **The sweep** takes recipes that have never failed first, then the longest unchanged (`updatedAt`), so a few the
    model can't tag can't use up its 50. It passes over a user whose budget is spent for the rest of the pass, and
    ends the pass once the app's is: `budgetLeft` now says which cap refused (`cap: "user" | "app"`). Stopping it
    aborts its call in flight, and a tag still waiting its turn behind the user's scheduled ones gives up. It has no
    index: it filters with `$expr`, once an hour, over a collection of at most 500 recipes a user.
  - **Closing waits for the tagger** (an `onClose` hook), since a tag runs outside any request: its aborted call is
    metered before Mongo closes.
  - **The cuisine list is split** in `@todo-app/shared`: the keys and `cuisineSchema` in `cuisines.ts`, in the main
    entry, since the recipe contract takes them; the words (`CUISINES`, `cuisineLabel`) in `cuisine-labels.ts`, a
    subpath of their own (`@todo-app/shared/cuisine-labels`) that `meal-ideas` re-exports as before. `CUISINES` is now
    built from `CUISINE_KEYS`. The
    shared package isn't marked free of side effects, so a module its main entry exports lands in the app's entry
    chunk, used or not; with the words there too the entry grew 0.41 kB. **Entry JS: 127.37 → 127.57 kB** of 128, the
    keys that the recipe requests are checked against before sending. That's more than the "entry gains only
    `features.llm`" decision allows, but the plan also has request schemas take the enum.
  - **A prompt change doesn't re-tag.** `CUISINE_PROMPT_VERSION` isn't stored with a tag, so tags the fake wrote in a
    local database stay after a switch to `real`. T11 can add it to the tagged hash if that's wanted. **Closed by T11:** left out. Production never ran the fake, so every tag there is the real model's, and putting the version in the hash would re-tag every recipe, a call each, on any wording change. A prompt change that should re-tag can add its version to the hash then.
- **Eval against the real model** (the owner's run, 2026-12-16): `llm:eval -- --kind cuisine` passed 26 of 26, 0
  errors, $0.0024 and 18.2 s.
- **For later tasks:**
  - **T6:** `fromIdea` on `createRecipeRequestSchema` lands in the entry chunk for the same reason: measure it, and
    consider moving the recipe request schemas into a module of their own that only Meal planning loads. **Closed by T6**, which measured it (+0.04 kB) and left the schemas where they are.
  - **T6, T8:** sending an idea's cuisine when it's saved would make it the user's. Either leave it out and let the
    tagger tag the new recipe, or have the `fromIdea` save store the idea's cuisine as `model`. **Closed by T8**, which stores it as `model`.
  - **T9:** a recipe's taste traits read `cuisine` whoever set it; the user's choice is the better signal anyway. **Closed by T9.**
  - **Local e2e:** `recipe-deals.spec.ts` fails on mobile WebKit on this machine at "renaming the recipe hides its
    chip" (the card isn't focused after the save), on `main` as well. CI passes it. **Not a task:** CI runs WebKit.

### From the sales-for-ideas work (T4, 2026-12-09)

- **Built as planned:** `modules/kroger/sale-checks.ts`, decorated on the app as `app.saleChecks`. `searches(userId,
  locationId, terms)` is the per-user run sharing the recipe-deals plugin held (one run per user, store and set of
  terms while any of its searches is in flight), and the route now takes its runs from there. Phase 5's recipe-deals
  and search tests pass unchanged. `saleItemsFor(userId, { exploration })` answers as this doc says, with item keys
  only, and logs one line of counts ("Sale items checked").
- **Where it differs from this doc, or adds to it:**
  - **Two runs, not one.** The recipe terms go through the run keyed exactly as the route's, so a sale check made
    while Meal planning's searches are still in flight joins them instead of searching again. The exploration terms
    are a run of their own, which starts only once the recipe run has started its last search: the real adapter
    keeps at most 4 requests in flight across the process and serves them in turn, so every recipe search is queued
    for one before any exploration search, and Meal planning's marks are no more partial than before. On a cold
    cache with many recipe terms, the exploration searches may not be done by the time limit; they carry on after
    the answer, as the route's do, so the cache holds them for the next check.
  - **Each list from its own run.** `yours` is judged by the recipe run's products only, so an item is listed when
    Meal planning would mark it, never by a product only the exploration search found. `exploration` is judged by
    the exploration run's. A product both runs found is taken as the newer read has it, as within one run, so an
    older cached result can't bring back a gone sale (`SearchRun.readAt`).
  - **One time limit for the whole check.** The store lookup and the searches share it, counted from the call; only
    the database reads can run past it. A store lookup still going at the limit is `failed`, and the cache's shared
    lookup carries on for the next check.
  - **Always decorated.** With `KROGER_MODE=off`, `app.saleChecks` still exists and `saleItemsFor` answers `off`, so T6
    calls it without checking the mode. `searches` throws without a client, and no route calls it then.
  - **`failed`** covers a store lookup that fails or runs out of time, a check where not one search finished, and a
    check made once the server has started closing. A run cut short by the time limit with some searches done is
    `ok`, with `termsSkipped` saying how many weren't.
  - **Closing.** `close()` stops every run and any asked for after, so none starts a search once the server closes.
    It's called in the same `onClose` hook as the cache's `close`, just before it, so a run sees its own stop rather
    than the cache's refusal (which it would count as a failed term, then start the next).
  - **Exploration leaves out items bought at another store**, as `selectRecipeTerms` does, in
    `selectExplorationTerms`, so the 10 are still filled. `IdeaItemSetting` takes `store` for it.
  - **Logs.** A run's lines are on the app's logger with `saleRun: "recipes" | "exploration"`, not a caller's: a run
    outlives the request that started it and answers others. Its messages are now "Kroger sale search failed" and
    "Kroger sale searches finished after the answer", for Meal planning's runs too.
  - **Never throws for Kroger.** A Kroger failure is a status. A database error or a bug still throws, and T6 treats
    that as a failed sale check (`off`).
  - **Test seams:** `buildApp({ recipeDeals: { timeLimitMs, now } })` sets the sale checks' time limit and clock too,
    and `saleItemsFor` takes an optional `log` so T6 can pass its request's logger.
  - **The order** among items with the same best discount is the terms' order (items in the most recipes first).
- **For later tasks:**
  - **T6:** once the profile has `neverSuggest`, pass it to `selectExplorationTerms` in `saleItemsFor` (it takes the
    list already; the profile doesn't have it yet). **Closed by T6.**
  - **T6:** search the ideas' extra terms in recipe-deals as a run of their own next to the recipe terms' run, as
    `saleItemsFor` does with exploration. Adding them to the recipe terms' set would give it a new key, and the idea
    writer's sale check could no longer join it. **Closed by T6.**
  - **T10:** the ambiguous-match check belongs in `saleItemsFor` and the route's math alike. Both call
    `ingredientDeals` on a run's products, so the check can sit between the runs' answers and `ingredientDeals` in
    one helper the two share. **Closed by T10** (`saleChecks.dealsFor`).

### From the receipt photos work (T5, 2026-12-11)

- **Built as planned:** the Photo tab on "Add several" (`ReceiptPhotoStep.tsx`, with `useReceiptPhotos` and
  `lib/receiptPhotos.ts`), `POST /api/purchases/receipt-photo` (`modules/purchases/receipt-photo.ts`, its prompt in
  `receipt-prompt.ts`), the `receipt` kind's fake answer, `blob:` in the CSP's `img-src`, and
  `llm:eval -- --kind receipt`. The photos' rows go into the same preview and bulk add as a paste's.
- **Where it differs from this doc, or adds to it:**
  - **A switch of its own, `LLM_RECEIPT_PHOTOS`** (`on | off`, default `off`), as well as `LLM_MODE`, as
    `LLM_PRODUCT_CHECK` is planned: the photos carry store addresses and card digits, so they stay off in production
    until C2's read of how long the API keeps inputs, while T3's and T4's model features can be on. The session's
    `features.receiptPhotos` is true when both are on, and the Photo tab follows it rather than `features.llm`.
    `.env.example` and the e2e server turn it on; the backend tests pin it off, and a test that reads photos passes
    `buildApp({ receiptPhotos: true })`.
  - **The route exists only with both on.** Off, it isn't registered, so the `/api` scope's unmatched-path hook
    answers 404 before the body is read, signed in or not, as Kroger's routes do.
  - **What `onRequest` refuses, in order:** no session (the purchases plugin's `requireSession`), then the route's
    limit (10 an hour, a `createRateLimit` check keyed through `getSessionIdentity`), then the budget. The body isn't
    read yet, so the budget is checked against the largest reading's worst case (four images): $0.0073 on Haiku 5.5,
    $0.145 on Sonnet 5.5. A spent budget is a 429, "This month's budget for reading receipts is used up. It comes back
    on January 1."; the rate limit is a 429 with `Retry-After`. Last, a reading of the user's already in flight.
  - **One reading at a time** is the route's own check (a 409), before the adapter's: the adapter's `busy` also means
    the API is rate limited or overloaded, which is a 503. It's taken in `onRequest`, so a second reading is refused
    before its 8 MB is read, and let go only by the request holding it: when its response is sent (a 400 or 413
    included), when its handler finishes, or when it's aborted before its handler starts. The other failures: refused or
    invalid is a 422 ("Those photos couldn't be read…"), a timeout a 504, unavailable a 503.
  - **Sizes.** 1.5 MB is 1,500,000 bytes, so four photos in base64 (2,000,000 characters each) fit the 8 MiB body.
    The shared request schema bounds each photo's base64; the route checks the decoded size and JPEG's start bytes, at
    the photo's place (`images.1`).
  - **The model's answer is read loosely** (`receiptAnswerSchema`: strings unbounded, any quantity), and the rows are
    made in `@todo-app/shared/receipts` (`receiptPhotoRows`), the paste's naming steps factored out to share. One
    overlong line can't fail a whole reading: a line is cut to 240 characters and a brand to 60, a quantity of 0 or
    below is dropped, and a code is kept when its digits are a UPC or PLU (4–14). A brand the model reads is taken as
    a paste's would be ("KRO" spelled out as Kroger, Kroger's own spelled as Kroger spells them) and left off the
    front of the name only as whole words, so a brand "Fair" leaves "Fairlife" whole. The model isn't asked for prices,
    so a row's `price` is null.
  - **The call:** at most 12,000 tokens out, 90 seconds, effort `low`. Closing the dialog doesn't stop it: the call
    finishes and is metered at its real cost, and a new reading is a 409 until it has.
  - **In the browser:** each photo is made ready when it's chosen, so the thumbnail is the JPEG that will be sent and a
    photo that can't be decoded says so at once. It's drawn on white (a screenshot's clear pixels would turn black in
    a JPEG), and if it's over 1.5 MB at 0.85 it's tried at 0.7 and 0.55 before being refused. Choosing more than four
    takes what fits and says how many weren't added, alongside any photo it couldn't decode. While chosen photos are
    made ready, or read, the chooser is `aria-disabled` and ignores the press, so a photo chosen then isn't lost; while
    they're read each Remove is too. Neither is `disabled`: on a phone the step scrolls, and axe's
    `scrollable-region-focusable` needs something in it a keyboard can reach. Each preview shows its rows' errors only
    after an Add on its own tab. The tab's hint says the photos are read by AI and aren't kept.
  - **Invented images:** `apps/backend/test/fixtures/receipt-images/`, three receipts (a paper receipt, two
    overlapping screenshots of an order, a photo of a crumpled receipt at an angle) drawn by `pnpm receipts:render`
    (a root script, on Playwright's Chromium) from the text in `receipts.json`, with each one's right answer. The
    paper receipt is drawn 2,127 px tall, so the e2e spec checks it's sent scaled to 2,000. An eval case passes when
    its rows name exactly the receipt's items, each as often as bought.
  - **Entry JS: 127.57 → 127.59 kB** of 128 (App passes `features.receiptPhotos` to Purchase history). Everything else
    is in the Purchase history chunk.
  - **Local e2e:** on this machine every mobile WebKit spec times out at the Menu click, on `main` as well; all 70
    Chromium specs pass. CI runs WebKit.
- **Eval against the real model** (the owner's run, 2026-12-11): `llm:eval -- --kind receipt` passed 3 of 3, 0
  errors, $0.0018 and 11.3 s for the three receipts.
- **Not yet done:** C2's read of how long the API keeps inputs, before `LLM_RECEIPT_PHOTOS` goes on in production;
  C3, which can now run. **Still the owner's at close-out (T11, 2026-12-16):** both. C2's production key and spend limit are done.
- **For later tasks:**
  - **T7:** `PurchaseHistoryView` takes `receiptPhotos`, not `features.llm`; the combines need a prop of their own. **Closed by T7.**
  - **T11:** the README has no Phase 6 section yet. For T5 it needs the Photo tab, `pnpm receipts:render`, and the
    tests: `purchases.receipt-photo.test.ts` (backend), `AddFromListPhoto.test.tsx` and `receiptPhotos.test.ts`
    (frontend), the photo specs in `purchases.spec.ts`, `a11y/views.spec.ts` and `a11y/forms.spec.ts`. **Closed by T11.**
  - **T11:** `RECEIPT_PROMPT_VERSION` is stored nowhere (nothing a reading makes is kept); C3's outcome may move
    `LLM_MODEL_RECEIPTS`, which raises the worst case above by about 20 times. **Still open:** C3 hasn't run (T11).

### From the meal ideas API work (T6, 2026-12-14)

- **Built as planned:** `modules/meal-ideas/` (`prompts.ts`, `service.ts`, `routes.ts`) under `/api/meal-ideas`, 404
  while the model is off; `mealIdeaBatches` with its two indexes; the pipeline (context, sales, write, check and
  revise at most twice, order, save); `GET`, `POST` and feedback; `fromIdea` on `POST /api/recipes`; `neverSuggest`
  on the profile; recipe-deals' `ideas`; `IDEAS_SALE_CONTEXT`; the fake's `ideas` and `ideasRevision` responders
  (`lib/adapters/llm/fake-ideas.ts`); the eval suite; and the tests in `meal-ideas.routes.test.ts`, the isolation
  suite and the index test. The week's allowance ([three batches a week](#three-batches-a-week)) replaces the
  cooldown.
- **Where it differs from this doc, or adds to it:**
  - **The dish check sits beside `checkDraft`.** `checkDraft` lives in the ideas' contract module, which the Meal
    planning chunk loads and which must not load the deal math, and `recipeTraits` needs it. So `tastes.ts` has
    `sameDish(a, b)` and `repeatedDishReason(traits, recent)`, and the writer adds its reason to `checkDraft`'s. A
    draft is checked against this week's ideas and against this batch's drafts that have already passed, so two
    in one batch can't be the same dish either.
  - **Moved schemas.** `neverSuggestEntrySchema`, `NEVER_SUGGEST_MAX` and `IDEA_TRAIT_MAX_LENGTH` are in
    `never-suggest.ts`, so the profile's contract carries the list without loading the ideas'; `ideaRefSchema` is in
    `recipes.ts`, for `fromIdea`. The ideas' contract re-exports all of them.
  - **A failed revision keeps what passed.** A revision the model refuses or answers unusably (`refused`,
    `invalid`) drops only the drafts it was fixing, and the batch keeps the rest (`failed` if none). A budget
    refusal, a timeout, the server closing, `busy` or `unavailable` still ends the batch `failed`.
  - **The refusals' order:** the route's rate limit (10 an hour, refused requests included), then one being written
    (409: the user's slot in this process, taken before anything is awaited, and a `writing` batch under 5 minutes
    old in Mongo), then the week (429 with `Retry-After` to Monday 00:00 UTC), then the budget (429).
  - **`refreshesLeft` counts the batch on screen:** 2 after the week's first. `nextAllowedAt` is the next Monday
    00:00 UTC once it's 0. A batch written before the reset stays on screen after it, with the new week's count.
  - **The prompt's earlier ideas** are every batch this week, or the last 4 if this week has fewer, with the
    feedback in words ("Not for me: the cilantro", "Saved as a recipe"). The sale items this week's ideas already
    anchored on are listed as `usedThisWeek` and put last in `yours`.
  - **Without sales,** the prompt gives the week's exploration items (`selectExplorationTerms`) as `tryThisWeek`,
    so the new idea has something to be built on. A sale check that ends `unlisted` or `failed` writes the batch as
    `off`.
  - **The never-suggest list now leaves its ingredients out of the week's exploration items** in `saleItemsFor`
    too, so one isn't searched or offered as the new idea's sale.
  - **Feedback answers `{ idea }`**, the idea as it now is, familiarity included. A trait is checked against the
    idea's main ingredients through the user's merges (a bulk line isn't one). A `never` past the list's cap is a
    409 and saves no feedback.
  - **Batches started in the same millisecond** are ordered by id.
  - **A batch's `costMicros`** is what its calls cost, failed ones included: `LlmError` carries `costMicros`, set
    by the metered client once it has recorded the call (0 for one refused before it reached the model).
  - **The up-front budget check** uses the worst case of a whole batch: the writing call on the largest context,
    plus two revisions of drafts as long as that call's answer can be. The largest context has every name at its
    limit (a recipe name 160, `RECIPE_NAME_MAX_LENGTH`; an idea title 160; an item key 240), so a batch it lets
    start isn't refused for budget after its writing call is paid for.
  - **Recipe-deals' ideas** are ranked as recipes are, in their own list. Each idea's lines are numbered within the
    idea, so `onSale[].ingredientId` is the line's place ("0"). Their extra terms are a run of their own, keyed by
    those terms, so it doesn't change the recipe run's key. After review (2026-12-14):
    - the ideas' run waits until the recipe run has started its last search (`searches(…, { kind: "ideas", after
      })`), as `saleItemsFor`'s exploration run does, so it never takes a request slot ahead of the recipes' marks;
    - the recipes are marked by their own run's products only, so a product only the ideas' search found never
      marks a recipe and Meal planning matches `saleItemsFor`'s `yours`; the ideas' own items are judged by both
      runs' products;
    - the extra terms are picked from every idea line, anchors first, before the cap, so an anchor in one idea
      alone isn't cut by `selectRecipeTerms`' 40;
    - `partial`, `termsChecked` and `termsSkipped` are the recipe run's: the band's "couldn't be checked" is about
      recipes. The ideas' counts are in the log line only.
  - **The batch's kinds are checked** (after review, 2026-12-14; prompt `ideas-2026-12-14c`). Each draft is given
    the kind the batch needs, in the model's order (its own while the batch needs more of it, else the other;
    `batchKinds`), and checked as that kind. A third close draft or a second new one goes back with a `kinds`
    reason asking for the other kind, and so does a revision that changed a draft's kind. The revision prompt keeps
    each kind "unless a reason asks for the other kind".
  - **A failed refresh keeps the ideas before it** (after review, 2026-12-14). When the newest batch has failed (or
    is a stale `writing` one) and an earlier one that hasn't expired is ready, `GET` answers the ready one as
    `batch`, and the newest one's failure as `lastFailure` (`null` otherwise; `.default(null)` in the contract).
    Recipe-deals marks the newest ready batch's ideas, so a refresh being written or failed leaves the earlier
    ideas marked. Failed batches still don't use up the week's allowance.
  - **A never past a broken list.** `addNeverSuggest` is one pipeline update, as `dismissRecurrence` is: a stored
    `neverSuggest` that isn't a list is replaced, and only readable entries count toward the cap of 200.
  - **Saving an idea, and deleting its recipe.** Deleting a recipe clears `savedRecipeId` on the idea it was saved
    from, so the idea stops counting as saved (`ideaSaved`, "Saved as a recipe"). Saving the same idea again makes
    another recipe, which counts as an ordinary save; the idea keeps its first.
  - **The fake** writes "Example {Item} {Dish}" ideas, turning cuisines with the week's earlier ideas so a refresh
    built on the same item is a different dish; its bad amount is `fakeIdeas(request, { badAmount: true })`.
  - **Entry JS: 128.20 → 128.24 kB** of 129: `fromIdea` (`ideaRefSchema`) on the recipe contract, which the entry
    loads. The ideas' contract isn't loaded by any screen yet.
  - **The eval** passes a case when the drafts are two close and one new and every one passes `checkDraft` and the
    dish check the first time. How often revisions run in practice is in each batch's log line (`revisions`,
    `revised`, `dropped`).
  - **Check codes** (added after the owner's first eval run, 2026-12-14, failed 3 of 4 with no way to see why): each
    check has a code and a label (`DRAFT_CHECK_LABELS`: `amount`, `overTime`, `sameDish`, `kinds` and the rest), and
    a failed `checkDraft` returns `codes` beside `reasons`. A failed eval case prints its labels by kind ("close:
    over the weeknight time limit (×2)"); a batch keeps each round's codes on the idea's `checks`, and its log line
    counts them (`checkFailures`). Labels and counts only, never the model's text. An eval case's `check` may answer
    its labels in place of a boolean.
  - **The backend's scripts build the shared package first,** as `dev` does. They load it from its compiled `dist`,
    so a stale build gave the owner's second eval run an old `checkDraft` (no `codes`) and an "unexpected" error.
    An unexpected error now prints its type and where in the repo's code it was thrown, never its message.
  - **Product rules are left to the shopping step** (prompt `ideas-2026-12-14b`). The owner's third eval run failed
    the gluten-free household on "names an anchor it doesn't use": told that a rule of always gluten-free pasta
    "means a gluten-free pasta", the model wrote "gluten-free spaghetti" while anchoring on "spaghetti", and the item
    map keeps "gluten-free" in a key ("organic" it drops), so the two are different items. The prompt now says the
    rules are applied when the groceries are bought and to name the plain item ("spaghetti"), and the reason the
    revision prompt quotes says to name the line as the sale list spells it.
  - **"Gluten-free" is dropped from item keys,** as "organic" is (decided with the owner 2026-12-14): it's a
    product-type rule's tag, applied when an ingredient resolves to a product, so "gluten-free spaghetti" is the item
    "spaghetti". No item keys were stored yet, so nothing is re-keyed. A gluten-free product now matches its item
    exactly ("Gluten Free Penne Pasta" is `exact` for "penne pasta", as an organic one is), and which one is bought
    is the rule's to decide. A line's own "gluten-free" no longer asks for a gluten-free product without a rule.
- **The owner's fourth eval run** (2026-12-16, prompt `ideas-2026-12-14c`, Sonnet 5.5): 3 of 4, 0 errors, $0.1045,
  54.1 s. The gluten-free household passed. "Never-suggest list, a second refresh this week" failed with "new: the
  same dish as an earlier idea": the case's earlier ideas are titles only, so the dish check compared the new idea
  with the batch's own close ones. The prompt said each idea differs from `earlierIdeas` but not from the others
  in its batch; in the app that costs a revision round. Prompt `ideas-2026-12-16` adds that rule.
- **The owner's fifth eval run** (2026-12-16, prompt `ideas-2026-12-16`, Sonnet 5.5): 3 of 4, 0 errors, $0.1080,
  52.6 s. The same case failed, now with "new: names an anchor it doesn't use": an anchor on the sale list with no
  line that keys to it. A line is keyed from its own name, so "salmon fillets" is the item "salmon fillet", not the
  anchor "salmon". The writing prompt said to spell the anchor as the sale list does and use it in the ingredients,
  but not to spell its line that way; only the revision prompt's reason said so. Prompt `ideas-2026-12-16b` says it
  in the writing prompt.
- **The owner's sixth eval run** (2026-12-16, prompt `ideas-2026-12-16b`, Sonnet 5.5): 4 of 4, 0 errors, $0.1046,
  49.9 s.
- **Opus 5.5 on the same prompt** (the owner's run, 2026-12-16, for open question 6): 3 of 4, 0 errors, $0.2957,
  103.0 s, so about 2.8 times Sonnet's cost and twice its time. The vegetarian household failed on amounts to buy
  (close ×2, new ×1): `storeQuantity` that isn't one amount and unit, most likely a package size in it ("2 (15 oz)
  cans", which `parseTypedQuantity` refuses for its second number). In the app each would cost a revision round.
  Sonnet 5.5 stays the generation model.
- **For later tasks:**
  - **T8:** `POST` answers 202 with the batch `writing` and no ideas; poll `GET` until `ready` or `failed`. Show "New
    ideas" from `refreshesLeft`, and the reset from `nextAllowedAt` in the user's own time. A failed batch's
    `failure` is the screen's words; a failed refresh answers the earlier ready batch with `lastFailure` beside it,
    which the screen shows with the cards. Hide ideas whose feedback is `notForMe`. Marks for ideas are in recipe-deals'
    `ideas`, by idea id and line place. **Closed by T8.**
  - **T9:** `tasteSignals` in `modules/meal-ideas/service.ts` builds the signals from recipes, plans and batches;
    the learned section should use it. Removing a never-suggest entry is T9's (`profile.neverSuggest`). **Closed by T9.**
  - **T11:** the README's configuration needs `IDEAS_SALE_CONTEXT`, and the tests `meal-ideas.routes.test.ts`. **Closed by T11.**

### From the suggested combines work (T7, 2026-12-15)

- **Built as planned:** `POST /api/items/combine-suggestions` (`modules/items/combine-suggestions.ts`, its prompt in
  `combine-prompt.ts`), registered only while the model is on; `distinctFrom` on item settings; the `combines` kind's
  fake answer (`lib/adapters/llm/fake-combines.ts`: receipt abbreviations, an invented brand left in a name, plurals
  and word order); **Find items to combine** on Purchase history; and the tests in `items.combine-suggestions.test.ts`,
  the isolation suite, `CombineSuggestions.test.tsx`, `purchases.spec.ts`, and the axe and keyboard-only specs.
- **Where it differs from this doc, or adds to it:**
  - **The list is a dialog,** "Items to combine", opened from **Find items to combine** in Purchase history's toolbar
    (shown with `features.llm`), and each opening asks afresh. Its description labels the pairs as AI's: "Suggested by
    AI from your items' names. Nothing changes until you choose." The page behind a modal dialog is inert, so the
    app's announcer can't be heard from it: the dialog has its own status line ("Looking for items that may be the
    same…", "2 pairs of items may be the same.", "No items look alike.", "That's every suggestion.") and a hidden one
    for what each press did. A failed save shows in the dialog too, not in the app's banner behind it.
  - **Each pair handled can be undone** while the dialog is open. Undo after Combine sends `mergeInto: null`, as any
    combine is taken back, and the item's purchases move back to it; then it puts back what the combine changed on
    `into`: the name it pinned, if `into` had none of its own, and the store `settleMerge` copied from `from`, if
    `into` had none (a store never set comes back as Kroger, which reads the same). If only that fails, the dialog
    says so. Undo after Not the same takes the mark back. Focus goes from the pressed button to the row's Undo, and
    back. The dialog's ask is kept in a ref, so StrictMode's second effect run in dev doesn't send a second one.
  - **Combine is the details dialog's combine,** shared (`combineItems` in `PurchaseHistoryView`): `mergeInto`, then
    the kept item's name pinned, so an item with no name of its own keeps the one the pair showed.
  - **`distinctFrom` in a request is one change,** `{ add: itemKey }` or `{ remove: itemKey }`, not the whole list,
    so two marks saved at once can't undo each other (one pipeline update each). Removing a mark from an item with
    no setting writes nothing. The list is kept oldest first; an
    added key is the newest, and past `ITEM_DISTINCT_FROM_MAX` (50) the oldest goes, rather than refusing a mark
    the user can't see to remove. A mark on the item itself is a 400. The response reads it loosely, `.default([])`,
    so a setting the service worker cached before it still parses; a stored list that isn't one reads as empty and is
    replaced by the next mark. A mark is saved on `from` and checked on either item.
  - **The model answers pairs of item keys,** copied from the list it's sent, not numbers: a key it miscopies is
    dropped (`unknown`) rather than pairing the wrong item. The names shown are the items' own, never the model's.
    `into` is the model's choice, the plainer name; it's asked for at most 20 pairs, surest first.
  - **The model is told the pairs marked Not the same** (where both items are among those sent, each pair once, at
    most `COMBINE_NOT_SAME_MAX`, 1,000, the most bought items' first), so they don't take the 10 places shown; the
    server drops any it suggests anyway.
  - **The checks** run on the records as they are once the model has answered, each with a code the log line
    counts: `unknown` (not in the history, or removed meanwhile), `sameItem`, `merged` (either item combined into
    another, which also covers `into` merging back), `mergeTarget` (other items are combined into `from`: the
    combine would move them to `into`, and Undo, which takes back only `from`'s merge, would leave them there),
    `notSame`, and `taken`: each item is in at most one pair shown,
    but for several folded into the same item, so no pair shown undoes or chains another.
  - **No budget check in `onRequest`.** The route reads no body, so there's nothing to refuse before reading; the
    call's own check refuses a spent budget (a 429, "This month's budget for finding items to combine is used up. It
    comes back on January 1.") before it reaches the model, at no cost. What `onRequest` refuses, in order: no session,
    an ask of the user's already running (a 409, the route's own lock, as T5's), and the route's limit (5 an hour, a
    `createRateLimit` check keyed through `getSessionIdentity`). The lock comes first, so an ask refused as busy (a
    dialog reopened while the first ask still waits on the model) doesn't spend one of the 5. The model's other failures: refused or invalid is
    a 502, a timeout a 504, busy or unavailable a 503.
  - **Fewer than two items** answer no pairs without a call.
  - **The call:** at most 8,000 tokens out, 60 seconds, effort `low`, on the extraction model.
  - **`llm:eval -- --kind combines`:** one invented history with four pairs that are the same and seven look-alikes
    that aren't (fat content, cut, variety, cheese, frozen and fresh), and the same history with one pair marked Not
    the same. A case passes when every key is copied exactly, every same pair is suggested and nothing else is.
  - **Entry JS: 128.25 → 128.31 kB** of 129: `distinctFrom` on the item-setting contract, which the entry loads, and
    App passing `features.llm`. The suggestions' contract (`@todo-app/shared/combine-suggestions`) and the dialog are
    in the Purchase history chunk. CSS 6.62 → 6.72 kB.
  - **Local e2e:** after Playwright 1.66, its Chromium had to be installed (`npx playwright install chromium`). All
    79 Chromium specs pass; mobile WebKit wasn't run here (T5's note). CI runs both.
- **Metrics** (for Phase 8): asks that reached the model are `llmUsage.calls.combines`. Each ask's log line has its
  counts: items sent, pairs marked Not the same sent, pairs answered, pairs shown, and pairs dropped by check code.
  Not the same marks are `itemSettings.distinctFrom` entries. A combine from a suggestion is a combine like any other
  (`mergeInto`), so suggested and by-hand combines can't be told apart, and an Undo leaves no trace: counting either
  would need the setting to keep where a combine came from.
- **Eval against the real model** (the owner's run, 2026-12-16): `llm:eval -- --kind combines` passed 2 of 2, 0
  errors, $0.0005 and 3.8 s.
- **For later tasks:**
  - **T8:** the app's announcer is behind a modal dialog's inert page, so "Not for me"'s dialog can't announce
    through it while open; say anything while it's open in a status line of its own. **Closed by T8**, which announces once the dialog has closed.
  - **T11:** the README's "Purchase history" needs Find items to combine, and the tests:
    `items.combine-suggestions.test.ts` (backend), `CombineSuggestions.test.tsx` (frontend), the combine specs in
    `purchases.spec.ts`, `a11y/views.spec.ts` (looking, nothing found, not found, the list, all handled) and
    `a11y/forms.spec.ts`. **Closed by T11.**

### From the ideas row work (T8, 2026-12-15)

- **Built from an approved prototype** (the `ui-feature` workflow; the prototype stayed local, as `prototypes/` is
  ignored). The owner chose, on 2026-12-15, a band framed as "Good this week" with cards three across, over an open
  row of dashed "draft" cards and a row of wider cards showing each idea's ingredients. Built as planned: the row it
  settled:
  `MealIdeas.tsx` (the row, its cards and the details), `NotForMeDialog.tsx`, `hooks/useMealIdeas.ts`,
  `lib/mealIdeasApi.ts`, `lib/ideaFormat.ts`, `hooks/useScrollRow.ts` and `marksByIdea` in `lib/recipeMarks.ts`;
  RecipeLibrary's editor in an idea mode ("Save idea as a recipe", **Also plan it for**); and the tests in
  `MealIdeas.test.tsx`, `ideaFormat.test.ts`, `recipeMarks.test.ts`, `e2e/meal-ideas.spec.ts`, and the axe states
  and a keyboard-only flow in `a11y/views.spec.ts` and `a11y/flows.spec.ts`.
- **Where it differs from this doc, or adds to it:**
  - **Ideas answer their main ingredients** (decided with the owner 2026-12-15, in this PR). Not for me offers the
    idea's main ingredients, and the server checks a `trait` against them, but the frontend can't work them out:
    `recipeTraits` needs the deal math, which the Meal planning chunk mustn't load. So `mealIdeaSchema` gains
    `mainIngredients: { itemKey, name }[]` (`.default([])`, for an answer the service worker cached before it),
    worked out on read beside `familiarity` by `mainIngredients` in `tastes.ts`, which shares `recipeTraits`' lines,
    so each `itemKey` offered is one the feedback route takes. Each is named as its first line ("Chicken thighs").
  - **A saved idea keeps its cuisine as the model's.** The editor shows the idea's cuisine chosen and sends it (one
    this build doesn't know shows as none and isn't sent, so the server asks the model). A `fromIdea` save whose
    cuisine is the idea's stores it as `cuisineSource: "model"`, tagged for the idea's own name and ingredients
    (`cuisineTaggedHash` is their `cuisineInputHash`): unedited, the tagger doesn't ask again; edited in the editor
    first, it does. One the user changed is the user's. This settles T3's note for T6 and T8.
  - **Familiarity** reads "You buy 4 of these ingredients" (the owner, 2026-12-15: "of these 5" read oddly when all
    were bought), and says nothing when none are bought.
  - **The card:** Save, then More like this and Not for me as one group that wraps under Save on a narrow card. Saved,
    it says "✓ Saved" (and "· planned for Wednesday" when planned this visit) with **Open recipe**, and drops its
    feedback. More like this swaps the pair for "More like this next time." with **Undo**. Not for me leaves a dashed
    placeholder with **Undo** for the rest of the visit (focus lands on it); the next visit leaves the idea out. All
    passed on: "You passed on these ideas. Ones like them will come up less." with New ideas still offered.
  - **The row:** cards are at least 240px (`flex: 1 0 min(240px, 84%)`), three across down to a window of about
    1150px beside the sidebar, then the row scrolls with Previous and Next under it, `aria-disabled` at either end.
    The writing placeholders' list is `aria-hidden` and clipped, not scrolled: a scrolling region with nothing to
    focus fails axe on a phone. The title button has 3px of padding, so one line is a 24px target.
  - **Meal planning's tabs wrap at 360px and below.** At 320px the tab bar (337px) widened the whole panel past the
    card's edge, clipping every row under it. That was there before T8, but the 320px rule above needed it fixed.
    390px is unchanged.
  - **Refusals and failures:** a refused `POST` (409 one writing, 429 the week or the month) shows its message above
    the row and asks `GET` again, whose answer shows why. A failed first `GET` (online, nothing cached) says "Ideas
    couldn't be loaded right now." with **Try again** asking `GET` again. A failed refresh's line is "New ideas
    couldn't be written right now." above the earlier cards, and New ideas is the way to try again. With the budget
    spent beside a batch, the month's message takes New ideas' place.
  - **Focus:** Suggest meals, New ideas and Try again go while the batch is written, so the row's heading takes
    focus. After Save, the editor gives focus back to the card's Save, which becomes Open recipe when the answer says
    so; the card's title then takes it.
  - **Announced once a batch:** "Writing ideas… this can take up to a minute." and then "3 dinner ideas are ready."
    (or the failure). A batch already written when the screen opens isn't announced. Feedback is announced once any
    dialog has closed ("Hidden. Ideas like it will come up less."; with never, "Hidden, and it won't be suggested
    again. …"), since the page behind a dialog is inert (T7's finding).
  - **Where it lives:** `useMealIdeas` is in MealPlanningView, so a batch being written is polled for whichever tab
    shows; the visit's own state (ideas passed on still showing Undo, the planned day) is the Recipes tab's, and goes
    when the tab is left. A recipe deleted asks `GET` again, since it clears its idea's `savedRecipeId`.
  - **Entry JS: 128.31 → 128.34 kB** of 129: App passes `features.llm` to Meal planning. The rest is in the Meal
    planning chunk; CSS unchanged at 6.72 kB.
  - **Local e2e:** WebKit isn't installed on this machine (T5's and T7's notes), so the ideas specs ran on Chromium,
    and again in Chromium at the iPhone 14 project's size through a throwaway config. CI runs WebKit.
- **Metrics** (for Phase 8): batches asked for are T6's `mealIdeaBatches` (failed ones included, by status);
  feedback is on each idea (`kind`, `reason`, `trait`); saved ideas are `savedRecipeId`. Planning a day from the
  editor is an ordinary `mealPlans` entry, so a day planned from an idea can't be told apart from one planned by hand;
  counting it would need the entry to keep where it came from. Hides undone this visit leave only the final feedback.
- **For later tasks:**
  - **T9:** a never-suggest ingredient is stored as the `itemKey` Not for me sent; `mainIngredients` gives its words
    while the idea is shown, but Preferences needs its own (`describeTaste`). **Closed by T9.**
  - **T11:** the README's "Meal planning" needs the ideas row, and the tests: `MealIdeas.test.tsx`,
    `ideaFormat.test.ts`, `recipeMarks.test.ts` (`marksByIdea`), `e2e/meal-ideas.spec.ts`, the "meal ideas" states in
    `a11y/views.spec.ts` (none yet, writing, ready with marks, details, not for me, no refreshes left, failed, budget
    spent) and the keyboard flow in `a11y/flows.spec.ts`; and `meal-ideas.routes.test.ts`' and `tastes.test.ts`'
    `mainIngredients` cases. **Closed by T11.**

### From the learned tastes work (T9, 2026-12-15)

- **Built as planned:** `GET /api/tastes`, `POST /api/tastes/forget` and `DELETE /api/tastes/never-suggest`
  (`modules/tastes`); `forgottenTastes` on the profile, read-only through PATCH, with `likes` and `dislikes` gone (the
  mapper ignores either on a stored document); and the section in Preferences after Product rules
  (`LearnedTastesSection.tsx`, `lib/tastesApi.ts`), with the tests in `tastes.routes.test.ts`,
  `profile.routes.test.ts`, the isolation suite, `LearnedTastesSection.test.tsx`, `e2e/learned-tastes.spec.ts`, the
  axe states and a keyboard-only flow. T2's and T6's notes for T9 are handled: the contract is a module of its own,
  `@todo-app/shared/learned-tastes`, so neither Preferences nor the profile loads the deal math; the section reads
  T6's `tasteSignals`; and a never-suggest ingredient is named in the section's own words.
- **Redesigned with the owner (2026-12-15).** The section was first built as planned: three lists of sentences ("You
  often cook with chicken thighs") with a Forget pill on each, under "What Chexter has learned". The owner found it
  awkward on their own account, so it went through a prototype (`apps/frontend/prototypes/learned-tastes`, not
  committed; its SPEC.md has the decision log). Of three directions (chips by kind; a summary with a review dialog;
  one list at a time with "why"), the owner chose chips, and of six titles, **Meal ideas**: it's named for what it
  changes, as Product rules is for the cart builder, and says why the app keeps it. What was built:
  - **Three clusters:** **More of** (likes), **Less of** (dislikes), **Never** (the never-suggest list, "Ideas leave
    these out entirely.", dashed chips on cream). Each has a **Cuisines** row and an **Ingredients** row of chips, the
    label on the left from 561px and above the chips below that. Intro: "Learned from the meals you plan, the recipes
    you save, and what you say about ideas." Empty: "Nothing learned yet. Ideas get more like you as you plan meals
    and save or pass on ideas." Error: "Couldn't load what Chexter has learned." with **Try again**.
  - **A chip** is the taste's label, capitalized, with a 26px ×: "Forget chicken thighs" on More of and Less of,
    "Allow cilantro again" (or "Allow Thai dishes again") on Never.
  - **The change line** under the cluster that changed: "Chexter forgot fennel. **Undo**" or "Cilantro can be
    suggested again. **Undo**". One at a time; it goes with the visit. The announcer says it once (the line isn't a
    live region), and "Undone." after Undo. A cluster whose last chip went keeps its heading and the line.
  - **Focus:** after ×, the next chip in the cluster in screen order, else the one before, else the cluster's Undo;
    after Undo, the restored chip.
- **Where it differs from this doc, or adds to it:**
  - **No Proteins row: a protein an ingredient stands for isn't shown.** "Chicken" isn't shown beside "Chicken
    thighs" in the same list (the ingredient's type, the user's own first, else `productTypeKeyFor`); a protein no
    ingredient stands for ("pork" from several pork dishes) is shown, among the ingredients, since it still shapes
    ideas. Forgetting an ingredient forgets the proteins only it stood for, with the same `at`, or one would show in
    its place; a protein another ingredient shown in that list still stands for stays (forgetting chicken thighs
    leaves chicken while chicken breasts are a like), and goes with the last of them. This covers plain "chicken"
    (both an ingredient and a protein), which shows once. The idea writer still reads proteins.
  - **Undo, with two routes:** `POST /api/tastes/unforget` `{ kind, key }` undoes the taste's last forget and that of
    the proteins forgotten with it, which its entry names (`withProteins`, with the same `at`), so a taste forgotten
    in the same millisecond from another tab stays forgotten. An entry that replaced an earlier forget of its taste
    keeps that time (`previousAt`) and Undo puts it back, so signals from before the first forget stay ignored; the
    rest come off. Neither field is in the API's `forgottenTastes`. `POST /api/tastes/never-suggest` `{ kind, key }`
    puts an entry back (at the newest end; a 409 past 200, as feedback's never is).
  - **Only while the model is on.** The routes are registered when `features.llm` is, so with `LLM_MODE=off` each is a
    404 and Preferences shows no section, as for the ideas.
  - **Each change answers with the whole section** (200, the `GET` answer). `GET`'s entries are
    `{ kind, key, label, text }`: `label` is how the taste reads (the chip, and the × names); `text` is
    `describeTaste`'s sentence, which the chips no longer show. `kind` is read as a string, as other values that may
    grow are.
  - **Names:** an ingredient reads as the user's name for the item (Purchase history's), else the first recipe line
    that is it, else the first idea line, lowercased as Not for me's "Never suggest chicken thighs again" is; a
    cuisine as its label; a protein as its type's label ("tofu and tempeh"). A never-suggested cuisine reads "Thai
    dishes".
  - **A taste on the never list shows only there**, a like as well as a dislike. Allowed again, it shows under More
    of or Less of if its signals still make it one.
  - **The idea writer honors forgotten tastes.** T6 called `learnedTastes` without them, so a forgotten taste stayed
    in the prompt; it now passes `profile.forgottenTastes`. `tasteSignals` moved from `modules/meal-ideas/service.ts`
    to `modules/tastes/service.ts`, which both read.
  - **Forgetting again** moves the entry to the newest end with the new time. At 500, a new one is refused with a 409
    rather than the oldest dropped (as repeat dismissals are): an old entry still hides its taste's older signals. As
    `addNeverSuggest` does, the write is one update, a stored value that isn't a list is replaced, and only readable
    entries count: an `at` that is a BSON date, which is also all the mapper reads. Whether it was refused is read
    from what that update left, so a forget of the same taste just after can't turn a 200 into a 409. No change
    touches `updatedAt`.
  - **A taste's key is up to 480 characters** (`TASTE_KEY_MAX_LENGTH`, the item key's), not an idea trait's 240: an
    ingredient's item can be a merge target named by a long task title, and every taste shown can be forgotten.
  - **The batches are read for their tastes only:** each idea's lines, cuisine, save and feedback, not its steps or
    words. Their TTL (a year) bounds how many; a forget of a cuisine or protein reads none.
  - **The section loads on its own**, so the rest of Preferences doesn't wait for it, and loads again when the
    connection comes back; it doesn't use the page's error line, which the profile's own load already does. Offline
    it shows what the service worker last cached, every × and Undo disabled. Changes run one at a time.
  - **The e2e uses chicken thighs, not cilantro:** the fake writes its close ideas on chicken thighs. Every new account
    is seeded with recipes on its meal plan (`db/seed.ts`), so each of their main ingredients is already a like; the
    spec forgets one of those (rosemary), and the empty axe state deletes the seeded recipes first.
  - **Entry JS: 128.34 → 128.36 kB** of 129: App passes `features.llm` to Preferences. **CSS 6.72 → 7.01 kB** of
    7.88: the chips' styles (`.learned-*`), in the one stylesheet. No new colors.
  - **Local e2e:** Chromium only (WebKit isn't installed here, as T5's, T7's and T8's notes say). CI runs WebKit.
- **Metrics** (for Phase 8): tastes forgotten are `profile.forgottenTastes`, by `kind` (a protein forgotten with its
  ingredient is an entry of its own, with the same `at`). An Undo removes its entries or puts back the earlier forget
  they replaced, and allowing a never entry again leaves no trace, so neither can be counted; counting them would need
  the profile to keep counts. Tastes are worked out on read, so a count of likes or dislikes would be worked out the
  same way, per user, at the time asked.
- **For later tasks:**
  - **T11:** the README's "Preferences" needs the section (Meal ideas) and its five routes, and the tests:
    `tastes.routes.test.ts`, `LearnedTastesSection.test.tsx`, `e2e/learned-tastes.spec.ts`, the states "meal ideas
    in preferences: empty", "…: with tastes" and "…: after a change" in `a11y/views.spec.ts`, and the keyboard flow
    in `a11y/flows.spec.ts`. The roadmap's profile shape (`likes`, `dislikes`) needs `forgottenTastes` in their place. **Closed by T11.**
  - **Later, if wanted:** the prototype's third direction showed where each taste came from ("Planned 6 times · 2
    recipes"), the roadmap's "Preferences shows why". It needs signal counts on each taste; it could come back as a
    detail on a chip. **Moved to Deferred at close-out (T11).**

### From the ambiguous product matches work (T10, 2026-12-16)

- **Built as planned:** `matchProductToItem` answers `ambiguous` by the roadmap's definition; `ingredientDeals` takes
  the model's verdicts (`sameItem`) and counts a confirmed pair as `close`; the check
  (`modules/kroger/product-checks.ts`, its prompt in `product-check-prompt.ts`) runs in T4's sale checks, after the
  searches, for Meal planning's marks and the idea writer's sale list, through one helper both share
  (`saleChecks.dealsFor`, T4's note); `LLM_PRODUCT_CHECK` (`on | off`, default `off`) gates it, as well as
  `LLM_MODE`; the `productCheck` kind's fake answer (`lib/adapters/llm/fake-product-check.ts`); and
  `llm:eval -- --kind productCheck`. Tests: `product-checks.test.ts` (backend), the relevance table and the
  `ambiguous` cases in `deals.test.ts` (shared), the eval's checks in `llm-evals.test.ts`, and the switch in
  `env.test.ts`.
- **Where it differs from this doc, or adds to it:**
  - **What's ambiguous.** As the roadmap says: the item's words appear in order, as whole words, in the product's
    item, and either the item's type is unknown and the product's item doesn't end with it, or the product's type is
    unknown. A produce item the product's item doesn't end with stays `null` whatever the types ("grape" in "grape
    tomato"): where the words sit decides that, not a type. `DISTINCT_ITEMS` still wins.
  - **Only pairs that could count are sent.** `ambiguousPairs` (shared) lists the `ambiguous` pairs that pass every
    other check `ingredientDeals` makes (a deal now, in stock, a main-ingredient type, the item's rule), so nothing
    is asked about a product that couldn't mark anything: a typical load with no undecided sale sends nothing.
  - **A confirmed product with no type takes the item's**, as an exact match does. Without it, a pair that is
    ambiguous because the product has no type ("pork shoulder roast") could never be a main ingredient, and the
    check would change nothing.
  - **The 60 is on pairs sent.** Kept verdicts answer past it; the pairs left unsent go first on the next load,
    since the ones sent before are by then kept, held off after a failure, or waited for while their call runs.
  - **A load waits 3 seconds; the call carries on** (`AMBIGUOUS_CHECK_TIME_LIMIT_MS`, and the call's own
    `PRODUCT_CHECK_CALL_TIMEOUT_MS`, 30 seconds), and its verdicts are kept when it finishes, for the next load, as
    the searches carry on past their answer. A call cut off at 3 seconds would be billed at its worst case and keep
    nothing, so if the model usually took longer, every load would pay and none would gain. The load answers with
    Phase 5's marks for what isn't settled by then; its log line says `late`. So Meal planning and the idea writer's
    sale check can take up to 3 seconds longer when there's something to check.
  - **Verdicts are kept per user,** in memory by `(userId, productId, itemKey)` for an hour (`VERDICT_TTL_MS`, the
    search cache's), at most 10,000, the least recently used going first. The plan shared them, since a verdict is
    about a product and an item, but a call carries item keys the user wrote, and an item key written as an
    instruction could sway the verdicts on the call's other pairs; shared, those would mark other users' recipes
    for an hour. Per user, one user's words only change their own marks, at the cost of each user's first check
    of a pair. A pair the user's earlier load is already asking about is waited for (within the load's 3 seconds),
    not sent again. Nothing is stored.
  - **A user's checks queue rather than fail as `busy`.** The adapter allows one call per user and kind, and a
    call can outlive its load by up to 30 seconds, while Meal planning reloads after every recipe save and the idea
    writer runs its own sale check. A load that finds the user's call running puts its new pairs in one waiting
    batch (at most 60, shared by every load that comes meanwhile), sent when the running call settles.
  - **A failure holds its pairs off for 10 minutes** (`PRODUCT_CHECK_RETRY_MS`), as does a pair the model left
    unanswered, or answered both ways: no verdict is kept, but the pair isn't sent again until then. So a call that
    fails the same way every time (`invalid`, a spent budget) isn't sent and billed on every load.
  - **The pairs are numbered, with no product id.** The model is sent `{ id, ingredient, product, categories }`
    (the item key, the description and the categories) and answers `{ id, ingredient, sameItem }`, copying the
    ingredient. The roadmap's `{ itemKey, productId, sameItem }` would send Kroger's product ids, which this doc's
    list of what reaches Anthropic doesn't include. An answer for a number not sent, or whose ingredient isn't the
    pair's (a miscopy, so it may be about another pair), is dropped and counted. The ingredient is compared with
    accents, case and spacing aside, so "Jalapeno" settles "jalapeño". A second answer for a pair is counted as
    duplicated, and two that disagree settle nothing. A pair with no verdict counts as no match that load and is
    held off, as after a failure. The eval reports pairs dropped, answered twice and not answered.
  - **The call:** the extraction model, effort `low`, with room for its answer sized from the pairs sent
    (`productCheckMaxTokens`: 200, and 20 a pair plus a token a character of its item key), so 60 long item keys
    aren't cut off at a fixed cap. 60 ordinary pairs come to about 2,000 tokens, and a worst case of about a quarter
    of a cent on Haiku 5.5.
  - **The idea writer's check leaves the batch's budget.** Its sale check runs just before its own calls, so
    `saleItemsFor` takes a `reserveMicros` (the batch's worst case, what the ideas route checks before it starts),
    and the product check sends nothing unless the user's budget covers its own worst case and that on top. Nothing
    is held off then, so Meal planning's next load checks the pairs.
  - **Deals are judged after the check.** `dealsFor` takes a clock, and reads it again once the verdicts are in,
    so a promo that ends during the check's 3 seconds isn't shown.
  - **The relevance table moved** from `packages/shared/test/fixtures/` to `packages/shared/src/product-matches.ts`,
    a subpath of its own (`@todo-app/shared/product-matches`), since its `ambiguous` rows are the eval set: the
    backend's test config refuses a file outside its root, and its scripts load the shared package from `dist`. No
    screen imports it. An `ambiguous` row is `{ ambiguous: true }` (the model should say it's the item) or
    `{ ambiguous: false }` (a near miss it should refuse). Five rows moved from `null`: chicken breast tenderloins
    (chicken breast, chicken: true), pork shoulder roast (pork shoulder, pork: true), and the near misses chicken
    noodle soup (chicken, noodle), beef jerky (beef) and ramp pesto (ramp). Ten rows were added: beef stew meat,
    turkey breast roast, salmon portions, tilapia loins, chicken nuggets (for chicken nugget) and beef bouillon
    cubes (for beef bouillon) as real cases; beef bouillon (for beef), beef ravioli, pork rinds, chicken pot pie,
    chicken nuggets (for chicken) and penne pasta salad as near misses. 23 pairs in all, 12 of them the item.
  - **The eval** is one case, every pair in one call, as a load sends them. It has the call's own 30-second limit,
    so it judges the verdicts; the time it prints shows whether a load would have had them within 3 seconds. A
    failure is labeled with the invented title and item ("taken wrongly: … for noodle").
  - **The owner's first eval run** (2026-12-16, prompt `product-check-2026-12-16`): 21 of 23 verdicts right, $0.0005,
    3.6 s. Both misses were real matches for an ingredient that is itself a prepared food (chicken nuggets for
    chicken nugget, bouillon cubes for beef bouillon): the prompt's list of what to refuse (a ready meal, a broth, a
    snack) wasn't said to be judged against the ingredient as named. Prompt `product-check-2026-12-16b` adds that,
    with examples that aren't eval rows (fish sticks, chicken stock), so the eval still tests the rule rather than
    the examples. Every near miss was refused. The owner's second run (2026-12-16, prompt
    `product-check-2026-12-16b`): 23 of 23, $0.0005, 3.2 s. Both runs' times for 23 pairs are past a load's 3
    seconds: on a cold cache, a load usually answers without verdicts and the next one has them, which is why the
    call outlives the load.
  - **The fake** says a product is the item unless its description has a word from a small table (soup, sauce,
    seasoning, broth, bouillon, jerky, pesto, pie, salad, dressing, chips, rinds, ravioli, kit). The fake Kroger
    catalog gains "Prairie Ranch Pork Shoulder Roast" on sale, last so no UPC moves: only the check can make it mark
    a pork shoulder recipe. With the switch off, as in every test but T10's and in e2e, nothing changes.
  - **`.env.example` keeps it off,** unlike receipt photos: a local `.env` with both modes real would send real
    Kroger descriptions. Its comment says how to see it with the fakes.
  - **No screen, so no session feature, e2e spec or axe state;** no new route or collection, so nothing for the
    isolation suite or `ensureIndexes`. T1's test of a kind with no fake answer used `productCheck`, the last kind
    without one; it now uses a made-up kind.
  - **Entry JS unchanged** at 128.35 kB of 129; CSS 7.01 kB.
  - **Local e2e:** Chromium only (WebKit isn't installed here, as T5's and later notes say). CI runs WebKit.
- **Metrics** (for Phase 8): checks that reached the model are `llmUsage.calls.productCheck`. Each check's log line
  has its counts: pairs, kept (`cached`), held off (`heldOff`), waited for (`shared`), sent, not sent, whether it
  waited behind the user's running call (`queued`), the call's answered, dropped and duplicated, confirmed, and the
  outcome (`ok`, an error kind, `budget` for one skipped to leave the idea writer's reserve, `late` or `none`). Verdicts aren't stored (Kroger's policy), so how many marks a
  confirmed match made can't be counted after the fact.
- **Not yet done:** `LLM_PRODUCT_CHECK` stays off in production until Kroger answers C1's second question. **Overtaken (T11, 2026-12-16):** the owner turned it on in production before Kroger's answer, while the app has only invited users (see [C1](#c1--ask-kroger-a-follow-up-to-the-questions-of-2026-12-02)).
- **For later tasks:**
  - **T11:** the README's configuration needs `LLM_PRODUCT_CHECK`, the "Meal ideas and the model" section the
    product check (what it sends, that it's off until C1), and the tests: `product-checks.test.ts` (backend), and
    the relevance table's new home. The roadmap's "Ambiguous product matches" needs the numbered pairs, the call
    outliving the load, and the table's move. **Closed by T11.**
  - **C1:** a yes to the second question lets the owner turn `LLM_PRODUCT_CHECK` on; run the eval first. **Overtaken:** the eval passed 23 of 23 on 2026-12-16, and the owner turned it on without waiting for the answer.
  - **Phase 7:** the cart builder's unclear matches can reuse `createProductChecks` (or `saleChecks.dealsFor`):
    its verdicts are already about `(productId, itemKey)`. **For Phase 7:** noted in the cart-builder spec's "Where an LLM helps" (T11). **Closed by Phase 7's T4,** whose builds share the same checks.

### From the close-out (T11, 2026-12-16)

- **Built as planned:** the README (Configuration's ten model settings; a "Meal ideas and the model" section; Purchase
  history's photos and combines; Testing, End-to-end tests and Accessibility scan; Deployment; Current scope), the
  smoke spec's meal ideas step, the roadmap's Phase 6 (status, what landed, both sets of departures, the sections
  below it, the modules tree, Key libraries, the adapters, Jobs, the collections table, the env list and open
  question 4), the cart-builder spec's "Where an LLM helps", the Weekly Savers plan's status, and this doc's status,
  owner's checks and Findings.
- **Where it differs from this doc, or adds to it:**
  - **C1: assumed yes to both** (the owner, 2026-12-16). Kroger hasn't answered. The owner turned `LLM_PRODUCT_CHECK`
    on in production, since the app has only invited users, and its eval had passed 23 of 23. The defaults stay as
    they were, so a new deploy sends product descriptions only once it's set on purpose. The comments on the switch in
    `env.ts` and `.env.example` say it's off unless set on purpose, not that it stays off in production or with real
    Kroger data (`.env.example`'s was fixed in review). Recorded under
    [C1](#c1--ask-kroger-a-follow-up-to-the-questions-of-2026-12-02) and in open question 9.
  - **C2 in part, C3 not yet.** The production key and the Console's spend limit are set; the read of input retention
    isn't, so `LLM_RECEIPT_PHOTOS` stays off in production. C3 hasn't run, so `LLM_MODEL_RECEIPTS` stays unset.
  - **The production check** hasn't run, and stays recommended. It's the roadmap's two weeks of "Not for me", and the
    first real figures for revision rounds (open question 4) and a batch's cost.
  - **The owner's eval runs** (2026-12-16), recorded under each task's findings: `llm:smoke` on every tier (T1),
    cuisine 26 of 26 (T3), ideas 4 of 4 on prompt `ideas-2026-12-16b` after two prompt changes (T6), combines 2 of 2
    (T7) and the product check 23 of 23 (T10). The two ideas prompt changes (each idea a different dish from the
    others in its batch; an anchor's line spelled as the sale list spells it) are in this PR, in
    `modules/meal-ideas/prompts.ts`, since they followed the eval runs made for T11's model choice.
  - **Open question 6 settled:** Sonnet 5.5 stays the generation model. Opus 5.5 passed fewer cases for about 2.8
    times the cost and twice the time.
  - **The README has no "Meal planning" or "Preferences" section,** so the ideas row and Meal ideas in Preferences are
    described in "Meal ideas and the model", beside the cuisine tags, the product check, what reaches Anthropic and
    what's stored. Purchase history's photos and combines are in its own section. Its End-to-end list also gains
    `kroger-opt-out.spec.ts`, which was missing.
  - **T3's prompt version stays out of the tag's hash** (see T3's findings).
  - **Where each taste came from** moves to Deferred (T9's findings).
  - **The smoke spec** suggests meals at the store it already chose, saves the first idea through the editor without
    planning it, and checks after the reload that the recipe is in the grid.
  - **Entry JS unchanged** at 128.35 kB of 129; CSS 7.01 kB.
  - **Local e2e:** the smoke spec passed on Chromium in 10.3 s. WebKit is now installed here, but every spec tried on
    mobile-webkit (smoke, meal ideas, recipe deals) fails at the first menu click with "`<html>` intercepts pointer
    events", including specs this PR doesn't touch, so it's this machine's WebKit, not the change. CI runs WebKit; its
    last smoke run on `main` took 10.6 s there.
  - **From the code review** (2026-12-16):
    - **The revision call sees what the batch keeps.** The writing prompt asks for ideas different from each other,
      and the check refuses a draft that repeats one that passed, but the revision call was sent only the failing
      drafts, so it couldn't see what to differ from. It now gets the batch's passed ideas (title, cuisine and main
      ingredients, after a `KEPT_MARKER` line), and its system prompt says a fixed draft must differ from them. The
      batch's up-front worst case counts them at their longest. The prompt version is now `ideas-2026-12-16c`; the
      eval runs score only the writing call, so its 4 of 4 on `ideas-2026-12-16b` still stands.
    - **The smoke spec blocks the service worker** for the reason `meal-ideas.spec.ts` does (the worker could answer
      a poll with an older batch), and is marked `test.slow()`, so the meal ideas step can't push a slow runner past
      30 seconds. The worker has its own specs in `e2e/pwa`.
    - The roadmap's eval summary now says Sonnet 5.5 passed every case, and Opus 5.5 3 of 4 for about 2.8 times the
      cost, as recorded above.
