/**
 * What each model costs, to meter calls in dollars (Phase 6 T1). A model is a
 * setting (LLM_MODEL_*), and in `real` mode startup refuses one with no row
 * here. Dollars per million tokens, so a token costs that many micro-dollars.
 *
 * Read from https://platform.claude.com/docs/en/about-claude/pricing on
 * `LLM_PRICES_READ_ON`. Change the date with the numbers.
 */
import type { ModelUsage } from "./client";

export const LLM_PRICES_READ_ON = "2026-12-08";

export type ModelPrices = {
  input: number;
  output: number;
  cacheRead: number;
  /** A 5-minute cache write. */
  cacheWrite: number;
  /** Rates for a request whose prompt passes `aboveInputTokens` (every input token, cached ones included). */
  longContext?: { aboveInputTokens: number; input: number; output: number; cacheRead: number; cacheWrite: number };
};

export const LLM_PRICES: Readonly<Record<string, ModelPrices>> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Sonnet 5.5's refusal fallback ("default"), priced as itself.
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-haiku-5-5": {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    longContext: { aboveInputTokens: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
  },
};

export function hasPrices(model: string): boolean {
  return Object.hasOwn(LLM_PRICES, model);
}

/** The dearest row, for a model the API reports that isn't in the table: never under-counts. */
function dearest(): ModelPrices {
  return Object.values(LLM_PRICES).reduce((most, row) => (row.output > most.output ? row : most));
}

/** The rates that apply to a request of `inputTokens` on `model`. */
function ratesFor(model: string, inputTokens: number) {
  const row = hasPrices(model) ? LLM_PRICES[model] : dearest();
  return row.longContext && inputTokens > row.longContext.aboveInputTokens ? row.longContext : row;
}

/** One model's tokens in micro-dollars, rounded up. */
export function costMicros(usage: ModelUsage): number {
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const rates = ratesFor(usage.model, prompt);
  return Math.ceil(
    usage.inputTokens * rates.input +
      usage.outputTokens * rates.output +
      usage.cacheReadTokens * rates.cacheRead +
      usage.cacheWriteTokens * rates.cacheWrite,
  );
}

/** The most `inputTokens` in and `outputTokens` out can cost on `model`. */
export function worstCaseCostMicros(model: string, inputTokens: number, outputTokens: number): number {
  return costMicros({ model, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });
}
