import { Writable } from "node:stream";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createInviteResponseSchema, inviteStatusResponseSchema, listInvitesResponseSchema } from "@todo-app/shared";

import { buildApp } from "../src/app";
import { invitesCollection, usersCollection } from "../src/db/collections";
import { hashPassword } from "../src/lib/passwords";
import { generateInviteToken, hashToken } from "../src/lib/tokens";
import { inviteUrl } from "../src/modules/invites/routes";
import { LIST_INVITES_LIMIT, createInvite, getInviteStatus, revokeInvite } from "../src/modules/invites/service";
import { TEST_ORIGIN, authenticate, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let adminId: ObjectId;
let adminCookies: Record<string, string>;

const PASSWORD = "correct horse battery";

beforeAll(async () => {
  app = await startTestServer({ signupEnabled: true });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  ip = nextIp();
  adminId = await insertActiveUser({ email: "admin@example.com", role: "admin" });
  adminCookies = await signIn("admin@example.com");
});

// A fresh client IP per test, so per-IP rate limits (login, invite-status)
// never carry over between tests: the app and its rate-limit store live for
// the whole file.
let ipCounter = 0;
let ip: string;
function nextIp(): string {
  ipCounter++;
  return `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

type RequestOptions = { cookies?: Record<string, string>; payload?: unknown; instance?: FastifyInstance };

function send(method: "GET" | "POST" | "DELETE", url: string, options: RequestOptions = {}) {
  return (options.instance ?? app).inject({
    method,
    url,
    payload: options.payload as Record<string, unknown> | undefined,
    cookies: options.cookies,
    remoteAddress: ip,
    headers: originHeaders,
  });
}

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  return Object.fromEntries(response.cookies.map((cookie) => [cookie.name, cookie.value]));
}

async function insertActiveUser(overrides: { email: string; role?: "admin" | "member" }): Promise<ObjectId> {
  const result = await usersCollection().insertOne({
    email: overrides.email,
    displayName: "Someone",
    passwordHash: await hashPassword(PASSWORD),
    role: overrides.role ?? "member",
    status: "active",
    createdAt: new Date(),
    invitedBy: null,
  });
  return result.insertedId;
}

async function signIn(email: string, instance: FastifyInstance = app): Promise<Record<string, string>> {
  const response = await send("POST", "/auth/login", { payload: { email, password: PASSWORD }, instance });
  if (response.statusCode !== 200) throw new Error(`Login failed: ${response.statusCode} ${response.body}`);
  return cookiesOf(response);
}

/** The raw token from a created invite's link. */
function tokenOf(url: string): string {
  const { hash } = new URL(url);
  expect(hash).toMatch(/^#invite=/);
  return hash.slice("#invite=".length);
}

function inviteStatus(token: unknown) {
  return send("POST", "/auth/invite-status", { payload: { token } });
}

describe("POST /invites", () => {
  it("creates an invite whose link carries the token only in the fragment", async () => {
    const response = await send("POST", "/invites", { cookies: adminCookies });
    expect(response.statusCode).toBe(201);
    const body = createInviteResponseSchema.parse(response.json());

    const url = new URL(body.url);
    expect(url.origin).toBe(TEST_ORIGIN);
    expect(url.pathname).toBe("/signup");
    expect(url.search).toBe("");
    const token = tokenOf(body.url);
    expect(await getInviteStatus(token)).toEqual({ valid: true });

    const stored = await invitesCollection().findOne({ _id: new ObjectId(body.id) });
    expect(stored).toMatchObject({ createdBy: adminId, tokenHash: hashToken(token) });
    expect(stored!.expiresAt.toISOString()).toBe(body.expiresAt);
    // Only the hash is stored.
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it("returns a different token every time", async () => {
    const first = (await send("POST", "/invites", { cookies: adminCookies })).json();
    const second = (await send("POST", "/invites", { cookies: adminCookies })).json();
    expect(tokenOf(first.url)).not.toBe(tokenOf(second.url));
    expect(first.id).not.toBe(second.id);
  });

  it("is rate limited per IP", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await send("POST", "/invites", { cookies: adminCookies })).statusCode).toBe(201);
    }
    expect((await send("POST", "/invites", { cookies: adminCookies })).statusCode).toBe(429);
    expect(await invitesCollection().countDocuments()).toBe(10);
  });
});

describe("inviteUrl", () => {
  it("builds the link from FRONTEND_ORIGIN's origin, ignoring a trailing slash or path", () => {
    expect(inviteUrl("abc_-123", TEST_ORIGIN)).toBe(`${TEST_ORIGIN}/signup#invite=abc_-123`);
    expect(inviteUrl("abc", "https://app.example.com/")).toBe("https://app.example.com/signup#invite=abc");
    expect(inviteUrl("abc", "https://app.example.com/some/path?x=1")).toBe(
      "https://app.example.com/signup#invite=abc",
    );
  });
});

describe("GET /invites", () => {
  it("lists the admin's own invites with their status and who used each", async () => {
    const pending = await createInvite(adminId);
    const expired = await createInvite(adminId, { ttlMs: -1000 });
    const revoked = await createInvite(adminId);
    await revokeInvite(revoked.id, adminId);
    const used = await createInvite(adminId);
    const signup = await send("POST", "/auth/signup", {
      payload: { inviteToken: used.token, email: "friend@example.com", displayName: "Friend", password: PASSWORD },
    });
    expect(signup.statusCode).toBe(200);

    const otherAdminId = await insertActiveUser({ email: "other-admin@example.com", role: "admin" });
    const othersInvite = await createInvite(otherAdminId);

    const response = await send("GET", "/invites", { cookies: adminCookies });
    expect(response.statusCode).toBe(200);
    const { invites } = listInvitesResponseSchema.parse(response.json());

    const byId = new Map(invites.map((invite) => [invite.id, invite]));
    expect(byId.size).toBe(4);
    expect(byId.has(othersInvite.id.toHexString())).toBe(false);
    expect(byId.get(pending.id.toHexString())).toMatchObject({ status: "pending", usedAt: null, usedByName: null });
    expect(byId.get(expired.id.toHexString())).toMatchObject({ status: "expired" });
    expect(byId.get(revoked.id.toHexString())).toMatchObject({ status: "revoked" });
    expect(byId.get(used.id.toHexString())).toMatchObject({ status: "used", usedByName: "Friend" });
    expect(byId.get(used.id.toHexString())!.usedAt).not.toBeNull();

    // Newest first.
    const createdAt = invites.map((invite) => invite.createdAt);
    expect(createdAt).toEqual([...createdAt].sort().reverse());
    // No token or hash in the list.
    for (const invite of invites) expect(invite).not.toHaveProperty("tokenHash");
  });

  it("is an empty list when the admin has created none", async () => {
    const response = await send("GET", "/invites", { cookies: adminCookies });
    expect(response.json()).toEqual({ invites: [] });
  });

  it("keeps the list within the contract when rows are malformed", async () => {
    const good = await createInvite(adminId);
    const odd = await createInvite(adminId);
    const badDate = await createInvite(adminId);
    await invitesCollection().updateOne({ _id: badDate.id }, { $set: { expiresAt: "soon" as unknown as Date } });
    await usersCollection().insertOne({
      email: "odd@example.com",
      displayName: 42 as unknown as string,
      passwordHash: "x",
      role: "member",
      status: "active",
      createdAt: new Date(),
      invitedBy: null,
    });
    const oddUser = await usersCollection().findOne({ email: "odd@example.com" });
    await invitesCollection().updateOne({ _id: odd.id }, { $set: { usedAt: new Date(), usedByUserId: oddUser!._id } });

    const response = await send("GET", "/invites", { cookies: adminCookies });
    expect(response.statusCode).toBe(200);
    const { invites } = listInvitesResponseSchema.parse(response.json());
    const byId = new Map(invites.map((invite) => [invite.id, invite]));
    expect(byId.get(good.id.toHexString())).toMatchObject({ status: "pending" });
    // A non-string displayName shows as no name; the used invite stays listed.
    expect(byId.get(odd.id.toHexString())).toMatchObject({ status: "used", usedByName: null });
    // A row that can't be shown at all is left out.
    expect(byId.has(badDate.id.toHexString())).toBe(false);
    expect(byId.size).toBe(2);
  });

  it(`returns only the newest ${LIST_INVITES_LIMIT}`, async () => {
    const base = Date.now() - 60_000;
    await invitesCollection().insertMany(
      Array.from({ length: LIST_INVITES_LIMIT + 5 }, (_, i) => ({
        tokenHash: hashToken(`bulk-${i}`),
        createdBy: adminId,
        createdAt: new Date(base + i),
        expiresAt: new Date(base + i + 60 * 60_000),
        reservedBy: null,
        reservedUntil: null,
        usedAt: null,
        usedByUserId: null,
        revokedAt: null,
      })),
    );

    const { invites } = listInvitesResponseSchema.parse(
      (await send("GET", "/invites", { cookies: adminCookies })).json(),
    );
    expect(invites).toHaveLength(LIST_INVITES_LIMIT);
    expect(invites[0]!.createdAt).toBe(new Date(base + LIST_INVITES_LIMIT + 4).toISOString());
    expect(invites.at(-1)!.createdAt).toBe(new Date(base + 5).toISOString());
  });
});

describe("DELETE /invites/:id", () => {
  it("revokes an unused invite, and stays 204 when repeated", async () => {
    const { id, token } = await createInvite(adminId);

    const response = await send("DELETE", `/invites/${id.toHexString()}`, { cookies: adminCookies });
    expect(response.statusCode).toBe(204);
    expect(await getInviteStatus(token)).toEqual({ valid: false, reason: "revoked" });
    const { revokedAt } = (await invitesCollection().findOne({ _id: id }))!;

    const again = await send("DELETE", `/invites/${id.toHexString()}`, { cookies: adminCookies });
    expect(again.statusCode).toBe(204);
    expect((await invitesCollection().findOne({ _id: id }))!.revokedAt).toEqual(revokedAt);
  });

  it("refuses to revoke a used invite with 409", async () => {
    const { id, token } = await createInvite(adminId);
    await send("POST", "/auth/signup", {
      payload: { inviteToken: token, email: "friend@example.com", displayName: "Friend", password: PASSWORD },
    });

    const response = await send("DELETE", `/invites/${id.toHexString()}`, { cookies: adminCookies });
    expect(response.statusCode).toBe(409);
    expect(await getInviteStatus(token)).toEqual({ valid: false, reason: "used" });
  });

  it("is 404 for an unknown id and for another admin's invite", async () => {
    const otherAdminId = await insertActiveUser({ email: "other-admin@example.com", role: "admin" });
    const { id, token } = await createInvite(otherAdminId);

    expect((await send("DELETE", `/invites/${new ObjectId().toHexString()}`, { cookies: adminCookies })).statusCode).toBe(
      404,
    );
    expect((await send("DELETE", `/invites/${id.toHexString()}`, { cookies: adminCookies })).statusCode).toBe(404);
    expect(await getInviteStatus(token)).toEqual({ valid: true });
  });

  it("is 400 for a malformed id", async () => {
    expect((await send("DELETE", "/invites/not-an-id", { cookies: adminCookies })).statusCode).toBe(400);
  });
});

describe("invite routes are admin-only", () => {
  async function allThree(cookies: Record<string, string>) {
    const { id, token } = await createInvite(adminId);
    const responses = [
      await send("POST", "/invites", { cookies }),
      await send("GET", "/invites", { cookies }),
      await send("DELETE", `/invites/${id.toHexString()}`, { cookies }),
    ];
    // Nothing changed: no invite created, the existing one still valid.
    expect(await invitesCollection().countDocuments()).toBe(1);
    expect(await getInviteStatus(token)).toEqual({ valid: true });
    return responses.map((response) => response.statusCode);
  }

  it("gives a member 403 on all three", async () => {
    await insertActiveUser({ email: "member@example.com" });
    expect(await allThree(await signIn("member@example.com"))).toEqual([403, 403, 403]);
  });

  it("gives a legacy passcode session 403 on all three", async () => {
    expect(await allThree(await authenticate(app))).toEqual([403, 403, 403]);
  });

  it("is 401 on all three without a session", async () => {
    expect(await allThree({})).toEqual([401, 401, 401]);
  });

  it("locks out an admin demoted mid-session", async () => {
    await usersCollection().updateOne({ _id: adminId }, { $set: { role: "member" } });
    expect((await send("GET", "/invites", { cookies: adminCookies })).statusCode).toBe(403);
  });
});

describe("POST /auth/invite-status", () => {
  it("is valid for a live invite, with no session", async () => {
    const { token } = await createInvite(adminId);
    const response = await inviteStatus(token);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ valid: true });
  });

  it("is still valid while another signup holds the reservation", async () => {
    const { token } = await createInvite(adminId);
    await invitesCollection().updateOne(
      { tokenHash: hashToken(token) },
      { $set: { reservedBy: new ObjectId(), reservedUntil: new Date(Date.now() + 60_000) } },
    );
    expect((await inviteStatus(token)).json()).toEqual({ valid: true });
  });

  it("gives a distinct reason for used, expired and revoked invites", async () => {
    const used = await createInvite(adminId);
    await send("POST", "/auth/signup", {
      payload: { inviteToken: used.token, email: "friend@example.com", displayName: "Friend", password: PASSWORD },
    });
    const expired = await createInvite(adminId, { ttlMs: -1000 });
    const revoked = await createInvite(adminId);
    await revokeInvite(revoked.id, adminId);

    expect((await inviteStatus(used.token)).json()).toEqual({ valid: false, reason: "used" });
    expect((await inviteStatus(expired.token)).json()).toEqual({ valid: false, reason: "expired" });
    expect((await inviteStatus(revoked.token)).json()).toEqual({ valid: false, reason: "revoked" });
  });

  it("answers a never-issued token and a malformed one exactly the same way", async () => {
    const neverIssued = await inviteStatus(generateInviteToken());
    const malformed = await inviteStatus("not a real token!");
    for (const response of [neverIssued, malformed]) {
      expect(response.statusCode).toBe(200);
      expect(inviteStatusResponseSchema.parse(response.json())).toEqual({ valid: false, reason: "unknown" });
    }
    expect(malformed.body).toBe(neverIssued.body);
  });

  it("answers unknown, not 400, for empty, blank and oversized string tokens", async () => {
    for (const token of ["", "   ", "x".repeat(300), "x".repeat(100_000)]) {
      const response = await inviteStatus(token);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ valid: false, reason: "unknown" });
    }
  });

  it("trims pasted whitespace around a real token", async () => {
    const { token } = await createInvite(adminId);
    expect((await inviteStatus(`  ${token}\n`)).json()).toEqual({ valid: true });
  });

  it("only reads the token from the body", async () => {
    const { token } = await createInvite(adminId);
    const response = await send("POST", `/auth/invite-status?token=${token}`, { payload: {} });
    expect(response.statusCode).toBe(400);
  });

  it("rejects a missing or non-string token with 400", async () => {
    expect((await inviteStatus(undefined)).statusCode).toBe(400);
    expect((await inviteStatus(12345)).statusCode).toBe(400);
  });

  it("is rate limited per IP", async () => {
    const token = generateInviteToken();
    for (let i = 0; i < 10; i++) {
      expect((await inviteStatus(token)).statusCode).toBe(200);
    }
    expect((await inviteStatus(token)).statusCode).toBe(429);
  });
});

describe("SIGNUP_ENABLED off", () => {
  it("makes every invite route and invite-status a 404", async () => {
    const disabled = buildApp({ signupEnabled: false });
    try {
      await disabled.ready();
      const cookies = await signIn("admin@example.com", disabled);
      const { id, token } = await createInvite(adminId);

      const responses = [
        await send("POST", "/invites", { cookies, instance: disabled }),
        await send("GET", "/invites", { cookies, instance: disabled }),
        await send("DELETE", `/invites/${id.toHexString()}`, { cookies, instance: disabled }),
        await send("POST", "/auth/invite-status", { payload: { token }, instance: disabled }),
      ];
      expect(responses.map((response) => response.statusCode)).toEqual([404, 404, 404, 404]);
      expect(await invitesCollection().countDocuments()).toBe(1);
      expect(await getInviteStatus(token)).toEqual({ valid: true });
    } finally {
      await disabled.close();
    }
  });
});

describe("logging", () => {
  it("never logs an invite token", async () => {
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
      const cookies = await signIn("admin@example.com", logged);

      const created = await send("POST", "/invites", { cookies, instance: logged });
      expect(created.statusCode).toBe(201);
      const token = tokenOf(created.json().url);
      const status = await send("POST", "/auth/invite-status", { payload: { token }, instance: logged });
      expect(status.json()).toEqual({ valid: true });
      expect((await send("GET", "/invites", { cookies, instance: logged })).statusCode).toBe(200);

      const output = lines.join("");
      expect(output).toContain("/invites"); // the logger really ran
      expect(output).toContain("/auth/invite-status");
      expect(output).not.toContain(token);
      expect(output).not.toContain(PASSWORD);
    } finally {
      await logged.close();
    }
  });
});
