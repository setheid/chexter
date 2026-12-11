import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RECEIPT_PHOTO_MAX_BYTES } from "@todo-app/shared/receipts";

import {
  PHOTO_TOO_LARGE_MESSAGE,
  PhotoError,
  preparePhoto,
  scaledSize,
  UNREADABLE_PHOTO_MESSAGE,
} from "../src/lib/receiptPhotos";

describe("scaledSize", () => {
  it.each([
    ["a phone photo, tall", 3024, 4032, { width: 1500, height: 2000 }],
    ["a phone photo, wide", 4032, 3024, { width: 2000, height: 1500 }],
    ["a long screenshot", 1179, 7000, { width: 337, height: 2000 }],
    ["one already small enough", 800, 1200, { width: 800, height: 1200 }],
    ["one exactly at the edge", 2000, 1000, { width: 2000, height: 1000 }],
    ["a sliver", 10, 100_000, { width: 1, height: 2000 }],
  ])("%s", (_label, width, height, expected) => {
    expect(scaledSize(width, height)).toEqual(expected);
  });
});

describe("preparePhoto", () => {
  /** What the canvas was asked for: its size, and each encoding. */
  let drawn: { width: number; height: number; fills: string[]; encodings: [string | undefined, number | undefined][] };
  /** The sizes of the JPEGs toBlob makes, one per encoding; the last repeats. */
  let jpegSizes: number[];
  const close = vi.fn();

  /** A 2D context that notes the canvas's size when the photo is drawn, and each fill. */
  function contextFor(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    return {
      set fillStyle(value: string) {
        drawn.fills.push(value);
      },
      fillRect: vi.fn(),
      drawImage: vi.fn(() => {
        drawn.width = canvas.width;
        drawn.height = canvas.height;
      }),
    } as unknown as CanvasRenderingContext2D;
  }

  beforeEach(() => {
    drawn = { width: 0, height: 0, fills: [], encodings: [] };
    jpegSizes = [1000];
    close.mockClear();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn((file: Blob) =>
        file.type === "image/heic"
          ? Promise.reject(new DOMException("The source image could not be decoded.", "InvalidStateError"))
          : Promise.resolve({ width: 3024, height: 4032, close }),
      ),
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return contextFor(this);
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback, type, quality) => {
      drawn.encodings.push([type, quality]);
      const size = jpegSizes[Math.min(drawn.encodings.length, jpegSizes.length) - 1];
      callback(new Blob([new Uint8Array(size)], { type: "image/jpeg" }));
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws the photo at most 2,000 px on its long edge, on white, as a JPEG at 0.85", async () => {
    const { jpeg, data } = await preparePhoto(new Blob(["photo"], { type: "image/jpeg" }));

    expect(drawn).toMatchObject({ width: 1500, height: 2000, fills: ["#fff"], encodings: [["image/jpeg", 0.85]] });
    expect(jpeg.type).toBe("image/jpeg");
    expect(jpeg.size).toBe(1000);
    expect(atob(data)).toHaveLength(1000);
    expect(close).toHaveBeenCalled();
  });

  it("tries a lower quality when the JPEG is over the server's limit", async () => {
    jpegSizes = [RECEIPT_PHOTO_MAX_BYTES + 1, 900_000];
    const { jpeg } = await preparePhoto(new Blob(["photo"], { type: "image/png" }));
    expect(drawn.encodings).toEqual([
      ["image/jpeg", 0.85],
      ["image/jpeg", 0.7],
    ]);
    expect(jpeg.size).toBe(900_000);
  });

  it("says so when even the lowest quality is too large", async () => {
    jpegSizes = [RECEIPT_PHOTO_MAX_BYTES + 1];
    await expect(preparePhoto(new Blob(["photo"], { type: "image/jpeg" }))).rejects.toThrow(PHOTO_TOO_LARGE_MESSAGE);
  });

  it("says what to do when the browser can't decode the photo", async () => {
    const failure = preparePhoto(new Blob(["photo"], { type: "image/heic" }));
    await expect(failure).rejects.toBeInstanceOf(PhotoError);
    await expect(failure).rejects.toThrow(UNREADABLE_PHOTO_MESSAGE);
  });
});
