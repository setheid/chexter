import { z } from "zod";

import { dueDateSchema, dueDay, localDay, type Day } from "./calendar";

export const todoStatusSchema = z.enum(["active", "completed"]);
export const dueGroupSchema = z.enum(["overdue", "today", "upcoming", "none", "completed"]);
export const todoSourceSchema = z.enum(["manual", "mealPlan"]);

export const todoSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(240),
  notes: z.string().max(2000).nullable(),
  bucketId: z.string().nullable(),
  status: todoStatusSchema,
  isFlagged: z.boolean(),
  source: todoSourceSchema,
  dueDate: z.string().datetime().nullable(),
  priorityOrder: z.number().int().nonnegative(),
  completedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createTodoRequestSchema = z.object({
  title: z.string().min(1).max(240),
  notes: z.string().max(2000).nullable().optional(),
  bucketId: z.string().nullable(),
  dueDate: dueDateSchema.nullable(),
  isFlagged: z.boolean().optional(),
  source: todoSourceSchema.optional(),
});

export const updateTodoRequestSchema = z.object({
  title: z.string().min(1).max(240).optional(),
  notes: z.string().max(2000).nullable().optional(),
  bucketId: z.string().nullable().optional(),
  dueDate: dueDateSchema.nullable().optional(),
  status: todoStatusSchema.optional(),
  isFlagged: z.boolean().optional(),
  source: todoSourceSchema.optional(),
});

// Reorder sends the flagged todos, so this is far above any real list. It
// bounds the work (one write per id) a single request can ask for.
export const REORDER_MAX_IDS = 1000;

export const reorderTodosRequestSchema = z.object({
  // An ObjectId is 24 hex characters; anything else is skipped as malformed.
  orderedIds: z.array(z.string().max(24)).min(1).max(REORDER_MAX_IDS),
});

export const listTodosResponseSchema = z.object({
  todos: z.array(todoSchema),
});

export type Todo = z.infer<typeof todoSchema>;
export type TodoStatus = z.infer<typeof todoStatusSchema>;
export type DueGroup = z.infer<typeof dueGroupSchema>;
export type TodoSource = z.infer<typeof todoSourceSchema>;
export type CreateTodoRequest = z.infer<typeof createTodoRequestSchema>;
export type UpdateTodoRequest = z.infer<typeof updateTodoRequestSchema>;
export type ReorderTodosRequest = z.infer<typeof reorderTodosRequestSchema>;
export type ListTodosResponse = z.infer<typeof listTodosResponseSchema>;

/**
 * Which Due date board section a todo belongs in, on `today`. A caller placing
 * many todos works out `today` once and passes it, so one render sorts them
 * all against the same day.
 */
export function deriveDueGroup(todo: Todo, today: Day = localDay()): DueGroup {
  // A todo with no due date never belongs on the Due date board, completed
  // or not — the "Completed" section there is due-date-completions only.
  if (!todo.dueDate) {
    return "none";
  }

  if (todo.status === "completed") {
    return "completed";
  }

  // Both are calendar days ("YYYY-MM-DD"), so they compare as strings. The
  // due day is the stored date's own; today is the reader's.
  const due = dueDay(todo.dueDate);

  if (due < today) {
    return "overdue";
  }

  if (due === today) {
    return "today";
  }

  return "upcoming";
}
