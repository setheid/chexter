/**
 * "Add several" on Purchase history (Phase 4 T11): the common items
 * ticked, or a pasted receipt's rows as the user corrected them, turned into
 * the bulk add's entries. Only the lazy Purchase history screen imports this
 * module, so the receipt parser loads with that screen.
 */
import { normalizeItem } from "@todo-app/shared";
import { ITEM_DISPLAY_NAME_MAX_LENGTH } from "@todo-app/shared/item-settings";
import {
  PURCHASE_BRAND_MAX_LENGTH,
  PURCHASE_BULK_MAX,
  PURCHASE_NO_ITEM_MESSAGE,
  type BulkPurchaseEntry,
  type BulkPurchaseRequest,
  type PurchaseQuantity,
} from "@todo-app/shared/purchases";
import { parseReceipt, type ReceiptRow } from "@todo-app/shared/receipts";

/** A receipt's row in the preview: what the user can change, and whether it's added. */
export type EditableRow = ReceiptRow & { id: number; include: boolean };

/** The receipt's rows, each included, its name and brand cut to what the fields take. */
export function rowsFrom(text: string): EditableRow[] {
  return editableRows(parseReceipt(text));
}

/** Rows read from a receipt, by paste or by photo, ready for the preview. */
export function editableRows(rows: readonly ReceiptRow[]): EditableRow[] {
  return rows.map((row, id) => ({
    ...row,
    name: row.name.slice(0, ITEM_DISPLAY_NAME_MAX_LENGTH),
    brand: row.brand?.slice(0, PURCHASE_BRAND_MAX_LENGTH) ?? null,
    id,
    include: true,
  }));
}

/** What's wrong with an included row's name, if anything; the server refuses the same names, in the same words. */
export function rowError(row: EditableRow): string | null {
  if (!row.include) return null;
  return normalizeItem(row.name) ? null : PURCHASE_NO_ITEM_MESSAGE;
}

/** "Add 3 purchases", "Add 1 purchase", "Adding…". */
export function addLabel(count: number, saving: boolean): string {
  if (saving) return "Adding…";
  return count === 0 ? "Add purchases" : `Add ${purchaseCount(count)}`;
}

/** Why `count` can't be added at once, or null when it can. */
export function tooMany(count: number): string | null {
  return count > PURCHASE_BULK_MAX
    ? `You can add ${PURCHASE_BULK_MAX} at a time. Untick ${count - PURCHASE_BULK_MAX}, then add the rest after.`
    : null;
}

/** "×2", "2.4 lb". */
export function quantityText(quantity: PurchaseQuantity | null): string | null {
  if (!quantity) return null;
  return quantity.unit ? `${quantity.numeric} ${quantity.unit}` : `×${quantity.numeric}`;
}

/** One purchase per common item ticked, with its brand if one was typed. */
export function commonEntries(ticked: Readonly<Record<string, string>>): BulkPurchaseEntry[] {
  return Object.entries(ticked).map(([name, brand]) => ({ name, brand: brand.trim() || null }));
}

/** One purchase per included row: the name as corrected, the receipt's line as its description. */
export function receiptEntries(rows: readonly EditableRow[]): BulkPurchaseEntry[] {
  return rows
    .filter((row) => row.include)
    .map((row) => ({
      name: row.name.trim(),
      brand: row.brand?.trim() || null,
      quantity: row.quantity,
      rawText: row.rawText,
      upc: row.upc,
    }));
}

/** "1 purchase", "3 purchases". */
export function purchaseCount(count: number): string {
  return `${count} ${count === 1 ? "purchase" : "purchases"}`;
}

/**
 * The bulk add's request for `entries`. Its writes aren't one transaction,
 * so a failed add may have recorded some of them: the same entries sent
 * again keep `previous`'s id, and the server finds those rather than adding
 * them twice. Any other entries are a new request.
 */
export function bulkRequest(entries: BulkPurchaseEntry[], previous: BulkPurchaseRequest | null): BulkPurchaseRequest {
  const retry = previous !== null && JSON.stringify(previous.entries) === JSON.stringify(entries);
  return { requestId: retry ? previous.requestId : crypto.randomUUID(), entries };
}
