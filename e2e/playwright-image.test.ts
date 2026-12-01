import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, it } from "vitest";

// CI's e2e jobs run in Playwright's Docker image, which carries the browsers for one Playwright
// version. Against any other version the tests can't find their browsers, so a bump of
// @playwright/test (Dependabot's, say) must bump the image tag in the same PR.
it("CI's Playwright image matches the installed @playwright/test", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const tag = /mcr\.microsoft\.com\/playwright:v([\d.]+)-/.exec(workflow)?.[1];
  const installed = (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;

  expect(tag, "No mcr.microsoft.com/playwright image in .github/workflows/ci.yml").toBeDefined();
  expect(tag, `Set the image in .github/workflows/ci.yml to mcr.microsoft.com/playwright:v${installed}-<ubuntu>`).toBe(
    installed,
  );
});
