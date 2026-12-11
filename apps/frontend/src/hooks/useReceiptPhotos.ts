/**
 * The photos chosen on "Add several"'s Photo tab (Phase 6 T5): each made
 * ready to send as it's chosen (lib/receiptPhotos.ts), shown by a `blob:`
 * thumbnail of the JPEG that will be sent, and read together as one receipt.
 * The thumbnails' URLs are let go when a photo is removed and when the form
 * closes.
 */
import { useEffect, useRef, useState } from "react";

import { RECEIPT_PHOTOS_MAX, type ReceiptRow } from "@todo-app/shared/receipts";

import { toErrorMessage } from "../lib/errors";
import { readReceiptPhotos } from "../lib/purchasesApi";
import { PhotoError, preparePhoto, UNREADABLE_PHOTO_MESSAGE, type PreparedPhoto } from "../lib/receiptPhotos";

export type ChosenPhoto = { id: number; url: string; data: string };

/** Why some of the photos chosen weren't added: more than fit. */
export function tooManyPhotosMessage(left: number): string {
  return `Up to ${RECEIPT_PHOTOS_MAX} photos can be read at a time, so ${left === 1 ? "1 wasn't" : `${left} weren't`} added.`;
}

/** Why photos chosen while others are made ready weren't added (the chooser ignores the press then). */
export const PREPARING_PHOTOS_MESSAGE = "Wait for the photos to be ready, then choose more.";

export function useReceiptPhotos() {
  const [photos, setPhotos] = useState<ChosenPhoto[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextId = useRef(0);
  // Every thumbnail URL not yet let go, and whether the form is still open: photos made
  // ready after it closed get no URL.
  const urls = useRef(new Set<string>());
  const open = useRef(true);

  useEffect(() => {
    const held = urls.current;
    open.current = true;
    return () => {
      open.current = false;
      for (const url of held) URL.revokeObjectURL(url);
      held.clear();
    };
  }, []);

  /** Makes `files` ready and adds them, as many as fit; says why any weren't. */
  async function add(files: readonly File[]) {
    if (reading) return;
    if (preparing) {
      setError(PREPARING_PHOTOS_MESSAGE);
      return;
    }
    const room = Math.max(0, RECEIPT_PHOTOS_MAX - photos.length);
    const taken = files.slice(0, room);
    setError(null);
    setPreparing(true);
    const ready: PreparedPhoto[] = [];
    let failure: string | null = null;
    for (const file of taken) {
      try {
        ready.push(await preparePhoto(file));
      } catch (caught) {
        failure = caught instanceof PhotoError ? caught.message : UNREADABLE_PHOTO_MESSAGE;
      }
    }
    // Closed while they were made ready: nothing to show them in.
    if (!open.current) return;
    const added = ready.map(({ jpeg, data }): ChosenPhoto => {
      const url = URL.createObjectURL(jpeg);
      urls.current.add(url);
      return { id: nextId.current++, url, data };
    });
    setPhotos((current) => [...current, ...added]);
    setPreparing(false);
    const left = files.length - taken.length;
    const messages = [failure, left > 0 ? tooManyPhotosMessage(left) : null].filter((message) => message !== null);
    setError(messages.length ? messages.join(" ") : null);
  }

  function remove(id: number) {
    const photo = photos.find((each) => each.id === id);
    if (!photo || reading) return;
    URL.revokeObjectURL(photo.url);
    urls.current.delete(photo.url);
    setPhotos((current) => current.filter((each) => each.id !== id));
    setError(null);
  }

  /** The photos' rows, or null when they couldn't be read (the error says why). */
  async function read(): Promise<ReceiptRow[] | null> {
    if (reading || preparing || photos.length === 0) return null;
    setReading(true);
    setError(null);
    try {
      return await readReceiptPhotos(photos.map((photo) => photo.data));
    } catch (caught) {
      setError(toErrorMessage(caught, "Those photos couldn't be read. Try again."));
      return null;
    } finally {
      setReading(false);
    }
  }

  return { photos, preparing, reading, error, add, remove, read };
}

export type ReceiptPhotos = ReturnType<typeof useReceiptPhotos>;
