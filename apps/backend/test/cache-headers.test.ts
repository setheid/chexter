import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import Fastify, { type FastifyInstance, type InjectOptions, type LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SESSION_USER_HEADER } from "@todo-app/shared";

import { appendVary, registerApiCacheHeaders } from "../src/lib/cache-headers";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

/**
 * Every /api response says it is private to the browser that fetched it and
 * to its session cookie, and the auth and invite routes say not to keep it at
 * all. Phase 3's service worker relies on these; /health and the static
 * frontend keep their own headers.
 */

const PRIVATE = "private, no-cache";
const NO_STORE = "no-store";

let app: FastifyInstance;
let dist: string;
let memberCookies: Record<string, string>;
let memberId: string;
let adminCookies: Record<string, string>;
let ipCounter = 0;

beforeAll(async () => {
  dist = mkdtempSync(path.join(tmpdir(), "frontend-dist-"));
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app shell</title>");
  writeFileSync(path.join(dist, "assets", "index-abc123.js"), "console.log('bundle');\n".repeat(200));
  // Cutoffs at 0 so even a small JSON body comes back compressed.
  app = await startTestServer({
    frontendDist: dist,
    signupEnabled: true,
    compression: { threshold: 0, syncThreshold: 0 },
  });
});

afterAll(async () => {
  await stopTestServer();
  rmSync(dist, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetDb();
  const member = await createUserSession(app);
  memberCookies = member.cookies;
  memberId = member.userId.toHexString();
  adminCookies = (await createUserSession(app, { role: "admin" })).cookies;
});

/** Every write carries the frontend's Origin, and its own client IP so rate limits never trip. */
function send(options: InjectOptions): Promise<LightMyRequestResponse> {
  ipCounter++;
  return app.inject({
    ...options,
    headers: { ...originHeaders, ...options.headers },
    remoteAddress: `10.240.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`,
  });
}

function expectApiHeaders(response: LightMyRequestResponse, cacheControl: string) {
  expect(response.headers["cache-control"]).toBe(cacheControl);
  expect(String(response.headers.vary)).toMatch(/(^|, )Cookie(,|$)/i);
}

const missingId = () => new ObjectId().toHexString();

describe("data routes: private to the browser and the session", () => {
  it.each([
    ["GET", "/api/todos"],
    ["GET", "/api/buckets"],
    ["GET", "/api/recipes"],
    ["GET", "/api/meal-plans"],
  ])("%s %s", async (method, url) => {
    const response = await send({ method: method as "GET", url, cookies: memberCookies });
    expect(response.statusCode).toBe(200);
    expectApiHeaders(response, PRIVATE);
  });

  it.each([
    {
      method: "POST",
      url: "/api/todos",
      payload: { title: "Water the plants", bucketId: null, dueDate: null },
      status: 201,
    },
    { method: "POST", url: "/api/buckets", payload: { name: "Home", color: "#ffc23d" }, status: 201 },
    { method: "PATCH", url: `/api/recipes/${missingId()}`, payload: { name: "x" }, status: 404 },
    { method: "DELETE", url: `/api/meal-plans/${missingId()}`, status: 404 },
    { method: "POST", url: "/api/todos/reorder", payload: {}, status: 400 },
  ] as const)("$method $url ($status)", async ({ method, url, payload, status }) => {
    const response = await send({ method, url, payload, cookies: memberCookies });
    expect(response.statusCode).toBe(status);
    expectApiHeaders(response, PRIVATE);
  });

  it("a 401 without a session", async () => {
    const response = await send({ method: "GET", url: "/api/todos" });
    expect(response.statusCode).toBe(401);
    expectApiHeaders(response, PRIVATE);
  });

  it("a 403 from the CSRF check", async () => {
    const response = await app.inject({ method: "POST", url: "/api/todos", cookies: memberCookies, payload: {} });
    expect(response.statusCode).toBe(403);
    expectApiHeaders(response, PRIVATE);
  });

  // Including under /api/auth: no auth route matched, and the body is only a message.
  it.each([
    ["GET", "/api"],
    ["GET", "/api/"],
    ["GET", "/api/nope"],
    ["GET", "/api/nope?x=1"],
    ["GET", "/api/auth/nope"],
    ["POST", "/api/auth/session"],
  ] as const)("the JSON 404 at %s %s", async (method, url) => {
    const response = await send({ method, url, cookies: memberCookies });
    expect(response.statusCode).toBe(404);
    expectApiHeaders(response, PRIVATE);
  });

  it("a compressed response still varies on Accept-Encoding", async () => {
    const response = await send({
      method: "GET",
      url: "/api/todos",
      cookies: memberCookies,
      headers: { "accept-encoding": "gzip" },
    });
    expect(response.headers["content-encoding"]).toBe("gzip");
    expectApiHeaders(response, PRIVATE);
    expect(String(response.headers.vary)).toMatch(/accept-encoding/i);
  });
});

describe("the session check: cacheable per user", () => {
  it("signed in", async () => {
    const response = await send({ method: "GET", url: "/api/auth/session", cookies: memberCookies });
    expect(response.json()).toMatchObject({ authenticated: true });
    expectApiHeaders(response, PRIVATE);
  });

  it("signed out", async () => {
    const response = await send({ method: "GET", url: "/api/auth/session" });
    expect(response.json()).toMatchObject({ authenticated: false });
    expectApiHeaders(response, PRIVATE);
  });

  it("HEAD", async () => {
    const response = await send({ method: "HEAD", url: "/api/auth/session", cookies: memberCookies });
    expect(response.statusCode).toBe(200);
    expectApiHeaders(response, PRIVATE);
  });
});

// The service worker files each response under the user this names (Phase 3 T4).
describe("the session's user, named on every response that had one", () => {
  it.each(["/api/todos", "/api/buckets", "/api/recipes", "/api/meal-plans", "/api/auth/session"])(
    "GET %s signed in",
    async (url) => {
      const response = await send({ method: "GET", url, cookies: memberCookies });
      expect(response.statusCode).toBe(200);
      expect(response.headers[SESSION_USER_HEADER]).toBe(memberId);
    },
  );

  it("a 404 behind the session check", async () => {
    const response = await send({
      method: "PATCH",
      url: `/api/recipes/${missingId()}`,
      payload: { name: "x" },
      cookies: memberCookies,
    });
    expect(response.statusCode).toBe(404);
    expect(response.headers[SESSION_USER_HEADER]).toBe(memberId);
  });

  it.each(["/api/todos", "/api/auth/session"])("not on GET %s signed out", async (url) => {
    const response = await send({ method: "GET", url });
    expect(response.headers[SESSION_USER_HEADER]).toBeUndefined();
  });
});

describe("auth and invite routes: never stored", () => {
  it.each([
    { method: "POST", url: "/api/auth/login", payload: { email: "nobody@example.com", password: "wrong password" } },
    { method: "POST", url: "/api/auth/signup", payload: {} },
    { method: "POST", url: "/api/auth/invite-status", payload: {} },
    { method: "POST", url: "/api/auth/logout" },
  ] as const)("$method $url", async ({ method, url, payload }) => {
    const response = await send({ method, url, payload });
    expectApiHeaders(response, NO_STORE);
  });

  it("a successful login, which answers with the session", async () => {
    const { email } = await createUserSession(app);
    const response = await send({
      method: "POST",
      url: "/api/auth/login",
      payload: { email, password: "correct horse battery staple" },
    });
    expect(response.statusCode).toBe(200);
    expectApiHeaders(response, NO_STORE);
  });

  it("a successful logout", async () => {
    const response = await send({ method: "POST", url: "/api/auth/logout", cookies: memberCookies });
    expect(response.statusCode).toBe(200);
    expectApiHeaders(response, NO_STORE);
  });

  it("a rate-limited sign-in (429)", async () => {
    // One fixed address, so the 11th attempt in the minute is refused.
    const attempt = () =>
      app.inject({
        method: "POST",
        url: "/api/auth/invite-status",
        headers: originHeaders,
        remoteAddress: "10.239.0.1",
        payload: {},
      });
    for (let i = 0; i < 10; i++) await attempt();
    const response = await attempt();
    expect(response.statusCode).toBe(429);
    expectApiHeaders(response, NO_STORE);
  });

  it("creating, listing and revoking invites", async () => {
    const created = await send({ method: "POST", url: "/api/invites", cookies: adminCookies });
    expect(created.statusCode).toBe(201);
    expectApiHeaders(created, NO_STORE);

    const listed = await send({ method: "GET", url: "/api/invites", cookies: adminCookies });
    expect(listed.statusCode).toBe(200);
    expectApiHeaders(listed, NO_STORE);

    const revoked = await send({
      method: "DELETE",
      url: `/api/invites/${created.json<{ id: string }>().id}`,
      cookies: adminCookies,
    });
    expect(revoked.statusCode).toBe(204);
    expectApiHeaders(revoked, NO_STORE);
  });

  // The router decodes the path before matching, so these reach the invite
  // list and login handlers. The headers follow the matched route.
  it("an invite route reached through a percent-encoded path", async () => {
    const response = await send({ method: "GET", url: "/api/%69nvites", cookies: adminCookies });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toHaveProperty("invites");
    expectApiHeaders(response, NO_STORE);
  });

  it("login reached through a percent-encoded path", async () => {
    const response = await send({
      method: "POST",
      url: "/api/%61uth/login",
      payload: { email: "nobody@example.com", password: "wrong password" },
    });
    expect(response.statusCode).toBe(401);
    expectApiHeaders(response, NO_STORE);
  });

  it("an invite route refused to a member", async () => {
    const response = await send({ method: "GET", url: "/api/invites", cookies: memberCookies });
    expect(response.statusCode).toBe(403);
    expectApiHeaders(response, NO_STORE);
  });
});

describe("outside /api: headers unchanged", () => {
  it("/health", async () => {
    const response = await send({ method: "GET", url: "/health" });
    expect(response.headers["cache-control"]).toBeUndefined();
    expect(response.headers.vary).toBeUndefined();
  });

  it.each(["/", "/signup"])("the app shell at %s", async (url) => {
    const response = await send({ method: "GET", url });
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["cache-control"]).toBe("no-cache");
    expect(String(response.headers.vary ?? "")).not.toMatch(/cookie/i);
  });

  it("a hashed asset", async () => {
    const response = await send({ method: "GET", url: "/assets/index-abc123.js" });
    expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(String(response.headers.vary ?? "")).not.toMatch(/cookie/i);
  });
});

describe("appendVary", () => {
  it.each([
    [undefined, "Cookie"],
    ["", "Cookie"],
    ["accept-encoding", "accept-encoding, Cookie"],
    ["Accept-Encoding, cookie", "Accept-Encoding, cookie"],
    ["*", "*"],
  ])("%j → %j", (existing, expected) => {
    expect(appendVary(existing, "Cookie")).toBe(expected);
  });
});

describe("a route's own Cache-Control", () => {
  it("is left alone", async () => {
    const custom = await startCustomApp();
    try {
      const response = await custom.inject({ method: "GET", url: "/api/custom" });
      expect(response.headers["cache-control"]).toBe("max-age=60");
      expect(String(response.headers.vary)).toMatch(/cookie/i);
    } finally {
      await custom.close();
    }
  });
});

/** A bare Fastify app with the hook and one route that sets its own header. */
async function startCustomApp(): Promise<FastifyInstance> {
  const custom = Fastify();
  custom.register(
    (api, _options, done) => {
      registerApiCacheHeaders(api);
      api.get("/custom", (_request, reply) => reply.header("cache-control", "max-age=60").send({ ok: true }));
      done();
    },
    { prefix: "/api" },
  );
  await custom.ready();
  return custom;
}
