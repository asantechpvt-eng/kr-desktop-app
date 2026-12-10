// Sync-cost + resurrection regression test (Dec 11 2026).
// Owner: "sync b 2 gnty ka h phr b", screen hangs; and a PAID
// order came back in open orders. Covers: push time budget +
// per-batch outbox persistence (a 900 s shell kill can no
// longer throw away landed progress), batch-error isolation,
// open/held ops superseded by a paid op for the same order
// (never resurrect), bridge paid-regression guard, tracking
// prune + paid tombstones, settled-session fetch plan, pull
// hash-skip + distinct-row SQL, backup 6 h gate, compact JSON.
// Run: node tests/run-sync-cost-test.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { push, pull } from "../sync/lib/engine.mjs";
import {
  bridgeFetchPlan, buildOpsFromRows, pruneTracking, stableUuid, writeTracking,
} from "../sync/lib/bridge.mjs";
import { readOutbox, writeOutbox } from "../sync/lib/outboxStore.mjs";
import { applyToPostgresSql } from "../sync/lib/localStore.mjs";
import { runBackup } from "../sync/lib/backup.mjs";

const results = [];
function check(name, fn) {
  try { fn(); results.push(`PASS ${name}`); }
  catch (e) { results.push(`FAIL ${name} — ${e.message}`); }
}
const tmp = await mkdtemp(path.join(os.tmpdir(), "kkr-sync-cost-"));
let seq = 0;
function mkCfg(extra = {}) {
  const dir = path.join(tmp, `c${seq++}`);
  return {
    baseUrl: "http://mock", branchId: "branch-1", batchSize: 50, keepBackups: 7,
    paths: {
      outbox: path.join(dir, "outbox.json"),
      syncTracking: path.join(dir, "tracking.json"),
      localStore: path.join(dir, "store.json"),
      backups: path.join(dir, "backups"),
      state: path.join(dir, "state.json"),
      tauriState: path.join(dir, "tauri.json"),
    },
    localDb: { password: "" },
    ...extra,
  };
}
const sale = (ref, finalStatus = "paid") => ({
  op: {
    clientRef: ref, kind: "offline_sale", queuedAt: "2026-12-11T00:00:00.000Z",
    soldAt: "2026-12-11T00:00:00.000Z", branchId: "branch-1", tillSessionId: "srv-sess",
    type: "dine_in", finalStatus, lines: [], payments: finalStatus === "paid" ? [{ amountPaisa: 100 }] : null,
    soldTotals: { grandTotalPaisa: 100 },
  },
  attempts: 0, lastError: null, failed: false,
});
const okClient = (seen) => ({
  pushSales: async (ops) => {
    seen.push(...ops.map((o) => `${o.clientRef}:${o.finalStatus}`));
    return { results: ops.map((o) => ({ clientRef: o.clientRef, status: "created", orderId: "o1", orderNumber: 1 })) };
  },
  pushSessionOps: async (ops) => ({
    results: ops.map((o) => ({ clientRef: o.clientRef, status: "created", sessionId: "srv-sess" })),
  }),
});

// --- 1. Push budget: bounded drain, progress persisted, rest deferred ---
{
  const cfg = mkCfg({ batchSize: 2, pushBudgetMs: 1 });
  await writeOutbox(cfg.paths.outbox, {
    ops: Array.from({ length: 10 }, (_, i) => sale(`r${i}`)), lastSyncAt: null,
  });
  const seen = [];
  const slow = okClient(seen);
  const orig = slow.pushSales;
  slow.pushSales = async (ops) => { await new Promise((r) => setTimeout(r, 5)); return orig(ops); };
  const res = await push(cfg, slow);
  const after = await readOutbox(cfg.paths.outbox);
  check("budget: drain stops at budget, landed ops removed, remainder deferred queued", () => {
    assert.ok(res.deferred > 0, `deferred=${res.deferred}`);
    assert.ok(res.created >= 2, `created=${res.created}`);
    assert.equal(after.ops.length, res.deferred);
    assert.equal(res.held, res.deferred);
    assert.match(res.heldReason ?? "", /budget/);
  });
  // Next cycle (normal budget) drains the rest exactly once.
  cfg.pushBudgetMs = 60_000;
  const res2 = await push(cfg, okClient(seen));
  check("budget: next cycle drains remainder, every op landed exactly once", () => {
    assert.equal(res2.deferred, 0);
    assert.equal(seen.length, 10);
    assert.equal(new Set(seen).size, 10);
  });
}

// --- 2. Batch error after progress: no throw, progress kept ---
{
  const cfg = mkCfg({ batchSize: 2, pushBudgetMs: 60_000 });
  await writeOutbox(cfg.paths.outbox, {
    ops: Array.from({ length: 6 }, (_, i) => sale(`e${i}`)), lastSyncAt: null,
  });
  let calls = 0;
  const flaky = {
    pushSales: async (ops) => {
      calls++;
      if (calls === 2) throw new Error("request timed out after 60s");
      return { results: ops.map((o) => ({ clientRef: o.clientRef, status: "created", orderId: "o", orderNumber: 1 })) };
    },
    pushSessionOps: async () => ({ results: [] }),
  };
  const res = await push(cfg, flaky);
  const after = await readOutbox(cfg.paths.outbox);
  check("batch error: landed batch stays landed, remainder queued, no throw", () => {
    assert.equal(res.created, 2);
    assert.equal(after.ops.length, 4);
    assert.match(res.pushError ?? "", /timed out/);
  });
  // First-batch failure still throws (auth/unreachable surfaces).
  const cfg2 = mkCfg();
  await writeOutbox(cfg2.paths.outbox, { ops: [sale("x1")], lastSyncAt: null });
  let threw = false;
  try {
    await push(cfg2, { pushSales: async () => { throw new Error("unauthorized (401)"); }, pushSessionOps: async () => ({ results: [] }) });
  } catch { threw = true; }
  check("batch error: first-batch failure still throws", () => assert.equal(threw, true));
}

// --- 3. Resurrection: open/held superseded by paid for same order ---
{
  const cfg = mkCfg();
  await writeOutbox(cfg.paths.outbox, {
    ops: [sale("same-ref", "open"), sale("same-ref", "paid"), sale("other", "open")],
    lastSyncAt: null,
  });
  const seen = [];
  const res = await push(cfg, okClient(seen));
  const after = await readOutbox(cfg.paths.outbox);
  check("resurrection: open op dropped when paid op queued; paid + other open land", () => {
    assert.deepEqual(seen.sort(), ["other:open", "same-ref:paid"]);
    assert.equal(res.superseded, 1);
    assert.equal(after.ops.length, 0);
  });
}
{
  // Open op kept by STALE_SESSION in cycle 1; paid op queued
  // before cycle 2. Cycle 2 must send ONLY the paid op.
  const cfg = mkCfg();
  await writeOutbox(cfg.paths.outbox, { ops: [sale("ref2", "open")], lastSyncAt: null });
  const stale = {
    pushSales: async (ops) => ({
      results: ops.map((o) => ({ clientRef: o.clientRef, status: "error", code: "STALE_SESSION", error: "stale", retryable: true })),
    }),
    pushSessionOps: async () => ({ results: [] }),
  };
  await push(cfg, stale);
  const mid = await readOutbox(cfg.paths.outbox);
  await writeOutbox(cfg.paths.outbox, { ops: [...mid.ops, sale("ref2", "paid")], lastSyncAt: null });
  const seen = [];
  await push(cfg, okClient(seen));
  const after = await readOutbox(cfg.paths.outbox);
  check("resurrection: kept open op never re-drains after paid op appears", () => {
    assert.equal(mid.ops.length, 1);
    assert.deepEqual(seen, ["ref2:paid"]);
    assert.equal(after.ops.length, 0);
  });
}

// --- 4. Bridge: tracked-paid / tombstoned orders never re-queue ---
const ORDER_ID = stableUuid("cost-test-order");
const SESSION_ID = stableUuid("cost-test-session");
const BRANCH_ID = stableUuid("cost-test-branch");
function rowsFor(status) {
  return {
    orders: [{
      id: ORDER_ID, client_ref: null, branch_id: BRANCH_ID, till_session_id: SESSION_ID,
      type: "dine_in", status, table_id: null, customer_id: null, guests: 1,
      order_context: null, created_at: "2026-12-11T00:00:00.000Z", updated_at: "2026-12-11T01:00:00.000Z",
      subtotal_paisa: 100, discount_total_paisa: 0, service_total_paisa: 0, tax_total_paisa: 0,
      grand_total_paisa: 100, round_off_paisa: 0, service_breakdown: [],
      service_percent_override: null, tax_percent_override: null, delivery_address: null,
      delivery_phone: null, delivery_fee_paisa: 0, delivery_zone_id: null, discount_name: null,
      discount_reason_id: null, coupon_id: null, loyalty_points_redeemed: 0,
    }],
    itemsByOrder: new Map([[ORDER_ID, [{
      item_id: stableUuid("i1"), deal_id: null, variant_id: null, name_snapshot: "Item",
      variant_name_snapshot: null, qty: 1, unit_price_paisa: 100, line_discount_paisa: 0,
      tax_rate_percent: "0", addons: [], is_voided: false, category_id: null,
      sell_by_weight: false, prices_include_tax: false,
    }]]]),
    paymentsByOrder: new Map([[ORDER_ID, [{
      payment_method_id: null, method_name_snapshot: "Cash", method_type_snapshot: "cash",
      amount_paisa: 100, tendered_paisa: 100,
    }]]]),
    sessionsById: new Map([[SESSION_ID, {
      id: SESSION_ID, branch_id: BRANCH_ID, opening_float_paisa: 0,
      opened_at: "2026-12-11T00:00:00.000Z", status: "open", client_ref: null,
      blind_count_paisa: null, expected_paisa: null, closed_at: null, handover_note: null,
    }]]),
    customersById: new Map(), reasonsById: new Map(),
    rounding: "none", promotionsStacking: "highest", businessDayStart: "00:00",
  };
}
const ctxFor = (tracking) => ({
  branchMap: new Map([[BRANCH_ID, "branch-1"]]), syncUserId: "user-1",
  tracking, nowIso: "2026-12-11T02:00:00.000Z",
});
{
  const trackedPaid = {
    orders: { [ORDER_ID]: { clientRef: stableUuid(`order:${ORDER_ID}`), serverOrderId: "srv-o", pushedStatus: "paid", pushedUpdatedAt: "2026-12-11T00:30:00.000Z", linesHash: "x" } },
    sessions: {}, meta: {},
  };
  const regressed = buildOpsFromRows(rowsFor("open"), ctxFor(trackedPaid));
  const churned = buildOpsFromRows(rowsFor("paid"), ctxFor(trackedPaid));
  check("bridge: tracked-paid order never re-queues (regressed open or churned paid)", () => {
    assert.equal(regressed.ops.filter((o) => o.kind === "offline_sale").length, 0);
    assert.equal(regressed.skipped.paid_regressed, 1);
    assert.equal(churned.ops.filter((o) => o.kind === "offline_sale").length, 0);
  });
  const tombstoned = {
    orders: {}, sessions: {},
    meta: { paidClientRefs: [stableUuid(`order:${ORDER_ID}`)] },
  };
  const tOpen = buildOpsFromRows(rowsFor("open"), ctxFor(tombstoned));
  const tPaid = buildOpsFromRows(rowsFor("paid"), ctxFor(tombstoned));
  check("bridge: pruned (tombstoned) paid order never re-queues in any status", () => {
    assert.equal(tOpen.ops.filter((o) => o.kind === "offline_sale").length, 0);
    assert.equal(tPaid.ops.filter((o) => o.kind === "offline_sale").length, 0);
  });
}

// --- 5. Prune + fetch plan ---
{
  const old = new Date(Date.now() - 90 * 86400e3).toISOString();
  const recent = new Date(Date.now() - 2 * 86400e3).toISOString();
  const tracking = {
    orders: {
      a: { clientRef: "ref-a", serverOrderId: "s1", pushedStatus: "paid", pushedUpdatedAt: old },
      b: { clientRef: "ref-b", serverOrderId: "s2", pushedStatus: "paid", pushedUpdatedAt: recent },
      c: { clientRef: "ref-c", serverOrderId: "s3", pushedStatus: "held", pushedUpdatedAt: old },
      d: { clientRef: "ref-d", serverOrderId: "s4", pushedStatus: "paid", pushedUpdatedAt: old },
    },
    sessions: {
      [stableUuid("sess-old")]: { closeLanded: true, dayChecked: true, serverSessionDay: old.slice(0, 10), serverSessionId: "x" },
      [stableUuid("sess-unchecked")]: { closeLanded: true, dayChecked: false, serverSessionDay: recent.slice(0, 10), serverSessionId: "y" },
    },
    meta: {},
  };
  const pruned = pruneTracking(tracking, { keepClientRefs: new Set(["ref-d"]) });
  check("prune: old paid dropped+tombstoned; recent/held/queued kept; settled session dropped", () => {
    assert.equal(pruned.ordersPruned, 1);
    assert.deepEqual(Object.keys(tracking.orders).sort(), ["b", "c", "d"]);
    assert.deepEqual(tracking.meta.paidClientRefs, ["ref-a"]);
    assert.equal(pruned.sessionsPruned, 1);
    assert.equal(Object.keys(tracking.sessions).length, 1);
  });
  const plan = bridgeFetchPlan(tracking);
  check("fetch plan: settled sessions excluded, day-unchecked still fetched", () => {
    assert.deepEqual(plan.sessionIds, [stableUuid("sess-unchecked")]);
  });
}

// --- 6. Pull hash-skip; orders never touched ---
{
  const cfg = mkCfg();
  await writeFile(cfg.paths.localStore, JSON.stringify({
    items: [], variants: [], stockSnapshot: [],
    orders: [{ id: "ord-1", price_paisa: 50000, status: "paid" }],
  })).catch(async () => {
    const { mkdir } = await import("node:fs/promises");
    await mkdir(path.dirname(cfg.paths.localStore), { recursive: true });
    await writeFile(cfg.paths.localStore, JSON.stringify({
      items: [], variants: [], stockSnapshot: [],
      orders: [{ id: "ord-1", price_paisa: 50000, status: "paid" }],
    }));
  });
  let price = 55000;
  const client = {
    getMenuItems: async () => ({ items: [{ id: "item-1", category_id: "cat-1", name: "Karahi", price_paisa: price, is_available: true, sort_order: 1, variants: [] }] }),
    getStock: async () => ({ stock: [{ ingredient_id: "ing-1", quantity: 5, stock_value_paisa: 100, low_stock: false }] }),
  };
  const p1 = await pull(cfg, client);
  const p2 = await pull(cfg, client);
  price = 60000;
  const p3 = await pull(cfg, client);
  const store = JSON.parse(await readFile(cfg.paths.localStore, "utf8"));
  check("pull: identical payload skipped; changed price applied; orders untouched", () => {
    assert.equal(p1.skipped, false);
    assert.equal(p2.skipped, true);
    assert.equal(p3.skipped, false);
    assert.equal(store.items[0].price_paisa, 60000);
    assert.deepEqual(store.orders, [{ id: "ord-1", price_paisa: 50000, status: "paid" }]);
  });
  const sql = applyToPostgresSql(
    { items: [{ id: "i1", category_id: "c1", name: "X", price_paisa: 100, variants: [{ id: "v1", name: "Half", price_paisa: 50 }] }], stock: [] },
    "branch-1",
  );
  const sqlMenuSkipped = applyToPostgresSql(
    { items: [{ id: "i1", name: "X", price_paisa: 100, variants: [] }], stock: [{ ingredient_id: "g1", quantity: 1 }] },
    "branch-1", { menu: false },
  );
  check("pull SQL: distinct-row guards; no orders writes; leg skip honoured", () => {
    assert.match(sql, /IS DISTINCT FROM/);
    assert.ok(!/INSERT INTO orders|UPDATE orders|DELETE FROM orders/.test(sql));
    assert.ok(!sqlMenuSkipped.includes("menu_items"));
    assert.ok(sqlMenuSkipped.includes("sync_stock_snapshot"));
  });
}

// --- 7. Backup gate ---
{
  const cfg = mkCfg();
  const opsA = [sale("bk-a")];
  const b1 = await runBackup(cfg, opsA);
  const b2 = await runBackup(cfg, [...opsA, sale("bk-b")]);
  check("backup: first dump runs; changed outbox within 6h skips", () => {
    assert.equal(b1.skipped, undefined);
    assert.equal(b2.skipped, true);
    assert.equal(b2.kind, "skipped-recent");
  });
  // Age the marker beyond the gate -> dumps again.
  const markerPath = path.join(cfg.paths.backups, "backup-marker.json");
  const marker = JSON.parse(await readFile(markerPath, "utf8"));
  marker.at = new Date(Date.now() - 7 * 3600e3).toISOString();
  await writeFile(markerPath, JSON.stringify(marker));
  const b3 = await runBackup(cfg, [...opsA, sale("bk-b")]);
  check("backup: dump runs again after the gate interval", () => {
    assert.equal(b3.skipped, undefined);
  });
}

// --- 8. Compact JSON writes ---
{
  const cfg = mkCfg();
  await writeTracking(cfg.paths.syncTracking, { orders: { a: { clientRef: "x" } }, sessions: {}, meta: {} });
  await writeOutbox(cfg.paths.outbox, { ops: [sale("cj")], lastSyncAt: null });
  const t = await readFile(cfg.paths.syncTracking, "utf8");
  const o = await readFile(cfg.paths.outbox, "utf8");
  check("compact: tracking + outbox written as single-line JSON", () => {
    assert.equal(t.trim().split("\n").length, 1);
    assert.equal(o.trim().split("\n").length, 1);
  });
}

console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
if (fails.length) process.exit(1);
