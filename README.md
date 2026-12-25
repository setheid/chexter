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
- **Backend, Phase 7** (the Kroger cart): on the fake adapter and the fake sign-in and cart (`FakeKrogerUserClient`). vitest pins `TOKEN_ENC_KEY` and `KROGER_REDIRECT_URI` blank, and no test calls Kroger's sign-in or cart. Captured-log tests over the routes find no product, search term, item, task title, token, code, state or verifier in any line:
  - the sign-in: `kroger.connection.test.ts` (connecting, the callback, refreshes and their races, disconnecting, and that stored tokens and verifiers are never readable), `token-cipher.test.ts`, `kroger-cart.settings.test.ts` (when the cart sign-in is on, and the callback's rule), `kroger.user-real.test.ts` (against an injected `fetch`) and `kroger.user-fake.test.ts`;
  - the cart: `cart-runs.routes.test.ts` (building, reviewing and reading), `cart-runs.builder.test.ts` (which choices a rebuild keeps) and `cart-runs.send.test.ts` (each answer Kroger can give, sending again, restarts mid-send, and each purchase counted once);
  - `items.ratings.test.ts`: ratings, tried marks, and what a combine does with them.
- **Backend, Phase 6** (the model): on the fake model adapter, passed to `startTestServer({ llm: new FakeLlmClient() })`. vitest pins `LLM_MODE=off`, and no test calls Anthropic. Each route that calls the model has a captured-log test that finds no prompt, answer, item name or image in any line, and reads the fake's call log to check that nothing from Kroger reached the model beyond item names (the product check's pairs aside):
  - the adapter: `llm.real.test.ts` (the SDK answered through an injected `fetch`), `llm.metered.test.ts` (the budget, the lock, the time limit and the schema check), `llm.usage.test.ts`, `llm.mode.test.ts`, and `llm-evals.test.ts` (the eval suites' own checks);
  - the features: `recipes.cuisine.test.ts` (cuisine tags and their sweep), `sale-checks.test.ts` (the sale list the idea writer gets), `meal-ideas.routes.test.ts`, `tastes.routes.test.ts`, `purchases.receipt-photo.test.ts`, `items.combine-suggestions.test.ts` and `product-checks.test.ts`.
- **Frontend** (`apps/frontend/test`): components and hooks with Testing Library on jsdom. Tests find elements by role and accessible name, so a control without a name fails them. jsdom has no `showModal`; `test/setup.ts` stubs it. Phase 4's screens are in `PreferencesView.test.tsx`, `PurchaseHistoryView.test.tsx` and `RepeatSuggestionBar.test.tsx`, with `repeat.test.ts`, `itemStores.test.ts`, `storeLabels.test.tsx`, `purchaseSummary.test.ts`, `addFromList.test.ts` and `LazyScreen.test.tsx` beside them. Phase 5's are `KrogerStoreSection.test.tsx` (the store section and its picker), `MealPlanningDeals.test.tsx` (the marks, in every state) and `recipeMarks.test.ts`. Phase 6's are `MealIdeas.test.tsx` (the ideas row, its cards and Not for me), `ideaFormat.test.ts`, `recipeMarks.test.ts`'s `marksByIdea`, `LearnedTastesSection.test.tsx`, `AddFromListPhoto.test.tsx` with `receiptPhotos.test.ts`, and `CombineSuggestions.test.tsx`. Phase 7's are `KrogerCartView.test.tsx` (the review), `KrogerCartView.send.test.tsx` (connecting, sending, and each way a send ends), `CartRow.test.tsx`, `useCartRun.test.tsx` (polling, and answers that arrive out of order), `cartFormat.test.ts`, `KrogerAccountSection.test.tsx`, `krogerReturn.test.ts` with `App.krogerReturn.test.tsx` (coming back from Kroger's sign-in), `App.krogerCart.test.tsx`, and the ratings in `PurchaseHistoryView.test.tsx`.
- **Shared** (`packages/shared/test`): the Zod contracts and the pure functions both sides share: `calendar`, `recurrence`, `cadence`, `items` (its reviewed table of expected item keys is `test/fixtures/item-lines.ts`), `item-merges`, `stores`, `profile`, `receipts`, `deals` (its reviewed table of product matches is `src/product-matches.ts`, exported as `@todo-app/shared/product-matches` because its `ambiguous` rows are also the product check's eval set), `kroger-vocabulary`, `recipes`, `meal-ideas` (`checkDraft` and the idea contracts), `tastes` (learned tastes, familiarity and the dish check), `package-math` (sizes, amounts and how many packages), `cart-picking` (every rule for picking a product, as tables), `cart-runs`, `product-ratings` and `upc-keys` (which product codes are the same product).
- **Root** (`pnpm test:root`, config in `e2e/vitest.config.ts`): checks of the repo as a whole that need no browser, today the stylesheet contrast check (see [Accessibility scan](#accessibility-scan)) and `e2e/playwright-image.test.ts`, which fails when CI's Playwright image tag and the installed `@playwright/test` differ (bump the tag in `.github/workflows/ci.yml` with the package).

### End-to-end tests

Playwright specs live in `e2e/`, configured by `playwright.config.ts` at the root. They run against the production topology: one backend process serving the built frontend (`node apps/backend/dist/index.js --serve-frontend`), not the Vite dev server.

1. Start MongoDB with `pnpm mongo:up`.
2. Install the browsers once: `pnpm exec playwright install chromium webkit`.
3. Run `pnpm e2e`. It builds everything, starts the server on port **3101** (so a dev backend on 3001 doesn't collide), seeds the database, and runs every spec on two projects: `desktop-chromium` (1280×800) and `mobile-webkit` (iPhone 14, under the phone breakpoint). After a build, `pnpm exec playwright test` skips the build step, and `pnpm e2e:ui` opens Playwright's UI mode.

`e2e/smoke.spec.ts` walks the whole app once as a newly invited user: sign up, a bucket and tasks, Priorities reordered, a weekly task completed and its next one there, a Kroger store chosen and a recipe marked on sale, three meal ideas suggested and one saved as a recipe, a meal planned, the shopping list generated, built into a Kroger cart and sent, a Groceries task completed and shown in Purchase history as one purchase though it was also sent, and all of it again after a reload. Each feature has its own spec beside it: `due-dates.spec.ts` (a task due today is under Today, labeled today, in Chicago), `repeating.spec.ts`, `repeat-suggestions.spec.ts`, `preferences.spec.ts`, `purchases.spec.ts` (the ledger from tasks, by hand, common items, a pasted receipt and a receipt's photos, its corrections, a product rated for the cart, and items to combine), `stores.spec.ts` (where each item is bought), `kroger-store.spec.ts` (a Kroger store chosen, kept, changed and removed, and each user's own), `kroger-opt-out.spec.ts` (Kroger turned off for one user), `recipe-deals.spec.ts` (the sale marks on a user's recipes, from the real route), `meal-ideas.spec.ts` (ideas suggested, passed on for good, refreshed until the week's allowance is used, and one saved into the week), `learned-tastes.spec.ts` (Meal ideas in Preferences: a taste forgotten and a never allowed again, each undone), `kroger-cart.spec.ts` (a week built into a Kroger cart and reviewed: a cheaper option, a rating, a swap, a skip and an item bought elsewhere), `kroger-send.spec.ts` (Kroger connected, declined and disconnected; a cart sent, built and sent again with its warning, and marked done; and items Kroger didn't confirm, sent again), `lists.spec.ts` (a list's completed tasks sink below Completed, and Clear deletes them) and `csp.spec.ts`, plus the PWA specs under `e2e/pwa/` (see [Service worker](#service-worker)). The server runs `KROGER_MODE=fake`: three invented stores at ZIPs `00001`–`00003` and an invented catalog, so no spec calls Kroger; its sign-in is a page with two links, and its cart is in the server's memory (`e2e/cart.ts` has the week the cart specs plan). It runs `LLM_MODE=fake` with `LLM_RECEIPT_PHOTOS=on`, so no spec calls Anthropic; the photo specs send receipts drawn from invented text (see [Purchase history](#purchase-history)).

The server's settings come from `e2e/env.ts`, never from `.env`. The database is `todo_app_e2e` on `mongodb://127.0.0.1:27017` (set `E2E_MONGODB_URI` to use another server). Before each run, `pnpm --filter @todo-app/backend e2e:seed` drops that database and creates one admin, `admin@example.com` / `correct horse battery staple`. The seed refuses any database whose name doesn't end in `_e2e`, so it can't wipe a real one. Specs reuse the admin's saved session (`e2e/.auth/admin.json`) and create their own uniquely named data; see `e2e/fixtures.ts` for the `adminPage`, `api` and `freshMember` fixtures.

### Accessibility scan

`e2e/a11y/views.spec.ts` walks every view and modal state (signed out, each signup screen, every view, each modal, the shopping list before and after generation, the update bar, the Install app button and its iOS dialog, and offline with cached data, on Invites, and signed out) on both projects. Phase 4 added these states: the edit dialog (plain, with a custom repeat, asking which occurrences move, and for a Groceries task with its store field), cards with a repeat badge and with a store label, the pending list with a store label, the repeat suggestion bar, Preferences with and without rules and the rule dialog with errors, Purchase history empty and with items, the add-a-purchase dialog with an error, the details dialog with and without the combine warning, and the add-from-a-list dialog with common items ticked and with a receipt preview showing an error. Phase 5 added Meal planning while its code loads; the Kroger store section with no store and with one chosen; the store picker empty, with a ZIP error, with no results, and with results including a store that can't be chosen; and Meal planning's sales with no store chosen, while checking, with marks shown, with a recipe's deal expanded in its details, and partial. Phase 6 added the meal ideas (none yet, writing, ready with marks, an idea's details, Not for me, no refreshes left, failed, and the month's budget spent), Meal ideas in Preferences (empty, with tastes, and after a change), the add-from-a-list photo tab (empty, a photo that can't be read, photos chosen, reading, their rows, and not read), and Items to combine (looking, nothing found, not found, the list, and all handled). Phase 7 added a purchase's products rated and not; the Kroger cart with nothing to review, building, with every group and the list changed, searching, nothing matched, Swap, Buy elsewhere with an error, a product tried and not rated, old prices, a failed rebuild and a failed build; the Kroger account not connected, connected, asking to disconnect, and needing a new sign-in; and sending: connect to send, the dialogs before a send, before items sent before and before sending again, a send that couldn't start, sending, sent, sent and marked done, and stopped with items not confirmed, with Kroger busy and with a sign-in needed. On each state it runs axe (`e2e/a11y/scan.ts`: WCAG 2.0/2.1/2.2 A and AA plus best practices), fails on any control smaller than 24×24 px, and saves a screenshot to `test-results/a11y-screenshots/<project>/`. Any violation fails the test, with axe's full report attached. There is no allowlist: fix a violation in the PR that introduces it.

The other specs in `e2e/a11y/` drive the app with the keyboard alone: `dialogs.spec.ts` (focus trap, Esc, focus return), `reorder.spec.ts` (Priorities with Tab and Enter), `forms.spec.ts` (signup and sign-in, the composer, the sidebar's bucket form, the recipe editor, and from Phase 4 a repeating task created, edited and moved with its scope, the edit dialog after the card leaves the view, where a Groceries item is bought, the repeat suggestion, Preferences' defaults and a rule, and Purchase history's add, store, common items and pasted receipt, and from Phase 5 a Kroger store searched, chosen and removed, from Phase 6 a receipt's photos read, and a suggested pair combined and another kept apart, and from Phase 7 a product rated) and `flows.spec.ts` (flagging a task, adding a meal to a slot, generating the shopping list and checking off an item, from Phase 5 the sales in Meal planning: the link to Preferences with no store, a recipe opened from "Good this week", and its deals, from Phase 6 meal ideas suggested, read, passed on and saved into the week, and in Preferences a taste forgotten, a never allowed again, and both undone, and from Phase 7 a Kroger cart reviewed, and one sent: Kroger connected, items it didn't confirm sent again, and the rest marked done). On WebKit, Tab skips buttons as Safari does, so specs press Tab through `tabKey()` from `e2e/fixtures.ts`, or through its `tabTo()`, `pressEnterOn()` and `typeInto()` helpers.

`e2e/a11y/contrast.test.ts` checks the stylesheet's colors from source, with no browser: every text color against every surface it's used on (4.5:1), and the focus ring against the surfaces and the black borders (3:1). It reads every stylesheet under `apps/frontend/src`: `styles.css`, and those a lazy screen loads with its code (`components/MealPlanning.css`, `components/DealList.css`, `components/AddFromListForm.css`, `components/KrogerStoreSection.css`, `components/KrogerAccountSection.css`, `components/KrogerCart.css`, `components/PurchaseProducts.css`). It fails if any of them uses a text or background color it doesn't test. Run it with `pnpm test:root` (`pnpm test` runs it too).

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

Chexter keeps its own record of what each user buys, since Kroger's API offers no order history. Later phases read it: the product a user usually buys comes first among an ingredient's deals, and an item bought at another store isn't searched at Kroger (Phase 5, see [Kroger prices and deals](#kroger-prices-and-deals)); meal ideas are told the user's staples, and each idea says how many of its ingredients they buy (Phase 6, see [Meal ideas and the model](#meal-ideas-and-the-model)); and the Kroger cart takes the items bought at Kroger, and picks among the products a user has approved (Phase 7, see [Kroger cart](#kroger-cart)). The code is in `apps/backend/src/modules/purchases`, with the contracts in `packages/shared` (`items.ts`, `stores.ts`, `item-merges.ts`, and the `purchases` and `item-settings` subpaths).

**What feeds it.**

- **Completing a Groceries task.** Only tasks in the system Groceries bucket count; a bucket of the user's own ("Hardware") doesn't. Reopening the task takes the purchase back.
- **Adding by hand** on the Purchase history screen: one purchase at a time, or many through "Add from a list". That dialog offers a checklist of common items, reads a pasted Kroger receipt (Purchase History › a purchase's details › Receipt), or, on its Photo tab, reads up to four photos of a paper receipt or screenshots of an order. Each line is shown in a preview to fix before it's saved. Each tick or line is one purchase dated when it's saved; nothing is back-dated.
- **Sending a cart to Kroger** (Phase 7, see [Kroger cart](#kroger-cart)). Each item Kroger added lands on the same purchase as its Groceries task, with the product's code, brand and description, so sending it and then completing the task counts once, in either order.

**How it counts.** Every item name goes through one function, `normalizeItem` (`packages/shared/src/items.ts`): "2 lbs boneless chicken thighs" is the item `chicken thigh`. Each purchase is one event in `purchaseEvents`, keyed by its occurrence: a generated grocery line by its week and item, any other task by its id, a manual add by its own id. The event lists every signal that confirmed it with what sent it (a task id, a cart line, a manual entry), so withdrawing one signal never takes another's. `purchaseItems` holds one row per item (times bought, monthly counts, products and brands), rebuilt from that item's events after every change. The screen's "staples first" order, "usually Simple Truth" and "You used to buy this" are computed from it on read.

**Corrections.** The Purchase history screen can remove a purchase or a whole item, rename an item, combine it with another (a renamed item whose name is another item's), set its product type, and set where it's bought. These live in `itemSettings`, one row per user and item, and a combine moves the item's purchases to the other item until it's taken back. Each change marks the events it affects as not yet counted before it saves, so a crash partway leaves work for the sweep rather than a wrong count.

**Ratings** (Phase 7). An item's details list its products, each with a thumbs up ("Picked for your cart.") and a thumbs down ("Never picked for your cart."), either of which can be taken back. The Kroger cart's review rates products too, and marks one it sent that the user hadn't rated as **tried**, which is neither (see [how a product is picked](#how-a-product-is-picked)). Ratings are the user's own and are never counted from purchases. They're on the item's settings (`itemSettings.products`, at most 30 an item, where a tried mark gives way before a rating does), matched by `upcKeys` so a receipt's code and Kroger's are one product. A combine copies the ratings to the other item, and taking it back removes the copies.

**Receipt photos** (Phase 6, with `LLM_MODE` on and `LLM_RECEIPT_PHOTOS=on`; the session's `features.receiptPhotos`). The browser makes each photo a JPEG of at most 1.5 MB and 2,000 px before it's sent, and `POST /api/purchases/receipt-photo` sends the images to the receipts model, which answers each line's name, brand, quantity and code (UPC or PLU) but no prices. The rows go into the same preview and bulk add as a paste's, made by the paste's own naming steps (`receiptPhotoRows` in `@todo-app/shared/receipts`). Nothing of a reading is kept: not the images, nor the model's answer. The tab's hint says the photos are read by AI. Limits: one reading at a time, 10 an hour, four photos, and the month's budget, checked before the 8 MB body is read. The test images in `apps/backend/test/fixtures/receipt-images/` are drawn by `pnpm receipts:render` from invented text in `receipts.json`, each with its right answer; no real receipt goes in the repo.

**Items to combine** (Phase 6, with `LLM_MODE` on). **Find items to combine** in the toolbar opens a dialog that asks the extraction model, through `POST /api/items/combine-suggestions`, which of the user's items look like the same thing ("CHKN THGH BNLS" and "chicken thighs"), with each pair's names as the items' own. **Combine** is the details dialog's combine; **Not the same** marks the pair so it isn't suggested again (`itemSettings.distinctFrom`); either can be undone while the dialog is open. Nothing changes until the user chooses, and no item key changes without them. The model is sent item names only (the user's own items), and the server drops any pair it can't take: an item not in the history, one already combined, or a pair marked Not the same. Limits: one ask at a time and 5 an hour.

**Where each item is bought.** Each item remembers its store (`itemSettings.store`), set in a Groceries task's edit dialog or in Purchase history. An item with no store is bought at Kroger, and so is one set to any of Kroger's own store names (King Soopers, Ralphs, Fred Meyer…; `isKroger` in `stores.ts`). Any other store shows as a label ("At Costco") on Groceries cards and the shopping list's pending lines. Recipes don't carry a store.

**What the sweeps repair.** There are no transactions, so each multi-step write leaves a marker that a sweep finishes if the process dies first. The sweeps run at startup and on an interval in the server process (`lib/sweep.ts`), stop between items at shutdown, and are safe to run twice:

- **Completion effects** (every minute, `modules/todos/effects.ts`). Completing or reopening a task marks it `effectsPendingSince`, runs its effects (the next occurrence of a repeating task, the purchase signal, the completion log that repeat suggestions read), then clears the mark. The sweep reruns any mark older than a minute.
- **Purchase projection** (every 10 minutes, `modules/purchases/service.ts`). It rebuilds each item that has an event written or changed since its last rebuild and left uncounted for over a minute. A rebuild writes only if no other rebuild of that item landed since it read, so two at once can't leave the older result.
- **Cart send effects** (every minute while Kroger is on, `modules/cart-runs/service.ts`). A send marks its cart `effectsPendingSince` until the purchases and tried marks of what Kroger added are written. The sweep writes them again for any mark older than a minute, after settling a send that a restart cut short.
- **Completed-task purge** (hourly, from before Phase 4) deletes completed tasks with a due date 7 days after completion. Their purchases and completion-log rows stay.

## Kroger prices and deals

A user chooses the Kroger store they shop at in Preferences, where it's the first section. When they open Meal planning, the server searches that store's products, right then, for the main ingredients of their saved recipes, and the screen marks what's on sale:

- a chip on each recipe card ("2 on sale");
- in a recipe's details, an "On sale" tag on each such ingredient, with its deals behind "See the deal";
- "Good this week" at the top of the Recipes tab: up to four recipes with the most on sale;
- the week's meal ideas, marked the same way (Phase 6, see [Meal ideas and the model](#meal-ideas-and-the-model)).

There is no list of deals to browse: a sale shows up as a reason to cook something. With no store chosen, Meal planning says so and links to Preferences. All of this needs `KROGER_MODE` set to `real` or `fake` (see [Configuration](#configuration)). With `off`, the store section and every mark are hidden, and every Kroger route is a 404. The plan, and why it took this shape, is [docs/specs/phase-5-tasks.md](docs/specs/phase-5-tasks.md).

**What counts as on sale.** Only main ingredients count: produce, proteins and pasta (`DEAL_INGREDIENT_TYPES` in `packages/shared/src/deals.ts`). Dairy, eggs, pantry goods, bread, rice, tortillas and any ingredient marked bulk are on-hand items, so they don't count. A product is a deal on an ingredient when all of these hold:
- the matcher says it is that item (`matchProductToItem`, backed by the reviewed table in `packages/shared/src/product-matches.ts`), or, where code can't decide and `LLM_PRODUCT_CHECK` is on, the model does (see [the product check](#the-product-check));
- it's in stock;
- it's at least 10% and $0.25 below its regular price;
- the sale hasn't ended.

A product of a brand or label a rule avoids, or one missing a label a rule requires, is left out. Among an ingredient's deals, the user's usual product comes first, then what a rule prefers.

**What Kroger's Acceptable Use Policy allows.** The policy prohibits building a database from API responses, changing product data, and comparing prices with other retailers. So the app:
- **Searches only when the user asks:** by opening Meal planning, suggesting meals, or building a Kroger cart. Opening Meal planning sends `GET /api/recipe-deals`, which searches for up to 40 ingredients that are main ones or might be (an item with no known type is searched, and the matched product's type decides whether it counts), those used in the most recipes, 4 at a time. There is no background job. After 8 seconds of searching, the route answers with what it has and says it's partial. The rest of that visit's searches go on after the answer to fill the cache, but never beyond that visit's own ingredients.
- **Keeps results in memory for an hour.** The cache (`PRODUCT_CACHE_TTL_MS`) is per store and search term, in the server process only. It's never written to Mongo or disk, and a restart empties it. Replies about Kroger data are `no-store`, so the service worker keeps none of them.
- **Shows Kroger's data as returned.** Brand, description, size, and the store's name and address appear verbatim: never shortened (no CSS ellipsis either), reworded or re-cased. Prices are the numbers returned. The app's own labels ("On sale", "Your usual") sit beside the data, never in it.
- **Keeps only the store id.** `profile.krogerLocationId` is checked with Kroger when it's set. The store's name and address are fetched through the cache when shown, and the ZIP code typed into the picker is never kept.
- **Never compares prices with another store's.** Items bought at other stores aren't searched, except in a Kroger cart built with **Include items you buy elsewhere**, which shows Kroger's price alone.
- **Stores nothing derived from sale checks.** There's no record of what was searched or which deals a user saw. (A Kroger cart is stored, with the products found for it: see [what's stored](#what-a-cart-stores).) The logs carry counts and timings, and never a search term, ZIP code, store id or Kroger URL (`apps/backend/src/lib/request-log.ts`).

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

## Kroger cart

**Build Kroger cart**, on the Groceries list and on Meal planning's Shopping List tab, finds a product at the user's Kroger store for each task whose item is bought there. The **Kroger cart** screen lists what it found to review, and **Send to Kroger cart** adds it to the user's own cart at Kroger. The app never checks out: the user does that in the Kroger app or on kroger.com.

Building and reviewing need `KROGER_MODE` set to `real` or `fake`, and a chosen store that offers pickup. Sending also needs the cart sign-in (the session's `features.krogerCart`), which `fake` always has, and `real` has once both `TOKEN_ENC_KEY` and `KROGER_REDIRECT_URI` are set (see [Configuration](#configuration)). Without it, the review says "Sending to your Kroger cart isn't set up yet." The screen is hidden while Kroger is off, on the server or for the user. The plan, and why it took this shape, is [docs/specs/phase-7-tasks.md](docs/specs/phase-7-tasks.md).

**Building.** `POST /api/cart-runs` answers 202 with the cart (a "run" in the code) `building`. The server builds it in its own process, and the screen polls until it's ready. It takes every active Groceries task whose item has no other store, at most 100 in the list's order; **Include items you buy elsewhere** takes the rest too. Then, for each task:
1. It searches the store for the item, through the same shared searches and hour-long cache as Meal planning. After 45 seconds it goes on with what it has, and an item whose search didn't finish can be searched again from the review.
2. It looks up products the user has approved that the search missed: at most 3 an item and 60 a cart.
3. Where code can't tell whether a product is the item, it asks [the product check](#the-product-check), when that's on.
4. Code picks a product and works out how many packages cover the amount. The model never picks one.

A user has one unsent cart at a time. Building again rebuilds it and keeps the user's choices where they still apply, and a rebuild that fails keeps the cart as it was.

<a id="how-a-product-is-picked"></a>**How a product is picked** (`@todo-app/shared/cart-picking` and `package-math`). A product can be picked when it is the item (the matcher says so, or the user has rated or bought it), it's in stock, it's available for pickup, it has a price, and it has every label the user's rule requires. The pick is the first of these that finds one:
1. **A product the user approved,** or the same product in another size: the cheapest per unit at current prices, as long as it doesn't buy much more than the amount (half as much again, or a quarter for food that spoils). So two half gallons on sale can beat the usual gallon.
2. **A product, or another of a brand, from Purchase history** that the user hasn't rated. The review asks whether it's their usual.
3. **The best of the rest:** first by the labels and brands the rule prefers, then by the user's quality tier, then by fit and price.

A product that's turned down, avoided by a rule, or tried and not yet rated is never picked for the user, but **Swap** still lists it. A product they haven't rated that would cost at least 10% less per unit and save at least $0.50 is offered as **Switch this time**, never picked.

**Approvals are the user's alone.** A thumbs up, or a yes to "Is this your usual …?", approves a product, and a thumbs down turns it down. Sending one they haven't approved only marks it **tried**, and the next cart asks whether to keep it. Purchase history shows every rating and can change it (see [Purchase history](#purchase-history)).

**Reviewing.** The cart is in groups: **Needs a look** (say, nothing matched, the amount is unclear, or it would buy far too much), which isn't sent until the user has looked at it; **Quick questions**; **In your cart**; **Skipped**; and **Done on your list**. On each item the user can swap the product, search in their own words, change the count (up to 24), skip it, rate its product, or buy it elsewhere, which saves the item's store and so keeps it out of later carts. The screen offers a rebuild when the Groceries list has changed, or when the prices are over an hour old or a sale has ended. The estimated total is the app's own sum: "Kroger's total may differ. Digital coupons aren't included."

**Connecting Kroger.** Each user connects their own Kroger account, from **Kroger account** in Preferences or from the cart. It's Kroger's sign-in (OAuth with PKCE) for one permission, adding to the cart (`cart.basic:write`): the app can't see the account, its orders or what's in the cart. A sign-in in progress can be used once, within 10 minutes.
- **Tokens** are sealed with AES-256-GCM under `TOKEN_ENC_KEY`, each bound to its user and field, so one copied to another record won't open.
- **Refreshes:** an access token with under 5 minutes left is refreshed before it's used. Kroger replaces the refresh token each time, so refreshes run one at a time per user, and the new one is saved before it's relied on.
- **Reconnect Kroger** shows when Kroger refuses a refresh, or when the tokens no longer open because the key changed. An outage at Kroger leaves the account connected.
- **Disconnect** deletes the tokens.

**Sending.** Items go in calls of up to 25, one call at a time, in the background like a build. What each answer from Kroger means:

| Kroger's answer | The call's items | The send |
|---|---|---|
| Accepted (2xx) | `added` | Goes on. |
| Refused, one item in the call | `rejected`, with Kroger's code | Goes on. That item can't be sent again from this cart. |
| Refused, several items in the call | `unknown`: Kroger may have added the good ones | Goes on. Sent again, each of them goes in a call of its own. |
| Timeout, 5xx or dropped connection | `unknown` | Stops (`uncertain`). |
| Busy (429), or `KROGER_CART_DAILY_BUDGET` is spent | Not sent | Stops (`rateLimited`). |
| The sign-in is no longer good (a refused refresh, or a second 401 after one), or lacks permission (403) | Not sent | Stops (`needsRelink`). |
| No answer to a token refresh, or the request itself is refused (a 404, or a 4xx with no cart code before Kroger has understood any call of this send) | Not sent | Stops (`unavailable`). |
| None: the server stopped mid-send | `unknown` if the call was out, else not sent | Stops (`interrupted`). |

The app can't read the Kroger cart, so it never guesses. An add that may have gone through isn't repeated unless the user asks: the screen lists the `unknown` items to check in the Kroger cart, and **Send these again** warns that it could add them twice. **Send the rest** sends what no call has tried. Sending also asks first when another cart sent the same items in the last 14 days.

**After sending.** Each item Kroger added is recorded in Purchase history as one purchase with its Groceries task, and its product is marked tried if the user hadn't rated it or approved another size of it. The tasks stay open until the user completes them or presses **Mark these done**. A sweep finishes these records if the server stops first (see [What the sweeps repair](#purchase-history)).

<a id="what-a-cart-stores"></a>**What's stored.**
- **`cartRuns`:** an unsent cart keeps, for each item, up to 8 products Kroger returned, with their words and prices, so a swap needs no new search. The first send deletes all but the one chosen for each item, which stays with its words, price, count and result. That includes items that weren't sent, such as a skipped one. A cart goes 180 days after its last build or send, and a failed first build after 7. An unsent one can be discarded.
- **`krogerTokens`:** the sealed tokens, and when the account was connected. **`krogerSignIns`:** a sign-in in progress, deleted when it finishes and within minutes of expiring.
- **On other records:** the product on its purchase (code, brand and description), and ratings and tried marks on the item's settings. Of the store, only its id.
- **Never:** the replies are `no-store`, so the browser and the service worker keep none of them, and the logs carry counts and codes only.

**What's assumed.** None of this is confirmed yet. Each is one constant or one contained change, and the task doc says what to do if it turns out wrong:
- One call takes 25 items (`CART_CHUNK_SIZE`, `modules/cart-runs/sender.ts`).
- For a product sold by weight, a quantity is whole pounds (`BY_WEIGHT_QUANTITY_IS_POUNDS`, `package-math.ts`). Set to `false`, those items are left for the user to add at Kroger.
- A refused call may still have added some of its items (`CART_REJECT_ADDS_NOTHING` is `false`, `sender.ts`). This one assumes the worst: `true` would let the sender split a refused call to find the bad item.
- `https://www.kroger.com/cart` opens the user's cart (`CART_SITE_URL`, `CartSent.tsx`).
- Kroger's policy prohibits "tracking, sharing, or storing data derived from items added to a customer's cart". Keeping sent carts, the purchases and tried marks they make, and approved product codes is assumed to be allowed. The owner decided that on 2026-12-16 while the app has only invited users ([Decided with the owner](docs/specs/phase-7-tasks.md#decided-with-the-owner-2026-12-16)).

`pnpm kroger:auth-probe -- --cart-probe --location <store id>` checks the first three against a real cart, with three items in a call rather than 25, and the link is checked by hand (C2 in the task doc). It hasn't been run yet.

**Limits.** Each user can build 10 carts, search 30 times from the review, send 10 times and start 10 sign-ins an hour. `KROGER_CART_DAILY_BUDGET` caps the whole app's cart calls a day.

**The fake.** With `KROGER_MODE=fake`, Kroger's sign-in is a page with two links, **Allow** and **Deny**, and the cart is in the server's memory, so after a restart the account reads as needing a reconnect. Two products in its catalog show what goes wrong. Add a Groceries task with one's exact name:
- **Example Unconfirmed Crackers:** any call with it is never confirmed, so its items are `unknown` and the send stops.
- **Example Refused Soda:** any call with it is refused, so it's `rejected` alone, and `unknown` with other items.

**Where the code is.**
- The routes, in `apps/backend/src/modules/cart-runs`: `POST /api/cart-runs`, `GET /api/cart-runs/current`, `GET` and `DELETE /api/cart-runs/:id`, `PATCH /api/cart-runs/:id/lines/:lineId` and `POST …/search` for the review, and `POST /api/cart-runs/:id/send` and `…/mark-done`. `builder.ts` builds, `sender.ts` sends and writes the purchases, `staleness.ts` tells when a cart is out of date, stuck or sent before, and `service.ts` ties them together.
- The sign-in, in `modules/kroger/connection.ts` and `connection-routes.ts`: `POST /api/kroger/connect`, `GET /api/kroger/callback`, `GET /api/kroger/connection` and `POST /api/kroger/disconnect`. The seal is `lib/token-cipher.ts`, and Kroger's sign-in and cart calls are in the adapter's `user-client.ts`, `user-real.ts` and `user-fake.ts`.
- Ratings: `modules/items/ratings.ts`.
- The contracts and pure functions: `@todo-app/shared/cart-runs`, `cart-picking`, `package-math` and `kroger-connection`.
- The screens: the cart (`KrogerCartView.tsx`, `CartRow.tsx`, `CartSent.tsx`, `hooks/useCartRun.ts`) is a lazy chunk of its own, **Kroger account** (`KrogerAccountSection.tsx`) loads with Preferences, and the ratings (`PurchaseProducts.tsx`) with Purchase history.

## Meal ideas and the model

Phase 6 brought in Claude, through Anthropic's API, for a few jobs code can't do well:

- **Meal ideas** in Meal planning: three dinner ideas a user doesn't already have, written around what they cook and buy and what's on sale at their store.
- **Meal ideas** in Preferences: what the app has learned about their tastes, each item removable.
- **Cuisine tags** on recipes, which the ideas and the tastes read.
- **Receipt photos** and **Items to combine** on Purchase history (see [Purchase history](#purchase-history)).
- **The product check**, which settles product matches the deal math can't decide.

Every one needs `LLM_MODE` set to `real` or `fake` (see [Configuration](#configuration)). With `off`, each is hidden, its routes are 404s, and the rest of the app works as before. The session's `features.llm` tells the screens. The plan, and why it took this shape, is [docs/specs/phase-6-tasks.md](docs/specs/phase-6-tasks.md).

**The ideas row.** On the Recipes tab, above "Good this week", **Suggest meals** writes a batch of three dinners: two close to home, built on what the user cooks, and one marked **Something new**, built on something they don't. Ideas are asked for, never written in the background: `POST /api/meal-ideas` answers 202 with the batch `writing`, the server writes it in its own process, and the screen asks `GET /api/meal-ideas` until it's `ready` or `failed` (a batch still writing after 5 minutes reads as failed). A batch is kept for seven days and shown on every visit. **New ideas** replaces it, at most twice more a week: three batches a week, the week turning at Monday 00:00 UTC, and a failed batch doesn't count. Under the row: "Ideas are written by AI. Check the ingredients for allergies."

Each card shows the idea's cuisine and time, a line on why it was picked, a chip for its main ingredients on sale (marked by `GET /api/recipe-deals`, as recipes are, with their deals in the idea's details), and "You buy 4 of these ingredients" from Purchase history. **Save** opens the recipe editor filled in ("Save idea as a recipe", with **Also plan it for** a day this week), so amounts are checked before anything enters the library; a saved idea is an ordinary recipe. **More like this** and **Not for me** (an ingredient, the cuisine, takes too long, or something else, with "Never suggest … again" for an ingredient or cuisine) teach the next batch. Not for me hides the card, with no replacement. With no store chosen, or Kroger off, ideas are written from tastes and history alone, and the cards say nothing about sales.

**How a batch is written** (`modules/meal-ideas/service.ts`):
1. **Context**, from the user's own records: their recipes' names, main ingredients and cuisines, meals planned lately, product rules in words (`describeRule`), servings and weeknight time budget, learned tastes, the never-suggest list, staples from Purchase history, and this week's earlier ideas with their feedback.
2. **Sales:** the items on sale at their store among their recipes' main ingredients, and among up to 10 everyday items they don't cook with (the week's exploration items), as item keys only (`saleChecks.saleItemsFor`, sharing Meal planning's searches). With `IDEAS_SALE_CONTEXT=off`, or no store, the prompt has no sales, and the new idea is built on an exploration item or a cuisine they haven't cooked lately.
3. **Writing:** the generation model answers drafts as JSON checked against a schema. It writes ingredient lines as a person would; code works out each line's item.
4. **Checking:** code checks every draft (`checkDraft` in `@todo-app/shared/meal-ideas`, and the dish check in `@todo-app/shared/tastes`): amounts parse, nothing on the never-suggest list, within the time budget, every sale anchor real and used, the batch's kinds, and no dish already suggested this week. A draft that fails goes back with its reasons, at most twice, and the batch keeps what passes. Product rules aren't the model's to apply: a gluten-free household's pasta dish names "spaghetti", and the rule picks the product when the groceries are bought.
5. **Saving:** the batch keeps its drafts, the codes of the checks they failed, its sale anchors as item keys, and what its calls cost.

**Meal ideas in Preferences** (`modules/tastes`). Tastes aren't stored: they're worked out on each read from the meals a user plans, the recipes they save, and what they say about ideas, through each one's main ingredients, proteins and cuisine, each signal fading with a half-life of 90 days. The section shows three clusters, **More of**, **Less of** and **Never**, each with rows of cuisines and ingredients. A chip's × forgets a taste (signals from before it are ignored after, `profile.forgottenTastes`), or allows a never-suggested one again (`profile.neverSuggest`), and the change line under the cluster offers **Undo**. Routes: `GET /api/tastes`, `POST /api/tastes/forget` and `/unforget`, and `POST` and `DELETE /api/tastes/never-suggest`. Each answers with the whole section.

**Cuisine tags** (`modules/recipes/cuisine.ts`). Once a save has answered, the extraction model is asked for the recipe's cuisine, once per version of its name and ingredient names, and its tag is written only onto the version it asked about. The editor's **Cuisine** select is the user's own, and the model never changes a cuisine the user chose or cleared. An hourly sweep tags up to 50 recipes saved before this or not yet tagged; a recipe whose tag failed waits half an hour, doubling to a week. A saved idea keeps its own cuisine.

<a id="the-product-check"></a>**The product check** (`modules/kroger/product-checks.ts`, with `LLM_PRODUCT_CHECK=on` as well as `LLM_MODE`). Where `matchProductToItem` can't decide whether a product is an ingredient's item, because a type is unknown ("pork shoulder roast" for pork shoulder), it answers `ambiguous`. After a sale check's searches, the extraction model is sent those pairs, at most 60, as numbered rows of the item key, the product's description and its categories (never a product id), and answers whether each is the item; a confirmed pair counts as `close`. Only pairs that could mark something are sent: on sale, in stock, a main-ingredient type, and passing the user's rules. A load waits for the answer for 3 seconds and then answers with Phase 5's marks; the call carries on, so the next load has its verdicts. Verdicts are kept in memory for an hour, per user, and never stored. Building a [Kroger cart](#kroger-cart) asks it too, about the products that could be picked, and waits up to 30 seconds. It's the one feature that sends Kroger's own words to Anthropic, so it has its own switch.

**What goes to Anthropic, and what doesn't.**
- The user's own data, for their own requests: the context above, their recipes for cuisine tags, their item names for combines, and their receipt images.
- From Kroger, which items are on sale, named as the app's item keys ("chicken thigh"). Never Kroger's descriptions, brands, prices, product ids or the store, except the product check's descriptions and categories.
- Nothing is shared between users: each call carries one user's data, and its answer is used only for them.

Kroger's Acceptable Use Policy prohibits "sharing data derived from customer searches", and both uses of Kroger data above might count. They're assumed allowed until Kroger answers the owner's question (C1 in the task doc). A no to the first turns `IDEAS_SALE_CONTEXT` off, and a no to the second turns `LLM_PRODUCT_CHECK` off.

**What's stored.** `mealIdeaBatches`: the drafts, the checks they went through, the feedback, the recipe each saved idea became, and the cost (kept a year). On recipes: `cuisine` and who set it. On the profile: `neverSuggest` and `forgottenTastes`. On item settings: `distinctFrom`. `llmUsage`: per user and UTC month, and one row for the whole app, the calls by kind, the tokens and the estimated cost (kept 400 days). Never a prompt, an image, a model answer beyond the drafts, or anything from Kroger. The logs carry each call's kind, model, tokens, cost, time and stop reason, and never a prompt, an answer, a recipe, an item name or an image.

**Budgets and refusals.** Every call goes through one metered adapter (`apps/backend/src/lib/adapters/llm`). Spend is capped in estimated dollars a UTC month: `LLM_USER_MONTHLY_BUDGET_USD` ($3 a user) and `LLM_TOTAL_MONTHLY_BUDGET_USD` ($20 in all). Before a call, the adapter checks that its worst case (its prompt plus `max_tokens`, at its model's prices, and for a generation call the refusal fallback's model too) fits under both caps. After it, the real cost is recorded from the answer's usage and `LLM_PRICES`, failed calls included, and a call cut off part way is counted at its worst case. At most one call per user and kind runs at once, so a cap is overrun by a call or two at most. A spent budget:
- for ideas, is a 429, and the row says "This month's meal ideas are used up. They come back on January 1.";
- for receipt photos and combines, is a 429 with the same kind of message;
- for cuisine tags and the product check, skips the call: the tag waits for the sweep, and the marks load without verdicts.

Each route has its own limit too: ideas 10 requests an hour (and three batches a week), receipt photos 10 an hour, combines 5 an hour, each with one at a time per user. A spend limit on the Anthropic Console workspace, a little above $20, stops anything the app misses (see [Deployment](#deployment)).

**The fake.** `LLM_MODE=fake` answers every kind of call with invented responses (`fake-responders.ts`, `fake-ideas.ts`, `fake-combines.ts`, `fake-product-check.ts`: ideas named "Example Chicken Thigh …", cuisines by keyword, receipt rows, look-alike pairs) through the same metered client as the real model, so the budget, lock, time limit and schema check all run. `.env.example` and e2e use it; unit tests pass a `FakeLlmClient`, which can also fail a call or delay it. No test, CI job or e2e spec calls Anthropic.

**Trying the real model.** From `apps/backend`, with `LLM_MODE=real` and a key of your own in `.env`: `pnpm llm:smoke` sends one tiny call per model, and `pnpm llm:eval -- --kind <ideas | cuisine | receipt | combines | productCheck>` runs that kind's invented cases (`scripts/llm-evals.ts`) and says which passed. Both print counts, costs and timings only. An eval run stops at `--max-usd` (default 2). The owner's runs on 2026-12-16 passed every case, and their results are in the task doc's Findings.

**Where the code is.**
- The adapter: `apps/backend/src/lib/adapters/llm` (`client.ts` the interface and request kinds, `metered.ts` the budget and checks, `real.ts` the Anthropic SDK, `prices.ts`, `usage.ts`, and the fakes). Each feature's prompt is in a file beside its module, with a version string.
- The routes: `modules/meal-ideas` (`GET` and `POST /api/meal-ideas`, `POST /api/meal-ideas/:batchId/ideas/:ideaId/feedback`; and `fromIdea` on `POST /api/recipes`), `modules/tastes`, `modules/purchases/receipt-photo.ts`, `modules/items/combine-suggestions.ts`. The cuisine tagger is in `modules/recipes`, and the sale list and product check in `modules/kroger` (`sale-checks.ts`, `product-checks.ts`).
- The contracts and pure functions: `@todo-app/shared/meal-ideas`, `tastes` (server only: it loads the deal math), `learned-tastes`, `cuisine-labels`, `combine-suggestions`, `receipts` and `product-matches`; the cuisine keys (`cuisines.ts`) and never-suggest entries (`never-suggest.ts`) are in the main entry, since the recipe and profile contracts take them.
- The screens: the ideas row (`MealIdeas.tsx`, `NotForMeDialog.tsx`, `hooks/useMealIdeas.ts`) loads with the Meal planning chunk, the learned section (`LearnedTastesSection.tsx`) with Preferences, and the Photo tab (`ReceiptPhotoStep.tsx`) and the combines dialog with Purchase history.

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
| `KROGER_CART_DAILY_BUDGET` | `4000` | Cart calls a UTC day before the server refuses more (reported limit 5,000). |
| `KROGER_REDIRECT_URI` | | Where Kroger sends a user back after they sign in for the [Kroger cart](#kroger-cart): an absolute URL whose path is `/api/kroger/callback`, on `https` unless on `localhost`, written in normal form (no trailing `?` or `#`, default port or capitals in the host), on `FRONTEND_ORIGIN`'s host (the port may differ: the session cookie is host-only), and registered in Kroger's developer portal exactly as written. A value that breaks that rule never stops startup: in `real` mode it turns the cart sign-in off with a warning, as a missing one does, and in `fake` mode it's ignored with a warning. `fake` defaults to `FRONTEND_ORIGIN`'s callback. `pnpm kroger:auth-probe` listens on it too. |
| `TOKEN_ENC_KEY` | | Seals each user's Kroger tokens (AES-256-GCM): base64 of exactly 32 bytes, refused otherwise. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`, a different one per environment. `real` mode's cart sign-in needs it along with `KROGER_REDIRECT_URI`; without both, carts can be built and reviewed but not sent. `fake` ignores it and makes a random one per run, since the fake's tokens live in its memory: after a restart, fake links read as needing a reconnect. Losing it signs every user out of Kroger; nothing else is lost. Never logged. |
| `LLM_MODE` | `off` | Which model client the server uses: `real` calls Anthropic's API, `fake` answers with invented responses and needs no key, `off` hides every model feature (see [Meal ideas and the model](#meal-ideas-and-the-model)). `.env.example` sets `fake`; tests pin `off` and pass a fake, and e2e runs `fake`. |
| `ANTHROPIC_API_KEY` | | An Anthropic API key. Required when `LLM_MODE` is `real`, and refused while it holds the `.env.example` placeholder. Only this variable is read: the client ignores any other token or profile on the machine. Never logged. |
| `LLM_MODEL_GENERATION` | `claude-sonnet-5-5` | The model that writes and revises meal ideas. In `real` mode it must have prices in `LLM_PRICES` and a row in `REFUSAL_FALLBACKS` (`lib/adapters/llm/prices.ts`). Opus 5.5 was tried and lost on cost, time and checks passed (the task doc's open question 6). |
| `LLM_MODEL_EXTRACTION` | `claude-haiku-5-5` | The model for the small calls: cuisine tags, items to combine and the product check. |
| `LLM_MODEL_RECEIPTS` | the extraction model | The model that reads receipt photos. Unset or blank means `LLM_MODEL_EXTRACTION`. |
| `LLM_USER_MONTHLY_BUDGET_USD` | `3` | What one user's model calls may cost a UTC month, in estimated dollars, before the server refuses more. |
| `LLM_TOTAL_MONTHLY_BUDGET_USD` | `20` | What every user's model calls together may cost a UTC month. |
| `LLM_RECEIPT_PHOTOS` | `off` | `on` turns on reading receipt photos, as well as `LLM_MODE` (the photos carry store addresses and card digits). Off, the Photo tab is hidden and its route is a 404. `.env.example` and e2e set `on`. |
| `IDEAS_SALE_CONTEXT` | `on` | Whether meal ideas are written around the store's sales, naming the items on sale (as item keys, never Kroger's words) to the model. `off` writes ideas without sales; they're still marked afterwards, as recipes are. |
| `LLM_PRODUCT_CHECK` | `off` | `on` lets the model settle product matches code can't decide, as well as `LLM_MODE`. It sends product descriptions and categories from Kroger's search results to Anthropic (see [the product check](#the-product-check)). `.env.example` keeps it off, so a local `.env` with both modes `real` doesn't send real descriptions; with both `fake`, `on` shows it working. |

Every call to Kroger goes through one adapter, `apps/backend/src/lib/adapters/kroger` (Phase 5 T2), with the contracts in `@todo-app/shared/kroger`. In `real` mode it holds the app's token in memory, retries what can be retried, keeps at most 4 requests in flight, caches search results and stores for an hour in memory only, and counts each call per day in the `krogerUsage` collection (counts only, kept 35 days). Each user's sign-in and cart (Phase 7) go through its user client (`user-client.ts`), with the tokens sealed in `krogerTokens`. What the app does with Kroger's data, and the rules it follows, is under [Kroger prices and deals](#kroger-prices-and-deals) and [Kroger cart](#kroger-cart).

The `kroger:*` scripts in `apps/backend/scripts` read the same credentials. `pnpm kroger:smoke -- --zip <zip>` runs the real adapter against the live API and prints counts and timings only; it never runs in CI. `pnpm kroger:probe` saves raw API responses to `apps/backend/test/fixtures/kroger/`, which is gitignored: recorded Kroger data stays out of the repo. Its `--locations-survey` and `--catalog-survey` modes (Phase 5 T1) save only tallies there, and `pnpm kroger:promos -- --csv` writes the loyalty-card comparison sheet (C2) there too. `pnpm kroger:auth-probe` signs in to a real Kroger account (stop the dev server first: it listens on `KROGER_REDIRECT_URI`) and never prints a token or credential. By default it adds one item to that account's real cart; `-- --no-add` adds nothing, and `-- --cart-probe --location <store id>` runs Phase 7's cart check (C2), which adds several.

Every model call goes through one adapter, `apps/backend/src/lib/adapters/llm` (Phase 6 T1). In `real` mode it sends with the Anthropic SDK, asks for JSON in a schema and checks the answer against it, retries refused generation calls on the API's server-side fallback model, and meters every call in the `llmUsage` collection against the two budgets. The `llm:*` scripts in `apps/backend/scripts` read the same key and models: `pnpm llm:smoke` and `pnpm llm:eval` (see [Meal ideas and the model](#meal-ideas-and-the-model)). Neither runs in CI.

The frontend has no settings of its own: it calls `/api` on whatever origin it was loaded from.

## Deployment

Everything runs on Railway as one service: the backend process serves the API under `/api` and the built frontend on every other path, with Railway's MongoDB service beside it. One origin means the session cookie is first-party and there is no CORS. The reasoning is in `docs/specs/v2-roadmap.md` under "Deployment topology". This section is the checklist.

The hostname below is a placeholder: `app.example.com` is the deployed app. The real one lives only in the Railway and DNS settings, never in the repo. Root `package.json` pins Node (`engines`) and pnpm (`packageManager`).

- **Railway service:** deploys from the repo root, so the whole workspace installs. Build, start, health check and watch paths are in `railway.json`:
  - Build: `pnpm install --frozen-lockfile --prod=false && pnpm build`. That builds `packages/shared`, the backend and the frontend. `--prod=false` keeps the build tools (TypeScript, Vite) installed even though `NODE_ENV=production` is set.
  - Start: `node apps/backend/dist/index.js --serve-frontend`. It runs node directly so Railway's SIGTERM reaches the graceful shutdown in `src/index.ts`. `--serve-frontend` makes the server serve the frontend from `apps/frontend/dist` (it refuses to start if that build is missing): `index.html` for every non-API path without a file extension (so `/signup` invite links work), revalidated on each load, and the hashed files in `assets/` cached for a year. A path with an extension that matches no built file (`/robots.txt`, an old bundle) is a 404. Responses are compressed (brotli or gzip) by the server.
  - Variables: `NODE_ENV=production`, `TRUST_PROXY_HOPS=1`, `FRONTEND_ORIGIN=https://app.example.com`, `MONGODB_URI`, `MONGODB_DB_NAME`, `COOKIE_SECRET`. Leave `SIGNUP_ENABLED` unset for now. `FRONTEND_ORIGIN` must be exactly the address people open: if it is wrong, pages load but every login and write is refused with 403. Kroger stays off until `KROGER_MODE=real` is set along with `KROGER_CLIENT_ID` and `KROGER_CLIENT_SECRET`; the daily budgets have defaults (see [Kroger prices and deals](#kroger-prices-and-deals)). Never set `fake` in production: its stores and products are invented.
  - Sending Kroger carts: stays off until both `TOKEN_ENC_KEY` and `KROGER_REDIRECT_URI` are set. Without them the server starts, logs a warning, and lets users build and review a cart but not send it. First, in Kroger's developer portal, check that the app has the Cart product and register its callback, `https://app.example.com/api/kroger/callback` (and `http://localhost:3001/api/kroger/callback` for development). Set `KROGER_REDIRECT_URI` to the registered address, exactly as written there. Generate a `TOKEN_ENC_KEY` for this environment alone (the command is under [Configuration](#configuration)) and keep it: replacing or losing it signs every user out of Kroger, and each has to reconnect.
  - The model: stays off until `LLM_MODE=real` is set along with `ANTHROPIC_API_KEY`, a production key of its own (the local `.env` has a separate one). The budgets and models have defaults (see [Meal ideas and the model](#meal-ideas-and-the-model)). In the Anthropic Console, give the production key's workspace a monthly spend limit a little above `LLM_TOTAL_MONTHLY_BUDGET_USD` (about $25 for the default $20), so the app refuses first and the Console stops anything it misses. `LLM_RECEIPT_PHOTOS` stays off until the owner has read how long the API keeps inputs (C2 in the task doc): the photos carry store addresses and card digits. `LLM_PRODUCT_CHECK=on` sends Kroger's product descriptions to Anthropic, which Kroger hasn't yet said is allowed (C1); it's on while the app has only invited users, and comes off if Kroger says no. Never set `fake` here either: its ideas are invented.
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

Todos (buckets, priorities, due dates), recipes, weekly meal plans with shopping-list generation, and per-user accounts with invite-only signup. Tasks can repeat daily, weekly, monthly or on a custom schedule. Completing one makes the next, and moving a repeating task's due date asks whether it's for this one or this and later ones. A task done on a regular schedule three times offers to repeat itself. Purchase history records what each user buys and where they buy it (see [Purchase history](#purchase-history)). Preferences hold shopping defaults (quality tier, servings, a weeknight time budget) and rules per product type ("pasta: always gluten-free"). The rules order and filter the deals Meal planning shows, meal ideas are written with them in mind, and the Kroger cart picks products by them. With Kroger turned on, a user chooses their Kroger store in Preferences, and Meal planning marks the recipes whose main ingredients are on sale there this week (see [Kroger prices and deals](#kroger-prices-and-deals)). **Build Kroger cart** turns the Groceries list into products at that store to review, and sends them to the user's own Kroger cart, to check out at Kroger (see [Kroger cart](#kroger-cart)). With the model turned on, Meal planning's **Suggest meals** writes three dinner ideas a week, built around those sales when there's a store, which save as recipes; Preferences shows what the app has learned from them, each taste removable; recipes are tagged with their cuisine; and Purchase history reads receipt photos and suggests items to combine (see [Meal ideas and the model](#meal-ideas-and-the-model)). Chexter is an installable app: from Safari's Add to Home Screen on iPhone and iPad (the sidebar's Install app button shows the steps), or the Install app button in Chrome and Edge. Installed, it opens from its own icon, starts offline, and shows the signed-in user's last-fetched lists read-only (see [Service worker](#service-worker)).

For what comes next, see `docs/specs/v2-roadmap.md`. `docs/specs/implementation-plan.md` is the original v1 build plan.

## Credits

The sidebar's view icons are [Solar](https://github.com/saoudi-h/solar-icons) icons by 480 Design, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), via `@solar-icons/react` (MIT).

## License

Copyright © 2026 Seth Moore. All rights reserved.

The source is public so it can be read. No license is granted to use, copy, modify or distribute it.
