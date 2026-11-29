// Desktop-only waiter NO-ORDER-QUEUE patch (owner, Nov 29 2026:
// "queued wala system ni hona chaye ab" + "offline app sy queued
// wala code b khtm kr do" — the queued system must not exist any
// more; remove the queued CODE itself from the offline app).
//
// The waiter ORDER queue is removed from the desktop build's
// send path (WaiterApp sendRound):
//   1. A Send tapped while disconnected stops at the top with
//      the Connect prompt — cart + draft intact, nothing queued.
//   2. The mid-flight network-failure catch no longer enqueues
//      the order/round op (both enqueue branches deleted) —
//      Connect prompt + plain notice, cart intact. The draft's
//      permanent clientRef makes the re-send after connecting
//      exactly-once, even if the failed attempt did land.
//   3. The queued-op construction (buildWaiterOrderOp /
//      buildWaiterRoundOp + pendingOp + hub dual-path copy) is
//      deleted from the send path — the send goes straight to
//      the till PC or stops. (The order hub is not part of the
//      desktop build — no hub sidecar, pairing UI removed — so
//      the hub copy could never be delivered on desktop.)
//   4. The Connect prompt copy no longer promises an auto-send
//      from a queue: the order stays on this screen.
//
// What deliberately STAYS (not order queueing):
//   - The WaiterOutbox drain + queued strip/state: orders queued
//     by OLDER builds still land exactly once and stay visible
//     until they drain. Removing the drain would LOSE them.
//   - Amend of an already-queued (legacy) order while connected.
//   - Table-move / cancel-lines / serve-action ops (actions on
//     landed orders, not new orders).
//   - DEMAND queueing (separate system, owner rule Nov 28/29 —
//     demands save on the mobile and auto-deliver).
//   - The CASHIER till outbox (punch-never-block safety net on
//     the till PC itself — untouched).
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-waiter-no-order-queue.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const waiterFile = join(posRepo, "apps", "app", "app", "waiter", "WaiterApp.tsx");

const MARKER = "NO order queue on tablets";
const NOTICE =
  "Tab connect nahi hai — order isi screen par hai. Connect honay par Send dabayein.";

// --- 1. Top-of-send: disconnected stops here, nothing queues. ---------------

const TOP_ANCHOR = `    // Desktop (owner, Nov 29): a Send tapped while disconnected
    // shows the Connect prompt at the point of action. The send
    // itself still proceeds (queues — punch never stops).
    if (routeNow !== "server-first") setShowConnectPrompt(true);
    if (routeNow !== "server-first") {
      const blockNotice = await localBlockNotice();
      if (blockNotice) {
        // One clear voice, where the waiter is looking — the
        // same rule as the online NO_OPEN_SESSION block below.
        setError(null);
        setNotice(null);
        setSendBlock({ tableId: table.id, message: blockNotice });
        return;
      }
    }`;

const TOP_NEW = `    // Desktop (owner, Nov 29): NO order queue on tablets — the
    // queue code is removed. A Send tapped while disconnected
    // shows the Connect prompt and stops here: the order stays
    // on this screen (cart + draft intact, nothing queued) and
    // goes only once connected. The draft's permanent clientRef
    // makes the re-send exactly-once.
    if (routeNow !== "server-first") {
      setShowConnectPrompt(true);
      setError(null);
      setNotice(
        "${NOTICE}",
      );
      return;
    }`;

// --- 2. The queued-op bookkeeping declarations are gone. --------------------

const DECL_ANCHOR = `    let atTill = false;
    let pendingOp: WaiterOrderOp | WaiterRoundOp | null = null;`;

const DECL_NEW = `    // Desktop (owner, Nov 29): no queued op is built here any
    // more — the send goes straight to the till PC or stops
    // with the Connect prompt in the catch below.`;

// --- 3. Round branch: op build + hub copy deleted. --------------------------

const ROUND_ANCHOR = `        const roundOp = buildWaiterRoundOp({
          clientRef: sendRef,
          orderId: orderForRound.id,
          orderNumber: orderForRound.order_number,
          branchId,
          tableId: table.id,
          tableName: table.name,
          lines: opLines,
          billing: billingOpts(),
        });
        pendingOp = roundOp;
        // Hub-first / queue-only (Nov 21 2026): no server attempt
        // — the catch below queues this SAME op, offers it to the
        // hub, and shows the plain notice.
        if (sendRoute !== "server-first") throw new HubFirstOffline();
        if (hubReachable) atTill = await tryHubForOp(roundOp);`;

const ROUND_NEW = `        // Desktop (owner, Nov 29): no queued op, no hub copy —
        // the round goes straight to the till PC. A route that
        // is not server-first stops in the catch below with the
        // Connect prompt (cart intact, nothing queued).
        if (sendRoute !== "server-first") throw new HubFirstOffline();`;

// --- 4. Create branch: op build deleted. ------------------------------------

const CREATE_ANCHOR = `        const orderOp = buildWaiterOrderOp({
          // The draft's one permanent identity (Nov 19 2026)
          // — the same ref the online create sends, so a send
          // that did land after all replays as a duplicate.
          clientRef: createRef,
          draftIdentity: true,
          branchId,
          tableId: table.id,
          tableName: table.name,
          rounds: [opLines],
          // The same customer input as the online create — sync
          // match-or-creates a typed customer exactly like the
          // server does for the online send.
          ...customerInput,
          // Credit person (owner rule, Oct 27 2026): rides the
          // queued op so the server enforces the name+mobile
          // rule when the op syncs.
          creditPerson: newCustomerIsCredit,
          reservationId:
            seatLink && seatLink.tableId === table.id
              ? seatLink.reservationId
              : null,
          billing: billingOpts(),
        });
        pendingOp = orderOp;`;

const CREATE_NEW = `        // Desktop (owner, Nov 29): no queued op is built — the
        // create goes straight to the till PC or stops with the
        // Connect prompt in the catch below.`;

// --- 5. Catch: the whole enqueue block is deleted (splice). -----------------

const CATCH_START = `      if (isNetworkFailure(e) || isNoOpenSessionError(e)) {`;

const CATCH_END = `        } catch (qe) {
          setError(errorText(qe, "Could not queue the order"));
        }
        return;
      }`;

const CATCH_NEW = `      if (isNetworkFailure(e) || isNoOpenSessionError(e)) {
        // Desktop (owner, Nov 29): NO order queue on tablets —
        // the queue code is removed. A send that could not
        // reach the till PC stays on this screen (cart + draft
        // intact, nothing queued); the Connect prompt shows
        // and the waiter sends again once connected. The
        // draft's permanent clientRef makes the re-send
        // exactly-once even if this attempt did land (response
        // lost).
        setShowConnectPrompt(true);
        setNotice(
          "${NOTICE}",
        );
        return;
      }`;

// --- 5b. The stale queue comment above the catch. ---------------------------

const CATCH_COMMENT_ANCHOR = `      // Desktop punch never-block: NO_OPEN_SESSION queues
      // like a network failure below — the server ensures
      // an open session at sync.
      // The send never reached the server: QUEUE it instead of
      // failing the order. The same sendRef rides the queued op,
      // so a send that did land after all replays as a duplicate.`;

const CATCH_COMMENT_NEW = `      // Desktop (owner, Nov 29): the send never reached the
      // till PC — it does NOT queue (queue code removed). The
      // order stays on this screen; the waiter sends again
      // once connected, under the same permanent clientRef.`;

// --- 6. Connect prompt copy: no auto-send promise. --------------------------

const PROMPT_ANCHOR = `              Signal nahi hai — order save ho gaya hai, signal aate
              hi kitchen ko khud chala jayega. Abhi connect karne ke
              liye Connect dabayein.`;

const PROMPT_NEW = `              Signal nahi hai — order isi screen par hai, gaya
              nahi. Connect dabayein; connect honay par Send
              dabayein to order kitchen ko jayega.`;

// --- 7. Imports of the deleted builders/notice. -----------------------------

const IMPORT_OPS_ANCHOR = `  buildWaiterOrderOp,
  buildWaiterRoundOp,
`;

const IMPORT_NOTICE_ANCHOR = `  offlineSendNotice,
`;

// --- driver -----------------------------------------------------------------

function read(file) {
  try {
    // Normalize CRLF -> LF first (Windows runner / build PC clone).
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const src = read(waiterFile);
if (src === null) {
  console.error(`Cannot read WaiterApp.tsx (${waiterFile})`);
  process.exit(1);
}

if (src.includes(MARKER)) {
  console.log("WaiterApp already patched — skipped.");
  console.log("Waiter no-order-queue patch done.");
  process.exit(0);
}

// Validate every anchor BEFORE writing anything.
for (const [label, anchor] of [
  ["top-of-send", TOP_ANCHOR],
  ["declarations", DECL_ANCHOR],
  ["round op build", ROUND_ANCHOR],
  ["create op build", CREATE_ANCHOR],
  ["catch start", CATCH_START],
  ["catch end", CATCH_END],
  ["catch comment", CATCH_COMMENT_ANCHOR],
  ["connect prompt copy", PROMPT_ANCHOR],
  ["op builder imports", IMPORT_OPS_ANCHOR],
  ["offline notice import", IMPORT_NOTICE_ANCHOR],
]) {
  if (count(src, anchor) !== 1) {
    console.error(
      `WaiterApp: ${label} anchor not found exactly once — upstream changed; failing loudly.`,
    );
    process.exit(1);
  }
}
const catchStartIdx = src.indexOf(CATCH_START);
const catchEndIdx = src.indexOf(CATCH_END);
if (catchEndIdx < catchStartIdx) {
  console.error("WaiterApp: catch anchors out of order — failing loudly.");
  process.exit(1);
}

let out = src;
out = out.replace(TOP_ANCHOR, TOP_NEW);
out = out.replace(DECL_ANCHOR, DECL_NEW);
out = out.replace(ROUND_ANCHOR, ROUND_NEW);
out = out.replace(CREATE_ANCHOR, CREATE_NEW);
// Splice the catch block out (indices recomputed on the edited text).
const s2 = out.indexOf(CATCH_START);
const e2 = out.indexOf(CATCH_END);
if (s2 < 0 || e2 < s2) {
  console.error("WaiterApp: catch splice anchors lost after edits — failing loudly.");
  process.exit(1);
}
out = out.slice(0, s2) + CATCH_NEW + out.slice(e2 + CATCH_END.length);
out = out.replace(CATCH_COMMENT_ANCHOR, CATCH_COMMENT_NEW);
out = out.replace(PROMPT_ANCHOR, PROMPT_NEW);
out = out.replace(IMPORT_OPS_ANCHOR, "");
out = out.replace(IMPORT_NOTICE_ANCHOR, "");

// Post-conditions: the waiter ORDER queue code is gone from the
// send path. (Table-move / cancel / action enqueueRaw sites are
// deliberately untouched — they are not orders.)
for (const [label, needle] of [
  ["buildWaiterOrderOp call", "buildWaiterOrderOp("],
  ["buildWaiterRoundOp call", "buildWaiterRoundOp("],
  ["offlineSendNotice call", "offlineSendNotice("],
  ["pendingOp declaration", "pendingOp:"],
  ["pendingOp assignment", "pendingOp ="],
  ["pendingOp read", "pendingOp &&"],
  ["queue error copy", "Could not queue the order"],
  ["auto-send prompt copy", "signal aate"],
]) {
  if (out.includes(needle)) {
    console.error(`WaiterApp: ${label} still present after patch — failing loudly.`);
    process.exit(1);
  }
}
if (!out.includes(MARKER) || !out.includes(NOTICE)) {
  console.error("WaiterApp: new no-queue code missing after patch — failing loudly.");
  process.exit(1);
}

writeFileSync(waiterFile, out);
console.log(
  "WaiterApp: waiter order queue code removed (disconnected send = Connect prompt, cart intact).",
);
console.log("Waiter no-order-queue patch done.");
