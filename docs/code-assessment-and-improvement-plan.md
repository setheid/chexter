# Code Assessment & Improvement Plan

_Date: 2026-07-01 · Scope: full monorepo (`apps/backend`, `apps/frontend`, `packages/shared`)_

## 1. Overall assessment

The codebase is in good shape for its size. The monorepo layout (frontend / backend / shared
contracts) is the right architecture: Zod schemas in `packages/shared` are the single source of
truth for the API contract, and the shopping-list aggregation algorithm lives in `shared` so the
backend's Generate action and the frontend's live preview run the exact same math. Both apps have
meaningful test suites (48 backend, 19 frontend tests) and typecheck cleanly.

The problems are almost all **repetition and layering**, not correctness:

### Backend findings

| # | Finding | Severity |
|---|---------|----------|
| B1 | `requireSession` helper is copy-pasted into 4 route files, and every handler repeats the `if (!session) return` guard (~20 occurrences). | High (DRY) |
| B2 | Mongo document → API DTO mapping for todos is duplicated 4× (list, create, patch, reorder) and a 5th time in the meal-plan service; bucket mapping duplicated 3×. Any schema change must be made in many places. | High (DRY) |
| B3 | Route handlers talk to Mongo collections directly — HTTP concerns, business rules, and persistence are interleaved. Swapping the datastore (or Fastify) means rewriting every route. Only `meal-plans` has a service layer. | High (layering) |
| B4 | `request.params as { id: string }` is unvalidated; a malformed id makes `new ObjectId(...)` throw → unhandled 500 instead of a 400. Applies to every `/:id` route. | Medium (robustness) |
| B5 | No global Fastify error handler: unexpected errors return Fastify's default payload and are easy to leak details through. | Medium |
| B6 | `POST /todos/reorder` issues one `updateOne` per todo in a `Promise.all`; a `bulkWrite` is one round trip. | Low (perf) |
| B7 | `hasDuplicateBucketName` loads **all** buckets into memory to compare lowercased names. A `findOne` with a case-insensitive collation does this in the DB. | Low (perf) |
| B8 | `session.ts` has `sameSite: isProduction ? "lax" : "lax"` (both branches identical), and the cookie options object is duplicated between set and clear. | Low |
| B9 | `seed.ts` inserts each recipe then immediately updates it to backfill `recipeId` on ingredients; allocating the `ObjectId` up front (as `recipes/routes.ts` already does) removes the second write. | Low |
| B10 | The "Groceries" bucket name/type/color are hard-coded in the backend service **and** re-hard-coded in the frontend (`ShoppingListPanel`). If one changes, list rendering silently breaks. | Medium (single source of truth) |

### Frontend findings

| # | Finding | Severity |
|---|---------|----------|
| F1 | `App.tsx` (~500 lines) is a god component: auth lifecycle, all data fetching, 15+ handlers, composer form state, and derived selectors all live there. Hard to test, hard to change. | High |
| F2 | The composer's form fields (`title`, `notes`, `selectedBucketId`, `dueDate`, focus ref) are App-level state but only ever used by `TodoComposer` — classic state hoisted too high. | High |
| F3 | `lib/api.ts` `request()` has a dead `if (!parser…)` branch, and every `list*` function silently swallows schema-validation failures by returning empty data (`return { buckets: [] }`), hiding real bugs from the user and developer. | Medium |
| F4 | `formatDueLabel` is a pure function passed down as a prop through 3 board components; the `View` union type is duplicated in `App.tsx` and `Sidebar.tsx`; `presetColors` is an inline constant. | Medium (DRY) |
| F5 | Mutation handlers like `handleToggleComplete` / `handleToggleFlag` have no error handling → failed requests become unhandled promise rejections with no user feedback. Others reuse `authError` as a general error banner (misleading name). | Medium |
| F6 | `React.SubmitEvent` is used where the conventional type is `React.FormEvent<HTMLFormElement>`. | Low |

### What is already good (kept as-is)

- Shared Zod contracts + inferred types; both sides validate at the boundary.
- The pure, well-documented `shopping-list.ts` aggregation module with unit-testable functions.
- Fastify module registration per feature with prefixes; env validated with Zod at boot.
- Test infrastructure (in-memory Mongo, real auth flow in route tests, Testing Library).

## 2. Target architecture

```
packages/shared        # contracts, pure domain logic, cross-app constants
apps/backend
  src/lib              # http helpers (parse, errors), infrastructure-agnostic
  src/modules/<feature>
    routes.ts          # HTTP only: validate → call service → status code
    service.ts         # business rules + persistence (all Mongo access)
    mapper.ts          # Document → DTO in exactly one place
apps/frontend
  src/lib              # api client, pure formatters/selectors, constants
  src/hooks            # useAuth / useTodos / useMealPlanning (state + effects)
  src/components       # presentational; own their local form state
  src/App.tsx          # composition only
```

Rationale for tech-stack portability without over-engineering:

- **Backend**: routes never touch Mongo and services never touch Fastify. Changing the web
  framework rewrites only thin `routes.ts` files; changing the datastore rewrites only
  `service.ts`/`mapper.ts`. No DI container or repository interfaces — at this scale a clean
  module boundary gives the same decoupling with far less ceremony.
- **Frontend**: components render props; hooks own server state; `lib/api.ts` is the only place
  that knows about `fetch`. Swapping to a data library (React Query) or another transport later
  touches hooks/lib only.

## 3. Improvement plan (executed in this refactor)

### Shared
1. Add `GROCERIES_BUCKET` constant (name/type/color) + `isGroceriesBucket()` so backend and
   frontend agree on the special bucket (fixes B10).

### Backend
2. Add `modules/auth/require-session.ts` preHandler; register once per protected module via
   `app.addHook("preHandler", …)` — deletes 4 copies of `requireSession` and ~20 guards (B1).
3. Add `mapper.ts` per module (`mapTodo`, `mapBucket`, `mapRecipe`, `mapMealPlanEntry`) — one
   Document→DTO conversion each (B2).
4. Introduce `service.ts` for todos, buckets, and recipes (meal-plans already has one); move all
   collection access out of routes. Services return DTOs or `null` (routes translate to 404) (B3).
5. `lib/http.ts`: add `parseObjectId()` → 400 on malformed ids (B4); add a global
   `app.setErrorHandler` returning a safe JSON 500 (B5).
6. `reorderTodos` uses a single `bulkWrite` (B6).
7. Duplicate-name check becomes a collation-based `findOne` (B7).
8. Fix the `sameSite` ternary and share the cookie options (B8); allocate seed recipe ids up
   front (B9).

### Frontend
9. Extract `hooks/useAuth.ts` (bootstrap/claim/logout), `hooks/useTodos.ts` (todos + buckets and
   their derived groupings — coupled because bucket deletion cascades), and
   `hooks/useMealPlanning.ts` (recipes + plan entries; takes a callback to refresh groceries after
   Generate). `App.tsx` becomes composition + layout (F1).
10. `TodoComposer` owns its form state and submits a typed payload upward (F2).
11. `lib/api.ts`: single strict `request()` helper; every response parsed with its schema; no
    silent empty fallbacks; dead code removed (F3).
12. Move `formatDueLabel` to `lib/format.ts` and import it where used (drop the prop), move the
    `View` type to `lib/views.ts`, `presetColors` to `lib/constants.ts`,
    `startOfWeekIso` to `lib/date.ts` (F4).
13. One error banner: hooks report failures through a shared `onError`; all mutation handlers
    catch and surface errors (F5). Use `React.FormEvent<HTMLFormElement>` (F6).

### Explicitly out of scope (noted, not done — avoid over-engineering)
- Repository interfaces / dependency injection; a service-module boundary is enough at this scale.
- React Query or global state libraries; the app has one screen and four collections.
- Unit-aware quantity reconciliation (oz ↔ lbs) — PRD marks this v2.
- Multi-user auth; the shared-passcode model is a product decision.
- ESLint/Prettier setup — worthwhile, but a tooling decision to make separately from this refactor
  (`lint` currently aliases `typecheck`).

## 4. Verification

- `pnpm typecheck` — all three workspaces clean.
- `pnpm test` — backend suite (48 tests, in-memory Mongo, real auth) and frontend suite (19
  tests) pass unchanged: the refactor preserved every route contract and component behavior the
  tests pin down.
