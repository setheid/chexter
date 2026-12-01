# Chexter: rules for working in this repo

This repository is **public**. Everything committed, including history, PR descriptions, commit messages, issue
comments and CI artifacts, can be read by anyone. The deployed app is private and invite-only; the code is not. The
README covers the stack, commands and conventions; this file covers what must never become public.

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

## Licensing

The code is UNLICENSED (all rights reserved). Don't add an open-source license file or header, and don't copy in code
whose license would conflict.
