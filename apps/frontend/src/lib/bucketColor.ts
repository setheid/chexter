import type { CSSProperties } from "react";

/** styles.css's --ink. e2e/a11y/contrast.test.ts checks the two stay equal. */
export const INK = "#1a1410";
const WHITE = "#ffffff";
const BLACK = "#000000";

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const s = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The text color for a label on a bucket's color: --ink where it reads at
 * 4.5:1 (every preset does), else white, else black. A bucket can have any
 * #rrggbb color, and one of white or black always reaches 4.5:1.
 */
export function bucketTextColor(background: string): string {
  return [INK, WHITE].find((text) => contrastRatio(text, background) >= 4.5) ?? BLACK;
}

/** Inline style for a .bucket-pill in the bucket's color. */
export function bucketPillStyle(color: string): CSSProperties {
  return { backgroundColor: color, color: bucketTextColor(color) };
}
