import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  NO_TIMEZONE_REASON,
  type KrogerStore,
  type KrogerStoreChoice,
  type SavedKrogerStoreResponse,
} from "@todo-app/shared/kroger";
import { emptyProfile, type Profile } from "@todo-app/shared/profile";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import PreferencesView from "../src/components/PreferencesView";
import { ApiError } from "../src/lib/api";
import * as krogerApi from "../src/lib/krogerApi";
import * as profileApi from "../src/lib/profileApi";
import { expectEveryFieldNamed } from "./fields";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/profileApi", () => ({ getProfile: vi.fn(), updateProfile: vi.fn() }));
vi.mock("../src/lib/krogerApi", () => ({
  findStores: vi.fn(),
  getStore: vi.fn(),
  setStore: vi.fn(),
  removeStore: vi.fn(),
}));
const profiles = vi.mocked(profileApi);
const kroger = vi.mocked(krogerApi);

/** Invented stores, shaped as the API sends them. */
function choice(locationId: string, name: string, fields: Partial<KrogerStoreChoice> = {}): KrogerStoreChoice {
  return {
    locationId,
    chain: "EXAMPLE",
    name,
    address: { addressLine1: `${Number(locationId)}00 Example St`, city: "Exampleton", state: "OH", zipCode: "00001" },
    timezone: "America/New_York",
    pickup: true,
    selectable: true,
    reason: null,
    ...fields,
  };
}

const EXAMPLETON = choice("00000001", "Example Market Exampleton");
const SAMPLEVILLE = choice("00000002", "Example Market Sampleville", { pickup: false });
const TESTBURG = choice("00000003", "Example Market Testburg", {
  timezone: null,
  selectable: false,
  reason: NO_TIMEZONE_REASON,
});
const LONG_NAME = "Example Market Marketplace Fuel Center and Pharmacy at Exampleton Crossing Shopping Center";

function storeOf({ selectable: _selectable, reason: _reason, ...store }: KrogerStoreChoice): KrogerStore {
  return store;
}

/** `GET /api/kroger/store`'s reply with this store saved, as Kroger lists it. */
function saved(store: KrogerStoreChoice | KrogerStore): SavedKrogerStoreResponse {
  const { selectable: _selectable, reason: _reason, ...shown } = store as KrogerStoreChoice;
  return { locationId: store.locationId, store: shown };
}

/**
 * Preferences as App renders it: the Kroger choice is App's (useKrogerChoice),
 * stood in for here by state that `saveOptOut` (resolving to whether it saved)
 * changes when it saves.
 */
function WithChoice({
  enabled,
  initialOptOut,
  saveOptOut,
  late,
  onError,
}: {
  enabled: boolean;
  initialOptOut: boolean | null;
  saveOptOut: (optOut: boolean) => Promise<boolean>;
  /** The choice renders only after the save's promise resolves, as App's state can in a browser. */
  late: boolean;
  onError: (message: string | null) => void;
}) {
  const [optOut, setOptOut] = useState(initialOptOut);
  return (
    <PreferencesView
      onError={onError}
      krogerEnabled={enabled}
      krogerCartEnabled={false}
      llmEnabled={false}
      krogerOptOut={optOut}
      onKrogerOptOutChange={async (next) => {
        const saved = await saveOptOut(next);
        if (saved && late) setTimeout(() => setOptOut(next), 0);
        else if (saved) setOptOut(next);
        return saved;
      }}
    />
  );
}

async function renderView({
  locationId = null as string | null,
  krogerEnabled = true,
  optOut = false,
  saveOptOut = vi.fn<(optOut: boolean) => Promise<boolean>>(() => Promise.resolve(true)),
  late = false,
} = {}) {
  const profile: Profile = { ...emptyProfile(), krogerLocationId: locationId };
  profiles.getProfile.mockResolvedValue(profile);
  const onError = vi.fn();
  const user = userEvent.setup();
  const view = (enabled: boolean) => (
    <LiveAnnouncer>
      <WithChoice enabled={enabled} initialOptOut={optOut} saveOptOut={saveOptOut} late={late} onError={onError} />
    </LiveAnnouncer>
  );
  const { rerender } = render(view(krogerEnabled));
  await screen.findByRole("heading", { name: "Shopping defaults" });
  return { user, onError, saveOptOut, setKrogerEnabled: (enabled: boolean) => rerender(view(enabled)) };
}

function section() {
  return screen.getByRole("region", { name: "Your Kroger store" });
}

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

async function openAndSearch(user: ReturnType<typeof userEvent.setup>, zip = "00001") {
  await user.click(within(section()).getByRole("button", { name: /Choose a store|Change store/ }));
  const dialog = screen.getByRole("dialog", { name: "Choose your Kroger store" });
  await user.type(within(dialog).getByRole("textbox", { name: "ZIP code" }), zip);
  await user.click(within(dialog).getByRole("button", { name: "Search" }));
  return dialog;
}

beforeEach(() => {
  // Resets implementations too, so no test inherits another's replies.
  vi.resetAllMocks();
  kroger.findStores.mockResolvedValue([EXAMPLETON, SAMPLEVILLE, TESTBURG]);
});

describe("the store section", () => {
  it("isn't there when the server has Kroger off", async () => {
    await renderView({ krogerEnabled: false });
    expect(screen.queryByRole("region", { name: "Your Kroger store" })).not.toBeInTheDocument();
    expect(kroger.getStore).not.toHaveBeenCalled();
  });

  it("comes first, and with no store asks to choose one without a lookup", async () => {
    await renderView();
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    expect(headings[0]).toBe("Your Kroger store");
    expect(within(section()).getByText("Choose the Kroger store you shop at to see its sales.")).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Choose a store" })).toBeEnabled();
    expect(within(section()).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    expect(kroger.getStore).not.toHaveBeenCalled();
  });

  it("shows the saved store's name and address as Kroger returns them, in full", async () => {
    let answer: (reply: SavedKrogerStoreResponse) => void = () => {};
    kroger.getStore.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await renderView({ locationId: SAMPLEVILLE.locationId });
    expect(within(section()).getByText("Loading your store…")).toBeVisible();
    expect(section()).toHaveAttribute("aria-busy", "true");
    answer(saved({ ...storeOf(SAMPLEVILLE), name: LONG_NAME }));
    expect(await within(section()).findByText(LONG_NAME)).toBeVisible();
    expect(within(section()).getByText("200 Example St", { exact: false })).toBeVisible();
    expect(within(section()).getByText("Exampleton, OH 00001", { exact: false })).toBeVisible();
    expect(within(section()).getByText("No pickup at this store")).toBeVisible();
    expect(within(section()).getByText("Meal planning checks this store's sales for your recipes.")).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Change store" })).toBeEnabled();
    expect(within(section()).getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  it("asks to choose again when Kroger no longer lists the store", async () => {
    kroger.getStore.mockResolvedValue({ locationId: EXAMPLETON.locationId, store: null });
    await renderView({ locationId: EXAMPLETON.locationId });
    expect(await within(section()).findByText(/Kroger no longer lists the store you chose/)).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Choose a store" })).toBeEnabled();
    expect(within(section()).getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  it("asks to choose a store, not again, when the server has none saved now", async () => {
    // Removed on another device, say, after this profile was loaded.
    kroger.getStore.mockResolvedValue({ locationId: null, store: null });
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    expect(await within(section()).findByText("Choose the Kroger store you shop at to see its sales.")).toBeVisible();
    expect(within(section()).queryByText(/no longer lists/)).not.toBeInTheDocument();
    expect(within(section()).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();

    // The store it had is choosable again.
    const dialog = await openAndSearch(user);
    expect(await within(dialog).findByRole("button", { name: `Use this store ${EXAMPLETON.name}` })).toBeEnabled();
    expect(within(dialog).queryByText("Your store")).not.toBeInTheDocument();
  });

  it("shows the server's store, and marks it in the picker, when the profile here is out of date", async () => {
    kroger.getStore.mockResolvedValue(saved(SAMPLEVILLE));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    expect(await within(section()).findByText(SAMPLEVILLE.name)).toBeVisible();
    expect(kroger.getStore).toHaveBeenCalledTimes(1);

    const dialog = await openAndSearch(user);
    const results = await within(dialog).findByRole("region", { name: "Stores near 00001" });
    const [exampleton, sampleville] = within(results).getAllByRole("listitem");
    expect(within(sampleville).getByText("Your store")).toBeVisible();
    expect(within(sampleville).queryByRole("button")).not.toBeInTheDocument();
    expect(within(exampleton).getByRole("button", { name: `Use this store ${EXAMPLETON.name}` })).toBeEnabled();
  });

  it("keeps a store saved while a Shopping defaults save was in flight", async () => {
    let finishPatch: (profile: Profile) => void = () => {};
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    kroger.setStore.mockResolvedValue(storeOf(SAMPLEVILLE));
    profiles.updateProfile.mockReturnValue(new Promise((resolve) => (finishPatch = resolve)));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(EXAMPLETON.name);

    const defaults = screen.getByRole("region", { name: "Shopping defaults" });
    await user.click(within(defaults).getByRole("button", { name: "Save" }));
    const dialog = await openAndSearch(user);
    await user.click(await within(dialog).findByRole("button", { name: `Use this store ${SAMPLEVILLE.name}` }));
    await expectAnnounced(`Your store is now ${SAMPLEVILLE.name}`);

    // The PATCH answers with the profile as it was when it was sent.
    finishPatch({ ...emptyProfile(), krogerLocationId: EXAMPLETON.locationId });
    await expectAnnounced("Preferences saved");
    expect(within(section()).getByText(SAMPLEVILLE.name)).toBeVisible();
    expect(section()).not.toHaveAttribute("aria-busy");
    expect(kroger.getStore).toHaveBeenCalledTimes(1);
  });

  it("says when the lookup failed, and tries again", async () => {
    kroger.getStore.mockRejectedValueOnce(new ApiError(503, "Kroger isn't answering right now; try again later"));
    kroger.getStore.mockResolvedValueOnce(saved(EXAMPLETON));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    expect(
      await within(section()).findByText(/Your store's details couldn't load\. Kroger isn't answering right now/),
    ).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Change store" })).toBeEnabled();
    await user.click(within(section()).getByRole("button", { name: "Try again" }));
    // Try again goes while the lookup runs; focus moves to a button that stays.
    expect(within(section()).getByRole("button", { name: "Change store" })).toHaveFocus();
    expect(await within(section()).findByText(EXAMPLETON.name)).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Change store" })).toHaveFocus();
    expect(kroger.getStore).toHaveBeenCalledTimes(2);
  });

  it("offline, says details need a connection, makes no lookup, and looks it up back online", async () => {
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    goOffline();
    await renderView({ locationId: EXAMPLETON.locationId });
    expect(within(section()).getByText("Store details need a connection.")).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Change store" })).toBeDisabled();
    expect(within(section()).getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(kroger.getStore).not.toHaveBeenCalled();

    goOnline();
    expect(await within(section()).findByText(EXAMPLETON.name)).toBeVisible();
    expect(kroger.getStore).toHaveBeenCalledTimes(1);
  });

  it("removes the store, announces it, and puts focus on Choose a store", async () => {
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    kroger.removeStore.mockResolvedValue();
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(EXAMPLETON.name);
    await user.click(within(section()).getByRole("button", { name: "Remove" }));
    await expectAnnounced("Store removed");
    expect(within(section()).getByRole("button", { name: "Choose a store" })).toHaveFocus();
    expect(within(section()).queryByText(EXAMPLETON.name)).not.toBeInTheDocument();
    expect(kroger.removeStore).toHaveBeenCalledTimes(1);
  });

  it("keeps Change store off while a removal runs", async () => {
    let finish: () => void = () => {};
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    kroger.removeStore.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(EXAMPLETON.name);
    await user.click(within(section()).getByRole("button", { name: "Remove" }));
    expect(within(section()).getByRole("button", { name: "Change store" })).toBeDisabled();
    finish();
    await expectAnnounced("Store removed");
    expect(within(section()).getByRole("button", { name: "Choose a store" })).toBeEnabled();
  });

  it("shows a store saved while a reconnect's lookup of the old one failed in the same tick", async () => {
    let finish: (store: KrogerStore) => void = () => {};
    let fail: (error: unknown) => void = () => {};
    kroger.getStore.mockRejectedValueOnce(new ApiError(503, "Kroger isn't answering right now; try again later"));
    kroger.getStore.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
    kroger.setStore.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(/Your store's details couldn't load/);
    const dialog = await openAndSearch(user);
    await user.click(await within(dialog).findByRole("button", { name: `Use this store ${SAMPLEVILLE.name}` }));

    // The connection drops and comes back while the save runs: a second lookup of the old store starts.
    goOffline();
    goOnline();
    await waitFor(() => expect(kroger.getStore).toHaveBeenCalledTimes(2));
    await act(async () => {
      finish(storeOf(SAMPLEVILLE));
      fail(new ApiError(503, "Kroger isn't answering right now; try again later"));
      await Promise.resolve();
    });
    await expectAnnounced(`Your store is now ${SAMPLEVILLE.name}`);
    expect(await within(section()).findByText(SAMPLEVILLE.name)).toBeVisible();
    expect(section()).not.toHaveAttribute("aria-busy");
    expect(kroger.getStore).toHaveBeenCalledTimes(2);
  });

  it("shows a store saved while a reconnect looked the old one up again", async () => {
    let finish: (store: KrogerStore) => void = () => {};
    kroger.getStore.mockRejectedValue(new ApiError(503, "Kroger isn't answering right now; try again later"));
    kroger.setStore.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(/Your store's details couldn't load/);
    const dialog = await openAndSearch(user);
    await user.click(await within(dialog).findByRole("button", { name: `Use this store ${SAMPLEVILLE.name}` }));

    // The connection drops and comes back while the save runs.
    goOffline();
    goOnline();
    finish(storeOf(SAMPLEVILLE));
    await expectAnnounced(`Your store is now ${SAMPLEVILLE.name}`);
    expect(await within(section()).findByText(SAMPLEVILLE.name)).toBeVisible();
    expect(section()).not.toHaveAttribute("aria-busy");
  });

  it("reports a failed removal in the banner, keeps the store, and gives Remove focus back", async () => {
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    kroger.removeStore.mockRejectedValue(new ApiError(500, "Something went wrong"));
    const { user, onError } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(EXAMPLETON.name);
    await user.click(within(section()).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Something went wrong"));
    expect(within(section()).getByText(EXAMPLETON.name)).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Remove" })).toHaveFocus();
  });

  it("stays while its dialog is open if the server turns Kroger off, and goes once it closes", async () => {
    const { user, setKrogerEnabled } = await renderView();
    await user.click(within(section()).getByRole("button", { name: "Choose a store" }));
    const dialog = screen.getByRole("dialog", { name: "Choose your Kroger store" });

    setKrogerEnabled(false);
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Your Kroger store" })).not.toBeInTheDocument();
  });
});

describe("turning Kroger off", () => {
  function offSection() {
    return screen.getByRole("region", { name: "Kroger" });
  }

  it("turns it off from the store section, announces it, and puts focus on Turn Kroger on", async () => {
    const { user, saveOptOut } = await renderView();
    await user.click(within(section()).getByRole("button", { name: "Turn Kroger off" }));

    expect(saveOptOut).toHaveBeenCalledWith(true);
    await expectAnnounced("Kroger is off");
    expect(screen.queryByRole("region", { name: "Your Kroger store" })).not.toBeInTheDocument();
    expect(within(offSection()).getByText(/Kroger is off: Meal planning doesn't check sales/)).toBeVisible();
    expect(within(offSection()).getByRole("button", { name: "Turn Kroger on" })).toHaveFocus();
  });

  it("off, keeps the saved store without looking it up, and turning it on shows it again", async () => {
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    const { user, saveOptOut } = await renderView({ locationId: EXAMPLETON.locationId, optOut: true });
    expect(within(offSection()).queryByRole("button", { name: "Change store" })).not.toBeInTheDocument();
    expect(kroger.getStore).not.toHaveBeenCalled();

    await user.click(within(offSection()).getByRole("button", { name: "Turn Kroger on" }));

    expect(saveOptOut).toHaveBeenCalledWith(false);
    await expectAnnounced("Kroger is on");
    expect(await within(section()).findByText(EXAMPLETON.name)).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Change store" })).toHaveFocus();
    expect(kroger.getStore).toHaveBeenCalledTimes(1);
  });

  it("while the save runs, keeps focus on the button and sends nothing more", async () => {
    let finish: (saved: boolean) => void = () => {};
    const saveOptOut = vi.fn<(optOut: boolean) => Promise<boolean>>(() => new Promise((resolve) => (finish = resolve)));
    const { user } = await renderView({ saveOptOut });
    await user.click(within(section()).getByRole("button", { name: "Turn Kroger off" }));
    const pending = within(section()).getByRole("button", { name: "Turning Kroger off…" });

    expect(pending).toHaveAttribute("aria-disabled", "true");
    expect(pending).toHaveFocus();
    await user.click(pending);
    expect(saveOptOut).toHaveBeenCalledTimes(1);

    await act(() => Promise.resolve(finish(true)));
    expect(within(offSection()).getByRole("button", { name: "Turn Kroger on" })).toHaveFocus();
  });

  it("moves focus once the app's choice renders, though it renders after the save resolves", async () => {
    const { user } = await renderView({ late: true });
    await user.click(within(section()).getByRole("button", { name: "Turn Kroger off" }));

    await waitFor(() => expect(within(offSection()).getByRole("button", { name: "Turn Kroger on" })).toHaveFocus());
  });

  it("sends one save for two presses before the next render", async () => {
    const { saveOptOut } = await renderView();
    const button = within(section()).getByRole("button", { name: "Turn Kroger off" });

    act(() => {
      button.click();
      button.click();
    });

    expect(saveOptOut).toHaveBeenCalledTimes(1);
    await screen.findByRole("region", { name: "Kroger" });
  });

  it("stays on when the save fails, with the button back", async () => {
    const { user } = await renderView({
      saveOptOut: vi.fn<(optOut: boolean) => Promise<boolean>>(() => Promise.resolve(false)),
    });
    await user.click(within(section()).getByRole("button", { name: "Turn Kroger off" }));

    expect(await within(section()).findByRole("button", { name: "Turn Kroger off" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(screen.queryByRole("region", { name: "Kroger" })).not.toBeInTheDocument();
  });

  it("reads the profile's choice until the app's is known", async () => {
    profiles.getProfile.mockResolvedValue({ ...emptyProfile(), krogerOptOut: true });
    render(
      <LiveAnnouncer>
        <PreferencesView
          onError={vi.fn()}
          krogerEnabled
          krogerCartEnabled={false}
          llmEnabled={false}
          krogerOptOut={null}
          onKrogerOptOutChange={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    expect(await screen.findByRole("region", { name: "Kroger" })).toBeVisible();
  });

  it("is off offline", async () => {
    await renderView();
    goOffline();
    expect(within(section()).getByRole("button", { name: "Turn Kroger off" })).toBeDisabled();
    goOnline();
  });
});

describe("the store picker", () => {
  it("checks the ZIP as the API does before searching", async () => {
    const { user } = await renderView();
    await user.click(within(section()).getByRole("button", { name: "Choose a store" }));
    const dialog = screen.getByRole("dialog", { name: "Choose your Kroger store" });
    const field = within(dialog).getByRole("textbox", { name: "ZIP code" });
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("inputmode", "numeric");
    expect(field).toHaveAttribute("autocomplete", "postal-code");
    expectEveryFieldNamed();

    for (const zip of ["4520", "4520a", "452011"]) {
      await user.clear(field);
      await user.type(field, zip);
      await user.click(within(dialog).getByRole("button", { name: "Search" }));
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(field).toHaveAccessibleDescription("Enter a 5-digit ZIP code");
      expect(field).toHaveFocus();
    }
    expect(kroger.findStores).not.toHaveBeenCalled();

    // Typing again clears the error; a good ZIP (spaces trimmed, as the API does) searches.
    await user.clear(field);
    await user.type(field, " 00001 ");
    expect(field).not.toHaveAttribute("aria-invalid");
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(kroger.findStores).toHaveBeenCalledWith("00001");

    // A ZIP+4, as autofill gives it, searches its first five digits.
    await user.clear(field);
    await user.type(field, "00002-1234");
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(kroger.findStores).toHaveBeenLastCalledWith("00002");
  });

  it("lists the stores, with one that can't be chosen and its reason", async () => {
    kroger.getStore.mockResolvedValue(saved(EXAMPLETON));
    const { user } = await renderView({ locationId: EXAMPLETON.locationId });
    await within(section()).findByText(EXAMPLETON.name);
    const dialog = await openAndSearch(user);

    await expectAnnounced("3 stores found");
    const results = within(dialog).getByRole("region", { name: "Stores near 00001" });
    const items = within(results).getAllByRole("listitem");
    expect(items.map((item) => within(item).getAllByText(/Example Market/)[0]?.textContent)).toEqual([
      EXAMPLETON.name,
      SAMPLEVILLE.name,
      TESTBURG.name,
    ]);

    // The saved store: tagged, with no button.
    expect(within(items[0]).getByText("Your store")).toBeVisible();
    expect(within(items[0]).queryByRole("button")).not.toBeInTheDocument();
    // No pickup: choosable, and says so.
    const sampleville = within(items[1]).getByRole("button", { name: `Use this store ${SAMPLEVILLE.name}` });
    expect(sampleville).toBeEnabled();
    expect(sampleville).toHaveAccessibleDescription(/200 Example St.*No pickup at this store/);
    // No time zone: no button, and its reason.
    expect(within(items[2]).queryByRole("button")).not.toBeInTheDocument();
    expect(within(items[2]).getByText(NO_TIMEZONE_REASON)).toBeVisible();
  });

  it("says when no stores are near", async () => {
    kroger.findStores.mockResolvedValue([]);
    const { user } = await renderView();
    const dialog = await openAndSearch(user, "99999");
    expect(await within(dialog).findByText("No Kroger stores found near 99999")).toBeVisible();
    await expectAnnounced("No Kroger stores found near 99999");
  });

  it("drops a search's answer once the dialog was closed and opened again", async () => {
    let answer: (stores: KrogerStoreChoice[]) => void = () => {};
    kroger.findStores.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { user } = await renderView();
    const dialog = await openAndSearch(user);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(within(section()).getByRole("button", { name: "Choose a store" }));

    answer([EXAMPLETON, SAMPLEVILLE, TESTBURG]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(within(dialog).queryByRole("region", { name: "Stores near 00001" })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "ZIP code" })).toHaveValue("");
    expect(screen.getByTestId("announcer")).not.toHaveTextContent("stores found");
  });

  it("shows a failed search in the dialog", async () => {
    kroger.findStores.mockRejectedValue(new ApiError(503, "Store search is busy; try again later"));
    const { user, onError } = await renderView();
    const dialog = await openAndSearch(user);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Store search is busy; try again later");
    expect(onError).not.toHaveBeenCalledWith(expect.any(String));
  });

  it("saves a store with one click, closes, and shows it", async () => {
    kroger.setStore.mockResolvedValue(storeOf(SAMPLEVILLE));
    const { user } = await renderView();
    const dialog = await openAndSearch(user);
    await user.click(await within(dialog).findByRole("button", { name: `Use this store ${SAMPLEVILLE.name}` }));

    expect(kroger.setStore).toHaveBeenCalledWith(SAMPLEVILLE.locationId);
    await expectAnnounced(`Your store is now ${SAMPLEVILLE.name}`);
    expect(dialog).not.toHaveAttribute("open");
    expect(within(section()).getByText(SAMPLEVILLE.name)).toBeVisible();
    expect(within(section()).getByRole("button", { name: "Change store" })).toBeVisible();
    // The save answered with the store: no lookup after it.
    expect(kroger.getStore).not.toHaveBeenCalled();
  });

  it("shows a refused save in the dialog, keeps the list, and keeps focus on the button", async () => {
    kroger.setStore.mockRejectedValue(new ApiError(400, NO_TIMEZONE_REASON));
    const { user, onError } = await renderView();
    const dialog = await openAndSearch(user);
    const button = await within(dialog).findByRole("button", { name: `Use this store ${EXAMPLETON.name}` });
    await user.click(button);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(NO_TIMEZONE_REASON);
    expect(dialog).toHaveAttribute("open");
    expect(within(dialog).getByRole("region", { name: "Stores near 00001" })).toBeVisible();
    // Focused as soon as it's enabled again, without waiting for a frame.
    expect(button).toHaveFocus();
    expect(within(section()).getByRole("button", { name: "Choose a store" })).toBeVisible();
    expect(onError).not.toHaveBeenCalledWith(expect.any(String));
  });

  it("waits while a save runs: every button is off and it won't close", async () => {
    let finish: (store: KrogerStore) => void = () => {};
    kroger.setStore.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user } = await renderView();
    const dialog = await openAndSearch(user);
    await user.click(await within(dialog).findByRole("button", { name: `Use this store ${EXAMPLETON.name}` }));

    expect(within(dialog).getByRole("button", { name: `Saving… ${EXAMPLETON.name}` })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: `Use this store ${SAMPLEVILLE.name}` })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Search" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(dialog).toHaveAttribute("open");

    finish(storeOf(EXAMPLETON));
    await expectAnnounced(`Your store is now ${EXAMPLETON.name}`);
    expect(dialog).not.toHaveAttribute("open");
  });

  it("left open when the connection drops, turns off every Use this store; Search and Close stay", async () => {
    const { user } = await renderView();
    const dialog = await openAndSearch(user);
    await within(dialog).findByRole("region", { name: "Stores near 00001" });
    goOffline();
    for (const button of within(dialog).getAllByRole("button", { name: /^Use this store/ })) {
      expect(button).toBeDisabled();
    }
    expect(within(dialog).getByRole("button", { name: "Search" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeEnabled();
    expect(within(section()).getByRole("button", { name: "Choose a store" })).toBeDisabled();
  });
});
