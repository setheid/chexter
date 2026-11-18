import type { InputHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

/** What every field has around its control: a label, and optionally a hint and an error. */
type FieldChrome = {
  id: string;
  label: string;
  /** Always-visible help text, e.g. a password rule. */
  hint?: string;
  error?: string | null;
  /**
   * Keep the label for screen readers only, where the layout already says
   * what the field is, e.g. the columns of the recipe editor's ingredient rows.
   * The control still has a name; a placeholder is not one.
   */
  hideLabel?: boolean;
  /** The wrapper's class. `form-field` by default; `field-stack` for the app's small uppercase labels. */
  fieldClassName?: string;
};

/** Props the field takes over from the control: its id, and the attributes tying it to the label and messages. */
type Owned = "id" | "aria-invalid" | "aria-describedby";

type FieldShellProps = FieldChrome & {
  required?: boolean;
  children: ReactNode;
};

function describedBy(id: string, hint: string | undefined, error: string | null | undefined) {
  return [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
}

/** The attributes that tie a control to its field's messages. */
function controlAria(id: string, hint: string | undefined, error: string | null | undefined) {
  return { id, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy(id, hint, error) };
}

/**
 * The label, hint and error around a control. A required field shows
 * "(required)" in its label, hidden from screen readers because the control's
 * `required` attribute already says so, and the name stays just the label.
 */
function FieldShell({ id, label, hint, error, hideLabel, fieldClassName, required, children }: FieldShellProps) {
  return (
    <div className={fieldClassName ?? "form-field"}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
        {required && !hideLabel ? (
          <span className="required-note" aria-hidden="true">
            {" "}
            (required)
          </span>
        ) : null}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type FormFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, Owned> &
  FieldChrome & { ref?: Ref<HTMLInputElement> };

/**
 * A labeled input whose hint and error are tied to it with aria-describedby,
 * so a screen reader reads them when the field gets focus. The error is text,
 * not just a red border.
 */
export function FormField({ id, label, hint, error, hideLabel, fieldClassName, ref, ...inputProps }: FormFieldProps) {
  return (
    <FieldShell {...{ id, label, hint, error, hideLabel, fieldClassName }} required={inputProps.required}>
      <input {...inputProps} {...controlAria(id, hint, error)} ref={ref} />
    </FieldShell>
  );
}

type TextAreaFieldProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, Owned> &
  FieldChrome & { ref?: Ref<HTMLTextAreaElement> };

/** FormField for a `<textarea>`. */
export function TextAreaField({
  id,
  label,
  hint,
  error,
  hideLabel,
  fieldClassName,
  ref,
  ...textareaProps
}: TextAreaFieldProps) {
  return (
    <FieldShell {...{ id, label, hint, error, hideLabel, fieldClassName }} required={textareaProps.required}>
      <textarea {...textareaProps} {...controlAria(id, hint, error)} ref={ref} />
    </FieldShell>
  );
}

type SelectFieldProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, Owned> &
  FieldChrome & { ref?: Ref<HTMLSelectElement> };

/** FormField for a `<select>`; pass the `<option>`s as children. */
export function SelectField({
  id,
  label,
  hint,
  error,
  hideLabel,
  fieldClassName,
  ref,
  ...selectProps
}: SelectFieldProps) {
  return (
    <FieldShell {...{ id, label, hint, error, hideLabel, fieldClassName }} required={selectProps.required}>
      <select {...selectProps} {...controlAria(id, hint, error)} ref={ref} />
    </FieldShell>
  );
}
