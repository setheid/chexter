import { Writable } from "node:stream";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MeResponse } from "@todo-app/shared";

import { buildApp } from "../src/app";
import { invitesCollection, sessionsCollection, usersCollection } from "../src/db/collections";
import { hashPassword } from "../src/lib/passwords";
import { FailedLoginThrottle, loginThrottleKey } from "../src/modules/auth/login-throttle";
import { requireAdmin, requireSession } from "../src/modules/auth/require-session";
import type { SignupHooks } from "../src/modules/auth/service";
import { hashToken } from "../src/lib/tokens";
import { sessionCookieName, sessionCookieOptions } from "../src/modules/auth/session";
import {
  createInvite,
  getInviteStatus,
  reconcileSignups,
  reserveInvite,
  revokeInvite,
} from "../src/modules/invites/service";
import { resetUserPassword } from "../src/modules/users/service";
import {
  TEST_ORIGIN,
  TEST_PASSWORD,
  cookiesOf,
  createUserSession,
  insertTestUser,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
} from "./helpers/server";

// Mutated per test: the app reads these at call time.
const hooks: SignupHooks = {};

let app: FastifyInstance;
let adminId: ObjectId;

beforeAll(async () => {
  app = await startTestServer({ signupEnabled: true, signupHooks: hooks });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  delete hooks.afterInsert;
  delete hooks.afterFinalize;
  delete hooks.afterActivate;
  ip = nextIp();
  adminId = await insertTestUser({ email: "admin@example.com", role: "admin" });
});

// A fresh client IP per test, so per-IP rate limits never carry over between
// tests (the app, and its rate-limit store, live for the whole file).
let ipCounter = 0;
let ip: string;
function nextIp(): string {
  ipCounter++;
  return `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

type PostOptions = { cookies?: Record<string, string>; ip?: string; headers?: Record<string, string> };

function post(url: string, payload: unknown, options: PostOptions = {}) {
  return app.inject({
    method: "POST",
    url,
    payload: payload as Record<string, unknown>,
    cookies: options.cookies,
    remoteAddress: options.ip ?? ip,
    headers: { ...originHeaders, ...options.headers },
  });
}

function signupBody(token: string, overrides: Record<string, string> = {}) {
  return {
    inviteToken: token,
    email: "friend@example.com",
    displayName: "Friend",
    password: TEST_PASSWORD,
    ...overrides,
  };
}

function signup(token: string, overrides: Record<string, string> = {}, options: PostOptions = {}) {
  return post("/api/auth/signup", signupBody(token, overrides), options);
}

function login(email: string, password: string, options: PostOptions = {}) {
  return post("/api/auth/login", { email, password }, options);
}

async function invite(id: ObjectId) {
  return invitesCollection().findOne({ _id: id });
}

async function activeUsers(email: string) {
  return usersCollection().find({ email, status: "active" }).toArray();
}

const INVALID_INVITE = { message: "This invite is no longer valid" };

describe("POST /api/auth/signup", () => {
  it("creates an active member, spends the invite, and signs them in", async () => {
    const { token, id } = await createInvite(adminId);

    const response = await signup(token, { email: "  Friend@Example.COM " });
    expect(response.statusCode).toBe(200);
    const body = response.json<MeResponse>();
    expect(body).toMatchObject({
      authenticated: true,
      user: { email: "friend@example.com", displayName: "Friend", role: "member" },
    });

    const user = await usersCollection().findOne({ email: "friend@example.com" });
    expect(user).toMatchObject({ status: "active", role: "member", invitedBy: adminId });
    expect(user).not.toHaveProperty("inviteId");
    expect(user).not.toHaveProperty("pendingSince");
    expect(user!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(body.user?.id).toBe(user!._id.toHexString());
    expect(body).not.toHaveProperty("user.passwordHash");

    expect(await invite(id)).toMatchObject({ usedByUserId: user!._id, reservedBy: user!._id });
    expect(await getInviteStatus(token)).toEqual({ valid: false, reason: "used" });

    const session = await app.inject({ method: "GET", url: "/api/auth/session", cookies: cookiesOf(response) });
    expect(session.json()).toMatchObject({ authenticated: true, user: { id: user!._id.toHexString() } });
  });

  it("the new account can log in afterwards", async () => {
    const { token } = await createInvite(adminId);
    expect((await signup(token)).statusCode).toBe(200);
    expect((await login("friend@example.com", TEST_PASSWORD)).statusCode).toBe(200);
  });

  it("refuses a used invite", async () => {
    const { token } = await createInvite(adminId);
    expect((await signup(token)).statusCode).toBe(200);

    const second = await signup(token, { email: "other@example.com" });
    expect(second.statusCode).toBe(410);
    expect(second.json()).toEqual(INVALID_INVITE);
    expect(await usersCollection().countDocuments({ email: "other@example.com" })).toBe(0);
  });

  it("refuses an expired invite", async () => {
    const { token } = await createInvite(adminId, { ttlMs: -1000 });
    const response = await signup(token);
    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual(INVALID_INVITE);
  });

  it("refuses a revoked invite", async () => {
    const { token, id } = await createInvite(adminId);
    await revokeInvite(id, adminId);
    const response = await signup(token);
    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual(INVALID_INVITE);
  });

  it.each([
    ["garbage", "not-a-token"],
    ["well-formed but unknown", "A".repeat(43)],
  ])("refuses a %s token", async (_label, token) => {
    const response = await signup(token);
    expect(response.statusCode).toBe(410);
    expect(response.json()).toEqual(INVALID_INVITE);
    expect(await usersCollection().countDocuments({ email: "friend@example.com" })).toBe(0);
  });

  it("rejects an invalid body before touching the invite", async () => {
    const { token, id } = await createInvite(adminId);
    const response = await signup(token, { password: "short" });
    expect(response.statusCode).toBe(400);
    expect(await invite(id)).toMatchObject({ reservedBy: null, usedAt: null });
  });

  it("only reads the token from the body", async () => {
    const { token } = await createInvite(adminId);
    const { inviteToken: _omitted, ...body } = signupBody(token);
    const response = await post(`/api/auth/signup?inviteToken=${token}`, body);
    expect(response.statusCode).toBe(400);
  });

  describe("duplicate email", () => {
    it("does not burn the invite when the email belongs to an active account", async () => {
      await insertTestUser({ email: "friend@example.com" });
      const { token, id } = await createInvite(adminId);

      const response = await signup(token, { email: "FRIEND@example.com" });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ message: "That email is already in use" });

      expect(await invite(id)).toMatchObject({ usedAt: null, reservedBy: null, reservedUntil: null });
      expect(await getInviteStatus(token)).toEqual({ valid: true });
      // The same link still works with another email.
      expect((await signup(token, { email: "new@example.com" })).statusCode).toBe(200);
    });

    it("clears an orphaned pending account and succeeds without waiting for a sweep", async () => {
      // A signup crashed after inserting its pending user; its reservation has lapsed.
      const orphanInvite = await createInvite(adminId);
      hooks.afterInsert = () => Promise.reject(new Error("simulated crash after step 2"));
      expect((await signup(orphanInvite.token)).statusCode).toBe(500);
      delete hooks.afterInsert;
      await invitesCollection().updateOne(
        { _id: orphanInvite.id },
        { $set: { reservedUntil: new Date(Date.now() - 1000) } },
      );

      const { token, id } = await createInvite(adminId);
      const response = await signup(token);
      expect(response.statusCode).toBe(200);

      const users = await usersCollection().find({ email: "friend@example.com" }).toArray();
      expect(users).toHaveLength(1);
      expect(users[0]).toMatchObject({ status: "active", _id: (await invite(id))!.usedByUserId });
      // The orphan's invite was fenced, not spent, and works again.
      expect(await getInviteStatus(orphanInvite.token)).toEqual({ valid: true });
    });

    it("asks the user to try again when another signup for that email is still in flight", async () => {
      const first = await createInvite(adminId);
      const second = await createInvite(adminId);

      let secondResponse: LightMyRequestResponse | undefined;
      hooks.afterInsert = async () => {
        delete hooks.afterInsert;
        secondResponse = await signup(second.token);
      };
      const firstResponse = await signup(first.token);

      expect(secondResponse!.statusCode).toBe(409);
      expect(secondResponse!.json()).toEqual({
        message: "A signup for that email is in progress. Try again in a moment.",
      });
      // The second invite was released, not spent.
      expect(await invite(second.id)).toMatchObject({ usedAt: null, reservedBy: null });
      // The first signup was untouched and finished.
      expect(firstResponse.statusCode).toBe(200);
      expect(await activeUsers("friend@example.com")).toHaveLength(1);
    });
  });

  describe("interleavings", () => {
    it("two concurrent signups with one token yield exactly one active user", async () => {
      const { token, id } = await createInvite(adminId);

      const responses = await Promise.all([
        signup(token, { email: "a@example.com" }),
        signup(token, { email: "b@example.com" }),
      ]);

      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 410]);
      const users = await usersCollection()
        .find({ email: { $in: ["a@example.com", "b@example.com"] } })
        .toArray();
      expect(users).toHaveLength(1);
      expect(users[0]).toMatchObject({ status: "active", _id: (await invite(id))!.usedByUserId });
    });

    it("a second signup while the first holds the reservation is refused and leaves no user", async () => {
      const { token } = await createInvite(adminId);

      let second: LightMyRequestResponse | undefined;
      hooks.afterInsert = async () => {
        delete hooks.afterInsert;
        second = await signup(token, { email: "b@example.com" });
      };
      expect((await signup(token, { email: "a@example.com" })).statusCode).toBe(200);
      expect(second!.statusCode).toBe(410);
      expect(await usersCollection().countDocuments({ email: "b@example.com" })).toBe(0);
    });

    it("rejects a login attempt while the signup is still pending", async () => {
      const { token } = await createInvite(adminId);

      let duringSignup: LightMyRequestResponse | undefined;
      hooks.afterInsert = async () => {
        duringSignup = await login("friend@example.com", TEST_PASSWORD);
      };
      expect((await signup(token)).statusCode).toBe(200);

      expect(duringSignup!.statusCode).toBe(401);
      expect(duringSignup!.json()).toEqual({ message: "Invalid email or password" });
      expect(duringSignup!.cookies).toHaveLength(0);
    });

    it("rolls a signup back when it crashes after step 2 (pending user inserted)", async () => {
      const { token, id } = await createInvite(adminId);
      hooks.afterInsert = () => Promise.reject(new Error("simulated crash after step 2"));
      expect((await signup(token)).statusCode).toBe(500);
      const pending = await usersCollection().findOne({ email: "friend@example.com" });
      expect(pending).toMatchObject({ status: "pending", inviteId: id });
      expect((await login("friend@example.com", TEST_PASSWORD)).statusCode).toBe(401);

      // While the reservation is live, recovery leaves it alone.
      expect(await reconcileSignups()).toMatchObject({ inFlight: 1, deleted: 0 });

      await invitesCollection().updateOne({ _id: id }, { $set: { reservedUntil: new Date(Date.now() - 1000) } });
      expect(await reconcileSignups()).toMatchObject({ deleted: 1 });
      expect(await usersCollection().findOne({ _id: pending!._id })).toBeNull();
      expect(await invite(id)).toMatchObject({ usedAt: null, reservedBy: null });

      // The invite is unspent and can be used again.
      delete hooks.afterInsert;
      expect((await signup(token)).statusCode).toBe(200);
    });

    it("rolls a signup forward when it crashes after step 3 (invite spent)", async () => {
      const { token, id } = await createInvite(adminId);
      hooks.afterFinalize = () => Promise.reject(new Error("simulated crash after step 3"));
      const crashed = await signup(token);
      expect(crashed.statusCode).toBe(500);
      expect(crashed.cookies).toHaveLength(0);
      const pending = await usersCollection().findOne({ email: "friend@example.com" });
      expect(pending).toMatchObject({ status: "pending" });
      expect(await invite(id)).toMatchObject({ usedByUserId: pending!._id });

      expect(await reconcileSignups()).toMatchObject({ activated: 1 });
      expect(await usersCollection().findOne({ _id: pending!._id })).toMatchObject({ status: "active" });
      expect((await login("friend@example.com", TEST_PASSWORD)).statusCode).toBe(200);
    });

    it("creates no session when an admin resets the password just after activation", async () => {
      const { token } = await createInvite(adminId);
      hooks.afterActivate = async () => {
        expect((await resetUserPassword("friend@example.com", "a brand new passphrase")).ok).toBe(true);
      };

      const response = await signup(token);
      expect(response.statusCode).toBe(401);
      expect(response.cookies).toHaveLength(0);
      const user = await usersCollection().findOne({ email: "friend@example.com" });
      expect(user).toMatchObject({ status: "active" });
      expect(await sessionsCollection().countDocuments({ userId: user!._id })).toBe(0);
    });

    it("rolls the user back when the invite is revoked during the signup", async () => {
      const { token, id } = await createInvite(adminId);
      hooks.afterInsert = async () => {
        await revokeInvite(id, adminId);
      };

      const response = await signup(token);
      expect(response.statusCode).toBe(410);
      expect(response.json()).toEqual(INVALID_INVITE);
      expect(response.cookies).toHaveLength(0);
      expect(await usersCollection().countDocuments({ email: "friend@example.com" })).toBe(0);
      expect(await invite(id)).toMatchObject({ usedAt: null, usedByUserId: null });
    });

    it("rolls the user back when its reservation lapsed and another signup took it", async () => {
      const { token, id } = await createInvite(adminId);
      const otherUserId = new ObjectId();
      hooks.afterInsert = async () => {
        await invitesCollection().updateOne({ _id: id }, { $set: { reservedUntil: new Date(Date.now() - 1000) } });
        expect(await reserveInvite(token, otherUserId)).not.toBeNull();
      };

      const response = await signup(token);
      expect(response.statusCode).toBe(410);
      expect(await usersCollection().countDocuments({ email: "friend@example.com" })).toBe(0);
      expect(await invite(id)).toMatchObject({ reservedBy: otherUserId, usedAt: null });
    });
  });

  it("is a 404 when SIGNUP_ENABLED is off", async () => {
    const disabled = buildApp({ signupEnabled: false });
    try {
      await disabled.ready();
      const { token } = await createInvite(adminId);
      const response = await disabled.inject({
        method: "POST",
        url: "/api/auth/signup",
        headers: originHeaders,
        payload: signupBody(token),
      });
      expect(response.statusCode).toBe(404);
      expect(await getInviteStatus(token)).toEqual({ valid: true });
      // Login still works with the flag off.
      const loginResponse = await disabled.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: originHeaders,
        payload: { email: "admin@example.com", password: TEST_PASSWORD },
      });
      expect(loginResponse.statusCode).toBe(200);
    } finally {
      await disabled.close();
    }
  });

  it("never logs the invite token or the password", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logged = buildApp({ signupEnabled: true, logger: { level: "trace", stream } });
    try {
      await logged.ready();
      const success = await createInvite(adminId);
      const rejected = await createInvite(adminId);
      const send = (payload: object) =>
        logged.inject({ method: "POST", url: "/api/auth/signup", headers: originHeaders, payload });

      expect((await send(signupBody(success.token))).statusCode).toBe(200);
      // A failure and an invalid body (400) too.
      expect((await send(signupBody(success.token, { email: "x@example.com" }))).statusCode).toBe(410);
      expect((await send(signupBody(rejected.token, { email: "not-an-email" }))).statusCode).toBe(400);

      const output = lines.join("");
      expect(output).toContain("/api/auth/signup"); // the logger really ran
      for (const secret of [success.token, rejected.token, TEST_PASSWORD]) {
        expect(output).not.toContain(secret);
      }
    } finally {
      await logged.close();
    }
  });
});

describe("POST /api/auth/login", () => {
  it("signs in an active user with a normalized email", async () => {
    const userId = await insertTestUser({ email: "me@example.com" });

    const response = await login("  ME@example.com ", TEST_PASSWORD);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      authenticated: true,
      user: { id: userId.toHexString(), email: "me@example.com", role: "member" },
    });
    expect(await sessionsCollection().findOne({ userId })).not.toBeNull();
  });

  it("gives an identical answer for an unknown email and a wrong password", async () => {
    await insertTestUser({ email: "me@example.com" });

    const unknown = await login("nobody@example.com", TEST_PASSWORD);
    const wrong = await login("me@example.com", "wrong password here");

    expect(unknown.statusCode).toBe(401);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.body).toBe(wrong.body);
    expect(unknown.json()).toEqual({ message: "Invalid email or password" });
    expect(unknown.cookies).toHaveLength(0);
    expect(wrong.cookies).toHaveLength(0);
  });

  it("rejects pending users even with the right password", async () => {
    const { token, id } = await createInvite(adminId);
    const userId = new ObjectId();
    await reserveInvite(token, userId);
    await usersCollection().insertOne({
      _id: userId,
      email: "pending@example.com",
      displayName: "Pending",
      passwordHash: await hashPassword(TEST_PASSWORD),
      role: "member",
      status: "pending",
      createdAt: new Date(),
      invitedBy: adminId,
      inviteId: id,
      pendingSince: new Date(),
    });

    const response = await login("pending@example.com", TEST_PASSWORD);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ message: "Invalid email or password" });
  });

  it("rotates the session id instead of reusing the request's cookie", async () => {
    await insertTestUser({ email: "me@example.com" });
    const first = cookiesOf(await login("me@example.com", TEST_PASSWORD));

    const second = await login("me@example.com", TEST_PASSWORD, { cookies: first });
    const rotated = cookiesOf(second);
    expect(rotated.todo_app_session).toBeDefined();
    expect(rotated.todo_app_session).not.toBe(first.todo_app_session);

    // The old session is gone.
    const old = await app.inject({ method: "GET", url: "/api/auth/session", cookies: first });
    expect(old.json()).toMatchObject({ authenticated: false });
    expect(await sessionsCollection().countDocuments()).toBe(1);
  });

  it("sets an httpOnly, signed, host-only, SameSite=Lax cookie", async () => {
    await insertTestUser({ email: "me@example.com" });
    const response = await login("me@example.com", TEST_PASSWORD);
    const cookie = response.cookies.find((c) => c.name === "todo_app_session")!;

    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    expect(cookie.domain).toBeUndefined();
    expect(cookie.secure).toBeFalsy(); // not production

    // Signed, and tampering is refused.
    const token = cookie.value.slice(0, cookie.value.lastIndexOf("."));
    const tampered = await app.inject({
      method: "GET",
      url: "/api/auth/session",
      cookies: { todo_app_session: `${token}.forged` },
    });
    expect(tampered.json()).toMatchObject({ authenticated: false });
  });

  it("stores only a hash of the session token, which does not sign anyone in", async () => {
    await insertTestUser({ email: "me@example.com" });
    const response = await login("me@example.com", TEST_PASSWORD);
    const cookie = response.cookies.find((c) => c.name === "todo_app_session")!;
    const token = cookie.value.slice(0, cookie.value.lastIndexOf("."));

    const session = await sessionsCollection().findOne({});
    expect(session!.token).toBe(hashToken(token));

    // Even correctly signed, what the database holds is not a session cookie.
    const fromDatabase = await app.inject({
      method: "GET",
      url: "/api/auth/session",
      cookies: { todo_app_session: app.signCookie(session!.token) },
    });
    expect(fromDatabase.json()).toMatchObject({ authenticated: false });
  });

  it("names the cookie with the __Host- prefix only in production", () => {
    expect(sessionCookieName(true)).toBe("__Host-todo_app_session");
    expect(sessionCookieName(false)).toBe("todo_app_session");
  });

  it("marks the cookie secure in production", () => {
    expect(sessionCookieOptions(true)).toMatchObject({ secure: true, httpOnly: true, signed: true, sameSite: "lax" });
    expect(sessionCookieOptions(true)).not.toHaveProperty("domain");
  });

  describe("rate limits", () => {
    it("returns 429 after 10 logins a minute from one IP", async () => {
      for (let i = 0; i < 10; i++) {
        // Different emails, so the per-email limit never kicks in.
        expect((await login(`user${i}@example.com`, TEST_PASSWORD)).statusCode).toBe(401);
      }
      const limited = await login("admin@example.com", TEST_PASSWORD);
      expect(limited.statusCode).toBe(429);
      expect(limited.headers["retry-after"]).toBeDefined();
    });

    it("limits two client IPs independently", async () => {
      const a = nextIp();
      const b = nextIp();
      for (let i = 0; i < 10; i++) {
        await login(`user${i}@example.com`, TEST_PASSWORD, { ip: a });
      }
      expect((await login("admin@example.com", TEST_PASSWORD, { ip: a })).statusCode).toBe(429);
      expect((await login("admin@example.com", TEST_PASSWORD, { ip: b })).statusCode).toBe(200);
    });

    it("counts an IPv6 client's whole /64 as one address", async () => {
      // One client holds a /64 and can send from any address in it.
      for (let i = 0; i < 10; i++) {
        const response = await login(`ipv6-${i}@example.com`, TEST_PASSWORD, { ip: `2001:db8:0:1::${i + 1}` });
        expect(response.statusCode).toBe(401);
      }
      expect((await login("admin@example.com", TEST_PASSWORD, { ip: "2001:db8:0:1:ffff::1" })).statusCode).toBe(429);
      expect((await login("admin@example.com", TEST_PASSWORD, { ip: "2001:db8:0:2::1" })).statusCode).toBe(200);
    });

    it("ignores X-Forwarded-For when no proxy hops are trusted (the default)", async () => {
      for (let i = 0; i < 10; i++) {
        const forged = { "x-forwarded-for": nextIp() };
        expect((await login(`user${i}@example.com`, TEST_PASSWORD, { headers: forged })).statusCode).toBe(401);
      }
      const limited = await login("admin@example.com", TEST_PASSWORD, { headers: { "x-forwarded-for": nextIp() } });
      expect(limited.statusCode).toBe(429);
    });

    it("rate limits signup per IP too", async () => {
      for (let i = 0; i < 10; i++) {
        expect((await signup("not-a-token")).statusCode).toBe(410);
      }
      expect((await signup("not-a-token")).statusCode).toBe(429);
    });

    // The throttle lives as long as the app, so these tests use emails no other test logs in with.
    it("delays an email after 5 failed logins, from any IP, even with the right password", async () => {
      await insertTestUser({ email: "throttled@example.com" });
      for (let i = 0; i < 5; i++) {
        expect((await login("throttled@example.com", "wrong password here", { ip: nextIp() })).statusCode).toBe(401);
      }

      const limited = await login("throttled@example.com", TEST_PASSWORD, { ip: nextIp() });
      expect(limited.statusCode).toBe(429);
      expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
      expect(limited.cookies).toHaveLength(0);

      // Other emails are unaffected.
      expect((await login("admin@example.com", TEST_PASSWORD, { ip: nextIp() })).statusCode).toBe(200);
    });

    it("shares one allowance across spellings the email collation treats as the same account", async () => {
      await insertTestUser({ email: "variants@example.com" });
      // Full-width letters: toLowerCase leaves them alone, the collation does not.
      const spellings = [
        "ｖariants@example.com",
        "vａriants@example.com",
        "VARIANTS@example.com",
        "variａnts@example.com",
        "variantｓ@example.com",
      ];
      for (const spelling of spellings) {
        expect((await login(spelling, "wrong password here", { ip: nextIp() })).statusCode).toBe(401);
      }
      expect((await login("ｖａriants@example.com", TEST_PASSWORD, { ip: nextIp() })).statusCode).toBe(429);
      expect((await login("variants@example.com", TEST_PASSWORD, { ip: nextIp() })).statusCode).toBe(429);
    });

    it("counts concurrent attempts before any password check finishes", async () => {
      await insertTestUser({ email: "concurrent@example.com" });
      const responses = await Promise.all(
        Array.from({ length: 10 }, () => login("concurrent@example.com", "wrong password here", { ip: nextIp() })),
      );
      const codes = responses.map((response) => response.statusCode).sort();
      expect(codes).toEqual([401, 401, 401, 401, 401, 429, 429, 429, 429, 429]);
    });

    it("throttles unknown emails the same way as real ones", async () => {
      for (let i = 0; i < 5; i++) {
        await login("throttled-unknown@example.com", TEST_PASSWORD, { ip: nextIp() });
      }
      expect((await login("throttled-unknown@example.com", TEST_PASSWORD, { ip: nextIp() })).statusCode).toBe(429);
    });
  });
});

describe("FailedLoginThrottle", () => {
  it("is a sliding delay that expires on its own, not a lockout", () => {
    const throttle = new FailedLoginThrottle(5, 15 * 60_000);
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) expect(throttle.begin("me@example.com", t0 + i * 60_000)).toBe(0);

    expect(throttle.begin("me@example.com", t0 + 5 * 60_000)).toBe(10 * 60_000);
    // Once the oldest attempt ages out, one more is allowed.
    expect(throttle.begin("me@example.com", t0 + 15 * 60_000 + 1)).toBe(0);
    expect(throttle.begin("me@example.com", t0 + 30 * 60_000)).toBe(0);
  });

  it("counts an attempt as soon as it begins, and refused attempts not at all", () => {
    const throttle = new FailedLoginThrottle(2, 60_000);
    expect(throttle.begin("me@example.com", 0)).toBe(0);
    expect(throttle.begin("me@example.com", 0)).toBe(0);
    // Two still in flight: a third must wait, however they turn out.
    expect(throttle.begin("me@example.com", 0)).toBe(60_000);
    expect(throttle.begin("me@example.com", 30_000)).toBe(30_000);
    expect(throttle.begin("me@example.com", 60_001)).toBe(0);
  });

  it("is cleared by a successful login", () => {
    const throttle = new FailedLoginThrottle(2, 60_000);
    throttle.begin("me@example.com", 0);
    throttle.begin("me@example.com", 1);
    expect(throttle.begin("me@example.com", 2)).toBeGreaterThan(0);
    throttle.clear("me@example.com");
    expect(throttle.begin("me@example.com", 2)).toBe(0);
  });

  it("makes room by evicting the least recently touched email that is not throttled", () => {
    const throttle = new FailedLoginThrottle(2, 60_000, 3);
    throttle.begin("victim@example.com", 0);
    throttle.begin("victim@example.com", 0); // throttled
    throttle.begin("a@example.com", 0);
    throttle.begin("b@example.com", 0);
    throttle.begin("c@example.com", 1); // full: evicts a, not the older victim
    expect(throttle.begin("victim@example.com", 2)).toBeGreaterThan(0);
    expect(throttle.begin("a@example.com", 2)).toBe(0); // forgotten; evicts b
    expect(throttle.begin("victim@example.com", 3)).toBeGreaterThan(0);
  });

  it("refuses new emails while every tracked one is throttled, until one frees up", () => {
    const throttle = new FailedLoginThrottle(1, 60_000, 2);
    throttle.begin("a@example.com", 0);
    throttle.begin("b@example.com", 10);
    expect(throttle.begin("c@example.com", 20)).toBe(59_980);
    expect(throttle.begin("c@example.com", 30)).toBe(59_970);
    // a ages out at 60_000 and can be evicted; b stays throttled.
    expect(throttle.begin("c@example.com", 60_001)).toBe(0);
    expect(throttle.begin("b@example.com", 60_002)).toBeGreaterThan(0);
  });

  it("rechecks a full table after a successful login frees a slot", () => {
    const throttle = new FailedLoginThrottle(2, 60_000, 2);
    throttle.begin("a@example.com", 0);
    throttle.begin("a@example.com", 0);
    throttle.begin("b@example.com", 0);
    throttle.begin("b@example.com", 0);
    expect(throttle.begin("c@example.com", 20)).toBeGreaterThan(0); // every slot throttled
    throttle.clear("a@example.com"); // a's in-flight attempt succeeded
    expect(throttle.begin("c@example.com", 30)).toBe(0); // takes a's slot; c isn't throttled
    // Full again, but c can be evicted, so d must not wait out the old deadline.
    expect(throttle.begin("d@example.com", 31)).toBe(0);
  });
});

describe("loginThrottleKey", () => {
  it("folds case and compatibility variants of an email to one key", () => {
    expect(loginThrottleKey("ＡＤＭＩＮ@example.com")).toBe("admin@example.com");
    expect(loginThrottleKey("ａdmin@example.com")).toBe("admin@example.com");
    expect(loginThrottleKey("éa@example.com")).not.toBe(loginThrottleKey("ea@example.com"));
  });
});

describe("GET /api/auth/session", () => {
  it("returns the signed-in user", async () => {
    const userId = await insertTestUser({ email: "me@example.com", displayName: "Me" });
    const cookies = cookiesOf(await login("me@example.com", TEST_PASSWORD));

    const response = await app.inject({ method: "GET", url: "/api/auth/session", cookies });
    expect(response.json()).toMatchObject({
      authenticated: true,
      user: { id: userId.toHexString(), email: "me@example.com", displayName: "Me", role: "member" },
    });
    expect(response.json<MeResponse>().expiresAt).toEqual(expect.any(String));
  });

  it("is unauthenticated without a cookie", async () => {
    const response = await app.inject({ method: "GET", url: "/api/auth/session" });
    expect(response.json()).toEqual({ authenticated: false, user: null, expiresAt: null });
  });

  it("logout ends the session", async () => {
    await insertTestUser({ email: "me@example.com" });
    const cookies = cookiesOf(await login("me@example.com", TEST_PASSWORD));
    const logout = await post("/api/auth/logout", {}, { cookies });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toEqual({ authenticated: false, user: null, expiresAt: null });
    const after = await app.inject({ method: "GET", url: "/api/auth/session", cookies });
    expect(after.json()).toMatchObject({ authenticated: false });
  });
});

describe("requireSession", () => {
  it("lets an active user's session through", async () => {
    const { cookies } = await createUserSession(app);
    expect((await app.inject({ method: "GET", url: "/api/todos", cookies })).statusCode).toBe(200);
  });

  it("locks a deleted user out immediately", async () => {
    const { userId, cookies } = await createUserSession(app);
    await usersCollection().deleteOne({ _id: userId });
    expect((await app.inject({ method: "GET", url: "/api/todos", cookies })).statusCode).toBe(401);
    expect(await sessionsCollection().countDocuments({ userId })).toBe(0);
  });

  it("rejects a session whose user is not active", async () => {
    const { userId, cookies } = await createUserSession(app);
    await usersCollection().updateOne(
      { _id: userId },
      { $set: { status: "pending", inviteId: new ObjectId(), pendingSince: new Date() } },
    );
    expect((await app.inject({ method: "GET", url: "/api/todos", cookies })).statusCode).toBe(401);
  });

  it("rejects requests with no session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/todos" })).statusCode).toBe(401);
  });
});

describe("test helper createUserSession", () => {
  it("signs in distinct users through /api/auth/login, with the requested role", async () => {
    const admin = await createUserSession(app, { role: "admin" });
    const member = await createUserSession(app);

    const sessionOf = async (cookies: Record<string, string>) =>
      (await app.inject({ method: "GET", url: "/api/auth/session", cookies })).json<MeResponse>();
    expect(await sessionOf(admin.cookies)).toMatchObject({ user: { id: admin.userId.toHexString(), role: "admin" } });
    expect(await sessionOf(member.cookies)).toMatchObject({
      user: { id: member.userId.toHexString(), role: "member" },
    });
    expect(admin.email).not.toBe(member.email);
  });
});

describe("requireAdmin", () => {
  let probe: FastifyInstance;

  beforeAll(async () => {
    probe = buildApp();
    probe.register(async (scope) => {
      scope.addHook("preHandler", requireSession);
      scope.addHook("preHandler", requireAdmin);
      scope.get("/admin-probe", (request) => ({ userId: request.userId?.toHexString() }));
    });
    await probe.ready();
  });

  afterAll(async () => {
    await probe.close();
  });

  async function probeAs(cookies: Record<string, string>) {
    return probe.inject({ method: "GET", url: "/admin-probe", cookies });
  }

  it("lets an admin through with request.userId attached", async () => {
    const cookies = cookiesOf(await login("admin@example.com", TEST_PASSWORD));
    const response = await probeAs(cookies);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: adminId.toHexString() });
  });

  it("refuses a member with 403", async () => {
    await insertTestUser({ email: "member@example.com" });
    const cookies = cookiesOf(await login("member@example.com", TEST_PASSWORD));
    expect((await probeAs(cookies)).statusCode).toBe(403);
  });

  it("is 401 without a session", async () => {
    expect((await probeAs({})).statusCode).toBe(401);
  });
});

describe("Origin check", () => {
  it("rejects a state-changing request from another origin", async () => {
    const response = await post(
      "/api/auth/login",
      { email: "admin@example.com", password: TEST_PASSWORD },
      {
        headers: { origin: "https://evil.example.com" },
      },
    );
    expect(response.statusCode).toBe(403);
    expect(response.cookies).toHaveLength(0);
  });

  it("rejects a state-changing request with no Origin header", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "admin@example.com", password: TEST_PASSWORD },
    });
    expect(response.statusCode).toBe(403);
  });

  it("sends the security headers on the 403 too", async () => {
    const response = await app.inject({ method: "POST", url: "/api/auth/login", payload: {} });
    expect(response.statusCode).toBe(403);
    expect(response.headers["content-security-policy"]).toBeTruthy();
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("rejects writes to protected routes from another origin even with a valid session", async () => {
    const cookies = cookiesOf(await login("admin@example.com", TEST_PASSWORD));
    const response = await app.inject({
      method: "POST",
      url: "/api/todos",
      cookies,
      headers: { origin: `${TEST_ORIGIN}.evil.example` },
      payload: { title: "Injected" },
    });
    expect(response.statusCode).toBe(403);
  });

  it("accepts the frontend origin", async () => {
    const response = await post("/api/auth/login", { email: "admin@example.com", password: TEST_PASSWORD });
    expect(response.statusCode).toBe(200);
  });

  it("does not apply to GET requests", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
  });
});
