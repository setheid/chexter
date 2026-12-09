import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Recipe } from "@todo-app/shared";
import { KROGER_TURNED_OFF_MESSAGE, type RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import MealPlanningView from "../src/components/MealPlanningView";
import { ApiError } from "../src/lib/api";
import * as recipeDealsApi from "../src/lib/recipeDealsApi";
import { CHICKEN, SCRAMBLE, TACOS, recipe, response } from "./fixtures/recipeDeals";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/recipeDealsApi", () => ({ getRecipeDeals: vi.fn() }));
const api = vi.mocked(recipeDealsApi);

type ViewProps = React.ComponentProps<typeof MealPlanningView>;

function props(overrides: Partial<ViewProps> = {}): ViewProps {
  return {
    weekOf: "2026-11-30",
    entries: [],
    recipes: [CHICKEN, SCRAMBLE, TACOS],
    buckets: [],
    onWeekOfChange: vi.fn(),
    onCreateRecipe: vi.fn().mockResolvedValue(CHICKEN),
    onUpdateRecipe: vi.fn().mockResolvedValue(CHICKEN),
    onDeleteRecipe: vi.fn().mockResolvedValue(undefined),
    onAddEntry: vi.fn().mockResolvedValue(undefined),
    onUpdateEntry: vi.fn().mockResolvedValue(undefined),
    onDeleteEntry: vi.fn().mockResolvedValue(undefined),
    onGenerate: vi.fn().mockResolvedValue(undefined),
    onNavigateToGroceries: vi.fn(),
    krogerEnabled: true,
    onOpenPreferences: vi.fn(),
    ...overrides,
  };
}

function renderView(overrides: Partial<ViewProps> = {}) {
  const initial = props(overrides);
  const user = userEvent.setup();
  const view = (p: ViewProps) => (
    <LiveAnnouncer>
      <MealPlanningView {...p} />
    </LiveAnnouncer>
  );
  const { rerender, unmount } = render(view(initial));
  return {
    user,
    props: initial,
    rerender: (next: Partial<ViewProps>) => rerender(view({ ...initial, ...next })),
    unmount,
  };
}

/** A promise settled from the test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function band() {
  return screen.getByRole("region", { name: "Good this week" });
}

function card(name: string) {
  return screen.getByRole("button", { name: new RegExp(`${name}\\b.*\\d+ ingredients`) });
}

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

async function openDetails(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(card(name));
  return screen.getByRole("dialog", { name });
}

beforeEach(() => {
  api.getRecipeDeals.mockReset();
  // Unanswered unless a test says otherwise (a reconnect in afterEach can still ask).
  api.getRecipeDeals.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  goOnline();
});

describe("Meal planning's sale marks", () => {
  it("marks recipes from the answer: chips, and the best ones in Good this week", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    renderView();

    expect(await screen.findByRole("region", { name: "Good this week" })).toBeInTheDocument();
    expect(band()).toHaveTextContent("Sales at Example Market Exampleton · checked");
    const rows = within(band()).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Sheet-pan chicken2 on saleChicken thighs, onion",
      "Beef tacos2 on saleGround beef, onion",
    ]);
    expect(within(card("Sheet-pan chicken")).getByText("2 on sale")).toBeInTheDocument();
    expect(within(card("Beef tacos")).getByText("2 on sale")).toBeInTheDocument();
    // Not in the answer: no chip.
    expect(within(card("Breakfast scramble")).queryByText(/on sale/)).not.toBeInTheDocument();
    await expectAnnounced("2 recipes have ingredients on sale this week.");
    expect(api.getRecipeDeals).toHaveBeenCalledTimes(1);
  });

  it("shows at most four recipes in Good this week", async () => {
    const many: Recipe[] = Array.from({ length: 6 }, (_, i) => recipe(`m${i}`, `Meal ${i}`, [["Onion"]]));
    const answer = response({
      recipes: many.map((r) => ({
        recipeId: r.id,
        updatedAt: r.updatedAt,
        onSale: [{ ingredientId: `${r.id}-i0`, itemKey: "onion" }],
        onSaleCount: 1,
        mainCount: 1,
      })),
    });
    api.getRecipeDeals.mockResolvedValue(answer);
    renderView({ recipes: many });
    await screen.findByRole("region", { name: "Good this week" });
    expect(
      within(band())
        .getAllByRole("button")
        .map((row) => row.textContent?.split("1 on sale")[0]),
    ).toEqual(["Meal 0", "Meal 1", "Meal 2", "Meal 3"]);
  });

  it("opens a recipe's details from Good this week", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    await user.click(within(band()).getByRole("button", { name: /Beef tacos/ }));
    expect(screen.getByRole("dialog", { name: "Beef tacos" })).toBeInTheDocument();
  });

  it("returns focus to the recipe's card when the Good this week row that opened its details is gone", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    await user.click(within(band()).getByRole("button", { name: /Beef tacos/ }));
    const dialog = screen.getByRole("dialog", { name: "Beef tacos" });

    // Offline, the band (and the row that opened the details) goes.
    goOffline();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(card("Beef tacos")).toHaveFocus();
  });

  it("moves focus to the details' heading when a focused deal toggle goes with its marks", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    const dialog = await openDetails(user, "Sheet-pan chicken");
    within(dialog).getByRole("button", { name: "See the deal for Onion" }).focus();

    goOffline();
    expect(within(dialog).queryByRole("button", { name: /See the deal/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("heading", { name: "Sheet-pan chicken" })).toHaveFocus();
  });

  it("marks the right ingredients in the details, by id", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    const dialog = await openDetails(user, "Sheet-pan chicken");
    const marked = within(dialog)
      .getAllByText("On sale")
      .map((tag) => tag.parentElement?.firstChild?.textContent);
    expect(marked).toEqual(["Chicken thighs", "Onion"]);
    expect(within(dialog).getByRole("button", { name: "See 2 deals for Chicken thighs" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "See the deal for Onion" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /for Potatoes/ })).not.toBeInTheDocument();
  });

  it("shows an ingredient's deals behind a disclosure, in full", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    const dialog = await openDetails(user, "Sheet-pan chicken");
    const toggle = within(dialog).getByRole("button", { name: "See 2 deals for Chicken thighs" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    const deals = await within(panel).findAllByRole("listitem", { name: "" });
    expect(deals.length).toBeGreaterThan(0);
    expect(panel).toHaveTextContent("Kroger® Boneless Skinless Chicken Thighs");
    expect(panel).toHaveTextContent("Kroger · 1.5 lb");
    expect(panel).toHaveTextContent("Sale $3.99 · Regular $4.29");
    expect(panel).toHaveTextContent(/Sale ends \w{3}, Dec 8/);
    expect(panel).toHaveTextContent("Your usual");
    // By weight: per pound. No stated end: no line.
    expect(panel).toHaveTextContent("Sale $1.99/lb · Regular $2.49/lb");
    expect(panel).toHaveTextContent("Low stock");
    expect(within(panel).getAllByText(/Sale ends/)).toHaveLength(1);
    expect(panel).toHaveTextContent("Prices come from Kroger for your store. Digital coupons aren't included.");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel).not.toBeVisible();
  });

  it("never truncates Kroger's text: no ellipsis or line clamp on the deal styles", () => {
    for (const sheet of ["DealList.css", "MealPlanning.css"]) {
      const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/components", sheet), "utf8");
      const dealRules = [...css.matchAll(/([^{}]*(?:deal|sale)[^{}]*)\{([^}]*)\}/g)].map((m) => m[2]);
      for (const body of dealRules) {
        expect(body).not.toMatch(/text-overflow|line-clamp|white-space:\s*nowrap[\s\S]*overflow:\s*hidden/);
      }
    }
  });

  it("shows no Regular price when savings are off", async () => {
    const answer = response({ showSavings: false });
    answer.deals = Object.fromEntries(
      Object.entries(answer.deals).map(([key, list]) => [key, list.map((d) => ({ ...d, regularPrice: null }))]),
    );
    api.getRecipeDeals.mockResolvedValue(answer);
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    const dialog = await openDetails(user, "Sheet-pan chicken");
    await user.click(within(dialog).getByRole("button", { name: "See 2 deals for Chicken thighs" }));
    await within(dialog).findByText(/Sale \$3\.99/);
    expect(dialog).not.toHaveTextContent("Regular");
  });

  it("shows the chip in Weekly Plan's recipe picker, in the same order", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });
    await user.click(screen.getByRole("button", { name: "Weekly Plan" }));
    await user.click(screen.getByRole("button", { name: "Add a meal to Monday Dinner" }));
    const picker = screen.getByRole("dialog", { name: /Add to/ });
    const rows = within(picker).getAllByRole("button", { name: /serv/ });
    expect(rows.map((row) => row.textContent)).toEqual([
      "Sheet-pan chicken2 on sale4 serv",
      "Breakfast scramble4 serv",
      "Beef tacos2 on sale4 serv",
    ]);
  });
});

describe("Meal planning's sale states", () => {
  it("while checking: a line in the row's place, announced, and no chips", async () => {
    api.getRecipeDeals.mockReturnValue(new Promise(() => {}));
    renderView();
    expect(screen.getByText("Checking sales at your store…")).toBeInTheDocument();
    expect(screen.queryByText(/on sale$/)).not.toBeInTheDocument();
    await expectAnnounced("Checking sales at your store…");
  });

  it("with no store (a 409): a line that opens Preferences, announced", async () => {
    api.getRecipeDeals.mockRejectedValue(new ApiError(409, "Choose a Kroger store first"));
    const { user, props: given } = renderView();
    const link = await screen.findByRole("button", { name: "Choose your Kroger store in Preferences" });
    expect(link.parentElement).toHaveTextContent(
      "Choose your Kroger store in Preferences to see which ingredients are on sale.",
    );
    await expectAnnounced("Choose your Kroger store in Preferences to see which ingredients are on sale.");
    await user.click(link);
    expect(given.onOpenPreferences).toHaveBeenCalled();
  });

  it("with no store, offers to turn Kroger off; once off, says how to turn it back on, with focus there", async () => {
    api.getRecipeDeals.mockRejectedValue(new ApiError(409, "Choose a Kroger store first"));
    // As App does: Kroger is off for the screen before the save's promise resolves.
    let turnOff: () => void = () => {};
    const onTurnOffKroger = vi.fn(() => {
      turnOff();
      return Promise.resolve(true);
    });
    const view = renderView({ onTurnOffKroger });
    turnOff = () => view.rerender({ krogerEnabled: false, onTurnOffKroger });
    const button = await screen.findByRole("button", { name: "Turn Kroger off" });
    expect(button.parentElement).toHaveTextContent("No Kroger near you? Turn Kroger off.");

    await view.user.click(button);

    expect(onTurnOffKroger).toHaveBeenCalledTimes(1);
    const preferences = await screen.findByRole("button", { name: "Preferences" });
    expect(preferences.parentElement).toHaveTextContent("Kroger is off. You can turn it back on in Preferences.");
    expect(preferences).toHaveFocus();
    await expectAnnounced("Kroger is off. You can turn it back on in Preferences.");
    expect(screen.queryByRole("button", { name: "Choose your Kroger store in Preferences" })).not.toBeInTheDocument();
    await view.user.click(preferences);
    expect(view.props.onOpenPreferences).toHaveBeenCalled();
    expect(api.getRecipeDeals).toHaveBeenCalledTimes(1);
  });

  it("keeps the no-store line when turning Kroger off fails, and ignores a second press while it saves", async () => {
    api.getRecipeDeals.mockRejectedValue(new ApiError(409, "Choose a Kroger store first"));
    const save = deferred<boolean>();
    const onTurnOffKroger = vi.fn(() => save.promise);
    const { user } = renderView({ onTurnOffKroger });
    await user.click(await screen.findByRole("button", { name: "Turn Kroger off" }));
    const pending = screen.getByRole("button", { name: "Turning Kroger off…" });
    expect(pending).toHaveAttribute("aria-disabled", "true");
    await user.click(pending);
    expect(onTurnOffKroger).toHaveBeenCalledTimes(1);

    await act(() => Promise.resolve(save.resolve(false)));

    expect(screen.getByRole("button", { name: "Turn Kroger off" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("button", { name: "Choose your Kroger store in Preferences" })).toBeInTheDocument();
  });

  it("sends one save for two presses before the next render", async () => {
    api.getRecipeDeals.mockRejectedValue(new ApiError(409, "Choose a Kroger store first"));
    const onTurnOffKroger = vi.fn(() => new Promise<boolean>(() => {}));
    renderView({ onTurnOffKroger });
    const button = await screen.findByRole("button", { name: "Turn Kroger off" });

    act(() => {
      button.click();
      button.click();
    });

    expect(onTurnOffKroger).toHaveBeenCalledTimes(1);
  });

  it("with Kroger off on the server for this user, shows no line and has the app load the choice again", async () => {
    api.getRecipeDeals.mockRejectedValue(new ApiError(409, KROGER_TURNED_OFF_MESSAGE));
    const onKrogerTurnedOff = vi.fn();
    renderView({ onKrogerTurnedOff, onTurnOffKroger: vi.fn(() => Promise.resolve(true)) });

    await waitFor(() => expect(onKrogerTurnedOff).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Choose your Kroger store in Preferences" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn Kroger off" })).not.toBeInTheDocument();
    expect(screen.queryByText("Checking sales at your store…")).not.toBeInTheDocument();
  });

  it("doesn't offer to turn Kroger off without a way to", async () => {
    api.getRecipeDeals.mockRejectedValue(new ApiError(409, "Choose a Kroger store first"));
    renderView();
    await screen.findByRole("button", { name: "Choose your Kroger store in Preferences" });
    expect(screen.queryByRole("button", { name: "Turn Kroger off" })).not.toBeInTheDocument();
  });

  it("partial: the marks found, and a note under the heading", async () => {
    api.getRecipeDeals.mockResolvedValue(response({ partial: true, termsSkipped: 2 }));
    renderView();
    await screen.findByRole("region", { name: "Good this week" });
    expect(band()).toHaveTextContent("Some ingredients couldn't be checked.");
    expect(within(card("Sheet-pan chicken")).getByText("2 on sale")).toBeInTheDocument();
  });

  it("partial with nothing found: the heading and the note", async () => {
    api.getRecipeDeals.mockResolvedValue(response({ partial: true, recipes: [], deals: {} }));
    renderView();
    await screen.findByRole("region", { name: "Good this week" });
    expect(band()).toHaveTextContent("Some ingredients couldn't be checked.");
    expect(within(band()).queryByRole("button")).not.toBeInTheDocument();
  });

  it.each([503, 502, 500])(
    "on a %i: no marks, and a line saying sales couldn't be checked, announced",
    async (status) => {
      api.getRecipeDeals.mockRejectedValue(new ApiError(status, "Kroger isn't answering right now; try again later"));
      renderView();
      expect(await screen.findByText("Sales couldn't be checked right now.")).toBeInTheDocument();
      expect(screen.queryByText(/\d on sale/)).not.toBeInTheDocument();
      await expectAnnounced("Sales couldn't be checked right now.");
    },
  );

  it("asking again after an error shows the checking line until the answer, not the error", async () => {
    const retry = deferred<RecipeDealsResponse>();
    api.getRecipeDeals
      .mockRejectedValueOnce(new ApiError(503, "Sale checks are busy"))
      .mockReturnValueOnce(retry.promise);
    renderView();
    await screen.findByText("Sales couldn't be checked right now.");

    goOffline();
    goOnline();
    expect(api.getRecipeDeals).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Checking sales at your store…")).toBeInTheDocument();
    expect(screen.queryByText("Sales couldn't be checked right now.")).not.toBeInTheDocument();

    retry.resolve(response());
    await act(() => retry.promise);
    expect(band()).toBeInTheDocument();
  });

  it("nothing on sale: no row, no line, no chips, nothing announced", async () => {
    const answer = deferred<RecipeDealsResponse>();
    api.getRecipeDeals.mockReturnValue(answer.promise);
    renderView();
    answer.resolve(response({ recipes: [], deals: {} }));
    await act(() => answer.promise);
    expect(screen.queryByText("Checking sales at your store…")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Good this week" })).not.toBeInTheDocument();
    expect(screen.queryByText(/on sale/)).not.toBeInTheDocument();
    expect(screen.getByTestId("announcer")).not.toHaveTextContent("on sale");
  });

  it("offline: no marks and no line, and back online it asks again", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    renderView();
    await screen.findByRole("region", { name: "Good this week" });

    goOffline();
    expect(screen.queryByRole("region", { name: "Good this week" })).not.toBeInTheDocument();
    expect(screen.queryByText(/\d on sale/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Checking sales|couldn't be checked/)).not.toBeInTheDocument();

    goOnline();
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("region", { name: "Good this week" })).toBeInTheDocument();
  });

  it("opened offline: asks nothing until back online", () => {
    goOffline();
    renderView();
    expect(api.getRecipeDeals).not.toHaveBeenCalled();
    expect(screen.queryByText(/Checking sales/)).not.toBeInTheDocument();
  });

  it("with Kroger off: asks nothing and shows nothing", () => {
    renderView({ krogerEnabled: false });
    expect(api.getRecipeDeals).not.toHaveBeenCalled();
    expect(document.querySelector(".deals-note, .deals-band, .sale-chip")).toBeNull();
  });
});

describe("Meal planning's sale requests", () => {
  it("asks again after a recipe is created, edited or deleted", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user, props: given } = renderView();
    await screen.findByRole("region", { name: "Good this week" });

    // Edit through the details.
    let dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Edit recipe" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));
    expect(given.onUpdateRecipe).toHaveBeenCalled();

    // Create.
    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: /Recipe name/ }), "Soup");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(3));

    // Delete.
    dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(4));
  });

  it("doesn't ask again after a save that failed", async () => {
    api.getRecipeDeals.mockResolvedValue(response());
    const { user } = renderView({ onUpdateRecipe: vi.fn().mockResolvedValue(null) });
    await screen.findByRole("region", { name: "Good this week" });
    const dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Edit recipe" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(api.getRecipeDeals).toHaveBeenCalledTimes(1);
  });

  it("hides an edited recipe's marks until the new answer, and ignores a late answer to an older request", async () => {
    const first = deferred<RecipeDealsResponse>();
    const second = deferred<RecipeDealsResponse>();
    api.getRecipeDeals.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const renamed = { ...CHICKEN, name: "Lemon chicken", updatedAt: "2026-12-04T16:00:00.000Z" };
    const { user, rerender } = renderView({ onUpdateRecipe: vi.fn().mockResolvedValue(renamed) });
    first.resolve(response());
    await act(() => first.promise);
    expect(within(card("Sheet-pan chicken")).getByText("2 on sale")).toBeInTheDocument();

    // Saved: App's state now has the new version, and the view asks again.
    const dialog = await openDetails(user, "Sheet-pan chicken");
    await user.click(within(dialog).getByRole("button", { name: "Edit recipe" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    rerender({ recipes: [renamed, SCRAMBLE, TACOS] });
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));

    // Until then: no chip, and not in the row; the others keep theirs.
    expect(within(card("Lemon chicken")).queryByText(/on sale/)).not.toBeInTheDocument();
    expect(within(band()).queryByRole("button", { name: /Lemon chicken/ })).not.toBeInTheDocument();
    expect(within(card("Beef tacos")).getByText("2 on sale")).toBeInTheDocument();

    // The new answer marks the new version.
    const fresh = response();
    fresh.recipes[0] = { ...fresh.recipes[0], updatedAt: renamed.updatedAt };
    second.resolve(fresh);
    await act(() => second.promise);
    expect(within(card("Lemon chicken")).getByText("2 on sale")).toBeInTheDocument();
  });

  it("drops an answer to an older request that lands after a newer one", async () => {
    const older = deferred<RecipeDealsResponse>();
    const newer = deferred<RecipeDealsResponse>();
    api.getRecipeDeals.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { user } = renderView();
    // A delete asks again while the first request is still out.
    const dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));

    newer.resolve(response({ recipes: [], deals: {} }));
    await act(() => newer.promise);
    older.resolve(response());
    await act(() => older.promise);
    expect(screen.queryByText(/\d on sale/)).not.toBeInTheDocument();
  });

  it("asks again on each visit, and drops what's in flight on leaving", async () => {
    const pending = deferred<RecipeDealsResponse>();
    api.getRecipeDeals.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response());
    const first = renderView();
    const signal = api.getRecipeDeals.mock.calls[0][0];
    first.unmount();
    expect(signal?.aborted).toBe(true);
    pending.resolve(response());
    await act(() => pending.promise);

    renderView();
    expect(await screen.findByRole("region", { name: "Good this week" })).toBeInTheDocument();
    expect(api.getRecipeDeals).toHaveBeenCalledTimes(2);
  });

  it("aborts a request when a newer one starts", async () => {
    const { user } = renderView();
    const firstSignal = api.getRecipeDeals.mock.calls[0][0];
    const dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));
    expect(firstSignal?.aborted).toBe(true);
    expect(api.getRecipeDeals.mock.calls[1][0]?.aborted).toBe(false);
  });

  it("keeps the marks showing when asking again fails", async () => {
    api.getRecipeDeals
      .mockResolvedValueOnce(response())
      .mockRejectedValueOnce(new ApiError(503, "Sale checks are busy"));
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });

    const dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));
    await act(async () => {});

    expect(band()).toBeInTheDocument();
    expect(within(card("Sheet-pan chicken")).getByText("2 on sale")).toBeInTheDocument();
    expect(screen.queryByText("Sales couldn't be checked right now.")).not.toBeInTheDocument();
  });

  it("drops the marks when asking again finds no store (a 409)", async () => {
    api.getRecipeDeals
      .mockResolvedValueOnce(response())
      .mockRejectedValueOnce(new ApiError(409, "Choose a Kroger store first"));
    const { user } = renderView();
    await screen.findByRole("region", { name: "Good this week" });

    const dialog = await openDetails(user, "Breakfast scramble");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("button", { name: "Choose your Kroger store in Preferences" })).toBeInTheDocument();
    expect(screen.queryByText(/\d on sale/)).not.toBeInTheDocument();
  });

  it("announces only the visit's first answer, so a save's announcement isn't talked over", async () => {
    const later = deferred<RecipeDealsResponse>();
    api.getRecipeDeals.mockResolvedValueOnce(response({ recipes: [], deals: {} })).mockReturnValueOnce(later.promise);
    const { user } = renderView();
    await waitFor(() => expect(screen.queryByText("Checking sales at your store…")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "+ New recipe" }));
    await user.type(screen.getByRole("textbox", { name: /Recipe name/ }), "Soup");
    await user.click(screen.getByRole("button", { name: "Create recipe" }));
    await waitFor(() => expect(api.getRecipeDeals).toHaveBeenCalledTimes(2));

    later.resolve(response());
    await act(() => later.promise);
    expect(band()).toBeInTheDocument();
    expect(screen.getByTestId("announcer")).not.toHaveTextContent("on sale");
  });
});
