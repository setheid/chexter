/**
 * The real model adapter end to end, against the live Anthropic API (Phase 6
 * T1): one tiny call on each tier (generation, extraction, receipts), through
 * the same metered client the server uses.
 *
 *   pnpm llm:smoke
 *
 * Opt-in and never in CI. Reads ANTHROPIC_API_KEY and the LLM_MODEL_*
 * settings from apps/backend/.env. Prints the model, tokens, cost and time of
 * each call: no prompt, answer or key. Meters in memory and writes nothing to
 * the database. Costs well under a cent.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ObjectId } from "mongodb";
import { z } from "zod";

import { isLlmError, type LlmTier } from "../src/lib/adapters/llm/client";
import { DEFAULT_LLM_MODELS } from "../src/lib/adapters/llm/fake";
import { createMeteredLlmClient, dollarsToMicros } from "../src/lib/adapters/llm/metered";
import { hasPrices } from "../src/lib/adapters/llm/prices";
import { createAnthropicTransport } from "../src/lib/adapters/llm/real";
import { createMemoryLlmMeter } from "../src/lib/adapters/llm/usage";

const backendRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
try {
  process.loadEnvFile(join(backendRoot, ".env"));
} catch {
  /* checked below */
}

const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey || apiKey === "replace-with-your-api-key") {
  console.error("Set ANTHROPIC_API_KEY in apps/backend/.env");
  process.exit(1);
}

const extraction = process.env.LLM_MODEL_EXTRACTION || DEFAULT_LLM_MODELS.extraction;
const models = {
  generation: process.env.LLM_MODEL_GENERATION || DEFAULT_LLM_MODELS.generation,
  extraction,
  receipts: process.env.LLM_MODEL_RECEIPTS || extraction,
};
for (const model of Object.values(models)) {
  if (!hasPrices(model)) {
    console.error(`No prices for ${model} in LLM_PRICES`);
    process.exit(1);
  }
}

const client = createMeteredLlmClient({
  transport: createAnthropicTransport({ apiKey }),
  models,
  budgets: { userMonthlyMicros: dollarsToMicros(1), totalMonthlyMicros: dollarsToMicros(1) },
  meter: createMemoryLlmMeter(),
  log: { info: () => {}, warn: () => {} },
});

const userId = new ObjectId();
const tiers: { tier: LlmTier; kind: "ideas" | "cuisine" | "receipt" }[] = [
  { tier: "generation", kind: "ideas" },
  { tier: "extraction", kind: "cuisine" },
  { tier: "receipts", kind: "receipt" },
];

// The package builds as CommonJS, where tsx allows no top-level await.
async function main() {
  let failed = false;
  for (const { tier, kind } of tiers) {
    const started = Date.now();
    try {
      const result = await client.call(
        {
          kind,
          tier,
          system: "You answer in the JSON shape asked for.",
          content: [{ type: "text", text: "Name one vegetable." }],
          schema: z.object({ vegetable: z.string().min(1).max(60) }),
          maxTokens: 1024,
          effort: "low",
          timeoutMs: 60_000,
        },
        { userId },
      );
      console.log(
        `${tier}: ${result.model}, ${result.inputTokens} in / ${result.outputTokens} out, ` +
          `$${(result.costMicros / 1_000_000).toFixed(6)}, ${Date.now() - started} ms`,
      );
    } catch (error) {
      failed = true;
      const kindOf = isLlmError(error) ? error.kind : "unexpected";
      console.error(`${tier}: ${models[tier]} failed (${kindOf}) after ${Date.now() - started} ms`);
    }
  }
  process.exit(failed ? 1 : 0);
}

main().catch((error: unknown) => {
  console.error(`Smoke failed (${isLlmError(error) ? error.kind : "unexpected"})`);
  process.exit(1);
});
