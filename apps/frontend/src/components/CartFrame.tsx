/**
 * The Kroger cart review's frame (Phase 7 T6 and T7): the summary (store,
 * prices, total, counts), Send, the notices over the lines, and the run's
 * other states (nothing to review, building, failed). A sent run is
 * CartSent's.
 */
import { useId, type ReactNode } from "react";

import { cartLabel, type CartRun } from "@todo-app/shared/cart-runs";

import { CART_CAVEAT, countsText, plural, pricesAsOfText, weekLabel, type CartCounts } from "../lib/cartFormat";
import { formatMoney } from "../lib/dealFormat";

type SummaryProps = {
  run: CartRun;
  counts: CartCounts;
  canWrite: boolean;
  /** A rebuild is running, or a send is starting: the switch and Discard wait. */
  busy: boolean;
  onToggleInclude: (include: boolean) => void;
  onDiscard: () => void;
  /** Send, when it sits here rather than in the bar at the foot (CartFooter). */
  children?: ReactNode;
};

/** The summary: in a sticky column beside the lines on a wide screen, above them on a narrow one (KrogerCart.css). */
export function CartSummary({ run, counts, canWrite, busy, onToggleInclude, onDiscard, children }: SummaryProps) {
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
      {children}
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

/**
 * What sending takes now, by the user's Kroger account: `send`, or first
 * `connect` or `reconnect`; `loading` until that's known; `off` while the
 * server has no cart sign-in (`features.krogerCart`).
 */
export type SendStep = "off" | "loading" | "connect" | "reconnect" | "send";

type FooterProps = {
  counts: CartCounts;
  total: number;
  step: SendStep;
  canWrite: boolean;
  /** The cart is rebuilding, or a build is starting: Send waits. */
  busy: boolean;
  /** What the button says while its press is out ("Connecting…"), when it ignores another. */
  working: string | null;
  /** Why the last press didn't send. */
  problem: string | null;
  onPress: () => void;
  /** `inline` in the side summary; `bar`, stuck to the foot of the screen with the total, where the window is narrower. */
  placement: "inline" | "bar";
};

/**
 * The bar's ref: tells the page how tall it is now (`--send-bar`), so a
 * control tabbed to scrolls clear of it (KrogerCart.css). A note or a problem
 * makes it taller.
 */
function trackBarHeight(bar: HTMLDivElement | null) {
  if (!bar || typeof ResizeObserver === "undefined") return undefined;
  const page = document.documentElement.style;
  const observer = new ResizeObserver(() => page.setProperty("--send-bar", `${bar.offsetHeight}px`));
  observer.observe(bar);
  return () => {
    observer.disconnect();
    page.removeProperty("--send-bar");
  };
}

/**
 * Send, or what it takes first. One button whose words and press change with
 * the account, so focus stays on it. With nothing to send, or while it waits,
 * it's aria-disabled and says why.
 */
export function CartFooter({ counts, total, step, canWrite, busy, working, problem, onPress, placement }: FooterProps) {
  const id = useId();
  const items = plural(counts.toSend, "item");
  const connects = step === "connect" || step === "reconnect";
  const none = !connects && counts.toSend === 0;
  const off = none || step === "loading" || (busy && !connects) || working !== null;
  const note = none
    ? "Nothing is ready to send yet."
    : step === "connect"
      ? "You sign in to Kroger once. Chexter can't check out."
      : null;
  const label =
    working ??
    (step === "connect"
      ? "Connect Kroger to send"
      : step === "reconnect"
        ? "Reconnect Kroger"
        : `Send to Kroger cart (${items})`);
  if (step === "off") {
    return <p className="cart-footer-note">Sending to your Kroger cart isn&apos;t set up yet.</p>;
  }
  return (
    <div ref={placement === "bar" ? trackBarHeight : undefined} className={`cart-footer ${placement}`}>
      {placement === "bar" ? (
        <p className="cart-footer-total">
          <strong>{formatMoney(total)}</strong> <span className="muted">estimated · {items}</span>
        </p>
      ) : null}
      <div className="cart-footer-send">
        <button
          type="button"
          className="primary-button cart-send-button"
          disabled={!canWrite}
          aria-disabled={off || undefined}
          aria-describedby={note ? `${id}-note` : undefined}
          onClick={() => {
            if (!off) onPress();
          }}
        >
          {label}
        </button>
        {note ? (
          <p id={`${id}-note`} className="cart-footer-note">
            {note}
          </p>
        ) : null}
      </div>
      <SendProblem text={problem} />
    </div>
  );
}

/**
 * Why a send, a connect or Mark these done didn't work, beside its button:
 * the app's error banner is at the top of the page, which a long cart scrolls
 * away. The region is always there, so its text is read as it goes in.
 */
export function SendProblem({ text }: { text: string | null }) {
  return (
    <div role="alert" className="cart-send-problem">
      {text ? <p className="form-error">{text}</p> : null}
    </div>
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

/** No run: what to do next. */
export function EmptyRun({ canWrite, onBuild }: { canWrite: boolean; onBuild: () => void }) {
  return (
    <section className="cart-empty">
      <p>Nothing to review. Build a cart from your Groceries list.</p>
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

type FailedProps = {
  failure: string;
  canWrite: boolean;
  onRetry: () => void;
  onPreferences: () => void;
  /** To the sent cart this build took the place of; null when there was none. */
  onBack: (() => void) | null;
};

/**
 * A first build that failed: why, and Try again (or Preferences, when the
 * store is gone), and the way back to a sent cart, which may still have items
 * to check, send or mark done.
 */
export function FailedRun({ failure, canWrite, onRetry, onPreferences, onBack }: FailedProps) {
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
      {onBack ? (
        <button type="button" className="ghost-button" onClick={onBack}>
          Back to your last cart
        </button>
      ) : null}
    </section>
  );
}
