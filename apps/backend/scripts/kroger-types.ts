/**
 * The parts of Kroger API responses the probe scripts read. Every field is
 * optional: the probes exist to discover what the API returns, so they assume
 * nothing about it.
 */
export type KrogerTokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

/** `effectiveDate` and `expirationDate` arrive as `{ value: "<ISO instant>" }`; the surveys tally their keys. */
export type KrogerDate = { value?: string; [key: string]: unknown };

export type KrogerPrice = {
  regular?: number;
  promo?: number;
  effectiveDate?: KrogerDate;
  expirationDate?: KrogerDate;
  [key: string]: unknown;
};

export type KrogerProductItem = {
  itemId?: string;
  size?: string;
  soldBy?: string;
  price?: KrogerPrice;
  inventory?: { stockLevel?: string };
  fulfillment?: Record<string, unknown>;
  [key: string]: unknown;
};

export type KrogerAllergen = { name?: string; levelOfContainmentName?: string };

export type KrogerProduct = {
  productId?: string;
  upc?: string;
  brand?: string;
  description?: string;
  categories?: string[];
  organicClaimName?: string;
  nonGmoClaimName?: string;
  manufacturerDeclarations?: string[];
  allergens?: KrogerAllergen[];
  items?: KrogerProductItem[];
};

export type KrogerDepartment = { departmentId?: string; name?: string };

export type KrogerLocation = {
  locationId?: string;
  chain?: string;
  name?: string;
  address?: { addressLine1?: string; city?: string; state?: string; zipCode?: string };
  hours?: { timezone?: unknown; gmtOffset?: unknown };
  /** Documented as numbers; the order check reads them only when they are. */
  geolocation?: { latitude?: unknown; longitude?: unknown };
  departments?: KrogerDepartment[];
};

/** List endpoints (`/products`, `/locations`) wrap their results in `data`. */
export type KrogerList<T> = { data?: T[]; meta?: unknown };
