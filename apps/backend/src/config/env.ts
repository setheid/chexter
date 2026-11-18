import { config } from "dotenv";
import { z } from "zod";

import { mongoEnvSchema } from "./mongo-env";

config();

/** The value .env.example ships with. Public, so it must never sign real cookies. */
export const EXAMPLE_COOKIE_SECRET = "replace-with-a-long-random-string";

export const envSchema = mongoEnvSchema.extend({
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
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration", parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration");
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === "production";
