/**
 * Kroger authorization-code probe (deep-dive checklist items 4–5).
 *
 *   pnpm kroger:auth-probe              # sign in, add ONE test item to the cart, probe cart endpoints
 *   pnpm kroger:auth-probe -- --no-add  # sign in and test token lifetime/refresh only; touches no cart
 *   pnpm kroger:auth-probe -- --cart-probe --location <id>   # Phase 7 C2: the cart's assumptions, see cartProbe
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
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

import { KROGER_LOCATION_ID_PATTERN } from "@todo-app/shared/kroger";

import { CART_TIMEOUT_MS, cartErrorCode } from "../src/lib/adapters/kroger/user-real";
import type { KrogerList, KrogerProduct, KrogerTokenResponse } from "./kroger-types";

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
const cartProbe = process.argv.includes("--cart-probe");
const locationIndex = process.argv.indexOf("--location");
const locationId = locationIndex >= 0 ? process.argv[locationIndex + 1] : undefined;
// Checked before signing in: a missing id, or the next flag taken as one, would only fail once the searches ran.
if ((cartProbe || locationIndex >= 0) && !(locationId && KROGER_LOCATION_ID_PATTERN.test(locationId))) {
  console.error("--cart-probe needs --location <your store's id>, its 8 digits, to search its products");
  process.exit(1);
}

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

// ---------------------------------------------------------------------------
// --cart-probe (Phase 7 C2)

/** Terms for ordinary products, sold by the unit. */
const ORDINARY_TERMS = ["milk", "bread", "eggs", "butter", "rice", "cereal", "pasta", "peanut butter", "coffee"];
/** Terms likely to find a product sold by weight. */
const BY_WEIGHT_TERMS = ["bananas", "ground beef", "apples", "chicken breast", "deli turkey", "potatoes"];
/** A UPC invented for the probe, in Kroger's 13-digit form, meant to match no product. */
const INVENTED_UPC = "0000000000001";

type ProbeProduct = { upc: string; byWeight: boolean };

/** The app's own token (client credentials), to search products as the app does. */
async function appToken(): Promise<string> {
  const t = await tokenRequest({ grant_type: "client_credentials", scope: "product.compact" });
  if (t.status !== 200 || !t.json.access_token) throw new Error(`app token request failed: HTTP ${t.status}`);
  return t.json.access_token;
}

/** The products a term finds at the store, as UPCs and whether each is sold by weight. Never printed. */
async function searchStore(token: string, term: string): Promise<ProbeProduct[]> {
  const query = new URLSearchParams({ "filter.term": term, "filter.locationId": locationId!, "filter.limit": "10" });
  const res = await fetch(`${BASE}/products?${query}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return [];
  const body = (await res.json().catch(() => ({}))) as KrogerList<KrogerProduct>;
  return (body.data ?? []).flatMap((product) =>
    typeof product.upc === "string" && /^\d{13}$/.test(product.upc)
      ? [{ upc: product.upc, byWeight: product.items?.[0]?.soldBy === "WEIGHT" }]
      : [],
  );
}

/**
 * One `PUT /cart/add`, never retried (a retry could add the items twice). Prints the step, the status and Kroger's
 * error code when the body names one in a code's shape: never the items or the body.
 */
async function probeAdd(step: string, accessToken: string, items: { upc: string; quantity: number }[]) {
  let line: string;
  try {
    const res = await fetch(`${BASE}/cart/add`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(CART_TIMEOUT_MS),
    });
    const text = await res.text().catch(() => "");
    let code: string | null = null;
    try {
      code = text ? cartErrorCode(JSON.parse(text)) : null;
    } catch {
      code = null;
    }
    line = `HTTP ${res.status}${code ? ` | code ${code}` : ""}`;
  } catch (error) {
    // No answer: the items may or may not be in the cart.
    line = `no answer (${error instanceof Error ? error.name : "error"}): check the cart`;
  }
  console.log(`▸ ${step} (${items.length} item${items.length === 1 ? "" : "s"}) → ${line}`);
}

/**
 * C2's checks, each one call, printing statuses and counts only:
 * 1. three ordinary products in one call;
 * 2. one sold by weight, at quantity 2;
 * 3. one of the three again;
 * 4. once the owner has emptied step 1's items from the cart and pressed Enter, two other ordinary products and an
 *    invented UPC in one call.
 * The owner then reads the answers off the Kroger app (phase-7-tasks.md, C2).
 */
async function runCartProbe(accessToken: string) {
  const token = await appToken();
  const ordinary: string[] = [];
  let searched = 0;
  for (const term of ORDINARY_TERMS) {
    if (ordinary.length >= 5) break;
    searched++;
    const found = (await searchStore(token, term)).find((p) => !p.byWeight && !ordinary.includes(p.upc));
    if (found) ordinary.push(found.upc);
  }
  let byWeight: string | null = null;
  for (const term of BY_WEIGHT_TERMS) {
    byWeight = (await searchStore(token, term)).find((p) => p.byWeight)?.upc ?? null;
    if (byWeight) break;
  }
  console.log(
    `\nFound ${ordinary.length} ordinary products (of 5 wanted, from ${searched} searches) and ` +
      `${byWeight ? "a" : "no"} product sold by weight at the store.`,
  );
  if (ordinary.length < 5) throw new Error("not enough ordinary products to run every step");

  await probeAdd(
    "Step 1: three ordinary products in one call",
    accessToken,
    ordinary.slice(0, 3).map((upc) => ({ upc, quantity: 1 })),
  );
  if (byWeight)
    await probeAdd("Step 2: a by-weight product at quantity 2", accessToken, [{ upc: byWeight, quantity: 2 }]);
  else console.log("▸ Step 2 skipped: no product sold by weight found");
  await probeAdd("Step 3: step 1's first product again", accessToken, [{ upc: ordinary[0], quantity: 1 }]);

  console.log(
    "\nCheck the Kroger app now and note steps 1–3. Then remove step 1's three products (and step 3's) from the cart.",
  );
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  await prompt.question("Press Enter once the cart has none of them… ");
  prompt.close();
  await probeAdd("Step 4: two other ordinary products and an invented UPC in one call", accessToken, [
    { upc: ordinary[3], quantity: 1 },
    { upc: ordinary[4], quantity: 1 },
    { upc: INVENTED_UPC, quantity: 1 },
  ]);
  console.log(
    "\nDone. In the Kroger app, check whether either of step 4's two products appeared, answer C2's questions, " +
      "then remove the probe's items from the cart.",
  );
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

  if (cartProbe) {
    await runCartProbe(accessToken);
    return;
  }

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
