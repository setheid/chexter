import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { type ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MeResponse } from "@todo-app/shared";
import { RECEIPT_PHOTO_MAX_BYTES, RECEIPT_PHOTOS_MAX, type ReceiptPhotoResponse } from "@todo-app/shared/receipts";

import { buildApp, type BuildAppOptions } from "../src/app";
import { llmUsageCollection } from "../src/db/collections";
import { getDb } from "../src/db/mongo";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { utcMonth } from "../src/lib/adapters/llm/usage";
import {
  RECEIPT_BUSY_MESSAGE,
  RECEIPT_PHOTO_BODY_LIMIT,
  RECEIPT_PHOTO_HOURLY_LIMIT,
  RECEIPT_UNREADABLE_MESSAGE,
  receiptRequest,
  receiptWorstCaseMicros,
} from "../src/modules/purchases/receipt-photo";
import { RECEIPT_SYSTEM_PROMPT } from "../src/modules/purchases/receipt-prompt";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * Receipt photos (Phase 6 T5): `POST /api/purchases/receipt-photo` on the
 * fake model. What it refuses before reading the body, what it sends the
 * model, how the model's items become rows, and that nothing is kept.
 */

const URL = "/api/purchases/receipt-photo";

let app: FastifyInstance;
let llm: FakeLlmClient;
let alice: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  llm = new FakeLlmClient();
  app = await startTestServer({ llm, receiptPhotos: true });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  llm.calls.length = 0;
  llm.setDelay("receipt", 0);
  alice = await createUserSession(app);
});

/** A JPEG as far as the route checks: its start-of-image marker, then `size` bytes in all. */
function jpeg(size = 64, fill = 0x2a): string {
  const bytes = Buffer.alloc(size, fill);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes.toString("base64");
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString("base64");

function send(
  user: TestUserSession | null,
  payload: unknown,
  instance: FastifyInstance = app,
  headers: Record<string, string> = {},
) {
  return instance.inject({
    method: "POST",
    url: URL,
    headers: { ...originHeaders, "content-type": "application/json", ...headers },
    cookies: user?.cookies,
    remoteAddress: `10.60.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`,
    payload: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

/** A body over the route's own limit, and not JSON: either would be refused once read (413, 400). */
const UNREADABLE_BODY = "{" + "x".repeat(RECEIPT_PHOTO_BODY_LIMIT + 1024);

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

function receiptCalls() {
  return llm.calls.filter((call) => call.kind === "receipt");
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

describe("reading photos", () => {
  it("answers the model's items as a paste's rows, no-store", async () => {
    const response = await send(alice, { images: [jpeg(), jpeg(80)] });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json<ReceiptPhotoResponse>().rows).toEqual([
      {
        rawText: "KRO 2% RF MLK GAL",
        name: "2% reduced fat milk",
        brand: "Kroger",
        quantity: null,
        price: null,
        upc: null,
      },
      {
        rawText: "BANANAS",
        name: "Banana",
        brand: null,
        quantity: { numeric: 2.31, unit: "lb" },
        price: null,
        upc: "4011",
      },
      {
        rawText: "Example Farms Large Brown Eggs 12 ct",
        name: "Brown egg",
        brand: "Example Farms",
        quantity: null,
        price: null,
        upc: "0000000000123",
      },
      {
        rawText: "GRND BEEF 80/20",
        name: "Ground beef 80/20",
        brand: null,
        quantity: { numeric: 2, unit: "" },
        price: null,
        upc: null,
      },
    ]);
  });

  it("sends the images, in order, as one receipt to the receipts model", async () => {
    const images = [jpeg(64, 1), jpeg(64, 2), jpeg(64, 3)];
    expect((await send(alice, { images })).statusCode).toBe(200);

    const [call] = receiptCalls();
    expect(call.model).toBe("claude-haiku-5-5");
    expect(call.request).toMatchObject({ kind: "receipt", tier: "receipts", system: RECEIPT_SYSTEM_PROMPT });
    expect(call.request.content).toEqual([
      ...images.map((data) => ({ type: "image", mediaType: "image/jpeg", data })),
      { type: "text", text: "The receipt is in the 3 images above, in order." },
    ]);
  });

  it("drops an item naming nothing, and answers no rows for no items", async () => {
    llm.respond("receipt", () => ({
      items: [
        { text: "$0.89", brand: null, quantity: null, unit: null, code: null },
        { text: "Lemons", brand: null, quantity: 0, unit: null, code: "n/a" },
      ],
    }));
    try {
      const response = await send(alice, { images: [jpeg()] });
      expect(response.json<ReceiptPhotoResponse>().rows).toEqual([
        { rawText: "Lemons", name: "Lemon", brand: null, quantity: null, price: null, upc: null },
      ]);

      llm.respond("receipt", () => ({ items: [] }));
      const empty = await send(alice, { images: [jpeg()] });
      expect(empty.statusCode).toBe(200);
      expect(empty.json<ReceiptPhotoResponse>().rows).toEqual([]);
    } finally {
      llm.respond("receipt", FAKE_RESPONDERS.receipt!);
    }
  });

  it("meters the reading against the user, and stores nothing else", async () => {
    await send(alice, { images: [jpeg()] });
    const before = await storedDocuments();

    expect((await send(alice, { images: [jpeg(), jpeg()] })).statusCode).toBe(200);

    expect(await storedDocuments()).toEqual(before);
    expect(await llmUsageCollection().findOne({ userId: alice.userId })).toMatchObject({ calls: { receipt: 2 } });
  });
});

describe("what it takes", () => {
  it(`takes 1 to ${RECEIPT_PHOTOS_MAX} images`, async () => {
    expect((await send(alice, { images: [] })).statusCode).toBe(400);
    const tooMany = Array.from({ length: RECEIPT_PHOTOS_MAX + 1 }, () => jpeg());
    expect((await send(alice, { images: tooMany })).statusCode).toBe(400);
    expect((await send(alice, { images: tooMany.slice(1) })).statusCode).toBe(200);
    expect(receiptCalls()).toHaveLength(1);
  });

  it("takes a photo of up to 1.5 MB, and refuses a larger one", async () => {
    const largest = jpeg(RECEIPT_PHOTO_MAX_BYTES);
    const four = Array.from({ length: RECEIPT_PHOTOS_MAX }, () => largest);
    // Four of the largest fit the route's body limit.
    expect((await send(alice, { images: four })).statusCode).toBe(200);

    const larger = await send(alice, { images: [jpeg(RECEIPT_PHOTO_MAX_BYTES + 3)] });
    expect(larger.statusCode).toBe(400);
    expect(larger.json()).toMatchObject({
      issues: [{ path: "images.0", message: "Each photo can be at most 1.5 MB" }],
    });
  });

  it("refuses a PNG, or anything that isn't a JPEG, at its place", async () => {
    const response = await send(alice, { images: [jpeg(), PNG] });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ issues: [{ path: "images.1", message: "Send each photo as a JPEG" }] });
    expect(receiptCalls()).toHaveLength(0);
  });

  it("refuses text that isn't base64, and any other field", async () => {
    expect((await send(alice, { images: ["not base64!"] })).statusCode).toBe(400);
    expect((await send(alice, { images: [jpeg()], store: "Example Market" })).statusCode).toBe(400);
    expect(receiptCalls()).toHaveLength(0);
  });

  it("refuses a body over 8 MB", async () => {
    const response = await send(alice, { images: [jpeg(RECEIPT_PHOTO_BODY_LIMIT)] });
    expect(response.statusCode).toBe(413);
  });
});

describe("refused before the body is read", () => {
  it("refuses a request without a session", async () => {
    expect((await send(null, UNREADABLE_BODY)).statusCode).toBe(401);
  });

  it("refuses a user whose budget is spent", async () => {
    await spendBudget(alice.userId);
    const response = await send(alice, UNREADABLE_BODY);
    expect(response.statusCode).toBe(429);
    expect(response.json<{ message: string }>().message).toMatch(
      /^This month's budget for reading receipts is used up\. It comes back on \w+ 1\.$/,
    );
    expect(response.headers["cache-control"]).toBe("no-store");
    expect((await send(alice, { images: [jpeg()] })).statusCode).toBe(429);
    expect(receiptCalls()).toHaveLength(0);
  });

  it("refuses everyone once the app's budget is spent", async () => {
    await spendBudget(null, 20_000_000);
    expect((await send(alice, UNREADABLE_BODY)).statusCode).toBe(429);
  });

  it("refuses a reading when the largest one wouldn't fit the budget", async () => {
    // Room for a one-photo reading's worst case, but not a four-photo one's: the body isn't read yet.
    const one = llm.worstCaseMicros(receiptRequest([jpeg()]));
    const largest = receiptWorstCaseMicros(llm);
    expect(largest).toBeGreaterThan(one);
    await spendBudget(alice.userId, 3_000_000 - Math.floor((one + largest) / 2));
    expect((await send(alice, { images: [jpeg()] })).statusCode).toBe(429);
    expect(receiptCalls()).toHaveLength(0);
  });

  it(`refuses a user's reading past ${RECEIPT_PHOTO_HOURLY_LIMIT} an hour, and no one else's`, async () => {
    // The limiter's counts live as long as the app, so this test's users are its own.
    const reader = await createUserSession(app);
    for (let index = 0; index < RECEIPT_PHOTO_HOURLY_LIMIT; index++) {
      expect((await send(reader, { images: [jpeg()] })).statusCode).toBe(200);
    }
    const refused = await send(reader, UNREADABLE_BODY);
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toMatch(
      /^Receipts can be read 10 times an hour\. Try again in \d+ minutes?\.$/,
    );
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);

    const other = await createUserSession(app);
    expect((await send(other, { images: [jpeg()] })).statusCode).toBe(200);
  });

  it.each([
    ["the model", { llm: null, receiptPhotos: true }],
    ["LLM_RECEIPT_PHOTOS", { llm: new FakeLlmClient(), receiptPhotos: false }],
  ] as const)("is a 404 while %s is off, and the session says so", async (_, options) => {
    const off = buildApp(options);
    await off.ready();
    try {
      const user = await createUserSession(off);
      expect((await send(user, UNREADABLE_BODY, off)).statusCode).toBe(404);
      expect((await send(user, { images: [jpeg()] }, off)).statusCode).toBe(404);
      expect((await send(null, { images: [jpeg()] }, off)).statusCode).toBe(404);
      const session = await off.inject({
        method: "GET",
        url: "/api/auth/session",
        cookies: user.cookies,
        headers: originHeaders,
      });
      expect(session.json<MeResponse>()).toMatchObject({
        features: { llm: options.llm !== null, receiptPhotos: false },
      });
    } finally {
      await off.close();
    }
  });
});

describe("when the model can't read them", () => {
  it.each([
    ["refused", 422, RECEIPT_UNREADABLE_MESSAGE],
    ["invalid", 422, RECEIPT_UNREADABLE_MESSAGE],
    ["timeout", 504, "Reading those photos took too long. Try fewer photos at a time."],
    ["busy", 503, "The receipt reader is busy. Try again in a minute."],
    ["unavailable", 503, "The receipt reader isn't available right now. Try again later."],
  ] as const)("answers %s with a %i", async (as, status, message) => {
    llm.failNext({ kind: "receipt", as });
    const response = await send(alice, { images: [jpeg()] });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({ message });
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("answers a budget the call itself found spent with a 429", async () => {
    llm.failNext({ kind: "receipt", as: "budget" });
    const response = await send(alice, { images: [jpeg()] });
    expect(response.statusCode).toBe(429);
    expect(response.json<{ message: string }>().message).toMatch(/^This month's budget for reading receipts/);
  });
});

describe("one reading at a time", () => {
  it("refuses a user's second reading while their first runs, and not another user's", async () => {
    const release = llm.holdNext("receipt");
    const first = send(alice, { images: [jpeg()] });
    await expect.poll(() => receiptCalls().length).toBe(1);

    const second = await send(alice, { images: [jpeg()] });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ message: RECEIPT_BUSY_MESSAGE });
    // Refused before its body is read: the answer is the 409, not a 413.
    expect((await send(alice, UNREADABLE_BODY)).statusCode).toBe(409);
    expect(receiptCalls()).toHaveLength(1);

    const bob = await createUserSession(app);
    expect((await send(bob, { images: [jpeg()] })).statusCode).toBe(200);

    release();
    expect((await first).statusCode).toBe(200);
    expect((await send(alice, { images: [jpeg()] })).statusCode).toBe(200);
  });

  it("lets a user read again after a reading refused once its body was read", async () => {
    expect((await send(alice, { images: [PNG] })).statusCode).toBe(400);
    expect((await send(alice, UNREADABLE_BODY)).statusCode).toBe(413);
    expect((await send(alice, { images: [jpeg()] })).statusCode).toBe(200);
  });
});

describe("logs", () => {
  it("carry the counts and cost, and no image, item, prompt or answer", async () => {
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
    const logged = buildApp({
      llm: logLlm,
      receiptPhotos: true,
      logger: { level: "trace", stream },
    } satisfies BuildAppOptions);
    await logged.ready();
    try {
      const user = await createUserSession(logged);
      const image = jpeg(300, 0x5c);
      expect((await send(user, { images: [image, image] }, logged)).statusCode).toBe(200);
      logLlm.failNext({ kind: "receipt", as: "refused" });
      expect((await send(user, { images: [image] }, logged)).statusCode).toBe(422);
      expect((await send(user, { images: [PNG] }, logged)).statusCode).toBe(400);

      const output = lines.join("\n");
      expect(output).toContain('"kind":"receipt"');
      expect(output).toMatch(/"images":2,"rows":4,"costMicros":\d+.*"Receipt photos read"/);
      expect(output).toContain('"llmError":"refused"');
      for (const secret of [image.slice(0, 40), PNG.slice(0, 12), "XFxc"]) {
        expect(output).not.toContain(secret);
      }
      for (const item of ["KRO", "MLK", "BANANAS", "Banana", "Example Farms", "Brown", "egg", "GRND", "beef"]) {
        expect(output).not.toContain(item);
      }
      expect(output).not.toContain("receipt is in");
      expect(output).not.toContain("store's name");
    } finally {
      await logged.close();
    }
  });
});
