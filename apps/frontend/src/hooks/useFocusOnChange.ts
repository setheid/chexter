import { useEffect, useRef, type RefObject } from "react";

/**
 * Moves focus to `ref` when the content swaps in place (`key` changes), so a
 * screen reader user hears where they landed and focus isn't lost with the
 * control that was pressed. Never on the first key, and never into or out of a
 * null key: null means there is no page to announce yet (still loading, or
 * signed out), and the first page after it keeps the browser's own focus.
 *
 * The ref survives StrictMode's dev-only second effect run, so that run sees
 * no change and doesn't move focus.
 */
export function useFocusOnChange(key: string | null, ref: RefObject<HTMLElement | null>) {
  const previousKey = useRef(key);
  useEffect(() => {
    const previous = previousKey.current;
    previousKey.current = key;
    if (key !== null && previous !== null && previous !== key) {
      ref.current?.focus();
    }
  }, [key, ref]);
}
