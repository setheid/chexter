/**
 * A Kroger user client with no Kroger behind it (Phase 7 T2), served when
 * KROGER_MODE is `fake` and used by every test. It behaves as the real flow
 * does, so the connection service is tested against the same rules:
 *
 * - `authorizeUrl` points at the app's own fake sign-in page
 *   (`/api/kroger/fake-sign-in`, on the callback's origin), whose Allow link
 *   carries a code from `issueCode`.
 * - A code is good once, and only with the verifier whose S256 challenge the
 *   sign-in started with and the same callback; anything else is
 *   `invalidGrant`, as Kroger answers.
 * - Tokens are `fake-…`. Access tokens last `accessTokenLifetimeSeconds` by
 *   the fake's clock. Each refresh rotates both tokens and spends the old
 *   refresh token, so refreshing with it again is `invalidGrant`.
 * - Each sign-in has its own cart. Adding `FAKE_UNCONFIRMED_UPC` adds the
 *   call's items and answers `unknown` (a timeout: the answer was lost).
 *   Adding `FAKE_REFUSED_UPC` answers `rejected` (400, `FAKE_REFUSED_CODE`)
 *   and adds none of the call's items, so tests can check
 *   CART_REJECT_ADDS_NOTHING either way.
 * - `failNext` makes the next call of a kind fail as told, `calls` logs each
 *   call, `issued` each token pair given out, and `beforeReply` lets a test
 *   act between a call's effect and its answer.
 *
 * Its state is in memory, so fake links don't outlive the process (nor do
 * their sealed tokens: fake mode's key is random per process too).
 */
import { createHash, randomBytes } from "node:crypto";

import { FAKE_REFUSED_CODE, FAKE_REFUSED_UPC, FAKE_UNCONFIRMED_UPC } from "./fake-catalog";
import {
  checkCartItems,
  KrogerAuthError,
  type CartAddOutcome,
  type CartItem,
  type KrogerAuthErrorKind,
  type KrogerUserClient,
  type KrogerUserTokens,
} from "./user-client";

/** The fake's sign-in page, on the callback's origin. */
export const FAKE_SIGN_IN_PATH = "/api/kroger/fake-sign-in";

export const FAKE_ACCESS_TOKEN_LIFETIME_SECONDS = 1800;

export type FakeKrogerUserCall =
  | { call: "authorizeUrl"; state: string; codeChallenge: string; redirectUri: string }
  | { call: "exchangeCode"; code: string; codeVerifier: string; redirectUri: string }
  | { call: "refresh"; refreshToken: string }
  | { call: "addToCart"; accessToken: string; items: CartItem[] };

/** What the next call of a kind does instead of its usual answer. A failed call changes nothing. */
export type FakeKrogerUserFault =
  { call: "exchangeCode" | "refresh"; as: KrogerAuthErrorKind } | { call: "addToCart"; as: CartAddOutcome };

type Pending = { codeChallenge: string; redirectUri: string };

type Family = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Every token this sign-in has had, so a test can find its cart by any of them. */
  tokens: Set<string>;
  cart: Map<string, number>;
};

function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function fakeToken(kind: "access" | "refresh"): string {
  return `fake-${kind}-${randomBytes(12).toString("base64url")}`;
}

export class FakeKrogerUserClient implements KrogerUserClient {
  readonly calls: FakeKrogerUserCall[] = [];
  /** Every token pair the fake has given out, oldest first. */
  readonly issued: KrogerUserTokens[] = [];
  now: () => Date;
  accessTokenLifetimeSeconds: number;
  /** Test seam: runs after a call has had its effect and before it answers. */
  beforeReply: ((call: FakeKrogerUserCall) => Promise<void> | void) | null = null;
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, Pending & { used: boolean }>();
  private readonly families: Family[] = [];
  private readonly faults: FakeKrogerUserFault[] = [];

  constructor(options: { now?: () => Date; accessTokenLifetimeSeconds?: number } = {}) {
    this.now = options.now ?? (() => new Date());
    this.accessTokenLifetimeSeconds = options.accessTokenLifetimeSeconds ?? FAKE_ACCESS_TOKEN_LIFETIME_SECONDS;
  }

  /** The next call of `fault.call` fails as told, once. Faults queue in order. */
  failNext(fault: FakeKrogerUserFault): void {
    this.faults.push(fault);
  }

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    this.calls.push({ call: "authorizeUrl", ...input });
    this.pending.set(input.state, { codeChallenge: input.codeChallenge, redirectUri: input.redirectUri });
    const url = new URL(FAKE_SIGN_IN_PATH, input.redirectUri);
    url.searchParams.set("state", input.state);
    return url.toString();
  }

  /**
   * For the fake sign-in page: a fresh code for a sign-in `authorizeUrl`
   * started, and the callback its links go to; null for a state it never saw.
   */
  issueCode(state: string): { code: string; redirectUri: string } | null {
    const pending = this.pending.get(state);
    if (!pending) return null;
    const code = `fake-code-${randomBytes(12).toString("base64url")}`;
    this.codes.set(code, { ...pending, used: false });
    return { code, redirectUri: pending.redirectUri };
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    signal?: AbortSignal,
  ): Promise<KrogerUserTokens> {
    const call: FakeKrogerUserCall = { call: "exchangeCode", ...input };
    this.calls.push(call);
    signal?.throwIfAborted();
    this.throwFault("exchangeCode");
    const issued = this.codes.get(input.code);
    if (
      !issued ||
      issued.used ||
      issued.codeChallenge !== s256(input.codeVerifier) ||
      issued.redirectUri !== input.redirectUri
    ) {
      throw new KrogerAuthError("invalidGrant");
    }
    issued.used = true;
    const family: Family = { accessToken: "", refreshToken: "", expiresAt: 0, tokens: new Set(), cart: new Map() };
    this.families.push(family);
    const tokens = this.rotate(family);
    await this.beforeReply?.(call);
    return tokens;
  }

  async refresh(refreshToken: string, signal?: AbortSignal): Promise<KrogerUserTokens> {
    const call: FakeKrogerUserCall = { call: "refresh", refreshToken };
    this.calls.push(call);
    signal?.throwIfAborted();
    this.throwFault("refresh");
    const family = this.families.find((f) => f.refreshToken === refreshToken);
    if (!family) throw new KrogerAuthError("invalidGrant");
    const tokens = this.rotate(family);
    await this.beforeReply?.(call);
    return tokens;
  }

  async addToCart(accessToken: string, items: CartItem[], signal?: AbortSignal): Promise<CartAddOutcome> {
    checkCartItems(items);
    signal?.throwIfAborted();
    const call: FakeKrogerUserCall = { call: "addToCart", accessToken, items: items.map((item) => ({ ...item })) };
    this.calls.push(call);
    const fault = this.takeFault("addToCart");
    let outcome: CartAddOutcome;
    const family = this.families.find((f) => f.accessToken === accessToken);
    if (fault) {
      outcome = fault.as;
    } else if (!family || this.now().getTime() >= family.expiresAt) {
      outcome = { outcome: "unauthorized" };
    } else if (items.some((item) => item.upc === FAKE_REFUSED_UPC)) {
      outcome = { outcome: "rejected", status: 400, code: FAKE_REFUSED_CODE };
    } else {
      for (const item of items) family.cart.set(item.upc, (family.cart.get(item.upc) ?? 0) + item.quantity);
      outcome = items.some((item) => item.upc === FAKE_UNCONFIRMED_UPC)
        ? { outcome: "unknown", cause: "timeout" }
        : { outcome: "added" };
    }
    await this.beforeReply?.(call);
    return outcome;
  }

  /** The cart of the sign-in `token` (any access or refresh token it has had) belongs to, in the order first added. */
  cartOf(token: string): CartItem[] {
    const family = this.families.find((f) => f.tokens.has(token));
    return family ? [...family.cart].map(([upc, quantity]) => ({ upc, quantity })) : [];
  }

  private rotate(family: Family): KrogerUserTokens {
    family.accessToken = fakeToken("access");
    family.refreshToken = fakeToken("refresh");
    family.expiresAt = this.now().getTime() + this.accessTokenLifetimeSeconds * 1000;
    family.tokens.add(family.accessToken).add(family.refreshToken);
    const tokens = {
      accessToken: family.accessToken,
      refreshToken: family.refreshToken,
      expiresInSeconds: this.accessTokenLifetimeSeconds,
    };
    this.issued.push(tokens);
    return { ...tokens };
  }

  private takeFault<C extends FakeKrogerUserFault["call"]>(call: C): Extract<FakeKrogerUserFault, { call: C }> | null {
    const index = this.faults.findIndex((fault) => fault.call === call);
    if (index < 0) return null;
    const [fault] = this.faults.splice(index, 1);
    return fault as Extract<FakeKrogerUserFault, { call: C }>;
  }

  private throwFault(call: "exchangeCode" | "refresh"): void {
    const fault = this.takeFault(call);
    if (fault) throw new KrogerAuthError(fault.as);
  }
}
