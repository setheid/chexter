import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, MealPlanEntry, Recipe, Todo } from "@todo-app/shared";

import { ShoppingListPanel } from "../src/components/ShoppingListPanel";

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: "r1",
    name: "Chicken bake",
    servings: 4,
    instructions: ["Bake"],
    ingredients: [{ id: "i1", recipeId: "r1", name: "Chicken thighs", quantity: "2 lb", bestStore: "Kroger", storeQuantity: "2 lbs" }],
    slot: null,
    color: "#FF6B3D",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeEntry(overrides: Partial<MealPlanEntry> = {}): MealPlanEntry {
  return {
    id: "e1",
    recipeId: "r1",
    weekOf: "2026-06-29T00:00:00.000Z",
    dayOfWeek: "monday",
    slot: "dinner",
    servingsPlanned: 6,
    include: true,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeBucket(overrides: Partial<Bucket> = {}): Bucket {
  return {
    id: "b1",
    name: "Groceries",
    type: "shopping",
    color: "#00B8C4",
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTodo(overrides: Partial<Todo> = {}): Todo {
  return {
    id: "t1",
    title: "Chicken thighs",
    notes: "3 lbs · Kroger",
    bucketId: "b1",
    status: "active",
    isFlagged: false,
    source: "mealPlan",
    dueDate: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof ShoppingListPanel>> = {}) {
  const onToggleInclude = vi.fn().mockResolvedValue(undefined);
  const onGenerate = vi.fn().mockResolvedValue(undefined);
  const onToggleGroceryDone = vi.fn().mockResolvedValue(undefined);
  const onClearGroceries = vi.fn().mockResolvedValue(undefined);
  render(
    <ShoppingListPanel
      weekOf="2026-06-29"
      entries={[makeEntry()]}
      recipes={[makeRecipe()]}
      buckets={[]}
      todos={[]}
      onToggleInclude={onToggleInclude}
      onGenerate={onGenerate}
      onToggleGroceryDone={onToggleGroceryDone}
      onClearGroceries={onClearGroceries}
      {...overrides}
    />,
  );
  return { onToggleInclude, onGenerate, onToggleGroceryDone, onClearGroceries };
}

describe("ShoppingListPanel pending preview", () => {
  it("scales and shows the pending line for an included meal", () => {
    renderPanel();
    // 6 planned / 4 base = 1.5x -> "2 lbs" becomes "3 lbs".
    expect(screen.getByText("3 lbs · Kroger")).toBeInTheDocument();
  });

  it("removes a meal from the pending preview immediately on toggle, without a network call", async () => {
    const user = userEvent.setup();
    const { onToggleInclude } = renderPanel();

    await user.click(screen.getByText("Chicken bake").closest(".plan-select-row") as HTMLElement);

    expect(onToggleInclude).toHaveBeenCalledWith("e1", false);
  });

  it("excludes a meal already marked include=false from the pending preview", () => {
    renderPanel({ entries: [makeEntry({ include: false })] });
    expect(screen.queryByText("3 lbs · Kroger")).not.toBeInTheDocument();
    expect(screen.getByText("Nothing selected.")).toBeInTheDocument();
  });

  it("disables Generate when nothing is pending", () => {
    renderPanel({ entries: [makeEntry({ include: false })] });
    expect(screen.getByRole("button", { name: "Generate shopping list →" })).toBeDisabled();
  });

  it("triggers generation when Generate is clicked", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });
});

describe("ShoppingListPanel groceries bucket", () => {
  it("shows only mealPlan-sourced todos from the Groceries bucket", () => {
    renderPanel({
      entries: [],
      buckets: [makeBucket()],
      todos: [makeTodo(), makeTodo({ id: "t2", title: "Manual todo", source: "manual" })],
    });

    const groceriesList = document.querySelector(".groceries-head")?.parentElement as HTMLElement;
    expect(within(groceriesList).getByText("Chicken thighs")).toBeInTheDocument();
    expect(within(groceriesList).queryByText("Manual todo")).not.toBeInTheDocument();
  });

  it("toggles a grocery item done", async () => {
    const user = userEvent.setup();
    const { onToggleGroceryDone } = renderPanel({ entries: [], buckets: [makeBucket()], todos: [makeTodo()] });

    const row = screen.getByText("Chicken thighs").closest(".groceries-row") as HTMLElement;
    await user.click(within(row).getByText("", { selector: ".check-box" }));
    expect(onToggleGroceryDone).toHaveBeenCalledWith(makeTodo());
  });

  it("clears all grocery items", async () => {
    const user = userEvent.setup();
    const todo = makeTodo();
    const { onClearGroceries } = renderPanel({ buckets: [makeBucket()], todos: [todo] });

    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClearGroceries).toHaveBeenCalledWith([todo]);
  });
});
