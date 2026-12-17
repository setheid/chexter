import { describe, expect, it } from "vitest";

import { createMemoryKrogerUsage } from "../src/lib/adapters/kroger/usage";
import { isKrogerAuthError, type CartAddOutcome } from "../src/lib/adapters/kroger/user-client";
import { cartErrorCode, createRealKrogerUserClient } from "../src/lib/adapters/kroger/user-real";

// Every test injects fetch: none touches the network. Codes, tokens and UPCs are invented.
const CLIENT_ID = "test-client-id";
const CLIENT_SECRET = "test-client-secret";
const REDIRECT = "http://localhost:3001/api/kroger/callback";
const CODE = "invented-auth-code";
const VERIFIER = "invented-verifier-invented-verifier-invented";
const REFRESH = "invented-refresh-token";
const ACCESS = "invented-access-token";
const ITEMS = [
  { upc: "0000000000003", quantity: 2 },
  { upc: "0000000000004", quantity: 1 },
];

type Call = { url: string; method: string; headers: Headers; body: string };
type Handler = (call: Call, signal: AbortSignal | null) => Response | Promise<Response>;

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

const tokens = (overrides: Record<string, unknown> = {}) =>
  json(200, {
    access_token: "new-access",
    refresh_token: "new-refresh",
    expires_in: 1800,
    token_type: "bearer",
    ...overrides,
  });

/** Never answers until the request's own signal aborts it, as a hung connection would. */
const hang: Handler = (_call, signal) =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
  });

function harness(handler: Handler, options: { cartBudget?: number } = {}) {
  const calls: Call[] = [];
  const logs: { level: string; fields: Record<string, unknown>; message: string }[] = [];
  const usage = createMemoryKrogerUsage({
    products: Infinity,
    locations: Infinity,
    cart: options.cartBudget ?? Infinity,
  });
  const client = createRealKrogerUserClient({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    usage,
    log: {
      info: (fields, message) => logs.push({ level: "info", fields, message }),
      warn: (fields, message) => logs.push({ level: "warn", fields, message }),
      error: (fields, message) => logs.push({ level: "error", fields, message }),
    },
    fetch: async (input, init) => {
      const call: Call = {
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : "",
      };
      calls.push(call);
      return handler(call, init?.signal ?? null);
    },
    now: () => 1_000_000,
    tokenTimeoutMs: 20,
    cartTimeoutMs: 20,
  });
  return { client, calls, logs, usage };
}

async function authKind(promise: Promise<unknown>) {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return isKrogerAuthError(error) ? error.kind : String(error);
  }
}

const exchange = (h: ReturnType<typeof harness>) =>
  h.client.exchangeCode({ code: CODE, codeVerifier: VERIFIER, redirectUri: REDIRECT });

describe("real Kroger user client: sign-in", () => {
  it("builds the authorize URL with PKCE and the cart scope only", () => {
    const h = harness(() => tokens());
    const url = new URL(
      h.client.authorizeUrl({ state: "invented-state", codeChallenge: "invented-challenge", redirectUri: REDIRECT }),
    );
    expect(url.origin + url.pathname).toBe("https://api.kroger.com/v1/connect/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      scope: "cart.basic:write",
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      state: "invented-state",
      code_challenge: "invented-challenge",
      code_challenge_method: "S256",
    });
    expect(h.calls).toEqual([]);
  });

  it("exchanges a code with Basic auth, the verifier and the callback", async () => {
    const h = harness(() => tokens());
    expect(await exchange(h)).toEqual({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresInSeconds: 1800,
    });
    expect(h.calls).toHaveLength(1);
    const [call] = h.calls;
    expect(call.url).toBe("https://api.kroger.com/v1/connect/oauth2/token");
    expect(call.method).toBe("POST");
    expect(call.headers.get("authorization")).toBe(
      `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
    );
    expect(call.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body))).toEqual({
      grant_type: "authorization_code",
      code: CODE,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
    });
    expect(h.usage.counts.token).toBe(1);
  });

  it("refreshes with the refresh token, and takes the rotated one", async () => {
    const h = harness(() => tokens());
    expect(await h.client.refresh(REFRESH)).toEqual({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresInSeconds: 1800,
    });
    expect(Object.fromEntries(new URLSearchParams(h.calls[0].body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: REFRESH,
    });
  });

  it("keeps the refresh token sent when a refresh's answer leaves it out, but an exchange must have one", async () => {
    const h = harness(() => tokens({ refresh_token: undefined }));
    expect((await h.client.refresh(REFRESH)).refreshToken).toBe(REFRESH);
    expect(await authKind(exchange(h))).toBe("unavailable");
  });

  it("reads invalid_grant from the body as the grant being gone", async () => {
    const h = harness(() => json(400, { error: "invalid_grant", error_description: "Invented description" }));
    expect(await authKind(h.client.refresh(REFRESH))).toBe("invalidGrant");
    expect(await authKind(exchange(h))).toBe("invalidGrant");
    expect(h.logs.filter((log) => log.level === "error")).toEqual([]);
  });

  it("treats the app's own refusal, a malformed request, a 5xx and a timeout as unavailable, each sent once", async () => {
    const cases: [string, Handler, string | null][] = [
      ["401 invalid_client", () => json(401, { error: "invalid_client" }), "invalid_client"],
      ["400 invalid_request", () => json(400, { error: "invalid_request" }), "invalid_request"],
      ["403 with free text", () => json(403, { error: "Something <odd> happened" }), "other"],
      ["500", () => json(500, { error: "server_error" }), null],
      ["429", () => json(429, {}), null],
      ["200 unreadable", () => json(200, { token_type: "bearer" }), null],
      ["HTML", () => new Response("<html>proxy</html>", { status: 502 }), null],
      ["timeout", hang, null],
      ["dropped", () => Promise.reject(new TypeError("fetch failed")), null],
    ];
    for (const [name, handler, logged] of cases) {
      const h = harness(handler);
      expect(await authKind(h.client.refresh(REFRESH)), name).toBe("unavailable");
      expect(h.calls, name).toHaveLength(1);
      const errors = h.logs.filter((log) => log.level === "error");
      if (logged === null) {
        expect(errors, name).toEqual([]);
      } else {
        expect(errors, name).toEqual([
          {
            level: "error",
            fields: { endpoint: "token", status: Number(name.slice(0, 3)), error: logged },
            message: "Kroger refused the app's token request; check its configuration",
          },
        ]);
      }
    }
  });

  it("passes on a caller's abort, and sends nothing once aborted", async () => {
    const h = harness(hang);
    const controller = new AbortController();
    controller.abort(new Error("caller went away"));
    await expect(h.client.refresh(REFRESH, controller.signal)).rejects.toThrow("caller went away");
    expect(h.calls).toEqual([]);
    expect(h.usage.counts.token).toBe(0);
  });

  it("counts every token request and never refuses one for budget", async () => {
    const h = harness(() => tokens(), { cartBudget: 0 });
    for (let i = 0; i < 3; i++) await h.client.refresh(REFRESH);
    expect(h.usage.counts.token).toBe(3);
  });
});

describe("real Kroger user client: cart adds", () => {
  const add = (h: ReturnType<typeof harness>) => h.client.addToCart(ACCESS, ITEMS);

  it("PUTs the items with the user's token", async () => {
    const h = harness(() => new Response(null, { status: 204 }));
    expect(await add(h)).toEqual({ outcome: "added" });
    const [call] = h.calls;
    expect(call.url).toBe("https://api.kroger.com/v1/cart/add");
    expect(call.method).toBe("PUT");
    expect(call.headers.get("authorization")).toBe(`Bearer ${ACCESS}`);
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(call.body)).toEqual({ items: ITEMS });
    expect(h.usage.counts).toEqual({ products: 0, locations: 0, token: 0, cart: 1 });
  });

  it("turns each answer into its outcome, with exactly one call each", async () => {
    const cases: [string, Handler, CartAddOutcome][] = [
      ["204", () => new Response(null, { status: 204 }), { outcome: "added" }],
      ["200", () => json(200, {}), { outcome: "added" }],
      ["401", () => json(401, {}), { outcome: "unauthorized" }],
      [
        "429 with Retry-After",
        () => json(429, {}, { "retry-after": "30" }),
        { outcome: "rateLimited", retryAfterMs: 30_000 },
      ],
      ["429 bare", () => json(429, {}), { outcome: "rateLimited", retryAfterMs: null }],
      [
        "400 with a code",
        () => json(400, { errors: { reason: "Invented reason", code: "CART-1234", timestamp: 1 } }),
        { outcome: "rejected", status: 400, code: "CART-1234" },
      ],
      [
        "403 with a code",
        () => json(403, { code: "CART-2216" }),
        { outcome: "rejected", status: 403, code: "CART-2216" },
      ],
      ["400 bare", () => new Response("nope", { status: 400 }), { outcome: "rejected", status: 400, code: null }],
      ["500", () => json(500, {}), { outcome: "unknown", cause: "server" }],
      ["503", () => new Response("<html>busy</html>", { status: 503 }), { outcome: "unknown", cause: "server" }],
      [
        "302",
        () => new Response(null, { status: 302, headers: { location: "/elsewhere" } }),
        { outcome: "unknown", cause: "server" },
      ],
      ["timeout", hang, { outcome: "unknown", cause: "timeout" }],
      ["dropped", () => Promise.reject(new TypeError("fetch failed")), { outcome: "unknown", cause: "network" }],
    ];
    for (const [name, handler, expected] of cases) {
      const h = harness(handler);
      expect(await add(h), name).toEqual(expected);
      expect(h.calls, name).toHaveLength(1);
    }
  });

  it("refuses a call past the day's cart budget without sending it", async () => {
    const h = harness(() => new Response(null, { status: 204 }), { cartBudget: 1 });
    expect(await add(h)).toEqual({ outcome: "added" });
    expect(await add(h)).toEqual({ outcome: "rateLimited", retryAfterMs: null });
    expect(h.calls).toHaveLength(1);
    expect(h.usage.counts.cart).toBe(1);
  });

  it("throws, sending nothing, for items no call should carry or a caller already gone", async () => {
    const h = harness(() => new Response(null, { status: 204 }));
    for (const items of [
      [],
      [{ upc: "12ab", quantity: 1 }],
      [{ upc: "0000000000003", quantity: 0 }],
      [{ upc: "0000000000003", quantity: 1.5 }],
    ]) {
      await expect(h.client.addToCart(ACCESS, items)).rejects.toBeInstanceOf(RangeError);
    }
    const controller = new AbortController();
    controller.abort(new Error("caller went away"));
    await expect(h.client.addToCart(ACCESS, ITEMS, controller.signal)).rejects.toThrow("caller went away");
    expect(h.calls).toEqual([]);
    expect(h.usage.counts.cart).toBe(0);
  });

  it("reads only a code's shape from an error body", () => {
    expect(cartErrorCode({ errors: { code: "CART-2216" } })).toBe("CART-2216");
    expect(cartErrorCode({ errors: [{ code: "CART-1" }] })).toBe("CART-1");
    expect(cartErrorCode({ error: { code: "PRODUCT-404" } })).toBe("PRODUCT-404");
    expect(cartErrorCode({ code: "Invented free text about a product" })).toBeNull();
    expect(cartErrorCode({ code: 2216 })).toBeNull();
    expect(cartErrorCode(null)).toBeNull();
  });
});

describe("real Kroger user client: logs", () => {
  it("carry the endpoint, status and duration only: no code, verifier, token, UPC or body", async () => {
    const handlers: Handler[] = [
      () => tokens(),
      () => json(401, { error: "invalid_client" }),
      hang,
      () => new Response(null, { status: 204 }),
      () => json(400, { code: "CART-1234", reason: "Invented reason" }),
      hang,
    ];
    let next = 0;
    const h = harness((call, signal) => handlers[next++](call, signal));
    await exchange(h);
    await authKind(h.client.refresh(REFRESH));
    await authKind(h.client.refresh(REFRESH));
    await h.client.addToCart(ACCESS, ITEMS);
    await h.client.addToCart(ACCESS, ITEMS);
    await h.client.addToCart(ACCESS, ITEMS);

    const output = JSON.stringify(h.logs);
    for (const secret of [
      CODE,
      VERIFIER,
      REFRESH,
      ACCESS,
      "new-access",
      "new-refresh",
      CLIENT_SECRET,
      "0000000000003",
      "CART-1234",
      "Invented",
    ]) {
      expect(output).not.toContain(secret);
    }
    for (const log of h.logs) {
      expect(Object.keys(log.fields).every((field) => ["endpoint", "status", "ms", "error"].includes(field))).toBe(
        true,
      );
    }
    expect(h.logs.map((log) => [log.level, log.fields.endpoint, log.fields.status])).toEqual([
      ["info", "token", 200],
      ["info", "token", 401],
      ["error", "token", 401],
      ["warn", "token", "timeout"],
      ["info", "cart", 204],
      ["info", "cart", 400],
      ["warn", "cart", "timeout"],
    ]);
  });
});
