import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Recipe } from "@todo-app/shared";

import { RecipeLibrary } from "../src/components/RecipeLibrary";

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: "r1",
    name: "Tacos",
    servings: 4,
    instructions: ["Brown the beef", "Warm the tortillas"],
    ingredients: [
      {
        id: "i1",
        recipeId: "r1",
        name: "Ground beef",
        quantity: "1 lb",
        bestStore: "Kroger",
        storeQuantity: "1 lb",
        bulk: false,
      },
      {
        id: "i2",
        recipeId: "r1",
        name: "Tortillas",
        quantity: "8 each",
        bestStore: null,
        storeQuantity: "1 bag",
        bulk: false,
      },
    ],
    slot: "dinner",
    color: "#FF6B3D",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderLibrary(overrides: Partial<React.ComponentProps<typeof RecipeLibrary>> = {}) {
  const onCreateRecipe = vi.fn().mockResolvedValue(undefined);
  const onUpdateRecipe = vi.fn().mockResolvedValue(undefined);
  const onDeleteRecipe = vi.fn().mockResolvedValue(undefined);
  render(
    <RecipeLibrary
      recipes={[]}
      onCreateRecipe={onCreateRecipe}
      onUpdateRecipe={onUpdateRecipe}
      onDeleteRecipe={onDeleteRecipe}
      {...overrides}
    />,
  );
  return { onCreateRecipe, onUpdateRecipe, onDeleteRecipe };
}

describe("RecipeLibrary creation flow", () => {
  it("creates a recipe from the new-recipe modal with an ingredient and a step", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();

    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByPlaceholderText("e.g. Sheet-pan chicken"), "Soup");
    await user.type(screen.getByPlaceholderText("Chicken thighs"), "Carrot");
    await user.type(screen.getByPlaceholderText("8 thighs"), "3 each");
    await user.type(screen.getByPlaceholderText("2 lbs"), "3 each");
    await user.type(screen.getByPlaceholderText("Describe this step…"), "Simmer");

    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).toHaveBeenCalledTimes(1);
    expect(onCreateRecipe).toHaveBeenCalledWith({
      name: "Soup",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Carrot", quantity: "3 each", storeQuantity: "3 each", bestStore: null }],
      slot: null,
    });
  });

  it("keeps the create button disabled with no recipe name", async () => {
    renderLibrary();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));

    expect(screen.getByRole("button", { name: "Create recipe" })).toBeDisabled();
  });

  it("drops blank ingredient rows on save", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();

    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByPlaceholderText("e.g. Sheet-pan chicken"), "Empty ingredients");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).toHaveBeenCalledWith(expect.objectContaining({ ingredients: [] }));
  });
});

describe("RecipeLibrary detail and edit flow", () => {
  it("opens a detail modal showing ingredients and steps when a card is clicked", async () => {
    const user = userEvent.setup();
    renderLibrary({ recipes: [makeRecipe()] });

    await user.click(screen.getByRole("button", { name: /Tacos/ }));

    const modal = screen.getByRole("dialog", { name: "Tacos" });
    expect(within(modal).getByText("Ground beef")).toBeInTheDocument();
    expect(within(modal).getByText("Warm the tortillas")).toBeInTheDocument();
  });

  it("prefills the editor when editing an existing recipe", async () => {
    const user = userEvent.setup();
    const { onUpdateRecipe } = renderLibrary({ recipes: [makeRecipe()] });

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Edit recipe" }));

    expect(screen.getByDisplayValue("Tacos")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(onUpdateRecipe).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ name: "Tacos", servings: 4, slot: "dinner" }),
    );
  });

  it("deletes a recipe from the detail view", async () => {
    const user = userEvent.setup();
    const { onDeleteRecipe } = renderLibrary({ recipes: [makeRecipe()] });

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(onDeleteRecipe).toHaveBeenCalledWith("r1");
  });

  it("moves focus to + New recipe after a delete, since the card that opened the viewer is gone", async () => {
    const user = userEvent.setup();
    renderLibrary({ recipes: [makeRecipe()] });

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ New recipe" })).toHaveFocus();
  });
});
