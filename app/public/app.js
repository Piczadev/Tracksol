/**
 * TrackSol Web UI Client-side Application
 */

const SOL_MINT = "So11111111111111111111111111111111111111112";

// Global state
let currentWallet = "";

// Initialize on page load
document.addEventListener("DOMContentLoaded", () => {
  loadStatus();
  loadTrackedWallets();
  fetchSolPrice();

  // Periodic refresh for prices & status
  setInterval(fetchSolPrice, 30000);
});

async function loadStatus() {
  const btn = document.getElementById("btn-refresh-status");
  if (btn) btn.classList.add("opacity-50");

  try {
    const res = await fetch("/api/status");
    const data = await res.json();

    if (data.success) {
      currentWallet = data.wallet;
      document.getElementById("bot-wallet").textContent = data.wallet;
      document.getElementById("bot-balance").textContent = `${data.balanceSol.toFixed(4)} SOL`;
      document.getElementById("stat-tracked-count").textContent = data.trackedCount;
      document.getElementById("stat-program-id").textContent = data.programId;
      document.getElementById("localnet-url").textContent = data.rpcUrl;

      const dot = document.getElementById("localnet-status-dot");
      if (data.localnetOnline) {
        dot.className = "w-2 h-2 rounded-full bg-emerald-400 animate-pulse";
      } else {
        dot.className = "w-2 h-2 rounded-full bg-amber-400";
      }

      // Pre-fill analyzer if empty
      const analyzeInput = document.getElementById("analyze-address-input");
      if (analyzeInput && !analyzeInput.value) {
        analyzeInput.value = data.wallet;
      }
    }
  } catch (err) {
    console.error("Error loading status:", err);
  } finally {
    if (btn) btn.classList.remove("opacity-50");
  }
}

async function fetchSolPrice() {
  try {
    const res = await fetch(`/api/price?mint=${SOL_MINT}`);
    const data = await res.json();
    if (data.success && data.priceUsd) {
      document.getElementById("sol-price-usd").textContent = `$${data.priceUsd.toFixed(2)}`;
    }
  } catch (err) {
    console.error("Error fetching SOL price:", err);
  }
}

async function loadTrackedWallets() {
  try {
    const res = await fetch("/api/tracked");
    const data = await res.json();
    const listEl = document.getElementById("tracked-wallets-list");
    const badgeEl = document.getElementById("tracker-badge");

    if (!data.success || !data.wallets || data.wallets.length === 0) {
      listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-4">No hay wallets registradas en el tracker aún.</div>`;
      badgeEl.textContent = "0 Wallets";
      return;
    }

    badgeEl.textContent = `${data.wallets.length} Wallets`;
    listEl.innerHTML = data.wallets
      .map(
        (w) => `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition">
        <div class="min-w-0 flex-1 cursor-pointer" onclick="setAnalyzeAddress('${w.address}')">
          <div class="font-mono text-xs text-slate-200 truncate font-semibold">${w.address}</div>
          <div class="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
            Chat ID: ${w.chatId || "0"} • Clic para analizar
          </div>
        </div>
        <div class="flex items-center gap-1 ml-2">
          <button onclick="handleUntrackWallet('${w.address}')" title="Untrack" class="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 text-xs transition">
            ✕
          </button>
        </div>
      </div>
    `
      )
      .join("");
  } catch (err) {
    console.error("Error loading tracked wallets:", err);
  }
}

async function handleTrackWallet(e) {
  e.preventDefault();
  const input = document.getElementById("track-address-input");
  const address = input.value.trim();
  if (!address) return;

  try {
    const res = await fetch("/api/tracked", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, chatId: 0 }),
    });
    const data = await res.json();
    if (data.success) {
      input.value = "";
      loadTrackedWallets();
      loadStatus();
    } else {
      alert(`Error: ${data.error}`);
    }
  } catch (err) {
    alert("Error al añadir wallet");
  }
}

async function handleUntrackWallet(address) {
  if (!confirm(`¿Dejar de monitorear ${address.slice(0, 8)}...?`)) return;
  try {
    const res = await fetch("/api/untrack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address }),
    });
    const data = await res.json();
    if (data.success) {
      loadTrackedWallets();
      loadStatus();
    }
  } catch (err) {
    alert("Error al remover wallet");
  }
}

function setAnalyzeAddress(address) {
  const input = document.getElementById("analyze-address-input");
  if (input) {
    input.value = address;
    handleAnalyze();
  }
}

async function handleAnalyze() {
  const input = document.getElementById("analyze-address-input");
  const address = input.value.trim();
  const container = document.getElementById("analyze-results-container");
  const btn = document.getElementById("btn-run-analyze");

  if (!address) {
    alert("Por favor ingresa una dirección de Solana");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Analizando...";
  container.innerHTML = `
    <div class="p-6 rounded-xl bg-slate-900/80 border border-slate-800 text-center space-y-2">
      <div class="inline-block animate-spin w-5 h-5 border-2 border-solana-purple border-t-transparent rounded-full"></div>
      <div class="text-xs text-slate-300">Consultando transacciones en la red y etiquetas de Solscan...</div>
    </div>
  `;

  try {
    const res = await fetch(`/api/analyze?address=${encodeURIComponent(address)}`);
    const data = await res.json();

    if (!data.success) {
      container.innerHTML = `
        <div class="p-4 rounded-xl bg-red-900/20 border border-red-800/40 text-xs text-red-300">
          ⚠️ ${data.error || "No se pudo completar el análisis."}
        </div>
      `;
      return;
    }

    if (!data.totalAnalyzed || data.totalAnalyzed === 0) {
      container.innerHTML = `
        <div class="p-4 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-400 text-center">
          No se encontraron transacciones recientes para esta dirección en la red actual.
        </div>
      `;
      return;
    }

    const counterpartiesHtml = data.topCounterparties && data.topCounterparties.length > 0
      ? data.topCounterparties
          .map(
            (c, idx) => `
        <div class="flex items-center justify-between p-2 rounded-lg bg-slate-950/70 border border-slate-800 text-xs">
          <div class="flex items-center gap-2 min-w-0">
            <span class="font-bold text-solana-purple font-mono">#${idx + 1}</span>
            <div class="min-w-0">
              <span class="font-mono text-slate-200 truncate block">${c.address}</span>
              ${c.label ? `<span class="text-[10px] text-solana-green">🏷️ ${c.label}</span>` : `<span class="text-[10px] text-slate-500">Desconocido</span>`}
            </div>
          </div>
          <span class="font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-xs">${c.count} txs</span>
        </div>
      `
          )
          .join("")
      : `<div class="text-xs text-slate-500">Sin contrapartes identificadas.</div>`;

    container.innerHTML = `
      <div class="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-4">
        <div class="flex items-center justify-between border-b border-slate-800 pb-2">
          <span class="text-xs text-slate-400">Total Transacciones Analizadas:</span>
          <span class="font-mono font-bold text-solana-green text-sm">${data.totalAnalyzed}</span>
        </div>

        <div class="space-y-2">
          <div class="text-xs font-semibold text-slate-300 flex items-center gap-1">
            <span>🔥</span> Top Contrapartes Más Frecuentes:
          </div>
          <div class="space-y-1.5">
            ${counterpartiesHtml}
          </div>
        </div>
      </div>
    `;
  } catch (err) {
    container.innerHTML = `
      <div class="p-4 rounded-xl bg-red-900/20 border border-red-800/40 text-xs text-red-300">
        Error de conexión al analizar la wallet.
      </div>
    `;
  } finally {
    btn.disabled = false;
    btn.textContent = "Analizar";
  }
}

function downloadCSV() {
  const input = document.getElementById("analyze-address-input");
  const address = input.value.trim();
  if (!address) {
    alert("Ingresa una dirección primero para exportar su historial.");
    return;
  }
  window.open(`/api/export?address=${encodeURIComponent(address)}`, "_blank");
}

function selectToken(symbol, mint) {
  document.getElementById("price-mint-input").value = mint;
  document.getElementById("swap-output-mint").value = mint;
  handleCheckPrice();
}

async function handleCheckPrice() {
  const mint = document.getElementById("price-mint-input").value.trim();
  const box = document.getElementById("price-result-box");
  if (!mint) return;

  box.innerHTML = `<span class="text-slate-400">Consultando Jupiter Price API...</span>`;
  try {
    const res = await fetch(`/api/price?mint=${encodeURIComponent(mint)}`);
    const data = await res.json();
    if (data.success) {
      box.innerHTML = `
        <div class="flex items-baseline gap-2">
          <span class="text-slate-400">Precio USD:</span>
          <span class="text-base font-bold text-solana-green">$${data.priceUsd ? data.priceUsd.toFixed(6) : "N/A"}</span>
        </div>
      `;
    } else {
      box.innerHTML = `<span class="text-red-400">Error: ${data.error}</span>`;
    }
  } catch (err) {
    box.innerHTML = `<span class="text-red-400">Error al consultar precio</span>`;
  }
}

async function handleGetQuote() {
  const amount = document.getElementById("swap-amount-sol").value;
  const outputMint = document.getElementById("swap-output-mint").value.trim();
  const box = document.getElementById("swap-quote-box");

  if (!outputMint || !amount) return;

  box.innerHTML = `<span class="text-slate-400">Calculando mejor ruta en Jupiter...</span>`;
  try {
    const res = await fetch(`/api/quote?outputMint=${encodeURIComponent(outputMint)}&amount=${amount}`);
    const data = await res.json();

    if (data.success && data.quote) {
      const q = data.quote;
      const inAmount = (parseInt(q.inAmount) / 1e9).toFixed(3);
      const outAmount = q.outAmount;
      const priceImpact = q.priceImpactPct ? `${(parseFloat(q.priceImpactPct) * 100).toFixed(2)}%` : "< 0.01%";

      box.innerHTML = `
        <div class="space-y-1.5 p-2 rounded-lg bg-slate-950 border border-slate-800 text-xs">
          <div class="flex justify-between">
            <span class="text-slate-400">Entrada:</span>
            <span class="text-slate-200 font-bold">${inAmount} SOL</span>
          </div>
          <div class="flex justify-between">
            <span class="text-slate-400">Salida estimada:</span>
            <span class="text-solana-green font-bold">${outAmount} (unidades mínimas)</span>
          </div>
          <div class="flex justify-between">
            <span class="text-slate-400">Price Impact:</span>
            <span class="text-solana-purple">${priceImpact}</span>
          </div>
        </div>
      `;
    } else {
      box.innerHTML = `<span class="text-red-400">Error: ${data.error || "No se encontró ruta"}</span>`;
    }
  } catch (err) {
    box.innerHTML = `<span class="text-red-400">Error al calcular cotización</span>`;
  }
}

async function handleLogTrade(e) {
  e.preventDefault();
  const action = document.getElementById("trade-action-input").value.trim();
  const amount = document.getElementById("trade-amount-input").value;
  const resultBox = document.getElementById("trade-result");
  const btn = document.getElementById("btn-submit-trade");

  resultBox.classList.remove("hidden");
  resultBox.innerHTML = `<span class="text-slate-400">Firmando y enviando transacción Anchor...</span>`;
  btn.disabled = true;

  try {
    const res = await fetch("/api/logtrade", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, amount }),
    });
    const data = await res.json();

    if (data.success) {
      resultBox.innerHTML = `
        <div class="text-emerald-400 font-bold">✅ Evento TradeEvent Emitido!</div>
        <div class="text-slate-300 break-all text-[11px]">Tx: ${data.signature}</div>
        <div class="text-slate-500 text-[10px]">Action: ${data.action} | Amount: ${data.amount}</div>
      `;
      loadStatus();
    } else {
      resultBox.innerHTML = `
        <div class="text-red-400 font-bold">❌ Error</div>
        <div class="text-red-300 text-[11px]">${data.error}</div>
      `;
    }
  } catch (err) {
    resultBox.innerHTML = `<div class="text-red-400">Error de comunicación con el programa Anchor.</div>`;
  } finally {
    btn.disabled = false;
  }
}

function copyWallet() {
  if (!currentWallet) return;
  navigator.clipboard.writeText(currentWallet);
  const btn = document.getElementById("wallet-copy-btn");
  btn.textContent = "¡Copiado! ✓";
  setTimeout(() => {
    btn.textContent = "Copiar 📋";
  }, 2000);
}
