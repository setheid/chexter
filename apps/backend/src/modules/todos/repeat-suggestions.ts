/**
 * Repeat suggestions (Phase 4 T10): the completion log the effects runner
 * keeps, and the offer a completion can make from it. The offer is only
 * that: nothing repeats until the user accepts it, which creates the next
 * task through `POST /todos`.
 */
import type { ObjectId, WithId } from "mongodb";

import {
  CADENCE_WINDOW_DAYS,
  DAY_MS,
  dayToIso,
  detectCadence,
  nextOccurrenceDay,
  ruleForCadence,
  startRecurrence,
  taskTitleKey,
  type Day,
  type RecurrenceSuggestion,
} from "@todo-app/shared";

import {
  profilesCollection,
  taskCompletionsCollection,
  todosCollection,
  type TodoDocument,
} from "../../db/collections";

type StoredTodo = WithId<TodoDocument>;

// Enough rows to find three distinct days when a title was done more than
// once on a day; the cadence reads only the last three.
const RECENT_COMPLETIONS_READ = 20;

/** Whether a task's completions are logged: a meal plan's generated tasks aren't. */
function isLogged(todo: StoredTodo): boolean {
  return todo.source !== "mealPlan";
}

/**
 * Logs a completed task on `day` (the user's day it was completed on).
 * Idempotent: one row per task, rewritten by a rerun.
 */
export async function logCompletion(todo: StoredTodo, day: Day): Promise<void> {
  const titleKey = taskTitleKey(todo.title);
  if (!isLogged(todo) || !titleKey) {
    return;
  }
  await taskCompletionsCollection().updateOne(
    { userId: todo.userId, todoId: todo._id },
    { $set: { titleKey, day, completedAt: todo.completedAt ?? new Date() } },
    { upsert: true },
  );
}

/** Takes a reopened task's completion out of the log: reopening says it didn't happen. */
export async function unlogCompletion(todo: StoredTodo): Promise<void> {
  await taskCompletionsCollection().deleteOne({ userId: todo.userId, todoId: todo._id });
}

/** Whether the user said not to suggest repeating this title again. */
async function isDismissed(userId: ObjectId, titleKey: string): Promise<boolean> {
  return (
    (await profilesCollection().findOne({ userId, recurrenceDismissals: titleKey }, { projection: { _id: 1 } })) !==
    null
  );
}

/** Whether a task of this title already repeats: an active one with a rule. */
async function alreadyRepeats(userId: ObjectId, titleKey: string): Promise<boolean> {
  const repeating = await todosCollection()
    .find({ userId, status: "active", recurrence: { $type: "object" } }, { projection: { title: 1 } })
    .toArray();
  return repeating.some(({ title }) => typeof title === "string" && taskTitleKey(title) === titleKey);
}

/**
 * The offer to make `todo` repeat, just after its completion was logged on
 * `today`: when its title's last three completions in the last 120 days fit
 * one cadence (detectCadence). None for a task that repeats already, one a
 * meal plan made, a title another active task repeats, or one the user
 * dismissed. None either when another task of the title was already done
 * `today`: it adds no day, so the first one's offer was this one's, and the
 * user may have answered it (Not now isn't kept). The next due date is the
 * cadence's next date counted from `today`.
 */
export async function suggestRecurrence(
  todo: StoredTodo,
  today: Day,
  now = new Date(),
): Promise<RecurrenceSuggestion | null> {
  const titleKey = taskTitleKey(todo.title);
  if (todo.status !== "completed" || todo.recurrence || !isLogged(todo) || !titleKey) {
    return null;
  }
  const since = new Date(now.getTime() - CADENCE_WINDOW_DAYS * DAY_MS);
  const recent = await taskCompletionsCollection()
    .find({ userId: todo.userId, titleKey, completedAt: { $gte: since } }, { projection: { day: 1, todoId: 1 } })
    .sort({ completedAt: -1 })
    .limit(RECENT_COMPLETIONS_READ)
    .toArray();
  if (recent.some(({ day, todoId }) => day === today && !todo._id.equals(todoId))) {
    return null;
  }
  const cadence = detectCadence(recent.map(({ day }) => day).filter((day) => typeof day === "string"));
  if (!cadence) {
    return null;
  }
  const [dismissed, repeats] = await Promise.all([
    isDismissed(todo.userId, titleKey),
    alreadyRepeats(todo.userId, titleKey),
  ]);
  if (dismissed || repeats) {
    return null;
  }
  const next = nextOccurrenceDay(startRecurrence(ruleForCadence(cadence), today), today);
  return { titleKey, ...cadence, nextDueDate: dayToIso(next) };
}
