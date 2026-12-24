/** Sending from the Kroger cart view (Phase 7 T7): connecting, what's asked first, and what each outcome offers. */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CartRun } from "@todo-app/shared/cart-runs";

import KrogerCartView from "../src/components/KrogerCartView";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { CART_POLL_INTERVAL_MS, MARK_DONE_LOST_MESSAGE, SEND_LOST_MESSAGE } from "../src/hooks/useCartRun";
import { ApiError, OfflineError } from "../src/lib/api";
import * as cartRunsApi from "../src/lib/cartRunsApi";
import * as connectionApi from "../src/lib/krogerConnectionApi";
import {
  addedMilk,
  addedSpaghetti,
  butterLine,
  garlicLine,
  milkLine,
  refusedSoda,
  reviewRun,
  run,
  sentLine,
  sentRun,
  spaghettiLine,
  unconfirmedCrackers,
  unsentButter,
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
vi.mock("../src/lib/krogerConnectionApi", () => ({
  getKrogerConnection: vi.fn(),
  getKrogerSignIn: vi.fn(),
  leaveForKroger: vi.fn(),
  disconnectKroger: vi.fn(),
}));
const api = vi.mocked(cartRunsApi);
const kroger = vi.mocked(connectionApi);

const SIGN_IN = "https://kroger.example.com/authorize?state=fake";
const LINKED = { status: "linked", linkedAt: "2026-12-16T12:00:00.000Z" };
/** Two lines, both ready. */
const readyRun = (overrides: Partial<CartRun> = {}) =>
  run({ lines: [milkLine, { ...spaghettiLine, offer: null }], estimatedTotal: 6.47, ...overrides });

function renderView(props: Partial<React.ComponentProps<typeof KrogerCartView>> = {}) {
  const on = { onError: vi.fn(), onTasksCompleted: vi.fn(), onItemStoresChanged: vi.fn(), onBuildTaken: vi.fn() };
  const page = (open: boolean) => (
    <LiveAnnouncer>
      <h2 id="title" tabIndex={-1}>
        Kroger cart
      </h2>
      {open ? (
        <KrogerCartView
          weekOf="2026-12-21"
          buildOnOpen={false}
          storeOf={() => null}
          stores={[]}
          sendEnabled
          onOpenPreferences={vi.fn()}
          pageTitle={() => document.getElementById("title")}
          {...on}
          {...props}
        />
      ) : null}
    </LiveAnnouncer>
  );
  const { rerender } = render(page(true));
  return {
    ...on,
    user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }),
    /** To another view: only this one goes. */
    leave: () => rerender(page(false)),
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

const connectionDropped = () => new OfflineError(undefined, { cause: new TypeError("Failed to fetch") });

const title = () => screen.getByRole("heading", { name: "Kroger cart" });
const sentWith = (call: number) => {
  const { requestId: _requestId, ...choices } = api.sendCartRun.mock.calls[call][1];
  return choices;
};

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

/** The send button, once the account is known. */
async function sendButton(name: string | RegExp = /^Send to Kroger cart/) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).not.toHaveAttribute("aria-disabled"));
  return button;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  kroger.getKrogerConnection.mockResolvedValue(LINKED);
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(window, "matchMedia");
});

describe("KrogerCartView: Send", () => {
  it("everything ready: sends at once, then says how it went, with focus on the title", async () => {
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    api.sendCartRun.mockResolvedValue(
      sentRun({ status: "sending", lines: [addedMilk, { ...addedSpaghetti, sendResult: "queued" }] }),
    );
    api.getCartRun.mockResolvedValue(sentRun({ lines: [addedMilk, addedSpaghetti, refusedSoda] }));
    const { user, onError } = renderView();
    await user.click(await sendButton("Send to Kroger cart (2 items)"));

    expect(await screen.findByRole("heading", { name: "Adding to your Kroger cart…" })).toBeInTheDocument();
    expect(sentWith(0)).toEqual({});
    expect(screen.getByText("Added 1 of 2.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Adding 1" })).getByText("Waiting")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Build a new cart" })).not.toBeInTheDocument();
    expect(title()).toHaveFocus();
    expect(onError).toHaveBeenLastCalledWith(null);
    await expectAnnounced("Adding to your Kroger cart…");

    await vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS);
    expect(await screen.findByRole("heading", { name: "Added 2 items to your Kroger cart" })).toBeInTheDocument();
    await expectAnnounced("Added 2 items to your Kroger cart. Kroger didn't accept 1 item.");
    expect(screen.getByRole("region", { name: "Kroger didn't accept 1" })).toHaveTextContent("Not accepted");
    expect(title()).toHaveFocus();
  });

  it("asks about items that need a look, and about ones sent before only once the server says these were", async () => {
    // Both were sent before, or only the butter that stays behind: the run can't say which.
    api.getCurrentCartRun.mockResolvedValue(
      run({ lines: [milkLine, butterLine], sentBefore: { count: 2, lastSentAt: "2026-12-20T17:00:00.000Z" } }),
    );
    const { user } = renderView();
    const send = await sendButton("Send to Kroger cart (1 item)");
    await user.click(send);
    const dialog = screen.getByRole("dialog", { name: "Send 1 item to your Kroger cart?" });
    // Its description, so a screen reader reads it as the dialog opens on Cancel.
    expect(dialog).toHaveAccessibleDescription(
      "1 item needs a look and won't be sent. To send it too, go back and look at it first.",
    );
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.sendCartRun).not.toHaveBeenCalled();

    const refusal = { message: "1 of these was sent lately.", code: "sentBefore", count: 1 };
    api.sendCartRun.mockRejectedValueOnce(new ApiError(409, refusal.message, refusal));
    await user.click(send);
    await user.click(screen.getByRole("button", { name: "Send 1 item" }));
    // Not confirmed, so the server still checks.
    expect(sentWith(0)).toEqual({});
    // The run's date may be the butter's, so it isn't given as the milk's.
    const before = await screen.findByText("You sent 1 of these in the last two weeks.");
    expect(before.closest("dialog")).not.toHaveTextContent("a look");

    api.sendCartRun.mockResolvedValue(sentRun({ status: "sending" }));
    await user.click(screen.getByRole("button", { name: "Send 1 item" }));
    expect(sentWith(1)).toEqual({ sentBefore: true });
  });

  it("says how many were sent before when every line is going", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      readyRun({ sentBefore: { count: 2, lastSentAt: "2026-12-20T17:00:00.000Z" } }),
    );
    const { user } = renderView();
    await user.click(await sendButton());
    expect(screen.getByRole("dialog")).toHaveTextContent("You sent 2 of these on Sunday, Dec 20.");
  });

  it("with some skipped and nothing else to ask, lets the server say whether any were sent before", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      run({ lines: [milkLine, garlicLine], sentBefore: { count: 1, lastSentAt: "2026-12-20T17:00:00.000Z" } }),
    );
    const refusal = { message: "1 of these was sent lately.", code: "sentBefore", count: 1 };
    api.sendCartRun.mockRejectedValueOnce(new ApiError(409, refusal.message, refusal));
    const { user } = renderView();
    await user.click(await sendButton());
    const dialog = await screen.findByRole("dialog", { name: "Send 1 item to your Kroger cart?" });
    expect(dialog).toHaveTextContent("You sent 1 of these on Sunday, Dec 20.");
    expect(dialog).not.toHaveTextContent("a look");

    api.sendCartRun.mockResolvedValue(sentRun({ status: "sending" }));
    await user.click(within(dialog).getByRole("button", { name: "Send 1 item" }));
    expect(sentWith(1)).toEqual({ sentBefore: true });
  });

  it("nothing ready: Send says so and ignores the press", async () => {
    api.getCurrentCartRun.mockResolvedValue(run({ lines: [butterLine] }));
    const { user } = renderView();
    const send = await screen.findByRole("button", { name: "Send to Kroger cart (0 items)" });
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(send).toHaveAccessibleDescription("Nothing is ready to send yet.");
    await user.click(send);
    expect(api.sendCartRun).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([
    ["Rebuild", () => screen.getByRole("button", { name: "Rebuild" })],
    ["the include switch", () => screen.getByRole("checkbox", { name: "Include items you buy elsewhere" })],
  ])("waits while a build that %s asked for is starting, which takes no second press", async (_what, control) => {
    api.getCurrentCartRun.mockResolvedValue(readyRun({ stale: true }));
    const answer = deferred<CartRun>();
    api.buildCartRun.mockReturnValue(answer.promise);
    const { user } = renderView();
    const send = await sendButton();
    await user.click(control());
    expect(send).toHaveAttribute("aria-disabled", "true");
    await user.click(send);
    await user.click(screen.getByRole("button", { name: "Rebuild" }));
    expect(api.sendCartRun).not.toHaveBeenCalled();
    expect(api.buildCartRun).toHaveBeenCalledOnce();

    await act(async () => {
      answer.reject(new ApiError(429, "Try again in 12 minutes."));
      await Promise.resolve();
    });
    expect(send).not.toHaveAttribute("aria-disabled");
  });

  it("waits for a line that's still being updated", async () => {
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    api.updateCartLine.mockReturnValue(new Promise(() => undefined));
    const { user } = renderView();
    const send = await sendButton();
    await user.click(screen.getByRole("button", { name: "Change Milk" }));
    await user.click(screen.getByRole("button", { name: "Skip Milk" }));
    await user.click(send);
    expect(screen.getByText("An item is still being updated. Try again in a moment.")).toBeInTheDocument();
    expect(api.sendCartRun).not.toHaveBeenCalled();
  });

  it("a send that doesn't start says why beside the button, which keeps focus", async () => {
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    api.sendCartRun.mockRejectedValue(new ApiError(503, "Chexter is restarting. Try sending your cart again."));
    const { user } = renderView();
    const send = await sendButton();
    await user.click(send);
    const problem = await screen.findByText("Chexter is restarting. Try sending your cart again.");
    expect(problem.closest("[role=alert]")).toBeInTheDocument();
    expect(send).toHaveFocus();
    expect(send).toHaveTextContent("Send to Kroger cart (2 items)");
  });

  it("nothing else changes the cart while a send is starting", async () => {
    api.getCurrentCartRun.mockResolvedValue(readyRun({ stale: true }));
    const answer = deferred<CartRun>();
    api.sendCartRun.mockReturnValue(answer.promise);
    const { user } = renderView();
    const send = await sendButton();
    await user.click(screen.getByRole("button", { name: "Change Milk" }));
    const others = [
      screen.getByRole("button", { name: "Rebuild" }),
      screen.getByRole("checkbox", { name: "Include items you buy elsewhere" }),
      screen.getByRole("button", { name: "Discard cart" }),
      screen.getByRole("button", { name: "Skip Milk" }),
    ];
    others.forEach((control) => expect(control).toBeEnabled());
    await user.click(send);
    expect(send).toHaveTextContent("Sending…");
    others.forEach((control) => expect(control).toBeDisabled());

    await act(async () => {
      answer.reject(new ApiError(429, "Try again in 12 minutes."));
      await Promise.resolve();
    });
    others.forEach((control) => expect(control).toBeEnabled());
  });

  it.each([
    [
      "asks something",
      new ApiError(409, "2 of these items were sent.", { message: "", code: "sentBefore", count: 2 }),
      "Your cart wasn't sent. 2 of these items were sent.",
    ],
    ["is over the limit", new ApiError(429, "Try again in 12 minutes."), "Try again in 12 minutes."],
    ["is lost", connectionDropped(), SEND_LOST_MESSAGE],
  ])("a send whose answer %s once the user has left the view is said in the banner", async (_what, error, words) => {
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    const answer = deferred<CartRun>();
    api.sendCartRun.mockReturnValue(answer.promise);
    const { user, leave, onError } = renderView();
    await user.click(await sendButton());
    leave();
    await act(async () => {
      answer.reject(error);
      await Promise.resolve();
    });
    expect(onError).toHaveBeenLastCalledWith(words);
    await expectAnnounced(words);
  });

  it("sits in the bar at the foot, with the total, where the summary is on top", async () => {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(max-width: 1399px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    renderView();
    const send = await sendButton();
    // One button, whichever place it's in.
    expect(screen.getAllByRole("button", { name: /^Send/ })).toHaveLength(1);
    expect(send.closest(".cart-footer")).toHaveTextContent("$6.47 estimated · 2 items");
    expect(send.closest("aside")).toBeNull();
  });

  it("scrolls to a focused control below the window, when the bar isn't stuck there but further down", async () => {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === "(max-width: 1399px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    api.getCurrentCartRun.mockResolvedValue(run({ lines: [butterLine, milkLine] }));
    api.updateCartLine.mockResolvedValue({
      line: { ...butterLine, status: "skipped", skipReason: "noReason" },
      estimatedTotal: 3.49,
    });
    const { user } = renderView();
    await sendButton();
    // As with the update banner in the bar's place: the bar comes after the lines, and the page scrolls to it.
    const boxes = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const y = this.classList.contains("cart-footer") ? 3000 : window.innerHeight + 300;
      return DOMRect.fromRect({ y, width: 100, height: 40 });
    });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      await user.click(screen.getByRole("button", { name: "Skip Butter" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Change Milk" })).toHaveFocus());
      expect(scroll).toHaveBeenCalled();
    } finally {
      boxes.mockRestore();
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});

describe("KrogerCartView: the Kroger account", () => {
  it("not connected: connects, to come back to the cart", async () => {
    kroger.getKrogerConnection.mockResolvedValue({ status: "none", linkedAt: null });
    kroger.getKrogerSignIn.mockResolvedValue(SIGN_IN);
    api.getCurrentCartRun.mockResolvedValue(reviewRun());
    const { user } = renderView();
    const connect = await sendButton("Connect Kroger to send");
    expect(connect).toHaveAccessibleDescription("You sign in to Kroger once. Chexter can't check out.");
    await user.click(connect);
    expect(kroger.getKrogerSignIn).toHaveBeenCalledExactlyOnceWith("cart");
    expect(screen.getByRole("button", { name: "Connecting…" })).toHaveFocus();
  });

  it("a refused connect says why beside the button", async () => {
    kroger.getKrogerConnection.mockResolvedValue({ status: "needsRelink", linkedAt: LINKED.linkedAt });
    kroger.getKrogerSignIn.mockRejectedValue(new ApiError(429, "Try again in 5 minutes."));
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    const { user } = renderView();
    await user.click(await sendButton("Reconnect Kroger"));
    expect(await screen.findByText("Try again in 5 minutes.")).toBeInTheDocument();
  });

  it.each([
    ["notLinked", "Connect Kroger to send"],
    ["needsRelink", "Reconnect Kroger"],
  ])("a send refused as %s turns the same button to %s", async (code, label) => {
    // The account couldn't be asked about, so Send is offered and the server answers.
    kroger.getKrogerConnection.mockRejectedValue(new ApiError(500, "Something went wrong"));
    api.getCurrentCartRun.mockResolvedValue(readyRun());
    api.sendCartRun.mockRejectedValue(new ApiError(409, "Sign in to Kroger first.", { message: "", code }));
    const { user } = renderView();
    const send = await sendButton();
    await user.click(send);
    await waitFor(() => expect(send).toHaveTextContent(label));
    expect(send).toHaveFocus();
    expect(screen.getByText("Sign in to Kroger first.")).toBeInTheDocument();
  });
});

describe("KrogerCartView: a sent run", () => {
  it("success: the total, a way to Kroger, and Mark these done", async () => {
    const lines = [addedMilk, addedSpaghetti];
    api.getCurrentCartRun.mockResolvedValue(sentRun({ lines }));
    api.markCartRunDone.mockResolvedValue(2);
    api.getCartRun.mockResolvedValue(sentRun({ lines: lines.map((line) => ({ ...line, taskActive: false })) }));
    const { user, onTasksCompleted } = renderView();
    await screen.findByRole("heading", { name: "Added 2 items to your Kroger cart" });
    expect(
      screen.getByText("Estimated total $6.47. Kroger's total may differ. Digital coupons aren't included."),
    ).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Open Kroger (opens in a new tab)" });
    expect(link).toHaveAttribute("href", "https://www.kroger.com/cart");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");

    await user.click(screen.getByRole("button", { name: "Mark these done" }));
    expect(await screen.findByText("✓ Marked 2 items done on your Groceries list.")).toBeInTheDocument();
    expect(onTasksCompleted).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Mark these done" })).not.toBeInTheDocument();
    expect(title()).toHaveFocus();
    await expectAnnounced("Marked 2 items done on your Groceries list.");
    // The lines sent stay as sent.
    expect(await screen.findByRole("region", { name: "Added 2" })).toHaveTextContent("Milk");
    expect(screen.getByRole("heading", { name: "Added 2 items to your Kroger cart" })).toBeInTheDocument();
  });

  it("builds a new cart from a sent one", async () => {
    api.getCurrentCartRun.mockResolvedValue(sentRun());
    api.buildCartRun.mockResolvedValue(run({ status: "building", lines: [] }));
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Build a new cart" }));
    expect(api.buildCartRun).toHaveBeenCalledWith("2026-12-21", false);
    await expectAnnounced("Building your cart…");
  });

  it("while a new cart is starting to build, a stopped one can't be sent", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      sentRun({ status: "sendStopped", failure: "uncertain", lines: [addedMilk, unconfirmedCrackers, unsentButter] }),
    );
    api.buildCartRun.mockReturnValue(new Promise(() => undefined));
    const { user } = renderView();
    const others = [await sendButton("Send the rest (1)"), await sendButton("Send it again")];
    await user.click(screen.getByRole("button", { name: "Build a new cart" }));
    for (const button of others) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      await user.click(button);
    }
    expect(api.sendCartRun).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opened by Build Kroger cart while a cart is being sent, shows the send and builds nothing", async () => {
    api.getCurrentCartRun.mockResolvedValue(sentRun({ status: "sending", lines: [addedMilk, unsentButter] }));
    const { onBuildTaken } = renderView({ buildOnOpen: true });
    expect(await screen.findByRole("heading", { name: "Adding to your Kroger cart…" })).toBeInTheDocument();
    await expectAnnounced("Your last cart is still being sent to Kroger. You can build a new one once it's done.");
    // Taken, so it doesn't build once the send is done, or on the next visit.
    expect(onBuildTaken).toHaveBeenCalledOnce();
    api.getCartRun.mockResolvedValue(sentRun());
    await vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS);
    await screen.findByRole("heading", { name: "Added 2 items to your Kroger cart" });
    expect(api.buildCartRun).not.toHaveBeenCalled();
  });

  it("a new cart that couldn't be built leads back to the sent one", async () => {
    const stopped = sentRun({ status: "sendStopped", failure: "unavailable", lines: [addedMilk, unsentButter] });
    api.getCurrentCartRun.mockResolvedValue(stopped);
    const next = { id: "507f1f77bcf86cd799439033", lines: [] };
    api.buildCartRun.mockResolvedValue(run({ ...next, status: "building" }));
    api.getCartRun.mockResolvedValue(run({ ...next, status: "failed", failure: "unavailable" }));
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Build a new cart" }));
    await vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS);
    await screen.findByRole("heading", { name: "Your cart couldn't be built" });
    await user.click(screen.getByRole("button", { name: "Back to your last cart" }));
    expect(await sendButton("Send the rest (1)")).toBeInTheDocument();
    expect(title()).toHaveFocus();
  });

  it("discarding a new cart goes back to the sent one, with focus on the title", async () => {
    const lines = [addedMilk, unconfirmedCrackers];
    const stopped = sentRun({ id: "507f1f77bcf86cd799439044", status: "sendStopped", failure: "uncertain", lines });
    api.getCurrentCartRun.mockResolvedValueOnce(readyRun()).mockResolvedValue(stopped);
    const discarded = deferred<void>();
    api.discardCartRun.mockReturnValue(discarded.promise);
    const { user } = renderView();
    await user.click(await screen.findByRole("button", { name: "Discard cart" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard cart" }));
    // jsdom's dialog doesn't give focus back to the button that opened it, as a browser does.
    screen.getByRole("button", { name: "Discard cart" }).focus();
    discarded.resolve();
    expect(await screen.findByRole("heading", { name: "Kroger didn't confirm this item" })).toBeInTheDocument();
    // Not that it's loading, nor how a send of days ago went.
    await expectAnnounced("Cart discarded.");
    expect(title()).toHaveFocus();
  });

  it("unconfirmed items: Send these again asks first, then asks about items sent before too, keeping the first answer", async () => {
    const stopped = sentRun({
      status: "sendStopped",
      failure: "uncertain",
      lines: [addedMilk, unconfirmedCrackers, unsentButter],
    });
    api.getCurrentCartRun.mockResolvedValue(stopped);
    const refusal = { message: "1 of these was sent lately.", code: "sentBefore", count: 1 };
    api.sendCartRun.mockRejectedValueOnce(new ApiError(409, refusal.message, refusal));
    const { user } = renderView();
    await screen.findByRole("heading", { name: "Kroger didn't confirm this item" });
    expect(screen.getByText("Check your Kroger cart before sending it again. 1 item was added.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Check these in your Kroger cart 1" })).toHaveTextContent("Check cart");
    await user.click(await sendButton("Send it again"));
    const again = screen.getByRole("dialog", { name: "Send this item again?" });
    expect(api.sendCartRun).not.toHaveBeenCalled();
    await user.click(within(again).getByRole("button", { name: "Send again" }));
    expect(sentWith(0)).toEqual({ lineIds: ["crackers"], again: true });

    const before = await screen.findByRole("dialog", { name: "Send 1 item to your Kroger cart?" });
    expect(before).toHaveTextContent("You sent 1 of these in the last two weeks.");
    api.sendCartRun.mockResolvedValue(sentRun({ status: "sending" }));
    await user.click(within(before).getByRole("button", { name: "Send 1 item" }));
    expect(sentWith(1)).toEqual({ lineIds: ["crackers"], again: true, sentBefore: true });
  });

  it("Send the rest names no lines", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      sentRun({ status: "sendStopped", failure: "rateLimited", lines: [addedMilk, unsentButter] }),
    );
    api.sendCartRun.mockResolvedValue(sentRun({ status: "sending" }));
    const { user } = renderView();
    await screen.findByRole("heading", { name: "Kroger is busy. Send the rest later." });
    expect(screen.getByText("Added 1 of 2. 1 item wasn't sent.")).toBeInTheDocument();
    await user.click(await sendButton("Send the rest (1)"));
    expect(sentWith(0)).toEqual({});
  });

  it.each([
    [
      "sent",
      { status: "sentToCart", failure: null, lines: [addedMilk, { ...unsentButter, sendResult: "added" }] },
      "Added 2 items to your Kroger cart.",
    ],
    ["stopped again", {}, "Kroger is busy. Send the rest later. Added 1 item."],
  ])(
    "a follow-up whose answer was lost, found %s: says so, in place of the lost connection",
    async (_how, found, words) => {
      const stopped = sentRun({ status: "sendStopped", failure: "rateLimited", lines: [addedMilk, unsentButter] });
      api.getCurrentCartRun.mockResolvedValueOnce(stopped);
      api.sendCartRun.mockRejectedValue(connectionDropped());
      const reload = deferred<CartRun>();
      api.getCurrentCartRun.mockReturnValue(reload.promise);
      const { user } = renderView();
      await user.click(await sendButton("Send the rest (1)"));
      expect(await screen.findByText(SEND_LOST_MESSAGE)).toBeInTheDocument();
      expect(screen.getByTestId("announcer")).not.toHaveTextContent(words);

      await act(async () => {
        reload.resolve({ ...stopped, ...found, sentAt: "2026-12-21T21:30:00.000Z" });
        await Promise.resolve();
      });
      expect(screen.queryByText(SEND_LOST_MESSAGE)).not.toBeInTheDocument();
      await expectAnnounced(words);
    },
  );

  it("a send already settled when its retry is answered is announced as settled, not as starting", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      sentRun({ status: "sendStopped", failure: "rateLimited", lines: [addedMilk, unsentButter] }),
    );
    api.sendCartRun.mockResolvedValue(sentRun({ sentAt: "2026-12-21T21:30:00.000Z" }));
    const { user } = renderView();
    await user.click(await sendButton("Send the rest (1)"));
    await expectAnnounced("Added 2 items to your Kroger cart.");
  });

  it("Mark these done whose answer is lost: says so, and has the lists asked for again", async () => {
    api.getCurrentCartRun.mockResolvedValue(sentRun());
    api.markCartRunDone.mockRejectedValue(connectionDropped());
    api.getCartRun.mockResolvedValue(
      sentRun({ lines: [addedMilk, addedSpaghetti].map((line) => ({ ...line, taskActive: false })) }),
    );
    const { user, onTasksCompleted } = renderView();
    await user.click(await screen.findByRole("button", { name: "Mark these done" }));
    expect(await screen.findByText(MARK_DONE_LOST_MESSAGE)).toBeInTheDocument();
    expect(onTasksCompleted).toHaveBeenCalledOnce();
    // They were: the button goes, and focus with it.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Mark these done" })).not.toBeInTheDocument());
    expect(title()).toHaveFocus();
  });

  it.each([
    ["unavailable", "Kroger isn't answering. Send the rest later."],
    ["interrupted", "Sending stopped before every item was added"],
    // One a newer server added.
    ["somethingNew", "Sending stopped before every item was added"],
  ])("stopped as %s: says so, with Send the rest", async (failure, heading) => {
    api.getCurrentCartRun.mockResolvedValue(sentRun({ status: "sendStopped", failure, lines: [unsentButter] }));
    renderView();
    await screen.findByRole("heading", { name: heading });
    expect(screen.getByText("Nothing was added yet. 1 item wasn't sent.")).toBeInTheDocument();
    expect(await sendButton("Send the rest (1)")).toBeInTheDocument();
    // Nothing to see there yet.
    expect(screen.queryByRole("link", { name: /Open Kroger/ })).not.toBeInTheDocument();
  });

  it("stopped needing a new sign-in: Reconnect until there's one newer than the send, then Send the rest", async () => {
    const stopped = sentRun({ status: "sendStopped", failure: "needsRelink", lines: [addedMilk, unsentButter] });
    api.getCurrentCartRun.mockResolvedValue(stopped);
    // Kroger refused a sign-in that still reads as good.
    const { user } = renderView();
    await screen.findByRole("heading", { name: "Kroger needs you to sign in again" });
    expect(screen.getByText("Added 1 of 2. Reconnect Kroger, then send the rest.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Send the rest/ })).not.toBeInTheDocument();
    kroger.getKrogerSignIn.mockResolvedValue(SIGN_IN);
    await user.click(screen.getByRole("button", { name: "Reconnect Kroger" }));
    expect(kroger.getKrogerSignIn).toHaveBeenCalledWith("cart");
  });

  it("…reconnected since: Send the rest", async () => {
    kroger.getKrogerConnection.mockResolvedValue({ status: "linked", linkedAt: "2026-12-21T21:05:00.000Z" });
    api.getCurrentCartRun.mockResolvedValue(
      sentRun({ status: "sendStopped", failure: "needsRelink", lines: [addedMilk, unsentButter] }),
    );
    renderView();
    expect(await sendButton("Send the rest (1)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reconnect Kroger" })).not.toBeInTheDocument();
  });

  it("a stopped run with nothing left to confirm or send reads as finished", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      sentRun({
        status: "sendStopped",
        failure: "uncertain",
        lines: [addedMilk, { ...unconfirmedCrackers, taskActive: false }, garlicLine],
      }),
    );
    renderView();
    await screen.findByRole("heading", { name: "Added 1 item to your Kroger cart" });
    expect(screen.getByRole("button", { name: "Mark these done" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Done on your list 1" })).toHaveTextContent("Crackers");
    expect(screen.getByRole("region", { name: "Left out 1" })).toHaveTextContent("You have it");
  });

  it("a sent cart stays sent when a task done at the time is reopened: nothing more of it can be sent", async () => {
    api.getCurrentCartRun.mockResolvedValue(sentRun({ lines: [addedMilk, unconfirmedCrackers, unsentButter] }));
    renderView();
    await screen.findByRole("heading", { name: "Added 1 item to your Kroger cart" });
    expect(screen.getByRole("button", { name: "Mark these done" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Send/ })).not.toBeInTheDocument();
    const reopened = screen.getByRole("region", { name: "Still on your Groceries list 2" });
    expect(reopened).toHaveTextContent("This cart is already sent. Build a new one to send these.");
    expect(reopened).toHaveTextContent("Check cart");
    expect(reopened).toHaveTextContent("Not sent");
  });

  it("Kroger took nothing: says so, with nothing to mark done", async () => {
    api.getCurrentCartRun.mockResolvedValue(sentRun({ lines: [refusedSoda], estimatedTotal: 0 }));
    renderView();
    await screen.findByRole("heading", { name: "Kroger didn't accept this item" });
    expect(screen.queryByText(/Estimated total/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark these done" })).not.toBeInTheDocument();
  });

  it("with the cart sign-in off on the server, a sent run offers nothing that sends", async () => {
    api.getCurrentCartRun.mockResolvedValue(
      sentRun({
        status: "sendStopped",
        failure: "uncertain",
        lines: [unconfirmedCrackers, sentLine({ id: "rice", title: "Rice" })],
      }),
    );
    renderView({ sendEnabled: false });
    await screen.findByRole("heading", { name: "Kroger didn't confirm this item" });
    expect(screen.queryByRole("button", { name: /Send|onnect/ })).not.toBeInTheDocument();
    expect(kroger.getKrogerConnection).not.toHaveBeenCalled();
  });
});
