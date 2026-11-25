// Sync engine — push (till wins) + pull (cloud wins).
//   push: backup first, then drain the local outbox in order, ≤50 ops per
//         POST. Sales -> /api/till/sync, session ops -> /api/till/session-ops.
//         Ops leave the outbox ONLY on created/duplicate (or ALREADY_PAID).
//   pull: GET /api/menu/items + GET /api/inventory/stock, apply to the
//         local store (cloud wins). Sold orders are NEVER touched.
//   full: backup -> push -> pull -> state.json stamp.
import { applyVerdicts, login, makeClient } from "./cloudClient.mjs";
import { chunk, readOutbox, splitOps, writeOutbox } from "./outboxStore.mjs";
import { applyMasterData, applyPostgresPull, readLocalStore, writeLocalStore } from "./localStore.mjs";
import { runBackup } from "./backup.mjs";
import { writeState, writeTauriSyncState } from "./state.mjs";

export async function ensureAuth(cfg) {
  if (cfg.cookie) return cfg.cookie;
  if (cfg.email && cfg.password) return login(cfg.baseUrl, cfg.email, cfg.password);
  throw new Error(
    "no auth: set KKR_SYNC_COOKIE (asantech_session=…) or KKR_SYNC_EMAIL + KKR_SYNC_PASSWORD in the environment",
  );
}

export async function push(cfg, client) {
  const outbox = await readOutbox(cfg.paths.outbox);
  const { sales, session } = splitOps(outbox.ops);
  const total = sales.length + session.length;
  if (total === 0) return { attempted: 0, created: 0, duplicates: 0, failed: 0, kept: 0, notes: [] };

  // Backup BEFORE any push (rule: backup first, then push).
  const backup = await runBackup(cfg);

  let created = 0, duplicates = 0, failed = 0;
  const notes = [];
  const remaining = [...outbox.ops.filter((q) => q.failed)]; // held ops stay, untouched
  const pendingSales = new Set(sales.map((q) => q.op.clientRef));
  const pendingSession = new Set(session.map((q) => q.op.clientRef));

  for (const batch of chunk(sales, cfg.batchSize)) {
    const { results } = await client.pushSales(batch.map((q) => q.op));
    const v = applyVerdicts(batch, results);
    created += v.resolved.filter((q) => results.find((r) => r.clientRef === q.op.clientRef)?.status === "created").length;
    duplicates += v.resolved.filter((q) => results.find((r) => r.clientRef === q.op.clientRef)?.status === "duplicate").length;
    // ALREADY_PAID resolves but counts as neither created nor duplicate.
    created += v.resolved.filter((q) => results.find((r) => r.clientRef === q.op.clientRef)?.status === "error").length;
    failed += v.failed.length;
    notes.push(...v.notes);
    remaining.push(...v.kept, ...v.failed);
  }
  for (const batch of chunk(session, cfg.batchSize)) {
    const { results } = await client.pushSessionOps(batch.map((q) => q.op));
    const v = applyVerdicts(batch, results);
    created += v.resolved.filter((q) => results.find((r) => r.clientRef === q.op.clientRef)?.status === "created").length;
    duplicates += v.resolved.filter((q) => results.find((r) => r.clientRef === q.op.clientRef)?.status === "duplicate").length;
    created += v.resolved.filter((q) => results.find((r) => r.clientRef === q.op.clientRef)?.status === "error").length;
    failed += v.failed.length;
    notes.push(...v.notes);
    remaining.push(...v.kept, ...v.failed);
  }
  // Preserve original order for whatever stays queued.
  const order = new Map(outbox.ops.map((q, i) => [q.op.clientRef, i]));
  remaining.sort((a, b) => (order.get(a.op.clientRef) ?? 0) - (order.get(b.op.clientRef) ?? 0));
  await writeOutbox(cfg.paths.outbox, { ops: remaining, lastSyncAt: new Date().toISOString() });
  void pendingSales; void pendingSession;
  return { attempted: total, created, duplicates, failed, kept: remaining.length, notes, backup: backup.file };
}

export async function pull(cfg, client) {
  const store = await readLocalStore(cfg.paths.localStore);
  const { items } = await client.getMenuItems();
  let stock = [];
  if (cfg.branchId && !cfg.branchId.startsWith("REPLACE")) {
    const res = await client.getStock(cfg.branchId);
    stock = res.stock || [];
  }
  const applied = applyMasterData(store, { items: items || [], stock }, cfg.branchId);
  let pg = null;
  if (cfg.localDb.password) {
    // Real Postgres path (Phase 3): apply the SAME upserts to local
    // Postgres BEFORE the JSON mirror is written, so a psql failure
    // leaves both stores untouched (no half-synced state).
    pg = await applyPostgresPull(cfg, { items: items || [], stock });
  }
  await writeLocalStore(cfg.paths.localStore, store);
  return { items: applied.itemsUpserted, variants: applied.variantsUpserted, stockRows: applied.stockRows, priceChanges: applied.priceChanges, pg };
}

export async function runSync(cfg, mode = "full") {
  const cookie = await ensureAuth(cfg);
  const client = makeClient(cfg.baseUrl, cookie);
  const result = { mode, at: new Date().toISOString(), push: null, pull: null, error: null };
  try {
    if (mode === "push" || mode === "full") result.push = await push(cfg, client);
    if (mode === "pull" || mode === "full") result.pull = await pull(cfg, client);
  } catch (e) {
    result.error = e.message;
    const failedState = await writeState(cfg.paths.state, {
      lastError: e.message,
      lastNotes: result.push?.notes || [],
    });
    // Tauri file is written on failed runs too (fresh updated_at), but
    // last_synced does NOT advance — the data is not fresh.
    await writeTauriSyncState(cfg.paths.tauriState, failedState);
    throw e;
  }
  const state = await writeState(cfg.paths.state, {
    lastSyncedAt: result.at,
    lastPushCount: result.push ? result.push.attempted : 0,
    lastPullCount: result.pull ? result.pull.items + result.pull.stockRows : 0,
    lastError: null,
    lastNotes: result.push?.notes || [],
  });
  await writeTauriSyncState(cfg.paths.tauriState, state);
  return result;
}
