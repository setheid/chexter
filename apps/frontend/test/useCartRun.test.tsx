import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CART_POLL_INTERVAL_MS, useCartRun } from "../src/hooks/useCartRun";
import { ApiError, OfflineError } from "../src/lib/api";
import * as cartRunsApi from "../src/lib/cartRunsApi";
import { butterLine, milkLine, reviewRun, run } from "./fixtures/cartRuns";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/cartRunsApi", () => ({
  getCurrentCartRun: vi.fn(),
  getCartRun: vi.fn(),
  buildCartRun: vi.fn(),
  updateCartLine: vi.fn(),
  searchCartLine: vi.fn(),
  discardCartRun: vi.fn(),
}));
const api = vi.mocked(cartRunsApi);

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

const building = run({ status: "building", lines: [] });
const ready = reviewRun();

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  goOnline();
});

describe("useCartRun", () => {
  it("opens on the current run, and on none", async () => {
    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    const { result, unmount } = renderHook(() => useCartRun());
    expect(result.current.state).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: ready }));
    unmount();

    api.getCurrentCartRun.mockResolvedValueOnce(null);
    const none = renderHook(() => useCartRun());
    await waitFor(() => expect(none.result.current.state).toEqual({ status: "ready", run: null }));
  });

  it("polls a run that's building every 1.5 seconds, by its id, until it's built", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getCurrentCartRun.mockResolvedValue(building);
    api.getCartRun.mockResolvedValueOnce(building).mockResolvedValueOnce(ready);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: building }));

    await act(() => vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS));
    expect(api.getCartRun).toHaveBeenCalledTimes(1);
    expect(api.getCartRun).toHaveBeenLastCalledWith(building.id, expect.any(AbortSignal));
    await act(() => vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS));
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: ready }));

    // Built: no more polls.
    await act(() => vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS * 3));
    expect(api.getCartRun).toHaveBeenCalledTimes(2);
  });

  it("takes the newest answer: a build's answer drops an older GET still out", async () => {
    const slow = deferred<ReturnType<typeof run> | null>();
    api.getCurrentCartRun.mockReturnValueOnce(slow.promise);
    api.buildCartRun.mockResolvedValue(building);
    const { result } = renderHook(() => useCartRun());

    let refused: string | null = "unset";
    await act(async () => {
      refused = await result.current.build("2026-12-21", true);
    });
    expect(refused).toBeNull();
    expect(api.buildCartRun).toHaveBeenCalledWith("2026-12-21", true);
    expect(result.current.state).toEqual({ status: "ready", run: building });

    await act(async () => {
      slow.resolve(ready);
      await Promise.resolve();
    });
    expect(result.current.state).toEqual({ status: "ready", run: building });
  });

  it("asks once offline and doesn't poll; the reconnect asks again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.getCurrentCartRun.mockResolvedValueOnce(building);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: building }));

    goOffline();
    await act(() => vi.advanceTimersByTimeAsync(CART_POLL_INTERVAL_MS * 3));
    expect(api.getCartRun).not.toHaveBeenCalled();
    // The run fetched last stays.
    expect(result.current.state).toEqual({ status: "ready", run: building });

    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    goOnline();
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: ready }));
  });

  it("says why when the first answer fails offline, and asks again on refresh", async () => {
    api.getCurrentCartRun.mockRejectedValueOnce(new OfflineError("You're offline. Showing what was last loaded."));
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state.status).toBe("error"));
    const shown = result.current.state;
    expect(shown.status === "error" ? shown.message : "").toContain("offline");

    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: ready }));
  });

  it("answers a line action for the caller to apply, with the run's new total", async () => {
    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    const confirmed = { ...butterLine, reviewed: true };
    api.updateCartLine.mockResolvedValueOnce({ line: confirmed, estimatedTotal: 10.76 });

    let answer: Awaited<ReturnType<typeof result.current.updateLine>> | undefined;
    await act(async () => {
      answer = await result.current.updateLine("butter", { confirm: true });
    });
    expect(api.updateCartLine).toHaveBeenCalledWith(ready.id, "butter", { confirm: true });
    expect(answer).toEqual({ line: confirmed, estimatedTotal: 10.76, runId: ready.id });
    // Not applied until the caller says so.
    expect(result.current.state).toEqual({ status: "ready", run: ready });

    act(() => {
      result.current.applyLine(answer as Exclude<typeof answer, { error: string } | undefined>);
    });
    expect(result.current.state).toMatchObject({ status: "ready", run: { estimatedTotal: 10.76 } });
    const shown = result.current.state.status === "ready" ? result.current.state.run : null;
    expect(shown?.lines.find((each) => each.id === "butter")).toEqual(confirmed);
  });

  it("totals the lines shown, whichever order two lines' answers land in", async () => {
    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    // The server skipped the milk, then the spaghetti; the spaghetti's answer lands first.
    const spaghetti = ready.lines.find((each) => each.id === "spaghetti")!;
    const totals: number[] = [];
    act(() => {
      totals.push(
        result.current.applyLine({
          line: { ...spaghetti, status: "skipped", skipReason: "noReason" },
          estimatedTotal: 0,
          runId: ready.id,
        }),
        result.current.applyLine({
          line: { ...milkLine, status: "skipped", skipReason: "noReason" },
          estimatedTotal: 2.98,
          runId: ready.id,
        }),
      );
    });
    expect(totals).toEqual([3.49, 0]);
    expect(result.current.state).toMatchObject({ status: "ready", run: { estimatedTotal: 0 } });
  });

  it("asks again after a line answer drops a GET still out: it was for more than that line", async () => {
    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state.status).toBe("ready"));

    // Back online, the reload is still out when a line's answer lands.
    const slow = deferred<ReturnType<typeof run> | null>();
    const confirmed = { ...butterLine, reviewed: true };
    const fresh = reviewRun({ stale: true, lines: [confirmed, milkLine] });
    api.getCurrentCartRun.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(fresh);
    act(() => {
      goOffline();
      goOnline();
    });
    expect(api.getCurrentCartRun).toHaveBeenCalledTimes(2);
    act(() => {
      result.current.applyLine({ line: confirmed, estimatedTotal: 10.76, runId: ready.id });
    });
    expect(api.getCurrentCartRun).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: fresh }));

    // With none out, an answer asks for nothing.
    act(() => {
      result.current.applyLine({ line: confirmed, estimatedTotal: 10.76, runId: ready.id });
    });
    expect(api.getCurrentCartRun).toHaveBeenCalledTimes(3);
  });

  it("asks again after a refusal that may mean the run changed, and returns its message", async () => {
    api.getCurrentCartRun.mockResolvedValueOnce(ready).mockResolvedValueOnce(building);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    api.updateCartLine.mockRejectedValueOnce(new ApiError(409, "Your cart is being rebuilt. Try again in a moment."));

    let answer: Awaited<ReturnType<typeof result.current.updateLine>> | undefined;
    await act(async () => {
      answer = await result.current.updateLine("butter", { confirm: true });
    });
    expect(answer).toEqual({ error: "Your cart is being rebuilt. Try again in a moment.", runChanged: true });
    await waitFor(() => expect(result.current.state).toEqual({ status: "ready", run: building }));
  });

  it("discards the run shown", async () => {
    api.getCurrentCartRun.mockResolvedValueOnce(ready);
    api.discardCartRun.mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useCartRun());
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    await act(async () => {
      expect(await result.current.discard()).toBeNull();
    });
    expect(api.discardCartRun).toHaveBeenCalledWith(ready.id);
    expect(result.current.state).toEqual({ status: "ready", run: null });
  });
});
