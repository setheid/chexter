import { parseArgs } from "node:util";

import { loginEmailSchema } from "@todo-app/shared";

import { findUserByEmail, resetUserPassword } from "../modules/users/service";
import { createPrompter, println, scriptArgs, type CliIO } from "./io";
import { promptNewPassword } from "./password";

/**
 * `pnpm reset-password -- --email friend@example.com`: set a new password
 * (read from stdin, never echoed or printed) and sign the user out of every
 * session. The only password recovery in v1; self-service reset needs email.
 */
export async function runResetPassword(argv: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args: scriptArgs(argv),
    options: { email: { type: "string" } },
    strict: true,
  });
  // Same normalization as login, so any email that can sign in can be reset.
  const email = loginEmailSchema.safeParse(values.email ?? "");
  if (!email.success) {
    println(io.stderr, "Usage: pnpm reset-password -- --email <email>");
    return 1;
  }

  // Checked up front so nobody types a password for nothing; the service checks again.
  const existing = await findUserByEmail(email.data);
  if (!existing) {
    println(io.stderr, `No account with ${email.data}.`);
    return 1;
  }
  if (existing.status !== "active") {
    println(io.stderr, `${email.data} is a signup that hasn't finished; try again in a few minutes.`);
    return 1;
  }

  const prompter = createPrompter(io);
  try {
    const password = await promptNewPassword(prompter, io, "New password");
    if (password === null) return 1;

    const result = await resetUserPassword(email.data, password);
    if (!result.ok) {
      println(io.stderr, `${email.data} changed while resetting (${result.reason}); nothing was updated.`);
      return 1;
    }
    println(
      io.stdout,
      `Password reset for ${result.user.email}. Signed out ${result.sessionsRevoked} of their session(s).`,
    );
    return 0;
  } finally {
    prompter.close();
  }
}
