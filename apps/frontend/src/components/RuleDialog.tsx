import { useRef, useState, type Ref } from "react";

import { PRODUCT_TYPES } from "@todo-app/shared/product-types";
import {
  ALL_PRODUCTS,
  normalizeProductTypeKey,
  PRODUCT_TAGS,
  QUALITY_TIERS,
  updateProfileRequestSchema,
  type ProductTag,
  type ProductTypeRule,
  type ProductTypeRuleInput,
  type QualityTier,
} from "@todo-app/shared/profile";
import { productTypeLabel } from "@todo-app/shared/describe-rule";

import { useCanWrite } from "../hooks/useConnectivity";
import { useFormErrors } from "../hooks/useFormErrors";
import { Dialog } from "./Dialog";
import { FormField, SelectField } from "./FormField";

type RuleDialogProps = {
  open: boolean;
  /**
   * The rule to edit, or undefined for a new one. Mount one dialog per
   * opening (a `key`): its fields start from this rule.
   */
  rule: ProductTypeRule | undefined;
  /** The rules as they are now, to check the edit against. */
  rules: ProductTypeRule[];
  /** Closes this opening; a later opening ignores it. */
  onClose: () => void;
  /**
   * Saves `rule` in place of the rule whose type is `replacing` (null: a new
   * one), on the list as it is when the save runs. Resolves false when the
   * save failed.
   */
  onSave: (rule: ProductTypeRuleInput, replacing: string | null, productTypeKey: string) => Promise<boolean>;
};

/**
 * `rules` with `rule` in place of the one whose type is `replacing`, or added
 * at the end when that is null or no longer there. Rules are found by their
 * type, not their place, so a list that changed since (a remove that landed)
 * can't put the edit on another rule.
 */
export function withRule<R extends ProductTypeRuleInput>(
  rules: R[],
  rule: R,
  replacing: string | null,
): { rules: R[]; index: number } {
  const index = replacing === null ? -1 : rules.findIndex((other) => other.productTypeKey === replacing);
  return index === -1
    ? { rules: [...rules, rule], index: rules.length }
    : { rules: rules.map((other, at) => (at === index ? rule : other)), index };
}

/** The fields the shared validator puts its messages on, in the order focus goes to the first. */
const FIELDS = [
  "productTypeKey",
  "require",
  "preferTags",
  "preferBrands",
  "avoidTags",
  "avoidBrands",
  "qualityTier",
  "rule",
] as const;
type Field = (typeof FIELDS)[number];

const ALL_PRODUCTS_LABEL = productTypeLabel(ALL_PRODUCTS);

/** Typed brands, comma-separated, as a list. */
const brandsOf = (text: string) =>
  text
    .split(",")
    .map((brand) => brand.trim())
    .filter(Boolean);

type TagFieldsetProps = {
  legend: string;
  name: "require" | "preferTags" | "avoidTags";
  tags: ProductTag[];
  onChange: (tags: ProductTag[]) => void;
  error?: string;
  ref: Ref<HTMLFieldSetElement>;
  children?: React.ReactNode;
};

/** A fieldset of the product tags as checkboxes, with its error tied to it as FormField ties a field's. */
function TagFieldset({ legend, name, tags, onChange, error, ref, children }: TagFieldsetProps) {
  const errorId = `rule-${name}-error`;
  return (
    <fieldset ref={ref} tabIndex={-1} className="pref-fieldset" aria-describedby={error ? errorId : undefined}>
      <legend>{legend}</legend>
      <div className="pref-choices">
        {PRODUCT_TAGS.map(({ key, label }) => (
          <label key={key}>
            <input
              type="checkbox"
              className="check-box"
              checked={tags.includes(key)}
              onChange={() => onChange(tags.includes(key) ? tags.filter((tag) => tag !== key) : [...tags, key])}
            />
            {label}
          </label>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="field-error">
          {error}
        </p>
      ) : null}
      {children}
    </fieldset>
  );
}

type Issue = { path: PropertyKey[]; message: string };

/**
 * Where the shared validator's problems show, for the rule at `index` of
 * `next`. None is dropped: one on this rule goes on its field; one on the
 * whole list (too many rules) goes above the fields; a type that another
 * rule has too goes on Product type, whichever of the two it was reported
 * on; anything wrong with another rule says which rule it is.
 */
function errorsFor(issues: Issue[], next: ProductTypeRuleInput[], index: number): Partial<Record<Field, string>> {
  const found: Partial<Record<Field, string>> = {};
  const ownType = normalizeProductTypeKey(next[index].productTypeKey);
  for (const issue of issues) {
    const [, ruleIndex, field] = issue.path;
    let key: Field = "rule";
    let message = issue.message;
    if (ruleIndex === index) {
      key = FIELDS.includes(field as Field) ? (field as Field) : "rule";
    } else if (typeof ruleIndex === "number") {
      const other = next[ruleIndex];
      if (field === "productTypeKey" && normalizeProductTypeKey(other.productTypeKey) === ownType) {
        key = "productTypeKey";
      } else {
        message = `The rule for ${productTypeLabel(other.productTypeKey)} needs fixing first: ${issue.message}`;
      }
    }
    found[key] ??= message;
  }
  return found;
}

/**
 * Adds or edits one product rule. The form is checked with the profile's own
 * request schema, on the whole list as it would be saved, so every message is
 * the one the API would give, on the field it names.
 */
export function RuleDialog({ open, rule: existing, rules, onClose, onSave }: RuleDialogProps) {
  const [typeText, setTypeText] = useState(existing ? productTypeLabel(existing.productTypeKey) : "");
  const [require, setRequire] = useState<ProductTag[]>(existing?.require ?? []);
  const [preferTags, setPreferTags] = useState<ProductTag[]>(existing?.preferTags ?? []);
  const [preferBrands, setPreferBrands] = useState(existing?.preferBrands.join(", ") ?? "");
  const [avoidTags, setAvoidTags] = useState<ProductTag[]>(existing?.avoidTags ?? []);
  const [avoidBrands, setAvoidBrands] = useState(existing?.avoidBrands.join(", ") ?? "");
  const [qualityTier, setQualityTier] = useState<QualityTier | "">(existing?.qualityTier ?? "");
  const [isSaving, setIsSaving] = useState(false);
  // The rule this opening replaces, by its type as it was when it opened.
  const [replacing] = useState(existing?.productTypeKey ?? null);
  const canWrite = useCanWrite();
  const typeRef = useRef<HTMLInputElement>(null);
  const requireRef = useRef<HTMLFieldSetElement>(null);
  const preferTagsRef = useRef<HTMLFieldSetElement>(null);
  const preferBrandsRef = useRef<HTMLInputElement>(null);
  const avoidTagsRef = useRef<HTMLFieldSetElement>(null);
  const avoidBrandsRef = useRef<HTMLInputElement>(null);
  const qualityTierRef = useRef<HTMLSelectElement>(null);
  const ruleErrorRef = useRef<HTMLParagraphElement>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(FIELDS, {
    productTypeKey: typeRef,
    require: requireRef,
    preferTags: preferTagsRef,
    preferBrands: preferBrandsRef,
    avoidTags: avoidTagsRef,
    avoidBrands: avoidBrandsRef,
    qualityTier: qualityTierRef,
    rule: ruleErrorRef,
  });

  const isAllProducts = [ALL_PRODUCTS, ALL_PRODUCTS_LABEL.toLowerCase()].includes(typeText.trim().toLowerCase());

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open || isSaving) {
      return;
    }
    const rule: ProductTypeRuleInput = {
      productTypeKey: isAllProducts ? ALL_PRODUCTS : typeText,
      require,
      preferTags,
      preferBrands: brandsOf(preferBrands),
      avoidTags,
      avoidBrands: brandsOf(avoidBrands),
      qualityTier: isAllProducts ? null : qualityTier || null,
    };
    const { rules: next, index } = withRule<ProductTypeRuleInput>(rules, rule, replacing);

    const parsed = updateProfileRequestSchema.safeParse({ productTypeRules: next });
    if (!parsed.success) {
      showErrors(errorsFor(parsed.error.issues, next, index));
      return;
    }

    clearErrors();
    setIsSaving(true);
    const saved = await onSave(rule, replacing, parsed.data.productTypeRules![index].productTypeKey);
    setIsSaving(false);
    if (saved) {
      onClose();
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      eyebrow="Product rules"
      title={existing ? "Edit a rule" : "Add a rule"}
      description="What to pick, or never pick, when a grocery item is this type of product."
    >
      <form
        className="composer-modal-form"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
        aria-busy={isSaving || undefined}
      >
        <FormField
          ref={typeRef}
          id="rule-type"
          label="Product type"
          fieldClassName="field-stack"
          required
          data-autofocus
          list="rule-type-options"
          value={typeText}
          error={errors.productTypeKey}
          hint="Pick from the list, or type your own"
          onChange={(event) => setTypeText(event.target.value)}
        />
        <datalist id="rule-type-options">
          <option value={ALL_PRODUCTS_LABEL} />
          {PRODUCT_TYPES.map((type) => (
            <option key={type.key} value={type.label} />
          ))}
        </datalist>

        {errors.rule ? (
          <p ref={ruleErrorRef} id="rule-error" className="field-error" tabIndex={-1}>
            {errors.rule}
          </p>
        ) : null}

        <TagFieldset
          ref={requireRef}
          legend="Always"
          name="require"
          tags={require}
          onChange={setRequire}
          error={errors.require}
        />
        <TagFieldset
          ref={preferTagsRef}
          legend="Prefer"
          name="preferTags"
          tags={preferTags}
          onChange={setPreferTags}
          error={errors.preferTags}
        >
          <FormField
            ref={preferBrandsRef}
            id="rule-prefer-brands"
            label="Brands to prefer"
            fieldClassName="field-stack"
            hint="Separate brands with commas"
            value={preferBrands}
            error={errors.preferBrands}
            onChange={(event) => setPreferBrands(event.target.value)}
          />
        </TagFieldset>
        <TagFieldset
          ref={avoidTagsRef}
          legend="Avoid"
          name="avoidTags"
          tags={avoidTags}
          onChange={setAvoidTags}
          error={errors.avoidTags}
        >
          <FormField
            ref={avoidBrandsRef}
            id="rule-avoid-brands"
            label="Brands to avoid"
            fieldClassName="field-stack"
            hint="Separate brands with commas"
            value={avoidBrands}
            error={errors.avoidBrands}
            onChange={(event) => setAvoidBrands(event.target.value)}
          />
        </TagFieldset>

        {isAllProducts ? null : (
          <SelectField
            ref={qualityTierRef}
            id="rule-quality-tier"
            label="Quality tier for this type"
            fieldClassName="field-stack"
            value={qualityTier}
            error={errors.qualityTier}
            onChange={(event) => setQualityTier(event.target.value as QualityTier | "")}
          >
            <option value="">Use my default</option>
            {QUALITY_TIERS.map((tier) => (
              <option key={tier.key} value={tier.key}>
                {tier.label}
              </option>
            ))}
          </SelectField>
        )}

        <div className="composer-actions">
          <button type="button" className="ghost-button inline-action-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={isSaving || !canWrite}>
            {isSaving ? "Saving…" : "Save rule"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
