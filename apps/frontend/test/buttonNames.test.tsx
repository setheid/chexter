import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, MealPlanEntry, Recipe, Todo } from "@todo-app/shared";

import { BucketBoard } from "../src/components/BucketBoard";
import { DueDateBoard } from "../src/components/DueDateBoard";
import { MealPlanBoard } from "../src/components/MealPlanBoard";
import { PrioritiesBoard } from "../src/components/PrioritiesBoard";
import { RecipeLibrary } from "../src/components/RecipeLibrary";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { Sidebar } from "../src/components/Sidebar";

/**
 * Every button must have a name made of words, not a glyph: a screen reader
 * reads "＋" as "full-width plus sign", and "×" as "multiplication sign".
 */
function expectEveryButtonNamedInWords() {
  const buttons = screen.getAllByRole("button");
  expect(buttons.length).toBeGreaterThan(0);
  for (const button of buttons) {
    expect(button).toHaveAccessibleName(/[a-z]/i);
  }
}

const STAMP = "2026-11-01T00:00:00.000Z";

const recipe: Recipe = {
  id: "r1",
  name: "Soup",
  servings: 4,
  instructions: ["Simmer"],
  ingredients: [
    {
      id: "i1",
      recipeId: "r1",
      name: "Carrot",
      quantity: "3",
      storeQuantity: "3",
      bulk: false,
    },
  ],
  slot: "dinner",
  cuisine: null,
  cuisineSource: null,
  color: "#F97316",
  createdAt: STAMP,
  updatedAt: STAMP,
};

describe("Sidebar", () => {
  const bucket: Bucket = {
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
  const todo: Todo = {
    id: "t1",
    title: "Buy stamps",
    notes: null,
    bucketId: "b1",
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

  function renderSidebar() {
    render(
      <LiveAnnouncer>
        <Sidebar
          view="priorities"
          selectedBucketId={null}
          groupedByBucket={[{ bucket, todos: [todo] }]}
          onViewChange={vi.fn()}
          onSelectBucket={vi.fn()}
          onCreateBucket={vi.fn().mockResolvedValue(null)}
          onLogout={vi.fn().mockResolvedValue(undefined)}
          userName="Ada"
          isAdmin
          isMenuOpen={false}
          onCloseMenu={vi.fn()}
        />
      </LiveAnnouncer>,
    );
  }

  it("names every button in words, with the new-bucket form open", async () => {
    const user = userEvent.setup();
    renderSidebar();
    expectEveryButtonNamedInWords();

    await user.click(screen.getByRole("button", { name: "+ New list" }));
    expectEveryButtonNamedInWords();
  });

  it("names the color swatches by color and marks the chosen one pressed", async () => {
    const user = userEvent.setup();
    renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New list" }));

    expect(screen.getByRole("button", { name: "Orange" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Teal" })).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Teal" }));
    expect(screen.getByRole("button", { name: "Teal" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Orange" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("task cards", () => {
  const bucket: Bucket = {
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
  const todo: Todo = {
    id: "t1",
    title: "Water plants",
    notes: null,
    bucketId: "b1",
    status: "active",
    isFlagged: true,
    source: "manual",
    dueDate: "2026-11-23T00:00:00.000Z",
    recurrence: { freq: "weekly", interval: 2, byWeekday: [1, 4], anchor: "2026-11-23", slot: "2026-11-23" },
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
  const onEditTodo = vi.fn();
  const boards = {
    Priorities: () => (
      <PrioritiesBoard
        flaggedTodos={[todo]}
        bucketMap={new Map([[bucket.id, bucket]])}
        onToggleComplete={vi.fn()}
        onEditTodo={onEditTodo}
        onDragStart={vi.fn()}
        onDrop={vi.fn()}
        onMove={vi.fn()}
        isSaving={false}
      />
    ),
    "a bucket": () => (
      <BucketBoard
        bucket={bucket}
        todos={[
          todo,
          {
            ...todo,
            id: "t2",
            title: "Mail the card",
            recurrence: null,
            status: "completed",
            completedAt: todo.createdAt,
          },
        ]}
        onToggleComplete={vi.fn()}
        onToggleFlag={vi.fn()}
        onDeleteTodo={vi.fn()}
        onEditTodo={onEditTodo}
        onDeleteBucket={vi.fn()}
        onClearCompleted={vi.fn()}
      />
    ),
    "Due date": () => (
      <DueDateBoard
        sections={[{ label: "Upcoming", todos: [todo] }]}
        bucketMap={new Map([[bucket.id, bucket]])}
        onToggleComplete={vi.fn()}
        onEditTodo={onEditTodo}
      />
    ),
  };

  it.each(Object.keys(boards) as Array<keyof typeof boards>)(
    "%s: names every button in words, Edit by its task, and labels the repeat in words",
    async (board) => {
      const user = userEvent.setup();
      const Board = boards[board];
      render(<Board />);
      expectEveryButtonNamedInWords();

      await user.click(screen.getByRole("button", { name: "Edit Water plants" }));
      expect(onEditTodo).toHaveBeenLastCalledWith(todo);
      expect(screen.getByText("Every 2 weeks on Mon, Thu")).toBeInTheDocument();
    },
  );
});

describe("MealPlanBoard", () => {
  const entry: MealPlanEntry = {
    id: "e1",
    recipeId: "r1",
    weekOf: "2026-06-29T00:00:00.000Z",
    dayOfWeek: "monday",
    slot: "dinner",
    servingsPlanned: 4,
    include: true,
    createdAt: STAMP,
    updatedAt: STAMP,
  };

  it("names every button in words, with the recipe picker open", async () => {
    const user = userEvent.setup();
    render(
      <MealPlanBoard
        weekOf="2026-06-29"
        entries={[entry]}
        recipes={[recipe]}
        onWeekOfChange={vi.fn()}
        onAddEntry={vi.fn().mockResolvedValue(undefined)}
        onUpdateEntry={vi.fn().mockResolvedValue(undefined)}
        onDeleteEntry={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expectEveryButtonNamedInWords();
    expect(screen.getByRole("button", { name: "Add a meal to Wednesday Lunch" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Breakfast" }));
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expectEveryButtonNamedInWords();
  });
});

describe("RecipeLibrary", () => {
  function renderLibrary() {
    render(
      <RecipeLibrary
        recipes={[recipe]}
        onCreateRecipe={vi.fn().mockResolvedValue(recipe)}
        onUpdateRecipe={vi.fn().mockResolvedValue(recipe)}
        onDeleteRecipe={vi.fn().mockResolvedValue(undefined)}
      />,
    );
  }

  it("names every button in words, with the viewer open", async () => {
    const user = userEvent.setup();
    renderLibrary();
    expectEveryButtonNamedInWords();

    await user.click(screen.getByRole("button", { name: /Soup/ }));
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expectEveryButtonNamedInWords();
  });

  it("names every button in words, with the editor open", async () => {
    const user = userEvent.setup();
    renderLibrary();

    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    expect(screen.getByRole("button", { name: "Fewer servings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More servings" })).toBeInTheDocument();
    expectEveryButtonNamedInWords();
  });
});
