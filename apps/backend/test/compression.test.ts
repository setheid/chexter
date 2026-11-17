import type { FastifyInstance, InjectOptions } from "fastify";
import { ObjectId } from "mongodb";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ListRecipesResponse } from "@todo-app/shared";

import { seedMealPlanningData } from "../src/db/seed";
import {
  createUserSession,
  insertTestUser,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  TEST_PASSWORD,
} from "./helpers/server";

/**
 * A compressed response must keep its body. When an async handler resolves
 * `undefined` instead of returning its reply, Fastify sends a second time
 * while @fastify/compress is still streaming the first body, and the client
 * gets an empty response. Compress only streams bodies above a CPU-dependent
 * size cutoff, so this app sets both cutoffs to 0. Every body then streams, on
 * any machine, whatever its size.
 */

const ENCODINGS = [
  { encoding: "gzip", decode: gunzipSync },
  { encoding: "br", decode: brotliDecompressSync },
] as const;

let app: FastifyInstance;
let cookies: Record<string, string>;
let loginCounter = 0;

beforeAll(async () => {
  app = await startTestServer({ compression: { threshold: 0, syncThreshold: 0 } });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  const session = await createUserSession(app);
  cookies = session.cookies;
  await seedMealPlanningData(session.userId);
});

describe.each(ENCODINGS)("responses compressed with $encoding", ({ encoding, decode }) => {
  /** Send with `accept-encoding`, check it came back compressed, and decode the JSON body. */
  async function compressed(options: InjectOptions) {
    const response = await app.inject({
      ...options,
      cookies: options.cookies ?? cookies,
      headers: { ...originHeaders, ...options.headers, "accept-encoding": encoding },
    });
    expect(response.headers["content-encoding"]).toBe(encoding);
    return { status: response.statusCode, body: JSON.parse(decode(response.rawPayload).toString("utf8")) as unknown };
  }

  it.each(["/api/recipes", "/api/meal-plans", "/api/todos", "/api/buckets", "/api/auth/session"])(
    "GET %s keeps its body",
    async (url) => {
      const plain = await app.inject({ method: "GET", url, cookies });
      expect(plain.statusCode).toBe(200);

      expect(await compressed({ method: "GET", url })).toEqual({ status: 200, body: plain.json<unknown>() });
    },
  );

  it("POST /api/recipes keeps its 201 body", async () => {
    const { status, body } = await compressed({
      method: "POST",
      url: "/api/recipes",
      payload: { name: "Tacos", servings: 4, instructions: ["Warm the tortillas"], ingredients: [] },
    });

    expect(status).toBe(201);
    expect(body).toMatchObject({ name: "Tacos", servings: 4 });
  });

  it("PATCH /api/recipes/:id keeps its body", async () => {
    const [recipe] = (await app.inject({ method: "GET", url: "/api/recipes", cookies })).json<ListRecipesResponse>()
      .recipes;

    const { status, body } = await compressed({
      method: "PATCH",
      url: `/api/recipes/${recipe.id}`,
      payload: { name: "Renamed" },
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ id: recipe.id, name: "Renamed" });
  });

  it("POST /api/auth/login keeps its body", async () => {
    const email = `${new ObjectId().toHexString()}@example.com`;
    await insertTestUser({ email });
    loginCounter++;

    const { status, body } = await compressed({
      method: "POST",
      url: "/api/auth/login",
      cookies: {},
      remoteAddress: `10.251.0.${loginCounter}`,
      payload: { email, password: TEST_PASSWORD },
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ authenticated: true, user: { email } });
  });

  it.each([
    {
      name: "invalid body (parseInput)",
      request: { method: "POST", url: "/api/recipes", payload: {} },
      status: 400,
      message: "Invalid request",
    },
    {
      name: "invalid id (parseObjectId)",
      request: { method: "PATCH", url: "/api/recipes/not-an-id", payload: {} },
      status: 400,
      message: "Invalid id",
    },
    {
      name: "missing record (sendNotFound)",
      request: { method: "PATCH", url: `/api/recipes/${new ObjectId().toHexString()}`, payload: {} },
      status: 404,
      message: "Recipe not found",
    },
    {
      name: "no session (requireSession)",
      request: { method: "GET", url: "/api/recipes", cookies: {} },
      status: 401,
      message: "Unauthorized",
    },
  ] satisfies { name: string; request: InjectOptions; status: number; message: string }[])(
    "an error reply for $name keeps its body",
    async ({ request, status, message }) => {
      expect(await compressed(request)).toMatchObject({ status, body: { message } });
    },
  );
});
