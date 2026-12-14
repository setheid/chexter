import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** The translateY an element's running glide has it at now, in px. */
function offsetOf(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform;
  return transform && transform !== "none" && typeof DOMMatrixReadOnly === "function"
    ? new DOMMatrixReadOnly(transform).m42
    : 0;
}

/**
 * Each `[data-flip-key]` element in `root` with its glide's offset now and its
 * resting top: where it sits with the glide taken out, relative to `root`.
 */
function measure(root: HTMLElement) {
  const rootTop = root.getBoundingClientRect().top;
  return [...root.querySelectorAll<HTMLElement>("[data-flip-key]")].map((element) => {
    const offset = offsetOf(element);
    return {
      element,
      key: element.dataset.flipKey!,
      offset,
      top: element.getBoundingClientRect().top - rootTop - offset,
    };
  });
}

/**
 * Glides each `[data-flip-key]` element inside `container` from where it was
 * to where a render put it (FLIP: first, last, invert, play), with the Web
 * Animations API: nothing in the stylesheet changes, and a card keeps its DOM
 * node. An element caught mid-glide starts again from where it is on screen.
 * Nothing moves under `prefers-reduced-motion`, or where the browser has no
 * `animate` (jsdom).
 *
 * Measured after a render that changed `items` (what the container shows;
 * only those can move a card), and on resize, so a card that grew or a
 * narrower window doesn't start the next glide from a stale place. Other
 * renders force no layout.
 */
export function useReorderAnimation(container: RefObject<HTMLElement | null>, items: unknown): void {
  const tops = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) {
      return;
    }
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const now = measure(root);
    for (const { element, key, offset, top } of now) {
      const before = tops.current.get(key);
      // A running glide still applies, now from the new place: start from where it is on screen.
      const from = before === undefined ? 0 : before + offset - top;
      if (still || Math.abs(from) < 1 || typeof element.animate !== "function") {
        continue;
      }
      for (const running of element.getAnimations()) {
        running.cancel();
      }
      element.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], {
        duration: 320,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
      });
    }
    tops.current = new Map(now.map(({ key, top }) => [key, top]));
  }, [container, items]);

  // A resize moves cards without a render: note where they rest now.
  useEffect(() => {
    const root = container.current;
    if (!root || typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver(() => {
      tops.current = new Map(measure(root).map(({ key, top }) => [key, top]));
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [container]);
}
