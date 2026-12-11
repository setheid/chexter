/**
 * Receipt photos on Purchase history (Phase 6 T5), made ready to send in the
 * browser: each is decoded, scaled to at most RECEIPT_PHOTO_MAX_EDGE pixels
 * on its long edge and encoded as JPEG on a canvas. That turns HEIC into JPEG
 * where the browser can decode it (iOS Safari can, desktop Chrome can't),
 * keeps each photo well under the server's 1.5 MB, and drops the photo's
 * metadata, where it was taken included. Only the lazy Purchase history
 * screen imports this module.
 */
import { RECEIPT_PHOTO_MAX_BYTES, RECEIPT_PHOTO_MAX_EDGE, RECEIPT_PHOTO_QUALITY } from "@todo-app/shared/receipts";

export const UNREADABLE_PHOTO_MESSAGE =
  "This photo's format can't be read here. Take a screenshot of it, or save it as JPEG.";
export const PHOTO_TOO_LARGE_MESSAGE = "This photo is too large to send. Take a screenshot of it instead.";

/** A photo that couldn't be made ready; its message says what to do instead. */
export class PhotoError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PhotoError";
  }
}

/** A photo ready to send: the JPEG (for its thumbnail) and its base64. */
export type PreparedPhoto = { jpeg: Blob; data: string };

/**
 * The size a `width` × `height` image is drawn at: its long edge at most
 * `maxEdge`, in proportion, never scaled up, at least a pixel each way.
 */
export function scaledSize(
  width: number,
  height: number,
  maxEdge: number = RECEIPT_PHOTO_MAX_EDGE,
): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Lower qualities to try when a photo at the usual one is over the server's limit. */
const FALLBACK_QUALITIES = [0.7, 0.55];

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result;
      if (typeof url === "string") resolve(url.slice(url.indexOf(",") + 1));
      else reject(new Error("The photo couldn't be read"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("The photo couldn't be read"));
    reader.readAsDataURL(blob);
  });
}

/** `file` as a JPEG ready to send, or a PhotoError saying why it can't be. */
export async function preparePhoto(file: Blob): Promise<PreparedPhoto> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch (error) {
    throw new PhotoError(UNREADABLE_PHOTO_MESSAGE, { cause: error });
  }
  const { width, height } = scaledSize(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new PhotoError(UNREADABLE_PHOTO_MESSAGE);
  }
  // JPEG has no transparency: a screenshot's clear pixels would otherwise turn black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  for (const quality of [RECEIPT_PHOTO_QUALITY, ...FALLBACK_QUALITIES]) {
    const jpeg = await toJpeg(canvas, quality);
    if (!jpeg) throw new PhotoError(UNREADABLE_PHOTO_MESSAGE);
    if (jpeg.size <= RECEIPT_PHOTO_MAX_BYTES) return { jpeg, data: await base64Of(jpeg) };
  }
  throw new PhotoError(PHOTO_TOO_LARGE_MESSAGE);
}
