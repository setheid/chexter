import { parseArgs } from "node:util";

import { DISPLAY_NAME_MAX_LENGTH, displayNameSchema, emailSchema } from "@todo-app/shared";

import { adminExists, createAdminUser, findUserByEmail } from "../modules/users/service";
import { createPrompter, println, scriptArgs, type CliIO } from "./io";
import { promptNewPassword } from "./password";

/**
 * `pnpm create-admin [-- --force]`: bootstrap an active admin outside the
 * invite flow. Email, display name and password come from stdin (the password
 * never on the command line, never echoed or printed). Refuses if an admin
 * already exists unless --force.
 */
export async function runCreateAdmin(argv: string[], io: CliIO): Promise<number> {
  const { values } = parseArgs({
    args: scriptArgs(argv),
    options: { force: { type: "boolean", default: false } },
    strict: true,
  });
  const force = values.force ?? false;

  // Checked up front so nobody types a password for nothing; the service checks again.
  if (!force && (await adminExists())) {
    println(io.stderr, "An admin already exists. Re-run with --force to create another.");
    return 1;
  }

  const prompter = createPrompter(io);
  try {
    const email = emailSchema.safeParse(await prompter.ask("Email: "));
    if (!email.success) {
      println(io.stderr, "Enter a valid email address.");
      return 1;
    }
    const displayName = displayNameSchema.safeParse(await prompter.ask("Display name: "));
    if (!displayName.success) {
      println(io.stderr, `Display name must be 1 to ${DISPLAY_NAME_MAX_LENGTH} characters.`);
      return 1;
    }
    const password = await promptNewPassword(prompter, io);
    if (password === null) return 1;

    let result: Awaited<ReturnType<typeof createAdminUser>>;
    try {
      result = await createAdminUser({ email: email.data, displayName: displayName.data, password }, { force });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      println(io.stderr, `Could not create the admin (${reason}). ${await leftBehind(email.data)}`);
      return 1;
    }
    if (!result.ok) {
      const messages = {
        "email-taken": `An account with ${email.data} already exists.`,
        "admin-exists": "An admin already exists. Re-run with --force to create another.",
        conflict: "Another create-admin ran at the same time; nothing was created. Run it again.",
      } satisfies Record<typeof result.reason, string>;
      println(io.stderr, messages[result.reason]);
      return 1;
    }
    println(io.stdout, `Created admin ${result.user.email} (${result.user._id.toHexString()}) with sample recipes.`);
    return 0;
  } finally {
    prompter.close();
  }
}

/**
 * What a failed createAdminUser left behind, for the operator. It backs out
 * what it can, but a failure can land after the insert (or the backing out can
 * fail too), so look rather than assume. The account is fully set up before its
 * row is inserted, so a row that exists is a working admin.
 */
async function leftBehind(email: string): Promise<string> {
  try {
    return (await findUserByEmail(email))
      ? `The account ${email} was created anyway and is a working admin; sign in with it instead of running this again.`
      : "No admin was created; run it again.";
  } catch {
    return `Could not check whether ${email} was created; run it again, and if it says the email is taken, the admin exists.`;
  }
}
