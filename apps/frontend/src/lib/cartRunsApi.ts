/**
 * The cart runs routes (Phase 7 T4's, shown by T6). Only the Kroger cart
 * chunk imports this module, so the cart's contract loads with that screen.
 *
 * Every reply is `no-store`: Kroger's products and prices stay out of the
 * browser's and the service worker's caches, so offline these fail rather
 * than answer from a cache.
 */
import {
  buildCartRunRequestSchema,
  cartLineResponseSchema,
  cartRunResponseSchema,
  currentCartRunResponseSchema,
  searchCartLineRequestSchema,
  updateCartLineRequestSchema,
  type CartLineResponse,
  type CartRun,
  type UpdateCartLineRequest,
} from "@todo-app/shared/cart-runs";

import { request } from "./api";

const runPath = (runId: string) => `/cart-runs/${encodeURIComponent(runId)}`;
const linePath = (runId: string, lineId: string) => `${runPath(runId)}/lines/${encodeURIComponent(lineId)}`;

/** The run the cart view opens on: the open one, else the latest sent; null when there's none. */
export async function getCurrentCartRun(signal?: AbortSignal): Promise<CartRun | null> {
  return (await request("/cart-runs/current", { method: "GET", signal }, currentCartRunResponseSchema)).run;
}

/** One run, as polled while it builds. */
export async function getCartRun(runId: string, signal?: AbortSignal): Promise<CartRun> {
  return (await request(runPath(runId), { method: "GET", signal }, cartRunResponseSchema)).run;
}

/**
 * Builds the Groceries list into a cart, or rebuilds the open one: answers
 * 202 with the run `building`. A 409 says why it can't (no store, nothing
 * bought at Kroger, Kroger turned off); a 429, the hour's builds are spent.
 */
export async function buildCartRun(weekOf: string, includeOtherStores: boolean): Promise<CartRun> {
  const body = buildCartRunRequestSchema.parse({ weekOf, includeOtherStores });
  return (await request("/cart-runs", { method: "POST", body: JSON.stringify(body) }, cartRunResponseSchema)).run;
}

/** One review action on a line: answers the line as it now is and the run's estimated total. */
export async function updateCartLine(
  runId: string,
  lineId: string,
  action: UpdateCartLineRequest,
): Promise<CartLineResponse> {
  const body = updateCartLineRequestSchema.parse(action);
  return request(linePath(runId, lineId), { method: "PATCH", body: JSON.stringify(body) }, cartLineResponseSchema);
}

/** Searches Kroger for a line, in the user's words or the item's own: answers the line with its new candidates. */
export async function searchCartLine(runId: string, lineId: string, term: string): Promise<CartLineResponse> {
  const body = searchCartLineRequestSchema.parse({ term });
  return request(
    `${linePath(runId, lineId)}/search`,
    { method: "POST", body: JSON.stringify(body) },
    cartLineResponseSchema,
  );
}

/** Deletes a run no send has started. */
export async function discardCartRun(runId: string): Promise<void> {
  await request(runPath(runId), { method: "DELETE" }, { parse: () => undefined });
}
