import { describe, expect, it } from "vitest";

import { envSchema, EXAMPLE_COOKIE_SECRET } from "../src/config/env";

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
