import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CART_ROW_LEAVE_MS } from "../src/components/CartRow";
import KrogerCartView, { CART_FOUND_MS } from "../src/components/KrogerCartView";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { CART_POLL_INTERVAL_MS } from "../src/hooks/useCartRun";
import { ApiError } from "../src/lib/api";
import * as cartRunsApi from "../src/lib/cartRunsApi";
import { startOfWeekIso } from "../src/lib/date";
import {
  CHEAPER_SPAGHETTI,
  OTHER_MILK,
  SALMON,
  butterLine,
  milkLine,
  reviewRun,
  run,
  salmonLine,
  spaghettiLine,
} from "./fixtures/cartRuns";

vi.mock("../src/lib/cartRunsApi", () => ({
  getCurrentCartRun: vi.fn(),
  getCartRun: vi.fn(),
  buildCartRun: vi.fn(),
  updateCartLine: vi.fn(),
  searchCartLine: vi.fn(),
  discardCartRun: vi.fn(),
  sendCartRun: vi.fn(),
  markCartRunDone: vi.fn(),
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
    sendEnabled: false,
    onTasksCompleted: vi.fn(),
    onError: vi.fn(),
    onOpenPreferences: vi.fn(),
    pageTitle: () => document.getElementById("title"),
    ...overrides,
  };
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(
    <LiveAnnouncer>
      <h2 id="title" tabIndex={-1}>
        Kroger cart
      </h2>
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

type LineAnswer = Awaited<ReturnType<typeof api.updateCartLine>>;

/** Holds each line action's answer until the test gives it, in the order they were sent. */
function heldAnswers() {
  const sent: { resolve: (answer: LineAnswer) => void; reject: (error: unknown) => void }[] = [];
  api.updateCartLine.mockImplementation(
    () => new Promise<LineAnswer>((resolve, reject) => sent.push({ resolve, reject })),
  );
  return {
    answer: (index: number, line: LineAnswer["line"]) =>
      act(async () => {
        sent[index].resolve({ line, estimatedTotal: 0 });
        await Promise.resolve();
      }),
    refuse: (index: number, error: unknown) =>
      act(async () => {
        sent[index].reject(error);
        await Promise.resolve();
      }),
  };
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
    expect(screen.getByText("Sending to your Kroger cart isn't set up yet.")).toBeInTheDocument();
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
              estimatedTotal: 19.34,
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
    await expectAnnounced("Butter: 3. Estimated total $19.34.");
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

  it("sends a stepper press made while another action on the line was out", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const actions = heldAnswers();
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Looks right: Butter" }));
    await user.click(screen.getByRole("button", { name: "More packages of Butter" }));
    expect(api.updateCartLine).toHaveBeenCalledTimes(1);

    await actions.answer(0, { ...butterLine, reviewed: true });
    expect(api.updateCartLine).toHaveBeenCalledTimes(2);
    expect(api.updateCartLine).toHaveBeenLastCalledWith(reviewRun().id, "butter", { packageCount: 2 });
    // Its answer lands while the line folds: the fold goes on.
    await actions.answer(1, { ...butterLine, reviewed: true, packageCount: 2, countSetByUser: true });
    await expectAnnounced("Butter: 2. Estimated total $15.05.");
    await act(() => vi.advanceTimersByTimeAsync(CART_ROW_LEAVE_MS));
    expect(within(group(/^In your cart/)).getByRole("heading", { name: "Butter" })).toBeInTheDocument();
    expect(row("Butter")).toHaveTextContent("2×");
  });

  it("drops a stepper press when the answer it waited for changed the product it counted", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const actions = heldAnswers();
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "Swap Milk" }));
    await user.click(screen.getByRole("button", { name: "Choose Simple Truth Organic® Whole Milk, 1/2 gal" }));
    await user.click(screen.getByRole("button", { name: "More packages of Milk" }));
    await actions.answer(0, { ...milkLine, selectedUpc: OTHER_MILK.upc, chosenBy: "swap", reviewed: true });
    expect(api.updateCartLine).toHaveBeenCalledTimes(1);
    expect(row("Milk")).toHaveTextContent("1×");
  });

  it("a held line doesn't fold while a stepper press is out, and waits again after its answer", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const actions = heldAnswers();
    renderView();
    const more = await screen.findByRole("button", { name: "More packages of Butter" });
    more.focus();
    fireEvent.click(more);
    await actions.answer(0, { ...butterLine, packageCount: 2, reviewed: true });
    await act(() => vi.advanceTimersByTimeAsync(CART_FOUND_MS - 500));
    fireEvent.click(more);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(row("Butter")).not.toHaveClass("leaving");
    expect(more).toHaveFocus();

    // Refused, it still leaves in the end.
    await actions.refuse(1, new Error("Server is down"));
    expect(row("Butter")).toHaveTextContent("2×");
    await act(() => vi.advanceTimersByTimeAsync(CART_FOUND_MS + CART_ROW_LEAVE_MS));
    expect(within(group(/^In your cart/)).getByRole("heading", { name: "Butter" })).toBeInTheDocument();
  });

  it("a held line folding away off screen moves focus on, and leaves the page where it is", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const actions = heldAnswers();
    renderView();
    const more = await screen.findByRole("button", { name: "More packages of Butter" });
    more.focus();
    fireEvent.click(more);
    await actions.answer(0, { ...butterLine, packageCount: 2, reviewed: true });
    // Scrolled away: every line is above the window.
    const above = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue(DOMRect.fromRect({ y: -500, width: 100, height: 40 }));
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      await act(() => vi.advanceTimersByTimeAsync(CART_FOUND_MS));
      expect(row("Butter")).toHaveClass("leaving");
      expect(within(row("Salmon fillet")).getByRole("button", { name: "Skip Salmon fillet" })).toHaveFocus();
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      above.mockRestore();
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("Keep usual on a line that still needs a look: the offer goes, and focus goes to the line's other question", async () => {
    const both = {
      ...spaghettiLine,
      status: "needsReview",
      reviewReason: "noAmount",
    };
    api.getCurrentCartRun.mockResolvedValue(reviewRun({ lines: [both, milkLine] }));
    api.updateCartLine.mockResolvedValue({ line: { ...both, offer: null }, estimatedTotal: 3.49 });
    const { user } = renderView();
    expect(await screen.findByText(new RegExp(CHEAPER_SPAGHETTI.description))).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Keep usual: Spaghetti" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Keep usual: Spaghetti" })).toBeNull());
    expect(within(group(/^Needs a look/)).getByRole("heading", { name: "Spaghetti" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Looks right: Spaghetti" })).toHaveFocus();
  });

  it("Buy elsewhere while the line's search is still out says so, and stays open", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    api.searchCartLine.mockReturnValue(new Promise(() => undefined));
    const { user, props } = renderView();
    await user.click(await screen.findByRole("button", { name: "Search again" }));
    await user.click(screen.getByRole("button", { name: "Change Salmon fillet" }));
    await user.click(screen.getByRole("button", { name: "Buy elsewhere: Salmon fillet" }));
    const dialog = screen.getByRole("dialog", { name: "Buy Salmon fillet elsewhere" });
    await user.type(within(dialog).getByRole("combobox", { name: "Store" }), "Corner Market");
    await user.click(within(dialog).getByRole("button", { name: "Buy elsewhere" }));
    expect(
      await within(dialog).findByText("This item is still being updated. Try again in a moment."),
    ).toBeInTheDocument();
    expect(api.updateCartLine).not.toHaveBeenCalled();
    expect(props.onItemStoresChanged).not.toHaveBeenCalled();
  });

  it("a Swap choice while the line's last change is still out says so, and stays open", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const actions = heldAnswers();
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "More packages of Milk" }));
    await user.click(screen.getByRole("button", { name: "Swap Milk" }));
    const dialog = screen.getByRole("dialog", { name: "Swap Milk" });
    const choose = within(dialog).getByRole("button", { name: "Choose Simple Truth Organic® Whole Milk, 1/2 gal" });
    await user.click(choose);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("This item is still being updated.");
    expect(api.updateCartLine).toHaveBeenCalledTimes(1);

    await actions.answer(0, { ...milkLine, packageCount: 2, countSetByUser: true, reviewed: true });
    await user.click(choose);
    expect(api.updateCartLine).toHaveBeenLastCalledWith(reviewRun().id, "milk", { choose: { upc: OTHER_MILK.upc } });
    expect(screen.queryByRole("dialog", { name: "Swap Milk" })).toBeNull();
  });

  it("a Buy elsewhere saved, but refused because the cart is rebuilding, still reloads the item's store", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const saved = "Your choice was saved, and your cart is being rebuilt with it.";
    api.updateCartLine.mockRejectedValue(new ApiError(409, saved));
    const { user, props } = renderView();
    await user.click(await screen.findByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "Buy elsewhere: Milk" }));
    const dialog = screen.getByRole("dialog", { name: "Buy Milk elsewhere" });
    await user.type(within(dialog).getByRole("combobox", { name: "Store" }), "Corner Market");
    await user.click(within(dialog).getByRole("button", { name: "Buy elsewhere" }));
    expect(await within(dialog).findByText(saved)).toBeInTheDocument();
    expect(props.onItemStoresChanged).toHaveBeenCalledOnce();
  });

  it("a slow Buy elsewhere closes only its own dialog, and leaves another line's form alone", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const actions = heldAnswers();
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "Buy elsewhere: Milk" }));
    await user.type(screen.getByRole("combobox", { name: "Store" }), "Corner Market{Enter}");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Buy elsewhere: Butter" }));
    const dialog = screen.getByRole("dialog", { name: "Buy Butter elsewhere" });
    expect(within(dialog).getByRole("button", { name: "Buy elsewhere" })).not.toHaveAttribute("aria-disabled");
    await actions.answer(0, { ...milkLine, status: "skipped", skipReason: "elsewhere" });
    await expectAnnounced("Buying Milk at Corner Market.");
    expect(screen.getByRole("dialog", { name: "Buy Butter elsewhere" })).toBe(dialog);
  });

  it("focus goes to the page title when Rebuild, Build or Discard takes its button away", async () => {
    api.getCurrentCartRun.mockResolvedValue(reviewRun({ stale: true }));
    api.buildCartRun.mockResolvedValue(reviewRun({ status: "building" }));
    api.getCartRun.mockResolvedValue(reviewRun());
    let discarded!: () => void;
    api.discardCartRun.mockReturnValue(new Promise((resolve) => (discarded = resolve)));
    const { user } = renderView();
    const title = screen.getByRole("heading", { level: 2, name: "Kroger cart" });
    await user.click(await screen.findByRole("button", { name: "Rebuild" }));
    expect(await screen.findByText("Rebuilding your cart… Your choices carry over.")).toBeInTheDocument();
    expect(title).toHaveFocus();

    await act(() => vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS));
    await user.click(await screen.findByRole("button", { name: "Discard cart" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard cart" }));
    // jsdom's dialog doesn't give focus back to the button that opened it, as a browser does.
    screen.getByRole("button", { name: "Discard cart" }).focus();
    api.getCurrentCartRun.mockResolvedValue(null);
    discarded();
    const again = await screen.findByRole("button", { name: "Build Kroger cart" });
    expect(title).toHaveFocus();

    api.buildCartRun.mockResolvedValue(run({ status: "building", lines: [] }));
    await user.click(again);
    expect(await screen.findByText(/Building your cart…/)).toBeInTheDocument();
    expect(title).toHaveFocus();
  });

  it("opened by Build Kroger cart while a cart is building, keeps that build's Include items you buy elsewhere", async () => {
    const building = reviewRun({ status: "building", includeOtherStores: true });
    api.getCurrentCartRun.mockResolvedValue(building);
    api.buildCartRun.mockResolvedValue(building);
    renderView({ buildOnOpen: true });
    await waitFor(() => expect(api.buildCartRun).toHaveBeenCalledWith("2026-12-21", true));
  });

  it("opened by Build Kroger cart, waits for a first answer that failed before it builds", async () => {
    api.getCurrentCartRun.mockRejectedValueOnce(new Error("Server is down"));
    const { user, props } = renderView({ buildOnOpen: true });
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(api.buildCartRun).not.toHaveBeenCalled();
    expect(props.onBuildTaken).not.toHaveBeenCalled();

    api.getCurrentCartRun.mockResolvedValue(reviewRun({ includeOtherStores: true }));
    api.buildCartRun.mockResolvedValue(reviewRun({ status: "building", includeOtherStores: true }));
    await user.click(again);
    await waitFor(() => expect(api.buildCartRun).toHaveBeenCalledWith("2026-12-21", true));
    expect(screen.getByRole("heading", { level: 2, name: "Kroger cart" })).toHaveFocus();
  });

  it("builds for this week when Meal planning's week is empty", async () => {
    api.getCurrentCartRun.mockResolvedValue(null);
    api.buildCartRun.mockResolvedValue(run({ status: "building", lines: [] }));
    const { user } = renderView({ weekOf: "" });
    await user.click(await screen.findByRole("button", { name: "Build Kroger cart" }));
    expect(api.buildCartRun).toHaveBeenCalledWith(startOfWeekIso(), false);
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
