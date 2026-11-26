import { act, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bucket, CompleteTodoResponse, RecurrenceSuggestion, Todo } from "@todo-app/shared";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { RepeatSuggestionBar } from "../src/components/RepeatSuggestionBar";
import { describeOffer, useTodos } from "../src/hooks/useTodos";
import * as api from "../src/lib/api";
import { describeCadence } from "../src/lib/repeat";
import { goOffline, goOnline } from "./offline";

/** Repeat suggestions (Phase 4 T10): the bar a completion's offer shows, and what each answer does. */

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    listBuckets: vi.fn(),
    listTodos: vi.fn(),
    listItemSettings: vi.fn(() => Promise.resolve({ settings: [] })),
    completeTodo: vi.fn(),
    reopenTodo: vi.fn(),
    createTodo: vi.fn(),
    updateTodo: vi.fn(),
    dismissRecurrence: vi.fn(),
  };
});

const mocked = vi.mocked(api);
const STAMP = "2026-11-01T00:00:00.000Z";

const plants: Todo = {
  id: "t1",
  title: "Water plants",
  notes: "The fern too",
  bucketId: "b1",
  status: "active",
  isFlagged: true,
  source: "manual",
  dueDate: null,
  recurrence: null,
  priorityOrder: 0,
  completedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

const home: Bucket = {
  id: "b1",
  name: "Home",
  type: "general",
  color: "#3366cc",
  sortOrder: 0,
  archivedAt: null,
  system: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

const weekly: RecurrenceSuggestion = {
  titleKey: "water plants",
  freq: "weekly",
  interval: 1,
  nextDueDate: "2026-12-02T00:00:00.000Z",
};

function completion(suggestion: RecurrenceSuggestion | null, todo = plants): CompleteTodoResponse {
  return {
    todo: { ...todo, status: "completed", completedAt: STAMP },
    nextOccurrence: null,
    recurrenceSuggestion: suggestion,
  };
}

/** The bar as App places it, with a page title to land on and a button that ticks `todo` as the board does. */
function Harness() {
  const store = useTodos(true, onError);
  const current = store.todos.find((todo) => todo.id === plants.id);
  const titleRef = useRef<HTMLHeadingElement>(null);
  return (
    <main tabIndex={-1}>
      <button type="button">Reload</button>
      <RepeatSuggestionBar
        offer={store.repeatOffer}
        onAccept={store.acceptRepeatOffer}
        onDismiss={store.dismissRepeatOffer}
        pageTitleRef={titleRef}
      />
      <h2 ref={titleRef} tabIndex={-1}>
        Priorities
      </h2>
      {current ? (
        <>
          <button type="button" onClick={() => void store.toggleComplete(current)}>
            Tick {current.title} ({current.status})
          </button>
          <button type="button" onClick={() => void store.editTodo(current, { title: "Water the plants" })}>
            Rename {current.title}
          </button>
        </>
      ) : null}
      <p data-testid="count">{store.todos.length}</p>
    </main>
  );
}

const onError = vi.fn();

async function renderAndComplete(suggestion: RecurrenceSuggestion | null = weekly, buckets = [home]) {
  mocked.listBuckets.mockResolvedValue({ buckets });
  mocked.listTodos.mockResolvedValue({ todos: [plants] });
  mocked.completeTodo.mockResolvedValue(completion(suggestion));
  const user = userEvent.setup();
  render(
    <LiveAnnouncer>
      <Harness />
    </LiveAnnouncer>,
  );
  await user.click(await screen.findByRole("button", { name: /^Tick Water plants/ }));
  await waitFor(() => expect(mocked.completeTodo).toHaveBeenCalled());
  return user;
}

const bar = () => screen.queryByRole("region", { name: "Repeat suggestion" });

beforeEach(() => {
  onError.mockReset();
});

afterEach(() => {
  goOnline();
});

describe("describeCadence and describeOffer", () => {
  it.each([
    [{ freq: "daily", interval: 1 }, "every day", "daily"],
    [{ freq: "weekly", interval: 1 }, "every week", "weekly"],
    [{ freq: "weekly", interval: 2 }, "every 2 weeks", "every 2 weeks"],
    [{ freq: "monthly", interval: 1 }, "every month", "monthly"],
  ] as const)("%j: done %s, repeats %s", (cadence, every, repeats) => {
    expect(describeCadence(cadence)).toBe(every);
    expect(describeOffer({ todo: plants, suggestion: { ...weekly, ...cadence } })).toBe(
      `You've done "Water plants" ${every} lately. Make it repeat ${repeats}?`,
    );
  });
});

describe("RepeatSuggestionBar", () => {
  it("shows a completion's offer, read out once with the completion and never focused", async () => {
    await renderAndComplete();

    expect(await screen.findByRole("region", { name: "Repeat suggestion" })).toHaveTextContent(
      `You've done "Water plants" every week lately. Make it repeat weekly?`,
    );
    await waitFor(() =>
      expect(screen.getByTestId("announcer")).toHaveTextContent(
        `Water plants completed. You've done "Water plants" every week lately. Make it repeat weekly?`,
      ),
    );
    expect(bar()).not.toContainElement(document.activeElement as HTMLElement);
  });

  it("shows nothing for a completion with no offer", async () => {
    await renderAndComplete(null);
    await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent("Water plants completed"));
    expect(bar()).toBeNull();
  });

  it("Make it repeat creates the next task, a copy of the completed one on the offer's rule", async () => {
    const user = await renderAndComplete();
    const created = { ...plants, id: "t2", dueDate: weekly.nextDueDate };
    mocked.createTodo.mockResolvedValue(created);

    await user.click(within(bar()!).getByRole("button", { name: "Make it repeat" }));

    expect(mocked.createTodo).toHaveBeenCalledWith({
      title: "Water plants",
      notes: "The fern too",
      bucketId: "b1",
      isFlagged: true,
      dueDate: weekly.nextDueDate,
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    await waitFor(() => expect(bar()).toBeNull());
    expect(screen.getByTestId("count")).toHaveTextContent("2");
    expect(screen.getByRole("heading", { name: "Priorities" })).toHaveFocus();
    await waitFor(() =>
      expect(screen.getByTestId("announcer")).toHaveTextContent("Water plants repeats weekly. Next one due Dec 2."),
    );
  });

  it("copies the task as it is now, edits since the offer included", async () => {
    const user = await renderAndComplete();
    mocked.updateTodo.mockImplementation((id, patch) =>
      Promise.resolve({ ...plants, status: "completed", completedAt: STAMP, ...patch, id } as Todo),
    );
    await user.click(screen.getByRole("button", { name: "Rename Water plants" }));
    await screen.findByRole("button", { name: "Rename Water the plants" });
    mocked.createTodo.mockResolvedValue({ ...plants, id: "t2", title: "Water the plants" });

    await user.click(within(bar()!).getByRole("button", { name: "Make it repeat" }));

    expect(mocked.createTodo).toHaveBeenCalledWith(expect.objectContaining({ title: "Water the plants" }));
  });

  it("leaves the new task in no bucket when the old one is gone", async () => {
    const user = await renderAndComplete(weekly, []);
    mocked.createTodo.mockResolvedValue({ ...plants, id: "t2", bucketId: null });

    await user.click(within(bar()!).getByRole("button", { name: "Make it repeat" }));

    expect(mocked.createTodo).toHaveBeenCalledWith(expect.objectContaining({ bucketId: null }));
  });

  it("keeps the offer when creating the task fails", async () => {
    const user = await renderAndComplete();
    mocked.createTodo.mockRejectedValue(new Error("Bucket not found"));

    await user.click(within(bar()!).getByRole("button", { name: "Make it repeat" }));

    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("Bucket not found"));
    expect(bar()).not.toBeNull();
  });

  it("Not now closes the bar and saves nothing", async () => {
    const user = await renderAndComplete();
    await user.click(within(bar()!).getByRole("button", { name: "Not now" }));

    expect(bar()).toBeNull();
    expect(mocked.dismissRecurrence).not.toHaveBeenCalled();
    expect(mocked.createTodo).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Priorities" })).toHaveFocus();
  });

  it("Don't ask again saves the title's key, then closes", async () => {
    const user = await renderAndComplete();
    mocked.dismissRecurrence.mockResolvedValue();

    await user.click(within(bar()!).getByRole("button", { name: "Don't ask again" }));

    expect(mocked.dismissRecurrence).toHaveBeenCalledWith("water plants");
    await waitFor(() => expect(bar()).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId("announcer")).toHaveTextContent("Won't suggest repeating Water plants again"),
    );
  });

  it("goes when the task is reopened", async () => {
    const user = await renderAndComplete();
    mocked.reopenTodo.mockResolvedValue({ todo: plants, removedOccurrenceId: null });

    await user.click(screen.getByRole("button", { name: /^Tick Water plants/ }));

    await waitFor(() => expect(bar()).toBeNull());
  });

  it("turns off its writes offline, but Not now still closes it", async () => {
    const user = await renderAndComplete();
    goOffline();

    const region = bar()!;
    expect(within(region).getByRole("button", { name: "Make it repeat" })).toBeDisabled();
    expect(within(region).getByRole("button", { name: "Don't ask again" })).toBeDisabled();
    await user.click(within(region).getByRole("button", { name: "Not now" }));
    expect(bar()).toBeNull();
  });

  it("sends one answer however often it's clicked", async () => {
    const user = await renderAndComplete();
    let finish: (todo: Todo) => void = () => {};
    mocked.createTodo.mockReturnValue(new Promise((resolve) => (finish = resolve)));

    const button = within(bar()!).getByRole("button", { name: "Make it repeat" });
    await user.click(button);
    await user.click(button);
    await act(() => Promise.resolve(finish({ ...plants, id: "t2" })));

    expect(mocked.createTodo).toHaveBeenCalledTimes(1);
  });
});
