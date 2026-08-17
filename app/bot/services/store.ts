/**
 * Lightweight JSON persistence for tracked wallets.
 * File: app/data/tracked.json
 *
 * chatId is stored so onLogs can re-notify the right Telegram chat after restart.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { dirname, resolve } from "path";

export type TrackedWallet = {
  address: string;
  chatId: number;
};

type StoreFile = {
  wallets: TrackedWallet[];
};

const STORE_PATH = resolve(process.cwd(), "app/data/tracked.json");

function ensureStoreFile(): void {
  const dir = dirname(STORE_PATH);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(STORE_PATH)) {
    writeFileSync(STORE_PATH, JSON.stringify({ wallets: [] }, null, 2), "utf-8");
  }
}

function readStore(): StoreFile {
  ensureStoreFile();
  try {
    const raw = readFileSync(STORE_PATH, "utf-8");
    const parsed = JSON.parse(raw) as StoreFile;
    if (!parsed || !Array.isArray(parsed.wallets)) {
      return { wallets: [] };
    }
    return {
      wallets: parsed.wallets.filter(
        (w): w is TrackedWallet =>
          typeof w?.address === "string" && typeof w?.chatId === "number"
      ),
    };
  } catch {
    return { wallets: [] };
  }
}

function writeStore(store: StoreFile): void {
  ensureStoreFile();
  writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf-8");
}

/** Add or update a tracked wallet (one chatId per address). */
export function addTrackedWallet(address: string, chatId: number): void {
  const store = readStore();
  const next = store.wallets.filter((w) => w.address !== address);
  next.push({ address, chatId });
  writeStore({ wallets: next });
}

export function removeTrackedWallet(address: string): boolean {
  const store = readStore();
  const before = store.wallets.length;
  const wallets = store.wallets.filter((w) => w.address !== address);
  writeStore({ wallets });
  return wallets.length < before;
}

export function getTrackedWallets(): TrackedWallet[] {
  return readStore().wallets.slice();
}

export function getStorePath(): string {
  return STORE_PATH;
}
