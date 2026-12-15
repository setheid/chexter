/**
 * "Ideas for this week" (Phase 6 T8): three dinner ideas from the model, in a
 * row above "Good this week" on the Recipes tab, with their details and "Not
 * for me". Saving one opens RecipeLibrary's editor (`onSave`), which owns it.
 *
 * Laid out as the owner's approved prototype settled (the ui-feature workflow;
 * the prototype stays local): a band framed as "Good this week" is, cards
 * that fit three across when there's room and scroll sideways when there
 * isn't, with Previous and Next under the row while it overflows.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { cuisineLabel, type IdeaFeedbackRequest, type MealIdea, type MealIdeaBatch } from "@todo-app/shared/meal-ideas";
import type { Deal } from "@todo-app/shared/recipe-deals";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
import type { MealIdeas } from "../hooks/useMealIdeas";
import { useScrollRow, type ScrollRow } from "../hooks/useScrollRow";
import {
  familiarityLabel,
  formatMinutes,
  ideaMeta,
  nextAllowedLabel,
  refreshesLabel,
  resetDayLabel,
} from "../lib/ideaFormat";
import type { IdeaMarks } from "../lib/recipeMarks";
import { Dialog } from "./Dialog";
import { IngredientDeals } from "./IngredientDeals";
import { NotForMeDialog, type NotForMeChoice } from "./NotForMeDialog";
import { SaleChip } from "./RecipeDeals";

export const IDEAS_AI_LINE = "Ideas are written by AI. Check the ingredients for allergies.";

type MealIdeasRowProps = {
  ideas: MealIdeas;
  /** A store is chosen and Kroger is on: before a batch, the line mentions sales. */
  storeChosen: boolean;
  /** By idea id, for the batch shown. */
  marks: ReadonlyMap<string, IdeaMarks>;
  /** By item key: the deals behind each mark. */
  dealsByItem: Readonly<Record<string, Deal[]>>;
  /** Saved ideas planned this visit: idea id → "Wednesday". */
  plannedDays: Readonly<Record<string, string>>;
  /** Opens the recipe editor filled from the idea. */
  onSave: (idea: MealIdea, batchId: string) => void;
  onOpenRecipe: (recipeId: string) => void;
};

/** What a card's (or the details') buttons do. */
type CardAction = "open" | "save" | "moreLikeThis" | "undoFeedback" | "notForMe" | "openRecipe";
type OnAction = (action: CardAction) => void;

const NO_DEALS: readonly Deal[] = [];

function SavedState({ plannedDay }: { plannedDay?: string }) {
  return (
    <p className="idea-card-state">
      <span aria-hidden="true">✓ </span>Saved{plannedDay ? ` · planned for ${plannedDay}` : ""}
    </p>
  );
}

function MoreLikeThisState({ canWrite, onUndo }: { canWrite: boolean; onUndo: () => void }) {
  return (
    <p className="idea-card-state">
      More like this next time.{" "}
      <button type="button" className="text-link" disabled={!canWrite} onClick={onUndo}>
        Undo
      </button>
    </p>
  );
}

function IdeaCard({
  idea,
  marks,
  canWrite,
  plannedDay,
  onAction,
}: {
  idea: MealIdea;
  marks?: IdeaMarks;
  canWrite: boolean;
  plannedDay?: string;
  onAction: OnAction;
}) {
  const familiarity = familiarityLabel(idea.familiarity);
  return (
    <li className="idea-card" data-idea-id={idea.id}>
      {marks || idea.kind === "new" ? (
        <div className="idea-card-tags">
          {idea.kind === "new" ? <span className="idea-new-chip">Something new</span> : null}
          {marks ? <SaleChip count={marks.count} /> : null}
        </div>
      ) : null}
      <h5 className="idea-card-title">
        <button type="button" className="idea-title-button" onClick={() => onAction("open")}>
          {idea.title}
        </button>
      </h5>
      <p className="idea-card-meta">{ideaMeta(idea)}</p>
      {idea.why ? <p className="idea-card-why">{idea.why}</p> : null}
      {familiarity ? <p className="idea-card-familiarity">{familiarity}</p> : null}
      <div className="idea-card-actions">
        {idea.savedRecipeId ? (
          <>
            <SavedState plannedDay={plannedDay} />
            <button type="button" className="ghost-button pref-small-button" onClick={() => onAction("openRecipe")}>
              Open recipe
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="primary-button idea-save-button"
              disabled={!canWrite}
              onClick={() => onAction("save")}
            >
              Save
              {/* The space outside the span: inside, a name computation trims it. */}{" "}
              <span className="sr-only">{idea.title}</span>
            </button>
            {/* The pair wraps under Save as one, when the card is narrow. */}
            {idea.feedback?.kind === "moreLikeThis" ? (
              <MoreLikeThisState canWrite={canWrite} onUndo={() => onAction("undoFeedback")} />
            ) : (
              <div className="idea-card-feedback">
                <button
                  type="button"
                  className="ghost-button pref-small-button"
                  disabled={!canWrite}
                  aria-label={`More like this: ${idea.title}`}
                  onClick={() => onAction("moreLikeThis")}
                >
                  More like this
                </button>
                <button
                  type="button"
                  className="ghost-button pref-small-button"
                  disabled={!canWrite}
                  aria-label={`Not for me: ${idea.title}`}
                  onClick={() => onAction("notForMe")}
                >
                  Not for me
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** In a passed-on idea's place, for the rest of the visit. */
function HiddenCard({ idea, canWrite, onUndo }: { idea: MealIdea; canWrite: boolean; onUndo: () => void }) {
  return (
    <li className="idea-card idea-hidden" data-idea-id={idea.id}>
      <p className="idea-hidden-text">
        <strong>Hidden:</strong> {idea.title}
      </p>
      <p className="idea-hidden-text">Ideas like it will come up less.</p>
      <button
        type="button"
        className="ghost-button pref-small-button"
        disabled={!canWrite}
        aria-label={`Undo, show ${idea.title} again`}
        onClick={onUndo}
      >
        Undo
      </button>
    </li>
  );
}

function PlaceholderCard() {
  return (
    <li className="idea-card idea-placeholder" aria-hidden="true">
      <span className="idea-bar idea-bar-chip" />
      <span className="idea-bar idea-bar-title" />
      <span className="idea-bar idea-bar-title short" />
      <span className="idea-bar idea-bar-line" />
      <span className="idea-bar idea-bar-line" />
      <span className="idea-bar idea-bar-actions" />
    </li>
  );
}

function Chevron({ direction }: { direction: "left" | "right" }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d={direction === "left" ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Previous and Next, while the row overflows: a visible way to scroll besides a swipe. At either end, aria-disabled. */
function RowPager({ row }: { row: Omit<ScrollRow, "ref"> }) {
  if (!row.overflowing) return null;
  return (
    <div className="ideas-pager">
      <button
        type="button"
        className="ideas-pager-button"
        aria-label="Previous ideas"
        aria-disabled={row.atStart || undefined}
        onClick={() => !row.atStart && row.step(-1)}
      >
        <Chevron direction="left" />
      </button>
      <button
        type="button"
        className="ideas-pager-button"
        aria-label="Next ideas"
        aria-disabled={row.atEnd || undefined}
        onClick={() => !row.atEnd && row.step(1)}
      >
        <Chevron direction="right" />
      </button>
    </div>
  );
}

/** The details dialog's body: what the idea is, why, its ingredients with their deals, its steps and actions. */
function IdeaDetails({
  idea,
  marks,
  dealsByItem,
  canWrite,
  plannedDay,
  onAction,
}: {
  idea: MealIdea;
  marks?: IdeaMarks;
  dealsByItem: Readonly<Record<string, Deal[]>>;
  canWrite: boolean;
  plannedDay?: string;
  onAction: OnAction;
}) {
  const familiarity = familiarityLabel(idea.familiarity);
  return (
    <>
      <p className="idea-details-description">{idea.description}</p>
      {idea.why ? <p className="idea-details-why">{idea.why}</p> : null}
      {familiarity ? <p className="idea-card-familiarity">{familiarity}</p> : null}

      <p className="detail-section-label">Ingredients</p>
      <div className="detail-ingredient-head">
        <span style={{ flex: 1 }}>Item</span>
        <span style={{ width: 90 }}>Recipe</span>
        <span style={{ width: 90 }}>Buy</span>
      </div>
      {idea.ingredients.map((ingredient, place) => {
        // Marked by place: the answer names the line, not a name to match.
        const itemKey = marks?.itemByLine.get(place);
        const deals = itemKey === undefined ? NO_DEALS : (dealsByItem[itemKey] ?? NO_DEALS);
        return (
          <div key={place} className="detail-ingredient-block">
            <div className="detail-ingredient-row">
              <span style={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
                {ingredient.name}
                {ingredient.bulk ? (
                  <span className="meta-chip" style={{ marginLeft: 6 }}>
                    Bulk
                  </span>
                ) : null}
                {deals.length > 0 ? <span className="on-sale-tag">On sale</span> : null}
              </span>
              <span style={{ width: 90, color: "var(--muted)" }}>{ingredient.quantity}</span>
              <span style={{ width: 90, fontWeight: 700 }}>{ingredient.storeQuantity}</span>
            </div>
            {deals.length > 0 ? <IngredientDeals ingredientName={ingredient.name} deals={deals} /> : null}
          </div>
        );
      })}

      <p className="detail-section-label">Instructions</p>
      {idea.steps.map((step, index) => (
        <div key={index} className="detail-step-row">
          <span className="step-index">{index + 1}</span>
          <span style={{ fontSize: "0.87rem", lineHeight: 1.45 }}>{step}</span>
        </div>
      ))}

      <p className="ideas-ai-line idea-details-ai">Written by AI. Check the ingredients for allergies.</p>

      <div className="detail-actions idea-details-actions">
        {idea.savedRecipeId ? (
          <>
            <SavedState plannedDay={plannedDay} />
            <div style={{ flex: 1 }} />
            <button type="button" className="primary-button" onClick={() => onAction("openRecipe")}>
              Open recipe
            </button>
          </>
        ) : (
          <>
            <button type="button" className="ghost-button" disabled={!canWrite} onClick={() => onAction("notForMe")}>
              Not for me
            </button>
            {idea.feedback?.kind === "moreLikeThis" ? (
              <MoreLikeThisState canWrite={canWrite} onUndo={() => onAction("undoFeedback")} />
            ) : (
              <button
                type="button"
                className="ghost-button"
                disabled={!canWrite}
                onClick={() => onAction("moreLikeThis")}
              >
                More like this
              </button>
            )}
            <div style={{ flex: 1 }} />
            <button type="button" className="primary-button" disabled={!canWrite} onClick={() => onAction("save")}>
              Save as a recipe
            </button>
          </>
        )}
      </div>
    </>
  );
}

/**
 * The row, in each of its states, with its dialogs. What happens this visit
 * only (ideas passed on still showing their Undo, a write that failed) is
 * kept here; the rest is the server's, through `ideas`.
 */
export function MealIdeasRow({
  ideas,
  storeChosen,
  marks,
  dealsByItem,
  plannedDays,
  onSave,
  onOpenRecipe,
}: MealIdeasRowProps) {
  const canWrite = useCanWrite();
  const { announce } = useAnnouncer();
  const headingId = useId();
  const describeId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { state } = ideas;
  const response = state.status === "ready" ? state.response : null;
  const batch = response?.batch ?? null;

  // Ideas passed on this visit, for the batch shown: their cards keep an Undo.
  const [hidden, setHidden] = useState<{ batchId: string | null; ids: readonly string[] }>({ batchId: null, ids: [] });
  const hiddenIds = hidden.batchId === batch?.id ? hidden.ids : [];
  const shown =
    batch?.status === "ready"
      ? batch.ideas.filter((idea) => idea.feedback?.kind !== "notForMe" || hiddenIds.includes(idea.id))
      : [];
  const { ref: rowRef, ...row } = useScrollRow(shown.length);

  const [notice, setNotice] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const requestingRef = useRef(false);
  // Ideas with feedback on its way: a second press sends nothing.
  const sending = useRef(new Set<string>());
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [notForMeId, setNotForMeId] = useState<string | null>(null);
  // The idea last opened in a dialog: focus goes back to its card when the control that opened it is gone.
  const lastIdea = useRef<string | null>(null);
  const ideaById = (id: string | null) => batch?.ideas.find((idea) => idea.id === id) ?? null;
  const detailsIdea = ideaById(detailsId);
  const notForMeIdea = ideaById(notForMeId);

  // Said once the dialogs that were open have closed: the page behind a modal dialog is inert, so the app's
  // announcer can't be heard from it. Child effects (the Dialog's close) run before this one.
  const pending = useRef<string | null>(null);
  useEffect(() => {
    if (pending.current) {
      announce(pending.current);
      pending.current = null;
    }
  });

  // Announced once a batch each: that it's being written, then how it ended. A batch already ready or failed
  // when the screen opens isn't announced. The refs keep StrictMode's second effect run from repeating them.
  const writingSeen = useRef<string | null>(null);
  const endingSeen = useRef<string | null>(null);
  const status = batch?.status ?? null;
  const batchId = batch?.id ?? null;
  const ideaCount = batch?.ideas.length ?? 0;
  const failure = batch?.failure ?? null;
  useEffect(() => {
    if (!batchId) return;
    if (status === "writing" && writingSeen.current !== batchId) {
      writingSeen.current = batchId;
      announce("Writing ideas… this can take up to a minute.");
    } else if (status !== "writing" && writingSeen.current === batchId && endingSeen.current !== batchId) {
      endingSeen.current = batchId;
      announce(
        status === "ready"
          ? `${ideaCount} dinner ${ideaCount === 1 ? "idea is" : "ideas are"} ready.`
          : `${failure ?? "Ideas couldn't be written right now"}.`,
      );
    }
  }, [batchId, status, ideaCount, failure, announce]);

  // An idea saved this visit: its Save, which the editor gave focus back to, becomes Open recipe when the
  // answer says so. If focus was left on nothing, the card's title takes it. Ideas are compared only with an
  // earlier answer for the same ready batch, so ideas already saved when the batch first shows take nothing.
  const readyBatchId = batch?.status === "ready" ? batch.id : null;
  const savedKey =
    batch?.status === "ready" ? batch.ideas.flatMap((idea) => (idea.savedRecipeId ? [idea.id] : [])).join(" ") : "";
  const savedSeen = useRef<{ batchId: string; key: string } | null>(null);
  useEffect(() => {
    if (!readyBatchId) return;
    const before = savedSeen.current;
    savedSeen.current = { batchId: readyBatchId, key: savedKey };
    if (before?.batchId !== readyBatchId) return;
    const added = savedKey.split(" ").find((id) => id && !before.key.split(" ").includes(id));
    if (added && (document.activeElement === null || document.activeElement === document.body)) {
      focusCard(added)?.focus();
    }
  }, [readyBatchId, savedKey]);

  function focusCard(ideaId: string | null) {
    if (!ideaId) return null;
    return sectionRef.current?.querySelector<HTMLElement>(`[data-idea-id="${CSS.escape(ideaId)}"] button`) ?? null;
  }

  async function requestBatch() {
    if (requestingRef.current || !canWrite) return;
    requestingRef.current = true;
    setRequesting(true);
    const problem = await ideas.requestBatch();
    requestingRef.current = false;
    setRequesting(false);
    setNotice(problem);
    // The button pressed goes while the batch is written: the heading takes focus.
    if (!problem) headingRef.current?.focus();
  }

  /**
   * Sends feedback; resolves to why it failed, or null. A failure shows above the row unless `inDialog` says it.
   * "" means feedback for the idea was already being sent, and this wasn't.
   */
  async function feedback(
    ideaId: string,
    input: IdeaFeedbackRequest,
    done: string,
    inDialog = false,
  ): Promise<string | null> {
    if (sending.current.has(ideaId)) return "";
    sending.current.add(ideaId);
    const result = await ideas.sendFeedback(ideaId, input);
    sending.current.delete(ideaId);
    if ("error" in result) {
      if (!inDialog) setNotice(result.error);
      return result.error;
    }
    setNotice(null);
    pending.current = done;
    return null;
  }

  async function notForMe(ideaId: string, choice: NotForMeChoice): Promise<string | null> {
    const problem = await feedback(
      ideaId,
      { kind: "notForMe", ...choice },
      "never" in choice && choice.never
        ? "Hidden, and it won't be suggested again. Ideas like it will come up less."
        : "Hidden. Ideas like it will come up less.",
      true,
    );
    if (problem === "") return "Still saving your last change to this idea. Try again in a moment.";
    if (problem !== null) return problem;
    setHidden((current) => ({
      batchId: batch?.id ?? null,
      ids: [...(current.batchId === batch?.id ? current.ids : []), ideaId],
    }));
    setNotForMeId(null);
    return null;
  }

  async function undoHidden(ideaId: string) {
    if ((await feedback(ideaId, { kind: null }, "Shown again.")) !== null) return;
    setHidden((current) => ({ ...current, ids: current.ids.filter((id) => id !== ideaId) }));
    // The Undo pressed went with the placeholder: the card's title takes focus once it's back.
    requestAnimationFrame(() => focusCard(ideaId)?.focus());
  }

  function act(action: CardAction, idea: MealIdea) {
    switch (action) {
      case "open":
        lastIdea.current = idea.id;
        setDetailsId(idea.id);
        return;
      case "save":
        lastIdea.current = idea.id;
        setDetailsId(null);
        if (batch) onSave(idea, batch.id);
        return;
      case "moreLikeThis":
        void feedback(idea.id, { kind: "moreLikeThis" }, "More like this next time.");
        return;
      case "undoFeedback":
        void feedback(idea.id, { kind: null }, "Undone.");
        return;
      case "notForMe":
        lastIdea.current = idea.id;
        setDetailsId(null);
        setNotForMeId(idea.id);
        return;
      case "openRecipe":
        setDetailsId(null);
        if (idea.savedRecipeId) onOpenRecipe(idea.savedRecipeId);
        return;
    }
  }

  if (state.status === "off") return null;

  const exhausted = response?.budget.exhausted ?? false;
  const resetsOn = response?.budget.resetsOn ?? null;
  const budgetLine = `This month's meal ideas are used up.${resetsOn ? ` They come back on ${resetDayLabel(resetsOn)}.` : ""}`;
  const withSales = batch ? batch.saleContext === "sales" : storeChosen;
  const sub = withSales
    ? "Three dinner ideas built around this week's sales and what you like"
    : "Three dinner ideas built around what you like";

  // The header's action, at the right.
  let action: ReactNode = null;
  if (response && !exhausted && !batch) {
    action = (
      <button
        type="button"
        className="primary-button"
        disabled={!canWrite}
        aria-disabled={requesting || undefined}
        onClick={() => void requestBatch()}
      >
        Suggest meals
      </button>
    );
  } else if (response && !exhausted && batch?.status === "ready") {
    const left = batch.refreshesLeft;
    action = (
      <div className="ideas-action">
        {/* At its bound, aria-disabled: focus stays, and its description says when it comes back. */}
        <button
          type="button"
          className="ghost-button ideas-new-button"
          disabled={!canWrite}
          aria-disabled={left === 0 || requesting || undefined}
          aria-describedby={describeId}
          onClick={() => left > 0 && void requestBatch()}
        >
          New ideas
        </button>
        <span id={describeId} className="ideas-action-note">
          {left > 0 ? refreshesLabel(left) : batch.nextAllowedAt ? nextAllowedLabel(batch.nextAllowedAt) : ""}
        </span>
      </div>
    );
  } else if (exhausted && batch?.status === "ready") {
    action = <p className="ideas-action-note ideas-budget-note">{budgetLine}</p>;
  }

  let body: ReactNode = null;
  if (state.status === "error") {
    body = (
      <p className="ideas-note">
        Ideas couldn&apos;t be loaded right now.{" "}
        <button type="button" className="text-link" onClick={ideas.refresh}>
          Try again
        </button>
      </p>
    );
  } else if (response && !batch && exhausted) {
    body = <p className="ideas-note">{budgetLine}</p>;
  } else if (batch?.status === "writing") {
    body = (
      <>
        <p className="ideas-note">Writing ideas… this can take up to a minute.</p>
        {/* Shapes only, and clipped rather than scrolled: there's nothing in it to reach. */}
        <ul className="ideas-row ideas-row-writing" aria-hidden="true">
          <PlaceholderCard />
          <PlaceholderCard />
          <PlaceholderCard />
        </ul>
      </>
    );
  } else if (batch?.status === "failed") {
    body = (
      <p className="ideas-note">
        {batch.failure ?? "Ideas couldn't be written right now"}.{" "}
        {!exhausted ? (
          <button
            type="button"
            className="text-link"
            disabled={!canWrite}
            aria-disabled={requesting || undefined}
            onClick={() => void requestBatch()}
          >
            Try again
          </button>
        ) : null}
      </p>
    );
  } else if (batch?.status === "ready") {
    body =
      shown.length === 0 ? (
        <p className="ideas-note">You passed on these ideas. Ones like them will come up less.</p>
      ) : (
        <>
          {response?.lastFailure ? <p className="ideas-note">New ideas couldn&apos;t be written right now.</p> : null}
          <ul ref={rowRef} className="ideas-row" aria-labelledby={headingId}>
            {shown.map((idea) =>
              idea.feedback?.kind === "notForMe" ? (
                <HiddenCard key={idea.id} idea={idea} canWrite={canWrite} onUndo={() => void undoHidden(idea.id)} />
              ) : (
                <IdeaCard
                  key={idea.id}
                  idea={idea}
                  marks={marks.get(idea.id)}
                  canWrite={canWrite}
                  plannedDay={plannedDays[idea.id]}
                  onAction={(action) => act(action, idea)}
                />
              ),
            )}
          </ul>
        </>
      );
  }

  return (
    <section ref={sectionRef} className="ideas" aria-labelledby={headingId}>
      <div className="ideas-head">
        <div className="ideas-head-text">
          <h4 ref={headingRef} id={headingId} tabIndex={-1}>
            Ideas for this week
          </h4>
          {response ? <p className="ideas-sub">{sub}</p> : null}
        </div>
        {action}
      </div>
      {notice ? (
        <p className="ideas-note" role="alert">
          {notice}
        </p>
      ) : null}
      {body}
      {batch?.status === "ready" && shown.length > 0 ? (
        <div className="ideas-foot">
          <p className="ideas-ai-line">{IDEAS_AI_LINE}</p>
          <RowPager row={row} />
        </div>
      ) : null}

      <Dialog
        open={detailsIdea !== null}
        onClose={() => setDetailsId(null)}
        returnFocus={() => focusCard(lastIdea.current)}
        eyebrow={detailsIdea?.kind === "new" ? "Meal idea · Something new" : "Meal idea"}
        title={detailsIdea?.title}
        description={
          detailsIdea
            ? `Dinner · ${cuisineLabel(detailsIdea.cuisine)} · ${formatMinutes(detailsIdea.totalMinutes)} · serves ${detailsIdea.servings}`
            : null
        }
      >
        {detailsIdea ? (
          <IdeaDetails
            idea={detailsIdea}
            marks={marks.get(detailsIdea.id)}
            dealsByItem={dealsByItem}
            canWrite={canWrite}
            plannedDay={plannedDays[detailsIdea.id]}
            onAction={(action) => act(action, detailsIdea)}
          />
        ) : null}
      </Dialog>

      <NotForMeDialog
        idea={notForMeIdea}
        canWrite={canWrite}
        onClose={() => setNotForMeId(null)}
        onDone={(choice) => (notForMeIdea ? notForMe(notForMeIdea.id, choice) : Promise.resolve(null))}
        returnFocus={() => focusCard(lastIdea.current)}
      />
    </section>
  );
}

/** The batch a screen shows, for its marks: the ready one, if any. */
export function readyBatch(ideas: MealIdeas): MealIdeaBatch | null {
  const batch = ideas.state.status === "ready" ? ideas.state.response.batch : null;
  return batch?.status === "ready" ? batch : null;
}
