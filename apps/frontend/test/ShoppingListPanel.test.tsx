import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, MealPlanEntry, Recipe } from "@todo-app/shared";

import { ShoppingListPanel } from "../src/components/ShoppingListPanel";

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: "r1",
    name: "Chicken bake",
    servings: 4,
    instructions: ["Bake"],
    ingredients: [
      {
        id: "i1",
        recipeId: "r1",
        name: "Chicken thighs",
        quantity: "2 lb",
        bestStore: "Kroger",
        storeQuantity: "2 lbs",
        bulk: false,
      },
    ],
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
    system: "groceries",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof ShoppingListPanel>> = {}) {
  const onToggleInclude = vi.fn().mockResolvedValue(undefined);
  const onGenerate = vi.fn().mockResolvedValue(undefined);
  const onNavigateToGroceries = vi.fn();
  render(
    <ShoppingListPanel
      weekOf="2026-06-29"
      entries={[makeEntry()]}
      recipes={[makeRecipe()]}
      buckets={[]}
      onToggleInclude={onToggleInclude}
      onGenerate={onGenerate}
      onNavigateToGroceries={onNavigateToGroceries}
      {...overrides}
    />,
  );
  return { onToggleInclude, onGenerate, onNavigateToGroceries };
}

describe("ShoppingListPanel pending preview", () => {
  it("scales and shows the pending line for an included meal", () => {
    renderPanel();
    // 6 planned / 4 base = 1.5x -> "2 lbs" becomes "3 lbs".
    expect(screen.getByPlaceholderText("3 lbs · Kroger")).toBeInTheDocument();
  });

  it("removes a meal from the pending preview immediately on toggle, without a network call", async () => {
    const user = userEvent.setup();
    const { onToggleInclude } = renderPanel();

    await user.click(screen.getByText("Chicken bake").closest(".plan-select-row") as HTMLElement);

    expect(onToggleInclude).toHaveBeenCalledWith("e1", false);
  });

  it("excludes a meal already marked include=false from the pending preview", () => {
    renderPanel({ entries: [makeEntry({ include: false })] });
    expect(screen.queryByPlaceholderText("3 lbs · Kroger")).not.toBeInTheDocument();
    expect(screen.getByText("Nothing selected.")).toBeInTheDocument();
  });

  it("disables Generate when nothing is pending", () => {
    renderPanel({ entries: [makeEntry({ include: false })] });
    expect(screen.getByRole("button", { name: "Generate shopping list →" })).toBeDisabled();
  });

  it("triggers generation with no exclusions or overrides when Generate is clicked as-is", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));
    expect(onGenerate).toHaveBeenCalledWith({ excludedIngredientNames: [], ingredientQuantityOverrides: {} });
  });

  it("ignoring a pending line excludes it from the generate call", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderPanel();

    await user.click(screen.getByRole("checkbox", { name: "Include Chicken thighs" }));
    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));

    expect(onGenerate).toHaveBeenCalledWith({
      excludedIngredientNames: ["chicken thighs"],
      ingredientQuantityOverrides: {},
    });
  });

  it("editing a pending line's amount sends it as an override on generate", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderPanel();

    await user.type(screen.getByLabelText("Amount for Chicken thighs"), "5 lbs");
    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));

    expect(onGenerate).toHaveBeenCalledWith({
      excludedIngredientNames: [],
      ingredientQuantityOverrides: { "chicken thighs": "5 lbs" },
    });
  });
});

describe("ShoppingListPanel Groceries List link", () => {
  it("does not show a link before a Groceries bucket exists", () => {
    renderPanel({ buckets: [] });
    expect(screen.queryByRole("button", { name: "Go to Groceries List →" })).not.toBeInTheDocument();
  });

  it("ignores a bucket the user made under the Groceries name", () => {
    renderPanel({ buckets: [makeBucket({ system: null })] });
    expect(screen.queryByRole("button", { name: "Go to Groceries List →" })).not.toBeInTheDocument();
  });

  it("still links to the Groceries bucket after the user renames it", () => {
    renderPanel({ buckets: [makeBucket({ name: "Food shop", type: "general" })] });
    expect(screen.getByRole("button", { name: "Go to Groceries List →" })).toBeInTheDocument();
  });

  it("shows a link to the Groceries list once the bucket exists, and navigates on click", async () => {
    const user = userEvent.setup();
    const bucket = makeBucket();
    const { onNavigateToGroceries } = renderPanel({ buckets: [bucket] });

    const link = screen.getByRole("button", { name: "Go to Groceries List →" });
    await user.click(link);

    expect(onNavigateToGroceries).toHaveBeenCalledWith(bucket);
  });
});
