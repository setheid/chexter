/**
 * Bootstrap the first admin account (Phase 1 T7).
 *
 *   pnpm create-admin              # refuses if an admin already exists
 *   pnpm create-admin -- --force   # create another admin anyway
 *
 * Prompts for email, display name and password on stdin. The password is never
 * accepted on the command line, echoed, or printed. Uses the server's database
 * settings (MONGODB_URI / MONGODB_DB_NAME).
 */
import { runCreateAdmin } from "../src/cli/create-admin";
import { runScript } from "../src/cli/run";

void runScript(runCreateAdmin);
