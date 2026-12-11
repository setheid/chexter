/**
 * "Add several"'s Photo tab, before the rows (Phase 6 T5): choose up to
 * RECEIPT_PHOTOS_MAX photos of a paper receipt, or screenshots of an online
 * order's receipt, see each as a thumbnail with Remove, and read them. On a
 * phone, choosing offers the camera too. The rows then come into the same
 * preview as a paste's (AddFromListForm).
 *
 * The file input is the control, hidden as .sr-only hides, so it keeps its
 * name and keyboard focus; its label is drawn as the button, and shows the
 * input's focus. While the photos are read, Read receipt, the input and each
 * Remove are aria-disabled rather than disabled, and ignore their presses: a
 * keyboard user's focus stays where it was, and the step's scrolling region
 * (it scrolls on a phone) still holds something to reach it by. While chosen
 * photos are made ready, the input is aria-disabled the same way.
 */
import { RECEIPT_PHOTOS_MAX } from "@todo-app/shared/receipts";

import type { ReceiptPhotos } from "../hooks/useReceiptPhotos";

type Props = {
  photos: ReceiptPhotos;
  canWrite: boolean;
  /** Focus the choose button when the dialog opens (it opened on this tab). */
  autofocus: boolean;
  onRemove: (id: number) => void;
  onRead: () => void;
  onCancel: () => void;
};

export const PHOTO_INPUT_ID = "add-list-photo-input";
const HINT_ID = "add-list-photo-hint";

/** The id of a photo's Remove button, to focus it. */
export function photoRemoveId(id: number): string {
  return `add-list-photo-${id}-remove`;
}

export function ReceiptPhotoStep({ photos, canWrite, autofocus, onRemove, onRead, onCancel }: Props) {
  const { photos: chosen, preparing, reading, error } = photos;
  const busy = preparing || reading;
  const status = preparing ? "Getting the photos ready…" : reading ? "Reading your receipt…" : "";
  return (
    <div className="add-list-panel" aria-busy={reading || undefined}>
      <div className="add-list-scroll plain add-list-photo-step">
        <p id={HINT_ID} className="muted add-list-intro">
          Take a photo of a paper receipt, or choose screenshots of an online order&apos;s receipt: up to{" "}
          {RECEIPT_PHOTOS_MAX} images of one receipt. The photos are read by AI and aren&apos;t kept. You can fix the
          names on the next step.
        </p>
        <div className="add-list-photo-choose">
          <input
            id={PHOTO_INPUT_ID}
            type="file"
            accept="image/*"
            multiple
            className="sr-only add-list-photo-input"
            disabled={!canWrite}
            aria-disabled={busy || undefined}
            aria-describedby={HINT_ID}
            data-autofocus={autofocus || undefined}
            onClick={(event) => {
              // Photos chosen now would wait on the ones being made ready or read; the label's press comes here too.
              if (busy) event.preventDefault();
            }}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              // Emptied, so choosing the same photo again (after removing it) is a change.
              event.target.value = "";
              if (files.length) void photos.add(files);
            }}
          />
          <label htmlFor={PHOTO_INPUT_ID} className="ghost-button add-list-photo-button">
            {chosen.length ? "Choose more photos" : "Choose photos"}
          </label>
        </div>
        {chosen.length ? (
          <ul className="add-list-photos" aria-label="Chosen photos">
            {chosen.map((photo, index) => (
              <li key={photo.id} className="add-list-photo">
                <img src={photo.url} alt={`Part ${index + 1} of the receipt`} />
                <button
                  id={photoRemoveId(photo.id)}
                  type="button"
                  className="ghost-button pref-small-button"
                  aria-disabled={reading || undefined}
                  aria-label={`Remove part ${index + 1}`}
                  onClick={() => {
                    if (!reading) onRemove(photo.id);
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <p role="status" className="add-list-photo-status">
          {status}
        </p>
        {error ? (
          <p className="field-error add-list-photo-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="add-list-footer">
        <div className="composer-actions">
          <button type="button" className="ghost-button" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canWrite || chosen.length === 0}
            aria-disabled={preparing || reading || undefined}
            onClick={onRead}
          >
            {reading ? "Reading…" : "Read receipt"}
          </button>
        </div>
      </div>
    </div>
  );
}
