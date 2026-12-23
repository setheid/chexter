/**
 * The Preferences screen (Phase 4 T8): shopping defaults and product rules,
 * stored on the profile (T5), and, when the server has Kroger on, the Kroger
 * store (Phase 5 T5) and account (Phase 7 T7), and, when the model is on, Meal ideas: what Chexter
 * has learned (Phase 6 T9). A lazy chunk: App loads it with React.lazy, so
 * the profile's schemas, the product types and describeRule load with it.
 * Offline it shows the profile the worker cached, with every control off.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { describeRule, productTypeLabel } from "@todo-app/shared/describe-rule";
import {
  QUALITY_TIERS,
  SERVINGS_MAX,
  SERVINGS_MIN,
  TIME_BUDGET_MAX_MINUTES,
  TIME_BUDGET_MIN_MINUTES,
  updateProfileRequestSchema,
  type Profile,
  type ProductTypeRuleInput,
  type QualityTier,
  type UpdateProfileRequest,
} from "@todo-app/shared/profile";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useCanWrite } from "../hooks/useConnectivity";
import { useFormErrors } from "../hooks/useFormErrors";
import { onReconnect } from "../lib/connectivity";
import { toErrorMessage } from "../lib/errors";
import { getProfile, updateProfile } from "../lib/profileApi";
import { FormField } from "./FormField";
import { KrogerAccountSection } from "./KrogerAccountSection";
import { KrogerStoreSection } from "./KrogerStoreSection";
import { LearnedTastesSection } from "./LearnedTastesSection";
import { RuleDialog, withRule } from "./RuleDialog";

type ErrorReporter = (message: string | null) => void;
/**
 * Saves the changes `build` makes from the profile as the last save left it.
 * Saves run one at a time, in order, so two quick ones (Remove, then Remove)
 * each build on the other's result instead of on what was on screen.
 */
type Save = (build: (current: Profile) => UpdateProfileRequest, announcement: string) => Promise<boolean>;

const DEFAULT_FIELDS = ["servingsDefault", "weeknightTimeBudgetMinutes"] as const;
type DefaultField = (typeof DEFAULT_FIELDS)[number];

/**
 * A number field's value for the request: null when empty. A number field
 * whose text isn't a number ("4a", "-") reports itself empty with
 * `validity.badInput`; that is NaN, which the schema refuses, rather than
 * null, which would clear the setting.
 */
function numberOf(input: HTMLInputElement | null, text: string): number | null {
  if (input?.validity.badInput) return Number.NaN;
  return text.trim() ? Number(text) : null;
}

function ShoppingDefaults({ profile, onSave }: { profile: Profile; onSave: Save }) {
  const [tier, setTier] = useState<QualityTier | "">(profile.defaultQualityTier ?? "");
  const [servings, setServings] = useState(profile.servingsDefault?.toString() ?? "");
  const [budget, setBudget] = useState(profile.weeknightTimeBudgetMinutes?.toString() ?? "");
  const [isSaving, setIsSaving] = useState(false);
  const servingsRef = useRef<HTMLInputElement>(null);
  const budgetRef = useRef<HTMLInputElement>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(DEFAULT_FIELDS, {
    servingsDefault: servingsRef,
    weeknightTimeBudgetMinutes: budgetRef,
  });
  const canWrite = useCanWrite();

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const changes: UpdateProfileRequest = {
      defaultQualityTier: tier || null,
      servingsDefault: numberOf(servingsRef.current, servings),
      weeknightTimeBudgetMinutes: numberOf(budgetRef.current, budget),
    };
    // The API's own checks, so the ranges and messages are the ones it gives.
    const parsed = updateProfileRequestSchema.safeParse(changes);
    if (!parsed.success) {
      const found: Partial<Record<DefaultField, string>> = {};
      for (const { path, message } of parsed.error.issues) {
        const field = path[0] as DefaultField;
        if (DEFAULT_FIELDS.includes(field)) found[field] ??= message;
      }
      showErrors(found);
      return;
    }
    clearErrors();
    setIsSaving(true);
    await onSave(() => changes, "Preferences saved");
    setIsSaving(false);
  }

  return (
    <section className="card pref-section" aria-labelledby="pref-defaults-heading">
      <h3 id="pref-defaults-heading">Shopping defaults</h3>
      <form onSubmit={(event) => void handleSubmit(event)} noValidate aria-busy={isSaving || undefined}>
        {/* Disabled offline: every control in it goes with it. */}
        <fieldset className="pref-form" disabled={!canWrite}>
          <fieldset className="pref-fieldset">
            <legend>Quality tier</legend>
            <div className="choice-row">
              {[{ key: "" as const, label: "No preference" }, ...QUALITY_TIERS].map(({ key, label }) => (
                <label key={key}>
                  <input type="radio" name="pref-quality-tier" checked={tier === key} onChange={() => setTier(key)} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <FormField
            ref={servingsRef}
            id="pref-servings"
            label="Default servings"
            fieldClassName="field-stack"
            type="number"
            inputMode="numeric"
            min={SERVINGS_MIN}
            max={SERVINGS_MAX}
            value={servings}
            error={errors.servingsDefault}
            onChange={(event) => setServings(event.target.value)}
          />
          <FormField
            ref={budgetRef}
            id="pref-budget"
            label="Weeknight time budget (minutes)"
            fieldClassName="field-stack"
            type="number"
            inputMode="numeric"
            min={TIME_BUDGET_MIN_MINUTES}
            max={TIME_BUDGET_MAX_MINUTES}
            value={budget}
            error={errors.weeknightTimeBudgetMinutes}
            onChange={(event) => setBudget(event.target.value)}
          />
          <button type="submit" className="primary-button" disabled={isSaving}>
            {isSaving ? "Saving…" : "Save"}
          </button>
        </fieldset>
      </form>
    </section>
  );
}

/** The rule dialog's opening: which rule (by its type; null for a new one), and a number to key it by. */
type Opening = { id: number; ruleKey: string | null };

type Props = {
  onError: ErrorReporter;
  /** The session's `features.kroger`: shows the store section. */
  krogerEnabled: boolean;
  /** The session's `features.krogerCart`: shows the Kroger account section, while Kroger is on for the user. */
  krogerCartEnabled: boolean;
  /** The session's `features.llm`: shows Meal ideas (what Chexter has learned). */
  llmEnabled: boolean;
  /**
   * Whether the user turned Kroger off, as the app holds it (useKrogerChoice),
   * so every screen agrees; null until known, when the profile's copy stands in.
   */
  krogerOptOut: boolean | null;
  /** Saves it, for the whole app; resolves to whether it saved. */
  onKrogerOptOutChange: (optOut: boolean) => Promise<boolean>;
  /**
   * useKrogerChoice's `observe`: this screen's profile load is handed to the
   * app's copy, so a fresher answer here (the app's load failed, or another
   * tab changed it) wins there too and the two agree.
   */
  observeKrogerOptOut?: () => (profile: Profile) => void;
  /** The Kroger store was saved or removed, for Build Kroger cart's words. */
  onKrogerStoreChange?: () => void;
};

export default function PreferencesView({
  onError,
  krogerEnabled,
  krogerCartEnabled,
  llmEnabled,
  krogerOptOut,
  onKrogerOptOutChange,
  observeKrogerOptOut,
  onKrogerStoreChange,
}: Props) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Bumped to load the profile again after a failure.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [editing, setEditing] = useState<Opening | null>(null);
  // The last opening's id: the dialog is keyed by it, and keeps it while it closes.
  const [lastOpening, setLastOpening] = useState(0);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // The profile as the last load or save left it, for the next save to build on.
  const latest = useRef<Profile | null>(null);
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  const canWrite = useCanWrite();
  const { announce } = useAnnouncer();

  const observeChoice = useEffectEvent(() => observeKrogerOptOut?.());

  useEffect(() => {
    let current = true;
    const observed = observeChoice();
    getProfile().then(
      (loaded) => {
        // Applied even if the screen has closed: it's still the newest answer.
        observed?.(loaded);
        if (!current) return;
        latest.current = loaded;
        setProfile(loaded);
        if (loadAttempt > 0) onError(null);
      },
      (error: unknown) => {
        if (current) {
          setLoadFailed(true);
          onError(toErrorMessage(error, "Unable to load your preferences"));
        }
      },
    );
    return () => {
      current = false;
    };
  }, [onError, loadAttempt]);

  function retryLoad() {
    setLoadFailed(false);
    setLoadAttempt((attempt) => attempt + 1);
  }

  // Back online after a load that failed: try again.
  const reloadIfFailed = useEffectEvent(() => {
    if (loadFailed) retryLoad();
  });
  useEffect(() => onReconnect(() => reloadIfFailed()), []);

  const save: Save = (build, announcement) => {
    const run = saves.current.then(async () => {
      try {
        const reply = await updateProfile(build(latest.current!));
        // Only the store routes change the store. One they changed while this
        // request ran isn't in its reply yet, so the reply's copy doesn't win.
        const saved = { ...reply, krogerLocationId: latest.current!.krogerLocationId };
        latest.current = saved;
        setProfile(saved);
        onError(null);
        announce(announcement);
        return true;
      } catch (error) {
        onError(toErrorMessage(error, "Unable to save your preferences"));
        return false;
      }
    });
    saves.current = run;
    return run;
  };

  if (!profile) {
    return loadFailed ? (
      <div className="empty-note">
        <p>Your preferences couldn&apos;t load.</p>
        <button type="button" className="ghost-button" onClick={retryLoad}>
          Try again
        </button>
      </div>
    ) : (
      <p className="empty-note">Loading preferences…</p>
    );
  }

  const rules = profile.productTypeRules;
  const optOut = krogerOptOut ?? profile.krogerOptOut;

  function openRule(ruleKey: string | null) {
    const id = lastOpening + 1;
    setLastOpening(id);
    setEditing({ id, ruleKey });
  }

  async function removeRule(ruleKey: string) {
    const removed = (current: Profile) => ({
      productTypeRules: current.productTypeRules.filter((rule) => rule.productTypeKey !== ruleKey),
    });
    if (await save(removed, `Rule for ${productTypeLabel(ruleKey)} removed`)) {
      // Its buttons went with it.
      addButtonRef.current?.focus();
    }
  }

  const opening = editing?.id ?? lastOpening;
  const editedRule =
    editing?.ruleKey != null ? rules.find((rule) => rule.productTypeKey === editing.ruleKey) : undefined;

  return (
    <section className="board single-column pref-board">
      <KrogerStoreSection
        enabled={krogerEnabled}
        locationId={profile.krogerLocationId}
        optOut={optOut}
        onOptOutChange={onKrogerOptOutChange}
        onChange={(krogerLocationId) => {
          // Saved by the store routes, not PATCH: kept in step here for the next save to build on.
          const changed = { ...(latest.current ?? profile), krogerLocationId };
          latest.current = changed;
          setProfile(changed);
          onKrogerStoreChange?.();
        }}
        onError={onError}
      />
      <KrogerAccountSection enabled={krogerEnabled && krogerCartEnabled && !optOut} onError={onError} />
      <ShoppingDefaults profile={profile} onSave={save} />

      <section className="card pref-section" aria-labelledby="pref-rules-heading">
        <h3 id="pref-rules-heading">Product rules</h3>
        <p className="muted">
          Rules for what to buy for each type of product. The cart builder will follow them when it picks products.
        </p>
        {rules.length ? (
          <ul className="pref-rules">
            {rules.map((rule) => {
              const label = productTypeLabel(rule.productTypeKey);
              return (
                <li key={rule.productTypeKey}>
                  <span>{describeRule(rule)}</span>
                  <span className="pref-rule-actions">
                    <button
                      type="button"
                      className="ghost-button pref-small-button"
                      aria-label={`Edit the rule for ${label}`}
                      disabled={!canWrite}
                      onClick={() => openRule(rule.productTypeKey)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="ghost-button pref-small-button"
                      aria-label={`Remove the rule for ${label}`}
                      disabled={!canWrite}
                      onClick={() => void removeRule(rule.productTypeKey)}
                    >
                      Remove
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="empty-note">No rules yet. Add one for a type of product, or for all products.</p>
        )}
        <button
          ref={addButtonRef}
          type="button"
          className="primary-button"
          disabled={!canWrite}
          onClick={() => openRule(null)}
        >
          Add a rule
        </button>
      </section>

      {llmEnabled ? <LearnedTastesSection onError={onError} /> : null}

      {/* One per opening, so each starts from its rule; a save still running from an earlier one can't close it. */}
      <RuleDialog
        key={opening}
        open={editing !== null}
        rule={editedRule}
        rules={rules}
        onClose={() => setEditing((current) => (current?.id === opening ? null : current))}
        onSave={(rule: ProductTypeRuleInput, replacing: string | null, productTypeKey: string) =>
          save(
            (current) => ({ productTypeRules: withRule(current.productTypeRules, rule, replacing).rules }),
            `Rule for ${productTypeLabel(productTypeKey)} saved`,
          )
        }
      />
    </section>
  );
}
