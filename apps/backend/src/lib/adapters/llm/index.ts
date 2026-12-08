/**
 * LLM_MODE → a client (Phase 6 T1): `real` calls the Anthropic API, `fake`
 * answers from fake-responders.ts, and `off` is no client at all: every model
 * feature is hidden and its routes 404, as KROGER_MODE's are. Both clients
 * are metered against the monthly budgets in `llmUsage`.
 */
import type { LlmClient, LlmLog } from "./client";
import { DEFAULT_LLM_MODELS, FakeLlmClient } from "./fake";
import { createMeteredLlmClient, dollarsToMicros, type LlmModels } from "./metered";
import { hasPrices, hasRefusalFallbacks } from "./prices";
import { createAnthropicTransport } from "./real";
import { createMongoLlmMeter } from "./usage";

export type LlmMode = "real" | "fake" | "off";

export type LlmSettings = {
  mode: LlmMode;
  apiKey?: string;
  models?: Partial<LlmModels>;
  userMonthlyBudgetUsd: number;
  totalMonthlyBudgetUsd: number;
};

export function createLlmClient(settings: LlmSettings, log: LlmLog): LlmClient | null {
  const models: LlmModels = { ...DEFAULT_LLM_MODELS, ...settings.models };
  const budgets = {
    userMonthlyMicros: dollarsToMicros(settings.userMonthlyBudgetUsd),
    totalMonthlyMicros: dollarsToMicros(settings.totalMonthlyBudgetUsd),
  };
  switch (settings.mode) {
    case "off":
      return null;
    case "fake":
      return new FakeLlmClient({ models, budgets, log });
    case "real": {
      // The env schema refuses these; checked again so a caller that skips it fails loudly.
      if (!settings.apiKey) throw new Error("LLM_MODE=real needs ANTHROPIC_API_KEY");
      for (const model of Object.values(models)) {
        if (!hasPrices(model)) throw new Error(`LLM_MODE=real needs prices for ${model} in LLM_PRICES`);
      }
      if (!hasRefusalFallbacks(models.generation)) {
        throw new Error(`LLM_MODE=real needs ${models.generation} in REFUSAL_FALLBACKS`);
      }
      return createMeteredLlmClient({
        transport: createAnthropicTransport({ apiKey: settings.apiKey }),
        models,
        budgets,
        meter: createMongoLlmMeter(),
        log,
      });
    }
  }
}

export { isLlmError, LlmError, type LlmClient, type LlmErrorKind, type LlmKind, type LlmRequest } from "./client";
