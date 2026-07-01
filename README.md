# Todo App Monorepo

This repository now contains a pnpm workspace with:

- `apps/frontend` - React + Vite client
- `apps/backend` - Fastify + TypeScript API
- `packages/shared` - shared Zod contracts and inferred types

## Local development

1. Copy `.env.example` to `.env` and update values as needed.
2. Start MongoDB locally.
3. Install dependencies from the repo root with `pnpm install`.
4. Start MongoDB with `pnpm mongo:up`.
5. Run the backend with `pnpm --filter @todo-app/backend dev`.
6. Run the frontend with `pnpm --filter @todo-app/frontend dev`.
7. Open the app with `http://localhost:5173/?pass=0219planner`.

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

The backend validates the shared passcode and sets a signed, httpOnly cookie session. The frontend exchanges the `pass` query parameter once and then relies on the cookie for subsequent requests.

## Current scope

The implementation includes:

- bucket creation
- todo creation
- completion toggling
- priority reordering
- grouped bucket and due-date views

For the broader implementation roadmap, see `docs/specs/implementation-plan.md`.