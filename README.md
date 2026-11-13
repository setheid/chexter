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
7. Create the first admin account with `pnpm create-admin` (prompts for email, name, and password).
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

> **Keep `SIGNUP_ENABLED=false` in every deployed environment until the per-user isolation suite (Phase 1 T10) passes.** Until then, todos, buckets, recipes and meal plans are not scoped per user, so any invited account can read and edit the existing user's data. Enable it only locally to test signup by hand.

Use `pnpm create-admin` to make an admin and `pnpm reset-password` to reset a user's password from the command line.

## Current scope

The implementation includes:

- bucket creation
- todo creation
- completion toggling
- priority reordering
- grouped bucket and due-date views

For the broader implementation roadmap, see `docs/specs/implementation-plan.md`.