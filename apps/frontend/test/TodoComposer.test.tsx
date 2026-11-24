import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, Todo } from "@todo-app/shared";

import { TodoComposer } from "../src/components/TodoComposer";
import { expectEveryFieldNamed } from "./fields";

const STAMP = "2026-11-01T00:00:00.000Z";

const created: Todo = {
  id: "t1",
  title: "Buy stamps",
  notes: null,
  bucketId: null,
  status: "active",
  isFlagged: false,
  source: "manual",
  dueDate: null,
  recurrence: null,
  priorityOrder: 0,
  completedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

const errands: Bucket = {
  id: "b2",
  name: "Errands",
  type: "general",
  color: "#22C55E",
  sortOrder: 0,
  archivedAt: null,
  system: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

type CreateTodo = ComponentProps<typeof TodoComposer>["onCreateTodo"];
type CreateBucket = ComponentProps<typeof TodoComposer>["onCreateBucket"];

function Harness({ onCreateTodo, onCreateBucket }: { onCreateTodo: CreateTodo; onCreateBucket: CreateBucket }) {
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        + New to-do
      </button>
      <TodoComposer
        isOpen={isOpen}
        buckets={buckets}
        onClose={() => setIsOpen(false)}
        onCreateBucket={async (name, color) => {
          const bucket = await onCreateBucket(name, color);
          if (bucket) {
            setBuckets((current) => [...current, bucket]);
          }
          return bucket;
        }}
        onCreateTodo={onCreateTodo}
      />
    </>
  );
}

async function openComposer() {
  const user = userEvent.setup();
  const onCreateTodo = vi.fn<CreateTodo>().mockResolvedValue(created);
  const onCreateBucket = vi.fn<CreateBucket>().mockResolvedValue(errands);
  render(<Harness onCreateTodo={onCreateTodo} onCreateBucket={onCreateBucket} />);
  await user.click(screen.getByRole("button", { name: "+ New to-do" }));
  return { user, onCreateTodo, onCreateBucket };
}

describe("TodoComposer", () => {
  it("opens as a dialog named Create a task, with focus in the Task field", async () => {
    await openComposer();
    expect(screen.getByRole("dialog", { name: "Create a task" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveFocus();
  });

  it("closes on Esc and keeps the draft for next time", async () => {
    const { user } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Buy stamps");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+ New to-do" }));
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Buy stamps");
  });

  it("submits with Enter and closes", async () => {
    const { user, onCreateTodo } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Buy stamps{Enter}");
    expect(onCreateTodo).toHaveBeenCalledWith(expect.objectContaining({ title: "Buy stamps" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("names every field, the bucket builder's included", async () => {
    const { user } = await openComposer();
    await user.click(screen.getByRole("button", { name: "+ Create a new bucket" }));

    for (const name of ["Task", "Notes", "Bucket name"]) {
      expect(screen.getByRole("textbox", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("combobox", { name: "Bucket" })).toBeInTheDocument();
    expect(screen.getByLabelText("Due date")).toHaveAttribute("type", "date");
    expect(screen.getByRole("group", { name: "Color" })).toBeInTheDocument();
    expectEveryFieldNamed();
  });

  it("marks Task required, with the visible note hidden from the name", async () => {
    await openComposer();
    const task = screen.getByRole("textbox", { name: "Task" });
    expect(task).toBeRequired();
    expect(screen.getByText("(required)")).toHaveAttribute("aria-hidden", "true");
  });

  it("submitting empty focuses Task and says what's missing, without calling the API", async () => {
    const { user, onCreateTodo } = await openComposer();
    const addTask = screen.getByRole("button", { name: "Add task" });
    expect(addTask).toBeEnabled();
    await user.click(addTask);

    const task = screen.getByRole("textbox", { name: "Task" });
    expect(task).toHaveFocus();
    expect(task).toBeInvalid();
    expect(task).toHaveAccessibleDescription("Enter a task");
    expect(onCreateTodo).not.toHaveBeenCalled();

    // Fixed and resubmitted, the error goes.
    await user.type(task, "Buy stamps{Enter}");
    expect(onCreateTodo).toHaveBeenCalledTimes(1);
  });

  it("starts each opening without the last opening's error", async () => {
    const { user } = await openComposer();
    await user.click(screen.getByRole("button", { name: "Add task" }));
    expect(screen.getByText("Enter a task")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "+ New to-do" }));
    expect(screen.queryByText("Enter a task")).not.toBeInTheDocument();
  });

  it("marks the form busy and shows Adding task… while the save is in flight", async () => {
    const { user, onCreateTodo } = await openComposer();
    let finish: (todo: Todo) => void = () => {};
    onCreateTodo.mockImplementation(() => new Promise<Todo>((resolve) => (finish = resolve)));
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Buy stamps{Enter}");

    const dialog = screen.getByRole("dialog", { name: "Create a task" });
    expect(dialog.querySelector("form")).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByRole("button", { name: "Adding task…" })).toBeDisabled();

    await act(async () => {
      finish(created);
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a create still running when the composer is closed and reopened leaves the new opening alone", async () => {
    const { user, onCreateTodo } = await openComposer();
    let finish: (todo: Todo) => void = () => {};
    onCreateTodo.mockImplementation(() => new Promise<Todo>((resolve) => (finish = resolve)));
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Buy stamps{Enter}");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "+ New to-do" }));
    expect(screen.getByRole("button", { name: "Add task" })).toBeEnabled();
    const notes = screen.getByRole("textbox", { name: "Notes" });
    await user.type(notes, "First class");

    await act(async () => {
      finish(created);
      await Promise.resolve();
    });
    // Still open; the sent title is cleared so it isn't sent twice, and the new notes stay.
    expect(screen.getByRole("dialog", { name: "Create a task" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("");
    expect(notes).toHaveValue("First class");
    expect(screen.getByRole("button", { name: "Add task" })).toBeEnabled();
  });

  it("a bucket created after the builder was hidden doesn't pull focus later", async () => {
    const { user, onCreateBucket } = await openComposer();
    let finish: (bucket: Bucket) => void = () => {};
    onCreateBucket.mockImplementation(() => new Promise<Bucket>((resolve) => (finish = resolve)));
    await user.click(screen.getByRole("button", { name: "+ Create a new bucket" }));
    await user.type(screen.getByRole("textbox", { name: "Bucket name" }), "Errands{Enter}");
    await user.click(screen.getByRole("button", { name: "Hide bucket builder" }));
    await act(async () => {
      finish(errands);
      await Promise.resolve();
    });

    await user.click(screen.getByRole("button", { name: "+ Create a new bucket" }));
    await user.click(screen.getByRole("button", { name: "Hide bucket builder" }));
    expect(screen.getByRole("button", { name: "+ Create a new bucket" })).toHaveFocus();
  });

  it("Enter in the bucket name creates the bucket and selects it, without submitting the task", async () => {
    const { user, onCreateTodo, onCreateBucket } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Buy stamps");
    await user.click(screen.getByRole("button", { name: "+ Create a new bucket" }));
    await user.click(screen.getByRole("button", { name: "Green" }));
    await user.type(screen.getByRole("textbox", { name: "Bucket name" }), "Errands{Enter}");

    expect(onCreateBucket).toHaveBeenCalledWith("Errands", "#22C55E");
    expect(onCreateTodo).not.toHaveBeenCalled();
    // The builder closed under focus; focus is on the select that now shows the new bucket.
    expect(screen.getByRole("combobox", { name: "Bucket" })).toHaveDisplayValue("Errands");
    expect(screen.getByRole("combobox", { name: "Bucket" })).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: "Bucket name" })).not.toBeInTheDocument();
  });

  it("an empty bucket name is an error on that field, not a silent no-op", async () => {
    const { user, onCreateBucket } = await openComposer();
    await user.click(screen.getByRole("button", { name: "+ Create a new bucket" }));
    await user.click(screen.getByRole("button", { name: "Save bucket" }));

    const name = screen.getByRole("textbox", { name: "Bucket name" });
    expect(name).toHaveFocus();
    expect(name).toHaveAccessibleDescription("Enter a bucket name");
    expect(onCreateBucket).not.toHaveBeenCalled();
  });
});
