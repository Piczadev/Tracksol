import { createServer, IncomingMessage, ServerResponse } from "http";
import { readFileSync, existsSync, statSync } from "fs";
import { resolve, extname, join } from "path";
import { config as loadEnv } from "dotenv";
import { PublicKey } from "@solana/web3.js";
import { botPublicKey, connection, lamportsToSol } from "./bot/solana";
import { getTokenPriceUsd } from "./bot/price";
import { getQuote, mainnetRpcLabel } from "./bot/jupiter";
import { analyzePatterns } from "./bot/services/analyzer";
import { generateTransactionCSV } from "./bot/services/exporter";
import {
  addTrackedWallet,
  getTrackedWallets,
  removeTrackedWallet,
} from "./bot/services/store";
import {
  getProgramIdBase58,
  recordTradeOnChain,
} from "./bot/services/anchorClient";

loadEnv({ path: resolve(process.cwd(), "app/.env"), override: true, quiet: true });

const PORT = parseInt(process.env.PORT || "3000", 10);
const PUBLIC_DIR = resolve(process.cwd(), "app/public");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(data));
}

function sendError(res: ServerResponse, message: string, status = 400) {
  sendJson(res, { success: false, error: message }, status);
}

async function parseBody(req: IncomingMessage): Promise<any> {
  return new Promise((res, rej) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        res(body ? JSON.parse(body) : {});
      } catch (err) {
        rej(new Error("Invalid JSON body"));
      }
    });
    req.on("error", rej);
  });
}

function serveStatic(req: IncomingMessage, res: ServerResponse): boolean {
  const urlPath = req.url?.split("?")[0] || "/";
  const relativePath = urlPath === "/" ? "index.html" : urlPath.replace(/^\//, "");
  const filePath = join(PUBLIC_DIR, relativePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return true;
  }

  if (existsSync(filePath) && statSync(filePath).isFile()) {
    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": contentType });
    res.end(readFileSync(filePath));
    return true;
  }

  return false;
}

const server = createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;
  const method = req.method?.toUpperCase();

  // CORS preflight
  if (method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    return res.end();
  }

  try {
    // --- API ROUTES ---

    // 1. System Status
    if (pathname === "/api/status" && method === "GET") {
      let balanceSol = 0;
      let localnetOnline = false;
      try {
        const lamports = await connection.getBalance(botPublicKey);
        balanceSol = lamportsToSol(lamports);
        localnetOnline = true;
      } catch {
        localnetOnline = false;
      }

      let programId = "3H3oYzm7JhtMajFT7EvbZtKDBLokzpsicrabbQH8QEp4";
      try {
        programId = getProgramIdBase58();
      } catch {}

      const tracked = getTrackedWallets();

      return sendJson(res, {
        success: true,
        wallet: botPublicKey.toBase58(),
        balanceSol,
        localnetOnline,
        rpcUrl: connection.rpcEndpoint,
        jupiterRpc: mainnetRpcLabel(),
        programId,
        trackedCount: tracked.length,
      });
    }

    // 2. Tracked Wallets
    if (pathname === "/api/tracked" && method === "GET") {
      const wallets = getTrackedWallets();
      return sendJson(res, { success: true, wallets });
    }

    if (pathname === "/api/tracked" && method === "POST") {
      const body = await parseBody(req);
      const address = body.address?.trim();
      const chatId = typeof body.chatId === "number" ? body.chatId : 0;

      if (!address) {
        return sendError(res, "Missing address field");
      }
      try {
        new PublicKey(address);
      } catch {
        return sendError(res, "Invalid Solana address format");
      }

      addTrackedWallet(address, chatId);
      return sendJson(res, { success: true, message: "Wallet tracked", address, chatId });
    }

    if (pathname === "/api/untrack" && method === "POST") {
      const body = await parseBody(req);
      const address = body.address?.trim();
      if (!address) return sendError(res, "Missing address");

      const removed = removeTrackedWallet(address);
      return sendJson(res, { success: true, removed });
    }

    // 3. Token Price (Jupiter Lite)
    if (pathname === "/api/price" && method === "GET") {
      const mint = parsedUrl.searchParams.get("mint")?.trim();
      if (!mint) return sendError(res, "Query param ?mint is required");

      try {
        const result = await getTokenPriceUsd(mint);
        return sendJson(res, { success: true, ...result });
      } catch (err: any) {
        return sendError(res, err.message || "Failed to fetch price", 500);
      }
    }

    // 4. Swap Quote (Jupiter v6)
    if (pathname === "/api/quote" && method === "GET") {
      const inputMint = parsedUrl.searchParams.get("inputMint")?.trim() || "So11111111111111111111111111111111111111112";
      const outputMint = parsedUrl.searchParams.get("outputMint")?.trim();
      const amountSol = parseFloat(parsedUrl.searchParams.get("amount") || "0.1");

      if (!outputMint) return sendError(res, "outputMint is required");
      if (isNaN(amountSol) || amountSol <= 0) return sendError(res, "Valid amount in SOL is required");

      const amountLamports = Math.round(amountSol * 1_000_000_000);
      try {
        const quote = await getQuote(inputMint, outputMint, amountLamports);
        return sendJson(res, { success: true, quote });
      } catch (err: any) {
        return sendError(res, err.message || "Failed to fetch swap quote", 500);
      }
    }

    // 5. Analyze Wallet Patterns
    if (pathname === "/api/analyze" && method === "GET") {
      const address = parsedUrl.searchParams.get("address")?.trim();
      if (!address) return sendError(res, "Query param ?address is required");

      try {
        new PublicKey(address);
      } catch {
        return sendError(res, "Invalid Solana address");
      }

      const analysis = await analyzePatterns(address);
      return sendJson(res, { success: true, address, ...analysis });
    }

    // 6. Export CSV
    if (pathname === "/api/export" && method === "GET") {
      const address = parsedUrl.searchParams.get("address")?.trim();
      if (!address) return sendError(res, "Query param ?address is required");

      try {
        new PublicKey(address);
      } catch {
        return sendError(res, "Invalid Solana address");
      }

      const csv = await generateTransactionCSV(address);
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="transactions_${address.slice(0, 8)}.csv"`,
      });
      return res.end(csv);
    }

    // 7. On-chain Trade Logger (Anchor)
    if (pathname === "/api/logtrade" && method === "POST") {
      const body = await parseBody(req);
      const action = body.action?.trim();
      const amount = parseInt(body.amount, 10);

      if (!action) return sendError(res, "Action is required");
      if (isNaN(amount) || amount < 0) return sendError(res, "Amount must be a non-negative integer");

      try {
        const sig = await recordTradeOnChain(action, amount);
        return sendJson(res, { success: true, signature: sig, action, amount });
      } catch (err: any) {
        return sendError(res, err.message || "Failed to record trade on-chain", 500);
      }
    }

    // Serve Static UI Files
    if (serveStatic(req, res)) {
      return;
    }

    // 404 Fallback
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  } catch (error: any) {
    console.error("Server error:", error);
    sendError(res, error.message || "Internal server error", 500);
  }
});

server.listen(PORT, () => {
  console.log(`\n⚡ TrackSol Web UI Server running at: http://localhost:${PORT}`);
  console.log(`  Connected to Localnet RPC: ${connection.rpcEndpoint}`);
  console.log(`  Mainnet / Jupiter: ${mainnetRpcLabel()}`);
});
