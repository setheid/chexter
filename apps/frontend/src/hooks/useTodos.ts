import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import {
  deriveDueGroup,
  isGroceriesBucket,
  localDay,
  ruleForCadence,
  type Bucket,
  type CreateTodoRequest,
  type RecurrenceSuggestion,
  type Todo,
  type UpdateTodoRequest,
} from "@todo-app/shared";
import type { ItemSetting } from "@todo-app/shared/item-settings";

import * as api from "../lib/api";
import { toErrorMessage } from "../lib/errors";
import { formatDueLabel } from "../lib/format";
import { defaultStoreName, itemStores } from "../lib/itemStores";
import { describeCadence, describeRepeat } from "../lib/repeat";
import { useAnnouncer } from "./useAnnouncer";
import type { Report } from "./useHeldReports";
import { useToday } from "./useToday";

type ErrorReporter = (message: string | null) => void;

// Where items are bought only labels cards, so failing to load it (offline,
// before the worker has cached it) doesn't keep the tasks from showing: the
// labels keep what they had.
const loadAppData = () =>
  Promise.all([
    api.listBuckets(),
    api.listTodos(),
    api.listItemSettings().catch((error: unknown) => {
      console.error("Couldn't load where items are bought", error);
      return null;
    }),
  ]);

/** Whether two lists of item settings say the same: the server sends them in the same order. */
function sameSettings(left: readonly ItemSetting[], right: readonly ItemSetting[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** What the server does on reorder: each listed todo's priorityOrder becomes its index; the rest keep theirs. */
function applyPriorityOrder(todos: Todo[], orderedIds: string[]): Todo[] {
  const indexById = new Map(orderedIds.map((id, index) => [id, index]));
  return todos.map((todo) => {
    const priorityOrder = indexById.get(todo.id);
    return priorityOrder === undefined ? todo : { ...todo, priorityOrder };
  });
}

/**
 * Per todo, the priorityOrder its latest saved reorder gave it and that
 * save's number (saves are counted 1, 2, … per session).
 */
type SavedOrders = Map<string, { priorityOrder: number; save: number }>;

/**
 * `todo` as the server sent it in reply to a request made when `since` saves
 * had finished, with the priorityOrder of any reorder saved after that put
 * back: the reply may have been read before that save landed.
 */
function withLaterSaves(todo: Todo, saved: SavedOrders, since: number): Todo {
  const later = saved.get(todo.id);
  return later && later.save > since && later.priorityOrder !== todo.priorityOrder
    ? { ...todo, priorityOrder: later.priorityOrder }
    : todo;
}

/** `moved` then `more`, each todo once, at its latest place. */
function mergeMoved(moved: Todo[], more: Todo[]): Todo[] {
  const ids = new Set(more.map((todo) => todo.id));
  return [...moved.filter((todo) => !ids.has(todo.id)), ...more];
}

/** "Water plants completed. Next one due Dec 1." when completing made a next occurrence still to do. */
function describeCompletion(todo: Todo, nextOccurrence: Todo | null): string {
  if (todo.status !== "completed") {
    return `${todo.title} reopened`;
  }
  return nextOccurrence?.status === "active" && nextOccurrence.dueDate
    ? `${todo.title} completed. Next one due ${formatDueLabel(nextOccurrence.dueDate)}.`
    : `${todo.title} completed`;
}

/** A completed task and the offer its completion made to make it repeat (T10), until the user answers. */
export type RepeatOffer = { todo: Todo; suggestion: RecurrenceSuggestion };

/** 'You've done "Water plants" every week lately. Make it repeat weekly?' */
export function describeOffer({ todo, suggestion }: RepeatOffer): string {
  const rule = ruleForCadence(suggestion);
  return `You've done "${todo.title}" ${describeCadence(rule)} lately. Make it repeat ${describeRepeat(rule).toLowerCase()}?`;
}

/** "Moved A to position 2 of 5. Moved B to position 1 of 5", with positions in `orderedIds`. */
function describeMoves(moved: Todo[], orderedIds: string[]): string {
  return moved
    .map((todo) => `Moved ${todo.title} to position ${orderedIds.indexOf(todo.id) + 1} of ${orderedIds.length}`)
    .join(". ");
}

/**
 * A reorder waiting to be sent, tagged with the session it was made in.
 * `moved` is every todo moved since the last order was sent, for the
 * announcement.
 */
type QueuedReorder = { orderedIds: string[]; moved: Todo[]; token: object };

/** Saved moves not yet announced, and the order they were saved in. */
type UnannouncedMoves = { moved: Todo[]; orderedIds: string[] };

/**
 * Owns todos and buckets together — they are coupled (deleting a bucket
 * cascades to its todos, grouping views join the two) — plus every derived
 * view of them. Mutations report failures through `onError` and never throw;
 * ones a caller needs to branch on return `null` on failure. Each success is
 * announced through `useAnnouncer` ("List Errands created"); a failure is
 * read from the error banner, a `role="alert"` in App.tsx.
 */
/** `kroger`: whether an item with no store is bought at Kroger (ItemStores' `kroger`). */
export function useTodos(enabled: boolean, onError: ErrorReporter, kroger = true) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  // What the user has said about each item; the store labels read it (Phase 4 T13).
  const [itemSettings, setItemSettings] = useState<ItemSetting[]>([]);
  // Completed flagged todos stay on the Priorities board for the rest of the
  // session so checking one off doesn't make it vanish mid-review.
  const [sessionCompletedFlaggedIds, setSessionCompletedFlaggedIds] = useState<string[]>([]);
  const [draggedTodoId, setDraggedTodoId] = useState<string | null>(null);
  // The latest completion's offer to make its task repeat (T10), shown in
  // the suggestion bar until the user answers it or reopens the task.
  const [repeatOffer, setRepeatOffer] = useState<RepeatOffer | null>(null);
  // The Priorities order the user has made but the server hasn't saved yet,
  // shown over `todos` (which only ever holds what the server has). Dropping
  // it puts the board back to the saved order without touching anything else.
  const [unsavedOrder, setUnsavedOrder] = useState<string[] | null>(null);
  // Reorders go to the server one at a time, so two can't land out of order
  // (or interleave) there. Moves made while one is in flight collapse into
  // the latest order, sent when it finishes.
  const queuedReorder = useRef<QueuedReorder | null>(null);
  // The session whose reorders are being sent, null when none are. Kept per
  // session, so a request left hanging by a signed-out user can't hold up the
  // next user's moves.
  const sendingFor = useRef<object | null>(null);
  // A save with another queued behind it isn't announced yet: its moves are
  // announced with the next one's, so a quick run of moves is read once.
  const unannouncedMoves = useRef<UnannouncedMoves | null>(null);
  // Saved reorders, so that a todo list or todo the server read before a save
  // landed (a load or update racing the reorder) can't put an older order back.
  const saveCount = useRef(0);
  const savedOrders = useRef<SavedOrders>(new Map());
  const { announce, clear: clearAnnouncement } = useAnnouncer();

  // Signing out drops the previous user's data. Reset while rendering, not in
  // an effect, so it never paints after the switch.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    if (!enabled) {
      setTodos([]);
      setBuckets([]);
      setItemSettings([]);
      setSessionCompletedFlaggedIds([]);
      setUnsavedOrder(null);
      setRepeatOffer(null);
    }
  }

  // A fresh token per signed-in session, null while signed out. Every load is
  // tagged with the token it started under and applies only if that session
  // is still current, so a response landing after sign-out (or after another
  // user signs in) can't bring the previous user's data back.
  const sessionToken = useRef<object | null>(null);
  // Loads started so far. Only the latest one applies, so when two overlap
  // (reconnects in quick succession), an older answer that lands last, such
  // as one the worker gave from its cache after its timeout, can't put older
  // lists back over newer ones.
  const loadCount = useRef(0);
  // Fetches of the item settings started so far (a full load's and
  // reloadItemSettings'), and the saves of one applied (setItemStore's). Only
  // the latest fetch applies, and a reload that a save overtook asks again, so
  // an older answer can't put back a store the user just set.
  const settingsFetches = useRef(0);
  const settingsSaves = useRef(0);

  // State is set only in the promise callbacks, never synchronously, so the
  // sign-in effect below can call this (react-hooks/set-state-in-effect
  // misreads `await` as synchronous). Resolves to the todos it showed, or
  // null if it failed (reported through `fail`) or a newer load overtook it.
  const load = useCallback(
    (token: object, fail: (message: string) => void = onError): Promise<Todo[] | null> => {
      const since = saveCount.current;
      const thisLoad = ++loadCount.current;
      const thisFetch = ++settingsFetches.current;
      const isLatest = () => sessionToken.current === token && loadCount.current === thisLoad;
      return loadAppData().then(
        ([bucketResponse, todoResponse, itemResponse]) => {
          if (!isLatest()) {
            return null;
          }
          setBuckets(bucketResponse.buckets);
          // Kept as they are when nothing changed, so the store lookup and its
          // cache, and every board's labels, aren't rebuilt on each refresh.
          if (itemResponse && settingsFetches.current === thisFetch)
            setItemSettings((current) =>
              sameSettings(current, itemResponse.settings) ? current : itemResponse.settings,
            );
          const loaded = todoResponse.todos.map((todo) => withLaterSaves(todo, savedOrders.current, since));
          setTodos(loaded);
          return loaded;
        },
        (error: unknown) => {
          if (isLatest()) {
            fail(toErrorMessage(error, "Unable to load app data"));
          }
          return null;
        },
      );
    },
    [onError],
  );

  // An Effect Event, so the load runs once per sign-in whatever `onError`'s identity.
  const loadForNewSession = useEffectEvent((token: object) => {
    void load(token);
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const token = {};
    sessionToken.current = token;
    loadForNewSession(token);
    return () => {
      sessionToken.current = null;
      queuedReorder.current = null;
      unannouncedMoves.current = null;
      savedOrders.current = new Map();
      // The last announcement may name one of this user's tasks. This clears
      // only what this hook announced.
      clearAnnouncement();
    };
  }, [enabled, clearAnnouncement]);

  /** Reloads todos and buckets for the current session; a no-op while signed out. */
  const refresh = useCallback(async (): Promise<void> => {
    const token = sessionToken.current;
    if (token) {
      await load(token);
    }
  }, [load]);

  const displayedTodos = useMemo(
    () => (unsavedOrder ? applyPriorityOrder(todos, unsavedOrder) : todos),
    [todos, unsavedOrder],
  );
  const bucketMap = useMemo(() => new Map(buckets.map((bucket) => [bucket.id, bucket])), [buckets]);
  const activeBuckets = useMemo(() => buckets.filter((bucket) => bucket.archivedAt === null), [buckets]);
  const stores = useMemo(() => itemStores(itemSettings, kroger), [itemSettings, kroger]);
  const groceriesId = buckets.find(isGroceriesBucket)?.id;
  /** Where a Groceries task's item is bought, or null: Kroger, or not a Groceries task. */
  const storeOfTodo = useCallback(
    (todo: Todo) => (todo.bucketId === groceriesId ? stores.storeOf(todo.title) : null),
    [stores, groceriesId],
  );
  const sortedTodos = useMemo(
    () =>
      [...displayedTodos].sort(
        (left, right) => left.priorityOrder - right.priorityOrder || left.createdAt.localeCompare(right.createdAt),
      ),
    [displayedTodos],
  );
  const flaggedTodos = useMemo(
    () =>
      sortedTodos.filter(
        (todo) => todo.isFlagged && (todo.status !== "completed" || sessionCompletedFlaggedIds.includes(todo.id)),
      ),
    [sessionCompletedFlaggedIds, sortedTodos],
  );
  const groupedByBucket = useMemo(
    () =>
      activeBuckets.map((bucket) => ({
        bucket,
        todos: sortedTodos.filter((todo) => todo.bucketId === bucket.id),
      })),
    [activeBuckets, sortedTodos],
  );
  // Recomputes the sections when local midnight passes, so yesterday's tasks
  // move to Overdue and today's to Today without a reload.
  const today = useToday();
  const dueDateSections = useMemo(() => {
    const sections: Array<{ label: string; todos: Todo[] }> = [
      { label: "Overdue", todos: [] },
      { label: "Today", todos: [] },
      { label: "Upcoming", todos: [] },
      { label: "Completed", todos: [] },
    ];
    const indexByGroup = { overdue: 0, today: 1, upcoming: 2, completed: 3, none: -1 } as const;

    for (const todo of sortedTodos) {
      const index = indexByGroup[deriveDueGroup(todo, today)];
      if (index >= 0) {
        sections[index].todos.push(todo);
      }
    }

    return sections;
  }, [sortedTodos, today]);
  // Each mutation below notes the session it started in and, if the user has
  // signed out by the time the response lands, drops it: no state, no
  // announcement (which may name the task), no error banner for the next user.

  /** Reports a failure, unless the session the request was made in has ended. */
  function reportFor(token: object | null, message: string): void {
    if (sessionToken.current === token) {
      onError(message);
    }
  }

  function createTodo(input: CreateTodoRequest): Promise<Todo | null> {
    return addTodo(input, (created) => `${created.title} added`, "Unable to add that");
  }

  /** Creates a task and adds it to the list, read out with `describe`; null if it failed (reported as `failure`) or the session changed. */
  async function addTodo(
    input: CreateTodoRequest,
    describe: (created: Todo) => string,
    failure: string,
  ): Promise<Todo | null> {
    const token = sessionToken.current;
    try {
      const created = await api.createTodo(input);
      if (sessionToken.current !== token) {
        return null;
      }
      setTodos((current) => [...current, created]);
      onError(null);
      announce(describe(created));
      return created;
    } catch (error) {
      reportFor(token, toErrorMessage(error, failure));
      return null;
    }
  }

  async function createBucket(name: string, color: string): Promise<Bucket | null> {
    const token = sessionToken.current;
    try {
      const created = await api.createBucket({ name: name.trim(), color });
      if (sessionToken.current !== token) {
        return null;
      }
      setBuckets((current) => [...current, created].sort((left, right) => left.sortOrder - right.sortOrder));
      onError(null);
      announce(`List ${created.name} created`);
      return created;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to create the list"));
      return null;
    }
  }

  /** Sends a todo update; resolves to the updated todo, its order kept up to date with saves made meanwhile. */
  async function updateTodo(id: string, patch: UpdateTodoRequest): Promise<Todo> {
    const since = saveCount.current;
    const updated = await api.updateTodo(id, patch);
    return withLaterSaves(updated, savedOrders.current, since);
  }

  /**
   * Completes an active task or reopens a completed one. Completing a
   * repeating task adds its next occurrence; reopening one takes that
   * occurrence back out if it was still to do. True once its status
   * changed; false if it failed (reported) or the session ended meanwhile.
   */
  async function toggleComplete(todo: Todo): Promise<boolean> {
    const token = sessionToken.current;
    try {
      const since = saveCount.current;
      const result =
        todo.status === "completed"
          ? { ...(await api.reopenTodo(todo.id)), nextOccurrence: null, recurrenceSuggestion: null }
          : { ...(await api.completeTodo(todo.id, { today: localDay() })), removedOccurrenceId: null };
      if (sessionToken.current !== token) {
        return false;
      }
      const updated = withLaterSaves(result.todo, savedOrders.current, since);
      const added = result.nextOccurrence && withLaterSaves(result.nextOccurrence, savedOrders.current, since);
      setTodos((current) => {
        // A retried complete returns the next occurrence the first one made:
        // replaced, not added twice.
        const kept = current
          .filter((item) => item.id !== result.removedOccurrenceId && item.id !== added?.id)
          .map((item) => (item.id === todo.id ? updated : item));
        return added ? [...kept, added] : kept;
      });
      onError(null);
      // A new offer replaces the bar's; reopening the offered task takes it
      // away, since that completion was a mistake. Read out once, with the
      // completion, and never focused.
      const offer = result.recurrenceSuggestion && { todo: updated, suggestion: result.recurrenceSuggestion };
      if (offer) {
        setRepeatOffer(offer);
      } else if (updated.status !== "completed") {
        setRepeatOffer((current) => (current?.todo.id === todo.id ? null : current));
      }
      announce(
        offer ? `${describeCompletion(updated, added)}. ${describeOffer(offer)}` : describeCompletion(updated, added),
      );

      if (todo.isFlagged) {
        setSessionCompletedFlaggedIds((current) => {
          if (updated.status === "completed") {
            return current.includes(todo.id) ? current : [...current, todo.id];
          }

          return current.filter((id) => id !== todo.id);
        });
      }
      return true;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to update that"));
      return false;
    }
  }

  /**
   * Accepts the repeat offer: the next task, a copy of the completed one
   * (title, notes, bucket and flag) as it is now, edits since the offer
   * included, due on the offer's date and repeating on its cadence. A bucket
   * deleted since leaves it in none. The offer stays if it fails, to try
   * again. False then.
   */
  async function acceptRepeatOffer(offer: RepeatOffer): Promise<boolean> {
    const { suggestion } = offer;
    const todo = todos.find(({ id }) => id === offer.todo.id) ?? offer.todo;
    const bucketId = buckets.some(({ id }) => id === todo.bucketId) ? todo.bucketId : null;
    const rule = ruleForCadence(suggestion);
    const created = await addTodo(
      {
        title: todo.title,
        notes: todo.notes,
        bucketId,
        isFlagged: todo.isFlagged,
        dueDate: suggestion.nextDueDate,
        recurrence: rule,
      },
      (added) =>
        `${added.title} repeats ${describeRepeat(rule).toLowerCase()}. Next one due ${formatDueLabel(added.dueDate)}.`,
      "Unable to make that repeat",
    );
    if (created) {
      setRepeatOffer((current) => (current === offer ? null : current));
    }
    return created !== null;
  }

  /**
   * Closes the repeat offer: for now, or for good (`forever`), which the
   * profile keeps so the title isn't offered again. False if saving that
   * failed; the offer stays.
   */
  async function dismissRepeatOffer(offer: RepeatOffer, forever: boolean): Promise<boolean> {
    const token = sessionToken.current;
    try {
      if (forever) {
        await api.dismissRecurrence(offer.suggestion.titleKey);
        if (sessionToken.current !== token) {
          return false;
        }
        onError(null);
        announce(`Won't suggest repeating ${offer.todo.title} again`);
      }
      setRepeatOffer((current) => (current === offer ? null : current));
      return true;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to save that"));
      return false;
    }
  }

  /** Saves an edit made in the edit dialog: `changes` holds only the fields that changed. */
  async function editTodo(todo: Todo, changes: UpdateTodoRequest): Promise<Todo | null> {
    const token = sessionToken.current;
    try {
      const updated = await updateTodo(todo.id, changes);
      if (sessionToken.current !== token) {
        return null;
      }
      setTodos((current) => current.map((item) => (item.id === todo.id ? updated : item)));
      onError(null);
      announce(`${updated.title} saved`);
      return updated;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to save that"));
      return null;
    }
  }

  /**
   * Saves where the item `name` names is bought (null: the usual store), for every
   * task and list that has it from now on. False if it failed.
   */
  async function setItemStore(name: string, store: string | null): Promise<boolean> {
    const token = sessionToken.current;
    try {
      const saved = await api.updateItemSetting({ itemKey: stores.keyOf(name), store });
      if (sessionToken.current !== token) {
        return false;
      }
      settingsSaves.current += 1;
      setItemSettings((current) => [...current.filter((item) => item.itemKey !== saved.itemKey), saved]);
      onError(null);
      announce(`${name}: bought at ${saved.store ?? defaultStoreName(stores.kroger)} from now on`);
      return true;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to save where you buy it"));
      return false;
    }
  }

  /**
   * Loads where items are bought again, after Purchase history saved an
   * item's settings: combining items can change other items' too. A failure
   * keeps the labels as they were.
   */
  const reloadItemSettings = useCallback(async (): Promise<void> => {
    const token = sessionToken.current;
    if (!token) {
      return;
    }
    try {
      // Twice at most: a second save overtaking it too keeps the labels as they are.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const thisFetch = ++settingsFetches.current;
        const saves = settingsSaves.current;
        const { settings } = await api.listItemSettings();
        if (sessionToken.current !== token || settingsFetches.current !== thisFetch) {
          return;
        }
        if (settingsSaves.current === saves) {
          setItemSettings((current) => (sameSettings(current, settings) ? current : settings));
          return;
        }
        // A store was saved while this was asked: the answer may be from before it.
      }
    } catch (error) {
      console.error("Couldn't reload where items are bought", error);
    }
  }, []);

  async function toggleFlag(todo: Todo): Promise<void> {
    const token = sessionToken.current;
    try {
      const updated = await updateTodo(todo.id, { isFlagged: !todo.isFlagged });
      if (sessionToken.current !== token) {
        return;
      }
      setTodos((current) => current.map((item) => (item.id === todo.id ? updated : item)));
      onError(null);
      announce(`${updated.title} ${updated.isFlagged ? "flagged" : "unflagged"}`);
      if (todo.isFlagged) {
        setSessionCompletedFlaggedIds((current) => current.filter((id) => id !== todo.id));
      }
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to update that"));
    }
  }

  async function deleteTodo(todo: Todo): Promise<void> {
    const token = sessionToken.current;
    try {
      await api.deleteTodo(todo.id);
      if (sessionToken.current !== token) {
        return;
      }
      setTodos((current) => current.filter((item) => item.id !== todo.id));
      setSessionCompletedFlaggedIds((current) => current.filter((id) => id !== todo.id));
      onError(null);
      // An active repeating task is the series' only live occurrence, so deleting it ends the series.
      announce(`${todo.title} deleted${todo.recurrence && todo.status === "active" ? ". It won't repeat." : ""}`);
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to delete that"));
    }
  }

  async function deleteBucket(bucket: Bucket): Promise<void> {
    const token = sessionToken.current;
    try {
      await api.deleteBucket(bucket.id);
      if (sessionToken.current !== token) {
        return;
      }
      setBuckets((current) => current.filter((item) => item.id !== bucket.id));
      setTodos((current) => current.filter((todo) => todo.bucketId !== bucket.id));
      onError(null);
      announce(`List ${bucket.name} deleted`);
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to delete the list"));
    }
  }

  /**
   * "Clear completed" on a list: deletes its completed tasks in one request
   * and drops the ones the server deleted. One shown here that it didn't
   * delete was deleted, reopened or moved elsewhere (another tab or device),
   * or its completion is still being saved (the server keeps it): then the
   * lists load again, so what's shown is what's left, and one deleted
   * elsewhere counts as cleared. True once done, so the confirmation can
   * close; false if it failed.
   *
   * What it says (the count, a failure) goes through `report`, which App
   * holds until its confirmation has closed (useHeldReports).
   */
  async function clearCompleted(bucket: Bucket, report: Report = (send) => send()): Promise<boolean> {
    const token = sessionToken.current;
    const shown = todos
      .filter((todo) => todo.bucketId === bucket.id && todo.status === "completed")
      .map((todo) => todo.id);
    try {
      const { deletedIds } = await api.clearCompleted(bucket.id);
      if (!token || sessionToken.current !== token) {
        return false;
      }
      const deleted = new Set(deletedIds);
      setTodos((current) => current.filter((todo) => !deleted.has(todo.id)));
      setSessionCompletedFlaggedIds((current) => current.filter((id) => !deleted.has(id)));
      let cleared = deletedIds.length;
      let failure: string | null = null;
      const missed = shown.filter((id) => !deleted.has(id));
      if (missed.length) {
        const loaded = await load(token, (message) => (failure = message));
        if (sessionToken.current !== token) {
          return false;
        }
        const there = new Set(loaded?.map((todo) => todo.id));
        cleared += loaded ? missed.filter((id) => !there.has(id)).length : 0;
      }
      report(() => {
        if (sessionToken.current !== token) {
          return;
        }
        onError(failure);
        announce(`Cleared ${cleared} completed ${cleared === 1 ? "task" : "tasks"}`);
      });
      return true;
    } catch (error) {
      const message = toErrorMessage(error, "Unable to clear the completed tasks");
      report(() => reportFor(token, message));
      return false;
    }
  }

  /**
   * Shows `reordered` (the flagged todos in their new order) at once and
   * queues it to be saved. `moved` is the todo the user moved, for the
   * announcement. Returns false, changing nothing, while signed out.
   */
  function saveOrder(reordered: Todo[], moved: Todo): boolean {
    const token = sessionToken.current;
    if (!token) {
      return false;
    }
    const orderedIds = reordered.map((todo) => todo.id);
    setUnsavedOrder(orderedIds);
    queuedReorder.current = { orderedIds, moved: mergeMoved(queuedReorder.current?.moved ?? [], [moved]), token };
    if (sendingFor.current !== token) {
      void sendQueuedReorders(token);
    }
    return true;
  }

  /**
   * Sends this session's queued reorders one at a time until none is left,
   * and stops once the session ends. A success is announced (with any moves
   * saved but not yet announced) when nothing is queued behind it.
   */
  async function sendQueuedReorders(token: object): Promise<void> {
    sendingFor.current = token;
    try {
      for (let next = queuedReorder.current; next?.token === token; next = queuedReorder.current) {
        queuedReorder.current = null;
        const { orderedIds, moved } = next;
        try {
          // No response body: it would be a full todo list, which this
          // ignores anyway because it may predate a change made meanwhile.
          await api.reorderTodos({ orderedIds });
        } catch (error) {
          if (sessionToken.current === token) {
            failReorder(token, error);
          }
          continue;
        }
        if (sessionToken.current !== token) {
          continue;
        }
        saveCount.current += 1;
        for (const [priorityOrder, id] of orderedIds.entries()) {
          savedOrders.current.set(id, { priorityOrder, save: saveCount.current });
        }
        setTodos((current) => applyPriorityOrder(current, orderedIds));
        onError(null);
        const saved = { moved: mergeMoved(unannouncedMoves.current?.moved ?? [], moved), orderedIds };
        if (queuedReorder.current) {
          unannouncedMoves.current = saved;
        } else {
          unannouncedMoves.current = null;
          setUnsavedOrder(null);
          announce(describeMoves(saved.moved, saved.orderedIds));
        }
      }
    } finally {
      if (sendingFor.current === token) {
        sendingFor.current = null;
      }
    }
  }

  /**
   * After a failed save: drops the unsaved order and anything queued behind
   * it, so the board goes back to the last saved order, then reloads, since
   * the server may have saved it anyway and only the response was lost.
   * Announces any earlier moves that did save; the failure itself is read
   * from the error banner (an alert), so it isn't announced twice.
   */
  function failReorder(token: object, error: unknown): void {
    queuedReorder.current = null;
    setUnsavedOrder(null);
    onError(toErrorMessage(error, "Unable to save the new order"));
    const saved = unannouncedMoves.current;
    unannouncedMoves.current = null;
    if (saved) {
      announce(describeMoves(saved.moved, saved.orderedIds));
    }
    void load(token);
  }

  function dropOnTodo(targetTodoId: string): void {
    const sourceIndex = flaggedTodos.findIndex((todo) => todo.id === draggedTodoId);
    const targetIndex = flaggedTodos.findIndex((todo) => todo.id === targetTodoId);
    setDraggedTodoId(null);
    if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) {
      return;
    }

    const reordered = [...flaggedTodos];
    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(targetIndex, 0, moved);
    saveOrder(reordered, moved);
  }

  /**
   * Moves a Priorities todo one place up (-1) or down (1) and saves the new
   * order. Returns false, changing nothing, if it was already at that edge
   * (or isn't on the board, or the session has ended).
   */
  function moveTodo(todoId: string, direction: -1 | 1): boolean {
    const index = flaggedTodos.findIndex((todo) => todo.id === todoId);
    const target = index + direction;
    if (index === -1 || target < 0 || target >= flaggedTodos.length) {
      return false;
    }

    const reordered = [...flaggedTodos];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    return saveOrder(reordered, reordered[target]);
  }

  return {
    todos: displayedTodos,
    activeBuckets,
    bucketMap,
    flaggedTodos,
    groupedByBucket,
    dueDateSections,
    isSyncing: unsavedOrder !== null,
    repeatOffer,
    acceptRepeatOffer,
    dismissRepeatOffer,
    refresh,
    createTodo,
    createBucket,
    editTodo,
    itemStores: stores,
    storeOfTodo,
    setItemStore,
    reloadItemSettings,
    toggleComplete,
    toggleFlag,
    deleteTodo,
    deleteBucket,
    clearCompleted,
    startDrag: setDraggedTodoId,
    dropOnTodo,
    moveTodo,
  };
}
