import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Todo } from "@todo-app/shared";

import { TodoComposer } from "../src/components/TodoComposer";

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
  priorityOrder: 0,
  completedAt: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};

type CreateTodo = ComponentProps<typeof TodoComposer>["onCreateTodo"];

function Harness({ onCreateTodo }: { onCreateTodo: CreateTodo }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        + New to-do
      </button>
      <TodoComposer
        isOpen={isOpen}
        buckets={[]}
        onClose={() => setIsOpen(false)}
        onCreateBucket={vi.fn().mockResolvedValue(null)}
        onCreateTodo={onCreateTodo}
      />
    </>
  );
}

async function openComposer() {
  const user = userEvent.setup();
  const onCreateTodo = vi.fn<CreateTodo>().mockResolvedValue(created);
  render(<Harness onCreateTodo={onCreateTodo} />);
  await user.click(screen.getByRole("button", { name: "+ New to-do" }));
  return { user, onCreateTodo };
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
});
