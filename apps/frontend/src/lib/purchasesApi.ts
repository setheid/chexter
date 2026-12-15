/**
 * The purchase ledger's API calls (Phase 4 T7's routes). Only the lazy
 * Purchase history screen imports this module, so the ledger's schemas load
 * with that screen, not with the app.
 */
import {
  addPurchaseRequestSchema,
  bulkPurchaseRequestSchema,
  bulkPurchaseResponseSchema,
  listPurchaseEventsResponseSchema,
  listPurchaseItemsResponseSchema,
  purchaseEventSchema,
  type AddPurchaseRequest,
  type BulkPurchaseRequest,
  type PurchaseEvent,
  type PurchaseItem,
} from "@todo-app/shared/purchases";
import { combineSuggestionsResponseSchema, type CombineSuggestion } from "@todo-app/shared/combine-suggestions";
import { receiptPhotoRequestSchema, receiptPhotoResponseSchema, type ReceiptRow } from "@todo-app/shared/receipts";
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

/**
 * Several purchases at once, each dated now (T11's "Add several"). A
 * failure can leave some recorded: send the same request again, id and all
 * (see `bulkRequest`), and each is recorded once.
 */
export async function addPurchases(input: BulkPurchaseRequest): Promise<PurchaseEvent[]> {
  const body = bulkPurchaseRequestSchema.parse(input);
  return (await request("/purchases/bulk", { method: "POST", body: JSON.stringify(body) }, bulkPurchaseResponseSchema))
    .events;
}

export async function removePurchaseEvent(id: string): Promise<void> {
  await request(`/purchases/events/${encodeURIComponent(id)}`, { method: "DELETE" }, noContent);
}

/** The item and every purchase of it. */
export async function removePurchaseItem(itemKey: string): Promise<void> {
  const query = new URLSearchParams({ itemKey });
  await request(`/purchases/items?${query}`, { method: "DELETE" }, noContent);
}

/**
 * The items on a receipt's photos (Phase 6 T5): base64 JPEGs of one receipt,
 * in order, read by the model into rows for the user to check, as a pasted
 * receipt's are. Nothing is added until they're sent to `addPurchases`.
 */
export async function readReceiptPhotos(images: string[]): Promise<ReceiptRow[]> {
  const body = receiptPhotoRequestSchema.parse({ images });
  return (
    await request(
      "/purchases/receipt-photo",
      { method: "POST", body: JSON.stringify(body) },
      receiptPhotoResponseSchema,
    )
  ).rows;
}

/**
 * Items in the history the model takes to be the same (Phase 6 T7), each
 * pair checked by the server. Nothing changes until the user combines a pair,
 * or marks it Not the same, through `updateItemSetting`.
 */
export async function findCombineSuggestions(): Promise<CombineSuggestion[]> {
  return (await request("/items/combine-suggestions", { method: "POST" }, combineSuggestionsResponseSchema)).pairs;
}
