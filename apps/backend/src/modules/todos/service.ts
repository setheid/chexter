import type { FastifyBaseLogger } from "fastify";
import { ObjectId, type Filter } from "mongodb";

import type { CreateTodoRequest, Todo, UpdateTodoRequest } from "@todo-app/shared";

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
import { mapTodo, withTodoDefaults } from "./mapper";

/**
 * A due date is a calendar day, stored as that day's UTC midnight. The request
 * schemas accept only that form (`dueDateSchema`), so it is stored as sent.
 */
function storedDueDate(iso: string | null): Date | null {
  return iso ? new Date(iso) : null;
}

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

type PurgeLogger = Pick<FastifyBaseLogger, "info" | "error">;

/**
 * Purge expired completed todos at startup and then every `intervalMs`.
 * Returns a stop function that resolves once any running pass finishes, so
 * shutdown can await it before closing the database. The timer does not keep
 * the process alive.
 */
export function startTodoPurgeSweep(log: PurgeLogger, intervalMs = TODO_PURGE_INTERVAL_MS): () => Promise<void> {
  let inProgress: Promise<void> | null = null;
  let stopped = false;

  const run = () => {
    if (stopped || inProgress) return;
    inProgress = purgeExpiredCompletedTodos()
      .then((deleted) => {
        if (deleted > 0) log.info({ deleted }, "Purged expired completed todos");
      })
      .catch((error: unknown) => log.error({ err: error }, "Todo purge failed"))
      .finally(() => {
        inProgress = null;
      });
  };

  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();

  return async () => {
    stopped = true;
    clearInterval(timer);
    await inProgress;
  };
}

/**
 * Call after writing new todos into `bucketId`; true if the bucket turned out
 * to be gone (or never was the user's), in which case its todos have been
 * deleted. See undoIfParentGone.
 */
export async function dropTodosIfBucketGone(userId: ObjectId, bucketId: ObjectId): Promise<boolean> {
  return undoIfParentGone(bucketsCollection(), userId, bucketId, () => deleteTodosInBucket(userId, bucketId));
}

export async function createTodo(userId: ObjectId, input: CreateTodoRequest): Promise<Todo | "bucket-not-found"> {
  // A todo may only sit in one of its owner's buckets (or none). Checked
  // after the insert, by dropTodosIfBucketGone, which also catches a bucket
  // deleted meanwhile; a malformed id can't even be written.
  if (input.bucketId && !ObjectId.isValid(input.bucketId)) {
    return "bucket-not-found";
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
 * Null when the todo does not exist or belongs to another user. The result is
 * checked against the schema before anything is written (see updateRecipe).
 */
export async function updateTodo(
  userId: ObjectId,
  id: ObjectId,
  input: UpdateTodoRequest,
): Promise<Todo | "bucket-not-found" | null> {
  const found = await todosCollection().findOne({ _id: id, userId });
  if (!found) {
    return null;
  }
  const existing = withTodoDefaults(found);
  if (input.bucketId && !(await userOwns(bucketsCollection(), userId, input.bucketId))) {
    return "bucket-not-found";
  }

  const status = input.status ?? existing.status;
  const isFlagged = input.isFlagged ?? existing.isFlagged;
  const title = input.title ?? existing.title;
  const next = {
    title,
    // A generated grocery task whose title changes is no longer the generated
    // line, so it loses its structured form, and the ledger keys it by task
    // id (Phase 4 T7). Other edits keep it.
    ...(title !== existing.title && existing.shopping ? { shopping: null } : {}),
    notes: input.notes === undefined ? existing.notes : input.notes,
    bucketId: input.bucketId === undefined ? existing.bucketId : input.bucketId ? new ObjectId(input.bucketId) : null,
    dueDate: input.dueDate === undefined ? existing.dueDate : storedDueDate(input.dueDate),
    status,
    isFlagged,
    source: input.source ?? existing.source,
    // A newly flagged todo goes to the end of the priorities list. Otherwise
    // priorityOrder stays out of the write, so it can't undo a reorder saved
    // since `existing` was read.
    ...(isFlagged && !existing.isFlagged
      ? { priorityOrder: await nextPosition(todosCollection(), { userId, isFlagged: true }, "priorityOrder") }
      : {}),
    completedAt: status === "completed" ? (existing.completedAt ?? new Date()) : null,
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
