/**
 * Whether the Kroger cart sign-in is on (Phase 7 T2), with which key and
 * which callback. It never stops startup: every local `.env` made before T2
 * holds the probe's old `/kroger/callback`, and a deploy without the cart's
 * settings should still offer everything else, the cart's dry run included.
 *
 * - `off`: no sign-in.
 * - `real`: on only with both TOKEN_ENC_KEY and a KROGER_REDIRECT_URI that
 *   follows `redirectUriProblem`'s rule. Otherwise a warning says why, and
 *   it's off: the connect routes 404 and the session's `krogerCart` is false.
 * - `fake`: always on. The callback defaults to FRONTEND_ORIGIN's (Vite
 *   proxies `/api` in development); a set value that breaks the rule is
 *   ignored with a warning. With no key, a random one is made for this
 *   process, with a warning, so fake links don't outlive a restart.
 *
 * Warnings name the setting and the reason, never the value.
 */
import { randomBytes } from "node:crypto";

import { parseTokenEncKey, TOKEN_ENC_KEY_BYTES } from "../lib/token-cipher";

/** Where Kroger sends the user back. Registered in Kroger's developer portal for each host (C1). */
export const KROGER_CALLBACK_PATH = "/api/kroger/callback";

export type KrogerCartSettings = {
  /** TOKEN_ENC_KEY, decoded. */
  key: Buffer;
  /** The callback Kroger redirects to, exactly as registered with Kroger. */
  redirectUri: string;
};

export type KrogerCartEnv = {
  mode: "real" | "fake" | "off";
  tokenEncKey: string | undefined;
  redirectUri: string | undefined;
  frontendOrigin: string;
};

type WarnLog = { warn: (fields: Record<string, unknown>, message: string) => void };

function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

/**
 * Why `value` can't be the callback, or null when it can: it must be an
 * absolute URL whose path is KROGER_CALLBACK_PATH, on https unless its host is
 * localhost or 127.0.0.1, with no query, fragment or credentials (the
 * callback adds its own query, and OAuth forbids a fragment).
 */
export function redirectUriProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "not an absolute URL";
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalHost(url.hostname))) {
    return "not https (only localhost may use http)";
  }
  if (url.pathname !== KROGER_CALLBACK_PATH) return `path isn't ${KROGER_CALLBACK_PATH}`;
  if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return "has a query, fragment or credentials";
  }
  return null;
}

export function krogerCartSettings(
  input: KrogerCartEnv,
  log: WarnLog,
  makeKey: () => Buffer = () => randomBytes(TOKEN_ENC_KEY_BYTES),
): KrogerCartSettings | null {
  if (input.mode === "off") return null;
  // The env schema refuses a malformed key at startup; read again so a caller that skips it gets null, not a throw.
  const key = input.tokenEncKey === undefined ? null : parseTokenEncKey(input.tokenEncKey);
  const problem = input.redirectUri === undefined ? null : redirectUriProblem(input.redirectUri);

  if (input.mode === "real") {
    const reasons: string[] = [];
    if (!key) reasons.push("TOKEN_ENC_KEY isn't set");
    if (input.redirectUri === undefined) reasons.push("KROGER_REDIRECT_URI isn't set");
    else if (problem) reasons.push(`KROGER_REDIRECT_URI: ${problem}`);
    if (!key || input.redirectUri === undefined || problem) {
      log.warn({ reasons }, "Kroger cart sign-in is off; carts can be built but not sent");
      return null;
    }
    return { key, redirectUri: input.redirectUri };
  }

  let redirectUri = `${new URL(input.frontendOrigin).origin}${KROGER_CALLBACK_PATH}`;
  if (input.redirectUri !== undefined) {
    if (problem) {
      log.warn(
        { reason: `KROGER_REDIRECT_URI: ${problem}` },
        "Kroger redirect ignored in fake mode; using FRONTEND_ORIGIN's",
      );
    } else {
      redirectUri = input.redirectUri;
    }
  }
  if (!key) {
    log.warn({}, "TOKEN_ENC_KEY isn't set; fake Kroger links last until the server restarts");
  }
  return { key: key ?? makeKey(), redirectUri };
}
