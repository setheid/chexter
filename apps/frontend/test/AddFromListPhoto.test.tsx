import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReceiptRow } from "@todo-app/shared/receipts";

import { AddFromListForm, type AddFromListTab } from "../src/components/AddFromListForm";
import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import { ApiError } from "../src/lib/api";
import * as purchasesApi from "../src/lib/purchasesApi";
import * as receiptPhotos from "../src/lib/receiptPhotos";
import { expectEveryFieldNamed } from "./fields";
import { goOffline } from "./offline";

/**
 * "Add several"'s Photo tab (Phase 6 T5), in each of its states: empty, with
 * photos, getting them ready, reading, an error, a spent budget, no items
 * found, and the rows. Making a photo ready and reading it are mocked: their
 * own tests are receiptPhotos.test.ts and the backend's route tests.
 */

vi.mock("../src/lib/purchasesApi", () => ({ readReceiptPhotos: vi.fn() }));
vi.mock("../src/lib/receiptPhotos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/receiptPhotos")>()),
  preparePhoto: vi.fn(),
}));
const read = vi.mocked(purchasesApi.readReceiptPhotos);
const prepare = vi.mocked(receiptPhotos.preparePhoto);

const ROWS: ReceiptRow[] = [
  {
    rawText: "KRO 2% RF MLK GAL",
    name: "2% reduced fat milk",
    brand: "Kroger",
    quantity: null,
    price: null,
    upc: null,
  },
  {
    rawText: "BANANAS",
    name: "Banana",
    brand: null,
    quantity: { numeric: 2.31, unit: "lb" },
    price: null,
    upc: "4011",
  },
];

let urls = 0;
const createObjectURL = vi.fn(() => `blob:photo-${++urls}`);
const revokeObjectURL = vi.fn();

beforeEach(() => {
  urls = 0;
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
  prepare.mockImplementation(async (file) => ({
    jpeg: new Blob(["jpeg"], { type: "image/jpeg" }),
    data: btoa(await (file as File).text()),
  }));
  read.mockResolvedValue(ROWS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function photo(name: string, type = "image/jpeg"): File {
  return new File([name], `${name}.jpg`, { type });
}

function renderForm({ initialTab = "photo", photos = true }: { initialTab?: AddFromListTab; photos?: boolean } = {}) {
  const onAdd = vi.fn(() => Promise.resolve(true));
  const user = userEvent.setup();
  const view = render(
    <LiveAnnouncer>
      <AddFromListForm
        initialTab={initialTab}
        isBought={() => false}
        kroger
        photos={photos}
        onAdd={onAdd}
        onCancel={vi.fn()}
      />
    </LiveAnnouncer>,
  );
  return { user, onAdd, view };
}

const chooser = () => screen.getByLabelText(/^Choose (more )?photos$/);
/** The tab's own status line (LiveAnnouncer's region is the page's other). */
const status = () => within(screen.getByRole("tabpanel")).getByRole("status");
const readButton = () => screen.getByRole("button", { name: /^Read(ing…| receipt)$/ });

describe("the Photo tab", () => {
  it("is there only with the model on", () => {
    const { view } = renderForm({ initialTab: "common", photos: false });
    expect(screen.queryByRole("tab", { name: "Photo" })).not.toBeInTheDocument();
    view.unmount();

    renderForm({ initialTab: "common" });
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Common items",
      "Paste a receipt",
      "Photo",
    ]);
  });

  it("is reached with the arrow keys, from the last tab to the first and back", async () => {
    const { user } = renderForm({ initialTab: "receipt" });
    screen.getByRole("tab", { name: "Paste a receipt" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Photo" })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Common items" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Photo" })).toHaveFocus();
  });

  it("starts empty: a named file input for images, and nothing to read", () => {
    renderForm();
    const input = chooser();
    expect(input).toHaveAttribute("type", "file");
    expect(input).toHaveAttribute("accept", "image/*");
    expect(input).toHaveAttribute("multiple");
    expect(input).toHaveAccessibleDescription(/The photos are read by AI and aren't kept/);
    expect(readButton()).toBeDisabled();
    expect(screen.queryByRole("list", { name: "Chosen photos" })).not.toBeInTheDocument();
    expectEveryFieldNamed();
  });

  it("shows each photo chosen with Remove, up to four, and says when more were chosen", async () => {
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a"), photo("b")]);

    const list = await screen.findByRole("list", { name: "Chosen photos" });
    expect(
      within(list)
        .getAllByRole("img")
        .map((image) => image.getAttribute("src")),
    ).toEqual(["blob:photo-1", "blob:photo-2"]);
    expect(within(list).getByRole("img", { name: "Part 2 of the receipt" })).toBeVisible();
    expect(readButton()).toBeEnabled();

    await user.upload(chooser(), [photo("c"), photo("d"), photo("e")]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Up to 4 photos can be read at a time, so 1 wasn't added.",
    );
    expect(within(list).getAllByRole("img")).toHaveLength(4);
    expect(prepare).toHaveBeenCalledTimes(4);
  });

  it("removes a photo and lets its thumbnail go, moving focus to the next one's Remove", async () => {
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a"), photo("b")]);
    await user.click(await screen.findByRole("button", { name: "Remove part 1" }));

    expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo-1");
    expect(screen.getAllByRole("img").map((image) => image.getAttribute("src"))).toEqual(["blob:photo-2"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove part 1" })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Remove part 1" }));
    await waitFor(() => expect(chooser()).toHaveFocus());
    expect(readButton()).toBeDisabled();
  });

  it("says what to do with a photo the browser can't read, and keeps the others", async () => {
    prepare.mockImplementation((file) =>
      (file as File).type === "image/heic"
        ? Promise.reject(new receiptPhotos.PhotoError(receiptPhotos.UNREADABLE_PHOTO_MESSAGE))
        : Promise.resolve({ jpeg: new Blob(["jpeg"]), data: "AAAA" }),
    );
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a"), photo("b", "image/heic")]);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This photo's format can't be read here. Take a screenshot of it, or save it as JPEG.",
    );
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("says both when a choice has more than fit and a photo it can't read", async () => {
    prepare.mockImplementation((file) =>
      (file as File).type === "image/heic"
        ? Promise.reject(new receiptPhotos.PhotoError(receiptPhotos.UNREADABLE_PHOTO_MESSAGE))
        : Promise.resolve({ jpeg: new Blob(["jpeg"]), data: "AAAA" }),
    );
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a"), photo("b")]);
    await screen.findByRole("list", { name: "Chosen photos" });
    await user.upload(chooser(), [photo("c", "image/heic"), photo("d"), photo("e"), photo("f")]);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(receiptPhotos.UNREADABLE_PHOTO_MESSAGE);
    expect(alert).toHaveTextContent("Up to 4 photos can be read at a time, so 2 weren't added.");
    expect(screen.getAllByRole("img")).toHaveLength(3);
  });

  it("says it's getting them ready while it does", async () => {
    let finish!: () => void;
    prepare.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ jpeg: new Blob(["jpeg"]), data: "AAAA" });
        }),
    );
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    expect(status()).toHaveTextContent("Getting the photos ready…");
    // The chooser keeps its focus, and ignores a press until they're ready.
    expect(chooser()).toHaveAttribute("aria-disabled", "true");
    expect(chooser()).toBeEnabled();
    await user.upload(chooser(), [photo("b")]);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(status()).toBeEmptyDOMElement();
    expect(chooser()).not.toHaveAttribute("aria-disabled");
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("reads them, says so while it does, keeping focus on Read receipt, then shows the rows", async () => {
    let answer!: (rows: ReceiptRow[]) => void;
    read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { user } = renderForm();
    await user.upload(chooser(), [photo("first"), photo("second")]);
    await screen.findByRole("list", { name: "Chosen photos" });

    await user.click(readButton());
    expect(read).toHaveBeenCalledWith([btoa("first"), btoa("second")]);
    expect(status()).toHaveTextContent("Reading your receipt…");
    expect(readButton()).toHaveTextContent("Reading…");
    expect(readButton()).toHaveAttribute("aria-disabled", "true");
    expect(readButton()).toHaveFocus();
    // Still focusable, so a phone's scrolling step has something to reach it by, but each press is ignored.
    expect(chooser()).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Remove part 1" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "Remove part 1" }));
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    // Pressed again while reading: nothing more is sent.
    await user.click(readButton());
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer(ROWS);
      await Promise.resolve();
    });
    expect(screen.getByRole("group", { name: "Found 2 items · 2 ticked" })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name for KRO 2% RF MLK GAL" })).toHaveFocus());
    expect(screen.getByRole("textbox", { name: "Brand for KRO 2% RF MLK GAL" })).toHaveValue("Kroger");
    expect(screen.getByText(/2\.31 lb/)).toBeVisible();
  });

  it("adds the rows ticked, as from a pasted receipt", async () => {
    const { user, onAdd } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await user.click(await screen.findByRole("button", { name: "Read receipt" }));
    await user.click(await screen.findByRole("checkbox", { name: "Add Banana" }));
    await user.click(screen.getByRole("button", { name: "Add 1 purchase" }));

    expect(onAdd).toHaveBeenCalledWith(
      {
        requestId: expect.any(String) as string,
        entries: [
          { name: "2% reduced fat milk", brand: "Kroger", quantity: null, rawText: "KRO 2% RF MLK GAL", upc: null },
        ],
      },
      "photo",
    );
  });

  it("goes back to the photos, still chosen, to read them again", async () => {
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await user.click(await screen.findByRole("button", { name: "Read receipt" }));
    await user.click(await screen.findByRole("button", { name: "← Change the photos" }));

    await waitFor(() => expect(chooser()).toHaveFocus());
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });

  it("keeps its photos and rows apart from a paste's while switching tabs", async () => {
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await user.click(await screen.findByRole("button", { name: "Read receipt" }));
    await screen.findByRole("group", { name: "Found 2 items · 2 ticked" });

    await user.click(screen.getByRole("tab", { name: "Paste a receipt" }));
    expect(screen.getByRole("textbox", { name: "Receipt text" })).toHaveValue("");
    await user.click(screen.getByRole("tab", { name: "Photo" }));
    expect(screen.getByRole("group", { name: "Found 2 items · 2 ticked" })).toBeVisible();
  });

  it("shows a preview's errors only after an Add on its own tab", async () => {
    const { user, onAdd } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await user.click(await screen.findByRole("button", { name: "Read receipt" }));
    await user.clear(await screen.findByRole("textbox", { name: "Name for BANANAS" }));

    await user.click(screen.getByRole("tab", { name: "Paste a receipt" }));
    await user.type(screen.getByRole("textbox", { name: "Receipt text" }), "LEMONS");
    await user.click(screen.getByRole("button", { name: "Read the receipt" }));
    await user.clear(await screen.findByRole("textbox", { name: "Name for LEMONS" }));
    await user.click(screen.getByRole("button", { name: "Add 1 purchase" }));
    expect(screen.getByText("Name an item, not only an amount")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Photo" }));
    expect(screen.queryByText("Name an item, not only an amount")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add 2 purchases" }));
    expect(screen.getByText("Name an item, not only an amount")).toBeVisible();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name for BANANAS" })).toHaveFocus());
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("says when no items were found", async () => {
    read.mockResolvedValue([]);
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await user.click(await screen.findByRole("button", { name: "Read receipt" }));

    expect(await screen.findByText(/No items found in those photos/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "← Change the photos" })).toHaveFocus());
  });

  it.each([
    ["an error", new ApiError(503, "The receipt reader isn't available right now. Try again later.")],
    [
      "a spent budget",
      new ApiError(429, "This month's budget for reading receipts is used up. It comes back on January 1."),
    ],
  ])("shows %s, keeping the photos to try again", async (_label, error) => {
    read.mockRejectedValue(error);
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await user.click(await screen.findByRole("button", { name: "Read receipt" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(error.message);
    expect(status()).toBeEmptyDOMElement();
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(readButton()).toBeEnabled();
    expect(readButton()).not.toHaveAttribute("aria-disabled");
  });

  it("can't choose or read offline", async () => {
    const { user } = renderForm();
    await user.upload(chooser(), [photo("a")]);
    await screen.findByRole("list", { name: "Chosen photos" });
    goOffline();

    expect(chooser()).toBeDisabled();
    expect(readButton()).toBeDisabled();
  });

  it("lets every thumbnail go when it closes", async () => {
    const { user, view } = renderForm();
    await user.upload(chooser(), [photo("a"), photo("b")]);
    await screen.findByRole("list", { name: "Chosen photos" });
    view.unmount();

    expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo-1");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:photo-2");
  });
});
