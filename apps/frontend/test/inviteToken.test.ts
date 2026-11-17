import { afterEach, describe, expect, it } from "vitest";

import { isSignupPath, takeInviteTokenFromLocation } from "../src/lib/inviteToken";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("takeInviteTokenFromLocation", () => {
  it("returns the token and strips the fragment from the address bar", () => {
    window.history.replaceState(null, "", "/signup?x=1#invite=abc_DEF-123");
    const historyLength = window.history.length;

    expect(takeInviteTokenFromLocation()).toBe("abc_DEF-123");
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain("abc_DEF-123");
    expect(window.location.pathname).toBe("/signup");
    expect(window.location.search).toBe("?x=1");
    // Replaced, not pushed: no history entry keeps the token.
    expect(window.history.length).toBe(historyLength);
  });

  it("returns null and leaves the URL alone with no invite fragment", () => {
    window.history.replaceState(null, "", "/signup#section");

    expect(takeInviteTokenFromLocation()).toBeNull();
    expect(window.location.hash).toBe("#section");
  });

  it("treats a blank token as no token, but still strips it", () => {
    window.history.replaceState(null, "", "/signup#invite=%20");

    expect(takeInviteTokenFromLocation()).toBeNull();
    expect(window.location.hash).toBe("");
  });

  it.each(["/signup/", "/", "/somewhere"])(
    "moves an invite opened on %s to /signup, so the token isn't lost",
    (path) => {
      window.history.replaceState(null, "", `${path}#invite=tok`);

      expect(takeInviteTokenFromLocation()).toBe("tok");
      expect(window.location.pathname).toBe("/signup");
      expect(window.location.hash).toBe("");
    },
  );
});

describe("isSignupPath", () => {
  it("matches /signup with or without a trailing slash, and nothing else", () => {
    expect(isSignupPath("/signup")).toBe(true);
    expect(isSignupPath("/signup/")).toBe(true);
    expect(isSignupPath("/")).toBe(false);
    expect(isSignupPath("/signups")).toBe(false);
  });
});
