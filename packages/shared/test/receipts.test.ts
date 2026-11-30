import { describe, expect, it } from "vitest";

import { COMMON_ITEMS } from "../src/common-items";
import { normalizeItem } from "../src/items";
import { PURCHASE_BULK_MAX, bulkPurchaseRequestSchema } from "../src/purchases";
import { parseReceipt, RECEIPT_TEXT_MAX_LENGTH } from "../src/receipts";
import { ONLINE_ORDER, ORDER_RECEIPT, PAPER_RECEIPT } from "./fixtures/receipts";

describe("parseReceipt", () => {
  it("reads a pasted online order", () => {
    expect(parseReceipt(ONLINE_ORDER.text)).toEqual(ONLINE_ORDER.rows);
  });

  it("reads an abbreviated paper receipt", () => {
    expect(parseReceipt(PAPER_RECEIPT.text)).toEqual(PAPER_RECEIPT.rows);
  });

  it("reads an online order's receipt, with each item's quantity and UPC", () => {
    expect(parseReceipt(ORDER_RECEIPT.text)).toEqual(ORDER_RECEIPT.rows);
  });

  it("gives a UPC line to the row above, and keeps the first", () => {
    expect(parseReceipt("UPC: 0001\nLemons\nUPC: 0002\nPLU 4053\nLimes\nPLU: 4048")).toMatchObject([
      { name: "Lemon", upc: "0002" },
      { name: "Lime", upc: "4048" },
    ]);
  });

  it.each([
    ["a count", "Lemons\n2 x $0.89 each", { numeric: 2, unit: "" }],
    ["a sale price and a regular price", "Lemons\n2 x $0.79 $0.89 each", { numeric: 2, unit: "" }],
    ["an estimated weight", "Lemons\n1.09 lbs x $2.99 each (approx.)", { numeric: 1.09, unit: "lb" }],
  ])("takes an order receipt's quantity line: %s", (_label, text, quantity) => {
    expect(parseReceipt(text)).toEqual([expect.objectContaining({ name: "Lemon", quantity })]);
  });

  it.each([
    ["3.49", "SOUR CREAM 3.49", 3.49],
    ["a dollar sign", "Sour cream $3.49", 3.49],
    ["a tax flag", "SOUR CREAM 3.49 F", 3.49],
    ["two tax flags", "SOUR CREAM 3.49 FN", 3.49],
    ["a decimal comma", "SOUR CREAM 3,49", 3.49],
    ["no price", "SOUR CREAM", null],
  ])("takes a trailing price: %s", (_label, line, price) => {
    expect(parseReceipt(line)).toEqual([
      { rawText: line, name: "Sour cream", brand: null, quantity: null, price, upc: null },
    ]);
  });

  it.each([
    ["2 @ 1.99", "2 @ 1.99 LEMONS 3.98", { numeric: 2, unit: "" }],
    ["2 @ 2/5.00", "2 @ 2/5.00 LEMONS 5.00", { numeric: 2, unit: "" }],
    ["2 x", "2 x Lemons", { numeric: 2, unit: "" }],
    ["2x", "2x Lemons", { numeric: 2, unit: "" }],
    ["Qty at the end", "Lemons Qty: 3", { numeric: 3, unit: "" }],
    ["a weight", "1.5 lb @ 0.99 /lb LEMONS 1.49", { numeric: 1.5, unit: "lb" }],
  ])("takes a leading quantity: %s", (_label, line, quantity) => {
    expect(parseReceipt(line)).toMatchObject([{ name: "Lemon", quantity }]);
  });

  it("gives a quantity on its own line to the row above", () => {
    expect(parseReceipt("LEMONS 3.98\n  2 @ 1.99\nLIMES\nQty: 4")).toMatchObject([
      { name: "Lemon", quantity: { numeric: 2, unit: "" } },
      { name: "Lime", quantity: { numeric: 4, unit: "" } },
    ]);
  });

  it("keeps the row's own quantity over a later line's", () => {
    expect(parseReceipt("2 x Lemons\nQty: 5")).toMatchObject([{ quantity: { numeric: 2, unit: "" } }]);
  });

  it.each([
    ["Qty at the end", "Lemons Qty: 0"],
    ["a leading count", "0 x Lemons"],
    ["a line of its own", "LEMONS\n0 @ 1.99"],
  ])("keeps no quantity of zero, which a purchase can't take: %s", (_label, text) => {
    expect(parseReceipt(text)).toMatchObject([{ name: "Lemon", quantity: null }]);
  });

  it("ignores a quantity line with no row above", () => {
    expect(parseReceipt("2 @ 1.99\nLEMONS")).toMatchObject([{ name: "Lemon", quantity: null }]);
  });

  it.each([
    ["a product title's mark", "Private Selection® Sourdough Bread", "Private Selection", "Sourdough bread"],
    ["Kroger's own brand, in capitals", "SIMPLE TRUTH ORGANIC MILK", "Simple Truth Organic", "Milk"],
    ["KRO", "KRO VITAMIN D MILK", "Kroger", "Whole milk"],
    ["no brand", "SOUR CREAM", null, "Sour cream"],
  ])("takes the brand: %s", (_label, line, brand, name) => {
    expect(parseReceipt(line)).toMatchObject([{ brand, name }]);
  });

  it("expands a receipt's shortened words", () => {
    expect(parseReceipt("KROGER 1% LF MILK\nGRND BF\nBNLS SKNLS CHKN BRST").map((row) => row.name)).toEqual([
      "1% lowfat milk",
      "Ground beef",
      "Chicken breast",
    ]);
  });

  it.each([
    ["a price alone", "$7.98"],
    ["a discount", "KROGER MILK 0.50-"],
    ["a negative price", "Kroger Milk -$0.50"],
    ["subtotal", "SUBTOTAL 41.18"],
    ["total", "Order Total $38.75"],
    ["tax", "TAX 0.00"],
    ["balance", "**** BALANCE 41.18"],
    ["payment", "VISA 41.18"],
    ["paid with", "Paid with Visa ending 0000"],
    ["cash", "CASH 50.00"],
    ["change", "CHANGE 8.82"],
    ["savings", "SC KROGER SAVINGS 0.50-"],
    ["you saved", "You saved $3.00"],
    ["coupon", "DIGITAL COUPON 1.00"],
    ["items sold", "TOTAL NUMBER OF ITEMS SOLD = 10"],
    ["fuel points", "FUEL POINTS EARNED 42"],
    ["a date", "11/24/26"],
    ["an ISO date", "2026-11-24"],
    ["a written date", "Placed on Nov 20, 2026"],
    ["a time", "10:42am"],
    ["the store's name", "KROGER"],
    ["another Kroger name", "Fred Meyer"],
    ["a store number", "Store #000"],
    ["a street", "123 EXAMPLE AVE"],
    ["a city", "ANYTOWN, OH 45000"],
    ["a phone number", "(555) 555-0100"],
    ["an order number", "Order #: 1122-3344-55"],
    ["a department", "PRODUCE"],
    ["a column heading", "Items (8)"],
    ["a thank-you", "THANK YOU FOR SHOPPING"],
    ["a web address", "www.example.com/survey"],
    ["a size alone", "1 gal"],
    ["a blank line", "   "],
  ])("drops %s", (_label, line) => {
    expect(parseReceipt(line)).toEqual([]);
  });

  it("drops the item above an out-of-stock line", () => {
    expect(parseReceipt("Lemons\nLimes\nOut of stock\nOranges").map((row) => row.name)).toEqual(["Lemon", "Orange"]);
  });

  it("reads Windows and old Mac line ends", () => {
    expect(parseReceipt("LEMONS\r\nLIMES\rORANGES").map((row) => row.name)).toEqual(["Lemon", "Lime", "Orange"]);
  });

  it("keeps a long line's text to 240 characters", () => {
    const [row] = parseReceipt(`Lemons ${"x".repeat(300)}`);
    expect(row.rawText).toHaveLength(240);
  });

  it(`reads only the first ${RECEIPT_TEXT_MAX_LENGTH} characters`, () => {
    const text = `${"Lemons\n".repeat(RECEIPT_TEXT_MAX_LENGTH / 7)}Limes`;
    expect(parseReceipt(text).some((row) => row.name === "Lime")).toBe(false);
  });
});

describe("COMMON_ITEMS", () => {
  const names = COMMON_ITEMS.flatMap((group) => group.items);

  it("has about 40 staples in the five groups", () => {
    expect(COMMON_ITEMS.map((group) => group.name)).toEqual([
      "Dairy and eggs",
      "Produce",
      "Meat and fish",
      "Pantry",
      "Bakery",
    ]);
    expect(names.length).toBeGreaterThanOrEqual(35);
    expect(names.length).toBeLessThanOrEqual(45);
  });

  it("names a different item with each", () => {
    const keys = names.map(normalizeItem);
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(names.length);
  });
});

describe("bulkPurchaseRequestSchema", () => {
  const entry = { name: "Milk" };
  const requestId = "0b8a3f3e-6f4e-4a8e-9a43-2f1d5c7e9b10";

  it(`takes 1 to ${PURCHASE_BULK_MAX} entries`, () => {
    expect(bulkPurchaseRequestSchema.safeParse({ requestId, entries: [] }).success).toBe(false);
    expect(bulkPurchaseRequestSchema.safeParse({ requestId, entries: [entry] }).success).toBe(true);
    expect(
      bulkPurchaseRequestSchema.safeParse({ requestId, entries: Array(PURCHASE_BULK_MAX).fill(entry) }).success,
    ).toBe(true);
    expect(
      bulkPurchaseRequestSchema.safeParse({ requestId, entries: Array(PURCHASE_BULK_MAX + 1).fill(entry) }).success,
    ).toBe(false);
  });

  it("takes a UPC of digits only", () => {
    const parsed = (upc: unknown) =>
      bulkPurchaseRequestSchema.safeParse({ requestId, entries: [{ ...entry, upc }] }).success;
    expect(parsed("0001111041700")).toBe(true);
    expect(parsed(null)).toBe(true);
    expect(parsed("4011")).toBe(true);
    expect(parsed("")).toBe(false);
    expect(parsed("UPC 0001111041700")).toBe(false);
    expect(parsed("123456789012345")).toBe(false);
  });

  it("needs a request id, a UUID", () => {
    expect(bulkPurchaseRequestSchema.safeParse({ entries: [entry] }).success).toBe(false);
    expect(bulkPurchaseRequestSchema.safeParse({ requestId: "retry-1", entries: [entry] }).success).toBe(false);
  });

  it("refuses a date: entries are dated when they're saved", () => {
    expect(
      bulkPurchaseRequestSchema.safeParse({ requestId, entries: [{ ...entry, at: new Date().toISOString() }] }).success,
    ).toBe(false);
  });
});
