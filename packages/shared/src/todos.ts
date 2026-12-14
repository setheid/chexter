import { z } from "zod";

import { TITLE_KEY_MAX_LENGTH } from "./cadence";
import { daySchema, dueDateSchema, dueDay, localDay, type Day } from "./calendar";
import { objectIdSchema } from "./ids";
import { dueDateScopeSchema, recurrenceFreqSchema, recurrenceRuleSchema, recurrenceSchema } from "./recurrence";

export const TODO_TITLE_MAX_LENGTH = 240;

export const todoStatusSchema = z.enum(["active", "completed"]);
export const dueGroupSchema = z.enum(["overdue", "today", "upcoming", "none", "completed"]);
export const todoSourceSchema = z.enum(["manual", "mealPlan"]);

export const todoSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(TODO_TITLE_MAX_LENGTH),
  notes: z.string().max(2000).nullable(),
  bucketId: z.string().nullable(),
  status: todoStatusSchema,
  isFlagged: z.boolean(),
  source: todoSourceSchema,
  dueDate: z.string().datetime().nullable(),
  /**
   * Null when the task doesn't repeat. A repeating task always has a due date.
   * Missing reads as null: a list the service worker cached before repeats
   * existed must still load offline.
   */
  recurrence: recurrenceSchema.nullable().default(null),
  priorityOrder: z.number().int().nonnegative(),
  completedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createTodoRequestSchema = z.object({
  title: z.string().min(1).max(TODO_TITLE_MAX_LENGTH),
  notes: z.string().max(2000).nullable().optional(),
  bucketId: objectIdSchema.nullable(),
  dueDate: dueDateSchema.nullable(),
  isFlagged: z.boolean().optional(),
  source: todoSourceSchema.optional(),
  /** A repeating task needs a due date; its series starts on that day. */
  recurrence: recurrenceRuleSchema.nullable().optional(),
});

/**
 * Strict: an unknown field is a 400. Completing and reopening have their own
 * endpoints, so a page left open across that change that still sends
 * `status` gets an error instead of silently not completing.
 */
export const updateTodoRequestSchema = z.strictObject({
  title: z.string().min(1).max(TODO_TITLE_MAX_LENGTH).optional(),
  notes: z.string().max(2000).nullable().optional(),
  bucketId: objectIdSchema.nullable().optional(),
  dueDate: dueDateSchema.nullable().optional(),
  isFlagged: z.boolean().optional(),
  source: todoSourceSchema.optional(),
  /**
   * Null stops the repeat. A different rule starts the series again from the
   * task's due date. A repeating task needs a due date.
   */
  recurrence: recurrenceRuleSchema.nullable().optional(),
  /**
   * Required when the request changes a repeating task's due date and keeps
   * its rule: "this" moves only this occurrence, "series" moves the series
   * to the new day. Ignored otherwise.
   */
  dueDateScope: dueDateScopeSchema.optional(),
});

export const completeTodoRequestSchema = z.object({
  /**
   * The client's calendar date (localDay). The next occurrence of a repeating
   * task is the first one after both this task's day and today, so missed
   * ones are skipped. The server uses its own date instead when this is more
   * than a day from it.
   */
  today: daySchema,
});

/**
 * An offer to make a task repeat (Phase 4 T10): it has been done on this
 * cadence lately. Accepting creates the next task with `POST /todos`, due
 * `nextDueDate` (the next date of the series counted from this completion's
 * day); dismissing it for good sends `titleKey` to the profile's dismissals.
 */
export const recurrenceSuggestionSchema = z.object({
  titleKey: z.string().min(1).max(TITLE_KEY_MAX_LENGTH),
  freq: recurrenceFreqSchema,
  interval: z.number().int().min(1).max(99),
  nextDueDate: dueDateSchema,
});

export const completeTodoResponseSchema = z.object({
  todo: todoSchema,
  /** The repeating task's next occurrence; null when the task doesn't repeat. */
  nextOccurrence: todoSchema.nullable(),
  /** Null unless this completion makes a regular cadence of a task that doesn't repeat. */
  recurrenceSuggestion: recurrenceSuggestionSchema.nullable(),
});

export const reopenTodoResponseSchema = z.object({
  todo: todoSchema,
  /** The next occurrence the reopen took back, which the client should drop from its list. */
  removedOccurrenceId: z.string().nullable(),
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

/** `DELETE /buckets/:id/completed` ("Clear completed"): the completed tasks it deleted from the list. */
export const clearCompletedResponseSchema = z.object({
  deletedIds: z.array(z.string()),
});

export type Todo = z.infer<typeof todoSchema>;
export type TodoStatus = z.infer<typeof todoStatusSchema>;
export type DueGroup = z.infer<typeof dueGroupSchema>;
export type TodoSource = z.infer<typeof todoSourceSchema>;
export type CreateTodoRequest = z.infer<typeof createTodoRequestSchema>;
export type UpdateTodoRequest = z.infer<typeof updateTodoRequestSchema>;
export type CompleteTodoRequest = z.infer<typeof completeTodoRequestSchema>;
export type CompleteTodoResponse = z.infer<typeof completeTodoResponseSchema>;
export type RecurrenceSuggestion = z.infer<typeof recurrenceSuggestionSchema>;
export type ReopenTodoResponse = z.infer<typeof reopenTodoResponseSchema>;
export type ReorderTodosRequest = z.infer<typeof reorderTodosRequestSchema>;
export type ListTodosResponse = z.infer<typeof listTodosResponseSchema>;
export type ClearCompletedResponse = z.infer<typeof clearCompletedResponseSchema>;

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
