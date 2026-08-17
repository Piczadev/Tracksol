/**
 * Solscan account metadata client (labels for OSINT enrichment).
 * Decoupled from Telegram — never throws; returns null on any failure.
 *
 * Auth: header `token: <SOLSCAN_API_KEY>` (Pro API v2).
 * Note: account/metadata requires a key plan that includes that endpoint.
 */

const FETCH_TIMEOUT_MS = 3_000;

const labelCache = new Map<string, string | null>();
let warnedAuthOnce = false;

function apiKey(): string | undefined {
  return process.env.SOLSCAN_API_KEY?.trim() || undefined;
}

type JsonRecord = Record<string, unknown>;

function asRecord(v: unknown): JsonRecord | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as JsonRecord)
    : null;
}

function warnAuth(message: string): void {
  if (warnedAuthOnce) return;
  warnedAuthOnce = true;
  console.warn(`[solscan] ${message}`);
}

function pickLabel(payload: unknown): string | null {
  const root = asRecord(payload);
  if (!root) return null;

  // Pro API v2 often wraps under data
  const data = asRecord(root.data) ?? root;

  const candidates: unknown[] = [
    data.account_label,
    data.account_name,
    data.label,
    data.name,
    data.tag,
    data.account_tags,
    root.account_label,
    root.account_name,
    root.label,
    root.name,
  ];

  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
    if (Array.isArray(c)) {
      const joined = c
        .map((x) => (typeof x === "string" ? x.trim() : ""))
        .filter(Boolean)
        .join(", ");
      if (joined) return joined;
    }
  }

  return null;
}

async function fetchJson(
  url: string,
  headers: Record<string, string>
): Promise<{ status: number; body: unknown } | null> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...headers,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }

    if (res.status === 401) {
      const errMsg =
        asRecord(asRecord(body)?.errors)?.message ??
        asRecord(body)?.message ??
        "Unauthorized";
      warnAuth(
        `API key rejected (${String(errMsg)}). Labels will show as Desconocido until the key has access to account metadata.`
      );
    }

    return { status: res.status, body };
  } catch {
    // timeout / network — silent
    return null;
  }
}

function authHeaders(key: string): Array<Record<string, string>> {
  return [{ token: key }, { Authorization: `Bearer ${key}` }];
}

/**
 * Resolve a human-readable Solscan label for one address.
 * Returns null on missing key, no label, 404/429/401, timeout, or errors.
 */
export async function getWalletLabel(address: string): Promise<string | null> {
  if (!address || address.length < 32) return null;

  if (labelCache.has(address)) {
    return labelCache.get(address) ?? null;
  }

  const key = apiKey();
  if (!key) {
    warnAuth("SOLSCAN_API_KEY not set — skipping labels.");
    labelCache.set(address, null);
    return null;
  }

  const encoded = encodeURIComponent(address);
  const urls = [
    `https://pro-api.solscan.io/v2.0/account/metadata?address=${encoded}`,
    `https://pro-api.solscan.io/v2.0/account/detail?address=${encoded}`,
    `https://public-api.solscan.io/account/${encoded}`,
  ];

  for (const headers of authHeaders(key)) {
    for (const url of urls) {
      const result = await fetchJson(url, headers);
      if (!result) continue;
      if (result.status === 404 || result.status === 429 || result.status === 401) {
        if (result.status === 429 || result.status === 401) {
          labelCache.set(address, null);
          return null;
        }
        continue;
      }
      if (!result.status || result.status >= 400) continue;

      const label = pickLabel(result.body);
      if (label) {
        labelCache.set(address, label);
        return label;
      }
    }
  }

  labelCache.set(address, null);
  return null;
}

/**
 * Parallel (or multi-endpoint) label resolution for a small list (Top 5 only).
 */
export async function getWalletLabels(
  addresses: string[]
): Promise<Map<string, string | null>> {
  const unique = [...new Set(addresses.filter(Boolean))];
  const out = new Map<string, string | null>();
  if (unique.length === 0) return out;

  const key = apiKey();
  if (!key) {
    warnAuth("SOLSCAN_API_KEY not set — skipping labels.");
    for (const a of unique) {
      out.set(a, null);
      labelCache.set(a, null);
    }
    return out;
  }

  // Prefer batch metadata multi (one request for all Top-N)
  const qs = unique.map((a) => `address[]=${encodeURIComponent(a)}`).join("&");
  const multiUrl = `https://pro-api.solscan.io/v2.0/account/metadata/multi?${qs}`;

  for (const headers of authHeaders(key)) {
    const result = await fetchJson(multiUrl, headers);
    if (!result || result.status === 401 || result.status === 429) break;
    if (result.status === 200 && result.body) {
      const root = asRecord(result.body);
      const list = Array.isArray(root?.data)
        ? root!.data
        : Array.isArray(result.body)
          ? (result.body as unknown[])
          : null;

      if (list) {
        for (const item of list) {
          const rec = asRecord(item);
          if (!rec) continue;
          const addr =
            (typeof rec.account_address === "string" && rec.account_address) ||
            (typeof rec.address === "string" && rec.address) ||
            null;
          if (!addr) continue;
          const label = pickLabel(rec);
          out.set(addr, label);
          labelCache.set(addr, label);
        }
        // Fill any missing with null, then return
        for (const a of unique) {
          if (!out.has(a)) {
            out.set(a, null);
            labelCache.set(a, null);
          }
        }
        return out;
      }
    }
  }

  // Fallback: parallel single lookups (still only Top-N)
  const pairs = await Promise.all(
    unique.map(async (addr) => {
      if (labelCache.has(addr)) {
        return [addr, labelCache.get(addr) ?? null] as const;
      }
      const label = await getWalletLabel(addr);
      return [addr, label] as const;
    })
  );
  for (const [addr, label] of pairs) {
    out.set(addr, label);
  }
  return out;
}
