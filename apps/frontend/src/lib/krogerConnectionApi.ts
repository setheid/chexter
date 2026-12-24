/**
 * The user's Kroger account, for the cart (Phase 7 T2's routes, shown by T7).
 * Only lazy chunks import this module (Preferences and the Kroger cart), so
 * its schemas stay out of the entry chunk.
 *
 * Every reply is `no-store`, so offline these fail rather than answer from a
 * cache.
 */
import {
  connectKrogerRequestSchema,
  connectKrogerResponseSchema,
  krogerConnectionResponseSchema,
  type KrogerConnectionResponse,
  type KrogerReturnTo,
} from "@todo-app/shared/kroger-connection";

import { request } from "./api";

export async function getKrogerConnection(signal?: AbortSignal): Promise<KrogerConnectionResponse> {
  return request("/kroger/connection", { method: "GET", signal }, krogerConnectionResponseSchema);
}

/**
 * The address of Kroger's sign-in, which comes back to `returnTo`
 * (lib/krogerReturn.ts reads the outcome). A 429 says when to try again; a
 * 409, that the user turned Kroger off.
 */
export async function getKrogerSignIn(returnTo: KrogerReturnTo): Promise<string> {
  const body = connectKrogerRequestSchema.parse({ returnTo });
  const { authorizeUrl } = await request(
    "/kroger/connect",
    { method: "POST", body: JSON.stringify(body) },
    connectKrogerResponseSchema,
  );
  return authorizeUrl;
}

/** Leaves the app for Kroger's sign-in. */
export function leaveForKroger(authorizeUrl: string): void {
  window.location.assign(authorizeUrl);
}

/** Forgets the user's Kroger sign-in. */
export async function disconnectKroger(): Promise<void> {
  await request("/kroger/disconnect", { method: "POST" }, { parse: () => undefined });
}
