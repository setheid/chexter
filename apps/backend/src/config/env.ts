import { config } from "dotenv";
import { z } from "zod";

import { hasPrices, hasRefusalFallbacks } from "../lib/adapters/llm/prices";
import { parseTokenEncKey } from "../lib/token-cipher";
import { mongoEnvSchema } from "./mongo-env";

config();

/** The value .env.example ships with. Public, so it must never sign real cookies. */
export const EXAMPLE_COOKIE_SECRET = "replace-with-a-long-random-string";
/** The Kroger credentials .env.example ships with; `real` mode refuses them. */
export const EXAMPLE_KROGER_CLIENT_ID = "replace-with-your-client-id";
export const EXAMPLE_KROGER_CLIENT_SECRET = "replace-with-your-client-secret";
/** The Anthropic key .env.example ships with; `real` mode refuses it. */
export const EXAMPLE_ANTHROPIC_API_KEY = "replace-with-your-api-key";

const modelId = z.string().trim().min(1);
// A blank model setting (`LLM_MODEL_RECEIPTS=`) means unset, as the llm:* scripts read it.
const blankIsUnset = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const dollars = z.coerce.number().positive().max(10_000);

export const envSchema = mongoEnvSchema
  .extend({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(3001),
    FRONTEND_ORIGIN: z.string().url().default("http://localhost:5173"),
    COOKIE_SECRET: z
      .string()
      .min(16)
      .refine((value) => value !== EXAMPLE_COOKIE_SECRET, "COOKIE_SECRET is still the example value; generate one"),
    SESSION_TTL_DAYS: z.coerce.number().int().positive().default(14),
    // Kill switch for POST /auth/signup and the invite admin routes (404 when off).
    // Only "true" turns it on. Off by default so a fresh deploy accepts no
    // signups until it is set deliberately.
    SIGNUP_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    // Reverse proxies in front of the server. request.ip is the address the
    // outermost trusted proxy saw, which per-IP rate limits key on. Too low and
    // every user shares the proxy's IP; too high and clients can spoof their IP
    // with their own X-Forwarded-For entries (see trustProxyHops in app.ts for
    // why a hop count is safe on Railway). Defaults to 0 (trust no header),
    // which is right with no proxy in front; production behind Railway's edge
    // must set it to 1.
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    // Which Kroger client the server uses (Phase 5 T2): "real" calls Kroger's
    // API, "fake" serves an invented catalog, "off" hides every Kroger feature.
    // Off by default, so a deploy calls Kroger only once it is set on purpose.
    KROGER_MODE: z.enum(["real", "fake", "off"]).default("off"),
    // App credentials, required in real mode (checked below). Never logged.
    KROGER_CLIENT_ID: z.string().optional(),
    KROGER_CLIENT_SECRET: z.string().optional(),
    // Calls a UTC day the server may make before it refuses more. Kroger is
    // reported to allow 10,000 Products and 1,600 Locations calls a day.
    KROGER_PRODUCTS_DAILY_BUDGET: z.coerce.number().int().positive().default(8000),
    KROGER_LOCATIONS_DAILY_BUDGET: z.coerce.number().int().positive().default(1200),
    // The cart sign-in's callback (Phase 7 T2): an absolute URL whose path is /api/kroger/callback, on https
    // unless on localhost. A value that breaks that never stops startup (config/kroger-cart.ts): in real mode it
    // turns the cart sign-in off with a warning, as a missing one does; in fake mode it's ignored with a warning.
    KROGER_REDIRECT_URI: z.preprocess(blankIsUnset, z.string().optional()),
    // Seals each user's Kroger tokens (lib/token-cipher.ts): base64 of exactly 32 bytes, refused otherwise.
    // Required for the cart sign-in in real mode; fake mode makes a random one per process. Never logged.
    TOKEN_ENC_KEY: z.preprocess(
      blankIsUnset,
      z
        .string()
        .refine((value) => parseTokenEncKey(value) !== null, "TOKEN_ENC_KEY must be base64 of exactly 32 bytes")
        .optional(),
    ),
    // Cart calls a UTC day the server may make before it refuses more. Kroger is reported to allow 5,000.
    KROGER_CART_DAILY_BUDGET: z.coerce.number().int().positive().default(4000),
    // Which model client the server uses (Phase 6 T1): "real" calls the
    // Anthropic API, "fake" answers from invented responses, "off" hides every
    // model feature. Off by default, so a deploy calls the API only once it is
    // set on purpose.
    LLM_MODE: z.enum(["real", "fake", "off"]).default("off"),
    // Required in real mode (checked below). Never logged.
    ANTHROPIC_API_KEY: z.string().optional(),
    // The models, by job. Each must have prices in LLM_PRICES in real mode.
    // The generation model must also be in REFUSAL_FALLBACKS, so its worst case counts the fallback.
    LLM_MODEL_GENERATION: z.preprocess(blankIsUnset, modelId.default("claude-sonnet-5-5")),
    LLM_MODEL_EXTRACTION: z.preprocess(blankIsUnset, modelId.default("claude-haiku-5-5")),
    // Unset (or blank) means the extraction model.
    LLM_MODEL_RECEIPTS: z.preprocess(blankIsUnset, modelId.optional()),
    // What model calls may cost a UTC month, in estimated US dollars: one
    // user's, and every user's together. Past either, calls are refused until
    // the month turns.
    LLM_USER_MONTHLY_BUDGET_USD: dollars.default(3),
    LLM_TOTAL_MONTHLY_BUDGET_USD: dollars.default(20),
    // Reading receipt photos (Phase 6 T5), as well as LLM_MODE: the photos
    // carry store addresses and card digits. Off by default, so a deploy sends
    // them only once the owner has checked how long the API keeps inputs (C2).
    LLM_RECEIPT_PHOTOS: z.enum(["on", "off"]).default("off"),
    // Whether meal ideas are written around the store's sales (Phase 6 T6), naming the items on sale (item names
    // only, never Kroger's descriptions). Off, ideas are written without sales and marked afterwards like any
    // recipe. C1's switch, should Kroger say no to item names.
    IDEAS_SALE_CONTEXT: z.enum(["on", "off"]).default("on"),
    // Whether the model settles product matches code can't decide (Phase 6 T10), as well as LLM_MODE: it sends
    // product descriptions and categories from Kroger's search results. Off by default, so a deploy sends them only
    // once it's set on purpose: Kroger hasn't yet said whether that's allowed (C1's second question).
    LLM_PRODUCT_CHECK: z.enum(["on", "off"]).default("off"),
  })
  .superRefine((value, ctx) => {
    if (value.LLM_MODE === "real") {
      if (!value.ANTHROPIC_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["ANTHROPIC_API_KEY"],
          message: "ANTHROPIC_API_KEY is required when LLM_MODE is real",
        });
      } else if (value.ANTHROPIC_API_KEY === EXAMPLE_ANTHROPIC_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["ANTHROPIC_API_KEY"],
          message: "ANTHROPIC_API_KEY is still the example value",
        });
      }
      const models = [
        ["LLM_MODEL_GENERATION", value.LLM_MODEL_GENERATION],
        ["LLM_MODEL_EXTRACTION", value.LLM_MODEL_EXTRACTION],
        ["LLM_MODEL_RECEIPTS", value.LLM_MODEL_RECEIPTS],
      ] as const;
      for (const [name, model] of models) {
        if (model !== undefined && !hasPrices(model)) {
          ctx.addIssue({ code: "custom", path: [name], message: `${name} has no prices in LLM_PRICES` });
        }
      }
      if (!hasRefusalFallbacks(value.LLM_MODEL_GENERATION)) {
        ctx.addIssue({
          code: "custom",
          path: ["LLM_MODEL_GENERATION"],
          message: "LLM_MODEL_GENERATION has no entry in REFUSAL_FALLBACKS",
        });
      }
    }
    if (value.KROGER_MODE !== "real") return;
    const credentials = [
      ["KROGER_CLIENT_ID", value.KROGER_CLIENT_ID, EXAMPLE_KROGER_CLIENT_ID],
      ["KROGER_CLIENT_SECRET", value.KROGER_CLIENT_SECRET, EXAMPLE_KROGER_CLIENT_SECRET],
    ] as const;
    for (const [name, given, example] of credentials) {
      if (!given) {
        ctx.addIssue({ code: "custom", path: [name], message: `${name} is required when KROGER_MODE is real` });
      } else if (given === example) {
        ctx.addIssue({ code: "custom", path: [name], message: `${name} is still the example value` });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration");
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === "production";
