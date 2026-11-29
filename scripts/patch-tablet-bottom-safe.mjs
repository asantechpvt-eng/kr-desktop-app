// Desktop-only: lift the tablet bottom action area clear of
// the tablet's own bottom system/gesture bar (owner, Nov 30
// 2026 ~02:13).
//
// Bug: on the tablet, the "View order" bar (fixed bottom-3,
// 12px) sits right at the screen end and the Android system
// bar covers it — the button hides under it and can't be
// tapped. Same for "Send order to kitchen": it is the last
// action in the order panel's scroll, so at the scroll end
// it rests under the tablet's bottom line.
//
// Fix (WaiterApp only; MySectionApp has no fixed bottom bars
// or Send/View-order buttons — verified; desktop till layout
// untouched):
// 1. View order bar: bottom-3 -> bottom-[calc(3rem+
//    env(safe-area-inset-bottom))] — 48px + the device inset
//    where reported, fully clear of a standard Android nav
//    bar and still in thumb reach.
// 2. Menu grid bottom padding pb-24 -> pb-36 so the last
//    menu rows still scroll clear of the lifted bar.
// 3. Order panel section: p-5 gains pb-[calc(1.25rem+
//    env(safe-area-inset-bottom)+2.5rem)] — the scroll end
//    now rests 60px+ above the panel's bottom edge, so Send
//    to Kitchen / Request bill / Print scroll fully clear of
//    the system bar in both lives of the panel (phone sheet
//    and >=641px sticky side panel). Harmless extra scroll
//    room where no system bar overlays.
//
// env() is 0 where the WebView doesn't report insets (no
// viewport-fit=cover) — the fixed rem amounts carry the fix
// there; devices that do report insets get them added.
//
// Usage: node scripts/patch-tablet-bottom-safe.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs LAST (after patch-recent-open-only).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const waiterFile = join(appDir, "app", "waiter", "WaiterApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const MARKER = "safe-area-inset-bottom";

// [file, find, replace, expectedCount]
const EDITS = [
  // ================= View order bar: lift clear =================
  [
    waiterFile,
    `        {/* Mobile order bar (design pass): on a phone (≤640px)`,
    `        {/* Mobile order bar (design pass; desktop Nov 30 2026:
            lifted clear of the tablet's own bottom system bar —
            3rem + safe-area inset, so "View order" is always
            fully visible and tappable): on a phone (≤640px)`,
    1,
  ],
  [
    waiterFile,
    `          <div className="fixed bottom-3 left-3 right-[104px] z-30 min-[641px]:hidden">`,
    `          <div className="fixed bottom-[calc(3rem+env(safe-area-inset-bottom))] left-3 right-[104px] z-30 min-[641px]:hidden">`,
    1,
  ],
  // ================= Menu grid: scroll room for lifted bar =================
  [
    waiterFile,
    `px-4 pb-24 sm:-mx-6`,
    `px-4 pb-36 sm:-mx-6`,
    1,
  ],
  // ================= Order panel: bottom scroll padding =================
  [
    waiterFile,
    `to-panel p-5 shadow-xl`,
    `to-panel p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom)+2.5rem)] shadow-xl`,
    1,
  ],
];

let waiter;
try {
  waiter = read(waiterFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${waiterFile}: ${e.message}`);
  process.exit(1);
}

if (waiter.includes(MARKER)) {
  console.log("Tablet bottom-safe fix already present — patch skipped.");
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
  "Tablet bottom-safe fix applied (View order bar lifted 3rem + safe-area inset; menu scroll room pb-36; order panel bottom padding +2.5rem + inset so Send to Kitchen scrolls clear).",
);
