import { PRESET_BUCKET_COLORS } from "../lib/constants";

type BucketColorFieldProps = {
  value: string;
  onChange: (hex: string) => void;
};

/**
 * The color choice of a new bucket: a group of toggle buttons named by color.
 * The pressed one shows a check mark as well as its heavier border, so the
 * choice doesn't rest on color or border weight alone.
 */
export function BucketColorField({ value, onChange }: BucketColorFieldProps) {
  return (
    <fieldset className="color-fieldset">
      <legend>Color</legend>
      <div className="color-row">
        {PRESET_BUCKET_COLORS.map(({ name, hex }) => {
          const isSelected = value === hex;
          return (
            <button
              key={hex}
              type="button"
              className={isSelected ? "color-swatch active" : "color-swatch"}
              style={{ backgroundColor: hex }}
              onClick={() => onChange(hex)}
              aria-label={name}
              aria-pressed={isSelected}
            >
              {isSelected ? <span aria-hidden="true">✓</span> : null}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
