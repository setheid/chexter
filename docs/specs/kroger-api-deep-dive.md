# Kroger Public API — Deep Dive

**Status:** research notes plus live verification, 2026-11-10. Companion to the [V2 roadmap](v2-roadmap.md)
(Phases 5 and 7).

**How to read this:** two kinds of claims appear below. **Verified** means our own probe scripts observed it against
the production API (`api.kroger.com`) with the real app credentials; those are in the "Verified against the live API"
section and are the ones to build on. **Reported** means it comes from third-party mirrors and an unofficial client
library (listed at the bottom), because developer.kroger.com is a JavaScript SPA that serves no content to plain
fetches. Where the two disagree, verified wins. The rate limits and usage terms are still reported only.

## The API surface (reported)

Eight endpoints total in the public API:

| Endpoint | Auth | Scope |
|---|---|---|
| `POST /connect/oauth2/token` | HTTP Basic (client id/secret) | — |
| `GET /connect/oauth2/authorize` | user-facing | — |
| `GET /products` (search) | client-credentials OK | `product.compact` |
| `GET /products/{productId}` | client-credentials OK | `product.compact` |
| `GET /locations` | client-credentials OK | — |
| `GET /locations/{locationId}` | client-credentials OK | — |
| `PUT /cart/add` | authorization-code only | `cart.basic:write` |
| `GET /identity/profile` | authorization-code only | `profile.compact` |

- Grant types: **client-credentials** (products, locations) and **authorization-code** (cart, identity). A
  client-credentials token used on the cart returns **403**.
- **PKCE is supported** (`code_challenge`/`code_verifier`) — use it.
- **Redirect URI** must be registered with the app; the OAuth flow fails without one even though the registration
  form marks it optional. Localhost URIs work for development. The app's callback is `/api/kroger/callback` (Phase 7):
  `http://localhost:3001/api/kroger/callback` in development, and its own HTTPS URI in production. The runs below used
  the probe's old one, `http://localhost:3001/kroger/callback`.
- Refresh tokens are issued on the authorization-code flow (lifetimes unreported — see checklist).
- Requesting a scope the app isn't registered for fails the whole sign-in with `invalid_scope` — register the
  Cart product on the app before requesting `cart.basic:write`.

### Rate limits (reported by the unofficial client; a second source disagrees — verify)

| API | Calls/day |
|---|---|
| Products | 10,000 |
| Locations | 1,600 per endpoint |
| Cart | 5,000 |
| Identity | 5,000 |

Enforced **per endpoint, not per operation**. One aggregator instead says "typically 10,000/day for the standard
tier" with unspecified separate ceilings — the portal's own numbers win once we can read them.

## What the public API does NOT offer

These absences shape the roadmap; each has a mitigation already built into it.

| Gap | Consequence | Mitigation in the roadmap |
|---|---|---|
| **No order/purchase-history endpoint.** No source lists one; capability lists omit it. | "Things I buy" can't be imported. | Phase 4b in-app purchase ledger (cart-run sends, completed tasks, manual adds, receipt-paste seeding). |
| **No order submission.** | Can't check out — which matches the product requirement exactly. | Cart-load only, deep link to the Kroger app. |
| **No documented cart read/update/remove.** Only `PUT /cart/add` appears. | We can't see what's in the cart, dedupe, or sync; re-sending a run *adds again*. | Cart runs are fire-and-record: status `sentToCart`, double-send warning, "adjust in the Kroger app" framing. Verify whether a GET exists before building any sync idea. |
| **No coupons/promotions endpoint.** | "Deals" = `price.promo` on product search only; digital-coupon deals are invisible. | Deal detection via promo vs regular price; loyalty-card spot-check before showing savings figures. |
| **No catalog export.** Search is term-based. | Can't crawl the catalog; discovery must be seeded. | Seed-term snapshots (staples ∪ recipe ingredients ∪ small exploration set). |

## Rate-limit budget for our design

_Superseded 2026-12-01: the Acceptable Use Policy rules out nightly snapshots (see
[Acceptable use](#acceptable-use-read-2026-12-01)). Phase 5 searches when a user opens Meal planning instead; its budget is in
[phase-5-tasks.md](phase-5-tasks.md). The table is kept for the arithmetic._

Nightly snapshot cost per user ≈ number of seed terms (one search call per term per store; pagination rarely
needed at `limit=50`).

| Users | Terms/user | Calls/day | % of 10k Products budget |
|---|---|---|---|
| 5 | 150 | 750 | 7.5% |
| 20 | 150 | 3,000 | 30% |
| 20 | 150 + suggestions re-pricing ~50 | 4,000 | 40% |

Comfortable for an invite-only user base. Guardrails worth building anyway: per-day call counter in the
`kroger` module, snapshot skipping for inactive users, and shared snapshots when two users pick the same store
(`priceSnapshots` is keyed by `locationId`, not user, for exactly this reason).

Cart sends are negligible (≤ a few calls per user per week against 5,000/day). Locations is only hit at store
selection.

## Verified against the live API (probe: `pnpm kroger:probe` in apps/backend)

Run 2026-11-10 with the real app credentials, client-credentials flow:

- **Token:** HTTP 200, `expires_in=1800` (30 min). Scope isn't echoed back. Cache the token and refresh at ~25 min.
- **Product search works without a location, but returns no price.** `items[].price` is absent when
  `filter.locationId` is omitted, so every pricing call must carry a store id.
- **Product records are richer than the older specs assumed.** Each product carries `allergens`,
  `allergensDescription`, `organicClaimName`, `nonGmoClaimName`, `manufacturerDeclarations`, `categories`, `brand`,
  `upc`, `snapEligible`, `nutritionInformation`, `itemInformation` (size/weight), `aisleLocations`, and
  `ratingsAndReviews`. **Roadmap impact:** product-type preference rules (GF pasta, "prefers organic") can match on
  real product metadata (`organicClaimName`, `allergens`, `manufacturerDeclarations`) instead of brittle title
  parsing. Gluten-free detection should still be treated as best-effort, not a medical guarantee: surface it as
  "labeled gluten-free" and let cart review confirm.
- Response envelope: `{ data: [...], meta: { pagination: { start, limit, total } } }`.

Second run, with a store (zip 45202 → nearest store `01400376`):

- **Price object (confirmed):** `items[0].price = { regular, promo?, effectiveDate, expirationDate }`. `promo` is
  **absent when nothing is on sale** and present when it is (e.g. Simple Truth Organic milk, regular 4.29 / promo
  3.99). The promo carries `effectiveDate`/`expirationDate`, so a deal's validity window is known: snapshot jobs can
  drop expired promos without re-querying, and the suggestion engine can say when a sale ends.
  - **Dates are UTC instants, not calendar dates.** The saved milk promo expires at `2026-12-02T04:59:59.999Z`,
    which is **11:59 PM on Dec 1** in the store's `America/New_York` timezone (the store record's
    `hours.timezone`). Always convert to the store's timezone before showing a date or comparing against "today";
    slicing the ISO string is off by a day. (`kroger:promos` does this now.)
  - **Far-future expirations exist** (e.g. `2099-12-11` on a Cheerios promo), which look like a "no end date"
    sentinel. Treat anything years out as "no stated end" and don't display it as a real date.
- **Item fields:** `size` ("1/2 gal"), `soldBy` ("UNIT"), `inventory.stockLevel` ("HIGH"…), and
  `fulfillment: { curbside, delivery, inStore, shipToHome }` booleans. Use `stockLevel`/`inStore` to avoid matching
  out-of-stock items in the cart builder.
- **Limits (confirmed, with error codes):**
  - `filter.limit` ∈ 1–50 (`PRODUCT-2013`); 51+ is a 400.
  - `filter.start` ∈ 1–250 (`PRODUCT-2021`). Reported `meta.pagination.total` is 1000 but only the first ~300
    results (start 250 + limit 50) are reachable, so **search is not a crawl**: use specific terms, take the top 50.
  - `filter.term`: 3–127 characters (`PRODUCT-2017`).
- **Product lookup by id/UPC works:** `GET /products/{upc}?filter.locationId=…` returns one product with full
  detail including `aisleLocations` (aisle, bay, shelf — a possible store-walk-order feature).
- **Product metadata for preference rules (examples):** `organicClaimName: "ORGANIC CLAIM AND PRINTED ON PACKAGE"`,
  `manufacturerDeclarations: ["Organic","GMO Free","Kosher"]`, `allergens: [{levelOfContainmentName:"Contains",
  name:"Milk and its derivates"}]`. Gluten appears in the allergen list as a containment level when declared.
- Responses saved to `apps/backend/test/fixtures/kroger/`, which is gitignored: recorded Kroger data stays local.
  Fixtures for a fake adapter must be hand-written in the same shape.

Third run, authorization-code + PKCE with a real Kroger account (`pnpm kroger:auth-probe`):

- **Sign-in works** with the registered redirect URI (`http://localhost:3001/kroger/callback`), scope
  `cart.basic:write`.
- **Tokens:** access token `expires_in=1800` (30 min). A **refresh token is issued**, and refreshing returns HTTP 200
  with a refresh token in the response. **Rotation is confirmed:** a second probe run compared the returned token with
  the one sent (in memory, never printed) and reported `ROTATED (new value)`, with the refreshed access token again
  `expires_in=1800`. So every refresh returns a new refresh token that must replace the stored one. Persist it
  atomically (encrypted) before using the new access token, and serialize refreshes per user: two concurrent
  refreshes with the same old token would race, and the loser may hold an already-spent token and break the link.
  The refresh token's own lifetime is still unknown: handle expiry by prompting the user to re-link Kroger.
- **`PUT /v1/cart/add` accepts `{ "items": [{ "upc": "...", "quantity": 1 }] }` and returns `204 No Content`**
  with an empty body. No `modality` field is needed. (The variant with `modality` was never sent because the
  plain payload succeeded, so whether it's accepted is untested.) A 204 carries no cart state: we get no line IDs,
  totals, or confirmation of what the cart now holds.
- **No cart read endpoint at `/cart`** (404). `GET /carts` returns **403 `CART-2216 "required scope not found"`**:
  that path exists but needs a scope outside the one we hold. Possibly a partner-only read scope. Unconfirmed
  lead; requesting an unregistered scope would fail the whole sign-in with `invalid_scope`, so don't pursue it
  unless Kroger's portal lists such a scope.
  The later `--no-add` run returned the same 404 and 403.


Fourth run, the Phase 5 T1 surveys (2026-12-02): `kroger:probe -- --locations-survey` over 16 public city-center
ZIPs, one per banner region (144 records), and `--catalog-survey` at the downtown Cincinnati store over 34 terms
(1,526 products). Only tallies were kept. The full vocabulary is in the
[Phase 5 plan's T1 findings](phase-5-tasks.md#from-the-probe-work-t1-2026-12-02).

- **Locations:**
  - **Chain codes:** `KROGER`, `HART` (Harris Teeter), `QFC`, `DILLONS`, `FRYS`, `KINGSOOPERS`, `MARIANOS`, `SMITHS`,
    `BAKERS`, `FRED`, `PICK N SAVE`, `FOOD4LESS`, `CITYMARKET`, `RALPHS`, `METRO MARKET`, `GERBES`.
  - **Not every record is a store:** six of 144 were facilities with no `departments` ("Forecast Shed", "Zero
    Warehouse"…), and only they had letters in their `locationId`. Real stores' ids are 8 digits.
  - **Pickup** is a department named "Pickup", listed by 119 of 138 stores.
  - Every record had a valid IANA `hours.timezone` and a full address.
  - Coordinate searches come nearest first: searched near a store's own coordinates, the distances rose at all
    16 ZIPs. The order of ZIP searches is unverified, since the point they measure from isn't known.
  - `filter.chain` and `filter.radiusInMiles` are accepted.
- **Products:**
  - **One item:** every product had exactly one entry in `items[]`.
  - **By weight:** `soldBy: "WEIGHT"` items show size "1 lb", with `regular` per pound. They also carry
    `regularPerUnitEstimate` and `promoPerUnitEstimate`, which aren't consistent with it.
  - **Dates:** `effectiveDate` and `expirationDate` are `{ value, timezone: "Z" }` on every price, regular ones
    included. `effectiveDate` is when the price took effect, not a promo start, and none was in the future. Regular
    prices expire at `9999-12-31`.
  - **Out of stock:** about one product in five was `TEMPORARILY_OUT_OF_STOCK`.
- **Latency:** a 50-result search took p50 1.4 s and p90 3.1 s one at a time; p50 0.8 s and p90 1.0 s four at a
  time.

## Still unverified

Everything else in the earlier "unverified" list (search parameters and caps, price shape, token lifetime, UPC
lookup, cart payload) is now settled in the verified section above. What remains:

- Whether `price.promo` reflects loyalty-card pricing (the single biggest honesty question for savings claims).
- Daily rate limits: the table above is from an unofficial client, and nothing we ran came near a limit.
- Whether the cart call accepts a `modality` field, and what it does. The plain payload works, so the app doesn't
  need it.
- How many items one `PUT /cart/add` accepts, and what `quantity` means for items sold by weight.
- Whether a refused `PUT /cart/add` can still add some of its items, and what adding an item twice does.
- Refresh-token lifetime.
- Usage terms are now read (see [Acceptable use](#acceptable-use-read-2026-12-01) below). They don't state rate limits,
  cache lifetimes for product data, or anything about personal-use apps.

Phase 7 (built 2026-12-24) assumes an answer to each cart question, as a named constant: 25 items a call, whole pounds,
and that a refused call may have added its good items. `pnpm kroger:auth-probe -- --cart-probe --location <id>` checks them
against a real cart (C2 in [phase-7-tasks.md](phase-7-tasks.md)). It hadn't been run at close-out. An expired refresh
token shows the user **Reconnect Kroger**.

## Acceptable use (read 2026-12-01)

The owner read the portal's "Acceptable Use of Public APIs" page in a browser on 2026-12-01. It lists what's allowed
and what's prohibited for each API. Summarized here; the portal's wording wins.

| API | Acceptable | Prohibited |
|---|---|---|
| Products | Display product data exactly as returned (don't shorten or alter descriptions). Leave out parts not relevant to the use case. | Comparing products or prices with other retailers. Tracking, sharing or storing data derived from customer searches or frequently viewed products. Changing any value (name, description, price). Systematically scraping or gathering response data to create a database, including with bots or crawlers. |
| Locations | Display store, department and chain data exactly as returned. Leave out parts not relevant. | Tracking, sharing or storing data about a customer's location. Changing any value (name, address, hours). Systematically scraping or gathering response data to create a database. |
| Cart | Add an item to the customer's cart, or raise its quantity. Temporarily store or cache data to display what was added; it must be gone when the user closes the app, site or browser. | Adding items without the customer's explicit request. Tracking, sharing or storing data derived from items added to a cart. |
| Identity | Access and display the customer's profile id. | Using it to map or store data about the customer; sharing it with anyone else. |

What it changes for the roadmap (the reading is ours, not Kroger's; see the open questions in
[phase-5-tasks.md](phase-5-tasks.md)):
- **No nightly snapshots.** A job that searches hundreds of terms per store each night and keeps the results is
  "systematically … gathering response data to create a database" by a bot. Phase 5 searches when the user asks
  (opening Meal planning), and keeps results only in a short-lived in-memory cache.
- **No stored price history.** The roadmap's unscheduled "price history and stock-up alerts" is ruled out.
- **Products are shown verbatim.** Brand, description, size and prices are displayed as returned, never shortened,
  reworded or rounded. Normalizing a description to match it against an item is internal and never displayed.
- **No price comparison with other stores.** The app records where an item is bought, but never compares prices.
- **The user's store.** A saved store id is arguably "data about the location of a customer". Asked of Kroger on
  2026-12-02; until they reply, Phase 5 assumes it's allowed and saves the id on the profile.
- **Phase 7's cart.** Read strictly, writing a `cartRunSent` purchase signal with the product's UPC and brand is
  "storing data derived from items added to a cart", and a cart run's lines must be temporary. Also asked on
  2026-12-02, with no reply recorded by 2026-12-24. The owner decided on 2026-12-16 to assume it's allowed, so Phase 7
  records the purchase, keeps a sent run for 180 days, and marks a sent product tried. The run keeps each line's one
  chosen product (code, words, size and price) and its result, for lines that weren't sent too, such as a skipped one.
  The other products found for a line are deleted at the first send. What changes on a no is in
  [phase-7-tasks.md](phase-7-tasks.md#decided-with-the-owner-2026-12-16).

The page doesn't mention local probe recordings. They stay small, local and gitignored.

## Verification checklist

1. ~~Register the developer account and app with Products, Locations and Cart access.~~ **Done.**
2. ~~Capture real `/products` responses with and without a store into fixtures.~~ **Done** (`kroger:probe`).
3. ~~Probe pagination and term-length caps.~~ **Done** (limit 50, start 250, term 3–127).
4. ~~Complete an authorization-code + PKCE flow; record token behavior.~~ **Done** (30-min access tokens, rotating
   refresh tokens). Refresh-token lifetime still unknown.
5. ~~`PUT /cart/add` one item and confirm it appears in the Kroger app; look for a cart read endpoint.~~ **Done**
   (item appeared; no read-back). Not yet tested: re-send duplicate behavior, items per call, weight-sold items, and
   whether a refused call adds anything. Phase 7's C2 tests all four.
6. **Loyalty-card week (open):** for ~15 staple items, compare API promo prices (`pnpm kroger:promos`) against the
   Kroger app, signed in with the card attached, across one ad cycle (Wed–Tue). Decision output: show savings
   figures, or show prices only. It's Phase 5's C2 ([phase-5-tasks.md](phase-5-tasks.md)), not yet run as of
   2026-12-07. Phase 5 shows savings meanwhile, and C2 can turn them off.
7. ~~**Acceptable Use Policy:** read it in a browser; note any constraint on stored price data or personal-use
   apps.~~ **Done** 2026-12-01 (see [Acceptable use](#acceptable-use-read-2026-12-01)). It rules out stored snapshots.

## Fallback if Cart access is refused or revoked

The feature degrades, not dies: the review screen still produces a final list with chosen products and prices →
render as a checklist + per-item `kroger.com/search?query=<term>` links + printable list. Everything upstream
(snapshots, deals, suggestions, matching) is unaffected. Worth knowing, not worth pre-building.

## Sources (third-party; portal itself was unreadable)

- [kroger-api (PyPI, unofficial Python client v0.4.0)](https://pypi.org/project/kroger-api/) and its
  [GitHub README](https://github.com/CupOfOwls/kroger-api) — scopes, rate-limit table, PKCE, redirect-URI and
  `invalid_scope` behavior, fulfillment codes.
- [Jentic API summary of Kroger](https://jentic.com/apis/kroger.com/kroger.md) — endpoint list, grant-type
  mapping, cart example, "no order submission" note, generic rate-limit claim.
- [Val Town mirror of the Products API docs](https://www.val.town/x/bgschiller/personalShopper/code/docs/kroger-products.md)
  (failed to render on fetch; cited by search results for the 10k/day Products figure and promo-price fields).
