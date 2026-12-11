import http from "node:http";

import type { MeResponse } from "@todo-app/shared";
import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { buildApp } from "../src/app";
import { createLlmClient, isLlmError, type LlmSettings } from "../src/lib/adapters/llm";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { createMemoryLlmMeter } from "../src/lib/adapters/llm/usage";
import { startTestServer, stopTestServer, createUserSession, originHeaders } from "./helpers/server";

const log = { info: () => {}, warn: () => {} };
const settings = (overrides: Partial<LlmSettings>): LlmSettings => ({
  mode: "off",
  userMonthlyBudgetUsd: 3,
  totalMonthlyBudgetUsd: 20,
  ...overrides,
});

describe("LLM mode", () => {
  it("picks no client for off, the fake for fake, and a real one for real", () => {
    expect(createLlmClient(settings({ mode: "off" }), log)).toBeNull();
    expect(createLlmClient(settings({ mode: "fake" }), log)).toBeInstanceOf(FakeLlmClient);
    const real = createLlmClient(settings({ mode: "real", apiKey: "key" }), log);
    expect(real).not.toBeNull();
    expect(real).not.toBeInstanceOf(FakeLlmClient);
  });

  it("refuses real without a key, or with a model that has no prices", () => {
    expect(() => createLlmClient(settings({ mode: "real" }), log)).toThrow(/ANTHROPIC_API_KEY/);
    expect(() =>
      createLlmClient(settings({ mode: "real", apiKey: "key", models: { receipts: "claude-unpriced" } }), log),
    ).toThrow(/claude-unpriced/);
    expect(() =>
      createLlmClient(settings({ mode: "real", apiKey: "key", models: { generation: "claude-sonnet-5" } }), log),
    ).toThrow(/REFUSAL_FALLBACKS/);
  });

  it("names the model feature in the session: on with a client, off without", async () => {
    await startTestServer();
    try {
      for (const [llm, expected] of [
        [new FakeLlmClient(), true],
        [null, false],
      ] as const) {
        const app = buildApp({ llm, receiptPhotos: true });
        try {
          await app.ready();
          expect(app.llm).toBe(llm);
          const user = await createUserSession(app);
          const response = await app.inject({
            method: "GET",
            url: "/api/auth/session",
            cookies: user.cookies,
            headers: originHeaders,
          });
          expect(response.json<MeResponse>()).toMatchObject({
            authenticated: true,
            features: { llm: expected, receiptPhotos: expected },
          });
        } finally {
          await app.close();
        }
      }
    } finally {
      await stopTestServer();
    }
  });

  it("gives the app no client while LLM_MODE is off, and closes the one it has", async () => {
    const off = buildApp();
    await off.ready();
    expect(off.llm).toBeNull();
    await off.close();

    const fake = new FakeLlmClient();
    let closed = 0;
    const close = fake.close.bind(fake);
    fake.close = () => {
      closed += 1;
      close();
    };
    const app = buildApp({ llm: fake });
    await app.ready();
    await app.close();
    expect(closed).toBe(1);
  });

  it("aborts a call in flight when the server starts closing, not once its request is done", async () => {
    const fake = new FakeLlmClient({ meter: createMemoryLlmMeter() });
    fake.respond("cuisine", () => ({ word: "late" }));
    fake.setDelay("cuisine", 60_000);
    const app = buildApp({ llm: fake });
    const failures: string[] = [];
    app.get("/test/llm-call", async () => {
      try {
        await fake.call(
          {
            kind: "cuisine",
            tier: "extraction",
            system: "s",
            content: [{ type: "text", text: "t" }],
            schema: z.object({ word: z.string() }),
            maxTokens: 100,
            effort: "low",
            timeoutMs: 60_000,
          },
          { userId: new ObjectId() },
        );
      } catch (error) {
        if (isLlmError(error)) failures.push(error.kind);
      }
      return { done: true };
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("expected a port");
    // A plain request with no keep-alive, so the closing server isn't also held open by an idle socket.
    const pending = new Promise<number>((resolve, reject) => {
      http
        .get({ port: address.port, host: "127.0.0.1", path: "/test/llm-call", agent: false }, (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        })
        .on("error", reject);
    });
    while (fake.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));

    const started = Date.now();
    await app.close();
    // The request ended because its call was aborted, long before the call's own 60-second limit.
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await pending).toBe(200);
    expect(failures).toEqual(["timeout"]);
  });
});
