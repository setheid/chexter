import { execFileSync } from "node:child_process";

import { request } from "@playwright/test";

import { ADMIN, ADMIN_STORAGE_STATE, BASE_URL, ORIGIN, serverEnv } from "./env";

/**
 * Runs once per `playwright test`, after the web server is up: reset the e2e
 * database to just the admin, then sign the admin in once and save the
 * cookies. Specs reuse that session instead of logging in, which keeps the
 * suite far under the 10-per-minute login limit.
 */
export default async function globalSetup(): Promise<void> {
  execFileSync("pnpm", ["--filter", "@todo-app/backend", "e2e:seed"], {
    env: { ...process.env, MONGODB_URI: serverEnv.MONGODB_URI, MONGODB_DB_NAME: serverEnv.MONGODB_DB_NAME },
    stdio: "inherit",
  });

  const context = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Origin: ORIGIN } });
  try {
    const response = await context.post("/api/auth/login", { data: ADMIN });
    if (!response.ok()) {
      throw new Error(`Admin login failed: ${response.status()} ${await response.text()}`);
    }
    await context.storageState({ path: ADMIN_STORAGE_STATE });
  } finally {
    await context.dispose();
  }
}
