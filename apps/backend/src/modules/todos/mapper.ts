import { todoSchema, type Todo } from "@todo-app/shared";

import type { TodoDocument } from "../../db/collections";

export function mapTodo(todo: TodoDocument): Todo {
  return todoSchema.parse({
    id: todo._id!.toHexString(),
    title: todo.title,
    notes: todo.notes ?? null,
    bucketId: todo.bucketId ? todo.bucketId.toHexString() : null,
    status: todo.status,
    isFlagged: todo.isFlagged ?? false,
    source: todo.source ?? "manual",
    dueDate: todo.dueDate ? todo.dueDate.toISOString() : null,
    priorityOrder: todo.priorityOrder,
    completedAt: todo.completedAt ? todo.completedAt.toISOString() : null,
    createdAt: todo.createdAt.toISOString(),
    updatedAt: todo.updatedAt.toISOString(),
  });
}
