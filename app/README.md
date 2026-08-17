# piczasol — Trade logger on-chain + bot Telegram

Programa de aprendizaje en Solana (Anchor): **emite eventos de trade** (sin transferencias ni estado persistente). El bot de Telegram consume el programa en **localnet** y usa Jupiter en **mainnet**.

## Qué aprendes

| Concepto | Dónde se ve |
|----------|-------------|
| **Instrucción Anchor** | `log_trade(action, amount)` en `programs/piczasol/src/lib.rs` |
| **Errores custom** | `ActionEmpty`, `ActionTooLong` (`MAX_ACTION_LEN = 32`) |
| **Clock sysvar** | `slot` + `timestamp` en `TradeEvent` |
| **Eventos on-chain** | `emit!(TradeEvent { … })` para bots / indexers |
| **Cuentas mínimas** | solo `Signer` (sin PDA ni `system_program`) |
| **Cliente off-chain** | bot Telegram + Anchor TS + LiteSVM tests |

## Instrucciones del programa

1. `log_trade(action, amount)` — valida `action` (1..=32 bytes), emite `TradeEvent` con executor, amount, slot y timestamp. No escribe cuentas.

## Comandos

```bash
# Terminal 1 — validator local (si no está corriendo)
solana-test-validator

# Terminal 2 — en la raíz del proyecto
solana config set --url localhost
yarn program:build    # NO uses `anchor build` directo (ver sBPF abajo)
yarn program:deploy
cargo test -p piczasol
```

## Bot de Telegram (`app/bot`)

Cliente off-chain con [grammy](https://grammy.dev) + `@solana/web3.js` + Jupiter.

El programa on-chain es un **logger** (`log_trade` → evento `TradeEvent`).

### sBPF / local deploy (Agave 4.x)

El validator local activa **SIMD-0500** (no se pueden desplegar SBPF v0/v1/v2). Hay que compilar con **`--arch v3`**.

Además, el `rust-toolchain.toml` del repo (host 1.89.0) rompe el sysroot `sbpfv3` de platform-tools. Usa el script:

```bash
# Una vez (si hace falta re-instalar tools con target v3)
cargo-build-sbf --force-tools-install

# Build + deploy
yarn program:build   # → piczasol.so (v3 deploy) + piczasol-litesvm.so (v0 tests)
yarn program:deploy
cargo test -p piczasol
# o:
# ./scripts/build-program.sh
# solana program deploy target/deploy/piczasol.so \
#   --program-id target/deploy/piczasol-keypair.json --url localhost
```

### Setup bot

```bash
cp app/.env.example app/.env
# TELEGRAM_BOT_TOKEN=...
# Opcional: MAINNET_RPC_URL=... para /swap

yarn bot:dev
```

### Comandos del bot

| Comando | Descripción |
|---------|-------------|
| `/status` | Pubkey + balance SOL (RPC local) |
| `/track <address>` | `onLogs` → alerta con firma de tx |
| `/untrack <address>` | Cancela la suscripción en memoria |
| `/swap <mint> <sol>` | Jupiter SOL→token (**mainnet**) |
| `/price <mint>` | Precio USD vía Jupiter Price API |
| `/logtest <monto>` | `log_trade` on-chain en **localnet** (Anchor) |
| `/export <address>` | CSV de las últimas 50 txs (RPC local) |
| `/analyze <address>` | Top contrapartes (últimas ≤100 txs) + labels Solscan |

`/track` persiste en `app/data/tracked.json` y se re-suscribe al reiniciar el bot.

Para labels en `/analyze`, define `SOLSCAN_API_KEY` en `app/.env` (ver `.env.example`).

Solscan usa `pro-api.solscan.io/v2.0/account/metadata` (header `token:`).  
Si la key no tiene nivel suficiente, la API responde 401 y el bot muestra `(Desconocido)` sin crashear.

**Nota:** `/swap` y `/price` usan Jupiter (mainnet HTTP). `/logtest`, `/status`, `/track` usan **localhost**.

### Probar log on-chain + track

```bash
yarn program:build && yarn program:deploy
# IDL (si el script no lo generó):
anchor idl build -p piczasol -o target/idl/piczasol.json -t target/types/piczasol.ts

yarn bot:dev
```

En Telegram:
1. `/track 3H3oYzm7JhtMajFT7EvbZtKDBLokzpsicrabbQH8QEp4`  (program id)
2. `/logtest 1000`
3. Deberías ver el Tx del log **y** la alerta de `/track`.

## Flujo mental

```
Tu wallet (signer)
      │
      │  log_trade("buy", 1_000_000)
      ▼
┌──────────────────────────────────┐
│  Programa piczasol               │
│  1. require! action no vacía     │
│  2. require! len ≤ 32            │
│  3. Clock::get() → slot, ts      │
│  4. emit!(TradeEvent { … })      │
│  (sin PDA / sin escritura)       │
└──────────────────────────────────┘
      │
      ▼
  Logs + evento → bot /track, indexers
```

No hay cuenta de estado: el valor está en el **evento** y en los **program logs**, no en un account data.
