import { ensureIndexes } from "../db/collections";
import { getDb } from "../db/mongo";
import { createAdminUser } from "../modules/users/service";
import { println, type CliIO } from "./io";

/** The admin every e2e spec signs in as (e2e/env.ts has the same values). */
export const E2E_ADMIN = {
  email: "admin@example.com",
  displayName: "E2E Admin",
  password: "correct horse battery staple",
} as const;

/** Only databases with this suffix may be wiped. */
export const E2E_DB_SUFFIX = "_e2e";

export function isE2eDatabaseName(name: string): boolean {
  return name.endsWith(E2E_DB_SUFFIX) && name.length > E2E_DB_SUFFIX.length;
}

/**
 * `pnpm --filter @todo-app/backend e2e:seed`: drop the e2e database, recreate
 * its indexes, and create the fixed e2e admin. Playwright's globalSetup runs
 * it before every e2e run.
 *
 * Refuses unless the connected database's name ends in `_e2e`. The check is on
 * the database actually connected to, not on a variable, so a name that came
 * from a fallback (.env, the "todo_app" default) can't slip past it.
 */
export async function runE2eSeed(_argv: string[], io: CliIO): Promise<number> {
  const db = getDb();
  if (!isE2eDatabaseName(db.databaseName)) {
    println(
      io.stderr,
      `Refusing to seed "${db.databaseName}": the e2e seed drops the database, so its name must end in "${E2E_DB_SUFFIX}".`,
    );
    return 1;
  }

  await db.dropDatabase();
  await ensureIndexes();

  const result = await createAdminUser(E2E_ADMIN);
  if (!result.ok) {
    println(io.stderr, `Could not create the e2e admin (${result.reason}).`);
    return 1;
  }
  println(io.stdout, `Seeded ${db.databaseName} with admin ${E2E_ADMIN.email}.`);
  return 0;
}
