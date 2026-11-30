import { useEffect, useRef, type RefObject } from "react";

/**
 * Moves focus to `ref` when the content swaps in place (`key` changes), so a
 * screen reader user hears where they landed and focus isn't lost with the
 * control that was pressed. Never on the first key, and never into or out of a
 * null key: null means there is no page to announce yet (still loading, or
 * signed out), and the first page after it keeps the browser's own focus.
 *
 * Mobile WebKit refuses focus() while a stylesheet is loading, as a lazy
 * screen's is the first time it opens (Vite adds its <link> as the code
 * loads). Then focus is moved again once the stylesheets have loaded, unless
 * something else has taken it meanwhile.
 *
 * The ref survives StrictMode's dev-only second effect run, so that run sees
 * no change and doesn't move focus.
 */
export function useFocusOnChange(key: string | null, ref: RefObject<HTMLElement | null>) {
  const previousKey = useRef(key);
  useEffect(() => {
    const previous = previousKey.current;
    previousKey.current = key;
    const target = ref.current;
    if (key === null || previous === null || previous === key || !target) return;
    target.focus();
    if (document.activeElement === target) return;

    const refusedAt = document.activeElement;
    const pending = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter(
      (link) => !link.sheet,
    );
    if (pending.length === 0) return;
    let stale = false;
    void Promise.all(pending.map(loaded)).then(() => {
      if (!stale && document.activeElement === refusedAt) target.focus();
    });
    return () => {
      stale = true;
    };
  }, [key, ref]);
}

/** Settles when `link`'s stylesheet has loaded, or failed to. */
function loaded(link: HTMLLinkElement): Promise<void> {
  return new Promise((resolve) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => resolve(), { once: true });
  });
}
