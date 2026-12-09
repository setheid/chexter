import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

import { noSyntaxNewerThanTargets, SUPPORTED_BROWSERS } from "./browserSupport";

export default defineConfig({
  plugins: [
    react(),
    noSyntaxNewerThanTargets(),
    // Builds src/sw.ts into dist/sw.js with the precache manifest injected
    // (Phase 3 T3). See the README's "Service worker" for what it caches, how
    // updates reach users, and the kill switch (`selfDestroying: true`).
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      // public/manifest.webmanifest is the one manifest; the plugin adds none.
      manifest: false,
      // src/lib/serviceWorker.ts registers it.
      injectRegister: false,
      injectManifest: {
        globPatterns: [
          "**/*.{js,css,html,svg,png,ico,webmanifest}",
          // Only the Latin .woff2 subsets (not .woff: every browser with
          // service workers takes the .woff2). The Latin Extended and
          // Vietnamese ones load from the network when a page has a character
          // in their unicode-range; offline, that text falls back to a
          // system font.
          "**/*-latin-[0-9]*.woff2",
        ],
        // Fetched only by the OS when the app is installed, never by a page:
        // each would add its 40-60 kB to every install of the worker.
        globIgnores: ["**/pwa-512x512.png", "**/maskable-icon-512x512.png"],
      },
      // No worker under `pnpm dev`, where it would cache the dev server's modules.
      devOptions: { enabled: false },
    }),
  ],
  build: {
    // The oldest browsers the build supports; browserSupport.ts says why each.
    // cssTarget follows this.
    target: SUPPORTED_BROWSERS,
    // .vite/manifest.json in dist: the chunk graph scripts/check-bundle-size.mts
    // reads. The backend doesn't serve it (@fastify/static skips dot-folders).
    manifest: true,
    rolldownOptions: {
      output: {
        // Zod and zodConfig.ts (jitless: no `new Function`, which the CSP
        // blocks) in one chunk, the config right after Zod. Every chunk that
        // builds a schema imports this one, so the config runs first however
        // Rolldown splits the rest. Left to itself it put the schemas in a
        // shared chunk the entry imports, which runs before main.tsx's own
        // `import "./zodConfig"`.
        codeSplitting: {
          groups: [{ name: "zod", test: /[\\/]node_modules[\\/]zod[\\/]|[\\/]src[\\/]zodConfig\.ts$/ }],
        },
      },
    },
  },
  server: {
    port: 5173,
    // The app calls the API on its own origin. The Origin header passes
    // through unchanged, so the backend's Origin check still sees this server.
    // A regex, so only /api and /api/... are proxied: a client-side route such
    // as /api-keys stays with the app, the same split the backend makes.
    proxy: {
      "^/api(/|$)": "http://localhost:3001",
    },
  },
});
