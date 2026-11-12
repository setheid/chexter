import { afterEach, describe, expect, it } from "vitest";

import { stripLegacyPassParam } from "../src/lib/legacyPass";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("stripLegacyPassParam", () => {
  it("removes ?pass= and keeps the rest of the URL, without a new history entry", () => {
    window.history.replaceState(null, "", "/signup?pass=secret&x=1#invite=tok");
    const historyLength = window.history.length;

    stripLegacyPassParam();

    expect(window.location.href).not.toContain("secret");
    expect(window.location.pathname).toBe("/signup");
    expect(window.location.search).toBe("?x=1");
    expect(window.location.hash).toBe("#invite=tok");
    expect(window.history.length).toBe(historyLength);
  });

  it("leaves a URL without it alone", () => {
    window.history.replaceState(null, "", "/?x=1");

    stripLegacyPassParam();

    expect(window.location.search).toBe("?x=1");
  });
});
