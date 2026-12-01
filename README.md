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

- **Backend** (`apps/backend/test`): the API routes, services and admin scripts against an in-memory MongoDB (`mongodb-memory-server`), started through `test/helpers/server.ts`. `isolation.test.ts` runs every endpoint as two users and checks neither can see the other's records.
- **Frontend** (`apps/frontend/test`): components and hooks with Testing Library on jsdom. Tests find elements by role and accessible name, so a control without a name fails them. jsdom has no `showModal`; `test/setup.ts` stubs it.
- **Shared** (`packages/shared/test`): the Zod contracts.
- **Root** (`pnpm test:root`, config in `e2e/vitest.config.ts`): checks of the repo as a whole that need no browser, today the stylesheet contrast check (see [Accessibility scan](#accessibility-scan)) and `e2e/playwright-image.test.ts`, which fails when CI's Playwright image tag and the installed `@playwright/test` differ (bump the tag in `.github/workflows/ci.yml` with the package).

### End-to-end tests

Playwright specs live in `e2e/`, configured by `playwright.config.ts` at the root. They run against the production topology: one backend process serving the built frontend (`node apps/backend/dist/index.js --serve-frontend`), not the Vite dev server.

1. Start MongoDB with `pnpm mongo:up`.
2. Install the browsers once: `pnpm exec playwright install chromium webkit`.
3. Run `pnpm e2e`. It builds everything, starts the server on port **3101** (so a dev backend on 3001 doesn't collide), seeds the database, and runs every spec on two projects: `desktop-chromium` (1280×800) and `mobile-webkit` (iPhone 14, under the phone breakpoint). After a build, `pnpm exec playwright test` skips the build step, and `pnpm e2e:ui` opens Playwright's UI mode.

The server's settings come from `e2e/env.ts`, never from `.env`. The database is `todo_app_e2e` on `mongodb://127.0.0.1:27017` (set `E2E_MONGODB_URI` to use another server). Before each run, `pnpm --filter @todo-app/backend e2e:seed` drops that database and creates one admin, `admin@example.com` / `correct horse battery staple`. The seed refuses any database whose name doesn't end in `_e2e`, so it can't wipe a real one. Specs reuse the admin's saved session (`e2e/.auth/admin.json`) and create their own uniquely named data; see `e2e/fixtures.ts` for the `adminPage`, `api` and `freshMember` fixtures.

### Accessibility scan

`e2e/a11y/views.spec.ts` walks every view and modal state (signed out, each signup screen, every view, each modal, the shopping list before and after generation, the update bar, the Install app button and its iOS dialog, and offline with cached data, on Invites, and signed out) on both projects. On each state it runs axe (`e2e/a11y/scan.ts`: WCAG 2.0/2.1/2.2 A and AA plus best practices), fails on any control smaller than 24×24 px, and saves a screenshot to `test-results/a11y-screenshots/<project>/`. Any violation fails the test, with axe's full report attached. There is no allowlist: fix a violation in the PR that introduces it.

The other specs in `e2e/a11y/` drive the app with the keyboard alone: `dialogs.spec.ts` (focus trap, Esc, focus return), `reorder.spec.ts` (Priorities with Tab and Enter), `forms.spec.ts` (signup and sign-in, the composer, the sidebar's bucket form and the recipe editor) and `flows.spec.ts` (flagging a task, adding a meal to a slot, generating the shopping list and checking off an item). On WebKit, Tab skips buttons as Safari does, so specs press Tab through `tabKey()` from `e2e/fixtures.ts`, or through its `tabTo()`, `pressEnterOn()` and `typeInto()` helpers.

`e2e/a11y/contrast.test.ts` checks the stylesheet's colors from source, with no browser: every text color against every surface it's used on (4.5:1), and the focus ring against the surfaces and the black borders (3:1). It also fails if `styles.css` uses a text or background color it doesn't test. Run it with `pnpm test:root` (`pnpm test` runs it too).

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

`KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET` and `KROGER_REDIRECT_URI` are read only by the `kroger:*` probe scripts in `apps/backend/scripts`; the server does not use them yet. `pnpm kroger:probe` saves raw API responses to `apps/backend/test/fixtures/kroger/`, which is gitignored: recorded Kroger data stays out of the repo.

The frontend has no settings of its own: it calls `/api` on whatever origin it was loaded from.

## Deployment

Everything runs on Railway as one service: the backend process serves the API under `/api` and the built frontend on every other path, with Railway's MongoDB service beside it. One origin means the session cookie is first-party and there is no CORS. The reasoning is in `docs/specs/v2-roadmap.md` under "Deployment topology". This section is the checklist.

The hostname below is a placeholder: `app.example.com` is the deployed app. The real one lives only in the Railway and DNS settings, never in the repo. Root `package.json` pins Node (`engines`) and pnpm (`packageManager`).

- **Railway service:** deploys from the repo root, so the whole workspace installs. Build, start, health check and watch paths are in `railway.json`:
  - Build: `pnpm install --frozen-lockfile --prod=false && pnpm build`. That builds `packages/shared`, the backend and the frontend. `--prod=false` keeps the build tools (TypeScript, Vite) installed even though `NODE_ENV=production` is set.
  - Start: `node apps/backend/dist/index.js --serve-frontend`. It runs node directly so Railway's SIGTERM reaches the graceful shutdown in `src/index.ts`. `--serve-frontend` makes the server serve the frontend from `apps/frontend/dist` (it refuses to start if that build is missing): `index.html` for every non-API path without a file extension (so `/signup` invite links work), revalidated on each load, and the hashed files in `assets/` cached for a year. A path with an extension that matches no built file (`/robots.txt`, an old bundle) is a 404. Responses are compressed (brotli or gzip) by the server.
  - Variables: `NODE_ENV=production`, `TRUST_PROXY_HOPS=1`, `FRONTEND_ORIGIN=https://app.example.com`, `MONGODB_URI`, `MONGODB_DB_NAME`, `COOKIE_SECRET`. Leave `SIGNUP_ENABLED` unset for now. `FRONTEND_ORIGIN` must be exactly the address people open: if it is wrong, pages load but every login and write is refused with 403.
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

Todos (buckets, priorities, due dates), recipes, weekly meal plans with shopping-list generation, and per-user accounts with invite-only signup. Chexter is an installable app: from Safari's Add to Home Screen on iPhone and iPad (the sidebar's Install app button shows the steps), or the Install app button in Chrome and Edge. Installed, it opens from its own icon, starts offline, and shows the signed-in user's last-fetched lists read-only (see [Service worker](#service-worker)).

For what comes next, see `docs/specs/v2-roadmap.md`. `docs/specs/implementation-plan.md` is the original v1 build plan.

## Credits

The sidebar's view icons are [Solar](https://github.com/saoudi-h/solar-icons) icons by 480 Design, licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), via `@solar-icons/react` (MIT).

## License

Copyright © 2026 Seth Moore. All rights reserved.

The source is public so it can be read. No license is granted to use, copy, modify or distribute it.
