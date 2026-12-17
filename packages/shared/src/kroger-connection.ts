/**
 * Signing in to Kroger for the cart (Phase 7 T2): what `/api/kroger/connect`
 * and `/api/kroger/connection` carry, and the query the callback's redirect
 * back to the app sets. The backend's connection service and routes serve it;
 * Preferences' Kroger account section and the cart's Send show it (T7).
 *
 * Values that may grow (the connection's status) are read as plain strings in
 * the response schemas, so a tab on an older build still parses a value a
 * newer server writes (the lesson of #18). The server writes them from the
 * typed constants below.
 *
 * Its own module, imported as `@todo-app/shared/kroger-connection`, so its
 * schemas load with the screens that use them, not in the entry chunk.
 */
import { z } from "zod";

/** Where the app opens once Kroger sends the user back. */
export const KROGER_RETURN_TO = ["cart", "preferences"] as const;
export type KrogerReturnTo = (typeof KROGER_RETURN_TO)[number];

/**
 * How a sign-in ended:
 * - `linked`: the account is connected;
 * - `declined`: the user pressed Deny (or its like) on Kroger's page;
 * - `failed`: anything else, such as an expired or used sign-in, no session,
 *   or Kroger refusing or failing the exchange.
 */
export const KROGER_SIGN_IN_OUTCOMES = ["linked", "declined", "failed"] as const;
export type KrogerSignInOutcome = (typeof KROGER_SIGN_IN_OUTCOMES)[number];

/** The query parameters the callback's redirect to the app sets: `/?kroger=<outcome>&return=<returnTo>`. */
export const KROGER_OUTCOME_PARAM = "kroger";
export const KROGER_RETURN_PARAM = "return";

/**
 * Whether the user's Kroger account is connected:
 * - `none`: never connected, or disconnected;
 * - `linked`: connected, and its tokens still open;
 * - `needsRelink`: Kroger refused the refresh, or the stored tokens no longer
 *   open (the server's key changed), so the user signs in again.
 */
export const KROGER_CONNECTION_STATUSES = ["none", "linked", "needsRelink"] as const;
export type KrogerConnectionStatus = (typeof KROGER_CONNECTION_STATUSES)[number];

export const connectKrogerRequestSchema = z.strictObject({ returnTo: z.enum(KROGER_RETURN_TO) });

/** Kroger's sign-in page (the fake's in `fake` mode), for `window.location.assign`. */
export const connectKrogerResponseSchema = z.object({ authorizeUrl: z.url() });

export const krogerConnectionResponseSchema = z.object({
  status: z.string(),
  /** When the account was connected; null while it isn't. */
  linkedAt: z.iso.datetime().nullable(),
});

export type ConnectKrogerRequest = z.infer<typeof connectKrogerRequestSchema>;
export type ConnectKrogerResponse = z.infer<typeof connectKrogerResponseSchema>;
export type KrogerConnectionResponse = z.infer<typeof krogerConnectionResponseSchema>;
