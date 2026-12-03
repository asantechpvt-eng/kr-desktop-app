// Desktop-only REMOVE THE QUEUED SYSTEM patch (owner, Nov 29
// 2026 ~18:49 PKT: "queued wala system ni krna yrr ham ny
// bilkul b desktop app or tab app android app m" — NO queued
// system at all in the offline apps).
//
// End state in the offline build:
//   - Orders/sales punch DIRECTLY to the local server (same PC
//     on the till; till PC over LAN for tablets). Where a
//     momentary local-server hiccup/restart needs resilience,
//     the punch retries IN MEMORY until the server answers —
//     no persistent stored queue, no visible queued state, no
//     "QUEUED TO SYNC" UI anywhere. The cashier never sees a
//     block, popup, or queued indicator; the punch completes.
//   - The hard clientRef identity dedupe stays (it is identity,
//     not a queue) — every retry is exactly-once.
//   - Waiter actions (table move / cancel lines / serve /
//     bill request) land directly or show the Connect prompt;
//     nothing is stored.
//   - Session ops (close, float correction, till expense /
//     receipt, rider settle, khata entry, void, refund) land
//     directly with the same in-memory retry.
//   - The generic api() auto-queue is OFF.
//   - Queued UI removed: till OfflineStatusBar strips, the
//     shell PendingRequestsStrip, QUEUED chips/labels, slip
//     status labels ("QUEUED TO SYNC" / "Net aate hi jayega"
//     -> plain status words; slip layout untouched).
//
// What deliberately STAYS (named for the owner):
//   - The DRAINS + server landing endpoints: ops queued by
//     OLDER builds still land exactly once (invisibly — no UI).
//     Removing them would LOSE recorded sales. Nothing new can
//     enter them: every enqueue entry point is removed below.
//   - Legacy-op completion paths that only ever touch ops
//     queued by older builds (resume/amend a resumed sale,
//     fold an edit into a pending legacy op, discard).
//   - Cached READS (menu/tables/order detail) while the local
//     server restarts — reads are not a queue.
//
// Owner addenda (Nov 29 2026, evening — sections 10-14 below):
//   - DEMANDS + STOCK COUNTS (section-offline outboxes): the
//     save-on-mobile + auto-send mechanism is REMOVED too
//     ("offline m kahi b saved queued wala kam krna e ni h —
//     agr ni connect ho jay e na — connect pr e jay — koi
//     queued, saved wala scene ni"). Demand flow is now the
//     owner's 18:49 spec: connected -> sends; send attempted
//     while disconnected -> "apka mobile connect ni h" popup
//     with a Connect button -> Connect reconnects at once ->
//     the demand (held in MEMORY only, form intact) sends.
//     Nothing is stored on the device; close the app and an
//     unsent demand is gone, like any unsent form. Stock
//     counts/receipts/adjustments land directly or fail with
//     a plain error (typed work stays on screen / in the
//     count draft — a form draft is not a send queue).
//     client_sent_at stays in the schema; the invisible
//     legacy drains stay (old builds' ops still land).
//   - ATTENDANCE clock-in/out queueing: REMOVED (owner, Nov
//     29 ~19:59: attendance is marked by cashier/manager
//     from their own account). Clock-in/out land directly
//     or fail plainly; the legacy clock-op drain stays
//     invisibly for ops queued by older builds.
//
// Applied ONLY to desktop builds; live is never patched.
// Must run AFTER patch-waiter-no-order-queue (waiter anchors
// are post-that-patch text).
//
// Usage: node scripts/patch-remove-queue-system.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";

function read(f) {
  try {
    return readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function applyEdits(label, src, edits) {
  for (const [name, anchor] of edits.map((e) => [e[0], e[1]])) {
    if (count(src, anchor) !== 1) {
      fail(`${label}: ${name} anchor not found exactly once — upstream changed; failing loudly.`);
    }
  }
  let out = src;
  for (const [, anchor, replacement] of edits) {
    out = out.replace(anchor, replacement);
  }
  return out;
}

function splice(label, src, startAnchor, endAnchor, replacement) {
  if (count(src, startAnchor) !== 1) {
    fail(`${label}: splice start anchor not found exactly once — failing loudly.`);
  }
  if (count(src, endAnchor) !== 1) {
    fail(`${label}: splice end anchor not found exactly once — failing loudly.`);
  }
  const s = src.indexOf(startAnchor);
  const e = src.indexOf(endAnchor);
  if (e < s) fail(`${label}: splice anchors out of order — failing loudly.`);
  return src.slice(0, s) + replacement + src.slice(e + endAnchor.length);
}

// ===========================================================================
// 1. lib/offline-requests.ts — generic api() auto-queue OFF.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "lib", "offline-requests.ts");
  const src = read(file);
  if (src === null) fail(`Cannot read offline-requests.ts (${file})`);
  if (!src.includes("writes never auto-queue")) {
    const out = applyEdits("offline-requests", src, [
      [
        "shouldAutoQueueRequest",
        `export function shouldAutoQueueRequest(method: string, url: string): boolean {
  if (
    method !== "POST" &&`,
        `export function shouldAutoQueueRequest(method: string, url: string): boolean {
  // Desktop (owner, Nov 29 2026): NO queued system in the
  // offline apps — writes never auto-queue. Punching paths
  // land directly (in-memory retry on a local-server hiccup);
  // other writes surface their error for a manual retry. The
  // gate below is kept for reference only.
  return false;
  if (
    method !== "POST" &&`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("offline-requests: generic auto-queue OFF.");
  } else {
    console.log("offline-requests already patched — skipped.");
  }
}

// ===========================================================================
// 2. TillApp.tsx — direct landing everywhere + queued UI removed.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read TillApp.tsx (${file})`);
  if (src.includes("landOpsDirect")) {
    console.log("TillApp already patched — skipped.");
  } else {
    // -- T1: direct-landing helpers (insert before applySyncedClose). --------
    src = applyEdits("TillApp", src, [
      [
        "landing helpers",
        `  /** Apply a queued session close that just synced, locally: the`,
        `  // Desktop (owner, Nov 29 2026): NO queued system in the
  // offline app — "queued wala system ni krna bilkul b". A
  // punch that used to queue now lands DIRECTLY: retry the
  // sync POST in memory until the local server answers (same
  // PC — a hiccup is seconds). No stored queue, no queued
  // state, no popup; the punch completes. Transport failures
  // retry indefinitely; a retryable server verdict (e.g. an
  // amend whose order has not landed yet) retries for ~30s;
  // a hard refusal returns at once for the caller to surface.
  // The op's clientRef makes every retry exactly-once.
  const landWithRetry = useCallback(
    async <T,>(
      send: (ops: T[]) => Promise<SyncResultItem[]>,
      ops: T[],
    ): Promise<SyncResultItem[]> => {
      let retryableTries = 0;
      for (;;) {
        let results: SyncResultItem[];
        try {
          results = await send(ops);
        } catch {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        const first = results[0];
        const retryable =
          !first || (first.status === "error" && first.retryable !== false);
        if (!retryable || retryableTries >= 15) return results;
        retryableTries += 1;
        await new Promise((r) => setTimeout(r, 2000));
      }
    },
    [],
  );
  const landOpsDirect = useCallback(
    (ops: AnyOutboxOp[]) => landWithRetry(syncTransport, ops),
    [landWithRetry, syncTransport],
  );
  const landSessionOpsDirect = useCallback(
    (ops: SessionOp[]) =>
      landWithRetry(
        sessionOpsTransport(true, true, (localId) =>
          resolveSessionId(localStorage, localId),
        ),
        ops,
      ),
    [landWithRetry],
  );
  const landSelfOpsDirect = useCallback(
    (ops: import("@/lib/self-order-offline").SelfOrderOp[]) =>
      landWithRetry(selfOrderSyncTransport, ops),
    [landWithRetry, selfOrderSyncTransport],
  );

  /** Apply a queued session close that just synced, locally: the`,
      ],
    ]);

    // Module-level copies for the till expense / receipt /
    // rider-settle components (separate components in this
    // file — the useCallback helpers above are not in their
    // scope).
    src = applyEdits("TillApp", src, [
      [
        "module landing helpers",
        `import DesktopCashierTools from "./DesktopCashierTools";`,
        `import DesktopCashierTools from "./DesktopCashierTools";

// Desktop (owner, Nov 29 2026): module-level direct landing
// for the till expense / receipt / rider-settle components —
// same in-memory retry as the till component's helpers; no
// stored queue, no queued state.
async function landWithRetryModule<T,>(
  send: (ops: T[]) => Promise<SyncResultItem[]>,
  ops: T[],
): Promise<SyncResultItem[]> {
  let retryableTries = 0;
  for (;;) {
    let results: SyncResultItem[];
    try {
      results = await send(ops);
    } catch {
      await new Promise((r) => setTimeout(r, 800));
      continue;
    }
    const first = results[0];
    const retryable =
      !first || (first.status === "error" && first.retryable !== false);
    if (!retryable || retryableTries >= 15) return results;
    retryableTries += 1;
    await new Promise((r) => setTimeout(r, 2000));
  }
}
function landSessionOpsDirectModule(ops: SessionOp[]) {
  return landWithRetryModule(
    sessionOpsTransport(true, true, (localId) =>
      resolveSessionId(localStorage, localId),
    ),
    ops,
  );
}`,
      ],
    ]);

    // -- T2: queueOfflineSale — enqueue -> direct landing. -------------------
    // Splice from the `let queued` declaration to the old
    // "if (!queued) return null;" after the enqueue branches.
    src = splice(
      "TillApp queueOfflineSale",
      src,
      `    let queued: QueuedOp | null = null;
    // A saved order's payment is a fresh op UNLESS one is already`,
      `    // enqueuePayOp can return null (the pending op vanished between
    // the find and the amend) — nothing was queued, so stop here
    // instead of touching queued.op below.
    if (!queued) return null;`,
      `    let queued: QueuedOp | null = null;
    if (opts?.amendRef && !opts?.payOrder) {
      // The progression of a RESUMED queued sale: the same op,
      // under its original clientRef, takes the panel's current
      // state (Outbox.amend) — never a second op for one sale.
      // (Legacy completion only: sales queued by older builds
      // can still be resumed and finished; nothing new queues
      // any more — fresh sales land directly below.)
      queued = await outbox.amend(opts.amendRef, {
        finalStatus: body.finalStatus,
        payments: body.payments,
        lines: body.lines,
        soldTotals: body.soldTotals,
        customerId: body.customerId,
        customerName: body.customerName,
        customerPhone: body.customerPhone,
        discount: body.discount,
        discountRuleId: body.discountRuleId,
        discountReasonId: body.discountReasonId,
        discountReasonName: body.discountReasonName,
        approvalPin: body.approvalPin,
        couponCode: body.couponCode,
        loyaltyRedeemPoints: body.loyaltyRedeemPoints,
        loyaltyPointValuePaisa: body.loyaltyPointValuePaisa,
        campaigns: body.campaigns,
        promotionsStacking: body.promotionsStacking,
        servicePercentOverride: body.servicePercentOverride,
        taxPercentOverride: body.taxPercentOverride,
        // G5: the delivery fields ride the amend too.
        deliveryAddress: body.deliveryAddress,
        deliveryPhone: body.deliveryPhone,
        deliveryFeePaisa: body.deliveryFeePaisa,
        deliveryZoneId: body.deliveryZoneId,
        riderUserId: body.riderUserId,
      });
      if (!queued) {
        // The resumed sale's op is gone — it already synced (or
        // was discarded): the sale exists on the till, so
        // queueing a fresh sale here would re-ring it. Nothing is
        // queued; the cashier re-saves online, where the draft
        // identity returns the one order.
        setNotice(
          "This sale is no longer in the queue — it may have synced already. Reconnect to change it, or start a fresh bill.",
        );
        return null;
      }
    }
    if (!queued) {
      // Desktop (owner, Nov 29 2026): NO queue — the sale lands
      // DIRECTLY (in-memory retry until the local server
      // answers; same PC). The op keeps the draft's permanent
      // clientRef (a payment op its own fresh one), so retries
      // are exactly-once. No stored queue, no queued state.
      const op: OfflineSaleOp = {
        ...body,
        kind: "offline_sale",
        clientRef: opts?.payOrder ? newClientRef() : getDraftClientRef(),
        queuedAt: new Date().toISOString(),
      };
      const [result] = await landOpsDirect([op]);
      if (!result || result.status === "error") {
        setNotice(result?.error ?? "Could not save the sale — try again.");
        return null;
      }
      queued = { op, attempts: 0, lastError: null, failed: false };
    }
    if (!queued) return null;`,
    );

    // -- T2b: queueOfflineSale notices (no "queued" wording). ----------------
    src = applyEdits("TillApp", src, [
      [
        "queued-close notice",
        `      setNotice(
        "This session's close is queued — the sale is saved and will land on the next session at sync.",
      );`,
        `      setNotice(
        "This session is closing — the sale is saved and will land on the next session.",
      );`,
      ],
      [
        "delivery address notice",
        `      setNotice(
        "Delivery saved without an address — add the address when the connection returns.",
      );`,
        `      setNotice(
        "Delivery saved without an address — add the address on the order.",
      );`,
      ],
      [
        "coupon notice",
        `      setNotice(
        "Coupon sale saved — the coupon is priced at sync; check the total then.",
      );`,
        `      setNotice(
        "Coupon sale saved — the coupon is priced on the bill.",
      );`,
      ],
      [
        "sale saved notice",
        `    setNotice(
      \`Offline — sale of \${formatPaisa(payableTotalPaisa)} queued. It will sync automatically when the connection returns; nothing is lost.\` +
        (honestyNotes.length > 0 ? \` \${honestyNotes.join(" ")}\` : ""),
    );`,
        `    setNotice(
      \`Sale of \${formatPaisa(payableTotalPaisa)} saved.\` +
        (honestyNotes.length > 0 ? \` \${honestyNotes.join(" ")}\` : ""),
    );`,
      ],
    ]);

    // (TillApp edits continue below — one write at the end.)

    // -- T2c: the other two enqueuePayOp callers + its definition. ------------
    src = applyEdits("TillApp", src, [
      [
        "lost-pay recovery landing",
        `        const body = buildRecoveryPayOp(record, paidAt, branchIdNow, session.id);
        if (!body) continue;
        await enqueuePayOp(body);
        console.warn("[till-pay-recovery] re-queued a stranded local payment", {`,
        `        const body = buildRecoveryPayOp(record, paidAt, branchIdNow, session.id);
        if (!body) continue;
        // Desktop (owner, Nov 29 2026): NO queue — the stranded
        // payment is re-sent directly, one attempt per drain
        // (the recovery re-derives it from local records until
        // it lands; nothing is stored).
        const recoveryOp: OfflineSaleOp = {
          ...body,
          ...normalizePayTarget(body),
          kind: "offline_sale",
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
        };
        await syncTransport([recoveryOp]).catch(() => []);
        console.warn("[till-pay-recovery] re-sent a stranded local payment", {`,
      ],
      [
        "list-pay receipt condition",
        `        if (!amended && !pendingAmend) {`,
        `        if (!pendingAmend) {`,
      ],
      [
        "list-pay saved notice",
        `        if (!paidReceipt) {
          setNotice(
            amended
              ? localClientRef
                ? \`Payment for order \${orderLabel} is already queued — it will land when the order reaches the server.\`
                : \`Payment for order \${orderLabel} is already queued — it will sync when the connection returns.\`
              : localClientRef
                ? \`Payment of \${formatPaisa(total)} for order \${orderLabel} queued — it will land when the order reaches the server. The receipt will be available after sync.\`
                : \`Payment of \${formatPaisa(total)} for order \${orderLabel} queued while disconnected — it will sync when the connection returns. The receipt will be available after sync.\`,
          );
        }`,
        `        if (!paidReceipt) {
          setNotice(
            \`Payment of \${formatPaisa(total)} for order \${orderLabel} saved.\`,
          );
        }`,
      ],
    ]);
    src = applyEdits("TillApp", src, [
      [
        "list-pay body open",
        `        const { amended } = await enqueuePayOp({`,
        `        const listPayBody = {`,
      ],
    ]);
    // Now close the body and land it directly.
    src = applyEdits("TillApp", src, [
      [
        "list-pay direct landing",
        `          payments: enriched,
        });
        await refreshOutbox();`,
        `          payments: enriched,
        };
        const listPayOp: OfflineSaleOp = {
          ...listPayBody,
          ...normalizePayTarget(listPayBody),
          kind: "offline_sale",
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
          finalStatus: "paid",
          promotionsStacking: "highest",
          rounding: "none",
        };
        const [listPayResult] = await landOpsDirect([listPayOp]);
        if (!listPayResult || listPayResult.status === "error") {
          setSavedFlowError(
            listPayResult?.error ?? "Payment failed — try again.",
          );
          return;
        }
        await refreshOutbox();`,
      ],
    ]);
    src = splice(
      "TillApp enqueuePayOp definition",
      src,
      `  async function enqueuePayOp(`,
      `    return { queued: await outbox.enqueue(op), amended: false };
  }`,
      `  // Desktop (owner, Nov 29 2026): enqueuePayOp is removed —
  // payments land directly (landOpsDirect); nothing queues.`,
    );

    // -- T3: queueSavedOrderAmend fresh enqueues -> direct landing. ----------
    src = applyEdits("TillApp", src, [
      [
        "amend customer-absorb landing",
        `        const queued = await outbox.enqueueSavedOrderOp(folded);
        clientRef = queued.op.clientRef;
        applyQueuedAmendLocally(folded, clientRef);`,
        `        const foldedOp = {
          ...folded,
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
        };
        const [foldedResult] = await landOpsDirect([foldedOp]);
        if (!foldedResult || foldedResult.status === "error") {
          setNotice(
            foldedResult?.error ?? "Could not save the change — try again.",
          );
          return false;
        }
        clientRef = foldedOp.clientRef;
        applyQueuedAmendLocally(folded, clientRef);`,
      ],
      [
        "amend round-convert landing",
        `        const converted = await outbox.enqueueSavedOrderOp({
          ...fields,
          kind: "saved_order_amend",
          cancelledLines,
        });
        clientRef = converted.op.clientRef;`,
        `        const convertedOp = {
          ...fields,
          kind: "saved_order_amend" as const,
          cancelledLines,
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
        };
        const [convertedResult] = await landOpsDirect([convertedOp]);
        if (!convertedResult || convertedResult.status === "error") {
          setNotice(
            convertedResult?.error ?? "Could not save the change — try again.",
          );
          return false;
        }
        clientRef = convertedOp.clientRef;`,
      ],
      [
        "amend round landing",
        `        const queued = await outbox.enqueueSavedOrderOp({
          ...fields,
          kind: "saved_order_round",
          addedLines: added,
        });
        clientRef = queued.op.clientRef;
        applyQueuedAmendLocally(fields, clientRef);`,
        `        const roundOp = {
          ...fields,
          kind: "saved_order_round" as const,
          addedLines: added,
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
        };
        const [roundResult] = await landOpsDirect([roundOp]);
        if (!roundResult || roundResult.status === "error") {
          setNotice(
            roundResult?.error ?? "Could not save the change — try again.",
          );
          return false;
        }
        clientRef = roundOp.clientRef;
        applyQueuedAmendLocally(fields, clientRef);`,
      ],
      [
        "amend fresh landing",
        `      const queued = await outbox.enqueueSavedOrderOp({
        ...fields,
        kind: "saved_order_amend",
        cancelledLines,
      });
      clientRef = queued.op.clientRef;
      applyQueuedAmendLocally(fields, clientRef);`,
        `      const amendOp = {
        ...fields,
        kind: "saved_order_amend" as const,
        cancelledLines,
        clientRef: newClientRef(),
        queuedAt: new Date().toISOString(),
      };
      const [amendResult] = await landOpsDirect([amendOp]);
      if (!amendResult || amendResult.status === "error") {
        setNotice(
          amendResult?.error ?? "Could not save the change — try again.",
        );
        return false;
      }
      clientRef = amendOp.clientRef;
      applyQueuedAmendLocally(fields, clientRef);`,
      ],
      [
        "amend saved notice",
        `    setNotice(
      (localClientRef
        ? \`The change to order L-\${localClientRef.slice(0, 6).toUpperCase()} is queued — it will land when the order reaches the server; if the order changed on the till meanwhile, it will be held and you will be told why.\`
        : \`Offline — the change to order #\${savedOrder.order_number} is queued. It will sync when the connection returns; if the order changed on the till meanwhile, it will be held and you will be told why.\`) +
        (amendHonestyNotes.length > 0 ? \` \${amendHonestyNotes.join(" ")}\` : ""),
    );`,
        `    setNotice(
      (localClientRef
        ? \`The change to order L-\${localClientRef.slice(0, 6).toUpperCase()} is saved.\`
        : \`The change to order #\${savedOrder.order_number} is saved.\`) +
        (amendHonestyNotes.length > 0 ? \` \${amendHonestyNotes.join(" ")}\` : ""),
    );`,
      ],
      [
        "round coupon refusal wording",
        `              ? "A coupon or loyalty change cannot ride a queued kitchen round — save it first (Save Order), then send the new items with KOT."`,
        `              ? "A coupon or loyalty change cannot ride a kitchen round — save it first (Save Order), then send the new items with KOT."`,
      ],
      [
        "fireKot round notice",
        `        setNotice(
          "Kitchen round queued — the slip printed here and the ticket lands when it syncs.",
        );`,
        `        setNotice("Kitchen round sent — the slip printed here.");`,
      ],
    ]);

    // -- T4: queueSavedOrderCustomer fresh enqueue -> direct landing. --------
    src = applyEdits("TillApp", src, [
      [
        "customer change landing",
        `    await outbox.enqueueSavedOrderOp({
      kind: "saved_order_customer",
      branchId,
      tillSessionId: session?.id ?? "",
      orderId: order.id,
      expectedCustomerId,
      newCustomerId: next.id,
      newCustomerName: next.name,
      newCustomerPhone: next.phone,
      expectedGrandTotalPaisa: order.grand_total_paisa,
    });
    await refreshOutbox();
    setNotice(
      "Offline — the customer change is queued. It will sync when the connection returns.",
    );
    return true;`,
        `    const [customerResult] = await landOpsDirect([
      {
        kind: "saved_order_customer",
        branchId,
        tillSessionId: session?.id ?? "",
        orderId: order.id,
        expectedCustomerId,
        newCustomerId: next.id,
        newCustomerName: next.name,
        newCustomerPhone: next.phone,
        expectedGrandTotalPaisa: order.grand_total_paisa,
        clientRef: newClientRef(),
        queuedAt: new Date().toISOString(),
      },
    ]);
    if (!customerResult || customerResult.status === "error") {
      setNotice(
        customerResult?.error ?? "Could not save the customer change — try again.",
      );
      return false;
    }
    await refreshOutbox();
    setNotice("The customer change is saved.");
    return true;`,
      ],
      [
        "customer fold notice (pending edit)",
        `        "Offline — the customer change is queued with the pending edit. It will sync when the connection returns.",`,
        `        "The customer change is saved with the pending edit.",`,
      ],
      [
        "customer fold notice (pending customer op)",
        `    if (pending && isSavedOrderOp(pending.op) && pending.op.kind === "saved_order_customer") {
      await outbox.amendSavedOrderOp(pending.op.clientRef, {
        newCustomerId: next.id,
        newCustomerName: next.name,
        newCustomerPhone: next.phone,
      });
      await refreshOutbox();
      setNotice(
        "Offline — the customer change is queued. It will sync when the connection returns.",
      );
      return true;
    }`,
        `    if (pending && isSavedOrderOp(pending.op) && pending.op.kind === "saved_order_customer") {
      await outbox.amendSavedOrderOp(pending.op.clientRef, {
        newCustomerId: next.id,
        newCustomerName: next.name,
        newCustomerPhone: next.phone,
      });
      await refreshOutbox();
      setNotice("The customer change is saved.");
      return true;
    }`,
      ],
    ]);

    // -- T5: self-order create/convert -> direct landing. --------------------
    src = applyEdits("TillApp", src, [
      [
        "self-order create landing",
        `      totalPaisa: payableTotalPaisa,
    });
    await selfOrderOutbox.enqueueRaw(op);
    await refreshOutbox();
    setNotice(
      \`\${selfOrderOpLabel(op)} queued — the cashier will see it once the till connection returns.\`,
    );
    clearCart();
    setSelfMode(false);
    void refreshSelfQueue();`,
        `      totalPaisa: payableTotalPaisa,
    });
    const [selfCreateResult] = await landSelfOpsDirect([op]);
    if (!selfCreateResult || selfCreateResult.status === "error") {
      setNotice(
        selfCreateResult?.error ?? "Could not send the self order — try again.",
      );
      return;
    }
    await refreshOutbox();
    setNotice(\`\${selfOrderOpLabel(op)} sent.\`);
    clearCart();
    setSelfMode(false);
    void refreshSelfQueue();`,
      ],
      [
        "self-order convert landing",
        `      totalPaisa: order.grand_total_paisa,
    });
    await selfOrderOutbox.enqueueRaw(op);
    await refreshOutbox();
    setNotice(
      \`\${selfOrderOpLabel(op)} queued — the cashier will see it once the till connection returns.\`,
    );`,
        `      totalPaisa: order.grand_total_paisa,
    });
    const [selfConvertResult] = await landSelfOpsDirect([op]);
    if (!selfConvertResult || selfConvertResult.status === "error") {
      setNotice(
        selfConvertResult?.error ?? "Could not send the self order — try again.",
      );
      return;
    }
    await refreshOutbox();
    setNotice(\`\${selfOrderOpLabel(op)} sent.\`);`,
      ],
    ]);

    // -- T6: openSession — no local session, direct POST with retry. ---------
    src = splice(
      "TillApp openSession",
      src,
      `  async function openSession(floatStr: string) {
    if (!online) {`,
      `      dispatchTillSessionOpened();
      return;
    }`,
      `  async function openSession(floatStr: string) {
    // Desktop (owner, Nov 29 2026): NO queue — opening a
    // session retries the direct POST below until the local
    // server answers (same PC). No local session id, no
    // queued open.`,
    );
    src = applyEdits("TillApp", src, [
      [
        "openSession retry POST",
        `    const res = await post<{
      session: TillSessionRow;
      summary: SessionSummaryRow;
      shiftOpened?: Record<string, unknown> | null;
      shiftAlreadyOpen?: boolean;
    }>(
      "/api/till/sessions",
      { branchId, openingFloat: floatStr || "0" },
    );`,
        `    let res: ApiResult<{
      session: TillSessionRow;
      summary: SessionSummaryRow;
      shiftOpened?: Record<string, unknown> | null;
      shiftAlreadyOpen?: boolean;
    }>;
    for (;;) {
      try {
        res = await post<{
          session: TillSessionRow;
          summary: SessionSummaryRow;
          shiftOpened?: Record<string, unknown> | null;
          shiftAlreadyOpen?: boolean;
        }>("/api/till/sessions", {
          branchId,
          openingFloat: floatStr || "0",
        });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 800));
      }
    }`,
      ],
    ]);

    // -- T7: session close offline -> direct landing. ------------------------
    src = applyEdits("TillApp", src, [
      [
        "queued close guard notice",
        `      setNotice(
        "This session's close is already queued — it will sync when the connection returns. Cancel the queued close to close differently.",
      );`,
        `      setNotice("This session's close is already in progress.");`,
      ],
      [
        "close cancellation gate notice",
        `        setNotice(
          "Item cancellations — the session cannot close until the owner or manager approves these. The close was not queued.",
        );`,
        `        setNotice(
          "Item cancellations — the session cannot close until the owner or manager approves these. The close did not go through.",
        );`,
      ],
      [
        "close readiness gate notice",
        `        setNotice(\`\${closeBlockMessage(closeDialogReadiness)} The close was not queued.\`);`,
        `        setNotice(\`\${closeBlockMessage(closeDialogReadiness)} The close did not go through.\`);`,
      ],
      [
        "session close landing",
        `      await sessionOutbox.enqueueSessionOp({
        kind: "session_close",
        branchId,
        sessionId: session.id,
        blindCountPaisa: blindPaisa,
        tillExpenseIds: exp.serverIds,
        tillExpenseClientRefs: exp.clientRefs,
        tillReceiptIds: rec.serverIds,
        tillReceiptClientRefs: rec.clientRefs,
        newExpense: closeNewExpense,
        newReceipt: newReceipt
          ? {
              amountPaisa: newReceipt.amountPaisa,
              receivedFrom: newReceipt.receivedFrom,
              reason: newReceipt.reason,
              source: newReceipt.source,
              vendorId: newReceipt.vendorId ?? undefined,
              note: newReceipt.note ?? undefined,
            }
          : null,
        handoverNote: handoverNote ?? null,
        varianceNote: varianceNote ?? null,
      });
      await refreshOutbox();
      setCloseOpen(false);
      setNotice(
        \`Session close queued while disconnected — counted \${formatPaisa(blindPaisa)}. It will sync when the connection returns; the till is closed for this session until then.\`,
      );
      return;`,
        `      const [closeResult] = await landSessionOpsDirect([
        {
          kind: "session_close",
          branchId,
          sessionId: session.id,
          blindCountPaisa: blindPaisa,
          tillExpenseIds: exp.serverIds,
          tillExpenseClientRefs: exp.clientRefs,
          tillReceiptIds: rec.serverIds,
          tillReceiptClientRefs: rec.clientRefs,
          newExpense: closeNewExpense,
          newReceipt: newReceipt
            ? {
                amountPaisa: newReceipt.amountPaisa,
                receivedFrom: newReceipt.receivedFrom,
                reason: newReceipt.reason,
                source: newReceipt.source,
                vendorId: newReceipt.vendorId ?? undefined,
                note: newReceipt.note ?? undefined,
              }
            : null,
          handoverNote: handoverNote ?? null,
          varianceNote: varianceNote ?? null,
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
        },
      ]);
      if (closeResult?.close) {
        applySyncedClose(closeResult.close);
        return;
      }
      if (!closeResult || closeResult.status === "error") {
        setNotice(closeResult?.error ?? "The session could not close — try again.");
        return;
      }
      await refreshOutbox();
      setCloseOpen(false);
      setNotice(\`Session closed — counted \${formatPaisa(blindPaisa)}.\`);
      return;`,
      ],
      [
        "applySyncedClose notice",
        `      \`Session closed (queued while disconnected, synced now). Expected \${formatPaisa(s.expected_paisa ?? 0)}, counted \${formatPaisa(s.blind_count_paisa ?? 0)}, variance \${formatPaisa(v)}.\` +`,
        `      \`Session closed. Expected \${formatPaisa(s.expected_paisa ?? 0)}, counted \${formatPaisa(s.blind_count_paisa ?? 0)}, variance \${formatPaisa(v)}.\` +`,
      ],
    ]);

    // -- T8: float correction -> direct landing. -----------------------------
    src = applyEdits("TillApp", src, [
      [
        "float correction held error",
        `        setFloatCorrectError(
          "The earlier float correction is held — it did not sync. Discard it from the queue strip, then correct the float again.",
        );`,
        `        setFloatCorrectError(
          "The earlier float correction did not go through — reconnect, then correct the float again.",
        );`,
      ],
      [
        "float correction landing",
        `      await sessionOutbox.enqueueSessionOp({
        kind: "float_correction",
        branchId,
        sessionId: session.id,
        oldFloatPaisa: oldFloat,
        newFloatPaisa: value,
        reason: floatCorrectReason.trim(),
      });`,
        `      const [floatResult] = await landSessionOpsDirect([
        {
          kind: "float_correction",
          branchId,
          sessionId: session.id,
          oldFloatPaisa: oldFloat,
          newFloatPaisa: value,
          reason: floatCorrectReason.trim(),
          clientRef: newClientRef(),
          queuedAt: new Date().toISOString(),
        },
      ]);
      if (!floatResult || floatResult.status === "error") {
        setFloatCorrectError(
          floatResult?.error ?? "Could not correct the float — try again.",
        );
        return;
      }`,
      ],
      [
        "float correction notice",
        `      setNotice(
        \`Opening float correction queued — \${formatPaisa(value)} (was \${formatPaisa(oldFloat)}). It will sync when the connection returns.\`,
      );`,
        `      setNotice(
        \`Opening float corrected — \${formatPaisa(value)} (was \${formatPaisa(oldFloat)}).\`,
      );`,
      ],
    ]);

    // -- T9/T10: till expense / receipt -> direct landing. -------------------
    src = applyEdits("TillApp", src, [
      [
        "till expense landing",
        `    await sessionOutbox.enqueueSessionOp({
      kind: "till_expense",
      branchId,
      sessionId,
      amountPaisa,
      paidTo: paidTo.trim(),
      reason: reason.trim(),
      categoryId: cat && !isLocalId(cat.id) ? cat.id : null,
      categoryName: cat && isLocalId(cat.id) ? cat.name : null,
      sectionId: sectionId || null,
      supplierId: supplierId || null,
      note: note.trim() || null,
    });`,
        `    const [expenseResult] = await landSessionOpsDirectModule([
      {
        kind: "till_expense",
        branchId,
        sessionId,
        amountPaisa,
        paidTo: paidTo.trim(),
        reason: reason.trim(),
        categoryId: cat && !isLocalId(cat.id) ? cat.id : null,
        categoryName: cat && isLocalId(cat.id) ? cat.name : null,
        sectionId: sectionId || null,
        supplierId: supplierId || null,
        note: note.trim() || null,
        clientRef: newClientRef(),
        queuedAt: new Date().toISOString(),
      },
    ]);
    if (!expenseResult || expenseResult.status === "error") {
      setError(expenseResult?.error ?? "Could not record the expense — try again.");
      return;
    }`,
      ],
      [
        "till receipt landing",
        `    await sessionOutbox.enqueueSessionOp({
      kind: "till_receipt",
      branchId,
      sessionId,
      amountPaisa,
      receivedFrom: receivedFrom.trim(),
      reason: reason.trim(),
      source: src,
      vendorId: vendorId || null,
      note: note.trim() || null,
    });`,
        `    const [receiptResult] = await landSessionOpsDirectModule([
      {
        kind: "till_receipt",
        branchId,
        sessionId,
        amountPaisa,
        receivedFrom: receivedFrom.trim(),
        reason: reason.trim(),
        source: src,
        vendorId: vendorId || null,
        note: note.trim() || null,
        clientRef: newClientRef(),
        queuedAt: new Date().toISOString(),
      },
    ]);
    if (!receiptResult || receiptResult.status === "error") {
      setError(receiptResult?.error ?? "Could not record the receipt — try again.");
      return;
    }`,
      ],
    ]);
    // The close-queued guard string appears in BOTH the expense
    // and receipt components — replace both occurrences.
    {
      const guard =
        "This session's close is already queued — nothing new can be recorded against it. Cancel the queued close first.";
      if (count(src, guard) !== 2) {
        fail("TillApp: close-queued guard string not found exactly twice — failing loudly.");
      }
      src = src
        .split(guard)
        .join("This session is closing — nothing new can be recorded against it.");
    }

    // -- T11: rider day settle -> direct landing. ----------------------------
    src = applyEdits("TillApp", src, [
      [
        "rider settle landing",
        `        await sessionOutbox.enqueueSessionOp({
          kind: "rider_day_settle",
          branchId,
          riderUserId: u.rider_user_id,
          tradingDay: u.trading_day,
          approvalPin: pin,
          userId: originatorId,
          // A local (offline-opened) session id is not a UUID the
          // server parser accepts — the settle is branch + rider
          // + day scoped, so the attribution simply stays empty.
          sessionId:
            sessionId && !isLocalSessionId(sessionId) ? sessionId : null,
          feesEarnedPaisa: u.fees_earned_paisa,
          netPayablePaisa: u.net_payable_paisa,
          riderName: u.rider_name,
        });`,
        `        const [settleResult] = await landSessionOpsDirectModule([
          {
            kind: "rider_day_settle",
            branchId,
            riderUserId: u.rider_user_id,
            tradingDay: u.trading_day,
            approvalPin: pin,
            userId: originatorId,
            // A local (offline-opened) session id is not a UUID the
            // server parser accepts — the settle is branch + rider
            // + day scoped, so the attribution simply stays empty.
            sessionId:
              sessionId && !isLocalSessionId(sessionId) ? sessionId : null,
            feesEarnedPaisa: u.fees_earned_paisa,
            netPayablePaisa: u.net_payable_paisa,
            riderName: u.rider_name,
            clientRef: newClientRef(),
            queuedAt: new Date().toISOString(),
          },
        ]);
        if (!settleResult || settleResult.status === "error") {
          setSettleError(
            settleResult?.error ??
              "The settle could not be saved — the rider's day is still open. Try again.",
          );
          return;
        }`,
      ],
      [
        "rider settle already notice",
        `            \`\${u.rider_name} — \${u.trading_day} is already settled. It will sync when the connection returns.\`,`,
        `            \`\${u.rider_name} — \${u.trading_day} is already settled.\`,`,
      ],
      [
        "rider settle done notice",
        `          \`✓ \${u.rider_name} — \${u.trading_day} settled (\${formatPaisa(u.net_payable_paisa)}). It will sync when the connection returns.\`,`,
        `          \`✓ \${u.rider_name} — \${u.trading_day} settled (\${formatPaisa(u.net_payable_paisa)}).\`,`,
      ],
    ]);

    // -- T12-T14: remaining user-visible "queued" wording. -------------------
    src = applyEdits("TillApp", src, [
      [
        "capture customer notice",
        `      setNotice(
        "Offline — the customer is saved with this sale and will be added to the customer list when the sale syncs.",
      );`,
        `      setNotice("The customer is saved with this sale.");`,
      ],
      [
        "hold notice",
        `          setNotice("Order held — queued to sync when the connection returns.");`,
        `          setNotice("Order held.");`,
      ],
      [
        "drain synced notice",
        `              \`Synced \${salesLanded + sessionLanded + selfOrderLanded} queued item(s) to the server.\`,`,
        `              \`Synced \${salesLanded + sessionLanded + selfOrderLanded} item(s) to the server.\`,`,
      ],
      [
        "drain refused notice",
        `              \`A queued item could not sync: \${refused.lastError}. \` +
              \`It stays in the queue and retries on its own — "Sync now" tries right away.\`;`,
        `              \`An item could not sync: \${refused.lastError}. \` +
              \`It retries on its own when the connection returns.\`;`,
      ],
      [
        "paid receipt rebuild notice",
        `        "Paid and queued — the receipt could not be rebuilt on this device; it prints from the server after sync, or any time from the order's record.",`,
        `        "Paid — the receipt could not be rebuilt on this device; it prints from the server, or any time from the order's record.",`,
      ],
      // ("bill rebuild notice" appears twice — handled below.)
      [
        "resume sale notice",
        `      "Queued sale back on the panel — Print bill or Pay Now. It stays the same sale and syncs once.",`,
        `      "Sale back on the panel — Print bill or Pay Now. It stays the same sale.",`,
      ],
    ]);

    // The bill-rebuild notice appears in two presenters —
    // replace both occurrences.
    {
      const old =
        "This queued bill could not be rebuilt on the device — it will print from the server after it syncs.";
      if (count(src, old) !== 2) {
        fail("TillApp: bill rebuild notice not found exactly twice — failing loudly.");
      }
      src = src
        .split(old)
        .join("This bill could not be rebuilt on the device — it will print from the server.");
    }

    // -- T15: queue strips removed (legacy drains run invisibly). ------------
    src = splice(
      "TillApp strips",
      src,
      `  const offlineQueueStrip = (`,
      // End anchor updated for pin 275d6c6d: the Nov 28 Discard
      // fix added onDiscardPayOp after onDiscard, so the block
      // now ends with the pay-op discard's tail.
      `        setNotice("Held payment hata di gayi hai — record audit mein save ho gaya hai.");
        return null;
      }}
    />
  );`,
      `  // Desktop (owner, Nov 29 2026): NO queued system — the
  // queue strips are removed. Ops queued by older builds
  // still drain invisibly in the background; nothing new
  // can enter a queue.
  const offlineQueueStrip = null;`,
    );
    src = applyEdits("TillApp", src, [
      [
        "OfflineStatusBar import",
        `import {
  AlreadyPaidNote,
  OfflineStatusBar,
  type AlreadyPaidRecord,
} from "./OfflineQueueStrips";`,
        `import {
  AlreadyPaidNote,
  type AlreadyPaidRecord,
} from "./OfflineQueueStrips";`,
      ],
    ]);

    // -- Post-conditions: no enqueue entry points remain in TillApp. ---------
    for (const [label, needle] of [
      ["outbox.enqueue call", "outbox.enqueue("],
      ["enqueuePayOp call", "await enqueuePayOp("],
      ["session enqueue call", "sessionOutbox.enqueueSessionOp("],
      ["self-order enqueue call", "selfOrderOutbox.enqueueRaw("],
      ["saved-order enqueue call", "outbox.enqueueSavedOrderOp("],
      ["OfflineStatusBar JSX", "<OfflineStatusBar"],
      ["OfflineStatusBar import", "  OfflineStatusBar,\n"],
      ["queued to sync copy", "queued to sync when"],
      ["will sync copy", "It will sync when the connection returns"],
    ]) {
      if (src.includes(needle)) {
        fail(`TillApp: ${label} still present after patch — failing loudly.`);
      }
    }
    if (!src.includes("landOpsDirect") || !src.includes("landSessionOpsDirect")) {
      fail("TillApp: direct-landing helpers missing after patch — failing loudly.");
    }

    writeFileSync(file, src);
    console.log("TillApp: queue system removed (direct landing everywhere, strips gone).");
  }
}

// ===========================================================================
// 3. VoidModal.tsx — void/refund land directly.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "VoidModal.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read VoidModal.tsx (${file})`);
  if (src.includes("landSessionOpDirect")) {
    console.log("VoidModal already patched — skipped.");
  } else {
    src = applyEdits("VoidModal", src, [
      [
        "session imports",
        `import { sessionOutbox } from "@/lib/session-outbox";`,
        `import { sessionOutbox, sessionOpsTransport } from "@/lib/session-outbox";
import { resolveSessionId } from "@/lib/local-session-map";`,
      ],
      [
        "outbox imports",
        `import type { OrderRefundOp } from "@/lib/outbox";`,
        `import { newClientRef, type OrderRefundOp, type SessionOp } from "@/lib/outbox";`,
      ],
      [
        "direct landing helper",
        `import type { DiscountReasonRow, OrderRow } from "@/lib/client";`,
        `import type { DiscountReasonRow, OrderRow } from "@/lib/client";

// Desktop (owner, Nov 29 2026): NO queued system — a void or
// refund lands DIRECTLY (in-memory retry until the local
// server answers). A hard refusal throws for the caller to
// surface; nothing is stored.
async function landSessionOpDirect(
  op: Omit<SessionOp, "clientRef" | "queuedAt">,
): Promise<unknown> {
  const full = {
    ...op,
    clientRef: newClientRef(),
    queuedAt: new Date().toISOString(),
  } as SessionOp;
  let retryableTries = 0;
  for (;;) {
    let results;
    try {
      results = await sessionOpsTransport(true, false, (id) =>
        resolveSessionId(localStorage, id),
      )([full]);
    } catch {
      await new Promise((r) => setTimeout(r, 800));
      continue;
    }
    const first = results[0];
    if (first && first.status !== "error") return first;
    if (first?.retryable === false || retryableTries >= 15) {
      throw new Error(first?.error ?? "Could not save — try again.");
    }
    retryableTries += 1;
    await new Promise((r) => setTimeout(r, 2000));
  }
}`,
      ],
      [
        "refund landing",
        `    await sessionOutbox.enqueueSessionOp(op);
    onDone({
      status: "paid",
      queuedOffline: true,`,
        `    await landSessionOpDirect(op);
    onDone({
      status: "paid",
      queuedOffline: false,`,
      ],
      [
        "void dep landing",
        `          enqueueSessionOp: (op) => sessionOutbox.enqueueSessionOp(op),`,
        `          enqueueSessionOp: (op) => landSessionOpDirect(op),`,
      ],
      [
        "void done flag",
        `      onDone({
        status: "open",
        queuedOffline: true,`,
        `      onDone({
        status: "open",
        queuedOffline: false,`,
      ],
    ]);
    if (src.includes("sessionOutbox.enqueueSessionOp(")) {
      fail("VoidModal: session enqueue still present after patch — failing loudly.");
    }
    writeFileSync(file, src);
    console.log("VoidModal: void/refund land directly.");
  }
}

// ===========================================================================
// 4. KhataPanel.tsx — khata entries land directly.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "customers", "KhataPanel.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read KhataPanel.tsx (${file})`);
  if (src.includes("landKhataOpDirect")) {
    console.log("KhataPanel already patched — skipped.");
  } else {
    src = applyEdits("KhataPanel", src, [
      [
        "outbox imports",
        `import { isSessionOp, type KhataEntryOp, type SessionQueuedOp } from "@/lib/outbox";`,
        `import { isSessionOp, newClientRef, type KhataEntryOp, type SessionQueuedOp } from "@/lib/outbox";`,
      ],
      [
        "khata landing helper",
        `import { Pill, btnCls, btnGhostCls } from "../components/ui";`,
        `import { Pill, btnCls, btnGhostCls } from "../components/ui";

// Desktop (owner, Nov 29 2026): NO queued system — a khata
// entry lands DIRECTLY (in-memory retry until the local
// server answers). A hard refusal throws for the caller to
// surface; nothing is stored.
async function landKhataOpDirect(
  op: Omit<KhataEntryOp, "clientRef" | "queuedAt">,
): Promise<void> {
  const full: KhataEntryOp = {
    ...op,
    clientRef: newClientRef(),
    queuedAt: new Date().toISOString(),
  };
  let retryableTries = 0;
  for (;;) {
    let results;
    try {
      results = await sessionOpsTransport(true, false)([full]);
    } catch {
      await new Promise((r) => setTimeout(r, 800));
      continue;
    }
    const first = results[0];
    if (first && first.status !== "error") return;
    if (first?.retryable === false || retryableTries >= 15) {
      throw new Error(first?.error ?? "Could not save — try again.");
    }
    retryableTries += 1;
    await new Promise((r) => setTimeout(r, 2000));
  }
}`,
      ],
      [
        "khata entry landing",
        `        await sessionOutbox.enqueueSessionOp({
          kind: "khata_entry",
          branchId: null,
          customerId,
          entryKind: kind,
          amountPaisa,
          note: note || null,
          userId: originatorId,
        });`,
        `        await landKhataOpDirect({
          kind: "khata_entry",
          branchId: null,
          customerId,
          entryKind: kind,
          amountPaisa,
          note: note || null,
          userId: originatorId,
        });`,
      ],
      [
        "khata saved message",
        `        setQueuedMsg(
          kind === "payment"
            ? \`Wasooli of \${formatPaisa(amountPaisa)} queued while disconnected — it will land on the customer ledger when the till connection returns.\`
            : \`Due of \${formatPaisa(amountPaisa)} queued while disconnected — it will land on the customer ledger when the till connection returns.\`,
        );`,
        `        setQueuedMsg(
          kind === "payment"
            ? \`Wasooli of \${formatPaisa(amountPaisa)} saved on the customer ledger.\`
            : \`Due of \${formatPaisa(amountPaisa)} saved on the customer ledger.\`,
        );`,
      ],
      [
        "khata identity error",
        `            "Could not identify you while disconnected — reconnect to the till and try again. The entry was not queued.",`,
        `            "Could not identify you — sign in again, then try again. The entry was not saved.",`,
      ],
    ]);
    if (src.includes("sessionOutbox.enqueueSessionOp(")) {
      fail("KhataPanel: session enqueue still present after patch — failing loudly.");
    }
    writeFileSync(file, src);
    console.log("KhataPanel: khata entries land directly.");
  }
}

// ===========================================================================
// 5. WaiterApp.tsx — actions land directly or Connect prompt; no QUEUED UI.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "waiter", "WaiterApp.tsx");
  let src = read(file);
  if (src === null) fail(`Cannot read WaiterApp.tsx (${file})`);
  if (src.includes("landWaiterOpDirect")) {
    console.log("WaiterApp already patched — skipped.");
  } else {
    // Helper: insert before queueServerTableMove's comment block.
    src = applyEdits("WaiterApp", src, [
      [
        "waiter direct helper",
        `  // order amends in place (outbox.moveServerOrder) — one order
  // never carries two pending moves. Returns the queued op.
  async function queueServerTableMove(args: {`,
        `  // Desktop (owner, Nov 29 2026): NO queued system — a
  // waiter action (table move / cancel lines / serve / bill
  // request) lands DIRECTLY via the sync endpoint, or not at
  // all: a transport failure shows the Connect prompt and
  // nothing is stored. Returns true only when the till PC
  // confirmed the action.
  async function landWaiterOpDirect(
    op: import("@/lib/waiter-offline").WaiterOfflineOp,
  ): Promise<boolean> {
    try {
      const data = await apiPost<{
        results: import("@/lib/outbox").SyncResultItem[];
      }>("/api/waiter/orders/sync", { ops: [op] });
      const first = data.results?.[0];
      return !!first && first.status !== "error";
    } catch {
      return false;
    }
  }

  // order amends in place (outbox.moveServerOrder) — one order
  // never carries two pending moves. Returns the queued op.
  async function queueServerTableMove(args: {`,
      ],
      [
        "table move landing",
        `    const queued = await outbox.enqueueRaw(op);
    await refreshWaiterOutbox();
    return queued;`,
        `    const landed = await landWaiterOpDirect(op);
    if (!landed) {
      setShowConnectPrompt(true);
      setNotice(
        "Tab connect nahi hai — table move nahi hua. Connect honay par dobara try karein.",
      );
      return null;
    }
    await refreshWaiterOutbox();
    return { op, attempts: 0, lastError: null, failed: false };`,
      ],
      [
        "cancel lines existing notice",
        `      setNotice(
        \`\${waiterCancelLinesLabel(existing.op)} — pehle se save hai, net aate hi jayega.\`,
      );`,
        `      setNotice(\`\${waiterCancelLinesLabel(existing.op)} — pehle se hai.\`);`,
      ],
      [
        "cancel lines landing",
        `    await outbox.enqueueRaw(op);
    await refreshWaiterOutbox();
    setNotice(
      \`\${waiterCancelLinesLabel(op)} save ho gaya — net aate hi item order se hat jayega, cashier ki list mein jayega.\`,
    );`,
        `    const landed = await landWaiterOpDirect(op);
    if (!landed) {
      setShowConnectPrompt(true);
      setNotice(
        "Tab connect nahi hai — cancel nahi gaya. Connect honay par dobara try karein.",
      );
      return;
    }
    await refreshWaiterOutbox();
    setNotice(\`\${waiterCancelLinesLabel(op)} ho gaya.\`);`,
      ],
      [
        "action existing notice",
        `      setNotice(
        \`\${waiterActionLabel(existing.op)} — pehle se save hai, net aate hi jayega.\`,
      );`,
        `      setNotice(\`\${waiterActionLabel(existing.op)} — pehle se hai.\`);`,
      ],
      [
        "action landing",
        `    await outbox.enqueueRaw(op);
    await refreshWaiterOutbox();
    // AsanHub (Nov 19 2026): the action rides to the till over the
    // hub too — a bill request / mark-served reaches the cashier
    // screen at once even with no net, and stays queued until the
    // server confirms it.
    const atTill = await tryHubForOp(op);
    setNotice(
      atTill
        ? \`\${waiterActionLabel(op)} — till par pahuncha, net aate hi server par jayega.\`
        : \`\${waiterActionLabel(op)} save ho gaya — net aate hi jayega.\`,
    );`,
        `    const landed = await landWaiterOpDirect(op);
    if (!landed) {
      setShowConnectPrompt(true);
      setNotice(
        "Tab connect nahi hai — ye action nahi gaya. Connect honay par dobara try karein.",
      );
      return;
    }
    await refreshWaiterOutbox();
    setNotice(\`\${waiterActionLabel(op)} ho gaya.\`);`,
      ],
      // QUEUED chips -> the order's send time (legacy rows only;
      // nothing new can queue). No queue vocabulary on screen.
      [
        "history card queued label",
        `          aria-label={\`Order \${queued ? "QUEUED" : \`#\${row.order_number}\`}\${row.public_order_id != null ? \`, ID \${row.public_order_id}\` : ""}, \${row.table_name ?? "Table"}, \${status}, \${formatPaisa(row.grand_total_paisa)} — view order\`}`,
        `          aria-label={\`Order \${queued ? new Date(row.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : \`#\${row.order_number}\`}\${row.public_order_id != null ? \`, ID \${row.public_order_id}\` : ""}, \${row.table_name ?? "Table"}, \${status}, \${formatPaisa(row.grand_total_paisa)} — view order\`}`,
      ],
      [
        "history card queued text",
        `              {queued ? "QUEUED" : \`#\${row.order_number}\`} ·{" "}`,
        `              {queued
                ? new Date(row.created_at).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })
                : \`#\${row.order_number}\`}{" "}
              ·{" "}`,
      ],
      [
        "recent strip queued label",
        `                      aria-label={\`Order \${row.id.startsWith("local:") ? "QUEUED" : \`#\${row.order_number}\`}, \${row.table_name ?? "Table"}, \${st.short}, \${formatPaisa(row.grand_total_paisa)} — view order\`}`,
        `                      aria-label={\`Order \${row.id.startsWith("local:") ? new Date(row.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : \`#\${row.order_number}\`}, \${row.table_name ?? "Table"}, \${st.short}, \${formatPaisa(row.grand_total_paisa)} — view order\`}`,
      ],
      [
        "recent strip queued text",
        `                        {row.id.startsWith("local:") ? "QUEUED" : \`#\${row.order_number}\`} · {row.table_name ?? "Table"}`,
        `                        {row.id.startsWith("local:")
                          ? new Date(row.created_at).toLocaleTimeString([], {
                              hour: "numeric",
                              minute: "2-digit",
                            })
                          : \`#\${row.order_number}\`}{" "}
                        · {row.table_name ?? "Table"}`,
      ],
      [
        "table card queued line + chip",
        `                            {o.id.startsWith("local:") || o.id.startsWith("peer:") ? "QUEUED" : \`#\${o.order_number}\`} · {formatPaisa(o.grand_total_paisa)}
                            {o.peerWaiterName ? \` · \${o.peerWaiterName}\` : ""}
                            {(o.id.startsWith("local:") || o.id.startsWith("peer:")) && (
                              <span className="ml-2 inline-flex items-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-xs font-bold text-amber-300 ring-1 ring-inset ring-amber-400/25">
                                QUEUED
                              </span>
                            )}`,
        `                            {o.id.startsWith("local:") || o.id.startsWith("peer:")
                              ? new Date(o.created_at).toLocaleTimeString([], {
                                  hour: "numeric",
                                  minute: "2-digit",
                                })
                              : \`#\${o.order_number}\`}{" "}
                            · {formatPaisa(o.grand_total_paisa)}
                            {o.peerWaiterName ? \` · \${o.peerWaiterName}\` : ""}`,
      ],
      [
        "order button queued heading",
        `                    {o.id.startsWith("local:")
                      ? "Queued order"
                      : o.status === "paid"`,
        `                    {o.id.startsWith("local:")
                      ? "Open order"
                      : o.status === "paid"`,
      ],
      [
        "order button queued line",
        `                    {o.id.startsWith("local:") ? "QUEUED" : \`#\${o.order_number}\`} · {formatPaisa(o.grand_total_paisa)}`,
        `                    {o.id.startsWith("local:")
                      ? new Date(o.created_at).toLocaleTimeString([], {
                          hour: "numeric",
                          minute: "2-digit",
                        })
                      : \`#\${o.order_number}\`}{" "}
                    · {formatPaisa(o.grand_total_paisa)}`,
      ],
      [
        "drain orders notice",
        `              ? \`\${landedOrders} queued orders synced.\``,
        `              ? \`\${landedOrders} orders synced.\``,
      ],
      [
        "drain action notice",
        `            ? "1 queued action synced."
            : landedActions > 1
              ? \`\${landedActions} queued actions synced.\``,
        `            ? "1 action synced."
            : landedActions > 1
              ? \`\${landedActions} actions synced.\``,
      ],
      [
        "drain cancel notice",
        `            ? "1 queued cancel synced."
            : landedCancels > 1
              ? \`\${landedCancels} queued cancels synced.\``,
        `            ? "1 cancel synced."
            : landedCancels > 1
              ? \`\${landedCancels} cancels synced.\``,
      ],
      [
        "drain move notice",
        `              ? \`\${landedMoves} queued moves synced.\``,
        `              ? \`\${landedMoves} moves synced.\``,
      ],
      [
        "logout notice",
        `        "Log out? Your unsynced orders stay queued on this device and will sync when you sign back in."`,
        `        "Log out? Your unsynced orders stay on this device and will sync when you sign back in."`,
      ],
    ]);
    // Two identical "already synced" notices (panel + move).
    {
      const old = "That queued order has synced — reload the tables to see its live order";
      const n = count(src, old);
      if (n !== 2) {
        fail(`WaiterApp: synced-order notice not found exactly twice (found ${n}) — failing loudly.`);
      }
      src = src.split(old).join("That order has synced — reload the tables to see its live order");
    }
    // queueServerTableMove now returns null when the move did
    // not land (Connect prompt already shown) — both callers
    // must stop instead of moving locally. Remaining
    // "net aate hi …" notices (hub-path wording) become plain
    // landed notices: on desktop the till IS the server.
    src = applyEdits("WaiterApp", src, [
      [
        "move caller null guard (panel)",
        `        } catch {
          setError(errorText(e, "Could not move the order to that table"));
          return;
        }`,
        `        } catch {
          setError(errorText(e, "Could not move the order to that table"));
          return;
        }
        if (!queuedMove) return;`,
      ],
      [
        "move caller null guard (re-punch)",
        `          tableName: table.name,
        });
        // AsanHub (Audit 5 W5-1): same hub ride as moveTable's`,
        `          tableName: table.name,
        });
        if (!queuedMove) return;
        // AsanHub (Audit 5 W5-1): same hub ride as moveTable's`,
      ],
      [
        "hubbed notice",
        `              ? "1 order till par pahuncha — net aate hi server par jayega."
              : \`\${hubbed} order till par pahunche — net aate hi server par jayenge.\`,` ,
        `              ? "1 order till par pahuncha."
              : \`\${hubbed} order till par pahunche.\`,` ,
      ],
      [
        "move notice (panel)",
        `        queuedMoveNotice = \`Order #\${activeOrder.order_number} moved to \${t.name} — net aate hi server par jayega.\`;`,
        `        queuedMoveNotice = \`Order #\${activeOrder.order_number} moved to \${t.name}.\`;`,
      ],
      [
        "move notice (re-punch)",
        `          \`Order #\${target.orderNumber} is table par aa jayega — net aate hi move ho jayega.\`,` ,
        `          \`Order #\${target.orderNumber} is table par aa gaya hai.\`,` ,
      ],
      [
        "sent notice",
        `              ? \`✓ Till par pahuncha — \${table.name} · net aate hi server par jayega.\`
              : \`✓ Round save ho gaya — \${table.name} · net aate hi kitchen ko jayega.\`,` ,
        `              ? \`✓ Till par pahuncha — \${table.name}.\`
              : \`✓ Round save ho gaya — \${table.name}.\`,` ,
      ],
      [
        "cancel notice",
        `          ? \`✓ \${args.label} hat gaya — till ko net aate hi update milega.\`
          : \`✓ \${args.label} hat gaya — queued order se, net aate hi server par jayega.\`,` ,
        `          ? \`✓ \${args.label} hat gaya.\`
          : \`✓ \${args.label} hat gaya.\`,` ,
      ],
      [
        "saved strip text",
        `                ? \`\${queuedOrderCount} order save ho \${queuedOrderCount === 1 ? "gaya" : "gaye"} · \${formatPaisa(queuedTotal)}\${queuedActionCount > 0 ? \` · \${queuedActionCount} kaam save ho \${queuedActionCount === 1 ? "gaya" : "gaye"}\` : ""} — net aate hi kitchen ko \${queuedOrderCount === 1 && queuedActionCount === 0 ? "jayega" : "jayenge"}.\`
                : \`\${queuedActionCount} kaam save ho \${queuedActionCount === 1 ? "gaya" : "gaye"} — net aate hi \${queuedActionCount === 1 ? "jayega" : "jayenge"}.\`` ,
        `                ? \`\${queuedOrderCount} order save ho \${queuedOrderCount === 1 ? "gaya" : "gaye"} · \${formatPaisa(queuedTotal)}\${queuedActionCount > 0 ? \` · \${queuedActionCount} kaam save ho \${queuedActionCount === 1 ? "gaya" : "gaye"}\` : ""}.\`
                : \`\${queuedActionCount} kaam save ho \${queuedActionCount === 1 ? "gaya" : "gaye"}.\`` ,
      ],
    ]);
    for (const needle of [
      "net aate hi server",
      "net aate hi move",
      "net aate hi update",
      "net aate hi kitchen ko jayega",
      "net aate hi kitchen ko ${",
    ]) {
      if (src.includes(needle)) {
        fail(`WaiterApp: queued wording still present (${needle}) — failing loudly.`);
      }
    }
    if (src.includes("enqueueRaw(")) {
      fail("WaiterApp: enqueueRaw still present after patch — failing loudly.");
    }
    if (src.includes('"QUEUED"')) {
      fail("WaiterApp: QUEUED label still present after patch — failing loudly.");
    }
    writeFileSync(file, src);
    console.log("WaiterApp: actions land directly; QUEUED labels gone.");
  }
}

// ===========================================================================
// 6. Slip status labels — plain status words (layout untouched).
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "lib", "offline-slip.ts");
  const src = read(file);
  if (src === null) fail(`Cannot read offline-slip.ts (${file})`);
  if (src.includes("sale landed directly")) {
    console.log("offline-slip already patched — skipped.");
  } else {
    const out = applyEdits("offline-slip", src, [
      [
        "status label",
        `    status_label:
      op.finalStatus === "paid"
        ? OFFLINE_PAID_LABEL
        : \`\${op.finalStatus.toUpperCase()} · QUEUED TO SYNC\`,`,
        `    // Desktop (owner, Nov 29 2026): NO queued system — the
    // sale landed directly, so the slip carries the plain
    // status word only.
    status_label:
      op.finalStatus === "paid"
        ? OFFLINE_PAID_LABEL
        : op.finalStatus.toUpperCase(),`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("offline-slip: QUEUED TO SYNC label removed.");
  }
}

{
  const file = join(posRepo, "apps", "app", "lib", "offline-paid.ts");
  const src = read(file);
  if (src === null) fail(`Cannot read offline-paid.ts (${file})`);
  if (src.includes('OFFLINE_PAID_LABEL = "PAID"')) {
    console.log("offline-paid already patched — skipped.");
  } else {
    const out = applyEdits("offline-paid", src, [
      [
        "paid label",
        `export const OFFLINE_PAID_LABEL = "PAID · Net aate hi jayega";`,
        `// Desktop (owner, Nov 29 2026): NO queued system — a paid
// sale landed directly, so the label is the plain word.
export const OFFLINE_PAID_LABEL = "PAID";`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("offline-paid: paid label is plain PAID.");
  }
}

// ===========================================================================
// 7. KdsApp.tsx — queued label removed.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "kds", "KdsApp.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read KdsApp.tsx (${file})`);
  if (!src.includes("queued to sync")) {
    console.log("KdsApp already patched — skipped.");
  } else {
    const out = applyEdits("KdsApp", src, [
      [
        "paid label",
        `      ? "✓ Paid at the till — queued to sync"`,
        `      ? "✓ Paid at the till"`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("KdsApp: queued label removed.");
  }
}

// ===========================================================================
// 8. Shells — PendingRequestsStrip removed.
// ===========================================================================

for (const [rel, importLine] of [
  [
    join("apps", "app", "app", "components", "AppShell.tsx"),
    `import PendingRequestsStrip from "./PendingRequestsStrip";`,
  ],
  [
    join("apps", "app", "app", "platform", "AdminShell.tsx"),
    `import PendingRequestsStrip from "../components/PendingRequestsStrip";`,
  ],
]) {
  const file = join(posRepo, rel);
  const src = read(file);
  if (src === null) fail(`Cannot read ${rel} (${file})`);
  if (!src.includes("PendingRequestsStrip")) {
    console.log(`${rel} already patched — skipped.`);
    continue;
  }
  const out = applyEdits(rel, src, [
    ["strip import", importLine, ``],
    ["strip JSX", `            <PendingRequestsStrip />`, ``],
  ]);
  writeFileSync(file, out);
  console.log(`${rel}: PendingRequestsStrip removed.`);
}

// ===========================================================================
// 9. Held-ops notice + discount honesty notice — no queue wording.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "lib", "till-held-notice.ts");
  const src = read(file);
  if (src === null) fail(`Cannot read till-held-notice.ts (${file})`);
  if (!src.includes("held in the queue")) {
    console.log("till-held-notice already patched — skipped.");
  } else {
    const out = applyEdits("till-held-notice", src, [
      [
        "held notice",
        `  const items =
    total === 1 ? "1 queued item" : \`\${total} queued items\`;
  const was = total === 1 ? "was" : "were";
  const is = total === 1 ? "is" : "are";
  if (salesFailed + selfOrderFailed > 0) {
    return (
      \`\${items} \${was} rejected by the server and \${is} held in the queue — \` +
      \`"Retry held" sends the same thing again, so it will fail again. \` +
      \`Discard the held item from the queue strip and pay the order again — \` +
      \`a held sale goes back on the panel with Resume, then pay it again.\`
    );
  }
  return (
    \`\${items} \${was} rejected by the server and \${is} held in the queue — \` +
    \`tap "Retry held" after fixing the cause.\`
  );`,
        `  const items = total === 1 ? "1 item" : \`\${total} items\`;
  const was = total === 1 ? "was" : "were";
  if (salesFailed + selfOrderFailed > 0) {
    return (
      \`\${items} \${was} rejected by the server and could not be saved — \` +
      \`open the order from the orders list and pay it again.\`
    );
  }
  return (
    \`\${items} \${was} rejected by the server and could not be saved — \` +
    \`fix the cause (e.g. open a till session) and try again.\`
  );`,
      ],
      [
        "held sale hint",
        `export const HELD_SALE_RECOVERY_HINT =
  \`If the server refused it, "Retry held" sends the same thing again — \` +
  \`Resume the sale onto the panel and pay it again.\`;`,
        `export const HELD_SALE_RECOVERY_HINT =
  \`If the server refused it, open the order from the orders list and pay it again.\`;`,
      ],
      [
        "held self-order hint",
        `export const HELD_SELF_ORDER_RECOVERY_HINT =
  \`If the server refused it, "Retry held" sends the same thing again — \` +
  \`Discard it and place the order again.\`;`,
        `export const HELD_SELF_ORDER_RECOVERY_HINT =
  \`If the server refused it, place the order again.\`;`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("till-held-notice: queue wording removed.");
  }
}

{
  const file = join(posRepo, "apps", "app", "lib", "offline-discount-honesty.ts");
  const src = read(file);
  if (src === null) fail(`Cannot read offline-discount-honesty.ts (${file})`);
  if (!src.includes("offline sale sync nahi hogi")) {
    console.log("offline-discount-honesty already patched — skipped.");
  } else {
    const out = applyEdits("offline-discount-honesty", src, [
      [
        "missing PIN notice",
        `export const OFFLINE_APPROVAL_PIN_MISSING_NOTICE =
  "Ye discount supervisor PIN mangta hai — PIN ke baghair offline sale sync nahi hogi. PIN dalein ya discount hatayein. Cart waisa ka waisa hai.";`,
        `export const OFFLINE_APPROVAL_PIN_MISSING_NOTICE =
  "Ye discount supervisor PIN mangta hai — PIN ke baghair sale full price par save hogi. PIN dalein ya discount hatayein.";`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("offline-discount-honesty: notice reworded.");
  }
}

// ===========================================================================
// 8. Remaining queued wording in till surfaces.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read ClassicTillView.tsx (${file})`);
  if (!src.includes("net aate hi khulega")) {
    console.log("ClassicTillView already patched — skipped.");
  } else {
    const out = applyEdits("ClassicTillView", src, [
      [
        "local order detail notice",
        `      setDetailError("Ye order abhi server par nahi pahuncha — net aate hi khulega.");`,
        `      setDetailError("Ye order abhi server par nahi pahuncha — thodi der mein dobara try karein.");`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("ClassicTillView: queued wording removed.");
  }
}

{
  const file = join(posRepo, "apps", "app", "app", "till", "OfflineQueueStrips.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read OfflineQueueStrips.tsx (${file})`);
  if (!src.includes("Paid — queued to sync")) {
    console.log("OfflineQueueStrips already patched — skipped.");
  } else {
    const out = applyEdits("OfflineQueueStrips", src, [
      [
        "legacy op labels",
        `        ? "Paid — queued to sync"
        : q.op.finalStatus === "held"
          ? "Held — queued to sync"
          : "Sent to kitchen · unpaid — queued to sync";`,
        `        ? "Paid"
        : q.op.finalStatus === "held"
          ? "Held"
          : "Sent to kitchen · unpaid";`,
      ],
    ]);
    if (out.includes("Paid — queued to sync") || out.includes("Held — queued to sync")) {
      fail("OfflineQueueStrips: queued wording still present — failing loudly.");
    }
    writeFileSync(file, out);
    console.log("OfflineQueueStrips: queued wording removed.");
  }
}

// ===========================================================================
// 10. lib/session-outbox.ts — attendance clock-in/out queue OFF
//     (owner, Nov 29 ~19:59: attendance is marked by the
//     cashier/manager from their own account). The legacy
//     clock-op drain stays (older builds' ops land invisibly).
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "lib", "session-outbox.ts");
  const src = read(file);
  if (src === null) fail(`Cannot read session-outbox.ts (${file})`);
  if (src.includes("DESKTOP_NO_ATTENDANCE_QUEUE")) {
    console.log("session-outbox already patched — skipped.");
  } else {
    const out = applyEdits("session-outbox", src, [
      [
        "clock-in queue off",
        `export async function queueClockInOp(
  userId?: string | null,
  dayStart: string = DEFAULT_BUSINESS_DAY_START,
): Promise<boolean> {
  const existing = queuedClockIn(
    await sessionOutbox.all(),
    userId ?? undefined,
  );
  if (existing) return false;
  await sessionOutbox.enqueueSessionOp({
    kind: "clock_in",
    branchId: null,
    workDate: karachiWorkDate(new Date(), dayStart),
    ...(userId ? { userId } : {}),
  });
  return true;
}`,
        `export async function queueClockInOp(
  _userId?: string | null,
  _dayStart: string = DEFAULT_BUSINESS_DAY_START,
): Promise<boolean> {
  // DESKTOP_NO_ATTENDANCE_QUEUE (owner, Nov 29 2026): attendance
  // is marked by the cashier/manager from their own account —
  // clock-in lands directly or fails plainly; NOTHING is stored
  // on the device. The legacy clock-op drain still lands ops
  // queued by older builds (invisibly).
  return false;
}`,
      ],
      [
        "clock-out queue off",
        `export async function queueClockOutOp(
  userId?: string | null,
  dayStart: string = DEFAULT_BUSINESS_DAY_START,
): Promise<boolean> {
  const existing = queuedClockOut(
    await sessionOutbox.all(),
    userId ?? undefined,
  );
  if (existing) return false;
  await sessionOutbox.enqueueSessionOp({
    kind: "clock_out",
    branchId: null,
    workDate: karachiWorkDate(new Date(), dayStart),
    ...(userId ? { userId } : {}),
  });
  return true;
}`,
        `export async function queueClockOutOp(
  _userId?: string | null,
  _dayStart: string = DEFAULT_BUSINESS_DAY_START,
): Promise<boolean> {
  // DESKTOP_NO_ATTENDANCE_QUEUE (owner, Nov 29 2026): clock-out
  // lands directly or fails plainly; NOTHING is stored on the
  // device. The legacy clock-op drain still lands ops queued
  // by older builds (invisibly).
  return false;
}`,
      ],
    ]);
    writeFileSync(file, out);
    console.log("session-outbox: attendance queue off.");
  }
}

// ===========================================================================
// 11. AppShell.tsx — attendance lands directly or fails plainly;
//     queued shift banners removed.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read AppShell.tsx (${file})`);
  if (!src.includes("Shift start queued")) {
    console.log("AppShell attendance already patched — skipped.");
  } else {
    const out = applyEdits("AppShell-attendance", src, [
      [
        "clock queue imports",
        `  clockInOutTransport,
  queueClockInOp,
  queueClockOutOp,
  queuedClockIn,`,
        `  clockInOutTransport,
  queuedClockIn,`,
      ],
      [
        "start shift catch",
        `    } catch {
      // No connection: queue the shift-start instead of failing it
      // silently. One queued start is enough — a second tap
      // reuses it (queueClockInOp). The op carries my user id
      // (R2-NEW-7) so the sync starts MY shift, whoever drains it.
      await queueClockInOp(myUserId, dayStart);
      setClockInQueued(true);
    } finally {`,
        `    } catch {
      // Desktop (owner, Nov 29 2026 — NO saved/queued work
      // anywhere): nothing is stored on this device. Attendance
      // is marked from the account when connected; a failed
      // start says so plainly and staff tap Start shift again.
      setStartShiftError("no connection — try again when connected");
    } finally {`,
      ],
      [
        "end shift catch",
        `    } catch {
      // No connection: queue the end-shift instead of failing it.
      // One queued end-shift per user is enough — a second tap
      // reuses it (queueClockOutOp). The op carries my user id
      // (R2-NEW-7) so the sync ends MY shift, whoever drains it.
      // The op's workDate is the BUSINESS day of this tap, so a
      // 01:30 tap under a 06:00 start drains against the previous
      // day's shift, not a new day.
      await queueClockOutOp(myUserId, dayStart);
      setClockOutQueued(true);
      return { status: "queued" };
    } finally {`,
        `    } catch {
      // Desktop (owner, Nov 29 2026 — NO saved/queued work
      // anywhere): nothing is stored on this device. A failed
      // end-shift says so plainly; staff tap End shift again
      // when connected.
      setClockOutError("no connection — try again when connected");
      return { status: "error" };
    } finally {`,
      ],
      [
        "queued start banner",
        `            {clockInQueued && (
              <div
                role="status"
                className="border-t border-violet-500/25 bg-violet-500/[0.08] px-4 py-2 text-violet-200"
              >
                <p className="text-[13px] font-semibold">
                  Shift start queued — it will sync when the
                  connection returns, and your shift will start from
                  when you tapped Start shift.
                </p>
              </div>
            )}
`,
        ``,
      ],
      [
        "queued end banner",
        `            {clockOutQueued && !clockOutError && (
              <div
                role="status"
                className="border-t border-violet-500/25 bg-violet-500/[0.08] px-4 py-2 text-violet-200"
              >
                <p className="text-[13px] font-semibold">
                  Shift end queued — it will sync when the connection
                  returns, after the till&apos;s queued sales and session
                  close.
                </p>
              </div>
            )}
`,
        ``,
      ],
    ]);
    if (
      out.includes("Shift start queued — it will sync") ||
      out.includes("Shift end queued — it will sync")
    ) {
      fail("AppShell: queued shift wording still present — failing loudly.");
    }
    writeFileSync(file, out);
    console.log("AppShell: attendance direct, queued banners removed.");
  }
}

// ===========================================================================
// 12. MySectionApp.tsx — demands + stock counts: connected-only,
//     nothing stored on the device (owner, Nov 29 ~20:00). A
//     demand tapped while disconnected waits in MEMORY only and
//     sends the moment the connection is back (Connect popup);
//     counts fail plainly (typed work stays on screen / draft).
//     Queued strips removed; legacy drains stay invisible.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "my-section", "MySectionApp.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read MySectionApp.tsx (${file})`);
  if (src.includes("pendingDemandRef")) {
    console.log("MySectionApp no-queue already patched — skipped.");
  } else {
    let out = applyEdits("MySectionApp-noqueue", src, [
      [
        "clock imports",
        `import { queueClockInOp } from "@/lib/session-outbox";
import { useBusinessDayStart } from "@/lib/business-day-client";
`,
        ``,
      ],
      [
        "dayStart const",
        `  // Business-day start (schema 120) for the shift-start op's workDate.
  const dayStart = useBusinessDayStart();
`,
        ``,
      ],
      [
        "clockInToSend notice",
        `      setNotice("Shift started — sending your queued demands now.");`,
        `      setNotice("Shift started.");`,
      ],
      [
        "clockInToSend network branch",
        `      if (isNetworkFailure(e)) {
        await queueClockInOp(undefined, dayStart);
        setNotice(
          "Shift start queued — the demand will send once your shift opens.",
        );
      } else {`,
        `      if (isNetworkFailure(e)) {
        // Desktop (owner, Nov 29 2026 — NO saved/queued work
        // anywhere): nothing is stored on this device.
        setNotice("");
        setError(
          "Could not start the shift — no connection. Try again when connected.",
        );
      } else {`,
      ],
      [
        "clockInToSend deps",
        `  }, [clockingIn, drainDemands, dayStart]);`,
        `  }, [clockingIn, drainDemands]);`,
      ],
      [
        "count save network branch",
        `      if (isNetworkFailure(e)) {
        const box = stockOutboxRef.current;
        if (box) {
          await box.enqueue({
            kind: "count_save",
            clientRef: newStockClientRef(),
            countId: countDetail.count.id,
            scope: "my-section",
            lines: payload,
            seen: countDetail.lines.map((l) => ({
              ingredientId: l.ingredient_id,
              countedQty: l.counted_qty,
            })),
            label: \`Count save — \${countDetail.lines.length} lines\`,
          });
          setQueuedStockOps(box.list());
        }
        setNotice(
          "Disconnected from the till — the count is saved on this device and will send when the till connection returns.",
        );
        setError(null);
      } else {`,
        `      if (isNetworkFailure(e)) {
        // Desktop (owner, Nov 29 2026 — NO saved/queued work
        // anywhere): nothing is stored on this device. The
        // typed quantities stay on this screen (and in the
        // count draft); save again when connected.
        setNotice("");
        setError(
          "Could not save the count — no connection. Try again when connected.",
        );
      } else {`,
      ],
      [
        "count close network branch",
        `      if (isNetworkFailure(e)) {
        const box = stockOutboxRef.current;
        if (box) {
          const savedLines = countDetail.lines.map((l) => ({
            ingredientId: l.ingredient_id,
            countedQty: l.counted_qty,
          }));
          await box.enqueue({
            kind: "count_close",
            clientRef: newStockClientRef(),
            countId: countDetail.count.id,
            scope: "my-section",
            lines: savedLines,
            seen: savedLines,
            label: \`Count close — \${countDetail.lines.length} lines\`,
          });
          setQueuedStockOps(box.list());
        }
        setNotice(
          "Disconnected from the till — the count will close with the saved quantities when the till connection returns.",
        );
        setError(null);
      } else {`,
        `      if (isNetworkFailure(e)) {
        // Desktop (owner, Nov 29 2026 — NO saved/queued work
        // anywhere): nothing is stored on this device. Close
        // again when connected.
        setNotice("");
        setError(
          "Could not close the count — no connection. Try again when connected.",
        );
      } else {`,
      ],
      [
        "demand drain notice",
        `        \`Queued demand\${summary.created + summary.duplicates > 1 ? "s" : ""} sent — the owner has been notified.\`,`,
        `        \`Demand\${summary.created + summary.duplicates > 1 ? "s" : ""} sent — the owner has been notified.\`,`,
      ],
      [
        "demand success clears pending",
        `        clientSentAt: new Date().toISOString(),
      });
      setLines([]);`,
        `        clientSentAt: new Date().toISOString(),
      });
      pendingDemandRef.current = null;
      setLines([]);`,
      ],
      [
        "demand send network branch",
        `      if (isNetworkFailure(err)) {
        // Desktop app (owner, Nov 29 — reverses the Nov 28
        // connected-only rule): a demand must reach the cashier
        // in every condition, PC on or off. Offline it is saved
        // on this device and auto-sends on reconnect (server
        // dedupes on clientRef, migration 086) — staff never
        // re-sends by hand.
        const box = demandOutboxRef.current;
        if (box) {
          await box.enqueue({
            clientRef,
            lines: payload.map((l) => ({
              ingredientId: l.ingredientId,
              qty: l.qty,
              urgency: l.urgency,
            })),
            note: note.trim() || null,
          });
          setQueuedDemands(box.list());
        }
        setLines([]);
        setNote("");
        setNotice(
          "Demand bhej di gayi hai — PC on hotay hi cashier ko mil jayegi.",
        );
        setError(null);
        // Desktop (owner, Nov 29): the mobile is not connected
        // right now — say so plainly with a Connect button. The
        // demand above is already saved on this device and
        // auto-sends with its original time when the till PC
        // returns; Connect just reconnects immediately.
        setShowDemandConnectPrompt(true);
      } else {`,
        `      if (isNetworkFailure(err)) {
        // Desktop (owner, Nov 29 2026 — NO saved/queued work
        // anywhere): nothing is stored on this device and the
        // form stays as typed. The demand waits in memory and
        // sends the moment the connection is back; the popup
        // says so plainly with a Connect button that reconnects
        // at once.
        pendingDemandRef.current = {
          clientRef,
          lines: payload.map((l) => ({
            ingredientId: l.ingredientId,
            qty: l.qty,
            urgency: l.urgency,
          })),
          note: note.trim() || null,
          clientSentAt: new Date().toISOString(),
        };
        setNotice("");
        setError(null);
        setShowDemandConnectPrompt(true);
      } else {`,
      ],
      [
        "connect prompt text",
        `              apka mobile connect ni h — demand is mobile par
              mehfooz hai, PC on hotay hi cashier ko mil jayegi.
              Abhi connect karne ke liye Connect dabayein.`,
        `              apka mobile connect ni h — demand abhi nahi gayi.
              Connect dabayein, connect hotay hi demand chali
              jayegi.`,
      ],
      [
        "connect button completes pending demand",
        `                  setShowDemandConnectPrompt(false);
                }}`,
        `                  setShowDemandConnectPrompt(false);
                  void completePendingDemand();
                }}`,
      ],
      [
        "pending demand completion",
        `  async function submitDemand(e: React.FormEvent) {`,
        `  // Desktop (owner, Nov 29 2026 — NO saved/queued work
  // anywhere): a demand tapped while disconnected is NOT
  // stored on this device. It waits in MEMORY only (the form
  // stays as typed) and sends the moment the connection is
  // back — same clientRef, original send time. Close the app
  // and an unsent demand is gone, like any unsent form.
  const pendingDemandRef = useRef<{
    clientRef: string;
    lines: { ingredientId: string; qty: number; urgency: string }[];
    note: string | null;
    clientSentAt: string;
  } | null>(null);
  const pendingDemandSendingRef = useRef(false);
  const completePendingDemand = useCallback(async () => {
    const pending = pendingDemandRef.current;
    if (!pending || pendingDemandSendingRef.current) return;
    pendingDemandSendingRef.current = true;
    try {
      await apiPost("/api/inventory/demands", {
        lines: pending.lines,
        note: pending.note,
        clientRef: pending.clientRef,
        clientSentAt: pending.clientSentAt,
      });
      pendingDemandRef.current = null;
      setLines([]);
      setNote("");
      setNotice("Demand sent — the owner has been notified.");
      setError(null);
      await load(period);
    } catch (err) {
      if (!isNetworkFailure(err)) {
        // The server answered and refused — nothing is pending
        // anymore; show the plain reason.
        pendingDemandRef.current = null;
        setError(errorText(err, "Could not send the demand"));
      }
      // Network failure: still not connected — the demand stays
      // pending in memory; the next connection flip (or the
      // Connect tap) retries it.
    } finally {
      pendingDemandSendingRef.current = false;
    }
  }, [load, period]);
  useEffect(() => {
    if (connectedNow) {
      // Desktop (owner, Dec 3 2026): the connection healed —
      // the "Mobile Connect Nahi Hai" popup must close by
      // itself too, never wait for a tap while the demand
      // already auto-sent behind it.
      setShowDemandConnectPrompt(false);
      void completePendingDemand();
    }
  }, [connectedNow, completePendingDemand]);

  async function submitDemand(e: React.FormEvent) {`,
      ],
    ]);
    out = splice(
      "MySectionApp demand strip",
      out,
      `      {/* Queued demands — composed offline, waiting for the link.`,
      `      {queuedStockOps.length > 0 && (`,
      `      {queuedStockOps.length > 0 && (`,
    );
    out = splice(
      "MySectionApp stock strip",
      out,
      `      {queuedStockOps.length > 0 && (`,
      `      <div className="flex flex-wrap gap-2">
        {(
          [
            ["stock", "Stock"],`,
      `      <div className="flex flex-wrap gap-2">
        {(
          [
            ["stock", "Stock"],`,
    );
    if (
      out.includes('{queuedDemands.length} demand{queuedDemands.length > 1 ? "s" : ""} waiting to send') ||
      out.includes('{queuedStockOps.length} stock change{queuedStockOps.length > 1 ? "s" : ""} waiting to send') ||
      out.includes("Demand bhej di gayi hai") ||
      out.includes("queueClockInOp")
    ) {
      fail("MySectionApp: queued wording still present — failing loudly.");
    }
    writeFileSync(file, out);
    console.log("MySectionApp: demands + counts connected-only, strips removed.");
  }
}

// ===========================================================================
// 13. DemandsApp.tsx — demands + stock receipts: connected-only,
//     nothing stored on the device (owner, Nov 29 ~20:00).
//     Queued strips removed; legacy drains stay invisible.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "demands", "DemandsApp.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read DemandsApp.tsx (${file})`);
  if (src.includes("NO saved/queued work")) {
    console.log("DemandsApp no-queue already patched — skipped.");
  } else {
    let out = applyEdits("DemandsApp-noqueue", src, [
      [
        "queueStockOp off",
        `  const queueStockOp = useCallback(
    async (op: StockOpInput): Promise<StockOp | null> => {
      const box = stockOutboxRef.current;
      if (!box) return null;
      const saved = await box.enqueue({
        ...op,
        clientRef: newStockClientRef(),
      } as StockOpEnqueueInput);
      setQueuedStockOps(box.list());
      return saved;
    },
    [],
  );`,
        `  const queueStockOp = useCallback(
    async (_op: StockOpInput): Promise<StockOp | null> => {
      // Desktop (owner, Nov 29 2026 — NO saved/queued work
      // anywhere): stock receipts land directly or fail
      // plainly; nothing is stored on this device. Callers
      // show their plain failure when this returns null. The
      // outbox + drain stay only to land ops queued by OLD
      // builds (invisibly).
      return null;
    },
    [],
  );`,
      ],
      [
        "demand drain notice",
        `        \`Queued demand\${summary.created + summary.duplicates > 1 ? "s" : ""} sent — the owner has been notified.\`,`,
        `        \`Demand\${summary.created + summary.duplicates > 1 ? "s" : ""} sent — the owner has been notified.\`,`,
      ],
      [
        "submitDemand network branch",
        `      if (isNetworkFailure(e)) {
        // Desktop app (owner, Nov 29 — reverses the Nov 28
        // connected-only rule): a demand must reach the cashier
        // in every condition, PC on or off. Offline it is saved
        // on this device and auto-sends on reconnect (server
        // dedupes on clientRef, migration 086) — staff never
        // re-sends by hand. The picked section rides the op so
        // the drain sends it to the same section.
        const box = demandOutboxRef.current;
        if (box) {
          await box.enqueue({
            clientRef,
            lines: payload.map((l) => ({
              ingredientId: l.ingredientId,
              qty: l.qty,
              urgency: l.urgency,
            })),
            note: formNote.trim() || null,
            sectionId: formSection,
          });
          setQueuedDemands(box.list());
        }
        setFormLines([]);
        setFormNote("");
        flash("Demand bhej di gayi hai — PC on hotay hi cashier ko mil jayegi.");
      } else {`,
        `      if (isNetworkFailure(e)) {
        // Desktop (owner, Nov 29 2026 — NO saved/queued work
        // anywhere): nothing is stored on this device. The
        // form stays as typed; send again when connected.
        setError(
          "Could not create the demand — no connection. Try again when connected.",
        );
      } else {`,
      ],
    ]);
    out = splice(
      "DemandsApp demand strip",
      out,
      `      {/* Queued demands (G22) — composed offline, waiting for the`,
      `      {/* Queued stock receipts (offline 100%) — recorded offline,`,
      `      {/* Queued stock receipts (offline 100%) — recorded offline,`,
    );
    out = splice(
      "DemandsApp stock strip",
      out,
      `      {/* Queued stock receipts (offline 100%) — recorded offline,`,
      `      <div className="flex flex-wrap gap-2">
        {tabs.map(([t, label]) => (`,
      `      <div className="flex flex-wrap gap-2">
        {tabs.map(([t, label]) => (`,
    );
    if (out.includes("waiting to send") || out.includes("Demand bhej di gayi hai")) {
      fail("DemandsApp: queued wording still present — failing loudly.");
    }
    writeFileSync(file, out);
    console.log("DemandsApp: demands + receipts connected-only, strips removed.");
  }
}

// ===========================================================================
// 14. InventoryApp.tsx — stock ops: connected-only, nothing
//     stored on the device (owner, Nov 29 ~20:00). Queued
//     strip removed; legacy drain stays invisible.
// ===========================================================================

{
  const file = join(posRepo, "apps", "app", "app", "inventory", "InventoryApp.tsx");
  const src = read(file);
  if (src === null) fail(`Cannot read InventoryApp.tsx (${file})`);
  if (src.includes("NO saved/queued work")) {
    console.log("InventoryApp no-queue already patched — skipped.");
  } else {
    let out = applyEdits("InventoryApp-noqueue", src, [
      [
        "queueStockOp off",
        `  const queueStockOp = useCallback(
    async (op: StockOpInput): Promise<StockOp | null> => {
      const box = stockOutboxRef.current;
      if (!box) return null;
      const saved = await box.enqueue({
        ...op,
        clientRef: newStockClientRef(),
      } as StockOpEnqueueInput);
      setQueuedStockOps(box.list());
      return saved;
    },
    [],
  );`,
        `  const queueStockOp = useCallback(
    async (_op: StockOpInput): Promise<StockOp | null> => {
      // Desktop (owner, Nov 29 2026 — NO saved/queued work
      // anywhere): stock changes land directly or fail
      // plainly; nothing is stored on this device. Callers
      // show their plain failure when this returns null. The
      // outbox + drain stay only to land ops queued by OLD
      // builds (invisibly).
      return null;
    },
    [],
  );`,
      ],
      [
        "stock drain notice",
        `          \`Queued stock change\${summary.applied + summary.duplicates > 1 ? "s" : ""} sent — stock is up to date.\`,`,
        `          \`Stock change\${summary.applied + summary.duplicates > 1 ? "s" : ""} sent — stock is up to date.\`,`,
      ],
    ]);
    out = splice(
      "InventoryApp stock strip",
      out,
      `      {queuedStockOps.length > 0 && (`,
      `      <div className="flex flex-wrap items-end gap-3">
        <Field label="Branch">`,
      `      <div className="flex flex-wrap items-end gap-3">
        <Field label="Branch">`,
    );
    if (out.includes("waiting to send")) {
      fail("InventoryApp: queued wording still present — failing loudly.");
    }
    writeFileSync(file, out);
    console.log("InventoryApp: stock ops connected-only, strip removed.");
  }
}

console.log("Remove-queue-system patch done.");
