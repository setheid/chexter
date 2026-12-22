/**
 * A Kroger cart line's parts (Phase 7 T6): what the line asks of the user,
 * each a cream strip with its answers (a reason to look, a product to rate,
 * a cheaper option, a brand to confirm), its search, its own actions, and
 * the package stepper. CartRow puts them together.
 */
import { useId, useState } from "react";

import { CheckCircleIcon } from "@solar-icons/react/bold/check-circle";
import { DislikeIcon } from "@solar-icons/react/linear/dislike";
import { LikeIcon } from "@solar-icons/react/linear/like";
import { asksUsualBrand, findCandidate, reviewGroup, selectedCandidate } from "@todo-app/shared/cart-picking";
import { CART_PACKAGE_COUNT_MAX, cartLabel, type CartLine } from "@todo-app/shared/cart-runs";
import { searchTermFor } from "@todo-app/shared/deals";
import { KROGER_TERM_MAX_LENGTH } from "@todo-app/shared/kroger";

import { plural } from "../lib/cartFormat";
import { formatMoney } from "../lib/dealFormat";

export type LineHandlers = {
  onCount: (line: CartLine, count: number) => void;
  onSwap: (line: CartLine) => void;
  /** Skip, no reason given: the Skipped row shows no text. */
  onSkip: (line: CartLine) => void;
  /** Skip, already have it: "You have it". */
  onHaveIt: (line: CartLine) => void;
  onElsewhere: (line: CartLine) => void;
  onUnskip: (line: CartLine) => void;
  onKeepUsual: (line: CartLine) => void;
  onTakeOffer: (line: CartLine) => void;
  onRate: (line: CartLine, upc: string, rating: "up" | "down") => void;
  onConfirm: (line: CartLine) => void;
  onSearch: (line: CartLine, term: string) => void;
};

/**
 * What a line is doing beyond its data, from a search's press or a choice
 * until the user has seen the answer (KrogerCartView holds it by line):
 * - `searching`: the request is out; the field and button wait.
 * - `found`: the line got its product or count (a search, a Swap choice, the
 *   stepper) and leaves Needs a look or Quick questions. It stays where it is
 *   with a green check for a few seconds, then folds away.
 * - `leaving`: the line folds away where it is (any action that changes its
 *   group), then joins its group; `text` is the check it showed, if it was held.
 * - `flagged`: a search found a product, but the line still needs a look. It
 *   stays, with the check above its reason, until the user answers.
 * - `choose`: products came back for the user's words; the line stays to choose one.
 * - `empty`: nothing matched those words.
 */
export type LineProgress =
  | { phase: "searching"; term: string }
  | { phase: "found"; text: string }
  | { phase: "leaving"; text: string | null }
  | { phase: "flagged"; text: string }
  | { phase: "choose"; term: string; count: number }
  | { phase: "empty"; term: string };

/** Review reasons with no product, whose answer is a search. */
const SEARCH_REASONS = ["noMatch", "notSearched", "chooseOne", "unavailable", "ruleUnmet", "onlyAvoided"];

/** The green check that marks what a search found or a choice settled. */
export function FoundMark() {
  return <CheckCircleIcon className="cart-found-mark" />;
}

/** 👍 and 👎 as Solar's Like and Dislike, with the words beside them. */
function Thumb({
  up,
  label,
  text,
  canWrite,
  onPress,
}: {
  up: boolean;
  label: string;
  text: string;
  canWrite: boolean;
  onPress: () => void;
}) {
  const Icon = up ? LikeIcon : DislikeIcon;
  return (
    <button type="button" className="cart-thumb" disabled={!canWrite} aria-label={label} onClick={onPress}>
      <Icon className="cart-thumb-icon" /> {text}
    </button>
  );
}

type AsksProps = { line: CartLine; canWrite: boolean; handlers: LineHandlers; progress?: LineProgress };

/** What a line asks, under its row; nothing for a line in the cart, skipped, or done. A line can ask more than one. */
export function LineAsks({ line, canWrite, handlers, progress }: AsksProps) {
  const group = reviewGroup(line);
  if (group !== "needsReview" && group !== "question") return null;
  const product = selectedCandidate(line);
  const asks: React.ReactNode[] = [];

  if (group === "needsReview" && line.reviewReason) {
    const searchable = product === null && SEARCH_REASONS.includes(line.reviewReason);
    const note =
      progress?.phase === "choose"
        ? `Found ${plural(progress.count, "product")} for “${progress.term}”.`
        : progress?.phase === "flagged"
          ? progress.text
          : null;
    asks.push(
      <div key="review" className="cart-ask cart-ask-review">
        {note ? (
          <p className="cart-ask-status">
            <FoundMark /> {note}
          </p>
        ) : null}
        <p className="cart-ask-text">{cartLabel("review", line.reviewReason)}</p>
        <div className="cart-ask-answers">
          {product !== null && line.reviewReason !== "byWeight" ? (
            <button
              type="button"
              className="primary-button pref-small-button"
              disabled={!canWrite}
              aria-label={`Looks right: ${line.title}`}
              onClick={() => handlers.onConfirm(line)}
            >
              Looks right
            </button>
          ) : null}
          {line.reviewReason === "chooseOne" || (product === null && line.candidates.length > 0) ? (
            <button
              type="button"
              className="primary-button pref-small-button cart-choose"
              disabled={!canWrite}
              aria-label={`${line.reviewReason === "chooseOne" ? `Choose from ${line.candidates.length}` : "See products"} for ${line.title}`}
              onClick={() => handlers.onSwap(line)}
            >
              {line.reviewReason === "chooseOne" ? `Choose from ${line.candidates.length}` : "See products"}
            </button>
          ) : null}
          <button
            type="button"
            className="ghost-button pref-small-button"
            disabled={!canWrite}
            aria-label={`Skip ${line.title}`}
            onClick={() => handlers.onSkip(line)}
          >
            Skip
          </button>
        </div>
        {searchable ? (
          <LineSearch
            line={line}
            canWrite={canWrite}
            progress={progress}
            onSearch={(term) => handlers.onSearch(line, term)}
          />
        ) : null}
      </div>,
    );
  }

  if (line.rate) {
    const rate = line.rate;
    const name = rate.description ?? rate.brand ?? "this product";
    asks.push(
      <div key="rate" className="cart-ask">
        <p className="cart-ask-text">You tried {name} last time. Keep it?</p>
        <div className="cart-ask-answers">
          <Thumb
            up
            label={`Yes, pick ${name} for my cart`}
            text="Yes"
            canWrite={canWrite}
            onPress={() => handlers.onRate(line, rate.upc, "up")}
          />
          <Thumb
            up={false}
            label={`No, don't pick ${name} for my cart`}
            text="No"
            canWrite={canWrite}
            onPress={() => handlers.onRate(line, rate.upc, "down")}
          />
        </div>
      </div>,
    );
  }

  const offered = line.offer && !line.reviewed ? findCandidate(line, line.offer.upc) : undefined;
  if (line.offer && offered) {
    asks.push(
      <div key="offer" className="cart-ask">
        <p className="cart-ask-text">
          {offered.description} is {formatMoney(line.offer.savingPerLine)} cheaper this week
          {offered.promoPrice !== null ? " (on sale)" : ""}.
        </p>
        <div className="cart-ask-answers">
          <button
            type="button"
            className="ghost-button pref-small-button"
            disabled={!canWrite}
            aria-label={`Keep usual: ${line.title}`}
            onClick={() => handlers.onKeepUsual(line)}
          >
            Keep usual
          </button>
          <button
            type="button"
            className="primary-button pref-small-button"
            disabled={!canWrite}
            aria-label={`Switch this time: ${line.title}`}
            onClick={() => handlers.onTakeOffer(line)}
          >
            Switch this time
          </button>
        </div>
      </div>,
    );
  }

  if (asksUsualBrand(line) && product) {
    const name = product.description;
    asks.push(
      <div key="brand" className="cart-ask">
        <p className="cart-ask-text">Is this your usual {product.brand ?? "brand"}?</p>
        <div className="cart-ask-answers">
          <Thumb
            up
            label={`Yes, pick ${name} for my cart`}
            text="Yes"
            canWrite={canWrite}
            onPress={() => handlers.onRate(line, product.upc, "up")}
          />
          <Thumb
            up={false}
            label={`No, don't pick ${name} for my cart`}
            text="No"
            canWrite={canWrite}
            onPress={() => handlers.onRate(line, product.upc, "down")}
          />
        </div>
      </div>,
    );
  }

  return asks.length > 0 ? <div className="cart-asks">{asks}</div> : null;
}

/**
 * What Search again searches for a line Kroger didn't answer: the item's own
 * term, exactly as a build asks for it. The server takes any other words
 * (the title's plural, say) as the user's own, and then picks nothing unapproved.
 */
function ownTerm(line: CartLine): string {
  return searchTermFor(line.itemKey) ?? line.title.toLowerCase().slice(0, KROGER_TERM_MAX_LENGTH);
}

/**
 * Search Kroger, in the user's own words; for a line Kroger didn't answer,
 * the item's own term to try again. While the search is out the button reads
 * Searching… and ignores presses (aria-disabled, so focus stays on it).
 */
function LineSearch({
  line,
  canWrite,
  progress,
  onSearch,
}: {
  line: CartLine;
  canWrite: boolean;
  progress?: LineProgress;
  onSearch: (term: string) => void;
}) {
  const id = useId();
  const [term, setTerm] = useState(
    () =>
      (progress && "term" in progress ? progress.term : null) ??
      line.searchTerm ??
      (line.reviewReason === "notSearched" ? ownTerm(line) : ""),
  );
  const [tooShort, setTooShort] = useState(false);
  const searching = progress?.phase === "searching";
  const status = tooShort
    ? "Type at least 3 letters."
    : progress?.phase === "searching"
      ? `Searching Kroger for “${progress.term}”…`
      : progress?.phase === "empty"
        ? `Nothing matched “${progress.term}”. Try other words.`
        : null;
  return (
    <form
      className="cart-search"
      aria-busy={searching || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (searching) return;
        if (term.trim().length < 3) {
          setTooShort(true);
          return;
        }
        onSearch(term.trim());
      }}
    >
      <label htmlFor={id} className="sr-only">
        Search Kroger for {line.title}
      </label>
      <div className="cart-search-row">
        <input
          id={id}
          className="cart-search-input"
          value={term}
          placeholder="Search Kroger"
          maxLength={KROGER_TERM_MAX_LENGTH}
          readOnly={searching}
          aria-describedby={status ? `${id}-status` : undefined}
          aria-invalid={tooShort || undefined}
          onChange={(event) => {
            setTerm(event.target.value);
            setTooShort(false);
          }}
        />
        <button
          type="submit"
          className="ghost-button pref-small-button cart-search-button"
          disabled={!canWrite}
          aria-disabled={searching || undefined}
        >
          {searching ? (
            <>
              <span className="cart-spinner" aria-hidden="true" /> Searching…
            </>
          ) : line.reviewReason === "notSearched" ? (
            "Search again"
          ) : (
            "Search"
          )}
        </button>
      </div>
      {status ? (
        <p id={`${id}-status`} className="cart-search-status">
          {status}
        </p>
      ) : null}
    </form>
  );
}

type ActionsProps = {
  line: CartLine;
  canWrite: boolean;
  handlers: LineHandlers;
  className?: string;
  /** A line that needs a look carries Skip in its strip. */
  hideSkip?: boolean;
};

/** A line's own actions: Swap, Skip, Have it, Buy elsewhere; Add back on a skipped line. */
export function LineActions({
  line,
  canWrite,
  handlers,
  className = "cart-line-actions",
  hideSkip = false,
}: ActionsProps) {
  const group = reviewGroup(line);
  if (group === "done") return null;
  if (group === "skipped") {
    return (
      <div className={className}>
        <button
          type="button"
          className="ghost-button pref-small-button"
          disabled={!canWrite}
          aria-label={`Add back ${line.title}`}
          onClick={() => handlers.onUnskip(line)}
        >
          Add back
        </button>
      </div>
    );
  }
  const canSwap = line.selectedUpc !== null && line.candidates.length > 1;
  return (
    <div className={className}>
      {canSwap ? (
        <button
          type="button"
          className="ghost-button pref-small-button"
          disabled={!canWrite}
          aria-label={`Swap ${line.title}`}
          onClick={() => handlers.onSwap(line)}
        >
          Swap
        </button>
      ) : null}
      {hideSkip ? null : (
        <button
          type="button"
          className="ghost-button pref-small-button"
          disabled={!canWrite}
          aria-label={`Skip ${line.title}`}
          onClick={() => handlers.onSkip(line)}
        >
          Skip
        </button>
      )}
      <button
        type="button"
        className="ghost-button pref-small-button"
        disabled={!canWrite}
        aria-label={`Have it: skip ${line.title}`}
        onClick={() => handlers.onHaveIt(line)}
      >
        Have it
      </button>
      <button
        type="button"
        className="ghost-button pref-small-button"
        disabled={!canWrite}
        aria-label={`Buy elsewhere: ${line.title}`}
        onClick={() => handlers.onElsewhere(line)}
      >
        Buy elsewhere
      </button>
    </div>
  );
}

type StepperProps = {
  count: number;
  title: string;
  byWeight: boolean;
  canWrite: boolean;
  onChange: (count: number) => void;
};

/**
 * The package count, 1 to `CART_PACKAGE_COUNT_MAX` (pounds when sold by
 * weight). At either bound the button is aria-disabled and ignores the press
 * (CLAUDE.md: a no-op write would still count against the limit), with no
 * opacity.
 */
export function PackageStepper({ count, title, byWeight, canWrite, onChange }: StepperProps) {
  const atFewest = count <= 1;
  const atMost = count >= CART_PACKAGE_COUNT_MAX;
  const what = byWeight ? "pounds" : "packages";
  return (
    <div className="cart-stepper" role="group" aria-label={`How many ${what} of ${title}`}>
      <button
        type="button"
        className="cart-stepper-button"
        disabled={!canWrite}
        aria-disabled={atFewest || undefined}
        aria-label={`Fewer ${what} of ${title}`}
        onClick={() => {
          if (!atFewest) onChange(count - 1);
        }}
      >
        −
      </button>
      <output className="cart-stepper-count">
        {count}
        {byWeight ? <span className="cart-stepper-unit"> lb</span> : null}
      </output>
      <button
        type="button"
        className="cart-stepper-button"
        disabled={!canWrite}
        aria-disabled={atMost || undefined}
        aria-label={`More ${what} of ${title}`}
        onClick={() => {
          if (!atMost) onChange(count + 1);
        }}
      >
        +
      </button>
    </div>
  );
}
