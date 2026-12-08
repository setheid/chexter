import type { FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addDays,
  dayToIso,
  utcDay,
  type CompleteTodoResponse,
  type RecurrenceRule,
  type ReopenTodoResponse,
  type Todo,
} from "@todo-app/shared";

import { todosCollection } from "../src/db/collections";
import { nextOccurrenceId, reopenTodo, runEffects, runPendingEffects } from "../src/modules/todos/effects";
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

// The server's date, which `today` must be within a day of.
const TODAY = utcDay();
const daily: RecurrenceRule = { freq: "daily", interval: 1, byWeekday: null };
const weekly: RecurrenceRule = { freq: "weekly", interval: 1, byWeekday: null };

function request(method: "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: originHeaders, cookies, payload });
}

async function create(fields: Record<string, unknown>): Promise<Todo> {
  const response = await request("POST", "/api/todos", { title: "Water plants", bucketId: null, ...fields });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Todo>();
}

/** A repeating task due on `day`. */
function createRepeating(day: string, recurrence: RecurrenceRule = weekly, fields: Record<string, unknown> = {}) {
  return create({ dueDate: dayToIso(day), recurrence, ...fields });
}

function complete(id: string, today = TODAY) {
  return request("POST", `/api/todos/${id}/complete`, { today });
}

async function completed(id: string, today = TODAY): Promise<CompleteTodoResponse> {
  const response = await complete(id, today);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CompleteTodoResponse>();
}

async function reopened(id: string): Promise<ReopenTodoResponse> {
  const response = await request("POST", `/api/todos/${id}/reopen`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ReopenTodoResponse>();
}

function patch(id: string, payload: Record<string, unknown>) {
  return request("PATCH", `/api/todos/${id}`, payload);
}

async function stored(id: string) {
  return todosCollection().findOne({ _id: new ObjectId(id) });
}

/** The user's todos as [title, status, due day], by due day (a derived id may sort before the one it came from). */
async function storedTitles() {
  const todos = (await todosCollection().find({ userId }).toArray()).map((todo) => [
    todo.title,
    todo.status,
    todo.dueDate?.toISOString().slice(0, 10) ?? null,
  ]);
  return todos.sort((left, right) => String(left[2]).localeCompare(String(right[2])));
}

/** The sweep, as it runs once a transition's mark is past the grace period. */
function sweep() {
  return runPendingEffects({
    now: new Date(Date.now() + 2 * 60 * 1000),
    onFailed: (_, error) => {
      throw error;
    },
  });
}

/** Makes the next todos write of `method` fail, as a process dying there would leave things. */
function failNextTodosWrite(method: "insertOne" | "deleteOne") {
  const original = originalCollectionMethod(method);
  const spy = vi.spyOn(Collection.prototype, method).mockImplementation(async function (
    this: Collection,
    ...args: unknown[]
  ) {
    if (this.collectionName === "todos") {
      spy.mockRestore();
      throw new Error("The process died here");
    }
    return original.apply(this, args);
  } as never);
  return spy;
}

describe("creating a repeating task", () => {
  it("starts the series on the due day", async () => {
    const todo = await createRepeating("2026-11-23", { freq: "weekly", interval: 2, byWeekday: [4, 1] });

    expect(todo.recurrence).toEqual({
      freq: "weekly",
      interval: 2,
      byWeekday: [1, 4],
      anchor: "2026-11-23",
      slot: "2026-11-23",
    });
  });

  it("refuses a repeat without a due date", async () => {
    const response = await request("POST", "/api/todos", {
      title: "Water",
      bucketId: null,
      dueDate: null,
      recurrence: daily,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ message: "Something that repeats needs a due date" });
    expect(await todosCollection().countDocuments()).toBe(0);
  });

  it("refuses weekdays on a rule that isn't weekly", async () => {
    const response = await request("POST", "/api/todos", {
      title: "Water",
      bucketId: null,
      dueDate: dayToIso(TODAY),
      recurrence: { freq: "daily", interval: 1, byWeekday: [1] },
    });
    expect(response.statusCode).toBe(400);
  });

  it("lists a task stored before repeats existed as not repeating", async () => {
    const now = new Date();
    await todosCollection().insertOne({
      userId,
      title: "Old",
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
    });

    const response = await app.inject({ method: "GET", url: "/api/todos", cookies });
    expect(response.json<{ todos: Todo[] }>().todos).toMatchObject([{ title: "Old", recurrence: null }]);
  });
});

describe("completing and reopening", () => {
  it("completes a task that doesn't repeat, with no next occurrence", async () => {
    const todo = await create({ dueDate: null });

    const result = await completed(todo.id);

    expect(result.todo).toMatchObject({ id: todo.id, status: "completed" });
    expect(result.todo.completedAt).not.toBeNull();
    expect(result.nextOccurrence).toBeNull();
    expect(await todosCollection().countDocuments()).toBe(1);
    expect((await stored(todo.id))?.effectsPendingSince).toBeNull();
  });

  it("creates the next occurrence of a repeating task, copying what it carries", async () => {
    const bucket = (await request("POST", "/api/buckets", { name: "Home", color: "#112233" })).json<{ id: string }>();
    const todo = await createRepeating(TODAY, weekly, { notes: "Both ferns", bucketId: bucket.id, isFlagged: true });

    const { nextOccurrence } = await completed(todo.id);

    const nextDay = addDays(TODAY, 7);
    expect(nextOccurrence).toMatchObject({
      id: nextOccurrenceId(new ObjectId(todo.id)).toHexString(),
      title: "Water plants",
      notes: "Both ferns",
      bucketId: bucket.id,
      isFlagged: true,
      status: "active",
      source: "manual",
      dueDate: dayToIso(nextDay),
      completedAt: null,
      recurrence: { ...weekly, anchor: TODAY, slot: nextDay },
    });
    expect(nextOccurrence!.priorityOrder).toBeGreaterThan(todo.priorityOrder);
  });

  it("skips occurrences missed while the task sat undone", async () => {
    const todo = await createRepeating(addDays(TODAY, -10), daily);

    const { nextOccurrence } = await completed(todo.id);

    expect(nextOccurrence?.dueDate).toBe(dayToIso(addDays(TODAY, 1)));
  });

  it("takes the client's day within a day of the server's, and the server's otherwise", async () => {
    const east = await createRepeating(addDays(TODAY, -10), daily, { title: "East" });
    const wrongClock = await createRepeating(addDays(TODAY, -10), daily, { title: "Wrong clock" });

    expect((await completed(east.id, addDays(TODAY, 1))).nextOccurrence?.dueDate).toBe(dayToIso(addDays(TODAY, 2)));
    expect((await completed(wrongClock.id, "2001-01-01")).nextOccurrence?.dueDate).toBe(dayToIso(addDays(TODAY, 1)));
  });

  it("creates exactly one next occurrence when the complete is sent twice at once", async () => {
    const todo = await createRepeating(TODAY);

    const responses = await Promise.all([complete(todo.id), complete(todo.id)]);

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    const nextIds = responses.map((response) => response.json<CompleteTodoResponse>().nextOccurrence?.id);
    expect(new Set(nextIds).size).toBe(1);
    expect(await todosCollection().countDocuments({ userId })).toBe(2);
  });

  it("answers a repeated complete with the current state and runs nothing", async () => {
    const todo = await createRepeating(TODAY);
    const first = await completed(todo.id);

    const second = await completed(todo.id, addDays(TODAY, 1));

    expect(second).toEqual(first);
    expect(await todosCollection().countDocuments({ userId })).toBe(2);
  });

  it("leaves exactly one next occurrence after complete, reopen, complete", async () => {
    const todo = await createRepeating(TODAY);

    const { nextOccurrence } = await completed(todo.id);
    const { removedOccurrenceId, todo: reopenedTodo } = await reopened(todo.id);
    expect(removedOccurrenceId).toBe(nextOccurrence?.id);
    expect(reopenedTodo).toMatchObject({ status: "active", completedAt: null });
    await completed(todo.id);

    expect(await storedTitles()).toEqual([
      ["Water plants", "completed", TODAY],
      ["Water plants", "active", addDays(TODAY, 7)],
    ]);
  });

  it("reopening after the next occurrence was completed leaves that one alone", async () => {
    const todo = await createRepeating(TODAY);
    const { nextOccurrence } = await completed(todo.id);
    const { nextOccurrence: third } = await completed(nextOccurrence!.id);

    const { removedOccurrenceId } = await reopened(todo.id);

    expect(removedOccurrenceId).toBeNull();
    expect((await stored(nextOccurrence!.id))?.status).toBe("completed");
    expect((await stored(third!.id))?.status).toBe("active");
  });

  it("reopening takes back a next occurrence that was edited", async () => {
    const todo = await createRepeating(TODAY);
    const { nextOccurrence } = await completed(todo.id);
    expect((await patch(nextOccurrence!.id, { title: "Water the ferns" })).statusCode).toBe(200);

    expect((await reopened(todo.id)).removedOccurrenceId).toBe(nextOccurrence!.id);
    expect(await stored(nextOccurrence!.id)).toBeNull();
  });

  it("reopening an active task does nothing", async () => {
    const todo = await createRepeating(TODAY);

    expect(await reopened(todo.id)).toEqual({ todo, removedOccurrenceId: null });
  });

  it("a deleted next occurrence ends the series, and the sweep doesn't bring it back", async () => {
    const todo = await createRepeating(TODAY);
    const { nextOccurrence } = await completed(todo.id);
    expect((await request("DELETE", `/api/todos/${nextOccurrence!.id}`)).statusCode).toBe(204);

    await sweep();

    expect(await storedTitles()).toEqual([["Water plants", "completed", TODAY]]);
  });

  it("answers 404 for a task that doesn't exist, and 400 for a bad id or day", async () => {
    const missing = new ObjectId().toHexString();
    expect((await complete(missing)).statusCode).toBe(404);
    expect((await request("POST", `/api/todos/${missing}/reopen`)).statusCode).toBe(404);

    const todo = await create({ dueDate: null });
    expect((await request("POST", "/api/todos/not-an-id/complete", { today: TODAY })).statusCode).toBe(400);
    expect((await request("POST", `/api/todos/${todo.id}/complete`, {})).statusCode).toBe(400);
    expect((await complete(todo.id, "2026-02-30")).statusCode).toBe(400);
    expect((await stored(todo.id))?.status).toBe("active");
  });
});

describe("a transition whose effects didn't finish", () => {
  it("gets its next occurrence from the sweep, once", async () => {
    const todo = await createRepeating(TODAY);
    failNextTodosWrite("insertOne");

    // The completion stands, and says so; its effects are left for later.
    const { todo: completedTodo, nextOccurrence } = await completed(todo.id);
    expect(completedTodo.status).toBe("completed");
    expect(nextOccurrence).toBeNull();
    expect((await stored(todo.id))?.effectsPendingSince).toBeInstanceOf(Date);
    expect(await todosCollection().countDocuments({ userId })).toBe(1);

    expect(await sweep()).toEqual({ ran: 1, failed: 0 });
    expect(await sweep()).toEqual({ ran: 0, failed: 0 });

    expect(await storedTitles()).toEqual([
      ["Water plants", "completed", TODAY],
      ["Water plants", "active", addDays(TODAY, 7)],
    ]);
    expect((await stored(todo.id))?.effectsPendingSince).toBeNull();
  });

  it("has its next occurrence taken back by the sweep after a reopen", async () => {
    const todo = await createRepeating(TODAY);
    await completed(todo.id);
    failNextTodosWrite("deleteOne");

    expect(await reopened(todo.id)).toMatchObject({ todo: { status: "active" }, removedOccurrenceId: null });
    expect(await todosCollection().countDocuments({ userId })).toBe(2);

    await sweep();
    await sweep();

    expect(await storedTitles()).toEqual([["Water plants", "active", TODAY]]);
  });

  it("ends right when a complete and then a reopen both died before their effects", async () => {
    const todo = await createRepeating(TODAY);
    failNextTodosWrite("insertOne");
    await completed(todo.id);
    // The reopen fails before its effects too.
    failNextTodosWrite("deleteOne");
    await reopened(todo.id);

    await sweep();

    expect(await storedTitles()).toEqual([["Water plants", "active", TODAY]]);
    expect((await stored(todo.id))?.effectsPendingSince).toBeNull();
  });

  it("is left alone by the sweep within its first minute", async () => {
    const todo = await createRepeating(TODAY);
    failNextTodosWrite("insertOne");
    await completed(todo.id);

    expect(await runPendingEffects({ onFailed: () => undefined })).toEqual({ ran: 0, failed: 0 });
    expect(await todosCollection().countDocuments({ userId })).toBe(1);
  });
});

describe("a transition whose effects failed", () => {
  it("gets its next occurrence from a retried complete", async () => {
    const todo = await createRepeating(TODAY);
    failNextTodosWrite("insertOne");
    expect((await completed(todo.id)).nextOccurrence).toBeNull();

    const { todo: retried, nextOccurrence } = await completed(todo.id);

    expect(retried.status).toBe("completed");
    expect(nextOccurrence?.dueDate).toBe(dayToIso(addDays(TODAY, 7)));
    expect((await stored(todo.id))?.effectsPendingSince).toBeNull();
    expect(await completed(todo.id)).toEqual({ todo: retried, nextOccurrence, recurrenceSuggestion: null });
  });

  it("has its next occurrence taken back by a retried reopen", async () => {
    const todo = await createRepeating(TODAY);
    const { nextOccurrence } = await completed(todo.id);
    failNextTodosWrite("deleteOne");
    expect((await reopened(todo.id)).removedOccurrenceId).toBeNull();

    expect((await reopened(todo.id)).removedOccurrenceId).toBe(nextOccurrence!.id);
    expect(await storedTitles()).toEqual([["Water plants", "active", TODAY]]);
  });
});

describe("a task deleted while its effects are owed", () => {
  it("is skipped by the sweep", async () => {
    const todo = await createRepeating(TODAY);
    failNextTodosWrite("insertOne");
    await completed(todo.id);
    expect((await request("DELETE", `/api/todos/${todo.id}`)).statusCode).toBe(204);

    expect(await sweep()).toEqual({ ran: 0, failed: 0 });
    expect(await todosCollection().countDocuments({ userId })).toBe(0);
  });

  it("gets no next occurrence from a run on a copy read before the delete", async () => {
    const todo = await createRepeating(TODAY);
    failNextTodosWrite("insertOne");
    await completed(todo.id);
    const readAhead = (await stored(todo.id))!;
    expect((await request("DELETE", `/api/todos/${todo.id}`)).statusCode).toBe(204);

    expect(await runEffects(readAhead, TODAY)).toEqual({ todo: null, nextOccurrence: null, removedOccurrenceId: null });
    expect(await todosCollection().countDocuments({ userId })).toBe(0);
  });
});

describe("a complete and a reopen racing", () => {
  it("ends in the reopened state when the reopen lands while the complete's effects run", async () => {
    const todo = await createRepeating(TODAY);
    // The reopen runs, and finishes, just before the complete inserts the
    // next occurrence.
    const original = originalCollectionMethod("insertOne");
    const spy = vi.spyOn(Collection.prototype, "insertOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "todos") {
        spy.mockRestore();
        await reopenTodo(userId, new ObjectId(todo.id), (error) => {
          throw error;
        });
      }
      return original.apply(this, args);
    } as never);

    let response: CompleteTodoResponse;
    try {
      response = await completed(todo.id);
    } finally {
      spy.mockRestore();
    }

    // The answer is the state the effects ended in, not the completion's.
    expect(response).toMatchObject({ todo: { status: "active", completedAt: null }, nextOccurrence: null });

    expect(await storedTitles()).toEqual([["Water plants", "active", TODAY]]);
    expect((await stored(todo.id))?.effectsPendingSince).toBeNull();
  });
});

describe("editing a repeating task", () => {
  it("refuses status, which has its own endpoints, and any other unknown field", async () => {
    const todo = await create({ dueDate: null });

    expect((await patch(todo.id, { status: "completed" })).statusCode).toBe(400);
    expect((await patch(todo.id, { title: "Renamed", colour: "red" })).statusCode).toBe(400);
    expect(await stored(todo.id)).toMatchObject({ status: "active", title: "Water plants" });
  });

  it("starts a repeat on a task from its due day, and refuses one without a due date", async () => {
    const dated = await create({ dueDate: dayToIso("2026-11-25") });
    const undated = await create({ dueDate: null });

    expect((await patch(dated.id, { recurrence: weekly })).json<Todo>().recurrence).toEqual({
      ...weekly,
      anchor: "2026-11-25",
      slot: "2026-11-25",
    });
    const refused = await patch(undated.id, { recurrence: weekly });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toEqual({ message: "Something that repeats needs a due date" });
  });

  it("starts the series again from the due day when the rule changes, and not when it's resent", async () => {
    const todo = await createRepeating("2026-11-23", { freq: "weekly", interval: 1, byWeekday: [1, 4] });
    const moved = await patch(todo.id, { dueDate: dayToIso("2026-11-26"), dueDateScope: "this" });
    expect(moved.json<Todo>().recurrence).toMatchObject({ anchor: "2026-11-23", slot: "2026-11-23" });

    const resent = await patch(todo.id, { recurrence: { freq: "weekly", interval: 1, byWeekday: [4, 1] } });
    expect(resent.json<Todo>().recurrence).toMatchObject({ anchor: "2026-11-23", slot: "2026-11-23" });

    const changed = await patch(todo.id, { recurrence: { freq: "monthly", interval: 1, byWeekday: null } });
    expect(changed.json<Todo>().recurrence).toEqual({
      freq: "monthly",
      interval: 1,
      byWeekday: null,
      anchor: "2026-11-26",
      slot: "2026-11-26",
    });
  });

  it("asks which occurrences a due-date change is for", async () => {
    const todo = await createRepeating("2026-11-23");

    const response = await patch(todo.id, { dueDate: dayToIso("2026-11-25") });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ message: string }>().message).toMatch(/this one only or for this and later ones/);
    expect((await stored(todo.id))?.dueDate?.toISOString()).toBe(dayToIso("2026-11-23"));
  });

  it("moves only this occurrence, so the next one keeps its day", async () => {
    const todo = await createRepeating(TODAY);
    const moved = await patch(todo.id, { dueDate: dayToIso(addDays(TODAY, 2)), dueDateScope: "this" });
    expect(moved.json<Todo>()).toMatchObject({
      dueDate: dayToIso(addDays(TODAY, 2)),
      recurrence: { anchor: TODAY, slot: TODAY },
    });

    const { nextOccurrence } = await completed(todo.id);

    expect(nextOccurrence?.dueDate).toBe(dayToIso(addDays(TODAY, 7)));
  });

  it("puts the next occurrence after a moved one's due day, even when it's completed early", async () => {
    const todo = await createRepeating(TODAY);
    // Moved past the next series day: completing it today must not make a
    // next occurrence due before it.
    const movedTo = addDays(TODAY, 9);
    expect((await patch(todo.id, { dueDate: dayToIso(movedTo), dueDateScope: "this" })).statusCode).toBe(200);

    const { nextOccurrence } = await completed(todo.id);

    expect(nextOccurrence?.dueDate).toBe(dayToIso(addDays(TODAY, 14)));
  });

  it("moves the series, so later occurrences follow the new day", async () => {
    const todo = await createRepeating(TODAY);
    const newDay = addDays(TODAY, 2);
    const moved = await patch(todo.id, { dueDate: dayToIso(newDay), dueDateScope: "series" });
    expect(moved.json<Todo>().recurrence).toMatchObject({ anchor: newDay, slot: newDay });

    const { nextOccurrence } = await completed(todo.id);

    expect(nextOccurrence?.dueDate).toBe(dayToIso(addDays(newDay, 7)));
  });

  it("ignores a scope on a task that doesn't repeat, or a change that keeps the day", async () => {
    const plain = await create({ dueDate: dayToIso("2026-11-23") });
    const repeating = await createRepeating("2026-11-23");

    expect((await patch(plain.id, { dueDate: dayToIso("2026-11-24"), dueDateScope: "series" })).statusCode).toBe(200);
    expect((await patch(repeating.id, { dueDate: dayToIso("2026-11-23"), title: "Water" })).statusCode).toBe(200);
  });

  it("refuses clearing a repeating task's due date unless the repeat stops too", async () => {
    const todo = await createRepeating("2026-11-23");

    const refused = await patch(todo.id, { dueDate: null, dueDateScope: "series" });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toEqual({ message: "Something that repeats needs a due date" });

    const stopped = await patch(todo.id, { dueDate: null, recurrence: null });
    expect(stopped.json<Todo>()).toMatchObject({ dueDate: null, recurrence: null });
  });

  it("stops a repeat, so completing makes no next occurrence", async () => {
    const todo = await createRepeating(TODAY);
    expect((await patch(todo.id, { recurrence: null })).json<Todo>().recurrence).toBeNull();

    expect((await completed(todo.id)).nextOccurrence).toBeNull();
    expect(await todosCollection().countDocuments({ userId })).toBe(1);
  });
});
