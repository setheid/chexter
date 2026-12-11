import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { MeResponse } from "@todo-app/shared";
import {
  STORE_SEARCH_LIMIT,
  type FindStoresResponse,
  type KrogerStore,
  type KrogerStoreResponse,
  type SavedKrogerStoreResponse,
} from "@todo-app/shared/kroger";
import { KROGER_CHAINS } from "@todo-app/shared/kroger-vocabulary";
import type { Profile } from "@todo-app/shared/profile";

import { buildApp } from "../src/app";
import { profilesCollection } from "../src/db/collections";
import { withKrogerCache } from "../src/lib/adapters/kroger/cache";
import { FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { getProfile, setKrogerLocationId } from "../src/modules/profile/service";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * A chain whose cart isn't Kroger's, read from the table so this test holds
 * no Kroger string of its own.
 */
const OTHER_CART_CHAIN = Object.entries(KROGER_CHAINS).find(([, chain]) => !chain.krogerCart)![0];

/** An invented store of that chain, near the fake's ZIPs, that the fake's other calls know too. */
const OTHER_CART_STORE: KrogerStore = {
  locationId: "00000009",
  chain: OTHER_CART_CHAIN,
  name: "Example Other Cart Store",
  address: { addressLine1: "900 Example St", city: "Exampleton", state: "OH", zipCode: "00001" },
  timezone: "America/New_York",
  pickup: true,
};

/** The fake, plus one store of a chain the routes must leave out. */
class FakeWithOtherChain extends FakeKrogerClient {
  override async findStores(query: { zip: string; limit?: number }, signal?: AbortSignal) {
    const stores = await super.findStores(query, signal);
    return stores.length > 0 ? [{ ...OTHER_CART_STORE, address: { ...OTHER_CART_STORE.address } }, ...stores] : stores;
  }

  override async getStore(locationId: string, signal?: AbortSignal) {
    if (locationId === OTHER_CART_STORE.locationId) {
      this.calls.push({ method: "getStore", locationId });
      return { ...OTHER_CART_STORE, address: { ...OTHER_CART_STORE.address } };
    }
    return super.getStore(locationId, signal);
  }
}

const NEW_YORK = FAKE_STORES.find((store) => store.timezone === "America/New_York")!;
const NO_ZONE = FAKE_STORES.find((store) => store.timezone === null)!;

let app: FastifyInstance;
let fake: FakeWithOtherChain;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  fake = new FakeWithOtherChain();
  app = await startTestServer({ kroger: fake });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  fake.calls.length = 0;
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

/** Each test's requests from their own address, so per-address limits elsewhere never interfere. */
function as(user: TestUserSession) {
  const { cookies } = user;
  const remoteAddress = `10.20.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => app.inject({ method: "GET", url, cookies, remoteAddress }),
    put: (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "PUT", url, headers: originHeaders, cookies, payload, remoteAddress }),
    patch: (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload, remoteAddress }),
    delete: (url: string) => app.inject({ method: "DELETE", url, headers: originHeaders, cookies, remoteAddress }),
  };
}

describe("GET /api/kroger/stores", () => {
  it("needs a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/kroger/stores?zip=00001" })).statusCode).toBe(401);
  });

  it("refuses a ZIP that isn't five digits, without asking Kroger", async () => {
    for (const query of ["zip=1234", "zip=123456", "zip=abcde", "zip=00001-1234", "", "zip=00001&zip=00002"]) {
      const response = await as(alice).get(`/api/kroger/stores?${query}`);
      expect(response.statusCode, query).toBe(400);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect((await as(alice).get("/api/kroger/stores?zip=1234")).json()).toMatchObject({
      issues: [{ path: "zip", message: "Enter a 5-digit ZIP code" }],
    });
    expect(fake.calls).toEqual([]);
  });

  it("returns the fake's stores verbatim, in its order, each saying whether it can be chosen", async () => {
    const response = await as(alice).get("/api/kroger/stores?zip=00001");

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { stores } = response.json<FindStoresResponse>();
    // The fake lists the other chain's store first; it's left out, and the rest keep their order.
    const expected = await new FakeKrogerClient().findStores({ zip: "00001" });
    expect(stores.map(({ selectable: _s, reason: _r, ...store }) => store)).toEqual(expected);
    expect(stores.map((store) => [store.locationId, store.selectable, store.reason])).toEqual([
      ["00000001", true, null],
      ["00000002", true, null],
      [NO_ZONE.locationId, false, "Kroger doesn't list this store's time zone, so its sale dates can't be shown"],
    ]);
    expect(fake.calls).toEqual([{ method: "findStores", zip: "00001" }]);
  });

  it("answers an empty list where Kroger has no stores", async () => {
    const response = await as(alice).get("/api/kroger/stores?zip=99999");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ stores: [] });
  });

  it("answers 503 when the Locations budget is spent, or Kroger is down", async () => {
    fake.failNext({ kind: "budget" });
    const budget = await as(alice).get("/api/kroger/stores?zip=00001");
    expect(budget.statusCode).toBe(503);
    expect(budget.json()).toEqual({ message: "Store search is busy; try again later" });
    expect(budget.headers["cache-control"]).toBe("no-store");

    fake.failNext({ kind: "rateLimited", retryAfterMs: 2500 });
    const limited = await as(alice).get("/api/kroger/stores?zip=00001");
    expect(limited.statusCode).toBe(503);
    expect(limited.headers["retry-after"]).toBe("3");

    fake.failNext({ kind: "unavailable" });
    expect((await as(alice).get("/api/kroger/stores?zip=00001")).statusCode).toBe(503);
  });

  it("answers 502 when Kroger refuses the request, without suggesting a retry", async () => {
    fake.failNext({ kind: "badRequest" });
    const refused = await as(alice).get("/api/kroger/stores?zip=00001");
    expect(refused.statusCode).toBe(502);
    expect(refused.json()).toEqual({ message: "Kroger couldn't answer that request" });
  });

  it("asks Kroger for more stores than it shows, so dropped records don't leave the list short", async () => {
    const spy = vi.spyOn(fake, "findStores");
    try {
      const ids = Array.from({ length: STORE_SEARCH_LIMIT + 2 }, (_, i) => String(i + 10).padStart(8, "0"));
      spy.mockResolvedValueOnce([
        ...ids.slice(0, 5).map((locationId) => ({ ...OTHER_CART_STORE, locationId })),
        ...ids.map((locationId) => ({ ...NEW_YORK, address: { ...NEW_YORK.address }, locationId })),
      ]);

      const response = await as(alice).get("/api/kroger/stores?zip=00001");

      expect(response.statusCode).toBe(200);
      expect(spy.mock.calls[0]?.[0].limit).toBeGreaterThan(STORE_SEARCH_LIMIT);
      const { stores } = response.json<FindStoresResponse>();
      expect(stores.map((store) => store.locationId)).toEqual(ids.slice(0, STORE_SEARCH_LIMIT));
    } finally {
      spy.mockRestore();
    }
  });

  it("allows 20 searches a day per user", async () => {
    for (let i = 0; i < 20; i++) {
      expect((await as(alice).get("/api/kroger/stores?zip=00001")).statusCode).toBe(200);
    }
    const refused = await as(alice).get("/api/kroger/stores?zip=00001");
    expect(refused.statusCode).toBe(429);
    expect(refused.headers["cache-control"]).toBe("no-store");
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(23 * 60 * 60);
    // Counted per user, not per address: Bob still has his.
    expect((await as(bob).get("/api/kroger/stores?zip=00001")).statusCode).toBe(200);
  });
});

describe("GET /api/kroger/store", () => {
  it("returns the user's chosen store as Kroger has it", async () => {
    await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    const response = await as(alice).get("/api/kroger/store");

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json<SavedKrogerStoreResponse>()).toEqual({
      locationId: NEW_YORK.locationId,
      store: await new FakeKrogerClient().getStore(NEW_YORK.locationId),
    });
  });

  it("tells no store chosen, which never reaches Kroger, from a store Kroger stopped listing", async () => {
    const none = await as(alice).get("/api/kroger/store");
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ locationId: null, store: null });
    expect(none.headers["cache-control"]).toBe("no-store");
    expect(fake.calls).toEqual([]);

    await setKrogerLocationId(alice.userId, "00000099");
    const gone = await as(alice).get("/api/kroger/store");
    expect(gone.statusCode).toBe(200);
    expect(gone.json()).toEqual({ locationId: "00000099", store: null });
  });

  it("looks up no store by id: only the user's own", async () => {
    expect((await as(alice).get(`/api/kroger/stores/${NEW_YORK.locationId}`)).statusCode).toBe(404);
    expect(fake.calls).toEqual([]);
  });

  it("answers 503 when Kroger can't be reached", async () => {
    await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    fake.failNext({ kind: "unavailable" });
    expect((await as(alice).get("/api/kroger/store")).statusCode).toBe(503);
  });

  it("allows 10 a minute per user", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await as(alice).get("/api/kroger/store")).statusCode).toBe(200);
    }
    const refused = await as(alice).get("/api/kroger/store");
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeLessThanOrEqual(60);
    expect((await as(bob).get("/api/kroger/store")).statusCode).toBe(200);
  });
});

describe("PUT and DELETE /api/kroger/store", () => {
  it("saves the chosen store's id on the profile, and nothing else about it; DELETE clears it", async () => {
    const response = await as(alice).put("/api/kroger/store", { locationId: "00000001" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json<KrogerStoreResponse>().store).toEqual(await new FakeKrogerClient().getStore("00000001"));
    expect((await as(alice).get("/api/profile")).json<Profile>().krogerLocationId).toBe("00000001");
    const stored = await profilesCollection().findOne({ userId: alice.userId });
    expect(Object.keys(stored!).sort()).toEqual(["_id", "createdAt", "krogerLocationId", "userId"]);

    // Changing it replaces it.
    expect((await as(alice).put("/api/kroger/store", { locationId: "00000002" })).statusCode).toBe(200);
    expect((await as(alice).get("/api/profile")).json<Profile>().krogerLocationId).toBe("00000002");

    const cleared = await as(alice).delete("/api/kroger/store");
    expect(cleared.statusCode).toBe(204);
    expect(cleared.headers["cache-control"]).toBe("no-store");
    expect((await as(alice).get("/api/profile")).json<Profile>().krogerLocationId).toBeNull();
  });

  it("keeps the user's other preferences, and leaves updatedAt alone", async () => {
    const saved = (await as(alice).patch("/api/profile", { servingsDefault: 3 })).json<Profile>();
    await as(alice).put("/api/kroger/store", { locationId: "00000001" });

    expect((await as(alice).get("/api/profile")).json<Profile>()).toEqual({ ...saved, krogerLocationId: "00000001" });
  });

  it("creates no profile to clear a store that was never chosen", async () => {
    expect((await as(alice).delete("/api/kroger/store")).statusCode).toBe(204);
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("refuses an id that isn't one, an unknown store, and a store that can't be chosen", async () => {
    const malformed = await as(alice).put("/api/kroger/store", { locationId: "0000000A" });
    expect(malformed.statusCode).toBe(400);

    const unknown = await as(alice).put("/api/kroger/store", { locationId: "00000099" });
    expect(unknown.statusCode).toBe(404);

    const noZone = await as(alice).put("/api/kroger/store", { locationId: NO_ZONE.locationId });
    expect(noZone.statusCode).toBe(400);
    expect(noZone.json()).toEqual({
      message: "Kroger doesn't list this store's time zone, so its sale dates can't be shown",
    });

    const otherCart = await as(alice).put("/api/kroger/store", { locationId: OTHER_CART_STORE.locationId });
    expect(otherCart.statusCode).toBe(400);
    expect(otherCart.json()).toEqual({ message: "This store's chain doesn't use Kroger's cart" });

    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("checks the id with Kroger through the cache, so choosing from a search costs no call", async () => {
    const counted = new FakeKrogerClient();
    const cachedApp = buildApp({ kroger: withKrogerCache(counted) });
    try {
      await cachedApp.ready();
      const user = await createUserSession(cachedApp);
      const send = (method: "GET" | "PUT", url: string, payload?: object) =>
        cachedApp.inject({ method, url, cookies: user.cookies, headers: originHeaders, payload });

      expect((await send("GET", "/api/kroger/stores?zip=00001")).statusCode).toBe(200);
      expect((await send("PUT", "/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
      expect((await send("GET", "/api/kroger/store")).statusCode).toBe(200);
      expect(counted.calls).toEqual([{ method: "findStores", zip: "00001" }]);
    } finally {
      await cachedApp.close();
    }
  });

  it("allows 20 saves a day per user", async () => {
    for (let i = 0; i < 20; i++) {
      expect((await as(alice).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    }
    const refused = await as(alice).put("/api/kroger/store", { locationId: "00000001" });
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(23 * 60 * 60);
    expect((await as(bob).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
  });

  it("is written only through these routes: PATCH /api/profile refuses it", async () => {
    const response = await as(alice).patch("/api/profile", { krogerLocationId: "00000001" });
    expect(response.statusCode).toBe(400);
    expect(await profilesCollection().countDocuments()).toBe(0);
  });

  it("reads a stored id that isn't one as no store", async () => {
    await profilesCollection().insertOne({ userId: alice.userId, krogerLocationId: "x", createdAt: new Date() });
    const skipped: string[] = [];

    const profile = await getProfile(alice.userId, ({ kind }) => skipped.push(kind));

    expect(profile.krogerLocationId).toBeNull();
    expect(skipped).toEqual(["profile krogerLocationId"]);
  });
});

describe("KROGER_MODE", () => {
  it("names the Kroger feature on in the session while a client is set", async () => {
    const response = await as(alice).get("/api/auth/session");
    expect(response.json<MeResponse>()).toMatchObject({
      authenticated: true,
      features: { kroger: true, llm: false, receiptPhotos: false },
    });
  });

  it("off: every Kroger route is a 404, and the session says the feature is off", async () => {
    const off = buildApp({ kroger: null });
    try {
      await off.ready();
      const user = await createUserSession(off);
      const send = (method: "GET" | "PUT" | "DELETE", url: string, payload?: object) =>
        off.inject({ method, url, cookies: user.cookies, headers: originHeaders, payload });

      expect((await send("GET", "/api/kroger/stores?zip=00001")).statusCode).toBe(404);
      expect((await send("GET", "/api/kroger/store")).statusCode).toBe(404);
      expect((await send("PUT", "/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(404);
      expect((await send("DELETE", "/api/kroger/store")).statusCode).toBe(404);
      expect((await send("GET", "/api/auth/session")).json<MeResponse>()).toMatchObject({
        authenticated: true,
        features: { kroger: false, llm: false, receiptPhotos: false },
      });
    } finally {
      await off.close();
    }
  });
});

describe("request logs", () => {
  /** Each log line, parsed, without the fields that carry clocks and counters. */
  function logLines(lines: string[]): string[] {
    return lines.map((line) => {
      const {
        time: _time,
        responseTime: _responseTime,
        pid: _pid,
        hostname: _hostname,
        ...rest
      } = JSON.parse(line) as Record<string, unknown>;
      return JSON.stringify(rest);
    });
  }

  it("never carry the ZIP or the store id, only the route patterns", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logFake = new FakeKrogerClient();
    const logged = buildApp({ kroger: logFake, logger: { level: "trace", stream } });
    try {
      await logged.ready();
      const user = await createUserSession(logged);
      const send = (method: "GET" | "PUT", url: string, payload?: object) =>
        logged.inject({ method, url, cookies: user.cookies, headers: originHeaders, payload });

      expect((await send("GET", "/api/kroger/stores?zip=00004")).statusCode).toBe(200);
      expect((await send("PUT", "/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
      expect((await send("GET", "/api/kroger/store")).statusCode).toBe(200);
      logFake.failNext({ kind: "unavailable" });
      expect((await send("GET", "/api/kroger/store")).statusCode).toBe(503);
      expect((await send("PUT", "/api/kroger/store", { locationId: "00000098" })).statusCode).toBe(404);
      expect((await send("PUT", "/api/kroger/store", { locationId: "00000003" })).statusCode).toBe(400);
      // A body that isn't JSON goes through the app's error handler, which logs only the error's code here.
      const malformed = await logged.inject({
        method: "PUT",
        url: "/api/kroger/store",
        cookies: user.cookies,
        headers: { ...originHeaders, "content-type": "application/json" },
        payload: '{"locationId": u00000004}',
      });
      expect(malformed.statusCode).toBe(400);
      // An error that isn't Kroger's goes through the app's error handler.
      logFake.getStore = () => Promise.reject(new Error("boom"));
      expect((await send("GET", "/api/kroger/store")).statusCode).toBe(500);

      const output = logLines(lines).join("\n");
      expect(output).toContain('"url":"/api/kroger/stores"');
      expect(output).toContain('"url":"/api/kroger/store"');
      expect(output).toContain("Kroger store lookup failed");
      expect(output).toContain("boom");
      expect(output).toContain('"errCode":"FST_ERR_CTP_INVALID_JSON_BODY"');
      for (const secret of ["00004", "00000001", "00000003", "00000004", "00000098", "zip="]) {
        expect(output).not.toContain(secret);
      }
    } finally {
      await logged.close();
    }
  });
});
