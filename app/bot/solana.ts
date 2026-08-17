/**
 * Minimal Solana client for the Telegram bot (localnet).
 */
import { readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";

const DEFAULT_RPC = "http://127.0.0.1:8899";
const DEFAULT_WALLET = resolve(homedir(), ".config/solana/id.json");

function expandHome(path: string): string {
  if (path.startsWith("~/")) {
    return resolve(homedir(), path.slice(2));
  }
  if (path === "~") {
    return homedir();
  }
  return path;
}

function loadKeypair(walletPath: string): Keypair {
  const secret = JSON.parse(readFileSync(walletPath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

/** Localnet RPC (override with SOLANA_RPC_URL if needed later). */
export const connection = new Connection(
  process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC,
  "confirmed"
);

const walletPath = expandHome(
  process.env.ANCHOR_WALLET?.trim() || DEFAULT_WALLET
);

/** Bot / fee-payer keypair from the default Solana CLI wallet. */
export const botKeypair = loadKeypair(walletPath);

export const botPublicKey = botKeypair.publicKey;

export function lamportsToSol(lamports: number): number {
  return lamports / LAMPORTS_PER_SOL;
}
