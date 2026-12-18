/**
 * Purchase history (Phase 4 T9): every item the user has bought, how often
 * and how recently, from the purchase ledger (T7). Each item opens a dialog
 * to rename or combine it, set its product type and where it's bought, and
 * remove purchases or the item; purchases the app missed can be added by
 * hand, one at a time or many from a list (the common items or a pasted
 * receipt, T11, or a receipt's photos, Phase 6 T5); and with the model on,
 * items that may be the same are suggested to combine (Phase 6 T7). A lazy
 * chunk: App loads it with React.lazy, and the ledger's schemas and the
 * product types load with it. Offline it shows what the worker cached, with
 * every change turned off.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { CombineSuggestion } from "@todo-app/shared/combine-suggestions";
import type { ItemSetting } from "@todo-app/shared/item-settings";
import type { AddPurchaseRequest, BulkPurchaseRequest, PurchaseEvent, PurchaseItem } from "@todo-app/shared/purchases";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
import { useToday } from "../hooks/useToday";
import { purchaseCount } from "../lib/addFromList";
import { updateItemSetting } from "../lib/api";
import { onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";
import type { ItemStores } from "../lib/itemStores";
import {
  formatPurchaseDay,
  LAPSED_TEXT,
  matchesQuery,
  productTypeName,
  purchaseSummary,
  sortItems,
  type PurchaseSort,
} from "../lib/purchaseSummary";
import {
  addPurchase,
  addPurchases,
  listPurchaseItems,
  removePurchaseEvent,
  removePurchaseItem,
} from "../lib/purchasesApi";
import { AddFromListForm, type AddFromListTab } from "./AddFromListForm";
import { AddPurchaseForm } from "./AddPurchaseForm";
import { CombineSuggestions } from "./CombineSuggestions";
import { Dialog } from "./Dialog";
import { PurchaseItemDetails, type ItemChanges } from "./PurchaseItemDetails";
import type { ProductToRate, Thumbs } from "./PurchaseProducts";

type Props = {
  onError: (message: string | null) => void;
  /** Where each item is bought, and the key a name counts under (useTodos' item settings). */
  itemStores: ItemStores;
  /** After a save to an item's settings: loads them again, so every store label follows. */
  onItemSettingsChanged: () => Promise<void>;
  /** The session's `features.receiptPhotos`: "Add several" can read a receipt's photos. */
  receiptPhotos: boolean;
  /** The session's `features.llm`: items that may be the same can be suggested to combine. */
  combineSuggestions: boolean;
};

const SORTS: Array<[PurchaseSort, string]> = [
  ["staples", "Staples first"],
  ["recent", "Most recent"],
];

/** How long typing in the search must pause before the result count is read out. */
const COUNT_ANNOUNCE_DELAY_MS = 700;

/** "1 item", "11 items". */
function itemCount(count: number): string {
  return `${count.toLocaleString("en")} ${count === 1 ? "item" : "items"}`;
}
const SKELETON_ROWS = 8;

/** Placeholder rows in the list's own card, each a real row's height, so nothing moves when the items arrive. */
function LoadingRows() {
  return (
    <section className="card purchase-list-card" aria-busy="true" aria-label="Items">
      <ul className="purchase-list" aria-hidden="true">
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <li key={index}>
            <span className="purchase-row purchase-skeleton-row">
              <span className="purchase-skeleton-bar name" style={{ width: `${14 + ((index * 7) % 12)}%` }} />
              <span className="purchase-skeleton-bar line" style={{ width: `${30 + ((index * 13) % 22)}%` }} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function PurchaseHistoryView({
  onError,
  itemStores,
  onItemSettingsChanged,
  receiptPhotos,
  combineSuggestions,
}: Props) {
  const [items, setItems] = useState<PurchaseItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Bumped to load the history again after a failure.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PurchaseSort>("staples");
  // The item whose dialog is open, and a number per opening to key it by, so each starts fresh.
  const [opened, setOpened] = useState<{ id: number; itemKey: string } | null>(null);
  const [lastOpening, setLastOpening] = useState(0);
  const [isAdding, setIsAdding] = useState(false);
  const [addOpening, setAddOpening] = useState(0);
  // The tab "Add several" is open on, and a number per opening so each starts fresh.
  const [addingFrom, setAddingFrom] = useState<AddFromListTab | null>(null);
  const [listOpening, setListOpening] = useState(0);
  // Whether "Items to combine" is open, and a number per opening so each asks afresh.
  const [isCombining, setIsCombining] = useState(false);
  const [combineOpening, setCombineOpening] = useState(0);
  // Each suggested combine's `into` setting as it was before, by `from`, so its Undo can put it back.
  const intoBefore = useRef(new Map<string, ItemSetting | undefined>());
  // The row focus goes to when a dialog closes and the control that opened it is gone.
  const focusAfterClose = useRef<string | null>(null);
  // Loads of the history started so far, the first and every reload. Only the
  // latest applies, so a slow first load can't put back a list from before a change.
  const loadCount = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const today = useToday();
  const canWrite = useCanWrite();
  const { announce } = useAnnouncer();

  useEffect(() => {
    let current = true;
    const thisLoad = ++loadCount.current;
    const isLatest = () => current && loadCount.current === thisLoad;
    listPurchaseItems().then(
      (loaded) => {
        if (!isLatest()) return;
        setItems(loaded);
        if (loadAttempt > 0) onError(null);
      },
      (error: unknown) => {
        if (isLatest()) {
          setLoadFailed(true);
          onError(toErrorMessage(error, "Unable to load your purchase history"));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [onError, loadAttempt]);

  function retryLoad() {
    setLoadFailed(false);
    setLoadAttempt((attempt) => attempt + 1);
  }

  // Back online after a load that failed: try again.
  const reloadIfFailed = useEffectEvent(() => {
    if (loadFailed) retryLoad();
  });
  useEffect(() => onReconnect(() => reloadIfFailed()), []);

  const visible = items
    ? sortItems(
        items.filter((item) => matchesQuery(item, query)),
        sort,
      )
    : [];
  const total = items?.length ?? 0;

  // The count, read once typing pauses rather than on every keystroke.
  const announceCount = useEffectEvent(() => {
    announce(visible.length ? `${visible.length} of ${itemCount(total)}` : "No items match");
  });
  useEffect(() => {
    if (!query.trim()) return;
    const timer = window.setTimeout(() => announceCount(), COUNT_ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  /**
   * Loads the history again after a change; null if that failed (reported,
   * and loaded again on reconnect). An answer a later load overtook isn't shown.
   */
  async function reloadItems(): Promise<PurchaseItem[] | null> {
    const thisLoad = ++loadCount.current;
    try {
      const loaded = await listPurchaseItems();
      if (loadCount.current === thisLoad) {
        setItems(loaded);
        setLoadFailed(false);
      }
      return loaded;
    } catch (error) {
      if (loadCount.current === thisLoad) {
        setLoadFailed(true);
        onError(toErrorMessage(error, "Unable to load your purchase history"));
      }
      return null;
    }
  }

  /** The row beside `itemKey` in the list as shown, for focus once that row is gone. */
  function neighborOf(itemKey: string): string | null {
    const index = visible.findIndex((item) => item.itemKey === itemKey);
    return (visible[index + 1] ?? visible[index - 1])?.itemKey ?? null;
  }

  function returnFocus(): HTMLElement | null {
    const key = focusAfterClose.current;
    focusAfterClose.current = null;
    const row = key ? listRef.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"]`) : null;
    return row ?? searchRef.current ?? document.querySelector<HTMLElement>(".purchase-empty .primary-button");
  }

  function openItem(itemKey: string) {
    const id = lastOpening + 1;
    setLastOpening(id);
    setOpened({ id, itemKey });
  }

  function openAdd() {
    setAddOpening((opening) => opening + 1);
    setIsAdding(true);
  }

  function openList(tab: AddFromListTab) {
    setListOpening((opening) => opening + 1);
    setAddingFrom(tab);
  }

  function openCombine() {
    setCombineOpening((opening) => opening + 1);
    setIsCombining(true);
  }

  const boughtKeys = new Set(items?.map((item) => item.itemKey));
  const isBought = (name: string) => boughtKeys.has(itemStores.keyOf(name));

  const openedItem = opened ? (items?.find((item) => item.itemKey === opened.itemKey) ?? null) : null;

  /**
   * Combines `itemKey` into `into`, the one way every combine is saved (by a
   * rename in the details, or a suggestion). Throws if the combine failed;
   * answers a warning if only the name after it did, else null.
   */
  async function combineItems(itemKey: string, into: { itemKey: string; displayName: string }): Promise<string | null> {
    await updateItemSetting({ itemKey, mergeInto: into.itemKey });
    // An item with no name of its own shows its newest purchase's text,
    // which after the combine can be this item's: its name is saved, so it
    // keeps the one the warning showed. After the merge, so a failure here
    // leaves the combine done and only the name to set, not a name pinned
    // with nothing combined.
    try {
      await updateItemSetting({ itemKey: into.itemKey, displayName: into.displayName });
      return null;
    } catch {
      return `Combined, but unable to keep the name ${into.displayName}`;
    }
  }

  /** A suggested pair's Combine: as a combine by hand, then the history and the stores loaded again. */
  async function combineSuggested(pair: CombineSuggestion): Promise<string | null> {
    const before = itemStores.settingOf(pair.into);
    const warning = await combineItems(pair.from, { itemKey: pair.into, displayName: pair.intoName });
    intoBefore.current.set(pair.from, before);
    await Promise.all([reloadItems(), onItemSettingsChanged()]);
    return warning;
  }

  /**
   * A suggested pair's Undo after Combine: the item's purchases move back to
   * it, and `into` gets back the name and store it had before. The combine
   * may have pinned its name and taken `from`'s store; nothing else was
   * combined into `from` (the server doesn't suggest such a pair), so no
   * other item moved. A store that was never set comes back as Kroger, which
   * reads the same.
   */
  async function uncombineSuggested(pair: CombineSuggestion): Promise<string | null> {
    await updateItemSetting({ itemKey: pair.from, mergeInto: null });
    let warning: string | null = null;
    if (intoBefore.current.has(pair.from)) {
      const before = intoBefore.current.get(pair.from);
      intoBefore.current.delete(pair.from);
      const restore: { displayName?: string | null; store?: string | null } = {};
      const name = before?.displayName ?? null;
      const store = before?.store ?? null;
      if (name !== pair.intoName) restore.displayName = name;
      if (store !== (itemStores.settingOf(pair.into)?.store ?? null)) restore.store = store;
      if (Object.keys(restore).length > 0) {
        try {
          await updateItemSetting({ itemKey: pair.into, ...restore });
        } catch {
          warning = `Undone, but unable to put back ${pair.intoName}'s name and store`;
        }
      }
    }
    await Promise.all([reloadItems(), onItemSettingsChanged()]);
    return warning;
  }

  async function saveItem(item: PurchaseItem, changes: ItemChanges): Promise<boolean> {
    let announcement: string;
    // Reported once the reload's error (if any) can't clear it.
    let warning: string | null = null;
    if (changes.kind === "combine") {
      const into = changes.into;
      try {
        warning = await combineItems(item.itemKey, into);
      } catch (error) {
        onError(toErrorMessage(error, "Unable to save this item"));
        return false;
      }
      focusAfterClose.current = into.itemKey;
      announcement = `${item.displayName} combined with ${into.displayName}`;
    } else {
      const { kind, ...fields } = changes;
      if (Object.keys(fields).length === 0) {
        setOpened(null);
        return true;
      }
      try {
        await updateItemSetting({ itemKey: item.itemKey, ...fields });
      } catch (error) {
        onError(toErrorMessage(error, "Unable to save this item"));
        return false;
      }
      announcement = `${fields.displayName ?? item.displayName} saved`;
    }
    // Cleared before the reload, so an error loading the history stays shown.
    onError(warning);
    await Promise.all([reloadItems(), onItemSettingsChanged()]);
    announce(announcement);
    setOpened(null);
    return true;
  }

  /**
   * Rates one of `item`'s products for the Kroger cart (Phase 7 T3), then
   * loads the settings again, so every screen has the rating. Answers the
   * item's settings as saved, or null when it failed.
   */
  async function rateProduct(item: PurchaseItem, product: ProductToRate, rating: Thumbs): Promise<ItemSetting | null> {
    let saved: ItemSetting;
    try {
      saved = await updateItemSetting({ itemKey: item.itemKey, productRating: { ...product, rating } });
    } catch (error) {
      onError(toErrorMessage(error, "Unable to save this rating"));
      return null;
    }
    onError(null);
    void onItemSettingsChanged();
    return saved;
  }

  async function removeEvent(item: PurchaseItem, purchase: PurchaseEvent): Promise<boolean> {
    const neighbor = neighborOf(item.itemKey);
    try {
      await removePurchaseEvent(purchase.id);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to remove that purchase"));
      return false;
    }
    onError(null);
    const loaded = await reloadItems();
    if (loaded && !loaded.some((candidate) => candidate.itemKey === item.itemKey)) {
      // That was its last purchase, so the item went with it.
      focusAfterClose.current = neighbor;
      setOpened(null);
      announce(`${item.displayName} removed: no purchases left`);
    } else {
      announce(`Purchase on ${formatPurchaseDay(purchase.at)} removed`);
    }
    return true;
  }

  async function removeItem(item: PurchaseItem): Promise<boolean> {
    const neighbor = neighborOf(item.itemKey);
    try {
      await removePurchaseItem(item.itemKey);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to remove this item"));
      return false;
    }
    onError(null);
    focusAfterClose.current = neighbor;
    await reloadItems();
    setOpened(null);
    announce(`${item.displayName} removed`);
    return true;
  }

  async function add(purchase: AddPurchaseRequest): Promise<boolean> {
    try {
      const added = await addPurchase(purchase);
      focusAfterClose.current = added.itemKey;
      onError(null);
      await reloadItems();
      setIsAdding(false);
      announce(`Added a purchase of ${purchase.name}`);
      return true;
    } catch (error) {
      onError(toErrorMessage(error, "Unable to add that purchase"));
      return false;
    }
  }

  async function addFromList(bulk: BulkPurchaseRequest, from: AddFromListTab): Promise<boolean> {
    try {
      await addPurchases(bulk);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to add those purchases"));
      return false;
    }
    onError(null);
    await reloadItems();
    setAddingFrom(null);
    announce(`Added ${purchaseCount(bulk.entries.length)}${from === "common" ? "" : " from the receipt"}`);
    return true;
  }

  const toolbar = (
    <div className="purchase-toolbar">
      <div className="purchase-search">
        <label htmlFor="purchase-search" className="sr-only">
          Search purchases
        </label>
        <input
          ref={searchRef}
          id="purchase-search"
          type="search"
          placeholder="Search by name or brand"
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <fieldset className="purchase-sort">
        <legend className="sr-only">Sort</legend>
        {SORTS.map(([key, label]) => (
          <label key={key} className={sort === key ? "active" : undefined}>
            <input type="radio" name="purchase-sort" checked={sort === key} onChange={() => setSort(key)} />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="purchase-actions">
        {combineSuggestions ? (
          <button type="button" className="ghost-button" disabled={!canWrite} onClick={openCombine}>
            Find items to combine
          </button>
        ) : null}
        <button type="button" className="ghost-button" disabled={!canWrite} onClick={() => openList("common")}>
          Add several
        </button>
        <button type="button" className="primary-button" disabled={!canWrite} onClick={openAdd}>
          Add a purchase
        </button>
      </div>
      <p className="purchase-count muted">
        {items === null
          ? "Loading items…"
          : query.trim()
            ? `${visible.length} of ${itemCount(total)}`
            : itemCount(total)}
      </p>
    </div>
  );

  let body: React.ReactNode;
  if (items === null) {
    body = loadFailed ? (
      <div className="empty-note">
        <p>Your purchase history couldn&apos;t load.</p>
        <button type="button" className="ghost-button" onClick={retryLoad}>
          Try again
        </button>
      </div>
    ) : (
      <>
        {toolbar}
        <LoadingRows />
      </>
    );
  } else if (items.length === 0) {
    body = (
      <section className="card purchase-empty" aria-labelledby="purchase-empty-heading">
        <h3 id="purchase-empty-heading">Nothing bought yet</h3>
        <p>
          Your history fills in as you shop: each thing you check off on Groceries counts as one purchase, and so does
          anything you add here.
        </p>
        <p>
          Starting out? Tick what you usually buy, or paste a recent receipt, and you&apos;ll have a list in a few
          minutes.
        </p>
        <div className="purchase-actions">
          <button type="button" className="primary-button" disabled={!canWrite} onClick={() => openList("common")}>
            Start from common items
          </button>
          <button type="button" className="ghost-button" disabled={!canWrite} onClick={() => openList("receipt")}>
            Paste a receipt
          </button>
          <button type="button" className="ghost-button" disabled={!canWrite} onClick={openAdd}>
            Add a purchase
          </button>
        </div>
      </section>
    );
  } else {
    body = (
      <>
        {toolbar}
        {visible.length ? (
          <section className="card purchase-list-card" aria-label="Items">
            <ul ref={listRef} className="purchase-list">
              {visible.map((item) => {
                const type = productTypeName(item.productTypeKey);
                const store = itemStores.storeOfKey(item.itemKey);
                return (
                  <li key={item.itemKey}>
                    <button
                      type="button"
                      className="purchase-row"
                      data-item={item.itemKey}
                      aria-haspopup="dialog"
                      onClick={() => openItem(item.itemKey)}
                    >
                      <span className="purchase-row-top">
                        <span className="purchase-row-name">{item.displayName}</span>
                        {type ? <span className="slot-tag">{type}</span> : null}
                      </span>
                      <span className="purchase-row-line">
                        {purchaseSummary(item, today)}
                        {store ? (
                          <>
                            {" · "}
                            <strong>at {store}</strong>
                          </>
                        ) : null}
                      </span>
                      {item.lapsed ? <span className="purchase-lapsed">{LAPSED_TEXT}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : (
          <div className="empty-note">
            <p>Nothing matches &ldquo;{query.trim()}&rdquo;.</p>
            <button
              type="button"
              className="ghost-button pref-small-button"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              Clear search
            </button>
          </div>
        )}
      </>
    );
  }

  const openedStore = openedItem ? itemStores.storeOfKey(openedItem.itemKey) : null;

  return (
    <section className="board single-column purchase-board">
      {body}

      <Dialog
        open={openedItem !== null}
        onClose={() => setOpened(null)}
        title={openedItem?.displayName ?? ""}
        description={
          openedItem ? `${purchaseSummary(openedItem, today)}${openedStore ? ` · at ${openedStore}` : ""}` : undefined
        }
        width={640}
        returnFocus={returnFocus}
      >
        {openedItem && opened ? (
          <PurchaseItemDetails
            key={opened.id}
            item={openedItem}
            items={items ?? []}
            itemStores={itemStores}
            onSave={(changes) => saveItem(openedItem, changes)}
            onCancel={() => setOpened(null)}
            onRemoveEvent={(purchase) => removeEvent(openedItem, purchase)}
            onRemoveItem={() => removeItem(openedItem)}
            onRate={(product, rating) => rateProduct(openedItem, product, rating)}
            onError={onError}
          />
        ) : null}
      </Dialog>

      <Dialog
        open={isAdding}
        onClose={() => setIsAdding(false)}
        title="Add a purchase"
        width={520}
        returnFocus={returnFocus}
      >
        <AddPurchaseForm
          key={addOpening}
          items={items ?? []}
          keyOf={itemStores.keyOf}
          onAdd={add}
          onCancel={() => setIsAdding(false)}
        />
      </Dialog>

      <Dialog
        open={addingFrom !== null}
        onClose={() => setAddingFrom(null)}
        title="Add several"
        description="Each item you add counts as one purchase today."
        width={720}
        pinned
        returnFocus={returnFocus}
      >
        {addingFrom ? (
          <AddFromListForm
            key={listOpening}
            initialTab={addingFrom}
            isBought={isBought}
            kroger={itemStores.kroger}
            photos={receiptPhotos}
            onAdd={addFromList}
            onCancel={() => setAddingFrom(null)}
          />
        ) : null}
      </Dialog>

      <Dialog
        open={isCombining}
        onClose={() => setIsCombining(false)}
        title="Items to combine"
        description="Suggested by AI from your items' names. Nothing changes until you choose."
        width={640}
        returnFocus={returnFocus}
      >
        {isCombining ? (
          <CombineSuggestions
            key={combineOpening}
            onCombine={combineSuggested}
            onUncombine={uncombineSuggested}
            onDone={() => setIsCombining(false)}
          />
        ) : null}
      </Dialog>
    </section>
  );
}
