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
5. Run the frontend with `pnpm --filter @todo-app/frontend dev`. The Vite dev server proxies `/api` to the backend on port 3001, so the browser only talks to `http://localhost:5173`.
6. Create the first admin account with `pnpm create-admin` (prompts for email, name, and password; the new account gets the sample recipes).
7. Open the app with `http://localhost:5173` and sign in.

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
| `PORT` | `3001` | Port the server listens on. |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | The origin the app is opened on in the browser (the Vite dev server locally, the deployed hostname in production). Used for the Origin check on every non-GET request and to build invite links. |
| `SESSION_TTL_DAYS` | `14` | Session lifetime. |
| `SIGNUP_ENABLED` | `false` | `true` turns on `POST /api/auth/signup` and the invite admin routes. Must be exactly `true` or `false`; any other value (`1`, `TRUE`) stops the server at startup. |
| `TRUST_PROXY_HOPS` | `0` | Reverse proxies in front of the server, used to get the client IP for rate limits. `0` locally; `1` behind Railway. Never higher than the real number of proxies: clients could then spoof their IP. |

`KROGER_CLIENT_ID`, `KROGER_CLIENT_SECRET` and `KROGER_REDIRECT_URI` are read only by the `kroger:*` probe scripts in `apps/backend/scripts`; the server does not use them yet.

The frontend has no settings of its own: it calls `/api` on whatever origin it was loaded from.

## Deployment

Everything runs on Railway as one service: the backend process serves the API under `/api` and the built frontend on every other path, with Railway's MongoDB service beside it. One origin means the session cookie is first-party and there is no CORS. The reasoning is in `docs/specs/v2-roadmap.md` under "Deployment topology". This section is the checklist.

The hostname below is a placeholder: `app.example.com` is the deployed app. The real one lives only in the Railway and DNS settings, never in the repo. Root `package.json` pins Node (`engines`) and pnpm (`packageManager`).

- **Railway service:** deploys from the repo root, so the whole workspace installs. Build, start, health check and watch paths are in `railway.json`:
  - Build: `pnpm install --frozen-lockfile --prod=false && pnpm build`. That builds `packages/shared`, the backend and the frontend. `--prod=false` keeps the build tools (TypeScript, Vite) installed even though `NODE_ENV=production` is set.
  - Start: `node apps/backend/dist/index.js --serve-frontend`. It runs node directly so Railway's SIGTERM reaches the graceful shutdown in `src/index.ts`. `--serve-frontend` makes the server serve the frontend from `apps/frontend/dist` (it refuses to start if that build is missing): `index.html` for every non-API path without a file extension (so `/signup` invite links work), revalidated on each load, and the hashed files in `assets/` cached for a year. A path with an extension that matches no built file (`/favicon.ico`, an old bundle) is a 404. Responses are compressed (brotli or gzip) by the server.
  - Variables: `NODE_ENV=production`, `TRUST_PROXY_HOPS=1`, `FRONTEND_ORIGIN=https://app.example.com`, `MONGODB_URI`, `MONGODB_DB_NAME`, `COOKIE_SECRET`. Leave `SIGNUP_ENABLED` unset for now. `FRONTEND_ORIGIN` must be exactly the address people open: if it is wrong, pages load but every login and write is refused with 403.
  - Database: Railway's MongoDB service, added to the same project. Set `MONGODB_URI` to a reference to that service's **private** connection URL (e.g. `${{MongoDB.MONGO_URL}}`; copy the exact name from the Mongo service's Variables tab), so traffic stays on Railway's private network and the password is never copied by hand. To run the [admin commands](#admin-commands) from a laptop, use the Mongo service's **public** URL instead; the private hostname only resolves inside Railway.
  - Custom domain `app.example.com`, on the port the server listens on (Railway's `PORT`). The default `*.up.railway.app` hostname also works (set `FRONTEND_ORIGIN` to it), but a domain you own keeps invite links, the installed PWA and the Kroger redirect URI stable.
- **Cloudflare DNS:** create the record exactly as Railway shows it, with the proxy **off** (grey cloud, "DNS only"): `app` as a CNAME to the target Railway gives, plus the `_railway-verify` TXT record if Railway asks for one.

  Railway issues the certificate. A proxied (orange cloud) record puts Cloudflare in front as an extra proxy, so `TRUST_PROXY_HOPS=1` would key rate limits on Cloudflare's IPs, and it can block certificate issuance.
- **After the first deploy:** run `pnpm create-admin` against the production database (see [Admin commands](#admin-commands)), sign in at `https://app.example.com`, and confirm requests after login succeed. Only then set `SIGNUP_ENABLED=true` on Railway to allow invites.

## Current scope

Todos (buckets, priorities, due dates), recipes, weekly meal plans with shopping-list generation, and per-user accounts with invite-only signup.

For what comes next, see `docs/specs/v2-roadmap.md`. `docs/specs/implementation-plan.md` is the original v1 build plan.
