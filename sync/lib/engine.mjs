// Sync engine — push (till wins) + pull (cloud wins).
//   push: backup first, then drain the local outbox, ≤50 ops per
//         POST. Sales -> /api/till/sync, session ops -> /api/till/session-ops.
//         Ops leave the outbox ONLY on created/duplicate (or ALREADY_PAID).
//         Drain is PER LOCAL SESSION, oldest first: session_open ->
//         that session's sales -> its other session ops (incl. the
//         close). Session_open verdicts carry the server session
//         id, and sale ops' local: session ids are rewritten from
//         that mapping before they drain (the web till's drain
//         order, mirrored). Per-session grouping is what lets a
//         multi-day backlog land in ONE run (owner, Nov 30 2026:
//         data must reach the target whether or not a session is
//         open there): day 1 opens, sells and closes before day 2
//         opens, so day 2 is never adopted into day 1's still-open
//         session (whose sales the server refuses STALE_SESSION).
//   pull: GET /api/menu/items + GET /api/inventory/stock, apply to the
//         local store (cloud wins). Sold orders are NEVER touched.
//   full: bridge -> backup -> push -> pull -> state.json stamp.
//
// Purpose (owner, Nov 28): the restaurant runs 100% offline on the
// till PC. This engine only copies records to the chosen subdomain
// (for the AsanAI agent's record answers + backup) and pulls master
// data down. It runs in the background; a failure never blocks the
// till, and last_synced advances ONLY on a successful run — agent
// answers carry that stamp, so it must never pretend to be fresh.
import os from "node:os";
import { applyVerdicts, login, makeClient } from "./cloudClient.mjs";
import { chunk, readOutbox, SALES_KINDS, splitOps, writeOutbox } from "./outboxStore.mjs";
import { applyMasterData, applyPostgresPull, readLocalStore, writeLocalStore } from "./localStore.mjs";
import { runBackup } from "./backup.mjs";
import { writeState, writeTauriSyncState } from "./state.mjs";
import { readTracking, recordResults, runBridge } from "./bridge.mjs";

// Background-friendly sync (owner, Dec 1 2026: "sync background
// pr chly software pr pta e na chly or software lack na kry
// bilkul b" — the POS must not even notice sync running).
// The engine drops its own scheduling priority to BELOW_NORMAL
// at the start of every run; psql/pg_dump children inherit it
// (Windows priority class + POSIX nice both inherit), so the
// Node POS server and Postgres always win the CPU. All DB work
// is sequential (never parallel psql processes) and push
// batches pause briefly between chunks to smooth DB load.
export function lowerSyncPriority() {
  try {
    os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    return true;
  } catch {
    return false; // platform refused — sync still runs, just at normal priority
  }
}

const BATCH_PAUSE_MS = Number(process.env.KKR_SYNC_BATCH_PAUSE_MS || 25);
const batchPause = () =>
  BATCH_PAUSE_MS > 0
    ? new Promise((r) => setTimeout(r, BATCH_PAUSE_MS))
    : Promise.resolve();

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
  if (total === 0) return { attempted: 0, created: 0, duplicates: 0, failed: 0, kept: 0, held: 0, heldReason: null, notes: [], results: [] };

  // Backup BEFORE any push (rule: backup first, then push) —
  // but only when the outbox changed since the last backup
  // (owner, Dec 1 2026: a full pg_dump every cycle while a
  // stuck outbox never emptied saturated the till PC).
  const backup = await runBackup(cfg, outbox.ops);

  let created = 0, duplicates = 0, failed = 0;
  const notes = [];
  const allResults = [];
  const remaining = [...outbox.ops.filter((q) => q.failed)]; // held ops stay, untouched

  const tally = (batch, results) => {
    const v = applyVerdicts(batch, results);
    const byRef = new Map(results.map((r) => [r.clientRef, r]));
    created += v.resolved.filter((q) => byRef.get(q.op.clientRef)?.status === "created").length;
    duplicates += v.resolved.filter((q) => byRef.get(q.op.clientRef)?.status === "duplicate").length;
    // ALREADY_PAID resolves but counts as neither created nor duplicate.
    created += v.resolved.filter((q) => byRef.get(q.op.clientRef)?.status === "error").length;
    failed += v.failed.length;
    notes.push(...v.notes);
    remaining.push(...v.kept, ...v.failed);
    allResults.push(...results);
    return v;
  };

  // --- Per-local-session drain, oldest session first. A sale's
  // till session must exist ON THE TARGET under the sync user
  // (NOT_YOUR_SESSION otherwise), so each session lands before
  // any sale that names it; its close lands after its sales,
  // freeing the slot for the NEXT session's open. Verdicts carry
  // sessionId; the mapping rewrites sale ops' tillSessionId
  // ("local:<id>") and session ops' sessionId.
  const sessionMap = new Map(); // localSessionId -> server session id
  try {
    const tracking = await readTracking(cfg.paths.syncTracking);
    for (const t of Object.values(tracking.sessions)) {
      if (t.localSessionId && t.serverSessionId) {
        sessionMap.set(t.localSessionId, t.serverSessionId);
      }
    }
  } catch {
    // No tracking yet — open verdicts below still build the map.
  }
  const serverToLocal = new Map(
    [...sessionMap.entries()].map(([local, server]) => [server, local]),
  );

  // Adopted-session closes drain FIRST (owner, Dec 1 2026): a
  // session_close naming a raw server session id (not "local:")
  // can only be the bridge closing a wrong-day ADOPTED session.
  // It must land before the re-offered session_open, or the
  // server adopts the same still-open session again and the
  // STALE_SESSION loop never breaks. Local session closes
  // always carry "local:<id>" here and drain inside their
  // session group, after that session's sales.
  const preClose = [];
  const sessionRest = [];
  for (const q of session) {
    const sid = q.op.sessionId;
    if (
      q.op.kind === "session_close" &&
      typeof sid === "string" &&
      sid &&
      !sid.startsWith("local:")
    ) {
      preClose.push(q);
    } else {
      sessionRest.push(q);
    }
  }
  for (const batch of chunk(preClose, cfg.batchSize)) {
    const { results } = await client.pushSessionOps(batch.map((q) => q.op));
    tally(batch, results);
    await batchPause();
  }

  // Group key: the local session an op belongs to. Ops whose
  // session id was already rewritten to a server UUID by an
  // earlier run map back through the tracking; ops with no
  // session at all (clock/khata/void) drain last, in splitOps
  // order, exactly as before.
  const groupKeyOf = (q) => {
    const op = q.op;
    const raw =
      op.kind === "session_open"
        ? op.localSessionId
        : (op.tillSessionId ?? op.sessionId);
    if (typeof raw !== "string" || !raw) return null;
    if (raw.startsWith("local:")) return raw;
    return serverToLocal.get(raw) ?? `srv:${raw}`;
  };
  const groups = new Map(); // key -> { key, opens, sales, others, sortAt }
  const ungrouped = { key: null, opens: [], sales: [], others: [] };
  const bucketFor = (q) => {
    const key = groupKeyOf(q);
    if (key === null) return ungrouped;
    if (!groups.has(key)) groups.set(key, { key, opens: [], sales: [], others: [], sortAt: null });
    return groups.get(key);
  };
  const noteTime = (bucket, iso) => {
    const t = Date.parse(iso ?? "");
    if (!Number.isFinite(t)) return;
    if (bucket.sortAt === null || t < bucket.sortAt) bucket.sortAt = t;
  };
  for (const q of sessionRest) {
    const bucket = bucketFor(q);
    if (q.op.kind === "session_open") {
      bucket.opens.push(q);
      noteTime(bucket, q.op.openedAt);
    } else {
      bucket.others.push(q);
      noteTime(bucket, q.op.queuedAt);
    }
  }
  for (const q of sales) {
    const bucket = bucketFor(q);
    bucket.sales.push(q);
    noteTime(bucket, q.op.soldAt);
  }
  const orderedGroups = [...groups.values()].sort(
    (a, b) => (a.sortAt ?? 0) - (b.sortAt ?? 0),
  );

  const drainGroup = async (bucket) => {
    for (const batch of chunk(bucket.opens, cfg.batchSize)) {
      const { results } = await client.pushSessionOps(batch.map((q) => q.op));
      const byRef = new Map(batch.map((q) => [q.op.clientRef, q.op]));
      for (const r of results) {
        const op = byRef.get(r.clientRef);
        if (op?.localSessionId && r.sessionId) {
          sessionMap.set(op.localSessionId, r.sessionId);
        }
      }
      tally(batch, results);
      await batchPause();
    }
    // Rewrite session ids from the mapping. A sale whose session
    // never landed (its session_open failed or is missing) WAITS
    // queued — sending it with a "local:" id would hard-fail
    // parseOfflineOp (tillSessionId must be a UUID) and burn the
    // op. A sale already carrying a server session id from an
    // earlier run is NORMALIZED to the session its local session
    // maps to NOW: if that earlier id was an adopted wrong-day
    // session (since closed), the fresh session the re-offer just
    // landed is where the sale belongs — otherwise it would name
    // the closed adopted session forever (SESSION_CLOSED loop,
    // proven on staging Nov 30 2026).
    const mapped = bucket.key ? sessionMap.get(bucket.key) : undefined;
    const readySales = [];
    for (const q of bucket.sales) {
      const sid = q.op.tillSessionId;
      if (mapped) {
        if (sid !== mapped) q.op = { ...q.op, tillSessionId: mapped };
        readySales.push(q);
      } else if (typeof sid === "string" && sid.startsWith("local:")) {
        q.attempts = (q.attempts || 0) + 1;
        q.lastError = "waiting for its till session to land on the server first";
        remaining.push(q);
        notes.push(`sale ${q.op.clientRef} held: session ${sid} not on server yet`);
      } else {
        readySales.push(q);
      }
    }
    for (const q of bucket.others) {
      const sid = q.op.sessionId;
      if (typeof sid === "string" && sessionMap.has(sid)) {
        q.op = { ...q.op, sessionId: sessionMap.get(sid) };
      }
    }
    for (const batch of chunk(readySales, cfg.batchSize)) {
      const { results } = await client.pushSales(batch.map((q) => q.op));
      tally(batch, results);
      await batchPause();
    }
    for (const batch of chunk(bucket.others, cfg.batchSize)) {
      const { results } = await client.pushSessionOps(batch.map((q) => q.op));
      tally(batch, results);
      await batchPause();
    }
  };

  for (const bucket of orderedGroups) await drainGroup(bucket);
  await drainGroup(ungrouped);
  // Preserve original order for whatever stays queued.
  const order = new Map(outbox.ops.map((q, i) => [q.op.clientRef, i]));
  remaining.sort((a, b) => (order.get(a.op.clientRef) ?? 0) - (order.get(b.op.clientRef) ?? 0));
  await writeOutbox(cfg.paths.outbox, { ops: remaining, lastSyncAt: new Date().toISOString() });
  // Held sales (owner, Dec 1 2026): sales still queued because
  // the target session state is not ready (STALE_SESSION /
  // SESSION_CLOSED / waiting for their session to land). They
  // must surface in the sync status — a run that landed
  // nothing must never read as plain "connected".
  const heldSales = remaining.filter(
    (q) => SALES_KINDS.has(q.op.kind) && !q.failed,
  );
  return {
    attempted: total,
    created,
    duplicates,
    failed,
    kept: remaining.length,
    held: heldSales.length,
    heldReason: heldSales.length ? (heldSales[0].lastError ?? null) : null,
    notes,
    backup: backup.file,
    backupSkipped: backup.skipped === true,
    results: allResults,
  };
}

export async function pull(cfg, client) {
  const store = await readLocalStore(cfg.paths.localStore);
  const { items } = await client.getMenuItems();
  let stock = [];
  let stockSkipped = null;
  if (cfg.branchId && !cfg.branchId.startsWith("REPLACE")) {
    try {
      const res = await client.getStock(cfg.branchId);
      stock = res.stock || [];
    } catch (e) {
      // The stock endpoint needs the inventory.stock_page permission,
      // which a cashier sync account does not have (verified against
      // staging, Nov 28, 2026: cashier -> 403). The stock pull is a
      // snapshot mirror only — the desktop's own ledger is never
      // written by pull — so a refused stock leg must NOT fail the
      // whole sync or block the last-synced stamp. Skip it loudly:
      // the note rides in the result, and an owner/manager sync
      // account gets the full pull. Menu failure above stays fatal:
      // prices are the core master data ("cloud wins").
      stockSkipped = String(e?.message || e);
    }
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
  return { items: applied.itemsUpserted, variants: applied.variantsUpserted, stockRows: applied.stockRows, priceChanges: applied.priceChanges, stockSkipped, pg };
}

export async function runSync(cfg, mode = "full") {
  lowerSyncPriority();
  const cookie = await ensureAuth(cfg);
  const client = makeClient(cfg.baseUrl, cookie);
  const result = { mode, at: new Date().toISOString(), bridge: null, push: null, pull: null, error: null };
  try {
    // Resolve who/where we are syncing as: the bridge needs the sync
    // user's id (session_open opener) and the target's branches
    // (local -> target branch mapping + pull branch). On a real
    // desktop (local DB password set) a failure here is fatal and
    // loud — wrong server or credentials must never look like a
    // successful empty sync. Without a local DB (mock/dev) the
    // bridge cannot run anyway, so resolution is best-effort.
    let ctx = null;
    try {
      const me = await client.getMe();
      const branchesRes = await client.getBranches();
      ctx = {
        syncUserId: me?.user?.id ?? null,
        targetBranches: branchesRes?.branches ?? [],
      };
    } catch (e) {
      if (cfg.localDb.password) throw e;
    }

    if ((mode === "push" || mode === "full") && cfg.localDb.password) {
      if (!ctx?.syncUserId) {
        throw new Error("bridge: could not resolve the sync user (/api/me) — check the sync login");
      }
      const bridgeInfo = await runBridge(cfg, ctx);
      result.bridge = {
        queued: bridgeInfo.queued,
        skipped: bridgeInfo.skipped,
        notes: bridgeInfo.notes,
        fetched: bridgeInfo.fetched ?? null,
      };
      // Pull branch: configured id wins; else the mapped target
      // branch (single-branch reality); else first active target.
      if ((!cfg.branchId || cfg.branchId.startsWith("REPLACE")) && bridgeInfo.branchMap.size > 0) {
        cfg.branchId = [...bridgeInfo.branchMap.values()][0];
      }
    }
    if ((!cfg.branchId || cfg.branchId.startsWith("REPLACE")) && ctx?.targetBranches?.length) {
      const firstActive = ctx.targetBranches.find((b) => b.is_active !== false);
      if (firstActive) cfg.branchId = firstActive.id;
    }

    if (mode === "push" || mode === "full") {
      result.push = await push(cfg, client);
      if (cfg.localDb.password && result.push.results?.length) {
        // Fold verdicts into the bridge tracking (server order /
        // session ids) so later runs know what already landed.
        await recordResults(cfg, result.push.results);
      }
    }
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
    // Held sales ride in the state so the shell/UI can say
    // "connected — sales waiting" instead of plain "connected"
    // while nothing lands (owner, Dec 1 2026).
    lastHeldCount: result.push?.held ?? 0,
    lastHeldReason: result.push?.heldReason ?? null,
    lastNotes: result.push?.notes || [],
  });
  await writeTauriSyncState(cfg.paths.tauriState, state);
  return result;
}
