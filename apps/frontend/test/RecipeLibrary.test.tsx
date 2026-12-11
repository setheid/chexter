import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Recipe } from "@todo-app/shared";

import { RecipeLibrary } from "../src/components/RecipeLibrary";
import { expectEveryFieldNamed } from "./fields";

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
        storeQuantity: "1 lb",
        bulk: false,
      },
      {
        id: "i2",
        recipeId: "r1",
        name: "Tortillas",
        quantity: "8 each",
        storeQuantity: "1 bag",
        bulk: false,
      },
    ],
    slot: "dinner",
    cuisine: null,
    cuisineSource: null,
    color: "#FF6B3D",
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

type CreateRecipe = React.ComponentProps<typeof RecipeLibrary>["onCreateRecipe"];
type UpdateRecipe = React.ComponentProps<typeof RecipeLibrary>["onUpdateRecipe"];

function renderLibrary(overrides: Partial<React.ComponentProps<typeof RecipeLibrary>> = {}) {
  const onCreateRecipe = vi.fn<CreateRecipe>().mockResolvedValue(makeRecipe());
  const onUpdateRecipe = vi.fn<UpdateRecipe>().mockResolvedValue(makeRecipe());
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
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrot");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" }), "3 each");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 Amount to buy" }), "3 each");
    await user.type(screen.getByRole("textbox", { name: "Step 1" }), "Simmer");

    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).toHaveBeenCalledTimes(1);
    expect(onCreateRecipe).toHaveBeenCalledWith({
      name: "Soup",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Carrot", quantity: "3 each", storeQuantity: "3 each" }],
      slot: null,
    });
  });

  it("starts in the Recipe name field", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));

    expect(screen.getByRole("textbox", { name: "Recipe name" })).toHaveFocus();
  });

  it("with no recipe name, says so on the field and focuses it instead of saving", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    const name = screen.getByRole("textbox", { name: "Recipe name" });
    expect(name).toHaveFocus();
    expect(name).toBeRequired();
    expect(name).toBeInvalid();
    expect(name).toHaveAccessibleDescription("Enter a recipe name");
    expect(onCreateRecipe).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "New recipe" })).toBeInTheDocument();
  });

  it("saves with Enter in a text field", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup{Enter}");

    expect(onCreateRecipe).toHaveBeenCalledWith(expect.objectContaining({ name: "Soup" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("names every ingredient and step field by its row", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.click(screen.getByRole("button", { name: "+ Add ingredient" }));
    await user.click(screen.getByRole("button", { name: "+ Add step" }));

    for (const field of ["name", "Recipe amount", "Amount to buy"]) {
      expect(screen.getByRole("textbox", { name: `Ingredient 2 ${field}` })).toBeInTheDocument();
    }
    // Where an item is bought is the item's setting, not the recipe's (Phase 4 T13).
    expect(screen.queryByRole("textbox", { name: /best store/i })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Ingredient 2 Bulk" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove ingredient 2" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Step 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move step 2 up" })).toBeInTheDocument();
    expectEveryFieldNamed();
  });

  it("labels each ingredient field with its column, and says what the amounts and Bulk are for", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));

    // The row number is for a screen reader; the label shows the column.
    const amount = screen.getByRole<HTMLInputElement>("textbox", { name: "Ingredient 1 Recipe amount" });
    const label = amount.labels?.[0];
    expect(label?.querySelector(".sr-only")).toHaveTextContent("Ingredient 1");
    expect(label).toHaveTextContent(/Recipe amount$/);
    // No example values that read as this row's own.
    expect(amount).not.toHaveAttribute("placeholder");

    const ingredients = screen.getByRole("group", { name: "Ingredients" });
    expect(ingredients).toHaveAccessibleDescription(/the amount to buy goes on the shopping list/);
    expect(ingredients).toHaveAccessibleDescription(/Tick Bulk for pantry staples/);
  });

  it("moves focus into a new row, and from a removed row to its list's add button", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));

    await user.click(screen.getByRole("button", { name: "+ Add ingredient" }));
    expect(screen.getByRole("textbox", { name: "Ingredient 2 name" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Remove ingredient 2" }));
    expect(screen.getByRole("button", { name: "+ Add ingredient" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "+ Add step" }));
    expect(screen.getByRole("textbox", { name: "Step 2" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Remove step 1" }));
    expect(screen.getByRole("button", { name: "+ Add step" })).toHaveFocus();
  });

  it("shows servings in an output inside the Serves group, so a change is read out", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));

    const serves = screen.getByRole("group", { name: "Serves" });
    await user.click(within(serves).getByRole("button", { name: "More servings" }));
    const output = within(serves).getByRole("status");
    expect(output.tagName).toBe("OUTPUT");
    expect(output).toHaveTextContent("5");
  });

  it("marks the form busy and shows Saving… while the save is in flight", async () => {
    const user = userEvent.setup();
    let finish: (recipe: Recipe | null) => void = () => {};
    const onCreateRecipe = vi.fn(() => new Promise<Recipe | null>((resolve) => (finish = resolve)));
    renderLibrary({ onCreateRecipe });
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    const form = screen.getByRole("dialog").querySelector("form")!;
    expect(form).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

    await act(async () => {
      finish(makeRecipe());
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps the editor and its draft open when the save fails", async () => {
    const user = userEvent.setup();
    const onCreateRecipe = vi.fn<CreateRecipe>().mockResolvedValue(null);
    renderLibrary({ onCreateRecipe });
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrot");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" }), "3 each");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "New recipe" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Ingredient 1 name" })).toHaveValue("Carrot");
    expect(screen.getByRole("button", { name: "Create recipe" })).toBeEnabled();
  });

  it("Enter in an ingredient's fields or Bulk box doesn't save the recipe", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrots{Enter}");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" }), "3{Enter}");
    screen.getByRole("checkbox", { name: "Ingredient 1 Bulk" }).focus();
    await user.keyboard("{Enter}");

    expect(onCreateRecipe).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "New recipe" })).toBeInTheDocument();
  });

  it("a save still running when the editor is closed and reopened leaves the new opening alone", async () => {
    const user = userEvent.setup();
    let finish: (recipe: Recipe | null) => void = () => {};
    const onCreateRecipe = vi.fn(() => new Promise<Recipe | null>((resolve) => (finish = resolve)));
    renderLibrary({ recipes: [makeRecipe()], onCreateRecipe });
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Edit recipe" }));
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();

    await act(async () => {
      finish(makeRecipe({ id: "r2", name: "Soup" }));
      await Promise.resolve();
    });
    expect(screen.getByRole("dialog", { name: "Edit recipe" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("drops blank ingredient rows on save", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();

    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Empty ingredients");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).toHaveBeenCalledWith(expect.objectContaining({ ingredients: [] }));
  });

  it("says under its row that a named ingredient needs an amount, rather than dropping it", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrot");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" }), "3 each");
    await user.click(screen.getByRole("button", { name: "+ Add ingredient" }));
    await user.type(screen.getByRole("textbox", { name: "Ingredient 2 name" }), "Salt");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).not.toHaveBeenCalled();
    const amount = screen.getByRole("textbox", { name: "Ingredient 2 Recipe amount" });
    const toBuy = screen.getByRole("textbox", { name: "Ingredient 2 Amount to buy" });
    expect(amount).toHaveFocus();
    for (const field of [amount, toBuy]) {
      expect(field).toBeInvalid();
      expect(field).toHaveAccessibleDescription("Enter a recipe amount or an amount to buy");
    }
    expect(screen.getByRole("textbox", { name: "Ingredient 2 name" })).toBeValid();
    expect(screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" })).toBeValid();

    // Either amount fills it in, and the error goes as it's typed.
    await user.type(toBuy, "1 pinch");
    expect(amount).toBeValid();
    expect(screen.queryByText("Enter a recipe amount or an amount to buy")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    expect(onCreateRecipe).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: [
          { name: "Carrot", quantity: "3 each", storeQuantity: "3 each" },
          { name: "Salt", quantity: "1 pinch", storeQuantity: "1 pinch" },
        ],
      }),
    );
  });

  it("says nothing about a row started after a refused save until the next save", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 name" }), "Carrot");
    await user.click(screen.getByRole("button", { name: "+ Add ingredient" }));
    await user.type(screen.getByRole("textbox", { name: "Ingredient 2 name" }), "Salt");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    expect(onCreateRecipe).not.toHaveBeenCalled();

    // Removing row 1 moves row 2's error up with it.
    await user.click(screen.getByRole("button", { name: "Remove ingredient 1" }));
    const salt = screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" });
    expect(salt).toBeInvalid();
    await user.type(salt, "1 pinch");

    await user.click(screen.getByRole("button", { name: "+ Add ingredient" }));
    await user.type(screen.getByRole("textbox", { name: "Ingredient 2 name" }), "Pepper");
    expect(screen.getByRole("textbox", { name: "Ingredient 2 Recipe amount" })).toBeValid();
    expect(screen.queryByText("Enter a recipe amount or an amount to buy")).not.toBeInTheDocument();

    // The next save looks at it.
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    expect(onCreateRecipe).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Ingredient 2 Recipe amount" })).toBeInvalid();
    expect(screen.getByRole("textbox", { name: "Ingredient 1 Recipe amount" })).toBeValid();
  });

  it("says an amount with no ingredient needs one, and shows the recipe name's error with it", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: "Ingredient 1 Amount to buy" }), "2 lbs");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));

    expect(onCreateRecipe).not.toHaveBeenCalled();
    // Focus goes to the first error: the recipe's name, above the rows.
    expect(screen.getByRole("textbox", { name: "Recipe name" })).toHaveFocus();
    const ingredient = screen.getByRole("textbox", { name: "Ingredient 1 name" });
    expect(ingredient).toBeInvalid();
    expect(ingredient).toHaveAccessibleDescription("Enter the ingredient, or clear its amounts");
    expect(screen.getByRole("textbox", { name: "Ingredient 1 Amount to buy" })).toBeValid();

    // Each opening starts without the last one's errors.
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    expect(screen.getByRole("textbox", { name: "Ingredient 1 name" })).toBeValid();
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

  it("offers a side or a dessert as a recipe's type, and tags its card with it", async () => {
    const user = userEvent.setup();
    const { onCreateRecipe } = renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    const type = screen.getByRole("combobox", { name: "Type" });
    expect(
      within(type)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["No type", "Breakfast", "Lunch", "Dinner", "Side", "Dessert"]);
    await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Brownies");
    await user.selectOptions(type, "Dessert");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    expect(onCreateRecipe).toHaveBeenCalledWith(expect.objectContaining({ name: "Brownies", slot: "dessert" }));
  });

  describe("cuisine", () => {
    it("offers Not set first, then the cuisines, and sends one chosen for a new recipe", async () => {
      const user = userEvent.setup();
      const { onCreateRecipe } = renderLibrary();
      await user.click(screen.getByRole("button", { name: "+ New recipe" }));
      const cuisine = screen.getByRole("combobox", { name: "Cuisine" });
      const options = within(cuisine)
        .getAllByRole("option")
        .map((option) => option.textContent);
      expect(options[0]).toBe("Not set");
      expect(options).toContain("Mexican");
      expect(options).toContain("Middle Eastern");
      expect(cuisine).toHaveValue("");

      await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Street tacos");
      await user.selectOptions(cuisine, "Mexican");
      await user.click(screen.getByRole("button", { name: "Create recipe" }));
      expect(onCreateRecipe).toHaveBeenCalledWith(expect.objectContaining({ cuisine: "mexican" }));
    });

    it("leaves a new recipe's cuisine out when none is chosen, so the model can tag it", async () => {
      const user = userEvent.setup();
      const { onCreateRecipe } = renderLibrary();
      await user.click(screen.getByRole("button", { name: "+ New recipe" }));
      await user.type(screen.getByRole("textbox", { name: "Recipe name" }), "Soup");
      await user.click(screen.getByRole("button", { name: "Create recipe" }));
      expect(onCreateRecipe.mock.calls[0][0]).not.toHaveProperty("cuisine");
    });

    it("shows the saved cuisine, and sends it on an edit only when it was changed", async () => {
      const user = userEvent.setup();
      const { onUpdateRecipe } = renderLibrary({
        recipes: [makeRecipe({ cuisine: "mexican", cuisineSource: "model" })],
      });

      await user.click(screen.getByRole("button", { name: /Tacos/ }));
      // Under the name in the details.
      expect(screen.getByRole("dialog", { name: "Tacos" })).toHaveAccessibleDescription("Dinner · Mexican · serves 4");
      await user.click(screen.getByRole("button", { name: "Edit recipe" }));
      expect(screen.getByRole("combobox", { name: "Cuisine" })).toHaveValue("mexican");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      expect(onUpdateRecipe.mock.calls[0][1]).not.toHaveProperty("cuisine");

      await user.click(screen.getByRole("button", { name: /Tacos/ }));
      await user.click(screen.getByRole("button", { name: "Edit recipe" }));
      await user.selectOptions(screen.getByRole("combobox", { name: "Cuisine" }), "Not set");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      expect(onUpdateRecipe.mock.calls[1][1]).toMatchObject({ cuisine: null });
    });

    it("keeps a cuisine this build doesn't know, by its key", async () => {
      const user = userEvent.setup();
      renderLibrary({ recipes: [makeRecipe({ cuisine: "peruvian", cuisineSource: "model" })] });
      await user.click(screen.getByRole("button", { name: /Tacos/ }));
      await user.click(screen.getByRole("button", { name: "Edit recipe" }));
      const cuisine = screen.getByRole("combobox", { name: "Cuisine" });
      expect(cuisine).toHaveValue("peruvian");
      expect(within(cuisine).getByRole("option", { name: "peruvian" })).toBeInTheDocument();
    });

    it("says nothing about cuisine in the details when none is set", async () => {
      const user = userEvent.setup();
      renderLibrary({ recipes: [makeRecipe()] });
      await user.click(screen.getByRole("button", { name: /Tacos/ }));
      expect(screen.getByRole("dialog", { name: "Tacos" })).toHaveAccessibleDescription("Dinner · serves 4");
    });
  });

  it("tags a side's card Side", () => {
    renderLibrary({ recipes: [makeRecipe({ name: "Roast potatoes", slot: "side" })] });
    expect(screen.getByRole("button", { name: /Roast potatoes/ })).toHaveTextContent(/^Side/);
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

  it("keeps servings saved past the cap through an edit, and lets the stepper lower them only", async () => {
    const user = userEvent.setup();
    const { onUpdateRecipe } = renderLibrary({ recipes: [makeRecipe({ servings: 150 })] });

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Edit recipe" }));
    const serves = screen.getByRole("group", { name: "Serves" });
    const more = within(serves).getByRole("button", { name: "More servings" });
    expect(more).toHaveAttribute("aria-disabled", "true");
    await user.click(more);
    expect(within(serves).getByRole("status")).toHaveTextContent("150");

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onUpdateRecipe).toHaveBeenCalledWith("r1", expect.objectContaining({ servings: 150 }));
  });

  it("stops the servings stepper at the cap, keeping focus on the button", async () => {
    const user = userEvent.setup();
    renderLibrary({ recipes: [makeRecipe({ servings: 100 })] });

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Edit recipe" }));
    const serves = screen.getByRole("group", { name: "Serves" });
    const more = within(serves).getByRole("button", { name: "More servings" });
    expect(more).toHaveAttribute("aria-disabled", "true");
    await user.click(more);
    expect(more).toHaveFocus();
    expect(within(serves).getByRole("status")).toHaveTextContent("100");

    await user.click(within(serves).getByRole("button", { name: "Fewer servings" }));
    expect(within(serves).getByRole("status")).toHaveTextContent("99");
    expect(more).toHaveAttribute("aria-disabled", "false");
  });

  it("stops the servings stepper at 1, keeping focus on the button", async () => {
    const user = userEvent.setup();
    renderLibrary();
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));

    const serves = screen.getByRole("group", { name: "Serves" });
    const fewer = within(serves).getByRole("button", { name: "Fewer servings" });
    for (let press = 0; press < 4; press++) {
      await user.click(fewer);
    }
    expect(within(serves).getByRole("status")).toHaveTextContent("1");
    expect(fewer).toHaveAttribute("aria-disabled", "true");
    expect(fewer).toHaveFocus();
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
    // As App does: the deleted recipe leaves the list before the delete resolves.
    const onDeleteRecipe = vi.fn(() => {
      rerender(
        <RecipeLibrary
          recipes={[]}
          onCreateRecipe={vi.fn()}
          onUpdateRecipe={vi.fn()}
          onDeleteRecipe={onDeleteRecipe}
        />,
      );
      return Promise.resolve();
    });
    const { rerender } = render(
      <RecipeLibrary
        recipes={[makeRecipe()]}
        onCreateRecipe={vi.fn()}
        onUpdateRecipe={vi.fn()}
        onDeleteRecipe={onDeleteRecipe}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Tacos/ }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+ New recipe" })).toHaveFocus();
  });
});
