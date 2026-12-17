import { describe, expect, it, vi } from "vitest";

import { isKrogerError, KrogerError, type KrogerLog } from "../src/lib/adapters/kroger/client";
import {
  createRealKrogerClient,
  OUTAGE_COOLDOWN_MAX_MS,
  OUTAGE_COOLDOWN_MS,
  parseRetryAfter,
} from "../src/lib/adapters/kroger/real";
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
    for (const id of ["..", "", "12a", "0".repeat(15)]) {
      expect(await kindOf(h.client.getProduct(id, STORE))).toBe("badRequest");
    }
    expect(h.calls).toHaveLength(0);
    expect(h.tokenCalls).toHaveLength(0);
    expect(h.usage.counts).toEqual({ products: 0, locations: 0, token: 0, cart: 0 });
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

  it("sends the default limit when the caller's isn't a number", async () => {
    const h = harness({ api: () => json(200, { data: [] }) });
    await h.client.findStores({ zip: "00001", limit: Number.NaN });
    await h.client.searchProducts({ term: "onions", locationId: STORE, limit: Number.NaN });
    expect(h.calls.map((c) => new URL(c.url).searchParams.get("filter.limit"))).toEqual(["10", "50"]);
  });

  it("treats a 200 whose body isn't JSON with data as unavailable, and logs it", async () => {
    const h = harness({
      api: (call) =>
        call.url.includes("/locations/") ? json(200, { meta: {} }) : new Response("<html>oops</html>", { status: 200 }),
    });
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(await kindOf(h.client.getStore(STORE))).toBe("unavailable");
    expect(await kindOf(h.client.getProduct("0000000000001", STORE))).toBe("unavailable");
    expect(h.calls).toHaveLength(3);
    expect(h.logs.filter((l) => l.message === "Kroger response unreadable").map((l) => l.fields)).toEqual([
      { endpoint: "products" },
      { endpoint: "locations" },
      { endpoint: "products" },
    ]);
  });

  it("treats a list where one record belongs as unavailable, not as a missing store", async () => {
    const h = harness({ api: () => json(200, { data: [] }) });
    expect(await kindOf(h.client.getStore(STORE))).toBe("unavailable");
    expect(await kindOf(h.client.getProduct("0000000000001", STORE))).toBe("unavailable");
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

  it("stops waiting for a token when the caller aborts, and leaves the refresh to others", async () => {
    let answer: (response: Response) => void = () => {};
    const h = harness({
      token: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const controller = new AbortController();
    const pending = h.client.findStores({ zip: "00001" }, controller.signal);
    await vi.waitFor(() => expect(h.tokenCalls).toHaveLength(1));
    controller.abort(new Error("caller gave up"));
    await expect(pending).rejects.toThrow("caller gave up");
    expect(h.calls).toHaveLength(0);
    answer(tokenReply());
    expect(await search(h)).toHaveLength(1);
    expect(h.tokenCalls).toHaveLength(1);
  });

  it("starts no token refresh for a caller that has already aborted", async () => {
    const h = harness({ token: () => json(401, { error: "invalid_client" }) });
    const controller = new AbortController();
    controller.abort(new Error("already gone"));
    await expect(h.client.findStores({ zip: "00001" }, controller.signal)).rejects.toThrow("already gone");
    await expect(h.client.getProduct("0000000000001", STORE, controller.signal)).rejects.toThrow("already gone");
    // A refresh failing with no one waiting would surface here as an unhandled rejection.
    await new Promise((r) => setTimeout(r, 5));
    expect(h.tokenCalls).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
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

  it("honors a 429 from its headers even when its body fails to arrive", async () => {
    const brokenBody = () =>
      new ReadableStream({
        pull(controller) {
          controller.error(new Error("connection reset"));
        },
      });
    const h = harness({
      api: (_call, n) =>
        n === 1 ? new Response(brokenBody(), { status: 429, headers: { "retry-after": "30" } }) : productsReply(),
    });
    expect(await search(h).catch((e: unknown) => e)).toMatchObject({ kind: "rateLimited", retryAfterMs: 30_000 });
    expect(await kindOf(search(h))).toBe("rateLimited");
    expect(h.calls).toHaveLength(1);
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

  it("counts a token refresh among the 4 in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    let held: (() => void)[] | null = null;
    const track = async (reply: () => Response) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      if (held) await new Promise<void>((resolve) => held!.push(resolve));
      inFlight--;
      return reply();
    };
    const h = harness({ api: () => track(() => productsReply()), token: (_call, n) => track(() => tokenReply(n)) });
    await search(h);
    held = [];
    const busy = Array.from({ length: 4 }, () => search(h));
    await vi.waitFor(() => expect(inFlight).toBe(4));
    // The token is now due for a refresh, while every slot is taken.
    h.advance(26 * 60 * 1000);
    const late = search(h);
    await new Promise((r) => setTimeout(r, 5));
    expect(h.tokenCalls).toHaveLength(1);
    const waiting = held;
    held = null;
    for (const release of waiting) release();
    await Promise.all([...busy, late]);
    expect(h.tokenCalls).toHaveLength(2);
    expect(peak).toBe(4);
  });

  it("refuses calls waiting for a slot when a 429 arrives, without sending or counting them", async () => {
    const h = harness({
      api: async (_call, n) => {
        await new Promise((r) => setTimeout(r, n === 1 ? 5 : 20));
        return n === 1 ? json(429, {}, { "retry-after": "60" }) : productsReply();
      },
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => kindOf(search(h))));
    expect(h.calls).toHaveLength(4);
    expect(results.filter((r) => r === "resolved")).toHaveLength(3);
    expect(results.filter((r) => r === "rateLimited")).toHaveLength(5);
    expect(h.usage.counts.products).toBe(4);
  });

  it("doesn't count a call aborted while it waits for a slot", async () => {
    const open: (() => void)[] = [];
    const h = harness({ api: () => new Promise<Response>((resolve) => open.push(() => resolve(productsReply()))) });
    const busy = Array.from({ length: 4 }, () => search(h));
    await vi.waitFor(() => expect(h.calls).toHaveLength(4));
    const controller = new AbortController();
    const queued = h.client.searchProducts({ term: "onions", locationId: STORE }, controller.signal);
    await new Promise((r) => setTimeout(r, 5));
    controller.abort(new Error("navigated away"));
    await expect(queued).rejects.toThrow("navigated away");
    for (const release of open) release();
    await Promise.all(busy);
    expect(h.calls).toHaveLength(4);
    expect(h.usage.counts.products).toBe(4);
  });
});

describe("real Kroger client: outages", () => {
  it("fails an endpoint's calls at once, unsent and uncounted, for a while after its retries are spent", async () => {
    const h = harness({ api: (_call, n) => (n <= 3 ? json(502, {}) : productsReply()) });
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.calls).toHaveLength(3);
    expect(h.logs).toContainEqual({
      level: "warn",
      fields: { endpoint: "products", cooldownMs: OUTAGE_COOLDOWN_MS },
      message: "Kroger unavailable; holding off",
    });

    h.advance(OUTAGE_COOLDOWN_MS - 1);
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.calls).toHaveLength(3);
    expect(h.usage.counts.products).toBe(3);

    h.advance(1);
    expect(await search(h)).toHaveLength(1);
    expect(h.calls).toHaveLength(4);
  });

  it("doubles the hold for each failure in a row, up to the cap, and ends it on any answer", async () => {
    let down = true;
    const h = harness({ api: () => (down ? json(503, {}) : productsReply()) });
    const holds: number[] = [];
    for (let i = 0; i < 7; i++) {
      expect(await kindOf(search(h))).toBe("unavailable");
      holds.push(
        h.logs.filter((l) => l.message === "Kroger unavailable; holding off").at(-1)!.fields.cooldownMs as number,
      );
      h.advance(holds.at(-1)!);
    }
    expect(holds).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, OUTAGE_COOLDOWN_MAX_MS, OUTAGE_COOLDOWN_MAX_MS]);

    down = false;
    expect(await search(h)).toHaveLength(1);
    down = true;
    expect(await kindOf(search(h))).toBe("unavailable");
    expect(h.logs.at(-1)?.fields.cooldownMs).toBe(OUTAGE_COOLDOWN_MS);
  });

  it("holds off only the endpoint that failed", async () => {
    const h = harness({ api: (call) => (call.url.includes("/locations") ? json(500, {}) : productsReply()) });
    expect(await kindOf(h.client.getStore(STORE))).toBe("unavailable");
    expect(await search(h)).toHaveLength(1);
  });

  it("keeps one user's requests through an hour-long outage from spending the budget", async () => {
    const h = harness({ api: () => json(502, {}) });
    // 10 store lookups a minute, the most one user can make, for an hour.
    for (let i = 0; i < 600; i++) {
      await kindOf(h.client.getStore(STORE));
      h.advance(6_000);
    }
    // Without the hold this would be 1,800 calls.
    expect(h.usage.counts.locations).toBeLessThanOrEqual(30);
  });
});

describe("real Kroger client: usage", () => {
  it("counts every attempt per endpoint, the token's and retries included", async () => {
    const h = harness({
      api: (call, n) => (n === 1 ? json(500, {}) : call.url.includes("/locations") ? json(404, {}) : productsReply()),
    });
    await search(h);
    await h.client.getStore(STORE);
    expect(h.usage.counts).toEqual({ products: 2, locations: 1, token: 1, cart: 0 });
  });

  it("refuses a call past the budget without sending it", async () => {
    const h = harness({ budgets: { products: 1, locations: 5, cart: 1 } });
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
