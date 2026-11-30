import { describe, expect, it } from "vitest";

import { bulkPurchaseRequestSchema, PURCHASE_NO_ITEM_MESSAGE } from "@todo-app/shared/purchases";

import {
  addLabel,
  bulkRequest,
  commonEntries,
  purchaseCount,
  quantityText,
  receiptEntries,
  rowError,
  rowsFrom,
  tooMany,
  type EditableRow,
} from "../src/lib/addFromList";

const row = (fields: Partial<EditableRow>): EditableRow => ({
  id: 0,
  include: true,
  rawText: "LEMONS 3.98",
  name: "Lemon",
  brand: null,
  quantity: null,
  price: 3.98,
  upc: null,
  ...fields,
});

describe("rowsFrom", () => {
  it("numbers each row and includes it", () => {
    expect(rowsFrom("LEMONS 3.98\nLIMES 1.29")).toMatchObject([
      { id: 0, include: true, name: "Lemon" },
      { id: 1, include: true, name: "Lime" },
    ]);
  });

  it("cuts a name and brand to what their fields take", () => {
    const [long] = rowsFrom(`${"Lemon ".repeat(60)}3.98`);
    expect(long.name.length).toBeLessThanOrEqual(240);
  });
});

describe("rowError", () => {
  it("refuses an included name that names no item, and ignores a row left out", () => {
    expect(rowError(row({ name: "2 lbs" }))).toBe(PURCHASE_NO_ITEM_MESSAGE);
    expect(rowError(row({ name: "  " }))).toBe(PURCHASE_NO_ITEM_MESSAGE);
    expect(rowError(row({ name: "2 lbs", include: false }))).toBeNull();
    expect(rowError(row({ name: "Lemons" }))).toBeNull();
  });
});

describe("the words", () => {
  it("labels the Add button by count", () => {
    expect(addLabel(0, false)).toBe("Add purchases");
    expect(addLabel(1, false)).toBe("Add 1 purchase");
    expect(addLabel(3, false)).toBe("Add 3 purchases");
    expect(addLabel(3, true)).toBe("Adding…");
    expect(purchaseCount(1)).toBe("1 purchase");
    expect(purchaseCount(2)).toBe("2 purchases");
  });

  it("says how many to untick past 200", () => {
    expect(tooMany(200)).toBeNull();
    expect(tooMany(250)).toBe("You can add 200 at a time. Untick 50, then add the rest after.");
  });

  it("writes a count as ×N and a weight with its unit", () => {
    expect(quantityText(null)).toBeNull();
    expect(quantityText({ numeric: 2, unit: "" })).toBe("×2");
    expect(quantityText({ numeric: 2.4, unit: "lb" })).toBe("2.4 lb");
  });
});

describe("entries", () => {
  it("adds each ticked common item, a blank brand as none", () => {
    expect(commonEntries({ Eggs: " Simple Truth ", Rice: "  " })).toEqual([
      { name: "Eggs", brand: "Simple Truth" },
      { name: "Rice", brand: null },
    ]);
  });

  it("adds each included row with its line, quantity and UPC", () => {
    expect(
      receiptEntries([
        row({ name: " Lemons ", brand: " ", quantity: { numeric: 2, unit: "" }, upc: "4053" }),
        row({ id: 1, include: false }),
      ]),
    ).toEqual([
      { name: "Lemons", brand: null, quantity: { numeric: 2, unit: "" }, rawText: "LEMONS 3.98", upc: "4053" },
    ]);
  });
});

describe("a receipt's rows, sent", () => {
  it("sends a row whose quantity was zero, with none", () => {
    const entries = receiptEntries(rowsFrom("Lemons Qty: 0\n0 x Limes"));

    expect(entries.map((entry) => entry.quantity)).toEqual([null, null]);
    expect(bulkPurchaseRequestSchema.safeParse(bulkRequest(entries, null)).success).toBe(true);
  });
});

describe("bulkRequest", () => {
  const milk = [{ name: "Milk", brand: null }];

  it("keeps the last request's id for the same entries, a retry", () => {
    const first = bulkRequest(milk, null);
    expect(bulkRequest([{ name: "Milk", brand: null }], first)).toEqual(first);
  });

  it("takes a new id for other entries", () => {
    const first = bulkRequest(milk, null);
    const second = bulkRequest([{ name: "Milk", brand: "Kroger" }], first);
    expect(second.requestId).not.toBe(first.requestId);
    expect(bulkPurchaseRequestSchema.safeParse(second).success).toBe(true);
  });
});
