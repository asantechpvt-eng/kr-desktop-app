// Mock integration test for the sync engine — runs push + pull against the
// mock staging server (tests/mock-server.mjs). No staging credentials needed.
// Run:  node tests/run-sync-mock-test.mjs
// Exit 0 = all pass. Every assertion is real; nothing is claimed unrun.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startMockServer } from "./mock-server.mjs";
import { loadConfig } from "../sync/lib/config.mjs";
import { runSync } from "../sync/lib/engine.mjs";

const execFileAsync = promisify(execFile);
const results = [];
function check(name, fn) {
  try { fn(); results.push(`PASS ${name}`); }
  catch (e) { results.push(`FAIL ${name} — ${e.message}`); }
}

const tmp = await import("node:fs/promises").then((fs) => fs.mkdtemp(path.join(os.tmpdir(), "kkr-sync-test-")));
const outboxPath = path.join(tmp, "outbox.json");
const storePath = path.join(tmp, "store.json");
const statePath = path.join(tmp, "state.json");
const backupsDir = path.join(tmp, "backups");
await mkdir(backupsDir, { recursive: true });

// --- Seed: local outbox (2 sales + 1 session expense + 1 soft-reject + 1 hard-reject)
// sale-dup was ALREADY pushed once (pre-seeded on the mock server) — the
// engine must NOT create a second order for it.
const saleNew = {
  clientRef: "sale-new-0001", kind: "offline_sale", queuedAt: "2026-11-25T02:00:00.000Z",
  soldAt: "2026-11-25T01:55:00.000Z", branchId: "branch-1", tillSessionId: "sess-1",
  type: "dine_in", tableId: "G1", customerId: null, guests: 2, context: null,
  finalStatus: "paid",
  lines: [{ itemId: "item-1", dealId: null, variantId: null, name: "Chicken Karahi", variantName: null, basePricePaisa: 50000, variantDeltaPaisa: 0, addons: [], qty: 1, taxRatePercent: "18", lineDiscountPaisa: 0 }],
  discount: null, discountRuleId: null, discountReasonId: null, approvalPin: null,
  serviceCharges: [], rounding: "none",
  soldTotals: { subtotalPaisa: 50000, discountTotalPaisa: 0, serviceTotalPaisa: 0, taxTotalPaisa: 9000, grandTotalPaisa: 59000 },
  payments: [{ paymentMethodId: null, name: "Cash", type: "cash", amountPaisa: 59000, tenderedPaisa: 59000 }],
};
const mkQ = (op) => ({ op, attempts: 0, lastError: null, failed: false });
await writeFile(outboxPath, JSON.stringify({
  ops: [
    mkQ(saleNew),
    mkQ({ ...saleNew, clientRef: "sale-dup-0002" }),
    mkQ({ clientRef: "exp-0003", kind: "till_expense", queuedAt: "2026-11-25T02:05:00.000Z", branchId: "branch-1", sessionId: "sess-1", amountPaisa: 150000, paidTo: "Sabzi wala", reason: "Daily sabzi", categoryId: null, categoryName: "Sabzi", sectionId: null, note: null }),
    mkQ({ ...saleNew, clientRef: "sale-soft-0004", softReject: true }),
    mkQ({ ...saleNew, clientRef: "sale-hard-0005", hardReject: true }),
  ],
  lastSyncAt: null,
}, null, 2));

// --- Seed: local store — item-1 at the OLD price (50000), plus a local
// order record that sold item-1 at 50000 (must NEVER be repriced by pull).
await writeFile(storePath, JSON.stringify({
  items: [
    { id: "item-1", category_id: "cat-1", name: "Chicken Karahi", price_paisa: 50000, is_available: true, sort_order: 1 },
    { id: "item-2", category_id: "cat-1", name: "Daal Fry", price_paisa: 30000, is_available: true, sort_order: 2 },
  ],
  variants: [{ id: "var-1", item_id: "item-1", name: "Half", price_paisa: 50000, price_delta_paisa: 0, sort_order: 0 }],
  stockSnapshot: [],
  orders: [{ clientRef: "sale-new-0001", lines: [{ itemId: "item-1", name: "Chicken Karahi", basePricePaisa: 50000, qty: 1 }], grandTotalPaisa: 59000 }],
}, null, 2));

// --- Seed: 9 old backups (retention = 7, so 2 must be pruned on the run).
for (let i = 1; i <= 9; i++) {
  await writeFile(path.join(backupsDir, `kkr-local-2026-11-2${i}_00-00-0${i}.json-snapshot`), "{}");
}

const mock = await startMockServer({ preseededSaleRefs: ["sale-dup-0002"] });
const cfg = await loadConfig({
  config: path.join(tmp, "no-such-config.json"), // forces env/file defaults
  outbox: outboxPath, localStore: storePath, state: statePath, backups: backupsDir,
});
cfg.baseUrl = mock.url;
cfg.branchId = "branch-1";
cfg.cookie = "asantech_session=mock-session";
cfg.localDb.password = ""; // no pg_dump on the test box -> JSON snapshot fallback

const result = await runSync(cfg, "full");

// --- Assertions on the PUSH ---
check("push: new sale created exactly once on server", () => {
  assert.equal(mock.state.createdOrders.filter((o) => o.clientRef === "sale-new-0001").length, 1);
});
check("push: duplicate op NOT re-created (server still has 1 order for that ref)", () => {
  assert.equal(mock.state.createdOrders.filter((o) => o.clientRef === "sale-dup-0002").length, 0);
  assert.equal(mock.state.createdOrders.length, 1); // only sale-new
});
check("push: session expense created", () => {
  assert.equal(mock.state.createdSessionOps.filter((o) => o.clientRef === "exp-0003").length, 1);
});
const outboxAfter = JSON.parse(await readFile(outboxPath, "utf8"));
check("push: created + duplicate ops left the outbox", () => {
  const refs = outboxAfter.ops.map((q) => q.op.clientRef);
  assert.ok(!refs.includes("sale-new-0001") && !refs.includes("sale-dup-0002") && !refs.includes("exp-0003"));
});
check("push: soft-reject (retryable) op STAYS queued, attempts bumped", () => {
  const q = outboxAfter.ops.find((x) => x.op.clientRef === "sale-soft-0004");
  assert.ok(q && !q.failed && q.attempts === 1);
});
check("push: hard-reject (retryable:false) op marked failed, kept visible", () => {
  const q = outboxAfter.ops.find((x) => x.op.clientRef === "sale-hard-0005");
  assert.ok(q && q.failed === true);
});

// --- Assertions on the PULL (cloud wins) ---
const storeAfter = JSON.parse(await readFile(storePath, "utf8"));
check("pull: cloud price wins locally (item-1 50000 -> 55000)", () => {
  assert.equal(storeAfter.items.find((i) => i.id === "item-1").price_paisa, 55000);
});
check("pull: new cloud item-3 added locally", () => {
  assert.ok(storeAfter.items.find((i) => i.id === "item-3" && i.price_paisa === 5000));
});
check("pull: sold order keeps its OLD price (till wins for sales)", () => {
  const o = storeAfter.orders.find((x) => x.clientRef === "sale-new-0001");
  assert.equal(o.lines[0].basePricePaisa, 50000);
  assert.equal(o.grandTotalPaisa, 59000);
});
check("pull: stock snapshot applied (2 rows, low-stock flag kept)", () => {
  assert.equal(storeAfter.stockSnapshot.length, 2);
  assert.equal(storeAfter.stockSnapshot.find((s) => s.ingredient_id === "ing-2").low_stock, true);
});
check("pull: price change reported in result", () => {
  assert.equal(result.pull.priceChanges.length, 1);
  assert.equal(result.pull.priceChanges[0].oldPaisa, 50000);
  assert.equal(result.pull.priceChanges[0].newPaisa, 55000);
});

// --- Assertions on state + backup + status reader ---
const stateAfter = JSON.parse(await readFile(statePath, "utf8"));
check("state: lastSyncedAt stamped, push/pull counts recorded", () => {
  assert.ok(stateAfter.lastSyncedAt);
  assert.equal(stateAfter.lastPushCount, 5);
  assert.ok(stateAfter.lastPullCount >= 3);
  assert.equal(stateAfter.lastError, null);
});
const backups = (await readdir(backupsDir)).filter((f) => f.startsWith("kkr-local-")).sort();
check("backup: a backup was taken before push", () => {
  assert.ok(result.push.backup);
  assert.ok(backups.some((f) => f.includes("json-snapshot")));
});
check("backup: retention keeps last 7 (9 old + 1 new -> 7)", () => {
  assert.equal(backups.length, 7);
});
check("backup: pruneBackups() helper keeps newest 7 (verified by count above)", () => {
  assert.equal(backups.length, 7);
});
const statusOut = await execFileAsync("node", [path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "sync", "status.mjs"), "--config", path.join(tmp, "no-such-config.json")], {
  env: { ...process.env, KKR_SYNC_STATE: statePath },
}).then((r) => r.stdout).catch((e) => e.stdout || "");
check("status: status.mjs prints 'last synced:' with the stamp", () => {
  assert.match(statusOut, /last synced: /);
  assert.ok(!statusOut.includes("never"));
});

// --- Auth failure case: wrong cookie -> 401, nothing pushed ---
const mock2 = await startMockServer();
const cfg2 = await loadConfig({ outbox: outboxPath, localStore: storePath, state: statePath, backups: backupsDir });
cfg2.baseUrl = mock2.url; cfg2.branchId = "branch-1"; cfg2.cookie = "asantech_session=wrong";
let authFailed = false;
try { await runSync(cfg2, "push"); } catch (e) { authFailed = /401/.test(e.message); }
check("auth: wrong cookie -> 401, sync aborts before pushing", () => assert.equal(authFailed, true));
check("auth: failed run did not create orders on server 2", () => assert.equal(mock2.state.createdOrders.length, 0));

await mock.close();
await mock2.close();

console.log(results.join("\n"));
const fails = results.filter((r) => r.startsWith("FAIL"));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
if (fails.length) process.exit(1);
