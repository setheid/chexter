import { FORGOTTEN_TASTES_MAX, forgottenTasteSchema, type ForgottenTaste } from "@todo-app/shared/learned-tastes";
import { NEVER_SUGGEST_MAX, neverSuggestEntrySchema, type NeverSuggestEntry } from "@todo-app/shared/meal-ideas";
import {
  emptyProfile,
  PRODUCT_TYPE_RULES_MAX,
  productTypeRuleSchema,
  RECURRENCE_DISMISSALS_MAX,
  profileSchema,
  type Profile,
} from "@todo-app/shared/profile";
import type { ZodType } from "zod";

import type { ProfileDocument } from "../../db/collections";
import type { OnSkipped } from "../../lib/stored-documents";

const fields = profileSchema.shape;
const dismissalSchema = fields.recurrenceDismissals.element;

/**
 * A stored profile as the API sends it, or all defaults when there is none.
 * A field that is missing gets its default. One that fails its schema gets its
 * default too, and a rule that fails is left out, each passed to `onSkipped`,
 * so one bad value never fails the read. A second rule for a product type
 * already ruled, and any rule past the most a profile holds, are left out the
 * same way. Each part is checked on its own, so the result passes
 * `profileSchema` without a check of the whole (which could only throw).
 */
export function mapProfile(stored: ProfileDocument | null, onSkipped: OnSkipped): Profile {
  const profile = emptyProfile();
  if (!stored) {
    return profile;
  }
  const id = stored._id!.toHexString();
  const skip = (part: string, error: unknown) => onSkipped({ kind: `profile ${part}`, id, error });

  /** `value` if it passes `schema`, else `fallback` (and, unless it was missing, reported). */
  function field<T>(name: string, schema: ZodType<T>, value: unknown, fallback: T): T {
    if (value === undefined) return fallback;
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    skip(name, parsed.error);
    return fallback;
  }

  const rules: Profile["productTypeRules"] = [];
  const storedRules: unknown = stored.productTypeRules ?? [];
  if (!Array.isArray(storedRules)) {
    skip("productTypeRules", new Error("Not a list"));
  }
  for (const [index, rule] of (Array.isArray(storedRules) ? storedRules : []).entries()) {
    const parsed = productTypeRuleSchema.safeParse(rule);
    if (!parsed.success) {
      skip(`rule ${index}`, parsed.error);
    } else if (rules.some((kept) => kept.productTypeKey === parsed.data.productTypeKey)) {
      skip(`rule ${index}`, new Error(`A second rule for ${parsed.data.productTypeKey}`));
    } else if (rules.length >= PRODUCT_TYPE_RULES_MAX) {
      skip(`rule ${index}`, new Error(`More than ${PRODUCT_TYPE_RULES_MAX} rules`));
    } else {
      rules.push(parsed.data);
    }
  }

  // Each dismissal on its own too: one bad key drops only itself, not every
  // title the user said not to ask about again.
  const dismissals: string[] = [];
  const storedDismissals: unknown = stored.recurrenceDismissals ?? [];
  if (!Array.isArray(storedDismissals)) {
    skip("recurrenceDismissals", new Error("Not a list"));
  }
  for (const [index, key] of (Array.isArray(storedDismissals) ? storedDismissals : []).entries()) {
    const parsed = dismissalSchema.safeParse(key);
    if (parsed.success) {
      dismissals.push(parsed.data);
    } else {
      skip(`recurrenceDismissal ${index}`, parsed.error);
    }
  }

  // And each never-suggest entry on its own, so one bad entry doesn't bring back everything the user passed on.
  const neverSuggest: NeverSuggestEntry[] = [];
  const storedNever: unknown = stored.neverSuggest ?? [];
  if (!Array.isArray(storedNever)) {
    skip("neverSuggest", new Error("Not a list"));
  }
  for (const [index, entry] of (Array.isArray(storedNever) ? storedNever : []).entries()) {
    const parsed = neverSuggestEntrySchema.safeParse(entry);
    if (parsed.success) {
      neverSuggest.push(parsed.data);
    } else {
      skip(`neverSuggest ${index}`, parsed.error);
    }
  }

  // And each forgotten taste, so one bad entry doesn't bring back every taste the user forgot. `at` must be a
  // Date, as `forgetTaste` writes it and as its cap counts entries: one read here but not counted there could
  // let the list outgrow the cap.
  const forgottenTastes: ForgottenTaste[] = [];
  const storedForgotten: unknown = stored.forgottenTastes ?? [];
  if (!Array.isArray(storedForgotten)) {
    skip("forgottenTastes", new Error("Not a list"));
  }
  for (const [index, entry] of (Array.isArray(storedForgotten) ? (storedForgotten as unknown[]) : []).entries()) {
    const storedAt: unknown = typeof entry === "object" && entry !== null ? (entry as { at?: unknown }).at : undefined;
    if (!(storedAt instanceof Date) || Number.isNaN(storedAt.getTime())) {
      skip(`forgottenTaste ${index}`, new Error("`at` is not a valid date"));
      continue;
    }
    const parsed = forgottenTasteSchema.safeParse({ ...(entry as object), at: storedAt.toISOString() });
    if (parsed.success) {
      forgottenTastes.push(parsed.data);
    } else {
      skip(`forgottenTaste ${index}`, parsed.error);
    }
  }

  const storedUpdatedAt: unknown = stored.updatedAt;
  const updatedAtIsValid = storedUpdatedAt instanceof Date && !Number.isNaN(storedUpdatedAt.getTime());
  if (storedUpdatedAt !== undefined && !updatedAtIsValid) {
    skip("updatedAt", new Error("Not a valid date"));
  }

  return {
    productTypeRules: rules,
    defaultQualityTier: field(
      "defaultQualityTier",
      fields.defaultQualityTier,
      stored.defaultQualityTier,
      profile.defaultQualityTier,
    ),
    servingsDefault: field("servingsDefault", fields.servingsDefault, stored.servingsDefault, profile.servingsDefault),
    weeknightTimeBudgetMinutes: field(
      "weeknightTimeBudgetMinutes",
      fields.weeknightTimeBudgetMinutes,
      stored.weeknightTimeBudgetMinutes,
      profile.weeknightTimeBudgetMinutes,
    ),
    // The newest, should a list somehow outgrow the cap.
    recurrenceDismissals: dismissals.slice(-RECURRENCE_DISMISSALS_MAX),
    krogerLocationId: field(
      "krogerLocationId",
      fields.krogerLocationId,
      stored.krogerLocationId,
      profile.krogerLocationId,
    ),
    krogerOptOut: field("krogerOptOut", fields.krogerOptOut, stored.krogerOptOut, profile.krogerOptOut),
    neverSuggest: neverSuggest.slice(-NEVER_SUGGEST_MAX),
    forgottenTastes: forgottenTastes.slice(-FORGOTTEN_TASTES_MAX),
    updatedAt: updatedAtIsValid ? storedUpdatedAt.toISOString() : null,
  };
}
