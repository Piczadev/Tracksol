# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Two-layer Solana learning project:

1. **On-chain program** (`programs/piczasol/`) — Anchor/Rust program that logs trade events. Single instruction: `log_trade(action: String, amount: u64)` validates `action` (1..=32 bytes), reads `Clock`, and emits `TradeEvent` (executor, action, amount, slot, timestamp) with no persistent state.
2. **Telegram bot** (`app/bot/`) — TypeScript client using grammy + `@solana/web3.js`. Connects to **localnet** for on-chain operations and **mainnet** (Jupiter HTTP) for `/swap` and `/price`.

Program ID: `3H3oYzm7JhtMajFT7EvbZtKDBLokzpsicrabbQH8QEp4`

## Commands

```bash
# Telegram bot
yarn bot:dev

# Lint
yarn lint
yarn lint:fix

# Build on-chain program (see toolchain note below)
yarn program:build           # wraps scripts/build-program.sh
yarn program:deploy          # deploys .so to localhost

# Rust tests (require .so built first)
cargo test -p piczasol

# Regenerate IDL + TS types after program changes
anchor idl build -p piczasol -o target/idl/piczasol.json -t target/types/piczasol.ts

# Local validator
solana-test-validator
```

## Toolchain collision — critical build detail

`rust-toolchain.toml` pins host Rust to **1.89.0** (required for the TypeScript tooling), but Agave 4.x localnet only accepts **SBPF v3** programs and its platform-tools sbpfv3 sysroot conflicts with host 1.89.0.

`scripts/build-program.sh` resolves this by temporarily renaming `rust-toolchain.toml` aside before calling `cargo-build-sbf --arch v3`, then restoring it. Always use `yarn program:build` (or the script directly) — never call `anchor build` or `cargo build-sbf` directly.

Rust tests load the **LiteSVM** binary via `include_bytes!("../../../target/deploy/piczasol-litesvm.so")` (SBPF v0). Deploy uses `target/deploy/piczasol.so` (SBPF v3). Both are produced by `yarn program:build` — build must succeed before `cargo test`.

## Architecture: bot services

| File | Responsibility |
|---|---|
| `app/bot/index.ts` | Bot entry point; all command handlers; manages live WS subscriptions (`activeSubscriptions` Map) |
| `app/bot/solana.ts` | RPC `Connection` and bot `Keypair` loaded from env (`SOLANA_RPC_URL`, `ANCHOR_WALLET`) |
| `app/bot/jupiter.ts` | Mainnet swap execution via Jupiter v6 API |
| `app/bot/price.ts` | Jupiter Price API (USD) |
| `app/bot/services/anchorClient.ts` | Loads IDL from `target/idl/piczasol.json`, builds Anchor `Program`, exposes `recordTradeOnChain` |
| `app/bot/services/store.ts` | Persists tracked wallets in `app/data/tracked.json`; re-subscribed on bot restart |
| `app/bot/services/analyzer.ts` | Fetches up to 100 txs via `getSignaturesForAddress`, aggregates counterparty counts, optionally enriches with Solscan labels |
| `app/bot/services/exporter.ts` | CSV of last 50 txs via json2csv |

**Network split**: `/status`, `/track`, `/untrack`, `/logtest`, `/export`, `/analyze` → **localnet** (`SOLANA_RPC_URL`, default `http://127.0.0.1:8899`). `/swap`, `/price` → **mainnet** (`MAINNET_RPC_URL`).

## Bot setup

```bash
cp app/.env.example app/.env
# Required: TELEGRAM_BOT_TOKEN
# Optional: SOLSCAN_API_KEY (for /analyze labels), MAINNET_RPC_URL (for /swap)
```

The wallet keypair defaults to `~/.config/solana/id.json` (override with `ANCHOR_WALLET`). The bot uses this keypair as the signer for `/logtest` and `/swap`.
