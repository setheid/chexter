import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KrogerAccountSection } from "../src/components/KrogerAccountSection";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { CONNECT_WAIT_MS } from "../src/hooks/useKrogerConnection";
import { ApiError } from "../src/lib/api";
import * as connectionApi from "../src/lib/krogerConnectionApi";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/krogerConnectionApi", () => ({
  getKrogerConnection: vi.fn(),
  getKrogerSignIn: vi.fn(),
  leaveForKroger: vi.fn(),
  disconnectKroger: vi.fn(),
}));
const api = vi.mocked(connectionApi);

const LINKED_AT = `${new Date().getFullYear()}-06-16T12:00:00.000Z`;
const linked = { status: "linked", linkedAt: LINKED_AT };
const none = { status: "none", linkedAt: null };
const SIGN_IN = "https://kroger.example.com/authorize?state=fake";

function renderSection(enabled = true) {
  const onError = vi.fn();
  const view = (on: boolean) => (
    <LiveAnnouncer>
      <KrogerAccountSection enabled={on} onError={onError} />
    </LiveAnnouncer>
  );
  const { rerender, unmount } = render(view(enabled));
  return { onError, user: userEvent.setup(), setEnabled: (on: boolean) => rerender(view(on)), leave: unmount };
}

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  goOnline();
});

describe("KrogerAccountSection", () => {
  it("not connected: Connect goes to Kroger's sign-in, to come back here", async () => {
    api.getKrogerConnection.mockResolvedValue(none);
    api.getKrogerSignIn.mockResolvedValue(SIGN_IN);
    const { user } = renderSection();
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(
      screen.getByText("Chexter adds items to your Kroger cart when you ask. It can't check out or see your orders."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Connect Kroger" }));
    expect(api.getKrogerSignIn).toHaveBeenCalledExactlyOnceWith("preferences");
    expect(api.leaveForKroger).toHaveBeenCalledExactlyOnceWith(SIGN_IN);
    // The page is leaving: the button keeps focus, and another press starts nothing.
    const leaving = screen.getByRole("button", { name: "Connecting…" });
    expect(leaving).toHaveFocus();
    expect(leaving).toHaveAttribute("aria-disabled", "true");
    await user.click(leaving);
    expect(api.getKrogerSignIn).toHaveBeenCalledOnce();
  });

  it("stays in the app when the user has gone to another screen before Kroger's address comes", async () => {
    api.getKrogerConnection.mockResolvedValue(none);
    let answer!: (authorizeUrl: string) => void;
    api.getKrogerSignIn.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { user, leave } = renderSection();
    await user.click(await screen.findByRole("button", { name: "Connect Kroger" }));
    leave();
    await act(async () => {
      answer(SIGN_IN);
      await Promise.resolve();
    });
    expect(api.leaveForKroger).not.toHaveBeenCalled();
  });

  it("Back from Kroger's page, as the browser kept this one, can connect again", async () => {
    api.getKrogerConnection.mockResolvedValue(none);
    api.getKrogerSignIn.mockResolvedValue(SIGN_IN);
    const { user } = renderSection();
    await user.click(await screen.findByRole("button", { name: "Connect Kroger" }));
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(await screen.findByRole("button", { name: "Connect Kroger" })).not.toHaveAttribute("aria-disabled");
    expect(api.getKrogerConnection).toHaveBeenCalledTimes(2);
  });

  it("still here after all: seen again, or after a while, Connect can be pressed again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getKrogerConnection.mockResolvedValue(none);
      api.getKrogerSignIn.mockResolvedValue(SIGN_IN);
      renderSection();
      const button = await screen.findByRole("button", { name: "Connect Kroger" });
      const pressed = async () => {
        await act(async () => {
          button.click();
          await Promise.resolve();
        });
        expect(button).toHaveTextContent("Connecting…");
      };

      // The sign-in, opened over an installed app, was closed: the account may be connected now.
      await pressed();
      api.getKrogerConnection.mockResolvedValueOnce(none);
      act(() => void window.dispatchEvent(new Event("focus")));
      expect(button).toHaveTextContent("Connect Kroger");
      expect(api.getKrogerConnection).toHaveBeenCalledTimes(2);

      // Stopped before Kroger's page answered: nothing says so.
      await pressed();
      await act(() => vi.advanceTimersByTimeAsync(CONNECT_WAIT_MS));
      expect(button).toHaveTextContent("Connect Kroger");
      expect(button).not.toHaveAttribute("aria-disabled");
      expect(api.getKrogerSignIn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps waiting while it's still asking for Kroger's address", async () => {
    api.getKrogerConnection.mockResolvedValue(none);
    api.getKrogerSignIn.mockReturnValue(new Promise(() => undefined));
    const { user } = renderSection();
    await user.click(await screen.findByRole("button", { name: "Connect Kroger" }));
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(screen.getByRole("button", { name: "Connecting…" })).toBeInTheDocument();
  });

  it("says why the sign-in couldn't open", async () => {
    api.getKrogerConnection.mockResolvedValue(none);
    api.getKrogerSignIn.mockRejectedValue(new ApiError(429, "Connecting Kroger can be tried 10 times an hour."));
    const { user, onError } = renderSection();
    await user.click(await screen.findByRole("button", { name: "Connect Kroger" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Connecting Kroger can be tried 10 times an hour."));
    expect(screen.getByRole("button", { name: "Connect Kroger" })).toHaveFocus();
  });

  it("connected: Disconnect asks first, then the same button connects", async () => {
    api.getKrogerConnection.mockResolvedValue(linked);
    api.disconnectKroger.mockResolvedValue();
    const { user, onError } = renderSection();
    expect(await screen.findByText(/Connected on Jun 16$/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    const dialog = screen.getByRole("dialog", { name: "Disconnect Kroger?" });
    expect(dialog).toHaveAccessibleDescription(
      "Chexter can't add to your Kroger cart until you connect again. Your carts and ratings stay.",
    );
    expect(api.disconnectKroger).not.toHaveBeenCalled();

    await user.click(screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!);
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onError).toHaveBeenLastCalledWith(null);
    await expectAnnounced("Kroger disconnected.");
    expect(screen.getByRole("button", { name: "Connect Kroger" })).toBeInTheDocument();
  });

  it("a disconnect that fails leaves it connected, and says why", async () => {
    api.getKrogerConnection.mockResolvedValue({ ...linked, linkedAt: "2019-06-16T12:00:00.000Z" });
    api.disconnectKroger.mockRejectedValue(new ApiError(500, "Something went wrong"));
    const { user, onError } = renderSection();
    // Another year's says so.
    expect(await screen.findByText(/Connected on Jun 16, 2019$/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!);
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith("Something went wrong"));
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("needs signing in again: Reconnect", async () => {
    api.getKrogerConnection.mockResolvedValue({ status: "needsRelink", linkedAt: LINKED_AT });
    api.getKrogerSignIn.mockResolvedValue(SIGN_IN);
    const { user } = renderSection();
    expect(await screen.findByText("Kroger needs you to sign in again")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reconnect Kroger" }));
    expect(api.getKrogerSignIn).toHaveBeenCalledWith("preferences");
  });

  it("a status a newer server added reads as not connected", async () => {
    api.getKrogerConnection.mockResolvedValue({ status: "paused", linkedAt: LINKED_AT });
    renderSection();
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
  });

  it("couldn't load: says why, and Try again asks again with focus on the heading", async () => {
    api.getKrogerConnection.mockRejectedValueOnce(new ApiError(500, "Something went wrong."));
    const { user } = renderSection();
    expect(await screen.findByText("Your Kroger account couldn't load. Something went wrong.")).toBeInTheDocument();
    api.getKrogerConnection.mockResolvedValue(linked);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("heading", { name: "Kroger account" })).toHaveFocus();
    expect(await screen.findByText(/Connected on/)).toBeInTheDocument();
  });

  it("offline: a known account shows with its button off, an unknown one says it needs a connection", async () => {
    api.getKrogerConnection.mockResolvedValue(linked);
    renderSection();
    await screen.findByText(/Connected on/);
    goOffline();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeDisabled();
  });

  it("offline from the start, it loads on the reconnect", async () => {
    goOffline();
    api.getKrogerConnection.mockRejectedValueOnce(new Error("offline"));
    renderSection();
    expect(await screen.findByText("Account details need a connection.")).toBeInTheDocument();
    api.getKrogerConnection.mockResolvedValue(linked);
    goOnline();
    expect(await screen.findByText(/Connected on/)).toBeInTheDocument();
  });

  it("isn't there, and asks nothing, while the cart sign-in is off", async () => {
    api.getKrogerConnection.mockResolvedValue(none);
    const { setEnabled } = renderSection(false);
    expect(screen.queryByRole("heading", { name: "Kroger account" })).not.toBeInTheDocument();
    expect(api.getKrogerConnection).not.toHaveBeenCalled();
    setEnabled(true);
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
  });
});
