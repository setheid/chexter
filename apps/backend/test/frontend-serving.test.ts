import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { FastifyInstance } from "fastify";
import { isAppShellPath } from "@todo-app/shared/app-paths";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp, contentSecurityPolicy } from "../src/app";
import { originHeaders } from "./helpers/server";

const INDEX_HTML = "<!doctype html><title>app shell</title>";
// Long enough to be worth compressing.
const BUNDLE_JS = "console.log('bundle');\n".repeat(200);
const MANIFEST = JSON.stringify({ name: "Chexter" });
const SERVICE_WORKER = "self.addEventListener('install', () => {});\n";
// The 8-byte PNG signature is enough for a content-type check.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("serving the built frontend", () => {
  let dist: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    dist = mkdtempSync(path.join(tmpdir(), "frontend-dist-"));
    mkdirSync(path.join(dist, "assets"));
    writeFileSync(path.join(dist, "index.html"), INDEX_HTML);
    writeFileSync(path.join(dist, "assets", "index-abc123.js"), BUNDLE_JS);
    // Vite's build manifest, read by the bundle-size check (Phase 3 T7).
    mkdirSync(path.join(dist, ".vite"));
    writeFileSync(path.join(dist, ".vite", "manifest.json"), "{}");
    // Vite copies public/ to the root of dist.
    writeFileSync(path.join(dist, "manifest.webmanifest"), MANIFEST);
    // vite-plugin-pwa writes the service worker to the root of dist.
    writeFileSync(path.join(dist, "sw.js"), SERVICE_WORKER);
    writeFileSync(path.join(dist, "favicon.ico"), PNG);
    writeFileSync(path.join(dist, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    for (const name of ["pwa-192x192.png", "maskable-icon-512x512.png", "apple-touch-icon-180x180.png"]) {
      writeFileSync(path.join(dist, name), PNG);
    }
    app = buildApp({ frontendDist: dist });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dist, { recursive: true, force: true });
  });

  const get = (url: string) => app.inject({ method: "GET", url });

  it("serves index.html at the root, revalidated on every load", async () => {
    const response = await get("/");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["cache-control"]).toBe("no-cache");
    expect(response.body).toBe(INDEX_HTML);
  });

  it("sends the security headers with the app shell", async () => {
    const response = await get("/");
    const csp = String(response.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    // Fonts are self-hosted: no other origin anywhere in the policy.
    expect(csp).toContain("style-src 'self';");
    expect(csp).toContain("font-src 'self';");
    expect(csp).not.toMatch(/https?:/);
    // Spelled out for the service worker and the manifest, not left to default-src.
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
    // Off outside production: it would upgrade http://localhost requests.
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
    // Not helmet's "no-referrer", which makes some same-origin writes send Origin: null.
    expect(response.headers["referrer-policy"]).toBe("same-origin");
    expect(response.headers["strict-transport-security"]).toContain("max-age=");
  });

  it("upgrades insecure requests only in production", () => {
    expect(contentSecurityPolicy(true).directives).toHaveProperty("upgradeInsecureRequests");
    expect(contentSecurityPolicy(false).directives).not.toHaveProperty("upgradeInsecureRequests");
  });

  it("serves hashed assets as immutable", async () => {
    const response = await get("/assets/index-abc123.js");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("javascript");
    expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(response.body).toBe(BUNDLE_JS);
  });

  it.each(["/signup", "/signup/", "/signup?x=1", "/signup?next=a.b", "/some/future/page", "/api-keys"])(
    "answers the client-side route %s with the app shell",
    async (url) => {
      const response = await get(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.headers["cache-control"]).toBe("no-cache");
      expect(response.body).toBe(INDEX_HTML);
    },
  );

  it("compresses the bundle for clients that accept it", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/assets/index-abc123.js",
      headers: { "accept-encoding": "gzip" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(response.rawPayload.length).toBeLessThan(BUNDLE_JS.length);
  });

  it("serves the web app manifest as a manifest, revalidated on every load", async () => {
    const response = await get("/manifest.webmanifest");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/manifest+json");
    expect(response.headers["cache-control"]).toBe("no-cache");
    expect(response.body).toBe(MANIFEST);
  });

  it("serves the service worker as JavaScript, revalidated on every load", async () => {
    // no-cache, or a browser could keep checking an old sw.js and never see a deploy.
    const response = await get("/sw.js");
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("javascript");
    expect(response.headers["cache-control"]).toBe("no-cache");
    expect(response.body).toBe(SERVICE_WORKER);
  });

  it.each(["/pwa-192x192.png", "/maskable-icon-512x512.png", "/apple-touch-icon-180x180.png"])(
    "serves the icon %s as a PNG, revalidated on every load",
    async (url) => {
      const response = await get(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toBe("image/png");
      expect(response.headers["cache-control"]).toBe("no-cache");
    },
  );

  it.each([
    // The registered type; browsers take it as readily as image/x-icon.
    ["/favicon.ico", "image/vnd.microsoft.icon"],
    ["/favicon.svg", "image/svg+xml"],
  ])("serves %s as %s", async (url, type) => {
    const response = await get(url);
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain(type);
  });

  it.each(["/assets/index-replaced.js", "/workbox-abc123.js", "/robots.txt?x=1", "/pwa-1024x1024.png"])(
    "keeps the missing file %s a 404 instead of returning HTML",
    async (url) => {
      const response = await get(url);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ message: "Not found" });
    },
  );

  it.each(["/api", "/api/", "/api/nope", "/api/nope?x=1"])("keeps the unknown API path %s a JSON 404", async (url) => {
    const response = await get(url);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ message: "Not found" });
  });

  it("does not answer a write to a page path with the app shell", async () => {
    const response = await app.inject({ method: "POST", url: "/signup", headers: originHeaders });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ message: "Not found" });
  });

  it("does not serve files outside the build directory", async () => {
    const response = await get("/assets/..%2F..%2Fpackage.json");
    expect(response.statusCode).toBe(404);
  });

  it("does not serve the build manifest", async () => {
    const response = await get("/.vite/manifest.json");
    expect(response.statusCode).toBe(404);
  });

  it("still routes the API and the health check", async () => {
    expect((await get("/health")).json()).toEqual({ ok: true });
    // Reaches the route (401 without a session), not the app shell.
    expect((await get("/api/todos")).statusCode).toBe(401);
  });
});

describe("without a frontend build", () => {
  it("serves no pages: every unknown path is a JSON 404", async () => {
    const app = buildApp();
    await app.ready();
    try {
      for (const url of ["/", "/signup", "/todos"]) {
        const response = await app.inject({ method: "GET", url });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ message: "Not found" });
      }
    } finally {
      await app.close();
    }
  });

  it("refuses to start when told to serve a directory with no build in it", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "frontend-empty-"));
    try {
      expect(() => buildApp({ frontendDist: empty })).toThrow(/No frontend build/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

// The shared rule copies path.posix.extname, which the service worker has no
// Node to call. Pinned here, where Node's is at hand.
describe("isAppShellPath", () => {
  it.each(["/", "/a", "/a.b", "/a.", "/.a", "/..", "/...", "/a/.", "/x/..b", "/v1.2/page", "/a.b/", "/a.b.c"])(
    "finds an extension in %s exactly when path.posix.extname does",
    (pathname) => {
      expect(isAppShellPath(pathname)).toBe(path.posix.extname(pathname) === "");
    },
  );
});
