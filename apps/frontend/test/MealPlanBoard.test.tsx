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
    servingsPlanned: 4,
    include: true,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderBoard(overrides: Partial<React.ComponentProps<typeof MealPlanBoard>> = {}) {
  const onWeekOfChange = vi.fn();
  const onAddEntry = vi.fn().mockResolvedValue(undefined);
  const onUpdateEntry = vi.fn().mockResolvedValue(undefined);
  const onDeleteEntry = vi.fn().mockResolvedValue(undefined);
  render(
    <MealPlanBoard
      weekOf="2026-06-29"
      entries={[]}
      recipes={[makeRecipe()]}
      onWeekOfChange={onWeekOfChange}
      onAddEntry={onAddEntry}
      onUpdateEntry={onUpdateEntry}
      onDeleteEntry={onDeleteEntry}
      {...overrides}
    />,
  );
  return { onWeekOfChange, onAddEntry, onUpdateEntry, onDeleteEntry };
}

describe("MealPlanBoard slot picker", () => {
  it("adds a meal to the picked day/slot, defaulting servings to the recipe's own", async () => {
    const user = userEvent.setup();
    const { onAddEntry } = renderBoard();

    // Columns render Mon..Sun, each with Breakfast/Lunch/Dinner in order, so
    // the first "＋" button is Monday's Breakfast slot.
    const addButtons = screen.getAllByRole("button", { name: "＋" });
    await user.click(addButtons[0]);

    await user.click(screen.getByRole("button", { name: /Soup/ }));

    expect(onAddEntry).toHaveBeenCalledWith({
      recipeId: "r1",
      dayOfWeek: "monday",
      slot: "breakfast",
      servingsPlanned: 4,
    });
  });

  it("closes the picker without adding when dismissed", async () => {
    const user = userEvent.setup();
    const { onAddEntry } = renderBoard();

    await user.click(screen.getAllByRole("button", { name: "＋" })[0]);
    await user.click(screen.getByRole("button", { name: "×" }));

    expect(onAddEntry).not.toHaveBeenCalled();
  });
});

describe("MealPlanBoard planned meal chip", () => {
  it("renders the chip and adjusts servings via the stepper", async () => {
    const user = userEvent.setup();
    const { onUpdateEntry } = renderBoard({ entries: [makeEntry()] });

    expect(screen.getByText("Soup")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 5 });

    await user.click(screen.getByRole("button", { name: "−" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 3 });
  });

  it("removes the meal when the remove control is clicked", async () => {
    const user = userEvent.setup();
    const { onDeleteEntry } = renderBoard({ entries: [makeEntry()] });

    await user.click(screen.getByRole("button", { name: "Remove meal" }));
    expect(onDeleteEntry).toHaveBeenCalledWith("e1");
  });

  it("only shows entries for the selected week", () => {
    renderBoard({ entries: [makeEntry({ weekOf: "2026-07-06T00:00:00.000Z" })] });
    expect(screen.queryByText("Soup")).not.toBeInTheDocument();
  });
});
