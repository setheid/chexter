import {
  PURCHASE_SOURCES,
  purchaseEventSchema,
  purchaseItemSchema,
  type PurchaseEvent,
  type PurchaseItem,
} from "@todo-app/shared/purchases";
import type { WithId } from "mongodb";

import type { PurchaseEventDocument, PurchaseItemDocument } from "../../db/collections";
import { deriveValues, type ProjectedItem } from "./ledger";

/**
 * A stored item as the API sends it, with the values worked out from its
 * history as of `now`. Throws if it is malformed or has no history (see
 * lib/stored-documents): every field but `productTypeKey` is written by each
 * rebuild, so a missing one is not an old document but a broken one.
 */
export function mapPurchaseItem(stored: PurchaseItemDocument, now: Date): PurchaseItem {
  const { displayName, monthly, firstPurchasedAt, lastPurchasedAt, products } = stored;
  if (!displayName || !monthly || !firstPurchasedAt || !lastPurchasedAt || !products) {
    throw new Error("A purchase item with no history");
  }
  const item: ProjectedItem = {
    itemKey: stored.itemKey,
    displayName,
    productTypeKey: stored.productTypeKey ?? null,
    totalPurchases: stored.totalPurchases,
    monthly,
    firstPurchasedAt,
    lastPurchasedAt,
    products,
  };
  return purchaseItemSchema.parse({
    ...item,
    firstPurchasedAt: firstPurchasedAt.toISOString(),
    lastPurchasedAt: lastPurchasedAt.toISOString(),
    products: products.map((product) => ({ ...product, lastAt: product.lastAt.toISOString() })),
    ...deriveValues(item, now),
  });
}

/** A stored event as the API sends it. Throws if it is malformed (see lib/stored-documents). */
export function mapPurchaseEvent(stored: WithId<PurchaseEventDocument>): PurchaseEvent {
  const sent = new Set(stored.signals.map((signal) => signal.source));
  return purchaseEventSchema.parse({
    id: stored._id.toHexString(),
    itemKey: stored.itemKey,
    rawText: stored.rawText,
    upc: stored.upc ?? null,
    brand: stored.brand ?? null,
    description: stored.description ?? null,
    quantity: stored.quantity ?? null,
    sources: PURCHASE_SOURCES.filter((source) => sent.has(source)),
    strongestSource: stored.strongestSource,
    at: stored.at.toISOString(),
  });
}
