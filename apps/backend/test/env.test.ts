import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  envSchema,
  EXAMPLE_ANTHROPIC_API_KEY,
  EXAMPLE_COOKIE_SECRET,
  EXAMPLE_KROGER_CLIENT_ID,
  EXAMPLE_KROGER_CLIENT_SECRET,
} from "../src/config/env";

const base = { MONGODB_URI: "mongodb://127.0.0.1:27017" };

describe("environment schema", () => {
  it("refuses the example cookie secret from .env.example", () => {
    const parsed = envSchema.safeParse({ ...base, COOKIE_SECRET: EXAMPLE_COOKIE_SECRET });
    expect(parsed.success).toBe(false);
    expect(Object.keys(parsed.error!.flatten().fieldErrors)).toEqual(["COOKIE_SECRET"]);
  });

  it("accepts a generated cookie secret", () => {
    expect(envSchema.safeParse({ ...base, COOKIE_SECRET: "a-generated-secret-of-some-length" }).success).toBe(true);
  });
});

describe("Kroger settings", () => {
  const withSecret = { ...base, COOKIE_SECRET: "a-generated-secret-of-some-length" };
  const errors = (env: Record<string, string>) => {
    const parsed = envSchema.safeParse({ ...withSecret, ...env });
    return parsed.success ? null : parsed.error.flatten().fieldErrors;
  };

  it("defaults to off, with the default budgets, and needs nothing", () => {
    const parsed = envSchema.parse(withSecret);
    expect(parsed).toMatchObject({
      KROGER_MODE: "off",
      KROGER_PRODUCTS_DAILY_BUDGET: 8000,
      KROGER_LOCATIONS_DAILY_BUDGET: 1200,
    });
    expect(errors({ KROGER_MODE: "fake" })).toBeNull();
  });

  it("refuses a mode it doesn't know", () => {
    expect(Object.keys(errors({ KROGER_MODE: "live" }) ?? {})).toEqual(["KROGER_MODE"]);
  });

  it("stops real mode without credentials", () => {
    expect(Object.keys(errors({ KROGER_MODE: "real" }) ?? {}).sort()).toEqual([
      "KROGER_CLIENT_ID",
      "KROGER_CLIENT_SECRET",
    ]);
  });

  it("stops real mode while the credentials are .env.example's", () => {
    const found = errors({
      KROGER_MODE: "real",
      KROGER_CLIENT_ID: EXAMPLE_KROGER_CLIENT_ID,
      KROGER_CLIENT_SECRET: EXAMPLE_KROGER_CLIENT_SECRET,
    });
    expect(found?.KROGER_CLIENT_ID).toEqual(["KROGER_CLIENT_ID is still the example value"]);
    expect(found?.KROGER_CLIENT_SECRET).toEqual(["KROGER_CLIENT_SECRET is still the example value"]);
  });

  it("accepts real mode with credentials, and budgets as numbers", () => {
    const parsed = envSchema.parse({
      ...withSecret,
      KROGER_MODE: "real",
      KROGER_CLIENT_ID: "an-id",
      KROGER_CLIENT_SECRET: "a-secret",
      KROGER_PRODUCTS_DAILY_BUDGET: "100",
    });
    expect(parsed.KROGER_PRODUCTS_DAILY_BUDGET).toBe(100);
    expect(errors({ KROGER_PRODUCTS_DAILY_BUDGET: "0" })).not.toBeNull();
  });
});

describe("Kroger cart settings (Phase 7 T2)", () => {
  const withSecret = { ...base, COOKIE_SECRET: "a-generated-secret-of-some-length" };
  const errors = (env: Record<string, string>) => {
    const parsed = envSchema.safeParse({ ...withSecret, ...env });
    return parsed.success ? null : parsed.error.flatten().fieldErrors;
  };

  it("defaults the cart budget under Kroger's reported 5,000, and reads it as a number", () => {
    const parsed = envSchema.parse(withSecret);
    expect(parsed.KROGER_CART_DAILY_BUDGET).toBe(4000);
    expect(parsed.TOKEN_ENC_KEY).toBeUndefined();
    expect(parsed.KROGER_REDIRECT_URI).toBeUndefined();
    expect(envSchema.parse({ ...withSecret, KROGER_CART_DAILY_BUDGET: "25" }).KROGER_CART_DAILY_BUDGET).toBe(25);
    expect(Object.keys(errors({ KROGER_CART_DAILY_BUDGET: "0" }) ?? {})).toEqual(["KROGER_CART_DAILY_BUDGET"]);
  });

  it("takes a key that is base64 of exactly 32 bytes, and refuses any other", () => {
    expect(errors({ TOKEN_ENC_KEY: randomBytes(32).toString("base64") })).toBeNull();
    for (const bad of [randomBytes(16).toString("base64"), randomBytes(32).toString("hex"), "not-a-key"]) {
      expect(errors({ TOKEN_ENC_KEY: bad })?.TOKEN_ENC_KEY).toEqual([
        "TOKEN_ENC_KEY must be base64 of exactly 32 bytes",
      ]);
    }
  });

  it("reads a blank key or callback as unset", () => {
    const parsed = envSchema.parse({ ...withSecret, TOKEN_ENC_KEY: "", KROGER_REDIRECT_URI: " " });
    expect(parsed.TOKEN_ENC_KEY).toBeUndefined();
    expect(parsed.KROGER_REDIRECT_URI).toBeUndefined();
  });

  it("never stops startup over the callback, even the probe's old one, in either mode", () => {
    for (const mode of ["real", "fake"]) {
      for (const uri of [
        "http://localhost:3001/kroger/callback",
        "not a url",
        "http://app.example.com/api/kroger/callback",
      ]) {
        expect(
          errors({
            KROGER_MODE: mode,
            KROGER_CLIENT_ID: "an-id",
            KROGER_CLIENT_SECRET: "a-secret",
            KROGER_REDIRECT_URI: uri,
          }),
        ).toBeNull();
      }
    }
  });

  it("starts real mode without the key or the callback: the cart sign-in is off, not the server", () => {
    expect(errors({ KROGER_MODE: "real", KROGER_CLIENT_ID: "an-id", KROGER_CLIENT_SECRET: "a-secret" })).toBeNull();
  });
});

describe("model settings", () => {
  const withSecret = { ...base, COOKIE_SECRET: "a-generated-secret-of-some-length" };
  const errors = (env: Record<string, string>) => {
    const parsed = envSchema.safeParse({ ...withSecret, ...env });
    return parsed.success ? null : parsed.error.flatten().fieldErrors;
  };

  it("defaults to off, with the default models and budgets, and needs nothing", () => {
    expect(envSchema.parse(withSecret)).toMatchObject({
      LLM_MODE: "off",
      LLM_MODEL_GENERATION: "claude-sonnet-5-5",
      LLM_MODEL_EXTRACTION: "claude-haiku-5-5",
      LLM_USER_MONTHLY_BUDGET_USD: 3,
      LLM_TOTAL_MONTHLY_BUDGET_USD: 20,
    });
    expect(errors({ LLM_MODE: "fake" })).toBeNull();
    expect(envSchema.parse(withSecret).LLM_MODEL_RECEIPTS).toBeUndefined();
    // Off and fake don't check models against the price table.
    expect(errors({ LLM_MODE: "fake", LLM_MODEL_GENERATION: "claude-unpriced" })).toBeNull();
  });

  it("refuses a mode it doesn't know, and a budget that isn't a positive amount", () => {
    expect(Object.keys(errors({ LLM_MODE: "live" }) ?? {})).toEqual(["LLM_MODE"]);
    expect(Object.keys(errors({ LLM_USER_MONTHLY_BUDGET_USD: "0" }) ?? {})).toEqual(["LLM_USER_MONTHLY_BUDGET_USD"]);
    expect(Object.keys(errors({ LLM_TOTAL_MONTHLY_BUDGET_USD: "lots" }) ?? {})).toEqual([
      "LLM_TOTAL_MONTHLY_BUDGET_USD",
    ]);
  });

  it("stops real mode without a key, or with .env.example's", () => {
    expect(errors({ LLM_MODE: "real" })?.ANTHROPIC_API_KEY).toEqual([
      "ANTHROPIC_API_KEY is required when LLM_MODE is real",
    ]);
    expect(errors({ LLM_MODE: "real", ANTHROPIC_API_KEY: EXAMPLE_ANTHROPIC_API_KEY })?.ANTHROPIC_API_KEY).toEqual([
      "ANTHROPIC_API_KEY is still the example value",
    ]);
  });

  it("stops real mode with a model that has no prices", () => {
    const found = errors({
      LLM_MODE: "real",
      ANTHROPIC_API_KEY: "a-key",
      LLM_MODEL_GENERATION: "claude-unpriced",
      LLM_MODEL_RECEIPTS: "claude-also-unpriced",
    });
    expect(Object.keys(found ?? {}).sort()).toEqual(["LLM_MODEL_GENERATION", "LLM_MODEL_RECEIPTS"]);
  });

  it("stops real mode with a generation model whose refusal fallbacks it doesn't know", () => {
    // Priced, but not in REFUSAL_FALLBACKS: its worst case couldn't count the fallback.
    expect(
      errors({ LLM_MODE: "real", ANTHROPIC_API_KEY: "a-key", LLM_MODEL_GENERATION: "claude-sonnet-5" })
        ?.LLM_MODEL_GENERATION,
    ).toEqual(["LLM_MODEL_GENERATION has no entry in REFUSAL_FALLBACKS"]);
  });

  it("reads a blank model setting as unset, as the llm scripts do", () => {
    const parsed = envSchema.parse({
      ...withSecret,
      LLM_MODEL_GENERATION: "",
      LLM_MODEL_EXTRACTION: " ",
      LLM_MODEL_RECEIPTS: "",
    });
    expect(parsed).toMatchObject({
      LLM_MODEL_GENERATION: "claude-sonnet-5-5",
      LLM_MODEL_EXTRACTION: "claude-haiku-5-5",
    });
    expect(parsed.LLM_MODEL_RECEIPTS).toBeUndefined();
  });

  it("accepts real mode with a key and priced models, and budgets as numbers", () => {
    const parsed = envSchema.parse({
      ...withSecret,
      LLM_MODE: "real",
      ANTHROPIC_API_KEY: "a-key",
      LLM_MODEL_RECEIPTS: "claude-sonnet-5-5",
      LLM_USER_MONTHLY_BUDGET_USD: "1.5",
    });
    expect(parsed).toMatchObject({ LLM_MODEL_RECEIPTS: "claude-sonnet-5-5", LLM_USER_MONTHLY_BUDGET_USD: 1.5 });
  });

  it("keeps the product check off unless it's turned on, and takes only on or off (Phase 6 T10)", () => {
    expect(envSchema.parse(withSecret).LLM_PRODUCT_CHECK).toBe("off");
    expect(envSchema.parse({ ...withSecret, LLM_PRODUCT_CHECK: "on" }).LLM_PRODUCT_CHECK).toBe("on");
    expect(Object.keys(errors({ LLM_PRODUCT_CHECK: "yes" }) ?? {})).toEqual(["LLM_PRODUCT_CHECK"]);
  });
});
