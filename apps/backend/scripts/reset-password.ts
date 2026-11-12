/**
 * Admin password reset (Phase 1 T7); v1 has no self-service reset.
 *
 *   pnpm reset-password -- --email friend@example.com
 *
 * Prompts for the new password on stdin (never echoed or printed), replaces
 * the hash, and deletes all of that user's sessions so the old password and
 * any signed-in devices stop working immediately.
 */
import { runResetPassword } from "../src/cli/reset-password";
import { runScript } from "../src/cli/run";

void runScript(runResetPassword);
