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
 * - At most 4 requests, the token's included, are in flight across the
 *   process. A call waiting for a slot is checked again once it has one, so
 *   a 429 that arrives meanwhile stops it too.
 * - Every attempt that is sent, the token's included, is counted by `usage`,
 *   which can refuse it as over budget. A call aborted or refused before it
 *   is sent isn't counted.
 * - A 200 whose body isn't JSON with a `data` field is `unavailable` (and
 *   so never cached), and logged.
 * - Logs carry the endpoint name, status and duration only: never a URL,
 *   term, store id, token or body.
 */
import {
  KROGER_LOCATION_ID_PATTERN,
  KROGER_PRODUCT_ID_PATTERN,
  KROGER_PRODUCT_LIMIT_MAX,
  KROGER_TERM_MAX_LENGTH,
  KROGER_TERM_MIN_LENGTH,
} from "@todo-app/shared/kroger";

import { KrogerError, STORE_LIMIT_DEFAULT, STORE_LIMIT_MAX, type KrogerClient, type KrogerLog } from "./client";
import { isStoreRecord, parseList, parseOne, parseProduct, parseStore } from "./parse";
import type { KrogerEndpoint, KrogerUsage } from "./usage";
import { abortableSleep, clampLimit, untilAborted } from "./util";

export const KROGER_API_BASE = "https://api.kroger.com/v1";
const TOKEN_SCOPE = "product.compact";
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
/** Base delays before the second and third attempts; each is jittered ±25%. */
const RETRY_DELAYS_MS = [500, 2000] as const;
const MAX_IN_FLIGHT = 4;
/** How long to hold off after a 429 that names no Retry-After. */
const DEFAULT_RATE_LIMIT_MS = 60_000;
/**
 * After a call to an endpoint fails as `unavailable` with its retries spent,
 * further calls to that endpoint fail at once, unsent and uncounted, for
 * this long. Each failure in a row doubles it, up to the cap; any answer
 * ends it. Every attempt counts against the daily budget, so without this a
 * long outage would spend the budget on retries and block everyone after
 * Kroger recovers. With the cap, a whole day down costs at most about 450
 * calls an endpoint.
 */
export const OUTAGE_COOLDOWN_MS = 30_000;
export const OUTAGE_COOLDOWN_MAX_MS = 10 * 60_000;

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

/** `retryAfterMs` is set on a 429 only. */
type Reply = { status: number; retryAfterMs?: number; body: unknown };
type Request = { url: string; init: RequestInit };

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
  const outages = new Map<KrogerEndpoint, { until: number; cooldownMs: number }>();

  function refuseWhileBlocked() {
    const remaining = blockedUntil - now();
    if (remaining > 0) throw new KrogerError("rateLimited", { retryAfterMs: remaining });
  }

  function refuseWhileDown(endpoint: KrogerEndpoint) {
    const outage = outages.get(endpoint);
    if (outage && now() < outage.until) {
      throw new KrogerError("unavailable", { cause: new Error("Holding off after Kroger failed") });
    }
  }

  /** Starts or lengthens the hold on an endpoint. A failure during a hold others started doesn't lengthen it. */
  function noteOutage(endpoint: KrogerEndpoint) {
    const previous = outages.get(endpoint);
    if (previous && now() < previous.until) return;
    const cooldownMs = previous ? Math.min(previous.cooldownMs * 2, OUTAGE_COOLDOWN_MAX_MS) : OUTAGE_COOLDOWN_MS;
    outages.set(endpoint, { until: now() + cooldownMs, cooldownMs });
    log.warn({ endpoint, cooldownMs }, "Kroger unavailable; holding off");
  }

  /** One HTTP attempt: bounded by the slots and the timeout, counted just before it's sent, and logged without its URL. */
  async function attemptOnce(endpoint: KrogerEndpoint, request: Request, signal?: AbortSignal): Promise<Reply> {
    // The token request takes a slot too. No deadlock: API calls get their token (in `makeRequest`)
    // before they take a slot, so no slot holder is ever waiting on the token.
    const release = await slots.acquire(signal);
    try {
      // The wait for a slot may have outlasted the caller, or seen a 429 arrive.
      signal?.throwIfAborted();
      refuseWhileBlocked();
      refuseWhileDown(endpoint);
      await usage.take(endpoint);
      const started = now();
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        const response = await fetchImpl(request.url, {
          ...request.init,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (response.status === 429) {
          // Act on the headers alone: a body that stalls or fails mustn't lose the pause Kroger asked for.
          response.body?.cancel().catch(() => {});
          log.info({ endpoint, status: response.status, ms: now() - started }, "Kroger request");
          // Block before the slot is released, so the call it passes to sees the block.
          const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), now()) ?? DEFAULT_RATE_LIMIT_MS;
          blockedUntil = Math.max(blockedUntil, now() + retryAfterMs);
          return { status: response.status, retryAfterMs, body: null };
        }
        const text = await response.text();
        log.info({ endpoint, status: response.status, ms: now() - started }, "Kroger request");
        let body: unknown = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        return { status: response.status, body };
      } catch (error) {
        const status = timeout.aborted ? "timeout" : signal?.aborted ? "aborted" : "network error";
        log.warn({ endpoint, status, ms: now() - started }, "Kroger request failed");
        throw error;
      }
    } finally {
      release();
    }
  }

  /** Attempts a request until it gets an answer worth returning: retries what can be retried, throws the rest. */
  async function send(endpoint: KrogerEndpoint, makeRequest: () => Promise<Request>, signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      // Before `makeRequest`, which may start a token refresh no one would then be waiting for.
      signal?.throwIfAborted();
      refuseWhileBlocked();
      refuseWhileDown(endpoint);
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
        throw new KrogerError("rateLimited", { retryAfterMs: reply.retryAfterMs });
      }
      if (reply && reply.status < 500) {
        outages.delete(endpoint);
        return reply;
      }
      if (attempt >= RETRY_DELAYS_MS.length) {
        noteOutage(endpoint);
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
          // The refresh is shared and carries on without this caller; it just stops waiting.
          used = await untilAborted(currentToken(), signal);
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

  /**
   * A 200's `data`, which must be a list (or, for one record, an object). Anything else, such as an
   * HTML page from a proxy, is no answer: `unavailable`, so the cache doesn't keep it as "nothing found".
   */
  function readable(endpoint: KrogerEndpoint, reply: Reply, shape: "list" | "one") {
    const data = (reply.body as { data?: unknown } | null)?.data;
    const ok =
      shape === "list" ? Array.isArray(data) : typeof data === "object" && data !== null && !Array.isArray(data);
    if (!ok) {
      log.warn({ endpoint }, "Kroger response unreadable");
      throw new KrogerError("unavailable", { cause: new Error("Unreadable response body") });
    }
  }

  function checkLocationId(locationId: string) {
    if (!KROGER_LOCATION_ID_PATTERN.test(locationId)) {
      throw new KrogerError("badRequest", { cause: new Error("Malformed location id") });
    }
  }

  return {
    async findStores({ zip, limit }, signal) {
      if (!/^\d{5}$/.test(zip)) throw new KrogerError("badRequest", { cause: new Error("Malformed ZIP code") });
      const capped = clampLimit(limit, STORE_LIMIT_DEFAULT, STORE_LIMIT_MAX);
      const reply = await get("locations", `/locations?filter.zipCode.near=${zip}&filter.limit=${capped}`, signal);
      if (reply.status !== 200) refuse(reply);
      readable("locations", reply, "list");
      const { records, skipped } = parseList(reply.body, parseStore, isStoreRecord);
      logSkipped("locations", skipped);
      return records;
    },

    async getStore(locationId, signal) {
      if (!KROGER_LOCATION_ID_PATTERN.test(locationId)) return null;
      const reply = await get("locations", `/locations/${locationId}`, signal);
      if (reply.status === 404) return null;
      if (reply.status !== 200) refuse(reply);
      readable("locations", reply, "one");
      // A facility that isn't a store is no store to choose.
      if (!isStoreRecord((reply.body as { data?: unknown } | null)?.data)) return null;
      const { record, skipped } = parseOne(reply.body, parseStore);
      logSkipped("locations", skipped);
      return record;
    },

    async searchProducts({ term, locationId, limit }, signal) {
      const trimmed = term.trim();
      if (trimmed.length < KROGER_TERM_MIN_LENGTH || trimmed.length > KROGER_TERM_MAX_LENGTH) {
        throw new KrogerError("badRequest", { cause: new Error("Term length out of range") });
      }
      checkLocationId(locationId);
      const capped = clampLimit(limit, KROGER_PRODUCT_LIMIT_MAX, KROGER_PRODUCT_LIMIT_MAX);
      const query = new URLSearchParams({
        "filter.term": trimmed,
        "filter.locationId": locationId,
        "filter.limit": String(capped),
      });
      const reply = await get("products", `/products?${query.toString()}`, signal);
      if (reply.status !== 200) refuse(reply);
      readable("products", reply, "list");
      const { records, skipped } = parseList(reply.body, parseProduct);
      logSkipped("products", skipped);
      return records;
    },

    async getProduct(idOrUpc, locationId, signal) {
      // Digits only: anything else could change the path the request goes to.
      if (!KROGER_PRODUCT_ID_PATTERN.test(idOrUpc)) {
        throw new KrogerError("badRequest", { cause: new Error("Malformed product id") });
      }
      checkLocationId(locationId);
      const query = new URLSearchParams({ "filter.locationId": locationId });
      const reply = await get("products", `/products/${idOrUpc}?${query.toString()}`, signal);
      if (reply.status === 404) return null;
      if (reply.status !== 200) refuse(reply);
      readable("products", reply, "one");
      const { record, skipped } = parseOne(reply.body, parseProduct);
      logSkipped("products", skipped);
      return record;
    },
  };
}
