/**
 * Completing and reopening a task, and what follows from each (Phase 4 T4).
 *
 * A transition is one conditional write that flips the status and marks the
 * task `effectsPendingSince`. Its side effects then run, and a run that
 * finishes clears the mark. A process that dies in between leaves the mark,
 * and the sweep runs the effects again a minute later. Every effect is
 * idempotent and follows the task's *current* status, so running them twice,
 * late, or after a later transition still ends in the right state:
 *
 * - completed and repeating: the next occurrence exists (its id is derived
 *   from this task's, so it is only ever inserted once);
 * - active: the next occurrence this task's completion made is gone, unless
 *   it has been completed itself (the series went on from it);
 * - completed and in the Groceries bucket: the purchase ledger has its
 *   signal (T7; an occurrence key and the task's id identify it);
 * - active: the ledger has no signal from it;
 * - completed: the completion log has its row (T10; not for a meal plan's
 *   tasks), which repeat suggestions read;
 * - active: the log has no row for it.
 */
import { ObjectId, type Filter, type WithId } from "mongodb";

import {
  dayToIso,
  daysBetween,
  nextOccurrenceDay,
  recurrenceSchema,
  utcDay,
  type CompleteTodoResponse,
  type Day,
  type ReopenTodoResponse,
} from "@todo-app/shared";

import {
  nextPosition,
  pendingEffectsFilter,
  todosCollection,
  undoIfParentGone,
  type TodoDocument,
} from "../../db/collections";
import { derivedId } from "../../lib/derived-id";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { startSweep, type SweepLogger } from "../../lib/sweep";
import { recordTaskPurchase, withdrawTaskPurchase } from "../purchases/service";
import { mapTodo } from "./mapper";
import { logCompletion, suggestRecurrence, unlogCompletion } from "./repeat-suggestions";
import { dropTodosIfBucketGone } from "./service";

/** How long a transition's effects may take before the sweep runs them again. */
export const EFFECTS_GRACE_MS = 60 * 1000;
export const EFFECTS_SWEEP_INTERVAL_MS = 60 * 1000;
// Most transitions run their own effects; the sweep only meets the few whose
// process died. A pass takes at most this many, and the next pass the rest.
const EFFECTS_SWEEP_BATCH = 500;
// A run that finds another transition landed while it ran goes again from
// the new status. Past this many, the newer transition's own run (or the
// sweep) finishes the job.
const MAX_EFFECT_RUNS = 3;

type StoredTodo = WithId<TodoDocument>;

/** Called when a transition's effects fail after the transition itself was written. */
export type OnEffectsFailed = (error: unknown) => void;

/**
 * The client's day (its `localDay`), unless it is more than a day from the
 * server's UTC date, which no real zone is: then the server's date. It is used
 * only to skip missed occurrences, so a wrong clock can at most skip or keep
 * one too many.
 */
export function effectiveToday(clientDay: Day, now = new Date()): Day {
  const server = utcDay(now);
  return Math.abs(daysBetween(server, clientDay)) > 1 ? server : clientDay;
}

/** The id of the occurrence that completing `todo` creates. */
export function nextOccurrenceId(todoId: ObjectId): ObjectId {
  return derivedId(todoId, "next");
}

/**
 * The next occurrence of a completed repeating task, inserted if it isn't
 * there. If it is (a retry, the sweep, or a complete after a reopen), the one
 * that's there is returned as it is now, completed or edited. Null if the
 * task or its bucket is gone (an occurrence inserted meanwhile goes with it),
 * or the next occurrence was deleted after the insert found it.
 */
async function ensureNextOccurrence(todo: StoredTodo, today: Day): Promise<StoredTodo | null> {
  // A stored rule that fails the schema (which also leaves the task out of
  // the list) makes no next occurrence, rather than failing every sweep.
  const parsed = recurrenceSchema.safeParse(todo.recurrence);
  if (!parsed.success) {
    return null;
  }
  const id = nextOccurrenceId(todo._id);
  // Usually already there on a rerun (a retry, the sweep, a race), so look
  // before working out a position the insert would throw away.
  const existing = await todosCollection().findOne({ _id: id, userId: todo.userId });
  if (existing) {
    return existing;
  }
  const recurrence = parsed.data;
  const day = nextOccurrenceDay(recurrence, today, todo.dueDate ? utcDay(todo.dueDate) : null);
  const now = new Date();
  const next: StoredTodo = {
    _id: id,
    userId: todo.userId,
    title: todo.title,
    notes: todo.notes ?? null,
    bucketId: todo.bucketId,
    status: "active",
    isFlagged: todo.isFlagged ?? false,
    source: "manual",
    dueDate: new Date(dayToIso(day)),
    priorityOrder: await nextPosition(todosCollection(), { userId: todo.userId }, "priorityOrder"),
    completedAt: null,
    recurrence: { ...recurrence, slot: day },
    createdAt: now,
    updatedAt: now,
  };
  try {
    await todosCollection().insertOne(next);
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    return todosCollection().findOne({ _id: next._id, userId: todo.userId });
  }
  // The task may have been deleted since it was read (the sweep reads a
  // batch ahead): its next occurrence goes too, or nothing would remove it.
  const removeNext = () => todosCollection().deleteOne({ _id: id, userId: todo.userId });
  if (await undoIfParentGone(todosCollection(), todo.userId, todo._id, removeNext)) {
    return null;
  }
  // So may its bucket: the new occurrence goes with it, as anything in the
  // bucket did.
  if (next.bucketId && (await dropTodosIfBucketGone(todo.userId, next.bucketId))) {
    return null;
  }
  return next;
}

/**
 * Deletes the next occurrence `todo`'s completion made, if it is still
 * active (an edited one too: reopening says the completion was a mistake).
 * One that has been completed stays, and the series goes on from it.
 */
async function removeNextOccurrence(todo: StoredTodo): Promise<ObjectId | null> {
  const id = nextOccurrenceId(todo._id);
  const result = await todosCollection().deleteOne({ _id: id, userId: todo.userId, status: "active" });
  return result.deletedCount > 0 ? id : null;
}

/**
 * What a run of the effects did. `todo` is the task as the last run found it,
 * so its status is the one the effects match; null if the task was deleted
 * while they ran.
 */
type EffectsResult = {
  todo: StoredTodo | null;
  nextOccurrence: StoredTodo | null;
  removedOccurrenceId: ObjectId | null;
};

/**
 * Makes the world match `todo`'s status, then clears its effects mark if no
 * other transition landed meanwhile. If one did, the effects run again from
 * the task as it is now, so a complete and a reopen racing each other still
 * end in the state of whichever landed last. Idempotent.
 *
 * `todo` is the task as the caller last read it; `today` is the day the next
 * occurrence must come after (see nextOccurrenceDay), and the day the
 * completion log records (the sweep's is the server's date, a day out at
 * most for a completion whose own run died).
 */
export async function runEffects(todo: StoredTodo, today: Day): Promise<EffectsResult> {
  let current = todo;
  for (let run = 1; ; run += 1) {
    let result: EffectsResult;
    if (current.status === "completed") {
      const nextOccurrence = current.recurrence ? await ensureNextOccurrence(current, today) : null;
      await recordTaskPurchase(current);
      await logCompletion(current, today);
      result = { todo: current, nextOccurrence, removedOccurrenceId: null };
    } else {
      const removedOccurrenceId = await removeNextOccurrence(current);
      await withdrawTaskPurchase(current);
      await unlogCompletion(current);
      result = { todo: current, nextOccurrence: null, removedOccurrenceId };
    }

    // Cleared only if the status and the mark are still the ones this run
    // acted on. Every transition sets a new mark, so a mismatch means one
    // landed while this ran: go again from the task as it is now.
    const cleared = await todosCollection().updateOne(
      {
        _id: current._id,
        userId: current.userId,
        status: current.status,
        effectsPendingSince: current.effectsPendingSince ?? null,
      },
      { $set: { effectsPendingSince: null } },
    );
    if (cleared.matchedCount > 0 || run === MAX_EFFECT_RUNS) {
      return result;
    }
    const reread = await todosCollection().findOne({ _id: current._id, userId: current.userId });
    if (!reread) {
      return { todo: null, nextOccurrence: null, removedOccurrenceId: null };
    }
    current = reread;
  }
}

/**
 * Runs `todo`'s effects if it is marked as still owing some: a transition
 * just written, or one whose run failed or died. A failure is reported and
 * leaves the mark, for a retry or the sweep; the transition itself stands.
 * Null when nothing ran or it failed.
 */
async function settleEffects(todo: StoredTodo, today: Day, onFailed: OnEffectsFailed): Promise<EffectsResult | null> {
  if (!todo.effectsPendingSince) {
    return null;
  }
  try {
    return await runEffects(todo, today);
  } catch (error) {
    onFailed(error);
    return null;
  }
}

/**
 * Null when the todo does not exist or belongs to another user. Completing a
 * task that is already completed (a double tap, a retry) writes nothing; it
 * runs the effects only if they are still owed, as after a run that failed,
 * and answers with the next occurrence the completion made. The answer
 * follows the task as the effects last found it, so a reopen that lands
 * meanwhile answers with the task active.
 *
 * A completion whose effects just ran may also offer to make the task repeat
 * (T10). A repeated complete offers only when it ran effects still owed (the
 * first one's failed, so it offered nothing). An offer that fails to work out
 * is reported and left out: the completion stands either way.
 */
export async function completeTodo(
  userId: ObjectId,
  id: ObjectId,
  clientToday: Day,
  onEffectsFailed: OnEffectsFailed,
  onSuggestionFailed: OnEffectsFailed = onEffectsFailed,
): Promise<CompleteTodoResponse | null> {
  const now = new Date();
  const todo = (await writeCompletion(userId, id, now)) ?? (await todosCollection().findOne({ _id: id, userId }));
  if (!todo) {
    return null;
  }

  const today = effectiveToday(clientToday, now);
  const settled = await settleEffects(todo, today, onEffectsFailed);
  if (settled) {
    if (!settled.todo) return null;
    const { nextOccurrence } = settled;
    return {
      todo: mapTodo(settled.todo),
      nextOccurrence: nextOccurrence ? mapTodo(nextOccurrence) : null,
      recurrenceSuggestion: await suggestionFor(settled.todo, today, onSuggestionFailed),
    };
  }
  // Nothing ran, or it failed: the next occurrence a run made, if any. A run
  // that failed may have made it first (the purchase is recorded after), and
  // it stays, so it is answered with too.
  const next =
    todo.status === "completed" ? await todosCollection().findOne({ _id: nextOccurrenceId(todo._id), userId }) : null;
  return { todo: mapTodo(todo), nextOccurrence: next ? mapTodo(next) : null, recurrenceSuggestion: null };
}

/**
 * Completes the task if it's active (and matches `also`), marking its effects
 * owed; null when it isn't (done already, gone, or another user's).
 */
function writeCompletion(
  userId: ObjectId,
  id: ObjectId,
  now: Date,
  also: Filter<TodoDocument> = {},
): Promise<StoredTodo | null> {
  return todosCollection().findOneAndUpdate(
    { ...also, _id: id, userId, status: "active" },
    { $set: { status: "completed", completedAt: now, updatedAt: now, effectsPendingSince: now } },
    { returnDocument: "after" },
  );
}

/**
 * Completes an active task and runs its effects, as `completeTodo` does, for
 * a caller completing tasks on the user's behalf (Phase 7 T5's Mark these
 * done): no repeat offer is worked out, since nobody is shown one, and a
 * task that isn't active is left alone, as is one that no longer matches
 * `also`, checked in the same write. True only when this call completed it,
 * so a task completed meanwhile by another request isn't counted twice. A
 * failure of the effects is reported and left for the sweep.
 */
export async function completeActiveTodo(
  userId: ObjectId,
  id: ObjectId,
  clientToday: Day,
  onEffectsFailed: OnEffectsFailed,
  also: Filter<TodoDocument> = {},
): Promise<boolean> {
  const now = new Date();
  const todo = await writeCompletion(userId, id, now, also);
  if (!todo) {
    return false;
  }
  await settleEffects(todo, effectiveToday(clientToday, now), onEffectsFailed);
  return true;
}

/** The repeat offer for a task whose completion was just logged, or null (also when working it out failed). */
async function suggestionFor(todo: StoredTodo, today: Day, onFailed: OnEffectsFailed) {
  try {
    return await suggestRecurrence(todo, today);
  } catch (error) {
    onFailed(error);
    return null;
  }
}

/**
 * Null when the todo does not exist or belongs to another user. Reopening an
 * active task writes nothing, and runs the effects only if they are still
 * owed. The answer follows the task as the effects last found it.
 */
export async function reopenTodo(
  userId: ObjectId,
  id: ObjectId,
  onEffectsFailed: OnEffectsFailed,
): Promise<ReopenTodoResponse | null> {
  const now = new Date();
  const todo =
    (await todosCollection().findOneAndUpdate(
      { _id: id, userId, status: "completed" },
      { $set: { status: "active", completedAt: null, updatedAt: now, effectsPendingSince: now } },
      { returnDocument: "after" },
    )) ?? (await todosCollection().findOne({ _id: id, userId }));
  if (!todo) {
    return null;
  }

  const settled = await settleEffects(todo, utcDay(now), onEffectsFailed);
  if (settled && !settled.todo) {
    return null;
  }
  return {
    todo: mapTodo(settled?.todo ?? todo),
    removedOccurrenceId: settled?.removedOccurrenceId?.toHexString() ?? null,
  };
}

type PendingEffectsSummary = { ran: number; failed: number };

/**
 * Runs the effects of every transition whose mark is older than the grace
 * period: ones whose process died before finishing them. Across all users, as
 * the purge is. A task whose effects fail is reported and left marked, for
 * the next pass. Stops between tasks once `signal` aborts.
 */
export async function runPendingEffects({
  now = new Date(),
  signal,
  onFailed,
}: {
  now?: Date;
  signal?: AbortSignal;
  onFailed: (todoId: ObjectId, error: unknown) => void;
}): Promise<PendingEffectsSummary> {
  const cutoff = new Date(now.getTime() - EFFECTS_GRACE_MS);
  const overdue = { effectsPendingSince: { ...pendingEffectsFilter.effectsPendingSince, $lt: cutoff } };
  const pending = await todosCollection()
    .find(overdue, { projection: { _id: 1, userId: 1 } })
    .limit(EFFECTS_SWEEP_BATCH)
    .toArray();

  const summary = { ran: 0, failed: 0 };
  for (const { _id, userId } of pending) {
    if (signal?.aborted) break;
    try {
      // Read again: the batch is read ahead, and a task may have been
      // deleted, or had its effects finished, since.
      const todo = await todosCollection().findOne({ _id, userId, ...overdue });
      if (!todo) continue;
      await runEffects(todo, utcDay(now));
      summary.ran += 1;
    } catch (error) {
      summary.failed += 1;
      onFailed(_id, error);
    }
  }
  return summary;
}

/** Runs pending completion effects at startup and then every minute (see startSweep). */
export function startTodoEffectsSweep(log: SweepLogger, intervalMs = EFFECTS_SWEEP_INTERVAL_MS): () => Promise<void> {
  return startSweep(log, {
    name: "Todo effects sweep",
    intervalMs,
    run: async (signal) => {
      const summary = await runPendingEffects({
        signal,
        onFailed: (todoId, error) => log.error({ err: error, todoId }, "Todo effects failed"),
      });
      if (summary.ran + summary.failed > 0) log.info({ summary }, "Ran pending todo effects");
    },
  });
}
