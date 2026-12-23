import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LearnedTastesResponse } from "@todo-app/shared/learned-tastes";
import { emptyProfile } from "@todo-app/shared/profile";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import PreferencesView from "../src/components/PreferencesView";
import * as profileApi from "../src/lib/profileApi";
import * as tastesApi from "../src/lib/tastesApi";
import { goOffline, goOnline } from "./offline";

/** Preferences' "Meal ideas" (Phase 6 T9, as redesigned), on mocked routes. */

vi.mock("../src/lib/profileApi", () => ({ getProfile: vi.fn(), updateProfile: vi.fn() }));
vi.mock("../src/lib/tastesApi", () => ({
  getTastes: vi.fn(),
  forgetTaste: vi.fn(),
  unforgetTaste: vi.fn(),
  removeNeverSuggest: vi.fn(),
  addNeverSuggest: vi.fn(),
}));
const profiles = vi.mocked(profileApi);
const tastes = vi.mocked(tastesApi);

const NOTHING: LearnedTastesResponse = { likes: [], dislikes: [], neverSuggest: [] };

const LEARNED: LearnedTastesResponse = {
  likes: [
    { kind: "ingredient", key: "chicken thigh", label: "chicken thighs", text: "You often cook with chicken thighs" },
    { kind: "cuisine", key: "mexican", label: "Mexican", text: "Mexican dishes come up a lot" },
    { kind: "protein", key: "pork", label: "pork", text: "You often cook with pork" },
    { kind: "ingredient", key: "broccoli", label: "broccoli", text: "You often cook with broccoli" },
  ],
  dislikes: [
    { kind: "ingredient", key: "fennel", label: "fennel", text: "You've passed on fennel" },
    { kind: "cuisine", key: "japanese", label: "Japanese", text: "You've passed on Japanese dishes" },
    { kind: "ingredient", key: "eggplant", label: "eggplant", text: "You've passed on eggplant" },
  ],
  neverSuggest: [
    { kind: "ingredient", key: "cilantro", label: "cilantro", text: "Cilantro" },
    { kind: "cuisine", key: "thai", label: "Thai", text: "Thai dishes" },
  ],
};

const without = (list: LearnedTastesResponse[keyof LearnedTastesResponse], key: string) =>
  list.filter((entry) => entry.key !== key);

async function renderView({ llmEnabled = true, learned = LEARNED } = {}) {
  profiles.getProfile.mockResolvedValue(emptyProfile());
  tastes.getTastes.mockResolvedValue(learned);
  const onError = vi.fn();
  const user = userEvent.setup();
  render(
    <LiveAnnouncer>
      <PreferencesView
        onError={onError}
        krogerEnabled={false}
        krogerCartEnabled={false}
        llmEnabled={llmEnabled}
        krogerOptOut={null}
        onKrogerOptOutChange={vi.fn()}
      />
    </LiveAnnouncer>,
  );
  await screen.findByRole("heading", { name: "Product rules" });
  return { user, onError };
}

const section = () => screen.getByRole("region", { name: "Meal ideas" });
const chips = (name: string) =>
  within(within(section()).getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((item) => item.firstChild?.textContent);

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

beforeEach(() => {
  vi.clearAllMocks();
  goOnline();
});

describe("Meal ideas in Preferences", () => {
  it("isn't there while the model is off, and asks nothing", async () => {
    await renderView({ llmEnabled: false });
    expect(screen.queryByRole("region", { name: "Meal ideas" })).toBeNull();
    expect(tastes.getTastes).not.toHaveBeenCalled();
  });

  it("comes after Product rules", async () => {
    await renderView();
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    expect(headings.indexOf("Meal ideas")).toBe(headings.indexOf("Product rules") + 1);
  });

  it("says how it learns when it has learned nothing", async () => {
    await renderView({ learned: NOTHING });
    expect(
      await within(section()).findByText(
        "Nothing learned yet. Ideas get more like you as you plan meals and save or pass on ideas.",
      ),
    ).toBeVisible();
    expect(within(section()).queryByRole("list")).toBeNull();
  });

  it("shows each cluster's tastes as chips, cuisines then ingredients, a protein among the ingredients", async () => {
    await renderView();
    expect(await within(section()).findByRole("heading", { name: "More of" })).toBeVisible();
    expect(
      within(section()).getByText(
        "Learned from the meals you plan, the recipes you save, and what you say about ideas.",
      ),
    ).toBeVisible();

    expect(chips("More of: cuisines")).toEqual(["Mexican"]);
    expect(chips("More of: ingredients")).toEqual(["Chicken thighs", "Pork", "Broccoli"]);
    expect(chips("Less of: cuisines")).toEqual(["Japanese"]);
    expect(chips("Less of: ingredients")).toEqual(["Fennel", "Eggplant"]);
    expect(chips("Never: cuisines")).toEqual(["Thai"]);
    expect(chips("Never: ingredients")).toEqual(["Cilantro"]);
    expect(within(section()).getByText("Ideas leave these out entirely.")).toBeVisible();

    expect(within(section()).getByRole("button", { name: "Forget chicken thighs" })).toHaveTextContent("×");
    expect(within(section()).getByRole("button", { name: "Allow cilantro again" })).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Allow Thai dishes again" })).toBeVisible();
  });

  it("leaves out a cluster or a row with nothing in it", async () => {
    await renderView({ learned: { ...LEARNED, likes: LEARNED.likes.slice(0, 1), dislikes: [], neverSuggest: [] } });
    await within(section()).findByRole("heading", { name: "More of" });
    expect(within(section()).queryByRole("list", { name: "More of: cuisines" })).toBeNull();
    expect(within(section()).queryByRole("heading", { name: "Less of" })).toBeNull();
    expect(within(section()).queryByRole("heading", { name: "Never" })).toBeNull();
  });

  it("forgets a taste: the line under its cluster says so, and focus moves to the next chip as shown", async () => {
    const { user, onError } = await renderView();
    tastes.forgetTaste.mockResolvedValue({ ...LEARNED, dislikes: without(LEARNED.dislikes, "fennel") });

    await user.click(await screen.findByRole("button", { name: "Forget fennel" }));

    expect(tastes.forgetTaste).toHaveBeenCalledWith({ kind: "ingredient", key: "fennel" });
    await expectAnnounced("Chexter forgot fennel.");
    // Eggplant is next on screen (Japanese, a cuisine, is in the row above, though the route sends it first).
    expect(screen.getByRole("button", { name: "Forget eggplant" })).toHaveFocus();
    const lessOf = within(section()).getByRole("heading", { name: "Less of" }).parentElement!;
    expect(within(lessOf).getByText(/^Chexter forgot fennel\./)).toBeVisible();
    expect(onError).toHaveBeenLastCalledWith(null);
  });

  it("undoes a forget: the chip comes back and takes focus", async () => {
    const { user } = await renderView();
    tastes.forgetTaste.mockResolvedValue({ ...LEARNED, likes: without(LEARNED.likes, "chicken thigh") });
    tastes.unforgetTaste.mockResolvedValue(LEARNED);
    await user.click(await screen.findByRole("button", { name: "Forget chicken thighs" }));
    await expectAnnounced("Chexter forgot chicken thighs.");

    await user.click(within(section()).getByRole("button", { name: "Undo" }));

    expect(tastes.unforgetTaste).toHaveBeenCalledWith({ kind: "ingredient", key: "chicken thigh" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Forget chicken thighs" })).toHaveFocus());
    await expectAnnounced("Undone.");
    expect(within(section()).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("allows a never-suggested one again, and Undo puts it back", async () => {
    const { user } = await renderView();
    tastes.removeNeverSuggest.mockResolvedValue({ ...LEARNED, neverSuggest: without(LEARNED.neverSuggest, "thai") });
    tastes.addNeverSuggest.mockResolvedValue(LEARNED);

    await user.click(await screen.findByRole("button", { name: "Allow Thai dishes again" }));

    expect(tastes.removeNeverSuggest).toHaveBeenCalledWith({ kind: "cuisine", key: "thai" });
    await expectAnnounced("Thai dishes can be suggested again.");
    expect(screen.getByRole("button", { name: "Allow cilantro again" })).toHaveFocus();

    await user.click(within(section()).getByRole("button", { name: "Undo" }));
    expect(tastes.addNeverSuggest).toHaveBeenCalledWith({ kind: "cuisine", key: "thai" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Allow Thai dishes again" })).toHaveFocus());
  });

  it("keeps an emptied cluster's heading and line, with focus on Undo", async () => {
    const { user } = await renderView({ learned: { ...NOTHING, neverSuggest: LEARNED.neverSuggest.slice(0, 1) } });
    tastes.removeNeverSuggest.mockResolvedValue(NOTHING);

    await user.click(await screen.findByRole("button", { name: "Allow cilantro again" }));

    await waitFor(() => expect(within(section()).getByRole("button", { name: "Undo" })).toHaveFocus());
    expect(within(section()).getByRole("heading", { name: "Never" })).toBeVisible();
    expect(within(section()).getByText(/^Cilantro can be suggested again\./)).toBeVisible();
    expect(within(section()).queryByText(/^Nothing learned yet/)).toBeNull();
  });

  it("shows one change line: the next change replaces it", async () => {
    const { user } = await renderView();
    tastes.forgetTaste.mockResolvedValueOnce({ ...LEARNED, dislikes: without(LEARNED.dislikes, "fennel") });
    tastes.forgetTaste.mockResolvedValueOnce({
      ...LEARNED,
      likes: without(LEARNED.likes, "broccoli"),
      dislikes: without(LEARNED.dislikes, "fennel"),
    });

    await user.click(await screen.findByRole("button", { name: "Forget fennel" }));
    await expectAnnounced("Chexter forgot fennel.");
    await user.click(screen.getByRole("button", { name: "Forget broccoli" }));
    await expectAnnounced("Chexter forgot broccoli.");

    expect(within(section()).getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    const moreOf = within(section()).getByRole("heading", { name: "More of" }).parentElement!;
    expect(within(moreOf).getByText(/^Chexter forgot broccoli\./)).toBeVisible();
  });

  it("reports a change that fails, and keeps the chips", async () => {
    const { user, onError } = await renderView();
    tastes.forgetTaste.mockRejectedValue(new Error("Server is down"));

    await user.click(await screen.findByRole("button", { name: "Forget fennel" }));

    await waitFor(() => expect(onError).toHaveBeenCalledWith("Server is down"));
    expect(chips("Less of: ingredients")).toEqual(["Fennel", "Eggplant"]);
    expect(within(section()).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("runs two quick changes one after the other, showing the last answer", async () => {
    const { user } = await renderView();
    let answerFirst!: (value: LearnedTastesResponse) => void;
    tastes.forgetTaste.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    tastes.forgetTaste.mockResolvedValueOnce({ ...LEARNED, likes: [], dislikes: [] });

    await user.click(await screen.findByRole("button", { name: "Forget chicken thighs" }));
    await user.click(screen.getByRole("button", { name: "Forget fennel" }));
    // The second waits for the first.
    expect(tastes.forgetTaste).toHaveBeenCalledTimes(1);

    answerFirst({ ...LEARNED, likes: without(LEARNED.likes, "chicken thigh") });
    await waitFor(() => expect(tastes.forgetTaste).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(section()).queryByRole("list", { name: "More of: ingredients" })).toBeNull());
  });

  it("offline, shows what was last seen with every button off", async () => {
    await renderView();
    await screen.findByRole("button", { name: "Forget chicken thighs" });
    goOffline();
    for (const button of within(section()).getAllByRole("button")) {
      await waitFor(() => expect(button).toBeDisabled());
    }
    goOnline();
    await waitFor(() => expect(screen.getByRole("button", { name: "Forget chicken thighs" })).toBeEnabled());
  });

  it("says it couldn't load, and loads again on Try again or when the connection comes back", async () => {
    tastes.getTastes.mockRejectedValue(new Error("You're offline"));
    profiles.getProfile.mockResolvedValue(emptyProfile());
    const user = userEvent.setup();
    render(
      <LiveAnnouncer>
        <PreferencesView
          onError={vi.fn()}
          krogerEnabled={false}
          krogerCartEnabled={false}
          llmEnabled
          krogerOptOut={null}
          onKrogerOptOutChange={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    expect(await screen.findByText("Couldn't load what Chexter has learned.")).toBeVisible();

    await user.click(within(section()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(tastes.getTastes).toHaveBeenCalledTimes(2));

    tastes.getTastes.mockResolvedValue(LEARNED);
    goOffline();
    goOnline();
    expect(await screen.findByRole("button", { name: "Forget chicken thighs" })).toBeVisible();
  });
});
