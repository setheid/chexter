import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, Todo } from "@todo-app/shared";

import { BucketBoard } from "../src/components/BucketBoard";

/** A list's completed tasks: below what's left, under a "Completed (n)" divider with Clear. */

const STAMP = "2026-11-01T00:00:00.000Z";

const errands: Bucket = {
  id: "b1",
  name: "Errands",
  type: "general",
  color: "#F97316",
  sortOrder: 0,
  archivedAt: null,
  system: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

function task(id: string, title: string, completedAt: string | null = null): Todo {
  return {
    id,
    title,
    notes: null,
    bucketId: errands.id,
    status: completedAt ? "completed" : "active",
    isFlagged: false,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder: Number(id.slice(1)),
    completedAt,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

function renderBoard(
  todos: Todo[],
  onClearCompleted = vi.fn(),
  krogerCart?: React.ComponentProps<typeof BucketBoard>["krogerCart"],
) {
  render(
    <BucketBoard
      bucket={errands}
      todos={todos}
      krogerCart={krogerCart}
      onToggleComplete={vi.fn()}
      onToggleFlag={vi.fn()}
      onDeleteTodo={vi.fn()}
      onEditTodo={vi.fn()}
      onDeleteBucket={vi.fn()}
      onClearCompleted={onClearCompleted}
    />,
  );
  return onClearCompleted;
}

/** The cards' titles, top to bottom, with the divider where it is. */
function order(): string[] {
  return [...document.querySelectorAll("[data-flip-key]")].map((element) =>
    element.matches(".done-divider") ? "--" : (element.querySelector(".todo-title-row span")?.textContent ?? ""),
  );
}

describe("a list's completed tasks", () => {
  it("sink below what's left, the latest done first, under a divider that counts them", () => {
    renderBoard([
      task("t1", "Stamps", "2026-12-14T09:00:00.000Z"),
      task("t2", "Return books"),
      task("t3", "Recycling", "2026-12-14T11:00:00.000Z"),
      task("t4", "Haircut"),
    ]);

    expect(order()).toEqual(["Return books", "Haircut", "--", "Recycling", "Stamps"]);
    expect(screen.getByRole("heading", { level: 3, name: "Completed (2)" })).toBeInTheDocument();
  });

  it("are cleared through Clear, which asks the app to confirm", async () => {
    const user = userEvent.setup();
    const onClear = renderBoard([task("t1", "Stamps", STAMP), task("t2", "Return books")]);

    await user.click(screen.getByRole("button", { name: "Clear 1 completed task" }));

    expect(onClear).toHaveBeenCalledWith(errands);
  });

  it("show no divider or Clear while nothing is done", () => {
    renderBoard([task("t1", "Stamps"), task("t2", "Return books")]);

    expect(screen.queryByRole("heading", { name: /^Completed/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Clear/ })).not.toBeInTheDocument();
  });

  it("say so when everything is done", () => {
    renderBoard([task("t1", "Stamps", STAMP)]);

    expect(screen.getByText("Everything on this list is done.")).toBeInTheDocument();
  });
});

/**
 * The board with a store that completes and reopens as the server's answer
 * would: at once, or when `answer` settles.
 */
function LiveBoard({ initial, answer = Promise.resolve() }: { initial: Todo[]; answer?: Promise<void> }) {
  const [todos, setTodos] = useState(initial);
  const toggle = async (todo: Todo) => {
    await answer;
    setTodos((current) =>
      current.map((item) =>
        item.id === todo.id
          ? {
              ...item,
              status: item.status === "completed" ? "active" : "completed",
              completedAt: item.status === "completed" ? null : new Date().toISOString(),
            }
          : item,
      ),
    );
    return true;
  };
  return (
    <BucketBoard
      bucket={errands}
      todos={todos}
      onToggleComplete={toggle}
      onToggleFlag={vi.fn()}
      onDeleteTodo={vi.fn()}
      onEditTodo={vi.fn()}
      onDeleteBucket={vi.fn()}
      onClearCompleted={vi.fn()}
    />
  );
}

describe("checking off a task", () => {
  it("moves it below, and leaves focus on the task now in its place", async () => {
    const user = userEvent.setup();
    render(<LiveBoard initial={[task("t1", "Stamps"), task("t2", "Return books"), task("t3", "Haircut")]} />);

    await user.click(screen.getByRole("checkbox", { name: "Stamps" }));

    expect(order()).toEqual(["Return books", "Haircut", "--", "Stamps"]);
    expect(screen.getByRole("checkbox", { name: "Return books" })).toHaveFocus();
  });

  it("reopened, goes back up to its place, and focus goes with it", async () => {
    const user = userEvent.setup();
    render(
      <LiveBoard
        initial={[
          task("t1", "Stamps", "2026-12-14T09:00:00.000Z"),
          task("t2", "Return books"),
          task("t3", "Haircut", "2026-12-14T10:00:00.000Z"),
        ]}
      />,
    );

    await user.click(screen.getByRole("checkbox", { name: "Haircut" }));

    // Second among the cards before and after: the place it left is the one it came back to.
    expect(order()).toEqual(["Return books", "Haircut", "--", "Stamps"]);
    expect(screen.getByRole("checkbox", { name: "Haircut" })).toHaveFocus();
  });

  it("reopened from further down, goes back up to its place, and focus goes with it", async () => {
    const user = userEvent.setup();
    render(
      <LiveBoard
        initial={[
          task("t0", "Stamps", "2026-12-14T11:00:00.000Z"),
          task("t1", "Return books"),
          task("t2", "Haircut"),
          task("t3", "Recycling"),
          task("t4", "Oil change", "2026-12-14T09:00:00.000Z"),
        ]}
      />,
    );

    await user.click(screen.getByRole("checkbox", { name: "Stamps" }));

    // Fourth among the cards before, first after: focus follows it, not the place it left.
    expect(order()).toEqual(["Stamps", "Return books", "Haircut", "Recycling", "--", "Oil change"]);
    expect(screen.getByRole("checkbox", { name: "Stamps" })).toHaveFocus();
  });

  it("doesn't move focus later when the press changed nothing", async () => {
    const user = userEvent.setup();
    const todos = [task("t1", "Stamps"), task("t2", "Return books"), task("t3", "Haircut")];
    const board = (shown: Todo[]) => (
      <BucketBoard
        bucket={errands}
        todos={shown}
        onToggleComplete={vi.fn().mockResolvedValue(false)}
        onToggleFlag={vi.fn()}
        onDeleteTodo={vi.fn()}
        onEditTodo={vi.fn()}
        onDeleteBucket={vi.fn()}
        onClearCompleted={vi.fn()}
      />
    );
    const { rerender } = render(board(todos));

    await user.click(screen.getByRole("checkbox", { name: "Stamps" }));
    // A refresh later finds the request landed after all.
    rerender(board([task("t1", "Stamps", STAMP), todos[1], todos[2]]));

    expect(order()).toEqual(["Return books", "Haircut", "--", "Stamps"]);
    expect(screen.getByRole("checkbox", { name: "Return books" })).not.toHaveFocus();
  });

  it("doesn't take focus from where it went while the answer was on its way", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const answer = new Promise<void>((resolve) => (release = resolve));
    render(
      <>
        <LiveBoard initial={[task("t1", "Stamps"), task("t2", "Return books")]} answer={answer} />
        <input aria-label="Elsewhere" />
      </>,
    );

    await user.click(screen.getByRole("checkbox", { name: "Stamps" }));
    const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
    elsewhere.focus();
    await act(async () => {
      release();
      await answer;
    });

    expect(order()).toEqual(["Return books", "--", "Stamps"]);
    expect(elsewhere).toHaveFocus();
  });
});

describe("Build Kroger cart (Phase 7 T6)", () => {
  it("builds with a store chosen, and asks for one without", async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    renderBoard([], vi.fn(), { storeChosen: true, onPress });
    await user.click(screen.getByRole("button", { name: "Build Kroger cart" }));
    expect(onPress).toHaveBeenCalledOnce();
    cleanup();

    renderBoard([], vi.fn(), { storeChosen: false, onPress });
    expect(screen.queryByRole("button", { name: "Build Kroger cart" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Choose your Kroger store" }));
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it("isn't there unless the app offers it", () => {
    renderBoard([]);
    expect(screen.queryByRole("button", { name: /Kroger/ })).toBeNull();
  });
});
