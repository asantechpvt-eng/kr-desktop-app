// Desktop-only item-cancellation patch (owner, Nov 28 2026:
// "item cancelation filhal owner k bgr e ho jay bss reeason k sath
// ho" — for now, cancellation happens WITHOUT the owner, just
// with a reason).
//
// Live rule (Nov 21): a post-KOT removal records a PENDING
// cancellation; the session cannot close until owner/manager
// approves from their own account. Desktop rule (this patch):
//   1. Server: recordItemCancellations inserts the row already
//      APPROVED (approved_by = the actor, approved_at = now()).
//      No pending rows are ever created, so the session-close
//      gate never blocks and no owner approval is needed. The
//      reason + audit entry are recorded exactly as before.
//   2. Till UI: the reason box becomes REQUIRED (the waiter
//      variant's mode) — no Skip; the cashier picks or types a
//      reason (one tap on a quick reason). Helper text no
//      longer mentions owner/manager approval.
//   3. Escape (owner, Nov 29 2026): the box trapped the
//      cashier — no ×, no way back out. Now the till removal
//      WAITS for the reason (the waiter pattern): the line
//      stays on the bill while the box is open; picking a
//      reason applies the stashed removal/reduction (the
//      reason rides the next save, exactly as before);
//      "Keep the item", the × button, or Esc backs out with
//      nothing removed and nothing recorded, and the next
//      removal asks again.
//
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-cancel-noapproval.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const libFile = join(posRepo, "apps", "app", "lib", "item-cancellations.ts");
const tillFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");
const dialogFile = join(
  posRepo,
  "apps",
  "app",
  "app",
  "components",
  "ItemCancellationReasonDialog.tsx",
);

const MARKER = "Desktop app (owner, Nov 28): rows land already approved";

const INSERT_ANCHOR = `      \`INSERT INTO item_cancellations
         (tenant_id, order_id, till_session_id, order_number,
          item_id, deal_id, item_name, variant_name, qty,
          unit_price_paisa, reason, removed_by, client_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id\`,`;

const INSERT_NEW = `      // Desktop app (owner, Nov 28): rows land already approved
      // (approved_by = the actor) — cancellation needs only a
      // reason, never owner approval, and never blocks the
      // session close. Live keeps the pending/approval flow.
      \`INSERT INTO item_cancellations
         (tenant_id, order_id, till_session_id, order_number,
          item_id, deal_id, item_name, variant_name, qty,
          unit_price_paisa, reason, removed_by, client_ref,
          status, approved_by, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          'approved', $12, now())
       RETURNING id\`,`;

const TILL_ANCHOR = `        <ItemCancellationReasonDialog
          itemLabel={cancelReasonItemLabel}
          onResolve={(reason) => {
            cancelReasonRef.current = reason;
            setCancelReasonOpen(false);
          }}
        />`;

const TILL_NEW = `        <ItemCancellationReasonDialog
          itemLabel={cancelReasonItemLabel}
          required
          onResolve={(reason) => {
            cancelReasonRef.current = reason;
            setCancelReasonOpen(false);
            // Desktop (owner, Nov 29 2026): the reason landed —
            // apply the removal/reduction that waited for it.
            const pending = pendingCancelEditRef.current;
            pendingCancelEditRef.current = null;
            if (pending) {
              setCart((cs) =>
                pending.clean <= 0
                  ? cs.filter((l) => l.key !== pending.key)
                  : cs.map((l) =>
                      l.key === pending.key ? { ...l, qty: pending.clean } : l,
                    ),
              );
              touch();
            }
          }}
          onCancel={() => {
            // Desktop (owner, Nov 29 2026): "Keep the item" —
            // the line stays on the bill, nothing is recorded,
            // and the next removal asks again.
            pendingCancelEditRef.current = null;
            cancelReasonAskedRef.current = false;
            setCancelReasonOpen(false);
          }}
        />`;

// The removal waits for the reason (owner, Nov 29 2026):
// stash the edit + return before setCart, and declare the ref.
const DEFER_ANCHOR = `      setCancelReasonOpen(true);
    }`;

const DEFER_NEW = `      // Desktop (owner, Nov 29 2026): the removal WAITS for the
      // reason — the line stays on the bill while the box is
      // open, so "Keep the item" (or × / Esc) backs out with
      // nothing removed and nothing recorded. Picking a reason
      // applies the stashed edit; the reason rides the next
      // save exactly as before.
      pendingCancelEditRef.current = { key, clean };
      setCancelReasonOpen(true);
      return;
    }`;

const REF_ANCHOR = `  const cancelReasonRef = useRef<string | null>(null);`;

const REF_NEW = `  const cancelReasonRef = useRef<string | null>(null);
  // Desktop (owner, Nov 29 2026): the removal/reduction waiting
  // on the reason box — applied when a reason resolves, dropped
  // when the cashier keeps the item.
  const pendingCancelEditRef = useRef<{ key: string; clean: number } | null>(null);`;

const DIALOG_TEXT_ANCHOR = `          {itemLabel} — the kitchen already had this order, so the removal is recorded for
          owner/manager approval. A reason helps them clear it faster.
          {required ? " A reason is needed for a waiter cancellation." : ""}`;

const DIALOG_TEXT_NEW = `          {itemLabel} — the kitchen already had this order, so the removal is recorded
          with your reason.
          {required ? " A reason is needed." : ""}`;

const DIALOG_KEEP_ANCHOR = `        {required && (
          <button
            type="button"
            onClick={() => (onCancel ? onCancel() : onResolve(null))}`;

const DIALOG_KEEP_NEW = `        {required && onCancel && (
          <button
            type="button"
            onClick={() => onCancel()}`;

// Escape (owner, Nov 29 2026): the × shows whenever an
// onCancel exists (till + waiter) and means "keep the item";
// Esc does the same. A required box with no onCancel still
// cannot be dismissed without a reason.
const DIALOG_CLOSE_ANCHOR = `          {!required && (
            <button
              type="button"
              onClick={() => onResolve(null)}
              aria-label="Close without a reason"`;

const DIALOG_CLOSE_NEW = `          {(!required || onCancel) && (
            <button
              type="button"
              onClick={() => (onCancel ? onCancel() : onResolve(null))}
              aria-label={onCancel ? "Keep the item — close" : "Close without a reason"}`;

const DIALOG_IMPORT_ANCHOR = `import { useState } from "react";`;

const DIALOG_IMPORT_NEW = `import { useEffect, useState } from "react";`;

const DIALOG_ESC_ANCHOR = `  const [customReason, setCustomReason] = useState("");`;

const DIALOG_ESC_NEW = `  const [customReason, setCustomReason] = useState("");

  // Desktop (owner, Nov 29 2026): Esc backs out of the box —
  // with an onCancel (till + waiter) it keeps the item;
  // without one it is the old skip. A required box with no
  // onCancel still cannot be dismissed without a reason.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (onCancel) onCancel();
      else if (!required) onResolve(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, onResolve, required]);`;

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

const lib = read(libFile);
const till = read(tillFile);
const dialog = read(dialogFile);
if (lib === null || till === null || dialog === null) {
  console.error("Cannot read item-cancellations.ts / TillApp.tsx / ItemCancellationReasonDialog.tsx");
  process.exit(1);
}

const libDone = lib.includes(MARKER);
const tillDone = till.includes(TILL_NEW);
const deferDone = till.includes("pendingCancelEditRef");
const dialogDone = dialog.includes(DIALOG_TEXT_NEW);
const dialogEscDone = dialog.includes("Keep the item — close");

// Validate every anchor BEFORE writing anything.
if (!libDone && count(lib, INSERT_ANCHOR) !== 1) {
  console.error("item-cancellations.ts INSERT anchor not found exactly once — upstream changed; failing loudly.");
  process.exit(1);
}
if (!tillDone && count(till, TILL_ANCHOR) !== 1) {
  console.error("TillApp.tsx dialog anchor not found exactly once — upstream changed; failing loudly.");
  process.exit(1);
}
if (!deferDone && (count(till, DEFER_ANCHOR) !== 1 || count(till, REF_ANCHOR) !== 1)) {
  console.error("TillApp.tsx defer anchors not found exactly once — upstream changed; failing loudly.");
  process.exit(1);
}
if (!dialogDone) {
  if (count(dialog, DIALOG_TEXT_ANCHOR) !== 1 || count(dialog, DIALOG_KEEP_ANCHOR) !== 1) {
    console.error("ItemCancellationReasonDialog anchors not found exactly once — upstream changed; failing loudly.");
    process.exit(1);
  }
}
if (!dialogEscDone) {
  if (
    count(dialog, DIALOG_CLOSE_ANCHOR) !== 1 ||
    count(dialog, DIALOG_IMPORT_ANCHOR) !== 1 ||
    count(dialog, DIALOG_ESC_ANCHOR) !== 1
  ) {
    console.error("ItemCancellationReasonDialog escape anchors not found exactly once — upstream changed; failing loudly.");
    process.exit(1);
  }
}

if (!libDone) {
  writeFileSync(libFile, lib.replace(INSERT_ANCHOR, INSERT_NEW));
  console.log("item-cancellations.ts: cancellations land approved (no owner gate).");
} else {
  console.log("item-cancellations.ts already patched — skipped.");
}

let tillOut = till;
if (!tillDone) tillOut = tillOut.replace(TILL_ANCHOR, TILL_NEW);
if (!deferDone) {
  tillOut = tillOut.replace(DEFER_ANCHOR, DEFER_NEW).replace(REF_ANCHOR, REF_NEW);
}
if (tillOut !== till) {
  writeFileSync(tillFile, tillOut);
  console.log("TillApp.tsx: cancellation reason required at the till; removal waits for the reason (Keep/×/Esc backs out).");
} else {
  console.log("TillApp.tsx already patched — skipped.");
}

let dialogOut = dialog;
if (!dialogDone) {
  dialogOut = dialogOut.replace(DIALOG_TEXT_ANCHOR, DIALOG_TEXT_NEW).replace(DIALOG_KEEP_ANCHOR, DIALOG_KEEP_NEW);
}
if (!dialogEscDone) {
  dialogOut = dialogOut
    .replace(DIALOG_CLOSE_ANCHOR, DIALOG_CLOSE_NEW)
    .replace(DIALOG_IMPORT_ANCHOR, DIALOG_IMPORT_NEW)
    .replace(DIALOG_ESC_ANCHOR, DIALOG_ESC_NEW);
}
if (dialogOut !== dialog) {
  writeFileSync(dialogFile, dialogOut);
  console.log("ItemCancellationReasonDialog.tsx: desktop wording + Keep only with onCancel + ×/Esc escape.");
} else {
  console.log("ItemCancellationReasonDialog.tsx already patched — skipped.");
}

console.log("Cancel no-approval patch done.");
