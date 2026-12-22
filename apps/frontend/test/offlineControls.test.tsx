import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Bucket, MealPlanEntry, Recipe, Todo } from "@todo-app/shared";

import { BucketBoard } from "../src/components/BucketBoard";
import { DeskHeader } from "../src/components/DeskHeader";
import { DueDateBoard } from "../src/components/DueDateBoard";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { MealPlanBoard } from "../src/components/MealPlanBoard";
import { PrioritiesBoard } from "../src/components/PrioritiesBoard";
import { RecipeLibrary } from "../src/components/RecipeLibrary";
import { ShoppingListPanel } from "../src/components/ShoppingListPanel";
import { Sidebar } from "../src/components/Sidebar";
import { TodoComposer } from "../src/components/TodoComposer";
import { PRESET_BUCKET_COLORS } from "../src/lib/constants";
import { goOffline, goOnline } from "./offline";

/**
 * Read-only offline (Phase 3 T6): on each board, every button and checkbox
 * that would send a write is disabled while offline, and only the ones that
 * don't (navigation, closing a dialog, editing a draft, the shopping list's
 * local choices) stay enabled. Each check goes over every button and
 * checkbox on the page, so a new write control that isn't wired up fails here
 * unless it's added to a board's allowed list on purpose.
 */

type Allowed = Array<["button" | "checkbox", string | RegExp]>;

/** Every enabled button and checkbox is one of `allowed`, and each of `allowed` is there and enabled. */
function expectOnlyEnabled(allowed: Allowed) {
  const allowedControls = allowed.flatMap(([role, name]) => {
    const found = screen.getAllByRole(role, { name });
    return found;
  });
  const controls = [...screen.queryAllByRole("button"), ...screen.queryAllByRole("checkbox")];
  expect(controls.length).toBeGreaterThan(0);
  const enabledWrites = controls
    .filter((control) => !(control as HTMLButtonElement | HTMLInputElement).disabled)
    .filter((control) => !allowedControls.includes(control))
    .map((control) => control.outerHTML.slice(0, 160));
  expect(enabledWrites, "These write controls are enabled offline").toEqual([]);
  for (const control of allowedControls) {
    expect(control).toBeEnabled();
  }
}

/** The new-bucket forms' color swatches, which only change the draft. */
const SWATCHES: Allowed[number] = [
  "button",
  new RegExp(`^(${PRESET_BUCKET_COLORS.map(({ name }) => name).join("|")})$`),
];

/** A card's Edit button: it only opens the edit dialog, whose Save is the write. */
const EDIT: Allowed[number] = ["button", /^Edit /];

const STAMP = "2026-11-01T00:00:00.000Z";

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

function todo(id: string, title: string, overrides: Partial<Todo> = {}): Todo {
  return {
    id,
    title,
    notes: null,
    bucketId: bucket.id,
    status: "active",
    isFlagged: true,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  };
}

const stamps = todo("t1", "Buy stamps", { priorityOrder: 0 });
const bread = todo("t2", "Buy bread", { priorityOrder: 1, isFlagged: false, status: "completed" });

const recipe: Recipe = {
  id: "r1",
  name: "Soup",
  servings: 4,
  instructions: ["Simmer"],
  ingredients: [{ id: "i1", recipeId: "r1", name: "Carrot", quantity: "3", storeQuantity: "3", bulk: false }],
  slot: "dinner",
  cuisine: null,
  cuisineSource: null,
  color: "#F97316",
  createdAt: STAMP,
  updatedAt: STAMP,
};

const WEEK = "2026-06-29";
const entry: MealPlanEntry = {
  id: "e1",
  recipeId: recipe.id,
  weekOf: `${WEEK}T00:00:00.000Z`,
  dayOfWeek: "monday",
  slot: "dinner",
  servingsPlanned: 4,
  include: true,
  createdAt: STAMP,
  updatedAt: STAMP,
};

const groceries: Bucket = { ...bucket, id: "b2", name: "Groceries", type: "shopping", system: "groceries" };

describe("offline, every write control is disabled", () => {
  it("the header's + Add", () => {
    render(<DeskHeader title="Priorities" remainingCount={1} showActions onCreateNewTodo={vi.fn()} />);
    expect(screen.getByRole("button", { name: "+ Add" })).toBeEnabled();
    goOffline();
    expectOnlyEnabled([]);
    goOnline();
    expect(screen.getByRole("button", { name: "+ Add" })).toBeEnabled();
  });

  it("the sidebar: New list, the list form's Save, and Log out; the views and lists still open", async () => {
    const user = userEvent.setup();
    render(
      <LiveAnnouncer>
        <Sidebar
          view="priorities"
          selectedBucketId={null}
          groupedByBucket={[{ bucket, todos: [stamps] }]}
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
    const navigation: Allowed = [
      ["button", "Priorities"],
      ["button", "Due date"],
      ["button", "Meal planning"],
      ["button", "Purchase history"],
      ["button", "Preferences"],
      ["button", "Invites"],
      ["button", /^Errands/],
    ];

    goOffline();
    expectOnlyEnabled(navigation);

    // A form opened before the connection dropped keeps its draft; only Save is off.
    goOnline();
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    await user.type(screen.getByRole("textbox", { name: /List name/ }), "Garden");
    goOffline();
    expectOnlyEnabled([...navigation, ["button", "Cancel"], SWATCHES]);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /List name/ })).toHaveValue("Garden");
  });

  it("Priorities: the complete boxes and the Move buttons, and cards can't be dragged; Edit still opens", () => {
    render(
      <PrioritiesBoard
        flaggedTodos={[stamps, todo("t3", "Post letter", { priorityOrder: 1 })]}
        bucketMap={new Map([[bucket.id, bucket]])}
        onToggleComplete={vi.fn().mockResolvedValue(undefined)}
        onEditTodo={vi.fn()}
        onDragStart={vi.fn()}
        onDrop={vi.fn()}
        onMove={vi.fn().mockReturnValue(true)}
        isSaving={false}
      />,
    );
    expect(screen.getByRole("article", { name: /Buy stamps/ })).toHaveAttribute("draggable", "true");
    goOffline();
    expectOnlyEnabled([EDIT]);
    expect(screen.getByRole("article", { name: /Buy stamps/ })).toHaveAttribute("draggable", "false");
  });

  it("the Priorities cards take no drop, even of a drag begun online, and show no grip", () => {
    const onDragStart = vi.fn();
    const onDrop = vi.fn();
    const { container } = render(
      <PrioritiesBoard
        flaggedTodos={[stamps, todo("t3", "Post letter", { priorityOrder: 1 })]}
        bucketMap={new Map([[bucket.id, bucket]])}
        onToggleComplete={vi.fn().mockResolvedValue(undefined)}
        onEditTodo={vi.fn()}
        onDragStart={onDragStart}
        onDrop={onDrop}
        onMove={vi.fn().mockReturnValue(true)}
        isSaving={false}
      />,
    );
    fireEvent.dragStart(screen.getByRole("article", { name: /Buy stamps/ }));
    expect(onDragStart).toHaveBeenCalledOnce();
    goOffline();
    fireEvent.drop(screen.getByRole("article", { name: /Post letter/ }));
    fireEvent.dragStart(screen.getByRole("article", { name: /Post letter/ }));
    expect(onDrop).not.toHaveBeenCalled();
    expect(onDragStart).toHaveBeenCalledOnce();
    for (const grip of container.querySelectorAll(".drag-handle")) {
      expect(grip).toHaveClass("off");
    }
  });

  it("a bucket: the complete boxes, Prioritize and Unprioritize, Delete, Clear and Delete bucket; Edit still opens", () => {
    render(
      <BucketBoard
        bucket={bucket}
        todos={[stamps, bread]}
        onToggleComplete={vi.fn().mockResolvedValue(undefined)}
        onToggleFlag={vi.fn().mockResolvedValue(undefined)}
        onDeleteTodo={vi.fn().mockResolvedValue(undefined)}
        onEditTodo={vi.fn()}
        onDeleteBucket={vi.fn()}
        onClearCompleted={vi.fn()}
        krogerCart={{ storeChosen: true, onPress: vi.fn() }}
      />,
    );
    expect(screen.getByRole("button", { name: "Unprioritize" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Clear 1 completed task" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Build Kroger cart" })).toBeEnabled();
    goOffline();
    expectOnlyEnabled([EDIT]);
  });

  it("Groceries with no Kroger store: Choose your Kroger store only opens Preferences, so it stays enabled", () => {
    render(
      <BucketBoard
        bucket={bucket}
        todos={[stamps]}
        onToggleComplete={vi.fn().mockResolvedValue(undefined)}
        onToggleFlag={vi.fn().mockResolvedValue(undefined)}
        onDeleteTodo={vi.fn().mockResolvedValue(undefined)}
        onEditTodo={vi.fn()}
        onDeleteBucket={vi.fn()}
        onClearCompleted={vi.fn()}
        krogerCart={{ storeChosen: false, onPress: vi.fn() }}
      />,
    );
    goOffline();
    expectOnlyEnabled([EDIT, ["button", "Choose your Kroger store"]]);
  });

  it("Due date: the complete boxes; Edit still opens", () => {
    render(
      <DueDateBoard
        sections={[
          { label: "Today", todos: [stamps] },
          { label: "Completed", todos: [bread] },
        ]}
        bucketMap={new Map([[bucket.id, bucket]])}
        onToggleComplete={vi.fn().mockResolvedValue(undefined)}
        onEditTodo={vi.fn()}
      />,
    );
    goOffline();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expectOnlyEnabled([EDIT]);
  });

  it("the composer, opened before: Add and Save list, keeping the draft", async () => {
    const user = userEvent.setup();
    render(
      <TodoComposer
        isOpen
        buckets={[bucket]}
        onClose={vi.fn()}
        onCreateBucket={vi.fn().mockResolvedValue(null)}
        onCreateTodo={vi.fn().mockResolvedValue(null)}
      />,
    );
    await user.type(screen.getByRole("textbox", { name: /^Title/ }), "Water plants");
    await user.click(screen.getByRole("button", { name: "+ New list" }));
    goOffline();

    expectOnlyEnabled([["button", "Close"], ["button", "Hide new list"], SWATCHES, ["button", "Cancel"]]);
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save list" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /^Title/ })).toHaveValue("Water plants");

    goOnline();
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });

  it("the edit dialog opens offline, filled in, with Save changes off; its weekday choices are only the draft", async () => {
    const user = userEvent.setup();
    goOffline();
    render(
      <TodoComposer
        isOpen
        todo={{ ...stamps, recurrence: null }}
        buckets={[bucket]}
        onClose={vi.fn()}
        onCreateBucket={vi.fn().mockResolvedValue(null)}
        onCreateTodo={vi.fn().mockResolvedValue(null)}
        onUpdateTodo={vi.fn().mockResolvedValue(null)}
      />,
    );
    expect(screen.getByRole("textbox", { name: /^Title/ })).toHaveValue(stamps.title);
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "Custom");

    expectOnlyEnabled([
      ["button", "Close"],
      ["button", "+ New list"],
      ["button", "Cancel"],
      ["checkbox", /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/],
    ]);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("the weekly plan: Add a meal, the servings steppers and Remove meal, and the picker's recipes", async () => {
    const user = userEvent.setup();
    render(
      <MealPlanBoard
        weekOf={WEEK}
        entries={[entry]}
        recipes={[recipe]}
        onWeekOfChange={vi.fn()}
        onAddEntry={vi.fn().mockResolvedValue(undefined)}
        onUpdateEntry={vi.fn().mockResolvedValue(undefined)}
        onDeleteEntry={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    goOffline();
    expectOnlyEnabled([]);
    // The week picker still moves between weeks already loaded.
    expect(screen.getByLabelText("Week of")).toBeEnabled();

    goOnline();
    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Breakfast" }));
    goOffline();
    expectOnlyEnabled([["button", "Close"]]);
    expect(screen.getByRole("button", { name: /^Soup/ })).toBeDisabled();
  });

  it("recipes: New recipe, Edit, Delete, and the editor's save; the recipes still open", async () => {
    const user = userEvent.setup();
    render(
      <RecipeLibrary
        recipes={[recipe]}
        onCreateRecipe={vi.fn().mockResolvedValue(recipe)}
        onUpdateRecipe={vi.fn().mockResolvedValue(recipe)}
        onDeleteRecipe={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    goOffline();
    expectOnlyEnabled([["button", /Soup/]]);

    await user.click(screen.getByRole("button", { name: /Soup/ }));
    // jsdom has no inert page behind the modal, so the recipe's card is still there.
    expectOnlyEnabled([
      ["button", "Close"],
      ["button", /Soup/],
    ]);
    expect(screen.getByRole("button", { name: "Edit recipe" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  it("the recipe editor, opened before: only its save, keeping the draft", async () => {
    const user = userEvent.setup();
    render(
      <RecipeLibrary
        recipes={[recipe]}
        onCreateRecipe={vi.fn().mockResolvedValue(recipe)}
        onUpdateRecipe={vi.fn().mockResolvedValue(recipe)}
        onDeleteRecipe={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: /Recipe name/ }), "Stew");
    goOffline();

    // Everything in the editor changes only the draft, except its save.
    expectOnlyEnabled([
      ["button", "Close"],
      ["button", "Fewer servings"],
      ["button", "More servings"],
      ["checkbox", /Bulk/],
      ["button", "Remove ingredient 1"],
      ["button", "+ Add ingredient"],
      ["button", "Move step 1 up"],
      ["button", "Move step 1 down"],
      ["button", "Remove step 1"],
      ["button", "+ Add step"],
      ["button", "Cancel"],
      ["button", /Soup/],
    ]);
    expect(screen.getByRole("button", { name: "Create recipe" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /Recipe name/ })).toHaveValue("Stew");
  });

  it("the shopping list: a meal's include box and Generate; the pending list's choices stay", () => {
    render(
      <ShoppingListPanel
        weekOf={WEEK}
        entries={[entry]}
        recipes={[recipe]}
        buckets={[groceries]}
        onToggleInclude={vi.fn().mockResolvedValue(undefined)}
        onGenerate={vi.fn().mockResolvedValue(undefined)}
        onNavigateToGroceries={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /Generate shopping list/ })).toBeEnabled();
    goOffline();
    // The meal's box saves at once; the pending item's box only shapes what Generate will send.
    expectOnlyEnabled([
      ["checkbox", "Carrot"],
      ["button", /Go to Groceries List/],
    ]);
    expect(screen.getByRole("checkbox", { name: /Soup/ })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Amount for Carrot" })).toBeEnabled();
  });
});
