/**
 * Reset the e2e database and create the e2e admin (Phase 2 T1).
 *
 *   pnpm --filter @todo-app/backend e2e:seed
 *
 * Playwright's globalSetup runs this with MONGODB_URI / MONGODB_DB_NAME set
 * from playwright.config.ts. Refuses unless the database name ends in "_e2e".
 */
import { runE2eSeed } from "../src/cli/e2e-seed";
import { runScript } from "../src/cli/run";

void runScript(runE2eSeed);
