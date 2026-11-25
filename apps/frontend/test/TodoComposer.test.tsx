import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { dayToIso, localDay, type Bucket, type Recurrence, type Todo, type UpdateTodoRequest } from "@todo-app/shared";

import { TodoComposer } from "../src/components/TodoComposer";
import { itemStores } from "../src/lib/itemStores";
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

describe("TodoComposer repeats", () => {
  it("creates a weekly task, setting the due date to today and saying so", async () => {
    const { user, onCreateTodo } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Water plants");

    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    await user.selectOptions(repeat, "Weekly");

    expect(screen.getByLabelText("Due date")).toHaveValue(localDay());
    expect(repeat).toHaveAccessibleDescription("Due date set to today: a repeating task needs one.");
    await user.click(screen.getByRole("button", { name: "Add task" }));
    expect(onCreateTodo).toHaveBeenCalledWith({
      title: "Water plants",
      notes: null,
      bucketId: null,
      dueDate: dayToIso(localDay()),
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
  });

  it("takes back the due date it set when the repeat is taken back", async () => {
    const { user, onCreateTodo } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Water plants");
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    await user.selectOptions(repeat, "Weekly");
    await user.selectOptions(repeat, "Doesn't repeat");

    expect(screen.getByLabelText("Due date")).toHaveValue("");
    expect(repeat).not.toHaveAccessibleDescription();
    await user.click(screen.getByRole("button", { name: "Add task" }));
    expect(onCreateTodo).toHaveBeenCalledWith(expect.objectContaining({ dueDate: null, recurrence: null }));
  });

  it("keeps a due date the user set when the repeat is taken back", async () => {
    const { user } = await openComposer();
    const due = screen.getByLabelText("Due date");
    await user.type(due, "2026-12-24");
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    await user.selectOptions(repeat, "Weekly");
    await user.selectOptions(repeat, "Doesn't repeat");

    expect(due).toHaveValue("2026-12-24");
  });

  it("keeps a due date that is already set", async () => {
    const { user } = await openComposer();
    const due = screen.getByLabelText("Due date");
    await user.type(due, "2026-12-24");

    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Monthly");

    expect(due).toHaveValue("2026-12-24");
    expect(screen.getByRole("combobox", { name: "Repeat" })).not.toHaveAccessibleDescription();
  });

  it("repeats on the weekdays ticked under Custom", async () => {
    const { user, onCreateTodo } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Gym");
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Custom");

    const every = screen.getByRole("spinbutton", { name: "Every" });
    await user.clear(every);
    await user.type(every, "2");
    expect(screen.getByRole("combobox", { name: "Unit" })).toHaveDisplayValue("Weeks");
    const days = screen.getByRole("group", { name: "On these days" });
    await user.click(within(days).getByRole("checkbox", { name: "Thu" }));
    await user.click(within(days).getByRole("checkbox", { name: "Mon" }));
    expectEveryFieldNamed();
    await user.click(screen.getByRole("button", { name: "Add task" }));

    expect(onCreateTodo).toHaveBeenCalledWith(
      expect.objectContaining({ recurrence: { freq: "weekly", interval: 2, byWeekday: [1, 4] } }),
    );
  });

  it("asks for days only for a custom weekly repeat", async () => {
    const { user } = await openComposer();
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Custom");
    await user.selectOptions(screen.getByRole("combobox", { name: "Unit" }), "Days");

    expect(screen.queryByRole("group", { name: "On these days" })).not.toBeInTheDocument();
  });

  it("says what's wrong with a custom interval, and with a repeat that lost its due date", async () => {
    const { user, onCreateTodo } = await openComposer();
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Gym");
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Custom");
    const every = screen.getByRole("spinbutton", { name: "Every" });
    await user.clear(every);
    await user.type(every, "0");
    await user.click(screen.getByRole("button", { name: "Add task" }));

    expect(every).toHaveFocus();
    expect(every).toHaveAccessibleDescription("Enter a whole number from 1 to 99");

    await user.clear(every);
    await user.type(every, "3");
    await user.clear(screen.getByLabelText("Due date"));
    await user.click(screen.getByRole("button", { name: "Add task" }));

    expect(screen.getByLabelText("Due date")).toHaveFocus();
    expect(screen.getByLabelText("Due date")).toHaveAccessibleDescription("A repeating task needs a due date");
    expect(onCreateTodo).not.toHaveBeenCalled();
  });
});

const weekly: Recurrence = { freq: "weekly", interval: 1, byWeekday: null, anchor: "2026-11-23", slot: "2026-11-23" };
const waterPlants: Todo = {
  ...created,
  id: "t9",
  title: "Water plants",
  notes: "The ferns too",
  dueDate: "2026-11-23T00:00:00.000Z",
  recurrence: weekly,
};

type UpdateTodo = NonNullable<ComponentProps<typeof TodoComposer>["onUpdateTodo"]>;

/** The edit dialog open on `todo`, as App drives it: `todo` is the task as it is now. */
function EditHarness({
  todo,
  onUpdateTodo,
  buckets = [errands],
}: {
  todo: Todo;
  onUpdateTodo: UpdateTodo;
  buckets?: Bucket[];
}) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        Edit {todo.title}
      </button>
      <TodoComposer
        isOpen={isOpen}
        todo={isOpen ? todo : null}
        buckets={buckets}
        onClose={() => setIsOpen(false)}
        onCreateBucket={vi.fn<CreateBucket>()}
        onCreateTodo={vi.fn<CreateTodo>()}
        onUpdateTodo={onUpdateTodo}
      />
    </>
  );
}

async function openEdit(todo: Todo = waterPlants, buckets?: Bucket[]) {
  const user = userEvent.setup();
  const onUpdateTodo = vi
    .fn<UpdateTodo>()
    .mockImplementation((_, changes: UpdateTodoRequest) => Promise.resolve({ ...todo, ...changes } as Todo));
  const { rerender } = render(<EditHarness todo={todo} onUpdateTodo={onUpdateTodo} buckets={buckets} />);
  await user.click(screen.getByRole("button", { name: `Edit ${todo.title}` }));
  /** The task changes while the dialog is open (a save landing, a refresh). */
  const changeTo = (next: Todo) => rerender(<EditHarness todo={next} onUpdateTodo={onUpdateTodo} buckets={buckets} />);
  return { user, onUpdateTodo, changeTo };
}

const SCOPE = { name: "This task repeats" };

describe("TodoComposer editing", () => {
  it("opens as Edit task, filled in with the task", async () => {
    await openEdit({ ...waterPlants, bucketId: errands.id });

    expect(screen.getByRole("dialog", { name: "Edit task" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Water plants");
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("The ferns too");
    expect(screen.getByRole("combobox", { name: "Bucket" })).toHaveDisplayValue("Errands");
    expect(screen.getByLabelText("Due date")).toHaveValue("2026-11-23");
    expect(screen.getByRole("combobox", { name: "Repeat" })).toHaveDisplayValue("Weekly");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
  });

  it("sends only the fields that changed", async () => {
    const { user, onUpdateTodo } = await openEdit();
    await user.clear(screen.getByRole("textbox", { name: "Notes" }));
    await user.type(screen.getByRole("textbox", { name: "Notes" }), "Just the ferns");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(waterPlants, { notes: "Just the ferns" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes without saving when nothing changed", async () => {
    const { user, onUpdateTodo } = await openEdit();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks which occurrences move only when a repeating task's due date changes", async () => {
    const { user, onUpdateTodo } = await openEdit();
    expect(screen.queryByRole("group", SCOPE)).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Notes" }), "!");
    expect(screen.queryByRole("group", SCOPE)).not.toBeInTheDocument();

    const due = screen.getByLabelText("Due date");
    await user.clear(due);
    await user.type(due, "2026-11-25");
    const scope = screen.getByRole("group", SCOPE);
    expect(within(scope).getByRole("radio", { name: "Change only this one" })).toBeChecked();
    await user.click(within(scope).getByRole("radio", { name: "Change this and later ones" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(waterPlants, {
      notes: "The ferns too!",
      dueDate: "2026-11-25T00:00:00.000Z",
      dueDateScope: "series",
    });
  });

  it("sends only this one by default", async () => {
    const { user, onUpdateTodo } = await openEdit();
    const due = screen.getByLabelText("Due date");
    await user.clear(due);
    await user.type(due, "2026-11-25");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(waterPlants, {
      dueDate: "2026-11-25T00:00:00.000Z",
      dueDateScope: "this",
    });
  });

  it("doesn't ask for a task that doesn't repeat, or when the repeat changes too", async () => {
    const { user, onUpdateTodo } = await openEdit({ ...waterPlants, recurrence: null });
    const due = screen.getByLabelText("Due date");
    await user.clear(due);
    await user.type(due, "2026-11-25");
    expect(screen.queryByRole("group", SCOPE)).not.toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Daily");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onUpdateTodo).toHaveBeenCalledWith(expect.anything(), {
      dueDate: "2026-11-25T00:00:00.000Z",
      recurrence: { freq: "daily", interval: 1, byWeekday: null },
    });
  });

  it("stops a repeat with Doesn't repeat", async () => {
    const { user, onUpdateTodo } = await openEdit();
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Doesn't repeat");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(waterPlants, { recurrence: null });
  });

  it("opens a custom repeat as Custom, with its days ticked", async () => {
    await openEdit({ ...waterPlants, recurrence: { ...weekly, interval: 2, byWeekday: [1, 4] } });

    expect(screen.getByRole("combobox", { name: "Repeat" })).toHaveDisplayValue("Custom");
    expect(screen.getByRole("spinbutton", { name: "Every" })).toHaveValue(2);
    const days = screen.getByRole("group", { name: "On these days" });
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
      const box = within(days).getByRole("checkbox", { name: day });
      if (day === "Mon" || day === "Thu") expect(box, day).toBeChecked();
      else expect(box, day).not.toBeChecked();
    }
  });

  it("starts each opening from the task, not from the last opening's edits", async () => {
    const { user } = await openEdit();
    await user.clear(screen.getByRole("textbox", { name: "Task" }));
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Something else");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Edit Water plants" }));
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Water plants");
  });

  it.each(["The ferns too\n", ""])("doesn't count notes stored as %j as changed", async (notes) => {
    const { user, onUpdateTodo } = await openEdit({ ...waterPlants, notes });
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("follows a change to the task in the fields left alone, and saves against it", async () => {
    const { user, onUpdateTodo, changeTo } = await openEdit();
    await user.clear(screen.getByRole("textbox", { name: "Task" }));
    await user.type(screen.getByRole("textbox", { name: "Task" }), "Water the ferns");

    // A save from an earlier opening lands: the task is due two days later now, with new notes.
    const landed = { ...waterPlants, title: "Water plants!", notes: "Moved", dueDate: "2026-11-25T00:00:00.000Z" };
    changeTo(landed);
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Water the ferns");
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("Moved");
    expect(screen.getByLabelText("Due date")).toHaveValue("2026-11-25");

    // Setting the date back to what the dialog opened with is a change now.
    const due = screen.getByLabelText("Due date");
    await user.clear(due);
    await user.type(due, "2026-11-23");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onUpdateTodo).toHaveBeenCalledWith(landed, {
      title: "Water the ferns",
      dueDate: "2026-11-23T00:00:00.000Z",
      dueDateScope: "this",
    });
  });

  it("shows a task's archived bucket, and can take the task out of it", async () => {
    const archived: Bucket = { ...errands, id: "b3", name: "Garden", archivedAt: STAMP };
    const { user, onUpdateTodo } = await openEdit({ ...waterPlants, bucketId: archived.id }, [errands, archived]);
    const bucket = screen.getByRole("combobox", { name: "Bucket" });
    expect(bucket).toHaveDisplayValue("Garden (archived)");

    await user.selectOptions(bucket, "No bucket");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onUpdateTodo).toHaveBeenCalledWith(expect.anything(), { bucketId: null });
  });

  it("moves only a completed occurrence, without asking", async () => {
    const { user, onUpdateTodo } = await openEdit({ ...waterPlants, status: "completed", completedAt: STAMP });
    const due = screen.getByLabelText("Due date");
    await user.clear(due);
    await user.type(due, "2026-11-25");
    expect(screen.queryByRole("group", SCOPE)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(expect.anything(), {
      dueDate: "2026-11-25T00:00:00.000Z",
      dueDateScope: "this",
    });
  });

  it("starts Custom from the preset chosen before it", async () => {
    const { user } = await openEdit({ ...waterPlants, recurrence: null, dueDate: null });
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    await user.selectOptions(repeat, "Monthly");
    await user.selectOptions(repeat, "Custom");

    expect(screen.getByRole("spinbutton", { name: "Every" })).toHaveValue(1);
    expect(screen.getByRole("combobox", { name: "Unit" })).toHaveDisplayValue("Months");
  });
});

const groceries: Bucket = { ...errands, id: "b1", name: "Groceries", type: "shopping", system: "groceries" };
const milk: Todo = { ...created, id: "t5", title: "Milk", notes: "1 gallon", bucketId: groceries.id };
const settingAt = (itemKey: string, store: string | null) => ({
  itemKey,
  store,
  mergeInto: null,
  displayName: null,
  productTypeKey: null,
  updatedAt: STAMP,
});
type SetItemStore = NonNullable<ComponentProps<typeof TodoComposer>["onSetItemStore"]>;

/** The edit dialog open on a Groceries task, with where items are bought (Phase 4 T13). */
function openGroceryEdit(todo: Todo = milk, stores = [settingAt("milk", "Costco"), settingAt("egg", "Aldi")]) {
  const user = userEvent.setup();
  const onUpdateTodo = vi
    .fn<UpdateTodo>()
    .mockImplementation((_, changes: UpdateTodoRequest) => Promise.resolve({ ...todo, ...changes } as Todo));
  const onSetItemStore = vi.fn<SetItemStore>().mockResolvedValue(true);
  const dialog = (shown: Todo, settings: typeof stores) => (
    <TodoComposer
      isOpen
      todo={shown}
      buckets={[errands, groceries]}
      onClose={vi.fn()}
      onCreateBucket={vi.fn<CreateBucket>()}
      onCreateTodo={vi.fn<CreateTodo>()}
      onUpdateTodo={onUpdateTodo}
      itemStores={itemStores(settings)}
      onSetItemStore={onSetItemStore}
    />
  );
  const { rerender } = render(dialog(todo, stores));
  /** The task or the item settings as a refresh brings them, with the dialog still open. */
  const refresh = (shown: Todo, settings: typeof stores) => rerender(dialog(shown, settings));
  return { user, onUpdateTodo, onSetItemStore, refresh };
}

const STORE = { name: "Where you buy it" };

describe("TodoComposer where you buy it", () => {
  it("shows a Groceries task's store, saying that empty is Kroger, with the stores already used", () => {
    openGroceryEdit();
    const store = screen.getByRole("combobox", STORE);

    expect(store).toHaveValue("Costco");
    expect(store).toHaveAccessibleDescription(
      "Leave empty for Kroger. Applies to this item from now on, in every week's list.",
    );
    const suggestions = document.getElementById(store.getAttribute("list") ?? "");
    expect([...(suggestions?.querySelectorAll("option") ?? [])].map((option) => option.value)).toEqual([
      "Kroger",
      "Aldi",
      "Costco",
    ]);
    expectEveryFieldNamed();
  });

  it("is empty for an item bought at Kroger", () => {
    openGroceryEdit({ ...milk, title: "Bread" });
    expect(screen.getByRole("combobox", STORE)).toHaveValue("");
  });

  it("isn't there for a task outside Groceries", () => {
    openGroceryEdit({ ...milk, bucketId: errands.id });
    expect(screen.queryByRole("combobox", STORE)).not.toBeInTheDocument();
  });

  it("isn't there while creating a task, even in Groceries", async () => {
    const user = userEvent.setup();
    render(
      <TodoComposer
        isOpen
        buckets={[groceries]}
        onClose={vi.fn()}
        onCreateBucket={vi.fn<CreateBucket>()}
        onCreateTodo={vi.fn<CreateTodo>()}
        itemStores={itemStores([])}
        onSetItemStore={vi.fn<SetItemStore>()}
      />,
    );
    await user.selectOptions(screen.getByRole("combobox", { name: "Bucket" }), "Groceries");
    expect(screen.queryByRole("combobox", STORE)).not.toBeInTheDocument();
  });

  it("follows the Bucket field: moving a task into Groceries asks, moving it out doesn't", async () => {
    const { user } = openGroceryEdit({ ...milk, bucketId: errands.id });
    await user.selectOptions(screen.getByRole("combobox", { name: "Bucket" }), "Groceries");
    expect(screen.getByRole("combobox", STORE)).toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: "Bucket" }), "No bucket");
    expect(screen.queryByRole("combobox", STORE)).not.toBeInTheDocument();
  });

  it("saves the store for the item, not as a task update", async () => {
    const { user, onUpdateTodo, onSetItemStore } = openGroceryEdit({ ...milk, title: "Bread" });
    await user.type(screen.getByRole("combobox", STORE), "Costco");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSetItemStore).toHaveBeenCalledExactlyOnceWith("Bread", "Costco");
    expect(onUpdateTodo).not.toHaveBeenCalled();
  });

  it("saves Kroger as null when the field is cleared", async () => {
    const { user, onSetItemStore } = openGroceryEdit();
    await user.clear(screen.getByRole("combobox", STORE));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSetItemStore).toHaveBeenCalledExactlyOnceWith("Milk", null);
  });

  it("sends nothing when the store didn't change: King Soopers is Kroger", async () => {
    const { user, onUpdateTodo, onSetItemStore } = openGroceryEdit({ ...milk, title: "Bread" });
    await user.type(screen.getByRole("combobox", STORE), "King Soopers");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSetItemStore).not.toHaveBeenCalled();
    expect(onUpdateTodo).not.toHaveBeenCalled();
  });

  it("saves the task first, then the store for the item the new title names", async () => {
    const { user, onUpdateTodo, onSetItemStore } = openGroceryEdit();
    const title = screen.getByRole("textbox", { name: "Task" });
    await user.clear(title);
    await user.type(title, "Eggs");
    await user.clear(screen.getByRole("combobox", STORE));
    await user.type(screen.getByRole("combobox", STORE), "Trader Joe's");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(milk, { title: "Eggs" });
    expect(onSetItemStore).toHaveBeenCalledExactlyOnceWith("Eggs", "Trader Joe's");
    expect(onUpdateTodo.mock.invocationCallOrder[0]).toBeLessThan(onSetItemStore.mock.invocationCallOrder[0]);
  });

  it("sends nothing when the field is typed back to what it was filled with", async () => {
    const { user, onSetItemStore } = openGroceryEdit();
    await user.clear(screen.getByRole("combobox", STORE));
    await user.type(screen.getByRole("combobox", STORE), "Costco");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSetItemStore).not.toHaveBeenCalled();
  });

  it.each([
    ["no store onto a Costco item", [settingAt("egg", "Costco")], ""],
    ["Costco onto a Kroger item", [settingAt("milk", "Costco")], "Costco"],
  ])("sends no store for a renamed task whose field wasn't touched: %s", async (_, stores, shown) => {
    const { user, onUpdateTodo, onSetItemStore } = openGroceryEdit(milk, stores);
    expect(screen.getByRole("combobox", STORE)).toHaveValue(shown);
    const title = screen.getByRole("textbox", { name: "Task" });
    await user.clear(title);
    await user.type(title, "Eggs");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(milk, { title: "Eggs" });
    expect(onSetItemStore).not.toHaveBeenCalled();
  });

  it("follows the item's store when the settings change while open, and doesn't send it back", async () => {
    const { user, onUpdateTodo, onSetItemStore, refresh } = openGroceryEdit(milk, [settingAt("milk", null)]);
    expect(screen.getByRole("combobox", STORE)).toHaveValue("");

    refresh(milk, [settingAt("milk", "Costco")]);
    expect(screen.getByRole("combobox", STORE)).toHaveValue("Costco");
    await user.type(screen.getByRole("textbox", { name: "Notes" }), " (2%)");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateTodo).toHaveBeenCalledWith(milk, { notes: "1 gallon (2%)" });
    expect(onSetItemStore).not.toHaveBeenCalled();
  });

  it("follows the task's title when it changes while open, and keeps a store the user typed", async () => {
    const { user, onSetItemStore, refresh } = openGroceryEdit();
    refresh({ ...milk, title: "Eggs" }, [settingAt("milk", "Costco"), settingAt("egg", "Aldi")]);
    expect(screen.getByRole("textbox", { name: "Task" })).toHaveValue("Eggs");
    expect(screen.getByRole("combobox", STORE)).toHaveValue("Aldi");

    await user.clear(screen.getByRole("combobox", STORE));
    await user.type(screen.getByRole("combobox", STORE), "Sprouts");
    refresh({ ...milk, title: "Eggs" }, [settingAt("milk", "Costco"), settingAt("egg", "Costco")]);
    expect(screen.getByRole("combobox", STORE)).toHaveValue("Sprouts");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSetItemStore).toHaveBeenCalledExactlyOnceWith("Eggs", "Sprouts");
  });

  it("doesn't save the store when the task's save failed", async () => {
    const { user, onUpdateTodo, onSetItemStore } = openGroceryEdit();
    onUpdateTodo.mockResolvedValue(null);
    await user.type(screen.getByRole("textbox", { name: "Notes" }), " (2%)");
    await user.clear(screen.getByRole("combobox", STORE));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onSetItemStore).not.toHaveBeenCalled();
  });
});
