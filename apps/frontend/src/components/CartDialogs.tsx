/**
 * The Kroger cart's dialogs (Phase 7 T6): Swap, a line's products, and Buy
 * elsewhere. Discard uses the app's ConfirmDialog.
 */
import { useId, useState } from "react";

import { isKroger } from "@todo-app/shared";
import { isChoosable, isSendable } from "@todo-app/shared/cart-picking";
import { cartLabel, type CartCandidate, type CartLine } from "@todo-app/shared/cart-runs";
import { KROGER_STOCK_LEVELS } from "@todo-app/shared/kroger-vocabulary";

import { bylineOf, needOf, priceText, tagNotes } from "../lib/cartFormat";
import { formatMoney, formatSaleEnd } from "../lib/dealFormat";
import { Dialog } from "./Dialog";
import { FormField } from "./FormField";

const APPROVAL_NOTES: Record<string, string> = {
  approved: "Your pick",
  sizeApproved: "Another size of your pick",
  tried: "Tried, not rated",
};

/** Why a product isn't listed first, in the user's words; null when it is. */
function whyNot(candidate: CartCandidate): string | null {
  if (candidate.unavailableReason && candidate.unavailableReason !== "ruleUnmet") {
    return cartLabel("unavailable", candidate.unavailableReason);
  }
  if (candidate.approval === "rejected") return "You turned this down.";
  if (candidate.avoided) return "Your preferences avoid this.";
  return null;
}

/** What Swap notes about a product: its rating, whether it was bought before, its labels, low stock. */
function swapNotes(candidate: CartCandidate): string[] {
  const notes = [
    candidate.approval ? (APPROVAL_NOTES[candidate.approval] ?? null) : null,
    candidate.bought && candidate.approval !== "approved" ? "Bought before" : null,
    candidate.unavailableReason === "ruleUnmet" ? cartLabel("unavailable", "ruleUnmet") : null,
    ...tagNotes(candidate),
    candidate.stockLevel === KROGER_STOCK_LEVELS.low ? "Low stock" : null,
  ];
  return notes.filter((note): note is string => note !== null);
}

/** A Kroger product as Swap lists it: Kroger's words, wrapped, and its price and sale's end as Kroger lists them. */
function SwapProduct({ product }: { product: CartCandidate }) {
  const byline = bylineOf(product);
  const notes = swapNotes(product);
  return (
    <div className="cart-product">
      <p className="cart-product-description">{product.description}</p>
      {byline ? <p className="cart-product-byline">{byline}</p> : null}
      <p className="cart-product-price">
        <span className={product.promoPrice !== null ? "cart-sale" : undefined}>{priceText(product)}</span>
        {product.promoEndsDay ? <span> · Sale ends {formatSaleEnd(product.promoEndsDay)}</span> : null}
      </p>
      {notes.length > 0 ? (
        <ul className="cart-notes" aria-label="Notes">
          {notes.map((note) => (
            <li key={note} className="meta-chip">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type SwapProps = {
  open: boolean;
  line: CartLine | null;
  storeName: string;
  canWrite: boolean;
  onClose: () => void;
  /** Returns null when the choice is taken (the caller closes the dialog), or why it can't be now. */
  onChoose: (upc: string) => string | null;
  returnFocus?: () => HTMLElement | null;
};

/**
 * A line's products: those picked as usual first, in the server's order;
 * then those turned down or avoided, each saying why, with **Pick this
 * time** (this cart only: the rating and the rule stay); then those Kroger
 * can't sell for pickup, saying why, with no choice.
 */
export function SwapDialog({ open, line, storeName, canWrite, onClose, onChoose, returnFocus }: SwapProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      returnFocus={returnFocus}
      width={640}
      pinned
      eyebrow={line?.searchTerm ? `Searched “${line.searchTerm}”` : undefined}
      title={line ? (line.selectedUpc ? `Swap ${line.title}` : `Choose ${line.title}`) : ""}
      description={line ? [needOf(line), storeName].filter(Boolean).join(" · ") : null}
    >
      {line ? <SwapList line={line} canWrite={canWrite} onChoose={onChoose} /> : null}
    </Dialog>
  );
}

/** The products, and why a choice wasn't taken: mounted with the open dialog, so the next opening starts clean. */
function SwapList({ line, canWrite, onChoose }: Pick<SwapProps, "canWrite" | "onChoose"> & { line: CartLine }) {
  const [refused, setRefused] = useState<string | null>(null);
  const { candidates } = line;
  const ordered = [
    ...candidates.filter(isChoosable),
    ...candidates.filter((candidate) => !isChoosable(candidate) && isSendable(candidate)),
    ...candidates.filter((candidate) => !isSendable(candidate)),
  ];
  const firstChoice = ordered.find((candidate) => isChoosable(candidate) && candidate.upc !== line.selectedUpc);
  const choose = (upc: string) => setRefused(onChoose(upc));
  return (
    <>
      {refused ? (
        <p className="form-error swap-refused" role="alert">
          {refused}
        </p>
      ) : null}
      <ul className="swap-list">
        {ordered.map((candidate) => {
          const chosen = candidate.upc === line.selectedUpc;
          const reason = whyNot(candidate);
          const named = `${candidate.description}${candidate.size ? `, ${candidate.size}` : ""}`;
          return (
            <li key={candidate.upc} className={reason ? "swap-option set-apart" : "swap-option"}>
              <SwapProduct product={candidate} />
              <div className="swap-buy">
                {candidate.lineCost !== null ? (
                  <p className="swap-cost">
                    <strong>{formatMoney(candidate.lineCost)}</strong>
                    {candidate.packageCount > 1 && candidate.price !== null ? (
                      <span className="swap-each">
                        {candidate.byWeight
                          ? `${candidate.packageCount} lb × ${formatMoney(candidate.price)}/lb`
                          : `${candidate.packageCount} × ${formatMoney(candidate.price)}`}
                      </span>
                    ) : null}
                  </p>
                ) : null}
                {chosen ? (
                  <span className="swap-chosen">In your cart</span>
                ) : reason ? (
                  <>
                    <p className="swap-why">{reason}</p>
                    {isSendable(candidate) ? (
                      <button
                        type="button"
                        className="ghost-button pref-small-button"
                        disabled={!canWrite}
                        aria-label={`Pick this time: ${named}`}
                        onClick={() => choose(candidate.upc)}
                      >
                        Pick this time
                      </button>
                    ) : null}
                  </>
                ) : (
                  <button
                    type="button"
                    className="primary-button pref-small-button"
                    disabled={!canWrite}
                    data-autofocus={candidate === firstChoice ? true : undefined}
                    aria-label={`Choose ${named}`}
                    onClick={() => choose(candidate.upc)}
                  >
                    Choose
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="swap-source">Prices come from Kroger for your store. Digital coupons aren&apos;t included.</p>
    </>
  );
}

type ElsewhereProps = {
  open: boolean;
  line: CartLine | null;
  /** The stores the user buys at, as suggestions (Kroger left out: that's not elsewhere). */
  stores: string[];
  canWrite: boolean;
  onClose: () => void;
  /** Resolves to null once saved (the caller closes the dialog), or to why it wasn't. */
  onSave: (store: string) => Promise<string | null>;
  returnFocus?: () => HTMLElement | null;
};

/** Buy elsewhere: the store, with the user's stores as suggestions. Saved, the line is skipped and the item keeps the store. */
export function ElsewhereDialog({ open, line, stores, canWrite, onClose, onSave, returnFocus }: ElsewhereProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      returnFocus={returnFocus}
      width={460}
      title={line ? `Buy ${line.title} elsewhere` : ""}
      description="Your Kroger carts leave it out, and your Groceries list shows where you buy it."
    >
      {line ? (
        <ElsewhereForm key={line.id} stores={stores} canWrite={canWrite} onClose={onClose} onSave={onSave} />
      ) : null}
    </Dialog>
  );
}

/**
 * The form, mounted with the open dialog and keyed by its line: a save still
 * out when the dialog closed can't disable another line's form, or put its
 * error there.
 */
function ElsewhereForm({
  stores,
  canWrite,
  onClose,
  onSave,
}: Pick<ElsewhereProps, "stores" | "canWrite" | "onClose" | "onSave">) {
  const id = useId();
  const [store, setStore] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <form
      className="cart-form"
      noValidate
      aria-busy={saving || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        const name = store.trim();
        if (saving) return;
        if (!name) {
          setError("Name the store");
          return;
        }
        // Any of Kroger's names, as the server refuses them: that's not elsewhere.
        if (isKroger(name)) {
          setError("Name a store other than Kroger");
          return;
        }
        setSaving(true);
        void onSave(name).then((refused) => {
          setSaving(false);
          setError(refused);
        });
      }}
    >
      <FormField
        id={`${id}-store`}
        label="Store"
        value={store}
        list={`${id}-stores`}
        autoComplete="off"
        maxLength={60}
        error={error}
        data-autofocus
        onChange={(event) => {
          setStore(event.target.value);
          setError(null);
        }}
      />
      <datalist id={`${id}-stores`}>
        {stores.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className="composer-actions">
        <button type="button" className="ghost-button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="primary-button" disabled={!canWrite} aria-disabled={saving || undefined}>
          {saving ? "Saving…" : "Buy elsewhere"}
        </button>
      </div>
    </form>
  );
}
