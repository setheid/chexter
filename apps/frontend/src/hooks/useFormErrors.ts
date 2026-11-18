import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export type FormErrors<K extends string> = Partial<Record<K, string>>;

/**
 * Holds a form's error messages and, whenever new ones are shown, moves focus
 * to the first one in `order` (the form-level message or a field).
 *
 * Focus moves in an effect, after the errors render, so a screen reader reads
 * the field together with its new description. `order` should be a constant
 * defined outside the component.
 */
export function useFormErrors<K extends string>(order: readonly K[], refs: Record<K, RefObject<HTMLElement | null>>) {
  const [errors, setErrors] = useState<FormErrors<K>>({});
  // Where to move focus once the errors just passed to showErrors have rendered.
  const pendingFocus = useRef<K | null>(null);
  // Callers pass a fresh object literal each render; keep the latest in a ref
  // so the focus effect runs only when the errors change.
  const latestRefs = useRef(refs);
  useEffect(() => {
    latestRefs.current = refs;
  });

  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) {
      return;
    }
    pendingFocus.current = null;
    latestRefs.current[target].current?.focus();
  }, [errors]);

  const showErrors = useCallback(
    (next: FormErrors<K>) => {
      pendingFocus.current = order.find((key) => next[key]) ?? null;
      setErrors(next);
    },
    [order],
  );

  const clearErrors = useCallback(() => setErrors({}), []);

  return { errors, showErrors, clearErrors };
}
