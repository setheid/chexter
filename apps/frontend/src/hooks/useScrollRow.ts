/**
 * A horizontal row that scrolls (the meal ideas row, Phase 6 T8): whether it
 * overflows, whether it"s at either end, and a step of one card either way
 * (instant under reduced motion).
 */
import { useCallback, useEffect, useRef, useState } from "react";

export type ScrollRow = {
  ref: React.RefObject<HTMLUListElement | null>;
  overflowing: boolean;
  atStart: boolean;
  atEnd: boolean;
  step: (direction: -1 | 1) => void;
};

export function useScrollRow(itemCount: number): ScrollRow {
  const ref = useRef<HTMLUListElement>(null);
  const [state, setState] = useState({ overflowing: false, atStart: true, atEnd: true });

  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const update = () => {
      const max = row.scrollWidth - row.clientWidth;
      setState({ overflowing: max > 1, atStart: row.scrollLeft <= 1, atEnd: row.scrollLeft >= max - 1 });
    };
    update();
    row.addEventListener("scroll", update, { passive: true });
    // Where there's none (jsdom), the row is read once and on each scroll.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(row);
    return () => {
      row.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [itemCount]);

  const step = useCallback((direction: -1 | 1) => {
    const row = ref.current;
    if (!row) return;
    const first = row.firstElementChild as HTMLElement | null;
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    const distance = first ? first.getBoundingClientRect().width + gap : row.clientWidth * 0.8;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollBy({ left: direction * distance, behavior: reduce ? "auto" : "smooth" });
  }, []);

  return {
    ref,
    overflowing: state.overflowing,
    atStart: state.atStart,
    atEnd: state.atEnd,
    step,
  };
}
