/**
 * The Kroger client that calls the live API. Every call is a GET with the
 * app's client-credentials token, held in memory only and never logged.
 *
 * - The token is refreshed when under 5 minutes remain; callers waiting on a
 *   refresh share one request. A 401 drops it and retries the call once.
 * - Each attempt times out after 10 s. A network error, timeout or 5xx is
 *   retried twice with jittered backoff (about 0.5 s, then 2 s), then thrown
 *   as `unavailable`. A 429 is never retried: it throws `rateLimited`, and
 *   the client refuses calls until Retry-After has passed.
 * - At most 4 requests are in flight across the process.
 * - Every attempt, the token's included, is counted by `usage`, which can
 *   refuse it as over budget before it's sent.
 * - Logs carry the endpoint name, status and duration only: never a URL,
 *   term, store id, token or body.
 */
import {
  KROGER_LOCATION_ID_PATTERN,
  KROGER_PRODUCT_LIMIT_MAX,
  KROGER_TERM_MAX_LENGTH,
  KROGER_TERM_MIN_LENGTH,
} from "@todo-app/shared/kroger";

import { KrogerError, type KrogerClient, type KrogerLog } from "./client";
import { isStoreRecord, parseList, parseOne, parseProduct, parseStore } from "./parse";
import type { KrogerEndpoint, KrogerUsage } from "./usage";

export const KROGER_API_BASE = "https://api.kroger.com/v1";
const TOKEN_SCOPE = "product.compact";
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Base delays before the second and third attempts; each is jittered ±25%. */
const RETRY_DELAYS_MS = [500, 2000] as const;
const MAX_IN_FLIGHT = 4;
/** How long to hold off after a 429 that names no Retry-After. */
const DEFAULT_RATE_LIMIT_MS = 60_000;
const STORE_LIMIT_DEFAULT = 10;
const STORE_LIMIT_MAX = 200;

export type RealKrogerClientOptions = {
  clientId: string;
  clientSecret: string;
  usage: KrogerUsage;
  log: KrogerLog;
  /** Test seams. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  timeoutMs?: number;
};

type Reply = { status: number; retryAfter: string | null; body: unknown };
type Request = { url: string; init: RequestInit };

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** A counting semaphore: `acquire` resolves with a release function once a slot is free. */
class Slots {
  private free: number;
  private waiting: (() => void)[] = [];

  constructor(size: number) {
    this.free = size;
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.free > 0) {
      this.free--;
    } else {
      await new Promise<void>((resolve, reject) => {
        const grant = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          this.waiting = this.waiting.filter((w) => w !== grant);
          reject(signal?.reason as Error);
        };
        if (signal?.aborted) {
          reject(signal.reason as Error);
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiting.push(grant);
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    };
  }
}

/** Retry-After as milliseconds from now: delay-seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

export function createRealKrogerClient(options: RealKrogerClientOptions): KrogerClient {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const random = options.random ?? Math.random;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const { usage, log } = options;
  const slots = new Slots(MAX_IN_FLIGHT);
  const basicAuth = `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64")}`;

  let token: { value: string; expiresAt: number } | null = null;
  let tokenRequest: Promise<string> | null = null;
  let blockedUntil = 0;

  function refuseWhileBlocked() {
    const remaining = blockedUntil - now();
    if (remaining > 0) throw new KrogerError("rateLimited", { retryAfterMs: remaining });
  }

  /** One HTTP attempt: counted, bounded by the slots and the timeout, and logged without its URL. */
  async function attemptOnce(endpoint: KrogerEndpoint, request: Request, signal?: AbortSignal): Promise<Reply> {
    await usage.take(endpoint);
    // The token request skips the slots: API calls waiting on a token may hold every one of them.
    const release = endpoint === "token" ? () => {} : await slots.acquire(signal);
    const started = now();
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(request.url, {
        ...request.init,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const text = await response.text();
      log.info({ endpoint, status: response.status, ms: now() - started }, "Kroger request");
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      return { status: response.status, retryAfter: response.headers.get("retry-after"), body };
    } catch (error) {
      const status = timeout.aborted ? "timeout" : signal?.aborted ? "aborted" : "network error";
      log.warn({ endpoint, status, ms: now() - started }, "Kroger request failed");
      throw error;
    } finally {
      release();
    }
  }

  /** Attempts a request until it gets an answer worth returning: retries what can be retried, throws the rest. */
  async function send(endpoint: KrogerEndpoint, makeRequest: () => Promise<Request>, signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      refuseWhileBlocked();
      const request = await makeRequest();
      let reply: Reply | null = null;
      let failure: unknown = null;
      try {
        reply = await attemptOnce(endpoint, request, signal);
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error instanceof KrogerError) throw error;
        failure = error;
      }
      if (reply?.status === 429) {
        const retryAfterMs = parseRetryAfter(reply.retryAfter, now()) ?? DEFAULT_RATE_LIMIT_MS;
        blockedUntil = Math.max(blockedUntil, now() + retryAfterMs);
        throw new KrogerError("rateLimited", { retryAfterMs });
      }
      if (reply && reply.status < 500) return reply;
      if (attempt >= RETRY_DELAYS_MS.length) {
        throw new KrogerError("unavailable", { cause: failure ?? new Error(`HTTP ${reply?.status}`) });
      }
      const base = RETRY_DELAYS_MS[attempt];
      await sleep(base * (0.75 + random() * 0.5), signal);
    }
  }

  async function fetchToken(): Promise<string> {
    const reply = await send("token", () =>
      Promise.resolve({
        url: `${KROGER_API_BASE}/connect/oauth2/token`,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth },
          body: new URLSearchParams({ grant_type: "client_credentials", scope: TOKEN_SCOPE }).toString(),
        },
      }),
    );
    const body = reply.body as { access_token?: unknown; expires_in?: unknown } | null;
    const value = body?.access_token;
    const expiresIn = body?.expires_in;
    // A refused token request means the app's credentials are wrong: the server's problem, not the caller's.
    if (reply.status !== 200 || typeof value !== "string" || value === "" || typeof expiresIn !== "number") {
      throw new KrogerError("unavailable", { cause: new Error(`Token request: HTTP ${reply.status}`) });
    }
    token = { value, expiresAt: now() + expiresIn * 1000 };
    return value;
  }

  function currentToken(): Promise<string> {
    if (token && token.expiresAt - now() > TOKEN_REFRESH_MARGIN_MS) return Promise.resolve(token.value);
    tokenRequest ??= fetchToken().finally(() => {
      tokenRequest = null;
    });
    return tokenRequest;
  }

  /** A GET under the API base with the app token. A 401 drops the token and tries once more. */
  async function get(endpoint: "products" | "locations", path: string, signal?: AbortSignal): Promise<Reply> {
    for (let tries = 1; ; tries++) {
      let used = "";
      const reply = await send(
        endpoint,
        async () => {
          used = await currentToken();
          return {
            url: `${KROGER_API_BASE}${path}`,
            init: { headers: { Authorization: `Bearer ${used}`, Accept: "application/json" } },
          };
        },
        signal,
      );
      if (reply.status !== 401) return reply;
      // Drop it only if no one has replaced it since.
      if (token?.value === used) token = null;
      if (tries >= 2) throw new KrogerError("unavailable", { cause: new Error("HTTP 401 after a fresh token") });
    }
  }

  function logSkipped(endpoint: KrogerEndpoint, skipped: number) {
    if (skipped > 0) log.warn({ endpoint, skipped }, "Kroger records skipped");
  }

  function refuse(reply: Reply): never {
    throw new KrogerError("badRequest", { cause: new Error(`HTTP ${reply.status}`) });
  }

  function checkLocationId(locationId: string) {
    if (!KROGER_LOCATION_ID_PATTERN.test(locationId)) {
      throw new KrogerError("badRequest", { cause: new Error("Malformed location id") });
    }
  }

  return {
    async findStores({ zip, limit = STORE_LIMIT_DEFAULT }, signal) {
      if (!/^\d{5}$/.test(zip)) throw new KrogerError("badRequest", { cause: new Error("Malformed ZIP code") });
      const capped = Math.min(Math.max(1, Math.trunc(limit)), STORE_LIMIT_MAX);
      const reply = await get("locations", `/locations?filter.zipCode.near=${zip}&filter.limit=${capped}`, signal);
      if (reply.status !== 200) refuse(reply);
      const { records, skipped } = parseList(reply.body, parseStore, isStoreRecord);
      logSkipped("locations", skipped);
      return records;
    },

    async getStore(locationId, signal) {
      if (!KROGER_LOCATION_ID_PATTERN.test(locationId)) return null;
      const reply = await get("locations", `/locations/${locationId}`, signal);
      if (reply.status === 404) return null;
      if (reply.status !== 200) refuse(reply);
      // A facility that isn't a store is no store to choose.
      if (!isStoreRecord((reply.body as { data?: unknown } | null)?.data)) return null;
      const { record, skipped } = parseOne(reply.body, parseStore);
      logSkipped("locations", skipped);
      return record;
    },

    async searchProducts({ term, locationId, limit = KROGER_PRODUCT_LIMIT_MAX }, signal) {
      const trimmed = term.trim();
      if (trimmed.length < KROGER_TERM_MIN_LENGTH || trimmed.length > KROGER_TERM_MAX_LENGTH) {
        throw new KrogerError("badRequest", { cause: new Error("Term length out of range") });
      }
      checkLocationId(locationId);
      const capped = Math.min(Math.max(1, Math.trunc(limit)), KROGER_PRODUCT_LIMIT_MAX);
      const query = new URLSearchParams({
        "filter.term": trimmed,
        "filter.locationId": locationId,
        "filter.limit": String(capped),
      });
      const reply = await get("products", `/products?${query.toString()}`, signal);
      if (reply.status !== 200) refuse(reply);
      const { records, skipped } = parseList(reply.body, parseProduct);
      logSkipped("products", skipped);
      return records;
    },

    async getProduct(idOrUpc, locationId, signal) {
      checkLocationId(locationId);
      const query = new URLSearchParams({ "filter.locationId": locationId });
      const reply = await get("products", `/products/${encodeURIComponent(idOrUpc)}?${query.toString()}`, signal);
      if (reply.status === 404) return null;
      if (reply.status !== 200) refuse(reply);
      const { record, skipped } = parseOne(reply.body, parseProduct);
      logSkipped("products", skipped);
      return record;
    },
  };
}
