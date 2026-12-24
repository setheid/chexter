# Phase 4 Task Breakdown — Personalization foundation

**Status:** done 2026-12-01. Planned 2026-11-23; batch 1 done (T1 and T2 done 2026-11-23); batch 2 done (T3, T4 and
T5 done 2026-11-24); batch 3 done (T6, T7 and T8 done 2026-11-24); batch 4 done (T13, T9 and T10 done 2026-11-25);
batch 5 done (T11 done 2026-11-30); batch 6 done (T12 done 2026-12-01). Thirteen tasks in six batches, one PR per
task. T13 (where you buy each item) was added the same day, after review. The production check under T12 is
recommended and doesn't block; its record is there.
Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 4). Phases 1–3 are done (Phase 3's iPhone check passed 2026-11-23).
Written so it can be picked up with no prior conversation context.

**Goal:** tasks can repeat. Completed Groceries tasks build a purchase history the user can see and correct. A
preferences screen stores product-type rules and shopping defaults. Generated grocery tasks keep their structured
quantity and item key. Each item remembers where you buy it, and that is Kroger unless you say otherwise. One
definition of item identity joins all of it. Phases 5–7 read everything this phase stores:
staple scores for deal ranking, rules for product resolution, quantities and occurrence keys for the cart builder.

**Decisions already made (don't re-litigate):**

- **Due dates are calendar dates (found while planning).** The composer turns its date input's `"2026-11-23"` into
  `new Date("2026-11-23").toISOString()`, which is UTC midnight. `formatDueLabel` and `deriveDueGroup` read it in
  local time, so anywhere west of UTC the label is a day early and the task is "Overdue" on its due day (checked
  under `TZ=America/Chicago`: due Nov 23 shows "Nov 22" and is overdue on Nov 23). This is live in production. T1
  fixes it first, because recurrence is calendar math. From T1 on, a due date means the calendar date in its first
  ten characters, stored as that date's UTC midnight. Every stored due date already has this form, so no data
  changes; only the readers. The server never needs the user's time zone.
- **Item identity is deterministic in this phase.** `normalizeItem()`, a built-in alias table and a curated
  product-type map, all in `packages/shared` (T2). Roadmap 4.0's "Claude proposes the key once" moves to Phase 6:
  this phase has no Anthropic adapter, key, metering or budget guard, and building them for this one use would pull
  Phase 6's setup forward. The fragmentation it was meant to prevent is handled by a per-user rename/merge on the
  Purchase history screen (`itemSettings`, T7), and by the receipt preview, where the user fixes names before
  saving (T11).
- **Item keys are singular.** Roadmap 4.0's rule ("chicken thighs" → `chicken thigh`) wins over the `"chicken
  thighs"` in the ledger example, which is corrected in the roadmap.
- **Completing a task is its own endpoint.** `POST /api/todos/:id/complete` and `/reopen` replace
  `PATCH { status }`. Completion now has side effects (the next occurrence of a repeating task, a purchase signal, a
  completion-log row), and a plain field update shouldn't. The PATCH schema becomes strict, so a page left open
  across the deploy that still sends `status` gets a 400 and an error banner instead of silently not completing.
- **Completion side effects are idempotent and repaired by a sweep.** The transition writes `effectsPendingSince`.
  The effects then run, and a successful run clears the marker. A sweep reruns any marker older than a minute
  (T4). This is the same pattern as the roadmap's `projectedAt` for purchases. There are no transactions: the
  in-memory test server has none, and nothing here needs them.
- **A repeating task has one live occurrence.** Completing it creates the next one, with an id derived from the
  completed one, so a double tap, a retry or the sweep can't create two. The schedule doesn't drift: the next date
  comes from the series, not from the completion day. Missed occurrences are skipped: the next date is the first
  series date after both the occurrence's own date and today.
- **Edit scope asks only about due dates.** The roadmap's "this one vs all future" applies when a repeating task's
  due date changes ("only this one" for a holiday, or "this and later ones" to re-anchor the series). Title, notes,
  bucket and flag carry forward to later occurrences because each one is copied from the last. A per-field "only
  this one" would need a separate series template, and nothing asks for it.
- **Only Groceries tasks feed the ledger automatically.** "Groceries" means the system bucket
  (`system: "groceries"`), checked when the task is completed. A user's own shopping-type bucket ("Hardware") doesn't
  count; the user can add those purchases by hand.
- **Where you buy an item is remembered per item, not per recipe** (the user's decision, 2026-11-23).
  - An item with no store set is bought at Kroger. There is no default-store setting.
  - The recipe ingredient's free-text `bestStore` is removed, for three reasons:
    - It describes the user's habit, not the recipe.
    - Recipes sharing an ingredient could disagree, and the merged line took whichever store it found first.
    - "Kroger" only matched as exact text.
  - Stored recipe values are left in place, unread, and not carried over to items.
  - The store is part of the user's per-item settings (`itemSettings.store`, T7; `null` means Kroger). It is set on
    a Groceries task (T13) or in Purchase history (T9).
  - It is shown as a label wherever the item appears, not written into task notes, so changing it never leaves a
    stale note.
  - Store names are compared through `storeKey()`, which also maps Kroger's other store names (King Soopers, Ralphs,
    Fred Meyer, …) to Kroger.
  - Phase 7's cart takes every active Groceries task whose item is bought at Kroger, and its review screen's "Buy
    elsewhere" sets the item's store. The roadmap's Phase 7 and the [cart-builder spec](agent-shopping-spec.md) say
    so.
- **A purchase event records each signal with what sent it**, as `signals: [{ source, ref }]` (ref is a task id, a
  cart-run line id or a manual entry id), not as a set of source names. Two tasks can share one occurrence key:
  complete "Milk", regenerate the week's list, and generation creates a second "Milk" task for the same week (it
  matches only active tasks). Reopening one of them must withdraw only its own signal.
- **Item rebuilds are guarded by a per-item `seq`.** The roadmap's rebuild is idempotent and order-independent for
  one run. But two concurrent rebuilds of the same item can land in the wrong order: the older read is written
  last, while the newer run has already marked its events projected, so the sweep never sees the gap. A rebuild
  writes only if the item's `seq` is unchanged since it read it; otherwise it reads again (T7).
- **Learned weights are Phase 6.** Their feeders are suggestion feedback (Phase 6) and cart-review brand swaps
  (Phase 7), and their consumer is Phase 6's ranking. The other feeders, recipes and meal plans, are kept in the
  database, so Phase 6 can compute weights from their whole history, and nothing is lost by waiting. The profile
  stores `likes` and `dislikes` as empty fields now. The "what Chexter has learned" section of the preferences
  screen ships with Phase 6, when it has something to show and remove.
- **No `jobs` collection yet.** The new sweeps are interval loops like the two that exist (`startReconcileSweep`,
  `startTodoPurgeSweep`), moved onto one shared helper (T4). Railway runs one replica, and every sweep here is safe
  to run twice. The lease-based jobs collection arrives with Phase 5's nightly price snapshot, which is the first
  job that must run once a day across restarts.
- **Cold start doesn't invent history.** Each common item ticked or receipt line saved is one `manualAdd` event
  dated when it was saved (T11). Back-dating events to fake a frequency would corrupt the lifetime counts.
- **New screens load lazily.** The entry chunk is 119.92 kB gzipped against a 127.7 kB budget. Purchase history
  and Preferences are `React.lazy` chunks. The edit dialog and the item normalizer must fit in the entry chunk.
  The product-type map lives in its own module so it loads only with the lazy screens.
- **`shopping` stays server-side.** The structured grocery line is on `TodoDocument`, not the API's `todoSchema`,
  until a screen needs it. Phase 7's review screen will read its own `cartRuns` API.
- **Every task ships to production when it merges**, and the database holds real data. A field added to an
  existing collection is optional on the stored type and defaulted on read; a list read skips and logs a stored
  document that fails its schema (Phase 3 T9, `lib/stored-documents.ts`).

**Rule for every task:** never read, print, or commit `.env` values. See `apps/backend/.env.example` for variable
names only. The hostname in any doc or test is `app.example.com`, never the real one. Receipt and purchase fixtures
are invented, never copied from a real receipt.

## What exists today (read before starting)

- **Tasks** ([todos.ts](../../packages/shared/src/todos.ts), [service.ts](../../apps/backend/src/modules/todos/service.ts)):
  `title`, `notes`, `bucketId`, `status`, `isFlagged`, `source` (`manual` | `mealPlan`), `dueDate`,
  `priorityOrder`, `completedAt`. There is no recurrence field; the enhancement plan's placeholder was never added.
  Completing is `PATCH /api/todos/:id { status }`. `updateTodo` reads the task, then writes without a status
  guard. `startTodoPurgeSweep` deletes completed tasks that have a due date 7 days after completion, so a completed
  task with a due date doesn't stay in history for long. **There is no edit UI.** Cards have a complete checkbox,
  a flag button and (in a bucket view) Delete. [TodoComposer.tsx](../../apps/frontend/src/components/TodoComposer.tsx)
  only creates tasks.
- **Due dates:** see the first decision. `deriveDueGroup` (shared) groups the Due date board; `formatDueLabel`
  ([format.ts](../../apps/frontend/src/lib/format.ts)) renders cards. Meal-plan `weekOf` uses the same encoding (UTC
  midnight of the local Monday) but is compared by its first 10 characters, so it isn't affected.
- **Groceries:** `generateShoppingListForWeek` ([meal-plans/service.ts](../../apps/backend/src/modules/meal-plans/service.ts))
  aggregates with `aggregateShoppingList` ([shopping-list.ts](../../packages/shared/src/shopping-list.ts)), which
  merges by `normalizeIngredientName` (trim and lowercase only). It writes one task per line into the system
  Groceries bucket, with `source: "mealPlan"` and the quantity in `notes` ("2 lbs · Kroger"). On regenerate it
  updates active `mealPlan` tasks matched by lowercased title; completed ones aren't matched. The structured
  amount and unit are computed, then dropped (the [cart-builder spec](agent-shopping-spec.md)'s "Prerequisite").
  Users also add Groceries tasks by hand. The pending-list preview ([ShoppingListPanel.tsx](../../apps/frontend/src/components/ShoppingListPanel.tsx))
  runs the same shared function, and its ignore/override choices are sent keyed by normalized name.
- **Recipes:** ingredients are `{ name, quantity, bestStore, storeQuantity, bulk }`, all free text. `bestStore` is
  optional, and the seed recipes have none. A merged shopping line takes the first one it finds among its recipes
  ([shopping-list.ts](../../packages/shared/src/shopping-list.ts)), so recipes that disagree get whichever was
  planned first. T13 removes the field. New accounts get 6
  seed recipes with 30 ingredients ([seed.ts](../../apps/backend/src/db/seed.ts)), which are T2's first fixtures.
  `seedId(userId, key)` derives a stable ObjectId from a hash; T4 derives the next occurrence's id the same way.
- **Sweeps:** `startReconcileSweep` (invites) and `startTodoPurgeSweep` (todos) are `setInterval` loops started in
  [index.ts](../../apps/backend/src/index.ts). Each returns a stop function that shutdown awaits. There is no jobs
  collection.
- **Ownership and stored data:** every query filters by `userId`; client-supplied references go through `userOwns`
  ([collections.ts](../../apps/backend/src/db/collections.ts)). [isolation.test.ts](../../apps/backend/test/isolation.test.ts)
  runs every endpoint as two users. Reads go through each mapper's `with*Defaults`, and lists through `mapStored`.
  `ensureIndexes` is checked by `collections.indexes.test.ts`.
- **Frontend:** no router. [views.ts](../../apps/frontend/src/lib/views.ts) holds the `View` union and labels;
  [Sidebar.tsx](../../apps/frontend/src/components/Sidebar.tsx) renders the nav with Solar Linear icons. No code is
  lazy-loaded today. The bundle budget is in `scripts/check-bundle-size.mts` (entry 119.92 / 127.7 kB, CSS 6.28 /
  7.885 kB gzipped).
- **Offline:** the service worker caches every API `GET` per user (NetworkFirst, 24 h), so new `GET` endpoints are
  cached with no worker change, and a non-GET is always network-only. Write controls are disabled offline through
  `useCanWrite()`.
- **Kroger data:** the probe's recordings in `apps/backend/test/fixtures/kroger` (gitignored, local only) hold milk
  searches only (10 product titles with brand and categories). Product records carry `organicClaimName`, `nonGmoClaimName`, `allergens` and
  `manufacturerDeclarations` ([deep dive](kroger-api-deep-dive.md)). T5's tag vocabulary is chosen so Phase 7 can
  match each tag against those fields.
- **Accessibility rules** (README "Accessibility"): every modal is `Dialog`, every control is named, every async
  result is announced through `useAnnouncer()` with failures in `ErrorBanner`, new colors go into
  `e2e/a11y/contrast.test.ts`, and `e2e/a11y/views.spec.ts` scans every view and modal state with no allowlist, plus
  the 24×24 target check.

## How the work is batched

Thirteen tasks in six batches. **Every task is its own branch and its own PR** into `main`. Tasks in a batch touch
mostly different files, so they can run at the same time. A batch starts once every PR in the previous one has
merged. Whichever PR in a batch merges second rebases onto `main` and resolves any conflict.

| Batch | Tasks (one PR each) | Needs |
|---|---|---|
| 1 — Groundwork | **T1** Due dates are calendar dates ∥ **T2** Item identity | Phase 1 |
| 2 — Models | **T3** Structured grocery lines ∥ **T4** Completion endpoints and repeating tasks ∥ **T5** Preference profile API | T3, T5: T2. T4: T1 |
| 3 — Features | **T6** Edit dialog and repeat control ∥ **T7** Purchase ledger ∥ **T8** Preferences screen | T6: T4. T7: T3, T4. T8: T5 |
| 4 — History | **T9** Purchase history screen ∥ **T10** Repeat suggestions ∥ **T13** Where you buy it | T9: T7. T10: T4, T5. T13: T3, T6, T7 |
| 5 — Cold start | **T11** Common items and pasted receipts | T9 |
| 6 — Close-out | **T12** Docs, roadmap, smoke spec | All |

Known overlaps: T3, T4 and T5 each add to `collections.ts` (new fields and collections, and their indexes in
`ensureIndexes`). T2 and T5 both add exports to `packages/shared/src/index.ts` (built differently: T5's are
subpath exports; see its Findings). T4 changes `useTodos.ts` and
`api.ts`, and T6 and T10 change both again. T6, T8, T9 and T10 all touch `App.tsx`; T8 and T9 both touch
`views.ts` and `Sidebar.tsx`. T7 and T10 each add an effect to T4's completion effects runner. T13 changes
`shopping-list.ts` after T3 and `TodoComposer.tsx` after T6, and changes `useTodos.ts` and `api.ts` beside T9 and
T10.

**Rules for every PR.** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm e2e` are green, and CI is green. A new
endpoint is added to the isolation suite. A new collection's indexes are in `ensureIndexes` and its test. A new
view, dialog or bar is a new state in the axe scan, gets a keyboard-only spec, and disables its writes offline.
New colors go into the contrast test. The bundle budget passes; raise it only with a reason written into this doc.
Keep the PR to its task. Anything found for a later task goes under Findings with that task's number. Anything
built differently from this doc is written into the doc in the same PR.

## Batch 1 — Groundwork

### T1 — Due dates are calendar dates
Fixes the live bug in the first decision. Nothing else changes.
- **Shared calendar helpers** (`packages/shared/src/calendar.ts`). Days are `"YYYY-MM-DD"` strings; the arithmetic is
  done on UTC dates internally:
  - `dueDay(iso)`: the first 10 characters.
  - `localDay(date = new Date())`: that moment's local calendar date.
  - `dayToIso(day)`: `${day}T00:00:00.000Z`.
  - `addDays(day, n)`, `addMonthsClamped(day, n, dayOfMonth)`, `weekdayOf(day)`, `mondayOf(day)`.
  - `daySchema` (a real `YYYY-MM-DD`) and `dueDateSchema` (a real day's UTC midnight, exactly as `dayToIso`
    writes it).
  - T4 builds recurrence on these.
- **`deriveDueGroup(todo, today = localDay())`** compares `dueDay(todo.dueDate)` with `today` as strings: before is
  overdue, equal is today, after is upcoming. It takes the day rather than a `Date`, so the board works it out once
  per render. The board's `today` comes from a `useToday` hook that changes at local midnight (and checks again
  when the page comes back into view), so an app left open overnight regroups without a reload.
- **`formatDueLabel`** formats `dueDay(value)`'s UTC midnight with `timeZone: "UTC"`, so the label and the grouping
  read the day the same way.
- **Composer** sends `dayToIso(dueDate)`. This is the same value as today, written so it doesn't depend on how
  `Date` parses date-only strings.
- **Backend:** the create and update request schemas take a due date only as `dueDateSchema`; anything else is a
  400. (Changed in review: the plan was to cut any datetime down to its UTC date, but that quietly stores the day
  before for a sender east of UTC who sends local midnight as an instant.) The response schema still takes any
  datetime, so a stored one with a time of day still lists and reads correctly through `dueDay`.
  `e2e/a11y/views.spec.ts` and `e2e/pwa/offline.spec.ts` build their due dates with `dayToIso`.
- `startOfWeekIso` in the frontend's `lib/date.ts` can call `localDay`. Its result doesn't change.
- **Tests:**
  - Shared: `deriveDueGroup` and the helpers under `America/Chicago`, `America/Los_Angeles` and
    `Pacific/Auckland`. Node applies a change to `process.env.TZ` at once, so one test file can loop over the
    zones.
  - Frontend: `formatDueLabel` under `America/Chicago` shows the stored date.
  - e2e: a context with `timezoneId: "America/Chicago"` creates a task due today, and it shows under Today with
    today's date. The page's clock is held at the start instant, so a run that crosses midnight doesn't flake.
  - Tests that set the zone use `vi.stubEnv("TZ", …)` and `vi.unstubAllEnvs()`: assigning an unset `TZ` back
    leaves the string `"undefined"`, which reads as UTC for the rest of the worker.

**Done when:** the tests pass; a task due today shows as today in every zone tested; no stored document is
rewritten.

### T2 — Item identity: `normalizeItem`, aliases, product types
Roadmap 4.0, minus the Claude fallback (see Decisions). Shared code and tests only; nothing calls it until T3.
- **`packages/shared/src/items.ts`:**
  - `normalizeItem(text): string` returns the ingredient a person would say: lowercase and singular, with no
    quantity, size, packaging, brand or preparation. `""` means "no item": a Groceries task titled "2 lbs" has none
    and makes no ledger event.
  - `splitBrand(text): { brand, rest }`: on a product title, the text before the last `®` or `™` is the brand
    ("Simple Truth Organic® …"). T11 uses it.
  - `ITEM_ALIASES`: a small exact-match table, such as `scallion` → `green onion`, `garbanzo bean` → `chickpea`,
    `capsicum` → `bell pepper`.
- **`normalizeItem` steps, in order** (each step has fixture lines):
  1. Unicode fractions (`½ ⅓ ¼ ¾ ⅔ ⅛`) become `1/2` and so on. Then NFKC, with the fraction slash U+2044 turned back
     into `/`. Lowercase. Drop `® ™ ©` and the brand before them.
  2. Remove parentheticals, everything after the first comma ("chicken thighs, diced"), and trailing "to taste",
     "for serving" and "optional".
  3. Remove the leading amount. Export `parseLeadingAmount` from `shopping-list.ts` rather than writing a second
     parser. Then remove a following unit or package word and "of" ("2 cans of beans"). Remove size tokens anywhere
     ("16 fl. oz.", "12 ct", "half gallon") and trailing package words ("bottle", "bag", "jar").
  4. Remove descriptors that never change which product you'd pick: fresh, large, medium, small, extra-large, jumbo,
     ripe, boneless, skinless, and organic (a quality tier, applied when an ingredient resolves to a product; see
     the roadmap's preference model). **Keep** words that change the product: ground, diced, crushed, shredded,
     frozen, canned, dried, smoked, whole, 2%, low-fat. "Diced tomatoes" (canned) and "tomatoes" (fresh) must stay
     different items.
  5. Singularize the last word only ("brussels sprouts" → `brussels sprout`). Regular rules plus exception lists:
     -oes words (tomatoes, potatoes), -ves words (leaves, halves), and words that don't change (oats, grits,
     hummus, asparagus, couscous, molasses, swiss, greens).
  6. Collapse whitespace, trim punctuation, then apply `ITEM_ALIASES`.
  7. Cut the result to `NORMALIZED_INGREDIENT_NAME_MAX_LENGTH`. NFKC can lengthen text a lot (one character can
     become 18), and generation's request limits assume this bound.
- **`packages/shared/src/product-types.ts`** (its own module, so the entry chunk doesn't carry it):
  - `PRODUCT_TYPES`: a list of `{ key, label }` shelf categories: pasta, rice, bread, tortilla, cereal, cracker,
    flour, cheese, milk, yogurt, butter, egg, chicken, beef, pork, turkey, seafood, tofu, produce, bean, sauce,
    snack, beverage, and so on. Fruits and vegetables are `produce`, so "prefers organic produce" is one rule.
  - `PRODUCT_TYPE_BY_ITEM`: a curated map from item key to type.
  - `productTypeKeyFor(itemKey)`: the exact item first, then its last word ("penne pasta" → `pasta`, "cheddar
    cheese" → `cheese`), else `null`. Phase 5 adds the Kroger `categories` fallback for unmapped items.
- **Fixtures** (`packages/shared/test/fixtures/item-lines.ts`), each line with its expected key:
  - Every seed ingredient name (30).
  - At least 60 hand-written recipe lines covering amounts, units, packaging, prep after a comma, parentheses,
    plurals, unicode fractions and aliases.
  - The 10 Kroger product titles from the probe's recordings in `apps/backend/test/fixtures/kroger` (gitignored),
    copied in with a comment naming their source. Brand and size must be gone, e.g. "Kroger® 2% Reduced Fat Milk Gallon" → `2% reduced fat milk`. The
    full expected-key table is reviewed in the PR.
  - Pairs that must match: "chicken thighs", "Chicken Thigh" and "2 lbs boneless chicken thighs, diced".
  - Pairs that must not: diced tomato and tomato, ground turkey and turkey, red onion and onion.
- **Tests:**
  - Every fixture line gives its expected key.
  - `normalizeItem` is idempotent: applying it to its own output returns the same key.
  - The output stays within its length cap for adversarial input ("İ", "ﷺ").
  - `productTypeKeyFor` gives its expected type for each fixture key.

**Done when:** the fixture tests pass and the expected-key table has been reviewed. No app behavior changes.

## Batch 2 — Models

### T3 — Structured grocery lines (roadmap 4d)
The cart builder's prerequisite and the ledger's join key. Generation keeps what it already computes.
- **Merge by item key.** `aggregateShoppingList` merges by `normalizeItem(ingredient.name)`. A name that normalizes
  to `""` keeps its trimmed, lowercased name as the key, so it never merges with other lines. (Built as
  `groceryItemKey(name)` in `items.ts`, the function T13 names; see Findings.) `ShoppingLine` replaces
  `normalizedName` with `itemKey` and also returns `quantity` (the merged `ScaledQuantity`) and `recipeIds`
  (`ShoppingSource` gains `recipeId`). Bulk detection uses item keys too. "Chicken thighs" in one recipe and
  "chicken thigh" in another now make one line.
- **The pending list's ignore and override choices are keyed by item key.** The preview and the server use the same
  function, so they agree. The request's field names (`excludedIngredientNames`,
  `ingredientQuantityOverrides[].name`) stay the same, so a page left open across the deploy still sends a request
  the server accepts. Their schema comments say they carry item keys.
- **Generation writes `shopping`** on every task it inserts or updates:
  ```ts
  shopping: {
    itemKey: string;          // "chicken thigh" (the global key; per-user merges apply in the ledger, T7)
    weekIso: string;          // the plan's Monday, "2026-11-23": weekOf's first 10 characters
    occurrenceKey: string;    // "week:2026-11-23:chicken thigh"
    quantity: { numeric: number; unit: string; packaged: boolean } | null;  // null for a mixed-unit line
    quantityText: string;     // what the note shows: the typed override, if there is one
    fromRecipeIds: ObjectId[];
  }
  ```
  - A typed override is parsed like a store quantity (`scaleStoreQuantity(override, 1)`).
  - The roadmap's `ingredient` field isn't stored: the task's title already holds the display name.
  - There is no store field: the store belongs to the item, not the line (see Decisions). It is looked up when it's
    used. The cart-builder spec's `shopping.bestStore` is dropped.
- **Occurrence keys have one builder each** in shared: `groceryOccurrenceKey(weekIso, itemKey)`,
  `taskOccurrenceKey(todoId)` and `manualOccurrenceKey(id)`. T7 and Phase 7 build their keys with these.
- **Regenerating** matches active `mealPlan` tasks by `shopping.itemKey`. A task stored without `shopping` is
  matched by `groceryItemKey(title)` (built that way: the plan said `normalizeItem(title)`; see Findings).
- **Editing the title of a task that has `shopping` removes `shopping`** (in `updateTodo`). The task is no longer the
  generated line, so the ledger keys it by task id (T7). Other edits keep it.
- `TodoDocument.shopping` is optional and nullable, and is not added to the API's `todoSchema` (see Decisions).
- **Tests:**
  - Shared: item-key merging (the two chicken lines become one, with the summed quantity and both recipe ids); a
    name that normalizes to `""`; bulk merging by key.
  - Backend: generation writes `shopping` on insert and on update; an override sets `quantityText` and the parsed
    quantity; a mixed-unit line has a `null` quantity; regenerating matches a task stored without `shopping`; a
    title edit removes `shopping`.
  - Frontend: the existing `ShoppingListPanel` tests pass with item keys, and ignoring a line still leaves it out of
    Generate.

**Done when:** the tests pass; a generated week's tasks carry `shopping`; the preview and the generated list still
agree line for line.

### T4 — Completion endpoints and repeating tasks (backend)
The API for repeating tasks, and the completion effects runner that T7 and T10 add to. The frontend switches to the
new endpoints in this PR. Nothing else changes for the user until T6 adds the repeat control.
- **Contract** (`todos.ts`):
  ```ts
  recurrenceRuleSchema = z.object({
    freq: z.enum(["daily", "weekly", "monthly"]),
    interval: z.number().int().min(1).max(99),
    byWeekday: z.array(weekdaySchema).min(1).max(7).nullable(),  // weekly only; null = the anchor's weekday
  });
  // On Todo: recurrence: (rule & { anchor: Day; slot: Day }) | null
  //   anchor: the date the series counts from. slot: this occurrence's date in the series. dueDate differs from
  //   slot after an "only this one" move.
  ```
  - `POST /todos` takes `recurrence: rule | null`. A repeating task needs a due date (400 "A repeating task needs a
    due date"). `anchor` and `slot` are set to the due day.
  - `PATCH /todos/:id` takes `recurrence: rule | null` (null stops the repeat; a different rule starts the series
    again from the due day, see Findings) and `dueDateScope: "this" | "series"`. `dueDateScope` is required when a request changes the due date of a repeating task, and is ignored
    otherwise. `"this"` moves `dueDate` only; `"series"` also sets `anchor` and `slot` to the new day. Setting a rule
    on a task with no due date, or clearing the due date of a repeating task (unless the same request stops the
    repeat), is a 400.
  - The PATCH schema loses `status` and becomes strict (see Decisions).
- **Endpoints:**
  - `POST /todos/:id/complete { today }` → `{ todo, nextOccurrence: Todo | null }`. T10 adds
    `recurrenceSuggestion`. Completing a task that is already complete returns its current state and runs nothing.
  - `POST /todos/:id/reopen` → `{ todo, removedOccurrenceId: string | null }`. Reopening an active task does nothing.
  - `today` is the client's `localDay()`. It is used only to skip missed occurrences. A value more than one day from
    the server's UTC date is replaced by the server's date.
- **Next date** (shared, `nextOccurrenceDay(recurrence, today)`): the first series date strictly after
  `max(slot, today)`.
  - daily: the anchor plus a multiple of `interval` days.
  - weekly: each of `byWeekday` (or the anchor's weekday) in weeks a multiple of `interval` from the anchor's week,
    on or after the anchor.
  - monthly: the anchor's day of the month every `interval` months, clamped to the month's last day. Jan 31 →
    Feb 28 → Mar 31; Feb 29 → Feb 28 in a non-leap year.
- **The next occurrence** copies `title`, `notes`, `bucketId`, `isFlagged` and the rule. Its `slot` and `dueDate`
  are the next date, `source` is `"manual"`, and its `priorityOrder` is set as `createTodo` sets it. It never
  copies `shopping`. Its `_id` is derived from the completed task's id (`derivedId(todoId, "next")`; generalize
  `seedId` into `lib/derived-id.ts`).
- **The effects runner** (`modules/todos/effects.ts`):
  - Complete: `findOneAndUpdate({ _id, userId, status: "active" }, { $set: { status: "completed", completedAt,
    updatedAt, effectsPendingSince: now } })`. No match means it's already complete or gone, so no effects run.
  - Reopen is the same with the statuses swapped.
  - `runEffects(todo)` makes the world match the task's *current* status. Every step is idempotent:
    - Completed and repeating: insert the next occurrence (a duplicate key means it's already there).
    - Active: delete the derived next occurrence if it is still active. A completed one stays; the series goes on
      from it. An edited one is deleted too: reopening means the completion was a mistake.
    - T7 adds the purchase signal, and T10 the completion-log row.
  - It then clears the marker with `{ _id, effectsPendingSince: <the value it ran for> }` in the filter, so it can't
    clear a newer transition's marker.
  - **Sweep:** every minute, tasks whose `effectsPendingSince` is older than a minute get `runEffects`. Because
    effects follow the current status, a complete and a reopen that both crash still end right. Index:
    `{ effectsPendingSince: 1 }`, partial on `$type: "date"`.
  - A deleted next occurrence ends the series. The sweep doesn't bring it back, because the completion's marker is
    already cleared.
- **`lib/sweep.ts`:** `startSweep(log, { name, run, intervalMs })` returns a stop function, with the same no-overlap
  and `unref` behavior as `startTodoPurgeSweep`. The purge moves onto it with no change in behavior, and
  `index.ts` starts and stops the effects sweep beside it.
- **Frontend (same PR):** `api.completeTodo` and `api.reopenTodo`. `useTodos.toggleComplete` sends `today`, adds
  `nextOccurrence` to the list, and removes `removedOccurrenceId`. The announcement names the next due date when
  there is one ("Water plants completed. Next one due Dec 1."). The e2e fixture `completeTodo` uses the endpoint.
- **Tests:**
  - Shared: a `nextOccurrenceDay` table covering each frequency, `interval > 1`, several weekdays, month-end
    clamping, leap years, completing early, late by three periods and on the day, and a moved occurrence
    (`dueDate` ≠ `slot`).
  - Routes:
    - Completing a repeating task creates exactly one next occurrence, also on a double request.
    - Complete, reopen, complete leaves exactly one next occurrence.
    - Reopening after the next occurrence was completed leaves that one alone.
    - The 400s above, `dueDateScope` both ways, and stopping the repeat.
    - A PATCH with `status` is a 400.
    - Completing and reopening another user's task is a 404 (isolation suite).
  - Crash: run only the transition, then the sweep: one next occurrence. Run it again: still one. The same for
    reopen.
  - The purge test still passes on `startSweep`.

**Done when:** the tests pass; completing and reopening work in the app as before; the API creates and schedules
repeating tasks.

### T5 — Preference profile (backend)
Roadmap 4c's data and API. T8 builds its screen. (Built as `@todo-app/shared/profile` and
`@todo-app/shared/describe-rule`, outside the package index; see Findings.)
- **Contract** (`packages/shared/src/profile.ts`):
  ```ts
  PRODUCT_TAGS = ["glutenFree", "organic", "nonGmo", "dairyFree", "vegan", "vegetarian", "nutFree", "kosher",
                  "lowSodium", "noSugarAdded"]  // each with a label ("labeled gluten-free"); closed, so Phase 7
                                                // can match each against Kroger's product fields
  qualityTierSchema = z.enum(["storeBrand", "nameBrand", "organic"]);
  productTypeRuleSchema = z.object({
    productTypeKey: z.string().min(1).max(60),         // "pasta", or "*" for every type
    require: z.array(tag).max(10),                     // "always": auto-applied
    preferTags: z.array(tag).max(10), preferBrands: z.array(brand).max(20),   // "prefer": rank boost
    avoidTags: z.array(tag).max(10),  avoidBrands: z.array(brand).max(20),    // "avoid": never auto-picked
    qualityTier: qualityTierSchema.nullable(),         // overrides the default for this type
  });
  profileSchema = z.object({
    productTypeRules: z.array(productTypeRuleSchema).max(100),
    defaultQualityTier: qualityTierSchema.nullable(),  // null: no preference (Phase 7 picks the cheapest)
    servingsDefault: z.number().int().min(1).max(20).nullable(),
    weeknightTimeBudgetMinutes: z.number().int().min(5).max(240).nullable(),
    likes: { ingredients: Weighted[], cuisines: Weighted[], proteins: Weighted[] },  // empty; Phase 6 writes them
    dislikes: Weighted[],
    updatedAt: z.string().datetime().nullable(),
  });
  ```
  - The roadmap's `qualityTier: { default }` becomes `defaultQualityTier`.
  - `krogerLocationId` waits for Phase 5's store picker.
  - `servingsDefault` and the time budget are stored now and first read by Phase 6's suggestion context.
- **Validation** (in shared, so the screen shows the same errors as the API):
  - One rule per `productTypeKey`.
  - A tag can't be both required or preferred and avoided.
  - A brand can't be both preferred and avoided (compared case-insensitively).
  - The `"*"` rule can't set `qualityTier`: `defaultQualityTier` is the one place for that.
  - A rule must set something.
  - Normalization: `productTypeKey` is `"*"` or `normalizeItem(text)` ("Pastas" → `pasta`). Brands are trimmed and
    deduplicated case-insensitively, and keep the case they were typed in.
- **Pure functions** (shared):
  - `describeRule(rule)` gives plain language: "Pasta: always gluten-free · prefer Barilla · never auto-pick
    Kraft". The screen shows it now, and Phase 6 puts it in the prompt.
  - `effectiveRule(profile, productTypeKey)` merges the `"*"` rule with the type's rule. Tag and brand lists are
    unions, and a type-level prefer removes the same brand or tag from `"*"`'s avoid list. `qualityTier` is the
    type's tier, else the default. Tests pin these semantics for Phases 6 and 7.
- **API** (`modules/profile`, collection `profiles`, index `userId` unique):
  - `GET /api/profile` returns the stored profile with defaults for missing fields, or all defaults when there is no
    document. It writes nothing (GET is exempt from the Origin check).
  - `PATCH /api/profile` upserts the given editable fields. Rules are replaced as a whole list. It returns the
    profile. `likes` and `dislikes` aren't writable.
  - A stored rule that fails the schema is left out and logged; it never fails the read.
- **Tests:** a round trip; the defaults with no document, and that GET wrote none; each validation error; the
  `effectiveRule` table; a malformed stored rule is skipped; isolation.

**Done when:** the tests pass; the API round-trips product-type rules and settings.

## Batch 3 — Features

### T6 — Edit dialog, repeat control, repeating badge (frontend)
- **Edit:**
  - Every task card (Priorities, a bucket, Due date) gets an Edit button named "Edit <title>".
  - It opens `TodoComposer` in an edit mode: the same form, prefilled, saving through `PATCH`.
  - Offline the dialog opens but Save is disabled, as the composer does now.
- **Repeat field** in the form:
  - A select: Doesn't repeat, Daily, Weekly, Every 2 weeks, Monthly, Custom.
  - Custom shows an interval number, a unit select, and, for weeks, a fieldset of weekday checkboxes with the legend
    "On these days".
  - Choosing a repeat with no due date sets the due date to today, and a line of text under the field says so.
  - "Doesn't repeat" on a repeating task stops it.
- **Scope question:** saving a changed due date on a repeating task shows, inside the dialog, a radio group "Change
  only this one" (default) or "Change this and later ones", which becomes `dueDateScope`. No other change asks.
- **Badge:** a repeating task's card shows a repeat icon (Solar, `aria-hidden`) and text such as "Weekly" or "Every 2
  weeks on Mon, Thu", so it never relies on color alone.
- **Delete:** deleting a repeating task ends the series, and the announcement says so ("Water plants deleted. It
  won't repeat.").
- **Tests:**
  - Unit: the dialog creates a weekly task; custom weekdays; the scope question shows only when the due date
    changes on a repeating task; edit sends only the changed fields; `buttonNames` covers the Edit buttons.
  - e2e:
    - Create a weekly task due today, complete it, and the next one shows under Upcoming with next week's date.
    - "Only this one" and "this and later ones" each give the right next date after completing.
    - A keyboard-only spec for create, edit, repeat and scope.
  - axe states: the edit dialog, Custom open, and the scope question showing.

**Done when:** the tests pass; a user can make, edit, move and stop a repeating task from the UI; the entry chunk
stays in budget. (The JS budget was raised to 130 kB in this task; see Findings.)

### T7 — Purchase ledger (backend)
Roadmap 4b, with the changes in Decisions. Completed Groceries tasks start counting when this merges. (Built with
tombstones for taken-back events and empty items kept in place of deleted ones; see Findings.)
- **Collections:**
  ```ts
  // purchaseEvents: one per purchase occurrence; authoritative, never pruned
  { userId, occurrenceKey,                // T3's builders: week:<weekIso>:<itemKey> | task:<todoId> | manual:<id>
    itemKey,                              // resolved through the user's itemSettings (mergeInto) when written
    baseItemKey,                          // the key before merges, so a changed merge can move it (Findings)
    rawText,                              // the text the key came from, so keys can be recomputed if T2 changes
    upc, brand, description: string | null,
    quantity: { numeric: number; unit: string } | null,
    signals: [{ source: "cartRunSent" | "taskCompleted" | "manualAdd"; ref: string; at: Date }],  // `at`: Findings
    strongestSource, at /* the first signal's time */, rev /* +1 per write */, updatedAt, projectedAt: Date | null }

  // purchaseItems: one per user per item; DERIVED from purchaseEvents
  { userId, itemKey, displayName, productTypeKey, totalPurchases, monthly: [{ month: "2026-11", count }],
    firstPurchasedAt, lastPurchasedAt, products: [{ upc, brand, description, count, lastAt }], seq, computedAt }

  // itemSettings: what the user has said about an item (T9 and T13 write them). One per user per item, including
  // items never bought.
  { userId, itemKey,
    store?: string | null,                // as typed ("Costco"); null: chose Kroger; missing: never said (Findings)
    mergeInto: string | null, displayName: string | null, productTypeKey: string | null, updatedAt }
  ```
  Indexes:
  - `purchaseEvents`: `(userId, occurrenceKey)` unique, `(userId, itemKey, at)`, `(userId, signals.ref)`,
    `(projectedAt)`, `(userId, baseItemKey)` (added; see Findings).
  - `purchaseItems`: `(userId, itemKey)` unique.
  - `itemSettings`: `(userId, itemKey)` unique.
- **Stores** (`packages/shared/src/stores.ts`):
  - `storeKey(name)` lowercases, removes apostrophes and punctuation, and collapses spaces ("Trader Joe's" →
    `trader joes`).
  - `KROGER_STORE_NAMES` lists Kroger and its other store names (King Soopers, Ralphs, Fred Meyer, …), all of which
    map to `kroger`. Phase 5 checks the list against the store names the Locations API returns.
  - `isKroger(name)`.
  - A store name that `isKroger` is saved as `null`.
- **Writing a signal** (`recordSignal`):
  - Resolve the key: `normalizeItem(rawText)` unless one is given, then the user's `mergeInto` (one hop; T9 collapses
    chains). An empty key writes nothing.
  - Compute the new event with a pure `applySignal(event | null, signal)`:
    - Add the signal if it isn't there.
    - Recompute `strongestSource` (cartRunSent > taskCompleted > manualAdd).
    - Fill `upc`, `brand`, `description` and `quantity` when missing or when the new source is stronger.
    - `at` is the earliest time.
  - Write with `{ _id, rev }` in the filter, or insert. A lost race (no match, or a duplicate key) reads again;
    retry up to 3 times.
  - Every write sets `projectedAt: null`, then calls `rebuildItem`.
- **Withdrawing** (`withdrawSignal(userId, source, ref)`): find the event holding that signal through the
  `signals.ref` index, remove the signal the same way, and delete the event if no signals are left. Then rebuild.
  (Built as a tombstone that the rebuild deletes; see Findings.)
- **`rebuildItem(userId, itemKey)`:**
  1. Read the item's `seq` (none if there is no item).
  2. Read the item's events with their `rev`.
  3. Compute the item with a pure `projectItem(events, override)`. The monthly buckets use each event's UTC month,
     limited to the last 24 months. `displayName` is the override's, else the newest event's `rawText`.
     `productTypeKey` is the override's, else `productTypeKeyFor`.
  4. Write only if `seq` is unchanged, and increment it. That is an upsert when there was no item (a duplicate key
     means someone else won), or a conditional delete when no events are left (built differently: the item is kept,
     empty; see Findings). If another write won, start again; try up to 3 times.
  5. Mark each event read as projected with `{ _id, rev: <the rev read> }` in the filter. An event changed since
     stays unprojected, for its own rebuild or the sweep.
- **Sweep** (`startSweep`, every 10 minutes and at startup): events with `projectedAt: null` and `updatedAt` older
  than a minute. Rebuild each distinct `(userId, itemKey)`.
- **Derived on read:**
  - `last30Count`: this month plus last month, pro-rated.
  - `stapleScore`: the sum of `count × 0.5^(ageMonths / 3)`.
  - `lapsed`: at least 4 purchases and none in 182 days.
  - `usualBrand`: the brand with the highest product count; ties go to the most recent.
  - The constants are named and exported. `topStaples(items, n)` is exported for Phase 5.
- **Hooks into T4's effects runner:**
  - Completed and in the Groceries bucket: `recordSignal` with `taskCompleted` and ref = the task id. The
    occurrence key is `shopping.occurrenceKey`, else `taskOccurrenceKey(id)`. The item key is `shopping.itemKey`,
    else the title's. `rawText` is the title, and the quantity comes from `shopping`.
  - Reopened: `withdrawSignal("taskCompleted", id)`.
  - Deleting a completed task or its bucket, or the 7-day purge, leaves the event in place: the purchase happened,
    and the history screen is where it's corrected. Moving a task in or out of Groceries after completion changes
    nothing.
- **API** (`/api/purchases`):
  - `GET /` → `{ items }` with the derived fields, by `stapleScore` (malformed documents skipped).
  - `GET /events?itemKey=` → that item's events, newest first, at most 200.
  - `POST /` → manual add `{ name, brand?, description?, quantity?, at? }` (`at` defaults to now, not in the
    future). It writes a `manual:<uuid>` event.
  - `DELETE /events/:id` → removes one event and all its signals.
  - `DELETE /items?itemKey=` → removes every event of that item.
- **API** (`/api/items`, the user's item settings; T9's and T13's screens use it):
  - `GET /` → every setting the user has saved.
  - `PATCH / { itemKey, store?, displayName?, productTypeKey?, mergeInto? }`:
    - Upserts the setting. `store` is trimmed, 1 to 60 characters or `null`, and a Kroger name is saved as `null`.
    - `mergeInto` re-keys the item's events to the target's key and writes the setting. Any setting that pointed at
      the merged item is repointed at the target, so chains stay one hop. The target keeps its own store, or takes
      the merged item's if it has none. Both items are rebuilt.
    - Merging an item into itself is a 400.
- **Tests:** the roadmap's three, plus the ones its design changes call for:
  - A synthetic `cartRunSent` signal then `taskCompleted` on the same key, and the reverse: `totalPurchases` goes up
    by 1 and the product is credited in both orders.
  - The same item in two weeks counts twice.
  - Crash between the event write and the rebuild, and between the rebuild and the marking: the sweep makes the item
    equal a from-scratch `projectItem`.
  - Two rebuilds interleaved (an injected pause between read and write): the result still equals a from-scratch
    `projectItem`.
  - Two tasks sharing a week key, both completed, count once. Reopening one keeps the event; reopening both deletes
    it.
  - A merge re-keys the events, and later signals land on the target. The target keeps its store, or takes the
    merged item's.
  - A store is saved trimmed, and any of `KROGER_STORE_NAMES` (in any case, with or without punctuation) is saved as
    `null`. A setting for an item never bought saves and lists.
  - The derived values: a weekly buyer outranks a monthly one, and `lapsed` and `last30Count` are right.
  - Isolation for every route.

**Done when:** the tests pass; completing a Groceries task in the app shows up in `GET /api/purchases`, and reopening
it takes it back out.

### T8 — Preferences screen (frontend)
- **View:** `preferences`, labeled "Preferences", with a Solar tuning icon in the nav. It is a `React.lazy` chunk
  with a fallback that the announcer reads once.
- **Shopping defaults:** a quality tier radio group (No preference, Store brand, Name brand, Organic), Default
  servings, and the Weeknight time budget in minutes. One Save button; "Preferences saved" is announced.
- **Product rules:**
  - Each rule is shown in plain language through `describeRule`, with Edit and Remove.
  - "Add a rule" opens a `Dialog` with:
    - The product type: a text input with a `datalist` of `PRODUCT_TYPES`, plus "All products".
    - Always: tag checkboxes, as a fieldset with a legend.
    - Prefer: tags, and brands as comma-separated text.
    - Avoid: the same.
    - Quality tier for this type, hidden for All products.
  - The shared validator's errors show inline, tied to their fields as `FormField` does.
- No "what Chexter has learned" section (Phase 6; see Decisions).
- Offline: shows the cached profile with every control disabled.
- **Tests:**
  - Unit: the rule dialog's validation messages; rules render in plain language.
  - e2e: add "Pasta: always gluten-free, avoid Kraft", reload, and it's there; edit it, remove it. A keyboard-only
    spec.
  - axe states: no rules, with rules, and the rule dialog with errors.

**Done when:** the roadmap's "the preferences screen round-trips product-type rules"; the tests pass; the screen is a
lazy chunk.

## Batch 4 — History and suggestions

### T9 — Purchase history screen (frontend)
- **View:** `purchases`, labeled "Purchase history", with a Solar bag or cart icon. It is a `React.lazy` chunk.
- **List:**
  - A search box filters by name, item key and brand.
  - Each row reads like "Chicken thighs — Bought 25× · last 2 weeks ago · usually Simple Truth", using
    `Intl.RelativeTimeFormat`, with the product type when known and "at Costco" when the item isn't bought at
    Kroger.
  - A lapsed item says "You used to buy this".
  - It is sorted by staple score, with a toggle for most recent.
- **Details dialog** for each item:
  - Its purchases (date; source "Groceries task", "Added by you" or later "Kroger cart"; brand), each with Remove.
  - Rename. A name that resolves to an existing item says "This will combine it with Green onion (12×)" before
    saving.
  - Product type (`PRODUCT_TYPES` or none).
  - Where you buy it: a text field suggesting the stores the user already uses (a `datalist`, with Kroger first). Left
    empty, it means Kroger. It saves through `PATCH /api/items`.
  - Remove item, with a confirmation inside the dialog.
- **Add a purchase:** name, brand (optional), and date (defaults to today; not in the future).
- **Empty state:** says what fills the history (completed Groceries tasks and what you add) and offers "Add a
  purchase". T11 adds its two cold-start options here.
- Offline: read-only.
- **Tests:**
  - Unit: row text for counts, recency, usual brand, store and lapsed; the merge warning.
  - e2e:
    - Generate a week's list, complete one Groceries task, and it shows "Bought 1×". Reopen it and it's gone.
    - Manual add.
    - Set "Costco" as where you buy an item, and the row says "at Costco". Clear it, and it doesn't.
    - Rename into an existing item merges them.
    - Remove an event and an item.
    - A keyboard-only spec.
  - axe states: empty, with items, the details dialog, the merge warning, and the add dialog.

**Done when:** the roadmap's "the ledger visibly accumulates from completed grocery tasks"; the tests pass; the screen
is a lazy chunk.

### T10 — Repeat suggestions
Roadmap 4a's "Make this repeat weekly?", always confirmed, never automatic.
- **Completion log:** `taskCompletions { userId, todoId, titleKey, completedAt }`.
  - Indexes: `(userId, todoId)` unique, `(userId, titleKey, completedAt)`, and a TTL of 180 days on `completedAt`.
    The pattern only needs recent history, and the purge deletes completed tasks themselves too soon to use them.
  - It is added to T4's effects: completing upserts the row and reopening deletes it, so an accidental tick doesn't
    count.
  - `titleKey` is `taskTitleKey(title)`: lowercase, trimmed, whitespace collapsed, trailing punctuation removed. It
    is not `normalizeItem`, because these are any tasks, not ingredients.
  - Tasks with `source: "mealPlan"` aren't logged.
- **Detection** (pure, `detectCadence(completedDays)`):
  - Take the last three completions of the title in the last 120 days. The two gaps, in days, must fit one
    cadence:
    - both 1: daily
    - both 6–8: weekly
    - both 13–15: every 2 weeks
    - both 27–33: monthly
  - It is not offered when the task already repeats, when an active repeating task has the same title key, or
    when the key is in the profile's `recurrenceDismissals`.
- **Response:** the complete endpoint adds `recurrenceSuggestion: { titleKey, freq, interval, nextDueDate } | null`.
  `nextDueDate` is the next series date anchored on this completion's day.
- **UI:** a suggestion bar in `main`, built like the update bar: 'You've done "Water plants" every week lately.
  Make it repeat weekly?' It has three buttons:
  - **Make it repeat** creates the next task through `POST /todos`, copying the title, notes, bucket and flag, with
    the due date and rule.
  - **Not now** closes the bar.
  - **Don't ask again** sends `POST /api/profile/recurrence-dismissals { titleKey }`, which adds the key to a list
    on the profile capped at 500.

  The bar is announced once, never takes focus, and its buttons are disabled offline.
- **Tests:**
  - Unit: the detection table.
  - Routes:
    - A third weekly completion returns a suggestion.
    - None is returned for a repeating task, a `mealPlan` task or a dismissed title.
    - Reopening removes the log row.
    - Isolation for the dismissal route.
  - e2e: `page.route` answers one complete request with a suggestion (non-GETs never go through the service
    worker, so the route sees it). The bar shows, and Make it repeat creates a repeating task through the real API.
    A keyboard-only spec. The bar is an axe state.

**Done when:** the tests pass; after three regular completions the app offers to repeat the task and does nothing
until the user accepts.

### T13 — Where you buy it: stores per item, not per recipe (added 2026-11-23)
The user's decision after review: where you buy something is remembered per item, and an item with no store is bought
at Kroger. This task takes the store off recipes and shows it wherever a grocery item appears. T7 already stores it
(`itemSettings.store`), and T9 sets it from Purchase history. Kroger is the default, so a Kroger item shows nothing.
- **Remove the recipe-level store:**
  - `ingredientSchema` and `ingredientInputSchema` lose `bestStore`.
  - The recipe form loses its "Best store" field, and the seed stops writing it.
  - `IngredientDocument.bestStore` becomes optional and is ignored on read. Stored values stay where they are and
    are not carried over (see Decisions).
  - `aggregateShoppingList` drops it (`ShoppingSourceIngredient.bestStore`, `ShoppingLine.bestStore`,
    `ingredientLine`), so a generated task's note is its quantity alone ("2 lbs"). Regenerating rewrites older notes.
- **A Groceries task's item key** comes from one shared function, `groceryItemKey(title)` (T3 added it in
  `items.ts`; T13 uses it):
  - It is `normalizeItem(title)`, or the trimmed, lowercased title when that is `""`. That is the key T3 merges by.
  - Then the user's `mergeInto` applies.
  - The server uses `shopping.itemKey` when the task has one, and the two always agree: a generated task's title is
    one of the names that made its key, and editing the title removes `shopping` (T3).
  - The frontend computes the key from the title, so the API's `Todo` needs no new field.
- **Set it on a Groceries task:**
  - The edit dialog (T6) shows "Where you buy it" for tasks in the Groceries bucket: a text field suggesting the
    stores already used, where empty means Kroger.
  - Saving writes the item's setting through `PATCH /api/items`, not the task. The help text says it applies to this
    item from now on, in every week's list.
- **Show it:**
  - Groceries task cards and the Shopping List panel's pending lines show a store label ("Costco", as text, not
    color alone) for items not bought at Kroger.
  - The labels read the settings live (`GET /api/items`, loaded with the app's data and cached offline like any
    `GET`), so changing a store updates every card at once.
  - The preview and the generated list still agree line for line.
- **Tests:**
  - Shared: `groceryItemKey` gives T3's merge key for every T2 fixture line; aggregation has no store.
  - Backend: a stored recipe with `bestStore` still lists, without it; generation notes have no store.
  - Frontend:
    - The store field shows only for Groceries tasks, and saving it sends `PATCH /api/items`, not a task update.
    - Cards and pending lines label a non-Kroger store.
    - "King Soopers" counts as Kroger: no label.
  - e2e:
    - Generate a week and set "Costco" on one Groceries task: its card shows "Costco", and so does the pending line
      for the same item.
    - Clear it, and the label is gone.
    - A keyboard-only spec.
  - axe states: the edit dialog for a Groceries task, and cards with a store label.

**Done when:** the tests pass; recipes no longer carry a store; every grocery item is bought at Kroger unless the user
set otherwise on the item, and the label shows wherever it isn't.

## Batch 5 — Cold start

### T11 — Common items and pasted receipts
The roadmap's cold start: a few minutes of setup gives a new account a useful staples list before weeks of
Groceries tasks have built one.
- **Where:** in the Purchase history empty state, and behind an "Add from a list" button any time.
- **Common items:**
  - A checklist of about 40 staples in shared `COMMON_ITEMS`, grouped (Dairy and eggs, Produce, Meat and fish,
    Pantry, Bakery), each with an optional brand field.
  - Save writes one `manualAdd` event per ticked item, dated now (see Decisions).
- **Paste a receipt:**
  - A textarea. `parseReceipt(text)` (shared, pure) splits it into lines and drops:
    - lines that are only prices, totals, tax, payment, change or savings;
    - dates and store headers.
  - From each line it takes:
    - a trailing price ("3.49", "$3.49", "3.49 F");
    - a leading quantity ("2 @ 1.99", "2 x");
    - the brand, through `splitBrand`.
  - The result is a row with the raw text, a name (`normalizeItem`), the brand and the quantity.
  - A preview table shows each row with an editable name, the brand, and an include checkbox. Store receipts are
    abbreviated ("KRO 2% MLK GAL"), and this is where the user fixes the name. The help text says that pasting the
    Kroger site's order details gives full product names.
- **API:** `POST /api/purchases/bulk { entries: [{ name, brand?, quantity?, rawText? }] }`, at most 200 entries. Each
  entry is a `manual:<uuid>` event, and each distinct item is rebuilt once.
- **Fixtures** (invented, not copied from a real receipt): a pasted online order, using the Kroger fixture titles
  plus hand-written ones, and an abbreviated paper receipt, each with its expected rows.
  - The paper receipt draws on the fixture products' `receiptDescription` field ("KROGER 2% RF MILK", "KRO VITAMIN
    D MILK", "SIMPLE TRUTH MILK"), which looks like the text Kroger prints on receipts. That is product data, not
    anyone's purchase.
  - Several products share one receipt text ("KROGER MILK" is four different products), so a receipt line alone
    can't name the product.
- **Tests:**
  - Unit: the `parseReceipt` fixtures; the bulk route, including its limit and isolation.
  - e2e:
    - Tick three common items, and the history shows three.
    - Paste a receipt, fix one name in the preview, save, and the rows appear.
    - A keyboard-only spec.
  - axe states: the checklist and the receipt preview.

**Done when:** the tests pass; a new account can seed its history from the checklist or a pasted order in one
sitting.

## Batch 6 — Close-out

### T12 — Docs, roadmap, smoke spec
- **README:**
  - "Current scope" names repeating tasks, purchase history and preferences.
  - A "Purchase history" section says what feeds the ledger (completed Groceries tasks and manual adds; cart runs
    from Phase 7), how corrections work, what the effects and projection sweeps repair, and that each item
    remembers where it's bought (Kroger unless set).
  - "Accessibility scan" lists the new states, and "Testing" names the new specs.
- **`e2e/smoke.spec.ts`** gains two steps: after generating the list, complete a Groceries task, and Purchase history
  shows it; and complete a weekly task, and the next one appears.
- **`v2-roadmap.md`:**
  - The Phase 4 status line: the done date, what landed, and the departures in Decisions.
  - The collections table gains `taskCompletions` and `itemSettings`, and `itemAliases` moves under Phase 6.
  - The Jobs paragraph names the Phase 4 sweeps.
  - Phase 6 gains the Claude item-key fallback and learned weights with their screen section.
- **This doc:** the status line, and each Findings item closed with the task that handled it.
- **Production check (recommended, doesn't block):** after T11 deploys, generate a real week, complete a few
  Groceries tasks and see them in Purchase history; set one real repeating task; save one real rule. Record the date
  here.

#### Production check record

Not run yet. When it is, record the date and each line's result:

| Line | Check | Result |
|---|---|---|
| 1 | Generate a real week, complete a few Groceries tasks, and they show in Purchase history | |
| 2 | Set one real repeating task; completing it makes the next one | |
| 3 | Save one real product-type rule; it's there after a reload | |

**Done when:** the docs say what the phase built and how it departed from the roadmap; CI is green.

### Deferred (don't build now)
- Claude-proposed item keys and the global `itemAliases` cache, and learned likes and dislikes with their screen
  section (Phase 6).
- `krogerLocationId` and the Kroger `categories` fallback for product types (Phase 5).
- The `jobs` collection with leases (Phase 5).
- The brand-swap prefer-rule offer (Phase 7, which didn't build it: see its
  [Deferred list](phase-7-tasks.md#deferred-or-ruled-out)).
- Product approvals and a thumbs up or down per product on Purchase history (Phase 7; see the
  [cart-builder spec](agent-shopping-spec.md)'s "Choosing the product"). They need the UPCs that cart sends bring.
  Phase 7 adds `products` to `itemSettings`. Nothing in Phase 4 depends on them, but T9's details dialog should
  leave room for a rating per product.
- `shopping` on the API's `Todo`.
- A script that recomputes stored item keys if `normalizeItem` changes (events keep `rawText`, so it can be written
  then).
- "Only this one" for fields other than the due date.
- Matching pasted receipt lines to products by `receiptDescription`, once Phase 5's price snapshots hold the store's
  products: it would give receipt entries a brand and UPC, where the text alone identifies one.
- A store control on the Shopping List panel's pending lines: the store is set on a Groceries task or in Purchase
  history. Also, a default-store setting: Kroger is everyone's default.
- Due-date reminders and notifications (roadmap "Other useful features").
- Added at close-out (T12), from the Findings:
  - A monthly repeat accepted from a suggestion on the 29th–31st runs on the clamped day from then on (Feb 28, then
    Mar 28), because `POST /todos` anchors a series on its due day (T10). The fix is an `anchor` on create.
  - `POST /api/purchases` answers 500 when its event was written but the item's rebuild failed, and a retry adds a
    second purchase (T11). The bulk route already answers 201 and leaves the rebuild to the sweep; the single add
    could do the same, or take a request id as the bulk route does.

## Findings

Each task adds its own section here ("From the … work (Tn, date)"), as in Phase 3: what it found for later tasks
(with their numbers), and where the build differs from this doc.

### From the due-date work (T1, 2026-11-23)

- **Built as planned.** `packages/shared/src/calendar.ts` has the helpers listed in T1, plus two that T4 needs:
  - `daySchema` accepts only a real calendar date ("2027-02-29" is refused).
  - The `Weekday` type counts Sunday as 0, as `Date.getDay` does. `weekdayOf` returns it.
  - The arithmetic helpers throw a `RangeError` on a string that isn't a calendar date.
- **Added:** the backend test `todos.routes.test.ts` "due dates" checks that create and update store UTC midnight
  and refuse any other form with a 400 (see T1's Backend bullet). The e2e spec is `e2e/due-dates.spec.ts`. It runs on both projects, and before the fix the
  shared and label tests fail in Chicago and Los Angeles.
- **Changed in review:** `e2e/pwa/offline.spec.ts` sent `now + 24h` as its due date, which the server now refuses.
  It sends `dayToIso(addDays(localDay(), 1))`. Also added in review: `useToday`, `dueDateSchema`, and the TZ
  stubbing in the zone tests (`date.test.ts` too, which had the same restore bug).
- **For every later e2e spec:** the e2e project can't import `@todo-app/shared` (the root package doesn't depend on
  it). Import from `packages/shared/src/<module>` by relative path, as `contrast.test.ts` and `views.spec.ts` do.
  **Closed:** `repeating.spec.ts`, `repeat-suggestions.spec.ts`, `pwa/offline.spec.ts` and the e2e fixtures import it
  that way.
- **Bundle (for T6, T8, T9):** the entry chunk was already 122.47 kB gzipped on `main`, not the 119.92 kB above; that
  number predates the Phase 3 UI polish (#47). T1 makes it 122.70 kB of 127.7 kB; with the review fixes and T2, `main` plus T1 is 122.93 kB, so about
  4.8 kB is left for the edit dialog and the normalizer, not 7.8 kB. CSS is 6.69 kB of 7.885 kB. **Closed by T6**,
  which raised the budget to 130.0 kB (T13 then to 132.0 kB); T8 and T9 load lazily.

### From the item identity work (T2, 2026-11-23)

- **Built as planned, with these additions:**
  - `splitBrand` also takes one of Kroger's own brands (`KROGER_OWN_BRANDS`: Kroger, Simple Truth, Simple Truth
    Organic, Private Selection, Heritage Farm) from the start of a title with no mark. One fixture title has no ®
    ("Kroger 1% Lowfat Chocolate Milk Half Gallon"), and receipts never have one ("SIMPLE TRUTH MILK"), which T11 needs.
  - The descriptors add "freshly" and "original" ("Philadelphia® Original Cream Cheese" is `cream cheese`). The
    trailing phrases add "for garnish" and "as needed".
  - A range's second number goes ("2-3 cloves garlic", "1 to 2 tbsp"), and so does every leading amount, not only
    the first ("2 3 eggs" is `egg`, which keeps the function idempotent). A number joined to a word ("7-grain", "2%")
    isn't an amount.
  - `ITEM_ALIASES` covers Kroger's milk names: "vitamin d whole milk" → `whole milk`, "2% milk" → `2% reduced fat
    milk`, "1% milk" → `1% lowfat milk`. So a recipe's "whole milk" and the Kroger product share one key.
  - Input past 960 UTF-16 units is cut before normalizing, so the work stays linear for any string. Real inputs are
    capped at 240.
  - Table lookups use own keys only: a task titled "constructor" is the item `constructor`, not `Object.prototype`'s.
- **Changed in review** (each case is now a fixture row):
  - `™` becomes `®` before NFKC, which would otherwise spell it "TM" ("Barilla™ Penne" was `barillatm penne`).
  - A mark that ends the title leaves the brand as the item: "Nutella®" is `nutella`, not `""`.
  - Sizes take ranges ("1-2 lbs chicken thighs"). A size where the amount goes, with or without a multiplier, counts
    as the amount, so its unit goes too ("12-oz bag frozen peas", "2 x 400g cans chickpeas"). Descriptors between
    the amount and the unit go first ("2 large cloves garlic").
  - Step 3 differs from the plan: a trailing package word goes only right after a size ("… 16 fl. oz. Bottle").
    "Water bottle", "tea bags" and "ice pack" keep theirs, so they don't merge with `water`, `tea` and `ice`.
  - Size words and descriptors also match their plurals, which keeps the function idempotent ("blueberry pints"
    was `blueberry pint` and then `blueberry`).
  - " & " is read as " and " ("salt & pepper"), and stray `)` and `]` are dropped. -ie and -che plurals that the
    rules cut short are listed (chilies, quiches, brioches, …), and "chilli" is an alias of `chili`.
  - `productTypeKeyFor` differs from the plan: after the exact item it tries the longest listed ending, not only the
    last word ("red bell pepper" → `bell pepper`). A bare `pepper` is now a spice ("1 tsp pepper"), and the
    vegetable peppers are listed by name. Also listed: chicken and turkey sausage, turkey bacon, `lemon juice` and
    `lime juice` (condiment), `dried chili` (spice).
- **The seed has 29 ingredient names, not 30.** All 29 are fixtures.
- **Product types:** 34 types (`PRODUCT_TYPES`, with a `ProductTypeKey` type).
  - The module is imported as `@todo-app/shared/product-types`, a subpath export. It isn't in the package index, and
    a test checks that.
  - An unmapped item gives `null`, as "tilapia fillet" does in the fixtures. Phase 5's categories fallback covers
    those.
  - For T5: every type key normalizes to itself, so a typed "Pastas" finds `pasta`. **Closed by T5**, which also maps
    each type's label to its key.
- **For T3:** `parseLeadingAmount` is now exported from `shopping-list.ts` (T3 moved it to `amounts.ts`). `normalizeItem` returns `""` for "2 lbs",
  "16 oz", "3" and "1 bunch". **Closed by T3**, whose `groceryItemKey` falls back to the trimmed, lowercased name.
- **Bundle (for T6 and T13):** the entry chunk is unchanged at 122.47 kB. `items.ts` holds only literals at module
  level and builds its patterns on first use, so the app drops the module until something calls it. Its own code is
  about 2.8 kB gzipped, and the entry chunk takes that on when T13 (or T6) first imports it. (T3's pending-list
  preview was first; see T3's Findings.) The product-type module
  is about 2.0 kB and loads with the lazy screens. **Closed by T3** (the normalizer) and T8 (the product types, in
  its lazy chunk).
- **Review:** the expected-key table is `packages/shared/test/fixtures/item-lines.ts`. Its 203 rows are listed in the
  PR.

### From the structured grocery lines work (T3, 2026-11-24)

- **Built as planned, with these additions:**
  - **`groceryItemKey(name)`** (`items.ts`) is the merge key: `normalizeItem(name)`, or the trimmed, lowercased name
    when that is `""`. It is the function T13 names, added now because T3 needs it in three places: merging,
    the preview's keys, and matching stored tasks. Regenerating matches a task stored without `shopping` by
    `groceryItemKey(title)` rather than the plan's `normalizeItem(title)`, so a task titled "2 lbs" still finds the
    line keyed "2 lbs". T13 adds only the user's `mergeInto` on top.
  - A regenerate that ignores an item deletes its active task by the same key (`shopping.itemKey`, else
    `groceryItemKey(title)`), where it used to compare lowercased titles.
  - **A task whose title the user edited (`shopping: null`) is left alone by regenerating**: it isn't matched to a
    line, updated, or deleted when its item is ignored. Only a task with no `shopping` field at all (generated
    before T3) is matched by `groceryItemKey(title)`. The line gets a new task beside it.
  - **The server keys the request's ignored and override names itself** (`groceryItemKey`, which is idempotent)
    instead of trusting the page's keys. A page whose normalizer is older or newer than the server's still matches.
  - **Regenerating keeps one task per line.** When more than one active generated task has a line's item key, the
    oldest is updated and the rest are deleted. Otherwise the extra kept its old amount and the item was bought twice.
  - **`shopping.quantity.numeric` is the amount the note shows**: whole packages rounded up, measures rounded to 2
    decimals, through the new exported `renderedAmount(quantity)` (which `renderQuantity` also uses). The plan
    didn't say whether it was this or the raw sum. With this choice the number always matches `quantityText`, and
    Phase 7 needs no rounding of its own ("1 bag" at 0.5 + 0.75 is stored as 2, not 1.25). A store quantity with
    no usable number ("1/0 lbs") stores `quantity: null`.
  - **A typed amount is stored only when it is one amount** (`parseTypedQuantity` in `shopping-list.ts`): a
    leading number or "a"/"an", a positive finite amount, a unit with no other amount in it, and a whole number for
    a packaged unit. It is stored as typed, not rounded. Anything else ("2 lbs + 8 oz", "none", "1/2 bag") stores
    `quantity: null`, so it goes to `needsReview` as a mixed-unit line does. The note shows the typed text either way.
  - **`shopping.weekIso` is the Monday of the request's `weekOf`** (`mondayOf`). The week picker allows any day,
    so `weekOf` isn't always a Monday.
  - **Preview and Generate read entries in one order**, `compareMealPlanEntries` (`meal-plans.ts`): week, day of
    the week in calendar order, then when added. Generate used to take them in the index's order (days sorted as
    text), and the preview in the order they were added, so the two could name a merged line by different spellings.
  - **Occurrence key builders** are in `packages/shared/src/occurrence-keys.ts`.
  - **`parseLeadingAmount` moved to `amounts.ts`** and is still exported from the package index. `shopping-list.ts`
    now imports `items.ts`, which imported `shopping-list.ts` for it; the move avoids the import cycle.
  - `normalizeIngredientName` is removed: nothing uses it.
  - A title edit sets `shopping` to `null` only when the title actually changes. A PATCH that sends the stored
    title again keeps it.
  - `ShoppingLine.recipeIds` lists each recipe once, in the order the recipes were met. A recipe planned twice
    appears once.
- **Known effects of the deploy:**
  - A page left open across the deploy sends its ignore and amount choices keyed by lowercased name. The server
    keys them again, so they still apply.
  - Two active generated tasks that a pre-T3 list made for two spellings of one item ("Chicken thighs" and
    "chicken thigh") are now one line. The next regenerate updates the older and deletes the newer.
- **For T7:** regenerating still matches active generated tasks from any week, as before. A task from last week
  that is still active is updated in place for the new week: its `shopping.weekIso` and `occurrenceKey` move to the
  new week. Its purchase is recorded when it's completed, so the event takes the week it was bought for. **Closed by
  T7**: a completion reads the task's `shopping.occurrenceKey` as it is then.
- **Bundle (for T6 and T13):** the pending-list preview now calls `normalizeItem`, so the normalizer is in the entry
  chunk from T3 on, not from T13 or T6. `main` was 122.93 kB; with T3 it is 125.30 kB of 127.7 kB (+2.37 kB). That
  leaves about 2.4 kB for T6's edit dialog and T13's labels. CSS is unchanged at 6.69 kB. **Closed by T6** (see its
  budget note).

### From the completion and repeating-task work (T4, 2026-11-24)

- **Built as planned, with these additions:**
  - **Shared:** `recurrence.ts` holds the rule schemas, `nextOccurrenceDay`, `sameRecurrenceRule`,
    `startRecurrence` and `dueDateScopeSchema`. `calendar.ts` gains `weekdaySchema` and `daysBetween`.
  - **Weeks run Monday to Sunday** for "weeks a multiple of `interval` from the anchor's week". The plan didn't say.
    A Sunday in `byWeekday` is the last day of its week.
  - **Changing the rule** (the plan didn't say): a PATCH with a different rule starts the series again from the
    task's due day (anchor and slot both become that day). Resending the same rule, with its weekdays in any order,
    changes nothing. `dueDateScope` is required only when the due day changes and the rule is kept; with a new rule
    or `recurrence: null` in the same request it is ignored.
  - Weekdays are stored sorted. A weekday listed twice, or weekdays on a daily or monthly rule, is a 400.
  - The 400 messages are "A repeating task needs a due date" and "Choose whether the new due date is for this task
    only or for this and later ones".
  - **The effects runner goes again when a transition lands while it runs** (changed from the plan). The plan's
    clear checks the mark only. A complete and a reopen of one task running at once could then end with the task
    active and its next occurrence still there: the complete's insert lands after the reopen's delete, and neither
    leaves a mark for the sweep. The clear now also matches the status the run acted on. A run whose clear doesn't
    match reads the task again and repeats its effects from the current status, up to 3 times. A test injects a
    reopen just before the complete's insert, and fails with a single pass.
  - A repeated complete answers with the next occurrence the first one made, so a retry still gives the client the
    next task. Nothing runs, unless the task's effects are still owed (changed from the plan's "runs nothing"): a
    repeated complete or reopen that finds the mark runs them, so a retry after a failed run gets its next
    occurrence at once instead of a minute later from the sweep.
  - **A failed effects run doesn't fail the request** (changed from the plan). The transition has already been
    written, so a 500 told the client the task was still active when it wasn't. The failure is logged and the mark
    left for a retry or the sweep, and the response is the transition with `nextOccurrence: null` (or
    `removedOccurrenceId: null`).
  - **The response follows the task as the effects last found it.** When a reopen lands while a complete's effects
    run, the complete answers with the task active and no next occurrence, which is what the server has.
  - **The next date also comes after the task's due day** (changed from the plan's `max(slot, today)`):
    `nextOccurrenceDay(recurrence, today, due)` counts from `max(slot, due, today)`. An occurrence moved "this" one
    later than the next series day and completed early would otherwise make a next occurrence due before it.
  - The sweep reads its batch ids ahead and reads each task again before running its effects, skipping one deleted
    or finished since. Inserting a next occurrence also checks the task still exists, and takes the occurrence back
    if it doesn't, so a task deleted mid-run leaves no orphan.
  - `todoSchema.recurrence` defaults to null when missing, so a list the service worker cached before the deploy
    still loads offline.
  - A stored rule that fails the schema makes no next occurrence, rather than failing every sweep. If the task's
    bucket is deleted while the next occurrence is written, the next occurrence goes with the bucket.
  - The effects sweep takes at most 500 tasks a pass and uses the server's UTC date as `today`.
  - `startSweep` passes each pass an `AbortSignal`, so the effects sweep stops between tasks at shutdown.
    `startReconcileSweep` keeps its own loop, which logs differently; only the purge moved, as planned.
  - `seedId` is now `derivedId` from `lib/derived-id.ts`, with the same ids.
  - Frontend: a next occurrence the list already has (a retried complete) replaces it rather than being added twice.
- **For T6:** `Todo.recurrence` carries the rule, `anchor` and `slot`, which the badge reads. Use
  `sameRecurrenceRule` to decide whether the dialog's repeat changed, and send `recurrence` only then: a changed rule
  re-anchors the series. The scope question only matters when the rule is unchanged. **Closed by T6.**
- **For T7 and T10:** add each step to both branches of `runEffects`. A run can repeat after a race, so each step
  must be idempotent and follow the task's status as `runEffects` passes it. **Closed by T7** (the purchase step) and
  **T10** (the completion log).
- **For T12:** the new test files are `apps/backend/test/todo-completion.test.ts`, `apps/backend/test/sweep.test.ts`
  and `packages/shared/test/recurrence.test.ts`. **Closed by T12** (README "Unit tests").
- **Bundle (for T6 and T13):** on top of T3, the entry chunk goes from 125.30 to 125.83 kB of 127.7 kB (+0.53 kB:
  the recurrence schemas now in `todoSchema`). That leaves about 1.9 kB for T6 and T13. CSS is unchanged at 6.69 kB.
  **Closed by T6** (see its budget note).

### From the preference profile work (T5, 2026-11-24)

- **Changed from the plan: the profile is a subpath export**, `@todo-app/shared/profile`, not in the package index.
  In the index it added 3.25 kB to the entry chunk with nothing on the frontend using it. Its zod schemas are built
  when the module loads, so the bundler keeps them, and the rule schema's normalization brings `normalizeItem` with
  them. As a subpath the entry chunk is unchanged: 122.93 kB on the T2 base, and 125.83 kB, as `main`, once rebased on
  T3 and T4.
- **`describeRule` is in `describe-rule.ts`**, also a subpath (`@todo-app/shared/describe-rule`), because it reads
  the `PRODUCT_TYPES` labels ("Eggs", "Fish and seafood"). A type that isn't listed shows as typed, capitalized
  ("Hot sauce"). `productTypeLabel` is exported with it.
- **Built as planned, with these additions:**
  - **Tag labels are short** ("gluten-free"), not the plan's "labeled gluten-free", because `describeRule`'s example
    reads them in a sentence ("always gluten-free"). The comment on `PRODUCT_TAGS` says each tag means the product's
    label says so.
  - `QUALITY_TIERS` carries the labels for T8's radio group (Store brand, Name brand, Organic). `describeRule` says
    "buy name brand". Required tags are joined with "and", preferred and avoided ones with "or".
  - **`effectiveRule` settles conflicts in both directions**, where the plan gave one: the type's rule wins because
    it is more specific. A tag or brand the type requires or prefers leaves the all-products avoid list, and one it
    avoids leaves the all-products require and prefer lists. The test table pins both.
  - A rule in a request may leave out its lists (they default to empty) and `qualityTier` (null). Repeated tags are
    dropped. A product type that names nothing ("3") or is longer than 60 characters once normalized is refused,
    with one message; the raw text has no length limit of its own (`normalizeItem` bounds the work).
  - **The product type normalizes to a listed type's key from its label too**, beyond the plan's `normalizeItem(text)`:
    "Fish and seafood" is `seafood`, not `fish and seafood`, so a rule typed from T8's datalist matches
    `productTypeKeyFor`. Eleven of the 34 labels didn't normalize to their key. Other text stays a type of the user's
    own ("Hot sauce" is `hot sauce`, "spaghetti" is `spaghetti`), which T9's per-item type override can assign.
  - `Weighted` is `{ key, weight }`, since the roadmap doesn't define it. Phase 6 can change it while nothing is
    stored.
  - The mapper also defaults a stored setting that fails its schema, and reports it, as it leaves out a bad rule.
    It leaves out a second stored rule for one type, too, and rules past the first 100. Stored rules that aren't a
    list and an invalid `updatedAt` are reported and defaulted. It checks each part on its own and never the whole
    profile, so no stored value can make the read a 500.
  - Two first saves at once make one profile: the upsert retries once if the unique index refuses it.
  - `PATCH` writes with `findOneAndUpdate` and returns the document that write left. An empty `PATCH` (`{}`) writes
    nothing: no profile is created and `updatedAt` doesn't move.
  - **Every route's 400 body changed:** `parseInput` sends `issues` as a list of `{ path, message }`, each path the
    full dotted path (`productTypeRules.1.avoidTags`; `""` for the whole body), not zod's `flatten()`, which kept only
    the top-level field. No client read the old shape.
- **For T8:**
  - Import the profile, its validator and `describeRule` from the subpaths inside the lazy Preferences chunk. That
    includes the API calls: a profile function in `lib/api.ts` would put the module back in the entry chunk.
  - The validator's messages are "Name a product type", "Gluten-free can't be both wanted and avoided", "Kraft can't
    be both preferred and avoided", "Set the quality tier for all products under Shopping defaults", "Choose at least
    one thing for this rule to do" and "There's already a rule for this product type".
  - Each message is on its field's path (`productTypeRules.<index>.<field>`). The "at least one thing" message is on
    the rule itself (`productTypeRules.<index>`). Run `updateProfileRequestSchema.safeParse` on the form to get them.
    The API's 400 gives the same paths and messages as `issues: [{ path, message }]`.
  - **Closed by T8.**
- **For T10:** `recurrenceDismissals` goes on the profile document and `profileSchema` then. `PATCH` stays strict, so
  the dismissals route is its own endpoint, as planned. Its frontend call needs nothing from the profile module.
  **Closed by T10.**
- **For T12:** the new test files are `packages/shared/test/profile.test.ts` and
  `apps/backend/test/profile.routes.test.ts`. **Closed by T12.**

### From the edit dialog and repeat work (T6, 2026-11-24)

- **Changed: the JS budget is raised from 127.7 to 130.0 kB** (`scripts/check-bundle-size.mts`, which says why).
  - T6 takes the entry chunk from 125.83 to 127.70 kB (+1.87 kB). That is the edit mode, the Repeat field with
    Custom and the scope question, the badge with its Solar icon (0.13 kB), and the focus fix below.
  - That passed by 0 bytes, which left nothing for T13's store labels.
  - Phase 4 decided the normalizer (T3, +2.37 kB) and the edit dialog belong in the entry chunk. The budget was set
    before either, so it moved with them. The review fixes below add 0.32 kB (128.02 kB), so T13 had about 2.0 kB,
    until T8 took 1.13 kB of it (see T8's findings).
  - The other way out was to make the composer, create and edit both, a lazy chunk. That goes against the decision,
    so it wasn't done.
- **Built as planned, with these additions:**
  - **The edit dialog is a second `TodoComposer` in App**, with a `todo` prop and `onUpdateTodo`. Editing never
    touches a new task's unsaved draft. Each opening fills the form in from the task, and an opening abandoned with
    Esc is forgotten.
  - **An edit sends only the fields that changed**, and one that changed nothing closes without a request. Title and
    notes are compared trimmed, as they are sent, so notes stored with spaces around them (or as `""`) don't count as
    changed. A changed rule (`sameRecurrenceRule`) sends `recurrence`. With the rule kept, a moved due date sends
    `dueDateScope`.
  - **The dialog follows the task as the store has it now**, not a copy taken when it opened. App passes the task
    from `todos` by id (the copy only if it was deleted meanwhile). A change while it's open (a save from an earlier
    opening landing, a refresh) carries into each field the user hasn't changed, and the save compares against the
    task as it is then. Comparing against the copy dropped a change back to the date the dialog opened with, after
    an earlier save had moved it.
  - **The scope question shows in the form** as soon as an active repeating task's due date differs from its own,
    with the rule unchanged. It doesn't wait for Save. It is a fieldset with the legend "This task repeats" and the
    plan's two radios. A completed occurrence doesn't ask: its move sends `dueDateScope: "this"`, since its series
    goes on from the next occurrence, and "series" would re-anchor only the completed one.
  - **Choosing Doesn't repeat takes back the due date a repeat set** (and its hint), but keeps one the user set.
  - **Custom chosen after a preset starts from that preset** ("Every 1 Months" after Monthly; `withChoice` in
    `lib/repeat.ts`), so saving without looking doesn't make a different repeat.
  - **A task in an archived bucket** (a flagged one still shows on Priorities) lists that bucket in the edit dialog
    as "Garden (archived)", so the select shows it and No bucket can take the task out.
  - **The form checks a repeat before sending it**: "A repeating task needs a due date" on Due date (the field was
    cleared after choosing a repeat), and "Enter a whole number from 1 to 99" on Custom's Every.
  - Custom has Every (a number) and Unit (Days, Weeks, Months). For weeks it adds "On these days", Monday first, with
    the meal plan's short day names (`mealPlanLabels.ts`). With no day ticked, the repeat falls on the due date's
    weekday.
  - `lib/repeat.ts` holds the field's presets (`draftOf`, `ruleOf`) and the badge text (`describeRepeat`: "Weekly",
    "Every 3 days", "Every 2 weeks on Mon, Thu"). The badge reuses `.meta-chip`.
  - Edit buttons stay enabled offline: they only open the dialog, and its Save changes is off.
    `offlineControls.test.tsx` allows them by name.
  - The save is announced as "Task Water plants saved".
  - Deleting an active repeating task adds ". It won't repeat." to the existing "Task … deleted". A completed one
    doesn't, since its series goes on from its next occurrence.
  - **Focus after an edit that moves the card:** a new due date can move the card to another Due date column, and a
    new bucket or no due date can take it out of the view. The Edit button that opened the dialog goes with it, so
    closing left focus on `<body>`, and WebKit's Tab then went nowhere (CI's Linux WebKit lost it elsewhere too).
    `Dialog` takes a `returnFocus` prop: it remembers what had focus when it opened, and on close, if that is gone,
    focuses what `returnFocus()` gives, right after its own `close()`, so the browser's focus return can't undo it.
    Any dialog can use it. The edit dialog's gives the task's Edit button where the card is now (`data-edit`), else
    the page's title. Two keyboard specs check it: the card moved to Upcoming, and the card moved out of its bucket.
  - A composer mounted already open sets itself up like any other opening.
- **For T13:** the store field goes in `TodoComposer`'s edit mode (`todo` is set, and the task is in the Groceries
  bucket). Its save is a separate `PATCH /api/items`, not part of `changesTo`. **Closed by T13.**
- **For T12:** the new specs are `e2e/repeating.spec.ts` and the keyboard spec "repeating task: create, edit,
  repeat and scope" and "edit dialog: a task moved out of the view" in `e2e/a11y/forms.spec.ts`. The new axe states are "edit dialog", "edit dialog with a custom
  repeat" and "edit dialog asking which occurrences move", and the cards scanned now include a repeat badge. The new
  unit test file is `apps/frontend/test/repeat.test.ts`. **Closed by T12.**

### From the purchase ledger work (T7, 2026-11-24)

- **Changed from the plan: a purchase taken back leaves a tombstone, not a deleted event.** Withdrawing the last
  signal, `DELETE /api/purchases/events/:id` and `DELETE /api/purchases/items` all set the event's `signals` to `[]`
  and leave it unprojected. The next rebuild of its item leaves it out of the counts and then deletes it, by
  `{ _id, rev }`. The plan deleted the event at once. A process that died before the rebuild then left the item
  counting a purchase that no longer existed, with no unprojected event for the sweep to find. Every read of
  purchases spreads in `livePurchaseEventsFilter` (`signals.0` exists). A signal that lands on a tombstone's
  occurrence brings it back as a new event.
- **Changed from the plan: an item with no purchases left is kept, empty, not deleted.** It stays with
  `totalPurchases: 0` and its history fields unset, and the list leaves it out. With a delete, a rebuild that read the
  item's events before they were taken back could insert the item again after the delete, and nothing would mark it
  for the sweep. A kept item's `seq` keeps counting, so that rebuild's write fails and it reads again. The history
  fields on `PurchaseItemDocument` are optional because of it.
- **Each signal carries its own `at`** (`{ source, ref, at }`), so withdrawing one works out the event's `at`
  (earliest) and `strongestSource` again from the signals left. The product fields stay as they were: they still
  describe what was bought.
- **Built as planned, with these additions:**
  - **Added: each event keeps its key before merges (`baseItemKey`), and a rebuild moves the events that the
    merges now count elsewhere.** `rebuildItem` reads the item's events and setting; each unprojected event whose
    `baseItemKey` resolves to another item moves there (`moveStrays`, a `rev` bump), and that item is rebuilt too.
    An event by its own key needs no extra lookup unless the item itself is merged. Only unprojected events are
    checked: every change to a merge marks the events it may move unprojected *before* the setting is saved. With
    only `itemKey` on the event, taking a merge back (`mergeInto: null`) or pointing it at another item couldn't
    find the purchases to move, and a process that died after the save left them projected under the old key,
    where the sweep never looked. A signal that read the key before a merge was saved, and wrote its event under
    the old key after, is moved the same way by its own rebuild or the sweep.
  - **A merge change** (`PATCH /api/items { mergeInto }`: saved, pointed elsewhere or taken back) marks unprojected
    the events under the item and those whose `baseItemKey` is the item, wherever they are, saves the setting,
    repoints settings that pointed at the item (one hop), gives the target the item's store if the target never
    had one, then rebuilds every item those events were under. A process that dies anywhere after the marking
    leaves the rest to the sweep.
  - **A merge can't come back to the item**: merging into an item that is itself merged goes to that item's target,
    and is a 400 when that target is the item being merged ("An item can't be combined with itself"). Two merges
    the opposite ways saved at once would both pass that check, so after saving, a merge resolves its target
    again; if that now comes back to the item, it puts its previous `mergeInto` back and is a 400 ("That item was
    just combined with this one"). At least one of the two sees the other.
  - **`resolveItemKey` follows a chain of merges** (up to 4 hops, stopping before an item it has seen), not one hop.
    Saves keep merges one hop, but a save that died between writing its merge and repointing the items merged into
    it leaves a two-hop chain, and following it still counts those items' purchases at the end of the chain.
  - **Changed from the plan: a store the user set to Kroger is kept apart from one never set.** `store: null` is
    stored when the user chose Kroger; the field is left missing when they never said. The API shows both as
    `null`. A merge gives the target the merged item's store only when the target's `store` is missing, so a target
    the user set to Kroger keeps Kroger.
  - **Changing an item's name or product type** (`displayName`, `productTypeKey`) marks its events unprojected (a
    `rev` bump), then rebuilds it, so the change reaches the item's history even if the process dies first.
  - **A product type sent to `PATCH /api/items` is normalized as a product rule's is** (`normalizeProductTypeKey`,
    server-side: "Fish and seafood" is `seafood`). Text that names no type, or `"*"`, is a 400 "Name a product type".
    The normalizer stays out of `item-settings.ts` so that module doesn't bring `normalizeItem` and `PRODUCT_TYPES`
    with it.
  - **A Groceries task with no `shopping` is keyed by `groceryItemKey(title)`**, not `normalizeItem(title)`, the key
    T13 uses for its store labels. A task titled "2 lbs" counts as the item `2 lbs`, as generation already keys such
    a line. A manual add still uses `normalizeItem(name)`, and a name that names no item is a 400 ("Name an item, not
    only an amount").
  - The Groceries check reads the task's bucket when the effects run: the bucket must be the user's system
    Groceries bucket.
  - `KROGER_STORE_NAMES` lists Kroger, Kroger Marketplace, King Soopers, Ralphs, Fred Meyer, Fry's (and Food and
    Drug, Marketplace), Smith's (and Food and Drug), QFC (and Quality Food Centers), Dillons, Baker's, Gerbes,
    Jay C, Mariano's, Pick 'n Save and Ruler Foods. Harris Teeter is left out: it is Kroger's, but it has its own
    site and cart. So are the banners generic enough for another store to share (City Market, Metro Market,
    Pay Less, Food 4 Less, Foods Co): a store typed that way would be saved as Kroger with no way to keep the name.
    Someone shopping at those types "Kroger" or leaves the store empty. `isKroger` also ignores spaces ("JayC",
    "PicknSave"). Phase 5 checks the list against the Locations API, and can map those banners by store id.
  - **Contracts:** `stores.ts` is in the package index (plain functions). The purchase and item-setting schemas are
    subpath exports, `@todo-app/shared/purchases` and `@todo-app/shared/item-settings`, as T5's are, so the entry
    chunk carries neither until a screen imports one.
  - **API shapes:** `GET /api/items` returns `{ settings }`. An event in `GET /api/purchases/events` has `sources`
    (the kinds of signal on it, strongest first) and `strongestSource`, not the raw signals. `POST /api/purchases`
    answers 201 with the event. An item has `last30Count` (rounded to 2 places), `stapleScore` (3 places), `lapsed`
    and `usualBrand` beside its stored history. A delete answers 404 when there was nothing to delete.
  - **`at` on a manual add may be up to a day ahead of the server's clock** (`PURCHASE_FUTURE_TOLERANCE_MS`): "today"
    picked in a zone east of UTC is ahead of the server. Later is a 400 "A purchase can't be in the future".
  - A product's identity is its UPC, else its brand and description, case aside. An item keeps its 50 most bought
    products.
  - `usualBrand` sums each brand's products, case aside, and shows the latest spelling.
  - `rebuildItem` that loses its race three times returns without writing. The events it read stay unprojected,
    for the next rebuild or the sweep. `recordSignal` and `withdrawSignal` throw after three lost races, which
    leaves the task's effects mark for the effects sweep.
  - The projection sweep takes at most 500 items a pass, those waiting longest first (grouped from their
    unprojected events), and stops between items at shutdown. It reads items, not events, so one item with more
    than 500 waiting events, or one whose rebuild keeps failing, can't keep the others out of the pass.
  - **A completion whose purchase step fails still answers with its next occurrence.** The occurrence step runs
    first and its insert stays, so `POST /complete` looks the next occurrence up whenever the task is completed, not
    only when the effects finished.
  - `PRODUCT_TYPE_KEY_MAX_LENGTH` moved to `product-type-key.ts`, a module with no imports, so
    `item-settings.ts` shares it with `profile.ts` (which re-exports it) without bringing in `profile.ts`.
  - A rebuild of an item with no purchases still writes the empty item and bumps its `seq`. The bump is what stops
    an older rebuild, which read a live event, from writing after it.
- **For T9:**
  - Rows read `GET /api/purchases` (sorted by `stapleScore`). The store comes from `GET /api/items`, by item key.
  - The details dialog's source label comes from the event's `strongestSource`. Remove is
    `DELETE /api/purchases/events/:id`, and Remove item is `DELETE /api/purchases/items?itemKey=`; the item's
    settings stay.
  - Rename is `displayName`; renaming into an existing item is `mergeInto`. A 400 from `PATCH /api/items` has the
    same `issues: [{ path, message }]` as other routes.
  - Undoing a merge is `mergeInto: null`: the item's purchases move back to it. Sending another `mergeInto` moves
    them on to that item.
  - Add a purchase sends the chosen day as `dayToIso(day)`, or leaves `at` out for now.
  - **Closed by T9**, which sends an earlier day as local noon rather than its UTC midnight.
- **For T11:** `recordSignal` rebuilds the item after every event. The bulk route should write its events, then
  rebuild each distinct item once. **Closed by T11.**
- **For T13:**
  - `isKroger` and `storeKey` are in the package index.
  - `PATCH /api/items` writes the key it is given. Resolve the user's `mergeInto` first (from `GET /api/items`), as
    the labels do, or the store lands on the merged key.
  - Importing `@todo-app/shared/item-settings` into `api.ts` puts its schemas in the entry chunk.
  - **Closed by T13** (`followMerges`, and 0.21 kB of schemas in the entry chunk).
- **For T10:** the effects runner's two branches each run the purchase step after the occurrence step. Add the
  completion-log step beside it. **Closed by T10.**
- **For Phase 7:** a cart line records `recordSignal({ source: "cartRunSent", ref: <line id>, occurrenceKey:
  groceryOccurrenceKey(weekIso, shopping.itemKey), itemKey: shopping.itemKey, rawText, upc, brand, description,
  quantity })`. It lands on the same event as the week's Groceries task. **Carried to Phase 7** (roadmap Phase 7,
  step 5). **Closed by Phase 7's T5.**
- **For T12:** the new test files are `packages/shared/test/stores.test.ts`,
  `apps/backend/test/purchases.ledger.test.ts` and `apps/backend/test/purchases.routes.test.ts`. **Closed by T12.**
- **Bundle:** unchanged at 125.83 kB of 127.7 kB. Nothing in the frontend imports the new modules yet.

### From the preferences screen work (T8, 2026-11-24)

- **Built as planned, with these additions:**
  - **`PreferencesView` is the app's first lazy chunk** (6.06 kB gzipped). It holds the profile module, the
    validator, `describeRule`, `PRODUCT_TYPES` and the rule dialog (`RuleDialog.tsx`, imported only by the
    screen).
    - The profile API calls are in `lib/profileApi.ts`, which only the screen imports. `lib/api.ts` now exports
      `request` for it.
    - App loads the screen through `LazyScreen.tsx`: `lazyScreen(load)` wraps `React.lazy`, and `ScreenLoader` is an
      error boundary around its `Suspense`. If the code can't be fetched, the failure is logged and reported to the
      banner, and the screen says "This screen couldn't load." with Try again. `React.lazy` keeps a failed load for
      the session, so the loader drops it at once: Try again, or coming back to the screen, fetches the code again.
    - The fallback is `LoadingNote` ("Loading preferences…"), announced once each time it shows. Coming back to the
      screen while it still loads announces it again.
    - The worker precaches every built `.js`, so the chunk opens offline.
  - **The entry chunk grows 1.13 kB** (128.02 to 129.15 kB of 130.0, on `main` with T6 and T7), though nothing of
    the profile is in it. That is the nav item and its Solar `TuningIcon`, the lazy route, `ScreenLoader` with its
    error boundary and Try again, and the fallback. Most of it is Vite's dynamic-import preload helper, which comes
    with the first lazy chunk; T9's screen won't pay for it again. (Built on T5 alone it was 125.83 to 126.97 kB.)
  - **That leaves 0.85 kB in the JS budget**, not the 2.0 kB T6 left for T13. T9 adds a nav item and a lazy route to
    the entry chunk; T13's store labels go in it too. Expect T13 to need either a lazy split or another look at the
    budget. **Closed by T13**, which raised the budget to 132.0 kB.
  - **Saves run one at a time, each built on the last.** A save is a function of the profile as the last save left
    it, queued behind any save still running. Two quick removes each remove from the other's result, so a rule
    taken out first can't come back. Rules are found by their type, not their place in the list (`withRule` in
    `RuleDialog.tsx`), so an edit saved after a remove lands on the rule it edits.
  - **The rule dialog checks the whole list as it would be saved** with `updateProfileRequestSchema.safeParse`.
    - Each message lands on the field it names: Product type; the Always, Prefer and Avoid fieldsets (each a
      focusable fieldset with its message tied to it); Brands to prefer and Brands to avoid; Quality tier.
    - "Choose at least one thing for this rule to do" shows above the tag groups, and so does a problem with the
      whole list: at 100 rules, "You can have up to 100 rules. Remove one to add another." (the schema's message,
      so the API gives it too). No problem is dropped, so Save rule never does nothing.
    - "There's already a rule for this product type" goes on Product type when the other rule has this rule's type,
      whichever index the validator reports it on. A problem with another stored rule is named instead: "The rule
      for Rice needs fixing first: …".
  - **Each opening of the rule dialog is its own instance** (`key` by opening), built from the rule it edits, so
    nothing carries over from an earlier one. Its close only closes that opening, so a save still running from an
    earlier one can't close a later one, and each opening has its own saving state.
  - Product type is a text input with a `datalist` of "All products" and every `PRODUCT_TYPES` label. "All
    products" (or `*`) is sent as `"*"`. Anything else is sent as typed, and the API normalizes it. Editing shows
    the type's label.
  - Brands are typed comma-separated. The validator drops case-insensitive repeats.
  - The defaults form checks Default servings and the time budget with `updateProfileRequestSchema.safeParse`, as
    the rule dialog does. The ranges (`SERVINGS_MIN`/`MAX`, `TIME_BUDGET_MIN_MINUTES`/`MAX_MINUTES`) and the "Enter a
    whole number…" messages are now in `profile.ts`, so the screen's `min`/`max`, its messages and the API's 400
    agree. An empty field saves as null; text the number field can't read ("4a", `validity.badInput`) is refused,
    not saved as null.
  - **A profile that couldn't load loads again** when the connection comes back (`onReconnect`), or on Try again.
  - Announcements: "Preferences saved", "Rule for Pasta saved" and "Rule for Pasta removed". After a removal,
    focus goes to Add a rule.
  - Rule buttons are named "Edit the rule for Pasta" and "Remove the rule for Pasta".
  - Offline, the defaults form is one disabled fieldset, and Add a rule, Edit and Remove are disabled. The
    dialog's Save rule is off too.
  - The screen's CSS is new `pref-` rules at the end of `styles.css`, not T6's `.choice-row`: T6 and T8 were built
    side by side. T12 can fold the two together. **Closed by T12:** the two rules were the same, so `pref-choices`
    is gone and both screens use `.choice-row`.
- **For T9:** use the same pattern: a `lazyScreen` in App shown through `ScreenLoader`, and its API calls in their
  own module through `request`. `@todo-app/shared/product-types` is already in the Preferences chunk;
  Rollup will put it in a shared chunk once both screens import it. **Closed by T9.**
- **For T12:**
  - The new specs are `e2e/preferences.spec.ts` and the keyboard spec "preferences: shopping defaults and a
    product rule" in `e2e/a11y/forms.spec.ts`.
  - The new axe states are "preferences with no rules", "rule dialog with errors" and "preferences with rules".
  - The new unit test files are `apps/frontend/test/PreferencesView.test.tsx` and
    `apps/frontend/test/LazyScreen.test.tsx`.
  - **Closed by T12.**

### From the where-you-buy-it work (T13, 2026-11-25)

- **Changed: the JS budget is raised from 130.0 to 132.0 kB** (`scripts/check-bundle-size.mts`, which says why).
  - T13 takes the entry chunk from 129.15 to 130.46 kB (+1.31 kB). That is the item settings loaded with the tasks
    (their schemas from `@todo-app/shared/item-settings` are 0.21 kB of it), the store lookup with `isKroger`, the
    labels, and the edit dialog's field.
  - None of it can be lazy: the labels show on first load and offline, and the edit dialog is in the entry chunk by
    Phase 4's decision. That leaves 1.54 kB for T9's nav item and lazy route and T10's suggestion bar.
- **Built as planned, with these additions:**
  - **The label reads "At Costco"**, not the plan's bare "Costco", so it says what the name is. It is a `.meta-chip`
    (`StoreLabel` in `TodoCardParts.tsx`), on cards in a bucket view, Priorities and Due date, and on pending lines.
  - **The store lookup is `lib/itemStores.ts`.** `itemStores(settings)` gives `keyOf(name)` (`groceryItemKey`,
    then the user's merges), `storeOf(name)` (null for Kroger by any of its names, so a stored "King Soopers" shows
    nothing), `storeOfKey(itemKey)` for a pending line, which already carries its key, and `stores`, the field's
    suggestions: Kroger, then each store set once (by `storeKey`), A to Z.
  - **The merge walk moved to shared `item-merges.ts`** (`MAX_MERGE_HOPS`, `mergeTargetOf`, `walkMerges`,
    `followMerges`), so the client saves a store under the same key the server counts purchases under. `walkMerges`
    is a generator: the server's `resolveItemKey` sends it each setting from the database, `followMerges` from
    memory. **What counts as no store is shared `savedStore`** (trimmed; empty or Kroger by any name is null), which
    `storeNameSchema` saves by and the edit dialog compares by.
  - **`useTodos` loads `GET /api/items` with the buckets and tasks** and holds the settings. If that one request
    fails (offline before the worker has cached it), the failure is logged, the tasks still show, and the labels
    keep what they had. A refresh that brings the same settings keeps the array, so the lookup and the boards'
    labels aren't rebuilt. It exposes `itemStores`, `storeOfTodo(todo)` (only a task in the system Groceries bucket)
    and `setItemStore(name, store)`. The labels are props (`storeOfTodo` on the three boards, `storeOf` through
    `MealPlanningView` to the panel), not a context, which would have re-indented all of App's `main`.
  - **The field follows the Bucket select**: it shows in the edit dialog whenever the bucket chosen is Groceries,
    so moving a task into Groceries asks too. It isn't in the create dialog.
  - **A store the user changed is saved for the item the title names once saved**, after the task's own changes: a
    failed task save sends no store, and a failed store save keeps the dialog open (a retry sends only the store).
    Empty, or Kroger by any name, is null. Nothing is sent when the field is as it was filled in (even if the title
    now names another item, so a rename can't copy one item's store onto another), or when it equals the item's
    current store (King Soopers for a Kroger item). Like the other fields, an untouched store field follows the
    saved task's item when the task or the item settings change while the dialog is open. It is announced as "Milk:
    bought at Costco from now on".
  - `ShoppingLine.detail` is removed with `bestStore` and `ingredientLine`: it was `display` plus the store. A
    generated task's note is `override || line.display`.
  - A page open across the deploy that still sends `bestStore` on a recipe is accepted: `ingredientInputSchema`
    isn't strict, so the field is dropped and not stored. Saving a recipe's ingredients writes them again without
    it; any other edit keeps the stored values.
  - **Changed: the API still sends `bestStore: null` on each ingredient** (`ingredientSchema` has
    `bestStore: z.null().optional()`), with a stored value left in the database, unread. A page loaded before T13
    requires the field (nullable, not optional), so without it that page couldn't read any recipe, and the recipe
    library and meal plan showed an error until a reload.
  - **Fixed, found by the new axe state:** a selected sidebar bucket's task count was `--muted` on `--accent`
    (3.67:1). It is `--ink` there now, which the contrast test already allows on `--accent`. No earlier state
    scanned a selected bucket with tasks in the desktop layout.
- **For T9:**
  - Remove `bestStore` from `ingredientSchema` and the recipe mapper (and the `toBeNull` checks in
    `recipes.routes.test.ts`): once T13 has been live a deploy, no page from before it is still open.
  - `api.listItemSettings` and `api.updateItemSetting` are in `lib/api.ts`, so the item-settings schemas are
    already in the entry chunk; the Purchase history chunk can import them at no extra cost.
  - Use `itemStores(settings).stores` for the store field's `datalist`, and `keyOf` for the key a store is saved
    under.
  - The labels read `useTodos`' copy of the settings. A rename, merge or store change made in Purchase history must
    reach it (refresh, or pass the saved setting back), or the cards keep the old store until the next load.
  - **Closed by T9** (`bestStore` removed; every settings save reloads `useTodos`' settings).
- **For T12:**
  - The new test files are `apps/frontend/test/itemStores.test.ts`, `apps/frontend/test/storeLabels.test.tsx` and
    `e2e/stores.spec.ts`. The new keyboard spec is "edit dialog: where you buy a Groceries item" in
    `e2e/a11y/forms.spec.ts`. The new axe states are "edit dialog for a Groceries task", "groceries cards with a
    store label" and "pending list with a store label".
  - `prd-spec.md` and `deals-meal-ideas-plan.md` still describe the recipe's `bestStore`.
  - **Closed by T12:** the README names the files and states, and both older specs now say `bestStore` was removed.

### From the purchase history work (T9, 2026-11-25)

- **Designed with a clickable prototype first** (list rows, details and add dialogs, every state), approved by the
  user before any app code. Of three directions (a list with a details dialog, cards with 12 months of bars, a split
  view), the list won: it fits the most items per screen, reads the same on phone and desk, and keeps the planned
  details dialog. The prototype lives in `apps/frontend/prototypes/` and isn't committed (`.gitignore` keeps only the
  shared `_shell`); eslint and prettier skip that folder.
- **Built as planned, with these decisions:**
  - **Nav:** "Purchase history", between Meal planning and Preferences, with Solar's `CartCheckIcon`. `history` was
    too close to Due date's alarm clock; there will be no Kroger cart view to want the cart (the user's call).
  - **Changed: the row says "most recently 2 weeks ago", not "last 2 weeks ago".** `Intl.RelativeTimeFormat` with
    `numeric: "auto"` gives "last week" and "yesterday", so "last" made "last last week". The full row: "Bought 25×
    · most recently 2 weeks ago · usually Simple Truth · **at Costco**". The store is bold in the sentence (not T13's
    chip); the product type is a `.slot-tag` beside the name; a lapsed item has a dashed "You used to buy this" pill.
    No monthly bars anywhere.
  - **Sort** is a two-option radio pill, "Staples first" (the API's order) and "Most recent". **Search** is client-side
    over the name, the item key and the brands; the count ("1 item", "3 of 11 items") is read out once typing pauses
    (700 ms), not on every key.
  - **Loading keeps the page's frame:** the toolbar (search, sort and Add usable; the count says "Loading items…") and
    the list's card with 8 placeholder rows, each a real row's height, so nothing moves when the items arrive. The bars
    pulse by color, not opacity (off under `prefers-reduced-motion`).
  - **The details dialog** saves name, product type and store together with one Save, sending only what changed
    (nothing changed: it closes with no request). Each purchase's Remove acts at once; removing the last one removes
    the item, closes the dialog and puts focus on the next row. Remove item asks inside the dialog ("Remove X and its N
    purchases? This can't be undone."), with focus on Keep it.
  - **Combine:** a name whose key (`itemStores.keyOf`, merges followed) is another listed item shows "This will
    combine it with Hot sauce (4×). Its purchases will count there from now on.", disables type and store, and Save
    becomes "Combine and save". A name with a new key only sets `displayName`.
  - **Added: a combine saves the merge, then the target's current name as its `displayName`.** An item with no
    name of its own shows its newest purchase's text (T7), and after a combine that can be the source's: combining
    Sriracha into Hot sauce listed "Sriracha (3×)". Found by the e2e spec. The merge goes first (changed in review):
    if the name's save fails, the combine is done and the banner says the name wasn't kept, rather than a name pinned
    with nothing combined.
  - **Product type offers "None" only for an item with no type.** T7's null means "the type its key gives", so None on
    an item with a derived type would save and change nothing.
  - **Every settings save reloads the history and `useTodos`' item settings** (new `reloadItemSettings`), as T13's
    note asked: a combine can also move a store onto the target and repoint other merges, so passing back the one
    saved setting isn't enough.
  - **Add a purchase:** today's sends no `at` (the server's now); an earlier day's sends local noon. The date shows
    today until the user picks one, so a form left open past midnight still means the day it's added. The form refuses
    a future day and an empty name, with focus on the first error.
  - **Added in review: `POST /api/purchases` takes an optional `itemKey`.** The name field suggests items by their
    names, and a renamed item's name keys somewhere else (Cholula renamed "Hot sauce" keys to `hot sauce`), so picking
    it filed the purchase under a new item. The form sends the key of the item with that name (case aside) when the
    name's own key isn't a listed item; the server follows merges from it as from a name's key. The suggestions list
    each name once.
  - Offline: the list, search, sort and the dialogs open; Add, Save and every Remove are off, and Cancel stays on.
    Each Remove ignores a second click while its delete is in flight.
  - New modules: `lib/purchasesApi.ts` (imported only by the lazy screen, so the ledger's schemas stay out of the entry
    chunk), `lib/purchaseSummary.ts`, `components/PurchaseHistoryView.tsx`, `PurchaseItemDetails.tsx`,
    `AddPurchaseForm.tsx`.
- **Done from T13's notes:** `bestStore` is gone from `ingredientSchema` and the recipe mapper, and the route tests
  check it's absent; a value stored before T13 stays in the database, unread.
- **Bundle:** on Vite 7 the entry chunk went from 130.46 kB to 131.30 kB: +0.84 kB, about half of it the cart icon,
  the rest the view's label, nav entry and lazy route. After Vite 8 (#63) it goes from 126.52 kB to 129.40 kB:
  +2.88 kB. With a second lazy screen sharing the dialog and the schemas, Rolldown moves the modules the entry shares
  with the lazy screens into chunks the entry imports, and separate files gzip worse than one. The screen is its own
  chunk. CSS is 7.43 of 7.88 kB.
- **Added after Vite 8: Zod and `zodConfig.ts` are their own chunk** (a `codeSplitting` group in `vite.config.ts`).
  The shared chunk Rolldown made runs before the entry's own code, so its schemas were built before
  `z.config({ jitless: true })`, and Zod's `new Function` probe broke the CSP e2e spec. Every chunk that builds a
  schema imports the `zod` chunk, which runs the config before any of them. `output.strictExecutionOrder` fixed it too,
  but cost 2.5 kB and folded the lazy screens into the entry.
- **For T10:** 2.60 kB of the JS budget is left. The suggestion bar sits in `main`, so either keep it small, load its
  code lazily on the first suggestion, or raise the budget with a written reason as T13 did. **Closed by T10**,
  which kept the bar small (+0.75 kB).
- **For T11:** the empty state is the `.purchase-empty` card in `PurchaseHistoryView.tsx`; put "Start from common
  items" and "Paste a receipt" beside its Add a purchase. **Closed by T11.**
- **For T12:**
  - The new test files are `apps/frontend/test/purchaseSummary.test.ts`, `apps/frontend/test/PurchaseHistoryView.test.tsx`
    and `e2e/purchases.spec.ts`. The keyboard spec is "purchase history: add a purchase and set where it's bought" in
    `e2e/a11y/forms.spec.ts`. The axe states are "purchase history, empty", "add a purchase dialog, with an error",
    "purchase history with items", "purchase details dialog" and "purchase details dialog, combine warning".
  - **Closed by T12.**

### From the repeat suggestion work (T10, 2026-11-25)

- **Built as planned, with these decisions:**
  - **Added: the log keeps the user's day.** Each `taskCompletions` row has `day`, the client's `today` from the
    complete request, and the cadence counts in those days, not `completedAt`'s. A task done each evening west of
    UTC would otherwise fall on alternate UTC days and miss a daily cadence. When the sweep runs a completion's
    effects (its own run died), the row gets the server's date, a day out at most.
  - A day done twice counts once: two tasks of one title completed the same day are one day's doing, and the last
    three distinct days decide. The 120-day window can't change an outcome (three completions on any cadence span
    66 days at most); it bounds the read, which takes up to 20 rows.
  - `taskTitleKey` (`packages/shared/src/cadence.ts`, with `detectCadence`) applies NFKC, lowercases, collapses
    whitespace and drops trailing `. , ; : ! ? …`. Other punctuation stays: "Pay rent (Dec.)" keeps its brackets.
    - **Added after review: a key is cut to `TITLE_KEY_MAX_LENGTH` (240).** NFKC and lowercasing can make a
      240-character title's key longer ("ﷺ" becomes 18 characters), which the suggestion and dismissal schemas
      would refuse, so a completion that saved looked like an error. The cut never splits a surrogate pair, and
      trailing punctuation is dropped after it.
  - **Added after review: one offer a day per title.** Not now isn't kept on the server, so a second task of the
    title completed the same day, which adds no day to the cadence, would make the same offer again. No offer is
    made when another task of the title is already in the log for `today`.
  - A completion stays in the log after its task is deleted. That is the log's purpose, since the purge deletes
    completed tasks after 7 days.
  - A repeated complete offers only when it ran effects that were still owed. An offer that fails to work out is
    logged and left out (`recurrenceSuggestion: null`), so the completion still answers 200, as T4 decided for its
    effects.
  - **Dismissals:** `recurrenceDismissals` is on the profile and in `profileSchema`, so GET shows it, oldest first.
    - Dismissing a key that's already there moves it to the newest end; past 500, the oldest go.
    - The route normalizes the key again with `taskTitleKey`, refuses an empty one, and answers 204.
    - It's one pipeline update with upsert, and it replaces a stored value that isn't a list. The key goes in as
      `$literal`, since in a pipeline a string starting with `$` ("$50 to landlord") is a field path.
    - On read, a bad stored key is left out on its own; the rest of the list stays.
    - It leaves `updatedAt` alone, so `ProfileDocument.updatedAt` is now optional. A profile a dismissal creates
      has none, and GET still says null until the preferences are first saved.
- **The bar** (`components/RepeatSuggestionBar.tsx`):
  - **Wording:** 'You've done "Water plants" every week lately. Make it repeat weekly?' The cadence reads "every
    day", "every week", "every 2 weeks" or "every month" (`describeCadence` in `lib/repeat.ts`). The repeat is
    `describeRepeat` lowercased: "daily", "weekly", "every 2 weeks", "monthly".
  - **Look and placement:** white, so it never reads as the update bar. It heads `main` on the desk. In the narrow
    layout it's pinned to the bottom, but when the update bar is showing too, it heads `main` instead, so the two
    never cover each other. Its extra bottom padding on `main` applies only while it's pinned.
  - **Announcement:** read out once, joined to the completion's own announcement ("Water plants completed. You've
    done …"), so neither replaces the other.
  - **Changed: Not now stays usable offline.** The plan disables all the bar's buttons offline. Not now writes
    nothing, so it stays on, as Cancel does in T9's dialogs. Make it repeat and Don't ask again are off offline.
  - **State:** the offer lives in `useTodos` (`repeatOffer`, `acceptRepeatOffer`, `dismissRepeatOffer`).
    - A new offer replaces the old one. Reopening the offered task removes it, and signing out clears it.
    - A failed accept or dismissal keeps the offer and shows the error banner. A second click while one answer is
      being sent does nothing.
  - **Focus:** the bar never takes it. When a button in the bar closes it, focus goes to the page's title
    (`focusNearest` from the title App passes in, skipping the bar). Not from `main`: its first focusable element
    is the update bar's Reload when that shows.
  - **Make it repeat** creates the next task through `POST /todos` (`useTodos`' create path). It copies the title,
    notes, bucket and flag as the task is now, not as it was when offered, so an edit since carries over and a
    bucket deleted since leaves the new task in none. It sets `dueDate: nextDueDate` and the cadence's rule
    (`ruleForCadence`, shared with the server: `byWeekday: null`). It announces "Water plants repeats
    weekly. Next one due Dec 2."
  - **Known edge, not fixed:** `POST /todos` anchors a series on its due day and takes no anchor of its own. So a
    monthly offer accepted from a completion on the 29th–31st runs on the next month's clamped day from then on
    (Feb 28, then Mar 28). Moved to Deferred at close-out (T12).
- **Tests:**
  - **Changed: the specs block service workers.** The plan said non-GETs never go through the worker, so
    `page.route` would see the complete request. That holds in Chromium. In WebKit, once the worker controls the
    page, `page.route` misses even the POSTs the worker passes through; this showed up as an unrouted second
    complete.
  - `offerRepeatOnComplete` (e2e fixtures) registers one route that adds the offer to every complete request.
- **Found, not T10's:** in WebKit's phone emulation, Playwright's mouse click on a Priorities card's checkbox never
  lands ("`<html>` intercepts pointer events"; the card is draggable), and neither does a click after a tap. A tap
  works, and a tap is what a phone sends. No earlier spec ticked a Priorities card on the phone project. The new
  `tapOrClick` fixture taps on touch projects.
- **Bundle:** the entry chunk goes from 129.40 to 130.15 kB of 132.00 kB (+0.75 kB). That covers the bar, the offer
  state and its wording, and the suggestion schema in the complete response; 1.85 kB is left. CSS goes from 7.43 to
  7.52 of 7.88 kB.
- **For T12:**
  - The new test files are `packages/shared/test/cadence.test.ts`, `apps/backend/test/repeat-suggestions.test.ts`,
    `apps/frontend/test/RepeatSuggestionBar.test.tsx` and `e2e/repeat-suggestions.spec.ts`.
  - The keyboard spec is "repeat suggestion: make a task repeat, with the keyboard only" in
    `e2e/a11y/forms.spec.ts`. The axe state is "repeat suggestion bar".
  - There is a new collection, `taskCompletions`, with a TTL of 180 days.
  - **Closed by T12** (README, and the roadmap's collections table).

### From the cold start work (T11, 2026-11-30)

- **Built as planned, with these decisions:**
  - **Changed: the receipt to paste is Kroger's own receipt, not the order details page.** Kroger's order details
    page doesn't copy as a list of items (checked on a real account). The receipt does: Purchase History → a
    purchase's details → Receipt. The help text names that path. Each item there is a title, its price, a quantity
    line ("2 x $0.89 each", "2 x $2.71 $2.99 each" with the sale price first, "1.09 lbs x $2.99 each (approx.)")
    and a "UPC:" line. A real 24-item order parsed to its 14 products with nothing to untick. Brands Kroger doesn't
    mark with ® ("Traditional Medicinals …", "Siete …") stay in the name, for the user to fix.
  - **Added: the UPC is saved.** `parseReceipt` keeps a "UPC:" or "PLU" line's code on the row above, and the bulk
    entry takes `upc` (4–14 digits). It goes on the event, so the item's products list it. Phase 5 can match the
    exact product with it.
  - **Moved to Phase 6: photo and screenshot import.** Paper receipts can't be pasted. A model reading a photo or a
    screenshot would cover them, but that needs Phase 6's model adapter, `LLM_MODE` fake for e2e, usage metering
    and the monthly budget, plus upload handling (HEIC, size limits, several screenshots for a long order). The
    preview and the bulk endpoint stay as they are; only where the rows come from changes. Receipts carry the
    store, the card's last digits and the loyalty number, so Phase 6 should send only the image and keep nothing.
  - **`parseReceipt`** (`packages/shared/src/receipts.ts`, its own subpath `@todo-app/shared/receipts`):
    - A quantity on its own line goes to the row above when that row has none ("2 @ 4.29" under its item on paper,
      "Qty: 2" or "2 x $0.89 each" on an order). A line with no letters left after its quantity and prices names
      no item.
    - "Out of stock", "Unavailable", "Refunded" and the like drop the row above.
    - Shortened receipt words are spelled out before normalizing (`ABBREVIATIONS`: RF, LF, CHOC, BNLS, SKNLS, CHKN,
      GRND, …), and a leading "KRO" is the brand Kroger.
    - A row's `name` is the normalized key with a capital first letter ("2% reduced fat milk").
    - A quantity a purchase can't take ("Qty: 0", "0 x $1.99", for an item not delivered) is dropped, not kept: the
      row adds with no quantity. Kept, it failed the whole add on the client's schema check.
    - The price is parsed but neither shown nor saved: the ledger has no price, and Phase 5 owns prices.
  - **`COMMON_ITEMS`** (`@todo-app/shared/common-items`) has 38 items in five groups, each a distinct item key.
  - **The bulk route** (`POST /api/purchases/bulk`). A name that names no item ("2 lbs") gets a 400 with the issue at
    `entries.N.name`, and nothing is written. The client checks names the same way first, in the same words
    (`PURCHASE_NO_ITEM_MESSAGE`), so the preview shows the error at the row without a request.
  - **Added: `requestId`, so a retry is safe.** The writes aren't one transaction (there are none here): a failure
    partway through the insert leaves the entries before it recorded, unprojected, and the route answers 500. So
    the request carries a UUID, entry N's ref is `<requestId>:N`, and the insert is unordered and ignores duplicate
    keys: the same request sent again finds what the failed one wrote and writes the rest, each once. The dialog
    keeps the id while the entries are unchanged (`bulkRequest`); other entries are a new request. On a retry, an
    entry the user took back since is recorded again.
  - The bulk add looks up the merges a hop at a time for all its keys (`resolveItemKeys`), not a query per key, and
    rebuilds its items eight at a time. It shares `signalFrom`, `manualSignal` and `newEventDocument` with
    `recordSignal`.
  - An entry's `rawText` (the receipt's line) is saved as the event's `description`; the event's `rawText` is the
    name as the user left it, so the history shows "Whole milk", not "KRO VITAMIN D MILK".
  - A rebuild that fails after the insert is logged and left for the projection sweep, and the route still answers
    201: the purchases are recorded. The single add differs: `recordSignal` re-throws a rebuild failure, so
    `POST /api/purchases` answers 500 though its event was written, and a retry of it adds a second purchase. Moved to
  Deferred at close-out (T12).
- **The dialog** ("Add from a list", `components/AddFromListForm.tsx`), approved in a prototype:
  - One dialog with two tabs, Common items and Paste a receipt. The empty state's "Start from common items" and
    "Paste a receipt" open it on their tab; the toolbar's "Add from a list" opens Common items. Ticks, brands, the
    text and the rows survive switching tabs.
  - **Added: brand is editable in the preview.** The plan shows it; paper receipts rarely carry a brand the parser
    finds, and it costs one field.
  - Common items already in the history are still offered, marked "in your history"; ticking one adds a purchase.
  - More than 200 ticked rows: Add is off, with "You can add 200 at a time. Untick N, then add the rest after."
  - **Added: `Dialog`'s `pinned`.** The header, tabs, intro and footer stay put and only the list scrolls. A
    sticky footer inside a scrolling dialog left a gap under the buttons at the end of the scroll. Under 560px of
    window height (a phone's keyboard up, or landscape) the dialog scrolls as a whole again. No other dialog uses
    it.
  - Offline: the fields and Add are off; Cancel, ×, the tabs and "Change the text" still work.
- **Tests:** the fixtures are invented. Besides the plan's online order and paper receipt there's an order receipt
  in Kroger's layout (`ORDER_RECEIPT`); its two milks use the API fixtures' UPCs and the rest are made up. The e2e
  specs carry short invented receipts of their own: `e2e/tsconfig.json` has `noUncheckedIndexedAccess`, which
  `items.ts` and `amounts.ts` (pulled in through the fixtures' import of `receipts.ts`) don't pass.
- **Bundle:** the entry's JS goes from 130.15 to 130.47 kB of 132.00 kB: the dialog, the parser and the common
  items load with the lazy Purchase history chunk. The entry's CSS goes from 7.52 to 7.61 kB of 7.88 kB: the
  dialog's styles are in `components/AddFromListForm.css`, which loads with that chunk; only `Dialog`'s `pinned`
  and the toolbar are in `styles.css`.
  - **Lazy stylesheets and focus:** while a lazy chunk's stylesheet is still loading, mobile WebKit refuses
    `focus()` on the page's title, even with the drawer's `inert` already off. So the first time the screen opened
    from the menu, focus fell to `<body>`, and T9's keyboard spec failed with T11's. `useFocusOnChange` now tries
    again once the page's pending stylesheets have loaded, unless focus moved meanwhile. Without that, both
    purchase history keyboard specs fail on mobile-webkit. Any lazy screen can now carry its own stylesheet.
- **For T12:**
  - The new test files are `packages/shared/test/receipts.test.ts` (with `test/fixtures/receipts.ts`) and
    `apps/frontend/test/addFromList.test.ts`; the focus retry's are in `apps/frontend/test/focus.test.tsx`; the bulk
    route's tests are in `apps/backend/test/purchases.routes.test.ts`
    and `isolation.test.ts`, the dialog's in `apps/frontend/test/PurchaseHistoryView.test.tsx`.
  - The e2e specs are "start from common items: tick three, and the history shows three" and "paste a receipt, fix
    a name, and add what's ticked" in `e2e/purchases.spec.ts`. The keyboard spec is "purchase history: add from the
    common items and a pasted receipt, with the keyboard only" in `e2e/a11y/forms.spec.ts`. The axe states are
    "add from a list, common items ticked" and "add from a list, receipt preview with an error".
  - The help text names Kroger's menus (Purchase History, Receipt). If Kroger renames them, the text needs
    updating, and so does the README's "Purchase history", which names them too.
  - The rest of this list is **closed by T12**.

### From the close-out (T12, 2026-12-01)

- **Built as planned:**
  - README: "Current scope" names repeating tasks, purchase history and preferences. A new "Purchase history"
    section says what feeds the ledger, how it counts, how corrections work, where each item is bought and what
    the sweeps repair. "Unit tests" and "End-to-end tests" name the new test files and specs, and "Accessibility
    scan" lists the new states and keyboard specs.
  - `e2e/smoke.spec.ts` makes a weekly task in the new bucket, completes it and finds the next one, and checks it
    again after the reload. After completing the Groceries task, it finds the purchase in Purchase history ("Bought
    1× · most recently today").
  - The roadmap's Phase 4 status says what landed and both sets of departures: the plan's and the build's. The
    collections table gains `itemSettings` and `taskCompletions` (and the purchase events' added indexes), and
    `itemAliases` moves to Phase 6. The Jobs paragraph names the sweeps, and Phase 6 gains the Claude item-key
    fallback and learned weights with their "What Chexter has learned" section.
  - Each Findings item above is closed with the task that handled it. The two with no task are under Deferred, and
    one is carried to Phase 7.
- **Done from T8's and T13's notes:** `.pref-choices` was the same rule as T6's `.choice-row`, so Preferences and the
  rule dialog use `.choice-row` and `.pref-choices` is gone. `prd-spec.md` and `deals-meal-ideas-plan.md` say
  `bestStore` was removed.
- **Bundle:** the entry's JS is 130.40 kB of 132.00 kB. Its CSS is 7.59 kB of 7.88 kB, down from 7.61 kB with the fold.

## Why this order

T1 is a live bug, and T4's date math assumes its fix. T2 comes first because everything else joins on its keys, and a
wrong key fragments the ledger. Batch 2 builds the three data models with no new screens, and each is safe to deploy
alone: T3 adds a field, T4 changes how completion is sent but nothing a user sees, and T5 adds endpoints nothing
calls yet. Batch 3 builds on them: the ledger needs T3's keys and T4's effects runner, and the screens need their
APIs. The history screen and the suggestions need the ledger and the profile. T13 waits for the structured lines,
the edit dialog and the item settings, since it touches all three. Cold start comes last: it needs the
history screen, and it's the part most likely to change once the rest is in real use.

## Phase 4 definition of done

- [x] Due dates show and group on their own calendar day in every zone tested, including the Chicago e2e.
- [x] `normalizeItem` passes its reviewed fixture table, is idempotent, and is bounded; product types map from item
      keys.
- [x] Generated grocery tasks carry `shopping` (item key, occurrence key, quantity, recipes); the preview and the
      generated list agree.
- [x] Repeating tasks: daily, weekly, monthly and custom; completing creates exactly one next occurrence on the right
      date, under double requests, reopening and crashes; due-date edits ask "only this one" or "this and later
      ones".
- [x] Completing a Groceries task adds it to Purchase history and reopening takes it back; there is no double
      counting in either signal order; the crash and concurrency tests equal a from-scratch recompute.
- [x] The Purchase history screen searches, shows details, removes, renames or merges, sets the product type and adds
      by hand; cold start offers the checklist and the receipt paste.
- [x] The Preferences screen round-trips product-type rules, the quality tier, servings and the time budget.
- [x] Each item remembers where it's bought, set on a Groceries task or in Purchase history; an item with none is
      bought at Kroger; recipes no longer carry a store; non-Kroger items are labeled on cards and the preview.
- [x] A repeat suggestion is offered after three regular completions, never converts by itself, and "Don't ask
      again" sticks.
- [x] Every new endpoint is in the isolation suite, and every new collection's indexes are in the index test.
- [x] Every new view, dialog and bar passes the strict axe scan, the target check and a keyboard-only spec. Offline,
      the new views read from the cache with their writes disabled.
- [x] The bundle budget passes, and Purchase history and Preferences are lazy chunks.
- [x] The README and roadmap say what the phase built and where it departed from the roadmap.
- [x] No `.env` values in git; no secrets in the workflow.
