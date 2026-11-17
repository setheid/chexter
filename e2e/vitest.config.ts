import { defineConfig } from "vitest/config";

// The root suite (`pnpm test:root`): tests of the repo as a whole that need no
// browser, such as the stylesheet contrast check. Playwright specs are
// *.spec.ts and never run here. This lives in e2e/ rather than at the root
// because vitest looks for a config in parent directories, and a root one
// would capture packages/shared, which has none of its own.
export default defineConfig({
  test: {
    include: ["e2e/**/*.test.ts"],
  },
});
