import { unsupportedSyntax } from "../browserSupport";

describe("unsupportedSyntax", () => {
  describe("in a stylesheet", () => {
    it.each([
      "@media (width<=1100px){a{color:red}}",
      "@media (width >= 721px) and (max-height:500px){a{color:red}}",
      "@media (width=600px){a{color:red}}",
      "@media (400px<width<700px){a{color:red}}",
      '@import url("narrow.css") screen and (width<=720px);',
      "@custom-media --narrow (width<=720px);",
    ])("refuses range syntax in %j", (css) => {
      expect(unsupportedSyntax("assets/app.css", css)).toMatch(/range syntax, which Safari before 16\.4/);
    });

    it.each([
      "@media (max-width:1100px){a{color:red}}",
      "@media screen and (min-width:721px) and (prefers-reduced-motion:reduce){a{color:red}}",
      '@import url("fonts.css?v=2") screen;',
      "@import 'a=b.css';",
      'a[data-x="1"]{color:red}.b>.c{width:calc(100% - 1px)}',
    ])("accepts %j", (css) => {
      expect(unsupportedSyntax("assets/app.css", css)).toBeUndefined();
    });

    it("decodes a stylesheet given as bytes", () => {
      const bytes = new TextEncoder().encode("@media (width<=1100px){a{color:red}}");
      expect(unsupportedSyntax("assets/app.css", bytes)).toMatch(/range syntax/);
    });
  });

  describe("in a script", () => {
    it.each(["const a=/(?<!x)y/u;", "const a=/(?<=x)y/;", "const a=RegExp(`(?<![\\\\p{L}])(?:large)`,`gu`);"])(
      "refuses a lookbehind in %j",
      (js) => {
        expect(unsupportedSyntax("assets/index.js", js)).toMatch(/lookbehind .*which Safari before 16\.4/);
      },
    );

    it("accepts a named group, a lookahead and a non-capturing group", () => {
      expect(unsupportedSyntax("assets/index.js", "const a=/(?<year>\\d+)(?!x)(?:y)/u;")).toBeUndefined();
    });

    it("checks .mjs files too", () => {
      expect(unsupportedSyntax("assets/worker.mjs", "/(?<!x)y/")).toMatch(/lookbehind/);
    });
  });

  it("ignores other files", () => {
    expect(unsupportedSyntax("index.html", "<style>@media (width<=1px){}</style>")).toBeUndefined();
    expect(unsupportedSyntax("assets/font.woff2", new Uint8Array([40, 63, 60, 33]))).toBeUndefined();
  });
});
