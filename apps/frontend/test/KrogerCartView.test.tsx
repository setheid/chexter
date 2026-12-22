import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CART_ROW_LEAVE_MS } from "../src/components/CartRow";
import KrogerCartView, { CART_FOUND_MS } from "../src/components/KrogerCartView";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import * as cartRunsApi from "../src/lib/cartRunsApi";
import { SALMON, butterLine, milkLine, reviewRun, run, salmonLine, spaghettiLine } from "./fixtures/cartRuns";

vi.mock("../src/lib/cartRunsApi", () => ({
  getCurrentCartRun: vi.fn(),
  getCartRun: vi.fn(),
  buildCartRun: vi.fn(),
  updateCartLine: vi.fn(),
  searchCartLine: vi.fn(),
  discardCartRun: vi.fn(),
}));
const api = vi.mocked(cartRunsApi);

type ViewProps = React.ComponentProps<typeof KrogerCartView>;

function renderView(overrides: Partial<ViewProps> = {}) {
  const props: ViewProps = {
    weekOf: "2026-12-21",
    buildOnOpen: false,
    onBuildTaken: vi.fn(),
    storeOf: () => null,
    stores: ["Kroger", "Costco"],
    onItemStoresChanged: vi.fn(),
    onError: vi.fn(),
    onOpenPreferences: vi.fn(),
    pageTitle: () => null,
    ...overrides,
  };
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(
    <LiveAnnouncer>
      <KrogerCartView {...props} />
    </LiveAnnouncer>,
  );
  return { user, props };
}

function group(name: RegExp) {
  return screen.getByRole("region", { name });
}

function row(title: string) {
  return screen.getByRole("heading", { level: 4, name: title }).closest("li")!;
}

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("KrogerCartView", () => {
  it("lists the lines by group, in review order, with the summary", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    renderView();
    expect(await screen.findByRole("heading", { name: "Example Market Exampleton" })).toBeInTheDocument();
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    // The summary's column follows the lines.
    expect(headings).toEqual([
      "Needs a look 2",
      "Quick questions 1",
      "In your cart 1",
      "Skipped 1",
      "Done on your list 1",
      "Example Market Exampleton",
    ]);
    expect(screen.getByText("These aren't sent until you look at them.")).toBeInTheDocument();
    expect(screen.getByText("Kroger's total may differ. Digital coupons aren't included.")).toBeInTheDocument();
    expect(screen.getByText("Sending to Kroger comes next.")).toBeInTheDocument();
    expect(screen.getByText("$6.47")).toBeInTheDocument();
  });

  it("says there's nothing to review, and builds from there", async () => {
    api.getCurrentCartRun.mockResolvedValue(null);
    api.buildCartRun.mockResolvedValue(run({ status: "building", lines: [] }));
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Build Kroger cart" }));
    expect(api.buildCartRun).toHaveBeenCalledWith("2026-12-21", false);
    expect(await screen.findByText(/Building your cart…/)).toBeInTheDocument();
    await expectAnnounced("Building your cart…");
  });

  it("opened by Build Kroger cart, builds once, keeping the open run's Include items you buy elsewhere", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun({ includeOtherStores: true }));
    api.buildCartRun.mockResolvedValue(reviewRun({ status: "building", includeOtherStores: true }));
    const { props } = renderView({ buildOnOpen: true });
    await waitFor(() => expect(api.buildCartRun).toHaveBeenCalledWith("2026-12-21", true));
    expect(props.onBuildTaken).toHaveBeenCalledOnce();
    expect(await screen.findByText("Rebuilding your cart… Your choices carry over.")).toBeInTheDocument();
    // The kept lines show, with nothing to change.
    expect(within(row("Butter")).queryByRole("button")).toBeNull();
    expect(api.buildCartRun).toHaveBeenCalledOnce();
  });

  it("Looks right: the line folds away, focus goes on to the next line, and the new total is announced", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.updateCartLine.mockResolvedValue({ line: { ...butterLine, reviewed: true }, estimatedTotal: 10.76 });
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Looks right: Butter" }));

    expect(api.updateCartLine).toHaveBeenCalledWith(reviewRun().id, "butter", { confirm: true });
    await expectAnnounced("Confirmed Butter. Estimated total $10.76.");
    // Folding, where it was; the next line's first answer has focus.
    expect(row("Butter")).toHaveClass("leaving");
    expect(within(group(/^Needs a look/)).getByRole("heading", { name: "Butter" })).toBeInTheDocument();
    expect(within(row("Salmon fillet")).getByRole("button", { name: "Skip Salmon fillet" })).toHaveFocus();

    await act(() => vi.advanceTimersByTimeAsync(CART_ROW_LEAVE_MS));
    expect(within(group(/^In your cart/)).getByRole("heading", { name: "Butter" })).toBeInTheDocument();
  });

  it("a plain Skip leaves no text beside the line", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.updateCartLine.mockResolvedValue({
      line: { ...butterLine, status: "skipped", skipReason: "noReason" },
      estimatedTotal: 6.47,
    });
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Skip Butter" }));
    expect(api.updateCartLine).toHaveBeenCalledWith(reviewRun().id, "butter", { skip: "noReason" });
    await act(() => vi.advanceTimersByTimeAsync(CART_ROW_LEAVE_MS));
    expect(within(group(/^Skipped/)).getByRole("heading", { name: "Butter" })).toBeInTheDocument();
    expect(row("Butter")).toHaveTextContent(/^ButterAdd back$/);
  });

  it("a search: Searching…, then the found line holds with its check, then folds into In your cart", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    let answer!: (value: Awaited<ReturnType<typeof api.searchCartLine>>) => void;
    api.searchCartLine.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Search again" }));

    expect(api.searchCartLine).toHaveBeenCalledWith(reviewRun().id, "salmon", "salmon fillet");
    expect(within(row("Salmon fillet")).getByRole("button", { name: "Searching…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expectAnnounced("Searching Kroger for “salmon fillet”…");

    await act(async () => {
      answer({
        line: { ...salmonLine, status: "matched", reviewReason: null, candidates: [SALMON], selectedUpc: SALMON.upc },
        estimatedTotal: 15.46,
      });
      await Promise.resolve();
    });
    await expectAnnounced("Found Harbor Catch Atlantic Salmon Fillet. It's in your cart. Estimated total $15.46.");
    expect(row("Salmon fillet")).toHaveTextContent("Found it. Harbor Catch Atlantic Salmon Fillet is in your cart.");
    expect(within(group(/^Needs a look/)).getByRole("heading", { name: "Salmon fillet" })).toBeInTheDocument();
    expect(within(row("Salmon fillet")).getByRole("button", { name: "Change Salmon fillet" })).toHaveFocus();

    await act(() => vi.advanceTimersByTimeAsync(CART_FOUND_MS + CART_ROW_LEAVE_MS));
    expect(within(group(/^In your cart/)).getByRole("heading", { name: "Salmon fillet" })).toBeInTheDocument();
  });

  it("a search whose product still needs a look stays, with the check above its reason", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.searchCartLine.mockResolvedValue({
      line: {
        ...salmonLine,
        candidates: [SALMON],
        selectedUpc: SALMON.upc,
        reviewReason: "largeSurplus",
        surplusNote: "Buying 3 lb for 1 lb",
      },
      estimatedTotal: 6.47,
    });
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Search again" }));
    await expectAnnounced("Found Harbor Catch Atlantic Salmon Fillet. Check the amount");
    await act(() => vi.advanceTimersByTimeAsync(CART_FOUND_MS + CART_ROW_LEAVE_MS));
    expect(within(group(/^Needs a look/)).getByRole("heading", { name: "Salmon fillet" })).toBeInTheDocument();
    expect(row("Salmon fillet")).toHaveTextContent("Found Harbor Catch Atlantic Salmon Fillet.");
    expect(within(row("Salmon fillet")).getByRole("button", { name: "Looks right: Salmon fillet" })).toHaveFocus();
  });

  it("nothing matched: says so, with focus back on the field", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.searchCartLine.mockResolvedValue({
      line: { ...salmonLine, reviewReason: "noMatch", searchTerm: "salmon fillet" },
      estimatedTotal: 6.47,
    });
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Search again" }));
    await expectAnnounced("Nothing matched “salmon fillet”.");
    const field = within(row("Salmon fillet")).getByRole("textbox");
    expect(field).toHaveAccessibleDescription("Nothing matched “salmon fillet”. Try other words.");
    expect(field).toHaveFocus();
  });

  it("the stepper's presses show at once and are sent one after another", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const answers: Array<(count: number) => void> = [];
    api.updateCartLine.mockImplementation(
      (_run, _line, action) =>
        new Promise((resolve) =>
          answers.push(() =>
            resolve({
              line: { ...butterLine, packageCount: (action as { packageCount: number }).packageCount, reviewed: true },
              estimatedTotal: 8.58,
            }),
          ),
        ),
    );
    const { user } = renderView();
    const more = await screen.findByRole("button", { name: "More packages of Butter" });
    await user.click(more);
    await user.click(more);
    expect(within(row("Butter")).getByRole("group")).toHaveTextContent("3");
    expect(api.updateCartLine).toHaveBeenCalledTimes(1);
    expect(api.updateCartLine).toHaveBeenLastCalledWith(reviewRun().id, "butter", { packageCount: 2 });

    await act(async () => {
      answers[0](2);
      await Promise.resolve();
    });
    await waitFor(() => expect(api.updateCartLine).toHaveBeenCalledTimes(2));
    expect(api.updateCartLine).toHaveBeenLastCalledWith(reviewRun().id, "butter", { packageCount: 3 });
    await act(async () => {
      answers[1](3);
      await Promise.resolve();
    });
    await expectAnnounced("Butter: 3. Estimated total $8.58.");
    // Held with its check while the user is on the stepper, which keeps focus.
    expect(row("Butter")).toHaveTextContent("Meadowbrook Salted Butter is in your cart.");
    expect(more).toHaveFocus();
  });

  it("buys an item elsewhere: the store saved, the line skipped, the item's store reloaded", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.updateCartLine.mockResolvedValue({
      line: { ...milkLine, status: "skipped", skipReason: "elsewhere" },
      estimatedTotal: 3,
    });
    const { user, props } = renderView();
    await user.click(await screen.findByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "Buy elsewhere: Milk" }));
    const dialog = screen.getByRole("dialog", { name: "Buy Milk elsewhere" });
    await user.type(within(dialog).getByRole("combobox", { name: "Store" }), "Kroger");
    await user.click(within(dialog).getByRole("button", { name: "Buy elsewhere" }));
    expect(within(dialog).getByText("Name a store other than Kroger")).toBeInTheDocument();
    expect(api.updateCartLine).not.toHaveBeenCalled();

    await user.clear(within(dialog).getByRole("combobox", { name: "Store" }));
    await user.type(within(dialog).getByRole("combobox", { name: "Store" }), "Corner Market");
    await user.click(within(dialog).getByRole("button", { name: "Buy elsewhere" }));
    expect(api.updateCartLine).toHaveBeenCalledWith(reviewRun().id, "milk", {
      buyElsewhere: { store: "Corner Market" },
    });
    await expectAnnounced("Buying Milk at Corner Market. It's left out of your Kroger carts.");
    expect(props.onItemStoresChanged).toHaveBeenCalledOnce();
  });

  it("Swap: products picked as usual first, then one turned down with Pick this time", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "Swap Milk" }));
    const dialog = screen.getByRole("dialog", { name: "Swap Milk" });
    const options = within(dialog)
      .getAllByRole("listitem")
      .filter((item) => item.classList.contains("swap-option"));
    expect(options.map((option) => option.querySelector(".cart-product-description")?.textContent)).toEqual([
      "Kroger® 2% Reduced Fat Milk",
      "Simple Truth Organic® Whole Milk",
      "Valuemax 2% Milk",
    ]);
    expect(options[0]).toHaveTextContent("In your cart");
    expect(options[2]).toHaveTextContent("You turned this down.");
    expect(within(options[2]).getByRole("button", { name: "Pick this time: Valuemax 2% Milk, 1 gal" })).toBeEnabled();
  });

  it("reports a refused action, and the line stays", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.updateCartLine.mockRejectedValue(new Error("Server is down"));
    const { user, props } = renderView();
    await user.click(await screen.findByRole("button", { name: "Keep usual: Spaghetti" }));
    await waitFor(() => expect(props.onError).toHaveBeenCalledWith(expect.stringContaining("Server is down")));
    expect(within(group(/^Quick questions/)).getByRole("heading", { name: spaghettiLine.title })).toBeInTheDocument();
  });

  it("says why a first build failed, with Try again", async () => {
    api.getCurrentCartRun.mockResolvedValue(run({ status: "failed", failure: "rateLimited", lines: [] }));
    renderView();
    expect(await screen.findByRole("heading", { name: "Your cart couldn't be built" })).toBeInTheDocument();
    expect(screen.getByText("Kroger is busy. Try again in a few minutes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("shows each notice over the lines", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun({ stale: true, failure: "unavailable", leftOut: 12 }));
    renderView();
    expect(await screen.findByText(/^Couldn't rebuild: Kroger isn't answering/)).toBeInTheDocument();
    expect(screen.getByText("Your Groceries list changed.")).toBeInTheDocument();
    expect(screen.getByText("12 more items weren't included. A cart takes up to 100.")).toBeInTheDocument();
  });
});
