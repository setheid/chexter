import { useState } from "react";

import type { AuthState } from "../hooks/useAuth";

type AuthGateProps = {
  authState: AuthState;
  errorMessage: string | null;
  onClaim: (pass: string) => void;
};

export function AuthGate({ authState, errorMessage, onClaim }: AuthGateProps) {
  const [pass, setPass] = useState("");

  if (authState === "loading") {
    return <div className="screen-center">Checking session…</div>;
  }

  if (authState !== "unauthenticated") {
    return null;
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onClaim(pass);
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <p className="eyebrow">Todo Planner</p>
        <h1>Open with the shared pass link</h1>
        <p>
          The intended sign-in flow is a URL containing <code>?pass=...</code>. A manual fallback is available below for local
          development.
        </p>
        <form onSubmit={handleSubmit} className="stack-form">
          <input value={pass} onChange={(event) => setPass(event.target.value)} placeholder="Enter shared pass" />
          <button type="submit">Sign in</button>
        </form>
        {errorMessage ? <p className="error-text">{errorMessage}</p> : null}
      </div>
    </div>
  );
}
