import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { RecipeLibrary } from "../src/components/RecipeLibrary";

function renderLibrary(overrides: Partial<React.ComponentProps<typeof RecipeLibrary>> = {}) {
  const onCreateRecipe = vi.fn().mockResolvedValue(undefined);
  const onDeleteRecipe = vi.fn().mockResolvedValue(undefined);
  render(<RecipeLibrary recipes={[]} onCreateRecipe={onCreateRecipe} onDeleteRecipe={onDeleteRecipe} {...overrides} />);
  return { onCreateRecipe, onDeleteRecipe };
}

async function addIngredient(
  user: ReturnType<typeof userEvent.setup>,
  ingredient: { name: string; qty: string; unit: string; storeQty: string; bestStore?: string },
) {
  await user.type(screen.getByPlaceholderText("Name"), ingredient.name);
  await user.type(screen.getByPlaceholderText("Qty"), ingredient.qty);
  await user.type(screen.getByPlaceholderText("Unit"), ingredient.unit);
  await user.type(screen.getByPlaceholderText("Store qty"), ingredient.storeQty);
  if (ingredient.bestStore) {
    await user.type(screen.getByPlaceholderText("Best store (optional)"), ingredient.bestStore);
  }
  await user.click(screen.getByRole("button", { name: "Add ingredient" }));
}

describe("RecipeLibrary creation flow", () => {
  it("stages an ingredient then submits the full recipe payload", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();

    await user.type(screen.getByPlaceholderText("Recipe name"), "Tacos");
    await user.type(screen.getByPlaceholderText("Instructions (one step per line)"), "Brown beef{Enter}Warm tortillas");
    await addIngredient(user, { name: "Tortillas", qty: "8", unit: "each", storeQty: "1 bag", bestStore: "Aldi" });

    // The staged ingredient is shown back to the user before saving.
    expect(screen.getByText("Tortillas · 1 bag")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save recipe" }));

    expect(onCreateRecipe).toHaveBeenCalledTimes(1);
    expect(onCreateRecipe).toHaveBeenCalledWith({
      name: "Tacos",
      servings: 4,
      instructions: ["Brown beef", "Warm tortillas"],
      ingredients: [{ name: "Tortillas", quantity: 8, unit: "each", storeQuantity: "1 bag", bestStore: "Aldi" }],
    });
  });

  it("treats a blank best store as null", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();

    await user.type(screen.getByPlaceholderText("Recipe name"), "Soup");
    await addIngredient(user, { name: "Carrot", qty: "3", unit: "each", storeQty: "3 each" });
    await user.click(screen.getByRole("button", { name: "Save recipe" }));

    expect(onCreateRecipe).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: [expect.objectContaining({ name: "Carrot", bestStore: null })],
      }),
    );
  });

  it("does not submit a recipe with no ingredients", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();

    await user.type(screen.getByPlaceholderText("Recipe name"), "Empty");
    await user.click(screen.getByRole("button", { name: "Save recipe" }));

    expect(onCreateRecipe).not.toHaveBeenCalled();
  });

  it("ignores an incomplete ingredient draft", async () => {
    const user = userEvent.setup();
    renderLibrary();

    // Missing unit and store quantity -> nothing is staged.
    await user.type(screen.getByPlaceholderText("Name"), "Mystery");
    await user.click(screen.getByRole("button", { name: "Add ingredient" }));

    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });
});
