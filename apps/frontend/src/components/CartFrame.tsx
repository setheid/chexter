/**
 * The Kroger cart review's frame (Phase 7 T6): the summary (store, prices,
 * total, counts), the notices over the lines, and the run's other states
 * (nothing to review, building, failed, sent).
 */
import type { ReactNode } from "react";

import { cartLabel, type CartRun } from "@todo-app/shared/cart-runs";

import { CART_CAVEAT, countsText, plural, pricesAsOfText, weekLabel, type CartCounts } from "../lib/cartFormat";
import { formatMoney } from "../lib/dealFormat";

type SummaryProps = {
  run: CartRun;
  counts: CartCounts;
  canWrite: boolean;
  /** A rebuild is running: the switch and Discard wait. */
  busy: boolean;
  onToggleInclude: (include: boolean) => void;
  onDiscard: () => void;
};

/** The summary: in a sticky column beside the lines on a wide screen, above them on a narrow one (KrogerCart.css). */
export function CartSummary({ run, counts, canWrite, busy, onToggleInclude, onDiscard }: SummaryProps) {
  return (
    <section className="cart-summary" aria-labelledby="cart-store">
      <div>
        <p className="eyebrow">{weekLabel(run.weekIso)}</p>
        <h3 id="cart-store" className="cart-store">
          {run.store?.name ?? "Your Kroger store"}
        </h3>
        {run.pricesAsOf ? <p className="cart-asof">Prices as of {pricesAsOfText(run.pricesAsOf)}</p> : null}
        <p className="cart-counts">{countsText(counts)}</p>
      </div>
      <div>
        <p className="cart-total-label">Estimated total</p>
        <p className="cart-total">{formatMoney(run.estimatedTotal)}</p>
        <p className="cart-caveat">{CART_CAVEAT}</p>
      </div>
      {/* T7 puts Send here. */}
      <p className="cart-send-note">Sending to Kroger comes next.</p>
      <div className="cart-summary-tools">
        <label className="cart-include">
          <input
            type="checkbox"
            className="check-box"
            checked={run.includeOtherStores}
            disabled={!canWrite || busy}
            onChange={(event) => onToggleInclude(event.target.checked)}
          />
          <span>Include items you buy elsewhere</span>
        </label>
        <button
          type="button"
          className="ghost-button pref-small-button"
          disabled={!canWrite || busy}
          onClick={onDiscard}
        >
          Discard cart
        </button>
      </div>
    </section>
  );
}

type CartNotice = { key: string; text: ReactNode; action?: { label: string; onClick: () => void } };

/** What a run says above its lines: rebuilding, a failed rebuild, the list changed, prices old, lines left out. */
function noticesFor(run: CartRun, { rebuilding, onRebuild }: { rebuilding: boolean; onRebuild: () => void }) {
  const notices: CartNotice[] = [];
  if (rebuilding) {
    notices.push({ key: "rebuilding", text: "Rebuilding your cart… Your choices carry over." });
    return notices;
  }
  if (run.failure) {
    notices.push({
      key: "rebuild-failed",
      text: `Couldn't rebuild: ${cartLabel("failure", run.failure)}`,
      action: { label: "Try again", onClick: onRebuild },
    });
  }
  if (run.stale) {
    notices.push({
      key: "stale",
      text: "Your Groceries list changed.",
      action: { label: "Rebuild", onClick: onRebuild },
    });
  } else if (run.pricesStale) {
    notices.push({ key: "prices", text: "Prices may have changed.", action: { label: "Rebuild", onClick: onRebuild } });
  }
  if (run.leftOut > 0) {
    notices.push({
      key: "left-out",
      text: `${plural(run.leftOut, "more item")} weren't included. A cart takes up to 100.`,
    });
  }
  return notices;
}

type NoticesProps = { run: CartRun; rebuilding: boolean; canWrite: boolean; onRebuild: () => void };

export function CartNotices({ run, rebuilding, canWrite, onRebuild }: NoticesProps) {
  const notices = noticesFor(run, { rebuilding, onRebuild });
  if (notices.length === 0) return null;
  return (
    <div className="cart-notices">
      {notices.map((notice) => (
        <div
          key={notice.key}
          className={`cart-notice ${notice.key}`}
          role={notice.key === "rebuilding" ? "status" : undefined}
        >
          <p>{notice.text}</p>
          {notice.action ? (
            <button
              type="button"
              className="ghost-button pref-small-button"
              disabled={!canWrite}
              onClick={notice.action.onClick}
            >
              {notice.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** No run, or a sent one: what to do next. */
export function EmptyRun({ sent, canWrite, onBuild }: { sent: boolean; canWrite: boolean; onBuild: () => void }) {
  return (
    <section className="cart-empty">
      <p>
        {sent
          ? "Your last cart was sent to Kroger. Build a new one from your Groceries list."
          : "Nothing to review. Build a cart from your Groceries list."}
      </p>
      <button type="button" className="primary-button" disabled={!canWrite} onClick={onBuild}>
        Build Kroger cart
      </button>
    </section>
  );
}

/** A first build: placeholder lines until the run comes back. */
export function BuildingRun({ storeName }: { storeName: string }) {
  return (
    <section className="cart-building" aria-busy="true">
      <div className="cart-notice building" role="status">
        <p>
          <strong>Building your cart…</strong> Searching {storeName} for your Groceries list. This can take up to a
          minute.
        </p>
      </div>
      <div className="cart-skeleton" aria-hidden="true">
        {[0, 1, 2, 3].map((key) => (
          <div key={key} className="cart-skeleton-line">
            <span className="cart-skeleton-bar short" />
            <span className="cart-skeleton-bar long" />
            <span className="cart-skeleton-bar" />
          </div>
        ))}
      </div>
    </section>
  );
}

type FailedProps = { failure: string; canWrite: boolean; onRetry: () => void; onPreferences: () => void };

/** A first build that failed: why, and Try again (or Preferences, when the store is gone). */
export function FailedRun({ failure, canWrite, onRetry, onPreferences }: FailedProps) {
  return (
    <section className="cart-empty" aria-labelledby="cart-failed">
      <h3 id="cart-failed">Your cart couldn&apos;t be built</h3>
      <p>{cartLabel("failure", failure)}</p>
      {failure === "storeGone" ? (
        <button type="button" className="primary-button" onClick={onPreferences}>
          Choose a store
        </button>
      ) : (
        <button type="button" className="primary-button" disabled={!canWrite} onClick={onRetry}>
          Try again
        </button>
      )}
    </section>
  );
}
