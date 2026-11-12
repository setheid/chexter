import { passwordSchema, PASSWORD_MIN_LENGTH } from "@todo-app/shared";

import { println, type CliIO, type Prompter } from "./io";

/**
 * Prompts for a new password twice (no echo on a terminal) and validates it
 * with the same schema signup uses, so the stored hash is of the same
 * normalized bytes login will verify. Returns null (after printing why) on a
 * mismatch or a rule violation. Never prints the password.
 */
export async function promptNewPassword(prompter: Prompter, io: CliIO, label = "Password"): Promise<string | null> {
  const first = await prompter.askSecret(`${label} (at least ${PASSWORD_MIN_LENGTH} characters): `);
  const second = await prompter.askSecret(`Confirm ${label.toLowerCase()}: `);
  if (first !== second) {
    println(io.stderr, "Passwords do not match.");
    return null;
  }
  const parsed = passwordSchema.safeParse(first);
  if (!parsed.success) {
    println(io.stderr, parsed.error.issues[0]?.message ?? "Invalid password.");
    return null;
  }
  return parsed.data;
}
