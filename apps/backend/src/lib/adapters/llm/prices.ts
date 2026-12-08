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

// Cache reads are 0.05x input on Opus 5.5 and Sonnet 5.5 and 0.1x on the others, as the pricing page says: not a typo.
export const LLM_PRICES: Readonly<Record<string, ModelPrices>> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  // Opus 5.5's refusal fallbacks ("default" routes by refusal category), priced as themselves.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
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

/**
 * The models a generation request's server-side refusal fallback
 * (`fallbacks: "default"`) can run after each model declines. A generation
 * model must be listed here in `real` mode, so its worst case counts the
 * fallback; Haiku 5.5 has no server-side fallback.
 */
export const REFUSAL_FALLBACKS: Readonly<Record<string, readonly string[]>> = {
  "claude-opus-5-5": ["claude-opus-5", "claude-opus-4-8"],
  "claude-sonnet-5-5": ["claude-sonnet-5"],
  "claude-haiku-5-5": [],
};

export function hasPrices(model: string): boolean {
  return Object.hasOwn(LLM_PRICES, model);
}

export function hasRefusalFallbacks(model: string): boolean {
  return Object.hasOwn(REFUSAL_FALLBACKS, model);
}

/**
 * The table's key for a model id the API reports: the id itself, or the
 * model a dated snapshot id (`claude-haiku-5-5-20261101`, or `@20261101`)
 * belongs to. Undefined for a model the table doesn't have.
 */
export function priceKey(model: string): string | undefined {
  if (hasPrices(model)) return model;
  const snapshot = /^(.+)[-@]\d{8}$/.exec(model);
  return snapshot && hasPrices(snapshot[1]) ? snapshot[1] : undefined;
}

/** The dearest row, for a model the API reports that isn't in the table: never under-counts. */
function dearest(): ModelPrices {
  return Object.values(LLM_PRICES).reduce((most, row) => (row.output > most.output ? row : most));
}

/** The rates that apply to a request of `inputTokens` on `model`. */
function ratesFor(model: string, inputTokens: number) {
  const key = priceKey(model);
  const row = key === undefined ? dearest() : LLM_PRICES[key];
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

/**
 * The most a generation call can cost when `model` declines part way and its
 * dearest refusal fallback runs the same prompt again: both are billed.
 */
export function worstCaseWithFallbackMicros(model: string, inputTokens: number, outputTokens: number): number {
  const fallbacks = hasRefusalFallbacks(model) ? REFUSAL_FALLBACKS[model] : [];
  const fallback = Math.max(0, ...fallbacks.map((name) => worstCaseCostMicros(name, inputTokens, outputTokens)));
  return worstCaseCostMicros(model, inputTokens, outputTokens) + fallback;
}
