import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { CartLine } from "@todo-app/shared/cart-runs";

import type { LineHandlers, LineProgress } from "../src/components/CartLineParts";
import { CartRow } from "../src/components/CartRow";
import {
  BUTTER,
  SALMON,
  butterLine,
  addedSpaghetti,
  cand,
  garlicLine,
  line,
  milkLine,
  salmonLine,
  spaghettiLine,
  yogurtLine,
} from "./fixtures/cartRuns";

function handlers(): LineHandlers {
  return {
    onCount: vi.fn(),
    onSwap: vi.fn(),
    onSkip: vi.fn(),
    onHaveIt: vi.fn(),
    onElsewhere: vi.fn(),
    onUnskip: vi.fn(),
    onKeepUsual: vi.fn(),
    onTakeOffer: vi.fn(),
    onRate: vi.fn(),
    onConfirm: vi.fn(),
    onSearch: vi.fn(),
  };
}

function renderRow(
  shown: CartLine,
  {
    progress,
    readOnly,
    canWrite = true,
    storeOf = () => null,
  }: { progress?: LineProgress; readOnly?: boolean; canWrite?: boolean; storeOf?: (key: string) => string | null } = {},
) {
  const on = handlers();
  render(
    <ul>
      <CartRow
        line={shown}
        canWrite={canWrite}
        handlers={on}
        storeOf={storeOf}
        progress={progress}
        readOnly={readOnly}
      />
    </ul>,
  );
  return { on, row: screen.getByRole("listitem"), user: userEvent.setup() };
}

describe("CartRow", () => {
  it("shows a ready line as Kroger lists it: description, brand and size, price, its count and cost", async () => {
    const { row, user, on } = renderRow(milkLine);
    expect(row).toHaveTextContent("Milk");
    expect(row).toHaveTextContent("Need 1 gal");
    expect(row).toHaveTextContent("Kroger® 2% Reduced Fat Milk");
    expect(row).toHaveTextContent("Kroger · 1 gal · $3.49");
    expect(row).toHaveTextContent("1×");
    expect(row).toHaveTextContent("$3.49");
    // Nothing to answer: the actions are under Change.
    expect(within(row).queryByRole("button", { name: "Skip Milk" })).toBeNull();
    const change = within(row).getByRole("button", { name: "Change Milk" });
    expect(change).toHaveAttribute("aria-expanded", "false");
    await user.click(change);
    expect(within(row).getByRole("button", { name: "Close Milk" })).toHaveAttribute("aria-expanded", "true");
    for (const name of ["Swap Milk", "Skip Milk", "Have it: skip Milk", "Buy elsewhere: Milk"]) {
      expect(within(row).getByRole("button", { name })).toBeEnabled();
    }
    await user.click(within(row).getByRole("button", { name: "Have it: skip Milk" }));
    expect(on.onHaveIt).toHaveBeenCalledWith(milkLine);
  });

  it("a line that needs a look says why, with Looks right and Skip, and opens on the stepper when it's a count", async () => {
    const { row, user, on } = renderRow(butterLine);
    expect(row).toHaveTextContent("How many? The amount wasn't clear.");
    await user.click(within(row).getByRole("button", { name: "Looks right: Butter" }));
    expect(on.onConfirm).toHaveBeenCalledWith(butterLine);
    await user.click(within(row).getByRole("button", { name: "Skip Butter" }));
    expect(on.onSkip).toHaveBeenCalledWith(butterLine);
    // Open from the start, without a second Skip.
    expect(within(row).getByRole("group", { name: "How many packages of Butter" })).toBeInTheDocument();
    expect(within(row).getAllByRole("button", { name: "Skip Butter" })).toHaveLength(1);
  });

  it("the stepper is aria-disabled at 1 and at 24, ignores the press, and keeps focus", async () => {
    const { row, user, on } = renderRow(butterLine);
    const fewer = within(row).getByRole("button", { name: "Fewer packages of Butter" });
    expect(fewer).toHaveAttribute("aria-disabled", "true");
    await user.click(fewer);
    expect(on.onCount).not.toHaveBeenCalled();
    expect(fewer).toHaveFocus();
    await user.click(within(row).getByRole("button", { name: "More packages of Butter" }));
    expect(on.onCount).toHaveBeenCalledWith(butterLine, 2);
  });

  it("at 24, More is aria-disabled", () => {
    const { row } = renderRow({ ...butterLine, packageCount: 24, reviewReason: "capped" });
    expect(within(row).getByRole("button", { name: "More packages of Butter" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("counts pounds for a product sold by weight", () => {
    const { row } = renderRow(
      line({ id: "s", title: "Salmon", candidates: [SALMON], status: "needsReview", reviewReason: "largeSurplus" }),
    );
    expect(row).toHaveTextContent("1 lb");
    expect(row).toHaveTextContent("$8.99/lb");
    expect(within(row).getByRole("group", { name: "How many pounds of Salmon" })).toBeInTheDocument();
  });

  it("a line Kroger didn't answer searches its own term again", async () => {
    const { row, user, on } = renderRow(salmonLine);
    expect(row).toHaveTextContent("No product chosen");
    expect(within(row).getByRole("textbox", { name: "Search Kroger for Salmon fillet" })).toHaveValue("salmon fillet");
    await user.click(within(row).getByRole("button", { name: "Search again" }));
    expect(on.onSearch).toHaveBeenCalledWith(salmonLine, "salmon fillet");
  });

  it("searches again with the item's own term, not the title's plural, which the server takes as the user's words", () => {
    const thighs = { ...salmonLine, title: "Chicken thighs", itemKey: "chicken thigh" };
    const { row } = renderRow(thighs);
    expect(within(row).getByRole("textbox")).toHaveValue("chicken thigh");
  });

  it("keeps a title with no term of its own to what a search takes", () => {
    const { row } = renderRow({ ...salmonLine, title: "a".repeat(200), itemKey: "a".repeat(200) });
    expect(within(row).getByRole("textbox")).toHaveValue("a".repeat(127));
  });

  it("asks for 3 letters before searching", async () => {
    const { row, user, on } = renderRow({ ...salmonLine, reviewReason: "noMatch" });
    await user.type(within(row).getByRole("textbox"), "ab");
    await user.click(within(row).getByRole("button", { name: "Search" }));
    expect(on.onSearch).not.toHaveBeenCalled();
    expect(within(row).getByRole("textbox")).toHaveAccessibleDescription("Type at least 3 letters.");
  });

  it("while a search is out, the button waits (aria-disabled, so focus stays) and the field is read-only", () => {
    const { row } = renderRow(salmonLine, { progress: { phase: "searching", term: "salmon fillet" } });
    expect(within(row).getByRole("button", { name: "Searching…" })).toHaveAttribute("aria-disabled", "true");
    expect(within(row).getByRole("textbox")).toHaveAttribute("readonly");
    expect(within(row).getByRole("textbox")).toHaveAccessibleDescription("Searching Kroger for “salmon fillet”…");
  });

  it("marks a found product with a check, before the line folds away", () => {
    const { row } = renderRow(milkLine, {
      progress: { phase: "found", text: "Found it. Kroger® Milk is in your cart." },
    });
    expect(row).toHaveTextContent("Found it. Kroger® Milk is in your cart.");
    expect(row).not.toHaveAttribute("inert");
  });

  it("a line folding away is inert", () => {
    const { row } = renderRow(milkLine, { progress: { phase: "leaving", text: null } });
    expect(row).toHaveClass("leaving");
    expect(row).toHaveAttribute("inert");
  });

  it("a line that stops folding away gets its own height back", () => {
    const on = handlers();
    const rowWith = (progress?: LineProgress) => (
      <ul>
        <CartRow line={milkLine} canWrite handlers={on} storeOf={() => null} progress={progress} />
      </ul>
    );
    const { rerender } = render(rowWith({ phase: "leaving", text: null }));
    expect(screen.getByRole("listitem").style.height).toBe("0px");
    rerender(rowWith());
    expect(screen.getByRole("listitem").style.height).toBe("");
  });

  it("a cheaper option: Keep usual or Switch this time", async () => {
    const { row, user, on } = renderRow(spaghettiLine);
    expect(row).toHaveTextContent("Pasta Nonna Spaghetti is $0.98 cheaper this week (on sale).");
    await user.click(within(row).getByRole("button", { name: "Switch this time: Spaghetti" }));
    expect(on.onTakeOffer).toHaveBeenCalledWith(spaghettiLine);
    await user.click(within(row).getByRole("button", { name: "Keep usual: Spaghetti" }));
    expect(on.onKeepUsual).toHaveBeenCalledWith(spaghettiLine);
  });

  it("a product to rate, and a brand to confirm, each with Yes and No", async () => {
    const tried = cand({ brand: "Valuemax", description: "Valuemax Butter", approval: "tried" });
    const rated = {
      ...butterLine,
      status: "matched",
      reviewReason: null,
      rate: { upc: tried.upc, brand: "Valuemax", description: "Valuemax Butter" },
      candidates: [BUTTER, tried],
    };
    const { row, user, on } = renderRow(rated);
    expect(row).toHaveTextContent("You tried Valuemax Butter last time. Keep it?");
    await user.click(within(row).getByRole("button", { name: "No, don't pick Valuemax Butter for my cart" }));
    expect(on.onRate).toHaveBeenCalledWith(rated, tried.upc, "down");
  });

  it("asks whether a brand's product is the usual one", async () => {
    const brand = { ...butterLine, status: "matched", reviewReason: null, pick: "confirmBrand" };
    const { row, user, on } = renderRow(brand);
    expect(row).toHaveTextContent("Is this your usual Meadowbrook?");
    await user.click(within(row).getByRole("button", { name: "Yes, pick Meadowbrook Salted Butter for my cart" }));
    expect(on.onRate).toHaveBeenCalledWith(brand, BUTTER.upc, "up");
  });

  it("doesn't ask whether a product the user swapped to is their usual", () => {
    const swapped = { ...butterLine, reviewReason: "largeSurplus", pick: "confirmBrand", chosenBy: "swap" };
    const { row } = renderRow(swapped);
    expect(within(row).getByRole("button", { name: "Looks right: Butter" })).toBeInTheDocument();
    expect(row).not.toHaveTextContent("Is this your usual");
  });

  it("a skipped line says why, or nothing for a plain Skip, with Add back", async () => {
    const { row, user, on } = renderRow(garlicLine);
    expect(row).toHaveTextContent("You have it");
    await user.click(within(row).getByRole("button", { name: "Add back Garlic powder" }));
    expect(on.onUnskip).toHaveBeenCalledWith(garlicLine);
  });

  it("says nothing beside a plain skip, and where an item bought elsewhere is bought", () => {
    renderRow({ ...garlicLine, skipReason: "noReason" });
    expect(screen.getByRole("listitem")).toHaveTextContent(/^Garlic powderAdd back/);
  });

  it("names the store an item is bought at", () => {
    renderRow({ ...garlicLine, skipReason: "elsewhere" }, { storeOf: () => "Corner Market" });
    expect(screen.getByRole("listitem")).toHaveTextContent("Buying it at Corner Market");
  });

  it("a line whose task is done says so, with nothing to press", () => {
    const { row } = renderRow(yogurtLine);
    expect(row).toHaveTextContent("Done");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("notes a product picked this time though turned down", () => {
    const picked = cand({ description: "Valuemax Butter", approval: "rejected" });
    const { row } = renderRow(line({ id: "b", title: "Butter", candidates: [picked], chosenBy: "swap" }));
    expect(row).toHaveTextContent("You turned this down. Picked this time");
  });

  it("while rebuilding, a line shows with nothing to change", () => {
    const { row } = renderRow(butterLine, { readOnly: true });
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("offline, every write is disabled; Change still opens and closes", async () => {
    const { row, user } = renderRow(butterLine, { canWrite: false });
    for (const name of ["Looks right: Butter", "Skip Butter", "More packages of Butter", "Have it: skip Butter"]) {
      expect(within(row).getByRole("button", { name })).toBeDisabled();
    }
    await user.click(within(row).getByRole("button", { name: "Close Butter" }));
    expect(within(row).getByRole("button", { name: "Change Butter" })).toBeEnabled();
  });

  it("a sent line shows its result where the count was, and the count beside the price, done or not", () => {
    render(
      <ul>
        <CartRow
          line={{ ...addedSpaghetti, taskActive: false }}
          canWrite={false}
          handlers={handlers()}
          storeOf={() => null}
          readOnly
          result="added"
        />
      </ul>,
    );
    const row = screen.getByRole("listitem");
    expect(within(row).getByText("Added")).toBeInTheDocument();
    expect(within(row).getByText("Golden Field · 16 oz · $1.49 · 2 packages")).toBeInTheDocument();
    expect(within(row).getByText("$2.98")).toBeInTheDocument();
    expect(within(row).queryByText("Done")).not.toBeInTheDocument();
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  });

  it("a sent line's weight shows beside the price, unless it only repeats the size", () => {
    const salmon = (packageCount: number) => (
      <ul>
        <CartRow
          line={{ ...addedSpaghetti, selected: SALMON, selectedUpc: SALMON.upc, packageCount }}
          canWrite={false}
          handlers={handlers()}
          storeOf={() => null}
          readOnly
          result="added"
        />
      </ul>
    );
    const { rerender } = render(salmon(1));
    expect(screen.getByText("Harbor Catch · 1 lb · $8.99/lb")).toBeInTheDocument();
    rerender(salmon(3));
    expect(screen.getByText("Harbor Catch · 1 lb · $8.99/lb · 3 lb")).toBeInTheDocument();
  });
});
