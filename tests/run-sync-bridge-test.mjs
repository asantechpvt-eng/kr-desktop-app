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
import { bridgeFetchPlan, buildOpsFromRows, businessDayOf, isUuid, mapBranches, recordResults, stableUuid } from "../sync/lib/bridge.mjs";
import { lowerSyncPriority, push } from "../sync/lib/engine.mjs";
import { outboxFingerprint, runBackup } from "../sync/lib/backup.mjs";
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

// --- businessDayOf (mirrors POS lib/session-day.ts) ---
check("businessDayOf: PKT date of (instant - dayStart)", () => {
  assert.equal(businessDayOf("2026-11-28T10:00:00.000Z", "00:00"), "2026-11-28"); // 15:00 PKT
  assert.equal(businessDayOf("2026-11-27T20:30:00.000Z", "00:00"), "2026-11-28"); // 01:30 PKT next day
  assert.equal(businessDayOf("2026-11-27T20:30:00.000Z", "06:00"), "2026-11-27"); // before 06:00 -> previous business day
  assert.equal(businessDayOf("2026-11-28T02:00:00.000Z", "06:00"), "2026-11-28"); // 07:00 PKT
  assert.equal(businessDayOf("not-a-date", "00:00"), null);
  assert.equal(businessDayOf("2026-11-28T10:00:00.000Z", null), "2026-11-28");
});

// --- session_close emission (owner, Nov 30: data must land whether
// or not a session is open on the target) ---
check("bridge: closed local session -> session_close op with blind count; open -> none", () => {
  const rows = baseRows();
  rows.sessionsById.set(SESSION_ID, {
    ...rows.sessionsById.get(SESSION_ID),
    status: "closed", blind_count_paisa: 498600, expected_paisa: 498600,
    closed_at: "2026-11-28T16:00:00.000Z", handover_note: "  float short  ",
  });
  const { ops, trackingPatch } = buildOpsFromRows(rows, ctx());
  const kinds = ops.map((o) => o.kind);
  assert.deepEqual(kinds, ["session_open", "offline_sale", "session_close"]);
  const close = ops[2];
  assert.equal(close.sessionId, `local:${SESSION_ID}`);
  assert.equal(close.branchId, BRANCH_TARGET);
  assert.equal(close.blindCountPaisa, 498600);
  assert.equal(close.handoverNote, "float short");
  assert.deepEqual(close.tillExpenseIds, []);
  assert.equal(close.newExpense, null);
  assert.ok(isUuid(close.clientRef));
  assert.equal(close.clientRef, stableUuid(`session-close:${SESSION_ID}`));
  assert.equal(trackingPatch.sessions[SESSION_ID].closeClientRef, close.clientRef);
  // Open session -> no close (baseRows default).
  const open = buildOpsFromRows(baseRows(), ctx());
  assert.equal(open.ops.some((o) => o.kind === "session_close"), false);
});

check("bridge: close uses expected cash when no blind count; closeLanded suppresses re-emit", () => {
  const rows = baseRows();
  rows.sessionsById.set(SESSION_ID, {
    ...rows.sessionsById.get(SESSION_ID),
    status: "closed", blind_count_paisa: null, expected_paisa: 123450,
  });
  const { ops } = buildOpsFromRows(rows, ctx());
  assert.equal(ops.find((o) => o.kind === "session_close").blindCountPaisa, 123450);
  // Already landed -> no close, no open, nothing (order unchanged too).
  const first = buildOpsFromRows(rows, ctx());
  const tracking = {
    orders: { [ORDER_ID]: { ...first.trackingPatch.orders[ORDER_ID], serverOrderId: "srv-1" } },
    sessions: {
      [SESSION_ID]: {
        ...first.trackingPatch.sessions[SESSION_ID],
        serverSessionId: "srv-sess", closeLanded: true,
      },
    },
  };
  const again = buildOpsFromRows(rows, { ...ctx(), tracking });
  assert.equal(again.ops.length, 0);
});

check("bridge: landed session with NO new orders still emits its close", () => {
  const rows = baseRows();
  rows.sessionsById.set(SESSION_ID, {
    ...rows.sessionsById.get(SESSION_ID),
    status: "closed", blind_count_paisa: 500000, expected_paisa: 500000,
  });
  const first = buildOpsFromRows(rows, ctx());
  const tracking = {
    orders: { [ORDER_ID]: { ...first.trackingPatch.orders[ORDER_ID], serverOrderId: "srv-1" } },
    sessions: {
      [SESSION_ID]: { ...first.trackingPatch.sessions[SESSION_ID], serverSessionId: "srv-sess" },
    },
  };
  const again = buildOpsFromRows(rows, { ...ctx(), tracking });
  assert.equal(again.ops.length, 1);
  assert.equal(again.ops[0].kind, "session_close");
  assert.equal(again.ops[0].sessionId, `local:${SESSION_ID}`);
});

check("bridge: adopted previous-day session re-offers the open; own-day session does not", () => {
  const rows = baseRows(); // session opened 2026-11-28T04:00Z = 09:00 PKT Nov 28
  const first = buildOpsFromRows(rows, ctx());
  const mkTracking = (serverSessionDay) => ({
    orders: {},
    sessions: {
      [SESSION_ID]: {
        ...first.trackingPatch.sessions[SESSION_ID],
        serverSessionId: "srv-adopted", serverSessionDay,
      },
    },
  });
  // Adopted into Nov 27's session -> re-offer.
  const reoffer = buildOpsFromRows(rows, { ...ctx(), tracking: mkTracking("2026-11-27") });
  assert.equal(reoffer.ops.filter((o) => o.kind === "session_open").length, 1);
  assert.equal(reoffer.trackingPatch.sessions[SESSION_ID].serverSessionId, null);
  // Landed as its own day -> no re-offer.
  const own = buildOpsFromRows(rows, { ...ctx(), tracking: mkTracking("2026-11-28") });
  assert.equal(own.ops.filter((o) => o.kind === "session_open").length, 0);
  // Day unknown (old tracking) -> no re-offer (previous behaviour).
  const unknown = buildOpsFromRows(rows, { ...ctx(), tracking: mkTracking(undefined) });
  assert.equal(unknown.ops.filter((o) => o.kind === "session_open").length, 0);
});

// --- multi-day grouped drain: day1 open->sale->close BEFORE day2 open ---
const S1 = "bbbbbbbb-0000-4000-8000-000000000101";
const S2 = "bbbbbbbb-0000-4000-8000-000000000102";
const O1 = "cccccccc-0000-4000-8000-000000000103";
const O2 = "cccccccc-0000-4000-8000-000000000104";
function twoDayRows() {
  const mkOrder = (id, sessionId, created) => ({
    id, client_ref: null, branch_id: BRANCH_LOCAL, till_session_id: sessionId,
    type: "takeaway", status: "paid", table_id: null, customer_id: null,
    guests: null, order_context: null, created_at: created,
    updated_at: created, subtotal_paisa: 2000, discount_total_paisa: 0,
    service_total_paisa: 0, tax_total_paisa: 0, grand_total_paisa: 2000,
    round_off_paisa: 0, service_breakdown: [], service_percent_override: null,
    tax_percent_override: null, delivery_address: null, delivery_phone: null,
    delivery_fee_paisa: 0, delivery_zone_id: null, discount_name: null,
    discount_reason_id: null, coupon_id: null, loyalty_points_redeemed: 0,
  });
  const mkItem = (orderId) => ({
    order_id: orderId, item_id: ITEM_ID, deal_id: null, variant_id: null,
    name_snapshot: "ROTI", variant_name_snapshot: null, qty: 1,
    unit_price_paisa: 2000, line_discount_paisa: 0, tax_rate_percent: "0",
    addons: [], is_voided: false, category_id: null, sell_by_weight: false,
    prices_include_tax: false,
  });
  const mkPay = (orderId) => ({
    order_id: orderId, payment_method_id: null, method_name_snapshot: "Cash",
    method_type_snapshot: "cash", amount_paisa: 2000, tendered_paisa: 2000,
  });
  return {
    orders: [
      mkOrder(O1, S1, "2026-11-27T10:00:00.000Z"),
      mkOrder(O2, S2, "2026-11-28T10:00:00.000Z"),
    ],
    itemsByOrder: new Map([[O1, [mkItem(O1)]], [O2, [mkItem(O2)]]]),
    paymentsByOrder: new Map([[O1, [mkPay(O1)]], [O2, [mkPay(O2)]]]),
    sessionsById: new Map([
      [S1, {
        id: S1, branch_id: BRANCH_LOCAL, opening_float_paisa: 100000,
        opened_at: "2026-11-27T04:00:00.000Z", status: "closed",
        client_ref: null, blind_count_paisa: 102000, expected_paisa: 102000,
      }],
      [S2, {
        id: S2, branch_id: BRANCH_LOCAL, opening_float_paisa: 100000,
        opened_at: "2026-11-28T04:00:00.000Z", status: "open", client_ref: null,
      }],
    ]),
    customersById: new Map(), reasonsById: new Map(),
    rounding: "none", promotionsStacking: "highest", businessDayStart: "00:00",
  };
}
const twoDayBuilt = buildOpsFromRows(twoDayRows(), ctx());
const tmp2 = await mkdtemp(path.join(os.tmpdir(), "kkr-bridge-test2-"));
const outbox2 = path.join(tmp2, "outbox.json");
const tracking2Path = path.join(tmp2, "tracking.json");
await writeOutbox(outbox2, {
  ops: twoDayBuilt.ops.map((op) => ({ op, attempts: 0, lastError: null, failed: false })),
  lastSyncAt: null,
});
await writeTracking(tracking2Path, {
  orders: twoDayBuilt.trackingPatch.orders,
  sessions: twoDayBuilt.trackingPatch.sessions,
});
const callLog = [];
const srvSessions = new Map();
const fakeClient2 = {
  pushSessionOps: async (ops) => {
    for (const op of ops) {
      callLog.push(`${op.kind}:${op.localSessionId ?? op.sessionId}`);
      if (op.kind === "session_open") srvSessions.set(op.localSessionId, `srv-${op.localSessionId}`);
    }
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created",
        ...(op.kind === "session_open"
          ? { sessionId: srvSessions.get(op.localSessionId), sessionTradingDay: op.openedAt.slice(0, 10) }
          : {}),
      })),
    };
  },
  pushSales: async (ops) => {
    for (const op of ops) callLog.push(`sale:${op.tillSessionId}`);
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created", orderId: "srv-o", orderNumber: 7,
      })),
    };
  },
};
const cfg2 = {
  ...cfg,
  paths: { ...cfg.paths, outbox: outbox2, syncTracking: tracking2Path },
};
const push2 = await push(cfg2, fakeClient2);
await recordResults(cfg2, push2.results);
const tracking2After = JSON.parse(await readFile(tracking2Path, "utf8"));

check("grouped drain: day1 open->sale->close completes before day2 open", () => {
  assert.deepEqual(callLog, [
    `session_open:local:${S1}`,
    `sale:srv-local:${S1}`,
    `session_close:srv-local:${S1}`,
    `session_open:local:${S2}`,
    `sale:srv-local:${S2}`,
  ]);
  assert.equal(push2.kept, 0);
  assert.equal(push2.failed, 0);
});

check("recordResults: serverSessionDay + closeLanded folded", () => {
  assert.equal(tracking2After.sessions[S1].serverSessionDay, "2026-11-27");
  assert.equal(tracking2After.sessions[S1].closeLanded, true);
  assert.equal(tracking2After.sessions[S2].serverSessionDay, "2026-11-28");
  assert.equal(tracking2After.sessions[S2].closeLanded, undefined);
});

// --- STALE_SESSION keeps the sale queued; SESSION_ALREADY_CLOSED resolves ---
const tmp3 = await mkdtemp(path.join(os.tmpdir(), "kkr-bridge-test3-"));
const outbox3 = path.join(tmp3, "outbox.json");
const tracking3Path = path.join(tmp3, "tracking.json");
const staleBuilt = buildOpsFromRows(twoDayRows(), ctx());
await writeOutbox(outbox3, {
  ops: staleBuilt.ops.map((op) => ({ op, attempts: 0, lastError: null, failed: false })),
  lastSyncAt: null,
});
await writeTracking(tracking3Path, {
  orders: staleBuilt.trackingPatch.orders,
  sessions: staleBuilt.trackingPatch.sessions,
});
const fakeClient3 = {
  pushSessionOps: async (ops) => ({
    results: ops.map((op) =>
      op.kind === "session_close"
        ? { clientRef: op.clientRef, status: "error", code: "SESSION_ALREADY_CLOSED", error: "already closed", retryable: false }
        : { clientRef: op.clientRef, status: "created", sessionId: `srv-${op.localSessionId}`, sessionTradingDay: "2026-11-27" },
    ),
  }),
  pushSales: async (ops) => ({
    results: ops.map((op) => ({
      clientRef: op.clientRef, status: "error", code: "STALE_SESSION",
      error: "stale session", retryable: false,
    })),
  }),
};
const cfg3 = {
  ...cfg,
  paths: { ...cfg.paths, outbox: outbox3, syncTracking: tracking3Path },
};
const push3 = await push(cfg3, fakeClient3);
await recordResults(cfg3, push3.results);
const outbox3After = JSON.parse(await readFile(outbox3, "utf8"));
const tracking3After = JSON.parse(await readFile(tracking3Path, "utf8"));

check("verdicts: STALE_SESSION sale stays queued (not failed); ALREADY_CLOSED close resolves", () => {
  const kinds = outbox3After.ops.map((q) => q.op.kind);
  assert.deepEqual(kinds.sort(), ["offline_sale", "offline_sale"]);
  assert.ok(outbox3After.ops.every((q) => q.failed === false));
  assert.ok(outbox3After.ops.every((q) => /STALE_SESSION/.test(q.lastError)));
  assert.equal(push3.failed, 0);
  assert.equal(tracking3After.sessions[S1].closeLanded, true);
});

// --- adoption heal: tracked wrong-day session, NO new orders ---
check("bridge: tracked wrong-day session re-offers even with no orders to build", () => {
  const rows = baseRows();
  const first = buildOpsFromRows(rows, ctx());
  const tracking = {
    orders: { [ORDER_ID]: { ...first.trackingPatch.orders[ORDER_ID], serverOrderId: "srv-1" } },
    sessions: {
      [SESSION_ID]: {
        ...first.trackingPatch.sessions[SESSION_ID],
        serverSessionId: "srv-adopted", serverSessionDay: "2026-11-27",
      },
    },
  };
  // Order unchanged (already pushed) -> no sale built; the open
  // must STILL re-offer so the already-queued sale can follow.
  // The wrong-day adopted session is also closed first (Dec 1
  // 2026 unstick), so the re-offer can land on its own day.
  const again = buildOpsFromRows(rows, { ...ctx(), tracking });
  assert.equal(again.ops.length, 2);
  assert.equal(again.ops[0].kind, "session_close");
  assert.equal(again.ops[0].sessionId, "srv-adopted");
  assert.equal(again.ops[1].kind, "session_open");
  assert.equal(again.ops[1].clientRef, first.ops[0].clientRef);
});

// --- engine: baked adopted id normalized to the fresh session ---
const tmp4 = await mkdtemp(path.join(os.tmpdir(), "kkr-bridge-test4-"));
const outbox4 = path.join(tmp4, "outbox.json");
const tracking4Path = path.join(tmp4, "tracking.json");
const healBuilt = buildOpsFromRows(baseRows(), ctx());
const healOpen = healBuilt.ops.find((o) => o.kind === "session_open");
const healSale = {
  ...healBuilt.ops.find((o) => o.kind === "offline_sale"),
  tillSessionId: "srv-adopted", // baked by an earlier run (adoption)
};
await writeOutbox(outbox4, {
  ops: [
    { op: healOpen, attempts: 0, lastError: null, failed: false },
    { op: healSale, attempts: 2, lastError: "STALE_SESSION", failed: false },
  ],
  lastSyncAt: null,
});
await writeTracking(tracking4Path, {
  orders: healBuilt.trackingPatch.orders,
  sessions: {
    [SESSION_ID]: {
      ...healBuilt.trackingPatch.sessions[SESSION_ID],
      serverSessionId: "srv-adopted", serverSessionDay: "2026-11-27",
    },
  },
});
const healSeen = { sales: [] };
const fakeClient4 = {
  pushSessionOps: async (ops) => ({
    results: ops.map((op) => ({
      clientRef: op.clientRef, status: "created",
      sessionId: "srv-fresh", sessionTradingDay: "2026-11-28",
    })),
  }),
  pushSales: async (ops) => {
    healSeen.sales.push(...ops);
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created", orderId: "srv-o", orderNumber: 9,
      })),
    };
  },
};
const cfg4 = {
  ...cfg,
  paths: { ...cfg.paths, outbox: outbox4, syncTracking: tracking4Path },
};
const push4 = await push(cfg4, fakeClient4);

check("engine: sale baked with adopted id follows the fresh session and lands", () => {
  assert.equal(healSeen.sales.length, 1);
  assert.equal(healSeen.sales[0].tillSessionId, "srv-fresh");
  assert.equal(push4.kept, 0);
  assert.equal(push4.failed, 0);
});

// --- Dec 1 2026: held sales surface in the push result ---
check("engine: STALE_SESSION sales count as held with a reason", () => {
  assert.equal(push3.held, 2);
  assert.match(push3.heldReason ?? "", /STALE_SESSION/);
  assert.equal(push4.held, 0);
  assert.equal(push4.heldReason, null);
});

// --- Dec 1 2026: incremental fetch plan ---
check("fetch plan: paid tracked orders excluded; open/held rechecked; pending + watermark carried", () => {
  const paidId = "11111111-0000-4000-8000-000000000201";
  const openId = "22222222-0000-4000-8000-000000000202";
  const heldId = "33333333-0000-4000-8000-000000000203";
  const pendingId = "44444444-0000-4000-8000-000000000204";
  const sessAttention = "55555555-0000-4000-8000-000000000205";
  const sessDone = "66666666-0000-4000-8000-000000000206";
  const plan = bridgeFetchPlan({
    orders: {
      [paidId]: { pushedStatus: "paid" },
      [openId]: { pushedStatus: "open" },
      [heldId]: { pushedStatus: "held" },
    },
    sessions: {
      [sessAttention]: { serverSessionId: "srv-1", closeLanded: false },
      [sessDone]: { serverSessionId: "srv-2", closeLanded: true },
    },
    meta: {
      orderWatermark: { updatedAt: "2026-11-30T10:00:00.000Z", id: paidId },
      pendingOrderIds: [pendingId, "not-a-uuid"],
    },
  });
  assert.deepEqual(plan.watermark, { updatedAt: "2026-11-30T10:00:00.000Z", id: paidId });
  assert.deepEqual(plan.pendingOrderIds, [pendingId]);
  assert.deepEqual(plan.recheckOrderIds.sort(), [openId, heldId].sort());
  assert.deepEqual(plan.sessionIds, [sessAttention]);
  // No meta -> first run reads everything (watermark null).
  const fresh = bridgeFetchPlan({ orders: {}, sessions: {} });
  assert.equal(fresh.watermark, null);
  assert.deepEqual(fresh.pendingOrderIds, []);
});

// --- Dec 1 2026: adopted close emitted once, suppressed after landing ---
check("bridge: adopted close suppressed once landed; re-offer still fires", () => {
  const rows = baseRows();
  const first = buildOpsFromRows(rows, ctx());
  const tracking = {
    orders: {},
    sessions: {
      [SESSION_ID]: {
        ...first.trackingPatch.sessions[SESSION_ID],
        serverSessionId: "srv-adopted", serverSessionDay: "2026-11-27",
        adoptedCloseFor: "srv-adopted", adoptedCloseLanded: true,
      },
    },
  };
  const again = buildOpsFromRows(rows, { ...ctx(), tracking });
  assert.equal(again.ops.filter((o) => o.kind === "session_close").length, 0);
  assert.equal(again.ops.filter((o) => o.kind === "session_open").length, 1);
});

// --- Dec 1 2026: engine drains adopted close BEFORE the open ---
const tmp5 = await mkdtemp(path.join(os.tmpdir(), "kkr-bridge-test5-"));
const outbox5 = path.join(tmp5, "outbox.json");
const tracking5Path = path.join(tmp5, "tracking.json");
const unstickRows = baseRows();
const unstickFirst = buildOpsFromRows(unstickRows, ctx());
const unstickTracking = {
  orders: {},
  sessions: {
    [SESSION_ID]: {
      ...unstickFirst.trackingPatch.sessions[SESSION_ID],
      serverSessionId: "srv-adopted", serverSessionDay: "2026-11-27",
    },
  },
};
const unstickBuilt = buildOpsFromRows(unstickRows, { ...ctx(), tracking: unstickTracking });
await writeOutbox(outbox5, {
  ops: unstickBuilt.ops.map((op) => ({ op, attempts: 0, lastError: null, failed: false })),
  lastSyncAt: null,
});
await writeTracking(tracking5Path, {
  orders: unstickBuilt.trackingPatch.orders,
  sessions: {
    [SESSION_ID]: {
      ...unstickTracking.sessions[SESSION_ID],
      ...unstickBuilt.trackingPatch.sessions[SESSION_ID],
    },
  },
});
const unstickLog = [];
const fakeClient5 = {
  pushSessionOps: async (ops) => {
    for (const op of ops) unstickLog.push(op.kind);
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created",
        ...(op.kind === "session_open"
          ? { sessionId: "srv-fresh", sessionTradingDay: "2026-11-28" }
          : {}),
      })),
    };
  },
  pushSales: async (ops) => {
    for (const op of ops) unstickLog.push(`sale:${op.tillSessionId}`);
    return {
      results: ops.map((op) => ({
        clientRef: op.clientRef, status: "created", orderId: "srv-o", orderNumber: 11,
      })),
    };
  },
};
const cfg5 = {
  ...cfg,
  paths: { ...cfg.paths, outbox: outbox5, syncTracking: tracking5Path },
};
const push5 = await push(cfg5, fakeClient5);
await recordResults(cfg5, push5.results);
const tracking5After = JSON.parse(await readFile(tracking5Path, "utf8"));

check("engine: adopted close lands before open; sale lands on fresh session; nothing held", () => {
  assert.deepEqual(unstickLog, ["session_close", "session_open", "sale:srv-fresh"]);
  assert.equal(push5.kept, 0);
  assert.equal(push5.held, 0);
  assert.equal(tracking5After.sessions[SESSION_ID].adoptedCloseLanded, true);
  assert.equal(tracking5After.sessions[SESSION_ID].serverSessionId, "srv-fresh");
  assert.equal(tracking5After.sessions[SESSION_ID].serverSessionDay, "2026-11-28");
});

// --- Dec 1 2026: backup only when the outbox changed ---
const tmp6 = await mkdtemp(path.join(os.tmpdir(), "kkr-bridge-test6-"));
const backups6 = path.join(tmp6, "backups");
const cfg6 = {
  keepBackups: 7,
  paths: {
    outbox: path.join(tmp6, "outbox.json"),
    localStore: path.join(tmp6, "store.json"),
    backups: backups6,
  },
  localDb: { host: "127.0.0.1", port: 5432, database: "x", user: "x", password: "" },
};
const opsA = [{ op: { clientRef: "a-1", kind: "offline_sale", finalStatus: "paid" }, attempts: 0 }];
const backup1 = await runBackup(cfg6, opsA);
const backup2 = await runBackup(cfg6, opsA);
const opsB = [...opsA, { op: { clientRef: "b-2", kind: "offline_sale", finalStatus: "paid" }, attempts: 0 }];
const backup3 = await runBackup(cfg6, opsB);
const marker6 = JSON.parse(await readFile(path.join(backups6, "backup-marker.json"), "utf8"));

check("backup: unchanged skips; changed-but-recent skips (6h gate, Dec 11 2026)", () => {
  assert.equal(backup1.skipped, undefined);
  assert.equal(backup2.skipped, true);
  assert.equal(backup2.file, backup1.file);
  // Dec 11 2026: a changed outbox no longer re-dumps every
  // busy cycle — the last dump is minutes old, so it covers
  // the disaster case and the push is the cloud copy.
  assert.equal(backup3.skipped, true);
  assert.equal(marker6.fingerprint, outboxFingerprint(opsA));
  // Attempts churn alone does not change the fingerprint.
  assert.equal(
    outboxFingerprint(opsA),
    outboxFingerprint([{ op: { ...opsA[0].op }, attempts: 9 }]),
  );
  assert.notEqual(outboxFingerprint(opsA), outboxFingerprint(opsB));
});

// --- Dec 1 2026: sync runs at below-normal priority ---
check("priority: lowerSyncPriority drops this process below normal (children inherit)", () => {
  const ok = lowerSyncPriority();
  assert.equal(typeof ok, "boolean");
  if (ok) {
    assert.equal(os.getPriority(process.pid), os.constants.priority.PRIORITY_BELOW_NORMAL);
  }
});

console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
if (fails.length) process.exit(1);
