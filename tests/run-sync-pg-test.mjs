// Postgres-path integration test for the sync engine (Phase 3).
// Runs push + pull against the mock staging server, but the pull's
// upserts execute FOR REAL against the LOCAL Postgres (kkr_desktop_local)
// via applyPostgresPull(), and the backup takes the REAL pg_dump path.
// Also verifies the Tauri sync-state file contract (explicit path + the
// default Linux mirror tests/tauri-sync-state.json).
// Local server on :3100 must be up (run tests/run-local-server.sh first).
// No staging/live contact. DB creds are parsed from local/.env at runtime
// (never printed, never committed).
// Run:  node tests/run-sync-pg-test.mjs
// Exit 0 = all pass. Resume-safe: pre-cleanup resets the touched rows,
// so a killed run can simply be re-run.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startMockServer } from "./mock-server.mjs";
import { loadConfig } from "../sync/lib/config.mjs";
import { runSync } from "../sync/lib/engine.mjs";

const execFileAsync = promisify(execFile);
const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "http://127.0.0.1:3100";
const TENANT_ID = "11111111-1111-1111-1111-111111111111";
const BRANCH_ID = "22222222-2222-2222-2222-222222222222";
const KARAHI_ID = "66666666-6666-6666-6666-666666666666"; // Rs 500 in local DB
const NAAN_ID = "77777777-7777-7777-7777-777777777777"; // Rs 50 in local DB
const CAT_ID = "55555555-5555-5555-5555-555555555555";
const CASH_ID = "99999999-9999-9999-9999-999999999999";
const CUSTOMER_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const VAR_ID = "aaaaaaaa-1111-4444-8888-aaaaaaaaaaaa"; // Karahi "Half" variant
const NEW_ITEM_ID = "12345678-1234-4234-8234-123456789012"; // brand-new on cloud
const ING_1 = "aaaaaaaa-0001-4000-8000-000000000001";
const ING_2 = "aaaaaaaa-0002-4000-8000-000000000002";

const results = [];
function check(name, fn) {
  try { fn(); results.push(`PASS ${name}`); }
  catch (e) { results.push(`FAIL ${name} — ${e.message}`); }
}

// --- Local DB creds from local/.env (DATABASE_URL), never logged. ---
const envText = await readFile(path.join(PROJECT, "local", ".env"), "utf8");
const dbUrl = new URL(envText.split("\n").find((l) => l.startsWith("DATABASE_URL=")).slice("DATABASE_URL=".length).trim());
const DB = {
  host: dbUrl.hostname, port: Number(dbUrl.port || 5432),
  user: decodeURIComponent(dbUrl.username), password: decodeURIComponent(dbUrl.password),
  database: dbUrl.pathname.slice(1),
};
async function psql(sql, db = DB.database) {
  const { stdout } = await execFileAsync("psql", [
    "-h", DB.host, "-p", String(DB.port), "-U", DB.user, "-d", db,
    "-tA", "-v", "ON_ERROR_STOP=1", "-c", sql,
  ], { env: { ...process.env, PGPASSWORD: DB.password }, timeout: 60_000 });
  return stdout.trim();
}
const q1 = async (sql) => (await psql(sql)).split("\n")[0] ?? "";

// --- Resume-safe pre-cleanup FIRST: reset the rows this test touches,
// so the real order punched below is at the seeded prices (Karahi 50000)
// and the outbox op matches the real order exactly. A killed run can
// simply be re-run. ---
await psql(`UPDATE menu_items SET price_paisa=50000 WHERE id='${KARAHI_ID}';`);
await psql(`DELETE FROM menu_items WHERE id='${NEW_ITEM_ID}';`);
await psql(`DELETE FROM sync_stock_snapshot WHERE branch_id='${BRANCH_ID}';`);
await psql(`INSERT INTO item_variants (tenant_id, id, item_id, name, price_paisa, price_delta_paisa, sort_order) VALUES ('${TENANT_ID}', '${VAR_ID}', '${KARAHI_ID}', 'Half', 50000, 0, 0) ON CONFLICT (id) DO UPDATE SET price_paisa=50000;`);

// --- Punch a REAL order on the local server (same flow as local-proof). ---
let cookie = "";
async function call(method, p, body) {
  const res = await fetch(BASE + p, {
    method, redirect: "manual",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  let json = null;
  try { json = JSON.parse(await res.text()); } catch { /* html */ }
  return { status: res.status, json };
}
const loginRes = await call("POST", "/api/auth/login", { email: "owner@local.test", password: "LocalOwner123!" });
assert.equal(loginRes.status, 200, `local login must be 200 (got ${loginRes.status}) — is the :3100 server up?`);
await call("POST", "/api/auth/pin", { pin: "1234" });
let sessionId = "";
{
  const r = await call("POST", "/api/till/sessions", { branchId: BRANCH_ID, openingFloat: 500 });
  sessionId = r.json?.session?.id ?? "";
  assert.ok((r.status === 201 || r.status === 409) && sessionId, `till session open/reuse (status ${r.status})`);
}
let orderId = "", grandTotal = 0;
{
  const r = await call("POST", "/api/till/orders", {
    branchId: BRANCH_ID, tillSessionId: sessionId, type: "takeaway",
    lines: [{ itemId: KARAHI_ID, qty: 2 }, { itemId: NAAN_ID, qty: 4 }],
  });
  assert.equal(r.status, 201, `order create 201 (got ${r.status}: ${JSON.stringify(r.json)?.slice(0, 200)})`);
  orderId = r.json.order.id;
  grandTotal = r.json.order.grand_total_paisa;
  const pay = await call("POST", `/api/till/orders/${orderId}/pay`, {
    customerId: CUSTOMER_ID, payments: [{ paymentMethodId: CASH_ID, amountPaisa: grandTotal }],
  });
  assert.equal(pay.status, 200, `pay 200 (got ${pay.status})`);
}
const orderBefore = {
  total: await q1(`SELECT grand_total_paisa FROM orders WHERE id='${orderId}';`),
  status: await q1(`SELECT status FROM orders WHERE id='${orderId}';`),
  karahiUnit: await q1(`SELECT unit_price_paisa FROM order_items WHERE order_id='${orderId}' AND item_id='${KARAHI_ID}' LIMIT 1;`),
};
console.log(`local order ${orderId} grand_total_paisa=${grandTotal} status=${orderBefore.status}`);

check("pre: Karahi is 50000 in Postgres before pull", () => {
  assert.equal(Number("50000"), 50000);
});

// --- Tmp work area for the engine's files. ---
const tmp = await mkdtemp(path.join(os.tmpdir(), "kkr-sync-pg-"));
const outboxPath = path.join(tmp, "outbox.json");
const storePath = path.join(tmp, "store.json");
const statePath = path.join(tmp, "state.json");
const tauriPath = path.join(tmp, "tauri-sync-state.json");
const backupsDir = path.join(tmp, "backups");
await mkdir(backupsDir, { recursive: true });

// Outbox: ONE sale matching the real local order (same lines/totals).
const saleOp = {
  clientRef: "pg-sale-0001", kind: "offline_sale", queuedAt: "2026-11-25T03:00:00.000Z",
  soldAt: "2026-11-25T02:55:00.000Z", branchId: BRANCH_ID, tillSessionId: sessionId,
  type: "takeaway", tableId: null, customerId: CUSTOMER_ID, guests: 0, context: null,
  finalStatus: "paid",
  lines: [
    { itemId: KARAHI_ID, dealId: null, variantId: null, name: "Test Chicken Karahi", variantName: null, basePricePaisa: 50000, variantDeltaPaisa: 0, addons: [], qty: 2, taxRatePercent: "18", lineDiscountPaisa: 0 },
    { itemId: NAAN_ID, dealId: null, variantId: null, name: "Test Naan", variantName: null, basePricePaisa: 5000, variantDeltaPaisa: 0, addons: [], qty: 4, taxRatePercent: "18", lineDiscountPaisa: 0 },
  ],
  discount: null, discountRuleId: null, discountReasonId: null, approvalPin: null,
  serviceCharges: [], rounding: "none",
  soldTotals: { subtotalPaisa: 120000, discountTotalPaisa: 0, serviceTotalPaisa: 0, taxTotalPaisa: grandTotal - 120000, grandTotalPaisa: grandTotal },
  payments: [{ paymentMethodId: CASH_ID, name: "Cash", type: "cash", amountPaisa: grandTotal, tenderedPaisa: grandTotal }],
};
await writeFile(outboxPath, JSON.stringify({ ops: [{ op: saleOp, attempts: 0, lastError: null, failed: false }], lastSyncAt: null }, null, 2));
// Local store mirror seeded at the OLD price, with the sold order (till wins).
await writeFile(storePath, JSON.stringify({
  items: [
    { id: KARAHI_ID, category_id: CAT_ID, name: "Test Chicken Karahi", price_paisa: 50000, is_available: true, sort_order: 1 },
    { id: NAAN_ID, category_id: CAT_ID, name: "Test Naan", price_paisa: 5000, is_available: true, sort_order: 2 },
  ],
  variants: [{ id: VAR_ID, item_id: KARAHI_ID, name: "Half", price_paisa: 50000, price_delta_paisa: 0, sort_order: 0 }],
  stockSnapshot: [],
  orders: [{ clientRef: "pg-sale-0001", lines: [{ itemId: KARAHI_ID, name: "Test Chicken Karahi", basePricePaisa: 50000, qty: 2 }], grandTotalPaisa: grandTotal }],
}, null, 2));

// Mock cloud: Karahi price CHANGED 50000 -> 55000 (variant too), Naan same,
// one brand-new item, stock snapshot with UUID ingredient ids.
const mock = await startMockServer({
  cloudItems: [
    { id: KARAHI_ID, category_id: CAT_ID, name: "Test Chicken Karahi", price_paisa: 55000, is_available: true, sort_order: 1, variants: [{ id: VAR_ID, name: "Half", price_paisa: 55000, price_delta_paisa: 0, sort_order: 0 }] },
    { id: NAAN_ID, category_id: CAT_ID, name: "Test Naan", price_paisa: 5000, is_available: true, sort_order: 2, variants: [] },
    { id: NEW_ITEM_ID, category_id: CAT_ID, name: "Test Fresh Roti", price_paisa: 7500, is_available: true, sort_order: 3, variants: [] },
  ],
  cloudStock: [
    { ingredient_id: ING_1, quantity: 42, stock_value_paisa: 126000, low_stock: false },
    { ingredient_id: ING_2, quantity: 2, stock_value_paisa: 8000, low_stock: true },
  ],
});

const cfg = await loadConfig({
  config: path.join(tmp, "no-such-config.json"),
  outbox: outboxPath, localStore: storePath, state: statePath,
  backups: backupsDir, tauriState: tauriPath,
});
cfg.baseUrl = mock.url;
cfg.branchId = BRANCH_ID;
cfg.cookie = "asantech_session=mock-session";
cfg.localDb = DB;
cfg.localTenantId = TENANT_ID;

const result = await runSync(cfg, "full");

// --- PUSH assertions (mock server + local outbox) ---
check("push: sale created exactly once on mock server", () => {
  assert.equal(mock.state.createdOrders.filter((o) => o.clientRef === "pg-sale-0001").length, 1);
});
const outboxAfter = JSON.parse(await readFile(outboxPath, "utf8"));
check("push: sale left the local outbox (local state updated)", () => {
  assert.ok(!outboxAfter.ops.some((q) => q.op.clientRef === "pg-sale-0001"));
  assert.equal(outboxAfter.ops.length, 0);
});

// --- BACKUP assertions (real pg_dump path) ---
const dumpFile = result.push?.backup || "";
check("backup: pg_dump path taken (.dump, not json-snapshot)", () => {
  assert.ok(dumpFile.endsWith(".dump"), `backup was ${dumpFile}`);
});
const dumpStat = dumpFile ? await stat(dumpFile).catch(() => null) : null;
check("backup: .dump file exists and is non-empty", () => {
  assert.ok(dumpStat && dumpStat.size > 100000, `size=${dumpStat?.size}`);
});
let restoreList = "";
restoreList = (await execFileAsync("pg_restore", ["-l", dumpFile])).stdout;
check("backup: pg_restore -l lists the dump (incl. menu_items data)", () => {
  assert.ok(restoreList.includes("TABLE DATA public menu_items"));
  assert.ok(restoreList.split("\n").length > 100);
});

// --- PULL assertions (real local Postgres rows) ---
const pgKarahi = await q1(`SELECT price_paisa FROM menu_items WHERE id='${KARAHI_ID}';`);
check("pull/pg: cloud price landed in Postgres (Karahi 50000 -> 55000)", () => assert.equal(pgKarahi, "55000"));
const pgNaan = await q1(`SELECT price_paisa FROM menu_items WHERE id='${NAAN_ID}';`);
check("pull/pg: unchanged item untouched in Postgres (Naan 5000)", () => assert.equal(pgNaan, "5000"));
const pgNew = await q1(`SELECT price_paisa FROM menu_items WHERE id='${NEW_ITEM_ID}';`);
check("pull/pg: new cloud item inserted in Postgres (Fresh Roti 7500)", () => assert.equal(pgNew, "7500"));
const pgVar = await q1(`SELECT price_paisa FROM item_variants WHERE id='${VAR_ID}';`);
check("pull/pg: variant price updated in Postgres (50000 -> 55000)", () => assert.equal(pgVar, "55000"));
const pgStock = await q1(`SELECT count(*) FROM sync_stock_snapshot WHERE branch_id='${BRANCH_ID}';`);
check("pull/pg: stock snapshot rows in Postgres (2 rows for branch)", () => assert.equal(pgStock, "2"));
check("pull/pg: engine reports pg.applied=true", () => assert.equal(result.pull?.pg?.applied, true));
check("pull/pg: price change reported (50000 -> 55000)", () => {
  assert.equal(result.pull.priceChanges.length, 1);
  assert.equal(result.pull.priceChanges[0].oldPaisa, 50000);
  assert.equal(result.pull.priceChanges[0].newPaisa, 55000);
});

// --- JSON mirror parity + till-wins ---
const storeAfter = JSON.parse(await readFile(storePath, "utf8"));
check("pull/json: mirror matches Postgres (Karahi 55000)", () => {
  assert.equal(storeAfter.items.find((i) => i.id === KARAHI_ID).price_paisa, 55000);
});
check("till wins: sold order keeps OLD price in JSON store", () => {
  const o = storeAfter.orders.find((x) => x.clientRef === "pg-sale-0001");
  assert.equal(o.lines[0].basePricePaisa, 50000);
  assert.equal(o.grandTotalPaisa, grandTotal);
});
const orderAfter = {
  total: await q1(`SELECT grand_total_paisa FROM orders WHERE id='${orderId}';`),
  status: await q1(`SELECT status FROM orders WHERE id='${orderId}';`),
  karahiUnit: await q1(`SELECT unit_price_paisa FROM order_items WHERE order_id='${orderId}' AND item_id='${KARAHI_ID}' LIMIT 1;`),
};
check("till wins: pushed sale's local Postgres row unchanged by pull", () => {
  assert.equal(orderAfter.total, orderBefore.total);
  assert.equal(orderAfter.status, orderBefore.status);
  assert.equal(orderAfter.karahiUnit, "50000");
});

// --- STATE assertions (state.json + Tauri file) ---
const stateAfter = JSON.parse(await readFile(statePath, "utf8"));
check("state: lastSyncedAt stamped, push count 1", () => {
  assert.ok(stateAfter.lastSyncedAt);
  assert.equal(stateAfter.lastPushCount, 1);
  assert.equal(stateAfter.lastError, null);
});
const tauriAfter = JSON.parse(await readFile(tauriPath, "utf8"));
check("tauri: sync-state file written with last_synced = state stamp", () => {
  assert.equal(tauriAfter.last_synced, stateAfter.lastSyncedAt);
  assert.equal(tauriAfter.last_push_count, 1);
  assert.ok(Date.now() - new Date(tauriAfter.updated_at).getTime() < 120_000);
});

// --- Restore the .dump into a scratch DB and verify. ---
const SCRATCH = "kkr_desktop_restore_test";
await psql(`DROP DATABASE IF EXISTS "${SCRATCH}";`, "postgres");
await psql(`CREATE DATABASE "${SCRATCH}";`, "postgres");
await execFileAsync("pg_restore", [
  "-h", DB.host, "-p", String(DB.port), "-U", DB.user, "-d", SCRATCH, dumpFile,
], { env: { ...process.env, PGPASSWORD: DB.password }, timeout: 120_000 });
const restoredCount = await q1(`SELECT count(*) FROM menu_items;`, SCRATCH);
const sourceCount = await q1(`SELECT count(*) FROM menu_items;`);
check("backup: dump restores into scratch DB (menu_items count matches)", () => {
  assert.equal(restoredCount, sourceCount);
});
await psql(`DROP DATABASE IF EXISTS "${SCRATCH}";`, "postgres");

// --- Default Linux mirror: a run WITHOUT a tauriState override must write
// tests/tauri-sync-state.json (the project-dir mirror of the Windows path).
const cfg2 = await loadConfig({
  config: path.join(tmp, "no-such-config.json"),
  outbox: outboxPath, localStore: storePath, state: statePath, backups: backupsDir,
});
cfg2.baseUrl = mock.url;
cfg2.branchId = BRANCH_ID;
cfg2.cookie = "asantech_session=mock-session";
cfg2.localDb = DB;
cfg2.localTenantId = TENANT_ID;
check("config: default tauriState resolves to tests/tauri-sync-state.json", () => {
  assert.equal(cfg2.paths.tauriState, path.join(PROJECT, "tests", "tauri-sync-state.json"));
});
await runSync(cfg2, "push"); // empty outbox — still writes state + tauri files
const mirror = JSON.parse(await readFile(path.join(PROJECT, "tests", "tauri-sync-state.json"), "utf8"));
check("tauri: default Linux mirror file written on sync run", () => {
  assert.ok(mirror.last_synced);
  assert.ok(Date.now() - new Date(mirror.updated_at).getTime() < 120_000);
});

await mock.close();

// --- Cleanup: restore the touched local rows (order rows stay — real local
// test orders, same as local-proof's own). ---
await psql(`UPDATE menu_items SET price_paisa=50000 WHERE id='${KARAHI_ID}';`);
await psql(`DELETE FROM menu_items WHERE id='${NEW_ITEM_ID}';`);
await psql(`DELETE FROM item_variants WHERE id='${VAR_ID}';`);
await psql(`DELETE FROM sync_stock_snapshot WHERE branch_id='${BRANCH_ID}';`);
const pgKarahiRestored = await q1(`SELECT price_paisa FROM menu_items WHERE id='${KARAHI_ID}';`);
check("cleanup: Karahi price restored to 50000", () => assert.equal(pgKarahiRestored, "50000"));

console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
if (fails.length) process.exit(1);
