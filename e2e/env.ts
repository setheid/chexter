/**
 * Everything the e2e server and seed need, set here rather than read from
 * `.env`, so a run (local or CI) never depends on a developer's settings.
 */
export const E2E_PORT = 3101;
export const BASE_URL = `http://localhost:${E2E_PORT}`;

/** Non-GET requests must carry this Origin (the backend's CSRF check). */
export const ORIGIN = BASE_URL;

/** Created by apps/backend/scripts/e2e-seed.ts (src/cli/e2e-seed.ts has the same values). */
export const ADMIN = {
  email: "admin@example.com",
  password: "correct horse battery staple",
} as const;

/** The signed-in admin's cookies, written by global-setup.ts. Gitignored. */
export const ADMIN_STORAGE_STATE = "e2e/.auth/admin.json";

export const serverEnv = {
  // Not "production": that marks the session cookie Secure, which WebKit drops on plain http.
  NODE_ENV: "test",
  PORT: String(E2E_PORT),
  FRONTEND_ORIGIN: BASE_URL,
  MONGODB_URI: process.env.E2E_MONGODB_URI ?? "mongodb://127.0.0.1:27017",
  // Must end in _e2e: the seed drops this database and refuses any other name.
  MONGODB_DB_NAME: "todo_app_e2e",
  COOKIE_SECRET: "e2e-cookie-secret-e2e-cookie-secret",
  SIGNUP_ENABLED: "true",
  TRUST_PROXY_HOPS: "0",
  // The invented catalog: e2e never calls Kroger.
  KROGER_MODE: "fake",
  // The cart sign-in on the fake (Phase 7 T2), with the callback on the e2e server's own origin. No TOKEN_ENC_KEY:
  // fake mode ignores it and makes a key per process, since the fake's tokens live in its memory, so a restart of
  // the e2e server leaves every fake link reading needsRelink.
  KROGER_REDIRECT_URI: `${BASE_URL}/api/kroger/callback`,
  // The fake model: e2e never calls Anthropic.
  LLM_MODE: "fake",
  LLM_RECEIPT_PHOTOS: "on",
};
