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
 * their sealed tokens: fake mode's key is random per process too). It stays
 * bounded on a long-running dev or e2e server:
 * - A code is forgotten once used, and a started sign-in once one of its
 *   codes is. Either is forgotten anyway past KROGER_SIGN_IN_MAX_AGE_MS, when
 *   the app's own pending sign-in has expired.
 * - It keeps at most FAKE_SIGN_INS_MAX finished sign-ins, dropping the
 *   oldest. A dropped one's tokens are unknown to it, as a revoked grant's are.
 * - `keepHistory: false` (as the app builds it) keeps no `calls` or `issued`,
 *   and only each sign-in's current tokens, so `cartOf` takes only those.
 */
import { createHash, randomBytes } from "node:crypto";

import { KROGER_SIGN_IN_MAX_AGE_MS } from "../../../db/collections";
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

/** The most finished sign-ins the fake keeps; past it, the oldest is dropped. */
export const FAKE_SIGN_INS_MAX = 1000;

export type FakeKrogerUserCall =
  | { call: "authorizeUrl"; state: string; codeChallenge: string; redirectUri: string }
  | { call: "exchangeCode"; code: string; codeVerifier: string; redirectUri: string }
  | { call: "refresh"; refreshToken: string }
  | { call: "addToCart"; accessToken: string; items: CartItem[] };

/** What the next call of a kind does instead of its usual answer. A failed call changes nothing. */
export type FakeKrogerUserFault =
  { call: "exchangeCode" | "refresh"; as: KrogerAuthErrorKind } | { call: "addToCart"; as: CartAddOutcome };

/** A sign-in `authorizeUrl` started, by its state. */
type Pending = { codeChallenge: string; redirectUri: string; startedAt: number };

/** A code the sign-in page gave out, with the sign-in it's for. */
type IssuedCode = { state: string; codeChallenge: string; redirectUri: string; issuedAt: number };

type Family = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Every token this sign-in has had (only its current two without `keepHistory`), so `cartOf` takes any of them. */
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
  /** Every call, oldest first; empty without `keepHistory`. */
  readonly calls: FakeKrogerUserCall[] = [];
  /** Every token pair the fake has given out, oldest first; empty without `keepHistory`. */
  readonly issued: KrogerUserTokens[] = [];
  now: () => Date;
  accessTokenLifetimeSeconds: number;
  /** Test seam: runs after a call has had its effect and before it answers. */
  beforeReply: ((call: FakeKrogerUserCall) => Promise<void> | void) | null = null;
  private readonly keepHistory: boolean;
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, IssuedCode>();
  private readonly families: Family[] = [];
  private readonly faults: FakeKrogerUserFault[] = [];

  /**
   * `keepHistory` (on by default, for tests) keeps `calls`, `issued` and every
   * token each sign-in has had. The app turns it off, so its memory doesn't
   * grow with each call.
   */
  constructor(options: { now?: () => Date; accessTokenLifetimeSeconds?: number; keepHistory?: boolean } = {}) {
    this.now = options.now ?? (() => new Date());
    this.accessTokenLifetimeSeconds = options.accessTokenLifetimeSeconds ?? FAKE_ACCESS_TOKEN_LIFETIME_SECONDS;
    this.keepHistory = options.keepHistory ?? true;
  }

  /** The next call of `fault.call` fails as told, once. Faults queue in order. */
  failNext(fault: FakeKrogerUserFault): void {
    this.faults.push(fault);
  }

  /**
   * For a test's setup, on a fake shared across tests: forgets the calls, the
   * faults still queued and `beforeReply`, so nothing one test left carries
   * into the next. Sign-ins and their carts are kept.
   */
  reset(): void {
    this.calls.length = 0;
    this.faults.length = 0;
    this.beforeReply = null;
  }

  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string {
    this.record({ call: "authorizeUrl", ...input });
    this.forgetExpired();
    this.pending.set(input.state, {
      codeChallenge: input.codeChallenge,
      redirectUri: input.redirectUri,
      startedAt: this.now().getTime(),
    });
    const url = new URL(FAKE_SIGN_IN_PATH, input.redirectUri);
    url.searchParams.set("state", input.state);
    return url.toString();
  }

  /**
   * For the fake sign-in page: a fresh code for a sign-in `authorizeUrl`
   * started, and the callback its links go to; null for a state it never saw.
   */
  issueCode(state: string): { code: string; redirectUri: string } | null {
    this.forgetExpired();
    const pending = this.pending.get(state);
    if (!pending) return null;
    const code = `fake-code-${randomBytes(12).toString("base64url")}`;
    const { codeChallenge, redirectUri } = pending;
    this.codes.set(code, { state, codeChallenge, redirectUri, issuedAt: this.now().getTime() });
    return { code, redirectUri };
  }

  async exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    signal?: AbortSignal,
  ): Promise<KrogerUserTokens> {
    const call: FakeKrogerUserCall = { call: "exchangeCode", ...input };
    this.record(call);
    signal?.throwIfAborted();
    this.throwFault("exchangeCode");
    this.forgetExpired();
    const issued = this.codes.get(input.code);
    if (!issued || issued.codeChallenge !== s256(input.codeVerifier) || issued.redirectUri !== input.redirectUri) {
      throw new KrogerAuthError("invalidGrant");
    }
    // Good once: a used code is forgotten, so using it again is invalidGrant, as an unknown one is.
    this.codes.delete(input.code);
    this.pending.delete(issued.state);
    const family: Family = { accessToken: "", refreshToken: "", expiresAt: 0, tokens: new Set(), cart: new Map() };
    this.families.push(family);
    if (this.families.length > FAKE_SIGN_INS_MAX) this.families.shift();
    const tokens = this.rotate(family);
    await this.beforeReply?.(call);
    return tokens;
  }

  async refresh(refreshToken: string, signal?: AbortSignal): Promise<KrogerUserTokens> {
    const call: FakeKrogerUserCall = { call: "refresh", refreshToken };
    this.record(call);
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
    this.record(call);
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
    if (!this.keepHistory) family.tokens.clear();
    family.tokens.add(family.accessToken).add(family.refreshToken);
    const tokens = {
      accessToken: family.accessToken,
      refreshToken: family.refreshToken,
      expiresInSeconds: this.accessTokenLifetimeSeconds,
    };
    if (this.keepHistory) this.issued.push(tokens);
    return { ...tokens };
  }

  private record(call: FakeKrogerUserCall): void {
    if (this.keepHistory) this.calls.push(call);
  }

  /** Forgets started sign-ins and codes past KROGER_SIGN_IN_MAX_AGE_MS: the app's pending sign-in for each has expired. */
  private forgetExpired(): void {
    const oldest = this.now().getTime() - KROGER_SIGN_IN_MAX_AGE_MS;
    for (const [state, pending] of this.pending) if (pending.startedAt < oldest) this.pending.delete(state);
    for (const [code, issued] of this.codes) if (issued.issuedAt < oldest) this.codes.delete(code);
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
