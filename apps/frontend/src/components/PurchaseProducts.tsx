/**
 * An item's products in Purchase history (Phase 7 T3): the ones bought as
 * it, then any rated but never bought, in Kroger's or the receipt's words.
 * Each with a code has a thumbs up and down for the Kroger cart: a product
 * approved is picked for it, one rejected never is, and others are offered.
 * A product with no code (a brand from a receipt) can't be rated. Part of
 * the lazy Purchase history chunk.
 */
import { useEffect, useId, useRef, useState } from "react";

import type { ItemSetting, ProductRating, ProductRatingStatus } from "@todo-app/shared/item-settings";
import { sameUpc, upcKeys, type PurchaseItem } from "@todo-app/shared/purchases";

import { useCanWrite } from "../hooks/useConnectivity";
import "./PurchaseProducts.css";

/** A product as a rating names it. */
export type ProductToRate = { upc: string; brand: string | null; description: string | null };
/** `up` approves the product, `down` rejects it, null takes the rating back. */
export type Thumbs = "up" | "down" | null;

type Props = {
  item: PurchaseItem;
  /**
   * The key the item's ratings are saved under: its own, or the item it's
   * merged into, which Purchase history lists it apart from until its
   * purchases move.
   */
  settingKey: string;
  /** The settings saved under `settingKey` as last loaded (useTodos'), with its ratings. */
  setting: ItemSetting | undefined;
  /** Saves a rating, and answers the item's settings as saved, or null when it failed (the caller says why). */
  onRate: (product: ProductToRate, rating: Thumbs) => Promise<ItemSetting | null>;
};

type Row = {
  key: string;
  /** Null for a product that can't be rated. */
  upc: string | null;
  brand: string | null;
  description: string | null;
  /** Times bought; null for a product rated but never bought. */
  count: number | null;
  status: ProductRatingStatus | null;
  /** When a product rated but never bought was rated, which places it among those. */
  ratedAt: string | null;
};

const STATUS_OF: Record<"up" | "down", ProductRatingStatus> = { up: "approved", down: "rejected" };

const STATUS_TEXT: Record<ProductRatingStatus, string> = {
  approved: "Picked for your cart.",
  rejected: "Never picked for your cart.",
  tried: "Tried. Rate it so your cart knows.",
};

/** A code a rating can hold (`productUpcSchema`). */
const RATEABLE_UPC = /^\d{1,14}$/;

/**
 * The product a code names (`upcKeys`), for what's pending and in flight: one
 * product bought under two codes, a receipt's and Kroger's, is two rows with
 * one rating, so pressing either row locks and shows both.
 */
function productKey(upc: string): string {
  return upcKeys(upc)[0] ?? upc;
}

/** Words as a request takes them: trimmed, and null when nothing is left. */
function words(text: string | null): string | null {
  return text?.trim() || null;
}

/** How a product's buttons name it: its description, else its brand, else "this product". */
function productName(row: Pick<Row, "brand" | "description">): string {
  return words(row.description) ?? words(row.brand) ?? "this product";
}

/**
 * The products bought, most bought first, then those rated but never bought,
 * newest first. `kept` rows were rated but never bought, and taken back in
 * this dialog: each stays in its place, unrated, until the dialog closes, so
 * the thumb the user pressed isn't taken away from under them, focus and all.
 */
function rowsOf(item: PurchaseItem, ratings: readonly ProductRating[], kept: readonly Row[]): Row[] {
  const matched = new Set<ProductRating>();
  const bought = item.products.map((product, index): Row => {
    const upc = product.upc !== null && RATEABLE_UPC.test(product.upc) ? product.upc : null;
    const rating = upc === null ? undefined : ratings.find((candidate) => sameUpc(candidate.upc, upc));
    if (rating) matched.add(rating);
    return {
      key: `bought-${index}`,
      upc,
      brand: product.brand ?? rating?.brand ?? null,
      description: product.description ?? rating?.description ?? null,
      count: product.count,
      status: rating?.status ?? null,
      ratedAt: null,
    };
  });
  const listed = (upc: string) =>
    ratings.some((rating) => sameUpc(rating.upc, upc)) ||
    bought.some((row) => row.upc !== null && sameUpc(row.upc, upc));
  const ratedOnly = [
    ...ratings
      .filter((rating) => !matched.has(rating))
      .reverse()
      .map((rating): Row => ({
        key: `rated-${rating.upc}`,
        upc: rating.upc,
        brand: rating.brand,
        description: rating.description,
        count: null,
        status: rating.status,
        ratedAt: rating.updatedAt,
      })),
    ...kept.filter((row) => row.upc !== null && !listed(row.upc)),
  ];
  // Stable: ratings saved at the same moment keep the list's order, newest first.
  ratedOnly.sort((left, right) => (right.ratedAt ?? "").localeCompare(left.ratedAt ?? ""));
  return [...bought, ...ratedOnly];
}

/** The newer of two answers for the item's settings, by when each was saved. */
function newer(left: ItemSetting | undefined, right: ItemSetting | null): ItemSetting | undefined {
  if (!right) return left;
  if (!left) return right;
  return (right.updatedAt ?? "") > (left.updatedAt ?? "") ? right : left;
}

export function PurchaseProducts({ item, settingKey, setting, onRate }: Props) {
  const id = useId();
  const canWrite = useCanWrite();
  // The newest answer a rating got, until the settings load again with it,
  // with the key it was rated under. The answer is the settings of the item
  // that key is merged into, which this screen may not know of yet.
  const [saved, setSaved] = useState<{ key: string; setting: ItemSetting } | null>(null);
  // Ratings sent and not yet answered, by product (`productKey`), shown as pressed meanwhile.
  const [pending, setPending] = useState<Record<string, Thumbs>>({});
  // Products rated but never bought whose rating was taken back here (`rowsOf`).
  const [kept, setKept] = useState<Row[]>([]);
  // Products being saved, by `productKey`. Refs, not disabled buttons:
  // disabling a focused button drops its focus.
  const saving = useRef(new Set<string>());
  // A list taller than its box scrolls, and may hold no button to reach it by.
  const listRef = useRef<HTMLUListElement>(null);
  const [scrolls, setScrolls] = useState(false);

  const current = newer(setting, saved?.key === settingKey ? saved.setting : null);
  const rows = rowsOf(item, current?.products ?? [], kept);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => setScrolls(list.scrollHeight - list.clientHeight > 1);
    update();
    // The list's box changes size whenever it starts or stops scrolling. Where
    // there's nothing to watch it (jsdom), it's measured as its rows change.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(list);
    return () => observer?.disconnect();
  }, [rows.length]);

  if (rows.length === 0) return null;

  const statusOf = (row: Row): ProductRatingStatus | null => {
    const key = row.upc === null ? null : productKey(row.upc);
    if (key === null || !(key in pending)) return row.status;
    const rating = pending[key];
    return rating ? STATUS_OF[rating] : null;
  };

  async function press(row: Row, thumbs: "up" | "down") {
    const upc = row.upc;
    if (upc === null) return;
    const product = productKey(upc);
    if (saving.current.has(product)) return;
    const rating = statusOf(row) === STATUS_OF[thumbs] ? null : thumbs;
    saving.current.add(product);
    setPending((current) => ({ ...current, [product]: rating }));
    if (rating === null && row.count === null) {
      setKept((current) => [
        ...current.filter((other) => other.upc === null || !sameUpc(other.upc, upc)),
        { ...row, status: null },
      ]);
    }
    const key = settingKey;
    const answer = await onRate({ upc, brand: words(row.brand), description: words(row.description) }, rating);
    saving.current.delete(product);
    if (answer) {
      // Two answers can arrive in either order: the one saved last holds both ratings.
      setSaved((current) => ({
        key,
        setting: (current?.key === key ? newer(current.setting, answer) : undefined) ?? answer,
      }));
    }
    setPending(({ [product]: _answered, ...rest }) => rest);
  }

  return (
    <section className="purchase-products" aria-labelledby={`${id}-products`}>
      <h3 id={`${id}-products`} className="detail-section-label">
        Products
      </h3>
      <p className="muted purchase-products-note">
        Products you approve are picked for your Kroger cart. Others are offered, never picked.
      </p>
      <ul ref={listRef} tabIndex={scrolls ? 0 : undefined} aria-labelledby={scrolls ? `${id}-products` : undefined}>
        {rows.map((row) => {
          const status = statusOf(row);
          const name = productName(row);
          const brand = words(row.brand);
          const shown = words(row.description) ?? brand ?? (row.upc ? `Product code ${row.upc}` : "A product");
          return (
            <li key={row.key}>
              <div className="purchase-product-what">
                <span>{shown}</span>
                {brand && shown !== brand && !shown.toLowerCase().includes(brand.toLowerCase()) ? (
                  <span className="muted"> · {brand}</span>
                ) : null}
                {row.count !== null ? <span className="muted"> · {row.count.toLocaleString("en")}×</span> : null}
                {status ? <span className="purchase-product-status muted">{STATUS_TEXT[status]}</span> : null}
              </div>
              {row.upc !== null ? (
                <div className="purchase-product-thumbs">
                  <button
                    type="button"
                    className="purchase-thumb"
                    aria-pressed={status === "approved"}
                    aria-label={`Pick ${name} for my cart`}
                    disabled={!canWrite}
                    onClick={() => void press(row, "up")}
                  >
                    <span aria-hidden="true">👍</span>
                  </button>
                  <button
                    type="button"
                    className="purchase-thumb"
                    aria-pressed={status === "rejected"}
                    aria-label={`Don't pick ${name} for my cart`}
                    disabled={!canWrite}
                    onClick={() => void press(row, "down")}
                  >
                    <span aria-hidden="true">👎</span>
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
