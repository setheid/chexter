import { z } from "zod";

export const todoStatusSchema = z.enum(["active", "completed"]);
export const dueGroupSchema = z.enum(["overdue", "today", "upcoming", "none", "completed"]);
export const todoSourceSchema = z.enum(["manual", "mealPlan"]);

export const todoSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(240),
  notes: z.string().max(2000).nullable().optional().default(null),
  bucketId: z.string().nullable(),
  status: todoStatusSchema,
  isFlagged: z.boolean().optional().default(false),
  source: todoSourceSchema.optional().default("manual"),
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
  dueDate: z.string().datetime().nullable(),
  isFlagged: z.boolean().optional(),
  source: todoSourceSchema.optional(),
});

export const updateTodoRequestSchema = z.object({
  title: z.string().min(1).max(240).optional(),
  notes: z.string().max(2000).nullable().optional(),
  bucketId: z.string().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  status: todoStatusSchema.optional(),
  isFlagged: z.boolean().optional(),
  source: todoSourceSchema.optional(),
});

export const reorderTodosRequestSchema = z.object({
  orderedIds: z.array(z.string()).min(1),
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

export function deriveDueGroup(todo: Todo, now = new Date()): DueGroup {
  // A todo with no due date never belongs on the Due date board, completed
  // or not — the "Completed" section there is due-date-completions only.
  if (!todo.dueDate) {
    return "none";
  }

  if (todo.status === "completed") {
    return "completed";
  }

  const due = new Date(todo.dueDate);
  const localNow = new Date(now);
  const startOfToday = new Date(localNow.getFullYear(), localNow.getMonth(), localNow.getDate());
  const startOfTomorrow = new Date(startOfToday);
  startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);

  if (due < startOfToday) {
    return "overdue";
  }

  if (due < startOfTomorrow) {
    return "today";
  }

  return "upcoming";
}
