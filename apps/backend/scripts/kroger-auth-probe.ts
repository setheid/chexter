/**
 * Kroger authorization-code probe (deep-dive checklist items 4–5).
 *
 *   pnpm kroger:auth-probe              # sign in, add ONE test item to the cart, probe cart endpoints
 *   pnpm kroger:auth-probe -- --no-add  # sign in and test token lifetime/refresh only; touches no cart
 *
 * Stop the backend dev server first: this script listens on KROGER_REDIRECT_URI's port and path, the app's own
 * callback (http://localhost:3001/api/kroger/callback since Phase 7 T2; register it in Kroger's portal, C1).
 * Opens your browser to Kroger's consent page, catches the callback, exchanges the code (PKCE).
 * Never prints or saves credentials, codes, or tokens; only status codes, lifetimes, and error bodies.
 */
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { KrogerTokenResponse } from "./kroger-types";

const backendRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
try {
  process.loadEnvFile(join(backendRoot, ".env"));
} catch {
  /* checked below */
}

const clientId = process.env.KROGER_CLIENT_ID;
const clientSecret = process.env.KROGER_CLIENT_SECRET;
const redirectUri = process.env.KROGER_REDIRECT_URI;
if (!clientId || !clientSecret || !redirectUri) {
  console.error("Set KROGER_CLIENT_ID, KROGER_CLIENT_SECRET, KROGER_REDIRECT_URI in apps/backend/.env");
  process.exit(1);
}

const BASE = "https://api.kroger.com/v1";
const SCOPE = "cart.basic:write";
const TEST_UPC = "0001111041700"; // Kroger 2% milk, from the saved fixtures; harmless to delete from the cart
const basic = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
const addToCart = !process.argv.includes("--no-add");

const b64url = (b: Buffer) => b.toString("base64url");
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(`${BASE}/connect/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basic },
    body: new URLSearchParams(params),
  });
  const json = (await res.json().catch(() => ({}))) as KrogerTokenResponse;
  return { status: res.status, json };
}

function waitForCode(): Promise<string> {
  const url = new URL(redirectUri!);
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", url.origin);
      if (u.pathname !== url.pathname) {
        res.writeHead(404).end();
        return;
      }
      const err = u.searchParams.get("error");
      const code = u.searchParams.get("code");
      const ok = !err && code && u.searchParams.get("state") === state;
      res.writeHead(ok ? 200 : 400, { "Content-Type": "text/plain" });
      res.end(
        ok ? "Signed in. You can close this tab and return to the terminal." : "Sign-in failed. See the terminal.",
      );
      server.close();
      if (ok) resolve(code);
      else
        reject(
          new Error(
            `callback error: ${err ?? "state mismatch or missing code"} ${u.searchParams.get("error_description") ?? ""}`,
          ),
        );
    });
    server.on("error", reject);
    server.listen(Number(url.port), url.hostname, () => {
      const authUrl =
        `${BASE}/connect/oauth2/authorize?` +
        new URLSearchParams({
          scope: SCOPE,
          response_type: "code",
          client_id: clientId!,
          redirect_uri: redirectUri!,
          state,
          code_challenge: challenge,
          code_challenge_method: "S256",
        }).toString();
      console.log("Opening your browser to sign in to Kroger (waiting up to 5 minutes)…");
      execFile("open", [authUrl], (e) => {
        if (e) console.log("Couldn't open a browser automatically. Open this URL manually:\n" + authUrl);
      });
    });
    setTimeout(
      () => {
        server.close();
        reject(new Error("timed out waiting for sign-in"));
      },
      5 * 60 * 1000,
    ).unref();
  });
}

async function main() {
  const code = await waitForCode();
  console.log("✔ callback received");

  const t = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri!,
    code_verifier: verifier,
  });
  if (t.status !== 200 || !t.json.access_token) {
    console.error(`Token exchange failed: HTTP ${t.status}`, {
      error: t.json.error,
      error_description: t.json.error_description,
    });
    process.exit(1);
  }
  console.log(
    `✔ token exchange: HTTP 200 | expires_in=${t.json.expires_in}s | refresh_token issued: ${Boolean(t.json.refresh_token)} | ` +
      `token fields: ${Object.keys(t.json)
        .filter((k) => !/token$/.test(k))
        .join(", ")}`,
  );
  const accessToken = t.json.access_token;

  if (t.json.refresh_token) {
    const r = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.json.refresh_token });
    // Compare in memory only; never print either token.
    const returned = typeof r.json.refresh_token === "string" ? r.json.refresh_token : null;
    const rotation =
      returned === null
        ? "no refresh_token returned"
        : returned !== t.json.refresh_token
          ? "ROTATED (new value)"
          : "NOT rotated (same value)";
    console.log(
      `✔ refresh: HTTP ${r.status} | expires_in=${r.json.expires_in}s | refresh token: ${rotation}` +
        (r.status !== 200 ? ` | error=${r.json.error}` : ""),
    );
  }

  const authed = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  if (addToCart) {
    // Try the documented-by-mirrors shape first, then variants if rejected.
    const variants: Array<{ label: string; body: unknown }> = [
      { label: "items[{upc,quantity}]", body: { items: [{ upc: TEST_UPC, quantity: 1 }] } },
      {
        label: "items[{upc,quantity,modality:PICKUP}]",
        body: { items: [{ upc: TEST_UPC, quantity: 1, modality: "PICKUP" }] },
      },
    ];
    for (const v of variants) {
      const res = await fetch(`${BASE}/cart/add`, { method: "PUT", headers: authed, body: JSON.stringify(v.body) });
      const text = await res.text();
      console.log(
        `\n▸ PUT /cart/add [${v.label}] → HTTP ${res.status}${text ? ` | ${text.slice(0, 300)}` : " | (empty body)"}`,
      );
      if (res.ok) break;
      // Re-sending ADDS again (there is no cart sync), so only try the next payload after a definite
      // validation rejection (400/422). A 5xx, 401/403, 429, or anything else is ambiguous: the first request
      // may have taken effect, so stop instead of risking a second test item.
      if (res.status !== 400 && res.status !== 422) {
        console.log("  stopping: non-validation failure; not retrying because a retry could add the item twice");
        break;
      }
    }
  }

  // Non-destructive probes for a cart read endpoint. Expect 404/405 if none exists.
  for (const path of ["/cart", "/carts"]) {
    const res = await fetch(`${BASE}${path}`, { headers: authed });
    console.log(`\n▸ GET ${path} → HTTP ${res.status} | ${(await res.text()).slice(0, 200)}`);
  }

  console.log(
    addToCart
      ? "\nDone. Open the Kroger app/site and check your cart for one 2% milk; remove it by hand. Re-run with --no-add to avoid adding again."
      : "\nDone (no cart changes made).",
  );
}

main().catch((err) => {
  console.error("Probe failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
