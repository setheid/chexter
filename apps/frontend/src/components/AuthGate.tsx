import { useRef, useState } from "react";

import type { LoginRequest } from "@todo-app/shared";

import { useFormErrors } from "../hooks/useFormErrors";
import { OfflineError } from "../lib/api";
import { OFFLINE_SIGN_IN_MESSAGE, toErrorMessage } from "../lib/errors";
import { BrandLogo } from "./BrandLogo";
import { FormField } from "./FormField";
import { UpdateBanner } from "./UpdateBanner";

type AuthGateProps = {
  authState: "loading" | "unauthenticated";
  /** A problem from outside the form, e.g. the session check couldn't reach the API. */
  errorMessage: string | null;
  /** Rejects with the message to show (the backend's, which is deliberately generic). */
  onSignIn: (credentials: LoginRequest) => Promise<void>;
};

const FOCUS_ORDER = ["form", "email", "password"] as const;

export function AuthGate({ authState, errorMessage, onSignIn }: AuthGateProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const formErrorRef = useRef<HTMLParagraphElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const { errors, showErrors, clearErrors } = useFormErrors(FOCUS_ORDER, {
    form: formErrorRef,
    email: emailRef,
    password: passwordRef,
  });

  if (authState === "loading") {
    return <main className="screen-center">Checking session…</main>;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const fieldErrors: { email?: string; password?: string } = {};
    if (!email.trim()) {
      fieldErrors.email = "Enter your email address";
    }
    if (!password) {
      fieldErrors.password = "Enter your password";
    }
    if (fieldErrors.email || fieldErrors.password) {
      showErrors(fieldErrors);
      return;
    }

    setIsSubmitting(true);
    clearErrors();
    try {
      await onSignIn({ email, password });
    } catch (error) {
      setPassword("");
      showErrors({
        form: error instanceof OfflineError ? OFFLINE_SIGN_IN_MESSAGE : toErrorMessage(error, "Unable to sign in"),
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  const formError = errors.form ?? errorMessage;

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <UpdateBanner />
        <BrandLogo className="auth-logo" />
        <h1>Sign in</h1>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="stack-form"
          noValidate
          aria-label="Sign in"
          aria-busy={isSubmitting || undefined}
        >
          {formError ? (
            <p ref={formErrorRef} id="login-form-error" className="form-error" tabIndex={-1}>
              {formError}
            </p>
          ) : null}
          <FormField
            ref={emailRef}
            id="login-email"
            required
            label="Email"
            type="email"
            autoComplete="email"
            value={email}
            error={errors.email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <FormField
            ref={passwordRef}
            id="login-password"
            required
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            error={errors.password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <button type="submit" disabled={isSubmitting}>
            {isSubmitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="muted auth-footnote">New here? Accounts are invite-only. Open the invite link you were sent.</p>
      </div>
    </main>
  );
}
