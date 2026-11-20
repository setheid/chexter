/**
 * The service worker's per-user API cache (Phase 3 T4). Plain functions over
 * an injected `caches` and `fetch`, so test/sw/apiCache.test.ts drives them
 * without a worker. src/sw.ts wires them to the worker's events.
 *
 * The rules, so no ordering of requests and messages can put one user's data
 * where another can read it:
 *
 * - Each user's responses go in their own cache, `api-<userId>`, and a
 *   response goes only in the cache of the user the server says it was for
 *   (`SESSION_USER_HEADER`). The worker can't read the httpOnly cookie, but
 *   the response names the session it ran with, so this holds whatever the
 *   page has or hasn't told the worker.
 * - The worker has one current user, the only one whose cache it reads or
 *   writes. Every change of it (a different user, a sign-out, a 401) deletes
 *   every `api-*` cache. It changes on the page's `SESSION` messages, sent on
 *   every sign-in and sign-out, and on a response naming someone else (or no
 *   one). It is kept in memory and in the `sw-meta` cache, since browsers
 *   stop idle workers.
 * - A response changes nothing if the current user changed while it was out.
 *   Every change of the current user and the caches runs one at a time
 *   (`exclusive`), so a wipe can't land between that check and the write.
 * - Only GETs under /api are cached, never /api/auth/* (except the session
 *   check) or /api/invites.
 * - Network first. The cache answers only when the network fails or takes
 *   over 5 seconds, and only with an entry under 24 hours old.
 *
 * Kept free of worker-only types, so the app's test program can type-check it.
 */

import { SESSION_USER_HEADER } from "@todo-app/shared/session-header";

/** Every per-user cache's name starts with this; the rest is the user's id. */
export const API_CACHE_PREFIX = "api-";

/** Holds the one entry naming the current user. */
export const META_CACHE = "sw-meta";

/** How old a stored response can be and still answer for the network. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** How long a request waits for the network before a stored response answers it. */
export const NETWORK_TIMEOUT_MS = 5000;

/** On a stored response: when it came from the network (ISO 8601). */
export const STORED_AT_HEADER = "x-sw-stored-at";

/** On a response the cache answered with: when it came from the network (ISO 8601). T6 reads it. */
export const CACHED_AT_HEADER = "x-sw-cached-at";

/** The one /api/auth route that is cached, so an offline start knows who is signed in. */
export const SESSION_PATH = "/api/auth/session";

/** The parts of a `Cache` this module uses. */
export type CacheLike = Pick<Cache, "match" | "put" | "delete" | "keys">;

/** The parts of a `CacheStorage` (`self.caches`) this module uses. */
export type CacheStorageLike = {
  open(name: string): Promise<CacheLike>;
  has(name: string): Promise<boolean>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
};

export type ApiCacheDeps = {
  caches: CacheStorageLike;
  fetch: (request: Request) => Promise<Response>;
  /** The app's origin (`self.location.origin`): only its requests are cached. */
  origin: string;
  /** For tests. */
  now?: () => number;
  /** For tests. */
  timeoutMs?: number;
};

export function apiCacheName(userId: string): string {
  return `${API_CACHE_PREFIX}${userId}`;
}

/**
 * Whether the worker handles this request at all. Anything else goes
 * straight to the network and is never stored: non-GETs, other origins,
 * page loads, and the auth and invite routes, whose responses carry the
 * session or signup links. The path is compared decoded, because the server
 * decodes it (`/api/%69nvites` is the invite list). The server also marks
 * those routes `no-store`, which `handle` honors as a second line.
 */
export function isCacheableApiRequest(request: Pick<Request, "method" | "mode" | "url">, origin: string): boolean {
  if (request.method !== "GET" || request.mode === "navigate") {
    return false;
  }
  const url = new URL(request.url);
  if (url.origin !== origin) {
    return false;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  if (!path.startsWith("/api/")) {
    return false;
  }
  if (path === "/api/auth" || path.startsWith("/api/auth/")) {
    return path === SESSION_PATH;
  }
  return !path.startsWith("/api/invites");
}

/** What a session (a `MeResponse`) says about who is signed in; `undefined` if it isn't one. */
function readSession(value: unknown): { userId: string | null } | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const session = value as { authenticated?: unknown; user?: unknown };
  if (session.authenticated === false) {
    return { userId: null };
  }
  const id = (session.user as { id?: unknown } | null | undefined)?.id;
  return session.authenticated === true && typeof id === "string" && id !== "" ? { userId: id } : undefined;
}

function hasNoStore(response: Response): boolean {
  return /(^|,)\s*no-store\s*(,|$)/i.test(response.headers.get("cache-control") ?? "");
}

/**
 * Who the current user was when a request started: `userId`, and the
 * `epoch` (how many times the current user had changed) that tells whether it
 * changed since.
 */
type Snapshot = { readonly userId: string | null; readonly epoch: number };

export function createApiCache(deps: ApiCacheDeps) {
  const { caches } = deps;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? NETWORK_TIMEOUT_MS;
  const currentUserKey = new URL("/sw-meta/current-user", deps.origin).href;
  const sessionKey = new URL(SESSION_PATH, deps.origin).href;

  let queue: Promise<unknown> = Promise.resolve();
  /** Runs `task` after every task queued before it, so cache changes never interleave. */
  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  /**
   * The current user, in memory, replaced (never changed in place) on every
   * change. `sw-meta` holds a copy, read back once when the worker starts
   * (`loaded`, the first task queued).
   */
  let current: Snapshot = { userId: null, epoch: 0 };

  async function readCurrentUser(): Promise<string | null> {
    // `open` would create the cache: a signed-out browser has none.
    if (!(await caches.has(META_CACHE))) {
      return null;
    }
    const entry = await (await caches.open(META_CACHE)).match(currentUserKey);
    const value = (await entry?.json().catch(() => null)) as { userId?: unknown } | null | undefined;
    return typeof value?.userId === "string" ? value.userId : null;
  }

  // If it can't be read, there is no current user: nothing is served until
  // the page or a response names one.
  const loaded = exclusive(async () => {
    current = { userId: await readCurrentUser(), epoch: current.epoch };
  }).catch(() => undefined);

  /**
   * Forgets the current user, then deletes every per-user cache. In that
   * order: if a delete fails, there is no current user, so nothing more is
   * stored or served until one is named again. Call inside `exclusive`.
   */
  async function wipe(): Promise<void> {
    current = { userId: null, epoch: current.epoch + 1 };
    await caches.delete(META_CACHE);
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(API_CACHE_PREFIX)).map((name) => caches.delete(name)));
  }

  /** Wipes, then makes `userId` the current user. Call inside `exclusive`. */
  async function switchUser(userId: string): Promise<void> {
    await wipe();
    await (
      await caches.open(META_CACHE)
    ).put(
      currentUserKey,
      new Response(JSON.stringify({ userId }), { headers: { "content-type": "application/json" } }),
    );
    current = { userId, epoch: current.epoch + 1 };
  }

  /** Stores `body` as the response to `url`, with the time it was stored. Call inside `exclusive`. */
  async function store(
    userId: string,
    url: string,
    init: { status: number; statusText?: string; headers: HeadersInit },
    body: BodyInit,
  ): Promise<void> {
    const headers = new Headers(init.headers);
    headers.set(STORED_AT_HEADER, new Date(now()).toISOString());
    const copy = new Response(body, { status: init.status, statusText: init.statusText, headers });
    await (await caches.open(apiCacheName(userId))).put(url, copy);
  }

  function storeSession(userId: string, session: unknown): Promise<void> {
    return store(
      userId,
      sessionKey,
      {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "private, no-cache",
        },
      },
      JSON.stringify(session),
    );
  }

  /**
   * Whether a stored response is too old to use. One with no readable time
   * counts as too old, and so does one stored "in the future" (the clock was
   * ahead then), so no entry outlives 24 hours whatever the clock did.
   */
  function isExpired(entry: Response): boolean {
    const age = now() - Date.parse(entry.headers.get(STORED_AT_HEADER) ?? "");
    return !(age >= 0 && age < MAX_AGE_MS);
  }

  /**
   * A `SESSION` message from the page: who is signed in now. Signed out
   * wipes. A different user (or one after none) wipes, becomes the current
   * user, and has this session stored as their cached session check, so an
   * offline start knows who is signed in even if the last network session
   * check came before a sign-in. The same user changes nothing, except
   * storing the session if none is stored: refreshing it would also refresh
   * its age, and the page sends the same session after an offline start that
   * the cache answered, which would keep it from ever expiring. A network
   * session check refreshes it anyway (`record`). Anything else is ignored.
   */
  function applySession(message: unknown): Promise<void> {
    // Queued after `loaded`, so `current` is what sw-meta held.
    return exclusive(async () => {
      const session = readSession(message);
      if (!session) {
        return;
      }
      if (session.userId === null) {
        await wipe();
        return;
      }
      if (current.userId !== session.userId) {
        await switchUser(session.userId);
        await storeSession(session.userId, message);
        return;
      }
      if (!(await (await caches.open(apiCacheName(session.userId))).match(sessionKey))) {
        await storeSession(session.userId, message);
      }
    });
  }

  /**
   * What a network response means for the cache. The server names the
   * session's user on every response that had one (`SESSION_USER_HEADER`),
   * so the response itself says whose it is, whatever the page has told the
   * worker (a page from an older build tells it nothing):
   *
   * - Nothing at all if the current user changed while the request was out: a
   *   late answer can't undo a sign-out or a switch.
   * - Named a user other than the current one (or none): switch to them.
   * - Named no one, as a 401 or a 200 (a signed-out session check): the
   *   session is gone, wipe. Other statuses without the header (a proxy's
   *   502) say nothing about the session and change nothing.
   * - A 200 that isn't `no-store` is then stored in the named user's cache.
   *
   * The body is read before taking the queue, so a slow or stalled body holds
   * up only this request, never the others or the page's messages.
   */
  async function record(request: Request, response: Response, start: Snapshot): Promise<void> {
    const sessionUser = response.headers.get(SESSION_USER_HEADER) || null;
    const storable = sessionUser !== null && response.status === 200 && !hasNoStore(response);
    const body = storable ? await response.arrayBuffer() : null;
    await exclusive(async () => {
      if (current.epoch !== start.epoch) {
        return;
      }
      if (sessionUser === null) {
        if (response.status === 401 || response.status === 200) {
          await wipe();
        }
        return;
      }
      if (sessionUser !== current.userId) {
        await switchUser(sessionUser);
      }
      if (body) {
        await store(sessionUser, request.url, response, body);
      }
    });
  }

  /**
   * A stored answer for `request` from the current user's cache, marked with
   * when it was fetched; `null` if there is none under 24 hours old, or the
   * current user changed since `start`. An expired entry is deleted.
   */
  function readStored(request: Request, start: Snapshot): Promise<Response | null> {
    return exclusive(async () => {
      if (current.epoch !== start.epoch || start.userId === null) {
        return null;
      }
      const cache = await caches.open(apiCacheName(start.userId));
      // The cache is already one user's, so the response's Vary: Cookie can't match anything useful.
      const entry = await cache.match(request.url, { ignoreVary: true });
      if (!entry) {
        return null;
      }
      if (isExpired(entry)) {
        await cache.delete(request.url, { ignoreVary: true });
        return null;
      }
      const headers = new Headers(entry.headers);
      headers.set(CACHED_AT_HEADER, entry.headers.get(STORED_AT_HEADER) ?? "");
      return new Response(await entry.arrayBuffer(), { status: entry.status, statusText: entry.statusText, headers });
    });
  }

  /**
   * Answers a request `isCacheableApiRequest` accepted. Network first: the
   * network's answer goes to the page and, in the background (`waitUntil`),
   * to `record`. With a current user, if the network fails, or hasn't
   * answered in 5 seconds, a stored response under 24 hours old answers
   * instead. With none, a failure goes through to the page, and a slow
   * request keeps waiting for the network.
   */
  async function handle(request: Request, waitUntil: (promise: Promise<unknown>) => void): Promise<Response> {
    await loaded;
    const start = current;

    const network = deps.fetch(request);
    // Registered first, so the copy is taken before the page reads the body.
    waitUntil(
      network.then(
        (response) => record(request, response.clone(), start),
        () => undefined,
      ),
    );
    if (start.userId === null) {
      return network;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const first = await Promise.race([
      network.then(
        (response) => ({ response }),
        (error: unknown) => ({ error }),
      ),
      timedOut,
    ]);
    clearTimeout(timer);
    if (first !== "timeout" && "response" in first) {
      return first.response;
    }

    const stored = await readStored(request, start);
    if (stored) {
      return stored;
    }
    if (first === "timeout") {
      return network;
    }
    throw first.error;
  }

  /** Deletes every stored response over 24 hours old (on `activate`). */
  function pruneExpired(): Promise<void> {
    return exclusive(async () => {
      const names = (await caches.keys()).filter((name) => name.startsWith(API_CACHE_PREFIX));
      for (const name of names) {
        const cache = await caches.open(name);
        for (const key of await cache.keys()) {
          const entry = await cache.match(key, { ignoreVary: true });
          if (!entry || isExpired(entry)) {
            await cache.delete(key, { ignoreVary: true });
          }
        }
      }
    });
  }

  return { applySession, handle, pruneExpired };
}

export type ApiCache = ReturnType<typeof createApiCache>;
