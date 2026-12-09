/**
 * The cases `pnpm llm:eval` runs against the real model, by kind (Phase 6).
 * Each task that adds a kind adds its suite here: T3 cuisine, T5 receipts,
 * T6 ideas, T10 product checks. Every case is invented (no real recipe,
 * receipt or product), and a case's check reads the answer; the runner
 * prints counts, costs and times only, never an answer.
 */
import type { LlmKind, LlmRequest } from "../src/lib/adapters/llm/client";

export type EvalCase<T> = {
  name: string;
  request: LlmRequest<T>;
  /** Whether the answer is right; a failing case's name is printed, never its answer. */
  check: (value: T) => boolean;
};

/** Each kind's cases, built when asked for. */
export const EVAL_SUITES: Partial<Record<LlmKind, () => EvalCase<unknown>[]>> = {};
