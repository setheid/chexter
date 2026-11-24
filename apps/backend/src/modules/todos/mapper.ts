import { todoSchema, type Todo } from "@todo-app/shared";

import type { TodoDocument } from "../../db/collections";

/** A stored todo with the defaults for fields it may lack (see TodoDocument). */
export function withTodoDefaults<T extends TodoDocument>(
  todo: T,
): T & Required<Pick<TodoDocument, "notes" | "isFlagged" | "source" | "recurrence">> {
  return {
    ...todo,
    notes: todo.notes ?? null,
    isFlagged: todo.isFlagged ?? false,
    source: todo.source ?? "manual",
    recurrence: todo.recurrence ?? null,
  };
}

/** A stored todo as the API sends it. Throws if it fails the schema even with defaults (see lib/stored-documents). */
export function mapTodo(stored: TodoDocument): Todo {
  const todo = withTodoDefaults(stored);
  return todoSchema.parse({
    id: todo._id!.toHexString(),
    title: todo.title,
    notes: todo.notes,
    bucketId: todo.bucketId ? todo.bucketId.toHexString() : null,
    status: todo.status,
    isFlagged: todo.isFlagged,
    source: todo.source,
    dueDate: todo.dueDate ? todo.dueDate.toISOString() : null,
    recurrence: todo.recurrence,
    priorityOrder: todo.priorityOrder,
    completedAt: todo.completedAt ? todo.completedAt.toISOString() : null,
    createdAt: todo.createdAt.toISOString(),
    updatedAt: todo.updatedAt.toISOString(),
  });
}
