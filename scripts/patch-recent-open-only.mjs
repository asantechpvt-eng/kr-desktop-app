// Desktop-only: the Recent strip/bar shows ONLY open orders
// (owner, Nov 30 2026 ~02:09, photo of the till strip with
// #9 OPEN mixed with #8/#7/#1/#6/#5/#4 PAID).
//
// Owner's rule, scoped exactly as he stated it:
// - The Recent strip (Classic chips row) shows ONLY open
//   orders — paid ones never appear in this strip.
// - ONLY this strip changes: the View All / Saved popup stays
//   exactly as it is (paid orders still visible there).
// - Same rule on the tablet: the waiter Recent bar shows only
//   open orders (the full My orders archive below is untouched).
// - Both Classic and Cards views.
//
// Implementation:
// 1. Classic — lib/till-classic-orders.ts
//    buildClassicOrderStripChips stops emitting the paid
//    "detail" chips (the just-paid chip + the recentRows paid
//    loop). Held / open / on-panel resume chips are untouched,
//    and the isJustPaid skip stays: a just-paid order leaves
//    the strip at once instead of lingering as OPEN until the
//    order window reloads. recentRows stays in the input type
//    (callers unchanged); Print Last reads it separately via
//    findLastPaidReceipt (untouched).
// 2. Cards — DesiTill's tabbedRecentRows memo (the shared
//    source of the in-panel Recent block + the under-panel
//    Recent list) is filtered with the existing
//    filterRecentRowsByStatus(..., "unpaid") — Pending/Held
//    only. The View All dialog has its OWN source
//    (recentAllRows / tabbedRecentAllRows) and is untouched.
// 3. Tablet — lib/waiter-logic.ts gains isOpenWaiterOrder
//    (kind !== "paid" && kind !== "closed", via the shared
//    waiterOrderState authority); WaiterApp's Recent strip
//    guards + slices on the filtered list. The strip's source
//    is todayHistory since the Dec 3 2026 day-scope change
//    (POS waiter-day-filter) — desktop strip = today + open.
//    The full My orders section below renders todayHistory
//    unfiltered by state, exactly as the web build does.
//
// Strip behaviour otherwise identical: Numpad 4/6 selection,
// ring highlight, click-to-open, empty text. No paid fallback.
//
// Usage: node scripts/patch-recent-open-only.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs LAST (after patch-classic-1280-fit).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const classicOrdersFile = join(appDir, "lib", "till-classic-orders.ts");
const desiTillFile = join(appDir, "app", "till", "DesiTill.tsx");
const waiterLogicFile = join(appDir, "lib", "waiter-logic.ts");
const waiterFile = join(appDir, "app", "waiter", "WaiterApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const MARKER = "the Recent strip shows ONLY";

// [file, find, replace, expectedCount]
const EDITS = [
  // ================= Classic: file header =================
  [
    classicOrdersFile,
    `// strip is ONE compact row above the bill grid: today's open/unpaid
// orders first (held, then open), then the most recent paid ones,
// capped at 12 chips. It reuses ONLY the till's existing data and`,
    `// strip is ONE compact row above the bill grid: today's open/unpaid
// orders (held, then open), capped at 12 chips. Desktop (owner,
// Nov 30 2026): open orders ONLY — a paid order never appears in
// the strip. It reuses ONLY the till's existing data and`,
    1,
  ],
  [
    classicOrdersFile,
    `// - paid rows come from recentRows (today's orders, newest first);
//   tapping one opens the SAME detail fetch DesiTill's recent
//   drawer uses (GET /api/till/orders/:id → OrderDetailView), with
//   the same Refund action Sales Return offers. Paid orders are
//   never edited — refund only.`,
    `// - paid rows are NOT strip chips in the desktop build (owner,
//   Nov 30 2026) — recentRows stays in the input for signature
//   compatibility and Print Last reads it separately; the paid
//   detail/refund path stays reachable via View all exactly as
//   before.`,
    1,
  ],
  // ================= Classic: composer doc =================
  [
    classicOrdersFile,
    `/** Compose the strip chips: held, then open, then the bill on
 *  screen (flagged current when it is not already listed), then
 *  the most recent paid rows — capped at CLASSIC_STRIP_CAP.`,
    `/** Compose the strip chips: held, then open, then the bill on
 *  screen (flagged current when it is not already listed) —
 *  capped at CLASSIC_STRIP_CAP. Desktop (owner, Nov 30 2026):
 *  the Recent strip shows ONLY open orders — paid rows are NOT
 *  chips here; they stay reachable via View all / Orders
 *  History exactly as before.`,
    1,
  ],
  [
    classicOrdersFile,
    ` *  until New Order cleared the panel. With justPaid set, that
 *  order is skipped as a resume chip and shown at once as a
 *  PAID detail chip (from its recent row, status overridden —
 *  the tap still fetches fresh from the server, so the detail
 *  shown is always true). Matched on number AND total, and
 *  only for a real server order number (> 0 — an offline-queued
 *  sale has no server number yet). Once the reload lands, the
 *  recent row already reads paid and the override is a no-op. */`,
    ` *  until New Order cleared the panel. With justPaid set, that
 *  order is skipped as a resume chip at once (Desktop open-only
 *  rule, Nov 30 2026: a paid order never shows in the strip —
 *  it leaves the moment it is paid). Matched on number AND
 *  total, and only for a real server order number (> 0 — an
 *  offline-queued sale has no server number yet). Once the
 *  reload lands, the order is gone from the open lists and the
 *  skip is a no-op. */`,
    1,
  ],
  // ================= Classic: destructure =================
  [
    classicOrdersFile,
    `  // (Not the just-paid order: that one is shown as PAID below.)`,
    `  // (Not the just-paid order: paid orders never show in the
  // strip — Desktop open-only rule, Nov 30 2026.)`,
    1,
  ],
  [
    classicOrdersFile,
    `  const { heldOrders, openOrders, savedOrders, recentRows } = input;`,
    `  const { heldOrders, openOrders, savedOrders } = input;`,
    1,
  ],
  // ================= Classic: drop paid detail chips =================
  [
    classicOrdersFile,
    `  // The just-paid order reads PAID at once: its recent row is
  // still the stale pending one until the reload lands, so the
  // status is overridden here — the tap fetches the order fresh
  // from the server, so nothing stale is ever shown as detail.
  if (justPaid !== null && justPaid.orderNumber > 0) {
    const paidRow = recentRows.find(
      (r) =>
        r.orderNumber === justPaid.orderNumber &&
        r.totalPaisa === justPaid.totalPaisa,
    );
    if (paidRow && !seen.has(paidRow.id)) {
      seen.add(paidRow.id);
      chips.push({
        kind: "detail",
        row: { ...paidRow, statusKind: "paid", statusLabel: "PAID" },
        place: paidRow.tableName ?? input.typeLabel(paidRow.orderType),
      });
    }
  }
  for (const r of recentRows) {
    if (chips.length >= CLASSIC_STRIP_CAP) break;
    if (r.statusKind !== "paid") continue;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    chips.push({
      kind: "detail",
      row: r,
      place: r.tableName ?? input.typeLabel(r.orderType),
    });
  }
  return chips.slice(0, CLASSIC_STRIP_CAP);`,
    `  // Desktop (owner, Nov 30 2026): the Recent strip shows ONLY
  // open orders. Paid rows are NOT chips here any more — the
  // View all / Saved popup keeps showing everything exactly as
  // before, and Print Last still reads recentRows directly.
  return chips.slice(0, CLASSIC_STRIP_CAP);`,
    1,
  ],

  // ================= Cards: tabbedRecentRows open-only =================
  [
    desiTillFile,
    `  const tabbedRecentRows = useMemo(
    () =>
      recentTab === "all"
        ? recentRows
        : recentRows.filter((r) => tabForOrderType(r.orderType) === recentTab),
    [recentRows, recentTab],
  );`,
    `  // Desktop (owner, Nov 30 2026): the Recent bar/list shows
  // ONLY open (unpaid) orders — paid orders stay in View all,
  // whose own source (recentAllRows) is untouched.
  const tabbedRecentRows = useMemo(
    () =>
      filterRecentRowsByStatus(
        recentTab === "all"
          ? recentRows
          : recentRows.filter((r) => tabForOrderType(r.orderType) === recentTab),
        "unpaid",
      ),
    [recentRows, recentTab],
  );`,
    1,
  ],

  // ================= Tablet: isOpenWaiterOrder helper =================
  [
    waiterLogicFile,
    `    default:
      return {
        kind: "not_sent",
        label: "Not sent to the kitchen yet.",
        short: "Not sent",
      };
  }
}

/** Split the waiter's own history into the My Orders columns`,
    `    default:
      return {
        kind: "not_sent",
        label: "Not sent to the kitchen yet.",
        short: "Not sent",
      };
  }
}

/** Desktop (owner, Nov 30 2026): the tablet Recent bar shows
 *  ONLY open orders — paid and closed orders stay in the full
 *  My orders archive below, untouched. Open = every state the
 *  waiter still has work in (not sent, sent, making, ready,
 *  served, bill requested, held). */
export function isOpenWaiterOrder(order: {
  status: string;
  paid_at?: string | null;
  bill_requested?: boolean | null;
  kitchen?: { state: string; acknowledged?: boolean } | null;
}): boolean {
  const kind = waiterOrderState(order).kind;
  return kind !== "paid" && kind !== "closed";
}

/** Split the waiter's own history into the My Orders columns`,
    1,
  ],

  // ================= Tablet: WaiterApp import + strip =================
  [
    waiterFile,
    `  isDeadOrderStatus,
  kitchenBadgeText,`,
    `  isDeadOrderStatus,
  isOpenWaiterOrder,
  kitchenBadgeText,`,
    1,
  ],
  [
    waiterFile,
    `          {/* Recent orders (owner order, Oct 24 2026): the waiter's
              OWN recent orders, latest first, on the tables view`,
    `          {/* Recent orders (owner order, Oct 24 2026; desktop
              open-only rule, Nov 30 2026): the waiter's OWN OPEN
              orders, latest first, on the tables view`,
    1,
  ],
  [
    waiterFile,
    `          {todayHistory.length > 0 && (`,
    `          {todayHistory.filter(isOpenWaiterOrder).length > 0 && (`,
    1,
  ],
  [
    waiterFile,
    `                {todayHistory.slice(0, 8).map((row) => {`,
    `                {todayHistory.filter(isOpenWaiterOrder).slice(0, 8).map((row) => {`,
    1,
  ],
];

let classicOrders;
try {
  classicOrders = read(classicOrdersFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${classicOrdersFile}: ${e.message}`);
  process.exit(1);
}

if (classicOrders.includes(MARKER)) {
  console.log("Recent open-only fix already present — patch skipped.");
  process.exit(0);
}

// Sequential verify-apply: every count is checked against the
// file's CURRENT state; nothing is written until every edit
// checks out — a drifted anchor aborts the whole patch.
const byFile = new Map();
const load = (f) => {
  if (!byFile.has(f)) byFile.set(f, read(f));
  return byFile.get(f);
};
for (const [file, find, replace, expected] of EDITS) {
  const src = load(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
  byFile.set(file, src.split(find).join(replace));
}
for (const [file, src] of byFile) writeFileSync(file, src);
console.log(
  "Recent open-only fix applied (Classic strip + Cards recent list + tablet waiter Recent bar show open orders only; View all / Saved popup untouched).",
);
