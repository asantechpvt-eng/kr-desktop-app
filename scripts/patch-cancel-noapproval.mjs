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
//      reason (one tap on a quick reason). The dialog's "Keep
//      the item" escape only renders when an onCancel is given
//      (waiter flow), so the till cashier cannot dismiss it
//      without a reason. Helper text no longer mentions
//      owner/manager approval.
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
          onResolve={(reason) => {`;

const TILL_NEW = `        <ItemCancellationReasonDialog
          itemLabel={cancelReasonItemLabel}
          required
          onResolve={(reason) => {`;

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
const dialogDone = dialog.includes(DIALOG_TEXT_NEW);

// Validate every anchor BEFORE writing anything.
if (!libDone && count(lib, INSERT_ANCHOR) !== 1) {
  console.error("item-cancellations.ts INSERT anchor not found exactly once — upstream changed; failing loudly.");
  process.exit(1);
}
if (!tillDone && count(till, TILL_ANCHOR) !== 1) {
  console.error("TillApp.tsx dialog anchor not found exactly once — upstream changed; failing loudly.");
  process.exit(1);
}
if (!dialogDone) {
  if (count(dialog, DIALOG_TEXT_ANCHOR) !== 1 || count(dialog, DIALOG_KEEP_ANCHOR) !== 1) {
    console.error("ItemCancellationReasonDialog anchors not found exactly once — upstream changed; failing loudly.");
    process.exit(1);
  }
}

if (!libDone) {
  writeFileSync(libFile, lib.replace(INSERT_ANCHOR, INSERT_NEW));
  console.log("item-cancellations.ts: cancellations land approved (no owner gate).");
} else {
  console.log("item-cancellations.ts already patched — skipped.");
}

if (!tillDone) {
  writeFileSync(tillFile, till.replace(TILL_ANCHOR, TILL_NEW));
  console.log("TillApp.tsx: cancellation reason required at the till.");
} else {
  console.log("TillApp.tsx already patched — skipped.");
}

if (!dialogDone) {
  writeFileSync(
    dialogFile,
    dialog.replace(DIALOG_TEXT_ANCHOR, DIALOG_TEXT_NEW).replace(DIALOG_KEEP_ANCHOR, DIALOG_KEEP_NEW),
  );
  console.log("ItemCancellationReasonDialog.tsx: desktop wording + Keep only with onCancel.");
} else {
  console.log("ItemCancellationReasonDialog.tsx already patched — skipped.");
}

console.log("Cancel no-approval patch done.");
