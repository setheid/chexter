import { createHash, randomBytes } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeResponse } from "@todo-app/shared";
import type { ConnectKrogerResponse, KrogerConnectionResponse } from "@todo-app/shared/kroger-connection";
import { KROGER_TURNED_OFF_MESSAGE } from "@todo-app/shared/recipe-deals";

import { buildApp } from "../src/app";
import { KROGER_CALLBACK_PATH } from "../src/config/kroger-cart";
import { krogerSignInsCollection, krogerTokensCollection } from "../src/db/collections";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { createMemoryKrogerUsage } from "../src/lib/adapters/kroger/usage";
import { KrogerAuthError } from "../src/lib/adapters/kroger/user-client";
import { FakeKrogerUserClient, type FakeKrogerUserCall } from "../src/lib/adapters/kroger/user-fake";
import { createRealKrogerUserClient } from "../src/lib/adapters/kroger/user-real";
import { createTokenCipher, tokenAad, TokenCipherError } from "../src/lib/token-cipher";
import {
  ACCESS_TOKEN_REFRESH_MARGIN_MS,
  createKrogerConnections,
  isKrogerLinkError,
  type KrogerConnections,
} from "../src/modules/kroger/connection";
import { KROGER_CONNECT_HOURLY_LIMIT } from "../src/modules/kroger/connection-routes";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  TEST_ORIGIN,
  type TestUserSession,
} from "./helpers/server";

const CALLBACK = `${TEST_ORIGIN}${KROGER_CALLBACK_PATH}`;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

let app: FastifyInstance;
let fake: FakeKrogerUserClient;
let key: Buffer;
let alice: TestUserSession;
let bob: TestUserSession;

beforeAll(async () => {
  fake = new FakeKrogerUserClient();
  key = randomBytes(32);
  app = await startTestServer({
    kroger: new FakeKrogerClient(),
    krogerUser: fake,
    krogerCart: { key, redirectUri: CALLBACK },
    // No wait after an invalid_grant here; the wait itself has tests of its own.
    krogerRefreshGraceMs: 0,
  });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  fake.accessTokenLifetimeSeconds = 1800;
  fake.beforeReply = null;
  // New users each test: the connect limit is per user, and the app lives for the whole file.
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

function connections(): KrogerConnections {
  return app.krogerConnections!;
}

function as(user: TestUserSession | null, instance: FastifyInstance = app) {
  const cookies = user?.cookies;
  return {
    get: (url: string) => instance.inject({ method: "GET", url, cookies }),
    post: (url: string, payload?: object) =>
      instance.inject({ method: "POST", url, headers: originHeaders, cookies, payload }),
    patch: (url: string, payload: object) =>
      instance.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload }),
  };
}

async function connect(user: TestUserSession, returnTo: "cart" | "preferences" = "cart", instance = app) {
  const response = await as(user, instance).post("/api/kroger/connect", { returnTo });
  expect(response.statusCode, response.body).toBe(200);
  const { authorizeUrl } = response.json<ConnectKrogerResponse>();
  const url = new URL(authorizeUrl);
  return { authorizeUrl, state: url.searchParams.get("state")!, path: `${url.pathname}${url.search}` };
}

/** The fake page's two links, as paths with their queries, ready to follow. */
async function fakePage(path: string, instance = app) {
  const page = await instance.inject({ method: "GET", url: path });
  expect(page.statusCode, page.body).toBe(200);
  const hrefs = [...page.body.matchAll(/<a href="([^"]+)">(Allow|Deny)<\/a>/g)].map(([, href, label]) => {
    const url = new URL(href.replaceAll("&amp;", "&"));
    return [label, { href: url.toString(), path: `${url.pathname}${url.search}`, params: url.searchParams }] as const;
  });
  return {
    page,
    ...(Object.fromEntries(hrefs) as Record<"Allow" | "Deny", { href: string; path: string; params: URLSearchParams }>),
  };
}

/** Where the callback sent the browser, as `{ kroger, return }`, after checking it's the app's own address. */
function landing(response: LightMyRequestResponse) {
  expect(response.statusCode, response.body).toBe(302);
  const location = new URL(response.headers.location as string);
  expect(location.origin + location.pathname).toBe(`${TEST_ORIGIN}/`);
  return Object.fromEntries(location.searchParams);
}

async function signIn(user: TestUserSession, returnTo: "cart" | "preferences" = "cart") {
  const { path } = await connect(user, returnTo);
  const { Allow } = await fakePage(path);
  return landing(await as(user).get(Allow.path));
}

async function connectionOf(user: TestUserSession) {
  return (await as(user).get("/api/kroger/connection")).json<KrogerConnectionResponse>();
}

async function linkErrorKind(promise: Promise<unknown>) {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return isKrogerLinkError(error) ? error.kind : String(error);
  }
}

/** Writes tokens for `user` sealed under `sealKey`, as a sign-in (or another process) would. */
async function storeTokens(
  user: TestUserSession,
  tokens: { accessToken: string; refreshToken: string },
  options: { sealKey?: Buffer; expiresInMs?: number } = {},
) {
  const cipher = createTokenCipher(options.sealKey ?? key);
  const now = new Date();
  await krogerTokensCollection().updateOne(
    { userId: user.userId },
    {
      $set: {
        accessTokenEnc: cipher.seal(tokens.accessToken, tokenAad(user.userId, "accessToken")),
        refreshTokenEnc: cipher.seal(tokens.refreshToken, tokenAad(user.userId, "refreshToken")),
        accessTokenExpiresAt: new Date(now.getTime() + (options.expiresInMs ?? 30 * 60_000)),
        status: "linked",
        linkedAt: now,
        refreshedAt: null,
        updatedAt: now,
      },
    },
    { upsert: true },
  );
}

/** The fake's latest call of a kind. */
function lastCall<K extends FakeKrogerUserCall["call"]>(kind: K, from: FakeKrogerUserClient = fake) {
  const found = [...from.calls].reverse().find((call) => call.call === kind);
  if (!found) throw new Error(`The fake has no ${kind} call`);
  return found as Extract<FakeKrogerUserCall, { call: K }>;
}

/** What a send would do with the access token, here: hand it back. */
const echo = (accessToken: string) => Promise.resolve(accessToken);

function refreshCalls() {
  return fake.calls.filter((call) => call.call === "refresh").length;
}

describe("signing in on the fake", () => {
  it("connect → the fake page → Allow links the account, and lands where the sign-in asked", async () => {
    const response = await as(alice).post("/api/kroger/connect", { returnTo: "cart" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { authorizeUrl } = response.json<ConnectKrogerResponse>();
    const url = new URL(authorizeUrl);
    expect(url.origin + url.pathname).toBe(`${TEST_ORIGIN}/api/kroger/fake-sign-in`);
    const state = url.searchParams.get("state")!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const pending = await krogerSignInsCollection().findOne({ userId: alice.userId });
    expect(pending).toMatchObject({ returnTo: "cart", stateHash: createHash("sha256").update(state).digest("hex") });
    expect(pending!.verifierEnc).toMatch(/^v1\./);

    const { page, Allow } = await fakePage(`${url.pathname}${url.search}`);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(Allow.href.startsWith(`${CALLBACK}?`)).toBe(true);
    const back = await as(alice).get(Allow.path);
    expect(back.headers["cache-control"]).toBe("no-store");
    expect(landing(back)).toEqual({ kroger: "linked", return: "cart" });

    expect(await krogerSignInsCollection().countDocuments()).toBe(0);
    const connection = await connectionOf(alice);
    expect(connection.status).toBe("linked");
    expect(Date.parse(connection.linkedAt!)).toBeGreaterThan(Date.now() - 60_000);
    // PKCE: the verifier the exchange sent answers the challenge the sign-in started with.
    const started = lastCall("authorizeUrl");
    const exchanged = lastCall("exchangeCode");
    expect(started.state).toBe(state);
    expect(createHash("sha256").update(exchanged.codeVerifier).digest("base64url")).toBe(started.codeChallenge);
    expect(exchanged.redirectUri).toBe(CALLBACK);
  });

  it("Deny is declined, and uses the sign-in up", async () => {
    const { path } = await connect(alice, "preferences");
    const { Allow, Deny } = await fakePage(path);
    expect(Deny.params.get("error")).toBe("access_denied");
    expect(landing(await as(alice).get(Deny.path))).toEqual({ kroger: "declined", return: "preferences" });
    expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "failed", return: "preferences" });
    expect((await connectionOf(alice)).status).toBe("none");
  });

  it("calls any other error from Kroger failed", async () => {
    const { state } = await connect(alice);
    const back = await as(alice).get(`/api/kroger/callback?error=server_error&state=${state}`);
    expect(landing(back)).toEqual({ kroger: "failed", return: "cart" });
    expect(await krogerSignInsCollection().countDocuments()).toBe(0);
  });

  it("fails a state that's unknown, missing, expired or used, and a callback with no code", async () => {
    expect(landing(await as(alice).get("/api/kroger/callback?code=a&state=not-a-state"))).toEqual({
      kroger: "failed",
      return: "preferences",
    });
    expect(landing(await as(alice).get("/api/kroger/callback?code=a"))).toMatchObject({ kroger: "failed" });
    expect(landing(await as(alice).get("/api/kroger/callback"))).toMatchObject({ kroger: "failed" });

    const expired = await connect(alice);
    const { Allow: expiredAllow } = await fakePage(expired.path);
    await krogerSignInsCollection().updateOne(
      { userId: alice.userId },
      { $set: { createdAt: new Date(Date.now() - 10 * 60_000 - 1000) } },
    );
    expect(landing(await as(alice).get(expiredAllow.path))).toEqual({ kroger: "failed", return: "cart" });
    expect(await krogerSignInsCollection().countDocuments()).toBe(0);

    const noCode = await connect(alice);
    expect(landing(await as(alice).get(`/api/kroger/callback?state=${noCode.state}`))).toEqual({
      kroger: "failed",
      return: "cart",
    });

    const used = await connect(alice);
    const { Allow } = await fakePage(used.path);
    expect(landing(await as(alice).get(Allow.path))).toMatchObject({ kroger: "linked" });
    expect(landing(await as(alice).get(Allow.path))).toMatchObject({ kroger: "failed" });
    expect((await connectionOf(alice)).status).toBe("linked");
  });

  it("never finishes one user's sign-in for another, nor deletes it", async () => {
    const { path } = await connect(alice);
    const { Allow } = await fakePage(path);
    expect(landing(await as(bob).get(Allow.path))).toEqual({ kroger: "failed", return: "preferences" });
    expect((await connectionOf(bob)).status).toBe("none");
    expect(await krogerSignInsCollection().countDocuments({ userId: alice.userId })).toBe(1);
    expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "linked", return: "cart" });
    expect((await connectionOf(alice)).status).toBe("linked");
    expect((await connectionOf(bob)).status).toBe("none");
  });

  it("lands a callback with no session in the app as failed, and leaves the sign-in to its owner", async () => {
    const { path } = await connect(alice);
    const { Allow } = await fakePage(path);
    const back = await as(null).get(Allow.path);
    expect(landing(back)).toEqual({ kroger: "failed", return: "preferences" });
    expect(back.headers["content-type"] ?? "").not.toMatch(/json/);
    expect(landing(await as(alice).get(Allow.path))).toMatchObject({ kroger: "linked" });
  });

  it("replaces a pending sign-in with a new one", async () => {
    const first = await connect(alice);
    const { Allow: firstAllow } = await fakePage(first.path);
    const second = await connect(alice, "preferences");
    expect(await krogerSignInsCollection().countDocuments({ userId: alice.userId })).toBe(1);
    expect(landing(await as(alice).get(firstAllow.path))).toMatchObject({ kroger: "failed" });
    const { Allow } = await fakePage(second.path);
    expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "linked", return: "preferences" });
  });

  it("fails, linking nothing, when Kroger refuses or fails the exchange", async () => {
    for (const as_ of ["invalidGrant", "unavailable"] as const) {
      const { path } = await connect(alice);
      const { Allow } = await fakePage(path);
      fake.failNext({ call: "exchangeCode", as: as_ });
      expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "failed", return: "cart" });
      expect((await connectionOf(alice)).status).toBe("none");
    }
  });

  it("fails a sign-in whose verifier was sealed under another key (a restart in fake mode)", async () => {
    const { path } = await connect(alice);
    const { Allow } = await fakePage(path);
    const other = createTokenCipher(randomBytes(32));
    await krogerSignInsCollection().updateOne(
      { userId: alice.userId },
      { $set: { verifierEnc: other.seal("some-verifier", tokenAad(alice.userId, "verifier")) } },
    );
    expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "failed", return: "cart" });
    expect(fake.calls.at(-1)?.call).not.toBe("exchangeCode");
  });

  it("links nothing for a user who turned Kroger off after pressing Connect", async () => {
    const { path } = await connect(alice, "cart");
    const { Allow } = await fakePage(path);
    // Turned off in Preferences, in another tab, while on Kroger's page.
    expect((await as(alice).patch("/api/profile", { krogerOptOut: true })).statusCode).toBe(200);
    const exchanges = fake.calls.filter((call) => call.call === "exchangeCode").length;
    expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "failed", return: "cart" });
    // The code was never spent, and the sign-in is used up.
    expect(fake.calls.filter((call) => call.call === "exchangeCode").length).toBe(exchanges);
    expect(await krogerSignInsCollection().findOne({ userId: alice.userId })).toBeNull();
    expect((await connectionOf(alice)).status).toBe("none");
  });

  it("links nothing when the user disconnects after pressing Connect", async () => {
    const { path } = await connect(alice, "cart");
    const { Allow } = await fakePage(path);
    expect((await as(alice).post("/api/kroger/disconnect")).statusCode).toBe(204);
    expect(await krogerSignInsCollection().findOne({ userId: alice.userId })).toBeNull();
    expect(landing(await as(alice).get(Allow.path))).toMatchObject({ kroger: "failed" });
    expect((await connectionOf(alice)).status).toBe("none");
  });

  it("has no HEAD route, so a HEAD can't use the sign-in up before the browser's GET", async () => {
    const { path } = await connect(alice, "cart");
    const { Allow } = await fakePage(path);
    const head = await app.inject({ method: "HEAD", url: Allow.path, cookies: alice.cookies });
    expect(head.statusCode).toBe(404);
    expect(await krogerSignInsCollection().findOne({ userId: alice.userId })).not.toBeNull();
    expect(landing(await as(alice).get(Allow.path))).toEqual({ kroger: "linked", return: "cart" });
  });

  it("keeps the tokens and the verifier sealed in the raw documents", async () => {
    const { path, state } = await connect(alice);
    const rawSignIn = JSON.stringify(await krogerSignInsCollection().findOne({ userId: alice.userId }));
    const { Allow } = await fakePage(path);
    const code = Allow.params.get("code")!;
    landing(await as(alice).get(Allow.path));

    const verifier = lastCall("exchangeCode").codeVerifier;
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const secret of [verifier, state, code]) expect(rawSignIn).not.toContain(secret);

    const tokens = fake.issued.at(-1)!;
    const stored = await krogerTokensCollection().findOne({ userId: alice.userId });
    const rawTokens = JSON.stringify(stored);
    for (const secret of [tokens.accessToken, tokens.refreshToken, verifier, code])
      expect(rawTokens).not.toContain(secret);
    expect(Object.keys(stored!).sort()).toEqual([
      "_id",
      "accessTokenEnc",
      "accessTokenExpiresAt",
      "linkedAt",
      "refreshTokenEnc",
      "refreshedAt",
      "status",
      "updatedAt",
      "userId",
    ]);
    // They are the tokens, sealed under the user's id and each field's name.
    const cipher = createTokenCipher(key);
    expect(cipher.open(stored!.accessTokenEnc, tokenAad(alice.userId, "accessToken"))).toBe(tokens.accessToken);
    expect(cipher.open(stored!.refreshTokenEnc, tokenAad(alice.userId, "refreshToken"))).toBe(tokens.refreshToken);
    expect(() => cipher.open(stored!.refreshTokenEnc, tokenAad(bob.userId, "refreshToken"))).toThrow(TokenCipherError);
    expect(() => cipher.open(stored!.refreshTokenEnc, tokenAad(alice.userId, "accessToken"))).toThrow(TokenCipherError);
  });
});

describe("the fake sign-in page", () => {
  it("is plain HTML with no script or style, and two links", async () => {
    const { path } = await connect(alice);
    const { page, Allow, Deny } = await fakePage(path);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(page.body).toContain("<title>Example Kroger sign-in (fake)</title>");
    expect(page.body).toContain("<h1>Example Kroger sign-in (fake)</h1>");
    expect(page.body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
    expect([...page.body.matchAll(/<a /g)]).toHaveLength(2);
    expect(Allow.params.get("code")).toMatch(/^fake-code-/);
    expect(Deny.params.get("code")).toBeNull();
  });

  it("knows only sign-ins that were started", async () => {
    for (const url of ["/api/kroger/fake-sign-in", "/api/kroger/fake-sign-in?state=never-started"]) {
      const page = await app.inject({ method: "GET", url });
      expect(page.statusCode).toBe(404);
      expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(page.body).not.toContain("<a ");
    }
  });
});

describe("connect's refusals", () => {
  it("needs a session", async () => {
    expect((await as(null).post("/api/kroger/connect", { returnTo: "cart" })).statusCode).toBe(401);
    expect((await as(null).get("/api/kroger/connection")).statusCode).toBe(401);
    expect((await as(null).post("/api/kroger/disconnect")).statusCode).toBe(401);
  });

  it("takes only a returnTo of cart or preferences", async () => {
    for (const payload of [{}, { returnTo: "home" }, { returnTo: "cart", next: "https://elsewhere.example.com" }]) {
      expect((await as(alice).post("/api/kroger/connect", payload)).statusCode).toBe(400);
    }
  });

  it("refuses a user who turned Kroger off, before reading the body", async () => {
    const off = await app.inject({
      method: "PATCH",
      url: "/api/profile",
      headers: originHeaders,
      cookies: alice.cookies,
      payload: { krogerOptOut: true },
    });
    expect(off.statusCode).toBe(200);
    const refused = await app.inject({
      method: "POST",
      url: "/api/kroger/connect",
      headers: { ...originHeaders, "content-type": "application/json" },
      cookies: alice.cookies,
      payload: "{ not json",
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ message: KROGER_TURNED_OFF_MESSAGE });
    expect(refused.headers["cache-control"]).toBe("no-store");
    expect(await krogerSignInsCollection().countDocuments()).toBe(0);
  });

  it(`allows ${KROGER_CONNECT_HOURLY_LIMIT} an hour per user, and refuses past it before reading the body`, async () => {
    for (let i = 0; i < KROGER_CONNECT_HOURLY_LIMIT; i++) await connect(alice);
    const refused = await app.inject({
      method: "POST",
      url: "/api/kroger/connect",
      headers: { ...originHeaders, "content-type": "application/json" },
      cookies: alice.cookies,
      payload: "{ not json",
    });
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(refused.json<{ message: string }>().message).toMatch(/10 times an hour/);
    // Per user: Bob's budget is his own.
    await connect(bob);
  });
});

describe("connection and disconnect", () => {
  it("reads none, then linked, then none after a disconnect", async () => {
    expect(await connectionOf(alice)).toEqual({ status: "none", linkedAt: null });
    await signIn(alice);
    expect((await connectionOf(alice)).status).toBe("linked");
    const response = await as(alice).post("/api/kroger/disconnect");
    expect(response.statusCode).toBe(204);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(await connectionOf(alice)).toEqual({ status: "none", linkedAt: null });
    expect(await krogerTokensCollection().countDocuments({ userId: alice.userId })).toBe(0);
    expect(await linkErrorKind(connections().withAccessToken(alice.userId, echo))).toBe("notLinked");
    // Disconnecting with no link is fine too.
    expect((await as(alice).post("/api/kroger/disconnect")).statusCode).toBe(204);
  });

  it("signs in again over an existing link, replacing its tokens", async () => {
    await signIn(alice);
    const first = fake.issued.at(-1)!;
    await signIn(alice);
    const second = fake.issued.at(-1)!;
    expect(second.accessToken).not.toBe(first.accessToken);
    expect(await connections().withAccessToken(alice.userId, echo)).toBe(second.accessToken);
    expect(await krogerTokensCollection().countDocuments({ userId: alice.userId })).toBe(1);
  });
});

describe("refreshing the access token", () => {
  it("uses a token with time left as it is", async () => {
    await signIn(alice);
    const before = refreshCalls();
    expect(await connections().withAccessToken(alice.userId, echo)).toBe(fake.issued.at(-1)!.accessToken);
    expect(refreshCalls()).toBe(before);
  });

  it("refreshes one with under 5 minutes left, saving the rotated refresh token before the new access token is used", async () => {
    fake.accessTokenLifetimeSeconds = ACCESS_TOKEN_REFRESH_MARGIN_MS / 1000 - 60;
    await signIn(alice);
    const signedIn = fake.issued.at(-1)!;
    const order: string[] = [];
    fake.beforeReply = (call) => {
      if (call.call === "refresh")
        order.push(`Kroger rotated ${call.refreshToken === signedIn.refreshToken ? "the signed-in token" : "another"}`);
    };
    const used = await connections().withAccessToken(alice.userId, async (accessToken) => {
      const rotated = fake.issued.at(-1)!;
      const stored = await krogerTokensCollection().findOne({ userId: alice.userId });
      const cipher = createTokenCipher(key);
      order.push(
        cipher.open(stored!.refreshTokenEnc, tokenAad(alice.userId, "refreshToken")) === rotated.refreshToken
          ? "stored the rotated refresh token"
          : "stored something else",
      );
      order.push(accessToken === rotated.accessToken ? "used the new access token" : "used another");
      return accessToken;
    });
    expect(order).toEqual([
      "Kroger rotated the signed-in token",
      "stored the rotated refresh token",
      "used the new access token",
    ]);
    expect(used).not.toBe(signedIn.accessToken);
    const stored = await krogerTokensCollection().findOne({ userId: alice.userId });
    expect(stored!.refreshedAt).toBeInstanceOf(Date);
    expect(stored!.status).toBe("linked");
  });

  it("shares one refresh between two callers at once", async () => {
    fake.accessTokenLifetimeSeconds = 60;
    await signIn(alice);
    const before = refreshCalls();
    const tokens = await Promise.all([
      connections().withAccessToken(alice.userId, echo),
      connections().withAccessToken(alice.userId, echo),
      connections().withAccessToken(alice.userId, echo),
    ]);
    expect(refreshCalls()).toBe(before + 1);
    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).toBe(fake.issued.at(-1)!.accessToken);
  });

  it("refreshes on demand, after Kroger refused a token with time left", async () => {
    await signIn(alice);
    const signedIn = fake.issued.at(-1)!;
    const token = await connections().withAccessToken(alice.userId, echo, {
      forceRefresh: true,
    });
    expect(token).not.toBe(signedIn.accessToken);
    expect(token).toBe(fake.issued.at(-1)!.accessToken);
  });

  it("reads the stored tokens again when another process saved its refresh first", async () => {
    fake.accessTokenLifetimeSeconds = 60;
    await signIn(alice);
    const competing = { accessToken: "fake-access-competing", refreshToken: "fake-refresh-competing" };
    fake.beforeReply = async (call) => {
      // Between Kroger's answer and this process's save, another process saves its own refresh.
      if (call.call === "refresh") await storeTokens(alice, competing);
    };
    expect(await connections().withAccessToken(alice.userId, echo)).toBe(competing.accessToken);
    expect((await connectionOf(alice)).status).toBe("linked");
  });

  it("reads the stored tokens again when Kroger refuses a refresh another process already spent", async () => {
    await signIn(alice);
    const competing = { accessToken: "fake-access-competing", refreshToken: "fake-refresh-competing" };
    const refresh = vi.spyOn(fake, "refresh").mockImplementationOnce(async () => {
      // Another process refreshed and saved first, spending the token this one sends.
      await storeTokens(alice, competing);
      throw new KrogerAuthError("invalidGrant");
    });
    try {
      const token = await connections().withAccessToken(alice.userId, echo, {
        forceRefresh: true,
      });
      expect(token).toBe(competing.accessToken);
    } finally {
      refresh.mockRestore();
    }
    expect((await connectionOf(alice)).status).toBe("linked");
  });

  it("marks the link needsRelink when Kroger answers invalid_grant", async () => {
    await signIn(alice);
    fake.failNext({ call: "refresh", as: "invalidGrant" });
    expect(
      await linkErrorKind(
        connections().withAccessToken(alice.userId, () => Promise.resolve("sent"), { forceRefresh: true }),
      ),
    ).toBe("needsRelink");
    expect((await connectionOf(alice)).status).toBe("needsRelink");
    const before = refreshCalls();
    expect(await linkErrorKind(connections().withAccessToken(alice.userId, () => Promise.resolve("sent")))).toBe(
      "needsRelink",
    );
    expect(refreshCalls()).toBe(before);
    // Reconnecting fixes it.
    await signIn(alice);
    expect((await connectionOf(alice)).status).toBe("linked");
  });

  describe("an invalid_grant another process may have caused", () => {
    /** Connections on the app's fake and key that wait `graceMs` after an invalid_grant, logging to `warnings`. */
    function waiting(graceMs: number, warnings: string[]) {
      return createKrogerConnections({
        user: fake,
        cipher: createTokenCipher(key),
        redirectUri: CALLBACK,
        log: { info: () => {}, warn: (_fields, message) => warnings.push(message) },
        refreshGraceMs: graceMs,
      });
    }

    it("waits for that process's save, and uses its tokens without calling the link needsRelink", async () => {
      await signIn(alice);
      const competing = { accessToken: "fake-access-competing", refreshToken: "fake-refresh-competing" };
      const statuses: string[] = [];
      let saved: Promise<void> | undefined;
      const refresh = vi.spyOn(fake, "refresh").mockImplementationOnce(() => {
        // The other process's refresh spent this token at Kroger, and its save lands a moment after this answer.
        saved = new Promise((resolve) => setTimeout(resolve, 150)).then(async () => {
          statuses.push((await krogerTokensCollection().findOne({ userId: alice.userId }))!.status);
          await storeTokens(alice, competing);
        });
        return Promise.reject(new KrogerAuthError("invalidGrant"));
      });
      const warnings: string[] = [];
      try {
        const token = await waiting(5000, warnings).withAccessToken(alice.userId, echo, { forceRefresh: true });
        expect(token).toBe(competing.accessToken);
      } finally {
        refresh.mockRestore();
        await saved;
      }
      // Still linked when the other save landed: never marked, never logged.
      expect(statuses).toEqual(["linked"]);
      expect(warnings).toEqual([]);
      expect((await connectionOf(alice)).status).toBe("linked");
    });

    it("calls it needsRelink once the wait is over with the token still stored", async () => {
      await signIn(alice);
      fake.failNext({ call: "refresh", as: "invalidGrant" });
      const warnings: string[] = [];
      const started = Date.now();
      expect(
        await linkErrorKind(waiting(250, warnings).withAccessToken(alice.userId, echo, { forceRefresh: true })),
      ).toBe("needsRelink");
      expect(Date.now() - started).toBeGreaterThanOrEqual(240);
      expect(warnings).toEqual(["Kroger link needs relink"]);
      expect((await connectionOf(alice)).status).toBe("needsRelink");
    });

    it("stops waiting when the user disconnects meanwhile, as notLinked", async () => {
      await signIn(alice);
      const refresh = vi.spyOn(fake, "refresh").mockImplementationOnce(() => {
        setTimeout(() => void connections().disconnect(alice.userId), 100);
        return Promise.reject(new KrogerAuthError("invalidGrant"));
      });
      const warnings: string[] = [];
      try {
        const started = Date.now();
        expect(
          await linkErrorKind(waiting(5000, warnings).withAccessToken(alice.userId, echo, { forceRefresh: true })),
        ).toBe("notLinked");
        expect(Date.now() - started).toBeLessThan(2000);
      } finally {
        refresh.mockRestore();
      }
      expect(warnings).toEqual([]);
    });
  });

  it("leaves the link alone when Kroger is unavailable", async () => {
    await signIn(alice);
    fake.failNext({ call: "refresh", as: "unavailable" });
    let ran = false;
    expect(
      await linkErrorKind(
        connections().withAccessToken(
          alice.userId,
          () => {
            ran = true;
            return Promise.resolve();
          },
          { forceRefresh: true },
        ),
      ),
    ).toBe("unavailable");
    expect(ran).toBe(false);
    expect((await connectionOf(alice)).status).toBe("linked");
    expect(
      await connections().withAccessToken(alice.userId, () => Promise.resolve("sent"), { forceRefresh: true }),
    ).toBe("sent");
  });

  it("passes the caller's own error through", async () => {
    await signIn(alice);
    await expect(
      connections().withAccessToken(alice.userId, () => Promise.reject(new Error("the send's own failure"))),
    ).rejects.toThrow("the send's own failure");
    expect((await connectionOf(alice)).status).toBe("linked");
  });
});

describe("the token endpoint's answers, through fetch", () => {
  type Respond = (signal: AbortSignal | null) => Response | Promise<Response>;

  /** Connections whose refreshes go to the real client, with `respond` standing in for Kroger. */
  function viaFetch(respond: Respond) {
    const user = createRealKrogerUserClient({
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      usage: createMemoryKrogerUsage(),
      log: silent,
      fetch: (_input, init) => Promise.resolve(respond(init?.signal ?? null)),
      tokenTimeoutMs: 20,
    });
    return createKrogerConnections({
      user,
      cipher: createTokenCipher(key),
      redirectUri: CALLBACK,
      log: silent,
      refreshGraceMs: 0,
    });
  }

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("takes a 200 and saves it", async () => {
    await storeTokens(alice, { accessToken: "old-access", refreshToken: "old-refresh" }, { expiresInMs: 60_000 });
    const service = viaFetch(() =>
      json(200, { access_token: "new-access", refresh_token: "new-refresh", expires_in: 1800 }),
    );
    expect(await service.withAccessToken(alice.userId, echo)).toBe("new-access");
    const stored = await krogerTokensCollection().findOne({ userId: alice.userId });
    expect(createTokenCipher(key).open(stored!.refreshTokenEnc, tokenAad(alice.userId, "refreshToken"))).toBe(
      "new-refresh",
    );
  });

  it("marks needsRelink for 400 invalid_grant", async () => {
    await storeTokens(alice, { accessToken: "old-access", refreshToken: "old-refresh" }, { expiresInMs: 60_000 });
    const service = viaFetch(() => json(400, { error: "invalid_grant" }));
    expect(await linkErrorKind(service.withAccessToken(alice.userId, echo))).toBe("needsRelink");
    expect((await krogerTokensCollection().findOne({ userId: alice.userId }))!.status).toBe("needsRelink");
  });

  it("leaves the link linked for 401 invalid_client, 400 invalid_request, a 500 and a timeout", async () => {
    // Never answers until the request's own timeout aborts it.
    const hang: Respond = (signal) =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true }),
      );
    const answers: [string, Respond][] = [
      ["401 invalid_client", () => json(401, { error: "invalid_client" })],
      ["400 invalid_request", () => json(400, { error: "invalid_request" })],
      ["500", () => json(500, {})],
      ["timeout", hang],
    ];
    for (const [name, respond] of answers) {
      await storeTokens(alice, { accessToken: "old-access", refreshToken: "old-refresh" }, { expiresInMs: 60_000 });
      const service = viaFetch(respond);
      expect(await linkErrorKind(service.withAccessToken(alice.userId, echo)), name).toBe("unavailable");
      expect((await krogerTokensCollection().findOne({ userId: alice.userId }))!.status, name).toBe("linked");
    }
  });
});

describe("a link sealed under another key", () => {
  it("reads needsRelink, and marks it so", async () => {
    await storeTokens(alice, { accessToken: "a", refreshToken: "r" }, { sealKey: randomBytes(32) });
    expect((await connectionOf(alice)).status).toBe("needsRelink");
    expect((await krogerTokensCollection().findOne({ userId: alice.userId }))!.status).toBe("needsRelink");
  });

  it("makes withAccessToken mark it and throw needsRelink, with no cipher error escaping", async () => {
    await storeTokens(alice, { accessToken: "a", refreshToken: "r" }, { sealKey: randomBytes(32) });
    let thrown: unknown;
    try {
      await connections().withAccessToken(alice.userId, echo);
    } catch (error) {
      thrown = error;
    }
    expect(isKrogerLinkError(thrown, "needsRelink")).toBe(true);
    expect(thrown).not.toBeInstanceOf(TokenCipherError);
    expect((thrown as Error).cause).toBeUndefined();
    expect((await krogerTokensCollection().findOne({ userId: alice.userId }))!.status).toBe("needsRelink");
  });

  it("is fixed by signing in again", async () => {
    await storeTokens(alice, { accessToken: "a", refreshToken: "r" }, { sealKey: randomBytes(32) });
    await signIn(alice);
    expect((await connectionOf(alice)).status).toBe("linked");
  });
});

describe("the session's feature and the routes", () => {
  it("names the cart sign-in on while it's on", async () => {
    const response = await as(alice).get("/api/auth/session");
    expect(response.json<MeResponse>()).toMatchObject({
      authenticated: true,
      features: { kroger: true, krogerCart: true },
    });
  });

  it("off: the session says so and every sign-in route is a 404, while the store routes stay", async () => {
    for (const options of [
      { kroger: new FakeKrogerClient(), krogerUser: null },
      { kroger: null, krogerUser: new FakeKrogerUserClient() },
    ]) {
      const off = buildApp(options);
      try {
        await off.ready();
        expect(off.krogerConnections).toBeNull();
        const user = await createUserSession(off);
        expect((await as(user, off).get("/api/auth/session")).json<MeResponse>()).toMatchObject({
          features: { kroger: options.kroger !== null, krogerCart: false },
        });
        expect((await as(user, off).post("/api/kroger/connect", { returnTo: "cart" })).statusCode).toBe(404);
        expect((await as(user, off).get("/api/kroger/connection")).statusCode).toBe(404);
        expect((await as(user, off).post("/api/kroger/disconnect")).statusCode).toBe(404);
        expect((await as(user, off).get("/api/kroger/callback?code=a&state=b")).statusCode).toBe(404);
        expect((await as(user, off).get("/api/kroger/fake-sign-in?state=b")).statusCode).toBe(404);
        expect((await as(user, off).get("/api/kroger/store")).statusCode).toBe(options.kroger ? 200 : 404);
      } finally {
        await off.close();
      }
    }
  });

  it("with the real client: Kroger's page, and no fake page", async () => {
    const real = createRealKrogerUserClient({
      clientId: "test-client-id",
      clientSecret: "test-client-secret",
      usage: createMemoryKrogerUsage(),
      log: silent,
      fetch: () => Promise.reject(new Error("no network in tests")),
    });
    const withReal = buildApp({
      kroger: new FakeKrogerClient(),
      krogerUser: real,
      krogerCart: { key, redirectUri: CALLBACK },
    });
    try {
      await withReal.ready();
      const user = await createUserSession(withReal);
      const { authorizeUrl } = await connect(user, "cart", withReal);
      expect(authorizeUrl.startsWith("https://api.kroger.com/v1/connect/oauth2/authorize?")).toBe(true);
      expect(new URL(authorizeUrl).searchParams.get("redirect_uri")).toBe(CALLBACK);
      expect((await withReal.inject({ method: "GET", url: "/api/kroger/fake-sign-in?state=b" })).statusCode).toBe(404);
    } finally {
      await withReal.close();
    }
  });
});

describe("request logs", () => {
  it("name each outcome, and never carry a code, state, verifier or token", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logFake = new FakeKrogerUserClient({ accessTokenLifetimeSeconds: 60 });
    const logged = buildApp({
      kroger: new FakeKrogerClient(),
      krogerUser: logFake,
      krogerCart: { key, redirectUri: CALLBACK },
      krogerRefreshGraceMs: 0,
      logger: { level: "trace", stream },
    });
    const secrets: string[] = [];
    try {
      await logged.ready();
      const user = await createUserSession(logged);
      const other = await createUserSession(logged);

      // Linked, through the fake page, then refreshed (the token is nearly spent), then refused.
      const linked = await connect(user, "cart", logged);
      const linkedPage = await fakePage(linked.path, logged);
      secrets.push(linked.state, linkedPage.Allow.params.get("code")!);
      expect(landing(await as(other, logged).get(linkedPage.Allow.path))).toMatchObject({ kroger: "failed" });
      expect(landing(await as(user, logged).get(linkedPage.Allow.path))).toMatchObject({ kroger: "linked" });
      await logged.krogerConnections!.withAccessToken(user.userId, echo);
      logFake.failNext({ call: "refresh", as: "unavailable" });
      await linkErrorKind(logged.krogerConnections!.withAccessToken(user.userId, echo, { forceRefresh: true }));
      logFake.failNext({ call: "refresh", as: "invalidGrant" });
      await linkErrorKind(logged.krogerConnections!.withAccessToken(user.userId, echo, { forceRefresh: true }));
      expect((await as(user, logged).get("/api/kroger/connection")).statusCode).toBe(200);

      // Declined, and a state that's no one's.
      const declined = await connect(user, "preferences", logged);
      const declinedPage = await fakePage(declined.path, logged);
      secrets.push(declined.state, declinedPage.Allow.params.get("code")!);
      expect(landing(await as(user, logged).get(declinedPage.Deny.path))).toMatchObject({ kroger: "declined" });
      await as(user, logged).get("/api/kroger/callback?code=invented-code-value&state=invented-state-value");
      secrets.push("invented-code-value", "invented-state-value");
      expect((await as(user, logged).post("/api/kroger/disconnect")).statusCode).toBe(204);

      for (const call of logFake.calls) {
        if (call.call === "exchangeCode") secrets.push(call.codeVerifier, call.code);
        if (call.call === "authorizeUrl") secrets.push(call.codeChallenge);
      }
      expect(lastCall("exchangeCode", logFake).codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      for (const tokens of logFake.issued) secrets.push(tokens.accessToken, tokens.refreshToken);
    } finally {
      await logged.close();
    }

    const output = lines.join("\n");
    expect(secrets.length).toBeGreaterThan(10);
    for (const secret of secrets) expect(output).not.toContain(secret);
    expect(output).not.toContain(key.toString("base64"));
    expect(output).not.toMatch(/code=|state=|error=access_denied/);
    expect(output).toContain('"url":"/api/kroger/callback"');
    expect(output).toContain('"url":"/api/kroger/fake-sign-in"');

    const events = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => typeof entry.msg === "string" && entry.msg.startsWith("Kroger"))
      .map(({ msg, outcome, reason, returnTo }) => ({ msg, outcome, reason, returnTo }));
    expect(events).toEqual([
      { msg: "Kroger sign-in started", outcome: undefined, reason: undefined, returnTo: "cart" },
      { msg: "Kroger sign-in finished", outcome: "failed", reason: "unknownState", returnTo: undefined },
      { msg: "Kroger sign-in finished", outcome: "linked", reason: "linked", returnTo: undefined },
      { msg: "Kroger token refresh", outcome: "refreshed", reason: undefined, returnTo: undefined },
      { msg: "Kroger token refresh", outcome: "unavailable", reason: undefined, returnTo: undefined },
      { msg: "Kroger link needs relink", outcome: undefined, reason: "invalidGrant", returnTo: undefined },
      { msg: "Kroger token refresh", outcome: "invalidGrant", reason: undefined, returnTo: undefined },
      { msg: "Kroger sign-in started", outcome: undefined, reason: undefined, returnTo: "preferences" },
      { msg: "Kroger sign-in finished", outcome: "declined", reason: "kroger", returnTo: undefined },
      { msg: "Kroger sign-in finished", outcome: "failed", reason: "unknownState", returnTo: undefined },
      { msg: "Kroger disconnected", outcome: "disconnected", reason: undefined, returnTo: undefined },
    ]);
  });
});

describe("a pending sign-in left behind", () => {
  it("is found only by its own state's hash and user", async () => {
    const { state } = await connect(alice);
    const stored = await krogerSignInsCollection().findOne({ userId: alice.userId });
    expect(stored!.stateHash).toBe(createHash("sha256").update(state).digest("hex"));
    expect(
      await krogerSignInsCollection().findOne({ stateHash: stored!.stateHash, userId: new ObjectId() }),
    ).toBeNull();
  });
});
