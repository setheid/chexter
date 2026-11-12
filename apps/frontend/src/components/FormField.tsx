import type { InputHTMLAttributes, Ref } from "react";

type FormFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "aria-invalid" | "aria-describedby"> & {
  id: string;
  label: string;
  /** Always-visible help text, e.g. a password rule. */
  hint?: string;
  error?: string | null;
  ref?: Ref<HTMLInputElement>;
};

/**
 * A labeled input whose hint and error are tied to it with aria-describedby,
 * so a screen reader reads them when the field gets focus. The error is text,
 * not just a red border.
 */
export function FormField({ id, label, hint, error, ref, ...inputProps }: FormFieldProps) {
  const hintId = hint ? `${id}-hint` : null;
  const errorId = error ? `${id}-error` : null;
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <input
        {...inputProps}
        id={id}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {hint ? (
        <p id={hintId!} className="field-hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId!} className="field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
