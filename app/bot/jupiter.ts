/**
 * Jupiter swap helpers (mainnet liquidity).
 *
 * Uses legacy quote-api v6 paths first (as requested), with lite-api fallback.
 * Swaps always require a mainnet-capable RPC — not localnet.
 */
import {
  Connection,
  Keypair,
  VersionedTransaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";

const QUOTE_URLS = [
  "https://quote-api.jup.ag/v6/quote",
  "https://lite-api.jup.ag/swap/v1/quote",
];
const SWAP_URLS = [
  "https://quote-api.jup.ag/v6/swap",
  "https://lite-api.jup.ag/swap/v1/swap",
];

export class SwapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwapError";
  }
}

function mainnetConnection(): Connection {
  const url =
    process.env.MAINNET_RPC_URL?.trim() ||
    process.env.JUPITER_RPC_URL?.trim() ||
    "https://api.mainnet-beta.solana.com";
  return new Connection(url, "confirmed");
}

async function fetchJson(
  url: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(url, init);
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Get a quote: amount of SOL (in SOL units) → destination mint.
 */
export async function getQuote(
  outputMint: string,
  amountSol: number,
  slippageBps = 50
): Promise<Record<string, unknown>> {
  if (!Number.isFinite(amountSol) || amountSol <= 0) {
    throw new SwapError("Amount must be a positive number of SOL.");
  }
  const amountLamports = Math.round(amountSol * LAMPORTS_PER_SOL);
  if (amountLamports < 1_000) {
    throw new SwapError("Amount too small (min ~0.000001 SOL).");
  }

  const params = new URLSearchParams({
    inputMint: SOL_MINT,
    outputMint,
    amount: String(amountLamports),
    slippageBps: String(slippageBps),
  });

  let lastErr = "No quote endpoint available.";
  for (const base of QUOTE_URLS) {
    try {
      const { ok, status, data } = await fetchJson(`${base}?${params}`);
      if (!ok) {
        const msg =
          (data as { error?: string; message?: string } | null)?.error ||
          (data as { message?: string } | null)?.message ||
          `HTTP ${status}`;
        lastErr = msg;
        // 4xx liquidity / route errors — don't try other hosts for same params
        if (status >= 400 && status < 500) {
          throw new SwapError(
            `No route / liquidity: ${msg}. Check mint and amount.`
          );
        }
        continue;
      }
      if (!data || typeof data !== "object") {
        lastErr = "Empty quote response";
        continue;
      }
      return data as Record<string, unknown>;
    } catch (err) {
      if (err instanceof SwapError) throw err;
      lastErr = String(err);
    }
  }
  throw new SwapError(`Quote failed: ${lastErr}`);
}

/**
 * Build + sign + send a swap transaction on mainnet.
 */
export async function executeSwap(params: {
  quote: Record<string, unknown>;
  userKeypair: Keypair;
  slippageBps?: number;
}): Promise<{ signature: string; outAmount: string | undefined }> {
  const userPublicKey = params.userKeypair.publicKey.toBase58();
  const body = {
    quoteResponse: params.quote,
    userPublicKey,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
  };

  let swapTransaction: string | undefined;
  let lastErr = "Swap API unavailable.";

  for (const base of SWAP_URLS) {
    try {
      const { ok, status, data } = await fetchJson(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!ok) {
        const msg =
          (data as { error?: string; message?: string } | null)?.error ||
          (data as { message?: string } | null)?.message ||
          `HTTP ${status}`;
        lastErr = msg;
        if (status >= 400 && status < 500) {
          throw new SwapError(`Swap build failed: ${msg}`);
        }
        continue;
      }
      swapTransaction = (data as { swapTransaction?: string })?.swapTransaction;
      if (swapTransaction) break;
      lastErr = "Response missing swapTransaction";
    } catch (err) {
      if (err instanceof SwapError) throw err;
      lastErr = String(err);
    }
  }

  if (!swapTransaction) {
    throw new SwapError(`Could not build swap tx: ${lastErr}`);
  }

  const tx = VersionedTransaction.deserialize(
    Buffer.from(swapTransaction, "base64")
  );
  tx.sign([params.userKeypair]);

  const connection = mainnetConnection();
  try {
    const signature = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      maxRetries: 3,
    });
    // Optional confirm (short timeout)
    try {
      const latest = await connection.getLatestBlockhash();
      await connection.confirmTransaction(
        { signature, ...latest },
        "confirmed"
      );
    } catch {
      // still return sig if broadcast succeeded
    }

    const outAmount =
      (params.quote.outAmount as string | undefined) ??
      (params.quote.otherAmountThreshold as string | undefined);

    return { signature, outAmount };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("0x1") || msg.toLowerCase().includes("insufficient")) {
      throw new SwapError(
        "Insufficient SOL on mainnet (need balance for swap + fees). " +
          "Jupiter runs on mainnet, not localnet."
      );
    }
    throw new SwapError(`Broadcast failed: ${msg}`);
  }
}

export function mainnetRpcLabel(): string {
  return (
    process.env.MAINNET_RPC_URL?.trim() ||
    process.env.JUPITER_RPC_URL?.trim() ||
    "https://api.mainnet-beta.solana.com"
  );
}
