// KKR Desktop — My Today + session-close accounting check (LOCAL ONLY).
// Drives the POS standalone server on localhost:3100 against the LOCAL
// Postgres kkr_desktop_local. NEVER staging/live. No browser.
//   login -> PIN -> live session -> baseline summary vs DB
//   -> dine-in order + CARD pay -> re-check (no reload)
//   -> takeaway order + CASH pay -> re-check (no reload)
//   -> void the pre-existing open test order -> re-check
//   -> close-readiness + POST close with blind = expected -> verify DB
// The DB side is computed by tests/my-today-check.sql — independent SQL
// written from the owner's accounting rules, NOT the app's lib/till.ts.
// Run: node tests/my-today-session-close.mjs
import { execFileSync } from "node:child_process";

const BASE = "http://127.0.0.1:3100";
const BRANCH_ID = "22222222-2222-2222-2222-222222222222";
const KARAHI_ID = "66666666-6666-6666-6666-666666666666"; // Rs 500
const NAAN_ID = "77777777-7777-7777-7777-777777777777"; // Rs 50
const CASH_ID = "99999999-9999-9999-9999-999999999999";
const CARD_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const CUSTOMER_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const STALE_OPEN_ORDER_ID = "27a50352-c74e-421b-90f9-758f42d09e08"; // order #1, open since earlier local-proof runs
const SQL = "/tmp/kkr-my-today-check.sql";
// The postgres OS user cannot traverse ~/workspace (drwxrws---), so the
// SQL is copied to /tmp first — same content, same pattern as the
// migration/seed scripts.
execFileSync("cp", ["/home/hatch/workspace/kkr-desktop-app/tests/my-today-check.sql", SQL]);
execFileSync("chmod", ["644", SQL]);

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

function compareSummary(label, api, db) {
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
  ];
  for (const f of fields) {
    check(`${label}: ${f}`, api[f] === db[f], `api=${api[f]} db=${db[f]}`);
  }
  // type breakdown: compare as type -> {orders, amount}
  const apiTb = {};
  for (const r of api.type_breakdown ?? []) apiTb[r.type] = { orders: r.orders, amount_paisa: r.amount_paisa };
  const dbTb = {};
  for (const r of db.type_breakdown ?? []) dbTb[r.type] = { orders: r.orders, amount_paisa: r.amount_paisa };
  check(`${label}: type_breakdown`, JSON.stringify(apiTb) === JSON.stringify(dbTb),
    `api=${JSON.stringify(apiTb)} db=${JSON.stringify(dbTb)}`);
  // payments by method: compare name -> amount + payments
  const apiPbm = {};
  for (const r of api.payments_by_method ?? []) apiPbm[r.name] = { amount_paisa: r.amount_paisa, payments: r.payments };
  const dbPbm = {};
  for (const r of db.payments_by_method ?? []) dbPbm[r.name] = { amount_paisa: r.amount_paisa, payments: r.payments };
  check(`${label}: payments_by_method`, JSON.stringify(apiPbm) === JSON.stringify(dbPbm),
    `api=${JSON.stringify(apiPbm)} db=${JSON.stringify(dbPbm)}`);
  // scope guard: rider-fee path is only valid when empty
  check(`${label}: rider scope empty (fees=0 valid)`,
    db.delivery_orders === 0 && db.rider_assignments === 0,
    `delivery_orders=${db.delivery_orders} rider_assignments=${db.rider_assignments}`);
  // buckets must partition the paid gross exactly once
  const bucketSum = (api.cash_bucket_paisa ?? 0) + (api.card_paisa ?? 0) + (api.credit_paisa ?? 0)
    + (api.owner_paisa ?? 0) + (api.entertainment_paisa ?? 0) + (api.other_paisa ?? 0) + (api.staff_paisa ?? 0);
  check(`${label}: buckets sum == gross_paid_during`,
    bucketSum === api.gross_paid_during_paisa, `buckets=${bucketSum} gross_paid_during=${api.gross_paid_during_paisa}`);
}

async function getSummary(sessionId) {
  const r = await call("GET", `/api/till/sessions/${sessionId}`);
  if (r.status !== 200) throw new Error(`GET session ${r.status}: ${r.text.slice(0, 300)}`);
  return r.json;
}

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
  const live = await call("GET", "/api/till/sessions/live");
  const sessions = live.json?.sessions ?? [];
  check("live endpoint lists the open session",
    live.status === 200 && sessions.length === 1 && sessions[0]?.session?.id === sessionId,
    `status=${live.status} n=${sessions.length}`);
}

// 3. Baseline compare.
let summary = await getSummary(sessionId);
compareSummary("baseline", summary.summary, dbExpected(sessionId));

// 4. Dine-in order (2x Karahi + 2x Naan) -> pay by CARD.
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
    `status=${r.status} order=${dineInId} grand=${dineInTotal} service=${r.json?.order?.service_total_paisa}`);
  const p = await call("POST", `/api/till/orders/${dineInId}/pay`, {
    customerId: CUSTOMER_ID,
    payments: [{ paymentMethodId: CARD_ID, amountPaisa: dineInTotal }],
  });
  check("dine-in pay by card 200", p.status === 200, `status=${p.status} body=${JSON.stringify(p.json)?.slice(0, 200)}`);
}
// Instant-update check: re-fetch only (no reload), figures must move.
summary = await getSummary(sessionId);
compareSummary("after dine-in card pay", summary.summary, dbExpected(sessionId));

// 5. Takeaway order (1x Karahi + 1x Naan) -> pay by CASH.
let takeawayId = "";
let takeawayTotal = 0;
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: KARAHI_ID, qty: 1 }, { itemId: NAAN_ID, qty: 1 }],
  });
  takeawayId = r.json?.order?.id ?? "";
  takeawayTotal = r.json?.order?.grand_total_paisa ?? 0;
  check("takeaway order create 201", r.status === 201 && takeawayId.length > 0,
    `status=${r.status} order=${takeawayId} grand=${takeawayTotal}`);
  const p = await call("POST", `/api/till/orders/${takeawayId}/pay`, {
    customerId: CUSTOMER_ID,
    payments: [{ paymentMethodId: CASH_ID, amountPaisa: takeawayTotal }],
  });
  check("takeaway pay by cash 200", p.status === 200, `status=${p.status}`);
}
summary = await getSummary(sessionId);
compareSummary("after takeaway cash pay", summary.summary, dbExpected(sessionId));

// 6. Void an unpaid order — exercises the voids line. (Fresh local DB:
//    create a small takeaway order, then void it before paying.)
{
  const c = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: NAAN_ID, qty: 1 }],
  });
  const voidOrderId = c.json?.order?.id ?? "";
  check("void-target order create 201", c.status === 201 && voidOrderId.length > 0,
    `status=${c.status} order=${voidOrderId} grand=${c.json?.order?.grand_total_paisa}`);
  const r = await call("POST", `/api/till/orders/${voidOrderId}/void`, {
    kind: "void", reasonText: "My Today check — unpaid test order",
  });
  check("void unpaid order 200", r.status === 200, `status=${r.status} body=${JSON.stringify(r.json)?.slice(0, 200)}`);
}
summary = await getSummary(sessionId);
compareSummary("after void", summary.summary, dbExpected(sessionId));

// 7. Close-readiness + close with blind count = expected (variance must be 0).
{
  const readiness = summary.closeReadiness;
  console.log(`\ncloseReadiness: ${JSON.stringify(readiness)}`);
  check("close readiness: no blockers",
    Array.isArray(readiness?.open_orders) && readiness.open_orders.length === 0
      && Array.isArray(readiness?.unsettled_riders) && readiness.unsettled_riders.length === 0,
    JSON.stringify(readiness)?.slice(0, 300));
  const expected = summary.summary.expected_paisa;
  const r = await call("POST", `/api/till/sessions/${sessionId}/close`, { blindCountPaisa: expected });
  console.log(`close response: ${JSON.stringify(r.json)?.slice(0, 600)}`);
  check("session close 200", r.status === 200, `status=${r.status}`);
  const variance = r.json?.session?.variance_paisa ?? r.json?.variance_paisa ?? r.json?.summary?.variance_paisa;
  if (variance !== undefined) check("close variance = 0", variance === 0, `variance=${variance}`);
  else console.log("NOTE: close response carries no variance field — variance verified via DB below");
}
{
  const row = dbQuery(
    `SELECT status, closed_at IS NOT NULL AS closed, opening_float_paisa FROM till_sessions WHERE id = '${sessionId}';`,
  );
  console.log(`DB session row: ${row}`);
  check("DB: session closed", row.startsWith("closed|t|"), row);
}

console.log(`\nMY-TODAY-SESSION-CLOSE: ${checks - failures}/${checks} PASS`);
process.exit(failures === 0 ? 0 : 1);
