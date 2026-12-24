/**
 * How the Kroger cart's words and numbers read (Phase 7 T6 and T7). Formatting only.
 * Kroger's brand, description, size and prices are shown as Kroger sends
 * them; the words for a code come from `cartLabel`.
 */
import {
  REVIEW_GROUPS,
  reviewGroup,
  selectedCandidate,
  wouldSend,
  type ReviewGroup,
} from "@todo-app/shared/cart-picking";
import { cartLabel, type CartCandidate, type CartLine, type CartRun } from "@todo-app/shared/cart-runs";
import { KROGER_STOCK_LEVELS } from "@todo-app/shared/kroger-vocabulary";
import { PRODUCT_TAGS } from "@todo-app/shared/profile";

import { formatMoney } from "./dealFormat";

export const GROUP_LABELS: Record<ReviewGroup, string> = {
  needsReview: "Needs a look",
  question: "Quick questions",
  ready: "In your cart",
  skipped: "Skipped",
  done: "Done on your list",
};

/** What a group's heading says under it, when anything. */
export const GROUP_HINTS: Partial<Record<ReviewGroup, string>> = {
  needsReview: "These aren't sent until you look at them.",
};

/** "Kroger's total may differ…": with every estimated total. */
export const CART_CAVEAT = "Kroger's total may differ. Digital coupons aren't included.";

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
}

/** "Sale $3.99 · Regular $5.99", "$3.49", "$1.49/lb": Kroger's prices as listed, per pound when sold by weight. */
export function priceText(candidate: CartCandidate): string {
  if (candidate.price === null) return cartLabel("unavailable", "unpriced");
  const unit = candidate.byWeight ? "/lb" : "";
  if (candidate.promoPrice !== null) {
    const sale = `Sale ${formatMoney(candidate.promoPrice)}${unit}`;
    return candidate.regularPrice === null ? sale : `${sale} · Regular ${formatMoney(candidate.regularPrice)}${unit}`;
  }
  return `${formatMoney(candidate.price)}${unit}`;
}

/** "Kroger · 1.5 lb", or null with neither. */
export function bylineOf(candidate: Pick<CartCandidate, "brand" | "size">): string | null {
  return [candidate.brand, candidate.size].filter(Boolean).join(" · ") || null;
}

/** The selected product's cost at the line's count: ours, like the total, in whole cents. */
export function lineCost(product: CartCandidate | null, packageCount: number): number | null {
  return product?.price == null ? null : (Math.round(product.price * 100) * packageCount) / 100;
}

/** "Need 1.5 lb", or null when the task gave no amount. */
export function needOf(line: Pick<CartLine, "needText">): string | null {
  return line.needText ? `Need ${line.needText}` : null;
}

/** "Labeled organic", for each label the product carries. */
export function tagNotes(candidate: CartCandidate): string[] {
  return candidate.tags.flatMap((tag) => {
    const known = PRODUCT_TAGS.find((entry) => entry.key === tag);
    return known ? [`Labeled ${known.label}`] : [];
  });
}

/** A line's notes about its product, in order: the surplus, how it was picked, labels, low stock. */
export function notesFor(line: CartLine, product: CartCandidate | null): string[] {
  const notes = [
    line.surplusNote,
    line.pick === "newForYou" && line.chosenBy === "default" ? "New for you" : null,
    line.chosenBy === "offer" ? "Cheaper option, this time" : null,
    product?.approval === "rejected" ? "You turned this down. Picked this time" : null,
    product?.avoided ? "Your preferences avoid this. Picked this time" : null,
    ...(product ? tagNotes(product) : []),
    product?.stockLevel === KROGER_STOCK_LEVELS.low ? "Low stock" : null,
  ];
  return notes.filter((note): note is string => note !== null);
}

/** The lines by review group, in `REVIEW_GROUPS` order, leaving out empty groups. */
export function groupLines(
  lines: readonly CartLine[],
  groupOf: (line: CartLine) => ReviewGroup = reviewGroup,
): { group: ReviewGroup; lines: CartLine[] }[] {
  return REVIEW_GROUPS.map((group) => ({ group, lines: lines.filter((line) => groupOf(line) === group) })).filter(
    (entry) => entry.lines.length > 0,
  );
}

export type CartCounts = { toSend: number; needsReview: number; questions: number; skipped: number };

export function countsOf(lines: readonly CartLine[]): CartCounts {
  const counts: CartCounts = { toSend: 0, needsReview: 0, questions: 0, skipped: 0 };
  for (const line of lines) {
    if (wouldSend(line)) counts.toSend += 1;
    const group = reviewGroup(line);
    if (group === "needsReview") counts.needsReview += 1;
    else if (group === "question") counts.questions += 1;
    else if (group === "skipped") counts.skipped += 1;
  }
  return counts;
}

/** A sent run's lines, by what became of each. */
export type SentLines = {
  added: CartLine[];
  rejected: CartLine[];
  /** Kroger may have added these: the user checks the Kroger cart. */
  unknown: CartLine[];
  /** On their way, while the run is `sending`. */
  adding: CartLine[];
  /** Not sent, and Send the rest would send them. */
  rest: CartLine[];
  /** Not in the Kroger cart by this run, and their tasks are done. */
  done: CartLine[];
  /** On a cart that's sent, so nothing more of it can be: unconfirmed or not sent, their tasks active again. */
  reopened: CartLine[];
  /** Skipped, or still needing a look. */
  leftOut: CartLine[];
};

/**
 * Sorts a sent run's lines as the server counts them (`sendSummary`): what
 * Kroger answered stands whatever became of the task since (Mark these done
 * completes the added ones), while an unconfirmed line, or one not sent,
 * whose task is done has nothing left to confirm or send. A run settles as
 * `sentToCart` once none is left, and the server takes no send of it after
 * that: one whose task is reopened later is the next cart's.
 */
export function sentLines({ lines, status }: Pick<CartRun, "lines" | "status">): SentLines {
  const sorted: SentLines = {
    added: [],
    rejected: [],
    unknown: [],
    adding: [],
    rest: [],
    done: [],
    reopened: [],
    leftOut: [],
  };
  const sending = status === "sending";
  const sent = status === "sentToCart";
  const groupOf = (line: CartLine): keyof SentLines => {
    const { sendResult } = line;
    if (sendResult === "added" || sendResult === "rejected") return sendResult;
    if (!line.taskActive) return "done";
    if (sending && (sendResult === "pending" || sendResult === "queued")) return "adding";
    if (sendResult === "unknown" || sendResult === "pending") return sent ? "reopened" : "unknown";
    if (!wouldSend({ ...line, sendResult: null }) || selectedCandidate(line) === null) return "leftOut";
    return sent ? "reopened" : "rest";
  };
  for (const line of lines) sorted[groupOf(line)].push(line);
  return sorted;
}

const SEND_RESULT_WORDS: Record<string, string> = {
  added: "Added",
  rejected: "Not accepted",
  unknown: "Check cart",
  pending: "Adding…",
  queued: "Waiting",
};

/** A sent line's result in a word or two; "Not sent" with none, or one this build doesn't know. */
export function sendResultText(result: string | null): string {
  return (result !== null && Object.hasOwn(SEND_RESULT_WORDS, result) && SEND_RESULT_WORDS[result]) || "Not sent";
}

/** "Sunday, Dec 13": the day a cart was sent, in the user's zone. */
export function sentDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/** "11 to send · 5 need a look · 3 questions · 2 skipped". */
export function countsText(counts: CartCounts): string {
  return [
    `${counts.toSend.toLocaleString("en")} to send`,
    counts.needsReview ? `${counts.needsReview} need${counts.needsReview === 1 ? "s" : ""} a look` : null,
    counts.questions ? plural(counts.questions, "question") : null,
    counts.skipped ? `${counts.skipped} skipped` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "Week of Dec 21", from the run's Monday. */
export function weekLabel(weekIso: string): string {
  const day = new Date(`${weekIso}T12:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return `Week of ${day}`;
}

/**
 * "3:41 PM" for prices fetched today, "Sun 3:41 PM" for another day: when
 * Kroger was asked, in the user's zone.
 */
export function pricesAsOfText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

/**
 * Why a line is skipped, beside its title: "You have it", "Buying it at
 * Costco"; nothing for a plain Skip. `storeOf` is the item's store now.
 */
export function skipText(line: CartLine, storeOf: (itemKey: string) => string | null): string | null {
  if (line.skipReason === "elsewhere") {
    const store = storeOf(line.itemKey);
    return store ? `Buying it at ${store}` : cartLabel("skip", "elsewhere");
  }
  return line.skipReason === null ? null : cartLabel("skip", line.skipReason) || null;
}
