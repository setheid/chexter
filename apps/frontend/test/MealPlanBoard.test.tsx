import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MealPlanEntry, Recipe } from "@todo-app/shared";

import { MealPlanBoard } from "../src/components/MealPlanBoard";

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: "r1",
    name: "Soup",
    servings: 4,
    instructions: ["Simmer"],
    ingredients: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderBoard(overrides: Partial<React.ComponentProps<typeof MealPlanBoard>> = {}) {
  const onWeekOfChange = vi.fn();
  const onAddEntry = vi.fn().mockResolvedValue(undefined);
  const onDeleteEntry = vi.fn().mockResolvedValue(undefined);
  const onGenerate = vi.fn().mockResolvedValue(undefined);
  render(
    <MealPlanBoard
      weekOf="2026-06-29"
      entries={[]}
      recipes={[makeRecipe()]}
      onWeekOfChange={onWeekOfChange}
      onAddEntry={onAddEntry}
      onDeleteEntry={onDeleteEntry}
      onGenerate={onGenerate}
      {...overrides}
    />,
  );
  return { onWeekOfChange, onAddEntry, onDeleteEntry, onGenerate };
}

describe("MealPlanBoard day assignment", () => {
  it("adds an entry with the chosen recipe, day, and servings", async () => {
    const user = userEvent.setup();
    const { onAddEntry } = renderBoard();

    const [recipeSelect, daySelect] = screen.getAllByRole("combobox");
    await user.selectOptions(recipeSelect, "r1");
    await user.selectOptions(daySelect, "wednesday");

    const servings = screen.getByPlaceholderText("Servings planned");
    await user.clear(servings);
    await user.type(servings, "6");

    await user.click(screen.getByRole("button", { name: "Add to week" }));

    expect(onAddEntry).toHaveBeenCalledTimes(1);
    expect(onAddEntry).toHaveBeenCalledWith({ recipeId: "r1", dayOfWeek: "wednesday", servingsPlanned: 6 });
  });

  it("does not add an entry when no recipe is selected", async () => {
    const user = userEvent.setup();
    const { onAddEntry } = renderBoard();

    await user.click(screen.getByRole("button", { name: "Add to week" }));

    expect(onAddEntry).not.toHaveBeenCalled();
  });

  it("renders entries for the selected week sorted by day", () => {
    const entries: MealPlanEntry[] = [
      {
        id: "e1",
        recipeId: "r1",
        weekOf: "2026-06-29T00:00:00.000Z",
        dayOfWeek: "friday",
        servingsPlanned: 4,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      },
      {
        id: "e2",
        recipeId: "r1",
        weekOf: "2026-06-29T00:00:00.000Z",
        dayOfWeek: "monday",
        servingsPlanned: 2,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      },
    ];

    renderBoard({ entries });

    const days = screen.getAllByText(/servings$/).map((node) => node.textContent);
    expect(days[0]).toContain("Monday");
    expect(days[1]).toContain("Friday");
  });
});

describe("MealPlanBoard generate flow", () => {
  it("triggers generation when the generate button is clicked", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderBoard();

    await user.click(screen.getByRole("button", { name: "Generate shopping list" }));

    expect(onGenerate).toHaveBeenCalledTimes(1);
  });
});
