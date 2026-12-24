import { describe, expect, it } from "vitest";

import type { CartLine } from "@todo-app/shared/cart-runs";

import { sendResultText, sentLines } from "../src/lib/cartFormat";
import { addedMilk, refusedSoda, sentLine, unconfirmedCrackers, unsentButter } from "./fixtures/cartRuns";

/** The groups with a line in them, and which. */
function groupsOf(lines: CartLine[], status = "sendStopped") {
  return Object.fromEntries(
    Object.entries(sentLines({ lines, status }))
      .filter(([, grouped]) => grouped.length > 0)
      .map(([group, grouped]) => [group, grouped.map((line) => line.id)]),
  );
}

describe("sentLines", () => {
  const pending = sentLine({ id: "pending", title: "Rice", sendResult: "pending" });
  const queued = sentLine({ id: "queued", title: "Beans", sendResult: "queued" });

  it("sorts a settled run's lines by what became of each", () => {
    expect(groupsOf([addedMilk, refusedSoda, unconfirmedCrackers, unsentButter])).toEqual({
      added: ["milk"],
      rejected: ["soda"],
      unknown: ["crackers"],
      rest: ["butter"],
    });
  });

  it("keeps what Kroger answered once the task is done, and drops what's left to confirm or send", () => {
    const done = [addedMilk, refusedSoda, unconfirmedCrackers, unsentButter].map((line) => ({
      ...line,
      taskActive: false,
    }));
    expect(groupsOf(done)).toEqual({ added: ["milk"], rejected: ["soda"], done: ["crackers", "butter"] });
  });

  it("while sending, lines on their way are being added; settled, a call never answered is unconfirmed", () => {
    expect(groupsOf([pending, queued, unsentButter], "sending")).toEqual({
      adding: ["pending", "queued"],
      rest: ["butter"],
    });
    expect(groupsOf([pending, queued])).toEqual({ unknown: ["pending"], rest: ["queued"] });
  });

  it("on a sent cart, an unconfirmed or unsent line whose task is reopened leaves nothing to confirm or send", () => {
    const skipped = sentLine({ id: "skipped", title: "Garlic", status: "skipped", skipReason: "haveIt" });
    expect(groupsOf([addedMilk, refusedSoda, unconfirmedCrackers, unsentButter, skipped], "sentToCart")).toEqual({
      added: ["milk"],
      rejected: ["soda"],
      reopened: ["crackers", "butter"],
      leftOut: ["skipped"],
    });
  });

  it("leaves out what Send the rest wouldn't send: skipped, still needing a look, or with no product", () => {
    expect(
      groupsOf([
        sentLine({ id: "skipped", title: "Garlic", status: "skipped", skipReason: "haveIt" }),
        sentLine({ id: "look", title: "Butter", status: "needsReview", reviewReason: "noAmount" }),
        sentLine({ id: "none", title: "Salmon", selected: null }),
      ]),
    ).toEqual({ leftOut: ["skipped", "look", "none"] });
  });
});

describe("sendResultText", () => {
  it("reads as not sent with no result, or one this build doesn't know", () => {
    expect(sendResultText("added")).toBe("Added");
    expect(sendResultText(null)).toBe("Not sent");
    expect(sendResultText("toString")).toBe("Not sent");
  });
});
