// Desktop-only: Connected status truth + centered header
// popups + no "queued" wording for orders (owner, Nov 29 2026
// evening — three reports, one pass).
//
// ================= 1. CONNECTED STATUS (20:41 photo) ========
// Bug: after connecting, the waiter header still showed the
// "Connect" button even though orders flowed (order #7 sent,
// tables Occupied). Root cause: the header gate was
//   connectedNow = savedConnection &&
//     (socketStatus === "live" || hubReachable)
// - hubReachable needs a Local Hub pairing; the desktop build
//   removed Local Hub pairing, so it can NEVER light.
// - socketStatus is the RAW socket: if the realtime socket
//   does not connect (sidecar/firewall), the header says
//   disconnected forever while HTTP orders work — the exact
//   "stuck tablet" failure the app already fixed for the pill
//   (Nov 24: realtimeDisplayStatus — HTTP reachable means
//   connected). The gate never adopted that rule.
// Fix: reachability = realtimeStatus (the HTTP-truth display
// status WaiterApp already receives: socket live OR the
// server provably answered over HTTP). Saved pairing still
// gates in the tablet app (Remove -> disconnected at once,
// never login); in a plain browser there is no pairing to
// save, so the reachability PROOF gates instead — a cached
// page with the till down still never shows Connected (the
// 19:07 fake-Connected stays fixed). Signal returns ->
// realtimeStatus flips live by itself -> header flips too.
// MySectionApp keeps its /api/me probe (already HTTP truth);
// only the browser savedConnection rule is aligned.
//
// ================= 2. CENTERED POPUPS + TAP-OUTSIDE ========
// Bug (20:42 photo): the header QR popup stuck at the TOP
// and outside taps did not dismiss it, despite its own
// "Band karne ke liye kahin bhi tap karein" line. Root
// cause: the AppShell header carries backdrop-blur-xl —
// backdrop-filter creates a containing block for fixed
// descendants, so the dialogs' `fixed inset-0` anchored to
// the HEADER strip, not the viewport (dialog at top,
// backdrop only over the header). Fix: render the header
// dialogs (QR + License + Sync in DesktopCashierTools /
// DesktopTillQr) through a portal to document.body — truly
// centered, backdrop covers the screen, outside tap
// closes. The sidebar License/Sync modals (AppShell) get
// the same backdrop-dismiss rule.
//
// ================= 3. NO "QUEUED" WORDING FOR ORDERS =======
// Bug (20:44 photo): the disconnected banner said "Sales
// are queued on this device and will sync automatically..."
// Orders are NEVER queued in the offline build (owner,
// Nov 29 20:00 — no signal = no punch/no queue; Connect
// prompt instead). The banner and every other user-facing
// "queued / will sync automatically" claim about orders
// (WaiterApp legacy labels, TillApp sale/expense/receipt
// notices, AppShell shift-end lines, the shared offline
// message) now say the truth: nothing sends while
// disconnected; press Connect, then Send. Legacy drain
// machinery (ops queued by pre-2.36 builds) is untouched —
// only its display wording changes ("Queued" -> "Pending").
//
// Usage: node scripts/patch-connected-status.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.
// Runs LAST (after patch-header-tools).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const waiterFile = join(appDir, "app", "waiter", "WaiterApp.tsx");
const sectionFile = join(appDir, "app", "my-section", "MySectionApp.tsx");
const shellFile = join(appDir, "app", "components", "AppShell.tsx");
const tillFile = join(appDir, "app", "till", "TillApp.tsx");
const tillQrFile = join(appDir, "app", "till", "DesktopTillQr.tsx");
const toolsFile = join(appDir, "app", "till", "DesktopCashierTools.tsx");
const clientFile = join(appDir, "lib", "client.ts");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const MARKER = "the HTTP-truth";

// [file, find, replace, expectedCount]
const EDITS = [
  // ================= WaiterApp: savedConnection =================
  [
    waiterFile,
    `        // Desktop (owner, Nov 29 2026): Connected must reflect
        // the REAL paired state — a mere page load never fakes
        // it. No bridge (plain browser), an older app without
        // the check, or no saved pairing = NOT connected
        // (Connect button only).
        setSavedConnection(Boolean(bridge?.hasSavedConnection?.()));`,
    `        // Desktop (owner, Nov 29 2026): Connected must reflect
        // the REAL connection — a mere page load never fakes
        // it. In the tablet app the saved till pairing gates
        // it (an older app without the check counts as saved —
        // owner, Dec 3 2026: a stale APK must never strand the
        // tablet on a QR re-scan when a till IS saved).
        // In a plain browser there is no pairing to save:
        // opening the till page IS the connection, and the
        // reachability proof (realtimeStatus below) gates —
        // a cached page with the till down never shows
        // Connected.
        setSavedConnection(
          bridge
            ? typeof bridge.hasSavedConnection === "function"
              ? Boolean(bridge.hasSavedConnection())
              : true
            : true,
        );`,
    1,
  ],
  // ================= WaiterApp: connectedNow =================
  [
    waiterFile,
    `  const connectedNow =
    savedConnection && (socketStatus === "live" || hubReachable);`,
    `  // Desktop (owner, Nov 29 2026 — Connected must show when
  // the connection WORKS): reachability is the HTTP-truth
  // display status (realtimeStatus — socket live OR the
  // server provably answered over HTTP), NOT the raw socket
  // alone and NOT the Local Hub probe (no hub pairing exists
  // in the desktop build, so hubReachable could never
  // light). Orders ride HTTP: if HTTP reaches the till, the
  // app IS connected — the same rule the header pill
  // already follows.
  const connectedNow = savedConnection && realtimeStatus === "live";`,
    1,
  ],
  // ================= WaiterApp: connect prompt close =================
  [
    waiterFile,
    `  useEffect(() => {
    if (socketStatus === "live" || hubReachable) setShowConnectPrompt(false);
  }, [socketStatus, hubReachable]);`,
    `  useEffect(() => {
    if (realtimeStatus === "live" || hubReachable) setShowConnectPrompt(false);
  }, [realtimeStatus, hubReachable]);`,
    1,
  ],
  // ================= MySectionApp: savedConnection =================
  [
    sectionFile,
    `        // Desktop (owner, Nov 29 2026): Connected must reflect
        // the REAL paired state — a mere page load never fakes
        // it. No bridge (plain browser), an older app without
        // the check, or no saved pairing = NOT connected
        // (Connect button only).
        setSavedConnection(Boolean(bridge?.hasSavedConnection?.()));`,
    `        // Desktop (owner, Nov 29 2026): Connected must reflect
        // the REAL connection — a mere page load never fakes
        // it. In the tablet app the saved till pairing gates
        // it (an older app without the check counts as saved —
        // owner, Dec 3 2026: a stale APK must never strand the
        // tablet on a QR re-scan when a till IS saved).
        // In a plain browser there is no pairing to save:
        // opening the till page IS the connection, and the
        // /api/me reachability probe below gates — a cached
        // page with the till down never shows Connected.
        setSavedConnection(
          bridge
            ? typeof bridge.hasSavedConnection === "function"
              ? Boolean(bridge.hasSavedConnection())
              : true
            : true,
        );`,
    1,
  ],

  // ================= WaiterApp: "Queued" -> "Pending" wording =================
  [waiterFile, `          label: "Queued",`, `          label: "Pending",`, 1],
  [
    waiterFile,
    `    const status = queued
      ? "Queued"
      : (MY_ORDER_STATUS_LABEL[st.kind] ?? st.short);`,
    `    const status = queued
      ? "Pending"
      : (MY_ORDER_STATUS_LABEL[st.kind] ?? st.short);`,
    1,
  ],
  [
    waiterFile,
    `aria-label={\`\${serveQueued ? "Serve queued" : canServe ? "Mark served" : "Request bill"} for order #\${row.order_number}\`}`,
    `aria-label={\`\${serveQueued ? "Serve pending" : canServe ? "Mark served" : "Request bill"} for order #\${row.order_number}\`}`,
    1,
  ],
  [waiterFile, `"Serve queued ✓"`, `"Serve pending ✓"`, 2],
  [waiterFile, `? "Bill request queued"`, `? "Bill request pending"`, 1],
  [waiterFile, `? " · Queued order"`, `? " · Pending order"`, 1],
  [waiterFile, `? "Queued · " :`, `? "Pending · " :`, 1],
  [waiterFile, `<section aria-label="Queued orders"`, `<section aria-label="Pending orders"`, 1],
  [
    waiterFile,
    `setNotice("Queued order discarded — the kitchen will never see it.");`,
    `setNotice("Pending order discarded — the kitchen will never see it.");`,
    1,
  ],
  [
    waiterFile,
    `setNotice("✓ Order khaali ho gaya — queued order discard kar diya gaya.");`,
    `setNotice("✓ Order khaali ho gaya — pending order discard kar diya gaya.");`,
    1,
  ],
  [
    waiterFile,
    `"This queued order is no longer in the queue — it may have synced already. Go back to the tables to see its live state."`,
    `"This pending order is no longer pending — it may have synced already. Go back to the tables to see its live state."`,
    3,
  ],
  [
    waiterFile,
    `                Queued — will sync to the kitchen when the till connection returns`,
    `                Pending — will reach the kitchen when the till connection returns`,
    1,
  ],
  [
    waiterFile,
    `"Log out? Your unsynced orders stay on this device and will sync when you sign back in."`,
    `"Log out? Your pending orders stay on this device and will send when you sign back in."`,
    1,
  ],

  // ================= AppShell: disconnected banner =================
  [
    shellFile,
    `                    Can&rsquo;t reach the till — the POS keeps
                    working. Sales are queued on this device and will
                    sync automatically when the till connection returns.`,
    `                    Can&rsquo;t reach the till — the POS keeps working,
                    but nothing sends while disconnected. Press
                    Connect to reconnect.`,
    1,
  ],
  [
    shellFile,
    `                    Disconnected from the till — the POS keeps working. Sales
                    are queued on this device and will sync
                    automatically when the till connection returns.`,
    `                    Disconnected from the till — the POS keeps working,
                    but nothing sends while disconnected. Press
                    Connect to reconnect.`,
    1,
  ],
  // ================= AppShell: shift-end lines =================
  [
    shellFile,
    `"Disconnected from the till — showing the last loaded record. The shift end will queue and sync when the till connection returns."`,
    `"Disconnected from the till — showing the last loaded record. The shift end was not recorded — try again when the till connection returns."`,
    1,
  ],
  [
    shellFile,
    `"The record is unavailable while disconnected — the shift end will be recorded when the till connection returns."`,
    `"The record is unavailable while disconnected — the shift end was not recorded. Try again when the till connection returns."`,
    1,
  ],
  [
    shellFile,
    `                    The shift end will queue and sync when the
                    connection returns — the server still checks
                    everything is clear before it closes.`,
    `                    The shift end can&rsquo;t be recorded while
                    disconnected — connect to the till and tap End
                    shift again. The server still checks everything
                    is clear before it closes.`,
    1,
  ],
  // ================= AppShell: sidebar modals backdrop-dismiss =================
  [
    shellFile,
    `      {showKey && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="License key"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">`,
    `      {showKey && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          onClick={() => setShowKey(false)}
          role="dialog"
          aria-modal="true"
          aria-label="License key"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >`,
    1,
  ],
  [
    shellFile,
    `      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Server Sync"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">`,
    `      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          onClick={() => setShow(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Server Sync"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >`,
    1,
  ],

  // ================= TillApp: wording =================
  [
    tillFile,
    `setError("No connection — the expense is queued on this device and will sync when the connection returns.");`,
    `setError("No connection — the expense was not recorded. Try again when the till connection returns.");`,
    1,
  ],
  [
    tillFile,
    `setError("No connection — the money is queued on this device and will sync when the connection returns.");`,
    `setError("No connection — the money was not recorded. Try again when the till connection returns.");`,
    1,
  ],
  [
    tillFile,
    `{outboxCounts.pending} sale(s) to sync · {formatPaisa(outboxCounts.grandTotalPaisa)}`,
    `{outboxCounts.pending} sale(s) pending · {formatPaisa(outboxCounts.grandTotalPaisa)}`,
    1,
  ],
  [
    tillFile,
    `{sessionCounts.pending} session item(s) to sync`,
    `{sessionCounts.pending} session item(s) pending`,
    1,
  ],
  [
    tillFile,
    `{selfOrderCounts.pending} self order(s) to sync`,
    `{selfOrderCounts.pending} self order(s) pending`,
    1,
  ],
  [
    tillFile,
    `\`Self order #\${row?.order_number ?? ""} confirmed — cleared from the queue now. The salary deduction will sync when the till connection returns.\``,
    `\`Self order #\${row?.order_number ?? ""} confirmed — cleared now. The salary deduction will be recorded when the till connection returns.\``,
    1,
  ],
  [
    tillFile,
    `yet — it will sync when the connection returns. You can&apos;t`,
    `yet — it will reach the till when the connection returns. You can&apos;t`,
    1,
  ],
  [
    tillFile,
    `Disconnected from the till — settle each day here and it will sync when the connection returns. Your PIN is checked when it syncs.`,
    `Disconnected from the till — settle each day here and it will be recorded when the till connection returns. Your PIN is checked then.`,
    1,
  ],
  [
    tillFile,
    `setNotice("This queued sale has no kitchen items — nothing to print.");`,
    `setNotice("This pending sale has no kitchen items — nothing to print.");`,
    1,
  ],
  [
    tillFile,
    `"Finish or clear the bill on the panel first — then resume the queued sale."`,
    `"Finish or clear the bill on the panel first — then resume the pending sale."`,
    1,
  ],
  [
    tillFile,
    `setNotice("That queued sale belongs to another branch — switch branch to work on it.");`,
    `setNotice("That pending sale belongs to another branch — switch branch to work on it.");`,
    1,
  ],
  [
    tillFile,
    `"Could not identify you offline — reconnect and try again. The confirm was not queued."`,
    `"Could not identify you offline — reconnect and try again. The confirm was not recorded."`,
    1,
  ],
  [
    tillFile,
    `setNotice("The payment could not be queued — try again.");`,
    `setNotice("The payment could not be recorded — try again.");`,
    1,
  ],
  [
    tillFile,
    `setNotice("Queued close cancelled — the session is open again. Close it again when the hisab is ready.");`,
    `setNotice("Pending close cancelled — the session is open again. Close it again when the hisab is ready.");`,
    1,
  ],
  [
    tillFile,
    `"Queued sale ab queue mein nahi hai — sync ho gaya hoga. Dobara try karein."`,
    `"Ye sale ab pending nahi hai — sync ho gaya hoga. Dobara try karein."`,
    1,
  ],
  [
    tillFile,
    `" · queued on this device — syncs when the till connection returns"`,
    `" · pending on this device — sends when the till connection returns"`,
    2,
  ],
  [
    tillFile,
    `\`\${queuedTotal} item(s) are still queued for sync — reconnect and sync before closing the session.\``,
    `\`\${queuedTotal} item(s) are still pending — reconnect before closing the session.\``,
    1,
  ],
  [
    tillFile,
    `\` Jo \${queuedTotal} item(s) queue mein the, wo naye session mein khud land ho jayenge jo aap ab kholenge.\``,
    `\` Jo \${queuedTotal} item(s) pending the, wo naye session mein khud land ho jayenge jo aap ab kholenge.\``,
    1,
  ],
  [
    tillFile,
    `\`Delete queued — order L-\${target.id.slice("local:".length, "local:".length + 6).toUpperCase()} cleared from the till now; it will be voided on the till when it reaches the server.\``,
    `\`Delete pending — order L-\${target.id.slice("local:".length, "local:".length + 6).toUpperCase()} cleared from the till now; it will be voided on the till when it reaches the server.\``,
    1,
  ],

  // ================= lib/client: shared offline message =================
  [
    clientFile,
    `export const QUEUED_OFFLINE_MESSAGE =
  "Saved on this device — it will send when the connection returns. See the waiting list above.";`,
    `export const QUEUED_OFFLINE_MESSAGE =
  "No connection — it was not saved. Try again when connected.";`,
    1,
  ],

  // ================= DesktopTillQr: portal =================
  [
    tillQrFile,
    `import { useEffect, useState } from "react";`,
    `import { useEffect, useState } from "react";
import { createPortal } from "react-dom";`,
    1,
  ],
  [
    tillQrFile,
    `      {big && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setBig(false)}
          role="dialog"
          aria-label="Tablet Connect QR"
        >`,
    `      {big &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => setBig(false)}
            role="dialog"
            aria-label="Tablet Connect QR"
          >`,
    1,
  ],
  [
    tillQrFile,
    `            <p className="mt-1 text-xs text-muted">Band karne ke liye kahin bhi tap karein</p>
          </div>
        </div>
      )}`,
    `            <p className="mt-1 text-xs text-muted">Band karne ke liye kahin bhi tap karein</p>
            </div>
          </div>,
          document.body,
        )}`,
    1,
  ],

  // ================= DesktopCashierTools: portals + backdrop =================
  [
    toolsFile,
    `import { useEffect, useState } from "react";`,
    `import { useEffect, useState } from "react";
import { createPortal } from "react-dom";`,
    1,
  ],
  [
    toolsFile,
    `      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="License key"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">`,
    `      {show &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
            onClick={() => setShow(false)}
            role="dialog"
            aria-modal="true"
            aria-label="License key"
          >
            <div
              className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >`,
    1,
  ],
  [
    toolsFile,
    `                Close
              </button>
            </div>
          </div>
        </div>
      )}`,
    `                Close
              </button>
            </div>
            </div>
          </div>,
          document.body,
        )}`,
    1,
  ],
  [
    toolsFile,
    `      {show && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Server Sync"
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">`,
    `      {show &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4"
            onClick={() => setShow(false)}
            role="dialog"
            aria-modal="true"
            aria-label="Server Sync"
          >
            <div
              className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >`,
    1,
  ],
  [
    toolsFile,
    `              Close
            </button>
          </div>
        </div>
      )}`,
    `              Close
            </button>
            </div>
          </div>,
          document.body,
        )}`,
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
  console.log("Connected-status fix already present — patch skipped.");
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
  "Connected-status fix applied (HTTP-truth Connected gate; centered portal popups with tap-outside close; no queued wording for orders).",
);
