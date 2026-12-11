/**
 * "Add several" on Purchase history (Phase 4 T11): many purchases at
 * once, from the common items, a pasted receipt or (with the model on,
 * Phase 6 T5) photos of a receipt, each counting as one purchase today. A
 * tab each; a receipt is two steps, paste or photos then check, so the rows
 * get the whole dialog. Ticks, brands, the text, the photos and the rows are
 * kept while switching tabs, and dropped when the dialog closes (it is keyed
 * per opening). Lives in a pinned Dialog: the tabs, intro and footer stay put
 * and only the list scrolls.
 */
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import type { BulkPurchaseEntry, BulkPurchaseRequest } from "@todo-app/shared/purchases";
import { RECEIPT_TEXT_MAX_LENGTH } from "@todo-app/shared/receipts";

import { useCanWrite } from "../hooks/useConnectivity";
import { useReceiptPhotos } from "../hooks/useReceiptPhotos";
import {
  addLabel,
  bulkRequest,
  commonEntries,
  editableRows,
  receiptEntries,
  rowError,
  rowsFrom,
  tooMany,
  type EditableRow,
} from "../lib/addFromList";
import { CommonItemsChecklist } from "./CommonItemsChecklist";
import { TextAreaField } from "./FormField";
import { PHOTO_INPUT_ID, photoRemoveId, ReceiptPhotoStep } from "./ReceiptPhotoStep";
import { ReceiptRows, rowNameId } from "./ReceiptRows";
import "./AddFromListForm.css";

export type AddFromListTab = "common" | "receipt" | "photo";

type Props = {
  /** The tab it opens on: the empty state's buttons pick one. */
  initialTab: AddFromListTab;
  /** Whether an item of this name is already in the history. */
  isBought: (name: string) => boolean;
  /** Whether the user shops at Kroger (ItemStores' `kroger`): the receipt hint says where Kroger keeps one. */
  kroger: boolean;
  /** The session's `features.receiptPhotos`: receipts can be read from photos, on a tab of their own. */
  photos: boolean;
  /** Adds them; false when that failed (reported), and the form stays as it was. */
  onAdd: (request: BulkPurchaseRequest, from: AddFromListTab) => Promise<boolean>;
  onCancel: () => void;
};

const TABS: Array<[AddFromListTab, string]> = [
  ["common", "Common items"],
  ["receipt", "Paste a receipt"],
  ["photo", "Photo"],
];

const RECEIPT_TEXT_ID = "add-list-receipt-text";
const CHANGE_TEXT_ID = "add-list-change-text";
const CHANGE_PHOTOS_ID = "add-list-change-photos";

const KROGER_RECEIPT_HINT =
  "On Kroger's website, go to Purchase History, open a purchase's details and choose Receipt. Select all of it, " +
  "copy, and paste it here. You can fix the names on the next step.";
const RECEIPT_HINT =
  "Copy the text of a receipt or an online order from your store's website or app, and paste it here. " +
  "You can fix the names on the next step.";

export function AddFromListForm({ initialTab, isBought, kroger, photos: photosOn, onAdd, onCancel }: Props) {
  const tabs = photosOn ? TABS : TABS.filter(([key]) => key !== "photo");
  const [tab, setTab] = useState(initialTab);
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [text, setText] = useState("");
  // Null until the text is read: then the rows to check. The same for the photos.
  const [pastedRows, setPastedRows] = useState<EditableRow[] | null>(null);
  const [photoRows, setPhotoRows] = useState<EditableRow[] | null>(null);
  const photos = useReceiptPhotos();
  // Each preview's errors show once an Add on its own tab has found one.
  const [errorsShown, setErrorsShown] = useState<Partial<Record<AddFromListTab, boolean>>>({});
  const showErrors = errorsShown[tab] ?? false;
  const [saving, setSaving] = useState(false);
  // The last add sent: sending the same entries again after a failure is a retry of it.
  const lastRequest = useRef<BulkPurchaseRequest | null>(null);
  const tabRefs = useRef<Partial<Record<AddFromListTab, HTMLButtonElement | null>>>({});
  // The element to focus once the next render is on screen (a step's first field, a row with an error).
  const focusNext = useRef<string | null>(null);
  const canWrite = useCanWrite();
  const off = saving || !canWrite;

  useEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  });

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = tabs.findIndex(([key]) => key === tab);
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (index + last) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    const key = tabs[next][0];
    setTab(key);
    tabRefs.current[key]?.focus();
  }

  function readReceipt() {
    const read = rowsFrom(text);
    setPastedRows(read);
    setErrorsShown((shown) => ({ ...shown, receipt: false }));
    focusNext.current = read.length ? rowNameId(read[0].id) : CHANGE_TEXT_ID;
  }

  async function readPhotos() {
    if (!canWrite) return;
    const read = await photos.read();
    if (!read) return;
    const rows = editableRows(read);
    setPhotoRows(rows);
    setErrorsShown((shown) => ({ ...shown, photo: false }));
    focusNext.current = rows.length ? rowNameId(rows[0].id) : CHANGE_PHOTOS_ID;
  }

  /** Removes a photo; focus goes to the next one's Remove, or the one before's, or the choose button. */
  function removePhoto(id: number) {
    const index = photos.photos.findIndex((photo) => photo.id === id);
    const after = photos.photos[index + 1] ?? photos.photos[index - 1];
    photos.remove(id);
    focusNext.current = after ? photoRemoveId(after.id) : PHOTO_INPUT_ID;
  }

  function changeText() {
    setPastedRows(null);
    focusNext.current = RECEIPT_TEXT_ID;
  }

  function changePhotos() {
    setPhotoRows(null);
    focusNext.current = PHOTO_INPUT_ID;
  }

  const rows = tab === "photo" ? photoRows : tab === "receipt" ? pastedRows : null;
  const setRows = tab === "photo" ? setPhotoRows : setPastedRows;

  function changeRow(id: number, change: Partial<EditableRow>) {
    setRows((current) => current?.map((row) => (row.id === id ? { ...row, ...change } : row)) ?? null);
  }

  async function save(entries: BulkPurchaseEntry[], from: AddFromListTab) {
    setSaving(true);
    lastRequest.current = bulkRequest(entries, lastRequest.current);
    const added = await onAdd(lastRequest.current, from);
    if (!added) setSaving(false);
  }

  function addCommon(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entries = commonEntries(ticked);
    if (entries.length && !off) void save(entries, "common");
  }

  function addRows(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rows || off) return;
    const entries = receiptEntries(rows);
    if (!entries.length || tooMany(entries.length)) return;
    const bad = rows.find((row) => rowError(row));
    if (bad) {
      if (showErrors) {
        document.getElementById(rowNameId(bad.id))?.focus();
      } else {
        focusNext.current = rowNameId(bad.id);
        setErrorsShown((shown) => ({ ...shown, [tab]: true }));
      }
      return;
    }
    void save(entries, tab);
  }

  let panel: React.ReactNode;
  if (tab === "common") {
    const count = Object.keys(ticked).length;
    panel = (
      <form className="add-list-panel" noValidate aria-busy={saving || undefined} onSubmit={addCommon}>
        <p className="muted add-list-intro">Tick what you buy most weeks. A brand is optional.</p>
        <div className="add-list-scroll">
          <CommonItemsChecklist
            ticked={ticked}
            isBought={isBought}
            autofocus={initialTab === "common"}
            disabled={off}
            onChange={setTicked}
          />
        </div>
        <Footer count={count} saving={saving} canWrite={canWrite} onCancel={onCancel} />
      </form>
    );
  } else if (tab === "photo" && rows === null) {
    panel = (
      <ReceiptPhotoStep
        photos={photos}
        canWrite={canWrite}
        autofocus={initialTab === "photo"}
        onRemove={removePhoto}
        onRead={() => void readPhotos()}
        onCancel={onCancel}
      />
    );
  } else if (rows === null) {
    panel = (
      <div className="add-list-panel">
        <div className="add-list-scroll plain">
          <TextAreaField
            id={RECEIPT_TEXT_ID}
            label="Receipt text"
            fieldClassName="field-stack"
            hint={kroger ? KROGER_RECEIPT_HINT : RECEIPT_HINT}
            rows={10}
            maxLength={RECEIPT_TEXT_MAX_LENGTH}
            value={text}
            disabled={!canWrite}
            data-autofocus={initialTab === "receipt" ? true : undefined}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <div className="add-list-footer">
          <div className="composer-actions">
            <button type="button" className="ghost-button" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="primary-button" disabled={!text.trim() || !canWrite} onClick={readReceipt}>
              Read the receipt
            </button>
          </div>
        </div>
      </div>
    );
  } else {
    const count = rows.filter((row) => row.include).length;
    panel = (
      <form className="add-list-panel" noValidate aria-busy={saving || undefined} onSubmit={addRows}>
        {tab === "photo" ? (
          <button
            id={CHANGE_PHOTOS_ID}
            type="button"
            className="ghost-button pref-small-button add-list-back"
            onClick={changePhotos}
          >
            ← Change the photos
          </button>
        ) : (
          <button
            id={CHANGE_TEXT_ID}
            type="button"
            className="ghost-button pref-small-button add-list-back"
            onClick={changeText}
          >
            ← Change the text
          </button>
        )}
        {rows.length ? (
          <p className="muted add-list-intro">
            Check each name: it&apos;s what the item will be called in your history.
          </p>
        ) : null}
        <div className="add-list-scroll">
          {rows.length ? (
            <ReceiptRows rows={rows} showErrors={showErrors} disabled={off} onChange={changeRow} />
          ) : (
            <div className="empty-note">
              <p>
                {tab === "photo"
                  ? "No items found in those photos. Try a clearer photo of the receipt's items, or paste its text."
                  : "No items found in that text. Paste the lines that name what you bought, or add purchases one at a time."}
              </p>
            </div>
          )}
        </div>
        <Footer count={count} saving={saving} canWrite={canWrite} message={tooMany(count)} onCancel={onCancel} />
      </form>
    );
  }

  return (
    <div className="add-list">
      <div className="add-list-tabs" role="tablist" aria-label="Add from">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            ref={(element) => {
              tabRefs.current[key] = element;
            }}
            type="button"
            role="tab"
            id={`add-list-tab-${key}`}
            aria-selected={tab === key}
            aria-controls="add-list-tabpanel"
            tabIndex={tab === key ? 0 : -1}
            className={tab === key ? "add-list-tab active" : "add-list-tab"}
            onClick={() => setTab(key)}
            onKeyDown={onTabKey}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="add-list-tabpanel" aria-labelledby={`add-list-tab-${tab}`} className="add-list-tabpanel">
        {panel}
      </div>
    </div>
  );
}

function Footer({
  count,
  saving,
  canWrite,
  message,
  onCancel,
}: {
  count: number;
  saving: boolean;
  canWrite: boolean;
  /** Why it can't be added yet, shown above the buttons. */
  message?: string | null;
  onCancel: () => void;
}) {
  return (
    <div className="add-list-footer">
      {message ? (
        <p className="field-error add-list-footer-message" role="status">
          {message}
        </p>
      ) : null}
      <div className="composer-actions">
        {/* Not in the fields' fieldset: Cancel works offline and while adding. */}
        <button type="button" className="ghost-button" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="primary-button"
          disabled={saving || !canWrite || count === 0 || Boolean(message)}
        >
          {addLabel(count, saving)}
        </button>
      </div>
    </div>
  );
}
