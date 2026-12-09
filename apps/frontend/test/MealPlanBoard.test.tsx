import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MealPlanEntry, Recipe } from "@todo-app/shared";

import { MealPlanBoard } from "../src/components/MealPlanBoard";
import { expectEveryFieldNamed } from "./fields";

function makeRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: "r1",
    name: "Soup",
    servings: 4,
    instructions: ["Simmer"],
    ingredients: [],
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

    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Breakfast" }));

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

    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Breakfast" }));
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onAddEntry).not.toHaveBeenCalled();
  });

  it("leaves a picker opened while an earlier add was in flight open", async () => {
    const user = userEvent.setup();
    let finishAdd = () => {};
    const onAddEntry = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishAdd = resolve;
        }),
    );
    renderBoard({ onAddEntry });

    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Breakfast" }));
    await user.click(screen.getByRole("button", { name: /Soup/ }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Add a meal to Tuesday Lunch" }));
    await act(async () => {
      finishAdd();
      await Promise.resolve();
    });

    expect(screen.getByRole("dialog", { name: "Add to Tue · Lunch" })).toHaveAttribute("open");
  });
});

describe("MealPlanBoard planned meal chip", () => {
  it("renders the chip and adjusts servings via the stepper", async () => {
    const user = userEvent.setup();
    const { onUpdateEntry } = renderBoard({ entries: [makeEntry()] });

    expect(screen.getByText("Soup")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More servings of Soup on Monday Dinner" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 5 });

    await user.click(screen.getByRole("button", { name: "Fewer servings of Soup on Monday Dinner" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 3 });
  });

  it("stops at 1 and at the cap, sending nothing there and keeping focus on the button", async () => {
    const user = userEvent.setup();
    const { onUpdateEntry } = renderBoard({ entries: [makeEntry({ id: "low", servingsPlanned: 1 })] });
    const fewer = screen.getByRole("button", { name: "Fewer servings of Soup on Monday Dinner" });
    expect(fewer).toHaveAttribute("aria-disabled", "true");
    await user.click(fewer);
    expect(fewer).toHaveFocus();
    expect(onUpdateEntry).not.toHaveBeenCalled();
  });

  it("stops raising at the cap", async () => {
    const user = userEvent.setup();
    const { onUpdateEntry } = renderBoard({ entries: [makeEntry({ servingsPlanned: 100 })] });
    const more = screen.getByRole("button", { name: "More servings of Soup on Monday Dinner" });
    expect(more).toHaveAttribute("aria-disabled", "true");
    await user.click(more);
    expect(onUpdateEntry).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Fewer servings of Soup on Monday Dinner" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 99 });
  });

  it("raises past the cap up to what the recipe makes", async () => {
    const user = userEvent.setup();
    const { onUpdateEntry } = renderBoard({
      recipes: [makeRecipe({ servings: 150 })],
      entries: [makeEntry({ servingsPlanned: 149 })],
    });
    await user.click(screen.getByRole("button", { name: "More servings of Soup on Monday Dinner" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 150 });
  });

  it("lowers a count saved past the cap one at a time, and never raises it", async () => {
    const user = userEvent.setup();
    const { onUpdateEntry } = renderBoard({ entries: [makeEntry({ servingsPlanned: 150 })] });
    expect(screen.getByRole("button", { name: "More servings of Soup on Monday Dinner" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Fewer servings of Soup on Monday Dinner" }));
    expect(onUpdateEntry).toHaveBeenCalledWith("e1", { servingsPlanned: 149 });
  });

  it("plans a recipe at what it makes, even past the cap", async () => {
    const user = userEvent.setup();
    const { onAddEntry } = renderBoard({ recipes: [makeRecipe({ servings: 150 })] });
    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Dinner" }));
    await user.click(screen.getByRole("button", { name: /Soup/ }));
    expect(onAddEntry).toHaveBeenCalledWith(expect.objectContaining({ servingsPlanned: 150 }));
  });

  it("groups each chip's stepper under its meal, with the count in an output that reads out changes", () => {
    renderBoard({ entries: [makeEntry()] });

    const stepper = screen.getByRole("group", { name: "Servings of Soup on Monday Dinner" });
    const output = within(stepper).getByRole("status");
    expect(output.tagName).toBe("OUTPUT");
    expect(output).toHaveTextContent("4");
  });

  it("names the week picker", () => {
    renderBoard();
    expectEveryFieldNamed();
  });

  it("removes the meal when the remove control is clicked", async () => {
    const user = userEvent.setup();
    const { onDeleteEntry } = renderBoard({ entries: [makeEntry()] });

    await user.click(screen.getByRole("button", { name: "Remove Soup from Monday Dinner" }));
    expect(onDeleteEntry).toHaveBeenCalledWith("e1");
  });

  it("only shows entries for the selected week", () => {
    renderBoard({ entries: [makeEntry({ weekOf: "2026-07-06T00:00:00.000Z" })] });
    expect(screen.queryByText("Soup")).not.toBeInTheDocument();
  });
});
