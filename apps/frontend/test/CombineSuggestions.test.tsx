import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CombineSuggestion } from "@todo-app/shared/combine-suggestions";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { PurchaseItem } from "@todo-app/shared/purchases";

import { ALL_HANDLED_TEXT } from "../src/components/CombineSuggestions";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import PurchaseHistoryView from "../src/components/PurchaseHistoryView";
import * as api from "../src/lib/api";
import { ApiError } from "../src/lib/api";
import { itemStores } from "../src/lib/itemStores";
import * as purchasesApi from "../src/lib/purchasesApi";
import { goOffline, goOnline } from "./offline";

/** Suggested combines (Phase 6 T7): Purchase history's "Items to combine" dialog, on mocked requests. */

vi.mock("../src/lib/purchasesApi", () => ({
  listPurchaseItems: vi.fn(),
  listPurchaseEvents: vi.fn(),
  addPurchase: vi.fn(),
  addPurchases: vi.fn(),
  removePurchaseEvent: vi.fn(),
  removePurchaseItem: vi.fn(),
  findCombineSuggestions: vi.fn(),
}));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  updateItemSetting: vi.fn(),
}));
const mocked = vi.mocked(purchasesApi);
const mockedApi = vi.mocked(api);

const STAMP = "2026-12-01T12:00:00.000Z";

function item(itemKey: string, displayName: string): PurchaseItem {
  return {
    itemKey,
    displayName,
    productTypeKey: null,
    totalPurchases: 2,
    monthly: [],
    firstPurchasedAt: STAMP,
    lastPurchasedAt: STAMP,
    products: [],
    last30Count: 1,
    stapleScore: 1,
    lapsed: false,
    usualBrand: null,
  };
}

function setting(itemKey: string, fields: Partial<ItemSetting> = {}): ItemSetting {
  return {
    itemKey,
    store: null,
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: STAMP,
    ...fields,
  };
}

const CHICKEN: CombineSuggestion = {
  from: "chix breast bnl",
  into: "chicken breast",
  fromName: "Chix breast bnls",
  intoName: "Chicken breast",
};
const EGGS: CombineSuggestion = {
  from: "example farms brown egg",
  into: "brown egg",
  fromName: "Example Farms brown eggs",
  intoName: "Brown eggs",
};
const ITEMS = [
  item("chicken breast", "Chicken breast"),
  item("chix breast bnl", "Chix breast bnls"),
  item("brown egg", "Brown eggs"),
  item("example farms brown egg", "Example Farms brown eggs"),
];

/** The item settings as the server has them: what onItemSettingsChanged loads. */
let serverSettings: ItemSetting[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  serverSettings = [];
  mocked.listPurchaseItems.mockResolvedValue(ITEMS);
  mocked.listPurchaseEvents.mockResolvedValue([]);
  mocked.findCombineSuggestions.mockResolvedValue([CHICKEN, EGGS]);
  mockedApi.updateItemSetting.mockImplementation((input) => Promise.resolve(setting(input.itemKey)));
});

async function renderView({ combineSuggestions = true, strict = false } = {}) {
  const onError = vi.fn();
  const onItemSettingsChanged = vi.fn(() => Promise.resolve());
  const user = userEvent.setup();
  function Harness() {
    const [settings, setSettings] = useState(serverSettings);
    return (
      <LiveAnnouncer>
        <PurchaseHistoryView
          receiptPhotos={false}
          combineSuggestions={combineSuggestions}
          onError={onError}
          itemStores={itemStores(settings, true)}
          onItemSettingsChanged={async () => {
            await onItemSettingsChanged();
            setSettings(serverSettings);
          }}
        />
      </LiveAnnouncer>
    );
  }
  render(
    strict ? (
      <StrictMode>
        <Harness />
      </StrictMode>
    ) : (
      <Harness />
    ),
  );
  await screen.findByRole("region", { name: "Items" });
  return { user, onError, onItemSettingsChanged };
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Find items to combine" }));
  return screen.getByRole("dialog", { name: "Items to combine" });
}

/** The dialog's visible status line, and its hidden one for what each press did. */
function statuses(dialog: HTMLElement) {
  const [shown, pressed] = within(dialog).getAllByRole("status");
  return { shown, pressed };
}

describe("finding items to combine", () => {
  it("is offered only with the model on", async () => {
    await renderView({ combineSuggestions: false });
    expect(screen.queryByRole("button", { name: "Find items to combine" })).toBeNull();
  });

  it("is turned off offline", async () => {
    await renderView();
    goOffline();
    expect(screen.getByRole("button", { name: "Find items to combine" })).toBeDisabled();
    goOnline();
  });

  it("says it's looking, then lists each pair with Combine and Not the same", async () => {
    let answer!: (pairs: CombineSuggestion[]) => void;
    mocked.findCombineSuggestions.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { user } = await renderView();
    const dialog = await openDialog(user);
    expect(dialog).toHaveAccessibleDescription(/Suggested by AI/);
    expect(statuses(dialog).shown).toHaveTextContent("Looking for items that may be the same…");

    answer([CHICKEN, EGGS]);
    const list = await within(dialog).findByRole("list", { name: "Items that may be the same" });
    expect(statuses(dialog).shown).toHaveTextContent("2 pairs of items may be the same.");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining("Chix breast bnls and Chicken breast may be the same item."),
      expect.stringContaining("Example Farms brown eggs and Brown eggs may be the same item."),
    ]);
    expect(within(list).getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" })).toBeVisible();
    expect(
      within(list).getByRole("button", { name: "Not the same: Chix breast bnls and Chicken breast" }),
    ).toBeVisible();
    expect(mocked.findCombineSuggestions).toHaveBeenCalledTimes(1);
  });

  it("says when no items look alike", async () => {
    mocked.findCombineSuggestions.mockResolvedValue([]);
    const { user } = await renderView();
    const dialog = await openDialog(user);
    await waitFor(() => expect(statuses(dialog).shown).toHaveTextContent("No items look alike."));
    expect(within(dialog).queryByRole("list")).toBeNull();
  });

  it("shows why a search failed, and tries again", async () => {
    mocked.findCombineSuggestions.mockRejectedValueOnce(
      new ApiError(429, "You can look for items to combine 5 times an hour. Try again in 12 minutes."),
    );
    const { user } = await renderView();
    const dialog = await openDialog(user);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "You can look for items to combine 5 times an hour. Try again in 12 minutes.",
    );

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByRole("list", { name: "Items that may be the same" })).toBeVisible();
    expect(within(dialog).getByRole("alert")).toBeEmptyDOMElement();
    expect(mocked.findCombineSuggestions).toHaveBeenCalledTimes(2);
  });

  it("asks once under StrictMode, whose effects run twice", async () => {
    const { user } = await renderView({ strict: true });
    const dialog = await openDialog(user);
    expect(await within(dialog).findByRole("list", { name: "Items that may be the same" })).toBeVisible();
    expect(within(dialog).getByRole("alert")).toBeEmptyDOMElement();
    expect(mocked.findCombineSuggestions).toHaveBeenCalledTimes(1);
  });

  it("asks afresh each time it's opened", async () => {
    const { user } = await renderView();
    let dialog = await openDialog(user);
    await within(dialog).findByRole("list");
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    dialog = await openDialog(user);
    await within(dialog).findByRole("list");
    expect(mocked.findCombineSuggestions).toHaveBeenCalledTimes(2);
  });
});

describe("a pair", () => {
  it("combines as a combine by hand does, then can be undone", async () => {
    const { user, onItemSettingsChanged } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");
    mocked.listPurchaseItems.mockClear();

    await user.click(within(list).getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" }));

    expect(mockedApi.updateItemSetting.mock.calls).toEqual([
      [{ itemKey: "chix breast bnl", mergeInto: "chicken breast" }],
      [{ itemKey: "chicken breast", displayName: "Chicken breast" }],
    ]);
    expect(mocked.listPurchaseItems).toHaveBeenCalled();
    expect(onItemSettingsChanged).toHaveBeenCalled();
    const undo = within(list).getByRole("button", { name: "Undo combining Chix breast bnls into Chicken breast" });
    await waitFor(() => expect(undo).toHaveFocus());
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent(
      "Combined: Chix breast bnls now counts as Chicken breast.",
    );
    await waitFor(() =>
      expect(statuses(dialog).pressed).toHaveTextContent("Chix breast bnls combined with Chicken breast."),
    );

    mockedApi.updateItemSetting.mockClear();
    await user.click(undo);
    // Chicken breast had no name of its own, so the one the combine pinned is taken back.
    expect(mockedApi.updateItemSetting.mock.calls).toEqual([
      [{ itemKey: "chix breast bnl", mergeInto: null }],
      [{ itemKey: "chicken breast", displayName: null }],
    ]);
    await waitFor(() =>
      expect(within(list).getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" })).toHaveFocus(),
    );
    await waitFor(() => expect(statuses(dialog).pressed).toHaveTextContent("Chix breast bnls is its own item again."));
  });

  it("puts back the store a combine gave into, and leaves a name of its own alone", async () => {
    serverSettings = [
      setting("chicken breast", { displayName: "Chicken breast" }),
      setting("chix breast bnl", { store: "Costco" }),
    ];
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");

    // The server copies the store onto chicken breast, which had none.
    serverSettings = [
      setting("chicken breast", { displayName: "Chicken breast", store: "Costco" }),
      setting("chix breast bnl", { store: "Costco", mergeInto: "chicken breast" }),
    ];
    await user.click(within(list).getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" }));
    const undo = await within(list).findByRole("button", {
      name: "Undo combining Chix breast bnls into Chicken breast",
    });

    mockedApi.updateItemSetting.mockClear();
    await user.click(undo);
    expect(mockedApi.updateItemSetting.mock.calls).toEqual([
      [{ itemKey: "chix breast bnl", mergeInto: null }],
      [{ itemKey: "chicken breast", store: null }],
    ]);
    await waitFor(() => expect(statuses(dialog).pressed).toHaveTextContent("Chix breast bnls is its own item again."));
  });

  it("says so when the combine is undone but into can't be put back", async () => {
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");
    await user.click(within(list).getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" }));
    const undo = await within(list).findByRole("button", {
      name: "Undo combining Chix breast bnls into Chicken breast",
    });

    mockedApi.updateItemSetting.mockImplementation((input) =>
      input.itemKey === "chicken breast"
        ? Promise.reject(new ApiError(503, "Unavailable"))
        : Promise.resolve(setting(input.itemKey)),
    );
    await user.click(undo);
    expect(
      await within(dialog).findByText("Undone, but unable to put back Chicken breast's name and store"),
    ).toBeVisible();
    expect(within(list).getByRole("button", { name: "Combine Chix breast bnls into Chicken breast" })).toBeVisible();
  });

  it("is kept apart with Not the same, and that can be undone", async () => {
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");

    await user.click(within(list).getByRole("button", { name: "Not the same: Chix breast bnls and Chicken breast" }));
    expect(mockedApi.updateItemSetting).toHaveBeenCalledWith({
      itemKey: "chix breast bnl",
      distinctFrom: { add: "chicken breast" },
    });
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent(
      "Kept apart: Chix breast bnls and Chicken breast.",
    );
    const undo = within(list).getByRole("button", { name: "Undo keeping Chix breast bnls and Chicken breast apart" });
    await waitFor(() => expect(undo).toHaveFocus());

    await user.click(undo);
    expect(mockedApi.updateItemSetting).toHaveBeenLastCalledWith({
      itemKey: "chix breast bnl",
      distinctFrom: { remove: "chicken breast" },
    });
    await waitFor(() =>
      expect(
        within(list).getByRole("button", { name: "Not the same: Chix breast bnls and Chicken breast" }),
      ).toHaveFocus(),
    );
  });

  it("says when every pair is handled", async () => {
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");

    await user.click(within(list).getByRole("button", { name: /^Combine Chix/ }));
    expect(statuses(dialog).shown).toHaveTextContent("2 pairs of items may be the same.");
    await user.click(within(list).getByRole("button", { name: /^Not the same: Example/ }));

    expect(statuses(dialog).shown).toHaveTextContent(ALL_HANDLED_TEXT);
    await waitFor(() =>
      expect(statuses(dialog).pressed).toHaveTextContent(
        `Example Farms brown eggs and Brown eggs kept apart. ${ALL_HANDLED_TEXT}`,
      ),
    );
  });

  it("shows a failed save in the dialog, and leaves the pair as it was", async () => {
    mockedApi.updateItemSetting.mockRejectedValueOnce(new ApiError(500, "Something went wrong"));
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");

    await user.click(within(list).getByRole("button", { name: /^Combine Chix/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Something went wrong");
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("may be the same item.");
  });

  it("warns when a combine saved but the name after it didn't", async () => {
    mockedApi.updateItemSetting
      .mockResolvedValueOnce(setting("chix breast bnl", { mergeInto: "chicken breast" }))
      .mockRejectedValueOnce(new ApiError(500, "Something went wrong"));
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");

    await user.click(within(list).getByRole("button", { name: /^Combine Chix/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Combined, but unable to keep the name Chicken breast",
    );
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("Combined:");
  });

  it("keeps both pairs handled when their saves overlap", async () => {
    let finishCombine!: (value: ItemSetting) => void;
    mockedApi.updateItemSetting.mockReturnValueOnce(new Promise((resolve) => (finishCombine = resolve)));
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");

    await user.click(within(list).getByRole("button", { name: /^Combine Chix/ }));
    await user.click(within(list).getByRole("button", { name: /^Not the same: Example/ }));
    await within(list).findByRole("button", { name: /^Undo keeping Example/ });
    finishCombine(setting("chix breast bnl", { mergeInto: "chicken breast" }));

    await within(list).findByRole("button", { name: /^Undo combining Chix/ });
    expect(within(list).getByRole("button", { name: /^Undo keeping Example/ })).toBeVisible();
    expect(statuses(dialog).shown).toHaveTextContent(ALL_HANDLED_TEXT);
  });

  it("sends one save for two quick presses", async () => {
    let finish!: (value: ItemSetting) => void;
    mockedApi.updateItemSetting.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");
    const keep = within(list).getByRole("button", { name: /^Not the same: Chix/ });

    await user.click(keep);
    await user.click(keep);
    expect(mockedApi.updateItemSetting).toHaveBeenCalledTimes(1);
    finish(setting("chix breast bnl"));
    await within(list).findByRole("button", { name: /^Undo keeping Chix/ });
  });

  it("can't be changed offline", async () => {
    const { user } = await renderView();
    const dialog = await openDialog(user);
    const list = await within(dialog).findByRole("list");
    goOffline();
    for (const button of within(list).getAllByRole("button")) expect(button).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeEnabled();
    goOnline();
  });
});
