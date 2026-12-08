import type { MeResponse } from "@todo-app/shared";
import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createLlmClient, type LlmSettings } from "../src/lib/adapters/llm";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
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
  });

  it("names the model feature in the session: on with a client, off without", async () => {
    await startTestServer();
    try {
      for (const [llm, expected] of [
        [new FakeLlmClient(), true],
        [null, false],
      ] as const) {
        const app = buildApp({ llm });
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
          expect(response.json<MeResponse>()).toMatchObject({ authenticated: true, features: { llm: expected } });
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
});
