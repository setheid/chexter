/**
 * The client every caller gets (Phase 6 T1), over either transport. For each
 * call it:
 * 1. lets one call per user and kind run at a time (in-process), refusing a
 *    second as `busy`;
 * 2. refuses as `budget` a call whose worst case (`worstCaseMicros`) would
 *    pass the user's month or the app's;
 * 3. sends it, within the request's time limit and the caller's signal;
 * 4. checks the answer against the request's schema (`invalid` if it fails);
 * 5. records what it used, success or not, and logs the kind, model, tokens,
 *    cost, duration and stop reason.
 *
 * A cap can be overrun by the calls already running when it's reached: one
 * per user and kind, so a call or two at most.
 */
import type { ObjectId } from "mongodb";

import {
  LlmError,
  type LlmCallContext,
  type LlmClient,
  type LlmLog,
  type LlmRequest,
  type LlmResult,
  type LlmTier,
  type LlmTransport,
  type ModelUsage,
  type TransportResult,
} from "./client";
import { costMicros, worstCaseCostMicros } from "./prices";
import { nextMonthStart, utcMonth, type LlmMeter } from "./usage";

/** The input a request's worst case assumes: a token for every 3 characters of text… */
export const WORST_CASE_CHARS_PER_TOKEN = 3;
/** …and this many tokens per image (a 2,000-pixel image is about 1,600 on current models). */
export const WORST_CASE_IMAGE_TOKENS = 3000;

export type LlmModels = Record<LlmTier, string>;

export type LlmBudgets = {
  /** What one user's calls may cost in a UTC month, in micro-dollars. */
  userMonthlyMicros: number;
  /** What every call together may cost in a UTC month. */
  totalMonthlyMicros: number;
};

export type MeteredClientOptions = {
  transport: LlmTransport;
  models: LlmModels;
  budgets: LlmBudgets;
  meter: LlmMeter;
  log: LlmLog;
  now?: () => Date;
};

export function dollarsToMicros(dollars: number): number {
  return Math.round(dollars * 1_000_000);
}

function totals(usage: ModelUsage[]) {
  return {
    inputTokens: usage.reduce((sum, row) => sum + row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens, 0),
    outputTokens: usage.reduce((sum, row) => sum + row.outputTokens, 0),
    costMicros: usage.reduce((sum, row) => sum + costMicros(row), 0),
  };
}

export function createMeteredLlmClient(options: MeteredClientOptions): LlmClient {
  const { transport, models, budgets, meter, log } = options;
  const now = options.now ?? (() => new Date());
  const running = new Set<string>();
  const closing = new AbortController();

  function worstCaseMicros(request: Pick<LlmRequest<unknown>, "tier" | "system" | "content" | "maxTokens">): number {
    let characters = request.system.length;
    let images = 0;
    for (const part of request.content) {
      if (part.type === "text") characters += part.text.length;
      else images += 1;
    }
    const inputTokens = Math.ceil(characters / WORST_CASE_CHARS_PER_TOKEN) + images * WORST_CASE_IMAGE_TOKENS;
    return worstCaseCostMicros(models[request.tier], inputTokens, request.maxTokens);
  }

  async function budgetLeft(userId: ObjectId, worstCase: number) {
    const at = now();
    const spent = await meter.spent(userId, utcMonth(at));
    const ok =
      spent.user + worstCase <= budgets.userMonthlyMicros && spent.total + worstCase <= budgets.totalMonthlyMicros;
    return { ok, resetsOn: nextMonthStart(at) };
  }

  async function send(request: LlmRequest<unknown>, model: string, signal: AbortSignal): Promise<TransportResult> {
    try {
      return await transport.send(request, model, signal);
    } catch (error) {
      // A transport reports its own failures; anything else it throws is a bug, counted as unavailable.
      if (signal.aborted)
        return { ok: false, error: new LlmError("timeout", { cause: error }), usage: [], stopReason: null };
      return { ok: false, error: new LlmError("unavailable", { cause: error }), usage: [], stopReason: null };
    }
  }

  return {
    worstCaseMicros,
    budgetLeft,

    async call<T>(request: LlmRequest<T>, context: LlmCallContext): Promise<LlmResult<T>> {
      const lock = `${context.userId.toHexString()}:${request.kind}`;
      if (running.has(lock)) throw new LlmError("busy");
      running.add(lock);
      try {
        const budget = await budgetLeft(context.userId, worstCaseMicros(request));
        if (!budget.ok) throw new LlmError("budget", { resetsOn: budget.resetsOn });

        const signal = AbortSignal.any([
          closing.signal,
          AbortSignal.timeout(request.timeoutMs),
          ...(context.signal ? [context.signal] : []),
        ]);
        if (signal.aborted) throw new LlmError("timeout");

        const model = models[request.tier];
        const started = Date.now();
        const sent = await send(request, model, signal);

        let outcome: { ok: true; value: T; model: string } | { ok: false; error: LlmError };
        if (sent.ok) {
          const parsed = request.schema.safeParse(sent.answer);
          outcome = parsed.success
            ? { ok: true, value: parsed.data, model: sent.model }
            : { ok: false, error: new LlmError("invalid") };
        } else {
          outcome = { ok: false, error: sent.error };
        }

        const used = totals(sent.usage);
        try {
          await meter.record(context.userId, request.kind, used, now());
        } catch (error) {
          // The answer still stands; the Console's spend limit backs the app's (C2).
          log.warn({ kind: request.kind, err: error }, "Model usage not recorded");
        }
        log.info(
          {
            kind: request.kind,
            model: sent.usage.map((row) => row.model).join(",") || model,
            inputTokens: used.inputTokens,
            outputTokens: used.outputTokens,
            costMicros: used.costMicros,
            durationMs: Date.now() - started,
            stopReason: sent.stopReason,
            outcome: outcome.ok ? "ok" : outcome.error.kind,
          },
          "Model call",
        );

        if (!outcome.ok) throw outcome.error;
        return {
          value: outcome.value,
          model: outcome.model,
          inputTokens: used.inputTokens,
          outputTokens: used.outputTokens,
          costMicros: used.costMicros,
        };
      } finally {
        running.delete(lock);
      }
    },

    close() {
      closing.abort();
    },
  };
}
