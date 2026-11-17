import { defineConfig, devices } from "@playwright/test";

import { BASE_URL, serverEnv } from "./e2e/env";

const isCI = Boolean(process.env.CI);

/**
 * End-to-end tests against the production topology: one backend process
 * serving the built frontend, as Railway runs it. `pnpm e2e` builds first;
 * CI downloads the build instead. See the README's "End-to-end tests".
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  // Specs share one admin account, and the Priorities order is global per
  // user, so parallel specs would race.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCI,
  retries: 0,
  reporter: isCI ? [["github"], ["list"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      // Puts the app under its 720px phone breakpoint.
      name: "mobile-webkit",
      use: { ...devices["iPhone 14"] },
    },
  ],
  webServer: {
    command: "node apps/backend/dist/index.js --serve-frontend",
    url: `${BASE_URL}/health`,
    reuseExistingServer: !isCI,
    env: serverEnv,
    stdout: "ignore",
    stderr: "pipe",
    timeout: 60_000,
  },
});
