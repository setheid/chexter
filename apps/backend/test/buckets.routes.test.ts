import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Bucket, ListBucketsResponse } from "@todo-app/shared";

import { getDb } from "../src/db/mongo";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;
let userId: ObjectId;

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  ({ cookies, userId } = await createUserSession(app));
});

const post = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/buckets", headers: originHeaders, cookies, payload });
const listBuckets = async () =>
  (await app.inject({ method: "GET", url: "/api/buckets", cookies })).json<ListBucketsResponse>().buckets;

describe("bucket names", () => {
  it("refuses a name of only spaces on create, leaving the list readable", async () => {
    expect((await post({ name: "   ", color: "#112233" })).statusCode).toBe(400);
    expect(await listBuckets()).toEqual([]);
  });

  it("refuses a name of only spaces on rename", async () => {
    const bucket = (await post({ name: "Errands", color: "#112233" })).json<Bucket>();
    const response = await app.inject({
      method: "PATCH",
      url: `/api/buckets/${bucket.id}`,
      headers: originHeaders,
      cookies,
      payload: { name: " " },
    });
    expect(response.statusCode).toBe(400);
    expect((await listBuckets()).map((each) => each.name)).toEqual(["Errands"]);
  });

  it("stores names trimmed", async () => {
    const bucket = (await post({ name: "  Errands  ", color: "#112233" })).json<Bucket>();
    expect(bucket.name).toBe("Errands");
  });
});

describe("bucket positions", () => {
  it("puts a new bucket after every other one, even after a deletion", async () => {
    const first = (await post({ name: "First", color: "#112233" })).json<Bucket>();
    const second = (await post({ name: "Second", color: "#112233" })).json<Bucket>();
    await app.inject({ method: "DELETE", url: `/api/buckets/${first.id}`, headers: originHeaders, cookies });

    const third = (await post({ name: "Third", color: "#112233" })).json<Bucket>();
    expect(third.sortOrder).toBeGreaterThan(second.sortOrder);
  });
});

describe("old and malformed stored buckets", () => {
  async function insertBucket(name: string, fields: Record<string, unknown> = {}) {
    const now = new Date();
    const result = await getDb()
      .collection("buckets")
      .insertOne({
        userId,
        name,
        color: "#112233",
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
        ...fields,
      });
    return result.insertedId.toHexString();
  }

  it("lists a bucket stored without type, archivedAt or system, with their defaults", async () => {
    const id = await insertBucket("Old");
    expect(await listBuckets()).toMatchObject([{ id, type: "general", archivedAt: null, system: null }]);
  });

  it("leaves a stored bucket that fails the schema out of the list, and lists the rest", async () => {
    await insertBucket("Broken", { type: "bogus" });
    const good = await insertBucket("Good", { sortOrder: 1 });
    const response = await app.inject({ method: "GET", url: "/api/buckets", cookies });
    expect(response.statusCode).toBe(200);
    expect(response.json<ListBucketsResponse>().buckets.map((bucket) => bucket.id)).toEqual([good]);
  });
});
