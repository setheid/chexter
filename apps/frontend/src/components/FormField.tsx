import type {
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

/** What every field has around its control: a label, and optionally a hint and an error. */
type FieldChrome = {
  id: string;
  /**
   * The field's name. Markup is for a part only a screen reader reads, e.g.
   * an ingredient field's row number. Never empty: an element or a string,
   * not undefined, null or false.
   */
  label: string | ReactElement;
  /** Always-visible help text, e.g. a password rule. */
  hint?: string;
  error?: string | null;
  /**
   * The id of an error shown outside the field, e.g. under a row of fields
   * when it is about more than one of them: the control is marked invalid and
   * described by it, as by `error`.
   */
  errorId?: string;
  /**
   * Keep the label for screen readers only, where the layout already says
   * what the field is, e.g. a recipe's numbered steps.
   * The control still has a name; a placeholder is not one.
   */
  hideLabel?: boolean;
  /** The wrapper's class. `form-field` by default; `field-stack` for the app's small uppercase labels. */
  fieldClassName?: string;
};

/** Props the field takes over from the control: its id, and the attributes tying it to the label and messages. */
type Owned = "id" | "aria-invalid" | "aria-describedby";

type FieldShellProps = Omit<FieldChrome, "errorId"> & {
  required?: boolean;
  children: ReactNode;
};

type Messages = Pick<FieldChrome, "hint" | "error" | "errorId">;

function describedBy(id: string, { hint, error, errorId }: Messages) {
  return [error ? `${id}-error` : null, errorId, hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
}

/** The attributes that tie a control to its field's messages. */
function controlAria(id: string, messages: Messages) {
  const invalid = Boolean(messages.error || messages.errorId);
  return { id, "aria-invalid": invalid || undefined, "aria-describedby": describedBy(id, messages) };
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
export function FormField({
  id,
  label,
  hint,
  error,
  errorId,
  hideLabel,
  fieldClassName,
  ref,
  ...inputProps
}: FormFieldProps) {
  return (
    <FieldShell {...{ id, label, hint, error, hideLabel, fieldClassName }} required={inputProps.required}>
      <input {...inputProps} {...controlAria(id, { hint, error, errorId })} ref={ref} />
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
  errorId,
  hideLabel,
  fieldClassName,
  ref,
  ...textareaProps
}: TextAreaFieldProps) {
  return (
    <FieldShell {...{ id, label, hint, error, hideLabel, fieldClassName }} required={textareaProps.required}>
      <textarea {...textareaProps} {...controlAria(id, { hint, error, errorId })} ref={ref} />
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
  errorId,
  hideLabel,
  fieldClassName,
  ref,
  ...selectProps
}: SelectFieldProps) {
  return (
    <FieldShell {...{ id, label, hint, error, hideLabel, fieldClassName }} required={selectProps.required}>
      <select {...selectProps} {...controlAria(id, { hint, error, errorId })} ref={ref} />
    </FieldShell>
  );
}
