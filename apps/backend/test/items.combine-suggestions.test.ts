import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MeResponse } from "@todo-app/shared";
import {
  COMBINE_ITEMS_MAX,
  COMBINE_SUGGESTIONS_MAX,
  type CombineSuggestion,
  type CombineSuggestionsResponse,
} from "@todo-app/shared/combine-suggestions";
import type { ListPurchaseItemsResponse } from "@todo-app/shared/purchases";

import { buildApp, type BuildAppOptions } from "../src/app";
import { itemSettingsCollection, llmUsageCollection, purchaseItemsCollection } from "../src/db/collections";
import { getDb } from "../src/db/mongo";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { utcMonth } from "../src/lib/adapters/llm/usage";
import { COMBINES_SYSTEM_PROMPT } from "../src/modules/items/combine-prompt";
import {
  checkCombinePairs,
  COMBINE_SUGGESTIONS_HOURLY_LIMIT,
  COMBINES_BUSY_MESSAGE,
  type CombineCheckRecords,
} from "../src/modules/items/combine-suggestions";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * Suggested combines (Phase 6 T7): `POST /api/items/combine-suggestions` on
 * the fake model. What it sends the model, how each pair is checked, what it
 * refuses, and that nothing is kept but the usage counter.
 */

const URL = "/api/items/combine-suggestions";

let app: FastifyInstance;
let llm: FakeLlmClient;
let alice: TestUserSession;

beforeAll(async () => {
  llm = new FakeLlmClient();
  app = await startTestServer({ llm });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  llm.calls.length = 0;
  llm.respond("combines", FAKE_COMBINES);
  alice = await createUserSession(app);
});

const FAKE_COMBINES = FAKE_RESPONDERS.combines!;

function ask(user: TestUserSession | null, instance: FastifyInstance = app) {
  return instance.inject({ method: "POST", url: URL, headers: originHeaders, cookies: user?.cookies });
}

async function suggested(user: TestUserSession = alice): Promise<CombineSuggestion[]> {
  const response = await ask(user);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<CombineSuggestionsResponse>().pairs;
}

async function bought(user: TestUserSession, ...names: string[]) {
  for (const name of names) {
    const response = await app.inject({
      method: "POST",
      url: "/api/purchases",
      headers: originHeaders,
      cookies: user.cookies,
      payload: { name },
    });
    expect(response.statusCode, response.body).toBe(201);
  }
}

function patchItem(user: TestUserSession, payload: Record<string, unknown>) {
  return app.inject({ method: "PATCH", url: "/api/items", headers: originHeaders, cookies: user.cookies, payload });
}

async function itemKeys(user: TestUserSession): Promise<string[]> {
  const response = await app.inject({ method: "GET", url: "/api/purchases", cookies: user.cookies });
  return response
    .json<ListPurchaseItemsResponse>()
    .items.map((item) => item.itemKey)
    .sort();
}

async function spendBudget(userId: ObjectId | null, costMicros = 3_000_000) {
  const now = new Date();
  await llmUsageCollection().insertOne({
    month: utcMonth(now),
    userId,
    calls: {},
    inputTokens: 0,
    outputTokens: 0,
    costMicros,
    createdAt: now,
    updatedAt: now,
  });
}

function combineCalls() {
  return llm.calls.filter((call) => call.kind === "combines");
}

/** The user turn's two lists: the items sent, and the pairs marked Not the same. */
function sentLists(index = -1): { items: { name: string; key: string; type: string | null }[]; notSame: unknown[] } {
  const call = combineCalls().at(index)!;
  const text = call.request.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  const [items, notSame] = text
    .split("\n")
    .filter((line) => line.startsWith("["))
    .map((line) => JSON.parse(line) as unknown[]);
  return { items: items as never, notSame };
}

/** Every collection's documents, but the usage counter's. */
async function storedDocuments(): Promise<Record<string, unknown[]>> {
  const collections = await getDb().collections();
  const entries = await Promise.all(
    collections
      .filter((collection) => collection.collectionName !== "llmUsage")
      .map(async (collection) => [collection.collectionName, await collection.find().toArray()] as const),
  );
  return Object.fromEntries(entries);
}

const CHICKEN = {
  from: "chix breast bnl",
  into: "chicken breast",
  fromName: "Chix breast bnls",
  intoName: "Chicken breast",
};
const EGGS = {
  from: "example farms brown egg",
  into: "brown egg",
  fromName: "Example Farms brown eggs",
  intoName: "Brown eggs",
};

describe("suggesting pairs", () => {
  it("answers the model's pairs, named as Purchase history names them, no-store", async () => {
    await bought(
      alice,
      "Chicken breast",
      "Chicken breast",
      "Chix breast bnls",
      "Brown eggs",
      "Example Farms brown eggs",
    );
    await bought(alice, "Milk", "Roma tomatoes", "Cherry tomatoes");

    const response = await ask(alice);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { pairs } = response.json<CombineSuggestionsResponse>();
    expect(pairs).toHaveLength(2);
    expect(pairs).toEqual(expect.arrayContaining([CHICKEN, EGGS]));
  });

  it("sends each item's name, key and type, the most bought first, to the extraction model", async () => {
    await bought(alice, "Milk", "Chicken breast", "Chicken breast", "Chix breast bnls");
    await patchItem(alice, { itemKey: "milk", store: "Costco" });
    await suggested();

    const [call] = combineCalls();
    expect(call.model).toBe("claude-haiku-5-5");
    expect(call.request).toMatchObject({ tier: "extraction", system: COMBINES_SYSTEM_PROMPT, effort: "low" });
    const { items, notSame } = sentLists();
    expect(items[0]).toEqual({ name: "Chicken breast", key: "chicken breast", type: "chicken" });
    expect(items.map((item) => item.key).sort()).toEqual(["chicken breast", "chix breast bnl", "milk"]);
    for (const item of items) expect(Object.keys(item).sort()).toEqual(["key", "name", "type"]);
    expect(notSame).toEqual([]);
    // Nothing else about the user: no store, no id, no dates.
    const text = JSON.stringify(call.request.content);
    expect(text).not.toContain("Costco");
    expect(text).not.toContain(alice.userId.toHexString());
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it(`sends at most ${COMBINE_ITEMS_MAX} items, leaving out the least bought`, async () => {
    const now = new Date();
    await purchaseItemsCollection().insertMany(
      Array.from({ length: COMBINE_ITEMS_MAX + 1 }, (_, index) => ({
        userId: alice.userId,
        itemKey: `item ${index}`,
        displayName: `Item ${index}`,
        totalPurchases: index + 1,
        seq: 1,
        computedAt: now,
      })),
    );
    await suggested();
    const { items } = sentLists();
    expect(items).toHaveLength(COMBINE_ITEMS_MAX);
    expect(items[0].key).toBe(`item ${COMBINE_ITEMS_MAX}`);
    expect(items.map((item) => item.key)).not.toContain("item 0");
  });

  it("asks nothing with fewer than two items", async () => {
    expect(await suggested()).toEqual([]);
    await bought(alice, "Milk", "Milk");
    expect(await suggested()).toEqual([]);
    expect(combineCalls()).toHaveLength(0);
  });

  it("meters the ask against the user, and stores nothing else", async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls");
    const before = await storedDocuments();
    expect(await suggested()).toEqual([CHICKEN]);
    expect(await storedDocuments()).toEqual(before);
    expect(await llmUsageCollection().findOne({ userId: alice.userId })).toMatchObject({ calls: { combines: 1 } });
  });
});

describe("each pair is checked", () => {
  it("drops pairs naming an item not in the history, one item twice, or a combined item", async () => {
    await bought(
      alice,
      "Chicken breast",
      "Chix breast bnls",
      "Brown eggs",
      "Example Farms brown eggs",
      "Milk",
      "Oat milk",
    );
    // A combine saved meanwhile, its purchases not moved yet.
    const now = new Date();
    await itemSettingsCollection().insertOne({
      userId: alice.userId,
      itemKey: "oat milk",
      mergeInto: "almond milk",
      createdAt: now,
      updatedAt: now,
    });
    llm.respond("combines", () => ({
      pairs: [
        { from: "chix breast bnl", into: "chicken thigh" },
        { from: "milk", into: "milk" },
        { from: "oat milk", into: "milk" },
        { from: "milk", into: "oat milk" },
        { from: "chix breast bnl", into: "chicken breast" },
        { from: "chicken breast", into: "brown egg" },
        { from: "example farms brown egg", into: "brown egg" },
      ],
    }));
    expect(await suggested()).toEqual([CHICKEN, EGGS]);
  });

  it("never suggests a pair marked Not the same again, on either item", async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls", "Brown eggs", "Example Farms brown eggs");
    expect(await suggested()).toHaveLength(2);

    expect(
      (await patchItem(alice, { itemKey: "chix breast bnl", distinctFrom: { add: "chicken breast" } })).statusCode,
    ).toBe(200);
    expect(
      (await patchItem(alice, { itemKey: "brown egg", distinctFrom: { add: "example farms brown egg" } })).statusCode,
    ).toBe(200);
    expect(await suggested()).toEqual([]);
    // The model is told, both ways the marks were saved.
    expect(sentLists().notSame).toEqual(
      expect.arrayContaining([
        ["chix breast bnl", "chicken breast"],
        ["brown egg", "example farms brown egg"],
      ]),
    );

    // A model that suggests them anyway is overruled.
    llm.respond("combines", () => ({
      pairs: [
        { from: "chix breast bnl", into: "chicken breast" },
        { from: "example farms brown egg", into: "brown egg" },
      ],
    }));
    expect(await suggested()).toEqual([]);

    // Taken back, the pair can come again.
    await patchItem(alice, { itemKey: "chix breast bnl", distinctFrom: { remove: "chicken breast" } });
    expect(await suggested()).toEqual([CHICKEN]);
  });

  it("sends a pair marked on both items once", async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls");
    await patchItem(alice, { itemKey: "chix breast bnl", distinctFrom: { add: "chicken breast" } });
    await patchItem(alice, { itemKey: "chicken breast", distinctFrom: { add: "chix breast bnl" } });
    await suggested();
    expect(sentLists().notSame).toHaveLength(1);
  });

  it("doesn't suggest folding in an item that others are combined into", async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls", "Example chicken breast");
    expect(
      (await patchItem(alice, { itemKey: "example chicken breast", mergeInto: "chix breast bnl" })).statusCode,
    ).toBe(200);
    llm.respond("combines", () => ({ pairs: [{ from: "chix breast bnl", into: "chicken breast" }] }));
    expect(await suggested()).toEqual([]);
  });

  it("combines a pair through the existing route, and suggests it no more", async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls");
    const [pair] = await suggested();

    expect((await patchItem(alice, { itemKey: pair.from, mergeInto: pair.into })).statusCode).toBe(200);
    expect(await itemKeys(alice)).toEqual(["chicken breast"]);
    expect(await suggested()).toEqual([]);

    // Undone as any combine is, the pair is back.
    expect((await patchItem(alice, { itemKey: pair.from, mergeInto: null })).statusCode).toBe(200);
    expect(await itemKeys(alice)).toEqual(["chicken breast", "chix breast bnl"]);
    expect(await suggested()).toEqual([CHICKEN]);
  });
});

describe("checkCombinePairs", () => {
  const names = ["a", "b", "c", "d", "e", "f"];
  const records = (
    settings: CombineCheckRecords["settings"] = new Map(),
    mergeTargets: readonly string[] = [],
  ): CombineCheckRecords => ({
    items: new Map(names.map((key) => [key, { displayName: key.toUpperCase() }])),
    settings,
    mergeTargets: new Set(mergeTargets),
  });
  const keys = (pairs: CombineSuggestion[]) => pairs.map(({ from, into }) => `${from}→${into}`);

  it.each([
    ["an item not in the history", [{ from: "a", into: "z" }], {}, "unknown"],
    ["one item on both sides", [{ from: "a", into: "a" }], {}, "sameItem"],
    ["an item combined into another", [{ from: "a", into: "b" }], { a: { mergeInto: "c" } }, "merged"],
    [
      "into combined elsewhere, so it could merge back",
      [{ from: "a", into: "b" }],
      { b: { mergeInto: "a" } },
      "merged",
    ],
    ["marked Not the same on from", [{ from: "a", into: "b" }], { a: { distinctFrom: ["b"] } }, "notSame"],
    ["marked Not the same on into", [{ from: "a", into: "b" }], { b: { distinctFrom: ["a"] } }, "notSame"],
  ] as const)("drops %s", (_, answered, settings, code) => {
    const result = checkCombinePairs(answered, records(new Map(Object.entries(settings))));
    expect(result).toEqual({ pairs: [], dropped: { [code]: 1 } });
  });

  it("drops a pair whose from has items combined into it, since Undo couldn't move them back", () => {
    expect(checkCombinePairs([{ from: "a", into: "b" }], records(new Map(), ["a"]))).toEqual({
      pairs: [],
      dropped: { mergeTarget: 1 },
    });
    // Folding into an item that others are combined into is fine.
    expect(checkCombinePairs([{ from: "a", into: "b" }], records(new Map(), ["b"])).pairs).toHaveLength(1);
  });

  it("keeps each item in one pair, but several folded into one, so nothing chains", () => {
    const { pairs, dropped } = checkCombinePairs(
      [
        { from: "a", into: "b" },
        { from: "c", into: "b" },
        { from: "a", into: "d" },
        { from: "b", into: "e" },
        { from: "e", into: "a" },
        { from: "f", into: "e" },
      ],
      records(),
    );
    expect(keys(pairs)).toEqual(["a→b", "c→b", "f→e"]);
    expect(dropped).toEqual({ taken: 3 });
    expect(pairs[0]).toEqual({ from: "a", into: "b", fromName: "A", intoName: "B" });
  });

  it(`answers at most ${COMBINE_SUGGESTIONS_MAX}, in the model's order`, () => {
    const many = Array.from({ length: 30 }, (_, index) => `item ${index}`);
    const { pairs } = checkCombinePairs(
      Array.from({ length: 15 }, (_, index) => ({ from: many[2 * index], into: many[2 * index + 1] })),
      { items: new Map(many.map((key) => [key, { displayName: key }])), settings: new Map(), mergeTargets: new Set() },
    );
    expect(pairs).toHaveLength(COMBINE_SUGGESTIONS_MAX);
    expect(pairs[0].from).toBe("item 0");
    expect(pairs.at(-1)!.from).toBe("item 18");
  });

  it("reads a broken mark list as no marks", () => {
    const { pairs } = checkCombinePairs(
      [{ from: "a", into: "b" }],
      records(new Map([["a", { distinctFrom: "b" as never }]])),
    );
    expect(pairs).toHaveLength(1);
  });
});

describe("refused before anything is read", () => {
  it("refuses a request without a session", async () => {
    expect((await ask(null)).statusCode).toBe(401);
  });

  it(`refuses a user's ask past ${COMBINE_SUGGESTIONS_HOURLY_LIMIT} an hour, and no one else's`, async () => {
    // The limiter's counts live as long as the app, so this test's users are its own.
    const asker = await createUserSession(app);
    for (let index = 0; index < COMBINE_SUGGESTIONS_HOURLY_LIMIT; index++) {
      expect((await ask(asker)).statusCode).toBe(200);
    }
    const refused = await ask(asker);
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toMatch(
      /^You can look for items to combine 5 times an hour\. Try again in \d+ minutes?\.$/,
    );
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(refused.headers["cache-control"]).toBe("no-store");

    const other = await createUserSession(app);
    expect((await ask(other)).statusCode).toBe(200);
  });

  it("is a 404 while the model is off, and the session says so", async () => {
    const off = buildApp({ llm: null });
    await off.ready();
    try {
      const user = await createUserSession(off);
      expect((await ask(user, off)).statusCode).toBe(404);
      expect((await ask(null, off)).statusCode).toBe(404);
      const session = await off.inject({ method: "GET", url: "/api/auth/session", cookies: user.cookies });
      expect(session.json<MeResponse>()).toMatchObject({ features: { llm: false } });
    } finally {
      await off.close();
    }
  });
});

describe("the budget", () => {
  beforeEach(async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls");
  });

  it("refuses a user whose budget is spent, before the model is asked", async () => {
    await spendBudget(alice.userId);
    const response = await ask(alice);
    expect(response.statusCode).toBe(429);
    expect(response.json<{ message: string }>().message).toMatch(
      /^This month's budget for finding items to combine is used up\. It comes back on \w+ 1\.$/,
    );
    expect(combineCalls()).toHaveLength(0);
  });

  it("refuses everyone once the app's budget is spent", async () => {
    await spendBudget(null, 20_000_000);
    expect((await ask(alice)).statusCode).toBe(429);
    expect(combineCalls()).toHaveLength(0);
  });
});

describe("when the model can't answer", () => {
  beforeEach(async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls");
  });

  it.each([
    ["refused", 502, "Items to combine couldn't be found this time. Try again later."],
    ["invalid", 502, "Items to combine couldn't be found this time. Try again later."],
    ["timeout", 504, "Looking for items to combine took too long. Try again later."],
    ["busy", 503, "Finding items to combine is busy right now. Try again in a minute."],
    ["unavailable", 503, "Finding items to combine isn't available right now. Try again later."],
  ] as const)("answers %s with a %i", async (as, status, message) => {
    llm.failNext({ kind: "combines", as });
    const response = await ask(alice);
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ message });
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});

describe("one ask at a time", () => {
  it("refuses a user's second ask while their first runs, and not another user's", async () => {
    await bought(alice, "Chicken breast", "Chix breast bnls");
    const release = llm.holdNext("combines");
    const first = ask(alice);
    await expect.poll(() => combineCalls().length).toBe(1);

    const second = await ask(alice);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ message: COMBINES_BUSY_MESSAGE });

    const bob = await createUserSession(app);
    expect((await ask(bob)).statusCode).toBe(200);

    release();
    expect((await first).statusCode).toBe(200);
    expect((await ask(alice)).statusCode).toBe(200);
  });

  it("doesn't count an ask refused as busy against the hourly limit", async () => {
    // The limiter's counts live as long as the app, so this test's user is its own.
    const asker = await createUserSession(app);
    await bought(asker, "Chicken breast", "Chix breast bnls");
    const release = llm.holdNext("combines");
    const first = ask(asker);
    await expect.poll(() => combineCalls().length).toBe(1);
    for (let index = 0; index < COMBINE_SUGGESTIONS_HOURLY_LIMIT; index++) {
      expect((await ask(asker)).statusCode).toBe(409);
    }
    release();
    expect((await first).statusCode).toBe(200);
    // The first ask was counted; the busy ones weren't.
    for (let index = 1; index < COMBINE_SUGGESTIONS_HOURLY_LIMIT; index++) {
      expect((await ask(asker)).statusCode).toBe(200);
    }
    expect((await ask(asker)).statusCode).toBe(429);
  });
});

describe("logs", () => {
  it("carry the counts and cost, and no item, key, prompt or answer", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logLlm = new FakeLlmClient({
      log: {
        info: (fields, message) => lines.push(JSON.stringify({ ...fields, message })),
        warn: (fields, message) => lines.push(JSON.stringify({ ...fields, message })),
      },
    });
    const logged = buildApp({ llm: logLlm, logger: { level: "trace", stream } } satisfies BuildAppOptions);
    await logged.ready();
    try {
      const user = await createUserSession(logged);
      for (const name of ["Chicken breast", "Chix breast bnls", "Brown eggs", "Example Farms brown eggs"]) {
        await logged.inject({
          method: "POST",
          url: "/api/purchases",
          headers: originHeaders,
          cookies: user.cookies,
          payload: { name },
        });
      }
      await logged.inject({
        method: "PATCH",
        url: "/api/items",
        headers: originHeaders,
        cookies: user.cookies,
        payload: { itemKey: "brown egg", distinctFrom: { add: "example farms brown egg" } },
      });
      expect((await ask(user, logged)).statusCode).toBe(200);
      logLlm.failNext({ kind: "combines", as: "refused" });
      expect((await ask(user, logged)).statusCode).toBe(502);

      const output = lines.join("\n");
      expect(output).toContain('"kind":"combines"');
      expect(output).toMatch(
        /"items":4,"notSame":1,"answered":1,"pairs":1,"dropped":\{\},"costMicros":\d+.*"Combine suggestions found"/,
      );
      expect(output).toContain('"llmError":"refused"');
      for (const text of ["Chicken", "chicken", "Chix", "chix", "bnl", "Brown", "brown", "Example", "egg"]) {
        expect(output).not.toContain(text);
      }
      expect(output).not.toContain("most bought first");
      expect(output).not.toContain("purchase history");
    } finally {
      await logged.close();
    }
  });
});
