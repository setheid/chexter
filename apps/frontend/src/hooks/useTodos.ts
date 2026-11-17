import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { deriveDueGroup, type Bucket, type CreateTodoRequest, type Todo } from "@todo-app/shared";

import * as api from "../lib/api";
import { toErrorMessage } from "../lib/errors";

type ErrorReporter = (message: string | null) => void;

const loadAppData = () => Promise.all([api.listBuckets(), api.listTodos()]);

/**
 * Owns todos and buckets together — they are coupled (deleting a bucket
 * cascades to its todos, grouping views join the two) — plus every derived
 * view of them. Mutations report failures through `onError` and never throw;
 * ones a caller needs to branch on return `null` on failure.
 */
export function useTodos(enabled: boolean, onError: ErrorReporter) {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  // Completed flagged todos stay on the Priorities board for the rest of the
  // session so checking one off doesn't make it vanish mid-review.
  const [sessionCompletedFlaggedIds, setSessionCompletedFlaggedIds] = useState<string[]>([]);
  const [draggedTodoId, setDraggedTodoId] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);

  // Signing out drops the previous user's data. Reset while rendering, not in
  // an effect, so it never paints after the switch.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    if (!enabled) {
      setTodos([]);
      setBuckets([]);
      setSessionCompletedFlaggedIds([]);
    }
  }

  // A fresh token per signed-in session, null while signed out. Every load is
  // tagged with the token it started under and applies only if that session
  // is still current, so a response landing after sign-out (or after another
  // user signs in) can't bring the previous user's data back.
  const sessionToken = useRef<object | null>(null);

  // State is set only in the promise callbacks, never synchronously, so the
  // sign-in effect below can call this (react-hooks/set-state-in-effect
  // misreads `await` as synchronous).
  const load = useCallback(
    (token: object): Promise<void> =>
      loadAppData().then(
        ([bucketResponse, todoResponse]) => {
          if (sessionToken.current === token) {
            setBuckets(bucketResponse.buckets);
            setTodos(todoResponse.todos);
          }
        },
        (error: unknown) => {
          if (sessionToken.current === token) {
            onError(toErrorMessage(error, "Unable to load app data"));
          }
        },
      ),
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
    };
  }, [enabled]);

  /** Reloads todos and buckets for the current session; a no-op while signed out. */
  const refresh = useCallback(async (): Promise<void> => {
    const token = sessionToken.current;
    if (token) {
      await load(token);
    }
  }, [load]);

  const bucketMap = useMemo(() => new Map(buckets.map((bucket) => [bucket.id, bucket])), [buckets]);
  const activeBuckets = useMemo(() => buckets.filter((bucket) => bucket.archivedAt === null), [buckets]);
  const sortedTodos = useMemo(
    () =>
      [...todos].sort(
        (left, right) => left.priorityOrder - right.priorityOrder || left.createdAt.localeCompare(right.createdAt),
      ),
    [todos],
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
  const dueDateSections = useMemo(() => {
    const sections: Array<{ label: string; todos: Todo[] }> = [
      { label: "Overdue", todos: [] },
      { label: "Today", todos: [] },
      { label: "Upcoming", todos: [] },
      { label: "Completed", todos: [] },
    ];
    const indexByGroup = { overdue: 0, today: 1, upcoming: 2, completed: 3, none: -1 } as const;

    for (const todo of sortedTodos) {
      const index = indexByGroup[deriveDueGroup(todo)];
      if (index >= 0) {
        sections[index].todos.push(todo);
      }
    }

    return sections;
  }, [sortedTodos]);
  async function createTodo(input: CreateTodoRequest): Promise<Todo | null> {
    try {
      const created = await api.createTodo(input);
      setTodos((current) => [...current, created]);
      onError(null);
      return created;
    } catch (error) {
      onError(toErrorMessage(error, "Unable to create task"));
      return null;
    }
  }

  async function createBucket(name: string, color: string): Promise<Bucket | null> {
    try {
      const created = await api.createBucket({ name: name.trim(), color });
      setBuckets((current) => [...current, created].sort((left, right) => left.sortOrder - right.sortOrder));
      onError(null);
      return created;
    } catch (error) {
      onError(toErrorMessage(error, "Unable to create bucket"));
      return null;
    }
  }

  async function toggleComplete(todo: Todo): Promise<void> {
    try {
      const nextStatus = todo.status === "completed" ? "active" : "completed";
      const updated = await api.updateTodo(todo.id, { status: nextStatus });
      setTodos((current) => current.map((item) => (item.id === todo.id ? updated : item)));

      if (!todo.isFlagged) {
        return;
      }

      setSessionCompletedFlaggedIds((current) => {
        if (updated.status === "completed") {
          return current.includes(todo.id) ? current : [...current, todo.id];
        }

        return current.filter((id) => id !== todo.id);
      });
    } catch (error) {
      onError(toErrorMessage(error, "Unable to update task"));
    }
  }

  async function toggleFlag(todo: Todo): Promise<void> {
    try {
      const updated = await api.updateTodo(todo.id, { isFlagged: !todo.isFlagged });
      setTodos((current) => current.map((item) => (item.id === todo.id ? updated : item)));
      if (todo.isFlagged) {
        setSessionCompletedFlaggedIds((current) => current.filter((id) => id !== todo.id));
      }
    } catch (error) {
      onError(toErrorMessage(error, "Unable to update task"));
    }
  }

  async function deleteTodo(todo: Todo): Promise<void> {
    try {
      await api.deleteTodo(todo.id);
      setTodos((current) => current.filter((item) => item.id !== todo.id));
      setSessionCompletedFlaggedIds((current) => current.filter((id) => id !== todo.id));
    } catch (error) {
      onError(toErrorMessage(error, "Unable to delete task"));
    }
  }

  async function deleteBucket(bucket: Bucket): Promise<void> {
    try {
      await api.deleteBucket(bucket.id);
      setBuckets((current) => current.filter((item) => item.id !== bucket.id));
      setTodos((current) => current.filter((todo) => todo.bucketId !== bucket.id));
      onError(null);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to delete bucket"));
    }
  }

  async function dropOnTodo(targetTodoId: string): Promise<void> {
    if (!draggedTodoId || draggedTodoId === targetTodoId) {
      setDraggedTodoId(null);
      return;
    }

    const reordered = [...flaggedTodos];
    const sourceIndex = reordered.findIndex((todo) => todo.id === draggedTodoId);
    const targetIndex = reordered.findIndex((todo) => todo.id === targetTodoId);

    if (sourceIndex === -1 || targetIndex === -1) {
      setDraggedTodoId(null);
      return;
    }

    const [moved] = reordered.splice(sourceIndex, 1);
    reordered.splice(targetIndex, 0, moved);

    setIsSyncing(true);
    try {
      const response = await api.reorderTodos({ orderedIds: reordered.map((todo) => todo.id) });
      setTodos(response.todos);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to save the new order"));
    } finally {
      setDraggedTodoId(null);
      setIsSyncing(false);
    }
  }

  return {
    todos,
    activeBuckets,
    bucketMap,
    flaggedTodos,
    groupedByBucket,
    dueDateSections,
    isSyncing,
    refresh,
    createTodo,
    createBucket,
    toggleComplete,
    toggleFlag,
    deleteTodo,
    deleteBucket,
    startDrag: setDraggedTodoId,
    dropOnTodo,
  };
}
