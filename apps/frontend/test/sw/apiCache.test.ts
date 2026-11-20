import { beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_USER_HEADER } from "@todo-app/shared/session-header";

import {
  CACHED_AT_HEADER,
  MAX_AGE_MS,
  STORED_AT_HEADER,
  createApiCache,
  isCacheableApiRequest,
  type ApiCache,
} from "../../src/sw/apiCache";
import { FakeCacheStorage, currentUserIn } from "./fakeCaches";

/**
 * The service worker's per-user API cache (Phase 3 T4), driven as plain
 * functions over an in-memory CacheStorage. Each of the roadmap's isolation
 * rules has a named test here or in the backend's cache-headers.test.ts
 * (`private` + `Vary: Cookie`), and e2e/pwa/isolation.spec.ts runs the
 * A-then-B case in real browsers.
 */

const ORIGIN = "https://app.example.com";
const T0 = Date.parse("2026-11-19T12:00:00.000Z");

const session = (id: string) => ({
  authenticated: true,
  user: { id, email: `${id}@example.com`, displayName: id, role: "member" },
  expiresAt: "2026-12-19T12:00:00.000Z",
});
const signedOut = { authenticated: false, user: null, expiresAt: null };

/** A JSON response as the server sends it; `user` is the session it ran with (none: signed out). */
function json(body: unknown, init: ResponseInit & { user?: string } = {}): Response {
  const { user, ...rest } = init;
  return new Response(JSON.stringify(body), {
    status: 200,
    ...rest,
    headers: {
      "content-type": "application/json",
      "cache-control": "private, no-cache",
      vary: "Cookie",
      ...(user === undefined ? {} : { [SESSION_USER_HEADER]: user }),
      ...rest.headers,
    },
  });
}

function get(path: string, init: RequestInit = {}): Request {
  return new Request(`${ORIGIN}${path}`, init);
}

/** A fetch whose answer the test chooses per call. */
function controllableFetch() {
  const pending: { request: Request; resolve: (response: Response) => void; reject: (error: unknown) => void }[] = [];
  const fetch = vi.fn(
    (request: Request) =>
      new Promise<Response>((resolve, reject) => {
        pending.push({ request, resolve, reject });
      }),
  );
  return { fetch, pending };
}

let caches: FakeCacheStorage;
let now: number;
let network: ReturnType<typeof controllableFetch>;
let apiCache: ApiCache;
/** Everything `handle` asked the worker to wait for (storing, wiping). */
let background: Promise<unknown>[];

beforeEach(() => {
  caches = new FakeCacheStorage();
  now = T0;
  network = controllableFetch();
  apiCache = createApiCache({ caches, fetch: network.fetch, origin: ORIGIN, now: () => now, timeoutMs: 50 });
  background = [];
});

/** Sends `request` through the cache, answers it from the "network" with `answer`, and waits for the background work. */
async function fetchThrough(request: Request, answer: Response | Error): Promise<Response> {
  const result = apiCache.handle(request, (promise) => background.push(promise));
  await vi.waitFor(() => expect(network.pending.length).toBeGreaterThan(0));
  const call = network.pending.shift()!;
  if (answer instanceof Error) {
    call.reject(answer);
  } else {
    call.resolve(answer);
  }
  try {
    return await result;
  } finally {
    await Promise.all(background);
  }
}

async function storedUrls(userId: string): Promise<string[]> {
  return [...(await caches.open(`api-${userId}`)).entries.keys()];
}

/** The current user as stored in sw-meta, where a restarted worker reads it from. */
function storedCurrentUser(): Promise<string | null> {
  return currentUserIn(caches, ORIGIN);
}

describe("which requests are handled", () => {
  const handled = (path: string, init: RequestInit = {}) => isCacheableApiRequest(get(path, init), ORIGIN);

  it("handles GETs under /api, and the session check", () => {
    expect(handled("/api/todos")).toBe(true);
    expect(handled("/api/buckets")).toBe(true);
    expect(handled("/api/meal-plans?week=2026-11-16")).toBe(true);
    expect(handled("/api/auth/session")).toBe(true);
  });

  it("never handles a non-GET", () => {
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      expect(handled("/api/todos", { method })).toBe(false);
    }
  });

  it("never handles /auth/* (except the session check) or /invites, however the path is written", () => {
    expect(handled("/api/auth/login")).toBe(false);
    expect(handled("/api/auth/logout")).toBe(false);
    expect(handled("/api/auth/invite-status")).toBe(false);
    expect(handled("/api/auth")).toBe(false);
    expect(handled("/api/auth/session/extra")).toBe(false);
    expect(handled("/api/invites")).toBe(false);
    expect(handled("/api/invites/abc")).toBe(false);
    // The server decodes the path, so these are the invite list and login.
    expect(handled("/api/%69nvites")).toBe(false);
    expect(handled("/api/%61uth/login")).toBe(false);
    expect(handled("/api/%E0%A4%A")).toBe(false);
  });

  it("leaves other origins, page loads and non-API paths alone", () => {
    expect(isCacheableApiRequest(new Request("https://other.example.com/api/todos"), ORIGIN)).toBe(false);
    expect(isCacheableApiRequest({ method: "GET", mode: "navigate", url: `${ORIGIN}/api/todos` }, ORIGIN)).toBe(false);
    expect(handled("/api")).toBe(false);
    expect(handled("/health")).toBe(false);
    expect(handled("/index.html")).toBe(false);
  });
});

describe("storing", () => {
  it("stores nothing from a response with no session", async () => {
    const response = await fetchThrough(get("/api/todos"), json({ todos: [] }));

    expect(response.status).toBe(200);
    // Not even an empty cache: a signed-out browser's Cache Storage holds only the precache.
    expect(await caches.keys()).toEqual([]);
  });

  it("stores a 200 in the current user's own cache, marked with when, and hands the page the network's response", async () => {
    await apiCache.applySession(session("a"));
    const response = await fetchThrough(get("/api/todos"), json({ todos: ["a's task"] }, { user: "a" }));

    expect(await response.json()).toEqual({ todos: ["a's task"] });
    expect(response.headers.get(STORED_AT_HEADER)).toBeNull();
    expect(caches.apiCacheNames()).toEqual(["api-a"]);
    const stored = await (await caches.open("api-a")).match(`${ORIGIN}/api/todos`);
    expect(stored?.headers.get(STORED_AT_HEADER)).toBe(new Date(T0).toISOString());
    expect(await stored?.json()).toEqual({ todos: ["a's task"] });
  });

  it("doesn't store an error, or a no-store response", async () => {
    await apiCache.applySession(session("a"));
    await fetchThrough(get("/api/todos"), json({ message: "boom" }, { status: 500, user: "a" }));
    await fetchThrough(
      get("/api/buckets"),
      json({ buckets: [] }, { user: "a", headers: { "cache-control": "no-store" } }),
    );

    expect(await storedUrls("a")).toEqual([`${ORIGIN}/api/auth/session`]);
  });

  it("doesn't store a response that lands after the user changed", async () => {
    await apiCache.applySession(session("a"));
    const result = apiCache.handle(get("/api/todos"), (promise) => background.push(promise));
    await vi.waitFor(() => expect(network.pending).toHaveLength(1));

    await apiCache.applySession(session("b"));
    network.pending[0].resolve(json({ todos: ["a's task"] }, { user: "a" }));
    await result;
    await Promise.all(background);

    expect(caches.apiCacheNames()).toEqual(["api-b"]);
    expect(await storedUrls("b")).toEqual([`${ORIGIN}/api/auth/session`]);
  });

  it("with no current user, makes the user a response names current, and stores it (a page the worker took over after it signed in)", async () => {
    await fetchThrough(get("/api/todos"), json({ todos: ["a's task"] }, { user: "a" }));

    expect(await storedCurrentUser()).toBe("a");
    expect(await storedUrls("a")).toEqual([`${ORIGIN}/api/todos`]);
  });

  it("doesn't hold up other requests or messages while a response's body is slow", async () => {
    await apiCache.applySession(session("a"));
    let finishBody!: () => void;
    const slowBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"todos":'));
        finishBody = () => {
          controller.enqueue(new TextEncoder().encode("[]}"));
          controller.close();
        };
      },
    });
    const slow = apiCache.handle(get("/api/todos"), (promise) => background.push(promise));
    await vi.waitFor(() => expect(network.pending).toHaveLength(1));
    network.pending.shift()!.resolve(new Response(slowBody, { headers: { [SESSION_USER_HEADER]: "a" } }));
    await slow;
    const slowRecord = background.splice(0);

    // Both finish while the first body is still arriving.
    const other = await fetchThrough(get("/api/buckets"), json({ buckets: [] }, { user: "a" }));
    expect(other.status).toBe(200);
    await apiCache.applySession(signedOut);
    expect(caches.apiCacheNames()).toEqual([]);

    // And the late body, from before the sign-out, isn't stored.
    finishBody();
    await Promise.all(slowRecord);
    expect(caches.apiCacheNames()).toEqual([]);
  });

  it("doesn't store a response that lands after a sign-out, or let it name a user again", async () => {
    await apiCache.applySession(session("a"));
    const result = apiCache.handle(get("/api/todos"), (promise) => background.push(promise));
    await vi.waitFor(() => expect(network.pending).toHaveLength(1));

    await apiCache.applySession(signedOut);
    network.pending[0].resolve(json({ todos: ["a's task"] }, { user: "a" }));
    await result;
    await Promise.all(background);

    expect(caches.apiCacheNames()).toEqual([]);
    expect(await storedCurrentUser()).toBeNull();
  });
});

describe("answering from the cache", () => {
  beforeEach(async () => {
    await apiCache.applySession(session("a"));
    await fetchThrough(get("/api/todos"), json({ todos: ["a's task"] }, { user: "a" }));
    now = T0 + 60_000;
  });

  it("answers a failed request with the stored response, marked with when it was fetched", async () => {
    const response = await fetchThrough(get("/api/todos"), new TypeError("Failed to fetch"));

    expect(await response.json()).toEqual({ todos: ["a's task"] });
    expect(response.headers.get(CACHED_AT_HEADER)).toBe(new Date(T0).toISOString());
  });

  it("answers a request the network hasn't answered in time, and still stores the late answer", async () => {
    const result = apiCache.handle(get("/api/todos"), (promise) => background.push(promise));
    const response = await result;
    expect(response.headers.get(CACHED_AT_HEADER)).toBe(new Date(T0).toISOString());

    network.pending[0].resolve(json({ todos: ["newer"] }, { user: "a" }));
    await Promise.all(background);
    const stored = await (await caches.open("api-a")).match(`${ORIGIN}/api/todos`);
    expect(await stored?.json()).toEqual({ todos: ["newer"] });
  });

  it("keeps waiting on a slow network when nothing is stored", async () => {
    const result = apiCache.handle(get("/api/buckets"), (promise) => background.push(promise));
    await new Promise((resolve) => setTimeout(resolve, 100));
    network.pending[0].resolve(json({ buckets: [] }, { user: "a" }));

    expect((await result).headers.get(CACHED_AT_HEADER)).toBeNull();
  });

  it("lets a failure through when nothing is stored", async () => {
    await expect(fetchThrough(get("/api/buckets"), new TypeError("Failed to fetch"))).rejects.toThrow(
      "Failed to fetch",
    );
  });

  it("doesn't answer with a response 24 hours old, and deletes it", async () => {
    now = T0 + MAX_AGE_MS;

    await expect(fetchThrough(get("/api/todos"), new TypeError("Failed to fetch"))).rejects.toThrow();
    expect(await storedUrls("a")).not.toContain(`${ORIGIN}/api/todos`);
  });

  it("answers an offline start's session check with the session the page sent", async () => {
    const response = await fetchThrough(get("/api/auth/session"), new TypeError("Failed to fetch"));

    expect(await response.json()).toEqual(session("a"));
    expect(response.headers.get(CACHED_AT_HEADER)).toBe(new Date(T0).toISOString());
  });

  it("never answers from another user's cache", async () => {
    await apiCache.applySession(session("b"));

    await expect(fetchThrough(get("/api/todos"), new TypeError("Failed to fetch"))).rejects.toThrow();
  });
});

describe("wiping on every change of user", () => {
  beforeEach(async () => {
    await apiCache.applySession(session("a"));
    await fetchThrough(get("/api/todos"), json({ todos: ["a's task"] }, { user: "a" }));
  });

  it("a different user: only the new user's cache is left, holding their session", async () => {
    await apiCache.applySession(session("b"));

    expect(caches.apiCacheNames()).toEqual(["api-b"]);
    expect(await storedUrls("b")).toEqual([`${ORIGIN}/api/auth/session`]);
    expect(await storedCurrentUser()).toBe("b");
  });

  it("a signed-out message: no api-* cache and no current user", async () => {
    await apiCache.applySession(signedOut);

    expect(caches.apiCacheNames()).toEqual([]);
    expect(await storedCurrentUser()).toBeNull();
  });

  it("a session check that comes back signed out: no api-* cache", async () => {
    await fetchThrough(get("/api/auth/session"), json(signedOut));

    expect(caches.apiCacheNames()).toEqual([]);
    expect(await storedCurrentUser()).toBeNull();
  });

  it("a session check reached through an encoded path that comes back signed out: no api-* cache", async () => {
    await fetchThrough(get("/api/auth/%73ession"), json(signedOut));

    expect(caches.apiCacheNames()).toEqual([]);
    expect(await storedCurrentUser()).toBeNull();
  });

  it("a response naming another user (a page from an older build sends no message): switches to them, and stores it only in their cache", async () => {
    await fetchThrough(get("/api/todos"), json({ todos: ["b's task"] }, { user: "b" }));

    expect(caches.apiCacheNames()).toEqual(["api-b"]);
    expect(await storedUrls("b")).toEqual([`${ORIGIN}/api/todos`]);
    expect(await storedCurrentUser()).toBe("b");
  });

  it("a response with no session that isn't a 200 or 401 (a proxy's 502): changes nothing", async () => {
    await fetchThrough(get("/api/todos"), json({ message: "Bad gateway" }, { status: 502 }));

    expect(caches.apiCacheNames()).toEqual(["api-a"]);
    expect(await storedCurrentUser()).toBe("a");
  });

  it("a session check naming another user: switches to them, with only their session stored", async () => {
    await fetchThrough(get("/api/auth/session"), json(session("b"), { user: "b" }));

    expect(caches.apiCacheNames()).toEqual(["api-b"]);
    expect(await storedUrls("b")).toEqual([`${ORIGIN}/api/auth/session`]);
    expect(await storedCurrentUser()).toBe("b");
  });

  it("a 401: no api-* cache and no current user", async () => {
    await fetchThrough(get("/api/buckets"), json({ message: "Unauthorized" }, { status: 401 }));

    expect(caches.apiCacheNames()).toEqual([]);
    expect(await storedCurrentUser()).toBeNull();
  });

  it("the same user keeps the cache, and the session entry's age", async () => {
    now = T0 + 60_000;
    await apiCache.applySession(session("a"));

    expect(await storedUrls("a")).toEqual([`${ORIGIN}/api/auth/session`, `${ORIGIN}/api/todos`]);
    const stored = await (await caches.open("api-a")).match(`${ORIGIN}/api/auth/session`);
    expect(stored?.headers.get(STORED_AT_HEADER)).toBe(new Date(T0).toISOString());
  });

  it("ignores a message that isn't a session", async () => {
    await apiCache.applySession({ authenticated: true, user: null });
    await apiCache.applySession("nonsense");

    expect(caches.apiCacheNames()).toEqual(["api-a"]);
    expect(await storedCurrentUser()).toBe("a");
  });
});

describe("a restarted worker", () => {
  it("reads the current user back from sw-meta, and answers from their cache", async () => {
    await apiCache.applySession(session("a"));
    await fetchThrough(get("/api/todos"), json({ todos: ["a's task"] }, { user: "a" }));

    apiCache = createApiCache({ caches, fetch: network.fetch, origin: ORIGIN, now: () => now, timeoutMs: 50 });
    const response = await fetchThrough(get("/api/todos"), new TypeError("Failed to fetch"));

    expect(await response.json()).toEqual({ todos: ["a's task"] });
  });
});

describe("expiry", () => {
  it("doesn't answer with a response stored while the clock was ahead", async () => {
    await apiCache.applySession(session("a"));
    now = T0 + 60_000;
    await fetchThrough(get("/api/todos"), json({ todos: [] }, { user: "a" }));

    now = T0;
    await expect(fetchThrough(get("/api/todos"), new TypeError("Failed to fetch"))).rejects.toThrow();
    expect(await storedUrls("a")).not.toContain(`${ORIGIN}/api/todos`);
  });

  it("prunes entries 24 hours old from every user cache, and keeps newer ones", async () => {
    await apiCache.applySession(session("a"));
    now = T0 + MAX_AGE_MS - 1000;
    await fetchThrough(get("/api/todos"), json({ todos: [] }, { user: "a" }));

    now = T0 + MAX_AGE_MS;
    await apiCache.pruneExpired();

    expect(await storedUrls("a")).toEqual([`${ORIGIN}/api/todos`]);
  });
});
