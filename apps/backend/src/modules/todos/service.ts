import { ObjectId, type Filter } from "mongodb";

import {
  dueDay,
  sameRecurrenceRule,
  utcDay,
  startRecurrence,
  type CreateTodoRequest,
  type Recurrence,
  type Todo,
  type UpdateTodoRequest,
} from "@todo-app/shared";

import {
  bucketsCollection,
  nextPosition,
  previousValues,
  todosCollection,
  undoIfParentGone,
  userOwns,
  type TodoDocument,
} from "../../db/collections";
import { mapStored, type OnSkipped } from "../../lib/stored-documents";
import { startSweep, type SweepLogger } from "../../lib/sweep";
import { wouldExceedLimit } from "../../lib/user-limits";
import { mapTodo, withTodoDefaults } from "./mapper";

/**
 * A due date is a calendar day, stored as that day's UTC midnight. The request
 * schemas accept only that form (`dueDateSchema`), so it is stored as sent.
 */
function storedDueDate(iso: string | null): Date | null {
  return iso ? new Date(iso) : null;
}

/** A stored due date's calendar day, or null. */
function storedDueDay(dueDate: Date | null): string | null {
  return dueDate ? utcDay(dueDate) : null;
}

/** Why a create or update that sets a repeat was refused: a 400 with `message`. */
export type RecurrenceError = { error: "recurrence"; message: string };

const NEEDS_DUE_DATE: RecurrenceError = { error: "recurrence", message: "Something that repeats needs a due date" };
const NEEDS_DUE_DATE_SCOPE: RecurrenceError = {
  error: "recurrence",
  message: "Choose whether the new due date is for this one only or for this and later ones",
};

const COMPLETED_DUE_TODO_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const TODO_PURGE_INTERVAL_MS = 60 * 60 * 1000;

// The Due date board only ever shows completed items that have a due date;
// once one has sat completed for 7 days it's cleared out for good.
function expiredCompletedTodos(now: Date): Filter<TodoDocument> {
  return {
    status: "completed",
    dueDate: { $ne: null },
    completedAt: { $ne: null, $lt: new Date(now.getTime() - COMPLETED_DUE_TODO_RETENTION_MS) },
  };
}

/**
 * Delete expired completed todos for every user. Returns how many were
 * deleted. A maintenance sweep, not a request handler, so it is the one todo
 * query that is not scoped to a user.
 */
export async function purgeExpiredCompletedTodos(now = new Date()): Promise<number> {
  const result = await todosCollection().deleteMany(expiredCompletedTodos(now));
  return result.deletedCount;
}

/**
 * Lists the user's todos without writing anything: GET is exempt from the
 * Origin check, so it must have no side effects. Expired todos are filtered
 * out here and deleted by startTodoPurgeSweep. A stored todo that fails the
 * schema is left out.
 */
export async function listTodos(userId: ObjectId, onSkipped: OnSkipped): Promise<Todo[]> {
  const todos = await todosCollection()
    .find({ userId, $nor: [expiredCompletedTodos(new Date())] })
    .sort({ priorityOrder: 1, createdAt: 1 })
    .toArray();
  return mapStored("todo", todos, mapTodo, onSkipped);
}

/** Purge expired completed todos at startup and then every `intervalMs` (see startSweep). */
export function startTodoPurgeSweep(log: SweepLogger, intervalMs = TODO_PURGE_INTERVAL_MS): () => Promise<void> {
  return startSweep(log, {
    name: "Todo purge",
    intervalMs,
    run: async () => {
      const deleted = await purgeExpiredCompletedTodos();
      if (deleted > 0) log.info({ deleted }, "Purged expired completed todos");
    },
  });
}

/**
 * Call after writing new todos into `bucketId`; true if the bucket turned out
 * to be gone (or never was the user's), in which case its todos have been
 * deleted. See undoIfParentGone.
 */
export async function dropTodosIfBucketGone(userId: ObjectId, bucketId: ObjectId): Promise<boolean> {
  return undoIfParentGone(bucketsCollection(), userId, bucketId, () => deleteTodosInBucket(userId, bucketId));
}

export async function createTodo(
  userId: ObjectId,
  input: CreateTodoRequest,
): Promise<Todo | "bucket-not-found" | RecurrenceError | "limit-reached"> {
  if (input.recurrence && !input.dueDate) {
    return NEEDS_DUE_DATE;
  }
  // A todo may only sit in one of its owner's buckets (or none). Checked
  // before the limit, so a user at the limit is told the bucket is gone, and
  // again after the insert, by dropTodosIfBucketGone, which catches a bucket
  // deleted meanwhile.
  if (input.bucketId && !(await userOwns(bucketsCollection(), userId, input.bucketId))) {
    return "bucket-not-found";
  }
  if (await wouldExceedLimit(userId, "todos")) {
    return "limit-reached";
  }

  const now = new Date();
  const doc: TodoDocument = {
    userId,
    title: input.title,
    notes: input.notes ?? null,
    bucketId: input.bucketId ? new ObjectId(input.bucketId) : null,
    status: "active",
    isFlagged: input.isFlagged ?? false,
    source: input.source ?? "manual",
    dueDate: storedDueDate(input.dueDate),
    priorityOrder: await nextPosition(todosCollection(), { userId }, "priorityOrder"),
    completedAt: null,
    // The series starts on the due day: its anchor and first slot.
    recurrence: input.recurrence && input.dueDate ? startRecurrence(input.recurrence, dueDay(input.dueDate)) : null,
    createdAt: now,
    updatedAt: now,
  };

  const result = await todosCollection().insertOne(doc);
  if (doc.bucketId && (await dropTodosIfBucketGone(userId, doc.bucketId))) {
    return "bucket-not-found";
  }
  return mapTodo({ ...doc, _id: result.insertedId });
}

/**
 * A repeating task's `recurrence` after an update that sets `dueDate`, or why
 * the update is refused. Returns `existing.recurrence` itself when nothing
 * changes.
 *
 * - `recurrence: null` stops the repeat.
 * - A different rule starts the series again from the task's due day.
 * - A changed due day with the rule kept needs `dueDateScope`: "this" moves
 *   only this occurrence (its slot stays, so later ones keep their days),
 *   "series" moves the series to the new day.
 * - A repeating task always has a due date.
 */
function updatedRecurrence(
  existing: { recurrence: Recurrence | null; dueDate: Date | null },
  input: UpdateTodoRequest,
  dueDate: Date | null,
): Recurrence | null | RecurrenceError {
  if (input.recurrence === null) {
    return null;
  }
  const day = storedDueDay(dueDate);
  if (input.recurrence && !sameRecurrenceRule(input.recurrence, existing.recurrence)) {
    return day ? startRecurrence(input.recurrence, day) : NEEDS_DUE_DATE;
  }
  if (!existing.recurrence || day === storedDueDay(existing.dueDate)) {
    return existing.recurrence;
  }
  if (!day) {
    return NEEDS_DUE_DATE;
  }
  if (!input.dueDateScope) {
    return NEEDS_DUE_DATE_SCOPE;
  }
  return input.dueDateScope === "series" ? { ...existing.recurrence, anchor: day, slot: day } : existing.recurrence;
}

/**
 * Null when the todo does not exist or belongs to another user. The result is
 * checked against the schema before anything is written (see updateRecipe).
 * Completing and reopening aren't updates: see effects.ts.
 */
export async function updateTodo(
  userId: ObjectId,
  id: ObjectId,
  input: UpdateTodoRequest,
): Promise<Todo | "bucket-not-found" | RecurrenceError | null> {
  const found = await todosCollection().findOne({ _id: id, userId });
  if (!found) {
    return null;
  }
  const existing = withTodoDefaults(found);
  if (input.bucketId && !(await userOwns(bucketsCollection(), userId, input.bucketId))) {
    return "bucket-not-found";
  }

  const isFlagged = input.isFlagged ?? existing.isFlagged;
  const title = input.title ?? existing.title;
  const dueDate = input.dueDate === undefined ? existing.dueDate : storedDueDate(input.dueDate);
  const recurrence = updatedRecurrence(existing, input, dueDate);
  if (recurrence && "error" in recurrence) {
    return recurrence;
  }
  const next = {
    title,
    // A generated grocery task whose title changes is no longer the generated
    // line, so it loses its structured form, and the ledger keys it by task
    // id (Phase 4 T7). Other edits keep it.
    ...(title !== existing.title && existing.shopping ? { shopping: null } : {}),
    notes: input.notes === undefined ? existing.notes : input.notes,
    bucketId: input.bucketId === undefined ? existing.bucketId : input.bucketId ? new ObjectId(input.bucketId) : null,
    dueDate,
    ...(recurrence !== existing.recurrence ? { recurrence } : {}),
    isFlagged,
    source: input.source ?? existing.source,
    // A newly flagged todo goes to the end of the priorities list. Otherwise
    // priorityOrder stays out of the write, so it can't undo a reorder saved
    // since `existing` was read.
    ...(isFlagged && !existing.isFlagged
      ? { priorityOrder: await nextPosition(todosCollection(), { userId, isFlagged: true }, "priorityOrder") }
      : {}),
    updatedAt: new Date(),
  };

  const updated = mapTodo({ ...existing, ...next });
  const result = await todosCollection().updateOne({ _id: existing._id, userId }, { $set: next });
  if (result.matchedCount === 0) {
    return null; // Deleted since the lookup (e.g. with its bucket).
  }
  // Moved into a bucket that was deleted meanwhile: the update is taken back,
  // so the 404 means nothing changed. Back where it was, the todo checks its
  // old bucket too, which may have been deleted while it was away.
  const movedTo = input.bucketId ? next.bucketId : null;
  if (
    movedTo &&
    (await undoIfParentGone(bucketsCollection(), userId, movedTo, () =>
      todosCollection().updateOne(
        { _id: existing._id, userId, bucketId: movedTo },
        { $set: previousValues(existing, next) },
      ),
    ))
  ) {
    if (existing.bucketId) await dropTodosIfBucketGone(userId, existing.bucketId);
    return "bucket-not-found";
  }
  return updated;
}

/**
 * Ids the user does not own are skipped (each update is filtered by userId),
 * and so are malformed ones, which own nothing.
 */
export async function reorderTodos(userId: ObjectId, orderedIds: string[]): Promise<void> {
  const updatedAt = new Date();
  const updates = orderedIds.flatMap((id, index) =>
    ObjectId.isValid(id)
      ? [
          {
            updateOne: {
              filter: { _id: new ObjectId(id), userId },
              update: { $set: { priorityOrder: index, updatedAt } },
            },
          },
        ]
      : [],
  );
  if (updates.length) {
    await todosCollection().bulkWrite(updates);
  }
}

export async function deleteTodo(userId: ObjectId, id: ObjectId): Promise<boolean> {
  const result = await todosCollection().deleteOne({ _id: id, userId });
  return result.deletedCount > 0;
}

export async function deleteTodosInBucket(userId: ObjectId, bucketId: ObjectId): Promise<void> {
  await todosCollection().deleteMany({ userId, bucketId });
}

/**
 * "Clear completed" on a list: deletes the completed tasks in one of the
 * user's buckets and returns their ids, so the client drops exactly those.
 *
 * A task whose completion's effects are still pending (`effectsPendingSince`,
 * see effects.ts) is kept: its next occurrence, purchase signal or completion
 * log row may not be written yet, and the sweep only finishes the effects of a
 * task that exists. A request's own effects finish before it answers, so this
 * keeps only a task whose run died, for the minute until the sweep. Purchase
 * history keeps what a cleared Groceries task recorded: ledger events outlive
 * their tasks, as with a single delete or the 7-day purge.
 */
export async function deleteCompletedInBucket(
  userId: ObjectId,
  bucketId: ObjectId,
): Promise<string[] | "bucket-not-found"> {
  if (!(await userOwns(bucketsCollection(), userId, bucketId.toHexString()))) {
    return "bucket-not-found";
  }
  const filter: Filter<TodoDocument> = {
    userId,
    bucketId,
    status: "completed",
    effectsPendingSince: { $not: { $type: "date" } },
  };
  const ids = (
    await todosCollection()
      .find(filter, { projection: { _id: 1 } })
      .toArray()
  ).map((todo) => todo._id);
  if (!ids.length) {
    return [];
  }
  const { deletedCount } = await todosCollection().deleteMany({ ...filter, _id: { $in: ids } });
  if (deletedCount === ids.length) {
    return ids.map((id) => id.toHexString());
  }
  // Some changed between the read and the delete (reopened, or completed
  // again with effects pending): report only the ones that are gone.
  const kept = await todosCollection()
    .find({ _id: { $in: ids } }, { projection: { _id: 1 } })
    .toArray();
  const keptIds = new Set(kept.map((todo) => todo._id.toHexString()));
  return ids.map((id) => id.toHexString()).filter((id) => !keptIds.has(id));
}
