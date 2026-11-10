import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getDb } from "../src/db/mongo";
import { authenticate, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  cookies = await authenticate(app);
});

async function insertTodo(overrides: Record<string, unknown>) {
  const now = new Date();
  const doc = {
    title: "Todo",
    notes: null,
    bucketId: null,
    status: "active",
    isFlagged: false,
    source: "manual",
    dueDate: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  const result = await getDb().collection("todos").insertOne(doc);
  return result.insertedId.toHexString();
}

describe("completed due-date todo cleanup", () => {
  it("removes a completed todo with a due date once it's been completed for more than 7 days", async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await insertTodo({ title: "Old completed", status: "completed", dueDate: new Date(), completedAt: eightDaysAgo });

    const response = await app.inject({ method: "GET", url: "/todos", cookies });
    expect(response.json().todos).toHaveLength(0);
  });

  it("keeps a completed todo with a due date that was completed less than 7 days ago", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await insertTodo({ title: "Recently completed", status: "completed", dueDate: new Date(), completedAt: twoDaysAgo });

    const response = await app.inject({ method: "GET", url: "/todos", cookies });
    expect(response.json().todos).toHaveLength(1);
  });

  it("never removes a completed todo with no due date, regardless of age", async () => {
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    await insertTodo({ title: "Completed with no due date", status: "completed", dueDate: null, completedAt: oneYearAgo });

    const response = await app.inject({ method: "GET", url: "/todos", cookies });
    expect(response.json().todos).toHaveLength(1);
  });
});
