import { describe, expect, it } from "vitest";

import {
  envSchema,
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
