/**
 * A Kroger cart once a send has started (Phase 7 T7): sending, sent, or
 * stopped, over its lines grouped by what became of each, read-only.
 *
 * What it says and offers comes from the lines first, then the run's status:
 * - lines Kroger didn't confirm, whatever stopped the send: check the Kroger
 *   cart, then **Send these again** (asked first) and **Send the rest**;
 * - lines not sent: why, and **Send the rest**;
 * - neither, even on a run that stopped (the user checked the rest off on the
 *   Groceries list): how many were added, **Open Kroger** and **Mark these
 *   done**. A `sentToCart` run stays so, whatever is reopened on the list
 *   since: the server takes no other send of it.
 * While the Kroger account needs signing in, that button takes the place of
 * the ones that send; with the cart sign-in off on the server, nothing does.
 */
import { useId, type ReactNode } from "react";

import { reviewGroup } from "@todo-app/shared/cart-picking";
import type { CartLine, CartRun } from "@todo-app/shared/cart-runs";

import { CART_CAVEAT, plural, sentLines, type SentLines } from "../lib/cartFormat";
import { formatMoney } from "../lib/dealFormat";
import { SendProblem, type SendStep } from "./CartFrame";
import type { LineHandlers } from "./CartLineParts";
import { CartRow } from "./CartRow";

/** The user's cart on Kroger's site, where they check out. Chexter never reads it. */
export const CART_SITE_URL = "https://www.kroger.com/cart";

/** Read-only rows call none of them. */
const NO_HANDLERS = {} as LineHandlers;

/** What these buttons' presses are waiting on, if anything: all of them ignore another press meanwhile. */
export type SentWork = "sending" | "connecting" | "marking" | "building" | null;

type Props = {
  run: CartRun;
  step: SendStep;
  canWrite: boolean;
  work: SentWork;
  problem: string | null;
  /** How many tasks Mark these done completed, once it has. */
  markedDone: number | null;
  onMarkDone: () => void;
  onSendRest: () => void;
  onSendAgain: (lineIds: string[]) => void;
  onConnect: () => void;
  onBuild: () => void;
  storeOf: (itemKey: string) => string | null;
};

const STOPPED_TITLES: Record<string, string> = {
  rateLimited: "Kroger is busy. Send the rest later.",
  budget: "Kroger is busy. Send the rest later.",
  unavailable: "Kroger isn't answering. Send the rest later.",
};

export function CartSent(props: Props) {
  const { run, canWrite, work, onBuild, storeOf } = props;
  const sending = run.status === "sending";
  const lines = sentLines(run);
  const one = lines.unknown.length === 1;
  const groups: { title: string; lines: CartLine[]; hint?: string }[] = [
    {
      title: "Check these in your Kroger cart",
      lines: lines.unknown,
      hint: sending
        ? undefined
        : `Kroger may have added ${one ? "this" : "these"}. If ${one ? "it's" : "they're"} in your cart, check ${one ? "it" : "them"} off on your Groceries list. If not, send ${one ? "it" : "them"} again.`,
    },
    {
      title: "Kroger didn't accept",
      lines: lines.rejected,
      hint:
        lines.rejected.length === 1
          ? "Kroger didn't accept this item. Add it in the Kroger app if you still need it."
          : "Kroger didn't accept these items. Add them in the Kroger app if you still need them.",
    },
    { title: "Adding", lines: lines.adding },
    { title: "Not sent yet", lines: lines.rest },
    {
      title: "Still on your Groceries list",
      lines: lines.reopened,
      hint: `This cart is already sent. Build a new one to send ${lines.reopened.length === 1 ? "this" : "these"}.`,
    },
    { title: "Added", lines: lines.added },
    { title: "Done on your list", lines: lines.done },
    { title: "Left out", lines: lines.leftOut },
  ];
  return (
    <section className="board single-column cart-board cart-sent">
      <div className={`cart-sent-head ${run.status}`}>
        {sending ? <Sending lines={lines} /> : <Settled {...props} lines={lines} />}
      </div>
      {groups.map((group) =>
        group.lines.length > 0 ? <SentGroup key={group.title} {...group} storeOf={storeOf} /> : null,
      )}
      {sending ? null : (
        <div className="cart-sent-next">
          <button
            type="button"
            className="ghost-button"
            disabled={!canWrite}
            aria-disabled={work !== null || undefined}
            onClick={() => {
              if (work === null) onBuild();
            }}
          >
            Build a new cart
          </button>
        </div>
      )}
    </section>
  );
}

/** How many lines the run set out to send, whichever send it was. */
const sentTotal = (lines: SentLines) =>
  lines.added.length + lines.rejected.length + lines.unknown.length + lines.adding.length + lines.rest.length;

function Sending({ lines }: { lines: SentLines }) {
  const added = lines.added.length;
  const total = sentTotal(lines);
  return (
    <>
      <h3 className="cart-sent-title">Adding to your Kroger cart…</h3>
      <p role="status">
        Added {added} of {total}.
      </p>
      <p>You can keep this open or come back later: it carries on either way.</p>
      <div className="cart-progress" aria-hidden="true">
        <span style={{ width: `${(100 * added) / Math.max(total, 1)}%` }} />
      </div>
    </>
  );
}

/** The title of a settled run, and what's announced as it settles. */
export function settledTitle(run: Pick<CartRun, "status" | "failure" | "lines">, step: SendStep): string {
  const { added, rejected, unknown, rest } = sentLines(run);
  if (unknown.length > 0) {
    return `Kroger didn't confirm ${unknown.length === 1 ? "this item" : `these ${unknown.length} items`}`;
  }
  if (rest.length > 0) {
    if (step === "reconnect") return "Kroger needs you to sign in again";
    if (step === "connect") return "Kroger isn't connected";
    return STOPPED_TITLES[run.failure ?? ""] ?? "Sending stopped before every item was added";
  }
  if (added.length > 0) return `Added ${plural(added.length, "item")} to your Kroger cart`;
  return rejected.length > 0
    ? `Kroger didn't accept ${rejected.length === 1 ? "this item" : "these items"}`
    : "Nothing is left to send";
}

function Settled({
  run,
  step,
  canWrite,
  work,
  problem,
  markedDone,
  onMarkDone,
  onSendRest,
  onSendAgain,
  onConnect,
  lines,
}: Props & { lines: SentLines }) {
  const { added, unknown, rest } = lines;
  const finished = unknown.length === 0 && rest.length === 0;
  const signIn = step === "connect" || step === "reconnect";
  const button = (label: string, onPress: () => void, { primary = false, waits = false } = {}) => {
    const off = work !== null || waits;
    return (
      <button
        type="button"
        className={primary ? "primary-button" : "ghost-button"}
        disabled={!canWrite}
        aria-disabled={off || undefined}
        onClick={() => {
          if (!off) onPress();
        }}
      >
        {label}
      </button>
    );
  };
  const openKroger = (
    <a
      className={`${finished ? "primary-button" : "ghost-button"} cart-link-button`}
      href={CART_SITE_URL}
      target="_blank"
      rel="noreferrer"
      aria-label="Open Kroger (opens in a new tab)"
    >
      Open Kroger <span aria-hidden="true">↗</span>
    </a>
  );
  const connect = button(
    work === "connecting" ? "Connecting…" : step === "connect" ? "Connect Kroger" : "Reconnect Kroger",
    onConnect,
    { primary: true },
  );
  // Until the account's state is known, the buttons that send wait.
  const waits = step === "loading";
  const sendRest =
    rest.length > 0 && step !== "off"
      ? button(`Send the rest (${rest.length})`, onSendRest, { primary: true, waits })
      : null;
  const sendAgain =
    step === "off"
      ? null
      : button(
          unknown.length === 1 ? "Send it again" : "Send these again",
          () => onSendAgain(unknown.map((line) => line.id)),
          { waits },
        );

  let text: ReactNode;
  let actions: ReactNode;
  if (finished) {
    text = added.length > 0 && (
      <>
        <p>
          Estimated total {formatMoney(run.estimatedTotal)}. {CART_CAVEAT}
        </p>
        <p className="muted">Check out in the Kroger app or on kroger.com. Chexter can&apos;t check out.</p>
      </>
    );
    actions = (
      <>
        {openKroger}
        {markedDone !== null ? (
          <p className="cart-marked">
            {markedDone > 0
              ? `✓ Marked ${plural(markedDone, "item")} done on your Groceries list.`
              : "✓ These were already done on your Groceries list."}
          </p>
        ) : added.some((line) => line.taskActive) ? (
          button(work === "marking" ? "Marking…" : "Mark these done", onMarkDone)
        ) : null}
      </>
    );
  } else if (unknown.length > 0) {
    text = (
      <p>
        Check your Kroger cart before sending {unknown.length === 1 ? "it" : "them"} again.
        {added.length > 0 ? ` ${plural(added.length, "item")} ${added.length === 1 ? "was" : "were"} added.` : ""}
      </p>
    );
    actions = (
      <>
        {openKroger}
        {signIn ? (
          connect
        ) : (
          <>
            {sendAgain}
            {sendRest}
          </>
        )}
      </>
    );
  } else {
    const left = `${plural(rest.length, "item")} ${rest.length === 1 ? "wasn't" : "weren't"} sent.`;
    text = (
      <p>
        {added.length > 0 ? `Added ${added.length} of ${sentTotal(lines)}. ` : "Nothing was added yet. "}
        {signIn ? `${step === "connect" ? "Connect" : "Reconnect"} Kroger, then send the rest.` : left}
      </p>
    );
    actions = (
      <>
        {signIn ? connect : sendRest}
        {added.length > 0 ? openKroger : null}
      </>
    );
  }
  return (
    <>
      <h3 className="cart-sent-title">{settledTitle(run, step)}</h3>
      {text}
      <div className="cart-sent-actions">{actions}</div>
      <SendProblem text={problem} />
    </>
  );
}

type GroupProps = {
  title: string;
  lines: CartLine[];
  hint?: string;
  storeOf: (itemKey: string) => string | null;
};

function SentGroup({ title, lines, hint, storeOf }: GroupProps) {
  const id = useId();
  return (
    <section className="cart-group" aria-labelledby={id}>
      <h3 id={id} className="cart-group-title">
        {title} <span className="cart-group-count">{lines.length}</span>
      </h3>
      {hint ? <p className="cart-group-hint">{hint}</p> : null}
      <ul className="cart-receipt">
        {lines.map((line) => {
          // A line nothing was sent for, skipped or done, reads as it did in review.
          const quiet =
            line.sendResult !== "added" &&
            line.sendResult !== "rejected" &&
            ["skipped", "done"].includes(reviewGroup(line));
          return (
            <CartRow
              key={line.id}
              line={line}
              canWrite={false}
              handlers={NO_HANDLERS}
              storeOf={storeOf}
              readOnly
              result={quiet ? undefined : line.sendResult}
            />
          );
        })}
      </ul>
    </section>
  );
}
