// Bridge unit test — proves the DB->op translation (buildOpsFromRows),
// the Phase-0 session_open drain + id rewriting (engine.push with a
// fake client), and tracking reconcile (recordResults) WITHOUT a
// database. The real-Postgres path is proven by the staging test.
// Run:  node tests/run-sync-bridge-test.mjs
// Exit 0 = all pass.
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildOpsFromRows, isUuid, mapBranches, recordResults, stableUuid } from "../sync/lib/bridge.mjs";
import { push } from "../sync/lib/engine.mjs";
import { writeOutbox } from "../sync/lib/outboxStore.mjs";

const results = [];
function check(name, fn) {
  try { fn(); results.push(`PASS ${name}`); }
  catch (e) { results.push(`FAIL ${name} — ${e.message}`); }
}

const BRANCH_LOCAL = "53126941-78e3-4511-9940-bff6b7cff393";
const BRANCH_TARGET = "aaaaaaaa-0000-4000-8000-000000000001";
const SESSION_ID = "bbbbbbbb-0000-4000-8000-000000000002";
const ORDER_ID = "cccccccc-0000-4000-8000-000000000003";
const ITEM_ID = "dddddddd-0000-4000-8000-000000000004";
const SYNC_USER = "eeeeeeee-0000-4000-8000-000000000005";
const NOW = "2026-11-28T15:00:00.000Z";

// --- stableUuid / isUuid ---
check("stableUuid: deterministic + valid UUID shape", () => {
  assert.equal(stableUuid("order:x"), stableUuid("order:x"));
  assert.ok(isUuid(stableUuid("order:x")));
  assert.notEqual(stableUuid("order:x"), stableUuid("order:y"));
});

// --- mapBranches ---
check("mapBranches: name match wins; single target branch is the fallback", () => {
  const m1 = mapBranches(
    [{ id: BRANCH_LOCAL, name: "Main Branch" }],
    [{ id: BRANCH_TARGET, name: "main branch", is_active: true }],
  );
  assert.equal(m1.get(BRANCH_LOCAL), BRANCH_TARGET);
  const m2 = mapBranches(
    [{ id: BRANCH_LOCAL, name: "Other" }],
    [{ id: BRANCH_TARGET, name: "Only", is_active: true }],
  );
  assert.equal(m2.get(BRANCH_LOCAL), BRANCH_TARGET);
  const m3 = mapBranches(
    [{ id: BRANCH_LOCAL, name: "Other" }],
    [
      { id: BRANCH_TARGET, name: "A", is_active: true },
      { id: "ffffffff-0000-4000-8000-000000000006", name: "B", is_active: true },
    ],
  );
  assert.equal(m3.has(BRANCH_LOCAL), false);
});

// --- buildOpsFromRows: a paid takeaway with service charge + discount ---
function baseRows() {
  const order = {
    id: ORDER_ID, client_ref: null, branch_id: BRANCH_LOCAL,
    till_session_id: SESSION_ID, type: "takeaway", status: "paid",
    table_id: null, customer_id: null, guests: null, order_context: null,
    created_at: "2026-11-28T10:00:00.000Z", updated_at: "2026-11-28T10:05:00.000Z",
    subtotal_paisa: 50000, discount_total_paisa: 5000,
    service_total_paisa: 3600, tax_total_paisa: 0, grand_total_paisa: 48600,
    round_off_paisa: 0,
    service_breakdown: [{ name: "Service Charge", amount_paisa: 3600 }],
    service_percent_override: null, tax_percent_override: null,
    delivery_address: null, delivery_phone: null, delivery_fee_paisa: 0,
    delivery_zone_id: null, discount_name: "Staff discount",
    discount_reason_id: null, coupon_id: null, loyalty_points_redeemed: 0,
  };
  const item = {
    order_id: ORDER_ID, item_id: ITEM_ID, deal_id: null, variant_id: null,
    name_snapshot: "Chicken Karahi", variant_name_snapshot: null,
    qty: 1, unit_price_paisa: 50000, line_discount_paisa: 0,
    tax_rate_percent: "0", addons: [], is_voided: false,
    category_id: null, sell_by_weight: false, prices_include_tax: false,
  };
  const payment = {
    order_id: ORDER_ID, payment_method_id: null,
    method_name_snapshot: "Cash", method_type_snapshot: "cash",
    amount_paisa: 48600, tendered_paisa: 50000,
  };
  const session = {
    id: SESSION_ID, branch_id: BRANCH_LOCAL, opening_float_paisa: 500000,
    opened_at: "2026-11-28T04:00:00.000Z", status: "open", client_ref: null,
  };
  return {
    orders: [order],
    itemsByOrder: new Map([[ORDER_ID, [item]]]),
    paymentsByOrder: new Map([[ORDER_ID, [payment]]]),
    sessionsById: new Map([[SESSION_ID, session]]),
    customersById: new Map(),
    reasonsById: new Map(),
    rounding: "none",
    promotionsStacking: "combine",
  };
}
const ctx = () => ({
  branchMap: new Map([[BRANCH_LOCAL, BRANCH_TARGET]]),
  syncUserId: SYNC_USER,
  tracking: { orders: {}, sessions: {} },
  nowIso: NOW,
});

check("bridge: paid order -> session_open + offline_sale with exact sold totals", () => {
  const { ops, skipped } = buildOpsFromRows(baseRows(), ctx());
  assert.deepEqual(skipped, {});
  assert.equal(ops.length, 2);
  const [open, sale] = ops;
  assert.equal(open.kind, "session_open");
  assert.equal(open.userId, SYNC_USER);
  assert.equal(open.branchId, BRANCH_TARGET);
  assert.equal(open.localSessionId, `local:${SESSION_ID}`);
  assert.ok(isUuid(open.clientRef));
  assert.equal(sale.kind, "offline_sale");
  assert.equal(sale.tillSessionId, `local:${SESSION_ID}`);
  assert.equal(sale.branchId, BRANCH_TARGET);
  assert.equal(sale.finalStatus, "paid");
  assert.ok(isUuid(sale.clientRef));
  assert.equal(sale.clientRef, stableUuid(`order:${ORDER_ID}`)); // null client_ref -> derived
  assert.deepEqual(sale.soldTotals, {
    subtotalPaisa: 50000, discountTotalPaisa: 5000,
    serviceTotalPaisa: 3600, taxTotalPaisa: 0, grandTotalPaisa: 48600,
  });
  assert.deepEqual(sale.serviceCharges, [
    { name: "Service Charge", chargeType: "fixed", valuePaisa: 3600 },
  ]);
  assert.deepEqual(sale.discount, {
    kind: "manual", discountType: "fixed", valuePaisa: 5000, name: "Staff discount",
  });
  assert.equal(sale.lines[0].basePricePaisa, 50000);
  assert.equal(sale.lines[0].variantDeltaPaisa, 0);
  assert.equal(sale.payments[0].amountPaisa, 48600);
  assert.equal(sale.payments[0].tenderedPaisa, 50000);
  assert.equal(sale.draftIdentity, true);
});

check("bridge: valid order client_ref is kept; tracking entry recorded", () => {
  const rows = baseRows();
  rows.orders[0].client_ref = "12345678-1234-4234-8234-123456789012";
  const { ops, trackingPatch } = buildOpsFromRows(rows, ctx());
  assert.equal(ops[1].clientRef, "12345678-1234-4234-8234-123456789012");
  assert.equal(trackingPatch.orders[ORDER_ID].pushedStatus, "paid");
  assert.equal(trackingPatch.sessions[SESSION_ID].localSessionId, `local:${SESSION_ID}`);
});

check("bridge: voided / coupon / loyalty / round-off orders are skipped + counted", () => {
  const rows = baseRows();
  rows.orders = [
    { ...rows.orders[0], id: "11111111-0000-4000-8000-000000000011", status: "voided" },
    { ...rows.orders[0], id: "22222222-0000-4000-8000-000000000012", coupon_id: "99999999-0000-4000-8000-000000000099" },
    { ...rows.orders[0], id: "33333333-0000-4000-8000-000000000013", loyalty_points_redeemed: 50 },
    { ...rows.orders[0], id: "44444444-0000-4000-8000-000000000014", round_off_paisa: 40 },
  ];
  for (const o of rows.orders) {
    rows.itemsByOrder.set(o.id, rows.itemsByOrder.get(ORDER_ID));
    rows.paymentsByOrder.set(o.id, rows.paymentsByOrder.get(ORDER_ID));
  }
  const { ops, skipped } = buildOpsFromRows(rows, ctx());
  assert.equal(ops.length, 0);
  assert.equal(skipped.voided_before_push, 1);
  assert.equal(skipped.coupon_order, 1);
  assert.equal(skipped.loyalty_order, 1);
  assert.equal(skipped.round_off_order, 1);
});

check("bridge: unchanged tracked order builds nothing; paid-after-push re-sends same ref", () => {
  const rows = baseRows();
  const first = buildOpsFromRows(rows, ctx());
  const tracking = {
    orders: { [ORDER_ID]: { ...first.trackingPatch.orders[ORDER_ID], serverOrderId: "srv-1" } },
    sessions: { [SESSION_ID]: { ...first.trackingPatch.sessions[SESSION_ID], serverSessionId: "srv-sess" } },
  };
  // Unchanged -> nothing.
  const again = buildOpsFromRows(rows, { ...ctx(), tracking });
  assert.equal(again.ops.length, 0);
  // Now: was open when pushed, paid since.
  const rows2 = baseRows();
  const tracking2 = {
    orders: { [ORDER_ID]: { ...tracking.orders[ORDER_ID], pushedStatus: "open", pushedUpdatedAt: "2026-11-28T10:01:00.000Z" } },
    sessions: tracking.sessions,
  };
  const payLater = buildOpsFromRows(rows2, { ...ctx(), tracking: tracking2 });
  assert.equal(payLater.ops.length, 1); // no new session_open (already landed)
  assert.equal(payLater.ops[0].kind, "offline_sale");
  assert.equal(payLater.ops[0].finalStatus, "paid");
  assert.equal(payLater.ops[0].clientRef, first.ops[1].clientRef);
});

check("bridge: amended-after-push (lines changed, still open) is skipped", () => {
  const rows = baseRows();
  rows.orders[0] = { ...rows.orders[0], status: "open", payments: null };
  const first = buildOpsFromRows(rows, ctx());
  const tracking = {
    orders: { [ORDER_ID]: { ...first.trackingPatch.orders[ORDER_ID], serverOrderId: "srv-1" } },
    sessions: { [SESSION_ID]: { ...first.trackingPatch.sessions[SESSION_ID], serverSessionId: "srv-sess" } },
  };
  const rows2 = baseRows();
  rows2.orders[0] = { ...rows2.orders[0], status: "open", updated_at: "2026-11-28T11:00:00.000Z" };
  rows2.itemsByOrder.set(ORDER_ID, [
    { ...rows2.itemsByOrder.get(ORDER_ID)[0], qty: 2 },
  ]);
  const amended = buildOpsFromRows(rows2, { ...ctx(), tracking });
  assert.equal(amended.ops.length, 0);
  assert.equal(amended.skipped.amended_after_push, 1);
});

check("bridge: byWeight line (fractional qty) carries byWeight", () => {
  const rows = baseRows();
  rows.itemsByOrder.set(ORDER_ID, [
    { ...rows.itemsByOrder.get(ORDER_ID)[0], qty: 0.75, sell_by_weight: true },
  ]);
  const { ops } = buildOpsFromRows(rows, ctx());
  assert.equal(ops[1].lines[0].byWeight, true);
  assert.equal(ops[1].lines[0].qty, 0.75);
});

// --- Phase 0 + recordResults with a fake client ---
const tmp = await mkdtemp(path.join(os.tmpdir(), "kkr-bridge-test-"));
const outboxPath = path.join(tmp, "outbox.json");
const trackingPath = path.join(tmp, "tracking.json");
const built = buildOpsFromRows(baseRows(), ctx());
await writeOutbox(outboxPath, {
  ops: built.ops.map((op) => ({ op, attempts: 0, lastError: null, failed: false })),
  lastSyncAt: null,
});
const { writeTracking } = await import("../sync/lib/bridge.mjs");
await writeTracking(trackingPath, {
  orders: built.trackingPatch.orders,
  sessions: built.trackingPatch.sessions,
});

const seen = { sessionOps: [], sales: [] };
const fakeClient = {
  pushSessionOps: async (ops) => {
    seen.sessionOps.push(...ops);
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created",
        ...(op.kind === "session_open" ? { sessionId: "srv-session-1" } : {}),
      })),
    };
  },
  pushSales: async (ops) => {
    seen.sales.push(...ops);
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created",
        orderId: "srv-order-1", orderNumber: 42,
      })),
    };
  },
};
const cfg = {
  batchSize: 50,
  keepBackups: 7,
  paths: {
    outbox: outboxPath, localStore: path.join(tmp, "store.json"),
    state: path.join(tmp, "state.json"), backups: path.join(tmp, "backups"),
    syncTracking: trackingPath, tauriState: path.join(tmp, "tauri.json"),
  },
  localDb: { host: "127.0.0.1", port: 5432, database: "x", user: "x", password: "" },
};
const pushResult = await push(cfg, fakeClient);

check("phase0: session_open drained first; sale tillSessionId rewritten to server id", () => {
  assert.equal(seen.sessionOps.length, 1);
  assert.equal(seen.sessionOps[0].kind, "session_open");
  assert.equal(seen.sales.length, 1);
  assert.equal(seen.sales[0].tillSessionId, "srv-session-1");
  assert.equal(pushResult.created, 2);
  assert.equal(pushResult.kept, 0);
  assert.equal(pushResult.results.length, 2);
});

await recordResults(cfg, pushResult.results);
const trackingAfter = JSON.parse(await readFile(trackingPath, "utf8"));
check("recordResults: server order + session ids folded into tracking", () => {
  assert.equal(trackingAfter.orders[ORDER_ID].serverOrderId, "srv-order-1");
  assert.equal(trackingAfter.orders[ORDER_ID].serverOrderNumber, 42);
  assert.equal(trackingAfter.sessions[SESSION_ID].serverSessionId, "srv-session-1");
});

console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
if (fails.length) process.exit(1);
