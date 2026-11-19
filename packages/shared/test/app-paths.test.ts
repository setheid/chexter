import { describe, expect, it } from "vitest";

import { isAppShellPath } from "../src/app-paths";

describe("isAppShellPath", () => {
  it.each(["/", "/signup", "/signup/", "/some/future/page", "/api-keys", "/apiary", "/health/", "/.well-known/x"])(
    "gives the client-side route %s the app shell",
    (pathname) => {
      expect(isAppShellPath(pathname)).toBe(true);
    },
  );

  it.each(["/api", "/api/", "/api/nope", "/api/todos", "/health"])("never treats %s as a page", (pathname) => {
    expect(isAppShellPath(pathname)).toBe(false);
  });

  it.each(["/sw.js", "/robots.txt", "/assets/index-replaced.js", "/pwa-1024x1024.png", "/signup/x.html", "/a."])(
    "treats %s as a file, so a missing one stays a 404",
    (pathname) => {
      expect(isAppShellPath(pathname)).toBe(false);
    },
  );

  it("looks only at the last segment for an extension", () => {
    expect(isAppShellPath("/v1.2/page")).toBe(true);
    expect(isAppShellPath("/.hidden")).toBe(true);
    // As path.extname: a trailing slash doesn't hide the extension.
    expect(isAppShellPath("/a.b/")).toBe(false);
  });
});
