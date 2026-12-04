/**
 * The Kroger store routes' calls (Phase 5 T3's API, used by T5's store
 * picker). Only lazy chunks import this module, so the Kroger schemas load
 * with the Preferences screen, not with the app.
 *
 * Every reply is `no-store`: the service worker keeps none, so offline these
 * fail rather than answer from a cache.
 */
import {
  findStoresResponseSchema,
  krogerStoreResponseSchema,
  type KrogerStore,
  type KrogerStoreChoice,
} from "@todo-app/shared/kroger";

import { request } from "./api";

/** Stores near a ZIP, in Kroger's order. The caller checks the ZIP with `zipCodeSchema` first. */
export async function findStores(zip: string): Promise<KrogerStoreChoice[]> {
  const query = new URLSearchParams({ zip });
  return (await request(`/kroger/stores?${query.toString()}`, { method: "GET" }, findStoresResponseSchema)).stores;
}

/**
 * The user's saved store, as Kroger lists it now. An `ApiError` with status
 * 404 means none is saved, or Kroger no longer lists it.
 */
export async function getStore(): Promise<KrogerStore> {
  return (await request("/kroger/store", { method: "GET" }, krogerStoreResponseSchema)).store;
}

/** Saves the store on the profile. A 400 carries the reason it can't be chosen; a 404 means Kroger doesn't list it. */
export async function setStore(locationId: string): Promise<KrogerStore> {
  return (
    await request("/kroger/store", { method: "PUT", body: JSON.stringify({ locationId }) }, krogerStoreResponseSchema)
  ).store;
}

/** Clears the saved store. */
export async function removeStore(): Promise<void> {
  await request("/kroger/store", { method: "DELETE" }, { parse: () => undefined });
}
