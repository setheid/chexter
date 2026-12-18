# Chexter: rules for working in this repo

This repository is **public**. Everything committed, including history, PR descriptions, commit messages, issue
comments and CI artifacts, can be read by anyone. The deployed app is private and invite-only; the code is not. The
README covers the stack, commands and conventions; this file covers what must never become public, and the rules for
limiting requests that are easy to get subtly wrong.

## Never commit

- **Secrets.** `.env` files, `KROGER_CLIENT_ID` / `KROGER_CLIENT_SECRET`, MongoDB URIs that carry credentials, session
  or cookie secrets, Railway or GitHub tokens, private keys. A new setting goes in `apps/backend/.env.example` with a
  placeholder value, and its real value lives only in the local `.env` and Railway.
- **Deployment details.** The real domain is written `app.example.com` everywhere in the repo. No real hostnames,
  `*.up.railway.app` URLs, Railway project/service/environment IDs, Cloudflare zone details or production IPs.
- **Real third-party data.** No Kroger API responses, product or price snapshots, store or location IDs from a real
  account. `pnpm kroger:probe` writes to `apps/backend/test/fixtures/kroger/`, which is gitignored; keep it that way.
  Tests use hand-written fixtures modeled on the documented shapes.
- **Personal data.** No real receipts (store addresses, card digits, timestamps), real names, emails or phone numbers of
  the owner or invited users, invite links or tokens, or production database dumps or exports. Test data uses
  `example.com` addresses and obviously fake names.
- **Screenshots and recordings of the real app.** Screenshots in docs, prototypes and PRs come from the local app with
  seeded or fake data. CI artifacts (a11y screenshots, Playwright reports) are public on a public repo, so e2e data must
  stay synthetic.

When a task needs real data to work out a shape or a bug, use it locally and write a fake fixture from it. When unsure
whether something is sensitive, leave it out and ask.

## Checks

- A gitleaks pre-commit hook (`.githooks/pre-commit`, installed by `pnpm install`) scans staged changes. Don't bypass
  it with `--no-verify`. A false positive is fixed in `.gitleaks.toml` with a narrow allowlist entry and a comment, never
  by allowlisting a whole file or rule.
- CI's `secrets` job runs gitleaks over the full history on every push and PR.
- These catch credential-shaped strings, not personal data or hostnames. Before committing, read the diff for anything
  in the list above.

## If something sensitive was pushed

Stop and tell the owner. Deleting it in a new commit does not remove it from history or from forks and caches: a leaked
secret must be rotated first (Kroger developer portal, Railway variables, MongoDB user), and only then is history
rewritten, if at all.

## Limiting requests

Rate limits, record limits and request bounds protect a public API, so a mistake in one either lets a client past it
or breaks the app for real users. Each rule below is there because breaking it did one or the other.

- **Address keys go through `normalizeIP`.** A rate-limit key built from an address uses `normalizeIP` from
  `@fastify/rate-limit`, which counts an IPv6 client's whole /64 as one address and an IPv4-mapped address as its IPv4
  one. A custom `keyGenerator` replaces the plugin's default key and loses that. With the raw `request.ip`, every
  address in a /64 gets its own budget.
- **User keys come from `getSessionIdentity`.** It looks the session up once per request and shares the answer with
  `requireSession`. `request.userId` is set only by `requireSession`, so on a route without it (the session check,
  logout, sign-in) every user would look signed out and share their address's budget.
- **The API-wide limiter is an `onRequest` hook on the `/api` scope** (`app.ts`). There it counts every API request
  before any route plugin's hooks run, signed in or not, and whether or not a route matched. A limiter added per route
  (the plugin's `global` option, or `config.rateLimit`) runs after the route plugin's own hooks, so a request that
  `requireSession` refuses with a 401 is never counted.
- **A second limiter on a request comes from `createRateLimit`.** The limiters `rateLimit()` makes all skip a request
  that another of them has counted, so one would silently switch off a route's own stricter limit.
- **Refuse before reading the body.** A check that needs no body (session, admin, an `/api` path no route matches) is
  an `onRequest` hook, so the body of a refused request is never read.
- **Record limits are checked in the service that writes** (`lib/user-limits.ts`), not in the route. The check comes:
  - after every other check that could refuse the request, so a user at the limit is told what is wrong with the
    request itself;
  - before anything is written, including records the app makes for itself, such as the Groceries bucket;
  - with only the records the request will insert counted: not an entry that a retry with the same request id already
    wrote, but also any record a write creates as a side effect, such as a merge target's item setting.

  The app's own records of something that already happened are never refused: a repeating task's next occurrence, a
  purchase recorded when a Groceries task is done, a product a cart send marks `tried`. Refusing one loses the record
  without undoing what happened.
- **A new bound on stored data must accept what is already stored.** The frontend checks each request against the
  shared schema before sending it, so a bound added to a request schema that a stored value breaks stops that record
  from being saved, even unchanged. Either migrate the stored data first, or check the bound in the service against
  the saved value: a saved value above the bound can be kept or lowered, never raised (as `servingsCeiling` does). The
  UI uses the same shared helper.
- **A control at its bound sends nothing.** A stepper at its limit is `aria-disabled` and ignores the press. A no-op
  write would still count against the write limit, and `disabled` would drop keyboard focus. Style it without
  `opacity`, as `.move-button:disabled` is styled: the stylesheet contrast check (`e2e/a11y/contrast.test.ts`) counts an
  `aria-disabled` control as enabled.

## Licensing

The code is UNLICENSED (all rights reserved). Don't add an open-source license file or header, and don't copy in code
whose license would conflict.
