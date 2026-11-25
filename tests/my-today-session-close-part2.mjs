// KKR Desktop — My Today + session-close accounting check, PART 2 (LOCAL ONLY).
// Drives the POS standalone server on localhost:3100 against the LOCAL
// Postgres kkr_desktop_local. NEVER staging/live. No browser.
// Covers the paths part 1 left unexercised:
//   (1) partial refund of a still-paid order (nets the cash bucket)
//   (2) full refund of a paid order (add-back branch)
//   (3) till expense + till receipt via the session-ops queue
//   (4) wasooli (khata payment linked to this session)
//   (5) delivery order + rider assign/pickup/deliver + day settle
//       (rider fees kept out of COD cash)
//   (6) credit / owner-khata / entertainment / staff-self / wallet
//       payment buckets (each exactly once, no double count)
// Method: login -> PIN -> setup seed part 2 -> open session -> one
// step at a time, re-fetching GET /api/till/sessions/[id] with NO page
// reload, comparing EVERY figure against independent SQL in
// tests/my-today-check-part2.sql (owner's rules, NOT lib/till.ts),
// then close-readiness + POST close with blind = expected -> variance 0.
// Run: node tests/my-today-session-close-part2.mjs
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const BASE = "http://127.0.0.1:3100";
const BRANCH_ID = "22222222-2222-2222-2222-222222222222";
const KARAHI_ID = "66666666-6666-6666-6666-666666666666"; // Rs 500
const NAAN_ID = "77777777-7777-7777-7777-777777777777"; // Rs 50
const CASH_ID = "99999999-9999-9999-9999-999999999999";
const CARD_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const CREDIT_ID = "b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1";
const OWNER_KHATA_METHOD_ID = "b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2";
const ENTERTAINMENT_METHOD_ID = "b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3";
const WALLET_ID = "b5b5b5b5-b5b5-b5b5-b5b5-b5b5b5b5b5b5";
const CUSTOMER_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc"; // walk-in
const OWNER_KHATA_CUSTOMER_ID = "c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1";
const ENTERTAINMENT_CUSTOMER_ID = "c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c2c2";
const RIDER_USER_ID = "e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1";
const WAITER_USER_ID = "e2e2e2e2-e2e2-e2e2-e2e2-e2e2e2e2e2e2";
const SQL = "/tmp/kkr-my-today-check-part2.sql";
const SEED2 = "/tmp/kkr-seed-local-part2.sql";
// The postgres OS user cannot traverse ~/workspace (drwxrws---), so the
// SQL files are copied to /tmp first — same pattern as part 1.
execFileSync("cp", ["/home/hatch/workspace/kkr-desktop-app/tests/my-today-check-part2.sql", SQL]);
execFileSync("chmod", ["644", SQL]);
execFileSync("cp", ["/home/hatch/workspace/kkr-desktop-app/tests/seed-local-part2.sql", SEED2]);
execFileSync("chmod", ["644", SEED2]);

let cookie = "";
let failures = 0;
let checks = 0;

function check(name, ok, detail = "") {
  checks++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (!ok) failures++;
}

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

function dbExpected(sessionId) {
  const out = execFileSync(
    "sudo",
    ["-u", "postgres", "psql", "-d", "kkr_desktop_local", "-v", `sid=${sessionId}`, "-tA", "-f", SQL],
    { encoding: "utf8" },
  ).trim();
  return JSON.parse(out);
}

function dbQuery(sql) {
  return execFileSync(
    "sudo",
    ["-u", "postgres", "psql", "-d", "kkr_desktop_local", "-tA", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

function applySeed2() {
  execFileSync(
    "sudo",
    ["-u", "postgres", "psql", "-d", "kkr_desktop_local", "-v", "ON_ERROR_STOP=1", "-f", SEED2],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function compareSummary(label, api, db, scopeExpected) {
  console.log(`\n--- ${label} ---`);
  console.log(`API summary: ${JSON.stringify(api)}`);
  console.log(`DB expected: ${JSON.stringify(db)}`);
  const fields = [
    "paid_orders", "open_orders", "held_orders", "voided_orders", "refunded_orders",
    "gross_paisa", "cash_paisa", "card_paisa", "credit_paisa", "owner_paisa",
    "entertainment_paisa", "other_paisa", "staff_paisa", "cash_bucket_paisa",
    "service_charges_paisa", "discounts_paisa", "delivery_fees_paisa",
    "voids", "voids_paisa", "refunds", "refunds_paisa",
    "gross_paid_during_paisa", "expected_paisa",
    "rider_fees_kept_paisa", "wasooli_cash_paisa",
    "till_expenses_paisa", "till_expenses_recorded_paisa",
    "till_receipts_paisa", "till_receipts_recorded_paisa",
    "card_orders", "credit_orders", "owner_orders",
    "entertainment_orders", "other_orders", "staff_orders",
  ];
  for (const f of fields) {
    check(`${label}: ${f}`, api[f] === db[f], `api=${api[f]} db=${db[f]}`);
  }
  // Map compares are ORDER-INSENSITIVE: the API and the SQL both
  // order by amount DESC, but ties (e.g. several Rs 5,900 methods)
  // break in different orders — same entries, different sequence.
  const sorted = (m) => JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]]));
  // type breakdown: compare as type -> {orders, amount}
  const apiTb = {};
  for (const r of api.type_breakdown ?? []) apiTb[r.type] = { orders: r.orders, amount_paisa: r.amount_paisa };
  const dbTb = {};
  for (const r of db.type_breakdown ?? []) dbTb[r.type] = { orders: r.orders, amount_paisa: r.amount_paisa };
  check(`${label}: type_breakdown`, sorted(apiTb) === sorted(dbTb),
    `api=${JSON.stringify(apiTb)} db=${JSON.stringify(dbTb)}`);
  // payments by method: compare name -> amount + payments
  const apiPbm = {};
  for (const r of api.payments_by_method ?? []) apiPbm[r.name] = { amount_paisa: r.amount_paisa, payments: r.payments };
  const dbPbm = {};
  for (const r of db.payments_by_method ?? []) dbPbm[r.name] = { amount_paisa: r.amount_paisa, payments: r.payments };
  check(`${label}: payments_by_method`, sorted(apiPbm) === sorted(dbPbm),
    `api=${JSON.stringify(apiPbm)} db=${JSON.stringify(dbPbm)}`);
  // credit breakdown: credit methods only (non-owner, non-entertainment)
  const apiCb = {};
  for (const r of api.credit_breakdown ?? []) apiCb[r.name] = { amount_paisa: r.amount_paisa, payments: r.payments };
  const dbCb = {};
  for (const r of db.credit_breakdown ?? []) dbCb[r.name] = { amount_paisa: r.amount_paisa, payments: r.payments };
  check(`${label}: credit_breakdown`, sorted(apiCb) === sorted(dbCb),
    `api=${JSON.stringify(apiCb)} db=${JSON.stringify(dbCb)}`);
  // rider scope: exact expectations per snapshot (no more "always empty")
  check(`${label}: rider scope`,
    db.delivery_orders === scopeExpected.delivery_orders
      && db.rider_assignments === scopeExpected.rider_assignments
      && db.delivered_assignments === scopeExpected.delivered_assignments
      && db.settlements === scopeExpected.settlements,
    `delivery=${db.delivery_orders} assignments=${db.rider_assignments} delivered=${db.delivered_assignments} settlements=${db.settlements} (expected ${JSON.stringify(scopeExpected)})`);
  // Buckets tie to gross_paid_during only WITH the refund terms:
  // partial refunds of still-paid orders net the buckets (their
  // allocations), and refunds of no-longer-paid orders add back to
  // gross_paid_during — the app's own algebra (lib/till.ts,
  // close-totals.test.ts): buckets + partialAlloc + addBack
  // == gross_paid_during. A bare buckets == gross check is WRONG
  // once a partial refund exists (run 1's real finding).
  const bucketSum = (api.cash_bucket_paisa ?? 0) + (api.card_paisa ?? 0) + (api.credit_paisa ?? 0)
    + (api.owner_paisa ?? 0) + (api.entertainment_paisa ?? 0) + (api.other_paisa ?? 0) + (api.staff_paisa ?? 0);
  // partialAlloc / addBack are DB-side derived quantities (the API
  // summary does not return them); the tie uses the DB values while
  // the buckets and gross_paid_during are the API's own figures —
  // the per-field checks above already prove api == db for those.
  const tied = bucketSum + (db.partial_alloc_total_paisa ?? 0) + (db.refunds_addback_paisa ?? 0);
  check(`${label}: buckets + partialAlloc + addBack == gross_paid_during`,
    tied === api.gross_paid_during_paisa,
    `buckets=${bucketSum} partialAlloc=${db.partial_alloc_total_paisa} addBack=${db.refunds_addback_paisa} gross_paid_during=${api.gross_paid_during_paisa}`);
}

async function getSummary(sessionId) {
  const r = await call("GET", `/api/till/sessions/${sessionId}`);
  if (r.status !== 200) throw new Error(`GET session ${r.status}: ${r.text.slice(0, 300)}`);
  return r.json;
}

async function payOrder(orderId, customerId, payments) {
  return call("POST", `/api/till/orders/${orderId}/pay`, { customerId, payments });
}

const SCOPE_EMPTY = { delivery_orders: 0, rider_assignments: 0, delivered_assignments: 0, settlements: 0 };

// 0. Part-2 master data (idempotent seed extension).
applySeed2();
check("part-2 seed applied", true);

// 1. Login + PIN.
{
  const r = await call("POST", "/api/auth/login", { email: "owner@local.test", password: "LocalOwner123!" });
  check("login ok", r.status === 200 && r.json?.ok === true, `status=${r.status}`);
  const p = await call("POST", "/api/auth/pin", { pin: "1234" });
  check("PIN ok", p.status === 200, `status=${p.status}`);
}

// 2. Open a till session (Rs 500 float). A re-run reuses the still-open
//    session (409 SESSION_ALREADY_OPEN) — the app's own behaviour.
let sessionId = "";
{
  const r = await call("POST", "/api/till/sessions", {
    branchId: BRANCH_ID,
    openingFloat: 500,
  });
  sessionId = r.json?.session?.id ?? "";
  check("till session open-or-reuse",
    (r.status === 201 || r.status === 409) && sessionId.length > 0,
    `status=${r.status} session=${sessionId}`);
}

// 3. Baseline compare.
let summary = await getSummary(sessionId);
compareSummary("baseline", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 4. Dine-in order (2x Karahi + 2x Naan) -> pay by CASH. (Partial-refund target.)
let dineInId = "";
let dineInTotal = 0;
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "dine_in",
    lines: [{ itemId: KARAHI_ID, qty: 2 }, { itemId: NAAN_ID, qty: 2 }],
  });
  dineInId = r.json?.order?.id ?? "";
  dineInTotal = r.json?.order?.grand_total_paisa ?? 0;
  check("dine-in order create 201", r.status === 201 && dineInId.length > 0,
    `status=${r.status} order=${dineInId} grand=${dineInTotal}`);
  const p = await payOrder(dineInId, CUSTOMER_ID, [{ paymentMethodId: CASH_ID, amountPaisa: dineInTotal }]);
  check("dine-in pay by cash 200", p.status === 200, `status=${p.status}`);
}
summary = await getSummary(sessionId);
compareSummary("after dine-in cash pay", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 5. Takeaway order (1x Karahi) -> pay by CREDIT on the walk-in customer. (Full-refund target.)
let creditOrderId = "";
let creditOrderTotal = 0;
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: KARAHI_ID, qty: 1 }],
  });
  creditOrderId = r.json?.order?.id ?? "";
  creditOrderTotal = r.json?.order?.grand_total_paisa ?? 0;
  check("credit order create 201", r.status === 201 && creditOrderId.length > 0,
    `status=${r.status} order=${creditOrderId} grand=${creditOrderTotal}`);
  const p = await payOrder(creditOrderId, CUSTOMER_ID, [{ paymentMethodId: CREDIT_ID, amountPaisa: creditOrderTotal }]);
  check("credit order pay by credit 200", p.status === 200, `status=${p.status} body=${JSON.stringify(p.json)?.slice(0, 200)}`);
}
summary = await getSummary(sessionId);
compareSummary("after credit pay", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 5b. Wasooli Rs 150 on the walk-in customer (owes the credit sale above).
{
  const r = await call("POST", `/api/customers/${CUSTOMER_ID}/khata`, {
    kind: "payment", amountPaisa: 15000, note: "Part-2 drive wasooli",
  });
  check("wasooli 201", r.status === 201, `status=${r.status} body=${JSON.stringify(r.json)?.slice(0, 200)}`);
  const linked = dbQuery(
    `SELECT till_session_id FROM khata_entries WHERE customer_id='${CUSTOMER_ID}' AND kind='payment' ORDER BY created_at DESC LIMIT 1;`,
  );
  console.log(`wasooli linked session: ${linked}`);
  check("wasooli linked to this session", linked === sessionId, `linked=${linked}`);
}
summary = await getSummary(sessionId);
compareSummary("after wasooli", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 6. Takeaway 1x Naan -> pay by OWNER KHATA on the reserved owner customer.
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: NAAN_ID, qty: 1 }],
  });
  const oid = r.json?.order?.id ?? "";
  const total = r.json?.order?.grand_total_paisa ?? 0;
  check("owner-khata order create 201", r.status === 201 && oid.length > 0, `status=${r.status} grand=${total}`);
  const p = await payOrder(oid, OWNER_KHATA_CUSTOMER_ID, [{ paymentMethodId: OWNER_KHATA_METHOD_ID, amountPaisa: total }]);
  check("owner-khata pay 200", p.status === 200, `status=${p.status} body=${JSON.stringify(p.json)?.slice(0, 200)}`);
}
summary = await getSummary(sessionId);
compareSummary("after owner-khata pay", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 7. Takeaway 1x Naan -> pay by ENTERTAINMENT on the reserved restaurant customer.
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: NAAN_ID, qty: 1 }],
  });
  const oid = r.json?.order?.id ?? "";
  const total = r.json?.order?.grand_total_paisa ?? 0;
  check("entertainment order create 201", r.status === 201 && oid.length > 0, `status=${r.status} grand=${total}`);
  const p = await payOrder(oid, ENTERTAINMENT_CUSTOMER_ID, [{ paymentMethodId: ENTERTAINMENT_METHOD_ID, amountPaisa: total }]);
  check("entertainment pay 200", p.status === 200, `status=${p.status} body=${JSON.stringify(p.json)?.slice(0, 200)}`);
}
summary = await getSummary(sessionId);
compareSummary("after entertainment pay", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 8. Takeaway 2x Naan -> pay by WALLET (other bucket).
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: NAAN_ID, qty: 2 }],
  });
  const oid = r.json?.order?.id ?? "";
  const total = r.json?.order?.grand_total_paisa ?? 0;
  check("wallet order create 201", r.status === 201 && oid.length > 0, `status=${r.status} grand=${total}`);
  const p = await payOrder(oid, CUSTOMER_ID, [{ paymentMethodId: WALLET_ID, amountPaisa: total }]);
  check("wallet pay 200", p.status === 200, `status=${p.status}`);
}
summary = await getSummary(sessionId);
compareSummary("after wallet pay", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 9. Staff self-order: waiter 1x Naan, created by owner for the staff
//    member (Desi picker path), then confirmed from the queue — paid
//    with the Staff Self Order tender (salary deduction).
{
  const c = await call("POST", "/api/till/self-orders", {
    branchId: BRANCH_ID, staffUserId: WAITER_USER_ID, clientRef: randomUUID(),
    lines: [{ itemId: NAAN_ID, qty: 1 }],
  });
  const selfId = c.json?.order?.id ?? "";
  const selfTotal = c.json?.order?.grand_total_paisa ?? 0;
  check("self-order create 201", c.status === 201 && selfId.length > 0,
    `status=${c.status} order=${selfId} grand=${selfTotal} body=${JSON.stringify(c.json)?.slice(0, 200)}`);
  const cf = await call("POST", `/api/till/self-orders/${selfId}/confirm`);
  check("self-order confirm 200", cf.status === 200, `status=${cf.status} body=${JSON.stringify(cf.json)?.slice(0, 200)}`);
}
summary = await getSummary(sessionId);
compareSummary("after staff self-order confirm", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 10. Partial refund: 1x Naan off the paid dine-in CASH order (wastage).
//     The order stays 'paid'; the cash bucket must net by the allocation.
let partialRefundAmount = 0;
{
  const naanLineId = dbQuery(
    `SELECT id FROM order_items WHERE order_id='${dineInId}' AND item_id='${NAAN_ID}' LIMIT 1;`,
  );
  check("dine-in naan line found", naanLineId.length > 0, `line=${naanLineId}`);
  const r = await call("POST", `/api/till/orders/${dineInId}/refund`, {
    lines: [{ order_item_id: naanLineId, qty: 1, disposition: "wastage" }],
    reasonText: "Part-2 drive — partial refund of 1 naan",
  });
  partialRefundAmount = r.json?.refundAmountPaisa ?? 0;
  console.log(`partial refund response: ${JSON.stringify(r.json)?.slice(0, 400)}`);
  check("partial refund 200", r.status === 200 && r.json?.isPartial === true,
    `status=${r.status} amount=${partialRefundAmount}`);
  const alloc = dbQuery(
    `SELECT refund_allocations FROM order_voids WHERE order_id='${dineInId}' AND kind='refund' ORDER BY created_at DESC LIMIT 1;`,
  );
  console.log(`stored refund_allocations: ${alloc}`);
  check("partial refund allocation nets cash", alloc.includes('"bucket": "cash"') || alloc.includes('"bucket":"cash"'), alloc);
}
summary = await getSummary(sessionId);
compareSummary("after partial refund", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 11. Full refund: ALL lines of the paid CREDIT order (wastage).
//     The order leaves 'paid' -> status 'refunded'; gross drops, the
//     refund adds back to gross_paid_during, credit bucket empties.
{
  const karahiLineId = dbQuery(
    `SELECT id FROM order_items WHERE order_id='${creditOrderId}' AND item_id='${KARAHI_ID}' LIMIT 1;`,
  );
  check("credit-order karahi line found", karahiLineId.length > 0, `line=${karahiLineId}`);
  const r = await call("POST", `/api/till/orders/${creditOrderId}/refund`, {
    lines: [{ order_item_id: karahiLineId, qty: 1, disposition: "wastage" }],
    reasonText: "Part-2 drive — full refund of credit order",
  });
  console.log(`full refund response: ${JSON.stringify(r.json)?.slice(0, 400)}`);
  check("full refund 200 + completing", r.status === 200 && r.json?.completing === true,
    `status=${r.status} amount=${r.json?.refundAmountPaisa}`);
  const st = dbQuery(`SELECT status FROM orders WHERE id='${creditOrderId}';`);
  check("credit order now refunded", st === "refunded", `status=${st}`);
}
summary = await getSummary(sessionId);
compareSummary("after full refund", summary.summary, dbExpected(sessionId), SCOPE_EMPTY);

// 12. Delivery order (1x Karahi + 1x Naan, Rs 100 delivery fee) -> pay
//     CASH (COD), assign rider, picked_up, delivered, settle the day.
let deliveryOrderId = "";
let deliveryTotal = 0;
let tradingDay = "";
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "delivery",
    customerId: CUSTOMER_ID,
    lines: [{ itemId: KARAHI_ID, qty: 1 }, { itemId: NAAN_ID, qty: 1 }],
    deliveryFeePaisa: 10000,
    deliveryAddress: "Test Street 1, Hasilpur",
    deliveryPhone: "03000000001",
  });
  deliveryOrderId = r.json?.order?.id ?? "";
  deliveryTotal = r.json?.order?.grand_total_paisa ?? 0;
  check("delivery order create 201", r.status === 201 && deliveryOrderId.length > 0,
    `status=${r.status} order=${deliveryOrderId} grand=${deliveryTotal} body=${JSON.stringify(r.json)?.slice(0, 200)}`);
  const p = await payOrder(deliveryOrderId, CUSTOMER_ID, [{ paymentMethodId: CASH_ID, amountPaisa: deliveryTotal }]);
  check("delivery pay by cash (COD) 200", p.status === 200, `status=${p.status}`);
  tradingDay = dbQuery(`SELECT trading_day FROM orders WHERE id='${deliveryOrderId}';`);
  check("delivery trading day read", /^\d{4}-\d{2}-\d{2}$/.test(tradingDay), `day=${tradingDay}`);
}
summary = await getSummary(sessionId);
compareSummary("after delivery COD pay", summary.summary, dbExpected(sessionId),
  { delivery_orders: 1, rider_assignments: 0, delivered_assignments: 0, settlements: 0 });

// 12b. Assign the rider, then picked_up -> delivered (owner as dispatcher).
let assignmentId = "";
{
  const a = await call("POST", `/api/till/orders/${deliveryOrderId}/rider`, { riderUserId: RIDER_USER_ID });
  check("rider assign 200", a.status === 200, `status=${a.status} body=${JSON.stringify(a.json)?.slice(0, 200)}`);
  assignmentId = dbQuery(
    `SELECT id FROM delivery_assignments WHERE order_id='${deliveryOrderId}' ORDER BY created_at DESC LIMIT 1;`,
  );
  check("assignment row found", assignmentId.length > 0, `assignment=${assignmentId}`);
}
summary = await getSummary(sessionId);
compareSummary("after rider assign", summary.summary, dbExpected(sessionId),
  { delivery_orders: 1, rider_assignments: 1, delivered_assignments: 0, settlements: 0 });
{
  const p1 = await call("POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "picked_up" });
  check("rider picked_up 200", p1.status === 200, `status=${p1.status} body=${JSON.stringify(p1.json)?.slice(0, 200)}`);
  const p2 = await call("POST", `/api/rider/assignments/${assignmentId}/transition`, { action: "delivered" });
  check("rider delivered 200", p2.status === 200, `status=${p2.status} body=${JSON.stringify(p2.json)?.slice(0, 200)}`);
}
summary = await getSummary(sessionId);
compareSummary("after rider delivered", summary.summary, dbExpected(sessionId),
  { delivery_orders: 1, rider_assignments: 1, delivered_assignments: 1, settlements: 0 });

// 12c. Settle the rider's day (fee Rs 50/order at settle time).
{
  const s = await call("POST", "/api/delivery/settlements", {
    branchId: BRANCH_ID, riderUserId: RIDER_USER_ID, tradingDay,
  });
  console.log(`settle response: ${JSON.stringify(s.json)?.slice(0, 500)}`);
  check("rider day settle 200/201", s.status === 200 || s.status === 201, `status=${s.status}`);
  const row = dbQuery(
    `SELECT delivered_count||'|'||rider_fee_paisa||'|'||fees_earned_paisa||'|'||cod_cash_paisa||'|'||status FROM rider_settlements WHERE rider_user_id='${RIDER_USER_ID}' AND trading_day='${tradingDay}';`,
  );
  console.log(`settlement row: ${row}`);
  // Settlements are DAY-scoped (computeRiderDay): every delivered
  // order of this rider + trading day counts, across sessions —
  // runs 1–3 each delivered one, so the day total grows. The
  // expected row is computed from the tables, mirroring the lib.
  const expect = dbQuery(
    `WITH d AS (
       SELECT DISTINCT a.order_id FROM delivery_assignments a JOIN orders o ON o.id = a.order_id
        WHERE a.rider_user_id = '${RIDER_USER_ID}' AND a.status = 'delivered'
          AND o.branch_id = '${BRANCH_ID}' AND o.trading_day = '${tradingDay}'::date
          AND o.status NOT IN ('voided', 'refunded', 'rejected')
     ),
     f AS (SELECT rider_fee_paisa FROM tenant_settings LIMIT 1)
     SELECT (SELECT count(*) FROM d)||'|'||(SELECT rider_fee_paisa FROM f)
       ||'|'||((SELECT count(*) FROM d) * (SELECT rider_fee_paisa FROM f))
       ||'|'||COALESCE((SELECT sum(p.amount_paisa) FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE p.order_id IN (SELECT order_id FROM d) AND p.method_type_snapshot = 'cash' AND o.status = 'paid'), 0)
       ||'|settled';`,
  );
  check("settlement figures (day-scoped)", row === expect, `row=${row} expected=${expect}`);
}
summary = await getSummary(sessionId);
compareSummary("after rider settle", summary.summary, dbExpected(sessionId),
  { delivery_orders: 1, rider_assignments: 1, delivered_assignments: 1, settlements: 1 });

// 13. Till expense Rs 200 + till receipt Rs 300 via the session-ops queue
//     (the till's own offline path) — both land 'recorded'.
let expenseId = "";
let receiptId = "";
{
  const expenseRef = randomUUID();
  const receiptRef = randomUUID();
  const r = await call("POST", "/api/till/session-ops", {
    ops: [
      {
        kind: "till_expense", clientRef: expenseRef, queuedAt: new Date().toISOString(),
        branchId: BRANCH_ID, sessionId, amountPaisa: 20000,
        paidTo: "Test Supplier", reason: "Part-2 drive — test galla",
        categoryId: null, categoryName: "Test Galla", sectionId: null, note: null,
      },
      {
        kind: "till_receipt", clientRef: receiptRef, queuedAt: new Date().toISOString(),
        branchId: BRANCH_ID, sessionId, amountPaisa: 30000,
        receivedFrom: "Owner", reason: "Part-2 drive — test receipt",
        source: "owner", vendorId: null, note: null,
      },
    ],
  });
  console.log(`session-ops response: ${JSON.stringify(r.json)?.slice(0, 400)}`);
  const results = r.json?.results ?? [];
  check("session-ops expense created", results[0]?.status === "created", JSON.stringify(results[0]));
  check("session-ops receipt created", results[1]?.status === "created", JSON.stringify(results[1]));
  expenseId = dbQuery(`SELECT id FROM till_expenses WHERE client_ref='${expenseRef}';`);
  receiptId = dbQuery(`SELECT id FROM till_receipts WHERE client_ref='${receiptRef}';`);
  const statuses = dbQuery(
    `SELECT (SELECT status FROM till_expenses WHERE id='${expenseId}')||'|'||(SELECT status FROM till_receipts WHERE id='${receiptId}');`,
  );
  check("expense + receipt landed recorded", statuses === "recorded|recorded", statuses);
}
summary = await getSummary(sessionId);
compareSummary("after expense + receipt", summary.summary, dbExpected(sessionId),
  { delivery_orders: 1, rider_assignments: 1, delivered_assignments: 1, settlements: 1 });

// 14. Close-readiness + close with blind count = expected (variance must be 0).
//     The close confirms the recorded expense/receipt (status -> 'confirmed').
{
  const readiness = summary.closeReadiness;
  console.log(`\ncloseReadiness: ${JSON.stringify(readiness)}`);
  check("close readiness: no blockers",
    Array.isArray(readiness?.open_orders) && readiness.open_orders.length === 0
      && Array.isArray(readiness?.unsettled_riders) && readiness.unsettled_riders.length === 0,
    JSON.stringify(readiness)?.slice(0, 300));
  const expected = summary.summary.expected_paisa;
  const r = await call("POST", `/api/till/sessions/${sessionId}/close`, { blindCountPaisa: expected });
  console.log(`close response: ${JSON.stringify(r.json)?.slice(0, 800)}`);
  check("session close 200", r.status === 200, `status=${r.status}`);
  const variance = r.json?.session?.variance_paisa ?? r.json?.variance_paisa ?? r.json?.summary?.variance_paisa;
  if (variance !== undefined) check("close variance = 0", variance === 0, `variance=${variance}`);
  else console.log("NOTE: close response carries no variance field — variance verified via DB below");
  const confirmed = dbQuery(
    `SELECT (SELECT status FROM till_expenses WHERE id='${expenseId}')||'|'||(SELECT status FROM till_receipts WHERE id='${receiptId}');`,
  );
  check("close confirmed expense + receipt", confirmed === "confirmed|confirmed", confirmed);
  if (r.json?.tillExpenses) {
    check("close tillExpenses confirmed sum",
      r.json.tillExpenses.confirmed_paisa === 20000, JSON.stringify(r.json.tillExpenses));
  }
  if (r.json?.tillReceipts) {
    check("close tillReceipts confirmed sum",
      r.json.tillReceipts.confirmed_paisa === 30000, JSON.stringify(r.json.tillReceipts));
  }
}
{
  const row = dbQuery(
    `SELECT status, closed_at IS NOT NULL AS closed, opening_float_paisa FROM till_sessions WHERE id = '${sessionId}';`,
  );
  console.log(`DB session row: ${row}`);
  check("DB: session closed", row.startsWith("closed|t|"), row);
  const dbVariance = dbQuery(`SELECT variance_paisa FROM till_sessions WHERE id='${sessionId}';`);
  check("DB: variance = 0", dbVariance === "0", `variance=${dbVariance}`);
}

console.log(`\nMY-TODAY-SESSION-CLOSE-PART2: ${checks - failures}/${checks} PASS`);
process.exit(failures === 0 ? 0 : 1);
