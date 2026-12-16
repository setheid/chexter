/**
 * Preferences' "Meal ideas" (Phase 6 T9, redesigned from the prototype in
 * prototypes/learned-tastes): what Chexter has learned from the meals planned,
 * the recipes saved and the feedback on ideas, as chips in three clusters
 * (More of, Less of, Never), each split into Cuisines and Ingredients. × on a
 * chip forgets the taste, or allows a never-suggested one again; the line
 * under the cluster says what changed, with Undo. Shown when the session's
 * `features.llm` is on. Loads on its own, so the rest of Preferences doesn't
 * wait for it; offline it shows what was last seen, with every control off.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
  LearnedTaste,
  LearnedTastesResponse,
  NeverSuggested,
  NeverSuggestEntry,
  TasteKind,
} from "@todo-app/shared/learned-tastes";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
import { onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";
import { addNeverSuggest, forgetTaste, getTastes, removeNeverSuggest, unforgetTaste } from "../lib/tastesApi";

type Group = "likes" | "dislikes" | "neverSuggest";
type Entry = LearnedTaste | NeverSuggested;

/** The last change, under the cluster it was in until the next change or the visit ends. */
type LastChange = {
  group: Group;
  message: string;
  undo: () => Promise<LearnedTastesResponse>;
  /** The chip Undo brings back, for focus. */
  restoredId: string;
};

const CLUSTERS: { group: Group; heading: string; note?: string }[] = [
  { group: "likes", heading: "More of" },
  { group: "dislikes", heading: "Less of" },
  { group: "neverSuggest", heading: "Never", note: "Ideas leave these out entirely." },
];

/**
 * The rows a cluster shows, in order. A protein the route still sends (one no
 * ingredient stands for, such as "pork" from several pork dishes) is shown
 * among the ingredients: there's no Proteins row.
 */
const ROWS = [
  { row: "cuisine", heading: "Cuisines", kinds: ["cuisine"] },
  { row: "ingredient", heading: "Ingredients", kinds: ["ingredient", "protein"] },
] as const;

function byRow<T extends Entry>(entries: readonly T[]): { row: string; heading: string; entries: T[] }[] {
  return ROWS.map(({ row, heading, kinds }) => ({
    row,
    heading,
    entries: entries.filter((entry) => (kinds as readonly string[]).includes(entry.kind)),
  })).filter((row) => row.entries.length > 0);
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const entryId = (group: Group, entry: Pick<Entry, "kind" | "key">) => `${group}\u0000${entry.kind}\u0000${entry.key}`;
/** How a never-suggested entry reads mid-sentence: "cilantro", "Thai dishes". */
const neverWords = (entry: NeverSuggested) => (entry.kind === "cuisine" ? entry.text : entry.label);

/** The heading's id, for the section's label and for focus when nothing else is left to take it. */
const HEADING_ID = "pref-learned-heading";
/** `focusNext` for the change line's Undo. */
const UNDO = "undo";

export function LearnedTastesSection({ onError }: { onError: (message: string | null) => void }) {
  const [tastes, setTastes] = useState<LearnedTastesResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [lastChange, setLastChange] = useState<LastChange | null>(null);
  const canWrite = useCanWrite();
  const { announce } = useAnnouncer();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // Where focus goes once a change's answer is shown: a chip's id, UNDO, or "" for the heading.
  const focusNext = useRef<string | null>(null);
  // Changes run one at a time, so each answer shown is the newest.
  const changes = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let current = true;
    getTastes().then(
      (loaded) => {
        if (!current) return;
        setTastes(loaded);
        setLoadFailed(false);
      },
      () => {
        if (current) setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [loadAttempt]);

  // Back online after a load that failed: try again.
  const reloadIfFailed = useEffectEvent(() => {
    if (loadFailed) setLoadAttempt((attempt) => attempt + 1);
  });
  useEffect(() => onReconnect(() => reloadIfFailed()), []);

  useEffect(() => {
    const id = focusNext.current;
    if (id === null) return;
    focusNext.current = null;
    const target = id === UNDO ? undoRef.current : buttons.current.get(id);
    (target ?? headingRef.current)?.focus();
  }, [tastes, lastChange]);

  /** Sends a change after any before it; on its answer, shows it and calls `then`. */
  function run(send: () => Promise<LearnedTastesResponse>, then: () => void, failure: string) {
    changes.current = changes.current.then(async () => {
      try {
        const answer = await send();
        setTastes(answer);
        onError(null);
        then();
      } catch (error) {
        onError(toErrorMessage(error, failure));
      }
    });
  }

  /** The chip after `entry` in its cluster as shown (Cuisines, then Ingredients), else the one before. */
  function neighbour(group: Group, entry: Entry): string | null {
    const shown = byRow<Entry>(tastes![group]).flatMap((row) => row.entries);
    const at = shown.findIndex((candidate) => candidate.kind === entry.kind && candidate.key === entry.key);
    const next = shown[at + 1] ?? shown[at - 1];
    return next ? entryId(group, next) : null;
  }

  function change(
    group: Group,
    entry: Entry,
    send: () => Promise<LearnedTastesResponse>,
    undo: LastChange["undo"],
    message: string,
    failure: string,
  ) {
    const next = neighbour(group, entry);
    run(
      send,
      () => {
        focusNext.current = next ?? UNDO;
        setLastChange({ group, message, undo, restoredId: entryId(group, entry) });
        announce(message);
      },
      failure,
    );
  }

  function forget(group: "likes" | "dislikes", taste: LearnedTaste) {
    const request = { kind: taste.kind as TasteKind, key: taste.key };
    change(
      group,
      taste,
      () => forgetTaste(request),
      () => unforgetTaste(request),
      `Chexter forgot ${taste.label}.`,
      "Unable to forget that",
    );
  }

  function allow(entry: NeverSuggested) {
    const request = { kind: entry.kind as NeverSuggestEntry["kind"], key: entry.key };
    change(
      "neverSuggest",
      entry,
      () => removeNeverSuggest(request),
      () => addNeverSuggest(request),
      `${capitalized(neverWords(entry))} can be suggested again.`,
      "Unable to take that off the list",
    );
  }

  function undo() {
    if (!lastChange) return;
    const { undo: send, restoredId } = lastChange;
    run(
      send,
      () => {
        focusNext.current = restoredId;
        setLastChange(null);
        announce("Undone.");
      },
      "Unable to undo that",
    );
  }

  const keep = (id: string) => (button: HTMLButtonElement | null) => {
    if (button) buttons.current.set(id, button);
    else buttons.current.delete(id);
  };

  function cluster({ group, heading, note }: (typeof CLUSTERS)[number]) {
    const entries: readonly Entry[] = tastes![group];
    const changed = lastChange?.group === group ? lastChange : null;
    // A cluster whose last chip went stays, with the change line, until the next change.
    if (!entries.length && !changed) return null;
    const never = group === "neverSuggest";
    return (
      <div key={group} className="learned-cluster">
        <h4>{heading}</h4>
        {note && entries.length ? <p className="learned-note">{note}</p> : null}
        {entries.length ? (
          <dl className="learned-rows">
            {byRow(entries).map((row) => (
              <div key={row.row} className="learned-row">
                <dt>{row.heading}</dt>
                <dd>
                  <ul className="learned-chips" aria-label={`${heading}: ${row.heading.toLowerCase()}`}>
                    {row.entries.map((entry) => {
                      const id = entryId(group, entry);
                      return (
                        <li key={id} className={never ? "learned-chip never" : "learned-chip"}>
                          <span className="learned-chip-name">{capitalized(entry.label)}</span>
                          <button
                            ref={keep(id)}
                            type="button"
                            className="learned-chip-x"
                            aria-label={never ? `Allow ${neverWords(entry)} again` : `Forget ${entry.label}`}
                            title={never ? "Allow again" : "Forget"}
                            disabled={!canWrite}
                            onClick={() => (never ? allow(entry) : forget(group, entry))}
                          >
                            <span aria-hidden="true">×</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {changed ? (
          // Not a live region: the announcer says it once.
          <p className="learned-change">
            {changed.message}{" "}
            <button ref={undoRef} type="button" className="learned-undo" disabled={!canWrite} onClick={undo}>
              Undo
            </button>
          </p>
        ) : null}
      </div>
    );
  }

  let body: React.ReactNode;
  if (!tastes) {
    body = loadFailed ? (
      <div className="empty-note">
        <p>Couldn&apos;t load what Chexter has learned.</p>
        <button type="button" className="ghost-button" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
          Try again
        </button>
      </div>
    ) : (
      <p className="muted">Loading…</p>
    );
  } else if (!tastes.likes.length && !tastes.dislikes.length && !tastes.neverSuggest.length && !lastChange) {
    body = (
      <p className="empty-note">
        Nothing learned yet. Ideas get more like you as you plan meals and save or pass on ideas.
      </p>
    );
  } else {
    body = (
      <>
        <p className="muted learned-intro">
          Learned from the meals you plan, the recipes you save, and what you say about ideas.
        </p>
        {CLUSTERS.map(cluster)}
      </>
    );
  }

  return (
    <section className="card pref-section learned-section" aria-labelledby={HEADING_ID}>
      <h3 ref={headingRef} id={HEADING_ID} tabIndex={-1}>
        Meal ideas
      </h3>
      {body}
    </section>
  );
}
