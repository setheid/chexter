import { parseArgs } from "node:util";

import { DISPLAY_NAME_MAX_LENGTH, displayNameSchema, emailSchema } from "@todo-app/shared";

import { adminExists, createAdminUser } from "../modules/users/service";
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

    const result = await createAdminUser(
      { email: email.data, displayName: displayName.data, password },
      { force },
    );
    if (!result.ok) {
      const messages = {
        "email-taken": `An account with ${email.data} already exists.`,
        "admin-exists": "An admin already exists. Re-run with --force to create another.",
        conflict: "Another create-admin ran at the same time; nothing was created. Run it again.",
      } satisfies Record<typeof result.reason, string>;
      println(io.stderr, messages[result.reason]);
      return 1;
    }
    println(io.stdout, `Created admin ${result.user.email} (${result.user._id.toHexString()}).`);
    return 0;
  } finally {
    prompter.close();
  }
}
