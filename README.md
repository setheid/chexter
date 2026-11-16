# Todo App Monorepo

This repository now contains a pnpm workspace with:

- `apps/frontend` - React + Vite client
- `apps/backend` - Fastify + TypeScript API
- `packages/shared` - shared Zod contracts and inferred types

## Local development

1. Copy `apps/backend/.env.example` to `apps/backend/.env` and fill in the values (see [Configuration](#configuration)).
2. Install dependencies from the repo root with `pnpm install`.
3. Start MongoDB with `pnpm mongo:up`.
4. Run the backend with `pnpm --filter @todo-app/backend dev`.
5. Run the frontend with `pnpm --filter @todo-app/frontend dev`.
6. Create the first admin account with `pnpm create-admin` (prompts for email, name, and password; the new account gets the sample recipes).
7. Open the app with `http://localhost:5173` and sign in.

## MongoDB helper commands

- `pnpm mongo:up` starts the local MongoDB container.
- `pnpm mongo:logs` tails MongoDB logs.
- `pnpm mongo:down` stops local containers.

## If backend fails with ECONNREFUSED 127.0.0.1:27017

- Confirm Docker Desktop is running.
- Run `pnpm mongo:up` from the repo root.
- Confirm your `.env` uses `MONGODB_URI=mongodb://127.0.0.1:27017`.
- Restart backend dev server.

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
| `COOKIE_SECRET` | | Signs the session cookie. Required, at least 16 characters. |
| `NODE_ENV` | `development` | `development`, `test` or `production`. Set `production` when deployed: it marks the session cookie `Secure`. |
| `PORT` | `3001` | Port the API listens on. |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | The app's origin. Used for CORS, for the Origin check on every non-GET request, and to build invite links. |
| `SESSION_TTL_DAYS` | `14` | Session lifetime. |
| `SIGNUP_ENABLED` | `false` | `true` turns on `POST /auth/signup` and the invite admin routes. Must be exactly `true` or `false`; any other value (`1`, `TRUE`) stops the server at startup. |
| `TRUST_PROXY_HOPS` | `0` | Reverse proxies in front of the API, used to get the client IP for rate limits. `0` locally; `1` behind Railway. Never higher than the real number of proxies: clients could then spoof their IP. |

`KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET` and `KROGER_REDIRECT_URI` are read only by the `kroger:*` probe scripts in `apps/backend/scripts`; the server does not use them yet.

The frontend has one setting, `VITE_API_URL` (default `http://localhost:3001`). Vite bakes it in at build time and reads it from `apps/frontend/.env*` or the build environment, not from the backend's `.env` (see `apps/frontend/.env.example`).

## Deployment

The frontend deploys to Vercel and the backend to Railway, on two subdomains of `example.com`. The topology and its reasoning (why the default `*.vercel.app` / `*.up.railway.app` hosts break the session cookie, cookie and Origin rules, DNS) are in `docs/specs/v2-roadmap.md` under "Deployment topology". This section is the checklist.

- **Railway (backend)**, deployed from the repo root so the workspace installs:
  - Build: `pnpm install --frozen-lockfile && pnpm --filter "@todo-app/backend..." build` (the `...` also builds `packages/shared`, which the compiled backend loads).
  - Start: `pnpm --filter @todo-app/backend start`.
  - Variables: `NODE_ENV=production`, `TRUST_PROXY_HOPS=1`, `FRONTEND_ORIGIN=https://<app-subdomain>.example.com`, `MONGODB_URI`, `MONGODB_DB_NAME`, `COOKIE_SECRET`. Leave `SIGNUP_ENABLED` unset for now.
- **Vercel (frontend):** Root Directory `apps/frontend` (so `vercel.json`'s SPA fallback serves `/signup`), with `VITE_API_URL=https://<api-subdomain>.example.com`.
- **After the first deploy:** run `pnpm create-admin` against the production database (see [Admin commands](#admin-commands)), sign in on the app's subdomain, and confirm requests after login succeed. Only then set `SIGNUP_ENABLED=true` on Railway to allow invites.

## Current scope

Todos (buckets, priorities, due dates), recipes, weekly meal plans with shopping-list generation, and per-user accounts with invite-only signup.

For what comes next, see `docs/specs/v2-roadmap.md`. `docs/specs/implementation-plan.md` is the original v1 build plan.
