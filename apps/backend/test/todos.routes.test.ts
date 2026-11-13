import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDb } from "../src/db/mongo";
import { purgeExpiredCompletedTodos, startTodoPurgeSweep } from "../src/modules/todos/service";
import { createUserSession, resetDb, startTestServer, stopTestServer } from "./helpers/server";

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
  cookies = (await createUserSession(app)).cookies;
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
  it("hides a completed todo with a due date once it's been completed for more than 7 days", async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await insertTodo({ title: "Old completed", status: "completed", dueDate: new Date(), completedAt: eightDaysAgo });

    const response = await app.inject({ method: "GET", url: "/todos", cookies });
    expect(response.json().todos).toHaveLength(0);
    // GET is exempt from the Origin check, so it must not delete anything.
    expect(await getDb().collection("todos").countDocuments()).toBe(1);
  });

  it("purges only expired completed todos with a due date", async () => {
    const day = 24 * 60 * 60 * 1000;
    await insertTodo({ title: "Expired", status: "completed", dueDate: new Date(), completedAt: new Date(Date.now() - 8 * day) });
    await insertTodo({ title: "Recent", status: "completed", dueDate: new Date(), completedAt: new Date(Date.now() - 2 * day) });
    await insertTodo({ title: "No due date", status: "completed", dueDate: null, completedAt: new Date(Date.now() - 365 * day) });
    await insertTodo({ title: "Active" });

    expect(await purgeExpiredCompletedTodos()).toBe(1);
    const titles = (await getDb().collection("todos").find().toArray()).map((todo) => todo.title);
    expect(titles.sort()).toEqual(["Active", "No due date", "Recent"]);
  });

  it("runs the purge sweep at startup and stops cleanly", async () => {
    await insertTodo({ status: "completed", dueDate: new Date(), completedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) });
    const log = { info: vi.fn(), error: vi.fn() };

    await startTodoPurgeSweep(log)();

    expect(await getDb().collection("todos").countDocuments()).toBe(0);
    expect(log.info).toHaveBeenCalledWith({ deleted: 1 }, "Purged expired completed todos");
    expect(log.error).not.toHaveBeenCalled();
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
