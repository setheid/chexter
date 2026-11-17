import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";

import type { FastifyInstance } from "fastify";
import { Collection } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runCreateAdmin } from "../src/cli/create-admin";
import { PromptClosedError, type CliIO } from "../src/cli/io";
import { runResetPassword } from "../src/cli/reset-password";
import { sessionsCollection, usersCollection } from "../src/db/collections";
import { verifyPassword } from "../src/lib/passwords";
import { createAdminUser, resetUserPassword } from "../src/modules/users/service";
import { originalCollectionMethod } from "./helpers/collection-methods";
import {
  TEST_PASSWORD,
  cookiesOf,
  insertTestUser,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
} from "./helpers/server";

// Lets a test act in the window between login reading the user and its
// (slow) password check finishing.
const verifyHooks = vi.hoisted(() => ({ beforeVerify: null as null | (() => Promise<void>) }));
vi.mock("../src/lib/passwords", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/passwords")>();
  return {
    ...actual,
    verifyPassword: async (...args: Parameters<typeof actual.verifyPassword>) => {
      await verifyHooks.beforeVerify?.();
      return actual.verifyPassword(...args);
    },
  };
});

let app: FastifyInstance;

const NEW_PASSWORD = "a brand new passphrase";

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  verifyHooks.beforeVerify = null;
});

type TestIO = CliIO & { out: () => string; err: () => string };

/** Piped (non-TTY) stdin with one answer per line, and captured output. */
function cliIO(lines: string[] = []): TestIO {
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
    input: Readable.from(lines.map((line) => `${line}\n`)),
    stdout: sink((text) => (out += text)),
    stderr: sink((text) => (err += text)),
    out: () => out,
    err: () => err,
  };
}

// A fresh client IP per login so the per-IP rate limit never carries across tests.
let ipCounter = 0;
function login(email: string, password: string) {
  ipCounter++;
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: originHeaders,
    remoteAddress: `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`,
    payload: { email, password },
  });
}

/** Terminal-mode (TTY) stdin the test types into, and captured output. */
function terminalIO(): TestIO & { input: PassThrough } {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  return { ...cliIO(), input };
}

/** Output as it reads on screen, without readline's cursor-control escapes. */
function screen(io: TestIO): string {
  return stripVTControlCharacters(io.out());
}

/** Waits until the output ends with `prompt`, i.e. the CLI is waiting on it. */
async function waitForPrompt(io: TestIO, prompt: string): Promise<void> {
  await vi.waitFor(() => expect(screen(io).endsWith(prompt)).toBe(true));
}

function sessionStatus(cookies: Record<string, string>) {
  return app.inject({ method: "GET", url: "/api/auth/session", cookies });
}

describe("create-admin", () => {
  it("creates an active admin from stdin answers and never prints the password", async () => {
    const io = cliIO([" Owner@Example.COM ", " Owner ", TEST_PASSWORD, TEST_PASSWORD]);

    expect(await runCreateAdmin([], io)).toBe(0);

    const users = await usersCollection().find().toArray();
    expect(users).toHaveLength(1);
    const [user] = users;
    expect(user).toMatchObject({
      email: "owner@example.com",
      displayName: "Owner",
      role: "admin",
      status: "active",
      invitedBy: null,
    });
    expect(user).not.toHaveProperty("inviteId");
    expect(user).not.toHaveProperty("pendingSince");
    expect(user.passwordHash.startsWith("$argon2id$")).toBe(true);
    await expect(verifyPassword(user.passwordHash, TEST_PASSWORD)).resolves.toBe(true);

    expect(io.out()).toContain("Created admin owner@example.com");
    expect(io.out() + io.err()).not.toContain(TEST_PASSWORD);

    // The new admin can sign in through the real route (signup is disabled; login is not).
    expect((await login("owner@example.com", TEST_PASSWORD)).statusCode).toBe(200);
  });

  it("does not echo the password on a terminal", async () => {
    // A terminal-mode readline echoes each keystroke; the answers should echo, the password must not.
    const io = terminalIO();
    const done = runCreateAdmin([], io);
    await waitForPrompt(io, "Email: ");
    io.input.write("owner@example.com\r");
    await waitForPrompt(io, "Display name: ");
    io.input.write("Owner\r");
    await waitForPrompt(io, "characters): ");
    io.input.write(`${TEST_PASSWORD}\r`);
    await waitForPrompt(io, "Confirm password: ");
    io.input.write(`${TEST_PASSWORD}\r`);

    expect(await done).toBe(0);
    expect(screen(io)).toContain("Email: owner@example.com");
    expect(screen(io)).toContain("Display name: Owner");
    expect(io.out()).not.toContain(TEST_PASSWORD);
  });

  it("does not echo a password pasted along with earlier answers", async () => {
    // Readline handles a pasted chunk in one go, echoing as it goes, while the email prompt is still active.
    const io = terminalIO();
    const done = runCreateAdmin([], io);
    await waitForPrompt(io, "Email: ");
    io.input.write(`owner@example.com\rOwner\r${TEST_PASSWORD}\r${TEST_PASSWORD}\r`);

    expect(await done).toBe(0);
    expect(io.out()).toContain("owner@example.com");
    expect(io.out()).not.toContain(TEST_PASSWORD);
    expect(await usersCollection().countDocuments({ role: "admin" })).toBe(1);
  });

  it("does not show a pasted password that has no Enter yet", async () => {
    // The display name stays queued while the password sits in readline's
    // unfinished line; the display-name prompt must not redraw that line.
    const io = terminalIO();
    const done = runCreateAdmin([], io);
    await waitForPrompt(io, "Email: ");
    io.input.write(`owner@example.com\rOwner\r${TEST_PASSWORD}`);
    await waitForPrompt(io, "characters): ");
    expect(io.out()).not.toContain(TEST_PASSWORD);
    io.input.write(`\r${TEST_PASSWORD}\r`);

    expect(await done).toBe(0);
    expect(io.out()).not.toContain(TEST_PASSWORD);
    expect(await usersCollection().countDocuments({ role: "admin" })).toBe(1);
  });

  it("does not echo answers typed before the first prompt", async () => {
    const io = terminalIO();
    io.input.write(`owner@example.com\rOwner\r${TEST_PASSWORD}\r${TEST_PASSWORD}\r`);

    expect(await runCreateAdmin([], io)).toBe(0);
    expect(io.out()).not.toContain(TEST_PASSWORD);
  });

  it("refuses when an admin already exists, before prompting", async () => {
    await insertTestUser({ role: "admin" });
    const io = cliIO(["second@example.com", "Second", TEST_PASSWORD, TEST_PASSWORD]);

    expect(await runCreateAdmin([], io)).toBe(1);

    expect(io.err()).toContain("--force");
    expect(io.out()).not.toContain("Email:");
    expect(await usersCollection().countDocuments()).toBe(1);
  });

  it("creates another admin with --force (with or without pnpm's -- separator)", async () => {
    await insertTestUser({ role: "admin" });

    expect(
      await runCreateAdmin(["--force"], cliIO(["second@example.com", "Second", TEST_PASSWORD, TEST_PASSWORD])),
    ).toBe(0);
    expect(
      await runCreateAdmin(["--", "--force"], cliIO(["third@example.com", "Third", TEST_PASSWORD, TEST_PASSWORD])),
    ).toBe(0);

    expect(await usersCollection().countDocuments({ role: "admin" })).toBe(3);
  });

  it("never creates two admins from concurrent runs without --force", async () => {
    const results = await Promise.all(
      ["a", "b", "c"].map((name) =>
        createAdminUser({ email: `${name}@example.com`, displayName: name, password: TEST_PASSWORD }),
      ),
    );

    const created = results.filter((result) => result.ok).length;
    expect(created).toBeLessThanOrEqual(1);
    expect(await usersCollection().countDocuments({ role: "admin" })).toBe(created);
    for (const result of results) {
      if (!result.ok) expect(["admin-exists", "conflict"]).toContain(result.reason);
    }
  });

  describe("when the check after the insert fails", () => {
    /** Fail createAdminUser's other-admin lookup, and its backing out too if `failRollback`. */
    function failAfterInsert({ failRollback }: { failRollback: boolean }) {
      const findOne = originalCollectionMethod("findOne");
      const deleteOne = originalCollectionMethod("deleteOne");
      const spies = [
        vi.spyOn(Collection.prototype, "findOne").mockImplementation(function (this: Collection, ...args: unknown[]) {
          const filter = args[0] as { _id?: { $ne?: unknown } } | undefined;
          if (this.collectionName === "users" && filter?._id?.$ne) throw new Error("connection reset");
          return findOne.apply(this, args);
        } as never),
        vi.spyOn(Collection.prototype, "deleteOne").mockImplementation(function (this: Collection, ...args: unknown[]) {
          if (failRollback && this.collectionName === "users") throw new Error("connection reset");
          return deleteOne.apply(this, args);
        } as never),
      ];
      return () => spies.forEach((spy) => spy.mockRestore());
    }

    it("backs the admin out and says nothing was created", async () => {
      const restore = failAfterInsert({ failRollback: false });
      const io = cliIO(["owner@example.com", "Owner", TEST_PASSWORD, TEST_PASSWORD]);
      try {
        expect(await runCreateAdmin([], io)).toBe(1);
      } finally {
        restore();
      }

      expect(io.err()).toContain("No admin was created; run it again.");
      expect(await usersCollection().countDocuments()).toBe(0);
    });

    it("says the admin exists when backing out fails too", async () => {
      const restore = failAfterInsert({ failRollback: true });
      const io = cliIO(["owner@example.com", "Owner", TEST_PASSWORD, TEST_PASSWORD]);
      try {
        expect(await runCreateAdmin([], io)).toBe(1);
      } finally {
        restore();
      }

      expect(io.err()).toContain("owner@example.com was created anyway and is a working admin");
      expect(io.err()).not.toContain("No admin was created");
      expect((await login("owner@example.com", TEST_PASSWORD)).statusCode).toBe(200);
    });
  });

  it("does not create the first admin just because a member exists", async () => {
    await insertTestUser({ role: "member" });

    expect(await runCreateAdmin([], cliIO(["owner@example.com", "Owner", TEST_PASSWORD, TEST_PASSWORD]))).toBe(0);
  });

  it("never overwrites an existing account, even with --force", async () => {
    const existingId = await insertTestUser({ email: "taken@example.com" });
    const before = await usersCollection().findOne({ _id: existingId });
    const io = cliIO(["TAKEN@example.com", "Taker", NEW_PASSWORD, NEW_PASSWORD]);

    expect(await runCreateAdmin(["--force"], io)).toBe(1);

    expect(io.err()).toContain("already exists");
    expect(await usersCollection().countDocuments()).toBe(1);
    expect(await usersCollection().findOne({ _id: existingId })).toEqual(before);
  });

  it("rejects mismatched passwords", async () => {
    const io = cliIO(["owner@example.com", "Owner", TEST_PASSWORD, `${TEST_PASSWORD}!`]);

    expect(await runCreateAdmin([], io)).toBe(1);

    expect(io.err()).toContain("do not match");
    expect(await usersCollection().countDocuments()).toBe(0);
  });

  it("applies the signup password rule (12 characters minimum)", async () => {
    const short = "elevenchars";
    const io = cliIO(["owner@example.com", "Owner", short, short]);

    expect(await runCreateAdmin([], io)).toBe(1);

    expect(io.err()).toContain("at least 12");
    expect(io.err()).not.toContain(short);
    expect(await usersCollection().countDocuments()).toBe(0);
  });

  it("rejects an invalid email or display name", async () => {
    expect(await runCreateAdmin([], cliIO(["not-an-email", "Owner", TEST_PASSWORD, TEST_PASSWORD]))).toBe(1);
    expect(await runCreateAdmin([], cliIO(["owner@example.com", "   ", TEST_PASSWORD, TEST_PASSWORD]))).toBe(1);

    expect(await usersCollection().countDocuments()).toBe(0);
  });

  it("fails cleanly when stdin ends early", async () => {
    await expect(runCreateAdmin([], cliIO(["owner@example.com", "Owner"]))).rejects.toBeInstanceOf(PromptClosedError);

    expect(await usersCollection().countDocuments()).toBe(0);
  });

  it("rejects unknown flags, so a password can't be passed on the command line", async () => {
    await expect(runCreateAdmin(["--password", TEST_PASSWORD], cliIO())).rejects.toThrow();
  });
});

describe("reset-password", () => {
  it("sets the new password, invalidates the old one, and signs the user out everywhere", async () => {
    const userId = await insertTestUser({ email: "friend@example.com" });
    const otherId = await insertTestUser({ email: "other@example.com" });
    const first = await login("friend@example.com", TEST_PASSWORD);
    const second = await login("friend@example.com", TEST_PASSWORD);
    const other = await login("other@example.com", TEST_PASSWORD);
    expect(await sessionsCollection().countDocuments({ userId })).toBe(2);

    const io = cliIO([NEW_PASSWORD, NEW_PASSWORD]);
    expect(await runResetPassword(["--", "--email", " Friend@Example.com "], io)).toBe(0);

    expect(io.out()).toContain("Password reset for friend@example.com");
    expect(io.out()).toContain("Signed out 2 of their session(s)");
    expect(io.out() + io.err()).not.toContain(NEW_PASSWORD);

    // Old sessions are gone; the other user's session is untouched.
    expect(await sessionsCollection().countDocuments({ userId })).toBe(0);
    expect((await sessionStatus(cookiesOf(first))).json()).toMatchObject({ authenticated: false });
    expect((await sessionStatus(cookiesOf(second))).json()).toMatchObject({ authenticated: false });
    expect(await sessionsCollection().countDocuments({ userId: otherId })).toBe(1);
    expect((await sessionStatus(cookiesOf(other))).json()).toMatchObject({ authenticated: true });

    // Old password fails, new one works.
    expect((await login("friend@example.com", TEST_PASSWORD)).statusCode).toBe(401);
    expect((await login("friend@example.com", NEW_PASSWORD)).statusCode).toBe(200);
  });

  it("leaves no session for a login that verified the old password while the reset ran", async () => {
    const userId = await insertTestUser({ email: "friend@example.com" });
    // The login has already read the old hash; the reset lands during its password check.
    verifyHooks.beforeVerify = async () => {
      verifyHooks.beforeVerify = null;
      expect((await resetUserPassword("friend@example.com", NEW_PASSWORD)).ok).toBe(true);
    };

    const response = await login("friend@example.com", TEST_PASSWORD);

    expect(response.statusCode).toBe(401);
    expect(response.cookies).toHaveLength(0);
    expect(await sessionsCollection().countDocuments({ userId })).toBe(0);
  });

  it("requires --email", async () => {
    const io = cliIO([NEW_PASSWORD, NEW_PASSWORD]);

    expect(await runResetPassword([], io)).toBe(1);

    expect(io.err()).toContain("Usage");
  });

  it("refuses an unknown email before prompting", async () => {
    const io = cliIO([NEW_PASSWORD, NEW_PASSWORD]);

    expect(await runResetPassword(["--email", "nobody@example.com"], io)).toBe(1);

    expect(io.err()).toContain("No account");
    expect(io.out()).not.toContain("password");
  });

  it("refuses a pending signup", async () => {
    const userId = await insertTestUser({ email: "pending@example.com", status: "pending" });
    const before = await usersCollection().findOne({ _id: userId });

    expect(await runResetPassword(["--email", "pending@example.com"], cliIO([NEW_PASSWORD, NEW_PASSWORD]))).toBe(1);

    expect(await usersCollection().findOne({ _id: userId })).toEqual(before);
  });

  it("changes nothing when the passwords don't match", async () => {
    const userId = await insertTestUser({ email: "friend@example.com" });
    await login("friend@example.com", TEST_PASSWORD);
    const before = await usersCollection().findOne({ _id: userId });

    const io = cliIO([NEW_PASSWORD, `${NEW_PASSWORD}!`]);
    expect(await runResetPassword(["--email", "friend@example.com"], io)).toBe(1);

    expect(io.err()).toContain("do not match");
    expect(await usersCollection().findOne({ _id: userId })).toEqual(before);
    expect(await sessionsCollection().countDocuments({ userId })).toBe(1);
  });

  it("applies the signup password rule", async () => {
    await insertTestUser({ email: "friend@example.com" });

    expect(await runResetPassword(["--email", "friend@example.com"], cliIO(["short", "short"]))).toBe(1);

    expect((await login("friend@example.com", TEST_PASSWORD)).statusCode).toBe(200);
  });
});

describe("script environment", () => {
  it("needs only the database settings, not the server's", async () => {
    // A clean cwd so dotenv can't fill in the server settings from a developer's .env.
    const cwd = await mkdtemp(join(tmpdir(), "admin-scripts-env-"));
    try {
      const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
      const modules = ["create-admin", "reset-password", "run"].map((name) =>
        fileURLToPath(new URL(`../src/cli/${name}.ts`, import.meta.url)),
      );
      const script = modules.map((path) => `await import(${JSON.stringify(path)});`).join("\n");
      const result = await promisify(execFile)(
        process.execPath,
        ["--import", tsx, "--input-type=module", "-e", script],
        { cwd, env: { PATH: process.env.PATH, MONGODB_URI: "mongodb://127.0.0.1:1" } },
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }, 30_000);
});
