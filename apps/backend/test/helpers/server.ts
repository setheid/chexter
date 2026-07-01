import { MongoMemoryServer } from "mongodb-memory-server";
import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app";
import { closeMongo, connectMongo, getDb } from "../../src/db/mongo";
import { ensureIndexes } from "../../src/db/collections";

const TEST_DB_NAME = "todo_app_test";

export type TestContext = {
  app: FastifyInstance;
  cookies: Record<string, string>;
};

let mongo: MongoMemoryServer | null = null;
let app: FastifyInstance | null = null;

/** Boot an in-memory MongoDB and a ready Fastify app. Call from beforeAll. */
export async function startTestServer(): Promise<FastifyInstance> {
  mongo = await MongoMemoryServer.create();
  await connectMongo(mongo.getUri(), TEST_DB_NAME);
  await ensureIndexes();
  app = buildApp();
  await app.ready();
  return app;
}

/** Tear everything down. Call from afterAll. */
export async function stopTestServer(): Promise<void> {
  if (app) {
    await app.close();
    app = null;
  }
  await closeMongo();
  if (mongo) {
    await mongo.stop();
    mongo = null;
  }
}

/** Drop every document so each test starts clean. Call from beforeEach. */
export async function resetDb(): Promise<void> {
  const collections = await getDb().collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

/**
 * Authenticate against the real /auth/claim route and return the session cookie
 * map suitable for passing to `app.inject({ cookies })`.
 */
export async function authenticate(instance: FastifyInstance): Promise<Record<string, string>> {
  const response = await instance.inject({
    method: "POST",
    url: "/auth/claim",
    payload: { pass: "test-passcode" },
  });

  if (response.statusCode !== 200) {
    throw new Error(`Failed to authenticate test session: ${response.statusCode} ${response.body}`);
  }

  const cookies: Record<string, string> = {};
  for (const cookie of response.cookies) {
    cookies[cookie.name] = cookie.value;
  }
  return cookies;
}
