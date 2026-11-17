import { Writable } from "node:stream";

import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { E2E_ADMIN, isE2eDatabaseName, runE2eSeed } from "../src/cli/e2e-seed";
import type { CliIO } from "../src/cli/io";
import { recipesCollection, usersCollection } from "../src/db/collections";
import { closeMongo, connectMongo, getDb } from "../src/db/mongo";
import { verifyPassword } from "../src/lib/passwords";

let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
});

afterEach(async () => {
  await closeMongo();
});

afterAll(async () => {
  await mongo.stop();
});

function cliIO(): CliIO & { out: () => string; err: () => string } {
  let out = "";
  let err = "";
  const sink = (append: (text: string) => void) =>
    new Writable({
      write(chunk, _encoding, callback) {
        append(String(chunk));
        callback();
      },
    });
  return {
    input: process.stdin,
    stdout: sink((text) => (out += text)),
    stderr: sink((text) => (err += text)),
    out: () => out,
    err: () => err,
  };
}

describe("isE2eDatabaseName", () => {
  it("accepts only names that end in _e2e", () => {
    expect(isE2eDatabaseName("todo_app_e2e")).toBe(true);
    expect(isE2eDatabaseName("todo_app")).toBe(false);
    expect(isE2eDatabaseName("todo_app_test")).toBe(false);
    expect(isE2eDatabaseName("todo_app_e2e_backup")).toBe(false);
    expect(isE2eDatabaseName("e2e")).toBe(false);
    expect(isE2eDatabaseName("_e2e")).toBe(false);
  });
});

describe("e2e seed", () => {
  it("refuses a database whose name doesn't end in _e2e and leaves it untouched", async () => {
    await connectMongo(mongo.getUri(), "todo_app");
    await getDb().collection("keep").insertOne({ precious: true });

    const io = cliIO();
    expect(await runE2eSeed([], io)).toBe(1);

    expect(io.err()).toContain('Refusing to seed "todo_app"');
    expect(await getDb().collection("keep").countDocuments()).toBe(1);
    expect(await usersCollection().countDocuments()).toBe(0);
  });

  it("wipes an _e2e database and creates the e2e admin", async () => {
    await connectMongo(mongo.getUri(), "todo_app_e2e");
    await getDb().collection("leftover").insertOne({ from: "last run" });

    const io = cliIO();
    expect(await runE2eSeed([], io)).toBe(0);

    const collections = (await getDb().listCollections().toArray()).map((collection) => collection.name);
    expect(collections).not.toContain("leftover");
    const users = await usersCollection().find().toArray();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ email: E2E_ADMIN.email, role: "admin", status: "active" });
    expect(await verifyPassword(users[0]!.passwordHash, E2E_ADMIN.password)).toBe(true);
    // The admin gets the same sample recipes as any new account.
    expect(await recipesCollection().countDocuments({ userId: users[0]!._id })).toBeGreaterThan(0);
  });

  it("can run again on the same database", async () => {
    await connectMongo(mongo.getUri(), "todo_app_e2e");
    expect(await runE2eSeed([], cliIO())).toBe(0);
    expect(await runE2eSeed([], cliIO())).toBe(0);
    expect(await usersCollection().countDocuments()).toBe(1);
  });
});
