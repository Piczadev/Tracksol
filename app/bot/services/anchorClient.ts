/**
 * Anchor client for piczasol on **localnet** (same Connection as /status, /track).
 *
 * Requires:
 *   - yarn program:build (generates target/idl/piczasol.json)
 *   - yarn program:deploy
 */
import { existsSync } from "fs";
import { resolve } from "path";
import {
  AnchorProvider,
  BN,
  Program,
  Wallet,
} from "@anchor-lang/core";
import type { Piczasol } from "../../../target/types/piczasol";
import idlJson from "../../../target/idl/piczasol.json";
import { botKeypair, connection } from "../solana";

const IDL_PATH = resolve(process.cwd(), "target/idl/piczasol.json");

let _program: Program<Piczasol> | null = null;

function assertIdlOnDisk(): void {
  if (!existsSync(IDL_PATH)) {
    throw new Error(
      `Missing ${IDL_PATH}. Run: anchor idl build -p piczasol -o target/idl/piczasol.json -t target/types/piczasol.ts`
    );
  }
  if (!idlJson || typeof idlJson !== "object" || !("address" in idlJson)) {
    throw new Error("Invalid IDL at target/idl/piczasol.json");
  }
}

export function getLocalProgram(): Program<Piczasol> {
  if (_program) return _program;

  assertIdlOnDisk();

  const wallet = new Wallet(botKeypair);
  const provider = new AnchorProvider(connection, wallet, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });

  _program = new Program<Piczasol>(idlJson as Piczasol, provider);
  return _program;
}

/** Mirrors on-chain `MAX_ACTION_LEN` in programs/piczasol/src/lib.rs */
export const MAX_ACTION_LEN = 32;

/**
 * Call on-chain `log_trade` on localnet and return the transaction signature.
 * Client-side checks match program errors ActionEmpty / ActionTooLong.
 */
export async function recordTradeOnChain(
  action: string,
  amount: number
): Promise<string> {
  if (!Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount)) {
    throw new Error("amount must be a non-negative integer (u64).");
  }
  const trimmed = action?.trim() ?? "";
  if (!trimmed) {
    throw new Error("action must be a non-empty string (ActionEmpty).");
  }
  // On-chain measures UTF-8 bytes; JS string length is close enough for ASCII actions.
  const byteLen = Buffer.byteLength(trimmed, "utf8");
  if (byteLen > MAX_ACTION_LEN) {
    throw new Error(
      `action exceeds MAX_ACTION_LEN (${MAX_ACTION_LEN} bytes), got ${byteLen} (ActionTooLong).`
    );
  }

  const program = getLocalProgram();
  const amountBn = new BN(amount);

  // Accounts: only `signer` (no system_program — event-only instruction).
  const sig = await program.methods
    .logTrade(trimmed, amountBn)
    .accounts({
      signer: botKeypair.publicKey,
    })
    .rpc();

  return sig;
}

export function getProgramIdBase58(): string {
  return getLocalProgram().programId.toBase58();
}
