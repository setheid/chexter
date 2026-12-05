/**
 * An ingredient's deals in the recipe details (Phase 5 T7), shown by the
 * "See the deal" disclosure (IngredientDeals).
 *
 * Kroger's brand, description, size and prices are shown as Kroger returns
 * them: wrapped, never truncated or reworded. Our notes ("Your usual",
 * "Labeled organic", "Low stock") come from the server, in its order.
 */
import type { Deal } from "@todo-app/shared/recipe-deals";

import { formatMoney, formatSaleEnd } from "../lib/dealFormat";
import "./DealList.css";

/** A by-weight product's prices are per pound (T1's probe). */
function unit(deal: Deal): string {
  return deal.soldBy === "WEIGHT" ? "/lb" : "";
}

export function DealList({ deals }: { deals: readonly Deal[] }) {
  return (
    <>
      <ul className="deal-list">
        {deals.map((deal) => {
          const byline = [deal.brand, deal.size].filter(Boolean).join(" · ");
          return (
            <li key={deal.productId} className="deal">
              <p className="deal-description">{deal.description}</p>
              {byline ? <p className="deal-byline">{byline}</p> : null}
              <p className="deal-price">
                <strong>
                  Sale {formatMoney(deal.promoPrice)}
                  {unit(deal)}
                </strong>
                {deal.regularPrice !== null ? (
                  <>
                    {" · "}Regular {formatMoney(deal.regularPrice)}
                    {unit(deal)}
                  </>
                ) : null}
              </p>
              {deal.endsDay ? <p className="deal-ends">Sale ends {formatSaleEnd(deal.endsDay)}</p> : null}
              {deal.notes.length > 0 ? (
                <ul className="deal-notes" aria-label="Notes">
                  {deal.notes.map((note) => (
                    <li key={note} className="meta-chip">
                      {note}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="deal-source">Prices come from Kroger for your store. Digital coupons aren&apos;t included.</p>
    </>
  );
}
