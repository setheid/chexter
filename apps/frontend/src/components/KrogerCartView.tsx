/**
 * The Kroger cart view (Phase 7 T6 and T7): the run built from the Groceries
 * list, reviewed line by line, then sent to the user's Kroger cart. A lazy
 * screen: this chunk holds the cart's contract, its API calls and its
 * stylesheet.
 *
 * - Opened by **Build Kroger cart** (`buildOnOpen`), it builds once the
 *   current run is known, keeping that run's "Include items you buy
 *   elsewhere". Not while a cart is being sent, which it shows instead.
 * - The review: notices, then the lines in `REVIEW_GROUPS` order, one row of
 *   a receipt each (CartRow); the summary sits in a sticky column beside
 *   them from 1400px, above them below that.
 * - Every action that takes a line out of its group folds the line away
 *   where it is (`fold`), then it joins its new group, and focus moves on to
 *   the next line as the fold starts (as BucketBoard keeps it in place).
 *   A search, a Swap choice or the stepper on a line that needs a look first
 *   holds the line where it is with a green check (`settle`), then folds it.
 * - One request is out per line at a time. A press on the stepper meanwhile
 *   waits for it; any other is ignored, and a dialog says so and stays open.
 * - Focus never drops to the page when an answer takes its control away
 *   (`keepFocus`).
 * - Each action is announced with the new total.
 * - Send sits in the summary's column, or in a bar at the foot of the screen
 *   where the summary is on top. Not connected, it connects first. It asks
 *   first when items stay behind or were sent before, and again only when the
 *   server's refusal says there's more to confirm, keeping what was already
 *   confirmed. From then on the run is CartSent's.
 * - A send and a build never start together: each would take the same items.
 */
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { daySchema } from "@todo-app/shared";
import { reviewGroup, selectedCandidate, type ReviewGroup } from "@todo-app/shared/cart-picking";
import {
  cartLabel,
  type CartLine,
  type CartLineResponse,
  type UpdateCartLineRequest,
} from "@todo-app/shared/cart-runs";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCartRun, type SendChoices } from "../hooks/useCartRun";
import { useCanWrite } from "../hooks/useConnectivity";
import { useKrogerConnection } from "../hooks/useKrogerConnection";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { countsOf, GROUP_HINTS, GROUP_LABELS, groupLines, plural, sentLines } from "../lib/cartFormat";
import { startOfWeekIso } from "../lib/date";
import { formatMoney } from "../lib/dealFormat";
import { BuildingRun, CartFooter, CartNotices, CartSummary, EmptyRun, FailedRun, type SendStep } from "./CartFrame";
import { ElsewhereDialog, SendAgainDialog, SendConfirmDialog, SwapDialog, type SendQuestion } from "./CartDialogs";
import type { LineHandlers, LineProgress } from "./CartLineParts";
import { CART_ROW_LEAVE_MS, CartRow } from "./CartRow";
import { CartSent, settledTitle, type SentWork } from "./CartSent";
import { ConfirmDialog } from "./ConfirmDialog";
import { LoadingNote } from "./LoadingNote";
import "./KrogerCart.css";

/** How long a line that got its product or count shows its green check before it folds away. */
export const CART_FOUND_MS = 3000;

type Props = {
  /** The week a build is for: Meal planning's. Its date field can be empty; then a build is for this week. */
  weekOf: string;
  /** Build Kroger cart opened the view: build once the current run is known. */
  buildOnOpen: boolean;
  /** Called as that build starts, so coming back to the view doesn't build again. */
  onBuildTaken: () => void;
  /** Something else was announced as the view opened (back from Kroger's sign-in), so that it's loading isn't. */
  quietOpen?: boolean;
  /** Where an item is bought now, by its key (the item settings), for "Buying it at …". */
  storeOf: (itemKey: string) => string | null;
  /** The stores the user buys at, as Buy elsewhere's suggestions. */
  stores: string[];
  /** Buy elsewhere, or Add back on a line bought elsewhere, changed an item's store, or may have. */
  onItemStoresChanged: () => void;
  /** The session's `features.krogerCart`: the server can sign in to Kroger and send. */
  sendEnabled: boolean;
  /** Mark these done completed tasks on the Groceries list. */
  onTasksCompleted: () => void;
  onError: (message: string | null) => void;
  onOpenPreferences: () => void;
  /** Where focus goes when no line is left to take it. */
  pageTitle: () => HTMLElement | null;
};

type Held = { group: ReviewGroup; frozen?: CartLine };
type DialogState =
  | { kind: "swap" | "elsewhere"; lineId: string }
  | { kind: "discard" }
  // Asked before a send: `choices` is what it sends once confirmed.
  | { kind: "send"; question: SendQuestion; choices: SendChoices }
  | { kind: "sendAgain"; count: number; choices: SendChoices };
type LineAnswerOk = CartLineResponse & { runId: string };
/** How a line action ended: applied; or not, and why (`runChanged`: see `LineAnswer`). */
type Outcome = { ok: true } | { ok: false; message: string; runChanged: boolean };

/** What a dialog says when its line's last request is still out. */
const BUSY_MESSAGE = "This item is still being updated. Try again in a moment.";
/** What Send says while a line's last request is still out. */
const SEND_BUSY_MESSAGE = "An item is still being updated. Try again in a moment.";
/** Announced as a send starts. */
const SENDING_MESSAGE = "Adding to your Kroger cart…";
/** Announced when Build Kroger cart opens the view on a cart that's being sent. */
const STILL_SENDING_MESSAGE = "Your last cart is still being sent to Kroger. You can build a new one once it's done.";
/** Where the summary goes on top (KrogerCart.css), and Send to a bar at the foot of the screen. */
const SEND_BAR_QUERY = "(max-width: 1399px)";
/** The statuses of a run no send has started, which the review shows. */
const UNSENT_STATUSES = ["needsApproval", "building", "failed"];

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const lineSelector = (lineId: string) => `[data-line-id="${CSS.escape(lineId)}"]`;

/** Focus without the browser's instant jump; a control out of view scrolls there smoothly (at once with reduced motion). */
function focusSmoothly(element: HTMLElement) {
  element.focus({ preventScroll: true });
  const box = element.getBoundingClientRect();
  // Send's bar covers the foot of the screen, where there is one; one that isn't stuck there can be below it.
  const bar = document.querySelector<HTMLElement>(".cart-footer.bar");
  const barTop = bar && !bar.contains(element) ? bar.getBoundingClientRect().top : Infinity;
  const foot = Math.min(barTop, window.innerHeight);
  if (box.top < 0 || box.bottom > foot) {
    element.scrollIntoView?.({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  }
}

/** Whether any of an element is on screen. */
function onScreen(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return box.bottom > 0 && box.top < window.innerHeight;
}

/** A line's next question's first answer, else its first control. */
const firstControl = (row: HTMLElement) =>
  row.querySelector<HTMLElement>(".cart-asks button:not([disabled])") ??
  row.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled])");

const forget =
  <T,>(lineId: string) =>
  (all: Record<string, T>): Record<string, T> => {
    if (!(lineId in all)) return all;
    const { [lineId]: _gone, ...rest } = all;
    return rest;
  };

/**
 * How far the first card on the left (a notice, or the first group's receipt)
 * sits below the column's top, so the side summary lines up with it rather
 * than with the group's heading. Measured again whenever the column changes size.
 */
function useFirstCardOffset() {
  // A callback ref: the column mounts only once there's a review to show.
  const [main, ref] = useState<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    if (!main || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const first = main.querySelector<HTMLElement>(".cart-notice, .cart-receipt");
      setOffset(first ? Math.round(first.getBoundingClientRect().top - main.getBoundingClientRect().top) : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [main]);
  return [ref, offset] as const;
}

export default function KrogerCartView({
  weekOf,
  buildOnOpen,
  onBuildTaken,
  quietOpen = false,
  storeOf,
  stores,
  onItemStoresChanged,
  sendEnabled,
  onTasksCompleted,
  onError,
  onOpenPreferences,
  pageTitle,
}: Props) {
  const cart = useCartRun();
  const kroger = useKrogerConnection(sendEnabled);
  const sendInBar = useMediaQuery(SEND_BAR_QUERY);
  const { announce } = useAnnouncer();
  const canWrite = useCanWrite();
  const groupId = useId();
  const [mainRef, firstCardOffset] = useFirstCardOffset();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  // What a line shows beyond its data (a search, a green check, a fold), and the lines shown in the group they were
  // in while they do (`frozen`: as they looked when the action took them out).
  const [progress, setProgress] = useState<Record<string, LineProgress>>({});
  const [held, setHeld] = useState<Record<string, Held>>({});
  // The count a stepper shows while its presses are on their way.
  const [counts, setCounts] = useState<Record<string, number>>({});
  // The request a send button, or Mark these done, is waiting on, and why the last one failed (said beside it).
  const [work, setWork] = useState<SentWork>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A build has taken a sent cart's place, so if it fails there's one to go back to.
  const [sentBehind, setSentBehind] = useState(false);
  // How many tasks Mark these done completed, for the run it was pressed on.
  const [marked, setMarked] = useState<{ runId: string; completed: number } | null>(null);

  const run = cart.state.status === "ready" ? cart.state.run : null;
  const lines = run?.lines ?? [];
  // The actions run after a render has committed what they read.
  const latest = useRef({ lines, held, progress });
  useEffect(() => {
    latest.current = { lines, held, progress };
  });

  // One pending step per line (a held line's leave, a fold's end); a new one replaces it.
  const lineTimers = useRef(new Map<string, number>());
  // Where focus goes when a line folds away: the next line's first control (a dialog's return uses it too).
  const foldFocus = useRef(new Map<string, HTMLElement>());
  // A control to focus after the next render.
  const focusNext = useRef<string | null>(null);
  // The focused control an answer may take away, and where focus goes if it does (`keepFocus`).
  const keptFocus = useRef<{ control: Element; to: () => HTMLElement | null } | null>(null);
  // Lines with a request out, which ignore other presses; and the count each stepper is heading for.
  const busy = useRef(new Set<string>());
  const countTargets = useRef(new Map<string, number>());

  // False once the user has left the view, where nothing said beside a button would show.
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    const timers = lineTimers.current;
    return () => {
      isOpen.current = false;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  useLayoutEffect(() => {
    const selector = focusNext.current;
    if (!selector) return;
    focusNext.current = null;
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) return;
    focusSmoothly(element);
    if (element instanceof HTMLInputElement) element.select();
  });

  useLayoutEffect(() => {
    const kept = keptFocus.current;
    if (!kept) return;
    const active = document.activeElement;
    if (kept.control.isConnected) {
      // Still there: watched until the user moves on from it.
      if (active !== kept.control) keptFocus.current = null;
      return;
    }
    keptFocus.current = null;
    if (active && active !== document.body) return;
    const next = kept.to();
    if (next) focusSmoothly(next);
  });

  // A build that finished replaces the lines, so nothing shown about the old ones carries on. Reset while rendering,
  // so the new lines never paint with it.
  // `sentAt` tells a follow-up that settled from the stop before it, when no answer showed it sending.
  const status = run?.status ?? null;
  const sentAt = run?.sentAt ?? null;
  const [last, setLast] = useState({ status, sentAt });
  if (status !== last.status || sentAt !== last.sentAt) {
    setLast({ status, sentAt });
    // Whatever a send button, or Mark these done, last said was about the run as it was.
    setProblem(null);
    setMarked(null);
    if (last.status !== null && !UNSENT_STATUSES.includes(last.status) && status === "building") setSentBehind(true);
    if (last.status === "building") {
      setHeld({});
      setProgress({});
      setCounts({});
    }
  }
  // …and says so, with what's left to look at.
  const announceBuilt = useEffectEvent(() => {
    if (!run) return;
    if (run.status === "needsApproval") {
      const left = countsOf(run.lines).needsReview;
      announce(
        `Your cart is ready. ${left ? `${plural(left, "item")} need${left === 1 ? "s" : ""} a look.` : "Nothing needs a look."}`,
      );
    } else if (run.status === "failed") {
      announce(`Your cart couldn't be built. ${cartLabel("failure", run.failure ?? "interrupted")}`);
    }
  });
  // A send that settled says how it went, Kroger's refusals too.
  const announceSettled = useEffectEvent(() => {
    if (!run) return;
    const relink = run.failure === "needsRelink";
    // The sender found the sign-in no longer good.
    if (relink) kroger.noteRefused("needsRelink");
    const { added, rejected, unknown, rest } = sentLines(run);
    const title = settledTitle(run, relink ? "reconnect" : "send");
    const others = [
      unknown.length + rest.length > 0 && added.length > 0 ? `Added ${plural(added.length, "item")}.` : null,
      rejected.length > 0 && added.length > 0 ? `Kroger didn't accept ${plural(rejected.length, "item")}.` : null,
    ];
    announce([title.endsWith(".") ? title : `${title}.`, ...others].filter(Boolean).join(" "));
  });
  const announceSending = useEffectEvent(() => announce(SENDING_MESSAGE));
  const runId = run?.id ?? null;
  const before = useRef({ runId, status });
  useEffect(() => {
    const { runId: shownId, status: was } = before.current;
    before.current = { runId, status };
    // The run the view opens on is only shown, as is one it goes back to: how that went was said at the time.
    if (runId !== shownId) return;
    if (was === "building" && status !== "building") announceBuilt();
    if (was !== "sending" && status === "sending") announceSending();
    if (status === "sentToCart" || status === "sendStopped") announceSettled();
  }, [runId, status, sentAt]);

  function schedule(lineId: string, ms: number, step: () => void) {
    cancel(lineId);
    lineTimers.current.set(
      lineId,
      window.setTimeout(() => {
        lineTimers.current.delete(lineId);
        step();
      }, ms),
    );
  }

  function cancel(lineId: string) {
    const timer = lineTimers.current.get(lineId);
    if (timer !== undefined) window.clearTimeout(timer);
    lineTimers.current.delete(lineId);
  }

  /**
   * Before an answer or a build that may take away the control with focus
   * (an answered question, a Rebuild button): if it does, focus goes to `to`
   * rather than to the page, a dead end for Tab in WebKit.
   */
  function keepFocus(to: () => HTMLElement | null) {
    const control = document.activeElement;
    keptFocus.current = control && control !== document.body ? { control, to } : null;
  }

  const lineOf = (lineId: string) => latest.current.lines.find((line) => line.id === lineId);

  /**
   * The control that takes a leaving line's place in the list: the next
   * line's question's first answer, else its first control; the nearest line
   * before when none after has one (a Done line has nothing to focus); else
   * the page title.
   */
  function controlAfter(lineId: string): HTMLElement | null {
    const rows = [...document.querySelectorAll<HTMLElement>("[data-line-id]")].filter(
      (row) => row.dataset.lineId === lineId || !row.classList.contains("leaving"),
    );
    const at = rows.findIndex((row) => row.dataset.lineId === lineId);
    const order = at < 0 ? [] : [...rows.slice(at + 1), ...rows.slice(0, at).reverse()];
    for (const row of order) {
      const control = firstControl(row);
      if (control) return control;
    }
    return pageTitle();
  }

  /**
   * The line folds away where it is (as it looked, `frozen`), then joins its
   * new group. Focus on it moves to the next line as the fold starts; a
   * dialog that made the change returns focus there (Dialog's `returnFocus`).
   * Call it before the answer is applied, while the list is as it was.
   * `timed`: the end of a held line's wait, not a press. If the user has
   * scrolled the line away by then, focus moves but the page stays put.
   */
  function fold(lineId: string, group: ReviewGroup, frozen: CartLine, text: string | null, timed = false) {
    const row = document.querySelector<HTMLElement>(lineSelector(lineId));
    const next = controlAfter(lineId);
    if (next) {
      foldFocus.current.set(lineId, next);
      const active = document.activeElement;
      if (!active || active === document.body || row?.contains(active)) {
        if (timed && row && !onScreen(row)) next.focus({ preventScroll: true });
        else focusSmoothly(next);
      }
    }
    const release = () => {
      foldFocus.current.delete(lineId);
      setHeld(forget(lineId));
      setProgress(forget(lineId));
    };
    cancel(lineId);
    if (reducedMotion()) {
      release();
      return;
    }
    setHeld((all) => ({ ...all, [lineId]: { group, frozen } }));
    setProgress((all) => ({ ...all, [lineId]: { phase: "leaving", text } }));
    schedule(lineId, CART_ROW_LEAVE_MS, release);
  }

  /**
   * A held line's wait is over: it folds away with its check, then joins its
   * group. Not while a request is out for it (a press just before the end):
   * the answer says what's next, and starts the wait again if it's to stay.
   */
  function leave(lineId: string) {
    if (busy.current.has(lineId)) return;
    const shown = latest.current.held[lineId];
    const line = lineOf(lineId);
    if (!shown || !line) return;
    const now = latest.current.progress[lineId];
    fold(lineId, shown.group, line, now?.phase === "found" ? now.text : null, true);
  }

  /** After a refusal: a held line whose wait ended while the request was out waits again. */
  function resumeWait(lineId: string) {
    if (latest.current.progress[lineId]?.phase !== "found" || lineTimers.current.has(lineId)) return;
    schedule(lineId, CART_FOUND_MS, () => leave(lineId));
  }

  /**
   * An answer put in place, with where its line shows: folding away when it
   * changed group, else where it is. `landing` (a search, a Swap choice, the
   * stepper) holds a line leaving Needs a look or Quick questions with a
   * green check first, focus on its Change unless the user is still on the
   * stepper; a search's product that still needs a look stays with the check
   * above its new reason. When the answer takes away the control that had
   * focus and the line stays, focus goes to its next question, or its Change.
   */
  function settle(asked: CartLine, answer: LineAnswerOk, words: string, landing?: { prefix: string; focus: boolean }) {
    const lineId = asked.id;
    // As it shows now: another answer, or a GET, may have landed since the press.
    const before = lineOf(lineId) ?? asked;
    const after = answer.line;
    const shown = latest.current.held[lineId];
    const from = shown?.group ?? reviewGroup(before);
    const to = reviewGroup(after);
    const at = lineSelector(lineId);
    const product = selectedCandidate(after)?.description ?? after.title;
    const leavesForCart =
      from !== to && (from === "needsReview" || from === "question") && (to === "ready" || to === "question");
    if (document.querySelector(at)?.contains(document.activeElement)) {
      keepFocus(() => {
        const row = document.querySelector<HTMLElement>(at);
        return (row && firstControl(row)) ?? pageTitle();
      });
    }
    if (from !== to && latest.current.progress[lineId]?.phase === "leaving") {
      // Already folding away: it joins its group, as this answer leaves it, when the fold ends.
    } else if (landing && leavesForCart) {
      cancel(lineId);
      setHeld((all) => ({ ...all, [lineId]: { group: from } }));
      setProgress((all) => ({
        ...all,
        [lineId]: { phase: "found", text: `${landing.prefix}${product} is in your cart.` },
      }));
      if (landing.focus) focusNext.current = `${at} .cart-row-toggle`;
      schedule(lineId, CART_FOUND_MS, () => leave(lineId));
    } else if (landing && to === "needsReview" && selectedCandidate(after) && !selectedCandidate(before)) {
      setProgress((all) => ({ ...all, [lineId]: { phase: "flagged", text: `Found ${product}.` } }));
      focusNext.current = `${at} .cart-asks button`;
    } else if (from !== to) {
      fold(lineId, from, shown?.frozen ?? before, null);
    } else {
      if (shown) {
        cancel(lineId);
        foldFocus.current.delete(lineId);
        setHeld(forget(lineId));
      }
      setProgress(forget(lineId));
    }
    const total = cart.applyLine(answer);
    announce(`${words} Estimated total ${formatMoney(total)}.`);
  }

  /** One action on a line: one at a time per line; an answer settles, a refusal is reported. */
  async function act(
    line: CartLine,
    action: UpdateCartLineRequest,
    words: (after: CartLine) => string,
    landing?: { prefix: string; focus: boolean },
  ): Promise<Outcome> {
    if (busy.current.has(line.id)) return { ok: false, message: BUSY_MESSAGE, runChanged: false };
    busy.current.add(line.id);
    const answer = await cart.updateLine(line.id, action);
    busy.current.delete(line.id);
    if ("error" in answer) {
      onError(answer.error);
      announce(answer.error);
      resumeWait(line.id);
      sendWaitingCount(line, line);
      return { ok: false, message: answer.error, runChanged: answer.runChanged };
    }
    onError(null);
    settle(line, answer, words(answer.line), landing);
    sendWaitingCount(line, answer.line);
    return { ok: true };
  }

  /**
   * The stepper's presses made while another request was out for the line,
   * sent now that it's answered; or dropped, when the answer took the product
   * they counted out of the cart (a swap, a skip).
   */
  function sendWaitingCount(asked: CartLine, after: CartLine) {
    if (!countTargets.current.has(asked.id)) return;
    const group = reviewGroup(after);
    if (after.selectedUpc === asked.selectedUpc && group !== "skipped" && group !== "done") {
      void sendCounts(asked.id);
      return;
    }
    countTargets.current.delete(asked.id);
    setCounts(forget(asked.id));
  }

  /** The stepper's presses, sent one after another; each answer restarts the green check's wait. */
  async function sendCounts(lineId: string) {
    if (busy.current.has(lineId)) return;
    busy.current.add(lineId);
    for (
      let target = countTargets.current.get(lineId);
      target !== undefined;
      target = countTargets.current.get(lineId)
    ) {
      countTargets.current.delete(lineId);
      const before = lineOf(lineId);
      if (!before) break;
      const answer = await cart.updateLine(lineId, { packageCount: target });
      if ("error" in answer) {
        countTargets.current.delete(lineId);
        onError(answer.error);
        announce(answer.error);
        resumeWait(lineId);
        break;
      }
      onError(null);
      settle(before, answer, `${before.title}: ${target}.`, { prefix: "", focus: false });
    }
    busy.current.delete(lineId);
    if (!countTargets.current.has(lineId)) setCounts(forget(lineId));
  }

  async function search(line: CartLine, term: string) {
    if (busy.current.has(line.id)) return;
    busy.current.add(line.id);
    const at = lineSelector(line.id);
    setProgress((all) => ({ ...all, [line.id]: { phase: "searching", term } }));
    announce(`Searching Kroger for “${term}”…`);
    const answer = await cart.searchLine(line.id, term);
    busy.current.delete(line.id);
    if ("error" in answer) {
      setProgress(forget(line.id));
      onError(answer.error);
      announce(answer.error);
      focusNext.current = `${at} .cart-search-input`;
      sendWaitingCount(line, line);
      return;
    }
    onError(null);
    const after = answer.line;
    if (after.candidates.length === 0) {
      setProgress((all) => ({ ...all, [line.id]: { phase: "empty", term } }));
      focusNext.current = `${at} .cart-search-input`;
      cart.applyLine(answer);
      announce(`Nothing matched “${term}”.`);
    } else if (after.selectedUpc === null) {
      const count = after.candidates.length;
      setProgress((all) => ({ ...all, [line.id]: { phase: "choose", term, count } }));
      focusNext.current = `${at} .cart-choose`;
      cart.applyLine(answer);
      announce(`Found ${plural(count, "product")} for “${term}”. Choose the one you want.`);
    } else {
      const product = selectedCandidate(after)?.description ?? after.title;
      const words =
        reviewGroup(after) === "needsReview" && after.reviewReason
          ? `Found ${product}. ${cartLabel("review", after.reviewReason)}`
          : `Found ${product}. It's in your cart.`;
      settle(line, answer, words, { prefix: "Found it. ", focus: true });
    }
    sendWaitingCount(line, after);
  }

  /** The server saves an item's store before the line, so a refusal because the run changed may still have saved it. */
  function storesChangedBy(outcome: Outcome) {
    if (outcome.ok || outcome.runChanged) onItemStoresChanged();
  }

  const handlers: LineHandlers = {
    onCount: (line, count) => {
      setCounts((all) => ({ ...all, [line.id]: count }));
      countTargets.current.set(line.id, count);
      void sendCounts(line.id);
    },
    onSwap: (line) => setDialog({ kind: "swap", lineId: line.id }),
    onSkip: (line) => void act(line, { skip: "noReason" }, (after) => `Skipped ${after.title}.`),
    onHaveIt: (line) => void act(line, { skip: "haveIt" }, (after) => `Skipped ${after.title}: you have it.`),
    onElsewhere: (line) => setDialog({ kind: "elsewhere", lineId: line.id }),
    onUnskip: (line) =>
      void act(line, { unskip: true }, (after) => `Added ${after.title} back.`).then((outcome) => {
        if (line.skipReason === "elsewhere") storesChangedBy(outcome);
      }),
    onKeepUsual: (line) => void act(line, { keepUsual: true }, (after) => `Kept your usual ${after.title}.`),
    onTakeOffer: (line) => {
      if (line.offer)
        void act(line, { choose: { upc: line.offer.upc } }, (after) => `Switched ${after.title} this time.`);
    },
    onRate: (line, upc, rating) => {
      const product = line.candidates.find((candidate) => candidate.upc === upc);
      const name = product?.description ?? line.rate?.description ?? "It";
      void act(line, { rate: { upc, rating } }, () =>
        rating === "up" ? `${name} will be picked for your cart.` : `${name} won't be picked again.`,
      );
    },
    onConfirm: (line) => void act(line, { confirm: true }, (after) => `Confirmed ${after.title}.`),
    onSearch: (line, term) => void search(line, term),
  };

  async function build(includeOtherStores: boolean) {
    // The one on its way answers this press too. A Rebuild after the switch would undo it.
    if (cart.building) return;
    // The cart being sent has these items: a build now would start another with them, and hide how the send goes.
    if (run?.status === "sending") {
      announce(STILL_SENDING_MESSAGE);
      return;
    }
    const unsent = run !== null && UNSENT_STATUSES.includes(run.status);
    const kept = unsent && run.lines.length > 0 && run.status !== "failed";
    lineTimers.current.forEach((timer) => window.clearTimeout(timer));
    lineTimers.current.clear();
    setHeld({});
    setProgress({});
    setCounts({});
    // The button pressed goes as the run changes (a notice, an empty or failed panel).
    keepFocus(pageTitle);
    const week = daySchema.safeParse(weekOf).success ? weekOf : startOfWeekIso();
    const refused = await cart.build(week, includeOtherStores);
    if (refused) {
      onError(refused);
      announce(refused);
      return;
    }
    onError(null);
    announce(kept ? "Rebuilding your cart…" : "Building your cart…");
  }

  /** What sending takes now. An account that couldn't be asked about reads as connected: the server's refusal says if not. */
  function sendStep(): SendStep {
    if (!sendEnabled) return "off";
    const { connection } = kroger;
    if (connection.state !== "ready") return connection.state === "loading" ? "loading" : "send";
    if (connection.status === "none") return "connect";
    if (connection.status === "needsRelink") return "reconnect";
    // Kroger can refuse a sign-in that still reads as good (T5): that takes a newer one than the send it stopped.
    const refused =
      run?.failure === "needsRelink" &&
      run.sentAt !== null &&
      connection.linkedAt !== null &&
      connection.linkedAt <= run.sentAt;
    return refused ? "reconnect" : "send";
  }

  /**
   * Why a send, a connect or Mark these done didn't work: beside its button,
   * or, once the user has left the view, in the app's banner.
   */
  function report(message: string) {
    if (isOpen.current) {
      setProblem(message);
      return;
    }
    onError(message);
    announce(message);
  }

  async function connect() {
    setProblem(null);
    const refused = await kroger.connect("cart");
    if (refused) report(refused);
  }

  /**
   * Sends, once anything to ask has been. A refusal that takes a confirmation
   * asks for that one and keeps the rest: Send these again can need both.
   * `toSend`: how many items this sends, for the question.
   */
  async function send(choices: SendChoices, toSend: number) {
    const known = run?.sentBefore ?? null;
    setDialog(null);
    setProblem(null);
    setWork("sending");
    const refusal = await cart.send(choices);
    if (!isOpen.current) {
      if (refusal === null) announce(SENDING_MESSAGE);
      // A coded refusal is one the screen would act on (a dialog, a button): here it's only said.
      else report(refusal.code === null ? refusal.message : `Your cart wasn't sent. ${refusal.message}`);
      return;
    }
    setWork(null);
    // Started, or found already sent, the button pressed goes with the review, or the stop.
    keepFocus(pageTitle);
    if (refusal === null) {
      onError(null);
    } else if (refusal.code === "sentBefore") {
      const { count } = refusal;
      // The run's date is the newest over all its lines: these items' only when they're all of those sent before.
      const lastSentAt = known !== null && known.count === count ? known.lastSentAt : null;
      const question = { toSend, needsReview: 0, sentBefore: { count, lastSentAt } };
      setDialog({ kind: "send", question, choices });
    } else if (refusal.code === "sendAgain") {
      setDialog({ kind: "sendAgain", count: refusal.count ?? toSend, choices });
    } else {
      if (refusal.code === "notLinked") kroger.noteRefused("none");
      if (refusal.code === "needsRelink") kroger.noteRefused("needsRelink");
      setProblem(refusal.message);
    }
  }

  /**
   * Send, from the review. It asks first when items need a look, or were sent
   * before. The run counts those sent before over all its lines, so with some
   * left out only the server knows whether any going now are among them: that's
   * asked by sending, which it refuses if there are.
   */
  function pressSend() {
    if (!run) return;
    if (busy.current.size > 0 || countTargets.current.size > 0) {
      setProblem(SEND_BUSY_MESSAGE);
      return;
    }
    const { toSend, needsReview } = countsOf(run.lines);
    const sentBefore = toSend === run.lines.length ? run.sentBefore : null;
    if (needsReview === 0 && sentBefore === null) {
      void send({}, toSend);
      return;
    }
    setDialog({ kind: "send", question: { toSend, needsReview, sentBefore }, choices: {} });
  }

  async function markDone() {
    if (!run) return;
    const runId = run.id;
    setProblem(null);
    setWork("marking");
    const answer = await cart.markDone();
    setWork(null);
    // Mark these done goes: the tasks it acts on are done, or the reload may find they are.
    keepFocus(pageTitle);
    if ("error" in answer) {
      report(answer.error);
      if (answer.mayBeDone) onTasksCompleted();
      return;
    }
    setMarked({ runId, completed: answer.completed });
    if (isOpen.current) onError(null);
    announce(
      answer.completed > 0
        ? `Marked ${plural(answer.completed, "item")} done on your Groceries list.`
        : "These were already done on your Groceries list.",
    );
    onTasksCompleted();
  }

  // Opened by Build Kroger cart: build once the current run is known, keeping its "Include items you buy elsewhere"
  // (whatever an unsent run's status). After a first answer that failed, that's once Try again or a reconnect has it.
  const taken = useRef(false);
  const buildOnce = useEffectEvent(() => {
    if (!buildOnOpen || taken.current || cart.state.status !== "ready") return;
    taken.current = true;
    onBuildTaken();
    void build(run !== null && UNSENT_STATUSES.includes(run.status) && run.includeOtherStores);
  });
  useEffect(() => buildOnce(), [buildOnOpen, cart.state.status]);

  /** Closes a line's dialog, unless another has opened since. */
  const closeDialog = (kind: "swap" | "elsewhere", lineId: string) =>
    setDialog((shown) => (shown?.kind === kind && shown.lineId === lineId ? null : shown));
  const dialogLine = dialog && "lineId" in dialog ? (lines.find((line) => line.id === dialog.lineId) ?? null) : null;
  /** Where a dialog returns focus when its line's button is gone or folding: on from the line, else its first button. */
  function returnTo(lineId: string | undefined, label: RegExp): HTMLElement | null {
    if (!lineId) return pageTitle();
    const after = foldFocus.current.get(lineId);
    if (after?.isConnected) return after;
    const buttons = [...document.querySelectorAll<HTMLElement>(`${lineSelector(lineId)} button`)];
    return buttons.find((button) => label.test(button.textContent ?? "")) ?? buttons[0] ?? pageTitle();
  }

  let content: React.ReactNode;
  if (cart.state.status === "loading") {
    const loading = "Loading your Kroger cart…";
    // Loaded again, what led to it has been announced.
    content = quietOpen || cart.state.again ? <p className="empty-note">{loading}</p> : <LoadingNote text={loading} />;
  } else if (cart.state.status === "error") {
    content = (
      <section className="cart-empty">
        <p>{cart.state.message}</p>
        <button
          type="button"
          className="ghost-button"
          onClick={() => {
            keepFocus(pageTitle);
            cart.refresh();
          }}
        >
          Try again
        </button>
      </section>
    );
  } else if (!run) {
    content = <EmptyRun canWrite={canWrite} onBuild={() => void build(false)} />;
  } else if (!UNSENT_STATUSES.includes(run.status)) {
    content = (
      <CartSent
        run={run}
        step={sendStep()}
        canWrite={canWrite}
        work={kroger.connecting ? "connecting" : cart.building ? "building" : work}
        problem={problem}
        markedDone={marked?.runId === run.id ? marked.completed : null}
        onMarkDone={() => void markDone()}
        onSendRest={() => void send({}, sentLines(run).rest.length)}
        onSendAgain={(lineIds) =>
          setDialog({ kind: "sendAgain", count: lineIds.length, choices: { lineIds, again: true } })
        }
        onConnect={() => void connect()}
        onBuild={() => void build(false)}
        storeOf={storeOf}
      />
    );
  } else if (run.status === "building" && run.lines.length === 0) {
    content = <BuildingRun storeName={run.store?.name ?? "your store"} />;
  } else if (run.status === "failed") {
    content = (
      <FailedRun
        failure={run.failure ?? "interrupted"}
        canWrite={canWrite}
        onRetry={() => void build(run.includeOtherStores)}
        onPreferences={onOpenPreferences}
        onBack={
          sentBehind
            ? () => {
                keepFocus(pageTitle);
                announce("Loading your last cart…");
                cart.reopen();
              }
            : null
        }
      />
    );
  } else {
    const rebuilding = run.status === "building";
    // While a send is starting, nothing else changes the cart: a rebuild would start another one with the same items.
    const starting = work === "sending";
    const step = sendStep();
    // With sending off there's only a line of text to show, so no bar.
    const inBar = sendInBar && step !== "off";
    const footer = (
      <CartFooter
        counts={countsOf(run.lines)}
        total={run.estimatedTotal}
        step={step}
        canWrite={canWrite}
        busy={rebuilding || cart.building}
        working={kroger.connecting ? "Connecting…" : work === "sending" ? "Sending…" : null}
        problem={problem}
        onPress={() => (step === "send" ? pressSend() : void connect())}
        placement={inBar ? "bar" : "inline"}
      />
    );
    const groupOf = (line: CartLine) => held[line.id]?.group ?? reviewGroup(line);
    content = (
      <section className="board single-column cart-board cart-split">
        <div className="cart-split-main" ref={mainRef}>
          <CartNotices
            run={run}
            rebuilding={rebuilding}
            canWrite={canWrite && !starting}
            onRebuild={() => void build(run.includeOtherStores)}
          />
          {groupLines(run.lines, groupOf).map(({ group, lines: groupedLines }) => (
            <section key={group} className={`cart-group ${group}`} aria-labelledby={`${groupId}-${group}`}>
              <h3 id={`${groupId}-${group}`} className="cart-group-title">
                {GROUP_LABELS[group]} <span className="cart-group-count">{groupedLines.length}</span>
              </h3>
              {GROUP_HINTS[group] ? <p className="cart-group-hint">{GROUP_HINTS[group]}</p> : null}
              <ul className="cart-receipt">
                {groupedLines.map((line) => (
                  <CartRow
                    key={line.id}
                    line={held[line.id]?.frozen ?? line}
                    canWrite={canWrite && !starting}
                    readOnly={rebuilding}
                    handlers={handlers}
                    storeOf={storeOf}
                    count={counts[line.id]}
                    progress={progress[line.id]}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
        <aside
          className="cart-split-side"
          aria-label="Cart summary"
          style={{ "--first-card": `${firstCardOffset}px` } as CSSProperties}
        >
          <CartSummary
            run={run}
            counts={countsOf(run.lines)}
            canWrite={canWrite}
            busy={rebuilding || starting}
            onToggleInclude={(include) => void build(include)}
            onDiscard={() => setDialog({ kind: "discard" })}
          >
            {inBar ? null : footer}
          </CartSummary>
        </aside>
        {inBar ? footer : null}
      </section>
    );
  }

  return (
    <>
      {content}
      <SwapDialog
        open={dialog?.kind === "swap" && dialogLine !== null}
        line={dialog?.kind === "swap" ? dialogLine : null}
        storeName={run?.store?.name ?? "your store"}
        canWrite={canWrite}
        onClose={() => setDialog(null)}
        returnFocus={() => returnTo(dialogLine?.id, /^(Swap|Choose|See)/)}
        onChoose={(upc) => {
          const line = dialogLine;
          if (!line) return null;
          if (busy.current.has(line.id)) return BUSY_MESSAGE;
          closeDialog("swap", line.id);
          void act(
            line,
            { choose: { upc } },
            (after) => `${selectedCandidate(after)?.description ?? after.title} chosen for ${after.title}.`,
            { prefix: "", focus: true },
          );
          return null;
        }}
      />
      <ElsewhereDialog
        open={dialog?.kind === "elsewhere" && dialogLine !== null}
        line={dialog?.kind === "elsewhere" ? dialogLine : null}
        stores={stores.filter((store) => store !== "Kroger")}
        canWrite={canWrite}
        onClose={() => setDialog(null)}
        returnFocus={() => returnTo(dialogLine?.id, /^Buy/)}
        onSave={async (store) => {
          const line = dialogLine;
          if (!line) return null;
          const outcome = await act(
            line,
            { buyElsewhere: { store } },
            (after) => `Buying ${after.title} at ${store}. It's left out of your Kroger carts.`,
          );
          storesChangedBy(outcome);
          if (!outcome.ok) return outcome.message;
          closeDialog("elsewhere", line.id);
          return null;
        }}
      />
      <SendConfirmDialog
        open={dialog?.kind === "send"}
        question={dialog?.kind === "send" ? dialog.question : null}
        canWrite={canWrite}
        onClose={() => setDialog(null)}
        returnFocus={pageTitle}
        onSend={() => {
          if (dialog?.kind !== "send") return;
          const { question, choices } = dialog;
          void send(question.sentBefore ? { ...choices, sentBefore: true } : choices, question.toSend);
        }}
      />
      <SendAgainDialog
        open={dialog?.kind === "sendAgain"}
        count={dialog?.kind === "sendAgain" ? dialog.count : 0}
        canWrite={canWrite}
        onClose={() => setDialog(null)}
        returnFocus={pageTitle}
        onSend={() => {
          if (dialog?.kind !== "sendAgain") return;
          const { choices, count } = dialog;
          void send({ ...choices, again: true }, choices.lineIds?.length ?? count);
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === "discard"}
        title="Discard this cart?"
        description="Its choices go with it. Your Groceries list stays as it is."
        confirmLabel="Discard cart"
        onConfirm={() => {
          setDialog(null);
          void cart.discard().then((refused) => {
            // The dialog gave focus back to Discard cart, which goes with the run.
            if (!refused) keepFocus(pageTitle);
            onError(refused);
            announce(refused ?? "Cart discarded.");
          });
        }}
        onCancel={() => setDialog(null)}
        returnFocus={pageTitle}
      />
    </>
  );
}
