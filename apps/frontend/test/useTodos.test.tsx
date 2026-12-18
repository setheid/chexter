import { act, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { localDay, type Bucket, type CompleteTodoResponse, type Todo } from "@todo-app/shared";
import type { ItemSetting } from "@todo-app/shared/item-settings";

import { ANNOUNCE_DELAY_MS, LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { useAnnouncer } from "../src/hooks/useAnnouncer";
import { useTodos } from "../src/hooks/useTodos";
import * as api from "../src/lib/api";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(() => Promise.resolve({ settings: [] })),
    updateItemSetting: vi.fn(),
    reorderTodos: vi.fn(),
    updateTodo: vi.fn(),
    completeTodo: vi.fn(),
    reopenTodo: vi.fn(),
    createTodo: vi.fn(),
    createBucket: vi.fn(),
    deleteTodo: vi.fn(),
    deleteBucket: vi.fn(),
    clearCompleted: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const STAMP = "2026-11-01T00:00:00.000Z";

function makeTodo(id: string, priorityOrder: number, overrides: Partial<Todo> = {}): Todo {
  return {
    id,
    title: `Task ${id}`,
    notes: null,
    bucketId: null,
    status: "active",
    isFlagged: true,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

/** The server's todos after a reorder: the listed ids take their index as priorityOrder. */
function serverReorder(todos: Todo[], orderedIds: string[]): Todo[] {
  return todos.map((todo) =>
    orderedIds.includes(todo.id) ? { ...todo, priorityOrder: orderedIds.indexOf(todo.id) } : todo,
  );
}

const wrapper = ({ children }: { children: ReactNode }) => <LiveAnnouncer>{children}</LiveAnnouncer>;

const initialTodos = [
  makeTodo("a", 0),
  makeTodo("b", 1),
  // Not on the Priorities board: it isn't flagged.
  makeTodo("x", 2, { isFlagged: false }),
  makeTodo("c", 3),
];

async function renderTodos() {
  const onError = vi.fn();
  const view = renderHook(({ enabled }) => useTodos(enabled, onError), { wrapper, initialProps: { enabled: true } });
  await waitFor(() => expect(view.result.current.flaggedTodos).toHaveLength(3));
  return { ...view, onError };
}

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Settles a held request inside act, letting the hook's follow-up work run. */
async function settle(settleRequest: () => void) {
  await act(async () => {
    settleRequest();
    await Promise.resolve();
  });
}

/** Makes each reorder call wait for the test; returns the calls' handles in order. */
function holdReorders() {
  const calls: Array<ReturnType<typeof deferred<void>>> = [];
  mocked.reorderTodos.mockImplementation(() => {
    const call = deferred<void>();
    calls.push(call);
    return call.promise;
  });
  return calls;
}

const flaggedIds = (todos: Todo[]) => todos.map((todo) => todo.id);

beforeEach(() => {
  vi.clearAllMocks();
  mocked.listBuckets.mockResolvedValue({ buckets: [] });
  mocked.listTodos.mockResolvedValue({ todos: initialTodos });
  mocked.reorderTodos.mockResolvedValue();
});

describe("useTodos moveTodo", () => {
  it("does nothing at the edges, and for a todo that isn't on the board", async () => {
    const { result } = await renderTodos();

    let moves: boolean[] = [];
    act(() => {
      moves = [result.current.moveTodo("a", -1), result.current.moveTodo("c", 1), result.current.moveTodo("x", 1)];
    });

    expect(moves).toEqual([false, false, false]);
    expect(mocked.reorderTodos).not.toHaveBeenCalled();
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "b", "c"]);
  });

  it("sends the board's new order, shows it at once, and reports that it moved", async () => {
    const { result } = await renderTodos();

    let moved = false;
    act(() => {
      moved = result.current.moveTodo("c", -1);
    });

    expect(moved).toBe(true);
    // Only the flagged todos, in their new order.
    expect(mocked.reorderTodos).toHaveBeenCalledWith({ orderedIds: ["a", "c", "b"] });
    // Before the response: the list already shows the move.
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "c", "b"]);
    expect(result.current.isSyncing).toBe(true);

    await waitFor(() => expect(result.current.isSyncing).toBe(false));
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "c", "b"]);
  });

  it("builds a second move on the first before the first is saved", async () => {
    const { result } = await renderTodos();

    act(() => {
      result.current.moveTodo("c", -1);
    });
    act(() => {
      result.current.moveTodo("c", -1);
    });

    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["c", "a", "b"]);
    await waitFor(() => expect(result.current.isSyncing).toBe(false));
    expect(mocked.reorderTodos).toHaveBeenLastCalledWith({ orderedIds: ["c", "a", "b"] });
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["c", "a", "b"]);
  });

  it("sends one reorder at a time, collapsing moves made meanwhile into the latest order", async () => {
    const calls = holdReorders();
    const { result } = await renderTodos();

    act(() => {
      result.current.moveTodo("c", -1);
    });
    act(() => {
      result.current.moveTodo("c", -1);
    });
    act(() => {
      result.current.moveTodo("a", 1);
    });

    // The first is in flight; the others wait so the server can't save them out of order.
    expect(mocked.reorderTodos).toHaveBeenCalledTimes(1);
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["c", "b", "a"]);

    await settle(() => calls[0].resolve());
    expect(mocked.reorderTodos).toHaveBeenCalledTimes(2);
    expect(mocked.reorderTodos).toHaveBeenLastCalledWith({ orderedIds: ["c", "b", "a"] });
    expect(result.current.isSyncing).toBe(true);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();

    await settle(() => calls[1].resolve());
    expect(result.current.isSyncing).toBe(false);
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["c", "b", "a"]);
    // Every todo moved in the run, at its final place.
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        /^Moved Task c to position 1 of 3. Moved Task a to position 3 of 3$/,
      ),
    );
  });

  it("announces where the todo landed once the order is saved", async () => {
    const { result } = await renderTodos();

    act(() => {
      result.current.moveTodo("a", 1);
    });

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved Task a to position 2 of 3"));
  });

  it("puts the order back, and reports the error without announcing it, when the save fails", async () => {
    mocked.reorderTodos.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result, onError } = await renderTodos();

    act(() => {
      result.current.moveTodo("b", 1);
    });
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "c", "b"]);

    await waitFor(() => expect(result.current.isSyncing).toBe(false));
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "b", "c"]);
    expect(onError).toHaveBeenLastCalledWith("Server is down");
    // Never announced as a move, and the failure is read from App's alert
    // banner (onError), so it isn't announced here too.
    await act(() => new Promise((resolve) => setTimeout(resolve, ANNOUNCE_DELAY_MS * 2)));
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
  });

  it("reloads after a failed save, since the server may have saved it before the response was lost", async () => {
    mocked.reorderTodos.mockRejectedValue(new api.ApiError(502, "Bad gateway"));
    const { result } = await renderTodos();
    mocked.listTodos.mockResolvedValue({ todos: serverReorder(initialTodos, ["a", "c", "b"]) });

    act(() => {
      result.current.moveTodo("b", 1);
    });

    await waitFor(() => expect(mocked.listTodos).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "c", "b"]));
  });

  it("announces the moves that saved before a later one failed", async () => {
    const calls = holdReorders();
    const { result } = await renderTodos();
    mocked.listTodos.mockResolvedValue({ todos: serverReorder(initialTodos, ["b", "a", "c"]) });

    act(() => {
      result.current.moveTodo("a", 1);
    });
    act(() => {
      result.current.moveTodo("c", -1);
    });
    await settle(() => calls[0].resolve());
    await settle(() => calls[1].reject(new api.ApiError(500, "Server is down")));

    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["b", "a", "c"]);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/^Moved Task a to position 2 of 3$/));
  });

  it("clears the error once a later save succeeds", async () => {
    mocked.reorderTodos.mockRejectedValueOnce(new api.ApiError(500, "Server is down"));
    const { result, onError } = await renderTodos();

    act(() => {
      result.current.moveTodo("b", 1);
    });
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("Server is down"));
    // Wait for the reload after the failure.
    await waitFor(() => expect(mocked.listTodos).toHaveBeenCalledTimes(2));

    act(() => {
      result.current.moveTodo("b", 1);
    });
    await waitFor(() => expect(result.current.isSyncing).toBe(false));
    expect(onError).toHaveBeenLastCalledWith(null);
  });

  it("goes back to the last saved order, not to an unsaved one, and drops moves queued behind a failure", async () => {
    const calls = holdReorders();
    const { result, onError } = await renderTodos();

    act(() => {
      result.current.moveTodo("c", -1);
    });
    act(() => {
      result.current.moveTodo("c", -1);
    });

    await settle(() => calls[0].reject(new api.ApiError(500, "Server is down")));

    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "b", "c"]);
    expect(result.current.isSyncing).toBe(false);
    expect(mocked.reorderTodos).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenLastCalledWith("Server is down");
  });

  it("keeps changes made while a failed reorder was pending", async () => {
    const calls = holdReorders();
    mocked.completeTodo.mockImplementation((id) =>
      Promise.resolve({
        todo: { ...initialTodos.find((todo) => todo.id === id)!, status: "completed" },
        nextOccurrence: null,
        recurrenceSuggestion: null,
      }),
    );
    const { result } = await renderTodos();

    act(() => {
      result.current.moveTodo("c", -1);
    });
    await act(() => result.current.toggleComplete(initialTodos[0]));
    // What the reload after the failure finds on the server.
    mocked.listTodos.mockResolvedValue({
      todos: initialTodos.map((todo) => (todo.id === "a" ? { ...todo, status: "completed" } : todo)),
    });
    await settle(() => calls[0].reject(new api.ApiError(500, "Server is down")));

    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "b", "c"]);
    expect(result.current.todos.find((todo) => todo.id === "a")?.status).toBe("completed");
    await waitFor(() => expect(mocked.listTodos).toHaveBeenCalledTimes(2));
    expect(result.current.todos.find((todo) => todo.id === "a")?.status).toBe("completed");
  });

  it("ignores a reorder that finishes after sign-out, and clears the announcement", async () => {
    const calls = holdReorders();
    const { result, rerender } = await renderTodos();

    act(() => {
      result.current.moveTodo("a", 1);
    });
    await settle(() => calls[0].resolve());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved Task a"));
    act(() => {
      result.current.moveTodo("a", 1);
    });

    rerender({ enabled: false });
    expect(screen.getByRole("status")).toBeEmptyDOMElement();

    await settle(() => calls[1].resolve());

    expect(result.current.todos).toEqual([]);
    expect(result.current.isSyncing).toBe(false);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });
});

describe("useTodos and responses racing a reorder", () => {
  it("keeps the saved order when a load read before the save lands after it", async () => {
    const { result } = await renderTodos();
    const reload = deferred<{ todos: Todo[] }>();
    mocked.listTodos.mockReturnValueOnce(reload.promise);

    let refreshed!: Promise<unknown>;
    act(() => {
      refreshed = result.current.refresh();
    });
    act(() => {
      result.current.moveTodo("c", -1);
    });
    await waitFor(() => expect(result.current.isSyncing).toBe(false));

    // Read before the save: the old order, and a rename made meanwhile.
    const stale = initialTodos.map((todo) => (todo.id === "b" ? { ...todo, title: "Renamed" } : todo));
    await act(async () => {
      reload.resolve({ todos: stale });
      await refreshed;
    });

    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["a", "c", "b"]);
    expect(result.current.todos.find((todo) => todo.id === "b")?.title).toBe("Renamed");
  });

  it("keeps the saved order when an update read before the save lands after it", async () => {
    const { result } = await renderTodos();
    const update = deferred<CompleteTodoResponse>();
    mocked.completeTodo.mockReturnValueOnce(update.promise);

    let toggled!: Promise<boolean>;
    act(() => {
      toggled = result.current.toggleComplete(initialTodos[0]);
    });
    act(() => {
      result.current.moveTodo("a", 1);
    });
    await waitFor(() => expect(result.current.isSyncing).toBe(false));

    await act(async () => {
      update.resolve({
        todo: { ...initialTodos[0], status: "completed" },
        nextOccurrence: null,
        recurrenceSuggestion: null,
      });
      await toggled;
    });

    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["b", "a", "c"]);
    expect(result.current.todos.find((todo) => todo.id === "a")?.status).toBe("completed");
  });
});

describe("useTodos refresh", () => {
  it("keeps the newer lists when an older reload lands last (a cached answer after the worker's timeout)", async () => {
    const { result, onError } = await renderTodos();
    const older = deferred<{ todos: Todo[] }>();
    const newer = makeTodo("d", 4);
    mocked.listTodos.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ todos: [...initialTodos, newer] });

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    await act(() => second);
    expect(result.current.todos.map((todo) => todo.id)).toContain("d");

    await act(async () => {
      older.resolve({ todos: initialTodos });
      await first;
    });
    expect(result.current.todos.map((todo) => todo.id)).toContain("d");

    // Nor does an older one's failure show.
    const failing = deferred<{ todos: Todo[] }>();
    mocked.listTodos.mockReturnValueOnce(failing.promise).mockResolvedValueOnce({ todos: initialTodos });
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    await act(async () => {
      await second;
      failing.reject(new Error("Offline"));
      await first;
    });
    expect(onError).not.toHaveBeenCalledWith("Offline");
  });
});

describe("useTodos across sessions", () => {
  it("sends a new session's moves without waiting for a reorder left over from the last one", async () => {
    const calls = holdReorders();
    const { result, rerender } = await renderTodos();

    act(() => {
      result.current.moveTodo("a", 1);
    });
    rerender({ enabled: false });
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.flaggedTodos).toHaveLength(3));

    act(() => {
      result.current.moveTodo("a", 1);
    });
    expect(mocked.reorderTodos).toHaveBeenCalledTimes(2);

    await settle(() => calls[1].resolve());
    expect(result.current.isSyncing).toBe(false);
    // The old request finishing late changes nothing.
    await settle(() => calls[0].resolve());
    expect(flaggedIds(result.current.flaggedTodos)).toEqual(["b", "a", "c"]);
    expect(mocked.reorderTodos).toHaveBeenCalledTimes(2);
  });

  it("reports no move once the session has ended", async () => {
    const { result, rerender } = await renderTodos();
    // A handler from the last render, still holding the signed-in board.
    const { moveTodo } = result.current;
    rerender({ enabled: false });

    let moved = true;
    act(() => {
      moved = moveTodo("a", 1);
    });

    expect(moved).toBe(false);
    expect(mocked.reorderTodos).not.toHaveBeenCalled();
  });

  it("clears only its own announcement on sign-out, not one sent elsewhere as it happens", async () => {
    const onError = vi.fn();
    const { result, rerender } = renderHook(
      ({ enabled }) => ({ store: useTodos(enabled, onError), announcer: useAnnouncer() }),
      { wrapper, initialProps: { enabled: true } },
    );
    await waitFor(() => expect(result.current.store.flaggedTodos).toHaveLength(3));
    act(() => {
      result.current.store.moveTodo("a", 1);
    });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved Task a"));

    // A sign-out handler announces, then the session ends and useTodos clears.
    act(() => result.current.announcer.announce("Signed out"));
    rerender({ enabled: false });

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/^Signed out$/));
  });
});

describe("useTodos dropOnTodo", () => {
  it("saves the dragged todo at the drop target's place, through the same path", async () => {
    const { result } = await renderTodos();

    act(() => result.current.startDrag("a"));
    act(() => result.current.dropOnTodo("c"));

    expect(mocked.reorderTodos).toHaveBeenCalledWith({ orderedIds: ["b", "c", "a"] });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Moved Task a to position 3 of 3"));
  });
});

const errands: Bucket = {
  id: "bk1",
  name: "Errands",
  type: "general",
  color: "#F97316",
  sortOrder: 0,
  archivedAt: null,
  system: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

/** The app-wide announcer's text once its message has gone in. */
async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer").textContent).toBe(text));
}

describe("useTodos toggleComplete", () => {
  it("completes through the complete endpoint with today's date, and adds the next occurrence", async () => {
    const { result } = await renderTodos();
    const next = makeTodo("a2", 4, { dueDate: "2026-12-01T00:00:00.000Z" });
    mocked.completeTodo.mockResolvedValue({
      todo: { ...initialTodos[0], status: "completed" },
      nextOccurrence: next,
      recurrenceSuggestion: null,
    });

    await act(() => result.current.toggleComplete(initialTodos[0]));

    expect(mocked.completeTodo).toHaveBeenCalledWith("a", { today: localDay() });
    expect(result.current.todos.find((todo) => todo.id === "a")?.status).toBe("completed");
    expect(result.current.todos.filter((todo) => todo.id === "a2")).toEqual([next]);
  });

  it("keeps one copy of a next occurrence a retried complete returns again", async () => {
    const { result } = await renderTodos();
    const next = makeTodo("a2", 4, { dueDate: "2026-12-01T00:00:00.000Z" });
    mocked.completeTodo.mockResolvedValue({
      todo: { ...initialTodos[0], status: "completed" },
      nextOccurrence: next,
      recurrenceSuggestion: null,
    });

    await act(() => result.current.toggleComplete(initialTodos[0]));
    await act(() => result.current.toggleComplete(initialTodos[0]));

    expect(result.current.todos.filter((todo) => todo.id === "a2")).toHaveLength(1);
  });

  it("reopens through the reopen endpoint, and drops the occurrence it took back", async () => {
    const { result } = await renderTodos();
    const next = makeTodo("a2", 4, { dueDate: "2026-12-01T00:00:00.000Z" });
    mocked.completeTodo.mockResolvedValue({
      todo: { ...initialTodos[0], status: "completed" },
      nextOccurrence: next,
      recurrenceSuggestion: null,
    });
    await act(() => result.current.toggleComplete(initialTodos[0]));

    mocked.reopenTodo.mockResolvedValue({ todo: initialTodos[0], removedOccurrenceId: "a2" });
    await act(() => result.current.toggleComplete({ ...initialTodos[0], status: "completed" }));

    expect(mocked.reopenTodo).toHaveBeenCalledWith("a");
    expect(result.current.todos.find((todo) => todo.id === "a")?.status).toBe("active");
    expect(result.current.todos.some((todo) => todo.id === "a2")).toBe(false);
  });
});

describe("useTodos announcements", () => {
  it("announces a created bucket and task", async () => {
    mocked.createBucket.mockResolvedValue(errands);
    mocked.createTodo.mockResolvedValue(makeTodo("n", 4, { title: "Buy stamps", bucketId: errands.id }));
    const { result } = await renderTodos();

    await act(() => result.current.createBucket(" Errands ", errands.color));
    await expectAnnounced("List Errands created");

    await act(() => result.current.createTodo({ title: "Buy stamps", bucketId: errands.id, dueDate: null }));
    await expectAnnounced("Buy stamps added");
  });

  it("announces a task completed and reopened", async () => {
    const { result } = await renderTodos();
    const todo = result.current.flaggedTodos[0];

    mocked.completeTodo.mockResolvedValue({
      todo: { ...todo, status: "completed" },
      nextOccurrence: null,
      recurrenceSuggestion: null,
    });
    await act(() => result.current.toggleComplete(todo));
    await expectAnnounced("Task a completed");

    mocked.reopenTodo.mockResolvedValue({ todo: { ...todo, status: "active" }, removedOccurrenceId: null });
    await act(() => result.current.toggleComplete({ ...todo, status: "completed" }));
    await expectAnnounced("Task a reopened");
  });

  it("announces when a repeating task's next one is due", async () => {
    const { result } = await renderTodos();
    const todo = result.current.flaggedTodos[0];
    const next = makeTodo("a2", 4, { dueDate: "2026-12-01T00:00:00.000Z" });

    mocked.completeTodo.mockResolvedValue({
      todo: { ...todo, status: "completed" },
      nextOccurrence: next,
      recurrenceSuggestion: null,
    });
    await act(() => result.current.toggleComplete(todo));
    await expectAnnounced(
      `Task a completed. Next one due ${new Date("2026-12-01T12:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric" })}.`,
    );
  });

  it("announces a task flagged and unflagged", async () => {
    const { result } = await renderTodos();
    const todo = result.current.todos.find((item) => item.id === "x")!;

    mocked.updateTodo.mockResolvedValue({ ...todo, isFlagged: true });
    await act(() => result.current.toggleFlag(todo));
    await expectAnnounced("Task x flagged");

    mocked.updateTodo.mockResolvedValue({ ...todo, isFlagged: false });
    await act(() => result.current.toggleFlag({ ...todo, isFlagged: true }));
    await expectAnnounced("Task x unflagged");
  });

  it("announces a deleted task and bucket", async () => {
    mocked.deleteTodo.mockResolvedValue();
    mocked.deleteBucket.mockResolvedValue();
    const { result } = await renderTodos();

    await act(() => result.current.deleteTodo(result.current.flaggedTodos[0]));
    await expectAnnounced("Task a deleted");

    await act(() => result.current.deleteBucket(errands));
    await expectAnnounced("List Errands deleted");
  });

  it("saves an edit, puts it in the list and announces it", async () => {
    const { result } = await renderTodos();
    const todo = result.current.flaggedTodos[0];
    mocked.updateTodo.mockResolvedValue({ ...todo, title: "Water plants" });

    let saved: Todo | null = null;
    await act(async () => {
      saved = await result.current.editTodo(todo, { title: "Water plants" });
    });

    expect(mocked.updateTodo).toHaveBeenCalledWith("a", { title: "Water plants" });
    expect(saved).toMatchObject({ title: "Water plants" });
    expect(result.current.todos.find((item) => item.id === "a")?.title).toBe("Water plants");
    await expectAnnounced("Water plants saved");
  });

  it("reports a failed edit and returns null", async () => {
    mocked.updateTodo.mockRejectedValue(new api.ApiError(400, "Something that repeats needs a due date"));
    const { result, onError } = await renderTodos();

    let saved: Todo | null = makeTodo("n", 4);
    await act(async () => {
      saved = await result.current.editTodo(result.current.flaggedTodos[0], { dueDate: null });
    });

    expect(saved).toBeNull();
    expect(onError).toHaveBeenLastCalledWith("Something that repeats needs a due date");
  });

  it("says a deleted repeating task won't repeat", async () => {
    mocked.deleteTodo.mockResolvedValue();
    const { result } = await renderTodos();
    const weekly = { freq: "weekly", interval: 1, byWeekday: null, anchor: "2026-11-23", slot: "2026-11-23" } as const;

    await act(() => result.current.deleteTodo({ ...result.current.flaggedTodos[0], recurrence: weekly }));
    await expectAnnounced("Task a deleted. It won't repeat.");

    // A completed one's series goes on from its next occurrence.
    await act(() =>
      result.current.deleteTodo({ ...result.current.flaggedTodos[0], recurrence: weekly, status: "completed" }),
    );
    await expectAnnounced("Task b deleted");
  });

  it("reports a failure through onError and announces nothing", async () => {
    mocked.createTodo.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result, onError } = await renderTodos();

    let created: Todo | null = makeTodo("n", 4);
    await act(async () => {
      created = await result.current.createTodo({ title: "Buy stamps", bucketId: null, dueDate: null });
    });

    expect(created).toBeNull();
    expect(onError).toHaveBeenLastCalledWith("Server is down");
    await act(() => new Promise((resolve) => setTimeout(resolve, ANNOUNCE_DELAY_MS * 2)));
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
  });

  it("drops a result that lands after sign-out: no announcement, state or error", async () => {
    const { result, rerender, onError } = await renderTodos();
    const todo = result.current.flaggedTodos[0];
    const update = deferred<CompleteTodoResponse>();
    mocked.completeTodo.mockReturnValue(update.promise);
    const failed = deferred<void>();
    mocked.deleteTodo.mockReturnValue(failed.promise);

    let requests: Array<Promise<unknown>> = [];
    act(() => {
      requests = [result.current.toggleComplete(todo), result.current.deleteTodo(todo)];
    });
    rerender({ enabled: false });
    onError.mockClear();
    await act(async () => {
      update.resolve({ todo: { ...todo, status: "completed" }, nextOccurrence: null, recurrenceSuggestion: null });
      failed.reject(new api.ApiError(500, "Server is down"));
      await Promise.all(requests);
    });

    await act(() => new Promise((resolve) => setTimeout(resolve, ANNOUNCE_DELAY_MS * 2)));
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
    expect(result.current.todos).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("useTodos clearCompleted", () => {
  const done = (id: string) =>
    makeTodo(id, 9, { bucketId: errands.id, isFlagged: false, status: "completed", completedAt: STAMP });

  it("drops the tasks the server deleted and announces how many, without loading again", async () => {
    mocked.listTodos.mockResolvedValue({ todos: [...initialTodos, done("d1"), done("d2")] });
    mocked.clearCompleted.mockResolvedValue({ deletedIds: ["d1", "d2"] });
    const { result } = await renderTodos();

    let cleared = false;
    await act(async () => {
      cleared = await result.current.clearCompleted(errands);
    });

    expect(cleared).toBe(true);
    expect(mocked.clearCompleted).toHaveBeenCalledWith("bk1");
    expect(result.current.todos.map((todo) => todo.id)).toEqual(["a", "b", "x", "c"]);
    expect(mocked.listTodos).toHaveBeenCalledOnce();
    await expectAnnounced("Cleared 2 completed tasks");
  });

  it("loads again when it didn't delete one it showed, counting one deleted elsewhere as cleared", async () => {
    mocked.listTodos.mockResolvedValue({ todos: [...initialTodos, done("d1"), done("d2"), done("d3")] });
    // Elsewhere meanwhile, d2 was deleted and d3 reopened: the server deleted only d1.
    mocked.clearCompleted.mockResolvedValue({ deletedIds: ["d1"] });
    const { result } = await renderTodos();
    mocked.listTodos.mockResolvedValue({
      todos: [...initialTodos, { ...done("d3"), status: "active", completedAt: null }],
    });

    await act(async () => {
      await result.current.clearCompleted(errands);
    });

    expect(mocked.listTodos).toHaveBeenCalledTimes(2);
    expect(result.current.todos.map((todo) => [todo.id, todo.status])).toEqual([
      ["a", "active"],
      ["b", "active"],
      ["x", "active"],
      ["c", "active"],
      ["d3", "active"],
    ]);
    await expectAnnounced("Cleared 2 completed tasks");
  });

  it("says what happened through the report it's given, when that sends it", async () => {
    mocked.listTodos.mockResolvedValue({ todos: [...initialTodos, done("d1")] });
    mocked.clearCompleted.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result, onError } = await renderTodos();
    onError.mockClear();
    const held: Array<() => void> = [];

    await act(async () => {
      await result.current.clearCompleted(errands, (send) => held.push(send));
    });

    expect(onError).not.toHaveBeenCalled();
    act(() => held.forEach((send) => send()));
    expect(onError).toHaveBeenLastCalledWith("Server is down");
  });

  it("reports a failure and keeps every task", async () => {
    mocked.listTodos.mockResolvedValue({ todos: [...initialTodos, done("d1")] });
    mocked.clearCompleted.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result, onError } = await renderTodos();

    let cleared = true;
    await act(async () => {
      cleared = await result.current.clearCompleted(errands);
    });

    expect(cleared).toBe(false);
    expect(onError).toHaveBeenLastCalledWith("Server is down");
    expect(result.current.todos.map((todo) => todo.id)).toContain("d1");
  });
});

describe("useTodos where items are bought (Phase 4 T13)", () => {
  const groceries: Bucket = {
    id: "g",
    name: "Groceries",
    type: "shopping",
    color: "#22C55E",
    sortOrder: 0,
    archivedAt: null,
    system: "groceries",
    createdAt: STAMP,
    updatedAt: STAMP,
  };
  const sriracha = makeTodo("s", 4, { title: "Sriracha", bucketId: groceries.id, isFlagged: false });
  const setting = (itemKey: string, fields: Partial<ItemSetting> = {}): ItemSetting => ({
    itemKey,
    store: null,
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: STAMP,
    ...fields,
  });

  beforeEach(() => {
    mocked.listBuckets.mockResolvedValue({ buckets: [groceries] });
    mocked.listTodos.mockResolvedValue({ todos: [...initialTodos, sriracha] });
  });

  it("labels a Groceries task from the item settings loaded with the tasks, and nothing else", async () => {
    mocked.listItemSettings.mockResolvedValueOnce({ settings: [setting("sriracha", { store: "Aldi" })] });
    const { result } = await renderTodos();

    await waitFor(() => expect(result.current.storeOfTodo(sriracha)).toBe("Aldi"));
    // The same title outside Groceries isn't a grocery item.
    expect(result.current.storeOfTodo({ ...sriracha, bucketId: null })).toBeNull();
  });

  it("keeps the store lookup when a refresh brings the same settings, and rebuilds it when they change", async () => {
    const aldi = () => ({ settings: [setting("sriracha", { store: "Aldi" })] });
    mocked.listItemSettings.mockResolvedValueOnce(aldi()).mockResolvedValueOnce(aldi());
    const { result } = await renderTodos();
    await waitFor(() => expect(result.current.storeOfTodo(sriracha)).toBe("Aldi"));
    const { itemStores, storeOfTodo } = result.current;

    await act(() => result.current.refresh());
    expect(result.current.itemStores).toBe(itemStores);
    expect(result.current.storeOfTodo).toBe(storeOfTodo);

    mocked.listItemSettings.mockResolvedValueOnce({ settings: [setting("sriracha", { store: "Costco" })] });
    await act(() => result.current.refresh());
    expect(result.current.storeOfTodo(sriracha)).toBe("Costco");
  });

  it("still shows the tasks when the item settings can't load", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocked.listItemSettings.mockRejectedValueOnce(new api.OfflineError());
    const { result, onError } = await renderTodos();

    expect(result.current.todos).toHaveLength(5);
    expect(result.current.storeOfTodo(sriracha)).toBeNull();
    expect(onError).not.toHaveBeenCalledWith(expect.any(String));
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("saves a store under the item as the user's merges leave it, and relabels at once", async () => {
    mocked.listItemSettings.mockResolvedValueOnce({
      settings: [setting("sriracha", { mergeInto: "hot sauce" }), setting("hot sauce")],
    });
    mocked.updateItemSetting.mockResolvedValueOnce(setting("hot sauce", { store: "Costco" }));
    const { result } = await renderTodos();
    await waitFor(() => expect(result.current.itemStores.keyOf("Sriracha")).toBe("hot sauce"));

    let saved = false;
    await act(async () => {
      saved = await result.current.setItemStore("Sriracha", "Costco");
    });

    expect(saved).toBe(true);
    expect(mocked.updateItemSetting).toHaveBeenCalledExactlyOnceWith({ itemKey: "hot sauce", store: "Costco" });
    expect(result.current.storeOfTodo(sriracha)).toBe("Costco");
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Sriracha: bought at Costco from now on"));
  });

  it("reports a store that couldn't be saved, and says so to the caller", async () => {
    mocked.updateItemSetting.mockRejectedValueOnce(new Error("Server unavailable"));
    const { result, onError } = await renderTodos();

    let saved = true;
    await act(async () => {
      saved = await result.current.setItemStore("Sriracha", "Costco");
    });

    expect(saved).toBe(false);
    expect(onError).toHaveBeenLastCalledWith("Server unavailable");
  });
});
