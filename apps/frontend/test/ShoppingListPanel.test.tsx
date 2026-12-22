import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, MealPlanEntry, Recipe } from "@todo-app/shared";

import { ShoppingListPanel } from "../src/components/ShoppingListPanel";
import { itemStores } from "../src/lib/itemStores";
import { expectEveryFieldNamed } from "./fields";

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
        storeQuantity: "2 lbs",
        bulk: false,
      },
    ],
    slot: null,
    cuisine: null,
    cuisineSource: null,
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
  it("labels a pending line whose item isn't bought at Kroger (Phase 4 T13)", () => {
    const setting = {
      mergeInto: null,
      displayName: null,
      productTypeKey: null,
      distinctFrom: [],
      products: [],
      updatedAt: "2026-06-01T00:00:00.000Z",
    };
    const recipe = makeRecipe({
      ingredients: [
        { id: "i1", recipeId: "r1", name: "Chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs", bulk: false },
        { id: "i2", recipeId: "r1", name: "Milk", quantity: "1 cup", storeQuantity: "1 gallon", bulk: false },
        { id: "i3", recipeId: "r1", name: "Eggs", quantity: "2", storeQuantity: "1 dozen", bulk: false },
      ],
    });
    const stores = itemStores([
      { ...setting, itemKey: "chicken thigh", store: "Costco" },
      { ...setting, itemKey: "milk", store: "King Soopers" },
    ]);
    renderPanel({ recipes: [recipe], storeOfKey: stores.storeOfKey });

    const rowOf = (name: string) => screen.getByRole("checkbox", { name }).closest(".pending-row") as HTMLElement;
    expect(rowOf("Chicken thighs")).toHaveTextContent("At Costco");
    expect(rowOf("Milk")).not.toHaveTextContent(/At /);
    expect(rowOf("Eggs")).not.toHaveTextContent(/At /);
  });

  it("scales and shows the pending line for an included meal", () => {
    renderPanel();
    // 6 planned / 4 base = 1.5x -> "2 lbs" becomes "3 lbs".
    expect(screen.getByPlaceholderText("3 lbs")).toBeInTheDocument();
  });

  it("removes a meal from the pending preview immediately on toggle, without a network call", async () => {
    const user = userEvent.setup();
    const { onToggleInclude } = renderPanel();

    await user.click(screen.getByRole("checkbox", { name: /Chicken bake/ }));

    expect(onToggleInclude).toHaveBeenCalledWith("e1", false);
  });

  it("excludes a meal already marked include=false from the pending preview", () => {
    renderPanel({ entries: [makeEntry({ include: false })] });
    expect(screen.queryByPlaceholderText("3 lbs")).not.toBeInTheDocument();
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
    expect(onGenerate).toHaveBeenCalledWith({ excludedIngredientNames: [], ingredientQuantityOverrides: [] });
  });

  it("ignoring a pending line excludes it from the generate call", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderPanel();

    await user.click(screen.getByRole("checkbox", { name: "Chicken thighs" }));
    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));

    expect(onGenerate).toHaveBeenCalledWith({
      excludedIngredientNames: ["chicken thigh"],
      ingredientQuantityOverrides: [],
    });
  });

  it("shows two spellings of one item as one line, and ignoring it leaves the item out of Generate", async () => {
    const user = userEvent.setup();
    const stew = makeRecipe({
      id: "r2",
      name: "Stew",
      servings: 2,
      ingredients: [
        {
          id: "i2",
          recipeId: "r2",
          name: "chicken thigh",
          quantity: "1 lb",
          storeQuantity: "1 lbs",
          bulk: false,
        },
      ],
    });
    const { onGenerate } = renderPanel({
      recipes: [makeRecipe(), stew],
      entries: [makeEntry(), makeEntry({ id: "e2", recipeId: "r2", dayOfWeek: "tuesday", servingsPlanned: 2 })],
    });

    // 3 lbs from the bake and 1 lb from the stew, under the first spelling.
    expect(screen.getAllByRole("checkbox", { name: /chicken thigh/i })).toHaveLength(1);
    expect(screen.getByPlaceholderText("4 lbs")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Chicken thighs" }));
    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));

    expect(onGenerate).toHaveBeenCalledWith({
      excludedIngredientNames: ["chicken thigh"],
      ingredientQuantityOverrides: [],
    });
  });

  it("editing a pending line's amount sends it as an override on generate", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderPanel();

    await user.type(screen.getByLabelText("Amount for Chicken thighs"), "5 lbs");
    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));

    expect(onGenerate).toHaveBeenCalledWith({
      excludedIngredientNames: [],
      ingredientQuantityOverrides: [{ name: "chicken thigh", quantity: "5 lbs" }],
    });
  });

  it("starts an ingredient named after an Object.prototype member with an empty amount", async () => {
    const user = userEvent.setup();
    const recipe = makeRecipe({
      ingredients: [
        {
          id: "i1",
          recipeId: "r1",
          name: "Constructor",
          quantity: "1",
          storeQuantity: "1",
          bulk: false,
        },
      ],
    });
    const { onGenerate } = renderPanel({ recipes: [recipe] });

    expect(screen.getByLabelText("Amount for Constructor")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Generate shopping list →" }));
    expect(onGenerate).toHaveBeenCalledWith({ excludedIngredientNames: [], ingredientQuantityOverrides: [] });
  });
});

describe("ShoppingListPanel controls", () => {
  it("uses real, labeled checkboxes for both the meals and the pending lines", () => {
    renderPanel({ entries: [makeEntry(), makeEntry({ id: "e2", dayOfWeek: "tuesday", include: false })] });

    const meal = screen.getByRole("checkbox", { name: "Chicken bake Mon · Dinner 6 serv" });
    expect(meal).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Chicken bake Tue · Dinner 6 serv" })).not.toBeChecked();
    const line = screen.getByRole("checkbox", { name: "Chicken thighs" });
    expect(line).toBeChecked();
    for (const checkbox of [meal, line]) {
      expect(checkbox).toHaveAttribute("type", "checkbox");
    }
    expectEveryFieldNamed();
  });

  it("unchecking a pending line strikes it through and checking it again restores it", async () => {
    const user = userEvent.setup();
    renderPanel();
    const line = screen.getByRole("checkbox", { name: "Chicken thighs" });

    await user.click(line);
    expect(line).not.toBeChecked();
    expect(line.closest(".pending-row")).toHaveClass("ignored");

    await user.click(line);
    expect(line).toBeChecked();
    expect(line.closest(".pending-row")).not.toHaveClass("ignored");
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

describe("ShoppingListPanel's Build Kroger cart (Phase 7 T6)", () => {
  it("shows when the app offers it, and reads Choose your Kroger store with no store", async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    renderPanel({ krogerCart: { storeChosen: true, onPress } });
    await user.click(screen.getByRole("button", { name: "Build Kroger cart →" }));
    expect(onPress).toHaveBeenCalledOnce();
    cleanup();
    renderPanel({ krogerCart: { storeChosen: false, onPress } });
    expect(screen.getByRole("button", { name: "Choose your Kroger store →" })).toBeEnabled();
    cleanup();
    renderPanel();
    expect(screen.queryByRole("button", { name: /Kroger/ })).toBeNull();
  });
});
