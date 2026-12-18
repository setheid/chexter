import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { localDay } from "@todo-app/shared";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { PurchaseEvent, PurchaseItem } from "@todo-app/shared/purchases";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import PurchaseHistoryView from "../src/components/PurchaseHistoryView";
import * as api from "../src/lib/api";
import { itemStores } from "../src/lib/itemStores";
import * as purchasesApi from "../src/lib/purchasesApi";
import { expectEveryFieldNamed } from "./fields";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/purchasesApi", () => ({
  listPurchaseItems: vi.fn(),
  listPurchaseEvents: vi.fn(),
  addPurchase: vi.fn(),
  addPurchases: vi.fn(),
  removePurchaseEvent: vi.fn(),
  removePurchaseItem: vi.fn(),
}));
vi.mock("../src/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/api")>()),
  updateItemSetting: vi.fn(),
}));
const mocked = vi.mocked(purchasesApi);
const mockedApi = vi.mocked(api);

const DAY_MS = 24 * 60 * 60 * 1000;
/** Noon `days` ago, on this machine's clock. */
function daysAgo(days: number): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString();
}

function item(itemKey: string, displayName: string, fields: Partial<PurchaseItem> = {}): PurchaseItem {
  return {
    itemKey,
    displayName,
    productTypeKey: null,
    totalPurchases: 3,
    monthly: [],
    firstPurchasedAt: daysAgo(300),
    lastPurchasedAt: daysAgo(14),
    products: [],
    last30Count: 1,
    stapleScore: 1,
    lapsed: false,
    usualBrand: null,
    ...fields,
  };
}

const chicken = item("chicken thigh", "Chicken thighs", {
  productTypeKey: "chicken",
  totalPurchases: 25,
  stapleScore: 9,
  usualBrand: "Simple Truth",
});
const milk = item("milk", "Milk", {
  productTypeKey: "milk",
  totalPurchases: 22,
  stapleScore: 8,
  lastPurchasedAt: daysAgo(1),
});
const hotSauce = item("hot sauce", "Hot sauce", { productTypeKey: "sauce", totalPurchases: 4, stapleScore: 1.1 });
const sriracha = item("sriracha", "Sriracha", { productTypeKey: "sauce", totalPurchases: 1, stapleScore: 0.9 });
const sparkling = item("sparkling water", "Sparkling water", {
  totalPurchases: 9,
  stapleScore: 0.4,
  lastPurchasedAt: daysAgo(250),
  lapsed: true,
});
const ITEMS = [chicken, milk, hotSauce, sriracha, sparkling];

function setting(itemKey: string, fields: Partial<ItemSetting> = {}): ItemSetting {
  return {
    itemKey,
    store: null,
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: null,
    ...fields,
  };
}

function purchase(id: string, itemKey: string, fields: Partial<PurchaseEvent> = {}): PurchaseEvent {
  return {
    id,
    itemKey,
    rawText: "Chicken thighs",
    upc: null,
    brand: null,
    description: null,
    quantity: null,
    sources: ["taskCompleted"],
    strongestSource: "taskCompleted",
    at: daysAgo(14),
    ...fields,
  };
}

async function renderView({
  items = ITEMS,
  settings = [setting("chicken thigh", { store: "Costco" })],
  kroger = true,
}: { items?: PurchaseItem[]; settings?: ItemSetting[]; kroger?: boolean } = {}) {
  mocked.listPurchaseItems.mockResolvedValue(items);
  mocked.listPurchaseEvents.mockResolvedValue([]);
  const onError = vi.fn();
  const onItemSettingsChanged = vi.fn(() => Promise.resolve());
  const user = userEvent.setup();
  render(
    <LiveAnnouncer>
      <PurchaseHistoryView
        receiptPhotos={false}
        combineSuggestions={false}
        onError={onError}
        itemStores={itemStores(settings, kroger)}
        onItemSettingsChanged={onItemSettingsChanged}
      />
    </LiveAnnouncer>,
  );
  if (items.length)
    await screen
      .findByRole("region", { name: "Items" }, { timeout: 2000 })
      .then(() => screen.findByText(items[0].displayName));
  return { user, onError, onItemSettingsChanged };
}

const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

beforeEach(() => {
  vi.clearAllMocks();
  goOnline();
});

describe("PurchaseHistoryView list", () => {
  it("keeps a reload's list when a slower first load lands after it", async () => {
    let finishFirst: (items: PurchaseItem[]) => void = () => {};
    mocked.listPurchaseItems.mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)));
    const eggs = item("egg", "Eggs", { stapleScore: 20 });
    mocked.listPurchaseItems.mockResolvedValue([eggs, ...ITEMS]);
    mocked.addPurchase.mockResolvedValue(purchase("e7", "egg", { rawText: "Eggs", strongestSource: "manualAdd" }));
    const user = userEvent.setup();
    render(
      <LiveAnnouncer>
        <PurchaseHistoryView
          receiptPhotos={false}
          combineSuggestions={false}
          onError={vi.fn()}
          itemStores={itemStores([])}
          onItemSettingsChanged={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    await user.click(screen.getByRole("button", { name: "Add a purchase" }));
    await user.type(screen.getByRole("combobox", { name: /What you bought/ }), "Eggs");
    await user.click(screen.getByRole("button", { name: "Add purchase" }));
    await expectAnnounced("Added a purchase of Eggs");
    expect(row("Eggs")).toBeInTheDocument();

    await act(async () => {
      finishFirst(ITEMS);
      await Promise.resolve();
    });
    expect(screen.getByText("6 items")).toBeInTheDocument();
    expect(row("Eggs")).toBeInTheDocument();
  });

  it("reads each item as a sentence, with its type, a store that isn't Kroger, and lapsed", async () => {
    await renderView();
    expect(row("Chicken thighs")).toHaveTextContent(
      "Chicken thighsChickenBought 25× · most recently 2 weeks ago · usually Simple Truth · at Costco",
    );
    expect(row("Chicken thighs")).toHaveAttribute("aria-haspopup", "dialog");
    expect(row("Milk")).toHaveTextContent("Bought 22× · most recently yesterday");
    expect(row("Milk")).not.toHaveTextContent(/ at /);
    expect(row("Sparkling water")).toHaveTextContent("You used to buy this");
    expect(row("Chicken thighs")).not.toHaveTextContent("You used to buy this");
    expect(screen.getByText("5 items")).toBeInTheDocument();
  });

  it("puts staples first, and the most recent first on the toggle", async () => {
    const { user } = await renderView();
    const names = () =>
      within(screen.getByRole("region", { name: "Items" }))
        .getAllByRole("button")
        .map((button) => button.querySelector(".purchase-row-name")?.textContent);
    expect(names()).toEqual(["Chicken thighs", "Milk", "Hot sauce", "Sriracha", "Sparkling water"]);
    await user.click(screen.getByRole("radio", { name: "Most recent" }));
    expect(names()).toEqual(["Milk", "Chicken thighs", "Hot sauce", "Sriracha", "Sparkling water"]);
  });

  it("filters as you type, says how many, and clears", async () => {
    const { user } = await renderView();
    await user.type(screen.getByRole("searchbox", { name: "Search purchases" }), "sauce");
    expect(screen.getByText("1 of 5 items")).toBeInTheDocument();
    expect(row("Hot sauce")).toBeInTheDocument();
    await expectAnnounced("1 of 5 items");

    await user.type(screen.getByRole("searchbox", { name: "Search purchases" }), "x");
    expect(screen.getByText("Nothing matches “saucex”.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("searchbox", { name: "Search purchases" })).toHaveValue("");
    expect(screen.getByRole("searchbox", { name: "Search purchases" })).toHaveFocus();
    expect(screen.getByText("5 items")).toBeInTheDocument();
  });

  it("keeps the toolbar and shows placeholder rows while loading", () => {
    mocked.listPurchaseItems.mockReturnValue(new Promise(() => {}));
    render(
      <LiveAnnouncer>
        <PurchaseHistoryView
          receiptPhotos={false}
          combineSuggestions={false}
          onError={vi.fn()}
          itemStores={itemStores([])}
          onItemSettingsChanged={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    expect(screen.getByRole("searchbox", { name: "Search purchases" })).toBeInTheDocument();
    expect(screen.getByText("Loading items…")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Items" })).toHaveAttribute("aria-busy", "true");
  });

  it("says what fills an empty history, and offers the common items, a receipt and a purchase", async () => {
    await renderView({ items: [] });
    expect(await screen.findByRole("heading", { name: "Nothing bought yet" })).toBeInTheDocument();
    expect(screen.getByText(/each thing you check off on Groceries counts as one purchase/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start from common items" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Paste a receipt" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add a purchase" })).toBeEnabled();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("reports a failed load and tries again", async () => {
    mocked.listPurchaseItems.mockRejectedValueOnce(new Error("Server down")).mockResolvedValue(ITEMS);
    const onError = vi.fn();
    const user = userEvent.setup();
    render(
      <LiveAnnouncer>
        <PurchaseHistoryView
          receiptPhotos={false}
          combineSuggestions={false}
          onError={onError}
          itemStores={itemStores([])}
          onItemSettingsChanged={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(onError).toHaveBeenCalledWith("Server down");
    expect(await screen.findByRole("button", { name: /^Milk/ })).toBeInTheDocument();
    expect(onError).toHaveBeenLastCalledWith(null);
  });
});

describe("PurchaseHistoryView details", () => {
  it("shows the item's settings and purchases, every field named", async () => {
    const { user } = await renderView();
    mocked.listPurchaseEvents.mockResolvedValue([
      purchase("e1", "chicken thigh", { brand: "Simple Truth" }),
      purchase("e2", "chicken thigh", {
        rawText: "chicken thigh",
        strongestSource: "manualAdd",
        sources: ["manualAdd"],
        at: daysAgo(35),
      }),
    ]);
    await user.click(row("Chicken thighs"));

    const dialog = screen.getByRole("dialog", { name: "Chicken thighs" });
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveFocus();
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("Chicken thighs");
    expect(within(dialog).getByRole("combobox", { name: "Product type" })).toHaveValue("chicken");
    expect(within(dialog).getByRole("combobox", { name: "Where you buy it" })).toHaveValue("Costco");
    expect(mocked.listPurchaseEvents).toHaveBeenCalledWith("chicken thigh");
    const purchases = await within(dialog).findAllByRole("listitem");
    expect(purchases[0]).toHaveTextContent("Groceries list · Simple Truth");
    expect(purchases[1]).toHaveTextContent("Added by you · as “chicken thigh”");
    expectEveryFieldNamed();
  });

  it("says empty is Kroger, or with Kroger off the usual store", async () => {
    const { user } = await renderView({ settings: [] });
    await user.click(row("Chicken thighs"));
    const store = screen.getByRole("combobox", { name: "Where you buy it" });
    expect(store).toHaveAccessibleDescription("Leave empty for Kroger.");
    expect(store).toHaveAttribute("placeholder", "Kroger");
    cleanup();

    const off = await renderView({ settings: [], kroger: false });
    await off.user.click(row("Chicken thighs"));
    const offStore = screen.getByRole("combobox", { name: "Where you buy it" });
    expect(offStore).toHaveAccessibleDescription("Leave empty, or enter Kroger, for your usual store.");
    expect(offStore).toHaveAttribute("placeholder", "Your usual store");
  });

  it("saves only what changed, then reloads the settings so every store label follows", async () => {
    const { user, onItemSettingsChanged } = await renderView();
    mockedApi.updateItemSetting.mockResolvedValue(setting("chicken thigh", { store: "Trader Joe's" }));
    await user.click(row("Chicken thighs"));
    const store = screen.getByRole("combobox", { name: "Where you buy it" });
    await user.clear(store);
    await user.type(store, "Trader Joe's");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(mockedApi.updateItemSetting).toHaveBeenCalledWith({ itemKey: "chicken thigh", store: "Trader Joe's" });
    expect(onItemSettingsChanged).toHaveBeenCalled();
    expect(mocked.listPurchaseItems).toHaveBeenCalledTimes(2);
    await expectAnnounced("Chicken thighs saved");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("saves an empty store as Kroger, and a renamed item's name and type", async () => {
    const { user } = await renderView();
    mockedApi.updateItemSetting.mockResolvedValue(setting("chicken thigh"));
    await user.click(row("Chicken thighs"));
    await user.clear(screen.getByRole("textbox", { name: "Name" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Boneless thighs");
    await user.selectOptions(screen.getByRole("combobox", { name: "Product type" }), "Turkey");
    await user.clear(screen.getByRole("combobox", { name: "Where you buy it" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(mockedApi.updateItemSetting).toHaveBeenCalledWith({
      itemKey: "chicken thigh",
      displayName: "Boneless thighs",
      productTypeKey: "turkey",
      store: null,
    });
  });

  it("closes without a request when nothing changed", async () => {
    const { user } = await renderView();
    await user.click(row("Milk"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(mockedApi.updateItemSetting).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers None only for an item with no type", async () => {
    const { user } = await renderView();
    await user.click(row("Sparkling water"));
    expect(screen.getByRole("combobox", { name: "Product type" })).toHaveValue("");
    expect(screen.getByRole("option", { name: "None" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(row("Milk"));
    expect(screen.queryByRole("option", { name: "None" })).not.toBeInTheDocument();
  });

  it("warns before combining with an existing item, then combines", async () => {
    const { user } = await renderView();
    mockedApi.updateItemSetting.mockResolvedValue(setting("sriracha", { mergeInto: "hot sauce" }));
    await user.click(row("Sriracha"));
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Hot sauce");

    const dialog = screen.getByRole("dialog", { name: "Sriracha" });
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "This will combine it with Hot sauce (4×). Its purchases will count there from now on.",
    );
    expect(screen.getByRole("combobox", { name: "Product type" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Where you buy it" })).toBeDisabled();
    mocked.listPurchaseItems.mockResolvedValue(ITEMS.filter((candidate) => candidate !== sriracha));
    await user.click(screen.getByRole("button", { name: "Combine and save" }));

    // The merge, then the target's name, so the combined item doesn't take Sriracha's newer text.
    expect(mockedApi.updateItemSetting.mock.calls).toEqual([
      [{ itemKey: "sriracha", mergeInto: "hot sauce" }],
      [{ itemKey: "hot sauce", displayName: "Hot sauce" }],
    ]);
    await expectAnnounced("Sriracha combined with Hot sauce");
    // The row that opened the dialog is gone: focus lands on the item it went into.
    await waitFor(() => expect(row("Hot sauce")).toHaveFocus());
  });

  it("shows a type that isn't a listed one as itself", async () => {
    const { user } = await renderView({ items: [item("cholula", "Cholula", { productTypeKey: "Hot sauces" })] });
    await user.click(row("Cholula"));
    expect(screen.getByRole("combobox", { name: "Product type" })).toHaveValue("Hot sauces");
    expect(screen.getByRole("option", { name: "Hot sauces" })).toBeInTheDocument();
  });

  it("keeps an error loading the history after a save", async () => {
    const { user, onError } = await renderView();
    mockedApi.updateItemSetting.mockResolvedValue(setting("milk", { store: "Costco" }));
    mocked.listPurchaseItems.mockRejectedValue(new Error("Offline"));
    await user.click(row("Milk"));
    await user.type(screen.getByRole("combobox", { name: "Where you buy it" }), "Costco");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await expectAnnounced("Milk saved");
    expect(onError).toHaveBeenLastCalledWith("Offline");
  });

  it("says so when the combine is done but the name couldn't be kept", async () => {
    const { user, onError } = await renderView();
    mockedApi.updateItemSetting
      .mockResolvedValueOnce(setting("sriracha", { mergeInto: "hot sauce" }))
      .mockRejectedValueOnce(new Error("Server down"));
    await user.click(row("Sriracha"));
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Hot sauce");
    mocked.listPurchaseItems.mockResolvedValue(ITEMS.filter((candidate) => candidate !== sriracha));
    await user.click(screen.getByRole("button", { name: "Combine and save" }));

    await expectAnnounced("Sriracha combined with Hot sauce");
    expect(onError).toHaveBeenLastCalledWith("Combined, but unable to keep the name Hot sauce");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says nothing about combining while the name stays this item's", async () => {
    const { user } = await renderView();
    await user.click(row("Sriracha"));
    await user.type(screen.getByRole("textbox", { name: "Name" }), " ");
    expect(within(screen.getByRole("dialog")).getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("keeps the dialog open with what was typed when the save fails", async () => {
    const { user, onError } = await renderView();
    mockedApi.updateItemSetting.mockRejectedValue(new Error("Server down"));
    await user.click(row("Milk"));
    await user.type(screen.getByRole("combobox", { name: "Where you buy it" }), "Costco");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onError).toHaveBeenCalledWith("Server down");
    expect(screen.getByRole("dialog", { name: "Milk" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Where you buy it" })).toHaveValue("Costco");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("removes one purchase, keeping focus in the list", async () => {
    const { user } = await renderView();
    mocked.listPurchaseEvents.mockResolvedValue([
      purchase("e1", "chicken thigh", { at: daysAgo(3) }),
      purchase("e2", "chicken thigh", { at: daysAgo(20) }),
    ]);
    mocked.removePurchaseEvent.mockResolvedValue();
    await user.click(row("Chicken thighs"));
    const removes = await screen.findAllByRole("button", { name: /^Remove the purchase on / });
    await user.click(removes[0]);

    expect(mocked.removePurchaseEvent).toHaveBeenCalledWith("e1");
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Remove the purchase on / })).toHaveLength(1));
    expect(screen.getByRole("button", { name: /^Remove the purchase on / })).toHaveFocus();
    await expectAnnounced("Purchase on ");
  });

  it("sends a purchase's remove once, however often it's clicked", async () => {
    const { user } = await renderView();
    mocked.listPurchaseEvents.mockResolvedValue([
      purchase("e1", "chicken thigh", { at: daysAgo(3) }),
      purchase("e2", "chicken thigh", { at: daysAgo(20) }),
    ]);
    let finish: () => void = () => {};
    mocked.removePurchaseEvent.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    await user.click(row("Chicken thighs"));
    const [remove] = await screen.findAllByRole("button", { name: /^Remove the purchase on / });
    await user.dblClick(remove);
    expect(mocked.removePurchaseEvent).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Remove the purchase on / })).toHaveLength(1));
  });

  it("closes when the last purchase goes, and the item with it", async () => {
    const { user } = await renderView();
    mocked.listPurchaseEvents.mockResolvedValue([purchase("e9", "sriracha", { rawText: "Sriracha" })]);
    mocked.removePurchaseEvent.mockResolvedValue();
    await user.click(row("Sriracha"));
    mocked.listPurchaseItems.mockResolvedValue(ITEMS.filter((candidate) => candidate !== sriracha));
    await user.click(await screen.findByRole("button", { name: /^Remove the purchase on / }));

    await expectAnnounced("Sriracha removed: no purchases left");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(row("Sparkling water")).toHaveFocus());
  });

  it("removes the item only after asking, and Keep it backs out", async () => {
    const { user } = await renderView();
    mocked.removePurchaseItem.mockResolvedValue();
    await user.click(row("Hot sauce"));
    await user.click(screen.getByRole("button", { name: "Remove item…" }));
    expect(screen.getByRole("group", { name: /^Remove Hot sauce/ })).toHaveTextContent(
      "Remove Hot sauce and its 4 purchases? This can't be undone.",
    );
    expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.getByRole("button", { name: "Remove item…" })).toHaveFocus();
    expect(mocked.removePurchaseItem).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Remove item…" }));
    mocked.listPurchaseItems.mockResolvedValue(ITEMS.filter((candidate) => candidate !== hotSauce));
    await user.click(screen.getByRole("button", { name: "Remove item" }));
    expect(mocked.removePurchaseItem).toHaveBeenCalledWith("hot sauce");
    await expectAnnounced("Hot sauce removed");
    await waitFor(() => expect(row("Sriracha")).toHaveFocus());
  });
});

describe("PurchaseHistoryView product ratings (Phase 7 T3)", () => {
  // Invented products and codes.
  const MILK_UPC = "0001234567890";
  const OAT_UPC = "0001234567891";
  const rated = (
    upc: string,
    status: "approved" | "tried" | "rejected",
    fields: Partial<ItemSetting["products"][number]> = {},
  ) => ({
    upc,
    brand: "Example",
    description: `Example product ${upc}`,
    status,
    updatedAt: "2026-12-17T12:00:00.000Z",
    ...fields,
  });
  const milkWithProducts = item("milk", "Milk", {
    products: [
      { upc: MILK_UPC, brand: "Example", description: "Example 2% Reduced Fat Milk", count: 5, lastAt: daysAgo(1) },
      { upc: null, brand: "Brand From Receipt", description: null, count: 2, lastAt: daysAgo(30) },
      { upc: "4011", brand: null, description: null, count: 1, lastAt: daysAgo(40) },
    ],
  });

  async function openMilk(settings: ItemSetting[] = [], kroger = true) {
    const view = await renderView({ items: [milkWithProducts], settings, kroger });
    await view.user.click(row("Milk"));
    return { ...view, products: () => within(screen.getByRole("region", { name: "Products" })) };
  }

  it("lists the products bought, then those rated but not bought, each with a code rateable", async () => {
    const { products } = await openMilk([
      setting("milk", {
        products: [
          rated(OAT_UPC, "tried", { description: "Example Oat Milk" }),
          rated("0001234567892", "approved", { description: null }),
          // The PLU bought, rated under Kroger's 13 digits.
          rated("0000000004011", "rejected", { brand: null, description: null }),
        ],
        updatedAt: "2026-12-17T12:00:00.000Z",
      }),
    ]);

    expect(
      products().getByText("Products you approve are picked for your Kroger cart. Others are offered, never picked."),
    ).toBeInTheDocument();
    const rows = products().getAllByRole("listitem");
    expect(rows.map((listItem) => listItem.textContent)).toEqual([
      expect.stringContaining("Example 2% Reduced Fat Milk · 5×"),
      "Brand From Receipt · 2×",
      expect.stringContaining("Product code 4011 · 1×Never picked for your cart."),
      expect.stringContaining("ExamplePicked for your cart."),
      expect.stringContaining("Example Oat MilkTried. Rate it so your cart knows."),
    ]);
    // A brand from a receipt has no code: nothing to rate.
    expect(within(rows[1]).queryByRole("button")).not.toBeInTheDocument();
    // Short enough not to scroll, the list is no tab stop of its own.
    expect(products().getByRole("list")).not.toHaveAttribute("tabindex");
    expect(products().getByRole("button", { name: "Pick Example 2% Reduced Fat Milk for my cart" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(products().getByRole("button", { name: "Don't pick this product for my cart" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Named by its brand when it has no description.
    expect(products().getByRole("button", { name: "Pick Example for my cart" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(products().getByRole("button", { name: "Pick Example Oat Milk for my cart" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("approves a product, shows it pressed, and takes it back on a second press", async () => {
    const { user, products, onItemSettingsChanged } = await openMilk();
    const pick = products().getByRole("button", { name: "Pick Example 2% Reduced Fat Milk for my cart" });
    mockedApi.updateItemSetting.mockResolvedValueOnce(
      setting("milk", { products: [rated(MILK_UPC, "approved")], updatedAt: "2026-12-18T10:00:00.000Z" }),
    );

    await user.click(pick);

    expect(mockedApi.updateItemSetting).toHaveBeenLastCalledWith({
      itemKey: "milk",
      productRating: { upc: MILK_UPC, brand: "Example", description: "Example 2% Reduced Fat Milk", rating: "up" },
    });
    expect(pick).toHaveAttribute("aria-pressed", "true");
    expect(pick).toHaveFocus();
    expect(onItemSettingsChanged).toHaveBeenCalled();

    mockedApi.updateItemSetting.mockResolvedValueOnce(setting("milk", { updatedAt: "2026-12-18T10:01:00.000Z" }));
    await user.click(pick);
    expect(mockedApi.updateItemSetting).toHaveBeenLastCalledWith({
      itemKey: "milk",
      productRating: expect.objectContaining({ upc: MILK_UPC, rating: null }) as unknown,
    });
    await waitFor(() => expect(pick).toHaveAttribute("aria-pressed", "false"));
  });

  it("shows and locks both rows of a product bought under two codes while one's rating is in flight", async () => {
    const twoCodes = item("milk", "Milk", {
      products: [
        // The same product: a receipt's UPC-A (its check digit, 5), and Kroger's 13 digits.
        { upc: "012345678905", brand: "Example", description: "Example Whole Milk", count: 3, lastAt: daysAgo(1) },
        { upc: MILK_UPC, brand: "Example", description: "Example 2% Reduced Fat Milk", count: 2, lastAt: daysAgo(2) },
      ],
    });
    const view = await renderView({ items: [twoCodes] });
    await view.user.click(row("Milk"));
    const products = within(screen.getByRole("region", { name: "Products" }));
    let answer: (saved: ItemSetting) => void = () => {};
    mockedApi.updateItemSetting.mockReturnValueOnce(new Promise<ItemSetting>((resolve) => (answer = resolve)));

    await view.user.click(products.getByRole("button", { name: "Pick Example Whole Milk for my cart" }));

    const other = products.getByRole("button", { name: "Pick Example 2% Reduced Fat Milk for my cart" });
    expect(other).toHaveAttribute("aria-pressed", "true");
    await view.user.click(products.getByRole("button", { name: "Don't pick Example 2% Reduced Fat Milk for my cart" }));
    expect(mockedApi.updateItemSetting).toHaveBeenCalledTimes(1);

    answer(setting("milk", { products: [rated("012345678905", "approved")], updatedAt: "2026-12-18T10:00:00.000Z" }));
    await waitFor(() => expect(view.onItemSettingsChanged).toHaveBeenCalled());
    expect(other).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps a product rated but never bought in its place, with the focus, when its rating is taken back", async () => {
    const whole = rated("0001234567892", "approved", { description: "Example Whole Milk" });
    const { user, products } = await openMilk([
      setting("milk", {
        products: [
          rated(OAT_UPC, "approved", { description: "Example Oat Milk", updatedAt: "2026-12-17T11:00:00.000Z" }),
          whole,
        ],
        updatedAt: "2026-12-17T12:00:00.000Z",
      }),
    ]);
    const pick = products().getByRole("button", { name: "Pick Example Oat Milk for my cart" });
    mockedApi.updateItemSetting.mockResolvedValueOnce(
      setting("milk", { products: [whole], updatedAt: "2026-12-18T10:00:00.000Z" }),
    );

    pick.focus();
    await user.keyboard("{Enter}");

    expect(mockedApi.updateItemSetting).toHaveBeenLastCalledWith({
      itemKey: "milk",
      productRating: expect.objectContaining({ upc: OAT_UPC, rating: null }) as unknown,
    });
    await waitFor(() => expect(pick).toHaveAttribute("aria-pressed", "false"));
    expect(pick).toHaveFocus();
    expect(
      products()
        .getAllByRole("listitem")
        .map((listItem) => listItem.textContent),
    ).toEqual([
      expect.stringContaining("Example 2% Reduced Fat Milk"),
      "Brand From Receipt · 2×",
      expect.stringContaining("Product code 4011"),
      expect.stringContaining("Example Whole MilkPicked for your cart."),
      "Example Oat Milk👍👎",
    ]);
  });

  it("shows and saves the ratings of the item it's merged into", async () => {
    const view = await renderView({
      items: [milkWithProducts],
      settings: [
        setting("milk", { mergeInto: "dairy milk", updatedAt: "2026-12-17T12:00:00.000Z" }),
        setting("dairy milk", {
          products: [rated(OAT_UPC, "rejected", { description: "Example Oat Milk" })],
          updatedAt: "2026-12-17T12:00:00.000Z",
        }),
      ],
    });
    await view.user.click(row("Milk"));
    const products = within(screen.getByRole("region", { name: "Products" }));
    expect(products.getByRole("button", { name: "Don't pick Example Oat Milk for my cart" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    mockedApi.updateItemSetting.mockResolvedValueOnce(
      setting("dairy milk", {
        products: [rated(OAT_UPC, "rejected", { description: "Example Oat Milk" }), rated(MILK_UPC, "approved")],
        updatedAt: "2026-12-18T10:00:00.000Z",
      }),
    );
    const pick = products.getByRole("button", { name: "Pick Example 2% Reduced Fat Milk for my cart" });

    await view.user.click(pick);

    await waitFor(() => expect(view.onItemSettingsChanged).toHaveBeenCalled());
    expect(pick).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps a rating saved under an item this screen doesn't know it's merged into yet", async () => {
    const { user, products, onItemSettingsChanged } = await openMilk();
    // Combined in another tab: the rating is saved under the item it's merged into.
    mockedApi.updateItemSetting.mockResolvedValueOnce(
      setting("dairy milk", { products: [rated(MILK_UPC, "approved")], updatedAt: "2026-12-18T10:00:00.000Z" }),
    );
    const pick = products().getByRole("button", { name: "Pick Example 2% Reduced Fat Milk for my cart" });

    await user.click(pick);

    await waitFor(() => expect(onItemSettingsChanged).toHaveBeenCalled());
    expect(pick).toHaveAttribute("aria-pressed", "true");
  });

  it("lets a keyboard reach the list when it's too long for its box", async () => {
    // jsdom lays nothing out: every box reads as taller than it shows.
    const scrollHeight = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(600);
    const clientHeight = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(260);
    try {
      await openMilk();
      expect(screen.getByRole("list", { name: "Products" })).toHaveAttribute("tabindex", "0");
    } finally {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    }
  });

  it("shows a press at once, sends it once however often it's pressed, and goes back if the save fails", async () => {
    const { user, products, onError } = await openMilk();
    let fail!: (error: Error) => void;
    mockedApi.updateItemSetting.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
    const reject = products().getByRole("button", { name: "Don't pick Example 2% Reduced Fat Milk for my cart" });

    await user.click(reject);
    await user.click(reject);
    expect(reject).toHaveAttribute("aria-pressed", "true");
    expect(mockedApi.updateItemSetting).toHaveBeenCalledTimes(1);

    await act(() => {
      fail(new Error("Server unavailable"));
      return Promise.resolve();
    });
    expect(reject).toHaveAttribute("aria-pressed", "false");
    expect(onError).toHaveBeenLastCalledWith("Server unavailable");
  });

  it("isn't shown while Kroger is off, or for an item with no products", async () => {
    await openMilk([], false);
    expect(screen.queryByRole("region", { name: "Products" })).not.toBeInTheDocument();
    cleanup();

    const { user } = await renderView();
    await user.click(row("Chicken thighs"));
    expect(screen.queryByRole("region", { name: "Products" })).not.toBeInTheDocument();
  });

  it("turns the thumbs off offline", async () => {
    const { products } = await openMilk();
    goOffline();
    await waitFor(() =>
      expect(products().getByRole("button", { name: "Pick Example 2% Reduced Fat Milk for my cart" })).toBeDisabled(),
    );
    goOnline();
  });
});

describe("PurchaseHistoryView add a purchase", () => {
  it("adds a purchase for today without a time, so the server's now is used", async () => {
    const { user } = await renderView();
    mocked.addPurchase.mockResolvedValue(purchase("e5", "milk", { rawText: "Milk", strongestSource: "manualAdd" }));
    await user.click(screen.getByRole("button", { name: "Add a purchase" }));
    const dialog = screen.getByRole("dialog", { name: "Add a purchase" });
    expect(within(dialog).getByRole("combobox", { name: /What you bought/ })).toHaveFocus();
    expect(within(dialog).getByLabelText("Date")).toHaveValue(localDay());
    expectEveryFieldNamed();
    await user.type(within(dialog).getByRole("combobox", { name: /What you bought/ }), "Milk");
    await user.type(within(dialog).getByRole("textbox", { name: "Brand (optional)" }), "Horizon");
    await user.click(within(dialog).getByRole("button", { name: "Add purchase" }));

    expect(mocked.addPurchase).toHaveBeenCalledWith({ name: "Milk", brand: "Horizon" });
    await expectAnnounced("Added a purchase of Milk");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("adds to a renamed item picked by its name, not a new item from the name", async () => {
    const cholula = item("cholula", "Hot sauce");
    const { user } = await renderView({ items: [chicken, cholula] });
    mocked.addPurchase.mockResolvedValue(
      purchase("e8", "cholula", { rawText: "Hot sauce", strongestSource: "manualAdd" }),
    );
    await user.click(screen.getByRole("button", { name: "Add a purchase" }));
    await user.type(screen.getByRole("combobox", { name: /What you bought/ }), "Hot sauce");
    await user.click(screen.getByRole("button", { name: "Add purchase" }));

    expect(mocked.addPurchase).toHaveBeenCalledWith({ name: "Hot sauce", itemKey: "cholula", brand: null });
  });

  it("sends an earlier day as its noon, and refuses a future day or no name", async () => {
    const { user } = await renderView();
    mocked.addPurchase.mockResolvedValue(purchase("e6", "egg", { rawText: "Eggs", strongestSource: "manualAdd" }));
    await user.click(screen.getByRole("button", { name: "Add a purchase" }));
    const date = screen.getByLabelText("Date");
    const tomorrow = localDay(new Date(Date.now() + DAY_MS));
    await user.clear(date);
    await user.type(date, tomorrow);
    await user.click(screen.getByRole("button", { name: "Add purchase" }));
    expect(screen.getByText("Name what you bought")).toBeInTheDocument();
    expect(screen.getByText("A purchase can't be in the future")).toBeInTheDocument();
    expect(mocked.addPurchase).not.toHaveBeenCalled();

    const lastWeek = localDay(new Date(Date.now() - 7 * DAY_MS));
    await user.clear(date);
    await user.type(date, lastWeek);
    await user.type(screen.getByRole("combobox", { name: /What you bought/ }), "Eggs");
    await user.click(screen.getByRole("button", { name: "Add purchase" }));

    const [year, month, day] = lastWeek.split("-").map(Number);
    expect(mocked.addPurchase).toHaveBeenCalledWith({
      name: "Eggs",
      brand: null,
      at: new Date(year, month - 1, day, 12).toISOString(),
    });
  });
});

describe("PurchaseHistoryView offline", () => {
  it("still lists, searches and opens items, with every change turned off", async () => {
    const { user } = await renderView();
    goOffline();
    expect(screen.getByRole("button", { name: "Add a purchase" })).toBeDisabled();
    await user.type(screen.getByRole("searchbox", { name: "Search purchases" }), "chicken");
    mocked.listPurchaseEvents.mockResolvedValue([purchase("e1", "chicken thigh")]);
    await user.click(row("Chicken thighs"));

    const dialog = screen.getByRole("dialog", { name: "Chicken thighs" });
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(await within(dialog).findByRole("button", { name: /^Remove the purchase on / })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Remove item…" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
  });
});

/** A copied order receipt, laid out as Kroger's reads (invented): two items with their quantity and UPC lines, and a paper receipt's line. */
const RECEIPT = [
  "Item Details",
  "3 Items",
  "Kroger® 2% Reduced Fat Milk Gallon",
  "$3.49",
  "1 x $3.49 each",
  "UPC: 0001111041700",
  "Fresh Banana, 1 ct",
  "$1.42",
  "2.40 lbs x $0.59 each (approx.)",
  "UPC: 0000000000102",
  "KRO VITAMIN D MILK 3.79 F",
].join("\n");

describe("PurchaseHistoryView add from a list", () => {
  // Any id: the request's own, a UUID (see bulkRequest).
  const anyRequestId: unknown = expect.any(String);
  const listDialog = () => screen.getByRole("dialog", { name: "Add several" });

  async function readReceipt(user: ReturnType<typeof userEvent.setup>, text = RECEIPT) {
    await user.click(within(listDialog()).getByRole("textbox", { name: "Receipt text" }));
    await user.paste(text);
    await user.click(within(listDialog()).getByRole("button", { name: "Read the receipt" }));
  }

  it("opens on the common items from the empty state, and adds what's ticked, each with its brand", async () => {
    const { user } = await renderView({ items: [] });
    mocked.addPurchases.mockResolvedValue([]);
    await user.click(await screen.findByRole("button", { name: "Start from common items" }));

    const dialog = listDialog();
    expect(within(dialog).getByRole("tab", { name: "Common items" })).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("checkbox", { name: "Eggs" })).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "Add purchases" })).toBeDisabled();
    expectEveryFieldNamed();

    await user.click(within(dialog).getByRole("checkbox", { name: "Eggs" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Brand of Eggs (optional)" }), "Simple Truth");
    await user.click(within(dialog).getByRole("checkbox", { name: "Bananas" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Coffee" }));
    mocked.listPurchaseItems.mockResolvedValue([
      item("egg", "Eggs"),
      item("banana", "Bananas"),
      item("coffee", "Coffee"),
    ]);
    await user.click(within(dialog).getByRole("button", { name: "Add 3 purchases" }));

    expect(mocked.addPurchases).toHaveBeenCalledWith({
      requestId: anyRequestId,
      entries: [
        { name: "Eggs", brand: "Simple Truth" },
        { name: "Bananas", brand: null },
        { name: "Coffee", brand: null },
      ],
    });
    await expectAnnounced("Added 3 purchases");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(row("Coffee")).toBeInTheDocument();
  });

  it("marks the common items already in the history, from the toolbar", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add several" }));
    expect(within(listDialog()).getByRole("checkbox", { name: "Chicken thighs in your history" })).not.toBeChecked();
    expect(within(listDialog()).getByRole("checkbox", { name: "Chicken breasts" })).toBeInTheDocument();
  });

  it("switches tabs by arrow key, keeping what's ticked", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add several" }));
    await user.click(within(listDialog()).getByRole("checkbox", { name: "Butter" }));
    const common = within(listDialog()).getByRole("tab", { name: "Common items" });
    common.focus();
    await user.keyboard("{ArrowRight}");
    const receipt = within(listDialog()).getByRole("tab", { name: "Paste a receipt" });
    expect(receipt).toHaveFocus();
    expect(receipt).toHaveAttribute("aria-selected", "true");
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toBeInTheDocument();
    await user.keyboard("{Home}");
    expect(within(listDialog()).getByRole("checkbox", { name: "Butter" })).toBeChecked();
  });

  it("says where Kroger keeps a receipt, or with Kroger off, where any store does", async () => {
    const { user } = await renderView({ items: [] });
    await user.click(await screen.findByRole("button", { name: "Paste a receipt" }));
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toHaveAccessibleDescription(
      /^On Kroger's website, go to Purchase History/,
    );
    cleanup();

    const off = await renderView({ items: [], kroger: false });
    await off.user.click(await screen.findByRole("button", { name: "Paste a receipt" }));
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toHaveAccessibleDescription(
      "Copy the text of a receipt or an online order from your store's website or app, and paste it here. " +
        "You can fix the names on the next step.",
    );
  });

  it("reads a pasted receipt into rows to correct, and adds the ones ticked", async () => {
    const { user } = await renderView({ items: [] });
    mocked.addPurchases.mockResolvedValue([]);
    await user.click(await screen.findByRole("button", { name: "Paste a receipt" }));
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toHaveFocus();
    await readReceipt(user);

    const dialog = listDialog();
    expect(within(dialog).getByRole("group", { name: "Found 3 items · 3 ticked" })).toBeInTheDocument();
    const firstName = within(dialog).getByRole("textbox", { name: "Name for Kroger® 2% Reduced Fat Milk Gallon" });
    expect(firstName).toHaveFocus();
    expect(firstName).toHaveValue("2% reduced fat milk");
    expect(within(dialog).getByRole("textbox", { name: "Brand for Kroger® 2% Reduced Fat Milk Gallon" })).toHaveValue(
      "Kroger",
    );
    expect(dialog).toHaveTextContent("Fresh Banana, 1 ct · 2.4 lb");
    expectEveryFieldNamed();

    await user.clear(firstName);
    await user.type(firstName, "2% milk");
    await user.click(within(dialog).getByRole("checkbox", { name: "Add Whole milk" }));
    expect(within(dialog).getByRole("group", { name: "Found 3 items · 2 ticked" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Add 2 purchases" }));

    expect(mocked.addPurchases).toHaveBeenCalledWith({
      requestId: anyRequestId,
      entries: [
        {
          name: "2% milk",
          brand: "Kroger",
          quantity: { numeric: 1, unit: "" },
          rawText: "Kroger® 2% Reduced Fat Milk Gallon",
          upc: "0001111041700",
        },
        {
          name: "Banana",
          brand: null,
          quantity: { numeric: 2.4, unit: "lb" },
          rawText: "Fresh Banana, 1 ct",
          upc: "0000000000102",
        },
      ],
    });
    await expectAnnounced("Added 2 purchases from the receipt");
  });

  it("goes back to the text, and says when it found nothing", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add several" }));
    await user.click(within(listDialog()).getByRole("tab", { name: "Paste a receipt" }));
    await readReceipt(user, "SUBTOTAL 41.18\nVISA 41.18");
    expect(within(listDialog()).getByText(/No items found in that text/)).toBeInTheDocument();
    expect(within(listDialog()).getByRole("button", { name: "← Change the text" })).toHaveFocus();
    await user.click(within(listDialog()).getByRole("button", { name: "← Change the text" }));
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toHaveValue(
      "SUBTOTAL 41.18\nVISA 41.18",
    );
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toHaveFocus();
  });

  it("refuses a name that names no item, at its row, until it's fixed", async () => {
    const { user } = await renderView();
    mocked.addPurchases.mockResolvedValue([]);
    await user.click(screen.getByRole("button", { name: "Add several" }));
    await user.click(within(listDialog()).getByRole("tab", { name: "Paste a receipt" }));
    await readReceipt(user);
    const banana = within(listDialog()).getByRole("textbox", { name: "Name for Fresh Banana, 1 ct" });
    await user.clear(banana);
    await user.type(banana, "2 lbs");
    await user.click(within(listDialog()).getByRole("button", { name: "Add 3 purchases" }));

    expect(mocked.addPurchases).not.toHaveBeenCalled();
    expect(banana).toHaveFocus();
    expect(banana).toHaveAttribute("aria-invalid", "true");
    expect(banana).toHaveAccessibleDescription("Name an item, not only an amount");

    await user.type(banana, " bananas");
    expect(banana).not.toHaveAttribute("aria-invalid");
    await user.keyboard("{Enter}");
    const withBananas: unknown = expect.arrayContaining([expect.objectContaining({ name: "2 lbs bananas" })]);
    expect(mocked.addPurchases).toHaveBeenCalledWith(expect.objectContaining({ entries: withBananas }));
  });

  it("keeps the dialog and what was ticked when the add fails", async () => {
    const { user, onError } = await renderView();
    mocked.addPurchases.mockRejectedValue(new Error("Server down"));
    await user.click(screen.getByRole("button", { name: "Add several" }));
    await user.click(within(listDialog()).getByRole("checkbox", { name: "Rice" }));
    await user.click(within(listDialog()).getByRole("button", { name: "Add 1 purchase" }));

    expect(onError).toHaveBeenCalledWith("Server down");
    expect(within(listDialog()).getByRole("checkbox", { name: "Rice" })).toBeChecked();
    expect(within(listDialog()).getByRole("button", { name: "Add 1 purchase" })).toBeEnabled();

    // Sent again, it's the same request: the server records what the failed one did once.
    await user.click(within(listDialog()).getByRole("button", { name: "Add 1 purchase" }));
    const [[first], [retry]] = mocked.addPurchases.mock.calls;
    expect(retry).toEqual(first);
    // Other entries are a new request.
    await user.click(within(listDialog()).getByRole("checkbox", { name: "Butter" }));
    await user.click(within(listDialog()).getByRole("button", { name: "Add 2 purchases" }));
    expect(mocked.addPurchases.mock.calls[2][0].requestId).not.toBe(first.requestId);
  });

  it("adds at most 200 at a time", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add several" }));
    await user.click(within(listDialog()).getByRole("tab", { name: "Paste a receipt" }));
    await readReceipt(user, Array.from({ length: 201 }, (_, index) => `Item number ${index + 1}`).join("\n"));
    expect(within(listDialog()).getByRole("status")).toHaveTextContent(
      "You can add 200 at a time. Untick 1, then add the rest after.",
    );
    expect(within(listDialog()).getByRole("button", { name: "Add 201 purchases" })).toBeDisabled();
    await user.click(within(listDialog()).getByRole("checkbox", { name: "Add Item number 1" }));
    expect(within(listDialog()).getByRole("button", { name: "Add 200 purchases" })).toBeEnabled();
  });

  it("turns off the adding offline, leaving the tabs and Cancel", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add several" }));
    await user.click(within(listDialog()).getByRole("checkbox", { name: "Rice" }));
    goOffline();
    expect(within(listDialog()).getByRole("checkbox", { name: "Rice" })).toBeDisabled();
    expect(within(listDialog()).getByRole("button", { name: "Add 1 purchase" })).toBeDisabled();
    expect(within(listDialog()).getByRole("button", { name: "Cancel" })).toBeEnabled();
    await user.click(within(listDialog()).getByRole("tab", { name: "Paste a receipt" }));
    expect(within(listDialog()).getByRole("textbox", { name: "Receipt text" })).toBeDisabled();
    await user.click(within(listDialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add several" })).toBeDisabled();
  });
});
