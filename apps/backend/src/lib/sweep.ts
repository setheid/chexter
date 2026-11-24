import type { FastifyBaseLogger } from "fastify";

export type SweepLogger = Pick<FastifyBaseLogger, "info" | "error">;

export type Sweep = {
  /** Named in the log when a pass fails: "Todo purge failed". */
  name: string;
  /**
   * One pass. `signal` aborts when the sweep is stopped, so a pass over many
   * documents can stop between them; a short pass can ignore it.
   */
  run: (signal: AbortSignal) => Promise<void>;
  intervalMs: number;
};

/**
 * Runs `sweep` at startup and then every `intervalMs`, one pass at a time: a
 * tick that finds a pass still running is skipped. A failed pass is logged,
 * and the next tick tries again. Returns a stop function that resolves once
 * any running pass finishes, so shutdown can await it before closing the
 * database. The timer does not keep the process alive.
 */
export function startSweep(log: SweepLogger, { name, run, intervalMs }: Sweep): () => Promise<void> {
  const controller = new AbortController();
  let inProgress: Promise<void> | null = null;

  const tick = () => {
    if (controller.signal.aborted || inProgress) return;
    inProgress = run(controller.signal)
      .catch((error: unknown) => log.error({ err: error }, `${name} failed`))
      .finally(() => {
        inProgress = null;
      });
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();

  return async () => {
    controller.abort();
    clearInterval(timer);
    await inProgress;
  };
}
