import { z } from "zod";

// Zod compiles fast object validators with `new Function`, after probing for
// it once. The backend's Content-Security-Policy has no 'unsafe-eval', so the
// probe would fail (harmlessly) and still be reported as a CSP violation.
// jitless skips both. It must run before any schema is built, so main.tsx
// imports this module first, ahead of everything that reaches
// @todo-app/shared.
z.config({ jitless: true });
