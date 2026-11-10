import { ObjectId } from "mongodb";

import type { CreateTodoRequest, Todo, UpdateTodoRequest } from "@todo-app/shared";

import { todosCollection, type TodoDocument } from "../../db/collections";
import { mapTodo } from "./mapper";

const COMPLETED_DUE_TODO_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// The Due date board only ever shows completed items that have a due date;
// once one has sat completed for 7 days it's cleared out for good.
async function purgeExpiredCompletedTodos(): Promise<void> {
  await todosCollection().deleteMany({
    status: "completed",
    dueDate: { $ne: null },
    completedAt: { $ne: null, $lt: new Date(Date.now() - COMPLETED_DUE_TODO_RETENTION_MS) },
  });
}

export async function listTodos(): Promise<Todo[]> {
  await purgeExpiredCompletedTodos();
  const todos = await todosCollection().find().sort({ priorityOrder: 1, createdAt: 1 }).toArray();
  return todos.map(mapTodo);
}

export async function createTodo(input: CreateTodoRequest): Promise<Todo> {
  const now = new Date();
  const doc: TodoDocument = {
    title: input.title,
    notes: input.notes ?? null,
    bucketId: input.bucketId ? new ObjectId(input.bucketId) : null,
    status: "active",
    isFlagged: input.isFlagged ?? false,
    source: input.source ?? "manual",
    dueDate: input.dueDate ? new Date(input.dueDate) : null,
    priorityOrder: await todosCollection().countDocuments(),
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const result = await todosCollection().insertOne(doc);
  return mapTodo({ ...doc, _id: result.insertedId });
}

export async function updateTodo(id: ObjectId, input: UpdateTodoRequest): Promise<Todo | null> {
  const existing = await todosCollection().findOne({ _id: id });
  if (!existing) {
    return null;
  }

  const status = input.status ?? existing.status;
  const existingIsFlagged = existing.isFlagged ?? false;
  const isFlagged = input.isFlagged ?? existingIsFlagged;
  const next = {
    title: input.title ?? existing.title,
    notes: input.notes === undefined ? existing.notes ?? null : input.notes,
    bucketId:
      input.bucketId === undefined ? existing.bucketId : input.bucketId ? new ObjectId(input.bucketId) : null,
    dueDate: input.dueDate === undefined ? existing.dueDate : input.dueDate ? new Date(input.dueDate) : null,
    status,
    isFlagged,
    source: input.source ?? existing.source ?? "manual",
    // A newly flagged todo goes to the end of the priorities list.
    priorityOrder:
      isFlagged && !existingIsFlagged ? await todosCollection().countDocuments({ isFlagged: true }) : existing.priorityOrder,
    completedAt: status === "completed" ? existing.completedAt ?? new Date() : null,
    updatedAt: new Date(),
  };

  await todosCollection().updateOne({ _id: existing._id }, { $set: next });
  return mapTodo({ ...existing, ...next });
}

export async function reorderTodos(orderedIds: string[]): Promise<Todo[]> {
  const updatedAt = new Date();
  await todosCollection().bulkWrite(
    orderedIds.map((id, index) => ({
      updateOne: {
        filter: { _id: new ObjectId(id) },
        update: { $set: { priorityOrder: index, updatedAt } },
      },
    })),
  );

  return listTodos();
}

export async function deleteTodo(id: ObjectId): Promise<boolean> {
  const result = await todosCollection().deleteOne({ _id: id });
  return result.deletedCount > 0;
}

export async function deleteTodosInBucket(bucketId: ObjectId): Promise<void> {
  await todosCollection().deleteMany({ bucketId });
}
