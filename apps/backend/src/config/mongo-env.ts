import { config } from "dotenv";
import { z } from "zod";

/**
 * The database settings, on their own so the admin scripts (src/cli) can run
 * with just these set, e.g. from a laptop against the production database,
 * without the server-only settings env.ts requires. env.ts extends this schema.
 */
export const mongoEnvSchema = z.object({
  MONGODB_URI: z.string().min(1),
  MONGODB_DB_NAME: z.string().min(1).default("todo_app"),
});

export type MongoEnv = z.infer<typeof mongoEnvSchema>;

/** Reads .env (if any) and validates the database settings. Throws naming the bad variables, never their values. */
export function loadMongoEnv(): MongoEnv {
  config();
  const parsed = mongoEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const names = Object.keys(parsed.error.flatten().fieldErrors).join(", ");
    throw new Error(`Invalid environment configuration: set ${names}`);
  }
  return parsed.data;
}
