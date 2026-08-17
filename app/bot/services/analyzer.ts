/**
 * Lightweight OSINT: frequent counterparties from recent tx history.
 * Async RPC only — does not block the event loop with heavy sync work.
 * Solscan labels applied only to the final Top N (not all raw accounts).
 */
import {
  Connection,
  PublicKey,
  type ParsedTransactionWithMeta,
} from "@solana/web3.js";
import { getWalletLabels } from "./solscan";

/** Basic system / common program IDs to ignore as “counterparties”. */
const EXCLUDED = new Set<string>([
  "11111111111111111111111111111111", // System Program
  "ComputeBudget111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "SysvarRent111111111111111111111111111111111",
  "SysvarC1ock11111111111111111111111111111111",
  "SysvarRecentB1ockHashes11111111111111111111",
  "SysvarS1otHashes111111111111111111111111111",
  "SysvarEpochSchedu1e111111111111111111111111",
  "SysvarFees111111111111111111111111111111111",
  "Sysvar1nstructions1111111111111111111111111",
  "AddressLookupTab1e1111111111111111111111111",
  "BPFLoaderUpgradeab1e11111111111111111111111",
  "Vote111111111111111111111111111111111111111",
  "Stake11111111111111111111111111111111111111",
  "Config1111111111111111111111111111111111111",
]);

export type CounterpartRank = {
  address: string;
  count: number;
  /** Solscan label if known; null when unknown / API unavailable */
  label: string | null;
};

export type AnalyzeResult = {
  address: string;
  txCount: number;
  top: CounterpartRank[];
};

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function collectAccountKeys(
  tx: ParsedTransactionWithMeta,
  target: string,
  freq: Record<string, number>
): void {
  const keys = tx.transaction.message.accountKeys;
  for (const key of keys) {
    const pk =
      typeof key === "string"
        ? key
        : "pubkey" in key
          ? key.pubkey.toBase58()
          : String(key);
    if (pk === target) continue;
    if (EXCLUDED.has(pk)) continue;
    freq[pk] = (freq[pk] ?? 0) + 1;
  }

  // Loaded addresses from ALTs (v0 txs), if present
  const loaded = tx.meta?.loadedAddresses;
  if (loaded) {
    for (const list of [loaded.writable, loaded.readonly]) {
      if (!list) continue;
      for (const pk of list) {
        const s = typeof pk === "string" ? pk : pk.toBase58();
        if (s === target || EXCLUDED.has(s)) continue;
        freq[s] = (freq[s] ?? 0) + 1;
      }
    }
  }
}

/**
 * Analyze last N (default 100) txs and return top counterparties.
 * Works with fewer than N txs (new wallets).
 */
export async function analyzePatterns(
  address: string,
  connection: Connection,
  options?: { limit?: number; topN?: number }
): Promise<AnalyzeResult> {
  const limit = options?.limit ?? 100;
  const topN = options?.topN ?? 5;

  let pubkey: PublicKey;
  try {
    pubkey = new PublicKey(address);
  } catch {
    throw new Error("Dirección inválida.");
  }

  const target = pubkey.toBase58();
  const sigInfos = await connection.getSignaturesForAddress(pubkey, { limit });

  if (sigInfos.length === 0) {
    return { address: target, txCount: 0, top: [] };
  }

  const signatures = sigInfos.map((s) => s.signature);
  const freq: Record<string, number> = {};

  // Batch getParsedTransactions to avoid oversized RPC payloads
  const BATCH = 25;
  let processed = 0;

  for (let i = 0; i < signatures.length; i += BATCH) {
    const batch = signatures.slice(i, i + BATCH);
    const parsed = await connection.getParsedTransactions(batch, {
      maxSupportedTransactionVersion: 0,
    });

    for (const tx of parsed) {
      if (!tx) continue;
      processed += 1;
      collectAccountKeys(tx, target, freq);
    }

    // Keep the event loop free between batches
    await yieldEventLoop();
  }

  const topRaw = Object.entries(freq)
    .map(([addr, count]) => ({ address: addr, count }))
    .sort((a, b) => b.count - a.count || a.address.localeCompare(b.address))
    .slice(0, topN);

  // Enrich only Top N via Solscan (parallel, fault-tolerant)
  const labels = await getWalletLabels(topRaw.map((r) => r.address));
  const top: CounterpartRank[] = topRaw.map((row) => ({
    address: row.address,
    count: row.count,
    label: labels.get(row.address) ?? null,
  }));

  return {
    address: target,
    txCount: processed,
    top,
  };
}
