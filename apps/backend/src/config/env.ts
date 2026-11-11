import { config } from "dotenv";
import { z } from "zod";

config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB_NAME: z.string().min(1).default("todo_app"),
  FRONTEND_ORIGIN: z.string().url().default("http://localhost:5173"),
  AUTH_PASSCODE: z.string().min(1),
  COOKIE_SECRET: z.string().min(16),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(14),
  // Kill switch for POST /auth/signup and the invite admin routes (404 when off).
  // Only "true" turns it on. Keep it off anywhere reachable until per-user data
  // scoping and its isolation suite land (Phase 1 T8/T9).
  SIGNUP_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  // Reverse proxies in front of the API. request.ip is the address the
  // outermost trusted proxy saw, which per-IP rate limits key on. Too low and
  // every user shares the proxy's IP; too high and clients can spoof their IP
  // with their own X-Forwarded-For entries. Defaults to 0 (trust no header),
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