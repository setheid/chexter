/**
 * The metered client (Phase 6 T1), over the fake transport with an
 * in-memory meter: the budgets, the worst case, one call per user and kind,
 * and the fake's own controls.
 */
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  isLlmError,
  LLM_KINDS,
  type LlmErrorKind,
  type LlmKind,
  type LlmRequest,
} from "../src/lib/adapters/llm/client";
import {
  DEFAULT_LLM_BUDGETS,
  DEFAULT_LLM_MODELS,
  FAKE_INPUT_TOKENS,
  FAKE_OUTPUT_TOKENS,
  FakeLlmClient,
} from "../src/lib/adapters/llm/fake";
import { dollarsToMicros, WORST_CASE_CHARS_PER_TOKEN, WORST_CASE_IMAGE_TOKENS } from "../src/lib/adapters/llm/metered";
import {
  costMicros,
  LLM_PRICES,
  priceKey,
  REFUSAL_FALLBACKS,
  worstCaseCostMicros,
} from "../src/lib/adapters/llm/prices";
import { createMemoryLlmMeter, nextMonthStart, utcMonth } from "../src/lib/adapters/llm/usage";

const schema = z.object({ word: z.string() });
type Answer = z.infer<typeof schema>;

function request(overrides: Partial<LlmRequest<Answer>> = {}): LlmRequest<Answer> {
  return {
    kind: "cuisine",
    tier: "extraction",
    system: "s".repeat(300),
    content: [{ type: "text", text: "t".repeat(300) }],
    schema,
    maxTokens: 1000,
    effort: "low",
    timeoutMs: 5_000,
    ...overrides,
  };
}

const NOW = new Date("2026-12-31T23:00:00.000Z");

// The input tokens `request()`'s worst case assumes: its system prompt, its turn and its schema.
const SCHEMA_CHARACTERS = JSON.stringify(betaZodOutputFormat(schema).schema).length;
const REQUEST_INPUT_TOKENS = Math.ceil((600 + SCHEMA_CHARACTERS) / WORST_CASE_CHARS_PER_TOKEN);

function setup(budgets = DEFAULT_LLM_BUDGETS) {
  const meter = createMemoryLlmMeter();
  const fake = new FakeLlmClient({ meter, budgets, now: () => NOW });
  for (const kind of LLM_KINDS) fake.respond(kind, () => ({ word: `answer for ${kind}` }));
  return { fake, meter };
}

const alice = new ObjectId();
const bob = new ObjectId();

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isLlmError(error)) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
}

// A fake call on the extraction model (Haiku 5.5).
const FAKE_CALL_MICROS = costMicros({
  model: DEFAULT_LLM_MODELS.extraction,
  inputTokens: FAKE_INPUT_TOKENS,
  outputTokens: FAKE_OUTPUT_TOKENS,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

describe("prices", () => {
  it("has a row for every default model, and for every model with refusal fallbacks and each fallback", () => {
    for (const model of [...Object.values(DEFAULT_LLM_MODELS), ...Object.entries(REFUSAL_FALLBACKS).flat(2)]) {
      expect(LLM_PRICES[model]).toBeDefined();
    }
    expect(REFUSAL_FALLBACKS[DEFAULT_LLM_MODELS.generation]).toEqual(["claude-sonnet-5"]);
  });

  it("prices a call in micro-dollars, rounded up, with Haiku's long-context rates past 100,000 tokens", () => {
    expect(worstCaseCostMicros("claude-sonnet-5-5", 1_000_000, 0)).toBe(2_000_000);
    expect(worstCaseCostMicros("claude-haiku-5-5", 3, 0)).toBe(1);
    expect(worstCaseCostMicros("claude-haiku-5-5", 100_000, 1000)).toBe(10_500);
    expect(worstCaseCostMicros("claude-haiku-5-5", 100_001, 1000)).toBe(Math.ceil(100_001 * 0.5 + 1000 * 2.5));
  });

  it("prices an unknown model at the dearest row, never under", () => {
    const unknown = worstCaseCostMicros("claude-unknown", 1000, 1000);
    for (const model of Object.keys(LLM_PRICES)) {
      expect(unknown).toBeGreaterThanOrEqual(worstCaseCostMicros(model, 1000, 1000));
    }
  });

  it("prices a dated snapshot id as the model it belongs to", () => {
    expect(priceKey("claude-haiku-5-5")).toBe("claude-haiku-5-5");
    expect(priceKey("claude-haiku-5-5-20261101")).toBe("claude-haiku-5-5");
    expect(priceKey("claude-sonnet-5@20260601")).toBe("claude-sonnet-5");
    expect(priceKey("claude-haiku-5-5-latest")).toBeUndefined();
    expect(worstCaseCostMicros("claude-haiku-5-5-20261101", 1000, 1000)).toBe(
      worstCaseCostMicros("claude-haiku-5-5", 1000, 1000),
    );
  });
});

describe("the metered client", () => {
  it("returns the fake's answer, checked, and records the call on the user's row and the app's", async () => {
    const { fake, meter } = setup();
    const result = await fake.call(request(), { userId: alice });
    expect(result).toEqual({
      value: { word: "answer for cuisine" },
      model: "claude-haiku-5-5",
      inputTokens: FAKE_INPUT_TOKENS,
      outputTokens: FAKE_OUTPUT_TOKENS,
      costMicros: FAKE_CALL_MICROS,
    });
    const month = utcMonth(NOW);
    expect(meter.rows.get(`${month}:${alice.toHexString()}`)).toEqual({
      inputTokens: 1000,
      outputTokens: 500,
      costMicros: FAKE_CALL_MICROS,
      calls: { cuisine: 1 },
    });
    expect(meter.rows.get(`${month}:total`)).toEqual(meter.rows.get(`${month}:${alice.toHexString()}`));
  });

  it("uses each tier's model", async () => {
    const { fake } = setup();
    await fake.call(request({ kind: "ideas", tier: "generation" }), { userId: alice });
    await fake.call(request({ kind: "receipt", tier: "receipts" }), { userId: alice });
    expect(fake.calls.map((call) => call.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
  });

  it("works out the worst case from the request's characters, schema, images and max tokens", () => {
    const { fake } = setup();
    const text = request();
    expect(fake.worstCaseMicros(text)).toBe(worstCaseCostMicros("claude-haiku-5-5", REQUEST_INPUT_TOKENS, 1000));
    const images = request({
      tier: "receipts",
      content: [
        { type: "image", mediaType: "image/jpeg", data: "x".repeat(10_000) },
        { type: "image", mediaType: "image/jpeg", data: "x" },
      ],
    });
    expect(fake.worstCaseMicros(images)).toBe(
      worstCaseCostMicros(
        "claude-haiku-5-5",
        Math.ceil((300 + SCHEMA_CHARACTERS) / WORST_CASE_CHARS_PER_TOKEN) + 2 * WORST_CASE_IMAGE_TOKENS,
        1000,
      ),
    );
  });

  it("adds the refusal fallback to a generation call's worst case: it runs the prompt again, billed on top", () => {
    const { fake } = setup();
    expect(fake.worstCaseMicros(request({ kind: "ideas", tier: "generation" }))).toBe(
      worstCaseCostMicros("claude-sonnet-5-5", REQUEST_INPUT_TOKENS, 1000) +
        worstCaseCostMicros("claude-sonnet-5", REQUEST_INPUT_TOKENS, 1000),
    );
    // Opus 5.5 can fall back to either Opus 5 or 4.8: the dearer counts.
    const opus = new FakeLlmClient({
      meter: createMemoryLlmMeter(),
      models: { ...DEFAULT_LLM_MODELS, generation: "claude-opus-5-5" },
    });
    expect(opus.worstCaseMicros(request({ kind: "ideas", tier: "generation" }))).toBe(
      worstCaseCostMicros("claude-opus-5-5", REQUEST_INPUT_TOKENS, 1000) +
        worstCaseCostMicros("claude-opus-5", REQUEST_INPUT_TOKENS, 1000),
    );
  });

  it("fails as unavailable, never with the database's own error, when the budget can't be read", async () => {
    const meter = createMemoryLlmMeter();
    meter.spent = () => Promise.reject(new Error("server selection timed out"));
    const fake = new FakeLlmClient({ meter });
    const error = await failureOf(fake.call(request(), { userId: alice }));
    expect(error.kind).toBe("unavailable");
    expect((error.cause as Error).message).toBe("server selection timed out");
    expect(fake.calls).toHaveLength(0);
    await expect(fake.budgetLeft(alice, 1)).rejects.toSatisfy((thrown) => isLlmError(thrown, "unavailable"));
  });

  it("refuses a call whose worst case would pass the user's cap, with the day the month turns", async () => {
    const { fake, meter } = setup({ userMonthlyMicros: 2000, totalMonthlyMicros: dollarsToMicros(20) });
    const worstCase = fake.worstCaseMicros(request());
    // Spent so far leaves just under the worst case.
    await meter.record(alice, "cuisine", { inputTokens: 0, outputTokens: 0, costMicros: 2000 - worstCase + 1 }, NOW);

    const error = await failureOf(fake.call(request(), { userId: alice }));
    expect(error.kind).toBe("budget");
    expect(error.resetsOn).toBe("2027-01-01");
    expect(nextMonthStart(NOW)).toBe("2027-01-01");
    // Refused before sending: nothing reached the model, and nothing more was metered.
    expect(fake.calls).toHaveLength(0);
    expect(meter.rows.get(`${utcMonth(NOW)}:${alice.toHexString()}`)?.calls).toEqual({ cuisine: 1 });
    // Exactly at the cap is allowed.
    await expect(fake.budgetLeft(alice, worstCase - 1)).resolves.toEqual({ ok: true, resetsOn: "2027-01-01" });
    await expect(fake.budgetLeft(alice, worstCase)).resolves.toEqual({
      ok: false,
      cap: "user",
      resetsOn: "2027-01-01",
    });
    // Another user's budget is their own.
    await expect(fake.call(request(), { userId: bob })).resolves.toBeDefined();
  });

  it("refuses a call whose worst case would pass the app's cap, for every user", async () => {
    const { fake, meter } = setup({ userMonthlyMicros: dollarsToMicros(3), totalMonthlyMicros: 5000 });
    // Bob's spending leaves the app less than Alice's worst case.
    await meter.record(
      bob,
      "ideas",
      { inputTokens: 0, outputTokens: 0, costMicros: 5000 - fake.worstCaseMicros(request()) + 1 },
      NOW,
    );
    expect((await failureOf(fake.call(request(), { userId: alice }))).kind).toBe("budget");
    // Named as the app's, so a caller asking for several users can stop.
    await expect(fake.budgetLeft(alice, fake.worstCaseMicros(request()))).resolves.toEqual({
      ok: false,
      cap: "app",
      resetsOn: "2027-01-01",
    });
    // A month on, both caps start again.
    await expect(
      new FakeLlmClient({
        meter,
        budgets: { userMonthlyMicros: 3_000_000, totalMonthlyMicros: 5000 },
        now: () => new Date("2027-01-01T00:00:00.000Z"),
      }).budgetLeft(alice, 4000),
    ).resolves.toEqual({ ok: true, resetsOn: "2027-02-01" });
  });

  it("refuses every kind once its budget is spent", async () => {
    const { fake, meter } = setup({ userMonthlyMicros: 1000, totalMonthlyMicros: dollarsToMicros(20) });
    await meter.record(alice, "ideas", { inputTokens: 0, outputTokens: 0, costMicros: 1000 }, NOW);
    for (const kind of LLM_KINDS) {
      expect((await failureOf(fake.call(request({ kind }), { userId: alice }))).kind).toBe("budget");
    }
  });

  it("runs one call per user and kind at a time", async () => {
    const { fake } = setup();
    fake.setDelay("cuisine", 50);
    const first = fake.call(request(), { userId: alice });
    expect((await failureOf(fake.call(request(), { userId: alice }))).kind).toBe("busy");
    // Another kind, or another user, isn't held up.
    fake.setDelay("combines", 0);
    await expect(fake.call(request({ kind: "combines" }), { userId: alice })).resolves.toBeDefined();
    await expect(fake.call(request(), { userId: bob })).resolves.toBeDefined();
    await first;
    // Once it's done, the next may run.
    await expect(fake.call(request(), { userId: alice })).resolves.toBeDefined();
  });

  it("releases the lock when a call fails", async () => {
    const { fake } = setup();
    fake.failNext({ kind: "cuisine", as: "unavailable" });
    expect((await failureOf(fake.call(request(), { userId: alice }))).kind).toBe("unavailable");
    await expect(fake.call(request(), { userId: alice })).resolves.toBeDefined();
  });

  it("fails an answer that doesn't fit the schema as invalid, and meters it", async () => {
    const { fake, meter } = setup();
    fake.respond("cuisine", () => ({ word: 7 }));
    expect((await failureOf(fake.call(request(), { userId: alice }))).kind).toBe("invalid");
    expect(meter.rows.get(`${utcMonth(NOW)}:total`)?.costMicros).toBe(FAKE_CALL_MICROS);
  });
});

describe("the fake", () => {
  it.each<LlmErrorKind>(["budget", "busy", "unavailable", "refused", "invalid", "timeout"])(
    "fails the next call as %s, then answers again",
    async (as) => {
      const { fake } = setup();
      fake.failNext({ kind: "cuisine", as });
      const error = await failureOf(fake.call(request(), { userId: alice }));
      expect(error.kind).toBe(as);
      if (as === "budget") expect(error.resetsOn).toMatch(/^\d{4}-\d{2}-01$/);
      await expect(fake.call(request(), { userId: alice })).resolves.toBeDefined();
    },
  );

  it("bills a failure the API answered (a refusal, a cut-off answer), not one it never took", async () => {
    const { fake, meter } = setup();
    const total = () => meter.rows.get(`${utcMonth(NOW)}:total`)?.costMicros ?? 0;
    fake.failNext({ kind: "cuisine", as: "refused" });
    await failureOf(fake.call(request(), { userId: alice }));
    expect(total()).toBe(FAKE_CALL_MICROS);
    fake.failNext({ kind: "cuisine", as: "unavailable" });
    await failureOf(fake.call(request(), { userId: alice }));
    expect(total()).toBe(FAKE_CALL_MICROS);
  });

  it("bills a call cut off part way at its worst case: the API may have billed it, and reports nothing", async () => {
    const { fake, meter } = setup();
    const total = () => meter.rows.get(`${utcMonth(NOW)}:total`)?.costMicros ?? 0;
    const worstCase = fake.worstCaseMicros(request());
    fake.failNext({ kind: "cuisine", as: "timeout" });
    await failureOf(fake.call(request(), { userId: alice }));
    expect(total()).toBe(worstCase);

    // Past the request's time limit, and when the caller's signal aborts.
    fake.setDelay("cuisine", 5_000);
    expect((await failureOf(fake.call(request({ timeoutMs: 20 }), { userId: alice }))).kind).toBe("timeout");
    expect(total()).toBe(2 * worstCase);
    const controller = new AbortController();
    const call = fake.call(request(), { userId: alice, signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    expect((await failureOf(call)).kind).toBe("timeout");
    expect(total()).toBe(3 * worstCase);
    // Counted as calls, with no tokens claimed.
    expect(meter.rows.get(`${utcMonth(NOW)}:total`)).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });

  it("answers each kind through its responder, from the request, and logs every request", async () => {
    const { fake } = setup();
    fake.respond("combines", (sent) => ({ word: sent.content.length === 1 ? "one" : "many" }));
    const result = await fake.call(request({ kind: "combines" }), { userId: alice });
    expect(result.value).toEqual({ word: "one" });
    expect(fake.calls).toEqual([
      {
        kind: "combines",
        model: "claude-haiku-5-5",
        request: expect.objectContaining({ kind: "combines" }) as unknown,
      },
    ]);
  });

  it("holds a kind's answers for its delay, and a timeout cuts the delay short", async () => {
    const { fake } = setup();
    fake.setDelay("cuisine", 40);
    const started = Date.now();
    await fake.call(request(), { userId: alice });
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);

    fake.setDelay("cuisine", 5_000);
    expect((await failureOf(fake.call(request({ timeoutMs: 20 }), { userId: alice }))).kind).toBe("timeout");
  });

  it("fails loudly on a kind with no responder, and bills it at its worst case, as any transport that throws", async () => {
    const meter = createMemoryLlmMeter();
    const fake = new FakeLlmClient({ meter, now: () => NOW });
    // Every kind has a responder since T10, so a kind the fake has never heard of stands in for a new one.
    const unknownKind = "notYetAnswered" as LlmKind;
    expect((await failureOf(fake.call(request({ kind: unknownKind }), { userId: alice }))).kind).toBe("unavailable");
    expect(meter.rows.get(`${utcMonth(NOW)}:total`)?.costMicros).toBe(fake.worstCaseMicros(request()));
  });
});
