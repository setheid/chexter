/**
 * The purchase ledger's API calls (Phase 4 T7's routes). Only the lazy
 * Purchase history screen imports this module, so the ledger's schemas load
 * with that screen, not with the app.
 */
import {
  addPurchaseRequestSchema,
  listPurchaseEventsResponseSchema,
  listPurchaseItemsResponseSchema,
  purchaseEventSchema,
  type AddPurchaseRequest,
  type PurchaseEvent,
  type PurchaseItem,
} from "@todo-app/shared/purchases";
import { z } from "zod";

import { request } from "./api";

const noContent = z.unknown();

/** Every item's history, staples first. */
export async function listPurchaseItems(): Promise<PurchaseItem[]> {
  return (await request("/purchases", { method: "GET" }, listPurchaseItemsResponseSchema)).items;
}

/** One item's purchases, newest first. */
export async function listPurchaseEvents(itemKey: string): Promise<PurchaseEvent[]> {
  const query = new URLSearchParams({ itemKey });
  return (await request(`/purchases/events?${query}`, { method: "GET" }, listPurchaseEventsResponseSchema)).events;
}

export function addPurchase(input: AddPurchaseRequest): Promise<PurchaseEvent> {
  const body = addPurchaseRequestSchema.parse(input);
  return request("/purchases", { method: "POST", body: JSON.stringify(body) }, purchaseEventSchema);
}

export async function removePurchaseEvent(id: string): Promise<void> {
  await request(`/purchases/events/${encodeURIComponent(id)}`, { method: "DELETE" }, noContent);
}

/** The item and every purchase of it. */
export async function removePurchaseItem(itemKey: string): Promise<void> {
  const query = new URLSearchParams({ itemKey });
  await request(`/purchases/items?${query}`, { method: "DELETE" }, noContent);
}
