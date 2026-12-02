import { config } from "dotenv";
import { z } from "zod";

import { mongoEnvSchema } from "./mongo-env";

config();

/** The value .env.example ships with. Public, so it must never sign real cookies. */
export const EXAMPLE_COOKIE_SECRET = "replace-with-a-long-random-string";
/** The Kroger credentials .env.example ships with; `real` mode refuses them. */
export const EXAMPLE_KROGER_CLIENT_ID = "replace-with-your-client-id";
export const EXAMPLE_KROGER_CLIENT_SECRET = "replace-with-your-client-secret";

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
    // Phase 7's sign-in with Kroger. Unused until then.
    KROGER_REDIRECT_URI: z.string().optional(),
  })
  .superRefine((value, ctx) => {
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
