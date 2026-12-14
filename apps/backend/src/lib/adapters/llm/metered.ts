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
 *    cost, duration and stop reason. A call that may have reached the API
 *    but reports no usage (it timed out or was aborted, or the transport
 *    threw) is recorded at its worst case, so it can't slip past a budget.
 *
 * A cap can be overrun by the calls already running when it's reached: one
 * per user and kind, so a call or two at most.
 */
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { ObjectId } from "mongodb";
import type { z } from "zod";

import {
  type BudgetCheck,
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
  type WorstCaseRequest,
} from "./client";
import { costMicros, worstCaseCostMicros, worstCaseWithFallbackMicros } from "./prices";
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

/** The length of a schema as the request sends it (`output_config.format`), once per schema. */
const schemaLengths = new WeakMap<z.ZodType, number>();

function schemaLength(schema: z.ZodType): number {
  let length = schemaLengths.get(schema);
  if (length === undefined) {
    length = JSON.stringify(betaZodOutputFormat(schema).schema).length;
    schemaLengths.set(schema, length);
  }
  return length;
}

export function createMeteredLlmClient(options: MeteredClientOptions): LlmClient {
  const { transport, models, budgets, meter, log } = options;
  const now = options.now ?? (() => new Date());
  const running = new Set<string>();
  // One controller per call in flight, so no long-lived signal collects every call's listener.
  const inFlight = new Set<AbortController>();
  let closed = false;

  /**
   * The input counts the system prompt, the turn and the output schema the
   * request sends. A generation call adds its dearest refusal fallback, which
   * runs the same prompt again and is billed on top.
   */
  function worstCaseMicros(request: WorstCaseRequest): number {
    let characters = request.system.length + schemaLength(request.schema);
    let images = 0;
    for (const part of request.content) {
      if (part.type === "text") characters += part.text.length;
      else images += 1;
    }
    const inputTokens = Math.ceil(characters / WORST_CASE_CHARS_PER_TOKEN) + images * WORST_CASE_IMAGE_TOKENS;
    const model = models[request.tier];
    // Only generation requests opt into the fallback (real.ts).
    return request.tier === "generation"
      ? worstCaseWithFallbackMicros(model, inputTokens, request.maxTokens)
      : worstCaseCostMicros(model, inputTokens, request.maxTokens);
  }

  async function budgetLeft(userId: ObjectId, worstCase: number): Promise<BudgetCheck> {
    const at = now();
    let spent: { user: number; total: number };
    try {
      spent = await meter.spent(userId, utcMonth(at));
    } catch (error) {
      // `call` fails only with an LlmError, so a caller can map every failure to a message.
      throw new LlmError("unavailable", { cause: error });
    }
    const resetsOn = nextMonthStart(at);
    if (spent.total + worstCase > budgets.totalMonthlyMicros) return { ok: false, cap: "app", resetsOn };
    if (spent.user + worstCase > budgets.userMonthlyMicros) return { ok: false, cap: "user", resetsOn };
    return { ok: true, resetsOn };
  }

  async function send(request: LlmRequest<unknown>, model: string, signal: AbortSignal): Promise<TransportResult> {
    try {
      return await transport.send(request, model, signal);
    } catch (error) {
      // A transport reports its own failures; anything else it throws is a bug, counted as unavailable.
      // It may have thrown after the API took the request, so its usage is unknown.
      const kind = signal.aborted ? "timeout" : "unavailable";
      return {
        ok: false,
        error: new LlmError(kind, { cause: error }),
        usage: [],
        stopReason: null,
        usageUnknown: true,
      };
    }
  }

  return {
    worstCaseMicros,
    budgetLeft,

    async call<T>(request: LlmRequest<T>, context: LlmCallContext): Promise<LlmResult<T>> {
      if (closed) throw new LlmError("timeout");
      const lock = `${context.userId.toHexString()}:${request.kind}`;
      if (running.has(lock)) throw new LlmError("busy");
      running.add(lock);
      const controller = new AbortController();
      try {
        const worstCase = worstCaseMicros(request);
        const budget = await budgetLeft(context.userId, worstCase);
        if (!budget.ok) throw new LlmError("budget", { resetsOn: budget.resetsOn });

        if (closed) throw new LlmError("timeout");
        inFlight.add(controller);
        const signal = AbortSignal.any([
          controller.signal,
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

        const estimated = !sent.ok && sent.usageUnknown === true;
        const used = estimated ? { inputTokens: 0, outputTokens: 0, costMicros: worstCase } : totals(sent.usage);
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
            ...(estimated ? { costEstimated: true } : {}),
            durationMs: Date.now() - started,
            stopReason: sent.stopReason,
            outcome: outcome.ok ? "ok" : outcome.error.kind,
          },
          "Model call",
        );

        if (!outcome.ok) {
          outcome.error.costMicros = used.costMicros;
          throw outcome.error;
        }
        return {
          value: outcome.value,
          model: outcome.model,
          inputTokens: used.inputTokens,
          outputTokens: used.outputTokens,
          costMicros: used.costMicros,
        };
      } finally {
        inFlight.delete(controller);
        running.delete(lock);
      }
    },

    close() {
      closed = true;
      for (const controller of inFlight) controller.abort();
      inFlight.clear();
    },
  };
}
