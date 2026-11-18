import { useRef, useState } from "react";

import type { Bucket } from "@todo-app/shared";

import { DEFAULT_BUCKET_COLOR } from "../lib/constants";
import { useFormErrors } from "./useFormErrors";

const FOCUS_ORDER = ["name"] as const;

/**
 * The draft of a new bucket (name and color), its validation, and the create
 * call, shared by every form that makes a bucket. Bind `nameRef` to the name
 * field so a missing name moves focus there.
 */
export function useNewBucket(onCreateBucket: (name: string, color: string) => Promise<Bucket | null>) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(DEFAULT_BUCKET_COLOR);
  const [isSaving, setIsSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(FOCUS_ORDER, { name: nameRef });

  /** Empties the draft and clears its error. */
  function reset() {
    setName("");
    setColor(DEFAULT_BUCKET_COLOR);
    clearErrors();
  }

  /**
   * Creates the bucket and empties the draft. Resolves to null, without
   * calling the API, when a save is already running or the name is blank
   * (which shows the error and focuses the field), and when the create fails.
   */
  async function create(): Promise<Bucket | null> {
    if (isSaving) {
      return null;
    }
    const trimmed = name.trim();
    if (!trimmed) {
      showErrors({ name: "Enter a bucket name" });
      return null;
    }

    clearErrors();
    setIsSaving(true);
    try {
      const created = await onCreateBucket(trimmed, color);
      if (created) {
        setName("");
        setColor(DEFAULT_BUCKET_COLOR);
      }
      return created;
    } finally {
      setIsSaving(false);
    }
  }

  return { name, setName, color, setColor, isSaving, nameRef, error: errors.name, create, reset, clearErrors };
}
