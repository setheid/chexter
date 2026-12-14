# Chexter

Chexter is a to-do and meal-planning app: todos with buckets, priorities and due dates, recipes, and weekly meal plans
that turn into a shopping list. It's a personal project: the deployed app is invite-only, and the code is published to
read (see [License](#license)). This repository is a pnpm workspace with:

- `apps/frontend` - React + Vite client
- `apps/backend` - Fastify + TypeScript API
- `packages/shared` - shared Zod contracts and inferred types

## Local development

1. Copy `apps/backend/.env.example` to `apps/backend/.env` and fill in the values (see [Configuration](#configuration)).
2. Install dependencies from the repo root with `pnpm install`.
3. Start MongoDB with `pnpm mongo:up`.
4. Run the backend with `pnpm --filter @todo-app/backend dev`.
5. Run the frontend with `pnpm --filter @todo-app/frontend dev`. The Vite dev server proxies `/api` to the backend on port 3001, so the browser only talks to `http://localhost:5173`.
6. Create the first admin account with `pnpm create-admin` (prompts for email, name, and password; the new account gets the sample recipes).
7. Open the app with `http://localhost:5173` and sign in.

The repo is public: [CLAUDE.md](CLAUDE.md) lists what must never be committed. `pnpm install` points git at `.githooks/`, whose pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks) on staged changes (install it with `brew install gitleaks`; without it the hook warns and CI still scans).

Every API route is under `/api` (`/api/todos`, `/api/auth/login`, ...); `/health` is the one exception. All other paths belong to the frontend.

To run it the way production does (one process serving both), build everything with `pnpm build`, then start the backend with `NODE_ENV=production FRONTEND_ORIGIN=http://localhost:3001 pnpm --filter @todo-app/backend start` (the `start` script passes `--serve-frontend`, which is what makes the server serve the built frontend) and open `http://localhost:3001` in Chrome or Firefox (Safari drops the `Secure` session cookie on plain http).

## MongoDB helper commands

- `pnpm mongo:up` starts the local MongoDB container.
- `pnpm mongo:logs` tails MongoDB logs.
- `pnpm mongo:down` stops local containers.

## If backend fails with ECONNREFUSED 127.0.0.1:27017

- Confirm Docker Desktop is running.
- Run `pnpm mongo:up` from the repo root.
- Confirm your `.env` uses `MONGODB_URI=mongodb://127.0.0.1:27017`.
- Restart backend dev server.

## Linting and formatting

`pnpm lint` runs ESLint (`eslint.config.mjs`) over every package with `--max-warnings 0`, then `prettier --check .`. `pnpm format` rewrites everything in Prettier style (`.prettierrc.json`: double quotes, semicolons, trailing commas, 120 columns). Each package's own `pnpm lint` runs ESLint on just that package.

- TypeScript uses `typescript-eslint`'s type-aware `recommendedTypeChecked` rules, checked against each package's widest tsconfig (the one that includes its tests and scripts).
- The frontend adds `eslint-plugin-react`, `eslint-plugin-react-hooks` (including the React Compiler rules) and `eslint-plugin-jsx-a11y` with the `strict` preset.
- No `eslint-disable` comments: fix the code, or, when a rule's own options fit the case, set them in `eslint.config.mjs` with a comment explaining why.
- Prettier skips `docs/`, `prototype/`, Markdown and the local Kroger recordings (`.prettierignore`).
- ESLint is pinned to 9 because `eslint-plugin-react` and `eslint-plugin-jsx-a11y` don't support ESLint 10 yet.

## Testing

`pnpm test` runs every unit suite, then the root suite. `pnpm e2e` builds the app and runs the Playwright specs, which include the accessibility scan. CI runs all of them on every pull request (see [CI](#ci)).

### Unit tests

Each package has its own vitest suite under `test/`; run one with `pnpm --filter <package> test`.

- **Backend** (`apps/backend/test`): the API routes, services and admin scripts against an in-memory MongoDB (`mongodb-memory-server`), started through `test/helpers/server.ts`. `isolation.test.ts` runs every endpoint as two users and checks neither can see the other's records. Phase 4's are `todo-completion.test.ts` and `sweep.test.ts` (completing, reopening and the next occurrence under double requests, races and crashes), `purchases.ledger.test.ts` (the ledger's counts in either signal order, and after a crash, equal a from-scratch recompute), `purchases.routes.test.ts`, `profile.routes.test.ts` and `repeat-suggestions.test.ts`. `rate-limit.test.ts` covers the API-wide rate limit and how much of a request is read before sign-in, and `user-limits.test.ts` the per-user record limits. `clear-completed.test.ts` covers a list's "Clear completed": only that list's completed tasks go, a task whose completion is still being processed stays, and Purchase history keeps what they bought. Phase 5's tests run on the fake Kroger adapter, passed to `startTestServer({ kroger: new FakeKrogerClient() })`. vitest pins `KROGER_MODE=off`, so a developer's `.env` can't switch on the real client, and no test calls Kroger:
  - the adapter: `kroger.real.test.ts` (against an injected `fetch`), `kroger.parse.test.ts`, `kroger.cache.test.ts`, `kroger.usage.test.ts` (the daily budget), `kroger.fake.test.ts`, `kroger.mode.test.ts` and `kroger.util.test.ts`;
  - the routes: `kroger.routes.test.ts` (the store routes), and `recipe-deals.routes.test.ts` with `searches.test.ts` (sale checks, including that nothing is stored);
  - `request-log.test.ts`: no search term, ZIP code or store id in the logs;
  - `kroger-survey.test.ts`: the probe surveys, against an invented API.
- **Frontend** (`apps/frontend/test`): components and hooks with Testing Library on jsdom. Tests find elements by role and accessible name, so a control without a name fails them. jsdom has no `showModal`; `test/setup.ts` stubs it. Phase 4's screens are in `PreferencesView.test.tsx`, `PurchaseHistoryView.test.tsx` and `RepeatSuggestionBar.test.tsx`, with `repeat.test.ts`, `itemStores.test.ts`, `storeLabels.test.tsx`, `purchaseSummary.test.ts`, `addFromList.test.ts` and `LazyScreen.test.tsx` beside them. Phase 5's are `KrogerStoreSection.test.tsx` (the store section and its picker), `MealPlanningDeals.test.tsx` (the marks, in every state) and `recipeMarks.test.ts`.
- **Shared** (`packages/shared/test`): the Zod contracts and the pure functions both sides share: `calendar`, `recurrence`, `cadence`, `items` (its reviewed table of expected item keys is `test/fixtures/item-lines.ts`), `item-merges`, `stores`, `profile`, `receipts`, `deals` (its reviewed table of product matches is `test/fixtures/product-matches.ts`) and `kroger-vocabulary`.
- **Root** (`pnpm test:root`, config in `e2e/vitest.config.ts`): checks of the repo as a whole that need no browser, today the stylesheet contrast check (see [Accessibility scan](#accessibility-scan)) and `e2e/playwright-image.test.ts`, which fails when CI's Playwright image tag and the installed `@playwright/test` differ (bump the tag in `.github/workflows/ci.yml` with the package).

### End-to-end tests

Playwright specs live in `e2e/`, configured by `playwright.config.ts` at the root. They run against the production topology: one backend process serving the built frontend (`node apps/backend/dist/index.js --serve-frontend`), not the Vite dev server.

1. Start MongoDB with `pnpm mongo:up`.
2. Install the browsers once: `pnpm exec playwright install chromium webkit`.
3. Run `pnpm e2e`. It builds everything, starts the server on port **3101** (so a dev backend on 3001 doesn't collide), seeds the database, and runs every spec on two projects: `desktop-chromium` (1280×800) and `mobile-webkit` (iPhone 14, under the phone breakpoint). After a build, `pnpm exec playwright test` skips the build step, and `pnpm e2e:ui` opens Playwright's UI mode.

`e2e/smoke.spec.ts` walks the whole app once as a newly invited user: sign up, a bucket and tasks, Priorities reordered, a weekly task completed and its next one there, a Kroger store chosen and a recipe marked on sale, a meal planned, the shopping list generated, a Groceries task completed and shown in Purchase history, and all of it again after a reload. Each feature has its own spec beside it: `due-dates.spec.ts` (a task due today is under Today, labeled today, in Chicago), `repeating.spec.ts`, `repeat-suggestions.spec.ts`, `preferences.spec.ts`, `purchases.spec.ts` (the ledger from tasks, by hand, common items and a pasted receipt, and its corrections), `stores.spec.ts` (where each item is bought), `kroger-store.spec.ts` (a Kroger store chosen, kept, changed and removed, and each user's own), `recipe-deals.spec.ts` (the sale marks on a user's recipes, from the real route), `lists.spec.ts` (a list's completed tasks sink below Completed, and Clear deletes them) and `csp.spec.ts`, plus the PWA specs under `e2e/pwa/` (see [Service worker](#service-worker)). The server runs `KROGER_MODE=fake`: three invented stores at ZIPs `00001`–`00003` and an invented catalog, so no spec calls Kroger.

The server's settings come from `e2e/env.ts`, never from `.env`. The database is `todo_app_e2e` on `mongodb://127.0.0.1:27017` (set `E2E_MONGODB_URI` to use another server). Before each run, `pnpm --filter @todo-app/backend e2e:seed` drops that database and creates one admin, `admin@example.com` / `correct horse battery staple`. The seed refuses any database whose name doesn't end in `_e2e`, so it can't wipe a real one. Specs reuse the admin's saved session (`e2e/.auth/admin.json`) and create their own uniquely named data; see `e2e/fixtures.ts` for the `adminPage`, `api` and `freshMember` fixtures.

### Accessibility scan

`e2e/a11y/views.spec.ts` walks every view and modal state (signed out, each signup screen, every view, each modal, the shopping list before and after generation, the update bar, the Install app button and its iOS dialog, and offline with cached data, on Invites, and signed out) on both projects. Phase 4 added these states: the edit dialog (plain, with a custom repeat, asking which occurrences move, and for a Groceries task with its store field), cards with a repeat badge and with a store label, the pending list with a store label, the repeat suggestion bar, Preferences with and without rules and the rule dialog with errors, Purchase history empty and with items, the add-a-purchase dialog with an error, the details dialog with and without the combine warning, and the add-from-a-list dialog with common items ticked and with a receipt preview showing an error. Phase 5 added Meal planning while its code loads; the Kroger store section with no store and with one chosen; the store picker empty, with a ZIP error, with no results, and with results including a store that can't be chosen; and Meal planning's sales with no store chosen, while checking, with marks shown, with a recipe's deal expanded in its details, and partial. On each state it runs axe (`e2e/a11y/scan.ts`: WCAG 2.0/2.1/2.2 A and AA plus best practices), fails on any control smaller than 24×24 px, and saves a screenshot to `test-results/a11y-screenshots/<project>/`. Any violation fails the test, with axe's full report attached. There is no allowlist: fix a violation in the PR that introduces it.

The other specs in `e2e/a11y/` drive the app with the keyboard alone: `dialogs.spec.ts` (focus trap, Esc, focus return), `reorder.spec.ts` (Priorities with Tab and Enter), `forms.spec.ts` (signup and sign-in, the composer, the sidebar's bucket form, the recipe editor, and from Phase 4 a repeating task created, edited and moved with its scope, the edit dialog after the card leaves the view, where a Groceries item is bought, the repeat suggestion, Preferences' defaults and a rule, and Purchase history's add, store, common items and pasted receipt, and from Phase 5 a Kroger store searched, chosen and removed) and `flows.spec.ts` (flagging a task, adding a meal to a slot, generating the shopping list and checking off an item, and from Phase 5 the sales in Meal planning: the link to Preferences with no store, a recipe opened from "Good this week", and its deals). On WebKit, Tab skips buttons as Safari does, so specs press Tab through `tabKey()` from `e2e/fixtures.ts`, or through its `tabTo()`, `pressEnterOn()` and `typeInto()` helpers.

`e2e/a11y/contrast.test.ts` checks the stylesheet's colors from source, with no browser: every text color against every surface it's used on (4.5:1), and the focus ring against the surfaces and the black borders (3:1). It reads every stylesheet under `apps/frontend/src`: `styles.css`, and those a lazy screen loads with its code (`components/MealPlanning.css`, `components/DealList.css`, `components/AddFromListForm.css`, `components/KrogerStoreSection.css`). It fails if any of them uses a text or background color it doesn't test. Run it with `pnpm test:root` (`pnpm test` runs it too).

Locally an already-running server on 3101 is reused, so rebuild and restart it if you changed the code. To see a failure, open the HTML report with `pnpm exec playwright show-report`; failed tests keep a trace, a screenshot and the page's accessibility snapshot under `test-results/`.

## Accessibility

The app targets **WCAG 2.2 AA**. Every pull request must keep it there:

- **Every control has a name** a screen reader can read: a `<label>` for form fields (`FormField`, `TextAreaField`, `SelectField` in `components/FormField.tsx`), visible text or an `aria-label` for buttons, never a glyph alone. Decorative glyphs are `aria-hidden`.
- **Every dialog is `Dialog`** (`components/Dialog.tsx`, a native `<dialog>`), which brings the focus trap, Esc, and focus return to the opener. Keep it mounted and drive `open`.
- **Every async result is announced.** Successes go through `useAnnouncer()` from the data hooks (`useTodos`, `useMealPlanning`) or the component that made the request: short and past tense ("Bucket Errands created"). Failures go to the app's error banner (`ErrorBanner`, a `role="alert"`), never to both.
- **A change of app state is announced once, from one place.** The update bar ("Update available", from `useAnnounceUpdate` in `AppContent`) and the offline banner ("You're offline" / "Back online", from `ConnectivityProvider`) announce through `useAnnouncer()`. The bars themselves aren't live regions, so nothing is read twice, or again when a bar remounts.
- **A control that writes is disabled offline**: `disabled={!canWrite}` from `useCanWrite()` (`hooks/useConnectivity.ts`). Controls that only navigate or edit a draft stay enabled. `apps/frontend/test/offlineControls.test.tsx` goes over every button and checkbox on each board offline, so a new write control that isn't wired up fails there unless it's added to the board's allowed list on purpose.
- **Every status color has a text or shape twin**: completed tasks are struck through, the selected swatch has a check, statuses are words.
- **Everything works with the keyboard alone**, and on touch, without drag and drop.
- **No `eslint-disable`**, for jsx-a11y or anything else (see [Linting and formatting](#linting-and-formatting)).

CI enforces this through `pnpm lint` (jsx-a11y `strict`), the frontend unit tests, the contrast check, and the `e2e` job's axe scan and keyboard specs (see [Testing](#testing)). Colors come from the tokens in `styles.css`'s `:root`; a new text or background color must be added to `e2e/a11y/contrast.test.ts`, which fails on any it doesn't test.

## CI

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`. It uses no secrets. The jobs, and how to reproduce each locally:

| Job | What it runs | Locally |
|---|---|---|
| `secrets` | gitleaks (pinned, checksum-verified) over the full git history, with the allowlist in `.gitleaks.toml` | `gitleaks git` |
| `typecheck` | Every package's typecheck, plus the e2e code | `pnpm typecheck` |
| `lint` | ESLint over the whole repo with zero warnings allowed, then `prettier --check` | `pnpm lint` |
| `unit (backend / frontend / shared / root)` | Each package's vitest suite, one job per package, and `root`: the repo-level suite (`e2e/vitest.config.ts`: the contrast check and the Playwright image check). The backend job builds `packages/shared` first: its admin-scripts test runs the CLI in a subprocess that loads the built shared package | `pnpm --filter @todo-app/backend test` (or `frontend`, `shared`); build `shared` once first. `pnpm test:root` for `root` |
| `build` | `pnpm build`; uploads the three `dist` folders as the `build` artifact, then runs `pnpm size`: fails if the gzipped JS or CSS a first page load fetches is over its budget in `scripts/check-bundle-size.mts` (raise one only in a PR that says why). The check runs after the upload, so a build over budget still gets its `e2e` run | `pnpm build && pnpm size` |
| `e2e (<project> <n>/<total>)` | Four jobs: each project (`desktop-chromium`, `mobile-webkit`) split into two shards by spec file. Each job runs in Playwright's Docker image (`mcr.microsoft.com/playwright`, browsers and their system libraries preinstalled; its tag must match the locked `@playwright/test`), downloads `build`, starts its own MongoDB 7 service and runs `playwright test --project=<project> --shard=<n>/<total>`, including the accessibility scan. Each job uploads its scan's screenshots as `a11y-screenshots-<project>-<n>` on every run, and `playwright-report-<project>-<n>` (the report and `test-results`) when it fails. A last job, `e2e`, passes only if all four did: it is the check branch protection requires | `pnpm mongo:up && pnpm e2e`, or one job's share: `pnpm exec playwright test --project=mobile-webkit --shard=1/2` |

Node comes from `.nvmrc` and pnpm from `packageManager` in `package.json`. The pnpm store and the MongoDB binary used by the backend unit tests are cached; the Playwright browsers come with the e2e jobs' image.

Branch protection on `main` requires every job to pass before a PR can merge.

## Auth model

Each person has their own account and signs in with email and password. On login the backend sets a signed, httpOnly session cookie, which every later request relies on.

Signup is invite-only. An admin creates invite links from the Invites view and sends one to a new user, who opens it to create an account. Each link works once and expires after 7 days. The token is in the URL fragment (`/signup#invite=...`), so it never reaches a server log. Signup and the invite routes return 404 unless `SIGNUP_ENABLED=true`.

Every account is a separate private space: todos, buckets, recipes and meal plans belong to the user who made them, and no endpoint can read or change another user's records. `apps/backend/test/isolation.test.ts` checks this for every endpoint. Each new account starts with a set of sample recipes and a sample week.

## Purchase history

Chexter keeps its own record of what each user buys, since Kroger's API offers no order history. Later phases read it: the product a user usually buys comes first among an ingredient's deals, and an item bought at another store isn't searched at Kroger (Phase 5, see [Kroger prices and deals](#kroger-prices-and-deals)); staple scores will rank recipe suggestions (Phase 6); and the cart builder (Phase 7) will use where each item is bought. The code is in `apps/backend/src/modules/purchases`, with the contracts in `packages/shared` (`items.ts`, `stores.ts`, `item-merges.ts`, and the `purchases` and `item-settings` subpaths).

**What feeds it.**

- **Completing a Groceries task.** Only tasks in the system Groceries bucket count; a bucket of the user's own ("Hardware") doesn't. Reopening the task takes the purchase back.
- **Adding by hand** on the Purchase history screen: one purchase at a time, or many through "Add from a list". That dialog offers a checklist of common items, or reads a pasted Kroger receipt (Purchase History › a purchase's details › Receipt). Each line is shown in a preview to fix before it's saved. Each tick or line is one purchase dated when it's saved; nothing is back-dated.
- **From Phase 7, a cart run sent to Kroger.** Each line lands on the same purchase as the week's Groceries task, so sending and then completing it counts once.

**How it counts.** Every item name goes through one function, `normalizeItem` (`packages/shared/src/items.ts`): "2 lbs boneless chicken thighs" is the item `chicken thigh`. Each purchase is one event in `purchaseEvents`, keyed by its occurrence: a generated grocery line by its week and item, any other task by its id, a manual add by its own id. The event lists every signal that confirmed it with what sent it (a task id, a cart line, a manual entry), so withdrawing one signal never takes another's. `purchaseItems` holds one row per item (times bought, monthly counts, products and brands), rebuilt from that item's events after every change. The screen's "staples first" order, "usually Simple Truth" and "You used to buy this" are computed from it on read.

**Corrections.** The Purchase history screen can remove a purchase or a whole item, rename an item, combine it with another (a renamed item whose name is another item's), set its product type, and set where it's bought. These live in `itemSettings`, one row per user and item, and a combine moves the item's purchases to the other item until it's taken back. Each change marks the events it affects as not yet counted before it saves, so a crash partway leaves work for the sweep rather than a wrong count.

**Where each item is bought.** Each item remembers its store (`itemSettings.store`), set in a Groceries task's edit dialog or in Purchase history. An item with no store is bought at Kroger, and so is one set to any of Kroger's own store names (King Soopers, Ralphs, Fred Meyer…; `isKroger` in `stores.ts`). Any other store shows as a label ("At Costco") on Groceries cards and the shopping list's pending lines. Recipes don't carry a store.

**What the sweeps repair.** There are no transactions, so each multi-step write leaves a marker that a sweep finishes if the process dies first. The sweeps run at startup and on an interval in the server process (`lib/sweep.ts`), stop between items at shutdown, and are safe to run twice:

- **Completion effects** (every minute, `modules/todos/effects.ts`). Completing or reopening a task marks it `effectsPendingSince`, runs its effects (the next occurrence of a repeating task, the purchase signal, the completion log that repeat suggestions read), then clears the mark. The sweep reruns any mark older than a minute.
- **Purchase projection** (every 10 minutes, `modules/purchases/service.ts`). It rebuilds each item that has an event written or changed since its last rebuild and left uncounted for over a minute. A rebuild writes only if no other rebuild of that item landed since it read, so two at once can't leave the older result.
- **Completed-task purge** (hourly, from before Phase 4) deletes completed tasks with a due date 7 days after completion. Their purchases and completion-log rows stay.

## Kroger prices and deals

A user chooses the Kroger store they shop at in Preferences, where it's the first section. When they open Meal planning, the server searches that store's products, right then, for the main ingredients of their saved recipes, and the screen marks what's on sale:

- a chip on each recipe card ("2 on sale");
- in a recipe's details, an "On sale" tag on each such ingredient, with its deals behind "See the deal";
- "Good this week" at the top of the Recipes tab: up to four recipes with the most on sale.

There is no list of deals to browse: a sale shows up as a reason to cook something. With no store chosen, Meal planning says so and links to Preferences. All of this needs `KROGER_MODE` set to `real` or `fake` (see [Configuration](#configuration)). With `off`, the store section and every mark are hidden, and every Kroger route is a 404. The plan, and why it took this shape, is [docs/specs/phase-5-tasks.md](docs/specs/phase-5-tasks.md).

**What counts as on sale.** Only main ingredients count: produce, proteins and pasta (`DEAL_INGREDIENT_TYPES` in `packages/shared/src/deals.ts`). Dairy, eggs, pantry goods, bread, rice, tortillas and any ingredient marked bulk are on-hand items, so they don't count. A product is a deal on an ingredient when all of these hold:
- the matcher says it is that item (`matchProductToItem`, backed by the reviewed table in `packages/shared/test/fixtures/product-matches.ts`; no LLM);
- it's in stock;
- it's at least 10% and $0.25 below its regular price;
- the sale hasn't ended.

A product of a brand or label a rule avoids, or one missing a label a rule requires, is left out. Among an ingredient's deals, the user's usual product comes first, then what a rule prefers.

**What Kroger's Acceptable Use Policy allows.** The policy prohibits building a database from API responses, changing product data, and comparing prices with other retailers. So the app:
- **Searches only when the user asks.** Opening Meal planning sends `GET /api/recipe-deals`, which searches for up to 40 ingredients that are main ones or might be (an item with no known type is searched, and the matched product's type decides whether it counts), those used in the most recipes, 4 at a time. There is no background job. After 8 seconds of searching, the route answers with what it has and says it's partial. The rest of that visit's searches go on after the answer to fill the cache, but never beyond that visit's own ingredients.
- **Keeps results in memory for an hour.** The cache (`PRODUCT_CACHE_TTL_MS`) is per store and search term, in the server process only. It's never written to Mongo or disk, and a restart empties it. Replies about Kroger data are `no-store`, so the service worker keeps none of them.
- **Shows Kroger's data as returned.** Brand, description, size, and the store's name and address appear verbatim: never shortened (no CSS ellipsis either), reworded or re-cased. Prices are the numbers returned. The app's own labels ("On sale", "Your usual") sit beside the data, never in it.
- **Keeps only the store id.** `profile.krogerLocationId` is checked with Kroger when it's set. The store's name and address are fetched through the cache when shown, and the ZIP code typed into the picker is never kept.
- **Never compares prices.** Items bought at other stores aren't searched.
- **Stores nothing derived from searches.** There's no record of what was searched or which deals a user saw. The logs carry counts and timings, and never a search term, ZIP code, store id or Kroger URL (`apps/backend/src/lib/request-log.ts`).

Three of these rest on answers the owner asked Kroger's developer support for on 2026-12-02 and hasn't had yet: the hour-long cache, the regular price beside the sale price, and the store id on the server. The task doc's "Assumed answers" says what changes if one comes back no.

**Budgets and limits.** The adapter counts every call to Kroger per UTC day in `krogerUsage`. It refuses calls past `KROGER_PRODUCTS_DAILY_BUDGET` or `KROGER_LOCATIONS_DAILY_BUDGET`. After failed calls it holds off for 30 seconds, doubling up to 10 minutes, so an outage can't use up the budget. A spent budget, Kroger's own rate limit or an outage shows as "Sales couldn't be checked right now" in Meal planning, and as "try again later" in the store picker. Each user is limited too:
- 20 sale checks a minute;
- 20 store searches and 20 store changes a day;
- 10 lookups of their own store a minute.

**Savings.** Each deal shows the sale price and the regular price, both as Kroger returns them, with no computed "% off". Under each list of deals: "Prices come from Kroger for your store. Digital coupons aren't included." The owner's loyalty-card week (C2 in the task doc) checks whether Kroger's sale price is what a card holder pays. If it isn't, set `SHOW_SAVINGS` in `packages/shared/src/recipe-deals.ts` to `false`, and the server leaves the regular price out.

**Where the code is.**
- The adapter: `apps/backend/src/lib/adapters/kroger` (see [Configuration](#configuration)).
- The routes, in `apps/backend/src/modules/kroger`:
  - `GET /api/kroger/stores?zip=` searches stores;
  - `GET`, `PUT` and `DELETE /api/kroger/store` read, set and clear the user's own store;
  - `GET /api/recipe-deals` checks sales.
- The matching and deal math: pure functions in `@todo-app/shared/deals`. The contract the screen reads: `@todo-app/shared/recipe-deals`.
- The screens: the store picker loads with the lazy Preferences chunk, and the marks with the lazy Meal planning chunk.

## Admin commands

Both commands connect to the database in `MONGODB_URI` / `MONGODB_DB_NAME`, read from `apps/backend/.env`. Values set in the shell take precedence, which is how to run them against a deployed database. Set **both** in the shell when you do: any variable you leave unset still comes from the local `.env` (and `MONGODB_DB_NAME` falls back to `todo_app`). Each command prints `Database: <name> on <host>` before it does anything; stop it there if that is not the database you meant. Passwords are typed at a prompt and never echoed; they are never taken as arguments.

- `pnpm create-admin` creates an admin account and gives it the sample recipes. It refuses if an admin already exists; `pnpm create-admin -- --force` creates another one anyway. It never overwrites an existing account.
- `pnpm reset-password -- --email someone@example.com` sets a new password for that user and signs out all of their sessions. There is no self-service password reset yet, so this is how users recover a lost password.

## Configuration

The server reads `apps/backend/.env` (names in `apps/backend/.env.example`) and validates these settings at startup in `apps/backend/src/config/env.ts`. An invalid value stops it from starting.

| Variable | Default | Purpose |
|---|---|---|
| `MONGODB_URI` | | Database connection string. Required. |
| `MONGODB_DB_NAME` | `todo_app` | Database name. |
| `COOKIE_SECRET` | | Signs the session cookie. Required, at least 16 characters, and not the `.env.example` placeholder, which the server refuses. Generate one with `openssl rand -base64 32`. |
| `NODE_ENV` | `development` | `development`, `test` or `production`. Set `production` when deployed: it marks the session cookie `Secure`. |
| `PORT` | `3001` | Port the server listens on. |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | The origin the app is opened on in the browser (the Vite dev server locally, the deployed hostname in production). Used for the Origin check on every non-GET request and to build invite links. |
| `SESSION_TTL_DAYS` | `14` | Session lifetime. |
| `SIGNUP_ENABLED` | `false` | `true` turns on `POST /api/auth/signup` and the invite admin routes. Must be exactly `true` or `false`; any other value (`1`, `TRUE`) stops the server at startup. |
| `TRUST_PROXY_HOPS` | `0` | Reverse proxies in front of the server, used to get the client IP for rate limits. `0` locally; `1` behind Railway. Never higher than the real number of proxies: clients could then spoof their IP. A hop count is only safe where the server can't be reached except through the proxy, as on Railway. |
| `KROGER_MODE` | `off` | Which Kroger client the server uses: `real` calls Kroger's API, `fake` serves an invented catalog (three stores at ZIPs `00001`–`00003`, about 60 products), `off` hides every Kroger feature. `.env.example` sets `fake`; tests pin `off` and pass a fake, and e2e runs `fake`. |
| `KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET` | | Kroger app credentials. Required when `KROGER_MODE` is `real`, and refused while they hold the `.env.example` placeholders. |
| `KROGER_PRODUCTS_DAILY_BUDGET` | `8000` | Products calls a UTC day before the server refuses more (Kroger is reported to allow 10,000). |
| `KROGER_LOCATIONS_DAILY_BUDGET` | `1200` | Locations calls a UTC day before the server refuses more (reported limit 1,600). |

Every call to Kroger goes through one adapter, `apps/backend/src/lib/adapters/kroger` (Phase 5 T2), with the contracts in `@todo-app/shared/kroger`. In `real` mode it holds the app's token in memory, retries what can be retried, keeps at most 4 requests in flight, caches search results and stores for an hour in memory only, and counts each call per day in the `krogerUsage` collection (counts only, kept 35 days). `KROGER_REDIRECT_URI` is for Phase 7's sign-in and unused until then. What the app does with Kroger's data, and the rules it follows, is under [Kroger prices and deals](#kroger-prices-and-deals).

The `kroger:*` scripts in `apps/backend/scripts` read the same credentials. `pnpm kroger:smoke -- --zip <zip>` runs the real adapter against the live API and prints counts and timings only; it never runs in CI. `pnpm kroger:probe` saves raw API responses to `apps/backend/test/fixtures/kroger/`, which is gitignored: recorded Kroger data stays out of the repo. Its `--locations-survey` and `--catalog-survey` modes (Phase 5 T1) save only tallies there, and `pnpm kroger:promos -- --csv` writes the loyalty-card comparison sheet (C2) there too.

The frontend has no settings of its own: it calls `/api` on whatever origin it was loaded from.

## Deployment

Everything runs on Railway as one service: the backend process serves the API under `/api` and the built frontend on every other path, with Railway's MongoDB service beside it. One origin means the session cookie is first-party and there is no CORS. The reasoning is in `docs/specs/v2-roadmap.md` under "Deployment topology". This section is the checklist.

The hostname below is a placeholder: `app.example.com` is the deployed app. The real one lives only in the Railway and DNS settings, never in the repo. Root `package.json` pins Node (`engines`) and pnpm (`packageManager`).

- **Railway service:** deploys from the repo root, so the whole workspace installs. Build, start, health check and watch paths are in `railway.json`:
  - Build: `pnpm install --frozen-lockfile --prod=false && pnpm build`. That builds `packages/shared`, the backend and the frontend. `--prod=false` keeps the build tools (TypeScript, Vite) installed even though `NODE_ENV=production` is set.
  - Start: `node apps/backend/dist/index.js --serve-frontend`. It runs node directly so Railway's SIGTERM reaches the graceful shutdown in `src/index.ts`. `--serve-frontend` makes the server serve the frontend from `apps/frontend/dist` (it refuses to start if that build is missing): `index.html` for every non-API path without a file extension (so `/signup` invite links work), revalidated on each load, and the hashed files in `assets/` cached for a year. A path with an extension that matches no built file (`/robots.txt`, an old bundle) is a 404. Responses are compressed (brotli or gzip) by the server.
  - Variables: `NODE_ENV=production`, `TRUST_PROXY_HOPS=1`, `FRONTEND_ORIGIN=https://app.example.com`, `MONGODB_URI`, `MONGODB_DB_NAME`, `COOKIE_SECRET`. Leave `SIGNUP_ENABLED` unset for now. `FRONTEND_ORIGIN` must be exactly the address people open: if it is wrong, pages load but every login and write is refused with 403. Kroger stays off until `KROGER_MODE=real` is set along with `KROGER_CLIENT_ID` and `KROGER_CLIENT_SECRET`; the two budgets have defaults (see [Kroger prices and deals](#kroger-prices-and-deals)). Never set `fake` in production: its stores and products are invented.
  - Database: Railway's MongoDB service, added to the same project. Set `MONGODB_URI` to a reference to that service's **private** connection URL (e.g. `${{MongoDB.MONGO_URL}}`; copy the exact name from the Mongo service's Variables tab), so traffic stays on Railway's private network and the password is never copied by hand. To run the [admin commands](#admin-commands) from a laptop, use the Mongo service's **public** URL instead; the private hostname only resolves inside Railway.
  - Deploys: every push to `main`, with **Wait for CI** on (service settings), so Railway deploys a commit only after its [CI](#ci) checks pass. Branch protection keeps a failing PR out of `main`; this keeps a commit from deploying before its checks pass. Phase work merges to `main` one task PR at a time; there is no integration branch.
  - Custom domain `app.example.com`, on the port the server listens on (Railway's `PORT`). The default `*.up.railway.app` hostname also works (set `FRONTEND_ORIGIN` to it), but a domain you own keeps invite links, the installed PWA and the Kroger redirect URI stable.
- **Cloudflare DNS:** create the record exactly as Railway shows it, with the proxy **off** (grey cloud, "DNS only"): `app` as a CNAME to the target Railway gives, plus the `_railway-verify` TXT record if Railway asks for one.

  Railway issues the certificate. A proxied (orange cloud) record puts Cloudflare in front as an extra proxy, so `TRUST_PROXY_HOPS=1` would key rate limits on Cloudflare's IPs, and it can block certificate issuance.
- **After the first deploy:** run `pnpm create-admin` against the production database (see [Admin commands](#admin-commands)), sign in at `https://app.example.com`, and confirm requests after login succeed. Only then set `SIGNUP_ENABLED=true` on Railway to allow invites.

## Service worker

A production build ships a service worker (`apps/frontend/src/sw.ts`, built to `/sw.js` by `vite-plugin-pwa` with the `injectManifest` strategy) so the app opens offline and can be installed. `pnpm dev` has none.

**What it caches.** Only the app shell, precached by Workbox at install: the built JS and CSS, the Latin `.woff2` fonts (other subsets load from the network when a page needs them), the icons and logo (not the two 512px install icons, which only the OS fetches, at install), `manifest.webmanifest` and `index.html` (the list is `globPatterns` and `globIgnores` in `apps/frontend/vite.config.ts`). A page load of any client-side route (`/`, `/signup#invite=…`) is answered with the precached `index.html`. `/api`, `/api/…`, `/health` and any path whose last segment has a file extension are never answered with the shell; they go to the network. The worker and the server decide this with the same function, `isAppShellPath` in `packages/shared/src/app-paths.ts`. It doesn't touch cross-origin requests or anything but GETs.

**The API cache (per user).** The signed-in user's API GETs are kept so the app can show their last-fetched lists offline (`apps/frontend/src/sw/apiCache.ts`). The API uses one cookie on shared URLs (`/api/todos` is everyone's), so a cache keyed by URL could hand one user's data to the next person on a shared browser. The rules:

- **One cache per user**, `api-<userId>`, and a response goes only in the cache of the user it was for. The worker can't read the httpOnly session cookie, so the server names the session's user in an `x-session-user` header on every API response that had a session (`packages/shared/src/session-header.ts`). The page also tells the worker who is signed in (`setServiceWorkerSession` in `src/lib/serviceWorker.ts`) after every session check, sign-in, signup and sign-out, and waits for its reply (at most a second) before the data hooks fetch. The current user is kept in memory and in a `sw-meta` cache, since browsers stop idle workers.
- **Wiped on every change of user**: a sign-out (even if the logout request failed), a different user signing in, a response naming someone other than the current user, and a 401 or a signed-out session check delete every `api-*` cache. A response that lands after the current user changed is dropped.
- **Cached:** GETs under `/api`, network first. A 200 is stored; when the network fails or takes over 5 seconds, the stored copy answers if it is under 24 hours old, with an `x-sw-cached-at` header saying when it was fetched. `GET /api/auth/session` is cached too, in its user's cache, so an offline start knows who is signed in.
- **Never cached:** every other `/api/auth/*` route (login, signup and logout answer with the session), `/api/invites` (its responses carry signup links), any non-GET, any response the server marks `no-store`, and any response that names no user. The server sends every API response `private, no-cache` with `Vary: Cookie`, and `no-store` on the auth and invite routes.
- **24 hours at most.** Older entries are never used, and are deleted when read and when a new worker activates.

Because responses name their user, a page the worker took over after it signed in (a first visit), or one from an older build that sends no messages, is still cached under the right user. `e2e/pwa/isolation.spec.ts` runs two members in one browser: after A signs out and B signs in, an offline reload shows B's data, nothing of A's, and only B's cache.

**Offline (read-only).** The app goes read-only when the browser says it's offline, or when the last API response came from the worker's cache (it carries `x-sw-cached-at`: the connection is up but not working, or slower than the 5-second timeout). The state lives in `src/lib/connectivity.ts`; `components/ConnectivityProvider.tsx` follows the browser's events and announces each change.

- **What works.** The signed-in user's last-fetched lists, under a banner across the top of the app (`components/OfflineBanner.tsx`): "You're offline. Showing your lists as of 3:04 PM. Changes are off until you reconnect." The time is the oldest `x-sw-cached-at` the page has received since it went offline, so everything fetched since then is at least that fresh, with the weekday if it's from an earlier day. Until a cached response arrives (the browser went offline mid-session and nothing has been requested since), the banner leaves the time out: "You're offline. Changes are off until you reconnect." Moving around works: the views, buckets, tabs, and every week of the meal plan (the plan is fetched whole, not week by week, so any week in the last cached copy shows, viewed online or not). The shopping list's Pending checkboxes and amounts are local, and stay usable.
- **Writes are off.** Every control that saves something is disabled, and `api.ts` refuses any write with an `OfflineError` before calling `fetch`. Nothing is queued to send later. Open dialogs keep their drafts; only their save buttons are off. **Log out is off too**: offline it would sign out only this browser, and the server's session would sign the app back in on reconnect. A request that can't reach the server shows "You're offline…" (with "Connect to the internet to load this." for a read), never the browser's "Failed to fetch" or "Load failed".
- **The 24-hour limit.** The lists come from the per-user API cache above, so nothing older than 24 hours is shown. A view with no cached copy younger than that says it needs a connection. With no cached session (signed out, or the last session check is over 24 hours old), an offline start shows the sign-in page with "You're offline. Connect to the internet to sign in."
- **Never offline.** Signing in, signing up, and Invites ("Invites need a connection."), whose requests are never cached.
- **Coming back.** The `online` event, or any response from the network, ends read-only mode. While the browser says it's online but answers keep coming from the cache, no `online` event will arrive, so the app sends `GET /api/auth/session` 5, 15 and 35 seconds in, then every 30 seconds, and when the page becomes visible. On each switch back it announces "Back online", checks the session again (it may have ended on the server, or the cookie may still be good after a sign-in page shown offline), reloads the todos, the recipes and the whole meal plan, and clears any error that only said it was offline.

**How updates reach users.** `src/lib/serviceWorker.ts` registers the worker after the page's `load` (with `updateViaCache: "none"`; the server also sends `sw.js` as `no-cache`) and asks for a new one every hour, and when the page becomes visible again if it last asked 5 minutes ago or more. Open tabs share the time of the last check through `localStorage`, so a tab skips its hourly check if any tab checked in the last half hour, and its visible check if any tab checked in the last 5 minutes. After a deploy, the new worker installs and then **waits**: it never takes over an open page by itself, because the deploy replaced the hashed bundles that page might still ask for. The page shows "A new version of Chexter is ready." with a **Reload** button (`components/UpdateBanner.tsx`), at the top of the app (pinned to the bottom of the screen in the narrow layout, 1100px wide and under, where the sidebar is a drawer behind the Menu button) or of the sign-in and signup cards, and announces "Update available" once. Reload tells the waiting worker to take over and reloads under it; if the worker hasn't taken over within 3 seconds, it reloads anyway. Pressing Reload again works if the first reload was cancelled. When another tab's Reload activates the new worker, it takes over every open tab and drops the old build's files from its cache, so a tab still running the old build shows the bar (or keeps it) until it reloads; its Reload then just reloads. A worker that activates by itself without waiting (the kill switch below) takes the bar away again.

**Kill switch.** If a broken worker ships, it stays in users' browsers until a fixed one replaces it. To remove it everywhere, set `selfDestroying: true` in the `VitePWA` options in `apps/frontend/vite.config.ts` and deploy. The build then emits a `sw.js` that unregisters itself and deletes every cache. Open pages that it controlled are reloaded once from the network, and the next load is plain network. A page that outlives the worker stops checking for updates once its registration is gone. While the switch is on, each page load registers that worker and it removes itself again; that is harmless. Turn it off in the deploy that ships the fixed worker. This was tried in Chromium and WebKit when it was added (Phase 3 T3).

**Testing.** `e2e/pwa/shell.spec.ts` covers the worker's install, an offline reload, Chromium's installability report and the update flow, `e2e/pwa/isolation.spec.ts` the per-user cache, `e2e/pwa/offline.spec.ts` the read-only mode and reconnecting, `e2e/pwa/install.spec.ts` the Install app button and the iOS dialog, and `e2e/pwa/manifest.spec.ts` the manifest, its icons and the head tags; `apps/frontend/test/sw/apiCache.test.ts` tests each cache rule as plain functions. `page.route` doesn't see requests a service worker handles in Chromium, so a spec that mocks API routes adds `test.use({ serviceWorkers: "block" })` (the `newContext` fixture passes it on). To clear a worker locally, use DevTools › Application › Service workers › Unregister, and Storage › Clear site data.

## Current scope

Todos (buckets, priorities, due dates), recipes, weekly meal plans with shopping-list generation, and per-user accounts with invite-only signup. Tasks can repeat daily, weekly, monthly or on a custom schedule. Completing one makes the next, and moving a repeating task's due date asks whether it's for this one or this and later ones. A task done on a regular schedule three times offers to repeat itself. Purchase history records what each user buys and where they buy it (see [Purchase history](#purchase-history)). Preferences hold shopping defaults (quality tier, servings, a weeknight time budget) and rules per product type ("pasta: always gluten-free"). The rules already order and filter the deals Meal planning shows, and Phases 6–7 will use them when they choose products. With Kroger turned on, a user chooses their Kroger store in Preferences, and Meal planning marks the recipes whose main ingredients are on sale there this week (see [Kroger prices and deals](#kroger-prices-and-deals)). Chexter is an installable app: from Safari's Add to Home Screen on iPhone and iPad (the sidebar's Install app button shows the steps), or the Install app button in Chrome and Edge. Installed, it opens from its own icon, starts offline, and shows the signed-in user's last-fetched lists read-only (see [Service worker](#service-worker)).

For what comes next, see `docs/specs/v2-roadmap.md`. `docs/specs/implementation-plan.md` is the original v1 build plan.

## Credits

The sidebar's view icons are [Solar](https://github.com/saoudi-h/solar-icons) icons by 480 Design, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), via `@solar-icons/react` (MIT).

## License

Copyright © 2026 Seth Moore. All rights reserved.

The source is public so it can be read. No license is granted to use, copy, modify or distribute it.
