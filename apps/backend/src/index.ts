import { MongoServerSelectionError } from "mongodb";

import { env } from "./config/env";
import { ensureIndexes } from "./db/collections";
import { connectMongo } from "./db/mongo";
import { seedMealPlanningData } from "./db/seed";
import { warmPasswordHasher } from "./lib/passwords";
import { buildApp } from "./app";

async function main() {
  await connectMongo(env.MONGODB_URI, env.MONGODB_DB_NAME);
  await ensureIndexes();
  await seedMealPlanningData();
  await warmPasswordHasher();

  const app = buildApp();
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
}

main().catch((error: unknown) => {
  if (error instanceof MongoServerSelectionError) {
    console.error("Failed to connect to MongoDB.");
    console.error(`Connection target: ${env.MONGODB_URI}`);
    console.error("Make sure MongoDB is running, then retry the backend.");
    console.error("Quick start: run 'pnpm mongo:up' from the repository root.");
    console.error(error.message);
    process.exit(1);
  }

  console.error(error);
  process.exit(1);
});