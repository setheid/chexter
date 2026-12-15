/**
 * Runs one kind's invented cases (llm-evals.ts) against the live model and
 * prints how many passed, with the cost and time (Phase 6 T1's scaffolding;
 * later tasks add the cases).
 *
 *   pnpm llm:eval -- --kind <kind>
 *
 * Opt-in and never in CI. Reads ANTHROPIC_API_KEY and the LLM_MODEL_*
 * settings from apps/backend/.env. Prints counts, costs and times, and the
 * names of failing cases: never a prompt or an answer. Meters in memory,
 * writes nothing to the database, and stops once the run has cost
 * --max-usd (default 2).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ObjectId } from "mongodb";

import { isLlmError, LLM_KINDS, type LlmKind } from "../src/lib/adapters/llm/client";
import { DEFAULT_LLM_MODELS } from "../src/lib/adapters/llm/fake";
import { createMeteredLlmClient, dollarsToMicros } from "../src/lib/adapters/llm/metered";
import { createAnthropicTransport } from "../src/lib/adapters/llm/real";
import { createMemoryLlmMeter, utcMonth } from "../src/lib/adapters/llm/usage";
import { EVAL_SUITES } from "./llm-evals";

const backendRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
try {
  process.loadEnvFile(join(backendRoot, ".env"));
} catch {
  /* checked below */
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const kind = argument("--kind") as LlmKind | undefined;
if (!kind || !(LLM_KINDS as readonly string[]).includes(kind)) {
  console.error(`Pass --kind <${LLM_KINDS.join(" | ")}>`);
  process.exit(1);
}
const suite = EVAL_SUITES[kind];
if (!suite) {
  console.error(`No eval cases for "${kind}" yet.`);
  process.exit(1);
}
const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey || apiKey === "replace-with-your-api-key") {
  console.error("Set ANTHROPIC_API_KEY in apps/backend/.env");
  process.exit(1);
}
// Present without a value (or with one that isn't a number) is a mistake, not the default.
const maxUsd = process.argv.includes("--max-usd") ? Number(argument("--max-usd")) : 2;
if (!Number.isFinite(maxUsd) || maxUsd <= 0) {
  console.error("Pass --max-usd <dollars>, a number above 0 (default 2)");
  process.exit(1);
}

const extraction = process.env.LLM_MODEL_EXTRACTION || DEFAULT_LLM_MODELS.extraction;
const meter = createMemoryLlmMeter();
const client = createMeteredLlmClient({
  transport: createAnthropicTransport({ apiKey }),
  models: {
    generation: process.env.LLM_MODEL_GENERATION || DEFAULT_LLM_MODELS.generation,
    extraction,
    receipts: process.env.LLM_MODEL_RECEIPTS || extraction,
  },
  // The run's own cap: a call that could pass it is refused, as the app refuses one past a budget.
  budgets: { userMonthlyMicros: dollarsToMicros(maxUsd), totalMonthlyMicros: dollarsToMicros(maxUsd) },
  meter,
  log: { info: () => {}, warn: () => {} },
});

/**
 * An unexpected error as the run prints it: its type, and the first place in
 * this repo's code it was thrown from, with the call that led there. Never
 * its message, which may quote the model's answer.
 */
function whereThrown(error: unknown): string {
  if (!(error instanceof Error)) return `a thrown ${typeof error}`;
  const frames = (error.stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => /\((.*):(\d+):\d+\)$|at (.*):(\d+):\d+$/.exec(line.trim()))
    .flatMap((match) => (match ? [`${match[1] ?? match[3]}:${match[2] ?? match[4]}`] : []))
    .filter((frame) => !frame.includes("node_modules") && !frame.startsWith("node:"))
    .map((frame) => frame.replace(/^.*?\/(apps|packages)\//, "$1/"))
    .slice(0, 3);
  return `${error.name} at ${frames.join(" ← ") || "an unknown place"}`;
}

/** Each label once, with how often it came up, in the order first seen. */
function tally(labels: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return counts;
}

// The package builds as CommonJS, where tsx allows no top-level await.
async function main(cases: NonNullable<typeof suite>) {
  const userId = new ObjectId();
  const counts = { passed: 0, failed: 0, errors: 0 };
  const started = Date.now();
  for (const testCase of cases()) {
    const caseStarted = Date.now();
    try {
      const result = await client.call(testCase.request, { userId });
      const checked = testCase.check(result.value);
      const failures = typeof checked === "boolean" ? (checked ? [] : null) : checked;
      if (failures?.length === 0) {
        counts.passed += 1;
      } else {
        counts.failed += 1;
        console.log(`fail: ${testCase.name} (${Date.now() - caseStarted} ms)`);
        // Our own labels, each with how often it came up: never the model's text.
        for (const [label, times] of tally(failures ?? [])) {
          console.log(`  - ${label}${times > 1 ? ` (×${times})` : ""}`);
        }
      }
    } catch (error) {
      if (isLlmError(error, "budget")) {
        console.log(`Stopped: the run reached its $${maxUsd} cap.`);
        break;
      }
      counts.errors += 1;
      console.log(`error: ${testCase.name} (${isLlmError(error) ? error.kind : "unexpected"})`);
      if (!isLlmError(error)) console.log(`  - ${whereThrown(error)}`);
    }
  }
  // Failed calls included: the meter counts every call that reached the API.
  const { user: costMicros } = await meter.spent(userId, utcMonth(new Date()));
  console.log(
    `${kind}: ${counts.passed} passed, ${counts.failed} failed, ${counts.errors} errors; ` +
      `$${(costMicros / 1_000_000).toFixed(4)}, ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
}

main(suite).catch((error: unknown) => {
  console.error(`Eval failed (${isLlmError(error) ? error.kind : "unexpected"})`);
  process.exit(1);
});
