import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import MealPlanningView from "../src/components/MealPlanningView";
import { AnnouncerContext } from "../src/hooks/useAnnouncer";
import { POLL_INTERVAL_MS } from "../src/hooks/useMealIdeas";
import { ApiError } from "../src/lib/api";
import { nextAllowedLabel } from "../src/lib/ideaFormat";
import * as mealIdeasApi from "../src/lib/mealIdeasApi";
import * as recipeDealsApi from "../src/lib/recipeDealsApi";
import type { MealIdea } from "@todo-app/shared/meal-ideas";
import {
  COD_IDEA,
  NEXT_WEEK,
  TACOS_IDEA,
  ZITI_IDEA,
  batch,
  ideaOnSale,
  ideasResponse,
  writing,
} from "./fixtures/mealIdeas";
import { CHICKEN, SCRAMBLE, TACOS, response } from "./fixtures/recipeDeals";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/recipeDealsApi", () => ({ getRecipeDeals: vi.fn() }));
vi.mock("../src/lib/mealIdeasApi", () => ({
  getMealIdeas: vi.fn(),
  requestMealIdeas: vi.fn(),
  sendIdeaFeedback: vi.fn(),
}));
const dealsApi = vi.mocked(recipeDealsApi);
const ideasApi = vi.mocked(mealIdeasApi);

type ViewProps = React.ComponentProps<typeof MealPlanningView>;

function props(overrides: Partial<ViewProps> = {}): ViewProps {
  return {
    weekOf: "2026-12-14",
    entries: [],
    recipes: [CHICKEN, SCRAMBLE, TACOS],
    buckets: [],
    onWeekOfChange: vi.fn(),
    onCreateRecipe: vi.fn().mockResolvedValue({ ...CHICKEN, id: "r-new", name: TACOS_IDEA.title }),
    onUpdateRecipe: vi.fn().mockResolvedValue(CHICKEN),
    onDeleteRecipe: vi.fn().mockResolvedValue(undefined),
    onAddEntry: vi.fn().mockResolvedValue(true),
    onUpdateEntry: vi.fn().mockResolvedValue(undefined),
    onDeleteEntry: vi.fn().mockResolvedValue(undefined),
    onGenerate: vi.fn().mockResolvedValue(undefined),
    onNavigateToGroceries: vi.fn(),
    krogerEnabled: true,
    onOpenPreferences: vi.fn(),
    ideasEnabled: true,
    ...overrides,
  };
}

function renderView(overrides: Partial<ViewProps> = {}, advanceTimers?: (ms: number) => void) {
  const initial = props(overrides);
  const user = userEvent.setup(advanceTimers ? { advanceTimers } : {});
  const result = render(
    <LiveAnnouncer>
      <MealPlanningView {...initial} />
    </LiveAnnouncer>,
  );
  return { user, props: initial, unmount: result.unmount };
}

const DEALS = response({
  ideas: [
    ideaOnSale(TACOS_IDEA, [
      [0, "chicken thighs"],
      [1, "onion"],
    ]),
    // Marks for another batch's idea: not shown.
    ideaOnSale(ZITI_IDEA, [[0, "chicken thighs"]], "2026-12-08T01:00:00.000Z"),
  ],
});

/** A name matched whole: a card's other buttons have its title in theirs. */
function exactly(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
}

function row() {
  return screen.getByRole("region", { name: "Ideas for this week" });
}

function ideaCard(title: string) {
  const heading = within(row()).getByRole("heading", { name: title });
  return heading.closest("li")!;
}

function announcer() {
  return screen.getByTestId("announcer");
}

async function expectAnnounced(text: string) {
  await waitFor(() => expect(announcer()).toHaveTextContent(text));
}

beforeEach(() => {
  dealsApi.getRecipeDeals.mockReset();
  dealsApi.getRecipeDeals.mockResolvedValue(DEALS);
  ideasApi.getMealIdeas.mockReset();
  ideasApi.getMealIdeas.mockResolvedValue(ideasResponse());
  ideasApi.requestMealIdeas.mockReset();
  ideasApi.sendIdeaFeedback.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  goOnline();
});

describe("Ideas for this week", () => {
  it("isn't shown, and asks nothing, while the model is off", async () => {
    renderView({ ideasEnabled: false });
    await screen.findByRole("region", { name: "Good this week" });
    expect(screen.queryByRole("region", { name: "Ideas for this week" })).not.toBeInTheDocument();
    expect(ideasApi.getMealIdeas).not.toHaveBeenCalled();
  });

  it("offers Suggest meals with no batch, built around sales with a store and around tastes without", async () => {
    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ batch: null }));
    const { unmount } = renderView();
    expect(await within(row()).findByRole("button", { name: "Suggest meals" })).toBeInTheDocument();
    expect(row()).toHaveTextContent("Three dinner ideas built around this week's sales and what you like");
    unmount();

    dealsApi.getRecipeDeals.mockRejectedValue(new ApiError(409, "Choose a store"));
    renderView();
    await screen.findByRole("button", { name: "Choose your Kroger store in Preferences" });
    expect(row()).toHaveTextContent("Three dinner ideas built around what you like");
  });

  it("shows the cards: marks by idea and batch, Something new, the why and familiarity", async () => {
    renderView();
    const tacos = await waitFor(() => ideaCard(TACOS_IDEA.title));
    await waitFor(() => expect(within(tacos).getByText("2 on sale")).toBeInTheDocument());
    expect(tacos).toHaveTextContent("Mexican · 35 min");
    expect(tacos).toHaveTextContent("Built on chicken thighs, which you buy");
    expect(tacos).toHaveTextContent("You buy 2 of these ingredients");
    // Its marks are for an older batch: none; and none bought, no familiarity.
    expect(within(ideaCard(ZITI_IDEA.title)).queryByText(/on sale/)).not.toBeInTheDocument();
    expect(ideaCard(ZITI_IDEA.title)).not.toHaveTextContent("You buy");
    expect(within(ideaCard(COD_IDEA.title)).getByText("Something new")).toBeInTheDocument();
    expect(row()).toHaveTextContent("Ideas are written by AI. Check the ingredients for allergies.");
    expect(within(row()).getByRole("button", { name: "New ideas" })).toHaveAccessibleDescription("2 more this week");
  });

  it('says "1 more this week", and with none left New ideas is aria-disabled until the week turns', async () => {
    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ batch: batch({ refreshesLeft: 1 }) }));
    const { unmount } = renderView();
    expect(await within(row()).findByRole("button", { name: "New ideas" })).toHaveAccessibleDescription(
      "1 more this week",
    );
    unmount();

    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({ batch: batch({ refreshesLeft: 0, nextAllowedAt: NEXT_WEEK }) }),
    );
    const { user } = renderView();
    const newIdeas = await within(row()).findByRole("button", { name: "New ideas" });
    expect(newIdeas).toHaveAttribute("aria-disabled", "true");
    expect(newIdeas).not.toBeDisabled();
    // The reset in the user's own time: Monday 00:00 UTC.
    expect(newIdeas).toHaveAccessibleDescription(nextAllowedLabel(NEXT_WEEK));
    expect(nextAllowedLabel(NEXT_WEEK, "America/New_York")).toBe("New ideas from Sunday, 7 PM");
    expect(nextAllowedLabel(NEXT_WEEK, "Asia/Kolkata")).toBe("New ideas from Monday, 5:30 AM");
    await user.click(newIdeas);
    expect(ideasApi.requestMealIdeas).not.toHaveBeenCalled();
  });

  it("writes a batch: placeholders, polling every 2 seconds, then the cards and the ideas' marks", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ideasApi.getMealIdeas.mockResolvedValueOnce(ideasResponse({ batch: null }));
    ideasApi.requestMealIdeas.mockResolvedValue(writing());
    const { user } = renderView({}, (ms) => vi.advanceTimersByTime(ms));

    await user.click(await within(row()).findByRole("button", { name: "Suggest meals" }));
    expect(row()).toHaveTextContent("Writing ideas… this can take up to a minute.");
    expect(within(row()).getByRole("heading", { name: "Ideas for this week" })).toHaveFocus();
    await expectAnnounced("Writing ideas… this can take up to a minute.");
    expect(dealsApi.getRecipeDeals).toHaveBeenCalledTimes(1);

    // Still writing at the first poll, ready at the second.
    ideasApi.getMealIdeas.mockResolvedValueOnce(ideasResponse({ batch: writing() }));
    ideasApi.getMealIdeas.mockResolvedValueOnce(ideasResponse({ batch: batch({ id: "b2", refreshesLeft: 2 }) }));
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(2);
    expect(row()).toHaveTextContent("Writing ideas…");
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    await expectAnnounced("3 dinner ideas are ready.");
    // Asked again for the new batch's marks.
    await waitFor(() => expect(dealsApi.getRecipeDeals).toHaveBeenCalledTimes(2));

    // Ready: no more polls.
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(3);
  });

  it("stops polling when the screen closes, and takes it up when it opens again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ batch: writing() }));
    const { unmount } = renderView();
    await waitFor(() => expect(row()).toHaveTextContent("Writing ideas…"));
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(1);

    renderView();
    await waitFor(() => expect(row()).toHaveTextContent("Writing ideas…"));
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(3);
  });

  it("says why a batch failed, with Try again; a failed refresh keeps the earlier cards", async () => {
    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({ batch: batch({ status: "failed", ideas: [], failure: "Ideas couldn't be written right now" }) }),
    );
    ideasApi.requestMealIdeas.mockResolvedValue(writing());
    const { user, unmount } = renderView();
    await waitFor(() => expect(row()).toHaveTextContent("Ideas couldn't be written right now."));
    await user.click(within(row()).getByRole("button", { name: "Try again" }));
    expect(ideasApi.requestMealIdeas).toHaveBeenCalledTimes(1);
    unmount();

    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ lastFailure: "Ideas couldn't be written right now" }));
    renderView();
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    expect(row()).toHaveTextContent("New ideas couldn't be written right now.");
  });

  it("says when the month's budget is spent: no button, and the message in its place beside a batch", async () => {
    const budget = { exhausted: true, resetsOn: "2027-01-01" };
    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ batch: null, budget }));
    const { unmount } = renderView();
    await waitFor(() =>
      expect(row()).toHaveTextContent("This month's meal ideas are used up. They come back on January 1."),
    );
    expect(within(row()).queryByRole("button")).not.toBeInTheDocument();
    unmount();

    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ budget }));
    renderView();
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    expect(row()).toHaveTextContent("This month's meal ideas are used up.");
    expect(within(row()).queryByRole("button", { name: "New ideas" })).not.toBeInTheDocument();
  });

  it("says why New ideas was refused, and shows the server's answer again", async () => {
    ideasApi.requestMealIdeas.mockRejectedValue(new ApiError(429, "You've had this week's new ideas. More on Monday."));
    const { user } = renderView();
    await user.click(await within(row()).findByRole("button", { name: "New ideas" }));
    expect(await within(row()).findByRole("alert")).toHaveTextContent("You've had this week's new ideas.");
    await waitFor(() => expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(2));
  });

  it("More like this, and its Undo", async () => {
    ideasApi.sendIdeaFeedback.mockImplementation((_batchId, ideaId, input) =>
      Promise.resolve({
        ...TACOS_IDEA,
        id: ideaId,
        feedback: input.kind ? { kind: input.kind, reason: null, trait: null, at: "2026-12-15T15:00:00.000Z" } : null,
      }),
    );
    const { user } = renderView();
    await user.click(await within(row()).findByRole("button", { name: `More like this: ${TACOS_IDEA.title}` }));
    expect(ideasApi.sendIdeaFeedback).toHaveBeenLastCalledWith("b1", "i1", { kind: "moreLikeThis" });
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toHaveTextContent("More like this next time."));
    await expectAnnounced("More like this next time.");

    await user.click(within(ideaCard(TACOS_IDEA.title)).getByRole("button", { name: "Undo" }));
    expect(ideasApi.sendIdeaFeedback).toHaveBeenLastCalledWith("b1", "i1", { kind: null });
    await waitFor(() =>
      expect(within(ideaCard(TACOS_IDEA.title)).getByRole("button", { name: /^Not for me/ })).toBeInTheDocument(),
    );
  });

  it("Not for me: the idea's main ingredients, never, the card hidden with Undo for the visit", async () => {
    ideasApi.sendIdeaFeedback.mockImplementation((_batchId, _ideaId, input) =>
      Promise.resolve({
        ...TACOS_IDEA,
        feedback:
          input.kind === "notForMe"
            ? { kind: "notForMe", reason: input.reason, trait: input.trait ?? null, at: "2026-12-15T15:00:00.000Z" }
            : null,
      }),
    );
    const { user } = renderView();
    await user.click(await within(row()).findByRole("button", { name: `Not for me: ${TACOS_IDEA.title}` }));
    const dialog = screen.getByRole("dialog", { name: "What's not for you?" });
    expect(dialog).toHaveAccessibleDescription(TACOS_IDEA.title);

    // Done with nothing chosen says so, in the dialog.
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(within(dialog).getByRole("status")).toHaveTextContent("Choose what isn't for you.");

    await user.click(within(dialog).getByRole("radio", { name: "An ingredient" }));
    const which = within(dialog).getByRole("group", { name: "Which one?" });
    expect(
      within(which)
        .getAllByRole("radio")
        .map((radio) => radio.closest("label")!.textContent),
    ).toEqual(["Chicken thighs", "Onion"]);
    await user.click(within(which).getByRole("radio", { name: "Chicken thighs" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Never suggest chicken thighs again" }));
    await user.click(within(dialog).getByRole("button", { name: "Done" }));

    expect(ideasApi.sendIdeaFeedback).toHaveBeenLastCalledWith("b1", "i1", {
      kind: "notForMe",
      reason: "ingredient",
      trait: "chicken thigh",
      never: true,
    });
    await waitFor(() => expect(dialog).not.toBeVisible());
    const undo = within(row()).getByRole("button", { name: `Undo, show ${TACOS_IDEA.title} again` });
    expect(row()).toHaveTextContent(`Hidden: ${TACOS_IDEA.title}`);
    await expectAnnounced("Hidden, and it won't be suggested again. Ideas like it will come up less.");

    await user.click(undo);
    expect(ideasApi.sendIdeaFeedback).toHaveBeenLastCalledWith("b1", "i1", { kind: null });
    await waitFor(() => expect(within(row()).getByRole("heading", { name: TACOS_IDEA.title })).toBeInTheDocument());
  });

  it("leaves out ideas passed on before, and says so when every one was", async () => {
    const passed = { kind: "notForMe" as const, reason: "other", trait: null, at: "2026-12-15T15:00:00.000Z" };
    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({ batch: batch({ ideas: [{ ...TACOS_IDEA, feedback: passed }, ZITI_IDEA, COD_IDEA] }) }),
    );
    const { unmount } = renderView();
    await waitFor(() => expect(ideaCard(ZITI_IDEA.title)).toBeInTheDocument());
    expect(within(row()).queryByRole("heading", { name: TACOS_IDEA.title })).not.toBeInTheDocument();
    unmount();

    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({
        batch: batch({ ideas: [TACOS_IDEA, ZITI_IDEA].map((each) => ({ ...each, feedback: passed })) }),
      }),
    );
    renderView();
    await waitFor(() =>
      expect(row()).toHaveTextContent("You passed on these ideas. Ones like them will come up less."),
    );
    expect(within(row()).getByRole("button", { name: "New ideas" })).toBeInTheDocument();
  });

  it("opens the details: the description, the marked lines with their deals, the steps and the actions", async () => {
    const { user } = renderView();
    await waitFor(() => expect(within(ideaCard(TACOS_IDEA.title)).getByText("2 on sale")).toBeInTheDocument());
    await user.click(within(row()).getByRole("button", { name: exactly(TACOS_IDEA.title) }));
    const dialog = screen.getByRole("dialog", { name: TACOS_IDEA.title });
    expect(dialog).toHaveAccessibleDescription("Dinner · Mexican · 35 min · serves 4");
    expect(dialog).toHaveTextContent("Smoky Chicken Thigh Tacos, cooked simply.");
    expect(within(dialog).getAllByText("On sale")).toHaveLength(2);
    expect(within(dialog).getByRole("button", { name: /deals? for Chicken thighs$/ })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Sear.");
    expect(within(dialog).getByRole("button", { name: "Save as a recipe" })).toBeInTheDocument();
  });

  it("Save opens the editor filled from the idea, sends fromIdea, and plans the chosen day", async () => {
    const { user, props: p } = renderView();
    await user.click(await within(row()).findByRole("button", { name: `Save ${TACOS_IDEA.title}` }));
    const editor = screen.getByRole("dialog", { name: "Save idea as a recipe" });
    expect(within(editor).getByRole("textbox", { name: "Recipe name" })).toHaveValue(TACOS_IDEA.title);
    expect(within(editor).getByRole("textbox", { name: "Ingredient 1 name" })).toHaveValue("Chicken thighs");
    expect(within(editor).getByRole("combobox", { name: "Type" })).toHaveValue("dinner");
    expect(within(editor).getByRole("combobox", { name: "Cuisine" })).toHaveValue("mexican");
    const plan = within(editor).getByRole("combobox", { name: "Also plan it for" });
    expect(plan).toHaveValue("");
    expect(
      within(plan)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toContain("Wednesday, Dec 16");
    await user.selectOptions(plan, "wednesday");
    // Asked again once saved: the idea now records its recipe.
    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({ batch: batch({ ideas: [{ ...TACOS_IDEA, savedRecipeId: "r-new" }, ZITI_IDEA, COD_IDEA] }) }),
    );
    await user.click(within(editor).getByRole("button", { name: "Save recipe" }));

    expect(p.onCreateRecipe).toHaveBeenCalledWith(
      expect.objectContaining({
        name: TACOS_IDEA.title,
        slot: "dinner",
        cuisine: "mexican",
        fromIdea: { batchId: "b1", ideaId: "i1" },
      }),
    );
    await waitFor(() =>
      expect(p.onAddEntry).toHaveBeenCalledWith({
        recipeId: "r-new",
        dayOfWeek: "wednesday",
        slot: "dinner",
        servingsPlanned: 4,
      }),
    );
    await waitFor(() => expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toHaveTextContent("Saved · planned for Wednesday"));
    expect(within(ideaCard(TACOS_IDEA.title)).getByRole("button", { name: "Open recipe" })).toBeInTheDocument();
  });

  it("Save without a day plans nothing", async () => {
    const { user, props: p } = renderView();
    await user.click(await within(row()).findByRole("button", { name: `Save ${TACOS_IDEA.title}` }));
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    await waitFor(() => expect(p.onCreateRecipe).toHaveBeenCalled());
    expect(p.onAddEntry).not.toHaveBeenCalled();
  });

  it("says nothing is planned when adding the meal failed", async () => {
    const { user, props: p } = renderView({ onAddEntry: vi.fn().mockResolvedValue(false) });
    await user.click(await within(row()).findByRole("button", { name: `Save ${TACOS_IDEA.title}` }));
    const editor = screen.getByRole("dialog", { name: "Save idea as a recipe" });
    await user.selectOptions(within(editor).getByRole("combobox", { name: "Also plan it for" }), "wednesday");
    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({ batch: batch({ ideas: [{ ...TACOS_IDEA, savedRecipeId: "r-new" }, ZITI_IDEA, COD_IDEA] }) }),
    );
    await user.click(within(editor).getByRole("button", { name: "Save recipe" }));

    await waitFor(() => expect(p.onAddEntry).toHaveBeenCalled());
    await waitFor(() =>
      expect(within(ideaCard(TACOS_IDEA.title)).getByRole("button", { name: "Open recipe" })).toBeInTheDocument(),
    );
    expect(ideaCard(TACOS_IDEA.title)).not.toHaveTextContent("planned for");
  });

  it("saves an idea whose cuisine this build doesn't know without one, so the server asks the model", async () => {
    const unknown = { ...TACOS_IDEA, cuisine: "martian" as MealIdea["cuisine"] };
    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ batch: batch({ ideas: [unknown, ZITI_IDEA, COD_IDEA] }) }));
    const { user, props: p } = renderView();
    await user.click(await within(row()).findByRole("button", { name: `Save ${TACOS_IDEA.title}` }));
    const editor = screen.getByRole("dialog", { name: "Save idea as a recipe" });
    expect(within(editor).getByRole("combobox", { name: "Cuisine" })).toHaveValue("");
    await user.click(within(editor).getByRole("button", { name: "Save recipe" }));

    await waitFor(() => expect(p.onCreateRecipe).toHaveBeenCalled());
    const sent = vi.mocked(p.onCreateRecipe).mock.calls[0][0];
    expect(sent).toMatchObject({ fromIdea: { batchId: "b1", ideaId: "i1" } });
    expect(sent).not.toHaveProperty("cuisine");
  });

  it("gives no card focus for an idea already saved when the screen opens", async () => {
    ideasApi.getMealIdeas.mockResolvedValue(
      ideasResponse({ batch: batch({ ideas: [ZITI_IDEA, { ...TACOS_IDEA, savedRecipeId: "r1" }, COD_IDEA] }) }),
    );
    renderView();
    await waitFor(() =>
      expect(within(ideaCard(TACOS_IDEA.title)).getByRole("button", { name: "Open recipe" })).toBeInTheDocument(),
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("Not for me while the idea's last feedback is still being sent says so, and stays open", async () => {
    ideasApi.sendIdeaFeedback.mockReturnValue(new Promise(() => {}));
    const { user } = renderView();
    await user.click(await within(row()).findByRole("button", { name: `More like this: ${TACOS_IDEA.title}` }));
    await user.click(
      within(ideaCard(TACOS_IDEA.title)).getByRole("button", { name: `Not for me: ${TACOS_IDEA.title}` }),
    );
    const dialog = screen.getByRole("dialog", { name: "What's not for you?" });
    await user.click(within(dialog).getByRole("radio", { name: "Takes too long" }));
    await user.click(within(dialog).getByRole("button", { name: "Done" }));

    expect(within(dialog).getByRole("status")).toHaveTextContent("Still saving your last change to this idea.");
    expect(ideasApi.sendIdeaFeedback).toHaveBeenCalledTimes(1);
    expect(dialog).toBeVisible();
  });

  it("opened offline, shows the batch the service worker kept", async () => {
    goOffline();
    renderView();
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    expect(ideasApi.getMealIdeas).toHaveBeenCalledTimes(1);
  });

  it("offline, shows the last batch read-only: every write disabled, the details still open", async () => {
    const { user } = renderView();
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    goOffline();
    const card = ideaCard(TACOS_IDEA.title);
    expect(within(card).getByRole("button", { name: `Save ${TACOS_IDEA.title}` })).toBeDisabled();
    expect(within(card).getByRole("button", { name: /^More like this/ })).toBeDisabled();
    expect(within(card).getByRole("button", { name: /^Not for me/ })).toBeDisabled();
    expect(within(row()).getByRole("button", { name: "New ideas" })).toBeDisabled();
    await user.click(within(card).getByRole("button", { name: exactly(TACOS_IDEA.title) }));
    const dialog = screen.getByRole("dialog", { name: TACOS_IDEA.title });
    expect(within(dialog).getByRole("button", { name: "Save as a recipe" })).toBeDisabled();
  });

  it("announces a batch's writing, and its ending, once each", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const announce = vi.fn();
    ideasApi.getMealIdeas.mockResolvedValueOnce(ideasResponse({ batch: writing() }));
    ideasApi.getMealIdeas.mockResolvedValueOnce(ideasResponse({ batch: writing() }));
    ideasApi.getMealIdeas.mockResolvedValue(ideasResponse({ batch: batch({ id: "b2" }) }));
    render(
      <AnnouncerContext value={{ announce, clear: vi.fn() }}>
        <MealPlanningView {...props()} />
      </AnnouncerContext>,
    );
    await waitFor(() => expect(row()).toHaveTextContent("Writing ideas…"));
    for (let poll = 0; poll < 3; poll++) await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    const said = (text: string) => announce.mock.calls.filter(([value]) => value === text).length;
    expect(said("Writing ideas… this can take up to a minute.")).toBe(1);
    expect(said("3 dinner ideas are ready.")).toBe(1);
  });

  it("announces nothing for a batch already written when the screen opens", async () => {
    const announce = vi.fn();
    render(
      <AnnouncerContext value={{ announce, clear: vi.fn() }}>
        <MealPlanningView {...props()} />
      </AnnouncerContext>,
    );
    await waitFor(() => expect(ideaCard(TACOS_IDEA.title)).toBeInTheDocument());
    expect(announce.mock.calls.map(([text]) => text as string).filter((text) => /idea/i.test(text))).toEqual([]);
  });
});
