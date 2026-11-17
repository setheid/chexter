import { useCallback, useEffect, useRef, useState } from "react";

import {
  DISPLAY_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  signupRequestSchema,
  type InviteInvalidReason,
  type MeResponse,
} from "@todo-app/shared";

import { useFormErrors, type FormErrors } from "../hooks/useFormErrors";
import { ApiError, getInviteStatus, signup } from "../lib/api";
import { toErrorMessage } from "../lib/errors";
import { FormField } from "./FormField";

type SignupPageProps = {
  /** From the link's #invite= fragment, already stripped from the address bar. */
  inviteToken: string | null;
  onSignedUp: (session: MeResponse) => void;
};

type Screen =
  | { kind: "checking" }
  | { kind: "form" }
  | { kind: "invalid"; reason: InviteInvalidReason | "missing" }
  // 404: SIGNUP_ENABLED is off on the backend.
  | { kind: "unavailable" }
  | { kind: "error"; message: string };

type Field = "email" | "displayName" | "password";

const FOCUS_ORDER = ["form", "email", "displayName", "password"] as const;
type SignupErrors = FormErrors<(typeof FOCUS_ORDER)[number]>;

const INVALID_SCREENS: Record<InviteInvalidReason | "missing", { title: string; body: string }> = {
  used: {
    title: "This invite has already been used",
    body: "Each invite link works once. If you signed up with it, sign in instead. Otherwise, ask for a new link.",
  },
  expired: {
    title: "This invite has expired",
    body: "Invite links only work for a limited time. Ask the person who invited you for a new one.",
  },
  revoked: {
    title: "This invite was cancelled",
    body: "The person who sent it cancelled it. Ask them for a new link if you still need one.",
  },
  unknown: {
    title: "We couldn't find this invite",
    body: "Check that you opened the whole link, exactly as it was sent. If it still doesn't work, ask for a new one.",
  },
  missing: {
    title: "You need an invite to sign up",
    body: "Accounts are invite-only. Open the invite link you were sent to create one.",
  },
};

function fieldMessage(field: Field, value: string, schemaMessage: string): string {
  switch (field) {
    case "email":
      return value.trim() ? "Enter a valid email address, like name@example.com" : "Enter your email address";
    case "displayName":
      return value.trim()
        ? `Display name must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`
        : "Enter a display name";
    case "password":
      // The shared schema's messages are already written for people.
      return value ? schemaMessage : "Enter a password";
  }
}

export function SignupPage({ inviteToken, onSignedUp }: SignupPageProps) {
  const [screen, setScreen] = useState<Screen>(
    inviteToken ? { kind: "checking" } : { kind: "invalid", reason: "missing" },
  );
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const formErrorRef = useRef<HTMLParagraphElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(FOCUS_ORDER, {
    form: formErrorRef,
    email: emailRef,
    displayName: displayNameRef,
    password: passwordRef,
  });
  // Both refs survive StrictMode's dev-only second effect run, so these guards
  // hold across it: one invite-status request per token (the endpoint is rate
  // limited), and no focus move on the first screen.
  const checkedToken = useRef<string | null>(null);
  const focusedScreenKind = useRef<Screen["kind"]>(screen.kind);

  const checkInvite = useCallback(async () => {
    if (!inviteToken) {
      return;
    }
    setScreen({ kind: "checking" });
    try {
      const status = await getInviteStatus(inviteToken);
      setScreen(status.valid ? { kind: "form" } : { kind: "invalid", reason: status.reason });
    } catch (error) {
      setScreen(
        error instanceof ApiError && error.status === 404
          ? { kind: "unavailable" }
          : { kind: "error", message: toErrorMessage(error, "Unable to check this invite") },
      );
    }
  }, [inviteToken]);

  useEffect(() => {
    if (checkedToken.current === inviteToken) {
      return;
    }
    checkedToken.current = inviteToken;
    void checkInvite();
  }, [inviteToken, checkInvite]);

  // When the page swaps to a different screen, move focus to its heading so
  // screen reader users hear what changed. Not on first render.
  useEffect(() => {
    if (focusedScreenKind.current === screen.kind) {
      return;
    }
    focusedScreenKind.current = screen.kind;
    if (screen.kind !== "checking") {
      headingRef.current?.focus();
    }
  }, [screen.kind]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting || !inviteToken) {
      return;
    }

    const values = { email, displayName, password };
    const parsed = signupRequestSchema.safeParse({ inviteToken, ...values });
    if (!parsed.success) {
      const fieldErrors: SignupErrors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === "inviteToken") {
          setScreen({ kind: "invalid", reason: "unknown" });
          return;
        }
        if ((field === "email" || field === "displayName" || field === "password") && !fieldErrors[field]) {
          fieldErrors[field] = fieldMessage(field, values[field], issue.message);
        }
      }
      showErrors(fieldErrors);
      return;
    }

    setIsSubmitting(true);
    clearErrors();
    try {
      onSignedUp(await signup(parsed.data));
    } catch (error) {
      await handleSignupError(error);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSignupError(error: unknown) {
    if (error instanceof ApiError) {
      if (error.status === 404) {
        setScreen({ kind: "unavailable" });
        return;
      }
      if (error.status === 409) {
        // Email already in use, or another signup for it is mid-flight. The
        // invite is not spent, so the person can fix the email and retry.
        showErrors({ email: error.message });
        return;
      }
      if (error.status === 410) {
        // The invite died while the form was open (used, expired or revoked):
        // ask again so the right screen shows.
        try {
          const status = await getInviteStatus(inviteToken!);
          if (!status.valid) {
            setScreen({ kind: "invalid", reason: status.reason });
            return;
          }
        } catch {
          // Fall through to the backend's own message.
        }
      }
    }
    showErrors({ form: toErrorMessage(error, "Unable to create your account") });
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <p className="eyebrow">Todo Planner</p>
        {renderScreen()}
      </div>
    </div>
  );

  function renderScreen() {
    switch (screen.kind) {
      case "checking":
        return (
          <p role="status" className="muted">
            Checking your invite…
          </p>
        );

      case "invalid": {
        const copy = INVALID_SCREENS[screen.reason];
        return (
          <>
            <h1 ref={headingRef} tabIndex={-1}>
              {copy.title}
            </h1>
            <p>{copy.body}</p>
            <a className="text-link standalone-link" href="/">
              Go to sign in
            </a>
          </>
        );
      }

      case "unavailable":
        return (
          <>
            <h1 ref={headingRef} tabIndex={-1}>
              Signups are closed right now
            </h1>
            <p>New accounts can&apos;t be created at the moment. Try your invite link again later.</p>
            <a className="text-link standalone-link" href="/">
              Go to sign in
            </a>
          </>
        );

      case "error":
        return (
          <>
            <h1 ref={headingRef} tabIndex={-1}>
              We couldn&apos;t check your invite
            </h1>
            <p className="form-error">{screen.message}</p>
            <button type="button" className="primary-button" onClick={() => void checkInvite()}>
              Try again
            </button>
          </>
        );

      case "form":
        return (
          <>
            <h1 ref={headingRef} tabIndex={-1}>
              Create your account
            </h1>
            <form
              onSubmit={(event) => void handleSubmit(event)}
              className="stack-form"
              noValidate
              aria-label="Create your account"
            >
              {errors.form ? (
                <p ref={formErrorRef} id="signup-form-error" className="form-error" tabIndex={-1}>
                  {errors.form}
                </p>
              ) : null}
              <FormField
                ref={emailRef}
                id="signup-email"
                label="Email"
                type="email"
                autoComplete="email"
                value={email}
                error={errors.email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <FormField
                ref={displayNameRef}
                id="signup-display-name"
                label="Display name"
                autoComplete="nickname"
                hint={`What the app calls you. Up to ${DISPLAY_NAME_MAX_LENGTH} characters.`}
                value={displayName}
                error={errors.displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <FormField
                ref={passwordRef}
                id="signup-password"
                label="Password"
                type="password"
                autoComplete="new-password"
                hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
                value={password}
                error={errors.password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button type="submit" disabled={isSubmitting}>
                {isSubmitting ? "Creating account…" : "Create account"}
              </button>
            </form>
            <p className="muted auth-footnote">
              Already have an account?{" "}
              <a className="text-link" href="/">
                Sign in
              </a>
            </p>
          </>
        );
    }
  }
}
