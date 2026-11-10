## Plan: PRD-Driven UX + Feature Upgrade

Ship a PRD-aligned upgrade in sequenced phases: first correct the Priorities/Buckets task model (prioritizing, modal create flow, bucket-in-modal creation, archive-ready buckets), then add Meal Planning (recipes, weekly planning with day assignment, shopping list generation), and finally deliver deferred recurrence automation. This ordering minimizes schema churn risk, keeps UX wins visible early, and gives the coding agent explicit dependency boundaries.

**Steps**
1. Phase 0: Baseline and migration guardrails.
Define schema/versioning approach before feature work so existing todo records remain readable after introducing new fields.
Depends on: none.
Can run parallel with step 2 prep.

2. Phase 1: Core task model alignment for Priorities + Buckets.
Add missing task/bucket fields from PRD to shared contracts and backend documents, then update read/write routes and frontend state mappings.
Depends on 1.

3. Phase 1 details: Task fields.
Add task fields isFlagged, notes, source, recurrence (nullable, deferred behavior), and ensure create/update payloads support them.
Depends on 2.

4. Phase 1 details: Bucket fields.
Add bucket type and archivedAt, default type=general, archivedAt=null; update create/list/update contracts.
Depends on 2.

5. Phase 2: Priorities view behavior fix.
Change Priorities query and rendering to show only prioritized (`isFlagged`) tasks ordered by priorityOrder; preserve completed items in-session and drop them on full reload (confirmed decision).
Depends on 3.

6. Phase 2 details: Inline prioritize UX in Buckets.
Add prioritize/unprioritize control on bucket task rows/cards and optimistic mutation flow.
Depends on 5.
Can run parallel with step 7.

7. Phase 2 details: New to-do modal flow.
Replace inline composer behavior with modal open action, remove Capture quickly UI, allow creating a bucket directly in modal and selecting it immediately for task creation.
Depends on 4.
Can run parallel with step 6.

8. Phase 2 details: Task deletion and edit completeness.
Add explicit delete endpoint and wire delete/edit controls in bucket workflow per PRD bucket operations.
Depends on 3.
Can run parallel with steps 6-7.

9. Phase 3: Meal Planning data model and backend APIs.
Introduce Recipe, Ingredient, MealPlanEntry contracts and collections; implement recipe CRUD, weekly plan APIs with day assignment in v1 (confirmed decision), and shopping list generation endpoint.
Depends on 3-4.

10. Phase 3 details: Shopping list generation engine.
Implement ingredient normalization + merge by ingredient name (v1), scaling by servingsPlanned/recipe.servings, parseable storeQuantity proportional scaling, non-parseable quantity round-up behavior, and creation/upsert of manual task records in groceries bucket with source=mealPlan.
Depends on 9.

11. Phase 3 details: Meal Planning frontend.
Add Recipes and Weekly Plan surfaces, day-assignment interactions, preview of pending generated list before commit, and deliberate Generate action to create/update grocery tasks.
Depends on 9-10.

12. Phase 4: Recurring tasks automation (deferred).
Implement completion hook: when completing a task with recurrence rule, create next occurrence as a new task preserving bucketId/title/isFlagged/recurrence and advancing dueDate; keep completed instance immutable for history.
Depends on 3 and completion-flow stability from phase 2.

13. Phase 5: QA, hardening, and rollout.
Add tests for new route contracts and core UX flows, execute end-to-end smoke checks across auth, bucket workflows, Priorities behavior, meal planning generation, and recurrence generation.
Depends on all prior phases.

**Relevant files**
- /Users/sethmoore/Code/todo-app/packages/shared/src/todos.ts — expand Task contracts and request schemas for isFlagged, notes, source, recurrence.
- /Users/sethmoore/Code/todo-app/packages/shared/src/buckets.ts — add type and archivedAt; support archive/unarchive payloads.
- /Users/sethmoore/Code/todo-app/packages/shared/src/index.ts — export new meal/recipe schemas.
- /Users/sethmoore/Code/todo-app/packages/shared/src/recipes.ts — new Recipe/Ingredient schemas and API payloads.
- /Users/sethmoore/Code/todo-app/packages/shared/src/meal-plans.ts — new MealPlanEntry schemas and generation request/response contracts.
- /Users/sethmoore/Code/todo-app/apps/backend/src/db/collections.ts — extend TodoDocument/BucketDocument and register recipe/meal plan collections.
- /Users/sethmoore/Code/todo-app/apps/backend/src/modules/todos/routes.ts — add prioritized-task filtering, notes/source/recurrence updates, delete route, recurrence completion hook integration.
- /Users/sethmoore/Code/todo-app/apps/backend/src/modules/buckets/routes.ts — archive/unarchive operations and type handling.
- /Users/sethmoore/Code/todo-app/apps/backend/src/modules/recipes/routes.ts — new recipe CRUD module.
- /Users/sethmoore/Code/todo-app/apps/backend/src/modules/meal-plans/routes.ts — new weekly plan + generate shopping list module.
- /Users/sethmoore/Code/todo-app/apps/backend/src/modules/meal-plans/service.ts — ingredient scaling/merge/grocery-task creation logic.
- /Users/sethmoore/Code/todo-app/apps/backend/src/app.ts — register new modules.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/App.tsx — route/view orchestration, modal state, meal-planning navigation, mutation handlers.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/lib/api.ts — typed client additions for prioritizing, archive, recipes, meal plans, generation endpoint.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/components/TodoComposer.tsx — remove capture quickly usage path or replace with modal trigger shell.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/components/BucketsBoard.tsx — inline prioritize/edit/delete actions and updated task rendering.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/components/PrioritiesBoard.tsx — prioritized-only Priorities rendering and reorder behavior.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/components/RecipeLibrary.tsx — new recipe CRUD UI.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/components/MealPlanBoard.tsx — new day-assignment weekly planner.
- /Users/sethmoore/Code/todo-app/apps/frontend/src/components/ShoppingPreview.tsx — pending generated list review prior to commit.
- /Users/sethmoore/Code/todo-app/docs/specs/implementation-plan-prd-upgrade.md — new implementation artifact for coding execution.

**Verification**
1. Contract/type verification.
Run workspace typecheck and ensure frontend/backend compile against updated shared schemas.

2. Task model regression checks.
Create, edit, prioritize/unprioritize, reorder prioritized tasks, complete tasks, delete tasks, and refresh to verify expected persistence and Priorities filtering.

3. Priorities completed visibility behavior.
Complete prioritized task on Priorities; verify strikethrough remains during session and item disappears after reload.

4. Modal create flow checks.
Open New to-do modal from primary entry point; create new bucket inline; save task into new bucket; verify both entities and selection state.

5. Bucket archive checks.
Archive/unarchive bucket and verify archived buckets are hidden from active navigation and preserved in storage.

6. Meal planning API checks.
Recipe CRUD works; weekly day-assignment entries persist by week; generate endpoint creates or increments grocery tasks with source marker.

7. Shopping generation correctness.
Validate scaling math for parseable storeQuantity, round-up for non-parseable quantities, and ingredient merge behavior for duplicate names.

8. Recurrence behavior checks (deferred phase when implemented).
Complete recurring task and verify new next-occurrence row is created with advanced dueDate while completed instance remains in history.

9. End-to-end smoke.
Authenticate, create bucket/task via modal, prioritize/reorder on Priorities, run meal-plan generation, then refresh and verify all persisted outcomes.

**Decisions**
- Included scope: Priorities/Buckets UX corrections, modal new-to-do with inline bucket creation, meal planning with day assignment in v1, shopping-list generation, archive support, and deferred recurrence automation in a follow-up phase.
- Explicitly deferred from first wave: recurrence auto-generation implementation (planned after meal planning delivery).
- Priorities completed-item behavior: keep visible in-session, remove on next load.
- Meal planning structure: day-assignment supported in v1 rather than flat list-only.

**Further Considerations**
1. Migration strategy recommendation.
Option A: lazy defaults on read/write for new fields. Option B: one-time migration script. Recommended: lazy defaults first, migration script only if query performance or analytics need strict normalization.
2. Grocery bucket ownership recommendation.
Option A: auto-create one default groceries bucket per user and reuse. Option B: allow user-selected target bucket each generation. Recommended: Option A for v1 simplicity.
3. Merge strictness recommendation.
Option A: case-insensitive name-only merge in v1. Option B: include unit matching in v1. Recommended: Option A now, unit-aware merge in v2.

## Dev paused for bug fixes:
Next logical plan-aligned steps:

1. Tighten generation math around mixed units and packaging edge cases from the PRD.
2. Add route-level tests for recipe CRUD, meal-plan CRUD, and generation correctness.
3. Add frontend interaction tests for recipe creation, day assignment, and generate flow.

## Resumed — completed 2026-06-30:
All three paused steps are done.

1. **Generation math hardened.** `apps/backend/src/modules/meal-plans/service.ts` was refactored so packaging round-up is deferred until after aggregation. Packaged units (bag, box, can, …) now keep a fractional `numeric` through scaling/merging and only `Math.ceil` at render time, so an ingredient split across recipes (e.g. half a bag + half a bag) totals one package instead of two. Mismatched units fall back to a concatenated display string ("8 oz + 1 lbs") since unit-aware reconciliation remains a v2 concern per the PRD. The pure helpers (`scaleStoreQuantity`, `mergeScaledQuantities`, `renderQuantity`, `aggregateShoppingList`) are now exported for direct testing.
2. **Backend route tests added** (vitest + mongodb-memory-server): `apps/backend/test/recipes.routes.test.ts`, `meal-plans.routes.test.ts`, and pure-math `generation.test.ts` — 37 tests. Covers recipe + meal-plan CRUD (incl. auth and 404 paths), generation scaling, cross-recipe merge, the packaging non-over-count case, and idempotent regeneration. Shared harness in `test/helpers/server.ts`.
3. **Frontend interaction tests added** (vitest + Testing Library + jsdom): `apps/frontend/test/RecipeLibrary.test.tsx` and `MealPlanBoard.test.tsx` — 8 tests covering recipe creation payloads/validation, day assignment, and the generate-button flow.

Run with `pnpm -r test` (or per package). `pnpm test` requires the `allowBuilds: mongodb-memory-server: false` entry in `pnpm-workspace.yaml` so the ignored-build-script gate doesn't fail the run; the mongod binary downloads lazily on first test run.

Remaining deferred (unchanged): Phase 4 recurrence automation (step 12) and broader Phase 5 e2e smoke (step 13).