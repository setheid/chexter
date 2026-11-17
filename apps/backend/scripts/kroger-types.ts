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

export type KrogerPrice = {
  regular?: number;
  promo?: number;
  expirationDate?: { value?: string };
};

export type KrogerProductItem = {
  size?: string;
  price?: KrogerPrice;
};

export type KrogerProduct = {
  productId?: string;
  upc?: string;
  brand?: string;
  description?: string;
  items?: KrogerProductItem[];
};

export type KrogerLocation = {
  locationId?: string;
  name?: string;
  address?: { city?: string; state?: string };
  hours?: { timezone?: unknown };
};

/** List endpoints (`/products`, `/locations`) wrap their results in `data`. */
export type KrogerList<T> = { data?: T[]; meta?: unknown };
