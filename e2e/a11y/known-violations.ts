/**
 * Axe violations that existed when the gate landed (Phase 2 T3), each owned by
 * the Phase 2 task that will fix it. The scan ignores a listed rule on its
 * listed state for elements inside `within`, and fails on everything else. It
 * also fails when an entry stops matching, so fixing one means deleting its
 * entry here; known-violations.test.ts fails on an entry whose state
 * views.spec.ts no longer scans.
 *
 * Nothing may be added to this list. T9 deletes the file and its lookup in
 * scan.ts, after which the scan is strict. See docs/specs/phase-2-tasks.md.
 */
export type KnownViolation = {
  /** axe rule id, e.g. "region". */
  rule: string;
  /** The state name passed to expectNoA11yViolations. */
  state: string;
  /**
   * The container the failing elements must be inside, as a CSS selector
   * (matched with Element.closest). The same rule failing outside it is new.
   */
  within: string;
  /** Set when it fails on one Playwright project only, e.g. "mobile-webkit". */
  project?: string;
  /** The Phase 2 task that removes this entry. */
  task: "T4" | "T5" | "T6" | "T7" | "T8";
};

// The signed-out pages and "already signed in" render outside the app shell,
// with no <main> and no landmark around their content.
const AUTH_PAGES = [
  "sign in",
  "signup: valid invite",
  "signup: used invite",
  "signup: expired invite",
  "signup: revoked invite",
  "signup: unknown invite",
  "signup: missing invite",
  "already signed in",
];

export const KNOWN_VIOLATIONS: readonly KnownViolation[] = [
  ...AUTH_PAGES.flatMap((state) => [
    // A page-level rule: axe reports it on <html>.
    { rule: "landmark-one-main", state, within: "html", task: "T4" } as const,
    // axe reports the highest ancestor with nothing in a landmark, which on the
    // invite error screens is #root itself. Anything portaled to <body> is new.
    { rule: "region", state, within: "#root", task: "T4" } as const,
  ]),

  // Portaled to <body>, outside every landmark. A <dialog> counts as a region,
  // so the shared Dialog clears these.
  { rule: "region", state: "recipe viewer", within: ".composer-modal", task: "T5" },
  { rule: "region", state: "recipe editor", within: ".composer-modal", task: "T5" },
  { rule: "region", state: "meal picker", within: ".composer-modal", task: "T5" },
];
