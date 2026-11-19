import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    // .vite/manifest.json in dist: the chunk graph scripts/check-bundle-size.mts
    // reads. The backend doesn't serve it (@fastify/static skips dot-folders).
    manifest: true,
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
