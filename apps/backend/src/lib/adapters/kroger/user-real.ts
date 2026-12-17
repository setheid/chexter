/**
 * The Kroger user client that calls the live API (Phase 7 T2).
 *
 * - The sign-in page is `/connect/oauth2/authorize` with PKCE (S256) and
 *   scope `cart.basic:write` only.
 * - Token requests (the code exchange and refreshes) use the app's Basic
 *   credentials, time out after 10 s, are counted as `token`, and are never
 *   retried. What Kroger said is read from the body's `error` field, not the
 *   status alone: only `invalid_grant` means the user's grant is gone.
 *   Anything else is `unavailable`, and a 401 or other 4xx (`invalid_client`,
 *   `invalid_request`) is logged at error level, as a configuration problem.
 * - A cart add is `PUT /cart/add` with the user's bearer token, times out
 *   after 15 s, is counted as `cart` against its own daily budget, and is
 *   never retried.
 * - Logs carry the endpoint, status and duration only (and a token
 *   request's OAuth error code): never a URL with a query, a code, token,
 *   verifier, UPC or body.
 */
import { isKrogerError } from "./client";
import { KROGER_API_BASE, parseRetryAfter } from "./real";
import type { KrogerUsage } from "./usage";
import {
  checkCartItems,
  KrogerAuthError,
  type CartAddOutcome,
  type CartItem,
  type KrogerUserClient,
  type KrogerUserLog,
  type KrogerUserTokens,
} from "./user-client";

export const CART_SCOPE = "cart.basic:write";
export const TOKEN_TIMEOUT_MS = 10_000;
export const CART_TIMEOUT_MS = 15_000;

export type RealKrogerUserClientOptions = {
  clientId: string;
  clientSecret: string;
  usage: KrogerUsage;
  log: KrogerUserLog;
  /** Test seams. */
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  tokenTimeoutMs?: number;
  cartTimeoutMs?: number;
};

/** An OAuth error code as Kroger writes them (`invalid_grant`); anything else is logged as "other". */
function oauthErrorCode(body: unknown): string | null {
  const error = (body as { error?: unknown } | null)?.error;
  return typeof error === "string" ? error : null;
}

function loggableOauthCode(code: string | null): string | null {
  if (code === null) return null;
  return /^[a-z_]{1,40}$/.test(code) ? code : "other";
}

/** Kroger's cart error code (`CART-2216`), wherever the body keeps it; null when it names none. */
export function cartErrorCode(body: unknown): string | null {
  const record = body as { code?: unknown; errors?: unknown; error?: unknown } | null;
  const errors = record?.errors;
  const candidates = [
    record?.code,
    (errors as { code?: unknown } | null | undefined)?.code,
    Array.isArray(errors) ? (errors[0] as { code?: unknown } | undefined)?.code : undefined,
    (record?.error as { code?: unknown } | null | undefined)?.code,
  ];
  const code = candidates.find((value): value is string => typeof value === "string");
  // Only the shape of a code: free text from Kroger is never kept.
  return code !== undefined && /^[A-Z][A-Z0-9_]{0,15}-\d{1,8}$/.test(code) ? code : null;
}

function readJson(text: string): unknown {
  try {
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

export function createRealKrogerUserClient(options: RealKrogerUserClientOptions): KrogerUserClient {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const tokenTimeoutMs = options.tokenTimeoutMs ?? TOKEN_TIMEOUT_MS;
  const cartTimeoutMs = options.cartTimeoutMs ?? CART_TIMEOUT_MS;
  const { usage, log, clientId } = options;
  const basicAuth = `Basic ${Buffer.from(`${clientId}:${options.clientSecret}`).toString("base64")}`;

  /**
   * One token request. Never retried. A refresh token in the answer is
   * required for an exchange; a refresh that leaves it out keeps the one sent.
   */
  async function tokenRequest(
    params: Record<string, string>,
    keepRefreshToken: string | null,
    signal?: AbortSignal,
  ): Promise<KrogerUserTokens> {
    signal?.throwIfAborted();
    try {
      await usage.take("token");
    } catch (error) {
      throw new KrogerAuthError("unavailable", { cause: error });
    }
    signal?.throwIfAborted();
    const started = now();
    const timeout = AbortSignal.timeout(tokenTimeoutMs);
    let status: number;
    let body: unknown;
    try {
      const response = await fetchImpl(`${KROGER_API_BASE}/connect/oauth2/token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          Authorization: basicAuth,
        },
        body: new URLSearchParams(params).toString(),
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = response.status;
      body = readJson(await response.text());
    } catch (error) {
      const what = timeout.aborted ? "timeout" : signal?.aborted ? "aborted" : "network error";
      log.warn({ endpoint: "token", status: what, ms: now() - started }, "Kroger request failed");
      if (signal?.aborted && !timeout.aborted) throw signal.reason;
      throw new KrogerAuthError("unavailable", { cause: new Error(what, { cause: error }) });
    }
    const code = oauthErrorCode(body);
    log.info({ endpoint: "token", status, ms: now() - started }, "Kroger request");

    if (status === 200) {
      const answer = body as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
      const accessToken = answer?.access_token;
      const refreshToken = typeof answer?.refresh_token === "string" ? answer.refresh_token : keepRefreshToken;
      const expiresIn = answer?.expires_in;
      if (
        typeof accessToken === "string" &&
        accessToken !== "" &&
        refreshToken &&
        typeof expiresIn === "number" &&
        Number.isFinite(expiresIn) &&
        expiresIn > 0
      ) {
        return { accessToken, refreshToken, expiresInSeconds: expiresIn };
      }
      log.warn({ endpoint: "token" }, "Kroger response unreadable");
      throw new KrogerAuthError("unavailable", { cause: new Error("Unreadable token response") });
    }
    if (code === "invalid_grant") {
      throw new KrogerAuthError("invalidGrant", { cause: new Error(`HTTP ${status}`) });
    }
    if (status >= 400 && status < 500 && status !== 429) {
      // The app's own request was refused: its credentials (a rotated secret not yet deployed), or a bug here.
      // The user can't fix either by reconnecting, so the link is left alone.
      log.error(
        { endpoint: "token", status, error: loggableOauthCode(code) },
        "Kroger refused the app's token request; check its configuration",
      );
    }
    throw new KrogerAuthError("unavailable", { cause: new Error(`HTTP ${status}`) });
  }

  return {
    authorizeUrl({ state, codeChallenge, redirectUri }) {
      const query = new URLSearchParams({
        scope: CART_SCOPE,
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      });
      return `${KROGER_API_BASE}/connect/oauth2/authorize?${query.toString()}`;
    },

    exchangeCode({ code, codeVerifier, redirectUri }, signal) {
      return tokenRequest(
        { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: codeVerifier },
        null,
        signal,
      );
    },

    refresh(refreshToken, signal) {
      return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }, refreshToken, signal);
    },

    async addToCart(accessToken: string, items: CartItem[], signal?: AbortSignal): Promise<CartAddOutcome> {
      checkCartItems(items);
      signal?.throwIfAborted();
      try {
        await usage.take("cart");
      } catch (error) {
        if (isKrogerError(error, "budget")) return { outcome: "rateLimited", retryAfterMs: null };
        throw error;
      }
      // Nothing is sent once the caller has gone.
      signal?.throwIfAborted();
      const started = now();
      const timeout = AbortSignal.timeout(cartTimeoutMs);
      let response: Response;
      try {
        response = await fetchImpl(`${KROGER_API_BASE}/cart/add`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ items: items.map(({ upc, quantity }) => ({ upc, quantity })) }),
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch {
        // Sent, or perhaps sent: whether Kroger added the items can't be known. A caller's abort is a dropped
        // connection too, from Kroger's side.
        const cause = timeout.aborted ? "timeout" : "network";
        log.warn({ endpoint: "cart", status: cause, ms: now() - started }, "Kroger request failed");
        return { outcome: "unknown", cause };
      }
      const { status } = response;
      log.info({ endpoint: "cart", status, ms: now() - started }, "Kroger request");
      if (status >= 200 && status < 300) {
        response.body?.cancel().catch(() => {});
        return { outcome: "added" };
      }
      if (status === 401) {
        response.body?.cancel().catch(() => {});
        return { outcome: "unauthorized" };
      }
      if (status === 429) {
        response.body?.cancel().catch(() => {});
        return {
          outcome: "rateLimited",
          retryAfterMs: parseRetryAfter(response.headers.get("retry-after"), now()) ?? null,
        };
      }
      if (status >= 400 && status < 500) {
        // The status settles it: nothing was added. A body that fails to arrive only loses the code.
        let code: string | null = null;
        try {
          code = cartErrorCode(readJson(await response.text()));
        } catch {
          code = null;
        }
        return { outcome: "rejected", status, code };
      }
      // A 5xx, or a status no cart add should answer with (a redirect): it may have been added.
      response.body?.cancel().catch(() => {});
      return { outcome: "unknown", cause: "server" };
    },
  };
}
