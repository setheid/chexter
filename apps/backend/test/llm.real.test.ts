/**
 * The real model transport (Phase 6 T1) behind the metered client. Every
 * test answers through the SDK's `fetch` option with responses in the API's
 * shape: none touches the network. Answers are invented.
 */
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { isLlmError, type LlmLog, type LlmRequest } from "../src/lib/adapters/llm/client";
import { DEFAULT_LLM_BUDGETS, DEFAULT_LLM_MODELS } from "../src/lib/adapters/llm/fake";
import { createMeteredLlmClient } from "../src/lib/adapters/llm/metered";
import { createAnthropicTransport, SERVER_SIDE_FALLBACK_BETA } from "../src/lib/adapters/llm/real";
import { createMemoryLlmMeter, utcMonth } from "../src/lib/adapters/llm/usage";

const schema = z.object({ vegetable: z.string().min(1).max(20) });

function request(overrides: Partial<LlmRequest<z.infer<typeof schema>>> = {}): LlmRequest<z.infer<typeof schema>> {
  return {
    kind: "cuisine",
    tier: "extraction",
    system: "Answer in JSON.",
    content: [{ type: "text", text: "Name one vegetable." }],
    schema,
    maxTokens: 1000,
    effort: "low",
    timeoutMs: 5_000,
    ...overrides,
  };
}

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };
type Reply = (sent: Sent, n: number, signal: AbortSignal | undefined) => Response | Promise<Response>;

function message(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg_example",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: JSON.stringify({ vegetable: "fennel" }) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    ...overrides,
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const apiError = (status: number, type: string) =>
  // retry-after-ms keeps the SDK's retries from waiting in tests.
  json({ type: "error", error: { type, message: "Example error" } }, status, { "retry-after-ms": "1" });

function hang(signal: AbortSignal | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), {
      once: true,
    });
  });
}

function setup(reply: Reply) {
  const sent: Sent[] = [];
  const logs: { fields: Record<string, unknown>; message: string }[] = [];
  const log: LlmLog = {
    info: (fields, message) => logs.push({ fields, message }),
    warn: (fields, message) => logs.push({ fields, message }),
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const entry: Sent = {
      url,
      headers: new Headers(init?.headers),
      // The SDK sends its JSON body as a string.
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
    };
    sent.push(entry);
    return reply(entry, sent.length, init?.signal ?? undefined);
  };
  const meter = createMemoryLlmMeter();
  const client = createMeteredLlmClient({
    transport: createAnthropicTransport({ apiKey: "test-key", fetch }),
    models: DEFAULT_LLM_MODELS,
    budgets: DEFAULT_LLM_BUDGETS,
    meter,
    log,
  });
  return { client, sent, logs, meter };
}

const userId = new ObjectId();

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isLlmError(error)) return error.kind;
    throw error;
  }
  throw new Error("expected the call to fail");
}

describe("the real transport", () => {
  it("sends a structured-output request and returns the checked answer, priced", async () => {
    const { client, sent } = setup(() => json(message()));
    const result = await client.call(request(), { userId });

    expect(result).toEqual({
      value: { vegetable: "fennel" },
      model: "claude-haiku-5-5",
      inputTokens: 1000,
      outputTokens: 200,
      // Haiku 5.5: 1,000 × $0.10 + 200 × $0.50 per million.
      costMicros: 200,
    });
    expect(sent).toHaveLength(1);
    const [{ url, headers, body }] = sent;
    expect(url).toMatch(/\/v1\/messages/);
    // This SDK sends the key as a bearer token.
    expect(headers.get("authorization")).toBe("Bearer test-key");
    expect(body).toMatchObject({
      model: "claude-haiku-5-5",
      max_tokens: 1000,
      system: "Answer in JSON.",
      messages: [{ role: "user", content: [{ type: "text", text: "Name one vegetable." }] }],
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    expect(body).not.toHaveProperty("fallbacks");
    expect(body).not.toHaveProperty("thinking");
    expect(headers.get("anthropic-beta") ?? "").not.toContain(SERVER_SIDE_FALLBACK_BETA);
  });

  it("sends images as base64 blocks", async () => {
    const { client, sent } = setup(() => json(message()));
    await client.call(
      request({
        kind: "receipt",
        tier: "receipts",
        content: [{ type: "image", mediaType: "image/jpeg", data: "AAAA" }],
      }),
      { userId },
    );
    expect(sent[0].body.messages).toEqual([
      {
        role: "user",
        content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } }],
      },
    ]);
  });

  it("opts generation requests into the server-side refusal fallback, and prices each model that ran as itself", async () => {
    const { client, sent, meter } = setup(() =>
      json(
        message({
          model: "claude-sonnet-5",
          content: [
            { type: "text", text: '{"vege' },
            { type: "fallback", from: { model: "claude-sonnet-5-5" }, to: { model: "claude-sonnet-5" } },
            { type: "text", text: JSON.stringify({ vegetable: "leek" }) },
          ],
          usage: {
            input_tokens: 1000,
            output_tokens: 400,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            iterations: [
              {
                type: "message",
                model: "claude-sonnet-5-5",
                input_tokens: 1000,
                output_tokens: 100,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
              {
                type: "fallback_message",
                model: "claude-sonnet-5",
                input_tokens: 1000,
                output_tokens: 400,
                cache_read_input_tokens: 500,
                cache_creation_input_tokens: 0,
              },
            ],
          },
        }),
      ),
    );
    const result = await client.call(request({ kind: "ideas", tier: "generation", effort: "medium" }), { userId });

    expect(sent[0].body).toMatchObject({ model: "claude-sonnet-5-5", fallbacks: "default" });
    expect(sent[0].headers.get("anthropic-beta")).toContain(SERVER_SIDE_FALLBACK_BETA);
    // The text after the fallback is the answer.
    expect(result.value).toEqual({ vegetable: "leek" });
    expect(result.model).toBe("claude-sonnet-5");
    // Sonnet 5.5: 1,000 × $2 + 100 × $10 = 3,000. Sonnet 5: 1,000 × $2 + 400 × $10 + 500 × $0.20 = 6,100.
    expect(result.costMicros).toBe(9100);
    expect(result.inputTokens).toBe(2500);
    expect(result.outputTokens).toBe(500);
    expect((await meter.spent(userId, utcMonth(new Date()))).user).toBe(9100);
  });

  it("prices the requested model's attempt as the model sent, whatever id the API echoes", async () => {
    const { client } = setup(() =>
      json(
        message({
          model: "claude-sonnet-5",
          content: [
            { type: "fallback", from: { model: "claude-sonnet-5-5" }, to: { model: "claude-sonnet-5" } },
            { type: "text", text: JSON.stringify({ vegetable: "leek" }) },
          ],
          usage: {
            input_tokens: 1000,
            output_tokens: 100,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            iterations: [
              // No model on the declined attempt: it's the one requested, not the top-level (fallback) model.
              {
                type: "message",
                model: null,
                input_tokens: 1000,
                output_tokens: 0,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
              {
                type: "fallback_message",
                model: "claude-sonnet-5-20260601",
                input_tokens: 1000,
                output_tokens: 100,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
            ],
          },
        }),
      ),
    );
    const result = await client.call(request({ kind: "ideas", tier: "generation" }), { userId });
    // Sonnet 5.5: 1,000 × $2 = 2,000. Sonnet 5's snapshot, as Sonnet 5: 1,000 × $2 + 100 × $10 = 3,000.
    expect(result.costMicros).toBe(5000);
  });

  it("prices a dated id echoed for the model sent as that model, not the dearest", async () => {
    const { client } = setup(() => json(message({ model: "claude-haiku-5-5-20261101" })));
    expect((await client.call(request(), { userId })).costMicros).toBe(200);
  });

  it.each([
    ["a refusal", message({ content: [], stop_reason: "refusal" }), "refused"],
    [
      "an answer cut off at max_tokens",
      message({ content: [{ type: "text", text: '{"veg' }], stop_reason: "max_tokens" }),
      "invalid",
    ],
    ["an answer that isn't JSON", message({ content: [{ type: "text", text: "fennel" }] }), "invalid"],
    ["an answer that fails the schema", message({ content: [{ type: "text", text: '{"vegetable":""}' }] }), "invalid"],
  ])("fails %s once, unretried, and still meters it", async (_name, body, kind) => {
    const { client, sent, meter } = setup(() => json(body));
    expect(await failureOf(client.call(request(), { userId }))).toBe(kind);
    expect(sent).toHaveLength(1);
    expect(meter.rows.get(`${utcMonth(new Date())}:total`)).toMatchObject({
      inputTokens: 1000,
      outputTokens: 200,
      costMicros: 200,
      calls: { cuisine: 1 },
    });
  });

  it.each([
    [429, "rate_limit_error", "busy"],
    [529, "overloaded_error", "busy"],
    [500, "api_error", "unavailable"],
  ])("retries %i twice, then fails as %s", async (status, type, kind) => {
    const { client, sent, meter } = setup(() => apiError(status, type));
    expect(await failureOf(client.call(request(), { userId }))).toBe(kind);
    expect(sent).toHaveLength(3);
    // Counted as a call, with nothing used.
    expect(meter.rows.get(`${utcMonth(new Date())}:${userId.toHexString()}`)).toMatchObject({
      costMicros: 0,
      calls: { cuisine: 1 },
    });
  });

  it("recovers when a retry succeeds", async () => {
    const { client, sent } = setup((_sent, n) => (n === 1 ? apiError(529, "overloaded_error") : json(message())));
    expect((await client.call(request(), { userId })).value).toEqual({ vegetable: "fennel" });
    expect(sent).toHaveLength(2);
  });

  it("fails a connection error as unavailable", async () => {
    const { client } = setup(() => Promise.reject(new TypeError("fetch failed")));
    expect(await failureOf(client.call(request(), { userId }))).toBe("unavailable");
  });

  it("fails as timeout past the request's time limit, and meters it at its worst case", async () => {
    const { client, meter, logs } = setup((_sent, _n, signal) => hang(signal));
    const started = Date.now();
    expect(await failureOf(client.call(request({ timeoutMs: 50 }), { userId }))).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(4_000);
    // The API may have billed a call cut off part way, though it reports nothing.
    const worstCase = client.worstCaseMicros(request());
    expect(worstCase).toBeGreaterThan(0);
    expect(meter.rows.get(`${utcMonth(new Date())}:total`)).toMatchObject({
      costMicros: worstCase,
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(logs[0].fields).toMatchObject({ outcome: "timeout", costMicros: worstCase, costEstimated: true });
  });

  it("fails as timeout when the caller's signal aborts, and when the client closes", async () => {
    const first = setup((_sent, _n, signal) => hang(signal));
    const controller = new AbortController();
    const call = first.client.call(request(), { userId, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    expect(await failureOf(call)).toBe("timeout");

    expect(first.meter.rows.get(`${utcMonth(new Date())}:total`)?.costMicros).toBe(
      first.client.worstCaseMicros(request()),
    );

    const second = setup((_sent, _n, signal) => hang(signal));
    const pending = second.client.call(request(), { userId });
    setTimeout(() => second.client.close(), 20);
    expect(await failureOf(pending)).toBe("timeout");
    // A closed client sends nothing more.
    expect(await failureOf(second.client.call(request({ kind: "combines" }), { userId }))).toBe("timeout");
    expect(second.sent).toHaveLength(1);
  });

  it("logs the kind, model, tokens, cost, duration and stop reason, and no prompt or answer", async () => {
    const { client, logs } = setup(() => json(message()));
    await client.call(request({ system: "SECRET-SYSTEM", content: [{ type: "text", text: "SECRET-PROMPT" }] }), {
      userId,
    });
    expect(logs).toEqual([
      {
        message: "Model call",
        fields: {
          kind: "cuisine",
          model: "claude-haiku-5-5",
          inputTokens: 1000,
          outputTokens: 200,
          costMicros: 200,
          durationMs: expect.any(Number) as number,
          stopReason: "end_turn",
          outcome: "ok",
        },
      },
    ]);
    const text = JSON.stringify(logs);
    for (const secret of ["SECRET-SYSTEM", "SECRET-PROMPT", "fennel"]) expect(text).not.toContain(secret);
  });
});
