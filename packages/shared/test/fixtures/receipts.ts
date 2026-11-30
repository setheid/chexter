/**
 * Pasted receipts for `parseReceipt` (Phase 4 T11), with the rows each should
 * give. All three are invented, not copied from anyone's purchases.
 *
 * - The online order uses product titles from a recorded Kroger API search
 *   (see KROGER_PRODUCT_TITLES in item-lines.ts) plus hand-written lines, laid
 *   out as an order page reads when copied: a title, then its quantity and price.
 * - The paper receipt uses those products' `receiptDescription` field ("KROGER
 *   2% RF MILK", "KRO VITAMIN D MILK", "SIMPLE TRUTH MILK"), the text Kroger
 *   prints for them. Several products share one ("KROGER MILK" is four), so a
 *   line can't name the product: the user fixes the name in the preview.
 * - The order receipt is laid out as the receipt for a pickup order on
 *   Kroger's site reads when copied: each item is a title, its price, a
 *   quantity line ("2 x $2.29 $2.49 each": sale price, then regular), an
 *   optional coupon line and a "UPC:" line. Its codes are made up, except the
 *   two milks', which are from the recorded search.
 */
import type { ReceiptRow } from "../../src/receipts";

type Fixture = { text: string; rows: ReceiptRow[] };

const row = (
  rawText: string,
  name: string,
  brand: string | null,
  price: number | null,
  quantity: ReceiptRow["quantity"] = null,
  upc: string | null = null,
): ReceiptRow => ({ rawText, name, brand, quantity, price, upc });

export const ONLINE_ORDER: Fixture = {
  text: `Order Details
Order #: 1122-3344-55
Placed on Nov 20, 2026
Pickup at Kroger
Items (8)

Kroger® 2% Reduced Fat Milk Gallon
Qty: 2
$7.98

Simple Truth Organic® Vitamin D Whole Milk Half Gallon
Qty: 1
$4.29

Kroger 1% Lowfat Chocolate Milk Half Gallon
Qty: 1
$2.79

Kroger® Large Eggs 12 ct
Qty: 1
$2.99

Banana - Each
Qty: 6
$1.74

Private Selection® Sourdough Bread 24 oz
Qty: 1
$4.49
Out of stock

Simple Truth® Boneless Skinless Chicken Breasts 1.5 lb
Qty: 2
$13.98

Yellow Onions 3 lb Bag
Qty: 1
$3.49

Subtotal $41.75
Savings -$3.00
Order Total $38.75
Paid with Visa ending 0000
`,
  rows: [
    row("Kroger® 2% Reduced Fat Milk Gallon", "2% reduced fat milk", "Kroger", null, { numeric: 2, unit: "" }),
    row("Simple Truth Organic® Vitamin D Whole Milk Half Gallon", "Whole milk", "Simple Truth Organic", null, {
      numeric: 1,
      unit: "",
    }),
    row("Kroger 1% Lowfat Chocolate Milk Half Gallon", "1% lowfat chocolate milk", "Kroger", null, {
      numeric: 1,
      unit: "",
    }),
    row("Kroger® Large Eggs 12 ct", "Egg", "Kroger", null, { numeric: 1, unit: "" }),
    row("Banana - Each", "Banana", null, null, { numeric: 6, unit: "" }),
    row("Simple Truth® Boneless Skinless Chicken Breasts 1.5 lb", "Chicken breast", "Simple Truth", null, {
      numeric: 2,
      unit: "",
    }),
    row("Yellow Onions 3 lb Bag", "Yellow onion", null, null, { numeric: 1, unit: "" }),
  ],
};

export const PAPER_RECEIPT: Fixture = {
  text: `        KROGER
     Store #000
   123 EXAMPLE AVE
  ANYTOWN, OH 45000
   (555) 555-0100

DAIRY
KROGER 2% RF MILK          3.49 F
KRO VITAMIN D MILK         3.79 F
SIMPLE TRUTH MILK          8.58 F
   2 @ 4.29
KROGER CHOC MILK           2.79 F
SC KROGER SAVINGS          0.50-
KROGER MILK                3.19 F
PRODUCE
BANANAS
   2.31 lb @ 0.59 /lb      1.36 F
0000000004664 TOMATOES ON VINE  3.12 F
MEAT
GRND BEEF 80/20            5.99 F
BNLS SKNLS CHKN BRST       9.87 F
         TAX               0.00
**** BALANCE              41.18
VISA                      41.18
CHANGE                     0.00
TOTAL NUMBER OF ITEMS SOLD =  10
11/24/26 10:42am 000 01 0000 000
KROGER SAVINGS             0.50
TOTAL SAVINGS              0.50
THANK YOU FOR SHOPPING
`,
  rows: [
    row("KROGER 2% RF MILK 3.49 F", "2% reduced fat milk", "Kroger", 3.49),
    row("KRO VITAMIN D MILK 3.79 F", "Whole milk", "Kroger", 3.79),
    row("SIMPLE TRUTH MILK 8.58 F", "Milk", "Simple Truth", 8.58, { numeric: 2, unit: "" }),
    row("KROGER CHOC MILK 2.79 F", "Chocolate milk", "Kroger", 2.79),
    row("KROGER MILK 3.19 F", "Milk", "Kroger", 3.19),
    row("BANANAS", "Banana", null, null, { numeric: 2.31, unit: "lb" }),
    // A hand-written line with a product code (a PLU), and two the user would rename in the preview.
    row("0000000004664 TOMATOES ON VINE 3.12 F", "Tomatoes on vine", null, 3.12),
    row("GRND BEEF 80/20 5.99 F", "Ground beef 80/20", null, 5.99),
    row("BNLS SKNLS CHKN BRST 9.87 F", "Chicken breast", null, 9.87),
  ],
};

export const ORDER_RECEIPT: Fixture = {
  text: `Item Details
8 Items
Kroger® 2% Reduced Fat Milk Gallon
$3.49
1 x $3.49 each
UPC: 0001111041700
Kroger® Vitamin D Whole Milk Half Gallon
$4.58
2 x $2.29 $2.49 each
Item Coupon/Sale: -$0.40
UPC: 0001111040601
Fresh Yellow Onion, 1 ct
$2.37
3 x $0.79 each
UPC: 0000000000101
Fresh Banana, 1 ct
$1.42
2.40 lbs x $0.59 each (approx.)
UPC: 0000000000102
Simple Truth Organic® Cage Free Large Brown Eggs, 12 ct
$4.99
1 x $4.99 each
UPC: 0000000000103
`,
  rows: [
    row(
      "Kroger® 2% Reduced Fat Milk Gallon",
      "2% reduced fat milk",
      "Kroger",
      null,
      { numeric: 1, unit: "" },
      "0001111041700",
    ),
    row(
      "Kroger® Vitamin D Whole Milk Half Gallon",
      "Whole milk",
      "Kroger",
      null,
      { numeric: 2, unit: "" },
      "0001111040601",
    ),
    row("Fresh Yellow Onion, 1 ct", "Yellow onion", null, null, { numeric: 3, unit: "" }, "0000000000101"),
    row("Fresh Banana, 1 ct", "Banana", null, null, { numeric: 2.4, unit: "lb" }, "0000000000102"),
    row(
      "Simple Truth Organic® Cage Free Large Brown Eggs, 12 ct",
      "Cage free brown egg",
      "Simple Truth Organic",
      null,
      { numeric: 1, unit: "" },
      "0000000000103",
    ),
  ],
};
