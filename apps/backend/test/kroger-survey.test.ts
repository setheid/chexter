import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ageBucket,
  distanceOrder,
  idShape,
  isValidTimeZone,
  latencyStats,
  milesBetween,
  nearestFirstCheck,
  pool,
  runCatalogSurvey,
  runLocationsSurvey,
  type SurveyContext,
} from "../scripts/kroger-survey";

// Invented records in the API's documented shape; no real Kroger data. Coordinates sit at 0°N, near 0°E (open sea).
const store = (id: string, chain: string, timezone?: unknown, departments: string[] = [], at?: [number, number]) => ({
  locationId: id,
  chain,
  name: `${chain} Example St`,
  address: { addressLine1: "1 Example St", city: "Exampleton", state: "OH", zipCode: "00001" },
  hours: timezone === undefined ? {} : { timezone },
  ...(at ? { geolocation: { latitude: at[0], longitude: at[1] } } : {}),
  departments: departments.map((name, i) => ({ departmentId: String(i), name })),
});

const now = Date.now();
const iso = (days: number) => new Date(now + days * 86_400_000).toISOString();

const product = (id: string, items: object[], extra: object = {}) => ({
  productId: id,
  upc: id.padStart(13, "0"),
  brand: "Examplefarm",
  description: `Invented product ${id}`,
  categories: ["Invented Aisle"],
  items,
  ...extra,
});

function fakeContext(routes: (path: string) => unknown): SurveyContext & { saved: Record<string, unknown> } {
  const saved: Record<string, unknown> = {};
  return {
    saved,
    get<T>(path: string) {
      const body = routes(path) as T | null;
      return Promise.resolve({ status: body ? 200 : 400, ms: 10, body });
    },
    save(name, tally) {
      saved[name] = JSON.parse(JSON.stringify(tally));
      return `/fixtures/${name}.json`;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("survey helpers", () => {
  it("describes ids by shape, never by value", () => {
    expect(idShape("00000001")).toBe("8 digits");
    expect(idShape("0000AB01")).toBe("8 alnum");
    expect(idShape("00-1")).toBe("4 other");
    expect(idShape(undefined)).toBe("(undefined)");
  });

  it("checks time zones with Intl", () => {
    expect(isValidTimeZone("America/New_York")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(5)).toBe(false);
  });

  it("buckets instants around now", () => {
    expect(ageBucket(iso(3), now)).toBe("within 7 days ahead");
    expect(ageBucket(iso(7.5), now)).toBe("over 7 days to 2 years ahead");
    expect(ageBucket(iso(-3), now)).toBe("within 7 days ago");
    expect(ageBucket(iso(800), now)).toBe("over 2 years ahead");
    expect(ageBucket("not a date", now)).toBe("(unparseable)");
    expect(ageBucket(undefined, now)).toBe("(missing)");
  });

  it("checks nearest-first order only when a radius list is short of the limit", () => {
    const all = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    expect(nearestFirstCheck(["b", "a"], all)).toBe(true);
    expect(nearestFirstCheck(["a", "c"], all)).toBe(false);
    expect(nearestFirstCheck([], all)).toBe("inconclusive: no stores in radius");
    expect(nearestFirstCheck(null, all)).toBe("inconclusive: request failed");
    expect(nearestFirstCheck([...all].reverse(), all)).toBe("inconclusive: radius list is full");
  });

  it("measures miles between points", () => {
    expect(milesBetween({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(69.09, 1);
    expect(milesBetween({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(0);
  });

  it("checks order by distance, allowing ties", () => {
    const at = (lng: number) => ({ geolocation: { latitude: 0, longitude: lng } });
    const from = { lat: 0, lng: 0 };
    expect(distanceOrder(from, [at(0), at(0.01), at(0.02)])).toEqual({
      result: "nearest first",
      largestStepBackMiles: 0,
    });
    // 0.0005° of longitude is about 0.03 miles: a tie.
    expect(distanceOrder(from, [at(0), at(0.0105), at(0.01)]).result).toBe("nearest first");
    expect(distanceOrder(from, [at(0), at(0.02), at(0.01)])).toEqual({
      result: "out of order",
      largestStepBackMiles: 0.69,
    });
    expect(distanceOrder(from, [at(0), {}]).result).toBe("inconclusive: no coordinates");
    expect(distanceOrder(from, [at(0)]).result).toBe("inconclusive: fewer than 2 stores");
  });

  it("summarizes latencies", () => {
    expect(latencyStats([30, 10, 20, 40])).toEqual({ n: 4, p50: 30, p90: 40, max: 40, mean: 25 });
    expect(latencyStats([])).toEqual({ n: 0 });
  });

  it("runs a pool with bounded concurrency, keeping input order", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await pool([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBe(2);
  });
});

describe("locations survey", () => {
  it("tallies chains, time zones, pickup departments, filters and order", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const near = [
      store("00000001", "EXAMPLEMART", "America/New_York", ["Pharmacy", "Pickup"], [0, 0]),
      store("00000002", "EXAMPLEMART", "Not/AZone", [], [0, 0.01]),
      store("0000000A", "OTHERCHAIN", undefined, [], [0, 0.02]),
    ];
    const noId = { ...store("", "EXAMPLEMART", null), locationId: undefined };
    const teeter = store("00000004", "HARRIS TEETER", "America/New_York", [], [1, 1]);
    const ctx = fakeContext((path) => {
      // Near the first store of each ZIP: in order for the first, out of order for the second.
      if (path.includes("latLong.near=0,0&")) return { data: near };
      if (path.includes("latLong.near=1,1&")) return { data: [teeter, near[1], near[2]] };
      if (path.includes("filter.chain=EXAMPLEMART")) return { data: near.slice(0, 2) };
      if (path.endsWith("radiusInMiles=5")) return { data: near.slice(0, 1) };
      if (path.includes("radiusInMiles=50")) return null;
      if (path.includes("zipCode.near=00001")) return { data: near };
      if (path.includes("zipCode.near=00002")) return { data: [teeter, near[0], noId, noId] };
      return null;
    });

    await runLocationsSurvey(ctx, ["00001", "00002"]);

    expect(ctx.saved["survey-locations"]).toMatchObject({
      zips: 2,
      distinctStores: 6,
      recordsWithoutId: 2,
      chains: { EXAMPLEMART: 4, OTHERCHAIN: 1, "HARRIS TEETER": 1 },
      locationIdShapes: { "8 digits": 3, "8 alnum": 1, "(undefined)": 2 },
      timezone: { missing: 3, invalid: 1, values: { "(null)": 2 } },
      pickupDepartments: { Pickup: 1 },
      storesWithPickupDepartment: 1,
      withoutDepartmentsByChain: { EXAMPLEMART: 3, OTHERCHAIN: 1, "HARRIS TEETER": 1 },
      withDepartmentsNoPickupByChain: {},
      filters: {
        chain: { status: 200, returned: 2, allMatch: true },
        "radiusInMiles=50": { status: 400, returned: 0 },
        radiusMembership: {
          within5AreDefaultsNearest: true,
          within50AreDefaultsNearest: "inconclusive: request failed",
        },
      },
      order: {
        results: { "nearest first": 1, "out of order": 1 },
        largestStepBackMiles: 0.48,
        byZip: [
          { zip: "00001", status: 200, result: "nearest first" },
          { zip: "00002", status: 200, result: "out of order" },
        ],
      },
      harrisTeeterSeenNear: ["00002"],
    });
  });
});

describe("catalog survey", () => {
  it("tallies labels, soldBy, items, promo dates and latency over two passes", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const price = (regular: number, promo?: number, start = -2, end = 5) => ({
      regular,
      ...(promo === undefined ? {} : { promo }),
      effectiveDate: { value: iso(start) },
      expirationDate: { value: iso(end) },
    });
    const products = [
      product("1", [{ soldBy: "UNIT", size: "1 lb", price: price(4, 3) }], {
        manufacturerDeclarations: ["Invented Organic"],
        organicClaimName: "INVENTED CLAIM",
        allergens: [{ name: "Invented Grain", levelOfContainmentName: "Contains" }],
      }),
      product("2", [{ soldBy: "WEIGHT", size: "about 2 lb", price: price(9) }]),
      product("3", [{ soldBy: "UNIT" }, { soldBy: "UNIT", price: price(2, 2, -1, 900) }]),
      product("4", [{ soldBy: "UNIT" }]),
    ];
    const paths: string[] = [];
    const ctx = fakeContext((path) => {
      paths.push(path);
      return { data: products };
    });

    await runCatalogSurvey(ctx, "00000001", ["first term", "second"]);

    expect(paths).toHaveLength(4);
    expect(paths[0]).toBe("/products?filter.term=first%20term&filter.locationId=00000001&filter.limit=50");
    expect(ctx.saved["survey-catalog"]).toMatchObject({
      terms: 2,
      counts: {
        products: 8,
        distinctProducts: 4,
        noPriceOnAnyItem: 1,
        priceOnlyOnLaterItem: 1,
        multiItem: 1,
        multiItemPricesDiffer: 1,
        withPromo: 2,
        promoNotBelowRegular: 1,
        promoFarFutureExpiry: 1,
      },
      latency: { concurrency1: { n: 2 }, concurrency4: { n: 2 } },
      manufacturerDeclarations: { "Invented Organic": 1 },
      allergens: { "Invented Grain | Contains": 1 },
      soldBy: { UNIT: 4, WEIGHT: 1 },
      dateKeys: { "effectiveDate.value": 3, "expirationDate.value": 3 },
      effectiveDate: { withPromo: { "within 7 days ago": 2 }, withoutPromo: { "within 7 days ago": 1 } },
      byWeightSamples: [{ soldBy: "WEIGHT", size: "about 2 lb" }],
    });
  });

  it("counts products without ids and requests that got no reply, and still saves", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const noId = { ...product("9", [{ soldBy: "UNIT" }]), productId: undefined };
    const ctx = fakeContext(() => ({ data: [noId, noId] }));
    const get = ctx.get.bind(ctx);
    ctx.get = <T>(path: string) =>
      path.includes("dropped") ? Promise.resolve({ status: 0, ms: 10, body: null, error: "ECONNRESET" }) : get<T>(path);

    await runCatalogSurvey(ctx, "00000001", ["kept", "dropped"]);

    expect(ctx.saved["survey-catalog"]).toMatchObject({
      counts: { products: 2, distinctProducts: 2, noProductId: 2 },
      failures: { "no reply (ECONNRESET)": 1, "no reply (ECONNRESET) (concurrent pass)": 1 },
      productIdShapes: { "(undefined)": 2 },
    });
  });
});
