import { act, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MealPlanEntry, Recipe, Todo } from "@todo-app/shared";

import { ANNOUNCE_DELAY_MS, LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { useMealPlanning } from "../src/hooks/useMealPlanning";
import * as api from "../src/lib/api";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return {
    ...actual,
    listRecipes: vi.fn(),
    listMealPlanEntries: vi.fn(),
    createRecipe: vi.fn(),
    updateRecipe: vi.fn(),
    deleteRecipe: vi.fn(),
    createMealPlanEntry: vi.fn(),
    deleteMealPlanEntry: vi.fn(),
    generateShoppingList: vi.fn(),
  };
});

const mocked = vi.mocked(api);

const STAMP = "2026-11-01T00:00:00.000Z";

const bake: Recipe = {
  id: "r1",
  name: "Chicken bake",
  servings: 4,
  instructions: [],
  ingredients: [],
  slot: "dinner",
  cuisine: null,
  cuisineSource: null,
  color: "#FF6B3D",
  createdAt: STAMP,
  updatedAt: STAMP,
};

const mondayDinner: MealPlanEntry = {
  id: "e1",
  recipeId: bake.id,
  weekOf: STAMP,
  dayOfWeek: "monday",
  slot: "dinner",
  servingsPlanned: 4,
  include: true,
  createdAt: STAMP,
  updatedAt: STAMP,
};

const GROCERIES_ID = "g1";

function groceryItem(id: string): Todo {
  return {
    id,
    title: `Item ${id}`,
    notes: null,
    bucketId: GROCERIES_ID,
    status: "active",
    isFlagged: false,
    source: "mealPlan",
    dueDate: null,
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

const wrapper = ({ children }: { children: ReactNode }) => <LiveAnnouncer>{children}</LiveAnnouncer>;

async function renderMealPlanning(onGroceriesChanged = vi.fn().mockResolvedValue(undefined)) {
  const onError = vi.fn();
  const view = renderHook(({ enabled }) => useMealPlanning(enabled, onError, onGroceriesChanged), {
    wrapper,
    initialProps: { enabled: true },
  });
  await waitFor(() => expect(view.result.current.entries).toHaveLength(1));
  return { ...view, onError, onGroceriesChanged };
}

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets any announcement that was going to go in do so. */
async function waitOutAnnouncer() {
  await act(() => new Promise((resolve) => setTimeout(resolve, ANNOUNCE_DELAY_MS * 2)));
}

/** The app-wide announcer's text once its message has gone in. */
async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer").textContent).toBe(text));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.listRecipes.mockResolvedValue({ recipes: [bake] });
  mocked.listMealPlanEntries.mockResolvedValue({ entries: [mondayDinner] });
});

describe("useMealPlanning announcements", () => {
  it("announces a recipe saved, whether new or edited", async () => {
    const { result } = await renderMealPlanning();

    mocked.createRecipe.mockResolvedValue({ ...bake, id: "r2", name: "Lentil soup" });
    await act(() =>
      result.current.createRecipe({ name: "Lentil soup", servings: 2, instructions: [], ingredients: [], slot: null }),
    );
    await expectAnnounced("Recipe Lentil soup saved");

    mocked.updateRecipe.mockResolvedValue({ ...bake, name: "Chicken traybake" });
    await act(() => result.current.updateRecipe(bake.id, { name: "Chicken traybake" }));
    await expectAnnounced("Recipe Chicken traybake saved");
  });

  it("announces a deleted recipe by the name it had", async () => {
    mocked.deleteRecipe.mockResolvedValue();
    const { result } = await renderMealPlanning();

    await act(() => result.current.deleteRecipe(bake.id));

    await expectAnnounced("Recipe Chicken bake deleted");
  });

  it("announces a meal added to a slot and removed from it", async () => {
    mocked.createMealPlanEntry.mockResolvedValue({ ...mondayDinner, id: "e2", dayOfWeek: "friday", slot: "lunch" });
    mocked.deleteMealPlanEntry.mockResolvedValue();
    const { result } = await renderMealPlanning();

    await act(() =>
      result.current.addEntry({ recipeId: bake.id, dayOfWeek: "friday", slot: "lunch", servingsPlanned: 4 }),
    );
    await expectAnnounced("Added Chicken bake to Friday Lunch");

    await act(() => result.current.deleteEntry(mondayDinner.id));
    await expectAnnounced("Removed Chicken bake from Monday Dinner");
  });

  it("announces a meal by its recipe's current name, even if renamed while the request was out", async () => {
    const added = deferred<MealPlanEntry>();
    mocked.createMealPlanEntry.mockReturnValue(added.promise);
    mocked.updateRecipe.mockResolvedValue({ ...bake, name: "Chicken traybake" });
    const { result } = await renderMealPlanning();

    let adding: Promise<boolean> = Promise.resolve(false);
    act(() => {
      adding = result.current.addEntry({ recipeId: bake.id, dayOfWeek: "friday", slot: "lunch", servingsPlanned: 4 });
    });
    await act(() => result.current.updateRecipe(bake.id, { name: "Chicken traybake" }));
    await act(async () => {
      added.resolve({ ...mondayDinner, id: "e2", dayOfWeek: "friday", slot: "lunch" });
      await adding;
    });

    await expectAnnounced("Added Chicken traybake to Friday Lunch");
  });

  it("announces the generated list's items, under the bucket's name from the server, after the reload", async () => {
    mocked.generateShoppingList.mockResolvedValue({
      bucketId: GROCERIES_ID,
      bucketName: "Weekly shop",
      todos: [groceryItem("a"), groceryItem("b")],
    });
    const { result, onGroceriesChanged } = await renderMealPlanning();

    await act(() => result.current.generateShoppingList());

    expect(onGroceriesChanged).toHaveBeenCalledTimes(1);
    await expectAnnounced("Shopping list generated: 2 items in Weekly shop");
  });

  it("says 1 item", async () => {
    mocked.generateShoppingList.mockResolvedValue({
      bucketId: GROCERIES_ID,
      bucketName: "Groceries",
      todos: [groceryItem("a")],
    });
    const { result } = await renderMealPlanning();

    await act(() => result.current.generateShoppingList());

    await expectAnnounced("Shopping list generated: 1 item in Groceries");
  });

  it("clears an earlier failure from the banner on success", async () => {
    mocked.deleteRecipe.mockResolvedValue();
    const { result, onError } = await renderMealPlanning();

    await act(() => result.current.deleteRecipe(bake.id));

    expect(onError).toHaveBeenLastCalledWith(null);
  });

  it("reports a failure through onError and announces nothing", async () => {
    mocked.generateShoppingList.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result, onError } = await renderMealPlanning();

    await act(() => result.current.generateShoppingList());

    expect(onError).toHaveBeenLastCalledWith("Server is down");
    await waitOutAnnouncer();
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
  });

  it("clears its announcement on sign-out, since it names the user's recipes", async () => {
    mocked.deleteRecipe.mockResolvedValue();
    const { result, rerender } = await renderMealPlanning();
    await act(() => result.current.deleteRecipe(bake.id));
    await expectAnnounced("Recipe Chicken bake deleted");

    rerender({ enabled: false });

    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
  });

  it("drops a result that lands after sign-out: no announcement, state or error", async () => {
    const created = deferred<Recipe>();
    mocked.createRecipe.mockReturnValue(created.promise);
    const failed = deferred<void>();
    mocked.deleteMealPlanEntry.mockReturnValue(failed.promise);
    const { result, rerender, onError } = await renderMealPlanning();

    let requests: Array<Promise<unknown>> = [];
    act(() => {
      requests = [
        result.current.createRecipe({
          name: "Lentil soup",
          servings: 2,
          instructions: [],
          ingredients: [],
          slot: null,
        }),
        result.current.deleteEntry(mondayDinner.id),
      ];
    });
    rerender({ enabled: false });
    onError.mockClear();
    await act(async () => {
      created.resolve({ ...bake, id: "r2", name: "Lentil soup" });
      failed.reject(new api.ApiError(500, "Server is down"));
      await Promise.all(requests);
    });

    await waitOutAnnouncer();
    expect(screen.getByTestId("announcer")).toBeEmptyDOMElement();
    expect(result.current.recipes).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("useMealPlanning refresh", () => {
  it("reloads recipes and the plan, e.g. back online after showing cached data", async () => {
    const { result } = await renderMealPlanning();
    const tuesdayLunch: MealPlanEntry = { ...mondayDinner, id: "e2", dayOfWeek: "tuesday", slot: "lunch" };
    mocked.listRecipes.mockResolvedValue({ recipes: [bake, { ...bake, id: "r2", name: "Lentil soup" }] });
    mocked.listMealPlanEntries.mockResolvedValue({ entries: [mondayDinner, tuesdayLunch] });

    await act(() => result.current.refresh());

    expect(result.current.recipes.map((recipe) => recipe.name)).toEqual(["Chicken bake", "Lentil soup"]);
    expect(result.current.entries).toHaveLength(2);
  });

  it("does nothing while signed out", async () => {
    const { result, rerender } = await renderMealPlanning();
    rerender({ enabled: false });
    mocked.listRecipes.mockClear();

    await act(() => result.current.refresh());

    expect(mocked.listRecipes).not.toHaveBeenCalled();
    expect(result.current.recipes).toEqual([]);
  });

  it("keeps the newer plan when an older reload lands last", async () => {
    const { result } = await renderMealPlanning();
    const older = deferred<{ recipes: Recipe[] }>();
    const soup = { ...bake, id: "r2", name: "Lentil soup" };
    mocked.listRecipes.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ recipes: [bake, soup] });

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    await act(() => second);
    await act(async () => {
      older.resolve({ recipes: [bake] });
      await first;
    });

    expect(result.current.recipes.map((recipe) => recipe.name)).toEqual(["Chicken bake", "Lentil soup"]);
  });

  it("drops a reload that lands after sign-out", async () => {
    const { result, rerender } = await renderMealPlanning();
    const pending = deferred<{ recipes: Recipe[] }>();
    mocked.listRecipes.mockReturnValue(pending.promise);

    const refreshing = result.current.refresh();
    rerender({ enabled: false });
    await act(async () => {
      pending.resolve({ recipes: [bake] });
      await refreshing;
    });

    expect(result.current.recipes).toEqual([]);
  });
});
