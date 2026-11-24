import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, MealPlanEntry, Recipe, Todo } from "@todo-app/shared";

import { MealPlanBoard } from "../src/components/MealPlanBoard";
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
      bestStore: null,
      storeQuantity: "3",
      bulk: false,
    },
  ],
  slot: "dinner",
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

    await user.click(screen.getByRole("button", { name: "+ New bucket" }));
    expectEveryButtonNamedInWords();
  });

  it("names the color swatches by color and marks the chosen one pressed", async () => {
    const user = userEvent.setup();
    renderSidebar();
    await user.click(screen.getByRole("button", { name: "+ New bucket" }));

    expect(screen.getByRole("button", { name: "Orange" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Teal" })).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Teal" }));
    expect(screen.getByRole("button", { name: "Teal" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Orange" })).toHaveAttribute("aria-pressed", "false");
  });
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
