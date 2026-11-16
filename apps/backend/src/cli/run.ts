import { describeMongoTarget, loadMongoEnv } from "../config/mongo-env";
import { ensureIndexes } from "../db/collections";
import { closeMongo, connectMongo } from "../db/mongo";
import type { CliIO } from "./io";

export type CliCommand = (argv: string[], io: CliIO) => Promise<number>;

/**
 * Entry point for the admin scripts in apps/backend/scripts: connects to the
 * database the server uses (same MONGODB_URI / MONGODB_DB_NAME), runs the
 * command against the process streams, and exits with its code. Errors print
 * their message only.
 *
 * Needs only the database settings: nothing under src/cli may import
 * config/env, which also requires server-only settings (test/admin-scripts).
 */
export async function runScript(command: CliCommand): Promise<never> {
  let code = 1;
  try {
    const mongoEnv = loadMongoEnv();
    // MONGODB_DB_NAME falls back to .env (or "todo_app") when only the URI is
    // exported, so show the target before touching it.
    console.error(`Database: ${describeMongoTarget(mongoEnv)}`);
    await connectMongo(mongoEnv.MONGODB_URI, mongoEnv.MONGODB_DB_NAME);
    // Idempotent; guarantees the unique email index exists before any write.
    await ensureIndexes();
    code = await command(process.argv.slice(2), {
      input: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  } finally {
    await closeMongo().catch(() => undefined);
  }
  process.exit(code);
}
