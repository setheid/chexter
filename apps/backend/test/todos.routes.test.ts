import type { FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, ListTodosResponse, Todo } from "@todo-app/shared";

import { todosCollection } from "../src/db/collections";
import { getDb } from "../src/db/mongo";
import { deleteBucket } from "../src/modules/buckets/service";
import { purgeExpiredCompletedTodos, startTodoPurgeSweep } from "../src/modules/todos/service";
import { originalCollectionMethod } from "./helpers/collection-methods";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;
let userId: ObjectId;

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  ({ cookies, userId } = await createUserSession(app));
});

async function insertTodo(overrides: Record<string, unknown>) {
  const now = new Date();
  const doc = {
    userId,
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

    const response = await app.inject({ method: "GET", url: "/api/todos", cookies });
    expect(response.json<ListTodosResponse>().todos).toHaveLength(0);
    // GET is exempt from the Origin check, so it must not delete anything.
    expect(await getDb().collection("todos").countDocuments()).toBe(1);
  });

  it("purges only expired completed todos with a due date", async () => {
    const day = 24 * 60 * 60 * 1000;
    await insertTodo({
      title: "Expired",
      status: "completed",
      dueDate: new Date(),
      completedAt: new Date(Date.now() - 8 * day),
    });
    await insertTodo({
      title: "Recent",
      status: "completed",
      dueDate: new Date(),
      completedAt: new Date(Date.now() - 2 * day),
    });
    await insertTodo({
      title: "No due date",
      status: "completed",
      dueDate: null,
      completedAt: new Date(Date.now() - 365 * day),
    });
    await insertTodo({ title: "Active" });

    expect(await purgeExpiredCompletedTodos()).toBe(1);
    const titles = (await todosCollection().find().toArray()).map((todo) => todo.title);
    expect(titles.sort()).toEqual(["Active", "No due date", "Recent"]);
  });

  it("runs the purge sweep at startup and stops cleanly", async () => {
    await insertTodo({
      status: "completed",
      dueDate: new Date(),
      completedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
    });
    const log = { info: vi.fn(), error: vi.fn() };

    await startTodoPurgeSweep(log)();

    expect(await getDb().collection("todos").countDocuments()).toBe(0);
    expect(log.info).toHaveBeenCalledWith({ deleted: 1 }, "Purged expired completed todos");
    expect(log.error).not.toHaveBeenCalled();
  });

  it("keeps a completed todo with a due date that was completed less than 7 days ago", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await insertTodo({
      title: "Recently completed",
      status: "completed",
      dueDate: new Date(),
      completedAt: twoDaysAgo,
    });

    const response = await app.inject({ method: "GET", url: "/api/todos", cookies });
    expect(response.json<ListTodosResponse>().todos).toHaveLength(1);
  });

  it("never removes a completed todo with no due date, regardless of age", async () => {
    const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    await insertTodo({
      title: "Completed with no due date",
      status: "completed",
      dueDate: null,
      completedAt: oneYearAgo,
    });

    const response = await app.inject({ method: "GET", url: "/api/todos", cookies });
    expect(response.json<ListTodosResponse>().todos).toHaveLength(1);
  });
});

describe("todos and a concurrently deleted bucket", () => {
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: originHeaders, cookies, payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload });

  /** Delete `bucketId` (as deleteBucket does) just before the next todos write of `method` lands. */
  function deleteBucketBeforeTodoWrite(method: "insertOne" | "updateOne", bucketId: string) {
    const original = originalCollectionMethod(method);
    const spy = vi.spyOn(Collection.prototype, method).mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "todos") {
        spy.mockRestore();
        await deleteBucket(userId, new ObjectId(bucketId));
      }
      return original.apply(this, args);
    } as never);
    return spy;
  }

  it("does not leave a new todo pointing at a bucket deleted after the ownership check", async () => {
    const bucket = (await post("/api/buckets", { name: "Errands", color: "#FF8800" })).json<Bucket>();
    const spy = deleteBucketBeforeTodoWrite("insertOne", bucket.id);
    try {
      const response = await post("/api/todos", { title: "Late", bucketId: bucket.id, dueDate: null });
      expect(response.statusCode).toBe(404);
    } finally {
      spy.mockRestore();
    }
    expect(await todosCollection().countDocuments({ bucketId: new ObjectId(bucket.id) })).toBe(0);
  });

  it("takes back a move to a bucket deleted after the ownership check", async () => {
    const bucket = (await post("/api/buckets", { name: "Errands", color: "#FF8800" })).json<Bucket>();
    const todo = (await post("/api/todos", { title: "Move me", bucketId: null, dueDate: null })).json<Todo>();
    const spy = deleteBucketBeforeTodoWrite("updateOne", bucket.id);
    try {
      const response = await patch(`/api/todos/${todo.id}`, { bucketId: bucket.id, title: "Moved" });
      expect(response.statusCode).toBe(404);
    } finally {
      spy.mockRestore();
    }
    expect(await todosCollection().countDocuments({ bucketId: new ObjectId(bucket.id) })).toBe(0);
    const after = await todosCollection().findOne({ _id: new ObjectId(todo.id) });
    expect(after?.bucketId).toBeNull();
    expect(after?.title).toBe("Move me");
  });
});

describe("due dates", () => {
  const post = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/api/todos", headers: originHeaders, cookies, payload });
  const patch = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/api/todos/${id}`, headers: originHeaders, cookies, payload });
  const storedDueDate = async (id: string) => (await todosCollection().findOne({ _id: new ObjectId(id) }))?.dueDate;

  it("stores a due date as the UTC midnight of its calendar date", async () => {
    const created = (
      await post({ title: "Water plants", bucketId: null, dueDate: "2026-11-23T00:00:00.000Z" })
    ).json<Todo>();
    expect(created.dueDate).toBe("2026-11-23T00:00:00.000Z");
    expect(await storedDueDate(created.id)).toEqual(new Date("2026-11-23T00:00:00.000Z"));
  });

  it.each([
    // Auckland's local midnight of Nov 23 as an instant: cut to its UTC date, it would be Nov 22.
    ["a time of day", "2026-11-22T11:00:00.000Z"],
    ["an offset", "2026-11-23T00:00:00.000+13:00"],
    ["a bare date", "2026-11-23"],
    ["a date that doesn't exist", "2026-02-30T00:00:00.000Z"],
  ])("refuses a due date with %s, on create and on update", async (_what, dueDate) => {
    expect((await post({ title: "Water plants", bucketId: null, dueDate })).statusCode).toBe(400);

    const created = (
      await post({ title: "Water plants", bucketId: null, dueDate: "2026-11-23T00:00:00.000Z" })
    ).json<Todo>();
    expect((await patch(created.id, { dueDate })).statusCode).toBe(400);
    expect(await storedDueDate(created.id)).toEqual(new Date("2026-11-23T00:00:00.000Z"));
  });

  it("leaves the due date alone on an update that doesn't send one, and clears it on null", async () => {
    const created = (
      await post({ title: "Water plants", bucketId: null, dueDate: "2026-11-23T00:00:00.000Z" })
    ).json<Todo>();
    expect((await patch(created.id, { title: "Water the plants" })).json<Todo>().dueDate).toBe(
      "2026-11-23T00:00:00.000Z",
    );
    expect((await patch(created.id, { dueDate: null })).json<Todo>().dueDate).toBeNull();
  });
});

describe("positions for new and newly flagged todos", () => {
  const post = (payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/api/todos", headers: originHeaders, cookies, payload });
  const patch = (id: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/api/todos/${id}`, headers: originHeaders, cookies, payload });

  it("puts a new todo after every other one, even after a deletion", async () => {
    const first = (await post({ title: "First", bucketId: null, dueDate: null })).json<Todo>();
    const second = (await post({ title: "Second", bucketId: null, dueDate: null })).json<Todo>();
    await app.inject({ method: "DELETE", url: `/api/todos/${first.id}`, headers: originHeaders, cookies });

    const third = (await post({ title: "Third", bucketId: null, dueDate: null })).json<Todo>();
    expect(third.priorityOrder).toBeGreaterThan(second.priorityOrder);
  });

  it("puts a newly flagged todo after every flagged one, even after an unflag", async () => {
    // Created first, so a tie on priorityOrder would sort it ahead of the others.
    const late = (await post({ title: "Late", bucketId: null, dueDate: null })).json<Todo>();
    const a = (await post({ title: "A", bucketId: null, dueDate: null, isFlagged: true })).json<Todo>();
    const b = (
      await patch((await post({ title: "B", bucketId: null, dueDate: null })).json<Todo>().id, { isFlagged: true })
    ).json<Todo>();
    await patch(a.id, { isFlagged: false });

    const flagged = (await patch(late.id, { isFlagged: true })).json<Todo>();
    expect(flagged.priorityOrder).toBeGreaterThan(b.priorityOrder);
  });
});

describe("reorder", () => {
  const priorityOrders = async () =>
    (await app.inject({ method: "GET", url: "/api/todos", cookies }))
      .json<ListTodosResponse>()
      .todos.map((todo) => [todo.id, todo.priorityOrder]);

  it("skips malformed ids instead of failing the request", async () => {
    const first = await insertTodo({ title: "First", priorityOrder: 0 });
    const second = await insertTodo({ title: "Second", priorityOrder: 1 });

    const response = await app.inject({
      method: "POST",
      url: "/api/todos/reorder",
      headers: originHeaders,
      cookies,
      payload: { orderedIds: ["not-an-id", second, first] },
    });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    expect(await priorityOrders()).toEqual([
      [second, 1],
      [first, 2],
    ]);
  });

  it("accepts a list of only malformed ids", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/todos/reorder",
      headers: originHeaders,
      cookies,
      payload: { orderedIds: ["not-an-id"] },
    });

    expect(response.statusCode).toBe(204);
  });

  it("is not undone by an update that read the todo before the reorder saved", async () => {
    const first = await insertTodo({ title: "First", isFlagged: true, priorityOrder: 0 });
    const second = await insertTodo({ title: "Second", isFlagged: true, priorityOrder: 1 });

    // The PATCH reads `first`, then the reorder lands before the PATCH writes.
    const original = originalCollectionMethod("updateOne");
    const spy = vi.spyOn(Collection.prototype, "updateOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "todos") {
        spy.mockRestore();
        await todosCollection().bulkWrite([
          { updateOne: { filter: { _id: new ObjectId(second) }, update: { $set: { priorityOrder: 0 } } } },
          { updateOne: { filter: { _id: new ObjectId(first) }, update: { $set: { priorityOrder: 1 } } } },
        ]);
      }
      return original.apply(this, args);
    } as never);
    try {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/todos/${first}`,
        headers: originHeaders,
        cookies,
        payload: { notes: "Edited before the reorder saved" },
      });
      expect(response.statusCode).toBe(200);
    } finally {
      spy.mockRestore();
    }

    expect(await priorityOrders()).toEqual([
      [second, 0],
      [first, 1],
    ]);
  });
});

describe("old and malformed stored todos", () => {
  const listTodos = async () => {
    const response = await app.inject({ method: "GET", url: "/api/todos", cookies });
    return { statusCode: response.statusCode, todos: response.json<ListTodosResponse>().todos };
  };

  async function insertOldTodo(title: string) {
    const id = await insertTodo({ title });
    await todosCollection().updateOne({ _id: new ObjectId(id) }, { $unset: { notes: "", isFlagged: "", source: "" } });
    return id;
  }

  it("lists a todo stored without notes, isFlagged or source, with their defaults", async () => {
    const id = await insertOldTodo("Old");

    const { statusCode, todos } = await listTodos();
    expect(statusCode).toBe(200);
    expect(todos).toMatchObject([{ id, notes: null, isFlagged: false, source: "manual" }]);
  });

  it("leaves a stored todo that fails the schema out of the list, and lists the rest", async () => {
    await insertTodo({ title: "Broken", status: "bogus" });
    const good = await insertTodo({ title: "Good" });

    const { statusCode, todos } = await listTodos();
    expect(statusCode).toBe(200);
    expect(todos.map((todo) => todo.id)).toEqual([good]);
  });

  it("updates a todo stored without isFlagged", async () => {
    const id = await insertOldTodo("Old");
    const response = await app.inject({
      method: "PATCH",
      url: `/api/todos/${id}`,
      headers: originHeaders,
      cookies,
      payload: { title: "Renamed" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<Todo>()).toMatchObject({ title: "Renamed", isFlagged: false, source: "manual" });
  });
});
