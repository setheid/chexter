import { describe, expect, it, vi } from "vitest";

import { startSweep } from "../src/lib/sweep";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("startSweep", () => {
  it("runs at startup, skips ticks while a pass runs, and stop waits for it", async () => {
    vi.useFakeTimers();
    try {
      const pass = deferred();
      let signal: AbortSignal | undefined;
      const run = vi.fn((given: AbortSignal) => {
        signal = given;
        return pass.promise;
      });
      const stop = startSweep({ info: vi.fn(), error: vi.fn() }, { name: "Test sweep", run, intervalMs: 1000 });

      await vi.advanceTimersByTimeAsync(5000);
      expect(run).toHaveBeenCalledTimes(1);

      let stopped = false;
      const stopping = stop().then(() => {
        stopped = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(false);
      expect(signal?.aborted).toBe(true);

      pass.resolve();
      await stopping;
      await vi.advanceTimersByTimeAsync(5000);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs a failed pass by name and tries again on the next tick", async () => {
    vi.useFakeTimers();
    try {
      const log = { info: vi.fn(), error: vi.fn() };
      const error = new Error("down");
      const run = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined);
      const stop = startSweep(log, { name: "Test sweep", run, intervalMs: 1000 });

      await vi.advanceTimersByTimeAsync(1000);

      expect(log.error).toHaveBeenCalledWith({ err: error }, "Test sweep failed");
      expect(run).toHaveBeenCalledTimes(2);
      await stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
