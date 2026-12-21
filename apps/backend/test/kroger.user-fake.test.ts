import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  FAKE_PRODUCTS,
  FAKE_REFUSED_CODE,
  FAKE_REFUSED_UPC,
  FAKE_UNCONFIRMED_UPC,
} from "../src/lib/adapters/kroger/fake-catalog";
import { KROGER_SIGN_IN_MAX_AGE_MS } from "../src/db/collections";
import { isKrogerAuthError } from "../src/lib/adapters/kroger/user-client";
import { FAKE_SIGN_IN_PATH, FAKE_SIGN_INS_MAX, FakeKrogerUserClient } from "../src/lib/adapters/kroger/user-fake";

const REDIRECT = "http://localhost:3101/api/kroger/callback";
const VERIFIER = "a-verifier-made-up-for-this-test-a-verifier";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const MILK = FAKE_PRODUCTS.find((product) => product.description === "Kroger® 2% Reduced Fat Milk")!.upc;
const EGGS = FAKE_PRODUCTS.find((product) => product.description === "Kroger® Grade A Large Eggs")!.upc;

async function authKind(promise: Promise<unknown>) {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return isKrogerAuthError(error) ? error.kind : String(error);
  }
}

/** A fake with one sign-in finished, at a clock the test moves. */
async function signedIn(options: { lifetime?: number } = {}) {
  let now = new Date("2026-12-17T12:00:00.000Z");
  const fake = new FakeKrogerUserClient({ now: () => now, accessTokenLifetimeSeconds: options.lifetime });
  fake.authorizeUrl({ state: "state-1", codeChallenge: CHALLENGE, redirectUri: REDIRECT });
  const { code } = fake.issueCode("state-1")!;
  const tokens = await fake.exchangeCode({ code, codeVerifier: VERIFIER, redirectUri: REDIRECT });
  return { fake, tokens, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

describe("fake Kroger user client", () => {
  it("adds its two cart products after the earlier ones, so no earlier UPC moves", () => {
    // Phase 7 T4 appended one product after them.
    expect(FAKE_PRODUCTS.slice(59, 61).map((product) => product.upc)).toEqual([FAKE_UNCONFIRMED_UPC, FAKE_REFUSED_UPC]);
    expect(FAKE_UNCONFIRMED_UPC).toBe("0000000000060");
    expect(FAKE_REFUSED_UPC).toBe("0000000000061");
  });

  it("points its sign-in at its own page on the callback's origin, and knows only the states it started", () => {
    const fake = new FakeKrogerUserClient();
    const url = new URL(fake.authorizeUrl({ state: "state-1", codeChallenge: CHALLENGE, redirectUri: REDIRECT }));
    expect(url.origin + url.pathname).toBe(`http://localhost:3101${FAKE_SIGN_IN_PATH}`);
    expect(url.searchParams.get("state")).toBe("state-1");
    const issued = fake.issueCode("state-1");
    expect(issued?.redirectUri).toBe(REDIRECT);
    expect(issued?.code).toMatch(/^fake-code-/);
    expect(fake.issueCode("state-2")).toBeNull();
  });

  it("takes a code once, and only with its verifier and callback", async () => {
    const fake = new FakeKrogerUserClient();
    fake.authorizeUrl({ state: "state-1", codeChallenge: CHALLENGE, redirectUri: REDIRECT });
    const wrongVerifier = fake.issueCode("state-1")!.code;
    expect(
      await authKind(fake.exchangeCode({ code: wrongVerifier, codeVerifier: `${VERIFIER}x`, redirectUri: REDIRECT })),
    ).toBe("invalidGrant");
    const wrongCallback = fake.issueCode("state-1")!.code;
    expect(
      await authKind(fake.exchangeCode({ code: wrongCallback, codeVerifier: VERIFIER, redirectUri: `${REDIRECT}x` })),
    ).toBe("invalidGrant");
    const good = fake.issueCode("state-1")!.code;
    const tokens = await fake.exchangeCode({ code: good, codeVerifier: VERIFIER, redirectUri: REDIRECT });
    expect(tokens.accessToken).toMatch(/^fake-access-/);
    expect(tokens.refreshToken).toMatch(/^fake-refresh-/);
    expect(tokens.expiresInSeconds).toBe(1800);
    expect(await authKind(fake.exchangeCode({ code: good, codeVerifier: VERIFIER, redirectUri: REDIRECT }))).toBe(
      "invalidGrant",
    );
    expect(
      await authKind(fake.exchangeCode({ code: "never-issued", codeVerifier: VERIFIER, redirectUri: REDIRECT })),
    ).toBe("invalidGrant");
  });

  it("rotates both tokens on a refresh and spends the old refresh token", async () => {
    const { fake, tokens } = await signedIn();
    const fresh = await fake.refresh(tokens.refreshToken);
    expect(fresh.refreshToken).not.toBe(tokens.refreshToken);
    expect(fresh.accessToken).not.toBe(tokens.accessToken);
    expect(await authKind(fake.refresh(tokens.refreshToken))).toBe("invalidGrant");
    expect(fake.issued).toEqual([tokens, fresh]);
    // The old access token is no longer good either.
    expect(await fake.addToCart(tokens.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({ outcome: "unauthorized" });
    expect(await fake.addToCart(fresh.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({ outcome: "added" });
  });

  it("refuses an access token past its lifetime", async () => {
    const { fake, tokens, advance } = await signedIn({ lifetime: 60 });
    expect(await fake.addToCart(tokens.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({ outcome: "added" });
    advance(60_000);
    expect(await fake.addToCart(tokens.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({ outcome: "unauthorized" });
  });

  it("keeps a cart per sign-in, adding to what's there", async () => {
    const { fake, tokens } = await signedIn();
    await fake.addToCart(tokens.accessToken, [
      { upc: MILK, quantity: 1 },
      { upc: EGGS, quantity: 2 },
    ]);
    await fake.addToCart(tokens.accessToken, [{ upc: MILK, quantity: 2 }]);
    const fresh = await fake.refresh(tokens.refreshToken);
    expect(fake.cartOf(fresh.accessToken)).toEqual([
      { upc: MILK, quantity: 3 },
      { upc: EGGS, quantity: 2 },
    ]);
    expect(fake.cartOf(tokens.refreshToken)).toEqual(fake.cartOf(fresh.accessToken));
    expect(fake.cartOf("someone-else")).toEqual([]);
  });

  it("refuses a call holding the refused soda, adding none of its items", async () => {
    const { fake, tokens } = await signedIn();
    expect(
      await fake.addToCart(tokens.accessToken, [
        { upc: MILK, quantity: 1 },
        { upc: FAKE_REFUSED_UPC, quantity: 1 },
      ]),
    ).toEqual({
      outcome: "rejected",
      status: 400,
      code: FAKE_REFUSED_CODE,
    });
    expect(fake.cartOf(tokens.accessToken)).toEqual([]);
  });

  it("answers a call holding the unconfirmed crackers as unknown, though it added them", async () => {
    const { fake, tokens } = await signedIn();
    expect(
      await fake.addToCart(tokens.accessToken, [
        { upc: MILK, quantity: 1 },
        { upc: FAKE_UNCONFIRMED_UPC, quantity: 1 },
      ]),
    ).toEqual({
      outcome: "unknown",
      cause: "timeout",
    });
    expect(fake.cartOf(tokens.accessToken)).toEqual([
      { upc: MILK, quantity: 1 },
      { upc: FAKE_UNCONFIRMED_UPC, quantity: 1 },
    ]);
  });

  it("fails the next call of a kind as told, once, changing nothing, and logs every call", async () => {
    const { fake, tokens } = await signedIn();
    fake.failNext({ call: "addToCart", as: { outcome: "rateLimited", retryAfterMs: 5000 } });
    fake.failNext({ call: "refresh", as: "unavailable" });
    expect(await authKind(fake.refresh(tokens.refreshToken))).toBe("unavailable");
    expect(await fake.addToCart(tokens.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({
      outcome: "rateLimited",
      retryAfterMs: 5000,
    });
    expect(fake.cartOf(tokens.accessToken)).toEqual([]);
    // The failed refresh spent nothing.
    expect(await authKind(fake.refresh(tokens.refreshToken))).toBe("resolved");
    expect(fake.calls.map((call) => call.call)).toEqual([
      "authorizeUrl",
      "exchangeCode",
      "refresh",
      "addToCart",
      "refresh",
    ]);
  });

  it("forgets its calls, queued faults and beforeReply on reset, keeping its sign-ins", async () => {
    const { fake, tokens } = await signedIn();
    fake.failNext({ call: "addToCart", as: { outcome: "rateLimited", retryAfterMs: null } });
    fake.failNext({ call: "refresh", as: "invalidGrant" });
    const replied: string[] = [];
    fake.beforeReply = (call) => void replied.push(call.call);
    fake.reset();
    expect(fake.calls).toEqual([]);
    expect(await fake.addToCart(tokens.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({ outcome: "added" });
    expect(await authKind(fake.refresh(tokens.refreshToken))).toBe("resolved");
    expect(replied).toEqual([]);
  });
});

describe("the fake's memory, on a long-running server", () => {
  /** Starts a sign-in and gets its code from the page, as the browser would. */
  function startAndIssue(fake: FakeKrogerUserClient, state: string) {
    fake.authorizeUrl({ state, codeChallenge: CHALLENGE, redirectUri: REDIRECT });
    return fake.issueCode(state)!.code;
  }

  it("forgets a used code and the sign-in it finished", async () => {
    const fake = new FakeKrogerUserClient();
    const code = startAndIssue(fake, "state-1");
    await fake.exchangeCode({ code, codeVerifier: VERIFIER, redirectUri: REDIRECT });
    expect(fake.issueCode("state-1")).toBeNull();
    expect(await authKind(fake.exchangeCode({ code, codeVerifier: VERIFIER, redirectUri: REDIRECT }))).toBe(
      "invalidGrant",
    );
  });

  it("forgets a sign-in and its codes once the app's own pending sign-in has expired", async () => {
    let now = new Date("2026-12-17T12:00:00.000Z");
    const fake = new FakeKrogerUserClient({ now: () => now });
    const code = startAndIssue(fake, "state-1");
    now = new Date(now.getTime() + KROGER_SIGN_IN_MAX_AGE_MS - 1);
    expect(fake.issueCode("state-1")).not.toBeNull();
    now = new Date(now.getTime() + 2);
    expect(await authKind(fake.exchangeCode({ code, codeVerifier: VERIFIER, redirectUri: REDIRECT }))).toBe(
      "invalidGrant",
    );
    expect(fake.issueCode("state-1")).toBeNull();
  });

  it("keeps no calls, token pairs or past tokens without keepHistory, and still works", async () => {
    const fake = new FakeKrogerUserClient({ keepHistory: false });
    const first = await fake.exchangeCode({
      code: startAndIssue(fake, "state-1"),
      codeVerifier: VERIFIER,
      redirectUri: REDIRECT,
    });
    const fresh = await fake.refresh(first.refreshToken);
    expect(await fake.addToCart(fresh.accessToken, [{ upc: MILK, quantity: 1 }])).toEqual({ outcome: "added" });
    expect(fake.calls).toEqual([]);
    expect(fake.issued).toEqual([]);
    expect(fake.cartOf(fresh.refreshToken)).toEqual([{ upc: MILK, quantity: 1 }]);
    expect(fake.cartOf(first.accessToken)).toEqual([]);
    expect(await authKind(fake.refresh(first.refreshToken))).toBe("invalidGrant");
  });

  it(`keeps at most ${FAKE_SIGN_INS_MAX} finished sign-ins, dropping the oldest`, async () => {
    const fake = new FakeKrogerUserClient({ keepHistory: false });
    const signIn = (state: string) =>
      fake.exchangeCode({ code: startAndIssue(fake, state), codeVerifier: VERIFIER, redirectUri: REDIRECT });
    const oldest = await signIn("state-0");
    const second = await signIn("state-1");
    for (let index = 2; index <= FAKE_SIGN_INS_MAX; index++) await signIn(`state-${index}`);
    expect(await authKind(fake.refresh(oldest.refreshToken))).toBe("invalidGrant");
    expect(await authKind(fake.refresh(second.refreshToken))).toBe("resolved");
  });
});
