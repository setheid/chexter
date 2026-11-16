# Phase 1 Task Breakdown — Accounts and Invite-Only Signup

**Status:** T1–T10 done. T11 is partly done: the code and docs cleanup is finished, but its deploy steps are not (first production deploy on the `example.com` subdomains, then turning on `SIGNUP_ENABLED` there). Phase 1 is not closed until they are (updated 2026-11-13). Written 2026-11-10. Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 1). Written so it can be
picked up with no prior conversation context.

**Goal:** replace the shared-passcode auth with real users; add one-time invite links; make every piece of data
per-user. After this phase you can send a link, a friend signs up once, the link dies, and their data is fully
separate from yours.

**Decisions already made (don't re-litigate):** each account is a fully separate private space; password signup
(argon2id); invite links are copy-paste (no email sending); only admins create invites, and you are the only admin
for now; no data migration: there is no real data to keep, so the database is reset when T10 lands (decided
2026-11-12).

**Rule for every task:** never read, print, or commit `.env` values. See `.env.example` for variable names only.

## What exists today (read before starting)

- Backend: Fastify 5 + MongoDB driver, no ORM. Wiring in [app.ts](../../apps/backend/src/app.ts); each module has
  `routes.ts` (HTTP only), `service.ts` (logic), `mapper.ts`. Collections and types are all in
  [collections.ts](../../apps/backend/src/db/collections.ts) (`ensureIndexes` lives there too).
- Auth: [modules/auth/](../../apps/backend/src/modules/auth/): `routes.ts` has `GET /auth/session`,
  `POST /auth/claim` (compares `pass` to `AUTH_PASSCODE`), `POST /auth/logout`. `session.ts` creates a random-UUID
  session in the `sessions` collection plus a signed httpOnly cookie. `require-session.ts` is a `preHandler` hook
  that returns 401; the todo, bucket, recipe and meal-plan route modules each register it.
- **Nothing is user-scoped.** The `sessions` doc has no user. Services call `todosCollection().find()` and
  `countDocuments()` over the whole collection.
- Shared Zod contracts: [packages/shared/src/auth.ts](../../packages/shared/src/auth.ts) (`authClaimRequestSchema`,
  etc.), rebuilt by `pnpm --filter @todo-app/shared build` (the backend `dev` script does this).
- Frontend: React 19 + Vite, **no router**. [useAuth.ts](../../apps/frontend/src/hooks/useAuth.ts) reads `?pass=`
  from the URL, claims it, and strips it; [AuthGate.tsx](../../apps/frontend/src/components/AuthGate.tsx) renders
  the sign-in card; API client is [lib/api.ts](../../apps/frontend/src/lib/api.ts) (`credentials: "include"`).
- Tests: backend vitest + `mongodb-memory-server` via
  [test/helpers/server.ts](../../apps/backend/test/helpers/server.ts) (`authenticate()` posts the passcode to
  `/auth/claim`). **Standalone in-memory Mongo has no transactions**, so use compensating writes, not
  `withTransaction`.
- Scripts: `pnpm test`, `pnpm typecheck`, `pnpm -r test`. `kroger:*` scripts in `apps/backend/scripts/` show the
  `process.loadEnvFile` + tsx pattern for one-off scripts.

## Task list

Dependency order. Each task = one small PR-sized commit with its own tests.

### T1 — Shared contracts
`packages/shared/src/auth.ts` (+ new `invites.ts`, `users.ts`):
- `signupRequestSchema` `{ inviteToken, email, displayName, password }`, `loginRequestSchema` `{ email, password }`,
  `inviteStatusResponseSchema` `{ valid, reason?: "used" | "expired" | "revoked" | "unknown" }`,
  `createInviteResponseSchema` `{ id, url, expiresAt }`, `inviteSummarySchema` (list row: status, createdAt,
  expiresAt, usedAt, usedByName), `meResponseSchema` `{ authenticated, user: { id, email, displayName, role } | null,
  expiresAt }`.
- Password rule: 12–128 chars, no other composition rules. Email: trimmed, lowercased by a `.transform`.
- Keep `authClaimRequestSchema` until T9 removes it (so the tree builds between tasks).
**Done when:** shared builds; schema unit tests for edge cases (case/space-normalized email, 11-char password).

### T2 — Data model and indexes
In `collections.ts`: add `UserDocument` and `InviteDocument` types, `usersCollection()`, `invitesCollection()`;
add `userId: ObjectId` to `SessionDocument`. Indexes: `users.email` unique; `invites.tokenHash` unique; `invites`
TTL is **not** wanted (keep used/expired rows for the admin list).
Fields: users `{ email, displayName, passwordHash, role: "admin" | "member", status: "pending" | "active", createdAt,
invitedBy: ObjectId | null, inviteId?: ObjectId, pendingSince?: Date }` (login rejects `pending`; `inviteId` and
`pendingSince` are set only while pending and are what recovery keys on; see T4/T5);
invites `{ tokenHash, createdBy, createdAt, expiresAt, reservedBy: ObjectId | null, reservedUntil: Date | null, usedAt,
usedByUserId, revokedAt }`.
**Done when:** typecheck passes; existing tests still pass (session `userId` made optional until T5).

### T3 — Password hashing and token utilities
`apps/backend/src/lib/passwords.ts`: argon2id via the `argon2` package (library defaults), `hashPassword`,
`verifyPassword`. `lib/tokens.ts`: `generateInviteToken()` (32 random bytes, base64url) and `hashToken()` (SHA-256
hex). **Login timing:** when the email is unknown, still run a verify against a fixed dummy hash so response time
doesn't reveal which emails exist.
**Done when:** unit tests for hash/verify round-trip, wrong password, dummy-hash path.

### T4 — Invites service (the core security piece)
`modules/invites/service.ts`:
- `createInvite(adminId)` → returns the raw token once (only `tokenHash` is stored); expiry default 7 days.
- `getInviteStatus(rawToken)` → valid or a specific reason.
- **Three-step claim** (there are no transactions, so each step is an atomic single-document update and the sequence
  has explicit recovery; see T5 for the signup order):
  1. `reserveInvite(rawToken, userId)` — `findOneAndUpdate({ tokenHash, usedAt: null, revokedAt: null,
     expiresAt: { $gt: now }, $or: [{ reservedUntil: null }, { reservedUntil: { $lt: now } }] },
     { $set: { reservedBy: userId, reservedUntil: now + 2 min } })`. Returns null if dead, used, or held by someone
     else's live reservation.
  2. `finalizeInvite(inviteId, userId)` — `findOneAndUpdate({ _id, reservedBy: userId, usedAt: null,
     revokedAt: null }, { $set: { usedAt: now, usedByUserId: userId } })`. Null means the reservation was lost
     (expired and re-reserved, or revoked): the caller must roll its pending user back.
  3. `releaseInvite(inviteId, userId)` — clears the reservation, conditioned on `reservedBy == userId` (used when
     signup fails before finalizing, e.g. duplicate email).
- `reconcileSignups()` — recovery, run at server start, by a periodic sweep, and **inline when a signup hits a
  duplicate-email error on a pending account** (so a retry is never blocked by an orphan). The pending user stores
  `inviteId` and `pendingSince` (set at insert in T5), and every decision is made from the **user's own invite
  state**, never from the result of one fence attempt, so it is idempotent and safe after any crash:

  | Invite state (for pending user U) | Meaning | Action |
  |---|---|---|
  | `usedByUserId == U` | finalize succeeded, activate crashed | **roll forward**: activate U |
  | `usedAt` set by someone else, `revokedAt` set, or the invite is missing | U can never finalize | **delete U** |
  | `reservedBy == U`, `reservedUntil > now` | signup still in flight | **skip** |
  | `reservedBy == U`, `reservedUntil <= now`, unused | stale reservation | **fence, then delete** (below) |
  | `reservedBy != U` (null or another user), unused | U's reservation was cleared (crash right after a fence) or replaced by a newer signup, so `finalizeInvite` can never succeed for U | **delete U** |
  | no `inviteId`, `pendingSince` older than 10 min | malformed orphan | **delete U** |

  The "stale reservation" row is the only one that needs the **fence**, because finalize could still win it:
  `fenceInvite(inviteId, U)` = `findOneAndUpdate({ _id, reservedBy: U, usedAt: null, reservedUntil: { $lt: now } },
  { $set: { reservedBy: null, reservedUntil: null } })`. Finalize requires `reservedBy == U`, so once the fence
  succeeds it can never win. **Succeeded → delete U. Null → don't guess: re-read the invite and re-evaluate the table**
  (finalize may have won, or an earlier sweep already cleared it, or another signup replaced the reservation: each
  maps to a row above). Deleting a pending user is always safe once its invite can no longer finalize for it, and
  deleting a user who never became active has no other side effects.
- `listInvites(adminId)`, `revokeInvite(id)` (only if unused; revoking during an in-flight signup makes its
  `finalizeInvite` return null, so that signup rolls itself back).
**Done when:** tests for create; status for each reason; **two concurrent reserves → exactly one wins**;
finalize fails after the reservation expires and is re-reserved; reconcile rolls forward and rolls back correctly;
**recovery interleavings**, using an injectable hook between the sweep's read and its fence: (a) sweep paused
after reading, `finalizeInvite` runs, sweep resumes → user **not** deleted, ends active, invite spent; (b) fence
wins → a later `finalizeInvite` returns null and the signup rolls itself back; (c) **crash right after the fence,
before the delete** → the next sweep deletes the user (row "reservation already cleared"); (d) **re-reservation**:
signup A's reservation expires, signup B reserves, A's pending user is deleted and B completes; (e) revoke during a
signup; (f) a retry with the same email after an orphan is created succeeds without waiting for a sweep; expired,
revoked; raw token never stored in the DB.

### T5 — Auth routes rewrite + session identity
`modules/auth/`:
- `POST /auth/signup` (token in the **request body**, never a query string). Order, with a pre-generated `userId`:
  1. `reserveInvite(token, userId)`; null → "invite no longer valid".
  2. insert the user with `status: "pending"`, `inviteId`, and `pendingSince` (**login and session creation reject
     pending users**, so no one can sign in with a half-finished account). On a duplicate-email error: if the existing
     account with that email is itself `pending`, run `reconcileSignups()` for it and retry the insert **once, still
     holding the reservation** (an orphan must not block a retry). If the insert still fails, or the existing account
     is active, **then** `releaseInvite` and return "email already in use" (or "try again in a moment" when the other
     signup is still in flight). The invite is **not** spent either way. Do not release before the retry: finalize
     requires the reservation.
  3. `finalizeInvite(inviteId, userId)`; null (reservation lost) → delete the pending user, return "invite no
     longer valid".
  4. activate the user (`status: "active"`, unset `inviteId` and `pendingSince`), create the session, set the
     cookie. (From T10 on, activation first seeds the new user's sample recipes while the user is still pending; if
     seeding fails the request returns 500, the user stays pending, and the next `reconcileSignups()` sweep (at most
     5 minutes later) seeds and activates it; the user can sign in after that. The seed is idempotent.)
  If the process dies between steps, `reconcileSignups()` (T4) rolls forward or back, so an interrupted signup can
  never leave a usable account without a spent invite, nor a spent invite without an account. First signup ever is
  not special: bootstrap the admin in T7.
- **Logging:** the Fastify logger records request URLs, so no secret may travel in a URL (hence POST bodies and the
  fragment link in T6/T8). Never log request bodies; add a test that a signup request's log output contains neither
  the raw token nor the password.
- `POST /auth/login`: normalized email + password, generic `"Invalid email or password"` for both unknown email and
  bad password; new session on success.
- `GET /auth/session` returns the `meResponse` shape; `POST /auth/logout` unchanged.
- `createSession(reply, userId)` stores `userId`. **Rotate:** always create a new session id on login/signup (never
  reuse a pre-auth cookie).
- `requireSession` now attaches `request.userId` (declare via Fastify type augmentation) and returns 401 unless
  the session's user still exists and is `active` (so deleting a user or resetting their password, T7, locks them
  out immediately); new `requireAdmin` preHandler. Until T9, sessions without a `userId` (created by the legacy
  claim route) are still accepted. Delete `POST /auth/claim`, `authClaimRequestSchema`, `AUTH_PASSCODE`, and the `?pass=` frontend flow
  (T8 removes the frontend flow, T9 the rest, so the tree stays green; this task only adds).
- Rate limit with `@fastify/rate-limit`: login and signup, e.g. 10/min per IP, plus 5 failed logins/15 min per
  email (in-process counter is fine for now). The per-email limit is a **delay, not a lockout**: it expires on its
  own, so someone guessing at an address can slow that user down but not lock them out permanently. The backend runs
  behind Vercel/Railway proxies in production, so create Fastify with `trustProxy` enabled (see the roadmap's
  Deployment topology), or every user shares one IP and one rate limit; add a test that two requests with different
  `X-Forwarded-For` values are limited independently.
- **Origin check (CSRF defense).** A `preHandler` on every non-GET/HEAD request rejects with 403 unless the `Origin`
  header equals `FRONTEND_ORIGIN` (requests with no `Origin` header are rejected too, except in `NODE_ENV=test`
  where the helper sets it). In production the app and API are sibling subdomains of `example.com`, which count as
  the same site, so `SameSite=Lax` alone doesn't stop another app on a sibling subdomain from making credentialed
  requests. Also keep the cookie **host-only** (no `Domain` attribute) and the CORS allowlist to exactly
  `FRONTEND_ORIGIN`. Tests: a POST with a wrong or missing `Origin` is 403; the right one passes.
- **Feature flag `SIGNUP_ENABLED`** (env, default `false`): when false, `POST /auth/signup` and the invite admin
  routes (T6) return 404. Existing admin login still works. **Reason:** until T10 lands, domain queries are still
  global, so any invited member could read and edit the owner's data. The flag is turned on only after the isolation
  suite passes (T10), and stays as a kill switch afterward. Do not enable it in any deployed environment before then.
**Done when:** route tests: signup happy path; signup with used/expired/revoked/garbage token; duplicate email does
not burn the invite; **interleavings**: login attempt during a pending signup is rejected, two concurrent signups
with one token yield exactly one active user, a crash after step 2 and after step 3 recover correctly via
reconcile, revoke during signup rolls the user back; login success/failure messages identical; cookie flags
(httpOnly, signed, `secure` in prod); rate limit returns 429; flag-off returns 404.

### T6 — Invite admin routes
`modules/invites/routes.ts` (registered at `/invites`, `requireSession` + `requireAdmin`): `POST /` create (returns
`{ id, url, expiresAt }` where url = `${FRONTEND_ORIGIN}/signup#invite=<token>`, a URL **fragment**, which browsers never
send to any server, so the token stays out of static-host and API logs), `GET /` list, `DELETE /:id` revoke.
Public (no session): `POST /auth/invite-status` with `{ token }` in the body, using `getInviteStatus`, used by the
signup page to show the right screen before the form. Return the same shape for "never existed" as for others so
tokens can't be probed. All routes here are behind the `SIGNUP_ENABLED` flag (T5).
**Done when:** a member (non-admin) gets 403 on all three; admin flows tested; `url` is built from the existing
`FRONTEND_ORIGIN` env var (already in `env.ts`, default `http://localhost:5173`; don't add a second origin variable).

### T7 — Bootstrap admin and password reset (scripts)
`apps/backend/scripts/create-admin.ts` (`pnpm create-admin`): prompts for email/name/password from stdin (no password
on the command line; never log it); creates an admin user with `status: "active"`; **refuses if any admin already
exists** unless `--force`.
`scripts/reset-password.ts` (`pnpm reset-password -- --email friend@example.com`): prompts for a new password on
stdin, updates the hash, and **deletes that user's sessions**. There is no self-service reset in v1 (it needs
email), so this is the only way to help someone who forgets their password; build it now, not later.
No data migration script: existing docs are not carried over (the database is reset when T10 lands).
**Done when:** both scripts have tests against the in-memory DB (reset invalidates old sessions and the old
password; the password is never echoed or printed). After merging, run `pnpm create-admin` locally: T8 needs an
account to sign in with.

### T8 — Frontend auth screens (login, signup, admin invites)
Frontend only; every backend route it needs already exists (T5, T6). No router exists; keep it that way. Branch on
`window.location.pathname` in `App.tsx`.
- **Login:** replace `AuthGate`'s passcode card with an email + password form (`POST /auth/login`); error text from
  the generic backend message.
- **`useAuth`:** drop the `?pass=` bootstrap and the `/auth/claim` call (remove `claimSession` from `lib/api.ts`, and
  parse `GET /auth/session` with `meResponseSchema` instead of `authSessionResponseSchema`); expose `user`; keep
  `signOut`. After this task nothing in the frontend uses the passcode, which T9 deletes.
- **`/signup`:** reads the token from the URL fragment (`#invite=`), **immediately clears the fragment**
  (`history.replaceState`) and keeps the token in memory, POSTs it to `invite-status`, then shows the form (email,
  display name, password with the 12-char rule shown) or a friendly distinct screen for used/expired/revoked/unknown.
  Add `<meta name="referrer" content="no-referrer">` as defense in depth.
- **Admin invites screen** (only when `user.role === "admin"`): "Create invite" button → shows the link with a Copy
  button (works with keyboard, announces "Copied" via an `aria-live` region), table of invites with status, revoke.
- Build to the accessibility baseline from the start: labeled inputs, errors tied with `aria-describedby`, focus
  moved to the first error, no color-only status (Phase 2 audits it, but don't add new debt).
- **Testing signup by hand:** the signup and invite routes return 404 while `SIGNUP_ENABLED` is false. Set it to
  `true` in your **local** env only. Until T10, an invited account can see the admin's data; that's harmless
  locally but is why the flag stays off anywhere deployed.
**Done when:** Testing Library tests (API mocked): login success/failure, signup with each invite state, copy-link,
admin-only visibility of the invites screen; manual local run-through: create invite → sign up → log out → log in.

### T9 — Remove the passcode; user-based test helpers
Backend and shared only. Safe now because T8 removed the frontend's last use of the passcode.
- **Test helpers** (`test/helpers/server.ts`): `authenticate(app, { role?, email? })` creates an active user directly
  and signs in through `POST /auth/login`, returning cookies; add `createUserSession()` for making a second user.
  Move every existing route test off `/auth/claim` onto the new helper.
- **Delete** the `POST /auth/claim` route, `authClaimRequestSchema`, `authSessionResponseSchema` (unused after T8),
  and `AUTH_PASSCODE` from `env.ts`, `.env.example`, the vitest config, and docker-compose if present.
- **Every session has a user:** make `SessionDocument.userId` required; `requireSession` and `GET /auth/session`
  treat a session without a `userId` as signed out (401 / `authenticated: false`); drop the legacy branch in
  `revokeUserSessions`; make `meResponseSchema`'s `user` non-null when `authenticated` is true. Any old passcode
  session simply stops working; sign in again with email and password.
**Done when:** `pnpm typecheck` and `pnpm test` green; grep of the code (not docs) for `AUTH_PASSCODE`,
`/auth/claim`, and `?pass=` finds nothing.

### T10 — Per-user data scoping and the isolation suite (the largest task; do it service by service)
Add `userId: ObjectId` to `BucketDocument`, `TodoDocument`, `RecipeDocument`, `MealPlanEntryDocument` and **thread
`userId` through every service function and query** (`request.userId` is always set now, from T9). Known spots that
will bite:
- `todos/service.ts`: `priorityOrder: await todosCollection().countDocuments()` and `purgeExpiredCompletedTodos`
  and `listTodos` and `reorderTodos` all assume one global list → scope by `userId`.
- `meal-plans/service.ts`: generation does `countDocuments()` for next priority, finds/deletes "existing meal
  tasks" by bucket, and creates the Groceries bucket (`findOne` by name/type) → all per-user; the Groceries bucket
  is auto-created per user and marked `system: "groceries"`. Backend and frontend find it by that marker, never by
  name, so the user may rename, retype or archive it (generation unarchives it). A bucket the user made under the
  name Groceries is never taken over: the system bucket gets the next free name ("Groceries 2", ...). At most one
  per user (`userId_system_unique` index).
- `db/seed.ts` seeds sample recipes/plan globally, called from `src/index.ts` at boot → remove the boot call and
  seed **per user at signup activation** (`activateSignup` in `users/service.ts`). `create-admin` (T7) must seed the
  new admin the same way, since admins don't go through signup.
- **ObjectId route params** (`PATCH /todos/:id`, etc.): the query must include `userId`, and a doc owned by someone
  else returns **404, not 403** (no existence leak).
- **References in request bodies** (a todo's `bucketId`, a plan entry's `recipeId`) are checked with `userOwns` in
  `db/collections.ts` before they are stored; another user's id is a 404. Bucket names are unique per user
  (case-insensitive) through the `userId_name_ci_unique` index.
- Indexes: prefix existing indexes with `userId` (e.g. `{ userId: 1, priorityOrder: 1 }`).
- Shared response mappers must not leak `userId` to the client.
- **Isolation suite** `test/isolation.test.ts`, using T9's `createUserSession()`: for every protected endpoint
  (list/create/update/delete/reorder/generate), user B can neither read nor mutate user A's records (expect empty
  lists and 404s).
- **Reset the database when this lands**, locally and anywhere deployed: older docs (including the old boot-time
  sample seed) have no `userId`, so they would sit invisible forever. Drop the database, start the new backend, then
  re-run `pnpm create-admin`, which now seeds your sample recipes.
**Done when:** the isolation suite passes for every endpoint; `pnpm typecheck` and `pnpm test` green. From here on
`SIGNUP_ENABLED` may be turned on.

### T11 — Cleanup, docs, and config
Before the first production deploy, follow the roadmap's Deployment topology (decided: custom domain on
`example.com`, app and API on two subdomains) and set `FRONTEND_ORIGIN` and `VITE_API_URL` accordingly. Do not
deploy on the default `*.vercel.app` / `*.up.railway.app` hosts: login would appear to work and then fail on every
request.
Remove remaining `AUTH_PASSCODE` mentions from docs (README); document `SIGNUP_ENABLED` and the
create-admin/reset-password commands in the README; update `docs/specs/implementation-plan.md` references to the
old pass-link flow; note the change in the roadmap's Phase 1 status. Turn `SIGNUP_ENABLED` on in the deployed
environment.
**Done when:** grep for `AUTH_PASSCODE`, `/auth/claim`, and `?pass=` finds only changelog mentions.

### Deferred to Phase 2 (don't build now)
Playwright e2e of invite → signup → use, axe audit, self-service password reset/change, email verification,
account deletion. Self-service reset needs an email provider and is intentionally out of scope for v1; the admin
`reset-password` script (T7) covers it until then.

## Sequence

Do the tasks in number order, **T1 → T2 → … → T11**, one at a time. Each one lands on its own with `pnpm typecheck`
and `pnpm test` green, and the app stays usable locally after every task.

Why this order: T8 moves the frontend to email + password before T9 deletes the passcode, so you can always sign in
and T9 doesn't break the frontend build. T9 runs before T10 so every session already belongs to a user and the
isolation suite is written with the user-based test helpers.

Two rules that span tasks:
- Never enable `SIGNUP_ENABLED` anywhere deployed before T10's isolation suite passes (locally, for T8's manual
  testing, is fine).
- Reset the database when T10 lands (see T10). There is no real data to keep, so there is no migration script.

## Phase 1 definition of done

- [x] Admin creates an invite link; link works exactly once; used/expired/revoked links show distinct screens.
- [x] Concurrent use of one invite creates one account, and an interrupted signup recovers without leaving a usable
      unspent-invite account or a spent invite with no account (tests for each interleaving).
- [x] Invite tokens never appear in any URL a server sees (fragment link, POST bodies) or in logs (test).
- [x] Two users cannot see or touch each other's data on any endpoint (isolation suite).
- [x] Login errors don't reveal whether an email exists; login/signup are rate-limited.
- [x] Passwords hashed with argon2id; invite tokens stored only as hashes.
- [x] `AUTH_PASSCODE` and `/auth/claim` are gone.
- [x] The database was reset when T10 landed and your admin re-created (confirm before checking off).
- [x] `SIGNUP_ENABLED` stays false until the isolation suite is green.
- [x] `pnpm typecheck` and `pnpm test` green; no `.env` values in git.
- [ ] Deployed on the two `example.com` subdomains (not the default hosts), with `SIGNUP_ENABLED` on there.
