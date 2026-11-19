import { describe, expect, it } from "vitest";

import { attributes, distPath, firstLoadFiles, linkedFiles, type ViteManifest } from "../scripts/bundle-size.mts";

// The shape `vite build` writes: an entry with a static import (preloaded), a
// dynamic import (lazy) and CSS on both.
const MANIFEST: ViteManifest = {
  "index.html": {
    file: "assets/index-a1.js",
    isEntry: true,
    imports: ["_vendor-b2.js"],
    css: ["assets/index-c3.css"],
  },
  "_vendor-b2.js": { file: "assets/vendor-b2.js", imports: ["index.html"], css: ["assets/vendor-d4.css"] },
  "src/Lazy.tsx": { file: "assets/Lazy-e5.js", imports: ["_vendor-b2.js"], css: ["assets/Lazy-f6.css"] },
};

const HTML = `<!doctype html>
<html>
  <head>
    <script type="module" crossorigin src="/assets/index-a1.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-b2.js">
    <link rel="stylesheet" crossorigin href="/assets/index-c3.css">
    <link rel="stylesheet" crossorigin href="/assets/vendor-d4.css">
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/favicon.svg" />
  </head>
</html>`;

describe("firstLoadFiles", () => {
  it("counts the entry, its static imports and their CSS once each, not a lazy chunk", () => {
    expect(firstLoadFiles(MANIFEST, HTML)).toEqual({
      js: ["assets/index-a1.js", "assets/vendor-b2.js"],
      css: ["assets/index-c3.css", "assets/vendor-d4.css"],
    });
  });

  it("adds what index.html loads from outside the bundle", () => {
    const html = HTML.replace(
      "</head>",
      `<script id="vite-plugin-pwa:register-sw" src="/registerSW.js"></script>
       <script src="/legacy.js?v=2"></script>
       <link rel="preload stylesheet" href="/print.css"></head>`,
    );
    expect(firstLoadFiles(MANIFEST, html)).toEqual({
      js: ["assets/index-a1.js", "assets/vendor-b2.js", "legacy.js", "registerSW.js"],
      css: ["assets/index-c3.css", "assets/vendor-d4.css", "print.css"],
    });
  });

  it("counts the entry from the manifest even if index.html's tags change shape", () => {
    expect(firstLoadFiles(MANIFEST, "<!doctype html><div id=root></div>")).toEqual(firstLoadFiles(MANIFEST, HTML));
  });

  it("refuses a manifest with no HTML entry or a dangling import", () => {
    const { "index.html": omitted, ...noEntry } = MANIFEST;
    expect(() => firstLoadFiles(noEntry, HTML)).toThrow(/no "index.html" entry/);
    const dangling = { ...MANIFEST, "index.html": { ...MANIFEST["index.html"]!, imports: ["_gone.js"] } };
    expect(() => firstLoadFiles(dangling, HTML)).toThrow(/"_gone.js"/);
  });
});

describe("linkedFiles", () => {
  it("reads rel as a list of tokens, in any case", () => {
    expect(
      linkedFiles(`<link rel="Preload  Stylesheet" href="/a.css"><link REL="modulepreload" HREF="/b.js">`),
    ).toEqual([
      { kind: "css", url: "/a.css" },
      { kind: "js", url: "/b.js" },
    ]);
  });

  it("counts classic scripts and script and style preloads", () => {
    expect(
      linkedFiles(
        `<script src="/a.js"></script><link rel=preload as=script href=/b.js><link rel="preload" as="style" href="/c.css">`,
      ),
    ).toEqual([
      { kind: "js", url: "/a.js" },
      { kind: "js", url: "/b.js" },
      { kind: "css", url: "/c.css" },
    ]);
  });

  it("ignores links that aren't scripts or stylesheets", () => {
    expect(
      linkedFiles(
        `<link rel="icon" href="/x.svg"><link rel="manifest" href="/m.webmanifest"><link rel="preload" as="font" href="/f.woff2">`,
      ),
    ).toEqual([]);
  });

  it("doesn't take a data- attribute for the one it's after", () => {
    expect(linkedFiles(`<link data-rel="x" rel="stylesheet" data-href="/no.css" href="/a.css">`)).toEqual([
      { kind: "css", url: "/a.css" },
    ]);
    expect(linkedFiles(`<script data-src="/no.js" src="/a.js"></script>`)).toEqual([{ kind: "js", url: "/a.js" }]);
  });

  it("skips commented-out tags and tags written inside an inline script", () => {
    const html = `<!-- <link rel="stylesheet" href="/old.css">
      <script src="/old.js"></script> -->
      <script>document.write('<link rel="stylesheet" href="/written.css"><script src="/written.js">')</script>
      <link rel="stylesheet" href="/a.css">`;
    expect(linkedFiles(html)).toEqual([{ kind: "css", url: "/a.css" }]);
  });

  it("ignores inline scripts", () => {
    expect(linkedFiles(`<script type="module">import "/a.js"</script>`)).toEqual([]);
  });
});

describe("attributes", () => {
  it("reads double-quoted, single-quoted, bare and empty values, keeping the first of a repeat", () => {
    const attrs = attributes(` a="1" b='2' c=3 crossorigin A="4" data-x="y z"`);
    expect(Object.fromEntries(attrs)).toEqual({ a: "1", b: "2", c: "3", crossorigin: "", "data-x": "y z" });
  });
});

describe("distPath", () => {
  it("drops the leading slash, query and fragment", () => {
    expect(distPath("/assets/a.js?v=1#x")).toBe("assets/a.js");
    expect(distPath("./b.css")).toBe("b.css");
    expect(distPath("c.js")).toBe("c.js");
  });

  it("refuses another origin", () => {
    expect(() => distPath("https://cdn.example.com/a.js")).toThrow(/another origin/);
    expect(() => distPath("//cdn.example.com/a.js")).toThrow(/another origin/);
  });
});
