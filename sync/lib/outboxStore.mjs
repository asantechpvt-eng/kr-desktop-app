// Local outbox store — the desktop mirror of the browser till's
// localStorage key `asantech.outbox.v1` (POS lib/outbox.ts).
// The local POS sidecar (Node server on localhost) appends every offline
// op here in exactly the outbox shape: { ops: [{ op, attempts, lastError, failed }], lastSyncAt }.
// The engine NEVER invents ops: it drains this file, in order.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export async function readOutbox(outboxPath) {
  try {
    const raw = JSON.parse(await readFile(outboxPath, "utf8"));
    if (!raw || !Array.isArray(raw.ops)) return { ops: [], lastSyncAt: null };
    return { ops: raw.ops, lastSyncAt: raw.lastSyncAt ?? null };
  } catch {
    return { ops: [], lastSyncAt: null };
  }
}

export async function writeOutbox(outboxPath, state) {
  await mkdir(path.dirname(outboxPath), { recursive: true });
  // Compact: the outbox is rewritten after every push batch
  // (progress persistence, Dec 11 2026); pretty-printing a
  // multi-MB backlog each time is pure disk/AV churn.
  await writeFile(outboxPath, JSON.stringify(state) + "\n", "utf8");
}

// Split ops into the two drains the server expects, preserving order.
// Sales (+ saved-order ops) -> POST /api/till/sync
// Session ops -> POST /api/till/session-ops (close ops LAST in their batch)
export const SALES_KINDS = new Set(["offline_sale", "saved_order_amend", "saved_order_round", "saved_order_customer"]);
export const SESSION_KINDS = new Set([
  "till_expense", "till_receipt", "float_correction", "session_close",
  "clock_in", "clock_out", "khata_entry", "order_void",
  "drawer_entry_adjust", "session_open",
]);

export function splitOps(queuedOps) {
  const sales = [];
  const session = [];
  for (const q of queuedOps) {
    if (q.failed) continue; // held: visible, excluded from auto-drain until retryFailed
    if (SALES_KINDS.has(q.op?.kind)) sales.push(q);
    else if (SESSION_KINDS.has(q.op?.kind)) session.push(q);
    else session.push(q); // unknown kind: send via session route, let server reject plainly
  }
  // Drain order (POS lib/session-outbox.ts): sales, then expenses/receipts,
  // then the close, then clock-out. session_close sorts last-but-one, clock_out last.
  const rank = (q) => (q.op?.kind === "session_close" ? 2 : q.op?.kind === "clock_out" ? 3 : 1);
  session.sort((a, b) => rank(a) - rank(b));
  return { sales, session };
}

export function chunk(ops, size) {
  const out = [];
  for (let i = 0; i < ops.length; i += size) out.push(ops.slice(i, i + size));
  return out;
}
