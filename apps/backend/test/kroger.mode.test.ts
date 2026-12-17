import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createKrogerClient, type KrogerSettings } from "../src/lib/adapters/kroger";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";

const log = { info: () => {}, warn: () => {} };
const settings = (overrides: Partial<KrogerSettings>): KrogerSettings => ({
  mode: "off",
  productsDailyBudget: 8000,
  locationsDailyBudget: 1200,
  cartDailyBudget: 4000,
  ...overrides,
});

describe("Kroger mode", () => {
  it("picks no client for off, the fake for fake, and a real one for real", () => {
    expect(createKrogerClient(settings({ mode: "off" }), log)).toBeNull();
    expect(createKrogerClient(settings({ mode: "fake" }), log)).toBeInstanceOf(FakeKrogerClient);
    const real = createKrogerClient(settings({ mode: "real", clientId: "id", clientSecret: "secret" }), log);
    expect(real).not.toBeNull();
    expect(real).not.toBeInstanceOf(FakeKrogerClient);
  });

  it("refuses real without credentials", () => {
    expect(() => createKrogerClient(settings({ mode: "real" }), log)).toThrow(/KROGER_CLIENT_ID/);
  });

  it("gives the app no client while KROGER_MODE is off, and takes one as a test seam", async () => {
    const off = buildApp();
    await off.ready();
    expect(off.kroger).toBeNull();
    await off.close();

    const fake = new FakeKrogerClient();
    const withFake = buildApp({ kroger: fake });
    await withFake.ready();
    expect(withFake.kroger).toBe(fake);
    await withFake.close();
  });
});
