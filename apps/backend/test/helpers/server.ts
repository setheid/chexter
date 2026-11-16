import type { UserRole } from "@todo-app/shared";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";

import { buildApp, type BuildAppOptions } from "../../src/app";
import { closeMongo, connectMongo, getDb } from "../../src/db/mongo";
import { ensureIndexes, usersCollection } from "../../src/db/collections";
import { hashPassword } from "../../src/lib/passwords";

const TEST_DB_NAME = "todo_app_test";

/**
 * The Origin header the CSRF check expects (FRONTEND_ORIGIN in vitest.config).
 * Every POST/PATCH/PUT/DELETE in a test must send it, as a browser would:
 * `app.inject({ method: "POST", headers: originHeaders, ... })`.
 */
export const TEST_ORIGIN = "http://localhost:5173";
export const originHeaders = { origin: TEST_ORIGIN } as const;

let mongo: MongoMemoryServer | null = null;
let app: FastifyInstance | null = null;

/** Boot an in-memory MongoDB and a ready Fastify app. Call from beforeAll. */
export async function startTestServer(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  mongo = await MongoMemoryServer.create();
  await connectMongo(mongo.getUri(), TEST_DB_NAME);
  await ensureIndexes();
  app = buildApp(options);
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

/** The password every helper-made user signs in with. */
export const TEST_PASSWORD = "correct horse battery staple";

export type TestUserOptions = {
  role?: UserRole;
  email?: string;
  displayName?: string;
  /** A pending user is mid-signup, with a reserved invite; login refuses it. */
  status?: "active" | "pending";
};

export type TestUserSession = {
  userId: ObjectId;
  email: string;
  role: UserRole;
  /** The session cookie map, for `app.inject({ cookies })`. */
  cookies: Record<string, string>;
};

// argon2 is deliberately slow; hash the shared password once per test file.
// A failed hash is not cached, so one transient error can't fail every later test.
let testPasswordHash: Promise<string> | null = null;
function getTestPasswordHash(): Promise<string> {
  testPasswordHash ??= hashPassword(TEST_PASSWORD).catch((error: unknown) => {
    testPasswordHash = null;
    throw error;
  });
  return testPasswordHash;
}

/** The cookie map a response set, for `app.inject({ cookies })`. */
export function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

/**
 * Insert a user (active member unless options say otherwise) whose password
 * is TEST_PASSWORD, directly into the DB. Emails default to a fresh unique
 * address, so repeated calls never collide.
 */
export async function insertTestUser(options: TestUserOptions = {}): Promise<ObjectId> {
  const base = {
    email: options.email ?? `${new ObjectId().toHexString()}@example.com`,
    displayName: options.displayName ?? "Test User",
    passwordHash: await getTestPasswordHash(),
    role: options.role ?? "member",
    createdAt: new Date(),
    invitedBy: null,
  };
  const { insertedId } =
    options.status === "pending"
      ? await usersCollection().insertOne({
          ...base,
          status: "pending",
          inviteId: new ObjectId(),
          pendingSince: new Date(),
        })
      : await usersCollection().insertOne({ ...base, status: "active" });
  return insertedId;
}

// Login is rate limited per client IP, and the app (with its rate-limit store)
// lives for a whole test file, so every helper login comes from its own
// address. 10.250.0.0/16 is kept clear of the ranges suites pick for their own
// per-test IPs.
let loginCounter = 0;
function nextLoginIp(): string {
  loginCounter++;
  return `10.250.${Math.floor(loginCounter / 250) % 250}.${(loginCounter % 250) + 1}`;
}

/**
 * Create an active user and sign it in through the real POST /api/auth/login
 * route. Returns the user and its session cookies. Call it again for a second
 * user (user B in isolation tests).
 */
export async function createUserSession(
  instance: FastifyInstance,
  options: Omit<TestUserOptions, "status"> = {},
): Promise<TestUserSession> {
  const role = options.role ?? "member";
  const email = options.email ?? `${new ObjectId().toHexString()}@example.com`;
  const userId = await insertTestUser({ ...options, role, email });

  const response = await instance.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: originHeaders,
    remoteAddress: nextLoginIp(),
    payload: { email, password: TEST_PASSWORD },
  });
  if (response.statusCode !== 200) {
    throw new Error(`Failed to sign in test user: ${response.statusCode} ${response.body}`);
  }

  return { userId, email, role, cookies: cookiesOf(response) };
}
