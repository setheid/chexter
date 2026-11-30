/**
 * Pasted receipts (Phase 4 T11). `parseReceipt` turns the text of a store
 * receipt, or of an online order's details, into one row per item bought.
 * Purchase history shows the rows for the user to correct before they are
 * saved: store receipts abbreviate ("KRO 2% MLK GAL"), and one receipt text
 * can be several products, so the text alone can't name the product.
 *
 * Pure and line by line. Its own module, imported as
 * `@todo-app/shared/receipts`: only the lazy Purchase history screen needs it.
 */
import { KROGER_OWN_BRANDS, normalizeItem, splitBrand } from "./items";
import { purchaseQuantitySchema, type PurchaseQuantity } from "./purchases";
import { isKroger } from "./stores";

/** The most text the paste box takes. A long online order is about 10,000 characters. */
export const RECEIPT_TEXT_MAX_LENGTH = 20_000;
/** A row's `rawText` is cut to this (PURCHASE_DESCRIPTION_MAX_LENGTH, which it is saved as). */
const RAW_TEXT_MAX_LENGTH = 240;

export type ReceiptRow = {
  /** The line as pasted, with its spaces collapsed. */
  rawText: string;
  /** The item it names (`normalizeItem`), with a capital first letter: "2% reduced fat milk" is "2% reduced fat milk". */
  name: string;
  brand: string | null;
  quantity: PurchaseQuantity | null;
  /** The line's price, when it has one. */
  price: number | null;
  /** The product's code, from an order receipt's "UPC:" line under the item. */
  upc: string | null;
};

// Lines that say nothing about an item: totals, tax, payment, change and
// savings, wherever the word is; the payment words only at the start, since
// "Cashew" and "Credit" stay apart by word boundary but "card" can be a product.
const SUMMARY_ANYWHERE =
  /\b(sub\s*total|total|tax|balance|savings|saved|coupons?|discounts?|payments?|tender(ed)?|refund(ed)?|items sold|item count|number of items|fuel points|points earned|rewards?|approval|auth(orization)?|amount due|you paid)\b/i;
const SUMMARY_AT_START =
  /^[*#\s]*(cash|change|card|credit|debit|visa|mastercard|master card|amex|american express|discover|ebt|gift card|paid)\b/i;
// Dates, times and the store's header: name, address, phone, register.
const DATE = /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/;
const MONTH_DATE =
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{4}\b/i;
const TIME = /\b\d{1,2}:\d{2}(:\d{2})?\s*(am|pm)?\b/i;
const PHONE = /\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;
const CITY_STATE_ZIP = /\b[A-Z]{2}\s+\d{5}(-\d{4})?$/;
const STREET =
  /^\d+\s+[\p{L}\d\s.'-]+\b(st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|hwy|highway|pkwy|parkway|pike|ct|court|pl|place)\.?$/iu;
const HEADER_WORDS =
  /\b(cashier|register|terminal|invoice|receipt|thank you|thanks for|survey|feedback|pick\s*up|pickup|delivery|delivered|placed on|ordered on|order (number|no|placed|date|details|summary|total))\b|\b(store|order|trans(action)?)\s*(#|number\b)|www\.|https?:|\.com\b/i;
/** Department and column headings a receipt or an order page prints between items. */
const HEADINGS = new Set([
  "produce",
  "dairy",
  "grocery",
  "groceries",
  "meat",
  "meats",
  "seafood",
  "deli",
  "bakery",
  "frozen",
  "frozen foods",
  "household",
  "health and beauty",
  "pharmacy",
  "general merchandise",
  "beverages",
  "snacks",
  "pantry",
  "item",
  "items",
  "qty",
  "quantity",
  "price",
  "description",
  "each",
  "your items",
  "items in your order",
  "order details",
  "item details",
]);
/** An order receipt's count of what it lists: "24 Items". */
const ITEM_COUNT = /^\d+\s+items?$/i;
/** A line saying the item above it wasn't bought. */
const NOT_BOUGHT = /^(out of stock|unavailable|not available|item unavailable|refunded|removed)\b/i;

// What a line carries besides its item.
/** A price at the end: "3.49", "$3.49", "3.49 F" (a tax flag), "0.50-" (a discount). */
const TRAILING_PRICE = /\s*(-)?\$?(\d{1,5}[.,]\d{2})(-)?(\s+[A-Z]{1,2})?$/;
/** A weighed item: "2.31 lb @ 0.59 /lb", or an order receipt's "1.09 lbs x $2.99 each". */
const WEIGHT = /^(\d+(?:\.\d+)?)\s*(lb|lbs|kg|oz)\s*(@|[x×])\s*\$?\d+[.,]\d{2}(\s*\/\s*(lb|kg|oz))?\s*/i;
/** A count: "2 @ 1.99", "2 @ 2/5.00", "2 x", "2x". */
const COUNT = /^(\d+)\s*(@\s*(\d+\s*\/\s*)?\$?\d+[.,]\d{2}|[x×](?=\s|$))\s*/i;
/** "Qty: 2", "Quantity 2", alone or at the end of an item. */
const QTY = /(^|\s+)(qty|quantity)\s*:?\s*(\d+(?:\.\d+)?)$/i;
/** How an order page says an item is sold: "Banana - Each". */
const SOLD_BY = /\s*-?\s*\b(each|ea)$/i;
/** A product code before the text: a UPC or a PLU. */
const CODE = /^\d{4,}\s+(?=\D)/;
/** A product code on its own line, under its item: "UPC: 0001111041700". */
const CODE_LINE = /^(upc|plu)\s*[:#]?\s*(\d{4,14})$/i;
/** An order receipt's note that a weighed price is an estimate: "(approx.)". */
const APPROX = /\s*\(approx(imate)?\.?\)$/i;

/**
 * Words a store's receipt shortens, as the item would be said. Applied to
 * the text after the brand, before normalizing.
 */
const ABBREVIATIONS: Readonly<Record<string, string>> = {
  rf: "reduced fat",
  lf: "lowfat",
  ff: "fat free",
  choc: "chocolate",
  mlk: "milk",
  whl: "whole",
  wht: "white",
  org: "organic",
  bnls: "boneless",
  sknls: "skinless",
  chkn: "chicken",
  chk: "chicken",
  brst: "breast",
  grnd: "ground",
  bf: "beef",
  ylw: "yellow",
  grn: "green",
  chs: "cheese",
  brd: "bread",
  gal: "gallon",
  hf: "half",
  hlf: "half",
};
/** Shortened brands, at the start of a line: "KRO VITAMIN D MILK". */
const BRAND_ABBREVIATIONS: Readonly<Record<string, string>> = { kro: "Kroger" };

function isSummary(line: string): boolean {
  return SUMMARY_ANYWHERE.test(line) || SUMMARY_AT_START.test(line);
}

function isHeader(line: string): boolean {
  if (DATE.test(line) || MONTH_DATE.test(line) || TIME.test(line) || PHONE.test(line)) return true;
  if (CITY_STATE_ZIP.test(line) || STREET.test(line) || HEADER_WORDS.test(line)) return true;
  const plain = line
    .replace(/\(\d+\)|#\s*\d+/g, " ")
    .replace(/[^\p{L}\p{N}%'&\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return (
    HEADINGS.has(plain) || ITEM_COUNT.test(plain) || isKroger(plain.replace(/\b(store|marketplace)\b/g, "").trim())
  );
}

/** The brand at the start of `text`, spelled as Kroger spells its own, and the rest. */
function takeBrand(text: string): { brand: string | null; rest: string } {
  const first = text.match(/^(\S+)\s+(?=\S)/);
  const shortened = first && Object.hasOwn(BRAND_ABBREVIATIONS, first[1].toLowerCase());
  const { brand, rest } = splitBrand(
    first && shortened ? `${BRAND_ABBREVIATIONS[first[1].toLowerCase()]} ${text.slice(first[0].length)}` : text,
  );
  const own = brand && KROGER_OWN_BRANDS.find((name) => name.toLowerCase() === brand.toLowerCase());
  return { brand: own || brand, rest };
}

function expandAbbreviations(text: string): string {
  return text.replace(/[\p{L}]+/gu, (word) => {
    const lower = word.toLowerCase();
    return Object.hasOwn(ABBREVIATIONS, lower) ? ABBREVIATIONS[lower] : word;
  });
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A quantity the purchase can take, or null. "Qty: 0" or "0 x $1.99" (an
 * item not delivered, or substituted) has none, so the row adds as a plain
 * purchase rather than failing the whole add.
 */
function quantityOf(numeric: number, unit: string): PurchaseQuantity | null {
  const quantity = purchaseQuantitySchema.safeParse({ numeric, unit });
  return quantity.success ? quantity.data : null;
}

/** A quantity at the start of `text` ("2 @ 1.99", "2.31 lb @ 0.59 /lb", "2 x"), and the text after it. */
function takeLeadingQuantity(text: string): { quantity: PurchaseQuantity | null; rest: string } {
  const weight = text.match(WEIGHT);
  if (weight) {
    const unit = weight[2].toLowerCase().replace(/s$/, "");
    return { quantity: quantityOf(Number(weight[1]), unit), rest: text.slice(weight[0].length) };
  }
  const count = text.match(COUNT);
  if (count) {
    return { quantity: quantityOf(Number(count[1]), ""), rest: text.slice(count[0].length) };
  }
  return { quantity: null, rest: text };
}

/**
 * The items a pasted receipt or order lists, in order. Lines that are only
 * prices, totals, tax, payment, change, savings, dates or the store's header
 * are dropped, and so is a line naming no item ("1 gal"). A quantity on a
 * line of its own ("2 @ 1.99" under the item, as receipts print it, or "Qty:
 * 2" under an order's item, or an order receipt's "2 x $0.89 each") belongs
 * to the row above, and so does a "UPC:" line; "Out of stock" under an item
 * drops it.
 */
export function parseReceipt(text: string): ReceiptRow[] {
  const rows: ReceiptRow[] = [];
  for (const raw of text.slice(0, RECEIPT_TEXT_MAX_LENGTH).split(/\r\n|\r|\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!/\p{L}/u.test(line) && !COUNT.test(line) && !WEIGHT.test(line)) continue;
    if (NOT_BOUGHT.test(line)) {
      rows.pop();
      continue;
    }
    const code = line.match(CODE_LINE);
    if (code) {
      const previous = rows.at(-1);
      if (previous && !previous.upc) previous.upc = code[2];
      continue;
    }
    if (isSummary(line) || isHeader(line)) continue;

    const leading = takeLeadingQuantity(line.replace(CODE, ""));
    let rest = leading.rest.replace(APPROX, "").replace(SOLD_BY, "");
    const priced = rest.match(TRAILING_PRICE);
    if (priced && (priced[1] || priced[3])) continue; // a discount
    let price = priced ? Number(priced[2].replace(",", ".")) : null;
    if (priced) rest = rest.slice(0, priced.index);
    // An order receipt prints the sale price before the regular one: "2 x $2.71 $2.99 each".
    const sale = rest.match(TRAILING_PRICE);
    if (priced && sale && !sale[1] && !sale[3]) {
      price = Number(sale[2].replace(",", "."));
      rest = rest.slice(0, sale.index);
    }
    let quantity = leading.quantity;
    const qty = rest.match(QTY);
    if (qty) {
      quantity ??= quantityOf(Number(qty[3]), "");
      rest = rest.slice(0, qty.index);
    }
    const { brand, rest: itemText } = takeBrand(rest.replace(SOLD_BY, "").trim());
    // Text with no letters left ("$0.89") names no item.
    const key = /\p{L}/u.test(itemText) ? normalizeItem(expandAbbreviations(itemText)) : "";

    if (!key) {
      // A quantity on its own line is the row above's.
      const previous = rows.at(-1);
      if (quantity && previous && !previous.quantity) previous.quantity = quantity;
      continue;
    }
    rows.push({
      rawText: line.slice(0, RAW_TEXT_MAX_LENGTH),
      name: capitalize(key),
      brand,
      quantity,
      price,
      upc: null,
    });
  }
  return rows;
}
