# Phase 3 Task Breakdown — Installable PWA

**Status:** done 2026-11-23: every line of the iPhone check (T8, below) passed. Code complete 2026-11-20. Written
2026-11-18; batches 1 (T1, T2), 2 (T3, T7) and 3 (T4, T5) done 2026-11-19, batches 4 (T6) and 5 (T8's docs) done
2026-11-20. Eight tasks in five batches, plus T9 from the iPhone check, one PR per task.
Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 3). Phases 1 and 2 are done; Phase 1 is deployed and in use. Written so
it can be picked up with no prior conversation context.

**Goal:** the app installs to the home screen or dock on iPhone, Android and desktop, opens from its own icon, starts
offline, and shows the signed-in user's last-fetched lists read-only while offline. No cached response can ever reach
another account on a shared browser. After this phase every PR also checks the manifest, the service worker, the
per-user cache isolation, the offline mode and the bundle size.

**Decisions already made (don't re-litigate):**

- **`vite-plugin-pwa` with the `injectManifest` strategy**, not `generateSW` as the roadmap's library table says.
  The per-user API cache needs logic `generateSW` can't express (a cache name per user, wiping on a change of user,
  a header on responses served from cache). Workbox does only the precache and the navigation route. The API cache is
  about 100 lines of hand-written Cache API code in the service worker, tested as plain functions.
- **The service worker learns the user from the page, with an acknowledgement.** The roadmap's `postMessage` after
  `GET /auth/session` alone has a race: after a sign-in there is no session request, so the data requests could be
  cached under the previous user before any message arrives. The page tells the service worker about every session
  change (session check, sign-in, signup, sign-out) and waits for its reply before the data hooks fetch (T4).
- **`GET /api/auth/session` is the one `/auth/*` response that is cached**, in the signed-in user's own cache. Without
  it an offline start can't know who is signed in and always shows the sign-in page. Every other `/auth/*` route,
  `/invites`, and every non-GET still goes straight to the network.
- **Updates wait for the user.** A new service worker waits until the user presses Reload in an "update available"
  bar (`registerType: "prompt"`), and never takes over an open page by itself. Each deploy replaces the server's
  hashed bundles, so a page taken over mid-session could ask for a lazy chunk that no longer exists. And the
  frontend and API deploy together, so an old page shouldn't keep talking to a new API without asking.
- **Self-host the fonts.** `styles.css` loads Google Fonts through an `@import`. Inside the service worker, the
  backend's CSP (`connect-src 'self'`) would block those fetches, so offline the app would fall back to system fonts.
  The import also blocks rendering while it waits on a second origin. Bundling the fonts fixes both and lets the CSP
  drop both Google origins (T1).
- **No Lighthouse PWA score.** Lighthouse 12 removed the PWA category, so the roadmap's "Lighthouse PWA checks pass"
  can't be met as written. Installability is checked through Chromium's own installability report over CDP
  (`Page.getInstallabilityErrors`, T3). Performance gets a bundle-size budget in CI and a single recorded Lighthouse
  run (T7). Lighthouse scores vary too much from one CI run to the next to gate on.
- **Read-only offline, as the roadmap says.** No offline mutation queue, no background sync, no push notifications.
- **Installing and running it on the user's iPhone is a requirement**, and the one manual check in this phase. No
  task's PR waits on it: each task is gated by its machine checks, as in Phase 2. But Phase 3 isn't done until the
  iPhone check in T8 passes. Until then its status is "code complete, waiting on the iPhone check". It can be run
  any time after T5 merges. Anything it turns up is fixed in a follow-up task (T9, T10…) added to this doc. The
  Android and desktop checks are nice to have and don't block.
- **The app's name is "Chexter"** (decided 2026-11-18), as both `name` and `short_name`: seven characters fit under
  a home-screen icon. T2 renames it everywhere a user sees it: the manifest, `index.html`'s `<title>`, every page
  title, and the "Todo Planner" label on the sign-in, signup and already-signed-in pages.
- **Every task ships to production when it merges** (task PRs go straight to `main`; Railway deploys after CI). A
  broken service worker stays in users' browsers until a fixed one replaces it, so T3 ships the kill switch and
  documents it before any API caching exists.

**Rule for every task:** never read, print, or commit `.env` values. See `apps/backend/.env.example` for variable
names only. The hostname in any doc or test is `app.example.com`, never the real one.

## What exists today (read before starting)

- **Frontend:** React 19 + Vite 7, one page, no router ([App.tsx](../../apps/frontend/src/App.tsx) switches views
  by state and renders `/signup` by pathname). [vite.config.ts](../../apps/frontend/vite.config.ts) has only the
  React plugin and the dev proxy for `/api`. [index.html](../../apps/frontend/index.html) has no icon, manifest,
  theme color or `apple-touch-icon`, and there is no `public/` directory. The build is one JS chunk (360 KB, 108 KB
  gzipped) and one CSS file (23 KB, 5 KB gzipped), measured 2026-11-18. `styles.css` line 1 `@import`s Google Fonts
  (Bricolage Grotesque 400/600/700/800, DM Sans 400/500/700).
- **Session:** [useAuth.ts](../../apps/frontend/src/hooks/useAuth.ts) calls `GET /api/auth/session` on mount.
  `meResponseSchema` is `{ authenticated: false, user: null, expiresAt: null }` or `{ authenticated: true, user,
  expiresAt }`, and `user.id` is the id the cache is named for. The response is the same shape after login, signup
  and logout. A failed session check today leaves the user signed out and shows "Unable to check your session" on
  the sign-in page. The session cookie is httpOnly, so a service worker can't read it.
- **API client:** [api.ts](../../apps/frontend/src/lib/api.ts) `fetch`es `/api/...` on the page's origin.
  [errors.ts](../../apps/frontend/src/lib/errors.ts) `toErrorMessage` returns `error.message`, so a network failure
  shows the browser's own text ("Failed to fetch" in Chromium, "Load failed" in Safari).
- **Data hooks:** `useTodos` exposes `refresh()`. `useMealPlanning` has no refresh; it loads on sign-in and when the
  week changes. Both drop a response that lands after sign-out (a session token).
- **Backend serving** ([app.ts](../../apps/backend/src/app.ts)): `@fastify/static` serves `apps/frontend/dist`, with
  `assets/*` cached for a year (`immutable`) and every other file `no-cache`. Any path without an extension gets
  `index.html`. A path with an extension that matches no built file (`/sw.js`, `/manifest.webmanifest` today) is a
  404, and [frontend-serving.test.ts](../../apps/backend/test/frontend-serving.test.ts) asserts that for both. Once
  the build contains them they are served like any root file. **API responses carry no `Cache-Control` and no
  `Vary`.** Helmet sets a CSP with `useDefaults: false`: `default-src 'self'`, Google Fonts in `style-src` and
  `font-src`, `connect-src 'self'`. It has no `worker-src` or `manifest-src`, so both fall back to `default-src`.
  Non-GET requests must carry `Origin` equal to `FRONTEND_ORIGIN`.
- **e2e** ([playwright.config.ts](../../playwright.config.ts)): `desktop-chromium` and `mobile-webkit`, one worker,
  server on `http://localhost:3101` with `NODE_ENV=test`. Service workers are allowed on `localhost` over http, so no
  HTTPS is needed. `serviceWorkers` is unset (allowed). Two specs mock API routes with `page.route`
  (`a11y/reorder.spec.ts` and `a11y/views.spec.ts`). In Chromium `page.route` doesn't see requests a service worker
  handles, so those specs must block service workers (T3). Fixtures: `adminPage`, `api`, `freshMember`, the keyboard
  helpers, `sendPastRateLimit` (rate limits are 10/min per IP for login, signup and invites).
  [csp.spec.ts](../../e2e/csp.spec.ts) fails on any CSP violation during a page load.
- **Accessibility rules** (README "Accessibility"): every new control is named, every dialog is `Dialog`, every
  async result is announced through `useAnnouncer()` with failures in `ErrorBanner`, every new color goes into
  `e2e/a11y/contrast.test.ts`, and `e2e/a11y/views.spec.ts` scans every view and modal state with no allowlist. A
  new banner or dialog in this phase is a new state for that scan.
- **CI** (`.github/workflows/ci.yml`): typecheck, lint, unit (backend, frontend, shared, root), build (uploads the
  three `dist` folders), e2e. Package versions checked 2026-11-18: `vite-plugin-pwa` 2.0.0 (peer `vite ^7`, and
  `workbox-build`/`workbox-window` ^7.4.1), `@vite-pwa/assets-generator`, `@fontsource/dm-sans` and
  `@fontsource/bricolage-grotesque` 5.x. Any new package with a postinstall goes into `pnpm-workspace.yaml`'s
  `allowBuilds`.

## How the work is batched

Eight tasks in five batches. **Every task is its own branch and its own PR**, and tasks in a batch touch different
files, so they can run at the same time. A batch starts once every PR in the previous one has merged. Whichever PR
in a batch merges second rebases onto `main` and resolves any conflict.

| Batch | Tasks (one PR each) | Needs |
|---|---|---|
| 1 — Groundwork | **T1** API cache headers, CSP, self-hosted fonts ∥ **T2** Manifest, icons, head tags | Phase 2 |
| 2 — Shell | **T3** Service worker: precache, navigation, updates, kill switch ∥ **T7** Performance pass | Batch 1 |
| 3 — Data and install | **T4** Per-user API cache ∥ **T5** Install affordances and standalone layout | T3 |
| 4 — Offline mode | **T6** Offline read-only mode | T4 |
| 5 — Close-out | **T8** Docs, roadmap, iPhone check | All (the iPhone check: T5 on) |

Known overlaps: T1 and T2 both touch `apps/frontend/package.json` (fonts vs. the icon generator). T3 and T7 both touch
`vite.config.ts` and `App.tsx` (the update bar vs. a lazy import). T4 and T5 both touch `src/lib/serviceWorker.ts`
only if T5 needs the registration (it shouldn't). T4 changes `useAuth.ts` and `api.ts`, and T6 changes both again
after it.

**Rules for every PR.** `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm e2e` are green, and CI is green. New UI
passes the axe scan, which gets the new state added in the same PR. Keep the PR to its task. Anything found for a
later task goes under Findings with that task's number. Anything built differently from this doc is written into the
doc in the same PR.

## Batch 1 — Groundwork

### T1 — API cache headers, CSP, self-hosted fonts
Backend headers and the shell's origins, so everything the service worker will depend on is in place first. No
service worker yet. Safe to deploy alone.
- **API cache headers.** An `onSend` hook in the `/api` plugin scope (so `/health` and static files are untouched):
  - Every `/api` response gets `Cache-Control: private, no-cache` and `Vary: Cookie`. Append to `Vary` rather than
    replace it: compress adds `Accept-Encoding`.
  - `/api/auth/*` except `GET /api/auth/session`, and every `/api/invites` route, get `Cache-Control: no-store`.
    Login, signup and logout answer with the session, and invite responses carry invite links.
  - No route sets its own `Cache-Control` today. If one ever does, the hook leaves it alone.
- **CSP:** `styleSrc` and `fontSrc` become `'self'` only. Add explicit `workerSrc: ["'self'"]` and
  `manifestSrc: ["'self'"]` (both already fall back to `default-src`; written out so a later change to
  `default-src` can't silently break the service worker or the manifest).
- **Fonts:** add `@fontsource/dm-sans` and `@fontsource/bricolage-grotesque`, importing only the weights listed
  above and only the Latin subset (e.g. `@fontsource/dm-sans/latin-400.css`), from `main.tsx`. (Built with every
  subset instead; see T1's Findings.) Delete the
  `@import` from `styles.css`. Keep `font-display: swap` (fontsource's default). Vite emits the `.woff2` files into
  `assets/` with hashed names, so they get the one-year cache and T3's precache picks them up.
- **Tests:**
  - Backend: a test over every route group that the headers are as above. That includes a 401, a 404 under `/api`,
    and a compressed response whose `Vary` still names `Accept-Encoding`. `/health` and `index.html` keep their
    current headers.
  - Update the existing CSP unit test for the new directives.
  - `csp.spec.ts`: change its comment (no Google Fonts), and add a check that every request the page makes during
    the load stays on `BASE_URL` (`page.on("request")`).
  - `contrast.test.ts` is unaffected; the screenshots from `views.spec.ts` are how a reviewer sees that the fonts
    still render the same.

**Done when:** the header tests pass; `pnpm e2e` is green with no request leaving the origin; the built CSS has no
`fonts.googleapis.com`; the CSP comments in `app.ts` and `csp.spec.ts` no longer mention Google Fonts.

### T2 — Web app manifest, icons, head tags
Runs alongside T1. Static files only, no service worker. Chromium can read the manifest from this PR on.
- **Icon source:** `apps/frontend/pwa/icon.svg`, a heavy check mark in `--ink` on `--accent` (#ffc23d) in a rounded
  square with the app's 2.5px-border look, plus `icon-maskable.svg` with the mark inside the maskable safe zone (the
  central 80% circle) on a full-bleed accent background.
- **Generated icons:** `@vite-pwa/assets-generator` (devDependency) with `pwa-assets.config.ts` on the
  `minimal-2023` preset, run as `pnpm --filter @todo-app/frontend icons`. It writes `public/favicon.ico`,
  `pwa-64x64.png`, `pwa-192x192.png`, `pwa-512x512.png`, `maskable-icon-512x512.png` and
  `apple-touch-icon-180x180.png` (opaque, as iOS requires). Commit the outputs, so the build doesn't depend on the
  generator. Copy `icon.svg` to `public/favicon.svg`.
- **Rename to Chexter:** `APP_NAME` in `hooks/usePageTitle.ts` (so titles read "Priorities · Chexter"), `<title>` in
  `index.html`, and the `eyebrow` "Todo Planner" in `AuthGate.tsx`, `SignupPage.tsx` and the already-signed-in page
  in `App.tsx`. Update `test/App.structure.test.tsx`'s expected titles, and the README's title and opening line.
  The package names (`@todo-app/*`), the repo and the database names stay as they are.
- **`public/manifest.webmanifest`**, hand-written and reviewed: `id: "/"`, `name: "Chexter"`, `short_name:
  "Chexter"`, `description`, `lang: "en"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`,
  `background_color` and `theme_color` `#efe9df` (`--page`), and `icons` for 192 and 512 (`purpose: "any"`) and the
  maskable 512 (`purpose: "maskable"`). No `shortcuts`, `screenshots` or `share_target` yet. T3 tells
  vite-plugin-pwa `manifest: false`, so this file stays the one source.
- **`index.html` head:** `<link rel="manifest" href="/manifest.webmanifest">`, `<meta name="theme-color"
  content="#efe9df">`, `<link rel="icon" href="/favicon.ico" sizes="32x32">`, `<link rel="icon"
  href="/favicon.svg" type="image/svg+xml">`, `<link rel="apple-touch-icon"
  href="/apple-touch-icon-180x180.png">`, `<meta name="apple-mobile-web-app-title" content="Chexter">`. Don't add the
  deprecated `apple-mobile-web-app-capable`: iOS 16.4+ reads `display` from the manifest.
- **Serving:** `frontend-serving.test.ts` stops listing `/favicon.ico` and `/manifest.webmanifest` as 404s (keep
  `/sw.js` until T3). Add a test that `manifest.webmanifest` is served as `application/manifest+json` with
  `no-cache`, and the PNGs as `image/png`. If `@fastify/static` gets the manifest's type wrong, set it in
  `setHeaders`.
- **e2e** `e2e/pwa/manifest.spec.ts`:
  - desktop-chromium: `Page.getAppManifest` over CDP reports no errors and the fields above, and every icon in it
    fetches 200 as `image/png` at its stated size.
  - Both projects: the `apple-touch-icon` and `favicon.svg` links resolve, and `theme-color` is set.

**Done when:** the manifest spec and serving tests pass; the icons are committed with the script that regenerates
them; a grep for "Todo App" and "Todo Planner" finds nothing in `apps/`, `e2e/` or the README; the only visible
change is the name (the axe scan passes, and the screenshots differ only there).

## Batch 2 — Shell

### T3 — Service worker: app-shell precache, navigation fallback, updates, kill switch
The riskiest task, because it is the first that leaves code running in users' browsers between visits. It caches no
API responses; T4 adds them.
- **Plugin:** `vite-plugin-pwa` plus `workbox-precaching`, `workbox-routing`, `workbox-core` and `workbox-window`
  (devDependencies; they are bundled at build). Settings: `strategies: "injectManifest"`, `srcDir: "src"`,
  `filename: "sw.ts"`, `manifest: false`, `injectRegister: false`, `registerType: "prompt"`, `injectManifest:
  { globPatterns: ["**/*.{js,css,html,woff2,svg,png,ico,webmanifest}"] }`, `devOptions: { enabled: false }`. No
  service worker under `pnpm dev`, where it would cache the dev server's modules.
- **`src/sw.ts`:**
  - `precacheAndRoute(self.__WB_MANIFEST)` and `cleanupOutdatedCaches()`.
  - A `NavigationRoute` answering with the precached `/index.html`, with a denylist of `^/api(/|$)`, `^/health$` and
    any path whose last segment has an extension. That is the server's split: unknown file paths stay 404s, and
    `/signup#invite=…` gets the shell.
  - `clientsClaim()`, which only matters on the first install, since updates wait (below).
  - A `message` listener for `{ type: "SKIP_WAITING" }`.
  - No other `fetch` handling: cross-origin requests and non-GETs aren't touched.
- **Typing and lint:** `tsconfig.sw.json` with `lib: ["ES2023", "WebWorker"]`, covering only `src/sw.ts` (and T4's
  `src/sw/`), and excluded from the app's tsconfig so DOM and worker types don't collide. It joins the package's
  `typecheck` script. `eslint.config.mjs` gives those files `globals.serviceworker`.
- **Registration** (`src/lib/serviceWorker.ts`): only when `import.meta.env.PROD` and `"serviceWorker" in
  navigator`. Use `registerSW` from `virtual:pwa-register` with `immediate: true`, and pass
  `updateViaCache: "none"` if the helper allows it (otherwise register `/sw.js` through `workbox-window`
  directly). Check for updates hourly and on `visibilitychange` to visible, because an installed app can stay open
  for days. Expose `needRefresh` to React through a small subscribable store, and add a jsdom stub for
  `virtual:pwa-register` in `test/setup.ts`.
- **Update bar** (`components/UpdateBanner.tsx`): "A new version of Chexter is ready." and a **Reload** button that
  calls `updateSW(true)` (skip waiting, then reload). Render it at the top of `main`, and on the signed-out pages
  too. Announce it once through `useAnnouncer` ("Update available"). It isn't a live region of its own, and it can't
  be dismissed: it stays until the user reloads.
- **Kill switch:** document in the README how to ship one. Set `selfDestroying: true` in the plugin config and
  deploy: the build then emits a `sw.js` that unregisters itself and deletes every cache, so the next page load is
  back to plain network. Check in this PR, on a scratch branch, that the option builds and that the e2e test below
  passes with it (the app still loads), then drop the branch.
- **Backend:** `frontend-serving.test.ts` drops `/sw.js` from the 404 list and asserts it is served `no-cache` as
  JavaScript. Nothing else changes: `index.html` is already `no-cache`, so the precache revision changes with every
  build.
- **Existing specs:** `a11y/reorder.spec.ts` and `a11y/views.spec.ts` (the invite-status mock) add
  `test.use({ serviceWorkers: "block" })` to the describe blocks that call `page.route`. Every other spec keeps the
  service worker, so the whole suite runs as production does.
- **e2e** `e2e/pwa/shell.spec.ts`, on both projects unless noted:
  - After the first load, `navigator.serviceWorker.ready` resolves and the page is controlled.
  - Offline (`context.setOffline(true)`), a reload of `/` renders the sign-in page (offline data is T4/T6), and
    `/signup#invite=x` renders the signup shell. `/api/nope` doesn't get the shell.
  - desktop-chromium: `Page.getInstallabilityErrors` over CDP returns none.
  - Update flow, if Playwright can intercept the worker script: serve `/sw.js` with one extra comment through
    `context.route`, call `registration.update()`, see the bar, press Reload, and the page is controlled by the new
    worker. If the browser doesn't route service-worker script fetches, unit-test the bar against the stubbed store
    instead and record that under Findings.
  - If `setOffline` doesn't take service-worker fetches offline in one browser, use `context.route("**/*", (r) =>
    r.abort("internetdisconnected"))` there, and record which browser needed it.
- `views.spec.ts` gets the update bar as a new state, reached through the routed worker above. Don't add a test-only
  switch to the production bundle. If the worker can't be routed, the bar is covered by its unit tests only. Record
  that under Findings.

**Done when:** the shell spec passes on both projects (or each skipped step names its browser and reason under
Findings); the kill-switch build was tried; the README has a "Service worker" section (what is cached, how updates
reach users, the kill switch); the axe scan covers the update bar.

### T7 — Performance pass
Runs alongside T3.
- **Measure** after T1 (fonts) and T2 have merged: run Lighthouse once (mobile preset) against the production build
  on the sign-in page and, signed in, on Priorities and Meal planning. Record performance, LCP, TBT, CLS and
  transfer size under Findings. Record what is in the entry chunk (`rollup-plugin-visualizer` run once, not
  committed).
- **Split only if it pays:** if the meal-planning code (`MealPlanningView`, `MealPlanBoard`, `RecipeLibrary`,
  `ShoppingListPanel`, `useMealPlanning` if it can move) is at least 15% of the entry chunk gzipped, load
  `MealPlanningView` with `React.lazy` behind a `Suspense` fallback. The fallback is a plain "Loading meal
  planning…" with `aria-busy` on the board, and the view's focus move to its title still works once loaded.
  Otherwise record the numbers and don't split: a lazy chunk adds a request and a loading state to gain a few KB. The
  precache includes every chunk either way, so offline is unaffected.
- **Budget in CI:** `scripts/check-bundle-size.mjs` at the root gzips the entry JS and CSS in
  `apps/frontend/dist/assets` and fails above a budget set at today's size plus 10%, written in the script with the
  date measured. Run it from the `build` job after `pnpm build` and as a root `pnpm size` script. Raising the budget
  is a one-line change in a PR that explains why.

**Done when:** the Lighthouse numbers are under Findings; the split is done or skipped with the numbers that decided
it; the size check runs in CI, and a deliberate 50 KB import on a scratch branch turns the `build` job red (then
delete the branch).

## Batch 3 — Data and install

### T4 — Per-user API cache, wiped on every change of user
The roadmap's isolation rules, built so no ordering of requests and messages can cache one user's data where
another can read it.
- **Server side** is done (T1): `private, no-cache`, `Vary: Cookie`, and `no-store` on the auth and invite routes.
- **The service worker's current user** lives in a small meta cache (`sw-meta`, one entry), not in worker memory,
  because browsers stop idle workers. It is a user id or none.
- **Messages from the page** (`src/lib/serviceWorker.ts`, `setServiceWorkerSession(session: MeResponse)`): posts
  `{ type: "SESSION", session }` to the active worker over a `MessageChannel` and resolves on its reply, or after
  1 second, so a broken worker can't hold up sign-in. With no controller it resolves at once. The worker:
  - `authenticated: false`: deletes every `api-*` cache and clears the current user.
  - `authenticated: true` with a different user (or none before): deletes every `api-*` cache, sets the current
    user, then stores the session as the cached `GET /api/auth/session` entry in `api-<userId>`, so a later offline
    start knows who is signed in even if the last session check was before a sign-in.
  - The same user: refreshes the stored session entry.
- **`useAuth`** awaits `setServiceWorkerSession` before setting state, after the session check, sign-in and
  signup. On sign-out it calls it with the signed-out response in the `finally`, whether or not the logout request
  succeeded, because the UI then shows signed out. The data hooks fetch only once state is `authenticated`, so no
  data request can go out before the worker knows the user.
- **Fetch handling for `GET /api/*`** (`src/sw/apiCache.ts`, plain functions taking `caches` and `fetch` as
  arguments so vitest can drive them):
  - Not handled at all (straight to the network, never stored): every non-GET; `/api/auth/*` except
    `/api/auth/session`; `/api/invites*`; any request while there is no current user.
  - Network first, with a 5-second timeout. A 200 is stored in `api-<currentUserId>` with an added
    `x-sw-stored-at` header. Anything else is passed through and not stored. Read the current user when the
    response arrives, not when the request started: if it changed in between, don't store.
  - On a network failure or timeout, answer from `api-<currentUserId>` if the entry is under 24 hours old, as a copy
    with `x-sw-cached-at: <stored-at>` added. Otherwise let the failure through. Match with `ignoreVary: true`,
    since the cache is already one user's.
  - A network 401 on any `/api` GET deletes every `api-*` cache and clears the current user: the session is gone.
  - A network `GET /api/auth/session` that comes back authenticated as someone other than the current user wipes
    and switches, as the message does. Signed out, it wipes. This is a backstop for a lost message. (Built differently: the server names each response's user in `x-session-user`, and every
    response is filed by it. See "From the per-user API cache work" under Findings.)
  - Entries over 24 hours old are deleted when read, and on `activate`. Per-user caches hold a few dozen
    entries, so there's no `maxEntries`.
- **Unit tests** (`apps/frontend/test/sw/apiCache.test.ts`, an in-memory `CacheStorage` fake):
  - Nothing is stored with no current user.
  - Stored under the right name; not stored for the skipped routes or non-GETs.
  - Served from cache on failure, with the header.
  - Not served after 24 hours.
  - A user change, a signed-out message, a signed-out session response and a 401 each leave no `api-*` cache.
  - A response that lands after the user changed isn't stored.
  - The page side: `useAuth` awaits the message before `authenticated`, and sign-out sends it even when the logout
    request fails.
- **e2e** `e2e/pwa/isolation.spec.ts` (the roadmap's test, both projects, two `freshMember`s in one browser context
  so they share the worker and Cache Storage):
  - Member A opens Priorities, a bucket and Meal planning, then signs out.
  - Member B signs in through the sign-in form and opens Priorities.
  - Go offline and reload: B's name and B's task are on the page. None of A's bucket, task or recipe names are in
    `document.body.innerText`, and `caches.keys()` has exactly one `api-*`, B's.
  - A second test: A signs out, go offline, reload. The page is the sign-in page and there is no `api-*` cache.

**Done when:** the unit and e2e tests pass; the README's "Service worker" section lists what is and isn't cached
and why; the roadmap's five isolation rules are each covered by a named test.

### T5 — Install affordances and standalone layout
Runs alongside T4.
- **`useInstallPrompt`:** listens for `beforeinstallprompt` (stores it, `preventDefault()`) and `appinstalled`.
  Reports `"prompt"` (Chromium and Android, event captured), `"ios"` (iOS/iPadOS Safari: `"standalone" in
  navigator` and not running standalone), `"installed"` (`matchMedia("(display-mode: standalone)")` or
  `navigator.standalone`) or `"unavailable"` (Firefox desktop and anything else).
- **"Install app" button** in the sidebar footer above Log out, shown for `"prompt"` and `"ios"` only. On
  `"prompt"` it calls `prompt()` and announces "App installed" on `appinstalled`; a dismissal says nothing. On
  `"ios"` it opens a `Dialog` titled "Install Chexter" with the steps (Share, then Add to Home Screen), plus a
  note that the installed app has its own sign-in, separate from Safari's. No nag banner and nothing in
  `localStorage`: the button is the whole affordance.
- **Standalone layout:** `viewport-fit=cover` in the viewport meta, with `env(safe-area-inset-*)` padding on the app
  shell and the auth pages so nothing sits under the notch or the home indicator, and no rubber-band gap at the top
  in standalone mode. These are CSS-only; check them in the mobile-webkit screenshots.
- **Tests:**
  - Unit tests for each `useInstallPrompt` state (mocked `matchMedia`, a dispatched `beforeinstallprompt`), the
    button only in the two states, and the iOS dialog's name and focus return.
  - `views.spec.ts` gets the iOS dialog as a state on mobile-webkit. Playwright's WebKit is a desktop build with an
    iPhone user agent and may not have `navigator.standalone`, so the spec defines it as `false` with an init
    script.
  - desktop-chromium: dispatch a synthetic `beforeinstallprompt` with a stubbed `prompt()` and check the button
    calls it.

**Done when:** the tests pass; the dialog and button pass the axe scan and the 24×24 check on both projects.

## Batch 4 — Offline mode

### T6 — Offline read-only mode
Needs T4, so there is cached data to show.
- **Connectivity** (`ConnectivityProvider` + `useConnectivity()`, wrapping `App` inside `LiveAnnouncer`):
  - Offline when `navigator.onLine` is false, or when the last API response the page got carried `x-sw-cached-at`
    (the worker answered from cache, which covers a connection that is up but not working). Online again on the
    `online` event or the next response that came from the network.
  - Exposes `{ online, cachedAt }`, where `cachedAt` is the oldest `x-sw-cached-at` seen while offline. `api.ts`
    reports each response's source to it through a module-level listener, not a React import.
- **Banner** (`components/OfflineBanner.tsx`, top of `main`, beside the update bar): "You're offline. Showing your
  lists as of 3:04 PM. Changes are off until you reconnect." Without a `cachedAt` it ends at "You're offline.
  Changes are off until you reconnect." The transition is announced once through `useAnnouncer` ("You're offline" /
  "Back online"). The banner isn't a live region, so nothing is read twice. Its colors go into
  `contrast.test.ts`.
- **Writes are off while offline:**
  - `api.ts` refuses every non-GET with an `OfflineError` ("You're offline. Changes can't be saved until you
    reconnect.") before calling `fetch`.
  - `toErrorMessage` maps a `fetch` `TypeError` to the same text, so a request that fails mid-flight never shows
    "Failed to fetch" or "Load failed".
  - Every control that starts a write is `disabled` while offline: New task, + New bucket, the complete checkboxes,
    Prioritize/Unprioritize, the Move buttons and drag, Delete task, Delete bucket, Add a meal, the servings
    steppers, Remove meal, New recipe, Edit, Delete recipe, Generate shopping list, and the submit buttons inside
    any open dialog. The dialogs keep their drafts.
  - Navigation keeps working (the view buttons, buckets, tabs, the week picker over weeks already fetched), as do the
    shopping list's include/exclude checkboxes, which are local until Generate.
- **Invites view offline:** "Invites need a connection." instead of the panel; its requests are never cached (T4).
- **Sign-in page offline:**
  - A failed session check with no cached session shows "You're offline. Connect to the internet to sign in.", not
    "Unable to check your session".
  - A sign-in attempt offline shows the same text in the form's error.
- **Reconnect:** on the switch back to online, `useTodos.refresh()` and a new `useMealPlanning` refresh (add one:
  it reloads recipes and the current week) replace the cached data, and the banner goes.
- **Tests:**
  - Unit: the connectivity state from each input, the banner's text with and without `cachedAt`, the `OfflineError`
    guard, the `TypeError` mapping, and a `getAllByRole("button")` check over each board that every write control
    is disabled offline.
  - e2e `e2e/pwa/offline.spec.ts` on both projects, as a fresh member:
    - Browse Priorities and Meal planning, go offline, reload. The banner shows a time; the member's tasks and the
      planned week render; "New task" is disabled.
    - Switching views works. A composer opened before going offline keeps its draft, and its submit button is
      disabled until the connection is back.
    - Go online: "Back online" is announced, the banner is gone, and a task can be created.
  - `views.spec.ts` gets "offline with cached data" and "signed out, offline" as states.

**Done when:** the specs pass on both projects; no write control is enabled offline (unit-checked per board); the
axe scan covers both offline states.

## Batch 5 — Close-out

### T8 — Docs, roadmap, iPhone check
- **README:**
  - "Service worker" (T3/T4) gains an "Offline" part: what works offline, the 24-hour limit, what is never cached.
  - "Current scope" names the installable app.
  - The Accessibility rules add: the update and offline banners announce through `useAnnouncer`, and a write control
    is disabled offline.
- **This doc:** status line, and each Findings item closed with the task that handled it.
- **`v2-roadmap.md`:** Phase 3 status line (done date, what landed, the deviations listed under "Decisions" above),
  and the library table's PWA row reads `injectManifest`.
- **iPhone check (required).** Run against production on the user's iPhone, whenever they can, any time after T5
  merges. Record the date, the iPhone model and the iOS version, and each line's result, here. Every line must pass:
  1. In Safari, Chexter's Install app button opens the instructions; Share › Add to Home Screen adds it with the
     Chexter icon and name.
  2. Opened from the home screen it runs standalone: no Safari address bar, nothing under the notch or the home
     indicator.
  3. Sign in inside the installed app (it has its own sign-in, separate from Safari's). Swipe it away, reopen it:
     still signed in.
  4. Use it: create a task, flag it, reorder, plan a meal, generate the shopping list.
  5. Airplane mode, reopen: the offline banner shows, the lists from step 4 are there, and writes are off. Airplane
     mode off: the banner goes away and a write works. ("Back online" is announced to screen readers only, so it is
     heard with VoiceOver on, not seen.)
  6. After a deploy, the open app shows the update bar within an hour or on the next return to it, and Reload loads
     the new version.

  A failing line becomes a follow-up task in this doc (T9, T10…), and the check is run again once it merges.
- **Other devices (nice to have, not required):** Android Chrome and desktop Chrome or Edge (the Install app button
  installs it; lines 2–6), macOS Safari (File › Add to Dock; opens and signs in). Record whichever were run.

#### iPhone check record

**Passed** on every line, reported by the user on 2026-11-23, against production with the logo, icons and drawer
layout from the UI polish (#47). Line 5 first failed on 2026-11-20 and was fixed by T9 (#46); this run includes it.
Each row is a short name for its line in the numbered list above, and a line passes only when every step of it does.

- Date: 2026-11-23
- iPhone model: not recorded
- iOS version: not recorded

| Line | Check | Result |
|---|---|---|
| 1 | Install app opens the steps; Add to Home Screen adds Chexter with its icon and name | Pass |
| 2 | Runs standalone: no address bar, nothing under the notch or home indicator | Pass |
| 3 | Signs in inside the installed app, still signed in after swiping it away | Pass |
| 4 | Create, flag, reorder a task; plan a meal; generate the shopping list | Pass |
| 5 | Airplane mode, reopen (cold start offline): banner, step 4's lists, writes off; airplane mode off: the banner goes away, and a write works | Pass |
| 6 | After a deploy, the open app shows the update bar within an hour or on the next return to it (no manual reload), and Reload loads the new version | Pass |

Other devices run: none yet.

**Done when:** the docs say what the phase built; CI is green. T8 can merge before the iPhone check is run. The phase
is then "code complete, waiting on the iPhone check", and it's done when every line of that check passes.

### T9 — Reads tolerate old and malformed stored documents (from the iPhone check, 2026-11-20)

**Found by line 5 of the iPhone check.** Reopened offline, the app showed "You're offline. Connect to the internet
to load this." The cause was online: `GET /api/recipes` answered 500 in production, so the worker (which stores only
200s) never had a copy to serve. The pre-Phase 3 cleanup (#31, 2026-11-18) dropped the read fallbacks for older
stored data and made ingredient `bulk` and recipe `slot` required. The user's account was created before that, and
its sample recipes were stored without `bulk`. `mapRecipe`'s schema parse threw on them, and one bad recipe failed
the whole list.

**Decision (the user's, 2026-11-20):** sample recipes are a nice-to-have, not a requirement. No recipes, or any of
them deleted or malformed, must never make the list fail. This goes against the earlier "no compat code for old
data" rule: the app is deployed and in use, so stored data can't be assumed fresh.

The same cause reached past recipes, so the fix covers every list read (added after review, 2026-11-20):

- The stored types mark the fields #31 made required as optional: todo `notes`, `isFlagged` and `source`; bucket
  `type`, `archivedAt` and `system`; recipe `slot`; ingredient `bulk`. Each mapper has one `with*Defaults` helper
  that fills them in (null, false, `"manual"`, `"general"`, null, null, null, false), then checks the API schema and
  throws if the document still fails. Updates read the existing document through the same helper.
- Lists (`GET` todos, buckets, recipes, meal plans) go through `mapStored` (`lib/stored-documents.ts`): a document
  that fails is left out, and the route logs it at warn with its kind and id. One bad document never fails a list.
- Shopping-list generation reads entries, recipes and todos through the same mappers, so a recipe or entry the lists
  leave out is left out of the generated list too (before, a recipe with `servings: 0` produced Infinity quantities,
  and one without ingredients made Generate 500). The panel's preview already left such a recipe out.
- An update checks its result against the schema before writing. An update that leaves a malformed document still
  malformed answers 500 and saves nothing, instead of saving and then answering 500; one that fixes it saves.
- A recipe left out of the list has no card in the UI, so it can't be deleted from there. Its plan entries show as
  "Unknown recipe" and each has its Remove button. The recipe itself is deleted with `DELETE /api/recipes/:id`
  using the id from the warn log. A UI for these is not built: none is known to exist after the defaults.
- Seeding stays: new accounts still get the sample recipes and week.
- Tests: no recipes lists `[]`; for todos, buckets and recipes, a document without the defaulted fields lists with
  the defaults, and a broken one is left out while the rest list; a todo or recipe without the defaulted fields
  updates; an update that leaves a broken recipe broken saves nothing, and one that fixes it saves; a broken plan
  entry is left out of the plan; Generate leaves out a broken recipe and a broken entry, and uses a recipe stored
  without `bulk`. The offline e2e spec now also checks that no read fails after an offline reload.

**Done when:** the tests above pass in CI; after it deploys, `GET /api/recipes` answers 200 for the user's account,
and line 5 of the iPhone check is run again (online once so recipes are cached, then airplane mode).

### Deferred (don't build now)
Offline mutation queue and background sync (roadmap "Other useful features"); push notifications; manifest
`shortcuts`, `screenshots` and `share_target`; a richer install UI than one button; caching the Invites view;
Lighthouse in CI. Added at close-out, from the Findings below: the cold-cache font-swap CLS (T7), `zod/mini` (T7),
the kill-switch worker's cache deletion outside `waitUntil` (T3), and the signup page's offline text (T6).

## Findings

Each task adds a "From the … work (Tn, date)" list here, as Phase 2 did: what it found for later tasks (with their
numbers), and where the build differs from this doc.

### From the headers and fonts work (T1, 2026-11-19)

- **Headers built as planned, with one change in how:** the `onSend` hook in `apps/backend/src/lib/cache-headers.ts`
  (registered in the `/api` scope) sets only the default, `private, no-cache` and `Vary: Cookie`. `no-store` is not
  picked from URL prefixes. `registerAuthRoutes` and `registerInviteRoutes` each call `registerNoStore`, an
  `onRequest` hook in their own plugin scope, and `GET /api/auth/session` sets `private, no-cache` itself. The choice
  then follows the route the router matched: matching the raw URL missed percent-encoded paths (`/api/%69nvites`
  reaches the invite list), and a new sensitive plugin opts in where its routes are. An unmatched path under
  `/api/auth` is the `/api` JSON 404 and gets the default. Tests in `apps/backend/test/cache-headers.test.ts` cover
  the JSON 404, a `requireSession` 401, the CSRF check's 403, rate-limit 429s, `HEAD /api/auth/session` and the
  encoded paths. `/health`, `index.html` and `assets/*` are unchanged and tested so.
- **Fonts: every subset, not Latin only.** `main.tsx` imports fontsource's per-weight CSS (`@fontsource/dm-sans/400.css`),
  which lists Latin, Latin Extended and (for Bricolage) Vietnamese, each behind a `unicode-range`, the same subsets
  the Google stylesheet served. Latin only would have put characters like "ł" or "ă" in a system font mid-word. The
  browser downloads a subset only when the page uses one of its characters. The weights are Bricolage 400/600/700/800
  and DM Sans 400/700. DM Sans 500 was in the Google `@import`, but nothing uses it.
- **Added:** `csp.spec.ts` loads each of those six faces with `document.fonts.load` and requires a loaded face of
  exactly that weight, so one missing or blocked weight fails the run instead of quietly falling back to a near weight
  or a system font. Its off-origin check skips `data:` and `blob:` URLs, which never leave the page.
- **For T3:** fontsource's CSS lists a `.woff` fallback after each `.woff2`, so the build emits both into `assets/`
  (16 `.woff2`, about 190 KB, of which the six Latin files are 115 KB, and 16 `.woff`, about 241 KB). Every browser
  with service workers takes the `.woff2`, so T3's `globPatterns` (which has `woff2` and not `woff`) is right: don't
  precache the `.woff` files. Precaching all 16 `.woff2` keeps the other subsets working offline. **Closed by T3**,
  which precaches no `.woff` and, going further, only the six Latin `.woff2` (see its Findings).
- **For T7:** the entry chunk on `main` is 384 KB (116 KB gzipped), not the 360 KB (108 KB) this doc measured on
  2026-11-18; T1 doesn't change the JS. The CSS grew from 22.8 KB to 29.5 KB (5.15 → 5.9 KB gzipped) with the
  `@font-face` rules. Set the budget from a fresh measurement. **Closed by T7**, which measured 116,089 bytes of JS and
  5,885 of CSS and set the budgets from those.

### From the manifest and icons work (T2, 2026-11-19)

- **Changed: the generator runs through its API, not its CLI.** The CLI makes every icon from one source image and
  writes the outputs next to it, so it can't use `icon-maskable.svg` for some icons or write into `public/`.
  `apps/frontend/pwa/generate-icons.ts` (run by `pnpm --filter @todo-app/frontend icons`, as `node` with Node 24's
  type stripping) calls `instructions` and `generateAssets` twice, with the `minimal-2023` preset's sizes and names:
  `icon.svg` makes `pwa-192x192`, `pwa-512x512` and `favicon.ico` (the preset's `pwa-64x64` is dropped: nothing
  links it, and T3 would precache it); `icon-maskable.svg` makes `maskable-icon-512x512` and
  `apple-touch-icon-180x180` with no padding and `fit: "contain"` on the accent background (the script's
  `resizeOptions` replaces the preset's whole default, so leaving `fit` out would make sharp crop a non-square
  source). There is no `pwa-assets.config.ts`. The script is in the frontend's `tsconfig.test.json` and has Node
  globals in `eslint.config.mjs`.
- **Kept as planned: the generator is a devDependency**, though it pulls in sharp and a platform libvips (about
  19 MB) that every CI job and Railway build installs and never runs. Running it on demand with `pnpm dlx` doesn't
  work, because dlx only puts binaries on `PATH` and the script imports the package. Installing it outside the
  lockfile would also skip the lockfile's supply-chain check.
- **Changed: the apple-touch-icon comes from the maskable source**, full-bleed accent with the check, because iOS
  rounds the corners itself and needs it opaque. The `any` icons are the bordered card with its offset shadow, on
  transparent.
- **Changed: `favicon.ico` is 48×48**, the preset's size, so the link says `sizes="48x48"`, not `32x32`. The SVG
  link says `sizes="any"`, as the generator's `2023` favicon preset does, so Chromium picks it over the 48px ICO.
  `@fastify/static` serves it as `image/vnd.microsoft.icon` (the registered type; browsers accept it) and the
  manifest as `application/manifest+json`, so `setHeaders` didn't need a type. The icons and the manifest are root
  files, so they're served `no-cache` like `index.html`.
- **Added:** the serving tests also cover `favicon.ico` and `favicon.svg`, and keep `/pwa-1024x1024.png` (a missing
  file) a 404. The head-tags spec also fetches the manifest link and the `.ico`, and checks
  `apple-mobile-web-app-title`. `e2e/pwa/theme-color.test.ts` (root `pnpm test`) checks that the manifest's
  `background_color` and `theme_color` and the `theme-color` meta all equal the `--page` token in `styles.css`,
  since none of them can read the token.
- **For T3:** `public/` lands at the root of `dist`, so the precache's `globPatterns` already pick up the icons,
  `favicon.*` and `manifest.webmanifest`. `pwa/` isn't copied. **Closed by T3.**
- **For T5:** `index.html` has no `apple-mobile-web-app-status-bar-style`, so iOS standalone shows its default
  status bar above the page. If T5's safe-area layout wants the page under the status bar, it needs
  `black-translucent` there along with `viewport-fit=cover`. **Closed by T5**, which set `viewport-fit=cover` and
  decided against `black-translucent` (see its Findings).

### From the performance pass (T7, 2026-11-19)

- **Lighthouse, one run.** Lighthouse 13.6.0, mobile preset (simulated slow 4G and 4× CPU), Playwright's Chromium,
  against `pnpm build` served by the backend locally on the e2e settings. The account had 4 buckets, 24 tasks (6 on
  Priorities), 6 recipes and 14 meals planned this week. After T1 and T2, before T3.

  | Step | Mode | Perf | FCP | LCP | TBT | CLS | Transfer |
  |---|---|---|---|---|---|---|---|
  | Sign-in page, cold | navigation | 99 | 0.75 s | 2.01 s | 92 ms | 0.006 | 163.5 KiB |
  | Priorities, signed in, cold cache | navigation | 91 | 0.76 s | 2.36 s | 38 ms | 0.168 | 195.3 KiB |
  | Switch to Meal planning | timespan | — | — | — | 0 ms | 0.000 | 22.2 KiB |

- **Changed: Meal planning is measured as a timespan, not a page load.** Views aren't URLs, so Meal planning has no
  load of its own. A Lighthouse user flow signs in, loads Priorities, then records the click to Meal planning until
  its recipes render. A timespan has no LCP and no full score, so only TBT, CLS and transfer size are recorded. The
  22.2 KiB is the recipes and meal-plan requests.
- **Not split.** Measured directly rather than estimated: building with `MealPlanningView` behind `React.lazy` takes
  the entry chunk from 116.09 to 111.38 kB gzipped (4.1%, with a 5.85 kB lazy chunk), well under the 15% bar.
  `useMealPlanning` can't move, since `App` calls it. In the entry chunk's module code, react-dom is about half, zod
  about a quarter, react and the scheduler about 4%, and the app's own code the rest. The meal-planning components
  and their shared schemas are 5–6% of that. The `rollup-plugin-visualizer` run was replaced by a throwaway Vite
  config that printed each module's share of the chunk; neither was committed.
- **Found, no task yet: the cold-cache CLS on Priorities is the font swap.** 0.155 of the 0.168 is `main` reflowing
  when DM Sans 700 and Bricolage Grotesque 700 arrive after the first paint (`font-display: swap`). Only a first
  visit with an empty HTTP cache sees it. Once T3 is in, later visits load the fonts from the precache. A fix, if
  wanted: preload those two `.woff2` files (needs a small Vite plugin, since their names are hashed) or add
  metric-matched fallback `@font-face` rules with `size-adjust`. **Not handled in Phase 3;** moved to Deferred at
  close-out (T8).
- **Found, no task: zod is the biggest piece of the bundle the app chooses.** About a quarter of the entry chunk.
  `zod/mini` could shrink it, but the schemas are shared with the backend. Noted only. **Not handled in Phase 3;**
  moved to Deferred at close-out (T8).
- **Budget, wider than planned, and not where planned:** `scripts/check-bundle-size.mts` (TypeScript run by Node's
  type stripping, like the icon script, rather than `.mjs`) counts everything a first load fetches before the app
  starts, not just the file named `index-*.js`. The entry chunk, every chunk it imports statically and their CSS come
  from Vite's build manifest (`build.manifest: true`, written to `dist/.vite/manifest.json`, which `@fastify/static`
  doesn't serve since it skips dot-folders). Any other script, stylesheet or script/style preload `index.html` links,
  such as a script in `public/` or vite-plugin-pwa's `registerSW.js`, is counted too, and one on another origin fails
  the check. So moving code into a preloaded chunk or out of the bundle can't dodge it. The file-finding half is in
  `scripts/bundle-size.mts`, tested by `e2e/bundle-size.test.ts` in the root suite.
- **Changed: the CSS budget has a 2 kB floor.** The JS budget is 127,700 bytes gzipped (116,089 measured, plus 10%).
  10% of the CSS (5,885 bytes) is under 600 bytes, which T5's layout CSS alone could use up, so the CSS budget is
  measured plus 2 kB: 7,885 bytes.
- **Changed: CI runs `pnpm size` after the `build` artifact is uploaded**, not straight after `pnpm build`, so a build
  over budget still gets its `e2e` run.
- **Checked:** a 50 KB import in `main.tsx` on a scratch branch took the entry to 154.44 kB gzipped and failed the
  check, locally and in CI's `build` job.
- **For T3:** the registration code (`workbox-window`) goes into the entry chunk. Checked on T3's branch with
  `build.manifest` on: 118.67 kB of JS and 5.95 kB of CSS, both under budget, and the service worker's own build
  leaves the app's manifest alone and doesn't precache it. **Closed by T3**, which then dropped `workbox-window`
  (116.68 kB).

### From the service worker work (T3, 2026-11-19)

- **Changed: registered with `navigator.serviceWorker.register`, not `registerSW` or `workbox-window`.**
  `virtual:pwa-register`'s `registerSW` builds its `Workbox` with only `scope` and `type`, so it can't pass
  `updateViaCache: "none"`. A first version used `workbox-window` directly and relied on its `waiting` event, but
  review found that event can be missed for good in a long-lived tab: after the first update that counts as
  "external" (over 60 s after registering), workbox-window stops listening for `updatefound`, and a worker already
  installing at registration never produces `waiting`. So `src/lib/serviceWorker.ts` registers `/sw.js` itself
  (`scope: "/"`, `updateViaCache: "none"`) and `watchForUpdates` reads `registration.waiting` directly: at start,
  on every installing worker's `statechange`, after each `update()`, and when the page becomes visible. It counts a
  waiting worker only when there's an active one (on a first install the new worker passes through "waiting" on its
  way to activating). `workbox-window` is no longer a dependency. With no virtual module, `test/setup.ts` needs no
  stub. `workbox-build` is a devDependency, as `vite-plugin-pwa`'s peer. `registerType` isn't set: it does nothing
  with `injectManifest` and `injectRegister: false`.
- **Added: registration waits for `load`**, so a first visit's precache download doesn't compete with the bundle,
  fonts and `/api/auth/me`. The page checks for a new worker hourly, and on becoming visible only if the last check
  was 5 minutes ago or more: each check downloads all of `sw.js` past the HTTP cache. (Open tabs share that clock;
  see below.)
- **Added: Reload (`applyUpdate`) can't get stuck or run twice.** It posts `SKIP_WAITING` to `registration.waiting`
  and reloads on `controllerchange`, or after 3 seconds if the worker never takes control (a newer one replaced it).
  It reloads straight away if nothing is waiting (another tab's Reload already activated it) or the registration
  can't be read, and never rejects. Presses while one is under way do nothing, but once it has called `reload` a
  later press tries again (a second review found that a latch set for the page's life would leave the button dead if
  the reload were cancelled, e.g. by a future `beforeunload` prompt).
- **Changed (second review): the bar follows the registration, and also shows on a page another tab updated.**
  `isUpdateWaiting` is true while a worker waits behind the active one, and goes false again when it stops waiting:
  the kill switch's worker skips waiting by itself, and the first version left a permanent bar on a page it didn't
  control. `watchForUpdates` follows the waiting worker's `statechange` as well as the installing one's. It also
  listens for `controllerchange` on a page that was already controlled: another tab's Reload activated a new worker,
  whose activate step deletes the old build's precache entries while this page may still ask for them (an old lazy
  chunk, a font subset whose hash changed). Precaching every font subset wouldn't help, since those entries are
  deleted too, so such a page shows the bar until it reloads. The first install taking over an uncontrolled page
  doesn't count.
- **Changed (second review): open tabs share one update-check clock.** Each tab's hourly and visible checks called
  `registration.update()` on its own, so checks grew with the number of tabs. The last check time is kept in
  `localStorage` (`chexter:sw-last-update-check`): a tab's hourly timer skips its check if any tab checked in the last
  half hour, and a visible check needs 5 minutes since any tab's check, so sw.js is fetched about once an hour (at
  most twice) however many tabs are open. If storage can't be used, a tab spaces its own checks as before.
- **Changed (second review): the checks stop once the registration is gone.** After a failed `update()`, the page
  asks `getRegistration()`; if there is none (the kill switch unregistered it), `watchForUpdates` stops its timer and
  listeners, including the `statechange` listeners on the workers it watched. Before, its stop function was used only
  by the tests.
- **Changed (second review): `pnpm build` type-checks the worker.** The package's `build` runs
  `tsc -p tsconfig.sw.json` as well, since `vite-plugin-pwa` doesn't type-check `src/sw.ts` and the app's tsconfig
  excludes it.
- **Changed: the navigation route is a match function, not a `NavigationRoute` denylist**, and it shares the
  server's rule rather than copying it. `isAppShellPath` lives in `@todo-app/shared/app-paths` (its own entry point,
  so the worker doesn't pull in zod), and both the worker's route and the backend's not-found handler call it. Its
  extension check is Node's `path.posix.extname` rewritten for the browser; `apps/backend/test/frontend-serving.test.ts`
  pins the two together. That test caught that the first, copied version ignored `extname`'s trailing-slash handling
  (`/a.b/` was a page offline but a 404 online). A regex denylist is matched against the path plus the query string,
  so `/?next=a.b` would have counted as a file.
- **Changed: "Update available" is announced from `AppContent`** (`useAnnounceUpdate`), not by the bar itself. The bar
  appears at the top of `main`, or at the top of the card on the sign-in, signup and already-signed-in pages, so it
  remounts on sign-in, and an announcement made by the bar would repeat each time. It doesn't show on the brief
  "Checking session…" screen. Under 1100px, where the sidebar stacks above `main`, the bar in `main` is pinned to the
  bottom of the screen instead (`position: fixed`, with room left at the end of `main`), or a phone would show it only
  after scrolling past the whole sidebar.
- **The update flow is tested end to end, on both projects, through the routed worker.** In both Chromium and WebKit,
  `context.route` sees a worker script's first fetch but not the fetches of `registration.update()`. So
  `e2e/pwa/update.ts` serves the first install `sw.js` plus one comment, drops the route, and calls `update()`. The
  real `sw.js` differs by that comment, so it installs as a new version and waits. `shell.spec.ts` then checks the bar,
  the single announcement, that the worker is still waiting a second later, and that Reload leaves the page
  controlled with nothing waiting. `views.spec.ts` scans the bar on the sign-in page and on Priorities. No
  fallback to unit tests was needed.
- **WebKit quirk:** after Reload, the reloaded page sometimes reads `controller.state` (and its registration's
  `active.state`) as `"activating"` indefinitely, though the worker has activated: a new tab reads `"activated"`, and
  an offline reload is served. The specs count a page as controlled when `serviceWorker.ready` resolves and
  `controller` is set, as this doc words it, not by `state`. The shell spec passed 10 repeats on each project after
  that change, and the two bar states in `views.spec.ts` passed 10 each.
- **`context.setOffline` took the worker's fetches offline in both browsers**, so no `route.abort` fallback was needed.
  The offline steps also check that `/api/nope` and `/robots.txt` fail rather than getting the shell.
- **Added: the `newContext` fixture passes `serviceWorkers` on**, so `test.use({ serviceWorkers: "block" })` reaches
  the contexts it makes (`freshMember` and most specs use it). `reorder.spec.ts` blocks for the whole file, and
  `views.spec.ts` only around the signup screens.
- **Kill switch tried.** On a local scratch branch (deleted) with `selfDestroying: true`, a scripted run in Chromium
  and WebKit installed the normal build in a browser profile, restarted the server on the kill-switch build, and
  reloaded. The page loaded twice: the reload, then the reload the self-destroying worker forces on pages it controls.
  After that it had no registration and no caches, and still showed the sign-in page. The next visit was a single
  load with no worker left, so there's no reload loop: the worker only reloads pages it controls, and it never
  controls a page loaded under the kill-switch build. `smoke.spec.ts` and `csp.spec.ts` pass on that build. One
  weakness, not fixed: the plugin's worker deletes caches outside `event.waitUntil`, so a browser could stop it
  before it finishes. It finished in both runs here. Moved to Deferred at close-out (T8).
- **Size:** the entry chunk is 116.68 kB gzipped (from 116.09; T7's note above measured 118.67 with `workbox-window`,
  since dropped), within T7's 127.7 kB budget. **Changed: only the 6 Latin `.woff2` subsets are precached**
  (`**/*-latin-[0-9]*.woff2`), not all 16: the CSS's `unicode-range` means a browser fetches Latin Extended or
  Vietnamese only for text that needs them, and offline that text falls back to a system font. The precache is 16
  files, 532 KiB (from 26 files, 613 KiB).
- **For T4:** when another tab's Reload activates a new worker, this tab is controlled by it while still running the
  old page code (a new worker in the same registration takes over that registration's pages, with or without
  `clientsClaim`) until the user presses the bar's Reload. So the `SESSION` message and its reply should tolerate a page and a worker from different builds,
  e.g. ignore unknown message types and fields, and keep the 1-second fallback. `tsconfig.sw.json` and
  `eslint.config.mjs` already cover `src/sw/**` (empty for now) with worker types and globals; worker tests go in
  `test/sw/`. **Closed by T4:** the worker ignores message types it doesn't know, the page keeps the 1-second
  fallback (`SESSION_REPLY_TIMEOUT_MS`), and since every response names its user (`x-session-user`), a page that sends
  no messages is still cached under the right one.

### From the per-user API cache work (T4, 2026-11-19)

- **Built as planned:** `src/sw/apiCache.ts` (`createApiCache`, `isCacheableApiRequest`) wired into `src/sw.ts` as a
  Workbox route, an `activate` prune and the `SESSION` message; `setServiceWorkerSession` in
  `src/lib/serviceWorker.ts`; `useAuth` awaits it before every change of state. Unit tests in
  `test/sw/apiCache.test.ts` (with `test/sw/fakeCaches.ts`), `test/useAuth.test.tsx` and `test/serviceWorker.test.ts`;
  `e2e/pwa/isolation.spec.ts` passed 5 repeats on each project.
- **Changed: the same user's `SESSION` message leaves the stored session alone** (it stores one only if none is
  stored), rather than refreshing it. After an offline start the cache answers the session check and the page sends
  that same session back; refreshing it would reset its age each time, so it would never reach the 24-hour cap. A
  network session check refreshes the entry anyway, through the fetch handler.
- **Changed: a timeout with nothing stored keeps waiting for the network**, rather than failing at 5 seconds. Only a
  stored answer cuts a slow request short; a failure is passed through as before. When the cache answers a timed-out
  request, the late network answer is still stored.
- **Changed (after review): the server names each response's user, and the worker files it under them.** The plan
  had the worker learn the user only from the page's messages, with a session-check backstop. That left gaps: a page
  still running a pre-T4 build (taken over by the new worker after another tab's Reload) sends no messages, so a
  sign-in there would be cached under the previous user; so would anything after a lost message. Now every `/api`
  response that ran with a session carries `x-session-user: <userId>` (set by `requireSession` and the session
  check; `packages/shared/src/session-header.ts`), and `record` acts on it: a response naming someone other than the
  current user switches to them (wipe, then set) before it is stored; a 401 or a 200 naming no one (a signed-out
  session check) wipes; other statuses without it (a proxy's 502) change nothing. This replaces the session-check
  backstop and its path check. The page's `SESSION` messages stay: they wipe on sign-out at once and store the
  session for an offline start.
- **Changed: with no current user, requests are fetched through the worker,** and a response naming a user makes
  them current (the plan didn't handle them at all). So a sign-in before the new worker took control of the page (a
  first visit) is cached without waiting for the next load. Nothing is answered from the cache with no current user.
- **Added: the current user is kept in memory too**, read from `sw-meta` once when the worker starts, so a request
  doesn't read Cache Storage to learn it. Each change bumps an epoch, and a response, or a cache read after a failed
  request, does nothing if the epoch changed while it was out: a late answer can't undo a sign-out or a switch, or
  bring back a user who just signed out. Every change of the current user and the caches runs one at a time
  (`exclusive`), so a wipe can't land between that check and the write. A response body is read before taking that
  queue, so a stalled body holds up only its own request.
- **Added: an entry stored "in the future"** (the clock was ahead, then corrected) counts as expired, so none
  outlives 24 hours.
- **Added, as second lines:** the path is compared decoded (`/api/%69nvites` is the invite list on the server, see
  T1's Findings) and a response with `Cache-Control: no-store` is never stored, so the server's per-route `no-store`
  covers any auth or invite path the worker's check missed. Wiping deletes `sw-meta` before the `api-*` caches, so if a
  delete fails there is no current user and nothing more is stored. Reading the current user doesn't create
  `sw-meta`: signed out, Cache Storage holds only the precache, as `shell.spec.ts` checks.
- **Added: a failed session check isn't sent to the worker.** Offline isn't signed out, and mustn't wipe the cache.
  `acceptSession` is now async, and `SignupPage` awaits `onSignedUp`, so the signup form stays submitting until the
  worker has answered. It awaits it outside the signup's error handling, so nothing after the account exists can
  show a signup error.
- **e2e:** member A signs up in the browser context (so A is signed in by cookie, and the worker learns of A from the
  session check on the reload after it installs), and B signs in through the form, keeping the spec to one UI login
  per project. Its sign-in helper waits out a 429 and tries once more. A's bucket, task and recipe are created through
  the API with unique names (every account is seeded with the same recipes). A recipe helper was added to the e2e
  `Api`.
- **The roadmap's isolation rules, each with a named test.** (1) Per-user cache names: "stores a 200 in the current
  user's own cache…" and the A-then-B spec's `caches.keys()` check. (2) Wiped on logout or any change of user: the
  "wiping on every change of user" block, the "doesn't store a response that lands after…" tests, and the
  sign-out e2e test. (3) Nothing from `/auth/*` (but the session), `/invites` or any non-GET: "never handles a
  non-GET" and "never handles /auth/* … or /invites, however the path is written". (4) `private` + `Vary: Cookie`:
  `apps/backend/test/cache-headers.test.ts` (T1), which also checks `x-session-user`. (5) 24-hour cap: "doesn't answer with a response 24 hours old" and
  "prunes entries 24 hours old".
- **For T6:** a response the cache answered carries `x-sw-cached-at` as an ISO 8601 time (and the stored
  `x-sw-stored-at`). Offline and signed out, `GET /api/auth/session` fails with a `TypeError` (nothing is cached
  without a user), which is the case the sign-in page's offline text is for. After an offline start, `useAuth` sends
  the cached session to the worker, which changes nothing. **Closed by T6**, which reads `x-sw-cached-at` for the
  banner's time and shows the sign-in page's offline text on that `TypeError`.

### From the install work (T5, 2026-11-19)

- **Built as planned:** the "Install app" button (`components/InstallAppButton.tsx`) in the sidebar footer above Log
  out, shown for `"prompt"` and `"ios"` only; Chromium's prompt on `"prompt"`, "App installed" announced on
  `appinstalled`, nothing on a dismissal; on `"ios"` a `Dialog` titled "Install Chexter" with the Share › Add to Home
  Screen steps and the note about the separate sign-in. No banner and nothing in `localStorage`.
- **Changed: the state lives in a module store, not only a hook.** `src/lib/installPrompt.ts` listens for
  `beforeinstallprompt` and `appinstalled` from `main.tsx` at startup (`listenForInstallPrompt`), and
  `hooks/useInstallPrompt.ts` reads it with `useSyncExternalStore`. Chromium can make its offer while the sign-in page
  is showing, before the sidebar (and a hook inside it) exists, and the event isn't sent again on that page.
- **Changed: `"ios"` is Safari itself on iPhone and iPad, not anything with `"standalone" in navigator`.** Safari on
  a Mac has it too (its Add to Dock is File › Add to Dock, which the steps don't describe), and so do Chrome, Firefox
  and Edge on iOS and the in-app web views (Gmail, Instagram), whose Share menus differ or can't add to the Home
  Screen at all. `installPrompt.ts` also checks the user agent: an iPhone or iPad (iPadOS Safari says Macintosh, but
  has touch points), with Safari's own `Version/… Safari/` and none of the other browsers' tokens. The rest are
  `"unavailable"`: no button, rather than steps that lead nowhere. A new `beforeinstallprompt` (the app uninstalled
  while the tab stayed open) brings the button back after an install from this page. The answer is worked out once, since the user
  agent can't change.
- **Found: two cases can't be told from Safari, and get `"ios"` anyway.** The SFSafariViewController that apps
  (Slack, Reddit, X) open links in sends Safari's user agent exactly, with `navigator.standalone` false, and so do
  other browsers on iPad asking for desktop sites. Their Share menus have no Add to Home Screen. Rather than steps that
  lead nowhere, the iOS dialog says to open the page in Safari first (the compass button, in an app).
- **Added: when the button leaves the page with focus on it, focus moves to Log out.** A prompt can be used once, so
  the button goes as it is shown (so a double click can't call `prompt()` twice), and also on an install from
  Chromium's own menu or a withdrawn offer;
  focus would otherwise drop to the page. The button watches for this itself (its ref's cleanup runs before React
  removes it) and calls the sidebar's `onFocusLost`. The iOS dialog also has a "Got it" button beside its Close
  button.
- **Added: `src/lib/listeners.ts`,** the subscribe and notify halves that `installPrompt.ts` and `serviceWorker.ts`
  both use for their `useSyncExternalStore` stores.
- **Decided: no `apple-mobile-web-app-status-bar-style`** (T2's note). `black-translucent` would put the page under
  the status bar, but it makes the status bar's text white, which wouldn't read over the light `--page` background.
  With the default, iOS shows its own status bar above the page in standalone, so the top inset is 0 there.
  `viewport-fit=cover` is set, and `styles.css` pads for the insets that do apply (the home indicator, and the notch
  and corners with the phone on its side) through `--safe-*` variables: the app shell's width and margins, the auth
  and loading pages' padding, the dialog's margins, the pinned update bar's sides, and the skip link's position.
- **Rubber band:** `:root` already paints the overscroll area `--page`, so a bounce shows no gap of another color.
  `overscroll-behavior-y: none` under `(display-mode: standalone)` stops the installed app bouncing at all. Playwright
  can't set safe-area insets, so the screenshots look as before; the iPhone check (T8, line 2) is where this is seen.
- **Tests, moved and added:** the iOS dialog's focus return is the browser's (jsdom's `<dialog>` stub doesn't do it,
  see `test/setup.ts`), so it is checked in `e2e/pwa/install.spec.ts` on both projects (Esc and Got it, opened from
  the keyboard since Safari doesn't focus a clicked button), not in the unit tests. That spec also does the
  desktop-chromium synthetic `beforeinstallprompt`, and checks focus lands on Log out. `views.spec.ts` scans the
  button and the dialog on **both** projects ("admin: install app"). `test/installPrompt.test.tsx` covers each state,
  the button in each, the prompt used once, and the announcement. `Sidebar.test.tsx` and `buttonNames.test.tsx` now
  render the sidebar inside `LiveAnnouncer`, as the app does.
- **Found: Playwright's WebKit already has `navigator.standalone` (`false`)** with the iPhone profile, at least in
  the macOS build. So on mobile-webkit the app sees iOS Safari, and the button is in every signed-in state's
  screenshot. The specs still set it with an init script (`e2e/pwa/install.ts`), since another platform's build may
  not have it; the script also gives the page iPhone Safari's user agent, so desktop-chromium gets the `"ios"` state
  too.
- **Added: every e2e context stops Chromium's real `beforeinstallprompt`** (`e2e/fixtures.ts`). The production build
  is installable, so headless Chromium can offer at any point, and the button would appear mid-test (changing Tab
  order and what the scans see) or replace a spec's synthetic offer. Only trusted events are stopped, so a spec's own
  `dispatchEvent` still reaches the app.

### From the offline mode work (T6, 2026-11-20)

- **Built as planned:** `src/lib/connectivity.ts` (offline when `navigator.onLine` is false or the last API response
  carried `x-sw-cached-at`; online again on the `online` event or the next network response; `cachedAt` the oldest
  cached time seen while offline), `ConnectivityProvider` inside `LiveAnnouncer`, `useConnectivity()`,
  `components/OfflineBanner.tsx`, `OfflineError` in `api.ts` for every write while offline, "Invites need a
  connection.", the sign-in page's "You're offline. Connect to the internet to sign in." (session check and sign-in
  form), and `useMealPlanning.refresh()`, which with `useTodos.refresh()` runs on every switch back to online. Unit
  tests: `test/connectivity.test.tsx`, `test/api.offline.test.ts`, `test/offlineControls.test.tsx` (every button and
  checkbox on each board, with the composer, the bucket form, the picker, the recipe viewer and the editor opened
  before going offline), `test/App.offline.test.tsx`, `test/focus.test.tsx`, and refresh tests in
  `test/useMealPlanning.test.tsx` and `test/useTodos.test.tsx`.
  `e2e/pwa/offline.spec.ts` and `views.spec.ts`'s three new states passed 5 repeats on each project.
- **Changed: a fetch failure becomes an `OfflineError` in `api.ts`,** rather than `toErrorMessage` mapping any
  `TypeError`. Only `fetch` rejecting (no response at all) gets the offline text, so a `TypeError` from a bug isn't
  reported as "You're offline". `toErrorMessage` is unchanged; the `OfflineError`'s message is already the text.
- **Changed: `useConnectivity` reads the module store** with `useSyncExternalStore`, so components work without the
  provider above them (the unit tests render boards alone). The provider is what listens for `online` and
  `offline`, and announces each change once ("You're offline" / "Back online"), not the state the page opened in.
  The store reads `navigator.onLine` whenever it's read, so a page opened offline renders offline from its first
  render, with nothing announced. Write controls take `disabled={!canWrite}` from one hook, `useCanWrite()`, rather
  than a `<fieldset disabled>`: read-only and draft controls sit between the write controls on every board.
- **Added: a check while a working-looking connection answers from the cache.** If the browser says it's online but
  responses come from the cache (a connection with no internet, or slower than the worker's 5-second timeout), no
  `online` event will ever end the offline spell, and the read-only app makes no requests of its own. So while that
  lasts, the provider sends `GET /api/auth/session` 5, 15 and 35 seconds in and every 30 seconds after, and when the
  page becomes visible; a network answer reports itself and brings the app back online. The first checks come
  sooner so that one slow answer (a backend cold start) doesn't keep the app read-only for half a minute. No checks
  while the browser says it's offline.
- **Added: "back online" is an event, `onReconnect`, not a state React has to render.** The last response decides
  the state, so a cached answer overtaken by a network one could switch the app off and on within one React batch,
  and an effect watching `online` never saw it, leaving the cached lists on screen with no banner. Every switch back
  now reloads. Overlapping reloads (a flapping connection) apply only the latest one in `useTodos` and
  `useMealPlanning`, so a cached answer that lands last can't put older lists back.
- **Added: the session is checked again on every reconnect,** before the lists reload. A session shown from the
  worker's cache may have ended on the server (the app signs out), and a check that failed offline left the sign-in
  page up with "Connect to the internet to sign in" though the cookie may still be good (the app signs in). The
  newest check's answer wins, and a sign-in, signup or sign-out made meanwhile beats any check still out.
- **Added: focus moves off a control that going offline disables,** to the first enabled control in its nearest
  container (the card, form or dialog, then the sidebar or page, ending at the page title), so a keyboard user isn't
  dropped on `<body>`. The provider notes what had focus before React renders the change. Install app's focus
  handoff goes to Log out, or offline, where Log out is disabled, the same way.
- **Changed: offline, the Priorities cards take no drag or drop** (a drag begun online and dropped offline sends
  nothing), and the ⋮⋮ grip is hidden, its space kept.
- **Changed: the banner spans the top of the whole app shell, not the top of `main`.** Under 1100px the sidebar
  stacks above `main`, so on a phone (the iPhone check, T8 line 5) a banner at the top of `main` was a scroll away.
  It is a `<section aria-label="Offline">`, so axe's `region` rule counts it as a landmark, and it isn't a live
  region. It shows only in the signed-in app; the sign-in page's form error says it there.
- **Changed: the banner names the day for lists from an earlier day** ("as of Thursday 9:15 PM"), since cached
  responses can be up to 24 hours old and "as of 9:15 PM" alone would read as today.
- **Changed: the Shopping List's plan-selection checkboxes are disabled offline.** This doc counted them as local
  until Generate, but each one saves the meal's `include` at once (`PATCH /api/meal-plans/:id`). The Pending list's
  checkboxes and amount fields are the local ones, and stay enabled.
- **Added to the disabled list:** Log out (and the already-signed-in page's Log out): offline it would sign out only
  this browser, and the server's session would sign the app back in on reconnect. Also the sidebar bucket form's
  Save, the composer's Save bucket, and the meal picker's recipe rows. Everything in an open dialog that only edits
  its draft stays enabled (the recipe editor's rows and steppers, the color swatches, Cancel, Close).
- **Added:** on reconnect, an error that only said the app was offline (any of the three texts, `isOfflineMessage`)
  is cleared. A disabled button or input is dimmed (`opacity: 0.5`, `cursor: not-allowed`) by `button:disabled,
  input:disabled`, whose (0,1,1) a class's own `:disabled` rule (`.primary-button:disabled`'s 0.6) overrides. The
  banner's background is a new `--offline` token (`#e2e9f3`), in `contrast.test.ts`'s surfaces.
- **Changed: a read that can't reach the server says so,** "You're offline. Connect to the internet to load this.",
  rather than the write text ("Changes can't be saved…"), which is kept for writes. The invite check is a POST only to
  keep the token out of the URL, so it counts as a read: sent offline, and its failure reads as a load.
- **Not done:** the rest of the signup page offline. Its invite check shows "We couldn't check your invite" with the
  read text; a submit offline shows the write text. Signing up needs a connection anyway. Moved to Deferred at
  close-out (T8).
- **Size:** the entry chunk is 119.92 kB gzipped and the CSS 6.28 kB, within T7's 127.7 kB and 7.885 kB budgets.
- **For T8:** the README's "Offline" part should say Log out is off offline (and why), mention the checks (5, 15,
  35 seconds, then every 30), the session check on reconnect, and that the banner's time is the oldest cached
  response on screen. **Closed by T8:** all four are in the README's "Service worker" › "Offline".

### From the close-out (T8, 2026-11-20)

- **Built as planned:** the README's "Service worker" gains "Offline (read-only)", its "Testing" paragraph names the
  offline, install and manifest specs, "Current scope" names the installable app, and the Accessibility rules gain
  the one-announcement rule for the update and offline banners and the offline-disabled rule for write controls. The
  "Accessibility scan" list of states names the update bar, install and offline states. The roadmap's Phase 3 status
  line says what landed and how the plan differed.
- **Already done:** the roadmap's library table read `injectManifest` from when this plan was written (2026-11-18),
  so it needed no change.
- **Added:** an "iPhone check record" under T8, with a line per check to fill in, and the definition of done below
  ticked for everything but the iPhone item and the status change that follows it. Findings with no task are closed by moving them to Deferred.
- **The iPhone check hadn't been run.** Phase 3 was "code complete, waiting on the iPhone check" until it passed
  on 2026-11-23 (see the record above).

### From the UI polish before Phase 4 (2026-11-23)

Not a planned task; recorded here because it changes what T2, T3, T6 and T8 describe.

- **Changed: the installed app's icons are the Chexter character**, from `assets/ChexterAppLogo.jpeg` at the repo
  root. `generate-icons.ts` now composes `pwa-192x192` and `pwa-512x512` (on a white rounded square) and
  `maskable-icon-512x512` and `apple-touch-icon-180x180` (on full-bleed white, the maskable one inside the 40% safe
  circle) with sharp. `icon-maskable.svg` is gone. `icon.svg` still makes `favicon.ico` and `favicon.svg`, where the
  character wouldn't read at 16px. The iPhone check's line 1 ("the Chexter icon") now means this one.
- **Changed: T2's "Chexter" eyebrow on the sign-in, signup and already-signed-in cards is the logo** (the mascot
  over the name, from `assets/Chexter Logo with text.png` via `pnpm --filter @todo-app/frontend logos`), as is the
  sidebar's "My to-dos" title. Its alt text is "Chexter", and the sidebar's is the page's h1.
- **Changed: the narrow layout (1100px and under).** The sidebar no longer stacks above `main`. `main` fills the
  screen, and the sidebar is a drawer from the right behind a Menu button over the page header. T3's update bar is
  still pinned to the bottom, and T6's offline banner still spans the top, now padded clear of the notch. The
  iPhone check's lines 2 and 5 check the same things on this layout.
- **Changed: Phase 2 T4's view glyphs (`⚑ ◷ 🍳 ✉`) are [Solar](https://github.com/saoudi-h/solar-icons) Linear icons**
  from `@solar-icons/react`: flag, alarm, fork-knife and letter-opened, for Priorities, Due date, Meal planning and
  Invites. Still hidden from screen readers (Solar sets `aria-hidden` on an icon with no `alt`), so each button's name
  is its label alone. They take the label's color at a 1.75 stroke (`.nav-icon` in `styles.css`). The README credits
  the icons (CC BY 4.0).
- **Changed: T3's precache skips `pwa-512x512.png` and `maskable-icon-512x512.png`** (`globIgnores` in
  `vite.config.ts`). The character icons are 40-60 kB each, against a few kB for the check card, and only the OS
  fetches the 512px ones, at install; no page does. The 192px icon, the touch icon and the logo are still precached.

## Why this order

T1 and T2 change nothing a user sees beyond the name, and each is safe to deploy alone, so they go first. They also make the shell
fully same-origin (fonts) and describe it (manifest) before any worker caches it. T3 is alone in its batch on the
service worker because it is the first code that persists in users' browsers. It ships the kill switch and the
update flow before any API caching exists, so a mistake in T4 can be pulled back. The performance pass runs beside it
because it changes the build's chunks, not the worker. T4 is the security-sensitive piece and comes before any
offline UI, so the offline mode is built on caches that are already isolated. Install comes in batch 3 because it
needs only the manifest and a worker. Offline mode comes last because it needs real cached data to test against.

## Phase 3 definition of done

- [x] Chromium reports the app installable (`Page.getInstallabilityErrors` empty), and the manifest spec passes.
- [x] The service worker precaches the shell; an offline reload renders the app on both projects.
- [x] Each of the roadmap's isolation rules has a test: per-user cache names, wipe on sign-out and on any change of
      user, nothing cached from `/auth/*` (except the session, in its own user's cache), `/invites` or any non-GET,
      `private` + `Vary: Cookie` on API responses, a 24-hour cap. The A-then-B offline spec passes on both projects.
- [x] Offline, the last-fetched lists render read-only behind the offline banner, every write control is disabled,
      and reconnecting reloads the data.
- [x] Updates wait for the user's Reload; the kill switch is documented and was built once.
- [x] Every new state (update bar, iOS install dialog, both offline states) passes the strict axe scan and the
      target-size check; new colors are in the contrast test.
- [x] The bundle-size budget runs in CI; the Lighthouse run and the split decision are recorded.
- [x] No request leaves the origin on a page load (fonts self-hosted).
- [x] The app is named Chexter everywhere a user sees it.
- [x] **On the user's iPhone:** installed from Safari, runs standalone, stays signed in, works offline read-only, and
      takes updates (every line of T8's iPhone check passes, recorded with the date and device). The one manual
      item.
- [x] README and roadmap say what the phase built; the roadmap and this doc's status read "code complete, waiting on
      the iPhone check".
- [x] Once the iPhone check passes: the roadmap's Phase 3 status and this doc's status line say done, with the date.
- [x] No `.env` values in git; no secrets in the workflow.
