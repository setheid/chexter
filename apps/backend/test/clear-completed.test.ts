import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Bucket, ClearCompletedResponse, ListTodosResponse, Todo } from "@todo-app/shared";
import type { ListPurchaseItemsResponse } from "@todo-app/shared/purchases";

import { bucketsCollection, todosCollection } from "../src/db/collections";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

/** "Clear completed" on a list: `DELETE /api/buckets/:id/completed`. */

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

const TODAY = new Date().toISOString().slice(0, 10);

function request(method: "GET" | "POST" | "DELETE", url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: method === "GET" ? {} : originHeaders, cookies, payload });
}

async function createBucket(name: string): Promise<Bucket> {
  const response = await request("POST", "/api/buckets", { name, color: "#FF8800" });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Bucket>();
}

async function createTask(title: string, bucketId: string | null, extra: Record<string, unknown> = {}): Promise<Todo> {
  const response = await request("POST", "/api/todos", { title, bucketId, dueDate: null, ...extra });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Todo>();
}

async function complete(id: string): Promise<void> {
  const response = await request("POST", `/api/todos/${id}/complete`, { today: TODAY });
  expect(response.statusCode, response.body).toBe(200);
}

async function clear(bucketId: string) {
  return request("DELETE", `/api/buckets/${bucketId}/completed`);
}

async function titles(): Promise<string[]> {
  const response = await request("GET", "/api/todos");
  return response
    .json<ListTodosResponse>()
    .todos.map((todo) => todo.title)
    .sort();
}

describe("clearing a list's completed tasks", () => {
  it("deletes only the list's completed tasks, and names them", async () => {
    const errands = await createBucket("Errands");
    const home = await createBucket("Home");
    const stamps = await createTask("Stamps", errands.id);
    const books = await createTask("Return books", errands.id);
    await createTask("Haircut", errands.id);
    const dishes = await createTask("Dishes", home.id);
    const loose = await createTask("Call Sam", null);
    for (const task of [stamps, books, dishes, loose]) await complete(task.id);

    const response = await clear(errands.id);

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<ClearCompletedResponse>().deletedIds.sort()).toEqual([stamps.id, books.id].sort());
    expect(await titles()).toEqual(["Call Sam", "Dishes", "Haircut"]);
  });

  it("answers an empty list when nothing is completed, and deletes nothing", async () => {
    const errands = await createBucket("Errands");
    await createTask("Haircut", errands.id);

    const response = await clear(errands.id);

    expect(response.statusCode).toBe(200);
    expect(response.json<ClearCompletedResponse>()).toEqual({ deletedIds: [] });
    expect(await titles()).toEqual(["Haircut"]);
  });

  it("is a 404 for a list that doesn't exist, and a 400 for an id that isn't one", async () => {
    expect((await clear(new ObjectId().toHexString())).statusCode).toBe(404);
    expect((await clear("not-an-id")).statusCode).toBe(400);
  });

  it("keeps a completed task whose completion's effects are still pending", async () => {
    const errands = await createBucket("Errands");
    const stamps = await createTask("Stamps", errands.id);
    const books = await createTask("Return books", errands.id);
    await complete(stamps.id);
    await complete(books.id);
    // As a run that died mid-effects leaves it, for the sweep to finish.
    await todosCollection().updateOne({ _id: new ObjectId(books.id) }, { $set: { effectsPendingSince: new Date() } });

    const response = await clear(errands.id);

    expect(response.json<ClearCompletedResponse>().deletedIds).toEqual([stamps.id]);
    expect(await titles()).toEqual(["Return books"]);
  });

  it("keeps a repeating task's next occurrence", async () => {
    const errands = await createBucket("Errands");
    const water = await createTask("Water plants", errands.id, {
      dueDate: `${TODAY}T00:00:00.000Z`,
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    await complete(water.id);

    const response = await clear(errands.id);

    expect(response.json<ClearCompletedResponse>().deletedIds).toEqual([water.id]);
    const left = (await request("GET", "/api/todos")).json<ListTodosResponse>().todos;
    expect(left).toMatchObject([{ title: "Water plants", status: "active" }]);
  });

  it("keeps what a cleared Groceries task bought in Purchase history", async () => {
    const now = new Date();
    const { insertedId: groceriesId } = await bucketsCollection().insertOne({
      userId,
      name: "Groceries",
      type: "shopping",
      color: "#00B8C4",
      sortOrder: 0,
      archivedAt: null,
      system: "groceries",
      createdAt: now,
      updatedAt: now,
    });
    const milk = await createTask("Milk", groceriesId.toHexString());
    await complete(milk.id);

    expect((await clear(groceriesId.toHexString())).json<ClearCompletedResponse>().deletedIds).toEqual([milk.id]);

    const items = (await request("GET", "/api/purchases")).json<ListPurchaseItemsResponse>().items;
    expect(items).toMatchObject([{ itemKey: "milk", totalPurchases: 1 }]);
  });

  it("needs a session", async () => {
    const errands = await createBucket("Errands");
    const response = await app.inject({
      method: "DELETE",
      url: `/api/buckets/${errands.id}/completed`,
      headers: originHeaders,
    });
    expect(response.statusCode).toBe(401);
  });
});
