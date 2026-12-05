import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { BODY_LIMIT } from "../src/app";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

/**
 * The API-wide rate limit (app.ts), with small limits so a test can reach
 * them: per signed-in user, reads and writes counted apart, by address before
 * sign-in. The limiter's counts live as long as the app, so each test uses
 * its own users and addresses. Also how much of a request the server reads
 * before it knows who sent it.
 */

const LIMITS = { reads: 5, writes: 3 };

let app: FastifyInstance;

beforeAll(async () => {
  app = await startTestServer({ apiRateLimits: LIMITS });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
});

function createBucket(cookies: Record<string, string>, name: string) {
  return app.inject({
    method: "POST",
    url: "/api/buckets",
    headers: originHeaders,
    cookies,
    payload: { name, color: "#FF8800" },
  });
}

describe("API-wide rate limit", () => {
  it("refuses a user's writes past the limit, and keeps their reads and other users going", async () => {
    const alice = await createUserSession(app);
    const bob = await createUserSession(app);

    for (let index = 0; index < LIMITS.writes; index++) {
      expect((await createBucket(alice.cookies, `b${index}`)).statusCode).toBe(201);
    }
    const refused = await createBucket(alice.cookies, "one more");
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toMatch(/^Rate limit exceeded/);
    expect(refused.headers["retry-after"]).toBeDefined();

    expect((await app.inject({ method: "GET", url: "/api/buckets", cookies: alice.cookies })).statusCode).toBe(200);
    expect((await createBucket(bob.cookies, "Bob's")).statusCode).toBe(201);
  });

  it("refuses a user's reads past the limit", async () => {
    const alice = await createUserSession(app);
    const read = () => app.inject({ method: "GET", url: "/api/todos", cookies: alice.cookies });

    for (let index = 0; index < LIMITS.reads; index++) {
      expect((await read()).statusCode).toBe(200);
    }
    expect((await read()).statusCode).toBe(429);
  });

  it("counts one user's sessions together", async () => {
    const alice = await createUserSession(app);
    const email = alice.email;
    // A second sign-in from another address: a second device.
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: originHeaders,
      remoteAddress: "10.9.0.2",
      payload: { email, password: "correct horse battery staple" },
    });
    expect(login.statusCode).toBe(200);
    const phone = Object.fromEntries(login.cookies.map((cookie) => [cookie.name, cookie.value]));

    for (let index = 0; index < LIMITS.writes; index++) {
      expect((await createBucket(alice.cookies, `b${index}`)).statusCode).toBe(201);
    }
    expect((await createBucket(phone, "from the phone")).statusCode).toBe(429);
  });

  it("counts signed-out requests by address", async () => {
    const session = (remoteAddress: string) => app.inject({ method: "GET", url: "/api/auth/session", remoteAddress });

    for (let index = 0; index < LIMITS.reads; index++) {
      expect((await session("10.9.1.1")).statusCode).toBe(200);
    }
    expect((await session("10.9.1.1")).statusCode).toBe(429);
    expect((await session("10.9.1.2")).statusCode).toBe(200);
  });

  it("counts a route with a limit of its own against the API-wide limit too", async () => {
    // Login allows 10 a minute (auth.routes.test.ts), more than LIMITS.writes.
    const login = () =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: originHeaders,
        remoteAddress: "10.9.2.1",
        payload: { email: "nobody@example.com", password: "wrong password" },
      });
    for (let index = 0; index < LIMITS.writes; index++) {
      expect((await login()).statusCode).toBe(401);
    }
    expect((await login()).statusCode).toBe(429);
  });

  it("counts signed-out requests to a route that needs a session", async () => {
    const send = () =>
      app.inject({
        method: "POST",
        url: "/api/todos",
        headers: originHeaders,
        remoteAddress: "10.9.5.1",
        payload: { title: "x", bucketId: null, dueDate: null },
      });
    for (let index = 0; index < LIMITS.writes; index++) {
      expect((await send()).statusCode).toBe(401);
    }
    expect((await send()).statusCode).toBe(429);
  });

  it("counts a signed-in user's session checks against them, not their address", async () => {
    // Two people behind one address: each has their own budget.
    const alice = await createUserSession(app);
    const bob = await createUserSession(app);
    const session = (cookies: Record<string, string>) =>
      app.inject({ method: "GET", url: "/api/auth/session", cookies, remoteAddress: "10.9.6.1" });

    for (let index = 0; index < LIMITS.reads; index++) {
      expect((await session(alice.cookies)).statusCode).toBe(200);
    }
    expect((await session(alice.cookies)).statusCode).toBe(429);
    expect((await session(bob.cookies)).statusCode).toBe(200);
    // Their address's signed-out budget is untouched.
    const signedOut = await app.inject({ method: "GET", url: "/api/auth/session", remoteAddress: "10.9.6.1" });
    expect(signedOut.statusCode).toBe(200);
  });

  it("counts an IPv6 client's whole /64 as one address", async () => {
    // One client holds a /64 and can send from any address in it.
    const session = (remoteAddress: string) => app.inject({ method: "GET", url: "/api/auth/session", remoteAddress });

    for (let index = 0; index < LIMITS.reads; index++) {
      expect((await session(`2001:db8:9:1::${index + 1}`)).statusCode).toBe(200);
    }
    expect((await session("2001:db8:9:1:ffff::1")).statusCode).toBe(429);
    expect((await session("2001:db8:9:2::1")).statusCode).toBe(200);
  });

  it("counts an IPv4-mapped IPv6 address as its IPv4 address", async () => {
    const session = (remoteAddress: string) => app.inject({ method: "GET", url: "/api/auth/session", remoteAddress });

    for (let index = 0; index < LIMITS.reads; index++) {
      expect((await session("10.9.7.1")).statusCode).toBe(200);
    }
    expect((await session("::ffff:10.9.7.1")).statusCode).toBe(429);
  });

  it("counts an /api path that matches no route", async () => {
    const send = () => app.inject({ method: "GET", url: "/api/nope", remoteAddress: "10.9.8.1" });
    for (let index = 0; index < LIMITS.reads; index++) {
      expect((await send()).statusCode).toBe(404);
    }
    expect((await send()).statusCode).toBe(429);
  });

  it("doesn't limit routes outside /api", async () => {
    for (let index = 0; index < LIMITS.reads + 2; index++) {
      expect((await app.inject({ method: "GET", url: "/health", remoteAddress: "10.9.3.1" })).statusCode).toBe(200);
    }
  });
});

describe("request bodies", () => {
  it("refuses a signed-out write before reading its body", async () => {
    const send = (payload: string) =>
      app.inject({
        method: "POST",
        url: "/api/todos",
        headers: { ...originHeaders, "content-type": "application/json" },
        remoteAddress: "10.9.4.1",
        payload,
      });

    // Not JSON, and over the body limit: either would be a 400 or 413 once read.
    expect((await send("{not json")).statusCode).toBe(401);
    expect((await send(JSON.stringify({ title: "x".repeat(BODY_LIMIT) }))).statusCode).toBe(401);
  });

  it("refuses an /api path that matches no route before reading its body", async () => {
    const send = (payload: string) =>
      app.inject({
        method: "POST",
        url: "/api/nope",
        headers: { ...originHeaders, "content-type": "application/json" },
        remoteAddress: "10.9.4.2",
        payload,
      });

    expect((await send("{not json")).statusCode).toBe(404);
    expect((await send(JSON.stringify({ title: "x".repeat(BODY_LIMIT) }))).statusCode).toBe(404);
  });

  it("refuses a signed-in body over the limit", async () => {
    const alice = await createUserSession(app);
    const response = await app.inject({
      method: "POST",
      url: "/api/recipes",
      headers: originHeaders,
      cookies: alice.cookies,
      payload: { name: "x".repeat(BODY_LIMIT) },
    });
    expect(response.statusCode).toBe(413);
  });
});
