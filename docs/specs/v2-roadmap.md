# V2 Roadmap — Polished, Invite-Only, Kroger-Smart

**Status:** Phases 1–7 are built, with some of the owner's checks still open on 4–7. Phase 8 is next, and Phase 9 is
proposed (both written up 2026-12-25). The plan as a whole was revised 2026-11-10 after review. Sequences and extends
the existing [Kroger Cart Builder spec](agent-shopping-spec.md) and [Weekly Savers plan](deals-meal-ideas-plan.md),
picks up the deferred items from the [enhancement plan](enhancement-plan.md) (recurrence, e2e smoke), and is paired with
the [Kroger API deep dive](kroger-api-deep-dive.md).

## Goals

1. Invite-only multi-user accounts with one-time signup links.
2. WCAG 2.2 AA accessibility.
3. Installable PWA, polished on mobile and desktop.
4. Claude-suggested recipes driven by Kroger sale prices, ranked by the user's own purchase history and
   preferences — improving with feedback.
5. One button after weekly meal planning that loads a Kroger cart (no checkout).
6. Personalization: recurring tasks, purchase-history tracking, food likes, quality tier, dietary rules at the
   product level.
7. Strong test coverage: unit + Playwright e2e, with accessibility checks in CI.

## Decisions (resolved in review)

- **Separate accounts.** Each user is a private tenant who shops for their own household. No shared data model.
- **Password signup** (argon2id-hashed) via the invite link; passkeys are a possible later add. No email
  infrastructure required for v1 — invite links are copy-paste.
- **Preferences are soft, applied at the product level.** Recipes are never blocked by preferences. Purchase
  history makes familiar items the *top picks*; any ingredient that fits a recipe is eligible, just ranked lower
  and labeled "new for you". Dietary rules like gluten-free attach to **product types**, not people or recipes:
  "pasta → always gluten-free" coexists with regular cereal in the same cart, because one household member is GF
  but others aren't. Quality preferences ("prefers organic") apply the same way, at ingredient → product
  resolution time.
- **Hosting: Railway only, as one service.** The backend process serves the API under `/api` and the built
  frontend on every other path (decided 2026-11-16; an earlier plan put the frontend on Vercel). The user already
  runs another project on Railway and will shut that one down and move here. Railway runs a persistent Node
  process, which suits the in-process jobs loop (no serverless time limits). **Domain: one subdomain of a custom
  domain the user owns.** The consequences for cookies, OAuth redirects and Mongo are in
  [Deployment topology](#deployment-topology).
- **Purchase history is tracked in the app.** Kroger's public API exposes no order history (see the
  [deep dive](kroger-api-deep-dive.md)), so the app keeps its own ledger, fed by cart-run sends, completed grocery
  tasks, and manual entries.

## Preference model (the core design)

Three layers, weakest claim to strongest, all user-visible and editable:

1. **Learned weights** (ingredients, cuisines, proteins, recipes) — move suggestion *ranking* only. Fed by saves,
   cooks, dismissals-with-reason, and the purchase ledger. Recency-decayed so tastes drift.
2. **Product-type rules** — applied when an ingredient resolves to a product:
   `{ productType: "pasta", require: ["glutenFree"] }`, `{ productType: "cheese", avoidBrands: ["Kraft"] }`,
   `{ productType: "*", qualityTier: "organic" }`. Three strengths: **always** (auto-applied, e.g. GF pasta),
   **prefer** (rank boost), **avoid** (never auto-picked, still selectable in cart review). Per-type overrides
   beat the global default.
3. **Purchase history** — the strongest "what you actually buy" signal; see the ledger below. Drives top picks in
   deal matching, recipe anchoring, and default product selection. Product selection auto-picks only products the
   user has approved with a thumbs up; buying a product doesn't approve it (Phase 7).

Nothing in this model rejects a recipe. A recipe that calls for cheese is fine; "no Kraft" means Kraft never gets
auto-selected when the cheese line becomes a product. The LLM's drafts are *ranked and resolved* through these
layers, and the cart review screen can always override any of it.

---

## Phase 1 — Accounts and invite-only signup

The foundational change: replace the shared passcode with real users.

**Status:** deployed. Code complete 2026-11-13 (T1–T10, plus T11's cleanup), then deployed to Railway as one service
and in use. The shared passcode, `AUTH_PASSCODE`, `POST /auth/claim`, and the `?pass=` link are gone; users sign in
with email and password, sign up from single-use invite links, and every record is scoped to its owner. Turning on
`SIGNUP_ENABLED` in production is a setting, covered by the README's Deployment section.

### Data model

- `users`: `_id`, `email`, `displayName`, `passwordHash` (argon2id), `role: "admin" | "member"`,
  `status: "pending" | "active"` (login rejects `pending`), `createdAt`, `invitedBy`.
- `invites`: `_id`, `tokenHash` (SHA-256 of a 256-bit random base64url token; raw token appears only in the link),
  `createdBy`, `createdAt`, `expiresAt` (default 7 days), `reservedBy`, `reservedUntil`, `usedAt`, `usedByUserId`,
  `revokedAt`. Single use is enforced by an atomic **reserve → create pending user → finalize → activate**
  sequence with roll-forward/roll-back recovery, so an interrupted signup can neither leave a usable account
  without a spent invite nor spend an invite without an account (details in
  [phase-1-tasks.md](phase-1-tasks.md), T4/T5). The token that loses a race gets a clear "already used" screen.
- `sessions` gain `userId`. All domain collections (`todos`, `buckets`, `recipes`, `mealPlans`, and everything added
  later) gain `userId` + compound indexes; every service function takes the session's `userId`.

### Flows

- **Invite:** admin screen → "Create invite" → copyable link `https://app…/signup#invite=<token>`. The token is in the URL **fragment**, which browsers never
  send to any server, so it stays out of static-host and API request logs. List pending /
  used / expired; revoke button. Only admins create invites (v1: you are the only admin).
- **Signup:** invite link → token read from the fragment and POSTed in a request body (never a query string) →
  name, email, password → reserve/create/finalize sequence → signed in.
  Expired / used / revoked tokens get distinct, friendly error states.
- **Login / logout / session bootstrap** as today but identity-bearing; rate-limited.
- **No data migration:** there is no real data to keep, so the database is reset when per-user scoping ships and
  your admin is created with a `create-admin` script; the passcode path is deleted.

### Tests

Invite lifecycle (create, use, reuse-rejected, expiry, revoke, race), per-user data isolation (a helper that runs
every list endpoint under two users and asserts zero crossover), login/signup rate limiting.

**Done when:** you send a link, a friend signs up once, the link dies, and their data is fully separate from yours.

**Task breakdown:** [phase-1-tasks.md](phase-1-tasks.md) (11 tasks, T1–T11, with dependencies and acceptance criteria).

---

## Phase 2 — Accessibility (WCAG 2.2 AA) + e2e harness

Done second so every later feature lands inside the standards and the harness, not retrofitted.

**Status:** done 2026-11-18 (T1–T10, [phase-2-tasks.md](phase-2-tasks.md)). Every PR now runs typecheck, real ESLint
(jsx-a11y `strict`) and Prettier, the unit suites, a build, and the Playwright e2e suite on desktop Chromium and
mobile WebKit, which includes a strict axe scan of every view and modal state and a 24×24 target check. The
enhancement plan's smoke spec exists (`e2e/smoke.spec.ts`: invite → signup → bucket → task → flag → reorder → meal
plan → shopping list → complete a task → reload). What landed: a contrast-checked palette and visible focus ring, landmarks, page
titles and a skip link, one native-`<dialog>` `Dialog` for every modal, keyboard and touch reordering, labeled forms
with described errors, and an announcer plus an alert banner for every async result. The manual audit below (axe
DevTools, VoiceOver) was replaced by these programmatic checks; the findings log is in the task doc. Keyboard-only
specs drive every flow, sign-in to list generation (T10, added after the close-out). Deferred to Phase 8: toasts and
skeleton loaders. (Custom confirm dialogs, deferred too, were built 2026-12-14.)

### Accessibility work items

- **Audit pass** with axe DevTools + keyboard-only + VoiceOver walkthrough; findings logged as a checklist here.
- **Landmarks & structure:** `main`/`nav`/`header`, one `h1` per view, logical heading order.
- **Modals:** focus trap, focus return to trigger, `aria-modal`, Esc to close (portals exist; the trap likely
  doesn't).
- **Reordering:** drag-to-reorder needs a keyboard path — move up/down buttons or keyboard-sensor DnD, plus an
  `aria-live` announcement ("Moved to position 3 of 7").
- **Forms:** every input labeled, errors tied via `aria-describedby` and announced.
- **Async feedback:** list generation, cart building, suggestion loading → `aria-live="polite"` status regions.
- **Contrast & targets:** 4.5:1 text contrast, 24×24px minimum targets, visible focus rings.
- **Motion:** respect `prefers-reduced-motion`. **Color independence:** bucket colors and sale badges get a
  non-color cue.

### Test harness

- **Playwright** at the repo root: desktop Chromium + mobile WebKit projects; seeded test DB; API-login helper.
- **`@axe-core/playwright`** scan on every view and modal, failing CI.
- **CI:** GitHub Actions — typecheck, unit suites, e2e (Mongo service container), axe. Add real ESLint
  (+ `eslint-plugin-jsx-a11y`) and Prettier, retiring the `lint = typecheck` alias.
- First e2e specs: the enhancement plan's deferred smoke (signup-via-invite → create bucket/task → prioritize →
  reorder → meal-plan → generate list → refresh → verify).

**Done when:** axe is clean everywhere, the app is fully keyboard-drivable, and CI runs units + e2e on every PR.

---

## Phase 3 — PWA

**Status:** done 2026-11-23 ([phase-3-tasks.md](phase-3-tasks.md)). T1–T8 code complete 2026-11-20. T9, found by
line 5 of the iPhone check (a stored recipe failed the whole recipe list in production), merged in #46. Every line of
the iPhone check (installed from Safari, standalone, stays signed in, offline read-only, takes updates) passed on the
user's iPhone on 2026-11-23, recorded in the task doc under T8.

What landed: the app is renamed **Chexter** and installs from a web app manifest with generated icons. A service
worker precaches the app shell, opens offline, and waits for the user's Reload before an update takes over, with a
documented kill switch that was tried once. API GETs are cached per user and wiped on every change of user, under
the five rules below, each with a named test. Offline, the signed-in user's last-fetched lists show read-only under
an offline banner, with every write control disabled, and reconnecting reloads them. There is an Install app button
(Chromium's prompt, or the Add to Home Screen steps on iOS Safari), a safe-area layout for standalone, self-hosted
fonts, and a bundle-size budget in CI. Every new state passes the axe scan.

The plan departed from the bullets below in five places, each explained under the task doc's "Decisions":
- Workbox `injectManifest` instead of `generateSW`, since the per-user cache needs custom logic.
- The page tells the worker about every session change and waits for its reply, not just after
  `GET /auth/session`. The build went further: every API response that ran with a session names its user
  (`x-session-user`), and the worker files the response under that user (T4).
- `GET /auth/session` is cached in the user's own cache, so an offline start knows who is signed in.
- The fonts are self-hosted.
- Lighthouse 12 removed the PWA category, so installability is checked through Chromium's installability report,
  and performance through a CI bundle-size budget and one recorded Lighthouse run. Meal planning wasn't split out:
  splitting it saved only 4% of the entry chunk.

Further departures from the bullets are in the task doc's Findings: Log out is also off offline, and the app checks
whether the connection really works while the cache is answering.

- `vite-plugin-pwa`: manifest (name, theme colors, maskable 192/512 icons), Workbox service worker — precached app
  shell, navigation fallback, versioned with the build.
- **Authenticated API caching must be per-user.** The API uses cookie auth on shared URLs (`/todos`, `/recipes`), and
  a default Workbox cache is keyed by URL only, so after an account switch on a shared browser, user B could be
  served user A's cached response when offline. Rules: (1) `NetworkFirst` runtime caching for API GETs uses a cache
  named per user (`api-<userId>`; the service worker learns the id from the page via `postMessage` after
  `GET /auth/session`, since it can't read the HttpOnly cookie); (2) on logout or any change of user, delete every
  `api-*` cache; (3) never cache `/auth/*`, `/invites`, or any non-GET; (4) API responses send
  `Cache-Control: private` and `Vary: Cookie`; (5) 24h expiry cap. Add an e2e test: user A browses, signs out,
  user B signs in, goes offline, and sees none of A's data.
- Offline v1: shell loads, last-fetched lists render read-only, mutations disabled behind a clear offline banner.
  (Offline mutation queue is future work.)
- Install affordances: `beforeinstallprompt` on Android/desktop; iOS "Add to Home Screen" hint; verify cookie auth
  in iOS standalone mode; `apple-touch-icon` and theme meta.
- Lighthouse PWA + performance pass; code-split the meal-planning view if it's the heavy chunk.
- e2e: Playwright offline-mode test for shell + banner.

**Done when:** installable on iPhone, Android, desktop; Lighthouse PWA checks pass; offline shows cached data.
_Superseded by the status above:_ Android and desktop are nice to have and don't block, and Lighthouse 12 has no PWA
category (Chromium's installability report and the bundle-size budget stand in for it). Phase 3 is done when every
line of the iPhone check in [phase-3-tasks.md](phase-3-tasks.md) T8 passes.

---

## Phase 4 — Personalization foundation

Everything the recipe engine will consume, built first so it has signal on day one.

**Status:** done 2026-12-01 ([phase-4-tasks.md](phase-4-tasks.md), 13 tasks, T1–T13, in six batches; planned
2026-11-23). Each task shipped to production as it merged. The production check (a real week's groceries in Purchase
history, a real repeating task, a real rule) is recommended and doesn't block; its record is under the task doc's T12.

What landed:
- Due dates are calendar dates in every zone.
- One deterministic item identity: `normalizeItem` with a reviewed fixture table, an alias table and a product-type
  map.
- Generated grocery tasks carry `shopping` (item key, occurrence key, quantity, recipes).
- Repeating tasks (daily, weekly, monthly, custom) with an edit dialog that asks "only this one" or "this and later
  ones" when a due date moves.
- Repeat suggestions after three regular completions, with "Don't ask again".
- The purchase ledger, fed by completed Groceries tasks and manual adds, and a lazy Purchase history screen to
  search, correct, combine and add, with cold start from a common-items checklist or a pasted Kroger receipt.
- Where each item is bought, Kroger unless set, labeled on cards and the shopping list.
- A lazy Preferences screen for product-type rules, the quality tier, servings and the time budget.

Every new view, dialog and bar passes the axe scan and has a keyboard-only spec, and the smoke spec completes a
weekly task and finds a Groceries purchase in Purchase history. The JS budget rose from 127.7 to 132.0 kB for the
normalizer, the edit dialog and the store labels, which Phase 4 decided belong in the entry chunk (130.40 kB at
close).

The plan departs from the bullets below in these places, each explained under the task doc's "Decisions":
- Where you buy an item is remembered per item, not per recipe (the user's decision, 2026-11-23). Recipe ingredients
  lose their free-text `bestStore`, and an item with no store set is bought at Kroger. Phase 7's cart picks its
  lines by this (T13).
- Found while planning: due dates show a day early, and as overdue on their own day, anywhere west of UTC. T1 fixes
  that first, because recurrence is calendar math.
- Item keys are deterministic in this phase. Claude-proposed keys and the global `itemAliases` cache move to Phase 6,
  where the Anthropic setup arrives. A per-user rename/merge (`itemSettings`) corrects keys meanwhile.
- Learned likes and dislikes move to Phase 6, with the suggestion feedback that feeds them. The profile stores the
  explicit settings and rules.
- Completing a task gets its own endpoint, and its side effects (the next occurrence, the purchase signal) are
  repaired by a sweep. "This one or all future" is asked only when a repeating task's due date changes.
- Purchase events record each signal together with what sent it, and item rebuilds are guarded against landing out
  of order.
- There is no `jobs` collection yet: the new sweeps are interval loops like the existing ones.

The build departed further in these places, each explained in the task doc's Findings:
- A purchase taken back leaves a tombstone until its item's next rebuild, and an item with no purchases left is kept,
  empty, rather than deleted. Deleting at once left a count a crash could never repair (T7).
- Each event keeps its item key from before any combine (`baseItemKey`), so undoing a combine or pointing it
  elsewhere can find the purchases to move (T7).
- A store the user set to Kroger is kept apart from one never set, so combining items doesn't overwrite a choice
  (T7).
- The repeat suggestion reads its own log, `taskCompletions` (180-day TTL), which keeps the user's calendar day
  rather than the server's (T10).
- Cold start reads Kroger's receipt page, not the order details page, which doesn't copy as a list. Reading a photo
  or screenshot of a receipt moved to Phase 6 (T11).

### 4.0 Item identity (decide first; everything below joins on it)

`itemKey` and `productTypeKey` appear in the ledger, the preference rules, grocery tasks, deal matching, suggestions,
and the cart builder, so they need one definition before any of those are built:

- **`itemKey`** = the normalized ingredient a person would say: lowercase, singular, without quantity, packaging or
  preparation words ("2 lbs boneless chicken thighs, diced" → `chicken thigh`). One shared `normalizeItem()` in
  `packages/shared`, plus a small alias table for synonyms ("scallion" = "green onion"). Free-text grocery task
  titles go through the same function.
- **`productTypeKey`** = the coarser shelf category a rule attaches to (`pasta`, `cheese`, `cereal`). Derived from
  `itemKey` through a curated map, falling back to the Kroger product's `categories` for unmapped items.
- Where the deterministic function can't decide (new ingredient, odd phrasing), Claude proposes the key once and the
  result is cached in an `itemAliases` collection, so the same text always maps to the same key afterward.
- Tests: a fixture list of real ingredient lines from the seed recipes and real Kroger product titles from the saved
  fixtures, asserting stable keys.

Getting this wrong fragments the ledger ("chicken thighs" and "chicken thigh" counted separately), so it's the first
task of this phase.

### 4a. Recurring tasks (the enhancement plan's deferred Phase 4)

- `recurrence: { freq: "daily" | "weekly" | "monthly", interval, byWeekday? }` on tasks.
- Completing a recurring task creates the next occurrence with advanced `dueDate`; the completed instance stays in
  history. Edit scope: "this one" vs "all future".
- **Recurrence suggestion:** when the same normalized title is completed ~3 times at a regular cadence, offer
  "Make this repeat weekly?" — always confirm, never auto-convert.

### 4b. Purchase-history ledger ("things I buy")

The app's own substitute for the order-history API Kroger doesn't offer. Two collections:

```ts
// purchaseEvents — one row per purchase OCCURRENCE (not per signal); the authoritative record, never auto-pruned
{ userId, occurrenceKey, itemKey, upc?, brand?, description?, quantity?, at, updatedAt, projectedAt,
  sources: ("cartRunSent" | "taskCompleted" | "manualAdd")[],   // every signal that confirmed this occurrence
  strongestSource }

// purchaseItems — one doc per user per normalized item; a DERIVED projection rebuilt from purchaseEvents
{
  userId,
  itemKey,                 // normalized: "chicken thigh"
  displayName,
  productTypeKey,          // joins to product-type preference rules: "pasta"
  totalPurchases,          // lifetime count — "bought 25 times"
  monthly: [{ month: "2026-11", count }],  // rolling 24 buckets: recency decay + seasonality
  lastPurchasedAt,         // "last bought a year ago"
  computedAt,
  firstPurchasedAt,
  products: [{ upc, description, brand, count, lastAt }],  // brand memory lives here
}
```

- **Sources, by signal strength:** a cart run sent to Kroger (strongest — those items were really bought, pending
  the user checking out), a completed Groceries task, a manual "I bought this" add.
- **One occurrence, however many signals (no double counting).** The same shopping trip can emit several signals:
  a cart line is sent for a Groceries task, and the user later completes that task. Every signal carries an
  `occurrenceKey` identifying the occurrence and is written with an **upsert** on the unique index
  `(userId, occurrenceKey)`:
  - key for a meal-plan grocery line: `week:<weekIso>:<itemKey>` (stable across list regeneration, which can
    recreate task documents); key for any other task: `task:<taskId>`; manual add: `manual:<uuid>`.
    Cart-run lines store the same key (copied from the task's `shopping` field, 4d) so they match their tasks.
  - A first signal inserts the event; a later signal for the same key only **enriches** it: append to `sources`,
    raise `strongestSource`, and fill `upc`, `brand`, `description`, `quantity` if they weren't known yet (a stronger
    source's values win). It never creates a second event.
  - **Signals can be withdrawn.** Un-completing a task removes `taskCompleted` from the event's `sources`; an event
    left with no sources is deleted, and the item is rebuilt. Removing an entry on the Purchase history screen
    deletes its events the same way. A sent cart can't be un-sent, so `cartRunSent` stays even if the user removed
    the item in the Kroger app before checkout: the ledger records "sent to cart", which is a strong hint of a
    purchase, not proof, and the history screen is where the user corrects it.
- **`purchaseItems` is a derived, rebuildable projection, not a second source of truth.** Mongo can't atomically write
  two collections here (and the in-memory test server has no transactions), so incrementing the aggregate next to the
  event write would leave a permanently missing count after a crash. Instead the **events are authoritative** and the
  aggregate is recomputed from them:
  1. Write (upsert) the event; it carries `updatedAt` and `projectedAt: null`.
  2. `rebuildItem(userId, itemKey)`: aggregate that item's events (count, month buckets, first/last, per-`upc`
     counts) and `replaceOne` the `purchaseItems` doc with `computedAt: now`. It is **idempotent and
     order-independent**: running it twice, or after any mix of inserts and enrichments, gives the same result.
  3. Set the event's `projectedAt = now`.
  - **Self-healing:** a startup/periodic sweep finds events where `projectedAt` is null or older than `updatedAt` and
    runs step 2 for their items. A crash between any two steps just leaves an event the sweep repairs; double
    processing is harmless because the rebuild is a pure function of the events.
  - **Cost:** one user-and-item's events (tens to low hundreds of small docs); no scan of the whole ledger.
  - **No TTL on events** (they're a few hundred tiny rows per user per year). Pruning would corrupt lifetime counts
    ("bought 25 times"); the 24-month window applies to the derived monthly buckets only.
  - **Brand/product attribution is order-independent for free:** per-`upc` counts are derived from each event's
    `upc`, so a task completed *before* its cart was sent (event with no UPC) gets its UPC when the cart signal
    enriches the event, and the next rebuild credits that product. Occurrence totals and monthly counts are
    unchanged by enrichment because they count events, not signals.
  - **Tests:** (a) send a cart then complete its tasks, and the reverse: `totalPurchases` is +1 per item and the
    product count is credited in **both** orders; (b) the same item in two different weeks counts twice; (c) kill the
    process between the event upsert and the rebuild (and between the rebuild and `projectedAt`), run the sweep, and
    assert the aggregate equals a from-scratch recompute with no double counting.
- **Derived values, computed on read (cheap, from the monthly buckets):**
  - `last30Count` — current-month + prior-month pro-rated; keeps "what's current" fresh without a nightly job.
  - `stapleScore` — exponentially recency-weighted frequency across the buckets. Top-N by score = the staples
    list that deal matching and recipe anchoring use.
  - `lapsed` — high lifetime count but no purchase in 6+ months: still shown ("you used to buy this"), heavily
    down-weighted.
- **Cold start:** onboarding checklist of common items to tick and brand-annotate, plus a free-text "paste your
  last receipt" box that seeds events. From then on the ledger grows itself.
- **UI:** a "Purchase history" screen — searchable list showing "Bought 25× · last 2 weeks ago · usually
  Simple Truth brand", with edit/remove (the correction channel that keeps learning trustworthy).

### 4c. Preference profile

One `profiles` doc per user, edited on a "Your preferences" screen:

```ts
{
  userId,
  productTypeRules: [{ productTypeKey,                 // "pasta", or "*" for every type
                       require?: string[],             // strength "always": auto-applied, e.g. ["glutenFree"]
                       preferTags?: string[], preferBrands?: string[],   // strength "prefer": rank boost
                       avoidTags?: string[], avoidBrands?: string[],     // strength "avoid": never auto-picked
                       qualityTier?: "storeBrand" | "nameBrand" | "organic" }],  // overrides the default below
  qualityTier: { default: "storeBrand" | "nameBrand" | "organic" },
  // likes and dislikes were planned here as learned weights; Phase 6 works tastes out on read instead (T9):
  forgottenTastes: [{ kind, key, at }],   // a taste's signals from before `at` are ignored
  neverSuggest: [{ kind: "ingredient" | "cuisine", key }],   // the opt-in "never suggest again"
  servingsDefault, weeknightTimeBudgetMinutes,
  krogerLocationId,
}
```

Updated by: recipe saves/cooks, meal-plan history, suggestion feedback ("more like this" / "not for me" + reason),
~~brand swaps during cart review (two swaps to the same brand → offer to save it as a prefer-rule)~~ (not built: Phase 7
rates products instead), and the ledger.
Everything the model believes about the user is visible on the screen in plain language with remove buttons.

### 4d. Structured quantities on grocery tasks

The cart-builder prerequisite (its slice 0): `generateShoppingListForWeek` writes
`shopping: { ingredient, itemKey, weekIso, occurrenceKey, quantity: { numeric, unit }, fromRecipeIds }` alongside
display text (`occurrenceKey` is what links cart-run lines and task completion to one ledger event; see 4b).
Independently useful; Phases 6 and 7 both need it.

**Done when:** recurring tasks regenerate correctly, the ledger visibly accumulates from completed grocery tasks,
and the preferences screen round-trips product-type rules.

---

## Phase 5 — Kroger pricing foundation

Phase 0 of the [Weekly Savers plan](deals-meal-ideas-plan.md), scoped per user. Grounded by the
[deep dive](kroger-api-deep-dive.md), whose live probes already settled the API's shape and limits; its two open
checklist items (loyalty-card prices, usage terms) finish inside this phase.

**Status:** built 2026-12-07 ([phase-5-tasks.md](phase-5-tasks.md), 9 tasks, T0–T8, in five batches; planned
2026-12-01). It isn't on in production yet: `KROGER_MODE` is off there until the owner sets it to `real`. Still open,
and the owner's:
- the loyalty-card week (C2), which can turn savings off;
- the production check, which is the "spot-check-verified" in the done-when below;
- Kroger's reply to the questions sent on 2026-12-02. Until it comes, the task doc's "Assumed answers" stand.

What landed:
- Meal planning loads lazily, in its own chunk, so the sale marks didn't grow the entry chunk (T0).
- One Kroger adapter for every call (T2), with three modes: `real`, `fake` (an invented catalog for local
  development, tests and e2e) and `off`. It keeps the app's token in memory, retries, and runs at most 4 calls at
  once. It caches searches and stores in memory for an hour, and counts calls against daily budgets in `krogerUsage`.
- Store search and the chosen store, kept as `krogerLocationId` on the profile (T3), and a store picker in
  Preferences (T5).
- Deterministic deal math in `@todo-app/shared/deals` (T4):
  - matching a product to an item, backed by a reviewed table;
  - deal detection: at least 10% and $0.25 off;
  - label tags read with Kroger's vocabulary;
  - which terms to search, and the recipe ranking.
- `GET /api/recipe-deals` (T6). When Meal planning opens, it searches the user's store for their recipes' main
  ingredients, answers within 8 seconds of searching, and stores nothing.
- The marks in Meal planning (T7):
  - a chip on each recipe card and in the Weekly Plan's recipe picker;
  - in a recipe's details, the on-sale ingredients and their deals;
  - "Good this week", the four recipes with the most on sale.
- Probe surveys of Kroger's store chains and product vocabulary, and the loyalty-card comparison sheet (T1).

Every new view, dialog and state passes the axe scan and has a keyboard-only spec. The smoke spec chooses a store and
finds a recipe marked on sale. The entry's JS went from 130.40 kB to 126.00 kB, and its budget fell from 132.0 to
128.0 kB (T0).

The plan departs from the bullets below in these places, each explained in the task doc:
- **No nightly snapshot, and no stored prices.** Kroger's Acceptable Use Policy prohibits "systematically scraping or
  gathering response data to create a database" (read 2026-12-01; deep dive,
  [Acceptable use](kroger-api-deep-dive.md#acceptable-use-read-2026-12-01)). Searches run when the user opens Meal
  planning, are cached in memory for an hour, and are shown exactly as Kroger returns them.
- **No Deals screen** (owner decision, 2026-12-02, so the app doesn't feel like shopping). Sales show up only as marks
  on the user's own recipes and in "Good this week". The staples on sale and the "new for you" deals were dropped,
  and exploring sales beyond the user's recipes moved to Phase 6.
- **Only main ingredients count:** produce, proteins and pasta. Dairy, eggs and pantry goods are kept on hand, not
  bought for a recipe.
- **Assumed answers** (2026-12-02): until Kroger replies, the store id is saved on the profile and savings show from
  the start. The loyalty-card week can turn the savings off.
- **Meal planning was made lazy first** (T0), so the marks load with it.

The build departed further in these places, each explained in the task doc's Findings:
- An out-of-stock product is never a deal: a sale the user can't buy is no reason to cook (owner decision, T4).
- When its searches run past 8 seconds, the sale check answers with what it has, and the rest of that visit's
  searches go on to fill the cache (T6).
- The only store lookup is the user's own, `GET /api/kroger/store`, so one user can't spend the shared budget on
  other ids (T3). Harris Teeter's stores are left out, since its cart isn't Kroger's.
- After failed calls the adapter holds off for 30 seconds, doubling up to 10 minutes, so an outage can't use up the
  budget (T3).
- Choosing a store is one button per store, not a radio group (T5). "Good this week" is a compact list, not a row of
  tiles (T7).

The bullets below are kept as first written; where they differ, the task doc wins.

- **Kroger developer app: done.** Registered with Products, Locations and Cart access, and every probe ran against
  the production API (`api.kroger.com`), so no separate approval step is blocking. The Acceptable Use Policy was read
  on 2026-12-01 (deep-dive checklist item 7).
- **Store selection:** Locations API by zip; `krogerLocationId` saved on the profile. _(Briefly kept on the device
  instead; back on the profile from 2026-12-02, assuming Kroger allows it.)_
- **Price snapshots:** _dropped by the Acceptable Use Policy; Phase 5 searches when the user opens Meal planning._ As first
  planned: nightly job searches Products for each user's **seed terms** — top-N staples by
  `stapleScore` ∪ ingredients across saved recipes ∪ a small exploration set — at their store. ~100–200 terms/user
  fits comfortably in the reported 10k/day Products budget for a small user base (math in the deep dive). Cache
  24h; skip users with no activity that week.
- **Deal detection:** `price.promo` present (it is absent when nothing is on sale), lower than `price.regular`, and
  the discount ≥ threshold. Store `expirationDate` with the snapshot, convert it to the store's timezone for any
  displayed "sale ends" date, treat far-future values as "no stated end", and drop expired promos (deep dive). Deals ranked by
  `stapleScore` of the matched item — *sale items on things you buy* float to the top; other deals remain visible
  below, tagged "new for you".
- **Loyalty-card check:** one week of manual spot-checks of API promo prices vs the Kroger app before any savings
  figure is shown in UI (deep-dive checklist item).
- **UI:** "This week at your Kroger" panel — your-staples deals first. Useful alone, and it exercises the full
  pipeline before any LLM enters. _Revised 2026-12-02: no panel or list of deals; on-sale marks on recipe cards and
  details, and a "Good this week" row in Meal planning._

**Done when:** ~~a nightly snapshot exists for your store and opening Deals shows your store's current sales,
spot-check-verified, with your staples ranked first~~ opening Meal planning marks which of your saved recipes' main
ingredients are on sale at your store this week, spot-check-verified, and "Good this week" puts the recipes with the
most on sale first.

---

## Phase 6 — Claude recipe suggestions

Weekly (or on-demand) suggestions anchored on deals, ranked by your history, improving with feedback.

**Status:** built 2026-12-16 ([phase-6-tasks.md](phase-6-tasks.md), 11 tasks, T1–T11, in five batches; planned
2026-12-08). Still open, and the owner's:
- Kroger's reply to C1's two questions (may the items on sale, and may product descriptions, be sent to the model?).
  Until it comes, both are assumed yes: ideas are written around the items on sale, and the owner turned
  `LLM_PRODUCT_CHECK` on in production on 2026-12-16, while the app has only invited users. A no to either turns its
  switch off.
- C2's read of how long the API keeps inputs, before `LLM_RECEIPT_PHOTOS` goes on in production. The production key
  and the Console's spend limit are set.
- C3, the receipt accuracy check, which may move `LLM_MODEL_RECEIPTS` off Haiku 5.5.
- The production check: two weeks of suggesting meals, which is the "two weeks of Not for me" in the done-when below.

What landed:
- One model adapter for every call (T1), with three modes: `real`, `fake` (invented answers for local development,
  tests and e2e) and `off`. Every call is metered in estimated dollars in `llmUsage`, against $3 a user and $20 in
  all each month, with its worst case checked before it's sent. Answers are JSON checked against a schema.
  `pnpm llm:smoke` and `pnpm llm:eval` run the real model by hand.
- The idea contracts and the taste math in `@todo-app/shared` (T2): `checkDraft`, learned tastes worked out on read
  with a 90-day half-life, familiarity, and 40 exploration items.
- Cuisine tags on recipes (T3): the small model tags each version once, and the editor has a Cuisine select.
- The sale list for ideas (T4): `saleItemsFor` shares Meal planning's searches and answers item keys only.
- Receipt photos on Purchase history (T5), read into the same preview as a pasted receipt.
- The meal ideas API (T6): a batch of three dinners written in the background, checked by code and revised at most
  twice; three batches a week; feedback; saving an idea as a recipe; and ideas marked by `GET /api/recipe-deals`.
- Suggested combines on Purchase history (T7), each confirmed by the user, in place of `itemAliases`.
- The ideas row on the Recipes tab (T8), built from a prototype the owner approved.
- **Meal ideas** in Preferences (T9): what the app has learned, as chips under More of, Less of and Never, each
  removable and undoable.
- Ambiguous product matches settled by the model (T10), behind `LLM_PRODUCT_CHECK`.

Every new view, dialog and state passes the axe scan and has a keyboard-only spec. The smoke spec suggests meals on
the fake model and saves one as a recipe. Phase 6 added about 0.4 kB to the entry's JS (128.35 kB of its 129 kB
budget at the end; the budget was raised on 2026-12-14 for an unrelated change) and 0.4 kB to its CSS (7.01 kB). On the
last prompt, Sonnet 5.5 passed every case of the owner's eval run: a batch of ideas cost about 2.6¢ (four invented
households, $0.10 in all, against the plan's estimate of 5–15¢). Opus 5.5 passed 3 of 4 for about 2.8 times the
cost, so Sonnet 5.5 stays the generation model.

The owner settled this section's open questions on 2026-12-08 (task doc, "Decided with the owner"):
- Ideas are sale-first, and the prompt names on-sale items in the app's own words, never Kroger's descriptions,
  prices or ids. That's assumed allowed until Kroger answers a follow-up question.
- A **Suggest meals** button writes three dinners (two close to home, one new), kept for seven days. They show in a
  horizontal row above "Good this week", marked by sales as recipes are, with no cost per serving.
- Ideas work without a store. Spend is capped at $3 a user and $20 in all each month.
- Saving an idea opens the recipe editor. "Not for me" hides the card without replacing it.
- The small model tags each recipe's cuisine.
- The `itemAliases` cache below is replaced by suggested combines on Purchase history, which the user confirms.

Further departures, each explained in the task doc's Decisions:
- structured outputs (`output_config.format`) rather than a tool schema;
- metering in dollars rather than tokens;
- batches that keep item keys, not product ids;
- tastes worked out on read from what's already stored;
- saved ideas as ordinary recipes, with no structured quantities alongside.

The build departed further in these places, each explained in the task doc's Findings:
- **Three batches a week, not a cooldown** (owner decision, 2026-12-14): the first and two refreshes, the week turning
  at Monday 00:00 UTC, and no dish repeated within the week (T6).
- **Product rules are applied when the groceries are bought**, not by the model: a gluten-free household's idea names
  "spaghetti". "Gluten-free" is dropped from item keys as "organic" is, so a gluten-free product matches its item
  exactly and the rule picks it (owner decision, T6).
- **Receipt photos have a switch of their own**, `LLM_RECEIPT_PHOTOS`, off until the API's input retention is read
  (T5).
- **Ideas answer their main ingredients**, so Not for me can offer them, and a saved idea keeps its cuisine as the
  model's (T8).
- **Learned tastes are chips** under More of, Less of and Never, in a section named **Meal ideas** rather than "What
  Chexter has learned", chosen by the owner from a prototype. A protein an ingredient already stands for isn't shown.
  The profile's `likes` and `dislikes` are gone; `forgottenTastes` and `neverSuggest` hold the user's corrections (T9).
- **The product check sends numbered pairs, never product ids,** keeps its verdicts per user rather than shared, and
  its call outlives the load that started it: a load waits 3 seconds, and the next one has the verdicts (T10).
- **A recipe renamed is tagged again**: the name is the model's strongest clue to its cuisine (T3).

The sections below are kept as first written; where they differ, the task doc wins.

**Acceptable use (2026-12-01):** suggestions read deals through Phase 5's live, user-started search, so they are
generated on demand rather than by a weekly background job. Drafts saved in `suggestions` keep the deal's item and
product id, not Kroger's prices or descriptions, and are priced again when shown. Product data on a card is shown as
Kroger returns it. See the deep dive's [Acceptable use](kroger-api-deep-dive.md#acceptable-use-read-2026-12-01).

**From Phase 5's redesign (2026-12-02):** there is no Deals screen, so suggestions live in Meal planning, beside
Phase 5's "Good this week" row. Sales are a reason to cook something, never a list to shop from.
- **Exploration moves here.** The owner wants a little room for meals outside their usual. Each load gets up to 10
  searches on top of Phase 5's 40, to check a few ideas outside the user's usual meals for sales. Ideas with a sale
  show labeled as something new.
- **How ideas meet sales: open.** There are two ways to pair them:
  - *Sale first*: search everyday produce, proteins and pasta the user doesn't cook with, then have the model write
    ideas around what's on sale. Every idea has a sale.
  - *Idea first*: the model proposes a few ideas, then their main ingredients are checked. This is closer to "try a
    recipe and see", but some ideas will have no sale.

  Sale first gets more from the same 10 searches.
- **Phase 5's functions:** its term selection and recipe ranking take recipe-shaped input, so ideas go through the
  same matching and "Good this week" ranking as saved recipes.
- **Main ingredients only, as in Phase 5:** produce, proteins and pasta anchor a suggestion; dairy, eggs and pantry
  items on sale don't.
- **Ranking:** "ranked by staple score" in step 1 below becomes ranked by recipe use and, for exploration, by
  discount.
- **Stock counts (owner decision, 2026-12-02):** Phase 5 ignores an out-of-stock product on sale, since a sale the
  user can't buy is no reason to cook. Suggestions weigh stock the same way: an idea isn't anchored on an
  out-of-stock product, and step 3's live pricing reads each product's stock level, down-ranking a draft whose main
  ingredients are out of stock at the user's store and saying so on the card.

### Pipeline

1. **Assemble context** (deterministic, pre-LLM): this week's deals ranked by staple score (ingredient-level:
   "chicken thighs $1.99/lb, 33% off"); profile summary (top likes/cuisines, product-type rules phrased as
   preferences — "pasta should be gluten-free", "prefers organic produce"); recent meal-plan history (avoid
   repeats); servings and time budget.
2. **Generate:** Anthropic API (`claude-sonnet-5-5`), structured output via a tool schema:
   `title, description, cuisine, totalTimeMinutes, servings, ingredients[{name, itemKey, quantity:{numeric,unit},
   saleAnchor?}], steps[], tags[]`. N=5 drafts anchored on distinct deals.
3. **Verify and price — deterministic, but corrective rather than rejecting:**
   - Resolve each ingredient toward products through the preference layers (GF pasta substitutes in at this step,
     organic variants chosen per quality tier). Note substitutions on the card ("made GF-friendly").
   - Price through Phase 5's live search (its in-memory cache answers a repeat within the hour); compute estimated
     cost and savings. A draft whose sale anchor doesn't actually price as a deal goes back with the reason — max 2
     revision rounds, then show what passed.
   - A draft leaning on a heavily-avoided item isn't discarded — it's down-ranked and the card says why.
4. **Rank:** savings × like-weight overlap × staple familiarity × novelty-vs-history. Mix: mostly close to home,
   one stretch pick labeled as such.
5. **Present cards:** "uses chicken thighs — 33% off", est. cost/serving, familiarity cue ("you buy 7 of 9
   ingredients regularly"), actions **Save**, **Add to this week**, **More like this**, **Not for me** (reason
   chips: ingredient / cuisine / too long / other).
6. **Learn:** every action is a signal event feeding the Phase 4 weights; "Not for me: cilantro" offers the
   opt-in "never suggest cilantro again".
7. **Save:** a saved draft becomes a normal recipe. Today's recipes store ingredients as free-text `quantity` and
   `storeQuantity` strings, so saving maps the draft's structured quantities into that shape (and keeps the
   structured values and `itemKey` alongside, which 4d and the cart builder then use directly).

### Infrastructure

- Server-side Anthropic key; per-user token metering (`llmUsage` collection) with a monthly budget guard.
- Suggestions cached per user per week; regenerate button with cooldown. Feature-flagged: no `ANTHROPIC_API_KEY`
  → panel hidden, everything else works.
- `suggestions` collection keeps drafts + validation results + feedback — doubling as the eval set for prompt
  iteration.

### Item keys from Claude (moved from Phase 4, 4.0)

_Replaced (owner decision, 2026-12-08): suggested combines on Purchase history (T7). The small model looks over one
user's own items and suggests ones that seem the same; the user confirms each, and it becomes an ordinary combine.
Item keys stay deterministic, and no typed text is shared between accounts. There is no `itemAliases` collection._

Phase 4's `normalizeItem` is deterministic, and a per-user rename or combine on Purchase history (`itemSettings`)
fixes the keys it gets wrong. With the model adapter here, the 4.0 fallback can be built: where the function can't
decide (an unfamiliar ingredient, odd phrasing), Claude proposes the key once, and the result goes in a global
`itemAliases` cache keyed by the raw text, so the same text always maps to the same key afterward. A user's own
combine still wins over the cache. Events keep their `rawText`, so stored keys can be recomputed if the mapping
changes (phase-4-tasks.md, Deferred).

### Ambiguous product matches

_Built in T10, with these differences ([task doc](phase-6-tasks.md#from-the-ambiguous-product-matches-work-t10-2026-12-16)):
the model is sent numbered pairs (`{ id, ingredient, product, categories }`) and answers `{ id, ingredient, sameItem }`,
so no Kroger product id reaches it. A load waits 3 seconds for the verdicts, but the call carries on for up to 30, and
its verdicts are kept (in memory, per user, for an hour) for the next load. Only pairs that could mark something are
sent. The relevance table moved from the shared tests to `packages/shared/src/product-matches.ts`, since its
`ambiguous` rows are the eval set (`llm:eval -- --kind productCheck`). The owner turned it on in production on
2026-12-16, before Kroger's answer, while the app has only invited users._

Phase 5's `matchProductToItem` answers `exact`, `close` or `null`, and `null` drops the product, so a real deal can be
missed where code can't tell. With the model adapter here, the matcher gains a fourth answer, `ambiguous`, and a
quick model check settles those pairs.
- **What's ambiguous:** the item's words appear in order, as whole words, in the product's item key, but a missing
  type leaves the check undecided. Either the item's type is unknown and the product's key doesn't end with the item
  key, or the product's type is `null`. Everything else stays as Phase 5 decides it: `exact` and `close` count
  without the model, and types that disagree are still `null` ("tomato sauce" for `tomato`).
- **The check:** one call per Meal planning load, after the searches, with every ambiguous pair: the item key and the
  product's description and categories. It uses the small extraction model with structured output validated by Zod,
  one `{ itemKey, productId, sameItem }` per pair. A pair counts only when `sameItem` is `true`, and then as `close`.
- **Limits and fallbacks:** at most `AMBIGUOUS_CHECK_MAX` pairs a load (recommended 60), from the items in the most
  recipes first. The rest stay `null`. The call is metered in `llmUsage` against the monthly budget. A timeout
  (recommended 3 seconds), an error, a refused budget or `LLM_MODE` off leaves every pair `null`, and the marks load
  without them, exactly as in Phase 5.
- **Nothing kept:** verdicts live only beside Phase 5's in-memory search cache and go with it. The Acceptable Use
  Policy prohibits storing data derived from customer searches.
- **Ask Kroger first:** sending product descriptions to Anthropic may count as "sharing data derived from customer
  searches". It wasn't among the questions sent on 2026-12-02. Build the check behind `LLM_MODE`, but don't turn it on
  in production until Kroger answers.
- **Tests:** Phase 5's relevance table gains `ambiguous` rows, each with the verdict expected from the model. They are
  the check's eval set too, and a near miss that becomes `ambiguous` must get `false`. With the fake model adapter:
  `true` counts as `close`, and a timeout, a refused budget and `LLM_MODE` off each give Phase 5's results.
- **Phase 7** reuses the check for the cart builder's unclear matches, waiting up to 30 seconds in a build
  ([agent-shopping-spec.md](agent-shopping-spec.md#where-an-llm-helps)).

### Learned weights and their screen section (moved from Phase 4, 4c)

_Built in T9 as **Meal ideas** in Preferences. Tastes aren't stored weights: they're worked out on each read from
planned meals, saved recipes and idea feedback, fading with a 90-day half-life, so the profile's `likes` and
`dislikes` were removed. A taste forgotten is kept as `forgottenTastes` (its older signals ignored), and the
never-suggest list as `neverSuggest`. The ledger feeds familiarity, not tastes. Brand swaps don't feed them
either: Phase 7 ruled that out._

The profile's `likes` (ingredients, cuisines, proteins) and `dislikes` exist as empty fields. This phase fills them,
recency-decayed, from suggestion feedback (Save, More like this, Not for me with its reason) and from the history
Phase 4 already keeps: recipes saved, meal plans, and the purchase ledger. Phase 7's brand swaps in cart review feed
them too. Ranking (step 4 above) reads them. Preferences gains a "What Chexter has learned" section that shows each
weight in plain language with a remove button, and the opt-in "never suggest cilantro again" list from step 6.

### Receipt photos and screenshots (moved from Phase 4 T11)

_Built in T5, behind its own switch, `LLM_RECEIPT_PHOTOS`, as well as `LLM_MODE`. The browser makes each photo a JPEG
(so HEIC needs no server handling), up to four at once, and nothing of a reading is kept._

Purchase history's "Add from a list" reads a pasted receipt (Kroger's Purchase History → details → Receipt), but a
paper receipt can't be pasted. With the model adapter in place, a photo of one, or a screenshot, is read into the
same rows the paste gives (name, brand, quantity, UPC when shown) and goes through the same preview and
`POST /api/purchases/bulk`. A good first use of the adapter: small, checkable, and behind the same flag and budget.
Send the image only and keep none of it (receipts show the store, the card's last digits and the loyalty number).
Upload handling: HEIC from iPhones, a size limit, several screenshots for a long order. See phase-4-tasks.md, T11's
findings.

**Done when:** ~~weekly cards cite real deals ranked by your actual buying history, product-type rules visibly shape
ingredient resolution (GF pasta, organic produce), and two weeks of "not for me" shifts what appears~~ (revised in the
task doc) "Suggest meals" writes three dinner ideas, built around your store's sales when you have one and marked like
your recipes. Your product rules decide which sales count: with "pasta: always gluten-free", only a gluten-free
pasta's sale anchors an idea. Two weeks of "Not for me" visibly shift what appears, and Preferences shows why. The
first two parts are built and tested on the fakes; the two weeks are the owner's production check.

---

## Phase 7 — Load my Kroger cart

The [cart-builder spec](agent-shopping-spec.md) executes here, per user, triggered from meal planning.

**Status:** built 2026-12-24 ([phase-7-tasks.md](phase-7-tasks.md), 8 tasks, T1–T8, in five batches; planned
2026-12-16). Everything is tested on the fakes; no send to a real Kroger cart through the app is recorded yet.
Still open, and the owner's (none is recorded as done at close-out):
- C1: the app's callback registered in Kroger's portal, and a `TOKEN_ENC_KEY` per environment. Until production has both
  settings, a cart can be built and reviewed there but not sent.
- C2, the live cart probe (`pnpm kroger:auth-probe -- --cart-probe --location <id>`). The sender rests on what it checks:
  items per call, pounds for items sold by weight, and whether a refused call adds nothing.
- C3, the production check: a real week planned, reviewed and sent, which is the done-when below.
- Kroger's reply to the questions sent on 2026-12-02. The owner decided on 2026-12-16 to assume yes to all of them, the
  three conflicts below included, since the app has only invited users. The task doc lists what changes on a no
  ([Decided with the owner](phase-7-tasks.md#decided-with-the-owner-2026-12-16)).

What landed:
- The cart's contracts, package math and picking as pure functions (T1): `@todo-app/shared/cart-runs`, `package-math`
  and `cart-picking`, each with a table of cases. One key per product code, so a receipt's code and Kroger's match.
- The Kroger sign-in (T2): OAuth with PKCE for `cart.basic:write` only, tokens sealed with AES-256-GCM, refreshes
  serialized per user, and a feature of its own (`features.krogerCart`), so a deploy without the settings still offers
  the build and the review.
- Product ratings (T3): approved, tried or rejected, per item, set in Purchase history or the cart's review.
- Cart runs (T4): one open run a user, built in the background from the Groceries list, rebuilt in place with the user's
  choices kept, and every review action.
- The send (T5): chunks of 25, one call at a time, each line recorded as added, rejected or unknown; the purchase,
  the tried mark and **Mark these done** after it; and a sweep that finishes what a restart cut short.
- The **Kroger cart** screen (T6), and connecting, sending and what follows (T7), built from a prototype the owner
  approved.

Every new view, dialog and state passes the axe scan and has a keyboard-only spec. The smoke spec builds the week's list
into a cart, connects the fake account, sends it, and finds the purchase counted once after its task is completed. The
entry's JS went from 128.35 kB to 128.75 kB, and its budget from 129 kB to 130 kB (T6). The cart is a lazy chunk of its
own.

The build departs from the steps below in these places, each explained in the task doc:
- **Every active Groceries task, not one week's.** The list holds what's left to buy, so a run takes all of it, up to 100
  lines. The week is kept only for display and metrics.
- **Statuses:** `building` and `failed` were added. There's no `discarded`: a run that isn't wanted is deleted.
- **The review is a screen of its own,** with a nav item, since a run can be returned to until it's sent.
- **A refused call of several items isn't split and retried** (step 4). Whether it added its good items isn't known until
  C2, so its lines are `unknown`, and sent again only when the user asks, each in a call of its own. A line refused alone
  is `rejected`, and can't be sent again from that run.
- **"Sent before" is per purchase, not per run:** the warning covers any item another run sent in the last 14 days.
- **A sent run doesn't keep its candidates.** They're deleted at the first send, all but the one chosen for each line,
  sent or not. The run itself goes after 180 days.
- **Brand swaps teach nothing.** They don't feed learned tastes (ruled out: a brand says nothing about what to cook), and
  two swaps to one brand don't offer a prefer rule (not built). A product's rating is the brand memory instead.
- **The model doesn't read messy amounts.** An amount code can't read asks for a count in the review.

**Metrics for Phase 8** ([Owner metrics](#owner-metrics-decided-2026-12-14)): each task's outcomes are kept as codes and
counts, on the run (its lines by how each was picked, why it needed a look and how its send went; its sends and calls by
outcome) or in the log lines named under "Metrics" in the task doc's Findings. Nothing about a product goes into a
metric. Which counts are kept is under Owner metrics.

**The policy's conflicts (Acceptable Use Policy, read 2026-12-01).** The Cart section prohibits "tracking, sharing, or
storing data derived from items added to a customer's cart", and allows only temporary storage, gone when the user
closes the app, for showing what was added. Read strictly, three parts of what was built conflict:
- step 5's `cartRunSent` purchase event carrying the sent product's UPC and brand (and the brand memory it builds);
- `cartRuns` kept as documents after the send, with each line's product and send result;
- marking a sent product "tried" on the item's settings.

Product approvals by thumbs up are the user's own statement, not cart data, but they store Kroger UPCs. The owner asked
Kroger about the purchase signal and approvals on 2026-12-02 (Phase 5's open question 6). All four are built on an
assumed yes. A no undoes each with a small, contained change, listed in the task doc.

The plan as it stood before the task doc:

1. **Entry:** a planned week with a generated list shows **"Build Kroger cart"** → creates a `cartRuns` doc from
   the week's Groceries tasks (structured quantities from 4d). It takes every active Groceries task whose item is
   bought at Kroger, which is any item with no store set. The store is remembered per item, not per recipe
   (decided 2026-11-23; [phase-4-tasks.md](phase-4-tasks.md) T13). A toggle includes the other stores' items too.
   Not offered to a user who turned Kroger off (the profile's `krogerOptOut`, 2026-12-09): for them an item with no
   store is bought at their usual store, not Kroger.
2. **Matching:** ingredient → product by live search at the user's store, through Phase 5's cached adapter, with
   Phase 5's `matchProductToItem` and `productTags` (see the [cart-builder spec](agent-shopping-spec.md)'s "What
   Phase 5 built for this"); unit and package-size math.
   Picking follows the [cart-builder spec](agent-shopping-spec.md)'s "Choosing the product" (decided 2026-11-23):
   - Only **approved** products are auto-picked. A product is approved by a thumbs up, or by confirming it as the
     product for a brand already in the user's history. Its other sizes count too.
   - Among approved products, the cheapest per unit wins, sale prices included, when the surplus stays small.
   - A cheaper product that isn't approved is offered in review, never picked. Buying it marks it **tried**, not
     approved, and the next run asks for a thumbs up or down.
   - Items with nothing approved fall back to product-type rules, then quality tier, marked "new for you".
   - "Avoid" and thumbs-down products are never auto-picked but appear among swappable candidates.
   - Confidence below threshold → `needsReview`.
3. **Review screen:** matched product, size, price, quantity per line; swap from stored candidates; "skip —
   already have it"; "buy elsewhere", which sets the item's store so it stays out of later carts; "switch this
   time" to a cheaper option; a thumbs up or down for a product tried last time; running estimated total;
   needs-review grouped on top, then lines with a question; fully keyboard operable.
4. **Send:** Kroger OAuth (authorization-code + PKCE, `cart.basic:write`, per-user tokens encrypted at rest) →
   `PUT /v1/cart/add` with `{ items: [{ upc, quantity }] }` (verified live: returns `204`, empty body) → success
   screen with *our* estimated total and a deep link to the Kroger app/site. **No checkout, ever.**
   - **No cart read-back exists** (`/cart` is 404; `/carts` needs an unavailable scope), so a 204 is the only
     confirmation. A run is marked `sentToCart`, the success screen says "added N items, review in your Kroger
     cart", and re-sending the same run warns that it will *add again*, not sync.
   - **Token handling:** access tokens last 30 min; refresh tokens **rotate on every refresh** (confirmed live; see
     the deep dive). Persist the new refresh token atomically and encrypted before using the new access token, and
     serialize refreshes per user (a per-user lock; the `krogerTokens` write is the source of truth). If a refresh
     fails, mark the Kroger link `needsRelink` and show a "Reconnect Kroger" button instead of failing the send.
   - Send in chunks and record each chunk as `added`, `rejected`, or `unknown`, so a mid-run failure leaves a
     precise "N of M added" state. **Never auto-retry an ambiguous failure** (timeout, 5xx, dropped connection): the
     add may have gone through, and a retry would add those items twice. Only a definite rejection (4xx validation)
     is safe to retry. An `unknown` chunk stops the run and tells the user which items to check in their Kroger cart,
     with a manual "send these again" button.
   - To verify before building the sender: how many items one call accepts, and what `quantity` means for items
     sold by weight (`soldBy` other than `UNIT`, e.g. meat and produce).
5. **After send:** each line upserts a purchase event keyed by its task's `occurrenceKey` with source
   `cartRunSent` (this is how brand memory and staple scores compound). Because completion upserts the *same* key,
   the "mark all done" action offered on the success screen, or completing tasks later, only enriches these events
   and never counts the purchase twice (see 4b). Tasks stay open until shopped.

Tests: matching/unit math and the approval rule as pure-function units; e2e against the fake Kroger adapter —
happy path, needs-review flow, a cheaper option switched to and then rated on the next run, OAuth-declined,
double-send warning, and a timeout mid-run (no auto-retry, run ends in "check your cart").

**Done when:** finish planning Sunday night, tap one button, review the lines in under two minutes, and the cart
is waiting in the Kroger app.

---

## Phase 8 — Hardening, gaps and owner metrics

The last phase of the original v2 plan: make what's built safe to leave running, close the gaps earlier phases left, and
show the owner how the app is doing. New features are Phase 9.

**Status:** not planned in detail yet (no task doc). Revised 2026-12-25 after a check of Phases 1–7 against the code:
work already done was taken out, and things that had been dropped along the way were added.

**Already done, so no longer listed:** rate limits on the auth and invite routes (Phase 1) and on the whole API
(2026-12-03); Kroger tokens sealed with AES-256-GCM (Phase 7 T2); request IDs in the logs (Fastify's own); Railway's
health check on `/health`; the documented deploy (README, "Deployment"); app icons (Phase 3); the expired, used and
revoked invite pages (Phase 1); a reduced-motion rule over every animation (Phase 2); the app's own confirmations
(2026-12-14); and live scripts kept opt-in and out of CI. A 404 page isn't needed: an unknown path opens the app.

### Before it starts (the owner's)

These can change code or lose data, so they come before the hardening:
1. **Backups.** Set them up and test a restore (see [Deployment topology](#deployment-topology)). The app is in use, and
   the purchase ledger and preferences can't be recreated.
2. **Phase 7's checks** ([task doc](phase-7-tasks.md#the-owners-checks)), in order: C1 (the callback and the key), C2 (the
   live cart probe), C3 (a real week's cart). C2 may change how a cart is sent.
3. **Phase 5's** ([task doc](phase-5-tasks.md#the-owners-checks)): the loyalty-card week (C2) and the production check.
4. **Phase 6's** ([task doc](phase-6-tasks.md#the-owners-checks)): how long the API keeps inputs (C2), receipt accuracy
   (C3), and the production check's two weeks of meal ideas. The two weeks can wait until the counters below are live,
   so they're counted.
5. **Phase 4's production check** ([task doc](phase-4-tasks.md#production-check-record)): a real week's list, a repeating
   task and a product rule. It can be done alongside C3.

Kroger's reply is still awaited, and blocks nothing.

### Security

- **Key rotation for `TOKEN_ENC_KEY`** (left to this phase by Phase 7): a previous key that still opens stored tokens while
  new ones are sealed with the current key. Without it, changing the key signs every user out of Kroger. It takes three
  steps, written up in the README:
  1. Deploy with the new key for opening only. During a deploy the old instance keeps serving, and a token it can't open
     marks the link `needsRelink`, so every instance must know the new key before anything is sealed with it.
  2. Deploy with the new key sealing and the old one still opening. Then run a one-time pass that seals every
     `krogerTokens` record again, each only if it hasn't changed since it was read. Tokens are otherwise sealed again only
     when they're refreshed, so an idle user's would stay under the old key.
  3. Remove the old key once no record needs it.
- **CSRF review.** One hook in `app.ts` refuses any write whose `Origin` isn't the app's. Check that nothing gets around
  it, with a test that walks every route. GETs skip the hook, and a page on a sibling subdomain can send one with the
  user's cookie, so the test also keeps a list of every GET, marked read-only or not, and fails on one that isn't listed.
  Not read-only today:
  - `GET /api/kroger/callback` links an account, guarded by its `state`;
  - `GET /api/recipe-deals` spends the Kroger budget and can call the model; `GET /api/kroger/stores` and `/store` can call
    Kroger;
  - `GET /api/cart-runs/current` and `/:id` repair a stuck run, and `GET /api/kroger/connection` can mark a link
    `needsRelink`.

  All but the callback should refuse a request whose `Sec-Fetch-Site` says it came from another site or subdomain.
- **Dependency audit:** clear the open Dependabot alerts, and have CI fail on a new high or critical one.
- **One place for `userId` scoping.** Route all domain-data access through a per-user collection wrapper rather than
  scoping each query (today `test/isolation.test.ts` is the safety net, and client-supplied references go through
  `userOwns` in `db/collections.ts`).

### Accounts

Deferred in Phase 1 and never picked up. Today the only way to change an account is the `reset-password` script.
- **Change password** in the app: asks for the current one, signs out the user's other sessions, and is rate limited as
  sign-in is.
- **Delete my account:** removes the user and everything stored under their `userId`, Kroger tokens included. A test
  fails when a new per-user collection isn't covered, and work still running (a batch of ideas, a cart send) can't write
  anything back afterward. Invites are kept by who made them (`createdBy`), not `userId`, so an admin's unused links are
  revoked too: no other admin can see or revoke them. The last admin can't delete their account.
- **Remove a user** (admin): the Invites screen gains a list of the people who joined, where an admin can turn off
  someone's access, which signs them out at once, or delete their account. Either one revokes the person's unused invite
  links, and neither works on the last admin. The list has admin routes of its own and shows while signups are off:
  `/api/invites` doesn't exist unless `SIGNUP_ENABLED` is true, and the screen then says only "Invites are turned off".
- **Not included:** self-service password reset and email verification, which need an email provider. The script stays the
  way to recover a forgotten password.

### Lists

- **Rename, recolor and archive a list.** Archiving was in the [PRD](prd-spec.md) (3.2), so a finished packing list isn't
  lost. The API does all three (`PATCH /api/buckets/:id`), but no screen calls it: a list can only be deleted, with its
  tasks. Needs an edit dialog, a place to see archived lists and bring one back, and rules for an archived list's tasks,
  which nothing treats differently today:
  - **They're kept.** The hourly purge deletes any completed task with a due date after 7 days, whatever list it's in, and
    `listTodos` hides it. Both should skip archived lists, and the 7 days start again when a list comes back.
  - **They're out of sight.** Open ones still show on Priorities and Due date (`flaggedTodos` and `dueDateSections` in
    `useTodos.ts`), as Overdue once their day passes. They should be hidden until the list comes back.

### Errors and ops

- **A crash screen.** An error while drawing Priorities, a list or Due date blanks the whole page, since only the lazy
  screens have an error boundary (`LazyScreen.tsx`). Add one around the app, with Reload. The lazy screens' own boundary
  catches everything, so a crash in Meal planning, the Kroger cart, Purchase history, Preferences or Invites shows "This
  screen couldn't load" and would never reach the new one. It has to tell a failed load, which keeps today's message and
  Try again, from a crash, which shows the crash screen and is reported.
- **Error alerting.** The owner hears about server errors, failing sweeps and browser crashes. Browser errors never reach
  the server today, so they need a small rate-limited route of their own that carries no user data. An outside service
  would need a change to the content security policy, and would receive the data.
- **Uptime.** `/health` answers without checking the database, and Railway asks it only while deploying. Have it ping
  Mongo, and point an outside monitor at it. It's outside `/api`, so no rate limit counts it: requests share one ping, and
  its answer is kept a few seconds, so asking in a loop can't load the database.

### Coverage

- Coverage reported in CI, with thresholds that only go up, on `packages/shared` and the backend's services.

### Polish and known bugs

- **Loading and failed saves:** placeholders on the screens that still show only a line of text (Purchase history and the
  Kroger cart have them), and a **Try again** on a failed save, which the error banner doesn't offer. A pass over the empty
  states.
- **Turn Kroger off** in Preferences looks like a plain browser button until Meal planning has been opened: the style it
  needs is in `MealPlanning.css` (Phase 7 T7's findings).
- **Adding a purchase can count it twice:** `POST /api/purchases` answers 500 when the purchase was saved but its item's
  rebuild failed, and trying again adds another. The bulk route already handles this (Phase 4, Deferred).
- **A monthly repeat can move to an earlier day:** one accepted from a suggestion on the 29th–31st, when the next month is
  shorter, stays on that month's last day from then on (Feb 28, then Mar 28). The fix is an `anchor` on create (Phase 4,
  Deferred).

### Owner metrics (decided 2026-12-14)

The owner wants to see how the app is working: whether meal ideas are used, and how efficient and effective the
models are, so they can adjust prompts, limits and budgets. Settled with the owner:
- **An admin-only Metrics screen** beside Invites, behind `requireAdmin`. It works on a phone; no terminal or database
  access needed.
- **Totals for the whole app only.** No row, filter or chart per user, and never a title, item, prompt, answer or
  product: counts, rates, costs and times. With a handful of invited users, a total of one would still show what one
  person did, so a figure under a small floor (say 3 users) shows as "too few to show".
- **Comprehensive, by week** (the last 12 weeks, with this month beside its budgets):
  - **App use:** active users, tasks added and completed, meals planned, shopping lists generated, purchases
    recorded, by source (paste, photo, cart).
  - **Meal ideas, quality:** batches by status and why they failed; how often each check fails (Phase 6 T6's
    `DRAFT_CHECK_LABELS`, from the codes each batch keeps); drafts passing first time, after a revision, and dropped;
    time to write a batch; each by prompt version and model.
  - **Meal ideas, use:** ideas shown, saved, saved and planned, More like this, Not for me by reason, never-suggest
    additions, refreshes used each week, and the share of batches written with sales.
  - **Models, cost and efficiency:** calls, tokens and dollars by kind and model (`llmUsage`), against the $3 and $20
    caps; cost per batch and per saved idea; cuisine tags, receipt readings, suggested combines and product checks,
    with how often each succeeded.
  - **Kroger:** calls against the daily budgets (`krogerUsage`), sale checks by outcome, terms checked and skipped.
  - **Kroger cart** (Phase 7). Counts and codes only. All of these are kept, since Kroger's answers are assumed yes; a no
    on cart data drops the two counted from items sent, the lines by send result and the tasks finished:
    - builds by outcome and failure, how long they take, and terms not searched in time;
    - lines by how each was picked (approved, a brand to confirm, new for you), by why it needed a look, by who chose the
      product (the picker, a cheaper option, a swap, a search), and skipped by reason;
    - sends, first and follow-up, by outcome and what stopped them; cart calls by outcome, and Kroger's refusal codes;
      the time from build to send;
    - lines by send result, and tasks finished with **Mark these done**;
    - sign-ins by outcome, links that needed signing in again and why, and disconnects;
    - products rated up, down and cleared, from the cart and from Purchase history.
- **Where the numbers come from:** what's already stored where it lasts the 12 weeks (batches, sent cart runs),
  worked out on read. Everything else (a sale check's outcome, a receipt reading's rows, a batch's time, and what's
  listed below) goes into one new collection of daily counters, app-wide, with no user id: a `countMetric(name, by)`
  helper any module calls. Phase 6's tasks named theirs (each task's "Metrics" note in
  [phase-6-tasks.md](phase-6-tasks.md)'s Findings), and so did Phase 7's ([phase-7-tasks.md](phase-7-tasks.md)'s). A sent
  cart run is kept 180 days, longer than the 12 weeks shown.
- **The counters ship first,** as Phase 8's first task, and the screen later. Counting starts when they ship; nothing is
  backfilled from logs.

**What the stored data can't answer** (checked against the code, 2026-12-25). This corrects the sources named above:
- **Kroger calls:** `krogerUsage` rows go after 35 days, short of 12 weeks. Keep them about 100. MongoDB refuses to
  create an index that exists with a different TTL, and the server creates its indexes at startup, so the change needs a
  `collMod` or the next deploy won't start.
- **Model use by week, kind or model:** `llmUsage` is one row a user a month, with calls by kind, but tokens and dollars
  only in all, and no model. It stays as the budget's record; the weekly split comes from counters.
- **Tasks added and completed:** completed tasks are purged and tasks can be deleted, so both are counted as they happen.
  So are shopping lists generated.
- **Cart builds, meals planned, recipes saved and purchases** are counted as they happen too, or a past week would shrink.
  A new build deletes the failed runs and rebuilds the open one in place, Discard deletes a run, and recipes, planned
  meals and purchases can be deleted.
- **After an account is deleted,** counters keep their totals. The figures read from batches and sent carts lose that
  person's share, which is accepted: their data is gone.
- **A batch's drafts dropped, its time and its model** are only in the log or not kept at all. Its cost and prompt
  version are on the batch, with the failed checks of the ideas it kept.
- **Active users:** a counter with no user id can't tell one person twice from two people. Keep the last active week on
  the user, and count them once when it changes.
- **The 3-user floor,** for the same reason, can't be worked out for each counted figure. See
  [open question 6](#open-questions).

**Done when:** a restore from backup has been tested; a user can change their password and delete their account, and an
admin can remove one, with signups on or off; a list can be renamed, and archived and brought back with its tasks; a crash
on any screen shows a way back and reaches the owner; and the Metrics screen shows a week's real numbers.

---

## Phase 9 — Reminders and recipe import

Two features moved up from [Other useful features](#other-useful-features-not-scheduled). They don't depend on each other,
so either can ship alone or be dropped.

**Status:** proposed 2026-12-25, not planned in detail yet.

### Due-date reminders

Tasks have had due dates since the first version, but the app only shows them when it's opened.
- **One notification a day,** at a time the user picks, when something is due or overdue. Due dates are days with no time,
  so there's nothing to remind at a finer grain. Turned on per device, in Preferences.
- **On an iPhone** it needs the installed app and iOS 16.4 or later. Where it can't work, Preferences says so.
- **What it needs:**
  - Web Push keys (new environment settings) and a collection of subscriptions, one per device;
  - `push` and `notificationclick` in the service worker;
  - the user's time zone, which the server doesn't know today;
  - a sweep on `startSweep`, which skips archived lists. It claims the user's day with one conditional update before it
    sends: during a deploy two processes sweep at once, and recording the day afterward would let both send. A crash in
    between loses that day's reminder rather than sending two. No `jobs` collection.
- **A subscription lasts as long as its session.** It keeps the session's id, and the sweep sends only while that session
  is live and the user active, and deletes it otherwise. That covers every way a session ends: signing out, a changed or
  reset password, access turned off, a deleted account, and expiry. A lost phone stops getting task names as soon as its
  session is ended. Sessions last 14 days, and reminders stop with them. When the same user signs in again on that device,
  the app attaches its subscription to the new session; when someone else does, it drops it.
- **A subscription's address is the browser's word.** The server posts to the `endpoint` the browser sends, so an invented
  one could aim it at Railway's private network. Accept only `https` addresses at the push services browsers use (Google,
  Mozilla, Apple, Microsoft), checked when saving and again when sending, follow no redirects, and cap how many
  subscriptions a user can keep (`lib/user-limits.ts`).
- **Privacy:** notifications show on a lock screen, so whether they name tasks or only count them is the user's choice.
- **Not included:** "new deals are in". It would need a search the user didn't start, which Kroger's policy rules out.

### Recipe import from a link

- **Paste a link, check it, save it.** The server fetches the page and fills in the recipe editor; nothing is saved until
  the user saves. The recipe keeps its link.
- **Structured data first.** Many recipe sites publish the recipe in a standard form (schema.org `Recipe`), which needs no
  model. The model reads the page only when that's missing, metered in `llmUsage` and inside the monthly caps. With
  `LLM_MODE` off, the first way still works.
- **Ingredient lines have to be split.** The standard form gives each ingredient as one line ("2 cups diced onion"), while
  the editor needs a name and an amount, and refuses a row without one. A parser in `packages/shared`, built on
  `parseLeadingAmount` (`amounts.ts`), takes off the amount and its unit, with no model. A line it can't split goes in as
  the name, marked for the user to add an amount. The amount to buy is left blank, so the recipe amount is used for both
  until the user changes it.
- **Fetching an address a user typed is the risk.** Only `http` and `https`, only public addresses (checked on every
  redirect, on the address actually connected to), with size and time limits and no cookies. Imports have a per-user limit
  of their own, from `createRateLimit` in an `onRequest` hook, as cart builds and meal ideas have: the API-wide limit
  alone would allow 120 fetches a minute. The page's text is untrusted: the model gets no tools, and its answer is
  checked against the schema.
- **When a site refuses the server,** the user can paste the recipe's text instead.

**Done when:** a phone gets one reminder on a day something is due, none on a day nothing is, and none after its session is
ended; and a link from a common recipe site opens in the editor with its steps, and each ingredient's name and amount,
filled in.

---

## Technical details

### Stack (current, kept)

pnpm workspaces · Fastify 5 + MongoDB 6 driver (no ODM) · React 19 + Vite 7 · Zod 4 contracts in
`packages/shared` · vitest + mongodb-memory-server (backend) · vitest + Testing Library (frontend).

### New backend modules

```
apps/backend/src/modules/
  auth/         # (existing) signup, login, sessions; argon2id via `argon2`
  invites/      # create/list/revoke, reserve/finalize/fence, signup reconcile
  profile/      # preference doc + product-type rules
  purchases/    # events + aggregates + derived scores
  kroger/       # store routes, recipe deals (Phase 5); the cart sign-in and its tokens (Phase 7). The adapter is lib/adapters/kroger.
  meal-ideas/   # context, Anthropic calls, check and revise, feedback (Phase 6). The adapter is lib/adapters/llm.
  tastes/       # learned tastes, forgetting and never-suggest (Phase 6)
  cart-runs/    # build, review, send, and the send's ledger effects (Phase 7)
apps/backend/src/jobs/   # lease-based worker loop (see Jobs)
```

### Key libraries to add

| Concern | Choice |
|---|---|
| Password hashing | `argon2` (argon2id, library defaults) |
| Rate limiting | `@fastify/rate-limit` (per-IP on login/signup/invite-consume) |
| LLM | `@anthropic-ai/sdk` (Phase 6): `claude-sonnet-5-5` writes ideas, `claude-haiku-5-5` makes the small calls; structured outputs (`output_config.format`), each answer checked again with Zod |
| PWA | `vite-plugin-pwa` (Workbox `injectManifest`; see [phase-3-tasks.md](phase-3-tasks.md)) |
| e2e | `@playwright/test` + `@axe-core/playwright` |
| Lint | ESLint flat config + `eslint-plugin-jsx-a11y` + Prettier |
| Token crypto | Built in Phase 7 (`lib/token-cipher.ts`): Node `crypto` AES-256-GCM, a fresh IV per seal, the user's id and field name as additional data, a version prefix for a later key change; key from `TOKEN_ENC_KEY` |

No queue/broker, no Redis, no ORM — scale doesn't warrant them.

### External-service adapters (the testing seam)

`KrogerClient` and `LlmClient` interfaces in `apps/backend/src/lib/adapters/`; real implementations wrap the
HTTP APIs, fakes serve canned fixtures. Selected by env (`KROGER_MODE=real|fake|off`, `LLM_MODE=real|fake|off`). Unit
tests hit pure functions; e2e runs fully offline on fakes; opt-in live scripts exercise the real APIs
(`pnpm kroger:smoke`, Phase 5; `pnpm llm:smoke` and `pnpm llm:eval`, Phase 6; `pnpm kroger:auth-probe -- --cart-probe`,
Phase 7). Phase 7 added `KrogerUserClient` beside `KrogerClient`, for calls made with a user's own sign-in, with a real
and a fake of its own, chosen by the same `KROGER_MODE`.

### Jobs (no new infra)

A `jobs` collection + an interval loop in the backend process with lease-based locking
(`findOneAndUpdate({ name, lockedUntil: { $lt: now } }, { $set: { lockedUntil: now+ttl } })`) so multiple backend
instances never double-run. Jobs: nightly price snapshot, weekly suggestion generation, the signup reconcile sweep (Phase 1), and the purchase
projection repair sweep (4b). Purchase events are never pruned.

_Revised 2026-12-01:_ the nightly price snapshot and the weekly suggestion run are dropped (Kroger's Acceptable Use
Policy; see Phases 5 and 6), so nothing scheduled needs the `jobs` collection yet. It arrives when a job does.
Phase 5 added no job and no sweep. Its searches run in the request that asks for them, and that visit's unfinished
searches run just after its answer. `krogerUsage` rows expire through a TTL index. Phase 6 added no job either (a
batch of meal ideas is written in the process that took its request), and one sweep, below. Phase 7 is the same: a cart
is built and sent in the process that took the request, with a heartbeat that tells stuck work from slow work, and it
added one sweep.

Until then, the sweeps are interval loops in the server
process, each safe to run twice on Railway's one replica. Phase 4 put the newer ones on a shared helper,
`startSweep` (`apps/backend/src/lib/sweep.ts`), which runs each at startup and on its interval and stops it between
items at shutdown:
- **Completion effects** (every minute, Phase 4): reruns the effects of a completed or reopened task still marked
  `effectsPendingSince` after a minute (the next occurrence of a repeating task, its purchase signal, its
  completion-log row).
- **Purchase projection repair** (every 10 minutes, Phase 4, 4b): rebuilds each item with an event left unprojected
  for over a minute.
- **Completed-task purge** (hourly, from before Phase 4): deletes completed tasks with a due date 7 days after
  completion.
- **Cuisine tags** (hourly, Phase 6 T3): tags up to 50 recipes not yet tagged for their current version: saved
  before tagging existed, missed by a restart, or whose tag failed and is due again.
- **Cart send effects** (every minute while Kroger is on, Phase 7 T5): writes the purchases and tried marks of a sent cart
  still marked `effectsPendingSince` after a minute, after settling a send that a restart cut short.
- **Signup reconcile** (Phase 1) keeps its own loop.

### New collections and indexes

| Collection | Key indexes |
|---|---|
| `users` | `email` unique |
| `invites` | `tokenHash` unique |
| `sessions` | `token` unique, TTL on `expiresAt` |
| `profiles` (Phase 4) | `userId` unique |
| `purchaseEvents` (Phase 4) | `(userId, occurrenceKey)` unique; `(userId, itemKey, at)`; `(userId, signals.ref)` to find a signal's event; `(userId, baseItemKey)` for combines; `(projectedAt)` for the repair sweep; no TTL |
| `purchaseItems` (Phase 4) | `(userId, itemKey)` unique |
| `itemSettings` (Phase 4) | `(userId, itemKey)` unique: the user's name, product type, combine (`mergeInto`) and store for an item, and from Phase 7 its product ratings (`products`) |
| `taskCompletions` (Phase 4) | `(userId, todoId)` unique; `(userId, titleKey, completedAt)` for repeat suggestions; TTL 180 days on `completedAt` |
| ~~`priceSnapshots`~~ | dropped (Acceptable Use Policy; Phase 5 searches live, cached in memory) |
| `krogerUsage` (Phase 5) | `(day, endpoint)` unique; TTL 35 days on `createdAt` (the day's first call). Call counts per endpoint (`cart` from Phase 7) and UTC day, nothing else |
| ~~`itemAliases`~~ | dropped (owner decision, 2026-12-08): suggested combines on Purchase history instead (Phase 6 T7) |
| `mealIdeaBatches` (Phase 6, in place of `suggestions`) | `(userId, createdAt)`; TTL a year on `createdAt`. The drafts, their checks, feedback and cost; sale anchors as item keys, nothing from Kroger |
| `cartRuns` (Phase 7) | `(userId, createdAt)`; `(userId)` unique where `open` is true: one open run a user; `(userId, sendStartedAt)` for "sent before"; `(effectsPendingSince)` where it's set, for the sweep; TTL on `expiresAt` (180 days after the last build or send, 7 for a failed first build) |
| `krogerTokens` (Phase 7) | `userId` unique. Both tokens sealed; nothing else about the Kroger account |
| `krogerSignIns` (Phase 7) | `userId` unique; `stateHash` unique; TTL 15 minutes on `createdAt` (the callback itself refuses one over 10). A sign-in in progress: the state's hash and the sealed verifier |
| `llmUsage` (Phase 6) | `(month, userId)` unique (a null `userId` is the app's row); TTL 400 days on `createdAt`. Calls by kind, tokens and estimated cost |
| `jobs` | `name` unique |
| existing domain collections | add `(userId, …)` compound prefixes |

### Environment variables

Existing: `MONGODB_URI`, `MONGODB_DB_NAME`, `FRONTEND_ORIGIN` (also used to build invite links), `COOKIE_SECRET`,
`SESSION_TTL_DAYS`, `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET`, `KROGER_REDIRECT_URI`. New: `SIGNUP_ENABLED`
(default false; Phase 1's isolation suite has passed, so it may be turned on), `TRUST_PROXY_HOPS` (1 behind Railway), `TOKEN_ENC_KEY`, `KROGER_MODE`, `ANTHROPIC_API_KEY`,
`LLM_MODE`, `LLM_MONTHLY_TOKEN_BUDGET`. `AUTH_PASSCODE` is deleted in Phase 1. Env schema validated at boot (as
today).

Phase 5 added `KROGER_MODE` (`real | fake | off`, default `off`; `.env.example` sets `fake`),
`KROGER_PRODUCTS_DAILY_BUDGET` (default 8,000) and `KROGER_LOCATIONS_DAILY_BUDGET` (default 1,200). From Phase 5 the
server reads `KROGER_CLIENT_ID` and `KROGER_CLIENT_SECRET`, required in `real` mode. The README's Configuration table has
each one.

Phase 6 added `LLM_MODE` (`real | fake | off`, default `off`; `.env.example` sets `fake`), `ANTHROPIC_API_KEY`
(required in `real` mode), `LLM_MODEL_GENERATION` (`claude-sonnet-5-5`), `LLM_MODEL_EXTRACTION` (`claude-haiku-5-5`),
`LLM_MODEL_RECEIPTS` (the extraction model when unset), `LLM_USER_MONTHLY_BUDGET_USD` (3) and
`LLM_TOTAL_MONTHLY_BUDGET_USD` (20) in place of `LLM_MONTHLY_TOKEN_BUDGET`, and three switches: `LLM_RECEIPT_PHOTOS`
(default `off`), `IDEAS_SALE_CONTEXT` (default `on`) and `LLM_PRODUCT_CHECK` (default `off`).

Phase 7 added `TOKEN_ENC_KEY` (base64 of 32 bytes) and `KROGER_CART_DAILY_BUDGET` (default 4,000), and put
`KROGER_REDIRECT_URI` to use as the app's own callback, `/api/kroger/callback`. In `real` mode the cart sign-in is on only
with both the key and the callback; `fake` needs neither.

### Deployment topology

**One Railway service for the app** (decided 2026-11-16). The Fastify process serves the API under `/api` and the
static Vite build from `apps/frontend/dist` on every other path, answering client-side paths such as `/signup` with
`index.html` so invite links load. `PORT` is provided by Railway; production env vars are set in Railway, never
committed. **Mongo** on Railway's MongoDB service, in the same Railway project (decided 2026-11-16). The backend
reaches it over Railway's private network; its public TCP proxy is only for running the admin scripts from a laptop.

**Why one origin.** The session cookie is `SameSite=Lax`, `httpOnly`, `secure` in production. An earlier plan put
the frontend on Vercel and the API on Railway. On those platforms' default hosts that is two different sites, so
browsers drop the cookie and every request after login is 401; making it work needed two subdomains of one domain,
a CORS allowlist, and an API URL baked into the frontend build that had to match the backend's settings. Serving
both from one process removes all of that: the cookie is first-party, there is no CORS, the frontend calls `/api`
on its own origin, and the frontend and backend (which share `packages/shared` contracts) always deploy as the same
commit. What it gives up is a CDN for the static files, which does not matter at this scale. The cost is that a
frontend-only change redeploys the backend; the health check keeps the old instance serving until the new one is up.

Setup (hostname: `app.example.com`):
- **DNS:** add the subdomain as a custom domain on the Railway service and create the CNAME record it asks for.
  Railway issues the HTTPS certificate. `.dev` domains are HTTPS-only by browser rule, which is what we want anyway.
  The default `*.up.railway.app` host also works, but a domain you own keeps invite links, the installed PWA and
  the Kroger redirect URI stable.
- **Host-only cookies.** Do **not** set a `Domain` attribute on the session cookie (the current code sets none). A
  `Domain=.example.com` cookie would also be sent to every other project on your subdomains, including the app
  you're shutting down; a host-only cookie stays on this app's host.
- **Sibling subdomains are same-site, so `SameSite=Lax` does not stop them.** Another app on `*.example.com` (or a
  compromised or forgotten one) could send credentialed requests to the API that browsers treat as same-site. Keep
  the **Origin check** on every non-GET request (reject unless `Origin` equals `FRONTEND_ORIGIN`; Phase 1, T5), and
  never add CORS headers. Also avoid hosting untrusted user content on any subdomain of the same domain.
- **Environment variables:** `FRONTEND_ORIGIN` is the address the app is opened on; the Origin check and invite
  links use it. The frontend has no build-time settings. The full list of deploy settings, with build and start
  commands, is the README's Deployment section; keep it there rather than repeating it here.
- **New client-side routes need no server work**, as long as they stay out of `/api` and don't end in a file
  extension (a path like `/sw.js` that matches no built file is a 404, not the app shell).

Also:
- **Trusted proxy hops.** Railway puts a proxy in front of the backend. Fastify's `trustProxy` takes its value
  from `TRUST_PROXY_HOPS`, the number of proxies to trust: `1` behind Railway. At `0` every request looks like it
  came from the proxy's IP, so the per-IP rate limits (Phase 1, T5) throttle all users together. Never use
  `trustProxy: true` or a count above the real number of proxies: clients could then forge `X-Forwarded-For` and
  get around those limits.
- **Kroger redirect URIs.** The server's callback route is under `/api` like every other route (Phase 7 T2). Register
  the deployed app's HTTPS callback (`https://app.example.com/api/kroger/callback`) and, for development,
  `http://localhost:3001/api/kroger/callback`, exactly as `KROGER_REDIRECT_URI` has them, set per environment. The sign-in
  probe (`kroger:auth-probe`) listens on `KROGER_REDIRECT_URI` too, so its old `http://localhost:3001/kroger/callback` can
  come off the registration once no local `.env` uses it.
- **Single instance first.** One Railway replica; the lease-based jobs locking already makes more safe later. Restarts
  and deploys must be harmless: signup recovery (Phase 1) and the projection repair sweep (4b) exist for this.
- **Backups.** Railway doesn't back up the database for you by default. Use Railway's volume backups if the plan
  includes them, or a scheduled `mongodump` to object storage. Verify the current options on the
  platform before relying on either. The purchase ledger and preferences are the data you can't recreate.
- **Environments.** Keep a separate Railway environment (or at least a separate database) for testing; never
  point CI or local development at the production database.
- **Moving off the other project.** Shut it down only after this one's custom domain is verified end to
  end, and keep that project's data export, since both can't share a Railway Mongo service cleanly.

### CI pipeline (GitHub Actions)

`typecheck` → `lint` → unit (backend + frontend in parallel) → build → e2e (Playwright, Mongo service container,
fake adapters) → axe gate. Still to come, in Phase 8: coverage with ratcheted thresholds on `packages/shared` and
backend services.

---

## Build order and sizing

| Phase | Ships | Size | Depends on |
|---|---|---|---|
| 1 | Accounts + invites | L | — |
| 2 | Accessibility + e2e harness | M | 1 |
| 3 | PWA | S–M | 2 nice-to-have |
| 4 | Recurrence + ledger + profile + quantities | M–L | 1 |
| 5 | Kroger pricing foundation | M | 1, 4b (staple scores) |
| 6 | Claude suggestions | L | 4, 5 |
| 7 | Cart builder | L | 4d, 5 |
| 8 | Hardening, gaps + owner metrics | L | all |
| 9 | Reminders + recipe import (proposed) | M | 3, 6, 8 (account deletion) |

Phases 2+3 and 4 parallelize after 1. The Kroger developer app is already registered and working, so approval is no
longer a schedule risk; the loyalty-card price check is the one Kroger task that can run during Phase 1.

## Open questions

1. **Database hosting: decided (2026-11-16).** Railway's MongoDB service in the same project as the backend.
   Still open: backups have to be set up and a restore tested (see Deployment topology). This was meant to come before
   real data went in; the app is in use now, so it's first on
   [Phase 8's list](#before-it-starts-the-owners).
2. **Loyalty-card prices:** does API `price.promo` reflect card-only deals? Asked of Kroger on 2026-12-02, with no
   reply as of 2026-12-07. Phase 5 shipped assuming it does: each deal shows the sale and regular prices, and says
   "Digital coupons aren't included." Its loyalty-card week (C2 in the task doc), not yet run, settles it. If the
   promo isn't the card price, `SHOW_SAVINGS = false` leaves the regular price out.
3. **Remaining Kroger unknowns** (the rest were settled by the live probes; see the
   [deep dive](kroger-api-deep-dive.md)): items per cart call, `quantity` for items sold by weight, refresh-token
   lifetime. ~~Whether the Acceptable Use Policy restricts storing price data or personal-use apps~~: read
   2026-12-01. It rules out a stored price database and says nothing about personal use. What it leaves unclear, plus
   the three unknowns above and the rate limits, went to Kroger's developer support on 2026-12-02. There was no reply
   by 2026-12-07, so Phase 5 was built on favorable answers (the task doc's "Assumed answers"), each a small,
   contained change to undo. **Phase 7 was built the same way** (the owner, 2026-12-16): yes is assumed to its three
   conflicting parts and to the unknowns, each a named constant that its live probe checks. **Still open at its close-out
   (2026-12-24):** Kroger's reply, and that probe (C2 in [phase-7-tasks.md](phase-7-tasks.md)).
4. **Suggestion cadence:** ~~auto-refresh when the new ad cycle starts or on-demand only?~~ On demand, since a weekly
   background run would search Kroger without the user asking (Acceptable Use Policy). ~~Still open: a monthly
   Anthropic spend cap you're comfortable with?~~ **Decided 2026-12-08:** $3 a user and $20 in all each month,
   metered in estimated dollars, with a Console spend limit as a backstop ([phase-6-tasks.md](phase-6-tasks.md)).
   **Built 2026-12-16:** on demand, three batches a week (decided 2026-12-14, in place of a cooldown), each kept seven
   days. The owner's eval runs put a batch at about 2.6¢ on Sonnet 5.5, so three a week is well inside $3 a month; the
   production check records real batches' cost from `llmUsage`.
5. **Per-user Kroger linking: built as assumed** (Phase 7, T2 and T7): each user connects their own Kroger account and
   loads their own cart. Kroger's Identity API isn't used, so the app never knows which account it is.
6. **What the metrics floor covers** (Phase 8). As decided on 2026-12-14, a figure under about 3 users shows as "too few
   to show". With this few users that could blank most of the screen, and the counters can't apply it figure by figure.
   Recommended: hide a week's app-use and meal-idea-use figures when fewer than 3 people were active that week, and always
   show costs, model quality, and Kroger's calls and errors, which describe the app rather than a person.

## Other useful features (not scheduled)

_Recipe import and due-task reminders moved to Phase 9 (2026-12-25)._

- **Pantry check:** pre-cart "already have it?" sweep — the biggest waste-reducer. Partly there: ingredients can be left
  out before the list is generated, and the cart review has **Have it**.
- **A weekly "time to plan" nudge,** on Phase 9's notifications.
- ~~**Price history & stock-up alerts:** snapshots over time → "olive oil is at a 3-month low".~~ Ruled out: Kroger's
  Acceptable Use Policy prohibits building a database from API responses.
- **Budget mode:** weekly target with a running total during planning and cart review.
- **Leftovers-aware planning:** roast chicken Monday suggests stock/tacos Wednesday.
- **Cook mode:** step-by-step full-screen view with screen-wake lock.
- **Nutrition estimates** per recipe/week.
- **Household sharing** between accounts (bridge from the separate-spaces decision).
- **Printable/plain shopping list** export for non-Kroger trips.
- **Offline mutation queue** beyond the Phase 3 read-only cache.
- **Barcode scan** to log purchases into the ledger.
- **Seasonal awareness** in suggestions (the ledger's monthly buckets already hold the signal).
- **Left over from the phases,** each explained under its task doc's "Deferred": cost per serving and stock on idea cards,
  and an offer to prefer a brand swapped to twice (Phase 7); ideas for meals other than dinner, and where each learned
  taste came from (Phase 6); a dark theme (Phase 2).
