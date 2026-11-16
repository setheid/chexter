## Plan: Todo App Monorepo Buildout

> **Auth update (2026-11-13):** this v1 plan originally used a single shared secret passed in the URL. Phase 1 of
> [v2-roadmap.md](v2-roadmap.md) replaced it with per-user accounts (email + password, invite-only signup, per-user
> data); see [phase-1-tasks.md](phase-1-tasks.md). The auth parts below now describe that model. The rest of the plan is
> unchanged.

Build a pnpm workspace monorepo with three first-class packages: a React frontend, a Node.js + TypeScript backend, and a shared Zod contract package. Recreate the prototype closely for v1, use MongoDB for persistence, and authenticate per-user accounts (email + password) with invite-only signup. Prefer a signed, httpOnly cookie session over JWT because there is no token delegation or third-party API boundary that benefits from JWT complexity.

**Steps**
1. Phase 1: Establish the monorepo foundation. Convert the current root package into a workspace root, add a workspace manifest, add a shared base TypeScript configuration, define root scripts for dev, build, lint, typecheck, and test, and preserve the existing prototype folder as source reference rather than runtime code.
2. Phase 1: Create `apps/frontend` as a React + TypeScript app, most likely Vite-based, with routing and state structure organized around the prototype's main views: Priorities, Buckets, and Due Date. This step can proceed in parallel with backend app scaffolding after the shared package shape is decided.
3. Phase 1: Create `apps/backend` as a Node.js + TypeScript service, preferably Fastify or Express. Recommended default: Fastify for stronger runtime schema ergonomics, unless implementation familiarity strongly favors Express. Add environment loading, server bootstrap, MongoDB connection management, cookie handling, and health/auth/todo route registration.
4. Phase 1: Create `packages/shared` for Zod schemas and inferred request/response types. Define contracts for login, signup, session status, logout, list todos, create todo, update todo, reorder todos, create bucket, and list buckets. This package blocks both frontend API client typing and backend handler validation, so it should be created before feature endpoint implementation.
5. Phase 2: Design the domain model from the prototype. Define MongoDB collections for `users`, `invites`, `sessions`, `todos`, and `buckets`; every domain document carries the owning `userId`. Recommended todo fields: `_id`, `title`, `bucketId`, `status`, `dueDate`, `dueCategory` or computed due grouping, `priorityOrder`, `completedAt`, `createdAt`, `updatedAt`. Recommended bucket fields: `_id`, `name`, `color`, `sortOrder`, `createdAt`, `updatedAt`. Add indexes for priority ordering and filtering by completion and due date.
6. Phase 2: Implement authentication. `POST /auth/login` checks email + password (argon2id) and sets a secure, httpOnly session cookie; errors don't reveal whether an email exists. `POST /auth/signup` creates an account from a single-use invite token, which the frontend reads from the link's URL fragment (`/signup#invite=<token>`) and posts in the request body. Admins create and revoke invites through `/invites` routes. `GET /auth/session` bootstraps the session and `POST /auth/logout` clears it. Auth is stored only in the cookie.
7. Phase 2: Avoid JWT for v1. Use an opaque session ID stored in MongoDB (with its `userId`) because it supports explicit revocation, expiry, and future auditability with less accidental auth surface than JWT. Reserve JWT only if later requirements introduce multiple services, delegated access, or third-party clients.
8. Phase 3: Implement backend CRUD and ordering APIs. Add endpoints for fetching todos grouped for the three prototype views, creating todos, updating completion, editing title/bucket/due date, reordering priorities, creating buckets, and listing buckets. Keep API shapes aligned to frontend view needs, but avoid overfitting by keeping canonical entities and deriving grouped views in backend selectors or frontend adapters.
9. Phase 3: Build the frontend UI to match the prototype closely. Recreate desktop and mobile layouts, the three primary views, bucket creation flow, todo composer, drag-to-reorder in priorities, completion toggles, and due-date grouping. Decide early whether mobile and desktop live as one responsive app or as distinct layouts under shared state. Recommended default: one responsive React app with shared domain state and separate layout components for phone and desktop breakpoints.
10. Phase 3: Add a typed frontend API layer that imports contracts from `packages/shared`, validates responses where useful, centralizes credentialed fetch behavior, and exposes auth bootstrap plus todo/bucket mutations to the UI. This depends on the shared package and backend route contracts.
11. Phase 4: Add operational guardrails. Configure CORS for credentialed requests, cookie settings by environment, environment variable validation, error serialization, request logging, an Origin check on non-GET requests, and rate limiting on login, signup, and invite routes. Because the frontend and backend are planned for separate deployments, document the required production origin strategy. Recommended default: host both under the same parent domain, such as `app.example.com` and `api.example.com`, over HTTPS.
12. Phase 4: Add testing and verification. Backend tests should cover login success/failure, invite and signup lifecycle, session bootstrap, cookie clearing, per-user data isolation, schema validation failures, and todo reorder persistence. Frontend tests should cover the auth gate, signup page, and key view rendering from API responses. Add at least one end-to-end smoke path: sign in, create bucket, create todo, reorder todo, mark complete, refresh, and confirm persistence (planned for roadmap Phase 2).
13. Phase 4: Document local development and deployment. Add a root README describing workspace commands, required environment variables, MongoDB setup, auth flow behavior, and deployment caveats for secure cross-origin cookies.

**Relevant files**
- `/Users/sethmoore/Code/todo-app/package.json` - convert from a single-package placeholder into the workspace root with shared scripts
- `/Users/sethmoore/Code/todo-app/prototype/ToDo App.dc.html` - reference for desktop/mobile behavior and view structure to mirror in React
- `/Users/sethmoore/Code/todo-app/prototype/ToDo App A.dc.html` - alternate prototype styling and interaction cues to compare while defining the v1 visual target
- `/Users/sethmoore/Code/todo-app/prototype/TodoDesktop.dc.html` - direct reference for desktop layout, sidebar, board columns, and composer patterns
- `/Users/sethmoore/Code/todo-app/prototype/TodoPhone.dc.html` - direct reference for mobile tabs, bottom-sheet composer, and compact todo interactions
- `/Users/sethmoore/Code/todo-app/prototype/support.js` - generated prototype runtime; useful only for understanding prototype behavior, not as production code to reuse
- `/Users/sethmoore/Code/todo-app/pnpm-workspace.yaml` - add workspace definitions for apps and packages
- `/Users/sethmoore/Code/todo-app/tsconfig.base.json` - add shared strict TypeScript defaults
- `/Users/sethmoore/Code/todo-app/apps/frontend/package.json` - frontend package manifest and scripts
- `/Users/sethmoore/Code/todo-app/apps/frontend/src/main.tsx` - app bootstrap and auth bootstrap wiring
- `/Users/sethmoore/Code/todo-app/apps/frontend/src/App.tsx` - route shell and authenticated app entry
- `/Users/sethmoore/Code/todo-app/apps/frontend/src/features/auth` - frontend session bootstrap, login and signup screens, guarded app loading
- `/Users/sethmoore/Code/todo-app/apps/frontend/src/features/todos` - typed data access and view state for priorities, buckets, and due-date screens
- `/Users/sethmoore/Code/todo-app/apps/frontend/src/features/buckets` - bucket list and creation UI/state
- `/Users/sethmoore/Code/todo-app/apps/backend/package.json` - backend package manifest and scripts
- `/Users/sethmoore/Code/todo-app/apps/backend/src/index.ts` - server entrypoint
- `/Users/sethmoore/Code/todo-app/apps/backend/src/app.ts` - app construction, plugins, and route registration
- `/Users/sethmoore/Code/todo-app/apps/backend/src/config` - environment parsing, auth secret, origin configuration, cookie policy
- `/Users/sethmoore/Code/todo-app/apps/backend/src/modules/auth` - login, signup, session bootstrap, logout, middleware, and rate limiting
- `/Users/sethmoore/Code/todo-app/apps/backend/src/modules/todos` - todo routes, services, repositories, reorder logic
- `/Users/sethmoore/Code/todo-app/apps/backend/src/modules/buckets` - bucket routes, services, repositories
- `/Users/sethmoore/Code/todo-app/apps/backend/src/db` - MongoDB client setup, indexes, and collection access
- `/Users/sethmoore/Code/todo-app/packages/shared/package.json` - shared package manifest
- `/Users/sethmoore/Code/todo-app/packages/shared/src/auth.ts` - Zod auth contracts and inferred types
- `/Users/sethmoore/Code/todo-app/packages/shared/src/todos.ts` - todo entity and request/response contracts
- `/Users/sethmoore/Code/todo-app/packages/shared/src/buckets.ts` - bucket entity and request/response contracts
- `/Users/sethmoore/Code/todo-app/README.md` - setup, env, auth flow, and deployment notes

**Verification**
1. Verify workspace bootstrapping by installing from the root and confirming root scripts run all packages successfully.
2. Verify backend startup against a real MongoDB instance or local container and confirm indexes are created without runtime schema errors.
3. Verify auth end-to-end: sign in with email + password, confirm the cookie is set, and that refreshes hydrate from `GET /auth/session`. Open an invite link, sign up, and confirm the link cannot be used again.
4. Verify failed auth behavior: a wrong password does not set a cookie, returns the same typed error as an unknown email, and repeated attempts are rate limited.
5. Verify credentialed cross-origin requests work in local development and in the intended deployment model with HTTPS and correct cookie attributes.
6. Verify todo lifecycle: create bucket, create todo, reorder in priorities, toggle completion, reload, and confirm data persistence plus correct grouping in Buckets and Due Date views.
7. Verify shared contracts by typechecking both apps against `packages/shared` and by exercising at least one contract mismatch test to prove backend validation rejects invalid payloads.
8. Verify responsive parity manually against the prototype for desktop and mobile layouts, especially composer behavior, bucket grouping, and due-date grouping.

**Decisions**
- Include: monorepo structure, React frontend, Node.js + TypeScript backend, MongoDB persistence, shared Zod request/response contracts, prototype-aligned UI planning, and simple cookie-based authentication.
- Exclude for v1 unless requirements change: self-service password reset, email flows, OAuth, websockets, offline sync, calendar integration, recurring tasks, and JWT-based multi-service auth.
- Recommended auth decision: no JWT in v1. Use backend-managed session cookies tied to a user, which support explicit revocation (logout, admin password reset).
- Recommended deployment decision: although frontend and backend may deploy separately, production should still use the same parent domain over HTTPS to keep cookie auth straightforward and reliable.
- Recommended UI architecture decision: use one responsive React application with shared domain/state logic and separate mobile/desktop presentation components rather than two separate frontend apps.

**Further Considerations**
1. Data semantics refinement: decide whether due dates are true timestamps in MongoDB with derived groups such as Overdue/Today/Upcoming, or whether the prototype's offset-based date model should be preserved directly. Recommendation: store real dates and derive display groups.
2. Reordering rules refinement: define whether priority ordering is global across all active todos or scoped by current filters/buckets. Recommendation: make v1 ordering global in the Priorities view only.
3. Bucket lifecycle refinement: define whether buckets can be renamed or deleted, and what happens to todos in a deleted bucket. Recommendation: allow rename in v1, defer delete or require reassignment before delete.
4. Security refinement: decide how long the auth session should persist and whether logout is required in the first release. Recommendation: include logout and set a bounded session expiry, such as 7 to 30 days.
5. Deployment refinement: if the frontend and backend truly live on unrelated domains, cookie auth becomes more fragile and may require a different approach. Recommendation: avoid unrelated domains for v1 or revisit token transport.