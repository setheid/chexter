/** What the sign-in page shows when the session check or a sign-in can't reach the server. */
export const OFFLINE_SIGN_IN_MESSAGE = "You're offline. Connect to the internet to sign in.";

/**
 * An error's message, or `fallback` for a thrown non-Error. A request that
 * couldn't reach the server is an `OfflineError` (api.ts), whose message is
 * already the offline text, so the browser's own "Failed to fetch" or "Load
 * failed" never shows. A request or an answer its schema refuses (a
 * `ZodError`, whose message is JSON) reads as the fallback too.
 */
export function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.name !== "ZodError" ? error.message : fallback;
}
