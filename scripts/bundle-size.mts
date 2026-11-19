// Works out which files a first page load fetches before the app can start, for
// the bundle-size budget in check-bundle-size.mts (Phase 3 T7). No file access
// here, so the root vitest suite can test it on made-up builds.
//
// Two sources, so that neither can quietly miss a file:
// - Vite's build manifest (`build.manifest` in apps/frontend/vite.config.ts) is
//   the exact chunk graph: index.html's entry chunk, every chunk it imports
//   statically (Vite modulepreloads them all), and their CSS. Dynamic imports
//   aren't followed: a lazy chunk isn't part of the first load.
// - index.html can also load files Vite didn't bundle, such as a script copied
//   from public/ or one a plugin adds (vite-plugin-pwa's `registerSW.js`). Every
//   script, stylesheet, modulepreload and script or style preload it links is
//   counted too, so moving code there can't dodge the budget.

export type Kind = "js" | "css";

/** The parts of Vite's `.vite/manifest.json` this reads. Paths are relative to dist. */
export type ViteManifest = Record<string, { file: string; isEntry?: boolean; imports?: string[]; css?: string[] }>;

/** Dist-relative paths of the files the first load fetches, without duplicates. */
export interface FirstLoad {
  js: string[];
  css: string[];
}

/** The manifest's key for the HTML entry: its path from the Vite root. */
export const HTML_ENTRY = "index.html";

export function firstLoadFiles(manifest: ViteManifest, html: string): FirstLoad {
  const files = { js: new Set<string>(), css: new Set<string>() };

  const entry = manifest[HTML_ENTRY];
  if (!entry?.isEntry) {
    throw new Error(`The build manifest has no "${HTML_ENTRY}" entry. Is the manifest from the frontend build?`);
  }
  const seen = new Set<string>();
  const visit = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) throw new Error(`The build manifest refers to "${key}" but has no record of it.`);
    (chunk.file.endsWith(".css") ? files.css : files.js).add(chunk.file);
    for (const css of chunk.css ?? []) files.css.add(css);
    for (const imported of chunk.imports ?? []) visit(imported);
  };
  visit(HTML_ENTRY);

  for (const { kind, url } of linkedFiles(html)) files[kind].add(distPath(url));

  return { js: [...files.js].sort(), css: [...files.css].sort() };
}

/** Every script and stylesheet index.html makes the browser fetch at load, as written in the HTML. */
export function linkedFiles(html: string): { kind: Kind; url: string }[] {
  const found: { kind: Kind; url: string }[] = [];
  // Comments first, so a commented-out tag isn't counted. Then each <script>
  // with its body, so text inside an inline script isn't read as a tag.
  let rest = html.replace(/<!--[\s\S]*?-->/g, "");
  rest = rest.replace(/<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi, (_, attrs: string) => {
    const src = attributes(attrs).get("src");
    if (src) found.push({ kind: "js", url: src });
    return "";
  });
  for (const [, attrs = ""] of rest.matchAll(/<link\b([^>]*)>/gi)) {
    const attr = attributes(attrs);
    const href = attr.get("href");
    if (!href) continue;
    const rel = new Set((attr.get("rel") ?? "").toLowerCase().split(/\s+/));
    const as = attr.get("as")?.toLowerCase();
    if (rel.has("stylesheet") || (rel.has("preload") && as === "style")) found.push({ kind: "css", url: href });
    else if (rel.has("modulepreload") || (rel.has("preload") && as === "script")) found.push({ kind: "js", url: href });
  }
  return found;
}

/**
 * A tag's attributes, names lowercased. Values may be double-quoted,
 * single-quoted or bare. A repeated attribute keeps its first value, as
 * browsers do.
 */
export function attributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const match of source.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = match[1]!.toLowerCase();
    if (!attrs.has(name)) attrs.set(name, match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

/**
 * A URL from index.html as a path inside dist: no leading slash, query or
 * fragment. The page is served from the root, so the URL's path is the
 * file's path. Throws for another origin, whose file the budget can't measure.
 */
export function distPath(url: string): string {
  if (/^([a-z][a-z\d+.-]*:|\/\/)/i.test(url)) {
    throw new Error(`index.html loads ${url} from another origin, which the bundle-size budget can't measure.`);
  }
  return url.replace(/[?#].*$/, "").replace(/^\.?\//, "");
}
