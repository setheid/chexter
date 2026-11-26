import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  addDays,
  DAY_MS,
  dayToIso,
  recurrenceSuggestionSchema,
  taskTitleKey,
  TITLE_KEY_MAX_LENGTH,
  utcDay,
  type CompleteTodoResponse,
  type Todo,
} from "@todo-app/shared";
import type { Profile } from "@todo-app/shared/profile";

import { profilesCollection, taskCompletionsCollection, todosCollection } from "../src/db/collections";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

/**
 * Repeat suggestions (Phase 4 T10): completing a task logs it, and a third
 * completion on a regular cadence offers to make it repeat. Task titles are
 * invented.
 */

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

// The server's date, which the client's `today` must be within a day of.
const TODAY = utcDay();

function request(method: "GET" | "POST" | "DELETE", url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: originHeaders, cookies, payload });
}

async function create(title = "Water plants", fields: Record<string, unknown> = {}): Promise<Todo> {
  const response = await request("POST", "/api/todos", { title, bucketId: null, dueDate: null, ...fields });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Todo>();
}

async function complete(id: string, today = TODAY): Promise<CompleteTodoResponse> {
  const response = await request("POST", `/api/todos/${id}/complete`, { today });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CompleteTodoResponse>();
}

/** Logs an earlier completion of `titleKey`, `daysAgo` days before today, as a task completed then would have. */
async function completedBefore(titleKey: string, ...daysAgo: number[]) {
  await taskCompletionsCollection().insertMany(
    daysAgo.map((days) => ({
      userId,
      todoId: new ObjectId(),
      titleKey,
      day: addDays(TODAY, -days),
      completedAt: new Date(Date.now() - days * DAY_MS),
    })),
  );
}

/** Creates a task and completes it today, after its title was done `daysAgo` days ago. */
async function completeAfter(daysAgo: number[], title = "Water plants", fields: Record<string, unknown> = {}) {
  await completedBefore("water plants", ...daysAgo);
  const todo = await create(title, fields);
  return complete(todo.id);
}

describe("the completion log", () => {
  it("logs a completed task under its title key, once however often it's completed", async () => {
    const todo = await create("  Water   PLANTS! ");
    await complete(todo.id);
    await complete(todo.id);

    expect(
      await taskCompletionsCollection()
        .find({}, { projection: { _id: 0 } })
        .toArray(),
    ).toEqual([
      {
        userId,
        todoId: new ObjectId(todo.id),
        titleKey: "water plants",
        day: TODAY,
        completedAt: expect.any(Date) as Date,
      },
    ]);
  });

  it("logs the day the client completed it on", async () => {
    const yesterday = addDays(TODAY, -1);
    const todo = await create();
    await complete(todo.id, yesterday);
    expect((await taskCompletionsCollection().findOne())?.day).toBe(yesterday);
  });

  it("takes a reopened task's completion back out", async () => {
    const todo = await create();
    await complete(todo.id);
    const response = await request("POST", `/api/todos/${todo.id}/reopen`);

    expect(response.statusCode).toBe(200);
    expect(await taskCompletionsCollection().countDocuments()).toBe(0);
  });

  it("leaves out a meal plan's tasks", async () => {
    const todo = await create("Chicken thighs", { source: "mealPlan" });
    await complete(todo.id);
    expect(await taskCompletionsCollection().countDocuments()).toBe(0);
  });

  it("keeps a completion after its task is deleted", async () => {
    const todo = await create();
    await complete(todo.id);
    expect((await request("DELETE", `/api/todos/${todo.id}`)).statusCode).toBe(204);
    expect(await taskCompletionsCollection().countDocuments()).toBe(1);
  });
});

describe("a repeat suggestion", () => {
  it("comes with a third weekly completion, due a week after today", async () => {
    const { recurrenceSuggestion } = await completeAfter([14, 7]);

    expect(recurrenceSuggestion).toEqual({
      titleKey: "water plants",
      freq: "weekly",
      interval: 1,
      nextDueDate: dayToIso(addDays(TODAY, 7)),
    });
  });

  it.each([
    ["daily", [2, 1], { freq: "daily", interval: 1 }, 1],
    ["every 2 weeks", [28, 14], { freq: "weekly", interval: 2 }, 14],
  ])("names the cadence: %s", async (_, daysAgo, cadence, dueIn) => {
    const { recurrenceSuggestion } = await completeAfter(daysAgo);
    expect(recurrenceSuggestion).toEqual({
      titleKey: "water plants",
      ...cadence,
      nextDueDate: dayToIso(addDays(TODAY, dueIn)),
    });
  });

  it("isn't offered for a second completion, or gaps that fit no cadence", async () => {
    expect((await completeAfter([7])).recurrenceSuggestion).toBeNull();
    await taskCompletionsCollection().deleteMany({});
    expect((await completeAfter([10, 7])).recurrenceSuggestion).toBeNull();
  });

  it("reads the last three days, counting a day done twice once", async () => {
    expect((await completeAfter([30, 21, 14, 7, 7])).recurrenceSuggestion).toMatchObject({ freq: "weekly" });
  });

  it("counts another title's completions apart", async () => {
    await completedBefore("feed the cat", 14, 7);
    expect((await complete((await create()).id)).recurrenceSuggestion).toBeNull();
  });

  it("isn't offered for a task that already repeats", async () => {
    const response = await completeAfter([14, 7], "Water plants", {
      dueDate: dayToIso(TODAY),
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    expect(response.nextOccurrence).not.toBeNull();
    expect(response.recurrenceSuggestion).toBeNull();
  });

  it("isn't offered when another active task of the same title repeats", async () => {
    await create("water plants.", {
      dueDate: dayToIso(addDays(TODAY, 3)),
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    expect((await completeAfter([14, 7])).recurrenceSuggestion).toBeNull();
  });

  it("isn't offered for a meal plan's task", async () => {
    expect((await completeAfter([14, 7], "Water plants", { source: "mealPlan" })).recurrenceSuggestion).toBeNull();
  });

  it("isn't offered for a title the user dismissed", async () => {
    expect((await request("POST", "/api/profile/recurrence-dismissals", { titleKey: "Water plants" })).statusCode).toBe(
      204,
    );
    expect((await completeAfter([14, 7])).recurrenceSuggestion).toBeNull();
  });

  it("isn't offered again by a second task of the title done the same day", async () => {
    expect((await completeAfter([14, 7])).recurrenceSuggestion).not.toBeNull();
    const again = await create("Water plants");
    expect((await complete(again.id)).recurrenceSuggestion).toBeNull();
  });

  it("is offered for a title whose key outgrows the title limit, with the key cut to fit", async () => {
    // NFKC makes each "ﷺ" 18 characters, so this 20-character title's key would be 360.
    const title = "ﷺ".repeat(20);
    const titleKey = taskTitleKey(title);
    await completedBefore(titleKey, 14, 7);
    const { recurrenceSuggestion } = await complete((await create(title)).id);

    expect(recurrenceSuggestion?.titleKey).toBe(titleKey);
    expect(titleKey.length).toBeLessThanOrEqual(TITLE_KEY_MAX_LENGTH);
    expect(recurrenceSuggestionSchema.safeParse(recurrenceSuggestion).success).toBe(true);
  });

  it("isn't offered again by a repeated complete", async () => {
    const { todo } = await completeAfter([14, 7]);
    expect((await complete(todo.id)).recurrenceSuggestion).toBeNull();
  });

  it("does nothing until it's accepted", async () => {
    await completeAfter([14, 7]);
    const todos = await todosCollection().find({ userId }).toArray();
    expect(todos.map(({ title, status, recurrence }) => [title, status, recurrence ?? null])).toEqual([
      ["Water plants", "completed", null],
    ]);
  });
});

describe("POST /api/profile/recurrence-dismissals", () => {
  async function dismissals(): Promise<string[]> {
    return (await request("GET", "/api/profile")).json<Profile>().recurrenceDismissals;
  }

  it("needs a session", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/profile/recurrence-dismissals",
      headers: originHeaders,
      payload: { titleKey: "water plants" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("needs the Origin check like every other write", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/profile/recurrence-dismissals",
      cookies,
      payload: { titleKey: "water plants" },
    });
    expect(response.statusCode).toBe(403);
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("adds the title's key once, newest last, and leaves the preferences unsaved", async () => {
    for (const titleKey of ["Water plants!", "Take out the bins", "water  plants"]) {
      expect((await request("POST", "/api/profile/recurrence-dismissals", { titleKey })).statusCode).toBe(204);
    }

    expect(await dismissals()).toEqual(["take out the bins", "water plants"]);
    expect((await request("GET", "/api/profile")).json<Profile>().updatedAt).toBeNull();
  });

  it("keeps the newest 500", async () => {
    const now = new Date();
    const stored = Array.from({ length: 500 }, (_, index) => `task ${index}`);
    await profilesCollection().insertOne({ userId, recurrenceDismissals: stored, createdAt: now, updatedAt: now });

    await request("POST", "/api/profile/recurrence-dismissals", { titleKey: "Water plants" });

    const kept = await dismissals();
    expect(kept).toHaveLength(500);
    expect(kept[0]).toBe("task 1");
    expect(kept.at(-1)).toBe("water plants");
  });

  it.each(["$50 to landlord", "$", "$$ROOT"])("stores %j as written, not as a field path", async (title) => {
    const response = await request("POST", "/api/profile/recurrence-dismissals", { titleKey: title });
    expect(response.statusCode, response.body).toBe(204);
    await request("POST", "/api/profile/recurrence-dismissals", { titleKey: title });

    expect(await dismissals()).toEqual([title.toLowerCase()]);
  });

  it("stops the offer for a title starting with $", async () => {
    await request("POST", "/api/profile/recurrence-dismissals", { titleKey: "$50 to landlord" });
    await completedBefore("$50 to landlord", 14, 7);
    const todo = await create("$50 to landlord");
    expect((await complete(todo.id)).recurrenceSuggestion).toBeNull();
  });

  it("drops only the stored keys that are bad", async () => {
    const now = new Date();
    await profilesCollection().insertOne({
      userId,
      recurrenceDismissals: ["water plants", null, "", "take out the bins"] as never,
      createdAt: now,
      updatedAt: now,
    });
    expect(await dismissals()).toEqual(["water plants", "take out the bins"]);
  });

  it("replaces a stored list that isn't a list", async () => {
    const now = new Date();
    await profilesCollection().insertOne({
      userId,
      recurrenceDismissals: "water plants" as never,
      createdAt: now,
      updatedAt: now,
    });
    expect(await dismissals()).toEqual([]);

    await request("POST", "/api/profile/recurrence-dismissals", { titleKey: "Water plants" });
    expect(await dismissals()).toEqual(["water plants"]);
  });

  it("refuses a title with nothing in it, or another field", async () => {
    for (const payload of [{ titleKey: " !! " }, { titleKey: "a", extra: 1 }, {}]) {
      expect((await request("POST", "/api/profile/recurrence-dismissals", payload)).statusCode).toBe(400);
    }
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("isn't writable through PATCH", async () => {
    const response = await app.inject({
      method: "PATCH",
      url: "/api/profile",
      headers: originHeaders,
      cookies,
      payload: { recurrenceDismissals: ["water plants"] },
    });
    expect(response.statusCode).toBe(400);
  });
});
