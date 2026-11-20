import type { CacheLike, CacheStorageLike } from "../../src/sw/apiCache";

function keyOf(request: RequestInfo | URL): string {
  return typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
}

/**
 * An in-memory `Cache`: entries keyed by URL, matched by URL alone (as with
 * `ignoreVary`). `match` hands out a copy, as the real one does.
 */
export class FakeCache implements CacheLike {
  readonly entries = new Map<string, Response>();

  match(request: RequestInfo | URL): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(keyOf(request))?.clone());
  }

  put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(keyOf(request), response);
    return Promise.resolve();
  }

  delete(request: RequestInfo | URL): Promise<boolean> {
    return Promise.resolve(this.entries.delete(keyOf(request)));
  }

  keys(): Promise<readonly Request[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => new Request(url)));
  }
}

/** An in-memory `CacheStorage`. `open` creates a cache, as the real one does. */
export class FakeCacheStorage implements CacheStorageLike {
  readonly caches = new Map<string, FakeCache>();

  open(name: string): Promise<FakeCache> {
    let cache = this.caches.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.caches.set(name, cache);
    }
    return Promise.resolve(cache);
  }

  has(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.has(name));
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.caches.keys()]);
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.delete(name));
  }

  /** The names of the per-user caches. */
  apiCacheNames(): string[] {
    return [...this.caches.keys()].filter((name) => name.startsWith("api-"));
  }
}

/** The current user recorded in `sw-meta`, which a restarted worker reads back; `null` if none. */
export async function currentUserIn(caches: FakeCacheStorage, origin: string): Promise<string | null> {
  const entry = caches.caches.get("sw-meta")?.entries.get(new URL("/sw-meta/current-user", origin).href);
  const value = (await entry?.clone().json()) as { userId?: string } | undefined;
  return value?.userId ?? null;
}
