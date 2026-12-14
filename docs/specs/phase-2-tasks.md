# Phase 2 Task Breakdown — Accessibility (WCAG 2.2 AA) + e2e harness

**Status:** done 2026-11-18. Written 2026-11-16 and reorganized the same day into nine tasks in five batches, one PR
per task; T10 was added after the close-out. Batch 1 (T1, T2) merged 2026-11-16; T3, T4 and T5 merged 2026-11-17; T6, T7 and T8 merged 2026-11-18; T9
(this close-out) 2026-11-18. The axe scan is strict, and every item under Findings is closed below with the task that
fixed it. T9 left one definition-of-done item unmet (keyboard-only specs for some flows); T10, added after the
close-out, meets it, so every item is now ticked.
Parent: [v2-roadmap.md](v2-roadmap.md) (Phase 2). Phase 1 is deployed and in use. Written so it can be picked up
with no prior conversation context.

**Goal:** make the app fully keyboard-drivable and axe-clean on every view and modal, and put a Playwright + axe
harness and a GitHub Actions pipeline in place so no later phase can regress it. After this phase every PR runs
typecheck, lint, unit tests, a build, the e2e suite and an accessibility gate.

**Decisions already made (don't re-litigate):**

- **No manual audit.** The roadmap's "axe DevTools + keyboard-only + VoiceOver walkthrough" is replaced by
  programmatic checks only (decided 2026-11-16): axe-core run from Playwright against every view and modal state
  on desktop and mobile, `eslint-plugin-jsx-a11y` on the source, a contrast script over the CSS tokens, and
  Playwright specs that drive every flow with the keyboard alone. Those checks *are* the findings log, and the
  fix tasks close them. Nothing in this phase waits on a human reporting an issue.
- **Keep the existing stack.** No router, no CSS framework, no DnD library, no component library. The fixes are
  semantic HTML, ARIA where HTML has no equivalent, and small shared components.
- **Native `<dialog>` for modals** (focus trap, Esc, `aria-modal`, inert background and focus return come from the
  browser). React 19 renders it fine.
- **Keep `window.confirm`** for the two destructive confirmations (delete bucket, revoke invite). It is already
  keyboard- and screen-reader-accessible; a custom confirm dialog is not in scope. **Since replaced (2026-12-14, UX
  polish):** both now ask in `components/ConfirmDialog.tsx`, built on `Dialog`, which the app can style and a browser
  can't silence. Focus starts on Cancel; the revoke stays open, busy, until it and the list's refresh are done.
- **e2e runs against the production topology:** one backend process serving the built frontend (`--serve-frontend`),
  as Railway runs it, not the Vite dev server.
- **Colors may change.** The palette (`--muted`, `--danger`, white text on bucket pills) fails contrast and will be
  adjusted; the visual style otherwise stays.

**Rule for every task:** never read, print, or commit `.env` values. See `apps/backend/.env.example` for variable
names only.

## What exists today (read before starting)

- Frontend: React 19 + Vite, one page, no router. [App.tsx](../../apps/frontend/src/App.tsx) switches between
  `priorities | bucket | due-date | meal-planning | invites` views by state, and renders `/signup` by pathname.
  Layout is [Sidebar.tsx](../../apps/frontend/src/components/Sidebar.tsx) (an `<aside>` with the `<h1>`, a `<nav>` of
  view buttons, the bucket list, and the inline new-bucket form) beside a `<main>` that holds
  [DeskHeader.tsx](../../apps/frontend/src/components/DeskHeader.tsx) (`<h2>` page title) and the active board. At
  `max-width: 1100px` the sidebar stacks above the content; `720px` is the phone breakpoint.
- One stylesheet: [styles.css](../../apps/frontend/src/styles.css) (1533 lines). Tokens are in `:root`
  (`--ink`, `--paper`, `--cream`, `--line`, `--muted`, `--accent`, `--danger`). **There is no `:focus`,
  `:focus-visible`, `outline`, `transition` or `prefers-reduced-motion` rule anywhere**, so focus is whatever the
  browser default is and nothing animates.
- Modals: four, all `div.modal-backdrop > .composer-modal` with a click-outside close and no `role`, no focus trap,
  no focus return. [TodoComposer.tsx](../../apps/frontend/src/components/TodoComposer.tsx) (inline, Esc via a
  window listener), [RecipeLibrary.tsx](../../apps/frontend/src/components/RecipeLibrary.tsx) (viewer and editor,
  via `createPortal`), [MealPlanBoard.tsx](../../apps/frontend/src/components/MealPlanBoard.tsx) (recipe picker,
  via `createPortal`). Only the composer has an accessible name on its close button.
- Reordering: [PrioritiesBoard.tsx](../../apps/frontend/src/components/PrioritiesBoard.tsx) uses HTML5
  `draggable` on each `<article>`; `useTodos` exposes `startDrag(id)` and `dropOnTodo(targetId)`, which splice the
  list and `POST /api/todos/reorder` with `{ orderedIds }`. **Mouse only**, and HTML5 drag does not work on touch,
  so phones cannot reorder either. The "⋮⋮" grip is a plain `div`.
- Forms: [FormField.tsx](../../apps/frontend/src/components/FormField.tsx) (label + `aria-describedby` hint/error)
  and [useFormErrors.ts](../../apps/frontend/src/hooks/useFormErrors.ts) (moves focus to the first error) exist and
  are used by the login and signup pages. The older forms don't use them: the recipe editor's ingredient and step
  rows, the sidebar bucket-name input, and the composer's inputs are placeholder-labeled or wrapped in a `<label>`
  that has no `htmlFor`.
- Live regions: the invites panel has `role="status"` for "Copied" and `role="alert"` for errors; the signup page
  has one `role="status"`. The global error banner, the "Saving new priority order…" banner, shopping-list
  generation and bucket creation announce nothing.
- Tests: frontend vitest + Testing Library + jsdom ([vitest.config.ts](../../apps/frontend/vitest.config.ts),
  `test/**/*.test.tsx`); backend vitest + `mongodb-memory-server` with
  [test/helpers/server.ts](../../apps/backend/test/helpers/server.ts). **No e2e, no ESLint, no Prettier, no
  CI**: `lint` is an alias for `typecheck` in both packages, and there is no `.github/` directory. The remote is
  GitHub (`setheid/todo-app`), so Actions is available.
- Backend facts the harness depends on: every API route is under `/api`; `/health` returns `{ ok: true }`; the
  server serves `apps/frontend/dist` when started with `--serve-frontend` and refuses to start if the build is
  missing; non-GET requests must carry an `Origin` equal to `FRONTEND_ORIGIN`; `SIGNUP_ENABLED=true` turns on
  `POST /api/auth/signup` and `/api/invites`; login, signup, invite-status and invite creation are rate limited at
  **10 per minute per IP**; `NODE_ENV=production` marks the cookie `Secure`, which WebKit drops on plain `http`.
  Admin bootstrap is `src/cli/create-admin.ts` (interactive); `users/service.ts` exports `createAdminUser`.
- Scripts: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm -r test`. Node 24, pnpm 11.
  `pnpm-workspace.yaml` has an `allowBuilds` list; any new package with a postinstall (Playwright does not need
  one, its browsers are installed by `playwright install`) must be added there.

## Findings from the programmatic survey (2026-11-16)

Found by reading the source and computing contrast from the tokens. The axe run in T3 added to this list; each
fix task named the items it closed. This list is the audit. Closed out in T9: every item ends with the task that
fixed it.

**Contrast (SC 1.4.3), computed.** All fixed in T3: `--muted` is now #6f6252 (4.91 on the page background, 5.58 on
`--cream`, 5.92 on white), `--danger` #c62434 (5.57 on `--paper`), and bucket pills use `--ink`. The table shows the
values before the fix.

| Text | On | Ratio | Needs |
|---|---|---|---|
| `--muted` #8f8171 (eyebrows, hints, `.muted`, drag grip, remove buttons) | `--paper` / white / `--cream` / page bg #efe9df | 3.72 / 3.79 / 3.57 / 3.14 | 4.5 |
| white (`.bucket-pill`) | orange #F97316 / green #22C55E / cyan #06B6D4 / rose #F43F5E / purple #A855F7 | 2.80 / 2.28 / 2.43 / 3.67 / 3.96 | 4.5 |
| `--danger` #e84855 as text (`.error-text`, `.field-error`, `.form-error`) | `--paper` | 3.76 | 4.5 |
| white on `--danger` | | 3.83 | 4.5 |
| `--ink` on `--accent` | | 11.32 | ok |
| `--ink` on each of the five bucket colors | | 4.61–8.00 | ok |

**Structure and names:** all fixed in T4. The auth pages render in a `<main>`; the hidden-text helper is the existing
`.sr-only` (no second `.visually-hidden` class); the meal-chip buttons name their recipe and slot ("Fewer servings
of Soup on Monday Dinner", "Remove Soup from Monday Dinner"), since a week can plan the same recipe twice; the Bucket
view's count got the same "tasks" unit as the sidebar's; and focus moves to the page title on every view change, by
mouse too. A script can't reliably tell a keyboard activation from a screen reader's, and after a click the moved
focus shows no ring.

- No skip link; the sidebar (nav + bucket list + form) precedes `<main>` in DOM order on every view. **Fixed in T4.**
- `document.title` is always "Todo App"; it never reflects the view or page (SC 2.4.2). **Fixed in T4.**
- Active view button has only a CSS class (`.active`); no `aria-current`. Same for the selected bucket row. **Fixed
  in T4.**
- Nav icons are literal emoji/text glyphs inside the button (`⚑`, `◷`, `🍳`, `✉`, `✓`, `⋮⋮`, `×`, `＋`, `−`, `+`),
  so screen readers announce "black flag Priorities", and several buttons have *only* a glyph as their name
  (`.add-slot-button` "＋", `.stepper-btn` "−"/"+", the recipe viewer/editor and meal-picker close buttons).
  **Fixed in T4** (T2 had given the glyph-only buttons stopgap `aria-label`s).
- Bucket rows in the sidebar expose a bare count ("3") with no unit; the Priorities rank number is a bare `div`.
  **Fixed in T4.**
- Color swatch buttons are named by hex (`Select #F97316`) and carry no selected state. **Fixed in T4** (names and
  `aria-pressed`); T7 added the ✓ and the `<fieldset>`.
- `.sidebar-bucket-dot`, `.meal-chip-stripe`, `.swatch-dot` are decorative `span`s with no `aria-hidden` (harmless
  but noisy); the `.check-box` fake checkbox in the shopping list is a `span` inside a button that has
  `aria-pressed`, while the ingredient rows use a `role="checkbox"` button. Two patterns for one control.
  **Fixed in T4** (`aria-hidden` on the decorative spans) **and T7** (both toggles are real checkboxes).

**Keyboard:**

- Priorities reorder has no keyboard or touch path (see above). **Fixed in T6.**
- Modals: no focus trap, no focus return, Tab leaves the dialog into the page behind it; the recipe viewer, recipe
  editor and meal picker do not close on Esc. **Fixed in T5.**
- Sidebar bucket form: `autoFocus` on open is right, but Cancel/Save return focus nowhere (the "+ New bucket"
  button has unmounted). **Fixed in T5.**
- No visible focus style is defined, so focus visibility depends on the browser default, which the heavy borders
  (2.5px `--line`) make hard to see on buttons. **Fixed in T3.**

**Forms:**

- Recipe editor: ingredient name/quantity/store-quantity/best-store inputs and step textareas have placeholders
  only (placeholders are not labels, and they vanish on input). The `<label className="field-stack">` wrappers
  around "Serves" wrap two buttons and a span, not an input, so the label labels nothing. **Fixed in T7.**
- Sidebar "Bucket name" input: placeholder only. Composer inputs: wrapped in `<label>` (acceptable), but the
  hint/error pattern of `FormField` is not used and there are no error states at all (the submit button is
  simply disabled while the title is empty, which gives no explanation). **Fixed in T7.**
- Servings steppers show the value in a `span` that is not associated with the buttons and does not announce
  changes. **Fixed in T7.**

**Status and motion:**

- "Saving new priority order…" and the global error banner are plain `<p>`s, not live regions; shopping-list
  generation, bucket creation, task creation and recipe save/delete give no announcement. **Fixed in T8** (the
  saving banner itself was replaced in T6 by a silent "Saving…" note, with the result announced).
- Completed todos are distinguished by the `.completed` class (styling) and the checkbox state. Fine as long as the
  checkbox is the control; confirm the class doesn't carry meaning the checkbox doesn't. **Confirmed in T8**: the
  title is struck through.
- No `prefers-reduced-motion` rule, but also no animation today. Add the rule anyway so Phase 8's polish sweep
  (skeleton loaders, toasts) lands inside it. **Fixed in T3.**

**From the lint run (T2, 2026-11-16).** jsx-a11y strict found the items above plus nothing new; these are the
stopgaps T2 left for later tasks:

- **T5:** the four modal backdrops are `role="presentation"` and close through `closeOnBackdropClick`
  (`apps/frontend/src/lib/backdrop.ts`), which only reacts to clicks on the backdrop itself. Delete the helper when
  every modal is `Dialog`. **Done in T5**: the helper and its test are gone, and `Dialog` keeps the same rule (a
  click must start and end on the backdrop).
- **T6:** `eslint.config.mjs` lets `<article>` carry `onDragStart`/`onDragOver`/`onDrop` (the rule's own per-element
  option, not a disable), because the Priorities card is a mouse drag-and-drop target. That stays after T6, since
  drag stays as a mouse shortcut, but the comment there names the Move up/down buttons as the accessible path, so
  they must exist. **Done in T6**: they do.
- **T7:** the recipe editor's "Serves" was a `<label>` around two buttons; it is now a `role="group"` labelled by
  its text. **Done in T7**: the value is an `<output>`.

**From the axe run (T3, 2026-11-17).** `e2e/a11y/views.spec.ts` scans 24 states on both projects. Axe found
less than the survey above, because it accepts any text as a name (a "×" button passes `button-name`) and a
placeholder as an input's label. Those survey items stay with their tasks and are checked by those tasks' unit tests,
not by axe. What axe found:

- `color-contrast`, every state: the `--muted`, `--danger` and white-on-bucket-color pairs in the table above, plus
  two that came from `opacity`: completed todo cards (`opacity: 0.72` took their meta text to 2.85:1) and the
  shopping list's left-out meals and ignored items (`opacity: 0.5`). **Fixed in T3:** completed cards and left-out
  rows are dimmed with the `--cream` background and `--muted` text instead, and ignored items are also struck through.
- Targets under 24×24 (the size check, not axe): the meal-chip steppers (18px) and the pending-list check boxes
  (21px). **Fixed in T3.** The recipe editor's steppers were already larger, because `.composer-grid button` pads them.
- `landmark-one-main` and `region` on the sign-in page, all six signup screens and "already signed in": they render
  outside the app shell, with no `<main>`. **Fixed in T4.**
- `region` on the recipe viewer, recipe editor and meal picker: portaled to `<body>`, outside every landmark. Axe
  counts a `<dialog>` as a region, so the shared `Dialog` clears these. **Fixed in T5**; the known-violations list
  is empty from then on. (The composer renders inside `<main>`,
  so it has no entry.) **T9** deleted the empty list, so the scan is strict.
- Nothing for T6, T7 or T8. Their checks are their own unit and e2e specs.

**From the dialog work (T5, 2026-11-17).**

- **T6:** WebKit's Tab, like Safari's by default, stops only on text fields and skips buttons and links. Option+Tab
  stops on everything. `e2e/fixtures.ts` exports `tabKey(page, { shift })`, which returns `Alt+Tab` on WebKit. The
  reorder spec's "Tab and Enter only" must use it, or `mobile-webkit` never reaches the Move buttons. **Done in T6**
  (and the T7 forms spec uses it too).
- **T7:** on phones the recipe editor's ingredient row (four inputs, Bulk, remove) is wider than the dialog and
  scrolls sideways inside it. Before T5 it spilled past the card's edge. T7 rebuilds those rows with labels, so it
  should also let them wrap. **Done in T7**: under 720px the name takes its own line and the rest wrap below it.
- Deleting a recipe from its viewer returns focus to its card, which the delete removed, so focus drops to `<body>`.
  **Fixed in T5**: `RecipeLibrary` moves focus to "+ New recipe" after a delete, and `dialogs.spec.ts` checks it.

**From the reorder work (T6, 2026-11-17).**

- Reordering is optimistic. `useTodos` keeps `todos` as what the server has saved and shows the unsaved order over
  it, so a failed save drops just that overlay: the board goes back to the last saved order and other changes made
  meanwhile stay. Saves go to the server one at a time (two at once could land out of order or interleave in the
  `bulkWrite`); moves made while one is in flight collapse into the latest order, sent next. Responses from a
  session that has since ended are ignored, and each session sends its own reorders, so a request left hanging by
  the last user can't hold up the next. A "Saving…" note in the board's hint line shows while an order is
  unsaved; it is always laid out, only hidden, so it never shifts the cards.
- A failed save also reloads, since the server may have saved it and only the response was lost. A successful save
  clears the error banner.
- A todo list or todo the server read before a reorder saved (a refresh from meal planning, a toggle's PATCH) can
  land after it. `useTodos` remembers each saved reorder and puts its order back over such a response, so the
  board can't jump back to the old order. On the server, `PATCH /todos/:id` now writes `priorityOrder` only when
  flagging assigns one, so an update racing a reorder no longer undoes it there either.
- `POST /todos/reorder` answers 204 with no body. The full list it used to return was ignored by the client, which
  can't trust it over changes made meanwhile.
- The reorder announcement goes out once the last queued save returns, not on the press, so a failed save is never
  announced as a move. It names every task moved in that run ("Moved A to position 3 of 5. Moved B to position 1
  of 5"). A failed save announces "Unable to save the new order", after any moves in the run that did save.
- After a press, the board keeps the pressed Move button until the save settles. If a failed save moves the card
  back and focus drops to `<body>` (or sits on the card's other Move button), it goes back to the pressed one.
- Sign-out clears the announcer, so one user's task titles don't linger for the next. `clear()` empties the
  region only if this caller sent the message there, so it can't cancel a message another caller sends while
  signing out.
- **T8:** `LiveAnnouncer` wraps all of `App` (the signed-out pages too), so every hook `App` calls can use
  `useAnnouncer()`. Its region carries `data-testid="announcer"`: there are now two `role="status"` regions on the
  Invites view (the panel's own "Copied" and the announcer), so e2e specs scope a `status` query to `main` or use
  the test id. The smoke spec does the former.
- The drag grip is hidden under `(pointer: coarse)`: HTML drag and drop doesn't work with touch, and the Move
  buttons are the path there.
- Where the build differs from the T6 plan: `moveTodo` returns a boolean (nothing used the index, and index 0 is
  falsy); the board keeps the pressed button element in one ref (it finds the partner through the shared parent),
  not a per-button ref map; and `useAnnouncer()` returns `{ announce, clear }`, where `clear` is for sign-out.
  `announce(text)` is unchanged for T8.
- **T8:** the reorder failure is already announced through `useAnnouncer` (the banner isn't a live region yet).
  When the banner becomes `role="alert"`, drop "Unable to save the new order" from that announcement (keep the
  saved moves) so it isn't read twice. **Done in T8.** A "Signed out" announcement is safe from `useTodos`' sign-out `clear()` as
  long as it isn't sent from `useTodos`.

**From the forms work (T7, 2026-11-18).**

- Every form control has a `<label>`. `FormField` gained `hideLabel` (an `.sr-only` label, for the recipe editor's
  ingredient columns and steps) and `fieldClassName` (`field-stack` for the app's small uppercase labels), plus two
  siblings, `TextAreaField` and `SelectField`. The bucket color swatches are one `BucketColorField`, a
  `<fieldset><legend>Color</legend>` shared by the sidebar and the composer's builder; the pressed swatch shows a ✓.
- A required field carries `required` and a visible "(required)" in its label, `aria-hidden` so the name stays the
  label alone and a screen reader says "required" once, from the attribute. Testing Library's `getByLabelText`
  reads the label's whole text, hidden part included, so unit tests find these fields by role and name, or by a
  `/^Password/` prefix (a password input has no role). Playwright's `getByLabel` matches a substring and is unaffected.
- Submit buttons are no longer disabled while a required field is empty. Submitting shows the error on the field
  ("Enter a task", "Enter a bucket name", "Enter a recipe name") and `useFormErrors` moves focus to it. They are
  disabled only while the request is in flight, when they show "Adding task…", "Creating bucket…", "Saving…",
  "Signing in…" or "Creating account…" and the form has `aria-busy="true"`. The composer's bucket builder can't be
  a `<form>` (it sits inside the composer's), so `aria-busy` is on its container.
- The recipe editor is a `<form>` now, so Enter in one of its text fields saves the recipe, as it does in every
  other form. Its first focus is the Recipe name field, not the heading. Adding an ingredient or step moves focus
  into the new row; removing one moves it to that list's add button, since the pressed button is gone.
- In the composer, Enter in the bucket builder's name field creates the bucket instead of submitting the task.
  The builder then closes, and focus goes to the Bucket select, which now shows the new bucket.
- The shopping list's two toggles are real `<input type="checkbox">`s inside a `<label>` (`appearance: none`, the
  check drawn with an SVG background). A meal's name is its whole row ("Chicken bake Mon · Dinner 6 serv"), and a
  pending line's name is the ingredient ("Chicken thighs").
- **T8:** each meal-chip stepper's value is an `<output>`, so the Weekly Plan has a polite `role="status"` region per
  planned meal, inside `main`. A spec that looks for the announcer by role on that view must use
  `getByTestId("announcer")`; a `main`-scoped `getByRole("status")` would match the steppers too.
- `useMealPlanning`'s `createRecipe` and `updateRecipe` catch their own errors and resolve, so the editor closed on
  a failed save and the draft was lost (the banner says why). **Fixed in T7**: they return `Recipe | null`, and
  `RecipeLibrary` closes the editor only when a recipe comes back, so a failed save keeps the draft.

**From the status work (T8, 2026-11-18).**

- Every failure lands in App's error banner (`ErrorBanner`, fed by `useErrorReport`), now a `role="alert"` that is
  always rendered and empty until a message goes in: a region inserted together with its text isn't read reliably.
  Each report is keyed, so a failure repeating the last one's text replaces the node and is read again rather than
  leaving the region unchanged. `InvitesPanel` reports through App's banner too (an `onError` prop) instead of
  keeping its own, so the page never has two alerts. Every success clears the banner, in both data hooks.
- Both data hooks drop a response that lands after sign-out: no state, no announcement (which may name a task or
  recipe), no error for the next user. `useMealPlanning` keeps a session token for this, as `useTodos` already did.
- Successes are announced from the hooks through `useAnnouncer`, short and past tense: in `useTodos`, "Bucket
  Errands created", "Task Buy stamps created", "Buy stamps completed" / "reopened", "Buy stamps flagged" /
  "unflagged"; in `useMealPlanning`, "Recipe Chicken bake saved" (new or edited) / "deleted", "Added Chicken bake to
  Monday Dinner", "Shopping list generated: 12 items in Groceries"; in `InvitesPanel`, "Invite link ready" and
  "Invite revoked". A failure is never announced as well: the alert reads it.
- Beyond the task's list, because the definition of done says every async result is announced: "Task Buy stamps
  deleted", "Bucket Errands deleted" and "Removed Chicken bake from Monday Dinner". Each one removes the control
  that was pressed, so nothing else tells a screen reader user it worked. Servings changes aren't announced: the
  stepper's `<output>` reads the new count.
- The shopping-list count is the generated list's items. Added to the task: `POST /api/meal-plans/generate-shopping-list`
  now returns only the tasks this run wrote (it used to return every meal-plan task in the bucket, other weeks'
  included) plus `bucketName`, the Groceries bucket's current name, since the user may have renamed it. The
  announcement goes out once the todos reload has finished. A meal is announced by its recipe's name as it is when
  the response lands, not when the request was sent.
- `useMealPlanning` clears its own announcement on sign-out, as `useTodos` does, since it names the user's recipes.
- The reorder failure is no longer announced, only alerted (the banner shows the server's message). Moves that
  saved earlier in the run are still announced.
- Not done: the "Saving new priority order…" banner the task names no longer exists. T6 replaced it with a
  " · Saving…" note on the Priorities hint, and the result is announced once the save returns. Making the note a
  status region as well would read two messages per move, so it stays silent.
- Color independence needed no change beyond the stylesheet's header note: `.completed` already strikes the title
  through, the selected swatch has a ✓ (T7), and invite statuses are words.

## How the work is batched

Nine tasks in five batches. **Every task is its own branch and its own PR**, sized so one review can hold the whole
change. Tasks in the same batch don't depend on each other and touch different files, so they run at the same time
on separate branches (two sessions, or two git worktrees). A batch starts only after every PR in the previous batch
has merged.

| Batch | Tasks (one PR each) | Needs |
|---|---|---|
| 1 — Tooling | **T1** Playwright harness + CI ∥ **T2** ESLint, Prettier, jsx-a11y | Phase 1 |
| 2 — Audit and structure | **T3** Axe audit, gate, and color tokens ∥ **T4** Landmarks, names, page titles | Batch 1 |
| 3 — Interaction | **T5** Shared `Dialog` ∥ **T6** Keyboard reorder + announcer | Batch 2 |
| 4 — Forms and status | **T7** Forms ∥ **T8** Async status announcements | T7 needs T5; T8 needs T6 |
| 5 — Close-out | **T9** Strict gate, docs, roadmap | Batch 4 |

**Where parallel tasks touch the same file, and who resolves it.** The rule is always the same: whichever PR merges
second rebases onto `main` and resolves. Known overlaps:

- Batch 1: both edit the root `package.json` scripts. T2's `pnpm lint` must pass over T1's new `e2e/` files and
  `playwright.config.ts` (or the reverse, if T1 merges second): run `pnpm format` and fix lint before merging.
- Batch 2: both edit `styles.css` (T3 changes tokens and adds focus/motion rules; T4 appends `.skip-link`). T3
  creates the known-violations list from whatever is on `main` when it merges. If T4 merged first, its rules never
  enter the list. If T3 merged first, T4 deletes its own entries.
- Batch 3: only `styles.css` (dialog styles vs. reorder buttons). Each task writes its own e2e spec file, so specs
  don't collide.
- Batch 4: only `styles.css`. T8 puts every announcement in the data hooks (`useTodos`, `useMealPlanning`) and
  `InvitesPanel`, not in the form components T7 is rewriting. Anything that belongs to a form (busy states, the
  selected-swatch mark) is in T7.

**Rules for every PR.** `pnpm typecheck`, `pnpm lint`, `pnpm test` and (from T1 on) `pnpm e2e` are green, and CI is
green (from T1 on). The known-violations list (from T3) only shrinks: a PR that adds a new axe violation fixes it in
that same PR. Keep the PR to the task. If something it finds belongs to a later task, write it under Findings with
that task's number.

## Batch 1 — Tooling

### T1 — Playwright harness and CI
Add `@playwright/test` as a root devDependency, `playwright.config.ts` at the root, specs in `e2e/`, and the GitHub
Actions workflow that runs everything.

**Harness**
- **Projects:** `desktop-chromium` (1280×800) and `mobile-webkit` (`devices["iPhone 14"]`, which puts the app under
  the 720px breakpoint). `workers: 1`, `fullyParallel: false`: specs share one admin account (below) and the
  Priorities order is global per user, so parallel specs would race.
- **Server:** a `webServer` entry that runs the built app the way production does:
  `node apps/backend/dist/index.js --serve-frontend` on port **3101** (not 3001, so a running dev backend doesn't
  collide), `url: http://localhost:3101/health`, `reuseExistingServer: !process.env.CI`. Environment passed from
  the config, not from `.env`: `NODE_ENV=test` (not `production`, or WebKit drops the `Secure` cookie on http),
  `PORT=3101`, `FRONTEND_ORIGIN=http://localhost:3101`, `MONGODB_URI` from `E2E_MONGODB_URI` with a
  `mongodb://127.0.0.1:27017` default, `MONGODB_DB_NAME=todo_app_e2e`, `COOKIE_SECRET` a fixed test string,
  `SIGNUP_ENABLED=true`, `TRUST_PROXY_HOPS=0`. Root scripts: `"e2e": "pnpm build && playwright test"` and
  `"e2e:ui": "playwright test --ui"`. Locally `pnpm mongo:up` is the database.
- **Seeding:** a backend script `apps/backend/scripts/e2e-seed.ts` (`pnpm --filter @todo-app/backend e2e:seed`,
  tsx, same `runScript` pattern as `create-admin`) that drops the e2e database, runs `ensureIndexes`, and calls
  `createAdminUser` with the fixed credentials `admin@example.com` / `correct horse battery staple`. It refuses to
  run unless `MONGODB_DB_NAME` ends in `_e2e`, so it can never wipe a real database. Playwright's `globalSetup`
  runs it, then logs in once through `POST /api/auth/login` (with the `Origin` header) and saves the cookies to
  `e2e/.auth/admin.json` (gitignored) as `storageState`.
- **Fixtures** (`e2e/fixtures.ts`): `adminPage` (storageState preloaded); `api` (a request context with the
  `Origin` header set, for arranging data through the real API instead of the UI: create bucket, create todo,
  flag it, create invite); `freshMember` (admin creates an invite via API, the fixture signs up via
  `POST /api/auth/signup` with a unique email, returns a page in a new context signed in as that member). Rate
  limits are 10/min per IP for login/signup/invites, so fixtures must not log in per test: the shared admin
  `storageState` plus API-arranged data keeps the suite well under the limit; `freshMember` is used by the smoke
  spec and the invites states only.
- **Test data:** every spec creates its own uniquely named buckets/todos/recipes (`` `Bucket ${testInfo.testId}` ``)
  and assumes nothing about what other specs left behind.
- **`window.confirm`:** specs that delete a bucket or revoke an invite register `page.once("dialog", d => d.accept())`.
  **No longer (2026-12-14):** the confirmations are the app's own `ConfirmDialog` now, so a spec presses its button
  (`getByRole("dialog", { name: "Delete the list “…”?" })`, then "Delete list"); a `dialog` handler would never fire.
- **First spec, `e2e/smoke.spec.ts`:** the enhancement plan's deferred smoke, end to end through the UI:
  admin creates an invite on the Invites view → copy link → open it in a fresh context → sign up → create a bucket
  from the sidebar → create a task from the composer → flag it from the bucket view → a second task → reorder on
  Priorities (via the API until T6 adds the keyboard path) → Meal planning: add a recipe to a slot, generate the
  shopping list → reload → every change is still there. Runs on both projects.
- `.gitignore`: `e2e/.auth`, `playwright-report`, `test-results`.

**CI** — `.github/workflows/ci.yml`, on `pull_request` and `push` to `main`:
1. Setup: Node 24 (`.nvmrc` added at the root), pnpm 11 via `pnpm/action-setup`, `pnpm install --frozen-lockfile`
   with the pnpm store cached; cache `~/.cache/mongodb-binaries` (mongodb-memory-server's download) and
   `~/.cache/ms-playwright`.
2. `typecheck` and `lint` jobs in parallel. `lint` is still the typecheck alias until T2 merges; the job doesn't
   change when it becomes real.
3. `unit`: a matrix of backend and frontend running `pnpm --filter <pkg> test`, so a frontend failure reads on its own.
4. `build`: `pnpm build`, upload `apps/frontend/dist` and `apps/backend/dist` as an artifact.
5. `e2e`: needs `build`; `services: mongo: image: mongo:7` with a health check; downloads the build artifact;
   `pnpm exec playwright install --with-deps chromium webkit`; `E2E_MONGODB_URI=mongodb://127.0.0.1:27017
   pnpm exec playwright test` (the seed and `webServer` come from the config; no `pnpm build` here). Upload
   `playwright-report` and `test-results` on failure. From T3 on, the axe scan is a spec in this job, so this job
   *is* the accessibility gate.
6. ~~Branch protection on `main` requires all of these jobs.~~ Dropped (2026-11-16): branch protection and rulesets
   aren't available for private repos on GitHub's free plan. The checks run on every PR, but nothing blocks a merge
   on red. The README says so.
   Revisited (2026-11-30): the repo is public now, and branch protection on `main` requires these jobs.
   Secrets: none. The e2e environment is entirely in the config; `.env` is never read in CI.

**Done when:** `pnpm e2e` passes locally on both projects from a clean database; the seed script's `_e2e` guard has
a unit test in the backend suite; the workflow is green on this PR, and a deliberately failing assertion on a
scratch branch turns the `e2e` job red (then delete the branch); the README has an "End-to-end tests" section (what
to start, the port, the seed credentials, how to open the report) and a "CI" section (the jobs and how to
reproduce each locally).

### T2 — Real lint: ESLint + Prettier + jsx-a11y
Runs alongside T1.
- Root `eslint.config.js` (flat config): `typescript-eslint` (type-aware, `recommendedTypeChecked`),
  `eslint-plugin-react`, `eslint-plugin-react-hooks`, `eslint-plugin-jsx-a11y` (`strict` preset) for
  `apps/frontend`, `eslint-config-prettier` last. Root `.prettierrc` matching the existing style (double quotes,
  semicolons, trailing commas, 120 columns, which is what the code already uses).
- Scripts: root `"lint": "eslint . && prettier --check ."`, `"format": "prettier --write ."`; the two package
  `lint` scripts stop aliasing `typecheck` (`pnpm typecheck` stays a separate root step).
- **Two commits in this PR, so the review stays readable:** first the config plus the `pnpm format` reformat with
  no hand edits (reviewers skim it), then the lint fixes (reviewers read it).
- Fix everything it reports, with no rule disabled globally. jsx-a11y will flag the glyph-only buttons, the click
  handlers on `div.modal-backdrop`, the `label` without a control, and `autoFocus`. Where the full fix belongs to a
  later task (names in T4, modals in T5, forms in T7), apply the minimal correct fix here (e.g. an `aria-label`)
  rather than an `eslint-disable`. `autoFocus` on the sidebar bucket input is intentional (it opens on user
  action); replace it with a `ref` + `useEffect` focus and keep the rule on.
**Done when:** `pnpm lint` is green with zero `eslint-disable` comments in `apps/` and `packages/`; `pnpm format`
produces no diff; the CI `lint` job now runs the real lint.

## Batch 2 — Audit and structure

### T3 — Automated accessibility audit, the axe gate, and color tokens
The audit and the stylesheet fixes it calls for, in one PR. The CSS half is tokens and a few global rules, small
next to the test half. **Two commits:** the scan and contrast test, then the stylesheet changes that make the
contrast test pass.

**Audit and gate**
- Add `@axe-core/playwright`. `e2e/a11y/scan.ts` exports `expectNoA11yViolations(page, label)` running
  `AxeBuilder` with tags `wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa` plus `best-practice`, and attaches the
  JSON report to the test on failure.
- `e2e/a11y/views.spec.ts` walks every state: sign-in, signup (valid invite, used, expired, revoked, missing),
  "already signed in", Priorities (empty and populated), a bucket (with completed and flagged tasks), Due date,
  Meal planning on each tab (plan, recipes, shopping list before and after generation), Invites (with rows), the
  sidebar bucket form open, and each modal open (composer, with and without the inline bucket builder; recipe
  viewer; recipe editor; meal picker). Both projects. Each state also saves a `page.screenshot` as an artifact.
- **Known-violations list, then burn it down.** The first run will fail on the findings above. Put each remaining
  violation into `e2e/a11y/known-violations.ts`, keyed by rule and state, with the task number that will fix it
  (T4, T5, T6, T7 or T8), so this PR lands green while the gate is already real for everything else. Each later
  task deletes its entries; **T9 deletes the file**, after which the scan is strict. New entries may not be added
  after this PR.
- Record the axe findings (rule id, element, state) under "Findings" above, alongside the survey. That section is
  the audit the roadmap asked for.
- `e2e/a11y/contrast.test.ts` (plain vitest at the root, no browser): parses `:root` tokens and the bucket preset
  colors from source and asserts every text/background pair used in the stylesheet (the table above, plus
  `--ink`/`--line` on every surface) is ≥ 4.5:1, and the focus ring is ≥ 3:1 against both the surface and the
  control. This catches token changes that axe only sees per rendered element.
- Size check in `views.spec.ts`: on each state, every `button, a, input, [role=button], [role=checkbox]` has a
  bounding box ≥ 24×24 (SC 2.5.8). axe's `target-size` rule covers part of this; the explicit check catches inline
  elements axe skips.

**Stylesheet** (`styles.css` only, no component changes)
- `--muted: #6f6252` (4.91 on the darkest surface, 5.92 on white) and `--danger: #c62434` (5.57 as text on paper,
  5.67 for white text on it). Adjust if the contrast test still finds a pair under.
- `.bucket-pill { color: var(--ink) }` (ink passes on all five preset colors; white does not on three of them).
  Same for any other white-on-preset text (`.meal-chip-stripe` is decorative, leave it).
- **Focus:** one global rule, `:focus-visible { outline: 3px solid var(--accent-focus); outline-offset: 2px }`
  with a new `--accent-focus` that reads ≥ 3:1 against both the paper and the black `--line` borders (a blue in the
  #1d4ed8 range does; the contrast test checks it). `:focus:not(:focus-visible) { outline: none }` so mouse clicks
  don't paint it.
- **Motion:** `@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms
  !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important } }`. Nothing animates yet;
  this is the fence for later phases.
- **Targets:** raise `.stepper-btn` and `.add-slot-button` to a 28px minimum and give `.check-box` a 24px hit area
  via padding on its button. (`.mini-icon-button`, `.remove-row-button`, `.color-swatch` are exactly 24px and pass.)
- **Font size:** raise `.eyebrow` from 0.66rem to 0.72rem; it labels every sidebar section.
**Done when:** the scan runs on every state listed on both projects and is green with the known-violations list;
every entry in the list names its owning task; the contrast test passes, so no `color-contrast` or `target-size`
entry is in the list; a deliberate contrast regression on a scratch branch turns the CI `e2e` job red (then delete
the branch). The screenshots are how a reviewer sees that the palette still reads as the same design.

### T4 — Landmarks, headings, names, page titles, skip link
Runs alongside T3. Closes the "Structure and names" findings.
- Set `document.title` to `"${viewTitle} · Todo App"` on every view and route change (`usePageTitle`), to
  "Sign in · Todo App" on the sign-in page, and to each signup screen's own heading ("Create your account",
  "This invite has expired", "You're already signed in", …). The view buttons don't navigate, so also move focus
  to the `<h2>` page title (`tabIndex={-1}`, like `SignupPage`'s heading) on every view change, by mouse too
  (`useFocusOnChange`, shared with `SignupPage`). That focus move is what tells a screen reader user where they
  landed.
- Skip link as the first element in the app shell: `<a className="skip-link" href="#main">Skip to content</a>`,
  visually hidden until focused; `<main id="main" tabIndex={-1}>`.
- Sidebar: `<aside aria-label="Navigation and buckets">`; `<nav aria-label="Views">`; active view button
  `aria-current="page"`; the bucket list becomes a `<nav aria-label="Buckets">` with the selected row
  `aria-current="true"`; every glyph (`⚑ ◷ 🍳 ✉ ✓ ⋮⋮`) in a `<span aria-hidden="true">`; bucket counts get
  visually hidden text (`TaskCount`, using the existing `.sr-only` class).
- Names: `.add-slot-button` → `` aria-label={`Add a meal to ${day} ${slot}`} ``; stepper buttons →
  `` aria-label={`Fewer servings of ${recipe} on ${day} ${slot}`} `` (likewise "More servings of…" and
  "Remove … from …"), since the same recipe can be planned in several slots; every modal close button →
  `aria-label="Close"`; color swatches get named colors (`Orange, Green, Teal, Rose, Purple` in `constants.ts`
  next to the hex) and `aria-pressed`; the Priorities rank becomes `<span className="todo-rank" aria-hidden="true">`,
  with the position carried in the card's name instead
  (`` <article aria-label={`${index + 1} of ${total}: ${todo.title}`}> ``).
- Invites panel: confirm the expiry input has a visible label, not only its `aria-describedby`.
- Decorative dots and stripes: `aria-hidden="true"`.
- `DeskHeader`'s `<section>` has no heading of its own; make it a `<header>` inside `<main>`.
**Done when:** jsdom unit tests (Testing Library `getByRole`) for `document.title` per view, the skip link's focus
target, `aria-current` on the active view and bucket, and that every button in Sidebar, MealPlanBoard and
RecipeLibrary has a non-glyph accessible name (`getAllByRole("button")`, each name matches `/[a-z]/i`); after this
PR, no `button-name`, `landmark-*`, `region` or `page-has-heading-one` entry is in the known-violations list, except
the three modal `region` entries T5 owns (see "How the work is batched" for which PR removes them).

## Batch 3 — Interaction

### T5 — One `Dialog` component; migrate the four modals
Runs alongside T6. Closes the modal findings.
- `components/Dialog.tsx`: renders a native `<dialog>` via `createPortal` into `document.body`; props `open`,
  `onClose`, `title` (rendered as the dialog's `<h2>` and wired with `aria-labelledby`), `width`, plus `eyebrow`
  and `description` (wired with `aria-describedby`) for the composer's "New to-do" label and the viewer's and
  picker's subtitles. It renders the Close button itself. A `useEffect` calls `showModal()` on open and `close()`
  on close; the native `close` event (Esc) and a click that starts and ends on the `<dialog>` element itself (the
  backdrop) call `onClose`. The backdrop listeners are native, not JSX props, since jsx-a11y would ask for a key
  handler on a non-interactive element and Esc already is one. Callers keep it mounted and drive `open`, since
  unmounting an open dialog skips the browser's focus return. Initial focus: the first `[data-autofocus]` descendant
  (React doesn't render the `autofocus` attribute, and jsx-a11y forbids `autoFocus`), else the heading
  (`tabIndex={-1}`). Focus return to the opener and the trap come from `showModal()`; do not hand-roll either.
  `dialog::backdrop` has the old `.modal-backdrop` color and the `.composer-modal` styles are on `.dialog`.
- Migrate `TodoComposer` (drop its window keydown listener and `requestAnimationFrame` focus), `RecipeLibrary`'s
  viewer and editor, and `MealPlanBoard`'s picker. The editor form's `onSubmit` must still work with Enter. Change
  only the modal wrapper in each; the fields inside are T7's. (The recipe editor has no `<form>`; its Create/Save
  button is a plain button, so Enter on it saves. Whether Enter in a field should save is T7's call.)
- Sidebar bucket form: on Cancel and Esc, return focus to the "+ New bucket" button (keep a `ref`, focus it in the
  close handler after state settles). Not on Save: saving opens the new bucket, and T4's `useFocusOnChange` moves
  focus to its page title.
- The installed jsdom (29.1) does not implement `showModal`/`close`; add a minimal stub in
  `apps/frontend/test/setup.ts` that toggles the `open` attribute and dispatches `cancel` on Escape, so unit tests
  exercise the component's wiring while the real trap and focus return are covered end to end.
**Done when:** unit tests: the dialog has `role="dialog"`, takes its name from its title, closes on Esc and on a
backdrop click, not on an inner click; new `e2e/a11y/dialogs.spec.ts`: open each dialog with the keyboard, Tab from
the last control wraps to the first, Shift+Tab wraps back, Esc closes and focus is back on the opener, on both
projects (at the wrap a browser may first pass focus once to its own UI, where nothing in the page has focus; that
is native modal behavior, and the spec allows it but no stop on the page behind); the dialog-related entries (`region` on the recipe viewer, recipe editor and meal picker, and any
`aria-dialog-name` or `scrollable-region-focusable`) are gone from the known-violations list.

### T6 — Keyboard and touch path for Priorities reordering, and the announcer
Runs alongside T5. Closes the reorder finding. Keeps mouse DnD and adds a second path that also works on phones.
- `useTodos`: add `moveTodo(todoId, direction: -1 | 1)` that reuses the splice-and-`reorderTodos` logic of
  `dropOnTodo` (extract a `persistOrder(reordered)` helper so both call it and the "Saving new priority order…"
  state is shared). Returns the new index, or `null` at the edge.
- `PrioritiesBoard`: each card gets a `<div role="group" aria-label="Reorder">` with "Move up" / "Move down"
  buttons (`` aria-label={`Move "${title}" up`} ``; disabled at the edges), always visible (hover doesn't exist on
  touch). The drag grip becomes `aria-hidden` and keyboard-unreachable. After a move, keep focus on the same button
  of the moved card (the list re-renders; keep a `ref` map by todo id and refocus in an effect), so repeated presses
  keep moving the same item.
- **Announcer:** a `useAnnouncer()` hook backed by one app-level `role="status"` region (rendered once in
  `App.tsx`, visually hidden) with `announce(text)`, which clears and re-sets the text so a repeated message is
  still read. Reorder message: `"Moved ${title} to position ${n} of ${total}"`. T8 reuses this hook for every other
  async result, so keep its API to `announce(text)`.
- Mobile: the buttons are the reorder path on `mobile-webkit`; switch the smoke spec's reorder step from the API to
  the buttons.
**Done when:** unit tests for `moveTodo` (edges, the order sent to the API, revert on failure), for the board
(buttons disabled at the edges, focus stays on the moved card's button, the region's text after a move) and for
`useAnnouncer` (a repeated message is re-announced); new `e2e/a11y/reorder.spec.ts` reorders three tasks with Tab
and Enter only, on both projects, and checks the order after a reload; the smoke spec reorders with the buttons.

## Batch 4 — Forms and status

### T7 — Forms: every control labeled, errors described and announced
Runs alongside T8. Needs T5 (it edits the fields inside the dialogs T5 created). Closes the "Forms" findings.
- Recipe editor: ingredient rows get real labels through `FormField` (visually hidden label text,
  `Ingredient ${n} name`, `… quantity`, `… store quantity`, `… best store`); step textareas likewise
  (`Step ${n}`). "Serves" becomes a `<div role="group" aria-labelledby>` around the stepper, with the value in an
  `<output>` (which is a polite live region by default); the same for the meal-chip steppers.
- Sidebar bucket form and the composer's inline bucket builder: `FormField` with the visible label "Bucket name";
  the swatch row becomes a `<fieldset><legend>Color</legend>` of the `aria-pressed` buttons T4 named, and the
  pressed swatch shows a check mark (`aria-hidden`) so selection doesn't rely on the border color.
- Composer: `FormField` for Task (required; submitting empty shows "Enter a task" via `useFormErrors` instead of
  silently disabling the button), Notes (a `TextAreaField` sibling of `FormField`), Bucket (a `SelectField`), Due
  date.
- Shopping list: one control pattern. A real `<input type="checkbox">` with a visible label for both the "include
  this plan entry" and "include this line" toggles (styled with `appearance: none` to keep the look); delete the
  `aria-pressed` button and the `role="checkbox"` button. Amount inputs keep their `aria-label`.
- Busy state: while a form awaits the API, its submit button shows the progress text it already has (Saving…,
  Creating bucket…, Signing in…) and the `<form>` gets `aria-busy="true"`. Applies to sign-in, signup, the
  composer, the recipe editor and the sidebar bucket form.
- Required fields: the `required` attribute plus a visible "(required)" in the label.
**Done when:** unit tests per form that every `textbox`, `combobox`, `checkbox` and `spinbutton` has an accessible
name (a `getAllByRole` loop, no empty names), and that submitting the composer empty focuses the Task field and
shows the error; new `e2e/a11y/forms.spec.ts` fills and submits the composer and the recipe editor with Tab, typing
and Enter only, on both projects; no `label`, `label-title-only`, `select-name` or `aria-allowed-role` entry is
left in the known-violations list.

### T8 — Async status, errors, and color independence
Runs alongside T7. Needs T6's `useAnnouncer`. Closes the "Status and motion" findings. Touches `App.tsx`, the data
hooks and `InvitesPanel`; it does not edit the form components (T7 owns those).
- `App.tsx`: the error banner becomes `role="alert"`; the "Saving new priority order…" banner becomes
  `role="status"`.
- Announce through `useAnnouncer`, **called from the hooks**, not the components: in `useTodos`, bucket created
  ("Bucket Errands created"), task created, task completed / reopened, task flagged / unflagged; in
  `useMealPlanning`, recipe saved / deleted, meal added to a slot, shopping list generated ("Shopping list
  generated: 12 items in Groceries"); in `InvitesPanel`, invite created ("Invite link ready") and revoked. Short,
  past tense, one sentence. No announcement for navigation (T4's heading focus covers it).
- Color independence: completed tasks must carry the strike-through, not only a color (confirm `.completed` applies
  it, add it if not); the active nav already carries `aria-current` (T4) and the selected swatch a check (T7).
  Nothing else conveys meaning by color alone today; the roadmap's sale badges don't exist yet. Add one line to the
  stylesheet's header comment: "every status color has a text or shape twin".
**Done when:** unit tests that each listed action announces the expected text (assert the live region's
`textContent`), and that a failed save puts its message in the `role="alert"` banner; `views.spec.ts` checks the
`status` region after generating a shopping list on both projects; no live-region entry is left in the
known-violations list.

## Batch 5 — Close-out

### T9 — Strict gate, docs, and roadmap status
A small PR. If any entry is still in the known-violations list, the task that owns it isn't done; finish that first.
- Delete `e2e/a11y/known-violations.ts` and its lookup in `scan.ts`; the scan is strict.
- README: new "Accessibility" section stating the standard (WCAG 2.2 AA), the rules a PR must meet (every control
  named, every dialog is `Dialog`, every async result announced through `useAnnouncer`, every status color has a
  text twin, no `eslint-disable` for jsx-a11y), and that CI enforces it. The "Testing" section covers unit, e2e and
  axe.
- This document: Status line updated; each Findings item closed out with "fixed in Tn".
- `v2-roadmap.md`: Phase 2 status line (done date, what landed, the smoke spec now exists); Phase 1 status line
  updated to "deployed", since it is.
- `implementation-plan.md` item 12: the planned e2e smoke is done; link here.
**Done when:** grep for `known-violations` finds nothing; `pnpm e2e` is strict and green on both projects; CI is
green.

**Where the build differs (T9, 2026-11-18).**

- The grep for `known-violations` still finds this document, which keeps the history of the list. It finds nothing
  in code, config or the README.
- `e2e/a11y/known-violations.test.ts`, which checked each entry's state against `views.spec.ts`, went with the list.
- The README had no "Testing" section; T9 made one ("Unit tests", "End-to-end tests", "Accessibility scan") from the
  old "End-to-end tests" section, and added "Accessibility" before "CI".
- The definition of done's keyboard-only item is not met, and is left unticked rather than closed here. The
  keyboard specs drive bucket creation (composer builder and sidebar), task creation, reordering and the recipe
  editor. Nothing drives sign-in, signup, flagging, adding a meal to a slot or list generation with the keyboard
  alone: `reorder.spec.ts` creates its tasks already flagged through the API, and `dialogs.spec.ts` only opens and
  closes the meal-planning dialogs. Those specs were put under Deferred. (Met by T10, added after this close-out:
  the specs exist, Deferred no longer lists them, and the item is ticked.)
- Added to the task: the smoke spec now marks the generated Groceries task complete and checks it is still complete
  after the reload, since `implementation-plan.md` item 12's smoke path includes "mark complete". Its stale "until
  T7" comment went too: the composer's select is found by its name, "Bucket".

### T10 — Keyboard-only specs for the remaining flows (added 2026-11-18, after T9)
Not in the original breakdown. T9 left the definition of done's keyboard-only item unticked and listed these specs
under Deferred; this task builds them, so that item is met. Specs only: no app code changes.
- `e2e/fixtures.ts`: `tabTo`, `pressEnterOn` and `typeInto` move here from `forms.spec.ts`, next to `tabKey`, so
  every keyboard spec shares them.
- `forms.spec.ts` gains "signup from an invite, log out, sign back in, with the keyboard only": the invite link puts
  focus on the form's heading; Enter with nothing filled in shows all three errors and focuses Email; filling the form
  and pressing Enter in the password field signs up and focuses the Priorities title; Log out; Enter on an empty
  sign-in form focuses Email; a wrong password focuses the form's error and clears the field; the right one signs in.
  One invite, one signup and two logins per project.
- Rate limits (added after review): with this task each project makes seven invites and six signups (the signup test
  and the meal flow's fresh member add one of each), and both projects share one server. The limits allow 10 a minute
  per IP in a fixed window from the first request; a local run put 9 invites in the first window. So
  `sendPastRateLimit` in `e2e/fixtures.ts` waits out a 429's `Retry-After` and retries once, adding the wait to the
  test's timeout. `Api` sends through it, as does `freshMember`'s signup. The limits themselves are unchanged.
- New `e2e/a11y/flows.spec.ts`:
  - "flag a task from its bucket": open the bucket from the sidebar (focus on its title), Enter on Prioritize
    announces "<title> flagged" and leaves focus on the same button, now Unprioritize; the task is on Priorities and
    flagged in the API.
  - "plan a meal, generate the shopping list, check off an item" (a fresh member, for an untouched meal plan and
    Groceries list; the admin's are changed by every run): open the
    Weekly Plan, Enter on "Add a meal to Sunday Lunch", pick the recipe in the dialog, which announces "Added … to
    Sunday Lunch" and returns focus to the slot's button; Generate shopping list announces "Shopping list generated:
    N items in Groceries"; Go to Groceries List focuses the Groceries title; Space on an item's checkbox completes it
    and announces it. The step to the Shopping List tab Tabs forward round the end of the page rather than
    Shift+Tabbing back: on mobile WebKit, Shift+Tab out of the Weekly Plan's "Week of" date input drops focus to the
    body.
  - The flag test runs as the shared admin, so it unflags its task through the API at the end; later admin specs
    see the Priorities list they expect.
- Also: `reorder.spec.ts` drops its own `tabTo` for the shared one; `tabTo` and `pressEnterOn` take `{ shift }` to
  walk backwards; `SEEDED_RECIPE` and `SEEDED_INGREDIENT` move to `e2e/fixtures.ts` from the four specs that each
  had a copy.
**Done when:** both specs pass on both projects; the definition of done's keyboard-only item is ticked; Deferred no
longer lists these specs.

### Deferred (don't build now)
Custom confirm dialogs (built 2026-12-14: `ConfirmDialog`, see the `window.confirm` decision above); toasts and skeleton loaders (Phase 8 polish; they land inside T3's motion rule and T6's
announcer); coverage upload and ratchets (Phase 8); self-service password reset; a dark theme (would need a second
contrast table); automated screenshot diffing (the scan keeps screenshots as artifacts, nothing compares them).

## Why this order

The harness and CI (T1) come first so every later PR is checked by the same gate in CI, not by hand. Lint (T2) runs
beside it because its reformat touches every file and has to land before the component work, or every later PR
would carry formatting noise. The audit (T3) comes next so each fix is measured against the gate it must pass, and
the known-violations list makes the gate real from day one without waiting on the fixes. T3 carries the color
tokens because contrast and focus are global and easier to verify in the later tasks once focus is visible. Names
and landmarks (T4) touch nearly every component, so they get a batch before the deeper component work. Dialogs
(T5) and forms (T7) are separate PRs, in separate batches, because together they would rewrite the composer and
the recipe editor in one review. The announcer is built with reorder (T6), its first user, and then reused by T8.

Two rules that span tasks:
- **No manual audit, no manual sign-off.** If a check can't be automated it doesn't block; write it down under
  Deferred with the reason. The definition of done below is entirely machine-checked.
- **The known-violations list only shrinks.** A new axe violation after T3 is fixed in the PR that introduced it.

## Phase 2 definition of done

All met 2026-11-18: T9 met every item but the keyboard-only one, which T10 met.

- [x] `e2e/a11y/views.spec.ts` scans every view and modal state on desktop Chromium and mobile WebKit with no
      known-violations list and no violations (`wcag2a/aa`, `wcag21a/aa`, `wcag22aa`, `best-practice`).
- [x] The contrast test passes for every text/background pair and the focus ring.
- [x] The dialogs, reorder, forms and flows specs drive sign-in, signup, bucket creation, task creation, flagging,
      reordering, meal planning and list generation with the keyboard only, on both projects (T10).
- [x] Every dialog is the shared `Dialog`; every control has a non-glyph accessible name; every async result is
      announced (unit-tested).
- [x] `pnpm lint` is real ESLint + Prettier with jsx-a11y strict and zero disables.
- [x] GitHub Actions runs typecheck, lint, unit, build and e2e (+ axe) on every PR and push to `main` (not
      enforced by branch protection, which the free plan doesn't offer for private repos).
- [x] The smoke spec from the enhancement plan exists and passes.
- [x] README documents the standard, the tests and the CI; the roadmap and this doc carry the done status.
- [x] No `.env` values in git; no secrets in the workflow.
