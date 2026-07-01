type AuthGateProps = {
  authState: "loading" | "authenticated" | "unauthenticated";
  manualPass: string;
  authError: string | null;
  onManualPassChange: (value: string) => void;
  onManualClaim: (event: React.SubmitEvent<HTMLFormElement>) => Promise<void>;
};

export function AuthGate({
  authState,
  manualPass,
  authError,
  onManualPassChange,
  onManualClaim,
}: AuthGateProps) {
  if (authState === "loading") {
    return <div className="screen-center">Checking session…</div>;
  }

  if (authState !== "unauthenticated") {
    return null;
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
        <form onSubmit={onManualClaim} className="stack-form">
          <input
            value={manualPass}
            onChange={(event) => onManualPassChange(event.target.value)}
            placeholder="Enter shared pass"
          />
          <button type="submit">Sign in</button>
        </form>
        {authError ? <p className="error-text">{authError}</p> : null}
      </div>
    </div>
  );
}
