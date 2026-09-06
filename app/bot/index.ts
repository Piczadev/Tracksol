/**
 * piczasol Telegram bot — localnet Anchor + mainnet Jupiter.
 *
 * Local: /status /track /untrack /logtest /export /analyze
 * Mainnet HTTP: /swap /price
 *
 * Tracked wallets persist in app/data/tracked.json and re-subscribe on boot.
 *
 * Run: yarn bot:dev
 */
import { resolve } from "path";
import { config as loadEnv } from "dotenv";
import { Bot, InputFile } from "grammy";
import { PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { botKeypair, botPublicKey, connection, lamportsToSol } from "./solana";
import {
  executeSwap,
  getQuote,
  mainnetRpcLabel,
  SwapError,
} from "./jupiter";
import { getTokenPriceUsd, PriceError } from "./price";
import {
  getProgramIdBase58,
  recordTradeOnChain,
} from "./services/anchorClient";
import { generateTransactionCSV } from "./services/exporter";
import {
  addTrackedWallet,
  getStorePath,
  getTrackedWallets,
  removeTrackedWallet,
} from "./services/store";
import { analyzePatterns } from "./services/analyzer";

loadEnv({ path: resolve(process.cwd(), "app/.env"), override: true, quiet: true });

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token) {
  throw new Error(
    "Missing TELEGRAM_BOT_TOKEN. Set it in app/.env (see app/.env.example)."
  );
}

const bot = new Bot(token);

/** Live WS subscriptions: key = address → subscription id */
const activeSubscriptions = new Map<string, number>();

/** Escape text for Telegram MarkdownV2 */
function escapeMdV2(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

async function unsubscribeAddress(address: string): Promise<void> {
  const id = activeSubscriptions.get(address);
  if (id === undefined) return;
  try {
    await connection.removeOnLogsListener(id);
  } catch (err) {
    console.warn("removeOnLogsListener:", err);
  }
  activeSubscriptions.delete(address);
}

function subscribeAddress(address: string, chatId: number): number {
  const pubkey = new PublicKey(address);
  const subscriptionId = connection.onLogs(
    pubkey,
    (logs) => {
      void bot.api
        .sendMessage(
          chatId,
          `🚨 Nueva actividad detectada en la Tx: ${logs.signature}`
        )
        .catch((err) => console.error("track notify failed:", err));
    },
    "confirmed"
  );
  activeSubscriptions.set(address, subscriptionId);
  return subscriptionId;
}

async function restoreTrackedSubscriptions(): Promise<void> {
  const wallets = getTrackedWallets();
  console.log(
    `  tracked store: ${getStorePath()} (${wallets.length} wallet(s))`
  );
  for (const { address, chatId } of wallets) {
    try {
      if (activeSubscriptions.has(address)) {
        await unsubscribeAddress(address);
      }
      const id = subscribeAddress(address, chatId);
      console.log(`  restored track ${address.slice(0, 8)}… → chat ${chatId} (id=${id})`);
    } catch (err) {
      console.warn(`  failed to restore track ${address}:`, err);
    }
  }
}

bot.command("start", async (ctx) => {
  await ctx.reply(
    [
      "piczasol bot",
      "",
      "Localnet:",
      "  /status — wallet + SOL (localhost)",
      "  /track <address> — watch logs (persisted)",
      "  /untrack <address>",
      "  /logtest <monto> — log_trade on-chain (Anchor)",
      "  /export <address> — CSV últimas 50 txs",
      "  /analyze <address> — top contrapartes (OSINT)",
      "",
      "Mainnet (Jupiter HTTP):",
      "  /price <mint> — USD price",
      "  /swap <mint> <sol> — SOL → token",
    ].join("\n")
  );
});

bot.command("status", async (ctx) => {
  try {
    const lamports = await connection.getBalance(botPublicKey);
    let programLine = "program: (idl not loaded)";
    try {
      programLine = `program: ${getProgramIdBase58()}`;
    } catch {
      /* optional */
    }
    const tracked = getTrackedWallets();
    await ctx.reply(
      [
        "📊 Status",
        `address: ${botPublicKey.toBase58()}`,
        `balance: ${lamportsToSol(lamports).toFixed(6)} SOL`,
        `rpc: ${connection.rpcEndpoint}`,
        programLine,
        `tracked: ${tracked.length} wallet(s)`,
        `jupiter rpc: ${mainnetRpcLabel()}`,
      ].join("\n")
    );
  } catch (err) {
    console.error("/status error:", err);
    await ctx.reply(`❌ Failed to fetch balance: ${String(err)}`);
  }
});

bot.command("track", async (ctx) => {
  const raw = ctx.match?.trim();
  if (!raw) {
    await ctx.reply("Usage: /track <address>");
    return;
  }

  let address: PublicKey;
  try {
    address = new PublicKey(raw);
  } catch {
    await ctx.reply("❌ Invalid Solana address.");
    return;
  }

  const chatId = ctx.chat.id;
  const addr = address.toBase58();

  // Replace live subscription if any
  if (activeSubscriptions.has(addr)) {
    await unsubscribeAddress(addr);
  }

  const subscriptionId = subscribeAddress(addr, chatId);
  addTrackedWallet(addr, chatId);

  await ctx.reply(
    [
      `👁 Tracking ${addr}`,
      `subscriptionId: ${subscriptionId}`,
      "Saved to app/data/tracked.json (survives restart).",
      "Use /untrack <address> to stop.",
    ].join("\n")
  );
});

bot.command("untrack", async (ctx) => {
  const raw = ctx.match?.trim();
  if (!raw) {
    await ctx.reply("Usage: /untrack <address>");
    return;
  }

  let address: PublicKey;
  try {
    address = new PublicKey(raw);
  } catch {
    await ctx.reply("❌ Invalid Solana address.");
    return;
  }

  const addr = address.toBase58();
  const hadLive = activeSubscriptions.has(addr);
  await unsubscribeAddress(addr);
  const removed = removeTrackedWallet(addr);

  if (!hadLive && !removed) {
    await ctx.reply("No active subscription for that address.");
    return;
  }

  await ctx.reply(`✅ Stopped tracking ${addr}`);
});

bot.command("analyze", async (ctx) => {
  const raw = ctx.match?.trim();
  if (!raw) {
    await ctx.reply("Usage: /analyze <address>");
    return;
  }

  let address: PublicKey;
  try {
    address = new PublicKey(raw);
  } catch {
    await ctx.reply("❌ Invalid Solana address.");
    return;
  }

  await ctx.reply("⏳ Analizando patrones (hasta 100 txs)…");

  try {
    const result = await analyzePatterns(address.toBase58(), connection, {
      limit: 100,
      topN: 5,
    });

    if (result.txCount === 0) {
      await ctx.reply(
        `No hay transacciones recientes para ${address.toBase58()}.`
      );
      return;
    }

    const topShow = result.top.slice(0, 5);
    const lines = topShow.map((row, i) => {
      const tag = row.label?.trim() ? row.label.trim() : "Desconocido";
      return (
        `${i + 1}\\. \`${escapeMdV2(row.address)}\` ` +
        `\\(${escapeMdV2(tag)}\\): *${escapeMdV2(String(row.count))}* txs`
      );
    });

    const header = [
      `🔍 *Análisis de Patrones* para \`${escapeMdV2(result.address)}\``,
      `Basado en las últimas *${escapeMdV2(String(result.txCount))}* txs\\.`,
      "",
      topShow.length > 0
        ? "🔥 *Top 5 Interacciones:*"
        : "_Sin contrapartes externas detectadas_\\.",
      ...lines,
    ].join("\n");

    await ctx.reply(header, { parse_mode: "MarkdownV2" });
  } catch (err) {
    console.error("/analyze error:", err);
    await ctx.reply(
      `❌ Analyze failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
});

bot.command("price", async (ctx) => {
  const mintRaw = ctx.match?.trim();
  if (!mintRaw) {
    await ctx.reply(
      "Usage: /price <mint>\n" +
        "Example SOL: /price So11111111111111111111111111111111111111112\n" +
        "Example USDC: /price EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
    );
    return;
  }

  try {
    new PublicKey(mintRaw);
  } catch {
    await ctx.reply("❌ Invalid mint address.");
    return;
  }

  try {
    const { price, formatted, mint, source } = await getTokenPriceUsd(mintRaw);
    await ctx.reply(
      [
        "💵 Price (USD)",
        `mint: ${mint}`,
        `price: ${formatted}`,
        `raw: ${price}`,
        `source: ${source}`,
      ].join("\n")
    );
  } catch (err) {
    console.error("/price error:", err);
    if (err instanceof PriceError) {
      await ctx.reply(`❌ Price: ${err.message}`);
      return;
    }
    await ctx.reply(`❌ Price failed: ${String(err)}`);
  }
});

bot.command("logtest", async (ctx) => {
  const raw = ctx.match?.trim();
  if (!raw) {
    await ctx.reply("Usage: /logtest <monto>\nExample: /logtest 1000");
    return;
  }

  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount)) {
    await ctx.reply("❌ monto must be a non-negative integer (u64).");
    return;
  }

  await ctx.reply(`⏳ Enviando log_trade("MOCK_TRADE", ${amount}) en localnet…`);

  try {
    const sig = await recordTradeOnChain("MOCK_TRADE", amount);
    await ctx.reply(`✅ Log registrado en la blockchain local. Tx: ${sig}`);
  } catch (err) {
    console.error("/logtest error:", err);
    const msg = err instanceof Error ? err.message : String(err);
    await ctx.reply(
      `❌ log_trade failed: ${msg}\n` +
        `Hint: yarn program:build && yarn program:deploy\n` +
        `IDL: anchor idl build -p piczasol -o target/idl/piczasol.json -t target/types/piczasol.ts`
    );
  }
});

bot.command("export", async (ctx) => {
  const address = ctx.match?.trim();
  if (!address) {
    await ctx.reply("Usage: /export <address>");
    return;
  }

  try {
    new PublicKey(address);
  } catch {
    await ctx.reply("❌ Invalid Solana address.");
    return;
  }

  await ctx.reply(
    "⏳ Extrayendo el historial on-chain de las últimas 50 transacciones. Esto tomará unos segundos..."
  );

  try {
    const csvBuffer = await generateTransactionCSV(address, connection);
    await ctx.replyWithDocument(
      new InputFile(csvBuffer, `historial_${address}.csv`)
    );
  } catch (err) {
    console.error("/export error:", err);
    await ctx.reply(
      `❌ Export failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
});

bot.command("swap", async (ctx) => {
  const raw = ctx.match?.trim() ?? "";
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length < 2) {
    await ctx.reply(
      "Usage: /swap <mint_destino> <cantidad_sol>\n" +
        "Example: /swap EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v 0.01\n" +
        "(USDC mainnet — requires SOL on mainnet, not only localnet)"
    );
    return;
  }

  const [mintStr, amountStr] = parts;
  let outputMint: PublicKey;
  try {
    outputMint = new PublicKey(mintStr);
  } catch {
    await ctx.reply("❌ Invalid destination mint address.");
    return;
  }

  const amountSol = Number(amountStr);
  if (!Number.isFinite(amountSol) || amountSol <= 0) {
    await ctx.reply("❌ cantidad_sol must be a positive number.");
    return;
  }

  await ctx.reply(
    `⏳ Quoting ${amountSol} SOL → ${outputMint.toBase58().slice(0, 8)}…`
  );

  try {
    const quote = await getQuote(outputMint.toBase58(), amountSol);
    const outRaw = quote.outAmount as string | undefined;
    const outHint = outRaw
      ? `\nEstimated out (raw units): ${outRaw}`
      : "";

    await ctx.reply(`⏳ Building & sending swap…${outHint}`);

    const { signature, outAmount } = await executeSwap({
      quote,
      userKeypair: botKeypair,
    });

    const solscan = `https://solscan.io/tx/${signature}`;
    await ctx.reply(
      [
        "✅ Swap submitted (mainnet)",
        `sig: ${signature}`,
        outAmount ? `outAmount: ${outAmount}` : "",
        `explorer: ${solscan}`,
        `in: ${amountSol} SOL (~${Math.round(amountSol * LAMPORTS_PER_SOL)} lamports)`,
        `out mint: ${outputMint.toBase58()}`,
      ]
        .filter(Boolean)
        .join("\n")
    );
  } catch (err) {
    console.error("/swap error:", err);
    if (err instanceof SwapError) {
      await ctx.reply(`❌ Swap: ${err.message}`);
      return;
    }
    await ctx.reply(`❌ Swap failed: ${String(err)}`);
  }
});

bot.catch((err) => {
  console.error("Bot error:", err);
});

console.log("piczasol bot starting…");
console.log("  wallet:", botPublicKey.toBase58());
console.log("  rpc:   ", connection.rpcEndpoint);
console.log("  jupiter rpc:", mainnetRpcLabel());
void botKeypair.secretKey;

try {
  console.log("  program:", getProgramIdBase58());
} catch (err) {
  console.warn(
    "  program: IDL not ready —",
    err instanceof Error ? err.message : err
  );
}

void restoreTrackedSubscriptions()
  .then(() => {
    bot.start({
      onStart: (info) => {
        console.log(`Logged in as @${info.username} (id=${info.id})`);
      },
    });
  })
  .catch((err) => {
    console.error("Failed to restore tracked wallets:", err);
    bot.start({
      onStart: (info) => {
        console.log(`Logged in as @${info.username} (id=${info.id})`);
      },
    });
  });
