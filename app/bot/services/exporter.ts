/**
 * On-chain history → CSV export (local RPC / bot connection).
 */
import { Parser } from "json2csv";
import {
  Connection,
  PublicKey,
  type ParsedTransactionWithMeta,
} from "@solana/web3.js";

export type TxCsvRow = {
  firma: string;
  slot: number;
  fecha: string;
  fee: number | undefined;
  exito: boolean;
};

const CSV_FIELDS: (keyof TxCsvRow)[] = [
  "firma",
  "slot",
  "fecha",
  "fee",
  "exito",
];

function mapTxToRow(tx: ParsedTransactionWithMeta): TxCsvRow {
  return {
    firma: tx.transaction.signatures[0] ?? "",
    slot: tx.slot,
    fecha: tx.blockTime
      ? new Date(tx.blockTime * 1000).toISOString()
      : "N/A",
    fee: tx.meta?.fee,
    exito: tx.meta?.err === null,
  };
}

/**
 * Fetch last 50 signatures for `address`, load parsed txs, return UTF-8 CSV buffer.
 */
export async function generateTransactionCSV(
  address: string,
  connection: Connection
): Promise<Buffer> {
  let pubkey: PublicKey;
  try {
    pubkey = new PublicKey(address);
  } catch {
    throw new Error("Dirección inválida.");
  }

  const sigInfos = await connection.getSignaturesForAddress(pubkey, {
    limit: 50,
  });

  if (sigInfos.length === 0) {
    throw new Error("No hay transacciones para esta dirección.");
  }

  const signatures = sigInfos.map((s) => s.signature);

  const parsed = await connection.getParsedTransactions(signatures, {
    maxSupportedTransactionVersion: 0,
  });

  const rows: TxCsvRow[] = parsed
    .filter((tx): tx is ParsedTransactionWithMeta => tx !== null)
    .map(mapTxToRow)
    .filter((row) => row.firma.length > 0);

  if (rows.length === 0) {
    throw new Error("No hay transacciones para esta dirección.");
  }

  const parser = new Parser({ fields: CSV_FIELDS });
  const csvString = parser.parse(rows);
  return Buffer.from(csvString, "utf-8");
}
