import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useKrogerChoice } from "../src/hooks/useKrogerChoice";
import * as api from "../src/lib/api";

vi.mock("../src/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/api")>();
  return { ...actual, getKrogerOptOut: vi.fn(), setKrogerOptOut: vi.fn() };
});

const mocked = vi.mocked(api);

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

function renderChoice(userId: string | null = "u1") {
  const onError = vi.fn();
  const hook = renderHook(({ id }) => useKrogerChoice(id, onError), { initialProps: { id: userId } });
  return { ...hook, onError };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("useKrogerChoice", () => {
  it("asks nothing while Kroger is off on the server, and is null", () => {
    const { result } = renderChoice(null);
    expect(result.current.optOut).toBeNull();
    expect(mocked.getKrogerOptOut).not.toHaveBeenCalled();
  });

  it("is null until the profile answers, then holds its choice", async () => {
    const load = deferred<boolean>();
    mocked.getKrogerOptOut.mockReturnValue(load.promise);
    const { result } = renderChoice();
    expect(result.current.optOut).toBeNull();

    await act(() => Promise.resolve(load.resolve(true)));
    expect(result.current.optOut).toBe(true);
  });

  it("reads a load that fails as on, without reporting it", async () => {
    mocked.getKrogerOptOut.mockRejectedValue(new Error("Server is down"));
    const { result, onError } = renderChoice();
    await waitFor(() => expect(result.current.optOut).toBe(false));
    expect(onError).not.toHaveBeenCalled();
  });

  it("saves a choice and holds what the profile now says", async () => {
    mocked.getKrogerOptOut.mockResolvedValue(false);
    mocked.setKrogerOptOut.mockResolvedValue(true);
    const { result, onError } = renderChoice();
    await waitFor(() => expect(result.current.optOut).toBe(false));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.setOptOut(true);
    });

    expect(saved).toBe(true);
    expect(mocked.setKrogerOptOut).toHaveBeenCalledWith(true);
    expect(result.current.optOut).toBe(true);
    expect(onError).toHaveBeenCalledWith(null);
  });

  it("reports a save that fails and keeps the choice", async () => {
    mocked.getKrogerOptOut.mockResolvedValue(false);
    mocked.setKrogerOptOut.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result, onError } = renderChoice();
    await waitFor(() => expect(result.current.optOut).toBe(false));

    let saved: boolean | undefined;
    await act(async () => {
      saved = await result.current.setOptOut(true);
    });

    expect(saved).toBe(false);
    expect(result.current.optOut).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("Server is down"));
  });

  it("drops a load's answer that lands after a save", async () => {
    const load = deferred<boolean>();
    mocked.getKrogerOptOut.mockReturnValue(load.promise);
    mocked.setKrogerOptOut.mockResolvedValue(true);
    const { result } = renderChoice();

    await act(async () => {
      await result.current.setOptOut(true);
    });
    await act(() => Promise.resolve(load.resolve(false)));

    expect(result.current.optOut).toBe(true);
  });

  it("never shows one user's choice to the next, and asks again for them", async () => {
    mocked.getKrogerOptOut.mockResolvedValueOnce(true);
    const next = deferred<boolean>();
    mocked.getKrogerOptOut.mockReturnValueOnce(next.promise);
    const { result, rerender } = renderChoice("u1");
    await waitFor(() => expect(result.current.optOut).toBe(true));

    rerender({ id: "u2" });
    expect(result.current.optOut).toBeNull();
    await act(() => Promise.resolve(next.resolve(false)));
    expect(result.current.optOut).toBe(false);
  });

  it("reads a failed load as on for the next user, though the last user's choice is still held", async () => {
    mocked.getKrogerOptOut.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("Server is down"));
    const { result, rerender } = renderChoice("u1");
    await waitFor(() => expect(result.current.optOut).toBe(true));

    rerender({ id: "u2" });

    await waitFor(() => expect(result.current.optOut).toBe(false));
  });

  it("loads again when a save that dropped the first load fails", async () => {
    const first = deferred<boolean>();
    mocked.getKrogerOptOut.mockReturnValueOnce(first.promise).mockResolvedValueOnce(true);
    mocked.setKrogerOptOut.mockRejectedValue(new api.ApiError(500, "Server is down"));
    const { result } = renderChoice();

    await act(async () => {
      await result.current.setOptOut(true);
    });
    await act(() => Promise.resolve(first.resolve(false)));

    await waitFor(() => expect(result.current.optOut).toBe(true));
    expect(mocked.getKrogerOptOut).toHaveBeenCalledTimes(2);
  });

  it("keeps a save over a load sent while it ran, whichever answers first", async () => {
    mocked.getKrogerOptOut.mockResolvedValueOnce(false);
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.optOut).toBe(false));
    const save = deferred<boolean>();
    mocked.setKrogerOptOut.mockReturnValue(save.promise);
    const stale = deferred<boolean>();
    mocked.getKrogerOptOut.mockReturnValueOnce(stale.promise);

    let saving: Promise<boolean> | undefined;
    act(() => {
      saving = result.current.setOptOut(true);
    });
    // Back online while it saves: the load is read before the write.
    act(() => result.current.refresh());
    await act(() => Promise.resolve(stale.resolve(false)));
    expect(result.current.optOut).toBe(false);
    await act(async () => {
      save.resolve(true);
      await saving;
    });

    expect(result.current.optOut).toBe(true);
  });

  it("applies a profile load from elsewhere, unless a newer answer came first", async () => {
    mocked.getKrogerOptOut.mockRejectedValueOnce(new Error("Server is down"));
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.optOut).toBe(false));

    const older = result.current.observe();
    const newer = result.current.observe();
    act(() => newer(true));
    expect(result.current.optOut).toBe(true);
    act(() => older(false));
    expect(result.current.optOut).toBe(true);
  });

  it("loads again on refresh", async () => {
    mocked.getKrogerOptOut.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { result } = renderChoice();
    await waitFor(() => expect(result.current.optOut).toBe(false));

    act(() => result.current.refresh());

    await waitFor(() => expect(result.current.optOut).toBe(true));
    expect(mocked.getKrogerOptOut).toHaveBeenCalledTimes(2);
  });
});
