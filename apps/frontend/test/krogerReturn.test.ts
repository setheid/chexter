import { afterEach, describe, expect, it } from "vitest";

import {
  KROGER_OUTCOME_PARAM,
  KROGER_RETURN_PARAM,
  KROGER_RETURN_TO,
  KROGER_SIGN_IN_OUTCOMES,
} from "@todo-app/shared/kroger-connection";

import { takeKrogerReturnFromLocation } from "../src/lib/krogerReturn";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

const MESSAGES = {
  linked: "Kroger connected.",
  declined: "You didn't connect Kroger.",
  failed: "Kroger couldn't be connected. Try again.",
};

describe("takeKrogerReturnFromLocation", () => {
  // From the contract's own names, which the module writes out to keep its schemas out of the entry chunk.
  it.each(KROGER_SIGN_IN_OUTCOMES.flatMap((outcome) => KROGER_RETURN_TO.map((view) => ({ outcome, view }))))(
    "reads $outcome, back to $view, and takes it off the address",
    ({ outcome, view }) => {
      window.history.replaceState(null, "", `/?${KROGER_OUTCOME_PARAM}=${outcome}&${KROGER_RETURN_PARAM}=${view}`);
      const historyLength = window.history.length;

      expect(takeKrogerReturnFromLocation()).toEqual({
        view,
        message: MESSAGES[outcome],
        failed: outcome === "failed",
      });
      expect(window.location.href).toBe(`${window.location.origin}/`);
      expect(window.history.length).toBe(historyLength);
      // Once: the next read finds nothing.
      expect(takeKrogerReturnFromLocation()).toBeNull();
    },
  );

  it("leaves the rest of the address alone", () => {
    window.history.replaceState(null, "", "/?a=1&kroger=linked&return=cart#main");
    takeKrogerReturnFromLocation();
    expect(window.location.search).toBe("?a=1");
    expect(window.location.hash).toBe("#main");
  });

  it("reads an outcome it doesn't know as failed, and a place it doesn't as Preferences", () => {
    window.history.replaceState(null, "", "/?kroger=other&return=elsewhere");
    expect(takeKrogerReturnFromLocation()).toEqual({ view: "preferences", message: MESSAGES.failed, failed: true });
  });

  it("is null, and changes nothing, on any other load", () => {
    window.history.replaceState(null, "", "/?return=cart");
    expect(takeKrogerReturnFromLocation()).toBeNull();
    expect(window.location.search).toBe("?return=cart");
  });
});
