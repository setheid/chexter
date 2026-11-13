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
7. Create the first admin account with `pnpm create-admin` (prompts for email, name, and password; the new account gets the sample recipes).
8. Open the app with `http://localhost:5173` and sign in.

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

Signup is invite-only. An admin creates invite links from the Invites view, and a new user opens one to create an account. Both signup and the invite routes are off unless `SIGNUP_ENABLED=true`.

Every account is a separate private space: todos, buckets, recipes and meal plans belong to the user who made them, and no endpoint can read or change another user's records. `apps/backend/test/isolation.test.ts` checks this for every endpoint. Each new account starts with a set of sample recipes and a sample week.

Use `pnpm create-admin` to make an admin and `pnpm reset-password` to reset a user's password from the command line.

## Current scope

The implementation includes:

- bucket creation
- todo creation
- completion toggling
- priority reordering
- grouped bucket and due-date views

For the broader implementation roadmap, see `docs/specs/implementation-plan.md`.