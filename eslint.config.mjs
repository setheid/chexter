// @ts-check
// Flat config for the whole monorepo (Phase 2 T2). `pnpm lint` runs this with
// --max-warnings 0, then `prettier --check`. No rule is disabled globally and
// no file carries an eslint-disable comment: fix the code instead.
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import jsxA11y from "eslint-plugin-jsx-a11y";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "e2e/.auth/**",
      "prototype/**",
      // ui-feature prototypes: served by the dev server only, never built.
      "apps/frontend/prototypes/**",
    ],
  },

  js.configs.recommended,

  // Type-aware TypeScript everywhere. The test tsconfigs are the widest one
  // per package (source + tests + scripts + tool configs), so each file is
  // checked against the same program `pnpm typecheck` builds.
  {
    files: ["**/*.{ts,tsx,mts}"],
    extends: [tseslint.configs.recommendedTypeChecked],
    rules: {
      // `const { omitted, ...rest } = value` is how to drop a key without mutating.
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
    languageOptions: {
      parserOptions: {
        project: [
          "apps/backend/tsconfig.test.json",
          "apps/frontend/tsconfig.test.json",
          "apps/frontend/tsconfig.sw.json",
          "packages/shared/tsconfig.typecheck.json",
          "e2e/tsconfig.json",
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  // Fastify plugins stay `async` even with no `await`: avvio calls a sync
  // plugin outside any try/catch, so a registration error (a duplicate route,
  // bad route options) escapes as an uncaughtException and `ready()` hangs
  // until FST_ERR_PLUGIN_TIMEOUT. An async plugin rejects `ready()` with the
  // real error. Scoped to the files that define plugins.
  {
    files: [
      "apps/backend/src/app.ts",
      "apps/backend/src/modules/*/routes.ts",
      "apps/backend/src/modules/kroger/recipe-deals.ts",
      "apps/backend/src/modules/kroger/connection-routes.ts",
      "apps/backend/test/auth.routes.test.ts",
    ],
    rules: { "@typescript-eslint/require-await": "off" },
  },

  // Node: backend, shared, e2e, the tool configs, the root scripts, and the icon script.
  {
    files: [
      "apps/backend/**",
      "packages/**",
      "e2e/**",
      "*.{js,mjs,ts}",
      "scripts/**",
      "apps/frontend/*.config.ts",
      "apps/frontend/pwa/**",
    ],
    languageOptions: { globals: globals.node },
  },

  // Playwright reads a fixture's dependencies from its first parameter, which
  // must be a destructuring pattern even when it needs none: `async ({}, use)`.
  {
    files: ["e2e/**"],
    rules: { "no-empty-pattern": ["error", { allowObjectPatternsAsParameters: true }] },
  },

  // Frontend: React, hooks, and jsx-a11y strict.
  {
    files: ["apps/frontend/**/*.{ts,tsx}"],
    extends: [
      react.configs.flat.recommended,
      react.configs.flat["jsx-runtime"],
      reactHooks.configs.flat["recommended-latest"],
      jsxA11y.flatConfigs.strict,
    ],
    languageOptions: { globals: globals.browser },
    settings: { react: { version: "detect" } },
    rules: {
      // The strict preset's options, plus the three drag events on <article>:
      // a Priorities card is a mouse drag-and-drop source and target. Dragging
      // is a mouse shortcut; the keyboard and touch path is the card's Move
      // up / Move down buttons (Phase 2 T6). And Esc on <form>: the sidebar's
      // new-bucket form cancels from any of its controls, each one focusable
      // itself; the form only hears the key bubble up. Every other handler on
      // a non-interactive element is still an error.
      "jsx-a11y/no-noninteractive-element-interactions": [
        "error",
        {
          ...jsxA11y.flatConfigs.strict.rules["jsx-a11y/no-noninteractive-element-interactions"][1],
          article: ["onDragStart", "onDragOver", "onDrop"],
          form: ["onKeyDown"],
        },
      ],
      // tabIndex on <ul>: a list that scrolls in a box of its own takes focus
      // while it overflows, so a keyboard can scroll it even when no row in
      // it has a button (Purchase history's products, Phase 7 T3; axe's
      // scrollable-region-focusable). Any other non-interactive element with
      // a tabIndex is still an error.
      "jsx-a11y/no-noninteractive-tabindex": ["error", { tags: ["ul"] }],
    },
  },

  // The service worker: worker globals (self, caches, clients), not a page's.
  {
    files: ["apps/frontend/src/sw.ts", "apps/frontend/src/sw/**"],
    languageOptions: { globals: globals.serviceworker },
  },

  // Last: turn off every stylistic rule Prettier owns.
  prettier,
);
