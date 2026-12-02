import { describe, expect, it } from "vitest";

import { isKrogerError, KrogerError, type KrogerLog } from "../src/lib/adapters/kroger/client";
import { createRealKrogerClient, parseRetryAfter } from "../src/lib/adapters/kroger/real";
import { createMemoryKrogerUsage, type KrogerBudgets } from "../src/lib/adapters/kroger/usage";

// Every test injects fetch: none touches the network. Records are invented.
const STORE = "00000001";
const CLIENT_ID = "test-client-id";
const CLIENT_SECRET = "test-client-secret";

type Call = { url: string; method: string; authorization: string | null; signal: AbortSignal | null };
type Handler = (call: Call, n: number) => Response | Promise<Response>;

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

const tokenReply = (n = 1) => json(200, { access_token: `token-${n}`, expires_in: 1800, token_type: "bearer" });
const productsReply = (ids: string[] = ["0000000000001"]) =>
  json(200, {
    data: ids.map((id) => ({
      productId: id,
      upc: id,
      description: `Invented ${id}`,
      items: [{ size: "1 lb", price: { regular: 2 } }],
    })),
    meta: {},
  });

function harness(options: { api?: Handler; token?: Handler; budgets?: KrogerBudgets; timeoutMs?: number } = {}) {
  let clock = 1_000_000;
  const calls: Call[] = [];
  const tokenCalls: Call[] = [];
  const sleeps: number[] = [];
  const logs: { level: string; fields: Record<string, unknown>; message: string }[] = [];
  const log: KrogerLog = {
    info: (fields, message) => logs.push({ level: "info", fields, message }),
    warn: (fields, message) => logs.push({ level: "warn", fields, message }),
  };
  const usage = createMemoryKrogerUsage(options.budgets);
  const api = options.api ?? (() => productsReply());
  const token = options.token ?? ((_call, n) => tokenReply(n));
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
      signal: init?.signal ?? null,
    };
    if (call.url.endsWith("/connect/oauth2/token")) {
      tokenCalls.push(call);
      return token(call, tokenCalls.length);
    }
    calls.push(call);
    return api(call, calls.length);
  };
  const client = createRealKrogerClient({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    usage,
    log,
    fetch: fetch,
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    timeoutMs: options.timeoutMs,
  });
  return {
    client,
    calls,
    tokenCalls,
    sleeps,
    logs,
    usage,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const search = (h: ReturnType<typeof harness>, term = "chicken thighs") =>
  h.client.searchProducts({ term, locationId: STORE });

async function kindOf(promise: Promise<unknown>) {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return isKrogerError(error) ? error.kind : String(error);
  }
}

describe("real Kroger client: requests", () => {
  it("searches with the term, store and limit, and the app token", async () => {
    const h = harness();
    const products = await h.client.searchProducts({ term: "  chicken thighs ", locationId: STORE, limit: 80 });
    expect(products).toHaveLength(1);
    const url = new URL(h.calls[0].url);
    expect(url.origin + url.pathname).toBe("https://api.kroger.com/v1/products");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      "filter.term": "chicken thighs",
      "filter.locationId": STORE,
      "filter.limit": "50",
    });
    expect(h.calls[0].authorization).toBe("Bearer token-1");
    const token = h.tokenCalls[0];
    expect(token.method).toBe("POST");
    expect(token.authorization).toBe(`Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`);
  });

  it("refuses a term outside 3–127 characters or a malformed store without calling Kroger", async () => {
    const h = harness();
    expect(await kindOf(search(h, " ab "))).toBe("badRequest");
    expect(await kindOf(search(h, "x".repeat(128)))).toBe("badRequest");
    expect(await kindOf(h.client.searchProducts({ term: "onions", locationId: "123" }))).toBe("badRequest");
    expect(await kindOf(h.client.findStores({ zip: "1234" }))).toBe("badRequest");
    expect(h.calls).toHaveLength(0);
    expect(h.tokenCalls).toHaveLength(0);
    expect(h.usage.counts).toEqual({ products: 0, locations: 0, token: 0 });
  });

  it("finds stores by ZIP, and returns null for a store Kroger doesn't know", async () => {
    const h = harness({
      api: (call) => {
        if (call.url.includes("/locations?")) {
          return json(200, {
            data: [
              {
                locationId: STORE,
                chain: "EXAMPLE",
                name: "Example Market",
                address: { addressLine1: "1 Example St", city: "Exampleton", state: "OH", zipCode: "00001" },
                hours: { timezone: "America/New_York" },
                departments: [{ name: "Pickup" }],
              },
              { locationId: "0000AB01", chain: "EXAMPLE", name: "Example Facility", departments: [] },
              { locationId: "broken", departments: [{ name: "Pickup" }] },
            ],
          });
        }
        return json(404, { errors: { reason: "not found" } });
      },
    });
    const stores = await h.client.findStores({ zip: "00001" });
    expect(stores.map((s) => s.locationId)).toEqual([STORE]);
    expect(new URL(h.calls[0].url).searchParams.get("filter.zipCode.near")).toBe("00001");
    expect(new URL(h.calls[0].url).searchParams.get("filter.limit")).toBe("10");
    expect(h.logs).toContainEqual({
      level: "warn",
      fields: { endpoint: "locations", skipped: 1 },
      message: "Kroger records skipped",
    });
    expect(await h.client.getStore("00000009")).toBeNull();
    expect(await h.client.getStore("bad id")).toBeNull();
    expect(h.calls).toHaveLength(2);
  });

  it("throws badRequest for a 4xx other than 401, 404 and 429, without retrying", async () => {
    const h = harness({ api: () => json(400, { errors: { code: "PRODUCT-2017" } }) });
    expect(await kindOf(search(h))).toBe("badRequest");
    expect(h.calls).toHaveLength(1);
  });

  it("logs the endpoint, status and duration only: never a term, store, URL or token", async () => {
    const h = harness({ api: (_call, n) => (n === 1 ? json(503, {}) : productsReply()) });
    await search(h, "secret-term");
    await h.client.getStore(STORE).catch(() => {});
    const text = JSON.stringify(h.logs);
    for (const leak of ["secret-term", STORE, "api.kroger.com", "token-1", CLIENT_SECRET, "Bearer", "Basic"]) {
      expect(text).not.toContain(leak);
    }
    for (const entry of h.logs.filter((l) => l.message === "Kroger request")) {
      expect(Object.keys(entry.fields).sort()).toEqual(["endpoint", "ms", "status"]);
    }
  });
});

describe("real Kroger client: token", () => {
  it("shares one token request among concurrent callers", async () => {
    const h = harness();
    await Promise.all([search(h), search(h), h.client.getStore(STORE).catch(() => null)]);
    expect(h.tokenCalls).toHaveLength(1);
    expect(h.calls).toHaveLength(3);
  });

  it("reuses the token until 5 minutes remain, then refreshes it", async () => {
    const h = harness();
    await search(h);
    h.advance(24 * 60 * 1000);
    await search(h);
    expect(h.tokenCalls).toHaveLength(1);
    h.advance(2 * 60 * 1000);
    await search(h);
    expect(h.tokenCalls).toHaveLength(2);
    expect(h.calls.at(-1)!.authorization).toBe("Bearer token-2");
  });

  it("drops the token on a 401 and retries the call once with a new one", async () => {
    const h = harness({ api: (_call, n) => (n === 1 ? json(401, {}) : productsReply()) });
    expect(await search(h)).toHaveLength(1);
    expect(h.tokenCalls).toHaveLength(2);
    expect(h.calls.map((c) => c.authorization)).toEqual(["Bearer token-1", "Bearer token-2"]);
  });

  it("gives up as unavailable when a fresh token is refused too", async () => {
    const h = harness({ api: () => json(401, {}) });
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.calls).toHaveLength(2);
  });

  it("reports refused credentials as unavailable, and tries again on the next call", async () => {
    const h = harness({ token: (_call, n) => (n === 1 ? json(401, { error: "invalid_client" }) : tokenReply(n)) });
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.calls).toHaveLength(0);
    expect(await search(h)).toHaveLength(1);
  });
});

describe("real Kroger client: retries and limits", () => {
  it("retries a 5xx twice with backoff, then throws unavailable", async () => {
    const h = harness({ api: () => json(502, {}) });
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toEqual([500, 2000]);
  });

  it("succeeds when a retry does", async () => {
    const h = harness({ api: (_call, n) => (n < 3 ? json(500, {}) : productsReply()) });
    expect(await search(h)).toHaveLength(1);
    expect(h.calls).toHaveLength(3);
  });

  it("retries a network error", async () => {
    const h = harness({
      api: (_call, n) => {
        if (n === 1) throw new TypeError("fetch failed");
        return productsReply();
      },
    });
    expect(await search(h)).toHaveLength(1);
    expect(h.logs.some((l) => l.fields.status === "network error")).toBe(true);
  });

  it("times out a request that doesn't answer, and retries it", async () => {
    const h = harness({
      timeoutMs: 20,
      api: (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.signal?.addEventListener("abort", () => reject(call.signal?.reason as Error));
        }),
    });
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.calls).toHaveLength(3);
    expect(h.logs.filter((l) => l.fields.status === "timeout")).toHaveLength(3);
  });

  it("stops at once, without retrying, when the caller aborts", async () => {
    const controller = new AbortController();
    const h = harness({
      api: (call) =>
        new Promise<Response>((_resolve, reject) => {
          call.signal?.addEventListener("abort", () => reject(call.signal?.reason as Error));
          controller.abort(new Error("caller gave up"));
        }),
    });
    await expect(h.client.searchProducts({ term: "onions", locationId: STORE }, controller.signal)).rejects.toThrow(
      "caller gave up",
    );
    expect(h.calls).toHaveLength(1);
  });

  it("doesn't retry a 429, and refuses calls until Retry-After has passed", async () => {
    const h = harness({ api: (_call, n) => (n === 1 ? json(429, {}, { "retry-after": "30" }) : productsReply()) });
    const error = await search(h).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KrogerError);
    expect(error).toMatchObject({ kind: "rateLimited", retryAfterMs: 30_000 });
    expect(h.calls).toHaveLength(1);

    h.advance(10_000);
    expect(await search(h).catch((e: unknown) => e)).toMatchObject({ kind: "rateLimited", retryAfterMs: 20_000 });
    expect(h.calls).toHaveLength(1);

    h.advance(20_000);
    expect(await search(h)).toHaveLength(1);
    expect(h.calls).toHaveLength(2);
  });

  it("holds off for a minute after a 429 without Retry-After", async () => {
    const h = harness({ api: () => json(429, {}) });
    expect(await search(h).catch((e: unknown) => e)).toMatchObject({ kind: "rateLimited", retryAfterMs: 60_000 });
  });

  it("keeps at most 4 requests in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    const h = harness({
      api: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return productsReply();
      },
    });
    await Promise.all(Array.from({ length: 10 }, () => search(h)));
    expect(h.calls).toHaveLength(10);
    expect(peak).toBe(4);
  });
});

describe("real Kroger client: usage", () => {
  it("counts every attempt per endpoint, the token's and retries included", async () => {
    const h = harness({
      api: (call, n) => (n === 1 ? json(500, {}) : call.url.includes("/locations") ? json(404, {}) : productsReply()),
    });
    await search(h);
    await h.client.getStore(STORE);
    expect(h.usage.counts).toEqual({ products: 2, locations: 1, token: 1 });
  });

  it("refuses a call past the budget without sending it", async () => {
    const h = harness({ budgets: { products: 1, locations: 5 } });
    await search(h);
    expect(await kindOf(search(h))).toBe("budget");
    expect(h.calls).toHaveLength(1);
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds or an HTTP date", () => {
    expect(parseRetryAfter("12", 0)).toBe(12_000);
    expect(parseRetryAfter(new Date(5_000).toUTCString(), 0)).toBe(5_000);
    expect(parseRetryAfter(new Date(0).toUTCString(), 10_000)).toBe(0);
    expect(parseRetryAfter("soon", 0)).toBeUndefined();
    expect(parseRetryAfter(null, 0)).toBeUndefined();
  });
});
