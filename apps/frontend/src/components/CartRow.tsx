/**
 * One Kroger cart line as a row of the review's receipt (Phase 7 T6): the
 * item and its need, the product in a line (as Kroger lists it, wrapped,
 * never truncated), the count and the line's cost, with the prices lined
 * up. What it asks shows under it; Change opens the stepper and the line's
 * actions. A line that just got its product or count says so with a green
 * check, and a line leaving its group folds away (`progress`). A sent line
 * (`result`, T7) shows what became of it where the count was, and the count
 * beside the price.
 */
import { useId, useLayoutEffect, useRef, useState } from "react";

import { reviewGroup, selectedCandidate } from "@todo-app/shared/cart-picking";
import type { CartCandidate, CartLine } from "@todo-app/shared/cart-runs";

import { bylineOf, lineCost, needOf, notesFor, plural, priceText, sendResultText, skipText } from "../lib/cartFormat";
import { formatMoney, formatSaleEnd } from "../lib/dealFormat";
import {
  FoundMark,
  LineActions,
  LineAsks,
  PackageStepper,
  type LineHandlers,
  type LineProgress,
} from "./CartLineParts";

/** Review reasons answered by setting the count, so the row opens with the stepper showing. */
const COUNT_REASONS = ["noAmount", "largeSurplus", "capped", "ambiguousUnits"];

/** How long a row takes to fold away; KrogerCart.css's transition matches. */
export const CART_ROW_LEAVE_MS = 450;

/** A sent line's count, beside its price: "2 packages", "3 lb"; nothing for one package, or a weight that is its size. */
function countText({ byWeight, size }: CartCandidate, packages: number): string | null {
  const weight = `${packages} lb`;
  if (byWeight) return weight === size ? null : weight;
  return packages > 1 ? plural(packages, "package") : null;
}

type Props = {
  line: CartLine;
  canWrite: boolean;
  handlers: LineHandlers;
  storeOf: (itemKey: string) => string | null;
  /** The run is rebuilding: the line shows, but nothing on it can be changed. */
  readOnly?: boolean;
  /** The count the stepper shows: a press's own, until the server's answer catches up. */
  count?: number;
  progress?: LineProgress;
  /** A sent run's line: its send result, null for not sent. Its product shows even once its task is done. */
  result?: string | null;
};

export function CartRow({ line, canWrite, handlers, storeOf, readOnly = false, count, progress, result }: Props) {
  const id = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  const group = reviewGroup(line);
  const product = selectedCandidate(line);
  const packages = count ?? line.packageCount;
  const cost = lineCost(product, packages);
  const need = needOf(line);
  const writable = canWrite && !readOnly;
  const sent = result !== undefined;
  const quiet = !sent && (group === "skipped" || group === "done");
  const notes = notesFor(line, product);
  const foundText = progress?.phase === "found" || progress?.phase === "leaving" ? progress.text : null;
  const leaving = progress?.phase === "leaving";

  const countReason = group === "needsReview" && COUNT_REASONS.includes(line.reviewReason ?? "");
  const [open, setOpen] = useState(countReason);
  // A search that leaves the line asking for a count opens the stepper, as a build's does. Set while rendering, so
  // the closed row never paints.
  const [askedForCount, setAskedForCount] = useState(countReason);
  if (countReason !== askedForCount) {
    setAskedForCount(countReason);
    if (countReason) setOpen(true);
  }

  // Fold from the row's own height to nothing: a height transition can't start from auto. A row that stays after all
  // gets its own height back.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!leaving || !row) return;
    row.style.height = `${row.offsetHeight}px`;
    void row.offsetHeight;
    row.style.height = "0px";
    return () => {
      row.style.height = "";
    };
  }, [leaving]);

  const skipped = group === "skipped" ? skipText(line, storeOf) : null;
  const className = ["cart-row", quiet ? `quiet ${group}` : "", leaving ? "leaving" : ""].filter(Boolean).join(" ");

  return (
    // Folding away: as it looked, out of reach; focus has moved on to the next line.
    <li ref={rowRef} className={className} data-line-id={line.id} inert={leaving}>
      <div className="cart-row-main">
        <div className="cart-row-item">
          <h4 className="cart-row-title">{line.title}</h4>
          {quiet && group === "done" ? (
            <span className="cart-row-need">Done</span>
          ) : skipped ? (
            <span className="cart-row-need">{skipped}</span>
          ) : !quiet && need ? (
            <span className="cart-row-need">{need}</span>
          ) : null}
        </div>
        {quiet ? null : (
          <>
            <div className="cart-row-product">
              {product ? (
                <>
                  <p className="cart-row-description">{product.description}</p>
                  <p className="cart-row-byline">
                    {[bylineOf(product), priceText(product), sent ? countText(product, packages) : null]
                      .filter(Boolean)
                      .join(" · ")}
                    {product.promoEndsDay ? ` · Sale ends ${formatSaleEnd(product.promoEndsDay)}` : ""}
                  </p>
                  {notes.length > 0 ? <p className="cart-row-notes">{notes.join(" · ")}</p> : null}
                </>
              ) : (
                <p className="cart-row-byline">No product chosen</p>
              )}
            </div>
            <div className="cart-row-count">
              {sent ? (
                <span className={`cart-result ${result ?? "none"}`}>{sendResultText(result)}</span>
              ) : product ? (
                product.byWeight ? (
                  `${packages} lb`
                ) : (
                  `${packages}×`
                )
              ) : null}
            </div>
            <div className="cart-row-cost">{cost !== null ? formatMoney(cost) : null}</div>
          </>
        )}
        {sent ? null : (
          <div className="cart-row-toggle-cell">
            {readOnly ? null : quiet ? (
              <LineActions line={line} canWrite={writable} handlers={handlers} className="cart-row-inline-actions" />
            ) : (
              <button
                type="button"
                className="ghost-button pref-small-button cart-row-toggle"
                aria-expanded={open}
                aria-controls={`${id}-more`}
                aria-label={`${open ? "Close" : "Change"} ${line.title}`}
                onClick={() => setOpen((was) => !was)}
              >
                {open ? "Close" : "Change"}
              </button>
            )}
          </div>
        )}
      </div>
      {foundText ? (
        <div className="cart-asks">
          <p className="cart-ask cart-ask-found">
            <FoundMark /> {foundText}
          </p>
        </div>
      ) : null}
      {readOnly ? null : <LineAsks line={line} canWrite={writable} handlers={handlers} progress={progress} />}
      {!readOnly && !quiet && open ? (
        <div id={`${id}-more`} className="cart-row-more">
          {product ? (
            <PackageStepper
              count={packages}
              title={line.title}
              byWeight={product.byWeight}
              canWrite={writable}
              onChange={(next) => handlers.onCount(line, next)}
            />
          ) : null}
          <LineActions line={line} canWrite={writable} handlers={handlers} hideSkip={group === "needsReview"} />
        </div>
      ) : null}
    </li>
  );
}
