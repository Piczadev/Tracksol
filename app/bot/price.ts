/**
 * Jupiter price oracle (mainnet data — HTTP only, not localnet RPC).
 *
 * Primary (as specified): https://price.jup.ag/v6/price?ids=
 * Fallback: lite-api / api.jup.ag price v3 (v6 host often DNS-fails).
 */

export class PriceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceError";
  }
}

const PRICE_ENDPOINTS = [
  (ids: string) => `https://price.jup.ag/v6/price?ids=${ids}`,
  (ids: string) => `https://lite-api.jup.ag/price/v3?ids=${ids}`,
  (ids: string) => `https://api.jup.ag/price/v3?ids=${ids}`,
];

type V6Shape = {
  data?: Record<
    string,
    { price?: number | string; id?: string; mintSymbol?: string }
  >;
};

function extractUsdPrice(mint: string, payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;

  // v6: { data: { [mint]: { price: number } } }
  const v6 = payload as V6Shape;
  if (v6.data && typeof v6.data === "object") {
    const row = v6.data[mint] ?? Object.values(v6.data)[0];
    if (row && row.price != null) {
      const n = Number(row.price);
      return Number.isFinite(n) ? n : null;
    }
  }

  // v3: { [mint]: { usdPrice: number } }
  const map = payload as Record<string, { usdPrice?: number | string; price?: number | string }>;
  const row = map[mint] ?? Object.values(map)[0];
  if (row && typeof row === "object") {
    const raw = row.usdPrice ?? row.price;
    if (raw != null) {
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }
  }

  return null;
}

/** Format as USD currency string, e.g. $145.32 */
export function formatUsd(price: number): string {
  if (price >= 1) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(price);
  }
  // Small caps (memecoins): more decimals
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 8,
  }).format(price);
}

/**
 * Fetch USD price for a mint. Never throws non-PriceError for network issues
 * wrapped — always PriceError so the bot process stays up.
 */
export async function getTokenPriceUsd(mint: string): Promise<{
  mint: string;
  price: number;
  formatted: string;
  source: string;
}> {
  let lastErr = "all price endpoints failed";

  for (const buildUrl of PRICE_ENDPOINTS) {
    const url = buildUrl(encodeURIComponent(mint));
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        lastErr = `${url} → HTTP ${res.status}`;
        continue;
      }
      const data: unknown = await res.json();
      const price = extractUsdPrice(mint, data);
      if (price == null) {
        lastErr = `${url} → no price in response`;
        continue;
      }
      return {
        mint,
        price,
        formatted: formatUsd(price),
        source: new URL(url).host,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
      // continue to next endpoint — do not crash process
    }
  }

  throw new PriceError(
    `Could not fetch price for ${mint.slice(0, 8)}… (${lastErr})`
  );
}
