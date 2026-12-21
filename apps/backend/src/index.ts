import path from "node:path";

import { MongoServerSelectionError } from "mongodb";

import { env } from "./config/env";
import { describeMongoTarget } from "./config/mongo-env";
import { ensureIndexes } from "./db/collections";
import { closeMongo, connectMongo } from "./db/mongo";
import { warmPasswordHasher } from "./lib/passwords";
import { startCartEffectsSweep } from "./modules/cart-runs/service";
import { startReconcileSweep } from "./modules/invites/service";
import { startPurchaseProjectionSweep } from "./modules/purchases/service";
import { startCuisineSweep } from "./modules/recipes/cuisine";
import { startTodoEffectsSweep } from "./modules/todos/effects";
import { startTodoPurgeSweep } from "./modules/todos/service";
import { buildApp } from "./app";

// apps/frontend/dist, from this file in either src/ or dist/.
const FRONTEND_DIST = path.resolve(__dirname, "../../frontend/dist");
// Passed by the `start` script and Railway's start command. A flag on the
// command, not an environment variable, so a deploy with a variable missing
// still serves the app.
const SERVE_FRONTEND = process.argv.includes("--serve-frontend");

let app: ReturnType<typeof buildApp> | undefined;
let stopSweep: (() => Promise<void>) | undefined;
let stopTodoPurge: (() => Promise<void>) | undefined;
let stopTodoEffects: (() => Promise<void>) | undefined;
let stopPurchaseProjection: (() => Promise<void>) | undefined;
let stopCuisineSweep: (() => Promise<void>) | undefined;
let stopCartEffects: (() => Promise<void>) | undefined;
let shuttingDown = false;

// Stop the sweeps (the reconcile stops after its current row), close the
// server, then the database. Safe at any point in startup: each step skips what never started.
async function cleanup(): Promise<void> {
  await Promise.all([
    stopSweep?.(),
    stopTodoPurge?.(),
    stopTodoEffects?.(),
    stopPurchaseProjection?.(),
    stopCuisineSweep?.(),
    stopCartEffects?.(),
  ]);
  await app?.close();
  await closeMongo();
}

// Registered before any startup work, so a signal during connect, the
// startup reconcile pass or listen still shuts down cleanly. Without this,
// SIGTERM (Railway redeploys, tsx watch restarts) kills the process outright.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Before buildApp there is no Fastify logger yet.
    const appLog = app?.log;
    const log = {
      info: (obj: object, msg: string) => (appLog ? appLog.info(obj, msg) : console.log(msg, obj)),
      error: (obj: object, msg: string) => (appLog ? appLog.error(obj, msg) : console.error(msg, obj)),
    };
    log.info({ signal }, "Shutting down");
    cleanup().then(
      () => process.exit(0),
      (error: unknown) => {
        log.error({ err: error }, "Shutdown failed");
        process.exit(1);
      },
    );
  });
}

async function main() {
  await connectMongo(env.MONGODB_URI, env.MONGODB_DB_NAME);
  await ensureIndexes();
  await warmPasswordHasher();

  // A signal arrived during startup and cleanup is already running.
  if (shuttingDown) return;

  // Deployed, this process serves the built frontend too. In development
  // Vite serves it and proxies /api here.
  app = buildApp({ frontendDist: SERVE_FRONTEND ? FRONTEND_DIST : undefined });

  // Repair signups a previous process died in the middle of, then keep
  // sweeping for ones that die while this process runs. Runs in the
  // background, so a slow or failing pass never holds up listen.
  stopSweep = startReconcileSweep(app.log);
  // Deletes expired completed todos, so GET /todos stays read-only.
  stopTodoPurge = startTodoPurgeSweep(app.log);
  // Finishes the side effects of completions and reopens whose process died
  // before it could (a repeating task's next occurrence).
  stopTodoEffects = startTodoEffectsSweep(app.log);
  // Rebuilds purchase items whose rebuild a process died before finishing.
  stopPurchaseProjection = startPurchaseProjectionSweep(app.log);
  // Tags the cuisine of recipes saved before Phase 6 T3, and of any whose tag failed. Only with a model.
  if (app.llm && app.cuisineTagger) {
    stopCuisineSweep = startCuisineSweep(app.log, { tagger: app.cuisineTagger, llm: app.llm });
  }

  // Writes the ledger effects of cart sends whose process died before it could, after repairing a send a restart
  // left stuck. Only with Kroger.
  if (app.cartRuns) {
    stopCartEffects = startCartEffectsSweep(app.cartRuns, app.log);
  }

  await app.listen({ port: env.PORT, host: "0.0.0.0" });
}

main().catch(async (error: unknown) => {
  // Startup failed because shutdown closed things under it; the signal
  // handler owns the exit.
  if (shuttingDown) return;
  shuttingDown = true;

  if (error instanceof MongoServerSelectionError) {
    console.error("Failed to connect to MongoDB.");
    // Never the raw URI: a deployed one carries the database password, and this goes to the platform's logs.
    console.error(`Connection target: ${describeMongoTarget(env)}`);
    console.error("Make sure MongoDB is running, then retry the backend.");
    console.error("Quick start: run 'pnpm mongo:up' from the repository root.");
    console.error(error.message);
  } else {
    console.error(error);
  }

  // e.g. listen failed with EADDRINUSE while the startup pass is mid-batch.
  await cleanup().catch((cleanupError: unknown) => console.error("Cleanup after failed startup failed:", cleanupError));
  process.exit(1);
});
