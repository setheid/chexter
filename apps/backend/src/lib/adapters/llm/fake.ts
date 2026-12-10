/**
 * The fake model (Phase 6 T1), which `fake` mode serves and every test and
 * e2e run uses: no call reaches Anthropic. Each kind is answered by a
 * responder, deterministically from the request; the task that adds a kind
 * registers its responder in fake-responders.ts. Every answer reports
 * invented usage (1,000 tokens in, 500 out), so metering and the budgets run
 * as they do for real: the fake transport sits behind the same metered
 * client.
 *
 * For tests: `respond` replaces a kind's responder, `failNext` makes the next
 * call of a kind fail as any error kind, `setDelay` holds a kind's answers
 * for loading states, `holdNext` holds the next call of a kind until the test
 * lets it answer, and `calls` logs every request sent.
 */
import type { ObjectId } from "mongodb";

import {
  LlmError,
  type LlmCallContext,
  type LlmClient,
  type LlmErrorKind,
  type LlmKind,
  type LlmLog,
  type LlmRequest,
  type LlmResult,
  type LlmTransport,
  type TransportResult,
} from "./client";
import { FAKE_RESPONDERS, type FakeResponder } from "./fake-responders";
import { createMeteredLlmClient, dollarsToMicros, type LlmBudgets, type LlmModels } from "./metered";
import { createMongoLlmMeter, nextMonthStart, type LlmMeter } from "./usage";

/** The usage every fake answer reports. */
export const FAKE_INPUT_TOKENS = 1000;
export const FAKE_OUTPUT_TOKENS = 500;

export const DEFAULT_LLM_MODELS: LlmModels = {
  generation: "claude-sonnet-5-5",
  extraction: "claude-haiku-5-5",
  receipts: "claude-haiku-5-5",
};

export const DEFAULT_LLM_BUDGETS: LlmBudgets = {
  userMonthlyMicros: dollarsToMicros(3),
  totalMonthlyMicros: dollarsToMicros(20),
};

export type FakeCall = { kind: LlmKind; model: string; request: LlmRequest<unknown> };

/** Settles once `ready` has and `ms` have passed, or fails as `timeout` when `signal` aborts first. */
function wait(ms: number, ready: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new LlmError("timeout"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      clearTimeout(timer);
      reject(new LlmError("timeout"));
    };
    signal.addEventListener("abort", abort, { once: true });
    void ready.then(() => {
      if (signal.aborted) return;
      timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
    });
  });
}

export class FakeLlmTransport implements LlmTransport {
  readonly calls: FakeCall[] = [];
  private readonly responders = new Map<LlmKind, FakeResponder>(
    Object.entries(FAKE_RESPONDERS) as [LlmKind, FakeResponder][],
  );
  private readonly failures = new Map<LlmKind, LlmErrorKind[]>();
  private readonly delays = new Map<LlmKind, number>();
  private readonly holds = new Map<LlmKind, Promise<void>[]>();

  respond(kind: LlmKind, responder: FakeResponder): void {
    this.responders.set(kind, responder);
  }

  failNext({ kind, as }: { kind: LlmKind; as: LlmErrorKind }): void {
    this.failures.set(kind, [...(this.failures.get(kind) ?? []), as]);
  }

  setDelay(kind: LlmKind, ms: number): void {
    this.delays.set(kind, ms);
  }

  /**
   * Holds the next call of a kind, once sent, until the returned function is
   * called (or the call is aborted), so a test can act while it's in flight.
   * Called twice, it holds the next two calls, each released by its own
   * function. Released before a call has taken it, it holds none.
   */
  holdNext(kind: LlmKind): () => void {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    this.holds.set(kind, [...(this.holds.get(kind) ?? []), held]);
    return () => {
      this.holds.set(
        kind,
        (this.holds.get(kind) ?? []).filter((hold) => hold !== held),
      );
      release();
    };
  }

  async send(request: LlmRequest<unknown>, model: string, signal: AbortSignal): Promise<TransportResult> {
    this.calls.push({ kind: request.kind, model, request });
    const usage = [
      {
        model,
        inputTokens: FAKE_INPUT_TOKENS,
        outputTokens: FAKE_OUTPUT_TOKENS,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ];
    try {
      const held = this.holds.get(request.kind)?.shift() ?? Promise.resolve();
      await wait(this.delays.get(request.kind) ?? 0, held, signal);
    } catch (error) {
      // As the real transport: a call cut off part way may already be billed.
      return { ok: false, error: error as LlmError, usage: [], stopReason: null, usageUnknown: true };
    }

    const failure = this.failures.get(request.kind)?.shift();
    if (failure) {
      const error = new LlmError(failure, failure === "budget" ? { resetsOn: nextMonthStart(new Date()) } : {});
      const stopReason = failure === "refused" ? "refusal" : failure === "invalid" ? "max_tokens" : null;
      // A call the API answered is billed; one it never took isn't; one cut off part way may be.
      return { ok: false, error, usage: stopReason ? usage : [], stopReason, usageUnknown: failure === "timeout" };
    }

    const responder = this.responders.get(request.kind);
    if (!responder) throw new Error(`The fake model has no responder for "${request.kind}"`);
    return { ok: true, answer: responder(request), model, usage, stopReason: "end_turn" };
  }
}

export type FakeLlmClientOptions = {
  meter?: LlmMeter;
  budgets?: LlmBudgets;
  models?: LlmModels;
  log?: LlmLog;
  now?: () => Date;
};

const quiet: LlmLog = { info: () => {}, warn: () => {} };

/** The metered client over the fake transport, with the transport's controls. */
export class FakeLlmClient implements LlmClient {
  readonly transport = new FakeLlmTransport();
  private readonly client: LlmClient;

  constructor(options: FakeLlmClientOptions = {}) {
    this.client = createMeteredLlmClient({
      transport: this.transport,
      models: options.models ?? DEFAULT_LLM_MODELS,
      budgets: options.budgets ?? DEFAULT_LLM_BUDGETS,
      meter: options.meter ?? createMongoLlmMeter(),
      log: options.log ?? quiet,
      now: options.now,
    });
  }

  get calls(): FakeCall[] {
    return this.transport.calls;
  }

  respond(kind: LlmKind, responder: FakeResponder): void {
    this.transport.respond(kind, responder);
  }

  failNext(failure: { kind: LlmKind; as: LlmErrorKind }): void {
    this.transport.failNext(failure);
  }

  setDelay(kind: LlmKind, ms: number): void {
    this.transport.setDelay(kind, ms);
  }

  holdNext(kind: LlmKind): () => void {
    return this.transport.holdNext(kind);
  }

  call<T>(request: LlmRequest<T>, context: LlmCallContext): Promise<LlmResult<T>> {
    return this.client.call(request, context);
  }

  budgetLeft(userId: ObjectId, worstCaseMicros: number) {
    return this.client.budgetLeft(userId, worstCaseMicros);
  }

  worstCaseMicros(request: Parameters<LlmClient["worstCaseMicros"]>[0]): number {
    return this.client.worstCaseMicros(request);
  }

  close(): void {
    this.client.close();
  }
}
