import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Each route-level suite boots its own in-memory MongoDB; give hooks room.
    hookTimeout: 60_000,
    testTimeout: 30_000,
    // Mongo memory servers bind to fixed-per-instance ports; run files serially
    // to avoid contention and keep the shared connection singleton predictable.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      MONGODB_URI: "mongodb://127.0.0.1:27017",
      MONGODB_DB_NAME: "todo_app_test",
      FRONTEND_ORIGIN: "http://localhost:5173",
      COOKIE_SECRET: "test-cookie-secret-test-cookie-secret",
      SESSION_TTL_DAYS: "14",
      // Pinned so a developer's .env can't change it: tests set the client IP
      // with inject's remoteAddress, and check X-Forwarded-For is ignored.
      TRUST_PROXY_HOPS: "0",
      // Pinned so a developer's .env can't turn on the real client: a test that
      // needs Kroger passes a fake to buildApp({ kroger }).
      KROGER_MODE: "off",
      // Pinned so a developer's .env can't turn on the real model: a test that
      // needs one passes a FakeLlmClient to buildApp({ llm }).
      LLM_MODE: "off",
      // Pinned for the same reason: a test that reads photos passes buildApp({ receiptPhotos: true }).
      LLM_RECEIPT_PHOTOS: "off",
      // Pinned for the same reason: a test that settles product matches passes buildApp({ productCheck: true }).
      LLM_PRODUCT_CHECK: "off",
      // Pinned blank (read as unset) so a developer's .env can't hand tests its key or callback: a test that signs
      // in to Kroger passes buildApp({ krogerUser, krogerCart }).
      TOKEN_ENC_KEY: "",
      KROGER_REDIRECT_URI: "",
    },
  },
});
