/** The bucket colors offered when creating a bucket, named so a swatch button has a name a person can say. */
export const PRESET_BUCKET_COLORS = [
  { name: "Orange", hex: "#F97316" },
  { name: "Green", hex: "#22C55E" },
  { name: "Teal", hex: "#06B6D4" },
  { name: "Rose", hex: "#F43F5E" },
  { name: "Purple", hex: "#A855F7" },
] as const;

export const DEFAULT_BUCKET_COLOR = PRESET_BUCKET_COLORS[0].hex;
