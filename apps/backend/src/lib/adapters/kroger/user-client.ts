/**
 * The Kroger client that acts for one signed-in user (Phase 7 T2): their
 * sign-in (the authorization-code flow with PKCE, scope `cart.basic:write`),
 * refreshing their tokens, and adding items to their Kroger cart. Two
 * implementations: the real one (user-real.ts) and the fake (user-fake.ts),
 * which `fake` mode serves and every test uses. `createKrogerUserClient`
 * (index.ts) picks one by KROGER_MODE.
 *
 * It holds no tokens. The connection service (modules/kroger/connection.ts)
 * keeps them sealed in `krogerTokens` and hands each call the one it needs.
 *
 * Nothing that changes Kroger's side is ever retried here: a code is single
 * use, a refresh that timed out may already have rotated the token, and an
 * add that timed out may already be in the cart.
 */
import { KROGER_PRODUCT_ID_PATTERN } from "@todo-app/shared/kroger";

import type { KrogerLog } from "./client";

/** What a successful token request gives. `expiresInSeconds` is the access token's lifetime. */
export type KrogerUserTokens = { accessToken: string; refreshToken: string; expiresInSeconds: number };

/**
 * One line of a cart add: Kroger's UPC and how many, always a whole number of
 * 1 or more (`checkCartItems` throws otherwise). For a product sold by weight
 * it's whole pounds: T1's `packageFit` rounds a by-weight need up to them
 * (`BY_WEIGHT_QUANTITY_IS_POUNDS`), so 1.5 lb is sent as 2.
 */
export type CartItem = { upc: string; quantity: number };

/**
 * What one `PUT /cart/add` did. Only `unknown` may have added anything; every
 * other outcome but `added` added nothing, so its items can be sent again.
 */
export type CartAddOutcome =
  | { outcome: "added" }
  /** A 4xx other than 401 and 429. `code` is Kroger's (`CART-…`) when the body names one. */
  | { outcome: "rejected"; status: number; code: string | null }
  /** 401: the access token was refused. */
  | { outcome: "unauthorized" }
  /** 429, or the day's cart budget is spent (`retryAfterMs` null). */
  | { outcome: "rateLimited"; retryAfterMs: number | null }
  /** A timeout, a dropped connection or a 5xx: the items may be in the cart. */
  | { outcome: "unknown"; cause: "timeout" | "network" | "server" };

export interface KrogerUserClient {
  /** Kroger's sign-in page for this sign-in. */
  authorizeUrl(input: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(
    input: { code: string; codeVerifier: string; redirectUri: string },
    signal?: AbortSignal,
  ): Promise<KrogerUserTokens>;
  /** New tokens for a refresh token. Kroger rotates it: the one sent is spent once this answers. */
  refresh(refreshToken: string, signal?: AbortSignal): Promise<KrogerUserTokens>;
  /**
   * Adds `items` to the cart of the account `accessToken` belongs to. It
   * throws only when nothing was sent: malformed items, a counter that failed,
   * or a caller that aborted before the call. Once the call is sent, every
   * answer, or the lack of one, is an outcome.
   */
  addToCart(accessToken: string, items: CartItem[], signal?: AbortSignal): Promise<CartAddOutcome>;
}

export type KrogerAuthErrorKind =
  /** Kroger answered `invalid_grant`: the user's grant is gone (a used code, a spent or expired refresh token). Reconnecting fixes it. */
  | "invalidGrant"
  /**
   * Anything else: a timeout, a dropped connection, a 5xx, or Kroger refusing
   * the app's own request (`invalid_client`, another 4xx). Reconnecting can't
   * fix any of these, so they never mark a link as needing it.
   */
  | "unavailable";

const AUTH_MESSAGES: Record<KrogerAuthErrorKind, string> = {
  invalidGrant: "Kroger refused the sign-in grant",
  unavailable: "Kroger's sign-in is unavailable",
};

export class KrogerAuthError extends Error {
  readonly kind: KrogerAuthErrorKind;

  constructor(kind: KrogerAuthErrorKind, options: { cause?: unknown } = {}) {
    // The message names the kind only: never a code, token or body.
    super(AUTH_MESSAGES[kind], { cause: options.cause });
    this.name = "KrogerAuthError";
    this.kind = kind;
  }
}

export function isKrogerAuthError(error: unknown, kind?: KrogerAuthErrorKind): error is KrogerAuthError {
  return error instanceof KrogerAuthError && (kind === undefined || error.kind === kind);
}

/** The adapter's log, with `error` for a request Kroger refused as misconfigured. */
export type KrogerUserLog = KrogerLog & {
  error: (fields: Record<string, unknown>, message: string) => void;
};

/**
 * Refuses items no cart call should carry, before anything is sent: none at
 * all, a UPC that isn't digits, or a quantity that isn't a whole number of 1
 * or more. Each is a bug in the caller, not something to ask Kroger about.
 */
export function checkCartItems(items: readonly CartItem[]): void {
  if (items.length === 0) throw new RangeError("A cart add needs at least one item");
  for (const item of items) {
    const problem = cartItemProblem(item);
    if (problem) throw new RangeError(problem);
  }
}

/** What's wrong with one cart item, as `checkCartItems` would refuse it, or null when nothing is. */
export function cartItemProblem(item: CartItem): string | null {
  if (!KROGER_PRODUCT_ID_PATTERN.test(item.upc)) return "A cart item's UPC must be digits";
  if (!Number.isInteger(item.quantity) || item.quantity < 1) {
    return "A cart item's quantity must be a whole number of 1 or more";
  }
  return null;
}
