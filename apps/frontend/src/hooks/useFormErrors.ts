import { useCallback, useEffect, useState, type RefObject } from "react";

export type FormErrors<K extends string> = Partial<Record<K, string>>;

/**
 * Holds a form's error messages and, whenever new ones are shown, moves focus
 * to the first one in `order` (the form-level message or a field).
 *
 * Focus moves in an effect, after the errors render, so a screen reader reads
 * the field together with its new description. `order` should be a constant
 * defined outside the component.
 */
export function useFormErrors<K extends string>(
  order: readonly K[],
  refs: Record<K, RefObject<HTMLElement | null>>,
) {
  const [errors, setErrors] = useState<FormErrors<K>>({});
  const [focusTarget, setFocusTarget] = useState<K | null>(null);

  useEffect(() => {
    if (focusTarget === null) {
      return;
    }
    refs[focusTarget].current?.focus();
    setFocusTarget(null);
  }, [focusTarget, refs]);

  const showErrors = useCallback(
    (next: FormErrors<K>) => {
      setErrors(next);
      setFocusTarget(order.find((key) => next[key]) ?? null);
    },
    [order],
  );

  const clearErrors = useCallback(() => setErrors({}), []);

  return { errors, showErrors, clearErrors };
}
