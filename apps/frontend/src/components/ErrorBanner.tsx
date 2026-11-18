import { useCallback, useState } from "react";

/** The message shown, and a number that changes with every report, even of the same message. */
export type ReportedError = { message: string; key: number } | null;

/**
 * The app's error state, for `ErrorBanner`. `report(message)` shows a
 * message, `report(null)` clears it. Each report is a new banner, so a
 * failure that repeats the last one's text is still read.
 */
export function useErrorReport() {
  const [error, setError] = useState<ReportedError>(null);
  const report = useCallback((message: string | null) => {
    setError((current) => (message === null ? null : { message, key: (current?.key ?? 0) + 1 }));
  }, []);
  return [error, report] as const;
}

/**
 * The app's one error banner, a `role="alert"` region. The region is always
 * rendered, so it is already in the page when a message goes in (inserting a
 * region together with its text isn't read reliably). The message itself is
 * keyed by report, so a repeated message replaces the node and is read again
 * rather than leaving the region unchanged.
 */
export function ErrorBanner({ error }: { error: ReportedError }) {
  return (
    <div role="alert">
      {error ? (
        <p key={error.key} className="error-text banner">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}
