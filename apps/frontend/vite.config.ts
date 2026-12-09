import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

/** build.target. See the comment there. */
const SUPPORTED_BROWSERS = ["chrome107", "edge107", "firefox104", "safari15.4"];

/**
 * Fails the build if a stylesheet has a media query in range syntax
 * (`width<=1100px`), which Safari before 16.4 skips whole. It would mean
 * build.target no longer reaches the CSS.
 */
function noMediaRangeSyntax(): Plugin {
  return {
    name: "chexter:no-media-range-syntax",
    apply: "build",
    writeBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== "asset" || !file.fileName.endsWith(".css")) continue;
        const match = /@media[^{]*[<>]/.exec(String(file.source));
        if (match) {
          this.error(`${file.fileName} has "${match[0]}", which Safari before 16.4 can't parse. Check build.target.`);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    noMediaRangeSyntax(),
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
    // The oldest browsers the build supports. The CSS uses :has() and dvh,
    // which need Safari 15.4, so nothing older works anyway. Vite's default,
    // "baseline-widely-available", means Safari 16.4: built for it, the
    // minifier rewrites `max-width: 1100px` as `width<=1100px`, which Safari
    // before 16.4 can't parse, so an iPhone on an older iOS got the desktop
    // layout. cssTarget follows this.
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
