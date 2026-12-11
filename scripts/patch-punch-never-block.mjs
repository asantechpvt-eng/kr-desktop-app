// Desktop-only "punch never blocks" (owner HARD requirement,
// Nov 29 2026): the WHOLE punching path in the offline desktop
// build must never stop and never show an error popup — "order
// punch hona chahye kisi bhi soorat, order punching ni rukni
// chahye". The mismatch-never-block patch (06ad1ca) removed the
// total-mismatch family; this patch sweeps EVERY remaining
// blocking refusal/popup on the punch path:
//
//   server  POST /api/till/orders + PUT update + waiter create +
//           waiter rounds + POST /api/till/sync (offline_sale,
//           saved-order ops, waiter ops) + POST pay
//   client  TillApp saveOrder / queueOfflineSale / doPay +
//           WaiterApp sendRound
//
// Softening rules (desktop only; live is never patched):
//   - No/closed/stale/foreign till session or no open shift: the
//     order punches against a live session the desktop ensures
//     (re-home to an open session, else auto-open one with
//     float 0, audited as till.session.auto_opened_desktop).
//   - Any discount that cannot be honoured as sent (rule gone,
//     reason missing, coupon/loyalty gate, engine rejection,
//     approval PIN missing/wrong): the discount is DROPPED, the
//     order punches at full price, the drop is logged + warned
//     to the cashier as a non-blocking notice. Approval is never
//     granted silently — the discount simply does not apply.
//   - A line that cannot be priced (unknown item, bad variant/
//     addon): the line (or just the addon) is skipped, the rest
//     of the order punches. An unavailable item still punches
//     (the cashier rang it deliberately). Quantities clamp.
//   - Table/customer/zone/rider not found: punch without it.
//     Delivery address missing: punch with no address (added on
//     edit). Branch not found: the tenant's first active branch.
//   - Possible-duplicate: advisory only — the order punches, the
//     audit row stays, the cashier gets a notice, never a dialog.
//     The hard identity dedupe (clientRef) is untouched.
//   - Payment short at pay: the payment records, the order
//     stays open with the balance shown. Overpaid: capped at
//     the grand total. Credit without a customer / khata gates:
//     the money records and the skip is audited loudly.
//   - Offline landing: session problems re-home/auto-open, promo
//     problems land without the promo, payment-gate problems
//     land open with the payments recorded as partial.
//   - Client: every blocking modal/dialog on the punch path is
//     replaced with the inline notice line; the cart is never
//     lost.
//
// What still refuses (genuinely impossible, not business rules):
// auth (401/403 — login screen, not a punch popup), an order
// with literally zero priceable lines (NO_APPLICABLE_LINES —
// an order with no items cannot exist), editing/paying an
// already-settled (paid/voided) order, and structurally corrupt
// offline ops (no clientRef / no lines array — nothing exists
// to reconstruct). Even those never show a popup on desktop:
// the client keeps the cart and shows a small inline note.
//
// Usage: node scripts/patch-punch-never-block.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const appDir = join(posRepo, "apps", "app");
const helperFile = join(appDir, "lib", "desktop-never-block.ts");
const shiftCloseFile = join(appDir, "lib", "shift-close.ts");
const tillFile = join(appDir, "lib", "till.ts");
const tillOrdersFile = join(appDir, "lib", "till-orders.ts");
const tillOrdersRouteFile = join(appDir, "app", "api", "till", "orders", "route.ts");
const tillUpdateFile = join(appDir, "lib", "till-order-update.ts");
const waiterOrdersFile = join(appDir, "lib", "waiter-orders.ts");
const waiterOrdersRouteFile = join(appDir, "app", "api", "waiter", "orders", "route.ts");
const waiterRoundsRouteFile = join(appDir, "app", "api", "waiter", "orders", "[id]", "rounds", "route.ts");
const waiterSyncFile = join(appDir, "lib", "waiter-sync.ts");
const waiterOfflineFile = join(appDir, "lib", "waiter-offline.ts");
const offlineFile = join(appDir, "lib", "offline.ts");
const offlineGateFile = join(appDir, "lib", "offline-payment-gate.ts");
const offlineSavedFile = join(appDir, "lib", "offline-saved-orders.ts");
const offlineSavedCoreFile = join(appDir, "lib", "offline-saved-orders-core.ts");
const payRouteFile = join(appDir, "app", "api", "till", "orders", "[id]", "pay", "route.ts");
const tillAppFile = join(appDir, "app", "till", "TillApp.tsx");
const waiterAppFile = join(appDir, "app", "waiter", "WaiterApp.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

// ---------------------------------------------------------------------------
// New helper module: lib/desktop-never-block.ts (written once, idempotent).
// ---------------------------------------------------------------------------
const HELPER_CONTENT = `// Desktop punch never-block helpers (owner HARD requirement,
// Nov 29 2026): punching must never stop in the offline desktop
// build, in any case, and no error popup may ever appear. These
// helpers are used ONLY by the desktop-patched code paths (the
// patch-punch-never-block script wires them in); the live POS
// never carries this file. Every softened refusal leaves a loud
// server log line ([DESKTOP_PUNCH_NEVER_BLOCK]) and, where the
// cashier is present, a non-blocking notice string the client
// shows inline — never a modal.
import type { PoolClient } from "pg";
import { audit } from "@/lib/api";
import type { SessionClaims } from "@/lib/auth";
import {
  WAITER_FORBIDDEN_LINE_FIELDS,
  WAITER_FORBIDDEN_ORDER_FIELDS,
} from "@/lib/waiter-logic";

export const DESKTOP_PUNCH_MARKER = "[DESKTOP_PUNCH_NEVER_BLOCK]";

/** Record a softened refusal: the cashier sees it as a small
 *  inline notice after the save; the server log keeps it loud. */
export function desktopWarn(warnings: string[], msg: string): void {
  warnings.push(msg);
  console.error(\`\${DESKTOP_PUNCH_MARKER} \${msg}\`);
}

/** Log-only softening (offline landings, where no cashier waits). */
export function desktopLog(msg: string, detail?: unknown): void {
  console.error(
    \`\${DESKTOP_PUNCH_MARKER} \${msg}\`,
    detail !== undefined ? JSON.stringify(detail) : "",
  );
}

/** The branch an order punches on: the requested one when it is
 *  a real active branch, else the tenant's first active branch
 *  (the desktop runs one branch; a stale branch id from a cached
 *  screen must never stop a punch). Null only when the tenant
 *  has no active branch at all — then nothing can punch. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function desktopBranchId(
  client: PoolClient,
  branchId: string | null | undefined,
): Promise<string | null> {
  if (branchId && UUID_RE.test(branchId)) {
    const r = await client.query<{ id: string }>(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (r.rows[0]) return r.rows[0].id;
  }
  const any = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE is_active = true ORDER BY created_at ASC LIMIT 1",
  );
  return any.rows[0]?.id ?? null;
}

/** A till session the order can punch against — always:
 *  1. the preferred session when it is open on the current
 *     business day (whoever opened it — the desktop is one
 *     till PC, and a second cashier's drawer must not refuse
 *     the punch);
 *  2. the opener's own open session today on the branch;
 *  3. any open session today on the branch;
 *  4. a freshly auto-opened session (float 0), audited as
 *     till.session.auto_opened_desktop so the books can see
 *     exactly where the money landed. */
export async function ensureDesktopTillSession(
  client: PoolClient,
  session: SessionClaims,
  opts: {
    branchId: string;
    preferredSessionId?: string | null;
    openerUserId?: string | null;
  },
): Promise<{ sessionId: string; autoOpened: boolean; rehomed: boolean }> {
  const opener = opts.openerUserId ?? session.userId;
  if (opts.preferredSessionId && UUID_RE.test(opts.preferredSessionId)) {
    const pref = await client.query<{
      id: string;
      status: string;
      is_current_day: boolean;
    }>(
      \`SELECT id, status,
              ((opened_at AT TIME ZONE 'Asia/Karachi')::date = business_day_now()) AS is_current_day
         FROM till_sessions WHERE id = $1 AND branch_id = $2\`,
      [opts.preferredSessionId, opts.branchId],
    );
    const row = pref.rows[0];
    if (row && row.status === "open" && row.is_current_day) {
      return { sessionId: row.id, autoOpened: false, rehomed: false };
    }
  }
  const openToday = async (openedBy: string | null) => {
    const r = await client.query<{ id: string }>(
      \`SELECT id FROM till_sessions
        WHERE branch_id = $1 AND status = 'open'
          AND (opened_at AT TIME ZONE 'Asia/Karachi')::date = business_day_now()
          \${openedBy ? "AND opened_by = $2" : ""}
        ORDER BY opened_at DESC LIMIT 1\`,
      openedBy ? [opts.branchId, openedBy] : [opts.branchId],
    );
    return r.rows[0]?.id ?? null;
  };
  const own = await openToday(opener);
  if (own) return { sessionId: own, autoOpened: false, rehomed: true };
  const any = await openToday(null);
  if (any) return { sessionId: any, autoOpened: false, rehomed: true };
  const ins = await client.query<{ id: string }>(
    \`INSERT INTO till_sessions (tenant_id, branch_id, opened_by, opening_float_paisa)
     VALUES ($1, $2, $3, 0) ON CONFLICT DO NOTHING RETURNING id\`,
    [session.tenantId, opts.branchId, opener],
  );
  let id = ins.rows[0]?.id ?? null;
  if (!id) id = await openToday(opener);
  if (!id) {
    throw new Error("desktop: could not ensure a till session for punching");
  }
  await audit(client, session, "till.session.auto_opened_desktop", "till_session", id, {
    branch_id: opts.branchId,
    opened_by: opener,
    preferred_session_id: opts.preferredSessionId ?? null,
  });
  desktopLog("till session auto-opened so punching never stops", {
    sessionId: id,
    branchId: opts.branchId,
  });
  return { sessionId: id, autoOpened: true, rehomed: true };
}

/** Strip the order-level fields a waiter body may never carry
 *  (desktop: silently removed instead of refusing the send). */
export function desktopStripWaiterForbidden(
  body: Record<string, unknown>,
): void {
  for (const f of WAITER_FORBIDDEN_ORDER_FIELDS) delete body[f];
}

/** Clean waiter lines instead of refusing them: forbidden line
 *  fields are stripped, a line with no menu item is dropped,
 *  an addon without a menu id is dropped. The rest punches. */
export function desktopSanitizeWaiterLines(
  lines: unknown,
): Record<string, unknown>[] {
  if (!Array.isArray(lines)) return [];
  const out: Record<string, unknown>[] = [];
  for (const raw of lines) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      desktopLog("waiter line was not an object — skipped");
      continue;
    }
    const line = { ...(raw as Record<string, unknown>) };
    for (const f of WAITER_FORBIDDEN_LINE_FIELDS) delete line[f];
    if (typeof line.itemId !== "string" || line.itemId.length === 0) {
      desktopLog("waiter line had no menu item — skipped");
      continue;
    }
    const addons = Array.isArray(line.addons) ? line.addons : [];
    line.addons = addons.filter((a) => {
      if (!a || typeof a !== "object" || Array.isArray(a)) return false;
      const ad = a as Record<string, unknown>;
      delete ad.price;
      delete ad.pricePaisa;
      return typeof ad.id === "string" && ad.id.length > 0;
    });
    out.push(line);
  }
  return out;
}
`;

// [file, find, replace, expectedCount]
const EDITS = [
  // ---- shift-close.ts: a missing clock-in never stops punching.
  [
    shiftCloseFile,
    `export async function hasOpenShift(
  client: PoolClient,
  userId: string,
): Promise<boolean> {
  // Owner exemption (owner order Oct 28, 2026): the shift`,
    `export async function hasOpenShift(
  client: PoolClient,
  userId: string,
): Promise<boolean> {
  // Desktop punch never-block (owner Nov 29 2026): a missing
  // clock-in must never stop an order from punching on the
  // desktop till — the punch proceeds and the shift state is
  // the manager's to reconcile, never the cashier's blocker.
  // (The live gate below is unreachable on desktop.)
  void client; void userId;
  return true;
  // Owner exemption (owner order Oct 28, 2026): the shift`,
    1,
  ],
];

// ---------------------------------------------------------------------------
// lib/till.ts — resolveLine: every per-line refusal softens.
// ---------------------------------------------------------------------------
EDITS.push(
  // import the desktop helpers
  [
    tillFile,
    `import { verifySupervisorPin } from "@/lib/pin";`,
    `import { verifySupervisorPin } from "@/lib/pin";
import { desktopLog, desktopWarn } from "@/lib/desktop-never-block";`,
    1,
  ],
  // PreparedOrder carries the warnings channel
  [
    tillFile,
    `  expectedMismatchPaisa: number;
}`,
    `  expectedMismatchPaisa: number;
  /** Desktop punch never-block (owner Nov 29 2026): every
   *  softened refusal on this order, in cashier words — the
   *  order punched anyway; these ride back as a non-blocking
   *  notice and are logged server-side. */
  desktopWarnings: string[];
}`,
    1,
  ],
  // resolveLine signature gains the warnings sink
  [
    tillFile,
    `async function resolveLine(
  client: PoolClient,
  config: BillingConfig,
  raw: RawLine,
  index: number,
  dealCtx: DealContext,
): Promise<{ engine: CartLineInput; meta: PreparedLineMeta } | SkippedLine | ApiFailure> {`,
    `async function resolveLine(
  client: PoolClient,
  config: BillingConfig,
  raw: RawLine,
  index: number,
  dealCtx: DealContext,
  warnings: string[],
): Promise<{ engine: CartLineInput; meta: PreparedLineMeta } | SkippedLine | ApiFailure> {`,
    1,
  ],
  // quantity shape: clamp, never refuse
  [
    tillFile,
    `  const qtyRaw = raw.qty;
  if (byWeight) {
    if (
      typeof qtyRaw !== "number" ||
      !Number.isFinite(qtyRaw) ||
      qtyRaw <= 0 ||
      qtyRaw > 5
    ) {
      return fail(400, {
        error: \`\${at}: weight lines need a weight in kg between 0.05 and 5 (50g to 5000g)\`,
      });
    }
  } else if (
    typeof qtyRaw !== "number" ||
    !Number.isFinite(qtyRaw) ||
    qtyRaw < 1 ||
    qtyRaw > 999 ||
    Math.abs(qtyRaw * 1000 - Math.round(qtyRaw * 1000)) > 1e-6
  ) {
    return fail(400, {
      error: \`\${at}: qty must be a number between 1 and 999 (at most 3 decimal places)\`,
    });
  }
  const qty = Math.round(qtyRaw * 1000) / 1000;`,
    `  const qtyRaw = raw.qty;
  // Desktop punch never-block: a malformed quantity clamps to
  // the nearest punchable value instead of refusing the line.
  let qtyClamped =
    typeof qtyRaw === "number" && Number.isFinite(qtyRaw)
      ? qtyRaw
      : byWeight
        ? 0.05
        : 1;
  qtyClamped = byWeight
    ? Math.min(5, Math.max(0.05, qtyClamped))
    : Math.min(999, Math.max(1, qtyClamped));
  if (qtyClamped !== qtyRaw) {
    desktopWarn(warnings, \`\${at}: quantity corrected (\${String(qtyRaw)} to \${qtyClamped})\`);
  }
  const qty = Math.round(qtyClamped * 1000) / 1000;`,
    1,
  ],
  // kotRound: default 1
  [
    tillFile,
    `  const kotRound = optInt(raw.kotRound, 1, 1, 99);
  if (kotRound === null) {
    return fail(400, { error: \`\${at}: kotRound must be a positive integer\` });
  }`,
    `  const kotRoundRaw = optInt(raw.kotRound, 1, 1, 99);
  const kotRound = kotRoundRaw ?? 1;
  if (kotRoundRaw === null) {
    desktopWarn(warnings, \`\${at}: KOT round corrected to 1\`);
  }`,
    1,
  ],
  // line discount: invalid → 0
  [
    tillFile,
    `  const lineDiscount = (() => {`,
    `  let lineDiscount = (() => {`,
    1,
  ],
  [
    tillFile,
    `  if (lineDiscount === null) {
    return fail(400, { error: \`\${at}: invalid line discount\` });
  }`,
    `  if (lineDiscount === null) {
    desktopWarn(warnings, \`\${at}: line discount was invalid — rung without it\`);
    lineDiscount = 0;
  }`,
    1,
  ],
  // item/deal references: invalid → skip line; both → item wins
  [
    tillFile,
    `  const itemId = raw.itemId ?? null;
  const dealId = raw.dealId ?? null;
  if (itemId !== null && !isUuid(itemId)) return fail(400, { error: \`\${at}: itemId is invalid\` });
  if (dealId !== null && !isUuid(dealId)) return fail(400, { error: \`\${at}: dealId is invalid\` });
  if (itemId && dealId) {
    return fail(400, { error: \`\${at}: give either itemId or dealId, not both\` });
  }`,
    `  const itemId = raw.itemId ?? null;
  let dealId = raw.dealId ?? null;
  if (itemId !== null && !isUuid(itemId)) {
    desktopWarn(warnings, \`\${at}: item reference was invalid — line skipped\`);
    return { skipped: true };
  }
  if (dealId !== null && !isUuid(dealId)) {
    desktopWarn(warnings, \`\${at}: deal reference was invalid — line skipped\`);
    return { skipped: true };
  }
  if (itemId && dealId) {
    desktopWarn(warnings, \`\${at}: both item and deal were given — the item was rung\`);
    dealId = null;
  }`,
    1,
  ],
  // deal qty: round
  [
    tillFile,
    `    // A deal is a package: it is never sold in fractions.
    if (!Number.isInteger(qty)) {
      return fail(400, { error: \`\${at}: qty must be an integer between 1 and 999\` });
    }`,
    `    // A deal is a package: it is never sold in fractions.
    const dealQty = Math.max(1, Math.round(qty));
    if (dealQty !== qty) {
      desktopWarn(warnings, \`\${at}: deal quantity rounded to \${dealQty}\`);
    }`,
    1,
  ],
  [
    tillFile,
    `        name: row.name,
        qty,`,
    `        name: row.name,
        qty: dealQty,`,
    1,
  ],
  // deal not found: skip line
  [
    tillFile,
    `    if (!row) return fail(400, { error: \`\${at}: deal not found\` });`,
    `    if (!row) {
      desktopWarn(warnings, \`\${at}: deal not found — line skipped\`);
      return { skipped: true };
    }`,
    1,
  ],
  // item not found: skip; unavailable: punch anyway
  [
    tillFile,
    `    const row = item.rows[0];
    if (!row) return fail(400, { error: \`\${at}: item not found\` });
    if (!row.is_available) {
      return fail(400, { error: \`\${at}: item "\${row.name}" is not available\` });
    }`,
    `    const row = item.rows[0];
    if (!row) {
      desktopWarn(warnings, \`\${at}: item not found — line skipped\`);
      return { skipped: true };
    }
    if (!row.is_available) {
      // Desktop punch never-block: the cashier rang it
      // deliberately (it was on their screen) — it punches.
      desktopWarn(warnings, \`\${at}: "\${row.name}" is marked unavailable — rung anyway\`);
    }`,
    1,
  ],
  // by-weight on a non-weight item: normal line
  [
    tillFile,
    `    if (byWeight) {
      // Sell by weight (owner order, Nov 11 2026): the line carries`,
    `    if (byWeight && row.sell_by_weight !== true) {
      desktopWarn(warnings, \`\${at}: "\${row.name}" is not sold by weight — rung as a normal line\`);
    }
    if (byWeight && row.sell_by_weight === true) {
      // Sell by weight (owner order, Nov 11 2026): the line carries`,
    1,
  ],
  [
    tillFile,
    `      if (row.sell_by_weight !== true) {
        return fail(400, {
          error: \`\${at}: "\${row.name}" is not sold by weight. To sell it by grams, turn on 'Sell by weight' in the item's edit form.\`,
        });
      }
      const checkedWeight = validateWeightQty(qty, row.name, at);
      if ("error" in checkedWeight) {
        return fail(400, { error: checkedWeight.error });
      }
      lineQty = checkedWeight.qtyKg;`,
    `      const checkedWeight = validateWeightQty(qty, row.name, at);
      if ("error" in checkedWeight) {
        desktopWarn(warnings, checkedWeight.error);
        lineQty = Math.min(5, Math.max(0.05, qty));
      } else {
        lineQty = checkedWeight.qtyKg;
      }`,
    1,
  ],
  [
    tillFile,
    `      variantName = weightVariantName(checkedWeight.grams);`,
    `      variantName = weightVariantName(Math.round(lineQty * 1000));`,
    1,
  ],
  // fractional qty on a non-partial item: round
  [
    tillFile,
    `      const checkedQty = validateLineQty(qty, row.allow_partial_qty === true, row.name, at);
      if ("error" in checkedQty) {
        return fail(400, { error: checkedQty.error });
      }
      lineQty = checkedQty.qty;`,
    `      const checkedQty = validateLineQty(qty, row.allow_partial_qty === true, row.name, at);
      if ("error" in checkedQty) {
        desktopWarn(warnings, checkedQty.error);
        lineQty = Math.max(1, Math.round(qty));
      } else {
        lineQty = checkedQty.qty;
      }`,
    1,
  ],
  // variant: invalid/not found → base price
  [
    tillFile,
    `      if (raw.variantId !== undefined && raw.variantId !== null) {
        if (!isUuid(raw.variantId)) return fail(400, { error: \`\${at}: variantId is invalid\` });`,
    `      if (raw.variantId !== undefined && raw.variantId !== null && !isUuid(raw.variantId)) {
        desktopWarn(warnings, \`\${at}: variant reference was invalid — base price rung\`);
      }
      if (raw.variantId !== undefined && raw.variantId !== null && isUuid(raw.variantId)) {`,
    1,
  ],
  [
    tillFile,
    `        const v = variant.rows[0];
        if (!v) return fail(400, { error: \`\${at}: variant not found for this item\` });
        variantId = v.id;
        variantName = v.name;
        if (v.price_paisa !== null) basePricePaisa = v.price_paisa;
        else variantDeltaPaisa = v.price_delta_paisa;`,
    `        const v = variant.rows[0];
        if (!v) {
          desktopWarn(warnings, \`\${at}: variant not found for this item — base price rung\`);
        } else {
          variantId = v.id;
          variantName = v.name;
          if (v.price_paisa !== null) basePricePaisa = v.price_paisa;
          else variantDeltaPaisa = v.price_delta_paisa;
        }`,
    1,
  ],
  // edited rate: invalid → menu price
  [
    tillFile,
    `      const unitPricePaisa = optInt(raw.unitPricePaisa, -1, 1, 100_000_000);
      if (unitPricePaisa === null || unitPricePaisa < 0) {
        return fail(400, { error: \`\${at}: unitPricePaisa is invalid\` });
      }
      const editedBase = unitPricePaisa - variantDeltaPaisa;
      if (editedBase < 0) {
        return fail(400, {
          error: \`\${at}: unitPricePaisa is below the variant adjustment\`,
        });
      }
      basePricePaisa = editedBase;`,
    `      const unitPricePaisa = optInt(raw.unitPricePaisa, -1, 1, 100_000_000);
      if (unitPricePaisa === null || unitPricePaisa < 0) {
        desktopWarn(warnings, \`\${at}: edited rate was invalid — menu price rung\`);
      } else {
        const editedBase = unitPricePaisa - variantDeltaPaisa;
        if (editedBase < 0) {
          desktopWarn(warnings, \`\${at}: edited rate below the variant adjustment — menu price rung\`);
        } else {
          basePricePaisa = editedBase;
        }
      }`,
    1,
  ],
  // addons: malformed → none / skip entry / skip addon
  [
    tillFile,
    `    const rawAddons = raw.addons ?? [];
    if (!Array.isArray(rawAddons)) {
      return fail(400, { error: \`\${at}: addons must be an array\` });
    }`,
    `    let rawAddons = raw.addons ?? [];
    if (!Array.isArray(rawAddons)) {
      desktopWarn(warnings, \`\${at}: addons were malformed — rung without addons\`);
      rawAddons = [];
    }`,
    1,
  ],
  [
    tillFile,
    `    for (const rawAddon of rawAddons as RawLine[]) {
      if (!rawAddon || typeof rawAddon !== "object") {
        return fail(400, { error: \`\${at}: addon entries must be objects\` });
      }
      const addonQty = optInt(rawAddon.qty, 1, 1, 99);
      if (addonQty === null) return fail(400, { error: \`\${at}: addon qty is invalid\` });
      if (rawAddon.id !== undefined && rawAddon.id !== null) {
        if (!isUuid(rawAddon.id)) return fail(400, { error: \`\${at}: addon id is invalid\` });`,
    `    for (const rawAddon of rawAddons as RawLine[]) {
      if (!rawAddon || typeof rawAddon !== "object") {
        desktopWarn(warnings, \`\${at}: an addon entry was malformed — skipped\`);
        continue;
      }
      const addonQtyRaw = optInt(rawAddon.qty, 1, 1, 99);
      const addonQty = addonQtyRaw ?? 1;
      if (addonQtyRaw === null) {
        desktopWarn(warnings, \`\${at}: addon quantity corrected to 1\`);
      }
      if (rawAddon.id !== undefined && rawAddon.id !== null) {
        if (!isUuid(rawAddon.id)) {
          desktopWarn(warnings, \`\${at}: addon reference was invalid — addon skipped\`);
          continue;
        }`,
    1,
  ],
  [
    tillFile,
    `        const a = addon.rows[0];
        if (!a) return fail(400, { error: \`\${at}: addon not found\` });
        if (!a.is_active) return fail(400, { error: \`\${at}: addon "\${a.name}" is not active\` });
        if (!attachedGroupIds || !attachedGroupIds.has(a.group_id)) {
          return fail(400, {
            error: \`\${at}: addon "\${a.name}" is not available for this item\`,
          });
        }`,
    `        const a = addon.rows[0];
        if (!a) {
          desktopWarn(warnings, \`\${at}: addon not found — skipped\`);
          continue;
        }
        if (!a.is_active) {
          desktopWarn(warnings, \`\${at}: addon "\${a.name}" is not active — skipped\`);
          continue;
        }
        if (!attachedGroupIds || !attachedGroupIds.has(a.group_id)) {
          desktopWarn(warnings, \`\${at}: addon "\${a.name}" is not available for this item — skipped\`);
          continue;
        }`,
    1,
  ],
  [
    tillFile,
    `        if (!name || price === null) {
          return fail(400, { error: \`\${at}: free addons need a name and a price\` });
        }`,
    `        if (!name || price === null) {
          desktopWarn(warnings, \`\${at}: a free addon had no name or price — skipped\`);
          continue;
        }`,
    1,
  ],
  // free line: round qty, default name, no price → skip
  [
    tillFile,
    `  if (!Number.isInteger(qty)) {
    return fail(400, { error: \`\${at}: qty must be an integer between 1 and 999\` });
  }
  const name = reqString(raw.name, 160);
  if (!name) return fail(400, { error: \`\${at}: free lines need a name\` });
  const price = priceToPaisa({ price: raw.price, pricePaisa: raw.pricePaisa });
  if (price === null) {
    return fail(400, { error: \`\${at}: free lines need a price (rupees) or pricePaisa\` });
  }`,
    `  const freeQty = Math.max(1, Math.round(qty));
  if (freeQty !== qty) {
    desktopWarn(warnings, \`\${at}: quantity rounded to \${freeQty}\`);
  }
  const name = reqString(raw.name, 160) ?? "Miscellaneous";
  const price = priceToPaisa({ price: raw.price, pricePaisa: raw.pricePaisa });
  if (price === null) {
    desktopWarn(warnings, \`\${at}: free line had no price — skipped\`);
    return { skipped: true };
  }`,
    1,
  ],
  [
    tillFile,
    `      name,
      qty,`,
    `      name,
      qty: freeQty,`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/till.ts — prepareOrder: discount gates drop, never refuse.
// ---------------------------------------------------------------------------
EDITS.push(
  // lines gate: >100 truncates; empty stays the one genuine refusal
  [
    tillFile,
    `  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0 || rawLines.length > 100) {
    return fail(400, { error: "lines must be a non-empty array (max 100)" });
  }
  const config = await loadBillingConfig(client, orderType);`,
    `  const rawLinesAll = body.lines;
  if (!Array.isArray(rawLinesAll) || rawLinesAll.length === 0) {
    return fail(400, { error: "lines must be a non-empty array (max 100)" });
  }
  const desktopWarnings: string[] = [];
  const rawLines = rawLinesAll.slice(0, 100);
  if (rawLinesAll.length > 100) {
    desktopWarn(desktopWarnings, "Order had more than 100 lines — the first 100 were rung");
  }
  const config = await loadBillingConfig(client, orderType);`,
    1,
  ],
  // non-object line: skip; resolveLine gets the warnings sink
  [
    tillFile,
    `    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(400, { error: \`Line \${i + 1}: must be an object\` });
    }
    const resolved = await resolveLine(client, config, raw as RawLine, i, dealCtx);`,
    `    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      desktopWarn(desktopWarnings, \`Line \${i + 1}: was malformed — skipped\`);
      continue;
    }
    const resolved = await resolveLine(client, config, raw as RawLine, i, dealCtx, desktopWarnings);`,
    1,
  ],
  // selection raws become mutable so MULTIPLE_DISCOUNTS can drop all
  [
    tillFile,
    `  const ruleIdRaw = body.discountRuleId ?? null;
  const manualRaw = body.discount ?? null;
  const couponRaw = body.couponCode ?? null;
  const loyaltyRaw = body.loyaltyRedeemPoints ?? null;`,
    `  let ruleIdRaw = body.discountRuleId ?? null;
  let manualRaw = body.discount ?? null;
  let couponRaw = body.couponCode ?? null;
  let loyaltyRaw = body.loyaltyRedeemPoints ?? null;`,
    1,
  ],
  [
    tillFile,
    `  if (selectionsGiven > 1) {
    return fail(400, {
      error: "Give only one discount: discountRuleId, discount, couponCode or loyaltyRedeemPoints",
      code: "MULTIPLE_DISCOUNTS",
    });
  }`,
    `  if (selectionsGiven > 1) {
    desktopWarn(desktopWarnings, "More than one discount was given — rung without a discount");
    ruleIdRaw = null;
    manualRaw = null;
    couponRaw = null;
    loyaltyRaw = null;
  }`,
    1,
  ],
  // campaign code blocker: code ignored, order punches
  [
    tillFile,
    `          const blocker = campaignCodeBlocker(campaign, dealCtx.moment);
          if (blocker) return fail(400, blocker);
          codeCampaign = toEngineCampaign(campaign);
          campaignCodeConsumed = true;`,
    `          const blocker = campaignCodeBlocker(campaign, dealCtx.moment);
          if (blocker) {
            desktopWarn(desktopWarnings, "Campaign code did not apply — rung without it");
            campaignCodeConsumed = true;
          } else {
            codeCampaign = toEngineCampaign(campaign);
            campaignCodeConsumed = true;
          }`,
    1,
  ],
  // discount reason: invalid/not found → ignored (the discount
  // itself then drops at the reason-required gate below)
  [
    tillFile,
    `  if (body.discountReasonId !== undefined && body.discountReasonId !== null) {
    if (!isUuid(body.discountReasonId)) {
      return fail(400, { error: "discountReasonId is invalid" });
    }
    const reason = await client.query(
      "SELECT id FROM discount_reasons WHERE id = $1 AND is_active = true",
      [body.discountReasonId],
    );
    if (reason.rowCount === 0) {
      return fail(400, { error: "Discount reason not found" });
    }
    discountReasonId = body.discountReasonId;
  }`,
    `  if (body.discountReasonId !== undefined && body.discountReasonId !== null) {
    if (!isUuid(body.discountReasonId)) {
      desktopWarn(desktopWarnings, "Discount reason reference was invalid — ignored");
    } else {
      const reason = await client.query(
        "SELECT id FROM discount_reasons WHERE id = $1 AND is_active = true",
        [body.discountReasonId],
      );
      if (reason.rowCount === 0) {
        desktopWarn(desktopWarnings, "Discount reason not found — ignored");
      } else {
        discountReasonId = body.discountReasonId;
      }
    }
  }`,
    1,
  ],
  // dropDiscount helper + labeled block around the selection chain
  [
    tillFile,
    `  let couponId: string | null = null;
  let loyaltyPoints = 0;`,
    `  let couponId: string | null = null;
  let loyaltyPoints = 0;
  // Desktop punch never-block: a discount that cannot be
  // honoured as sent is dropped whole — the order punches at
  // full price and the cashier is told, inline. Approval is
  // never granted silently; the discount simply does not apply.
  const dropDiscount = (msg: string) => {
    desktopWarn(desktopWarnings, msg);
    selection = null;
    discountRuleId = null;
    discountName = null;
    discountSource = null;
    couponId = null;
    loyaltyPoints = 0;
  };`,
    1,
  ],
  [
    tillFile,
    `  if (ruleIdRaw !== null) {
    if (!isUuid(ruleIdRaw)) return fail(400, { error: "discountRuleId is invalid" });`,
    `  discountSelection: {
  if (ruleIdRaw !== null) {
    if (!isUuid(ruleIdRaw)) {
      dropDiscount("Discount rule reference was invalid — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `    const r = rule.rows[0];
    if (!r) return fail(400, { error: "Discount rule not found" });`,
    `    const r = rule.rows[0];
    if (!r) {
      dropDiscount("Discount rule not found — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  // manual discount shape gates
  [
    tillFile,
    `    if (typeof manualRaw !== "object" || Array.isArray(manualRaw)) {
      return fail(400, { error: "discount must be an object" });
    }
    const m = manualRaw as RawLine;
    const mType = m.type;
    if (mType !== "percent" && mType !== "fixed") {
      return fail(400, { error: "discount.type must be \\"percent\\" or \\"fixed\\"" });
    }`,
    `    if (typeof manualRaw !== "object" || Array.isArray(manualRaw)) {
      dropDiscount("Discount was malformed — rung at full price");
      break discountSelection;
    }
    const m = manualRaw as RawLine;
    const mType = m.type;
    if (mType !== "percent" && mType !== "fixed") {
      dropDiscount("Discount type was invalid — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100) {
        return fail(400, { error: "discount.valuePercent must be between 0 and 100" });
      }`,
    `      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100) {
        dropDiscount("Discount percent was invalid — rung at full price");
        break discountSelection;
      }`,
    1,
  ],
  [
    tillFile,
    `      if (v === null || v <= 0) {
        return fail(400, { error: "discount fixed value must be positive" });
      }`,
    `      if (v === null || v <= 0) {
        dropDiscount("Discount amount was invalid — rung at full price");
        break discountSelection;
      }`,
    1,
  ],
  // coupon gates
  [
    tillFile,
    `    if (!(await featureEnabledInContext(client, "loyalty"))) {
      return fail(400, {
        error: "Coupons are part of Loyalty & Coupons, which is not enabled for this restaurant",
        code: "FEATURE_DISABLED",
        feature: "loyalty",
      });
    }
    if (typeof couponRaw !== "string" || couponRaw.trim().length === 0) {
      return fail(400, { error: "couponCode must be a non-empty string", code: "COUPON_INVALID" });
    }`,
    `    if (!(await featureEnabledInContext(client, "loyalty"))) {
      dropDiscount("Coupons are not enabled — rung at full price");
      break discountSelection;
    }
    if (typeof couponRaw !== "string" || couponRaw.trim().length === 0) {
      dropDiscount("Coupon code was invalid — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `    if (!c) {
      return fail(400, {
        error: \`Coupon "\${code}" was not found\`,
        code: "COUPON_NOT_FOUND",
      });
    }
    if (!c.is_active) {
      return fail(400, {
        error: \`Coupon "\${code}" is not active\`,
        code: "COUPON_INACTIVE",
      });
    }`,
    `    if (!c) {
      dropDiscount(\`Coupon "\${code}" was not found — rung at full price\`);
      break discountSelection;
    }
    if (!c.is_active) {
      dropDiscount(\`Coupon "\${code}" is not active — rung at full price\`);
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `    if (fromMs !== null && nowMs < fromMs) {
      return fail(400, {
        error: \`Coupon "\${code}" is not valid yet (starts \${new Date(fromMs).toISOString()})\`,
        code: "COUPON_NOT_YET_VALID",
      });
    }
    if (toMs !== null && nowMs > toMs) {
      return fail(400, {
        error: \`Coupon "\${code}" has expired\`,
        code: "COUPON_EXPIRED",
      });
    }
    if (afterLinesPaisa < c.min_bill_paisa) {
      return fail(400, {
        error: \`Coupon "\${code}" needs a bill of at least \${c.min_bill_paisa} paisa; this bill is \${afterLinesPaisa} paisa\`,
        code: "COUPON_MIN_BILL_NOT_MET",
        minBillPaisa: c.min_bill_paisa,
        billPaisa: afterLinesPaisa,
      });
    }`,
    `    if (fromMs !== null && nowMs < fromMs) {
      dropDiscount(\`Coupon "\${code}" is not valid yet — rung at full price\`);
      break discountSelection;
    }
    if (toMs !== null && nowMs > toMs) {
      dropDiscount(\`Coupon "\${code}" has expired — rung at full price\`);
      break discountSelection;
    }
    if (afterLinesPaisa < c.min_bill_paisa) {
      dropDiscount(\`Coupon "\${code}" needs a bigger bill — rung at full price\`);
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `      if ((used.rows[0]?.n ?? 0) >= c.usage_limit) {
        return fail(400, {
          error: \`Coupon "\${code}" has reached its usage limit\`,
          code: "COUPON_USAGE_EXHAUSTED",
        });
      }`,
    `      if ((used.rows[0]?.n ?? 0) >= c.usage_limit) {
        dropDiscount(\`Coupon "\${code}" has reached its usage limit — rung at full price\`);
        break discountSelection;
      }`,
    1,
  ],
  [
    tillFile,
    `      if (customerId === null) {
        return fail(400, {
          error: \`Coupon "\${code}" is limited per customer — attach a customer to the order first\`,
          code: "COUPON_CUSTOMER_REQUIRED",
        });
      }
      if (!isUuid(customerId)) {
        return fail(400, { error: "customerId is invalid" });
      }`,
    `      if (customerId === null) {
        dropDiscount(\`Coupon "\${code}" needs a customer — rung at full price\`);
        break discountSelection;
      }
      if (!isUuid(customerId)) {
        dropDiscount("Customer reference was invalid — coupon dropped, rung at full price");
        break discountSelection;
      }`,
    1,
  ],
  [
    tillFile,
    `      if ((usedBy.rows[0]?.n ?? 0) >= c.per_customer_limit) {
        return fail(400, {
          error: \`This customer has already used coupon "\${code}" the maximum number of times\`,
          code: "COUPON_CUSTOMER_LIMIT_REACHED",
        });
      }`,
    `      if ((usedBy.rows[0]?.n ?? 0) >= c.per_customer_limit) {
        dropDiscount(\`Coupon "\${code}" limit reached for this customer — rung at full price\`);
        break discountSelection;
      }`,
    1,
  ],
  // loyalty gates
  [
    tillFile,
    `    if (!Number.isInteger(loyaltyRaw) || (loyaltyRaw as number) <= 0) {
      return fail(400, {
        error: "loyaltyRedeemPoints must be a positive integer",
        code: "LOYALTY_INVALID_POINTS",
      });
    }
    const requestedPoints = loyaltyRaw as number;
    const customerId = body.customerId ?? null;
    if (customerId === null) {
      return fail(400, {
        error: "Loyalty points belong to a customer — attach a customer to the order first",
        code: "LOYALTY_CUSTOMER_REQUIRED",
      });
    }
    if (!isUuid(customerId)) {
      return fail(400, { error: "customerId is invalid" });
    }`,
    `    if (!Number.isInteger(loyaltyRaw) || (loyaltyRaw as number) <= 0) {
      dropDiscount("Loyalty points were invalid — rung at full price");
      break discountSelection;
    }
    const requestedPoints = loyaltyRaw as number;
    const customerId = body.customerId ?? null;
    if (customerId === null) {
      dropDiscount("Loyalty points need a customer — rung at full price");
      break discountSelection;
    }
    if (!isUuid(customerId)) {
      dropDiscount("Customer reference was invalid — loyalty dropped, rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `    if (
      !settings.enabled ||
      !(await featureEnabledInContext(client, "loyalty"))
    ) {
      return fail(400, {
        error: "Loyalty is not enabled for this restaurant",
        code: "LOYALTY_DISABLED",
      });
    }`,
    `    if (
      !settings.enabled ||
      !(await featureEnabledInContext(client, "loyalty"))
    ) {
      dropDiscount("Loyalty is not enabled — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `    if (cust.rowCount === 0) {
      return fail(400, { error: "Customer not found" });
    }`,
    `    if (cust.rowCount === 0) {
      dropDiscount("Loyalty customer not found — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `    if (requestedPoints < settings.min_redeem_points) {
      return fail(400, {
        error: \`At least \${settings.min_redeem_points} points must be redeemed at once (you asked for \${requestedPoints})\`,
        code: "LOYALTY_MIN_REDEEM",
        balancePoints: balance,
        minRedeemPoints: settings.min_redeem_points,
      });
    }`,
    `    if (requestedPoints < settings.min_redeem_points) {
      dropDiscount("Too few loyalty points to redeem — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  [
    tillFile,
    `      return fail(400, {
        error: \`The customer has \${balance} loyalty points — \${requestedPoints} cannot be redeemed\`,
        code: "LOYALTY_INSUFFICIENT_POINTS",
        balancePoints: balance,
        requestedPoints,
      });`,
    `      dropDiscount("Not enough loyalty points — rung at full price");
      break discountSelection;`,
    1,
  ],
  [
    tillFile,
    `    if (pointsToUse < settings.min_redeem_points) {
      return fail(400, {
        error: \`This bill (\${afterLinesPaisa} paisa) is too small to redeem the minimum \${settings.min_redeem_points} points\`,
        code: "LOYALTY_BILL_TOO_SMALL",
        balancePoints: balance,
      });
    }`,
    `    if (pointsToUse < settings.min_redeem_points) {
      dropDiscount("Bill too small for loyalty redemption — rung at full price");
      break discountSelection;
    }`,
    1,
  ],
  // close the labeled block after the loyalty branch
  [
    tillFile,
    `      name: discountName,
    };
  }

  // Every discount carries a reason`,
    `      name: discountName,
    };
  }
  }

  // Every discount carries a reason`,
    1,
  ],
  // reason required → drop discount
  [
    tillFile,
    `  if (selection && discountSource !== "coupon" && discountSource !== "loyalty" && discountReasonId === null) {
    return fail(400, {
      error: "A discount reason is required for every discount",
      code: "DISCOUNT_REASON_REQUIRED",
    });
  }`,
    `  if (selection && discountSource !== "coupon" && discountSource !== "loyalty" && discountReasonId === null) {
    dropDiscount("Discount needs a reason — rung at full price");
  }`,
    1,
  ],
  // delivery fee invalid → configured fee
  [
    tillFile,
    `      const v = optInt(body.deliveryFeePaisa, -1, 0, 100_000_000);
      if (v === null || v < 0) {
        return fail(400, { error: "deliveryFeePaisa must be a non-negative integer" });
      }
      deliveryFeePaisa = v;`,
    `      const v = optInt(body.deliveryFeePaisa, -1, 0, 100_000_000);
      if (v === null || v < 0) {
        desktopWarn(desktopWarnings, "Delivery fee was invalid — the configured fee was used");
        deliveryFeePaisa = config.deliveryFeePaisa;
      } else {
        deliveryFeePaisa = v;
      }`,
    1,
  ],
  // percent overrides: invalid/not allowed → ignored
  [
    tillFile,
    `  if (isFailure(servicePercentOverride)) return servicePercentOverride;`,
    `  if (isFailure(servicePercentOverride)) {
    desktopWarn(desktopWarnings, "Service percent override was invalid — ignored");
    servicePercentOverride = null;
  }`,
    1,
  ],
  [
    tillFile,
    `  if (isFailure(taxPercentOverride)) return taxPercentOverride;`,
    `  if (isFailure(taxPercentOverride)) {
    desktopWarn(desktopWarnings, "Tax percent override was invalid — ignored");
    taxPercentOverride = null;
  }`,
    1,
  ],
  [
    tillFile,
    `  if (
    (servicePercentOverride !== null || taxPercentOverride !== null) &&
    !(await featureEnabledInContext(client, "desi_till_layout"))
  ) {
    return fail(400, {
      error: "Per-bill percent overrides are only available on the Desi till",
      code: "PERCENT_OVERRIDE_NOT_ALLOWED",
    });
  }`,
    `  if (
    (servicePercentOverride !== null || taxPercentOverride !== null) &&
    !(await featureEnabledInContext(client, "desi_till_layout"))
  ) {
    desktopWarn(desktopWarnings, "Percent overrides are not available here — ignored");
    servicePercentOverride = null;
    taxPercentOverride = null;
  }`,
    1,
  ],
  // engine-rejected discount → recompute at full price
  [
    tillFile,
    `  let bill = computeBill(engineInput);
  let discountApprovedBy: string | null = null;

  if (bill.discount.status === "rejected") {
    return fail(400, { error: bill.discount.message, code: bill.discount.code });
  }`,
    `  let bill = computeBill(engineInput);
  let discountApprovedBy: string | null = null;

  if (bill.discount.status === "rejected") {
    desktopLog("engine rejected the discount — rung at full price", {
      code: bill.discount.code,
      message: bill.discount.message,
    });
    dropDiscount("Discount did not apply — rung at full price");
    bill = computeBill({ ...engineInput, discount: null });
  }`,
    1,
  ],
  // approval: no/wrong PIN → discount drops (never granted silently)
  [
    tillFile,
    `  } else if (bill.discount.status === "approval_required") {
    const pin = body.approvalPin;
    if (typeof pin !== "string" || pin.length === 0) {
      return fail(402, {
        error: \`Discount "\${bill.discount.name}" requires supervisor approval\`,
        code: "APPROVAL_REQUIRED",
        requiresApproval: true,
        discountPreviewPaisa: bill.discount.amountPaisa,
      });
    }
    const approver = await verifySupervisorPin(client, pin);
    if (!approver) return fail(401, { error: "Incorrect supervisor PIN" });
    discountApprovedBy = approver.userId;
    bill = computeBill({ ...engineInput, discountApprovalGranted: true });
  }`,
    `  } else if (bill.discount.status === "approval_required") {
    const pin = body.approvalPin;
    const approver =
      typeof pin === "string" && pin.length > 0
        ? await verifySupervisorPin(client, pin)
        : null;
    if (!approver) {
      dropDiscount(\`Discount "\${bill.discount.name}" needs supervisor approval — rung at full price\`);
      bill = computeBill({ ...engineInput, discount: null });
    } else {
      discountApprovedBy = approver.userId;
      bill = computeBill({ ...engineInput, discountApprovalGranted: true });
    }
  }`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/till.ts — prepareOrder return + prepareAppendRound + appendRoundToOrder.
// ---------------------------------------------------------------------------
EDITS.push(
  // prepareOrder returns the warnings
  [
    tillFile,
    `    roundOffPaisa: requestedRoundOff,
    payableTotalPaisa,
    expectedMismatchPaisa,
  };`,
    `    roundOffPaisa: requestedRoundOff,
    payableTotalPaisa,
    expectedMismatchPaisa,
    desktopWarnings,
  };`,
    1,
  ],
  // AppendRoundResult carries warnings
  [
    tillFile,
    `  /** Schema 044: the order's stored per-bill percent overrides,
   *  carried through the re-price unchanged. */
  servicePercentOverride: number | null;
  taxPercentOverride: number | null;
}`,
    `  /** Schema 044: the order's stored per-bill percent overrides,
   *  carried through the re-price unchanged. */
  servicePercentOverride: number | null;
  taxPercentOverride: number | null;
  /** Desktop punch never-block: softened refusals on this round. */
  desktopWarnings: string[];
}`,
    1,
  ],
  // prepareAppendRound order type learns discount_name
  [
    tillFile,
    `    discount_source?: string | null;
    delivery_fee_paisa: number;
    /** Schema 044: per-bill percent overrides recorded when the`,
    `    discount_source?: string | null;
    discount_name?: string | null;
    delivery_fee_paisa: number;
    /** Schema 044: per-bill percent overrides recorded when the`,
    1,
  ],
  // coupon/loyalty orders still grow rounds (discount carries as fixed)
  [
    tillFile,
    `  if (order.discount_source === "loyalty" || order.discount_source === "coupon") {
    return fail(400, {
      error: \`This order carries a \${order.discount_source} discount that only the till can settle — new rounds are blocked until the cashier settles or re-rings it\`,
      code: "PROMOTION_DISCOUNT_LOCKED",
    });
  }`,
    `  const desktopWarnings: string[] = [];
  // Desktop punch never-block: a coupon/loyalty order still
  // grows rounds — the stored discount amount carries over as
  // a fixed discount (kept whole) instead of blocking the round.
  const promotionLocked =
    order.discount_source === "loyalty" || order.discount_source === "coupon";
  if (promotionLocked) {
    desktopWarn(desktopWarnings, "This order's discount was kept as a fixed amount for the new round");
  }`,
    1,
  ],
  // round lines gate: >100 truncates
  [
    tillFile,
    `  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0 || rawLines.length > 100) {
    return fail(400, { error: "lines must be a non-empty array (max 100)" });
  }
  const config = await loadBillingConfig(client, order.type);`,
    `  const rawLinesAll = body.lines;
  if (!Array.isArray(rawLinesAll) || rawLinesAll.length === 0) {
    return fail(400, { error: "lines must be a non-empty array (max 100)" });
  }
  const rawLines = rawLinesAll.slice(0, 100);
  if (rawLinesAll.length > 100) {
    desktopWarn(desktopWarnings, "Round had more than 100 lines — the first 100 were rung");
  }
  const config = await loadBillingConfig(client, order.type);`,
    1,
  ],
  // round line loop: skip malformed, pass warnings
  [
    tillFile,
    `    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(400, { error: \`Line \${i + 1}: must be an object\` });
    }
    const resolved = await resolveLine(
      client,
      config,
      { ...(raw as RawLine), kotRound: newRound },
      i,
      dealCtx,
    );`,
    `    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      desktopWarn(desktopWarnings, \`Line \${i + 1}: was malformed — skipped\`);
      continue;
    }
    const resolved = await resolveLine(
      client,
      config,
      { ...(raw as RawLine), kotRound: newRound },
      i,
      dealCtx,
      desktopWarnings,
    );`,
    1,
  ],
  // carry-over helper before the selection build
  [
    tillFile,
    `  let selection: DiscountSelection | null = null;
  let discountRuleId: string | null = null;
  let discountReasonId: string | null = order.discount_reason_id;
  let discountName: string | null = null;`,
    `  let selection: DiscountSelection | null = null;
  let discountRuleId: string | null = null;
  let discountReasonId: string | null = order.discount_reason_id;
  let discountName: string | null = null;
  // Desktop punch never-block: the order's stored non-campaign
  // discount amount as a fixed selection — the round punches
  // and the discount the table already agreed to stays whole.
  const carryOverSelection = (): DiscountSelection | null =>
    manualLevelDiscount > 0
      ? {
          kind: "manual",
          discountType: "fixed",
          valuePaisa: manualLevelDiscount,
          name: order.discount_name ?? "Discount",
        }
      : null;`,
    1,
  ],
  // rule gone / manual locked → carry over
  [
    tillFile,
    `    const r = rule.rows[0];
    if (!r) {
      return fail(400, {
        error: "This order's discount rule no longer exists — the cashier must settle it at the till",
        code: "DISCOUNT_RULE_GONE",
      });
    }
    discountRuleId = r.id;
    discountName = r.name;
    if (discountReasonId === null) discountReasonId = r.reason_id;
    const iso = (v: Date | string | null) =>
      v === null ? null : v instanceof Date ? v.toISOString() : String(v);
    selection = {
      kind: "rule",
      rule: {
        id: r.id,
        name: r.name,
        discountType: r.discount_type,
        valuePercent: r.value_percent,
        valuePaisa: r.value_paisa,
        minBillPaisa: r.min_bill_paisa,
        capPaisa: r.cap_paisa,
        requiresApproval: r.requires_approval,
        isActive: r.is_active,
        validFrom: iso(r.valid_from),
        validTo: iso(r.valid_to),
      },
    };
  } else if (manualLevelDiscount > 0) {
    return fail(400, {
      error: "This order carries a manual discount that only the till can adjust — new rounds are blocked until the cashier settles or re-rings it",
      code: "MANUAL_DISCOUNT_LOCKED",
    });
  }`,
    `    const r = rule.rows[0];
    if (!r) {
      desktopWarn(desktopWarnings, "This order's discount rule no longer exists — the discount amount was kept");
      selection = carryOverSelection();
      discountName = order.discount_name ?? "Discount";
    } else {
      discountRuleId = r.id;
      discountName = r.name;
      if (discountReasonId === null) discountReasonId = r.reason_id;
      const iso = (v: Date | string | null) =>
        v === null ? null : v instanceof Date ? v.toISOString() : String(v);
      selection = {
        kind: "rule",
        rule: {
          id: r.id,
          name: r.name,
          discountType: r.discount_type,
          valuePercent: r.value_percent,
          valuePaisa: r.value_paisa,
          minBillPaisa: r.min_bill_paisa,
          capPaisa: r.cap_paisa,
          requiresApproval: r.requires_approval,
          isActive: r.is_active,
          validFrom: iso(r.valid_from),
          validTo: iso(r.valid_to),
        },
      };
    }
  } else if (manualLevelDiscount > 0) {
    // Desktop punch never-block: a manual/coupon/loyalty
    // discount carries over as its stored fixed amount.
    selection = carryOverSelection();
    discountName = order.discount_name ?? "Discount";
  }`,
    1,
  ],
  // round bill: rejected/approval → carry-over recompute
  [
    tillFile,
    `  const bill = computeBill({
    lines: engineLines,
    discount: selection,
    campaigns: roundCampaigns,
    promotionsStacking: config.promotionsStacking,
    discountApprovalGranted: order.discount_approved_by !== null,
    serviceCharges: config.serviceCharges,
    servicePercentOverride,
    taxPercentOverride,
    deliveryFeePaisa: order.delivery_fee_paisa ?? 0,
    rounding: config.rounding,
    evaluatedAt: new Date().toISOString(),
  });
  if (bill.discount.status === "rejected") {
    return fail(400, { error: bill.discount.message, code: bill.discount.code });
  }
  if (bill.discount.status === "approval_required") {
    // The rule needs approval and none is on record for this order.
    const pin = body.approvalPin;
    if (typeof pin !== "string" || pin.length === 0) {
      return fail(402, {
        error: \`Discount "\${bill.discount.name}" requires supervisor approval\`,
        code: "APPROVAL_REQUIRED",
        requiresApproval: true,
        discountPreviewPaisa: bill.discount.amountPaisa,
      });
    }
    const approver = await verifySupervisorPin(client, pin);
    if (!approver) return fail(401, { error: "Incorrect supervisor PIN" });
    const approved = computeBill({
      lines: engineLines,
      discount: selection,
      campaigns: roundCampaigns,
      promotionsStacking: config.promotionsStacking,
      discountApprovalGranted: true,
      serviceCharges: config.serviceCharges,
      servicePercentOverride,
      taxPercentOverride,
      deliveryFeePaisa: order.delivery_fee_paisa ?? 0,
      rounding: config.rounding,
      evaluatedAt: new Date().toISOString(),
    });
    return {
      bill: approved,
      newLineMeta,
      firstNewIndex: existingLines.length,
      newRound,
      discountRuleId,
      discountReasonId,
      discountName,
      discountApprovedBy: approver.userId,
      campaignApplications: approved.campaigns.applications,
      servicePercentOverride,
      taxPercentOverride,
    };
  }`,
    `  const roundBillInput = (
    discount: DiscountSelection | null,
    granted: boolean,
  ) => ({
    lines: engineLines,
    discount,
    campaigns: roundCampaigns,
    promotionsStacking: config.promotionsStacking,
    discountApprovalGranted: granted,
    serviceCharges: config.serviceCharges,
    servicePercentOverride,
    taxPercentOverride,
    deliveryFeePaisa: order.delivery_fee_paisa ?? 0,
    rounding: config.rounding,
    evaluatedAt: new Date().toISOString(),
  });
  let bill = computeBill(
    roundBillInput(selection, order.discount_approved_by !== null),
  );
  if (bill.discount.status === "rejected") {
    desktopLog("round discount rejected — carried over as fixed", {
      code: bill.discount.code,
      message: bill.discount.message,
    });
    desktopWarn(desktopWarnings, "Discount was kept as a fixed amount for this round");
    selection = carryOverSelection();
    discountRuleId = null;
    discountName = order.discount_name ?? discountName;
    bill = computeBill(roundBillInput(selection, true));
  }
  if (bill.discount.status === "approval_required") {
    // The rule needs approval and none is on record for this order.
    const pin = body.approvalPin;
    const approver =
      typeof pin === "string" && pin.length > 0
        ? await verifySupervisorPin(client, pin)
        : null;
    if (!approver) {
      desktopWarn(desktopWarnings, \`Discount "\${bill.discount.name}" needs supervisor approval — kept as a fixed amount\`);
      selection = carryOverSelection();
      discountRuleId = null;
      bill = computeBill(roundBillInput(selection, true));
    } else {
      const approved = computeBill(roundBillInput(selection, true));
      return {
        bill: approved,
        newLineMeta,
        firstNewIndex: existingLines.length,
        newRound,
        discountRuleId,
        discountReasonId,
        discountName,
        discountApprovedBy: approver.userId,
        campaignApplications: approved.campaigns.applications,
        servicePercentOverride,
        taxPercentOverride,
        desktopWarnings,
      };
    }
  }`,
    1,
  ],
  // final round return carries warnings
  [
    tillFile,
    `    discountApprovedBy:
      bill.discount.status === "applied" ? order.discount_approved_by : null,
    campaignApplications: bill.campaigns.applications,
    servicePercentOverride,
    taxPercentOverride,
  };`,
    `    discountApprovedBy:
      bill.discount.status === "applied" ? order.discount_approved_by : null,
    campaignApplications: bill.campaigns.applications,
    servicePercentOverride,
    taxPercentOverride,
    desktopWarnings,
  };`,
    1,
  ],
  // appendRoundToOrder surfaces the warnings
  [
    tillFile,
    `): Promise<
  | { detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>; tickets: KotTicketRow[]; round: number }
  | ApiFailure
> {`,
    `): Promise<
  | { detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>; tickets: KotTicketRow[]; round: number; desktopWarnings: string[] }
  | ApiFailure
> {`,
    1,
  ],
  [
    tillFile,
    `  return { detail, tickets, round: prepared.newRound };`,
    `  return { detail, tickets, round: prepared.newRound, desktopWarnings: prepared.desktopWarnings };`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/till-orders.ts — createTillOrder never refuses a punch.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    tillOrdersFile,
    `import {
  findOrderByClientRef,`,
    `import {
  desktopBranchId,
  desktopWarn,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";
import {
  findOrderByClientRef,`,
    1,
  ],
  [
    tillOrdersFile,
    `export type TillCreateResult =
  | {
      detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>;
      tickets: KotTicketRow[];
      alreadyExisted: false;
    }
  | {
      detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>;
      tickets: KotTicketRow[];
      alreadyExisted: true;
    }
  | ApiFailure;`,
    `export type TillCreateResult =
  | {
      detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>;
      tickets: KotTicketRow[];
      alreadyExisted: false;
      /** Desktop punch never-block: softened refusals on this order. */
      desktopWarnings: string[];
    }
  | {
      detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>;
      tickets: KotTicketRow[];
      alreadyExisted: true;
      desktopWarnings: string[];
    }
  | ApiFailure;`,
    1,
  ],
  // branch + session: fall back / ensure, never refuse
  [
    tillOrdersFile,
    `  const type = (body.type as string | undefined) ?? "takeaway";
  const status = (body.status as string | undefined) ?? "open";
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [body.branchId],
  );
  if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });

  const till = await client.query(
    \`SELECT *,
              (business_day_of(opened_at)
                = business_day_now()) AS is_current_day,
              (business_day_of(opened_at)::text) AS opened_day
         FROM till_sessions WHERE id = $1\`,
    [body.tillSessionId],
  );
  const tillRow = till.rows[0];
  if (!tillRow) return fail(400, { error: "Till session not found" });
  if (tillRow.status !== "open") {
    return fail(400, { error: "This till session is closed — open a new session to sell" });
  }
  if (tillRow.branch_id !== body.branchId) {
    return fail(400, { error: "Till session belongs to a different branch" });
  }
  if (tillRow.opened_by !== session.userId) {
    return fail(403, { error: "This till session belongs to another cashier" });
  }
  // A session left open from a previous BUSINESS day never
  // authorizes new orders (owner order Oct 28, 2026): the cashier
  // must close it and open a fresh session for today. The check
  // is on the tenant's business day (schema 120), the same day
  // the order's trading_day uses — a session opened late at night
  // belongs to the business day it opened in, not its UTC date.
  if (!tillRow.is_current_day) {
    return fail(409, {
      error: \`This till session is from \${tillRow.opened_day} — close it and open a fresh session for today before taking new orders\`,
      code: TILL_SESSION_STALE_CODE,
    });
  }`,
    `  const type = (body.type as string | undefined) ?? "takeaway";
  const status = (body.status as string | undefined) ?? "open";
  const desktopWarnings: string[] = [];
  // Desktop punch never-block: the branch falls back to the
  // tenant's first active branch, and the till session is
  // ensured (re-homed to an open one, else auto-opened) — a
  // missing/closed/stale/foreign drawer never stops a punch.
  // The only remaining refusal is a tenant with no active
  // branch at all, where no order can exist.
  const branchId = await desktopBranchId(
    client,
    typeof body.branchId === "string" ? body.branchId : null,
  );
  if (!branchId) return fail(400, { error: "Branch not found" });
  if (branchId !== body.branchId) {
    desktopWarn(desktopWarnings, "Branch was corrected to the active branch");
  }
  const ensured = await ensureDesktopTillSession(client, session, {
    branchId,
    preferredSessionId:
      typeof body.tillSessionId === "string" ? body.tillSessionId : null,
  });
  const tillSessionId = ensured.sessionId;
  // The ensured session is proven current-day, so its business day
  // IS today — re-read its opened day for the month-close guard
  // below (upstream reads tillRow.opened_day; the old session
  // resolution block that defined tillRow is replaced above).
  // Patch repair Dec 11 2026 (2.54.0, POS pin 2ae950cf): without
  // this, tsc fails "Cannot find name 'tillRow'".
  const tillRow = (
    await client.query<{ opened_day: string }>(
      \`SELECT (business_day_of(opened_at)::text) AS opened_day FROM till_sessions WHERE id = $1\`,
      [tillSessionId],
    )
  ).rows[0];
  if (!tillRow) return fail(400, { error: "Till session not found" });
  if (ensured.autoOpened) {
    desktopWarn(desktopWarnings, "Till session was auto-opened for this order");
  } else if (ensured.rehomed) {
    desktopWarn(desktopWarnings, "Order was rung on the open till session");
  }`,
    1,
  ],
  // identity hit carries warnings
  [
    tillOrdersFile,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true };
    }
  }
  if (body.tableId) {`,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, desktopWarnings };
    }
  }
  let tableId: string | null =
    typeof body.tableId === "string" && body.tableId ? body.tableId : null;
  if (tableId) {`,
    1,
  ],
  // table not found → no table
  [
    tillOrdersFile,
    `    const table = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [body.tableId, body.branchId],
    );
    if (table.rowCount === 0) {
      return fail(400, { error: "Table not found in this branch" });
    }`,
    `    const table = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [tableId, branchId],
    );
    if (table.rowCount === 0) {
      desktopWarn(desktopWarnings, "Table not found — rung without a table");
      tableId = null;
    }`,
    1,
  ],
  // customer not found → no customer
  [
    tillOrdersFile,
    `  let customerAddress: string | null = null;
  if (body.customerId) {
    const customer = await client.query(
      "SELECT id, address FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
      [body.customerId],
    );
    if (customer.rowCount === 0) {
      return fail(400, { error: "Customer not found" });
    }
    customerAddress = customer.rows[0].address ?? null;
  }`,
    `  let customerAddress: string | null = null;
  let customerId: string | null =
    typeof body.customerId === "string" && body.customerId ? body.customerId : null;
  if (customerId) {
    const customer = await client.query(
      "SELECT id, address FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
      [customerId],
    );
    if (customer.rowCount === 0) {
      desktopWarn(desktopWarnings, "Customer not found — rung without a customer");
      customerId = null;
    } else {
      customerAddress = customer.rows[0].address ?? null;
    }
  }`,
    1,
  ],
  // delivery: table ignored, phone truncated, address optional
  [
    tillOrdersFile,
    `  if (type === "delivery") {
    if (body.tableId) {
      return fail(400, { error: "A delivery order has no table" });
    }
    const rawPhone = body.deliveryPhone;
    if (rawPhone !== undefined && rawPhone !== null) {
      if (typeof rawPhone !== "string") {
        return fail(400, { error: "deliveryPhone must be a string" });
      }
      const phone = rawPhone.trim();
      if (phone.length > 30) {
        return fail(400, { error: "deliveryPhone must be at most 30 characters" });
      }
      // An empty typed phone is no phone — just typing must work,
      // and the number is never validated as a mobile (trim only).
      deliveryPhone = phone.length > 0 ? phone : null;
    }
    const rawAddress = body.deliveryAddress;
    if (rawAddress !== undefined && rawAddress !== null) {
      if (typeof rawAddress !== "string" || rawAddress.trim().length === 0 || rawAddress.length > 1000) {
        return fail(400, { error: "deliveryAddress must be a non-empty string" });
      }
      deliveryAddress = rawAddress.trim();
    } else {
      deliveryAddress = customerAddress;
    }
    if (!deliveryAddress) {
      return fail(400, { error: "A delivery order needs a delivery address — type one above." });
    }
  }`,
    `  if (type === "delivery") {
    if (tableId) {
      desktopWarn(desktopWarnings, "Delivery order had a table — table ignored");
      tableId = null;
    }
    const rawPhone = body.deliveryPhone;
    if (rawPhone !== undefined && rawPhone !== null) {
      if (typeof rawPhone !== "string") {
        desktopWarn(desktopWarnings, "Delivery phone was invalid — rung without it");
      } else {
        const phone = rawPhone.trim().slice(0, 30);
        deliveryPhone = phone.length > 0 ? phone : null;
      }
    }
    const rawAddress = body.deliveryAddress;
    if (typeof rawAddress === "string" && rawAddress.trim().length > 0) {
      deliveryAddress = rawAddress.trim().slice(0, 1000);
    } else {
      deliveryAddress = customerAddress;
    }
    if (!deliveryAddress) {
      desktopWarn(desktopWarnings, "Delivery address is missing — add it on the order");
    }
  }`,
    1,
  ],
  // zone not found → no zone
  [
    tillOrdersFile,
    `    const zone = await findActiveZone(client, body.deliveryZoneId as string);
    if (!zone) {
      return fail(400, { error: "Delivery zone not found" });
    }
    deliveryZoneId = zone.id;`,
    `    const zone = await findActiveZone(client, body.deliveryZoneId as string);
    if (!zone) {
      desktopWarn(desktopWarnings, "Delivery zone not found — rung without a zone");
    } else {
      deliveryZoneId = zone.id;
    }`,
    1,
  ],
  // guests/context: dropped on failure
  [
    tillOrdersFile,
    `  const guestsParsed = parseGuests(body);
  if (isFailure(guestsParsed)) return guestsParsed;
  const contextParsed = parseOrderContext(body, type as string);
  if (isFailure(contextParsed)) return contextParsed;`,
    `  const guestsParsedRaw = parseGuests(body);
  const guestsParsed = isFailure(guestsParsedRaw)
    ? { guests: null as number | null, provided: false }
    : guestsParsedRaw;
  if (isFailure(guestsParsedRaw)) {
    desktopWarn(desktopWarnings, "Guest count was invalid — rung without it");
  }
  const contextParsedRaw = parseOrderContext(body, type as string);
  const contextParsed = isFailure(contextParsedRaw)
    ? { context: null }
    : contextParsedRaw;
  if (isFailure(contextParsedRaw)) {
    desktopWarn(desktopWarnings, "Order details were invalid — rung without them");
  }`,
    1,
  ],
  [
    tillOrdersFile,
    `  const usersOk = await assertContextUsers(client, orderContext);
  if (isFailure(usersOk)) return usersOk;`,
    `  const usersOk = await assertContextUsers(client, orderContext);
  const finalContext = isFailure(usersOk) ? null : orderContext;
  if (isFailure(usersOk)) {
    desktopWarn(desktopWarnings, "Order staff details were invalid — rung without them");
  }`,
    1,
  ],
  // merge prepareOrder warnings
  [
    tillOrdersFile,
    `  const prepared = await prepareOrder(client, body, type as string);
  if (isFailure(prepared)) return prepared;`,
    `  const prepared = await prepareOrder(client, body, type as string);
  if (isFailure(prepared)) return prepared;
  desktopWarnings.push(...prepared.desktopWarnings);`,
    1,
  ],
  // backstop hit carries warnings
  [
    tillOrdersFile,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true };
    }
  }

  // --- Possible-duplicate warning (Nov 20 2026, live #19/#12) ---`,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, desktopWarnings };
    }
  }

  // --- Possible-duplicate warning (Nov 20 2026, live #19/#12) ---`,
    1,
  ],
  // possible duplicate: advisory — audit + warn + punch
  [
    tillOrdersFile,
    `      return fail(409, {
        error: \`Ye order pehle se khula hai — #\${possible.orderNumber}\`,
        code: "POSSIBLE_DUPLICATE",
        existingOrder: {
          id: possible.id,
          orderNumber: possible.orderNumber,
          grandTotalPaisa: possible.grandTotalPaisa,
          relation: possible.relation,
        },
      });`,
    `      // Desktop punch never-block: the warning is advisory —
      // the audit row above stays, the cashier is told inline,
      // and the order punches. The hard identity dedupe
      // (clientRef) above is untouched, so the same draft can
      // never land twice.
      desktopWarn(
        desktopWarnings,
        \`Ye order pehle se khula hai — #\${possible.orderNumber} (naya order bana diya hai)\`,
      );`,
    1,
  ],
  // persist with the ensured locals + return warnings
  [
    tillOrdersFile,
    `  const persisted = await persistNewOrder(client, session, {
    branchId: body.branchId as string,
    tillSessionId: body.tillSessionId as string,
    type: type as string,
    tableId: (body.tableId as string | undefined) ?? null,
    customerId: (body.customerId as string | undefined) ?? null,
    status: status as "open" | "held",
    deliveryAddress,
    deliveryPhone,
    deliveryZoneId,
    guests: guestsParsed.guests,
    orderContext,`,
    `  const persisted = await persistNewOrder(client, session, {
    branchId,
    tillSessionId,
    type: type as string,
    tableId,
    customerId,
    status: status as "open" | "held",
    deliveryAddress,
    deliveryPhone,
    deliveryZoneId,
    guests: guestsParsed.guests,
    orderContext: finalContext,`,
    1,
  ],
  [
    tillOrdersFile,
    `  return { detail: persisted.detail, tickets: persisted.tickets, alreadyExisted: false };`,
    `  return { detail: persisted.detail, tickets: persisted.tickets, alreadyExisted: false, desktopWarnings };`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/api/till/orders/route.ts — POST shape softenings + desktopNotice.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    tillOrdersRouteFile,
    `  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.tillSessionId)) return badRequest("tillSessionId is required");
  const type = body.type ?? "takeaway";
  if (!ORDER_TYPES.includes(type as (typeof ORDER_TYPES)[number])) {
    return badRequest(\`type must be one of: \${ORDER_TYPES.join(", ")}\`);
  }
  // Pool sales are created from Stock Pools (schema 138), never rung
  // here — a pool_sale order's lines are pool stock, not menu items,
  // and prepareOrder below can only price a menu cart.
  if (type === "pool_sale") {
    return badRequest("Pool sales are created from Stock Pools, not the till");
  }
  const status = body.status ?? "open";
  if (status !== "open" && status !== "held") {
    return badRequest("status must be \\"open\\" or \\"held\\"");
  }
  if (body.tableId !== undefined && body.tableId !== null && !isUuid(body.tableId)) {
    return badRequest("tableId is invalid");
  }
  if (body.customerId !== undefined && body.customerId !== null && !isUuid(body.customerId)) {
    return badRequest("customerId is invalid");
  }
  if (body.deliveryZoneId !== undefined && body.deliveryZoneId !== null && !isUuid(body.deliveryZoneId)) {
    return badRequest("deliveryZoneId is invalid");
  }`,
    `  // Desktop punch never-block: malformed shape fields are
  // corrected to safe defaults instead of refusing the punch —
  // createTillOrder falls back the branch and ensures the
  // session, so a stale screen can never stop a sale.
  if (!isUuid(body.branchId)) body.branchId = null;
  if (!isUuid(body.tillSessionId)) body.tillSessionId = null;
  const type = body.type ?? "takeaway";
  if (!ORDER_TYPES.includes(type as (typeof ORDER_TYPES)[number]) || type === "pool_sale") {
    body.type = "takeaway";
  }
  const status = body.status ?? "open";
  if (status !== "open" && status !== "held") {
    body.status = "open";
  }
  if (body.tableId !== undefined && body.tableId !== null && !isUuid(body.tableId)) {
    body.tableId = null;
  }
  if (body.customerId !== undefined && body.customerId !== null && !isUuid(body.customerId)) {
    body.customerId = null;
  }
  if (body.deliveryZoneId !== undefined && body.deliveryZoneId !== null && !isUuid(body.deliveryZoneId)) {
    body.deliveryZoneId = null;
  }`,
    1,
  ],
  [
    tillOrdersRouteFile,
    `  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    typeof body.clientRef !== "string"
  ) {
    return badRequest("clientRef is invalid");
  }
  if (
    typeof body.clientRef === "string" &&
    body.clientRef.length > 0 &&
    !isUuid(body.clientRef)
  ) {
    return badRequest("clientRef is invalid");
  }
  if (body.draftIdentity !== undefined && typeof body.draftIdentity !== "boolean") {
    return badRequest("draftIdentity is invalid");
  }`,
    `  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    (typeof body.clientRef !== "string" ||
      (body.clientRef.length > 0 && !isUuid(body.clientRef)))
  ) {
    body.clientRef = null;
  }
  if (body.draftIdentity !== undefined && typeof body.draftIdentity !== "boolean") {
    body.draftIdentity = body.draftIdentity === true;
  }`,
    1,
  ],
  [
    tillOrdersRouteFile,
    `  if (body.confirmDuplicate !== undefined && typeof body.confirmDuplicate !== "boolean") {
    return badRequest("confirmDuplicate is invalid");
  }`,
    `  if (body.confirmDuplicate !== undefined && typeof body.confirmDuplicate !== "boolean") {
    body.confirmDuplicate = body.confirmDuplicate === true;
  }`,
    1,
  ],
  // desktopNotice on both 201 shapes
  [
    tillOrdersRouteFile,
    `    return NextResponse.json(
      { order: result.detail, tickets: result.tickets, alreadyExisted: true },
      { status: 201 },
    );`,
    `    return NextResponse.json(
      {
        order: result.detail,
        tickets: result.tickets,
        alreadyExisted: true,
        ...(result.desktopWarnings.length > 0
          ? { desktopNotice: result.desktopWarnings.join(" ") }
          : {}),
      },
      { status: 201 },
    );`,
    1,
  ],
  [
    tillOrdersRouteFile,
    `  return NextResponse.json(
    { order: result.detail, tickets: result.tickets },
    { status: 201 },
  );`,
    `  return NextResponse.json(
    {
      order: result.detail,
      tickets: result.tickets,
      ...(result.desktopWarnings.length > 0
        ? { desktopNotice: result.desktopWarnings.join(" ") }
        : {}),
    },
    { status: 201 },
  );`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/till-order-update.ts — the PUT rewrite never refuses a punch.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    tillUpdateFile,
    `import { rewriteCampaignRedemptions } from "@/lib/campaigns";`,
    `import { rewriteCampaignRedemptions } from "@/lib/campaigns";
import {
  desktopWarn,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  // warnings channel + type fallback
  [
    tillUpdateFile,
    `    const effectiveType = body.type ?? order.type;
    if (!ORDER_TYPES.includes(effectiveType as (typeof ORDER_TYPES)[number])) {
      return fail(400, {
        error: \`type must be one of: \${ORDER_TYPES.join(", ")}\`,
      });
    }`,
    `    const desktopWarnings: string[] = [];
    let effectiveType = body.type ?? order.type;
    if (!ORDER_TYPES.includes(effectiveType as (typeof ORDER_TYPES)[number])) {
      desktopWarn(desktopWarnings, "Order type was invalid — the stored type was kept");
      effectiveType = order.type;
    }`,
    1,
  ],
  // pending self-order: editable on desktop (audited)
  [
    tillUpdateFile,
    `    if (isPendingSelfOrder(order)) return pendingSelfOrderRefusal();`,
    `    if (isPendingSelfOrder(order)) {
      // Desktop punch never-block: the edit proceeds; the
      // change is audited so the staff member's punched order
      // is never silently different.
      desktopWarn(desktopWarnings, "Pending staff order was edited at the till");
      await audit(client, session, "order.desktop_self_order_edited", "order", id, {
        order_number: order.order_number,
      });
    }`,
    1,
  ],
  // promotion introduced on edit: stripped, edit proceeds
  [
    tillUpdateFile,
    `    if (
      (body.couponCode !== undefined && !restatesCoupon) ||
      (body.loyaltyRedeemPoints !== undefined && !restatesLoyalty)
    ) {
      return fail(400, {
        error: "Coupons and loyalty points are applied when an order is first rung, not on edits",
        code: "PROMOTION_AT_CREATE_ONLY",
      });
    }`,
    `    if (
      (body.couponCode !== undefined && !restatesCoupon) ||
      (body.loyaltyRedeemPoints !== undefined && !restatesLoyalty)
    ) {
      desktopWarn(desktopWarnings, "Coupons and loyalty points apply at first ringing — ignored on this edit");
      delete body.couponCode;
      delete body.loyaltyRedeemPoints;
    }`,
    1,
  ],
  // closed session: re-home the order to a live session
  [
    tillUpdateFile,
    `    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      return fail(400, { error: "The till session for this order is closed" });
    }`,
    `    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      // Desktop punch never-block: the order re-homes to a
      // live session (ensured, auto-opened if needed) and the
      // edit proceeds — a closed drawer never blocks a punch.
      const ensured = await ensureDesktopTillSession(client, session, {
        branchId: order.branch_id as string,
        preferredSessionId: order.till_session_id as string,
      });
      await client.query(
        "UPDATE orders SET till_session_id = $2 WHERE id = $1",
        [id, ensured.sessionId],
      );
      order.till_session_id = ensured.sessionId;
      desktopWarn(desktopWarnings, "Order was moved to the open till session");
      await audit(client, session, "order.desktop_session_rehomed", "order", id, {
        order_number: order.order_number,
        till_session_id: ensured.sessionId,
        auto_opened: ensured.autoOpened,
      });
    }`,
    1,
  ],
  // table/customer: invalid or not found → keep stored
  [
    tillUpdateFile,
    `    if (
      body.tableId !== undefined &&
      body.tableId !== null &&
      !isUuid(body.tableId)
    ) {
      return fail(400, { error: "tableId is invalid" });
    }
    if (body.tableId) {
      const table = await client.query(
        "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
        [body.tableId, order.branch_id],
      );
      if (table.rowCount === 0) {
        return fail(400, { error: "Table not found in this branch" });
      }
    }
    if (
      body.customerId !== undefined &&
      body.customerId !== null &&
      !isUuid(body.customerId)
    ) {
      return fail(400, { error: "customerId is invalid" });
    }
    if (body.customerId) {
      const customer = await client.query(
        "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [body.customerId],
      );
      if (customer.rowCount === 0) {
        return fail(400, { error: "Customer not found" });
      }
    }`,
    `    if (
      body.tableId !== undefined &&
      body.tableId !== null &&
      !isUuid(body.tableId)
    ) {
      desktopWarn(desktopWarnings, "Table reference was invalid — the stored table was kept");
      body.tableId = undefined;
    }
    if (body.tableId) {
      const table = await client.query(
        "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
        [body.tableId, order.branch_id],
      );
      if (table.rowCount === 0) {
        desktopWarn(desktopWarnings, "Table not found — the stored table was kept");
        body.tableId = undefined;
      }
    }
    if (
      body.customerId !== undefined &&
      body.customerId !== null &&
      !isUuid(body.customerId)
    ) {
      desktopWarn(desktopWarnings, "Customer reference was invalid — the stored customer was kept");
      body.customerId = undefined;
    }
    if (body.customerId) {
      const customer = await client.query(
        "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [body.customerId],
      );
      if (customer.rowCount === 0) {
        desktopWarn(desktopWarnings, "Customer not found — the stored customer was kept");
        body.customerId = undefined;
      }
    }`,
    1,
  ],
  // delivery address/phone/zone: corrected, never refused
  [
    tillUpdateFile,
    `    let deliveryAddress: string | null | undefined;
    if (effectiveType === "delivery" && body.deliveryAddress !== undefined) {
      const rawAddress = body.deliveryAddress;
      if (
        typeof rawAddress !== "string" ||
        rawAddress.trim().length === 0 ||
        rawAddress.length > 1000
      ) {
        return fail(400, { error: "deliveryAddress must be a non-empty string" });
      }
      deliveryAddress = rawAddress.trim();
    }`,
    `    let deliveryAddress: string | null | undefined;
    if (effectiveType === "delivery" && body.deliveryAddress !== undefined) {
      const rawAddress = body.deliveryAddress;
      if (typeof rawAddress !== "string" || rawAddress.trim().length === 0) {
        desktopWarn(desktopWarnings, "Delivery address was invalid — the stored address was kept");
      } else {
        deliveryAddress = rawAddress.trim().slice(0, 1000);
      }
    }`,
    1,
  ],
  [
    tillUpdateFile,
    `      if (rawPhone === null) {
        deliveryPhone = null;
      } else {
        if (typeof rawPhone !== "string") {
          return fail(400, { error: "deliveryPhone must be a string" });
        }
        const phone = rawPhone.trim();
        if (phone.length > 30) {
          return fail(400, { error: "deliveryPhone must be at most 30 characters" });
        }
        deliveryPhone = phone.length > 0 ? phone : null;
      }`,
    `      if (rawPhone === null) {
        deliveryPhone = null;
      } else if (typeof rawPhone !== "string") {
        desktopWarn(desktopWarnings, "Delivery phone was invalid — the stored phone was kept");
      } else {
        const phone = rawPhone.trim().slice(0, 30);
        deliveryPhone = phone.length > 0 ? phone : null;
      }`,
    1,
  ],
  [
    tillUpdateFile,
    `      if (body.deliveryZoneId === null) {
        deliveryZoneId = null;
      } else {
        if (!isUuid(body.deliveryZoneId)) {
          return fail(400, { error: "deliveryZoneId is invalid" });
        }
        const zone = await findActiveZone(client, body.deliveryZoneId as string);
        if (!zone) {
          return fail(400, { error: "Delivery zone not found" });
        }
        deliveryZoneId = zone.id;
      }`,
    `      if (body.deliveryZoneId === null) {
        deliveryZoneId = null;
      } else if (!isUuid(body.deliveryZoneId)) {
        desktopWarn(desktopWarnings, "Delivery zone reference was invalid — the stored zone was kept");
      } else {
        const zone = await findActiveZone(client, body.deliveryZoneId as string);
        if (!zone) {
          desktopWarn(desktopWarnings, "Delivery zone not found — the stored zone was kept");
        } else {
          deliveryZoneId = zone.id;
        }
      }`,
    1,
  ],
  // guests/context: dropped on failure
  [
    tillUpdateFile,
    `    const guestsParsed = parseGuests(body);
    if (isFailure(guestsParsed)) return guestsParsed;
    let orderContext: object | null | undefined;
    if (body.context !== undefined) {
      const contextParsed = parseOrderContext(body, effectiveType as string);
      if (isFailure(contextParsed)) return contextParsed;`,
    `    const guestsParsedRaw = parseGuests(body);
    const guestsParsed = isFailure(guestsParsedRaw)
      ? { guests: null as number | null, provided: false }
      : guestsParsedRaw;
    if (isFailure(guestsParsedRaw)) {
      desktopWarn(desktopWarnings, "Guest count was invalid — the stored count was kept");
    }
    let orderContext: object | null | undefined;
    if (body.context !== undefined) {
      const contextParsedRaw = parseOrderContext(body, effectiveType as string);
      const contextParsed = isFailure(contextParsedRaw)
        ? { context: null }
        : contextParsedRaw;
      if (isFailure(contextParsedRaw)) {
        desktopWarn(desktopWarnings, "Order details were invalid — the stored details were kept");
      }`,
    1,
  ],
  [
    tillUpdateFile,
    `      const usersOk = await assertContextUsers(client, orderContext);
      if (isFailure(usersOk)) return usersOk;`,
    `      const usersOk = await assertContextUsers(client, orderContext);
      if (isFailure(usersOk)) {
        desktopWarn(desktopWarnings, "Order staff details were invalid — the stored details were kept");
        orderContext = undefined;
      }`,
    1,
  ],
  // kitchen seal: the rewrite proceeds (audited)
  [
    tillUpdateFile,
    `      if (!sealedRemovalAllowed) {
        return fail(400, {
          error: "The kitchen has already acknowledged this order — void it and ring a new one instead of editing",
          code: "KITCHEN_IN_PROGRESS",
        });
      }`,
    `      if (!sealedRemovalAllowed) {
        // Desktop punch never-block: the kitchen has the order,
        // but the cashier's edit still lands — the rewrite
        // below retires the old tickets and issues fresh ones
        // (the UPDATED slip flow), and the edit is audited.
        desktopWarn(desktopWarnings, "Kitchen already has this order — the edit was applied and re-ticketed");
        await audit(client, session, "order.desktop_kitchen_edit", "order", id, {
          order_number: order.order_number,
        });
      }`,
    1,
  ],
  // customer-only return carries warnings
  [
    tillUpdateFile,
    `          return { detail, tickets: [], customerOnly: true };`,
    `          return { detail, tickets: [], customerOnly: true, desktopWarnings };`,
    1,
  ],
  // merge prepareOrder warnings
  [
    tillUpdateFile,
    `    const { bill } = prepared;`,
    `    const { bill } = prepared;
    desktopWarnings.push(...prepared.desktopWarnings);`,
    1,
  ],
  // convergence duplicate: advisory
  [
    tillUpdateFile,
    `          return fail(409, {
            error: \`Ye order pehle se khula hai — #\${possible.orderNumber}\`,
            code: "POSSIBLE_DUPLICATE",
            existingOrder: {
              id: possible.id,
              orderNumber: possible.orderNumber,
              grandTotalPaisa: possible.grandTotalPaisa,
              relation: possible.relation,
            },
          });`,
    `          desktopWarn(
            desktopWarnings,
            \`Ye order pehle se khula hai — #\${possible.orderNumber} (edit save ho gaya hai)\`,
          );`,
    1,
  ],
  // final return carries warnings (KOT amend rounds made the
  // return multi-line with kotChange — anchor on that shape)
  [
    tillUpdateFile,
    `      promotionDropped,
      // KOT amend rounds`,
    `      promotionDropped,
      desktopWarnings,
      // KOT amend rounds`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/api/till/orders/[id]/route.ts — PUT surfaces desktopNotice.
// ---------------------------------------------------------------------------
const tillOrderIdRouteFile = join(appDir, "app", "api", "till", "orders", "[id]", "route.ts");
EDITS.push(
  [
    tillOrderIdRouteFile,
    `  return NextResponse.json({
    order: result.detail,
    tickets: result.tickets,`,
    `  return NextResponse.json({
    order: result.detail,
    tickets: result.tickets,
    ...(((result as { desktopWarnings?: string[] }).desktopWarnings?.length ?? 0) > 0
      ? {
          desktopNotice: (
            result as { desktopWarnings: string[] }
          ).desktopWarnings.join(" "),
        }
      : {}),`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/waiter-orders.ts — createWaiterOrder never refuses a send.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    waiterOrdersFile,
    `import { isCreditPersonReady, resolveOfflineCustomer } from "@/lib/customers";`,
    `import { isCreditPersonReady, resolveOfflineCustomer } from "@/lib/customers";
import {
  desktopBranchId,
  desktopWarn,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  // warnings channel + replay return
  [
    waiterOrdersFile,
    `  opts?: { queuedAtMs?: number | null },
) {`,
    `  opts?: { queuedAtMs?: number | null },
) {
  const desktopWarnings: string[] = [];`,
    1,
  ],
  [
    waiterOrdersFile,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved };`,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved, desktopWarnings };`,
    1,
  ],
  [
    waiterOrdersFile,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved: false };
    }
  }
  const branch = await client.query(`,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved: false, desktopWarnings };
    }
  }
  const branch = await client.query(`,
    1,
  ],
  // branch/table/customer fallbacks
  [
    waiterOrdersFile,
    `  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [body.branchId],
  );
  if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });
  const table = await client.query(
    "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
    [body.tableId, body.branchId],
  );
  if (table.rowCount === 0) {
    return fail(400, { error: "Table not found in this branch" });
  }
  if (body.customerId) {
    const customer = await client.query(
      "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
      [body.customerId],
    );
    if (customer.rowCount === 0) {
      return fail(400, { error: "Customer not found" });
    }
  }`,
    `  // Desktop punch never-block: branch falls back, a missing
  // table/customer simply does not attach — the send lands.
  const branchId = await desktopBranchId(
    client,
    typeof body.branchId === "string" ? body.branchId : null,
  );
  if (!branchId) return fail(400, { error: "Branch not found" });
  let tableId: string | null =
    typeof body.tableId === "string" && body.tableId ? body.tableId : null;
  if (tableId) {
    const table = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [tableId, branchId],
    );
    if (table.rowCount === 0) {
      desktopWarn(desktopWarnings, "Table not found — order sent without a table");
      tableId = null;
    }
  }
  if (body.customerId) {
    const customer = await client.query(
      "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
      [body.customerId],
    );
    if (customer.rowCount === 0) {
      desktopWarn(desktopWarnings, "Customer not found — order sent without a customer");
      body.customerId = undefined;
    }
  }`,
    1,
  ],
  // credit person without mobile: send + audit
  [
    waiterOrdersFile,
    `    if (!isCreditPersonReady(resolvedCustomer?.rows[0] ?? null)) {
      return fail(400, {
        error:
          "A credit person needs a name and a mobile number — add their Pakistani mobile number (03xx…) before sending this order on credit.",
        code: "CREDIT_PERSON_MOBILE_REQUIRED",
      });
    }`,
    `    if (!isCreditPersonReady(resolvedCustomer?.rows[0] ?? null)) {
      desktopWarn(desktopWarnings, "Credit person has no mobile number — order sent anyway");
      await audit(client, session, "waiter.credit_no_mobile", "order", null, {
        customer_id: body.customerId ?? null,
      });
    }`,
    1,
  ],
  // no open session: auto-open
  [
    waiterOrdersFile,
    `  const till = await findBranchOpenSession(client, body.branchId as string);
  if (!till) {
    return fail(409, {
      error: "No till session is open at this branch — a cashier must open the drawer before table orders can be taken",
      code: "NO_OPEN_SESSION",
    });
  }`,
    `  let till = await findBranchOpenSession(client, branchId);
  if (!till) {
    // Desktop punch never-block: a drawer session is ensured
    // (opened by the branch's last session opener, else this
    // waiter) so the order always lands.
    const lastOpener = await client.query<{ opened_by: string }>(
      "SELECT opened_by FROM till_sessions WHERE branch_id = $1 ORDER BY opened_at DESC LIMIT 1",
      [branchId],
    );
    const ensured = await ensureDesktopTillSession(client, session, {
      branchId,
      openerUserId: lastOpener.rows[0]?.opened_by ?? session.userId,
    });
    till = { id: ensured.sessionId };
    desktopWarn(desktopWarnings, "Till session was auto-opened for this order");
  }`,
    1,
  ],
  // reservation link: proceed unlinked
  [
    waiterOrdersFile,
    `    if (
      !b ||
      b.status !== "seated" ||
      b.seated_order_id !== null ||
      b.table_id !== body.tableId ||
      b.branch_id !== body.branchId
    ) {
      return fail(409, {
        error:
          "That booking is no longer waiting to be seated on this table — open the table from the floor plan instead",
        code: "RESERVATION_LINK_FAILED",
      });
    }`,
    `    if (
      !b ||
      b.status !== "seated" ||
      b.seated_order_id !== null ||
      b.table_id !== tableId ||
      b.branch_id !== branchId
    ) {
      desktopWarn(desktopWarnings, "Booking could not be linked — order sent without it");
      body.reservationId = undefined;
    }`,
    1,
  ],
  // prepared warnings merge
  [
    waiterOrdersFile,
    `  const prepared = await prepareOrder(client, body, "dine_in");
  if (isFailure(prepared)) return prepared;`,
    `  const prepared = await prepareOrder(client, body, "dine_in");
  if (isFailure(prepared)) return prepared;
  desktopWarnings.push(...prepared.desktopWarnings);`,
    1,
  ],
  // guards + persist use the locals
  [
    waiterOrdersFile,
    `  const doubleSent = await findRecentDoubleSentWaiterOrder(client, {
    tenantId: session.tenantId,
    branchId: body.branchId as string,
    tableId: body.tableId as string,`,
    `  const doubleSent = await findRecentDoubleSentWaiterOrder(client, {
    tenantId: session.tenantId,
    branchId,
    tableId: tableId as string,`,
    1,
  ],
  [
    waiterOrdersFile,
    `    const crossTable = await findRecentCrossTableWaiterOrder(client, {
      tenantId: session.tenantId,
      branchId: body.branchId as string,
      tableId: body.tableId as string,`,
    `    const crossTable = await findRecentCrossTableWaiterOrder(client, {
      tenantId: session.tenantId,
      branchId,
      tableId: tableId as string,`,
    1,
  ],
  // cross-table duplicate: advisory
  [
    waiterOrdersFile,
    `      return fail(409, {
        error: \`Ye order pehle se bana hua hai — #\${crossTable.orderNumber}\`,
        code: "POSSIBLE_DUPLICATE",
        existingOrder: {
          id: crossTable.id,
          orderNumber: crossTable.orderNumber,
          table: crossTable.tableName,
          tableId: crossTable.tableId,
          grandTotalPaisa: crossTable.grandTotalPaisa,
          relation: crossTable.relation,
        },
      });`,
    `      desktopWarn(
        desktopWarnings,
        \`Ye order pehle se bana hua hai — #\${crossTable.orderNumber} (naya order bana diya hai)\`,
      );`,
    1,
  ],
  [
    waiterOrdersFile,
    `    const landed = await findAlreadyLandedWaiterOrder(client, {
      tenantId: session.tenantId,
      branchId: body.branchId as string,
      tableId: body.tableId as string,`,
    `    const landed = await findAlreadyLandedWaiterOrder(client, {
      tenantId: session.tenantId,
      branchId,
      tableId: tableId as string,`,
    1,
  ],
  // doubleSent alreadyExisted return
  [
    waiterOrdersFile,
    `    return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved: false };
  }
  // Cross-table duplicate warning (Nov 20 2026`,
    `    return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved: false, desktopWarnings };
  }
  // Cross-table duplicate warning (Nov 20 2026`,
    1,
  ],
  // landed alreadyExisted return
  [
    waiterOrdersFile,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved: false };
    }
  }
  // Waiter attribution (owner order, Oct 25 2026`,
    `      return { detail, tickets: tickets.rows, alreadyExisted: true, tableMoved: false, desktopWarnings };
    }
  }
  // Waiter attribution (owner order, Oct 25 2026`,
    1,
  ],
  [
    waiterOrdersFile,
    `  const persisted = await persistNewOrder(client, session, {
    branchId: body.branchId as string,
    tillSessionId: till.id as string,
    type: "dine_in",
    tableId: body.tableId as string,`,
    `  const persisted = await persistNewOrder(client, session, {
    branchId,
    tillSessionId: till.id as string,
    type: "dine_in",
    tableId,`,
    1,
  ],
  // reservation post-link race: audit, never roll back the order
  [
    waiterOrdersFile,
    `    if (linked.rowCount !== 1) {
      // Pre-validated above; reaching this means a race — roll the
      // whole thing back (throwing inside withTenant) rather than
      // leave an order the booking book doesn't know about.
      throw new Error("Reservation link failed after order create");
    }`,
    `    if (linked.rowCount !== 1) {
      // Desktop punch never-block: the order stands; the failed
      // link is audited instead of rolling the punch back.
      await audit(client, session, "order.desktop_reservation_link_failed", "order", persisted.detail.id, {
        reservation_id: body.reservationId,
      });
      desktopWarn(desktopWarnings, "Booking link failed — order sent without it");
    }`,
    1,
  ],
  [
    waiterOrdersFile,
    `  return { detail: persisted.detail, tickets: persisted.tickets, alreadyExisted: false };`,
    `  return { detail: persisted.detail, tickets: persisted.tickets, alreadyExisted: false, desktopWarnings };`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/api/waiter/orders/route.ts — shape softenings + desktopNotice.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    waiterOrdersRouteFile,
    `import { isFailure } from "@/lib/till";
import { createWaiterOrder } from "@/lib/waiter-orders";`,
    `import { isFailure } from "@/lib/till";
import { createWaiterOrder } from "@/lib/waiter-orders";
import {
  desktopSanitizeWaiterLines,
  desktopStripWaiterForbidden,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  [
    waiterOrdersRouteFile,
    `  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.tableId)) return badRequest("tableId is required");
  if (
    body.customerId !== undefined &&
    body.customerId !== null &&
    !isUuid(body.customerId)
  ) {
    return badRequest("customerId is invalid");
  }
  if (
    body.customerName !== undefined &&
    body.customerName !== null &&
    typeof body.customerName !== "string"
  ) {
    return badRequest("customerName is invalid");
  }
  if (
    body.customerPhone !== undefined &&
    body.customerPhone !== null &&
    typeof body.customerPhone !== "string"
  ) {
    return badRequest("customerPhone is invalid");
  }`,
    `  // Desktop punch never-block: malformed shape fields are
  // corrected to safe defaults instead of refusing the send.
  if (!isUuid(body.branchId)) body.branchId = null;
  if (!isUuid(body.tableId)) body.tableId = null;
  if (
    body.customerId !== undefined &&
    body.customerId !== null &&
    !isUuid(body.customerId)
  ) {
    body.customerId = null;
  }
  if (
    body.customerName !== undefined &&
    body.customerName !== null &&
    typeof body.customerName !== "string"
  ) {
    body.customerName = null;
  }
  if (
    body.customerPhone !== undefined &&
    body.customerPhone !== null &&
    typeof body.customerPhone !== "string"
  ) {
    body.customerPhone = null;
  }`,
    1,
  ],
  [
    waiterOrdersRouteFile,
    `  if (
    body.reservationId !== undefined &&
    body.reservationId !== null &&
    !isUuid(body.reservationId)
  ) {
    return badRequest("reservationId is invalid");
  }`,
    `  if (
    body.reservationId !== undefined &&
    body.reservationId !== null &&
    !isUuid(body.reservationId)
  ) {
    body.reservationId = null;
  }`,
    1,
  ],
  [
    waiterOrdersRouteFile,
    `  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    !isUuid(body.clientRef)
  ) {
    return badRequest("clientRef is invalid");
  }`,
    `  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    !isUuid(body.clientRef)
  ) {
    body.clientRef = null;
  }`,
    1,
  ],
  [
    waiterOrdersRouteFile,
    `  const forbiddenField = findWaiterForbiddenOrderField(body);
  if (forbiddenField) {
    return badRequest(
      \`\${forbiddenField} is set at the till — a waiter order cannot carry discounts or bill adjustments\`,
    );
  }
  const linesError = validateWaiterLines(body.lines);
  if (linesError) return badRequest(linesError);`,
    `  // Desktop punch never-block: money fields a waiter body may
  // never carry are stripped, and lines are cleaned, instead
  // of refusing the send.
  desktopStripWaiterForbidden(body);
  body.lines = desktopSanitizeWaiterLines(body.lines);`,
    1,
  ],
  [
    waiterOrdersRouteFile,
    `    return NextResponse.json(
      {
        order: result.detail,
        tickets: result.tickets,
        alreadyExisted: true,
        duplicate: true,
        tableMoved: result.tableMoved,
      },
      { status: 201 },
    );`,
    `    return NextResponse.json(
      {
        order: result.detail,
        tickets: result.tickets,
        alreadyExisted: true,
        duplicate: true,
        tableMoved: result.tableMoved,
        ...(result.desktopWarnings.length > 0
          ? { desktopNotice: result.desktopWarnings.join(" ") }
          : {}),
      },
      { status: 201 },
    );`,
    1,
  ],
  [
    waiterOrdersRouteFile,
    `  return NextResponse.json(
    { order: result.detail, tickets: result.tickets },
    { status: 201 },
  );`,
    `  return NextResponse.json(
    {
      order: result.detail,
      tickets: result.tickets,
      ...(result.desktopWarnings.length > 0
        ? { desktopNotice: result.desktopWarnings.join(" ") }
        : {}),
    },
    { status: 201 },
  );`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/api/waiter/orders/[id]/rounds/route.ts — strip/sanitize + re-home.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    waiterRoundsRouteFile,
    `import {
  appendRoundToOrder,
  fail,
  fetchOrderDetail,
  isFailure,
} from "@/lib/till";`,
    `import {
  appendRoundToOrder,
  fail,
  fetchOrderDetail,
  isFailure,
} from "@/lib/till";
import {
  desktopSanitizeWaiterLines,
  desktopStripWaiterForbidden,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  [
    waiterRoundsRouteFile,
    `  const forbiddenField = findWaiterForbiddenOrderField(body);
  if (forbiddenField) {
    return badRequest(
      \`\${forbiddenField} is set at the till — a waiter order cannot carry discounts or bill adjustments\`,
    );
  }
  const linesError = validateWaiterLines(body.lines);
  if (linesError) return badRequest(linesError);`,
    `  // Desktop punch never-block: strip + clean instead of refusing.
  desktopStripWaiterForbidden(body);
  body.lines = desktopSanitizeWaiterLines(body.lines);`,
    1,
  ],
  [
    waiterRoundsRouteFile,
    `  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    !isUuid(body.clientRef)
  ) {
    return badRequest("clientRef is invalid");
  }`,
    `  if (
    body.clientRef !== undefined &&
    body.clientRef !== null &&
    !isUuid(body.clientRef)
  ) {
    body.clientRef = null;
  }`,
    1,
  ],
  [
    waiterRoundsRouteFile,
    `    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      return fail(400, { error: "The till session for this order is closed" });
    }`,
    `    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      // Desktop punch never-block: re-home the order to a live
      // session and append the round anyway.
      const ensured = await ensureDesktopTillSession(client, session, {
        branchId: order.branch_id as string,
        preferredSessionId: order.till_session_id as string,
      });
      await client.query(
        "UPDATE orders SET till_session_id = $2 WHERE id = $1",
        [id, ensured.sessionId],
      );
      order.till_session_id = ensured.sessionId;
    }`,
    1,
  ],
  [
    waiterRoundsRouteFile,
    `  return NextResponse.json({
    order: result.detail,
    tickets: result.tickets,
    round: result.round,
    ...(result.deduped ? { deduped: true } : {}),
  });`,
    `  return NextResponse.json({
    order: result.detail,
    tickets: result.tickets,
    round: result.round,
    ...(result.deduped ? { deduped: true } : {}),
    ...(((result as { desktopWarnings?: string[] }).desktopWarnings?.length ?? 0) > 0
      ? {
          desktopNotice: (
            result as { desktopWarnings: string[] }
          ).desktopWarnings.join(" "),
        }
      : {}),
  });`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/offline-payment-gate.ts — credit/khata refusals become audits.
// ---------------------------------------------------------------------------
EDITS.push(
  // credit without a debtor: lands paid, due unbooked but audited
  [
    offlineGateFile,
    `export function refuseCreditWithoutCustomer(
  parsed: ParsedOfflinePayment[],
  customerId: string | null,
): ApiFailure | null {
  if (customerId) return null;
  if (!parsed.some((p) => p.isCredit)) return null;
  return fail(400, {
    error: "This sale uses a credit (khata) method but has no customer — attach a customer so the due lands on their khata. The offline sale did not land. Review it on the till.",
    code: "CUSTOMER_REQUIRED",
    retryable: false,
  });
}`,
    `export function refuseCreditWithoutCustomer(
  parsed: ParsedOfflinePayment[],
  customerId: string | null,
): ApiFailure | null {
  // Desktop punch never-block: a credit sale with no debtor
  // still lands — the payment records, the order pays, and
  // applyOfflinePayments audits khata.skipped_no_customer so
  // the unbooked due is findable. Never a held op.
  void parsed; void customerId;
  return null;
}`,
    1,
  ],
  // khata role gate: allow (owner is notified on cashier charges)
  [
    offlineGateFile,
    `export function refuseKhataTenderRole(
  parsed: ParsedOfflinePayment[],
  mayUseOwnerKhata: boolean,
  mayUseRestaurantKhata: boolean,
): ApiFailure | null {
  if (parsed.some((p) => p.isOwnerKhata) && !mayUseOwnerKhata) {
    return fail(403, {
      error: "Only the owner or cashier may charge to Owner Khata — the cashier who rang this sale may not. The offline sale did not land. Review it on the till.",
      code: "OWNER_KHATA_FORBIDDEN",
      retryable: false,
    });
  }
  if (parsed.some((p) => p.isRestaurantKhata) && !mayUseRestaurantKhata) {
    return fail(403, {
      error: "Only the owner, supervisor or cashier may charge to the Entertainment account — the cashier who rang this sale may not. The offline sale did not land. Review it on the till.",
      code: "RESTAURANT_KHATA_FORBIDDEN",
      retryable: false,
    });
  }
  return null;
}`,
    `export function refuseKhataTenderRole(
  parsed: ParsedOfflinePayment[],
  mayUseOwnerKhata: boolean,
  mayUseRestaurantKhata: boolean,
): ApiFailure | null {
  // Desktop punch never-block: the khata charge lands; the
  // owner alert on cashier charges (applyOfflinePayments)
  // is the control, not a held op.
  if (parsed.some((p) => p.isOwnerKhata) && !mayUseOwnerKhata) {
    console.error("[DESKTOP_PUNCH_NEVER_BLOCK] owner khata charged by a role that may not — landed anyway");
  }
  if (parsed.some((p) => p.isRestaurantKhata) && !mayUseRestaurantKhata) {
    console.error("[DESKTOP_PUNCH_NEVER_BLOCK] entertainment khata charged by a role that may not — landed anyway");
  }
  return null;
}`,
    1,
  ],
  // khata reserved-customer gate: allow + log
  [
    offlineGateFile,
    `export function refuseKhataTenderCustomer(
  parsed: ParsedOfflinePayment[],
  customerFlags: KhataCustomerFlags | null,
): ApiFailure | null {
  if (parsed.some((p) => p.isOwnerKhata) && !customerFlags?.isOwnerKhata) {
    return fail(400, {
      error: "Owner Khata can only be charged to the owner's khata customer — this sale's customer is not that account. The offline sale did not land. Review it on the till.",
      code: "OWNER_KHATA_CUSTOMER",
      retryable: false,
    });
  }
  if (parsed.some((p) => p.isRestaurantKhata) && !customerFlags?.isRestaurantKhata) {
    return fail(400, {
      error: "Entertainment can only be charged to the restaurant's entertainment customer — this sale's customer is not that account. The offline sale did not land. Review it on the till.",
      code: "RESTAURANT_KHATA_CUSTOMER",
      retryable: false,
    });
  }
  return null;
}`,
    `export function refuseKhataTenderCustomer(
  parsed: ParsedOfflinePayment[],
  customerFlags: KhataCustomerFlags | null,
): ApiFailure | null {
  // Desktop punch never-block: the charge lands on the
  // customer it was rung against; the mismatch is logged.
  if (parsed.some((p) => p.isOwnerKhata) && !customerFlags?.isOwnerKhata) {
    console.error("[DESKTOP_PUNCH_NEVER_BLOCK] owner khata charged to a non-reserved customer — landed anyway");
  }
  if (parsed.some((p) => p.isRestaurantKhata) && !customerFlags?.isRestaurantKhata) {
    console.error("[DESKTOP_PUNCH_NEVER_BLOCK] entertainment khata charged to a non-reserved customer — landed anyway");
  }
  return null;
}`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/offline.ts — parseLine / parseOfflineOp correct, never refuse.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    offlineFile,
    `import { audit, isUuid, sessionRole, type SessionClaims } from "@/lib/api";`,
    `import { audit, isUuid, sessionRole, type SessionClaims } from "@/lib/api";
import {
  desktopBranchId,
  desktopLog,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  // parseLine: sanitize instead of refusing
  [
    offlineFile,
    `  const l = raw as Record<string, unknown>;
  const bad = (msg: string) => fail(400, { error: \`\${at}: \${msg}\`, code: "BAD_OP", retryable: false });
  if (typeof l.name !== "string" || l.name.length === 0 || l.name.length > 160) return bad("name is required");
  // Sell by weight (owner order, Nov 11 2026): a weight line's qty
  // is KG (0.05–5), whole grams only — the same gate the online
  // path (resolveLine) runs. Any other line keeps the 1–999 rule.
  const byWeight = l.byWeight === true;
  if (l.byWeight !== undefined && typeof l.byWeight !== "boolean") {
    return bad("byWeight must be a boolean");
  }
  if (byWeight) {
    const grams = typeof l.qty === "number" ? kgToGrams(l.qty) : null;
    if (
      grams === null ||
      grams < WEIGHT_MIN_GRAMS ||
      grams > WEIGHT_MAX_GRAMS
    ) {
      return bad(
        \`weight lines need a weight in grams from \${WEIGHT_MIN_GRAMS}g to \${WEIGHT_MAX_GRAMS}g (whole grams only)\`,
      );
    }
  } else if (!isQtyIn(l.qty, 1, 999)) {
    return bad("qty must be a number between 1 and 999 (at most 3 decimal places)");
  }
  if (!isIntIn(l.basePricePaisa, 0, 100_000_000)) return bad("basePricePaisa is invalid");
  if (!isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)) return bad("variantDeltaPaisa is invalid");
  if (!isIntIn(l.lineDiscountPaisa ?? 0, 0, 100_000_000)) return bad("lineDiscountPaisa is invalid");
  for (const key of ["itemId", "dealId", "variantId", "categoryId"] as const) {
    if (l[key] !== undefined && l[key] !== null && !isUuid(l[key])) return bad(\`\${key} is invalid\`);
  }
  const tax = l.taxRatePercent;
  if (!(typeof tax === "string" || typeof tax === "number") || !Number.isFinite(Number(tax))) {
    return bad("taxRatePercent is invalid");
  }
  if (l.taxInclusive !== undefined && typeof l.taxInclusive !== "boolean") {
    return bad("taxInclusive is invalid");
  }
  const addons: OfflineLineSnapshot["addons"] = [];
  const rawAddons = l.addons ?? [];
  if (!Array.isArray(rawAddons)) return bad("addons must be an array");
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) {
      return bad("addon entries must be objects");
    }
    const a = rawAddon as Record<string, unknown>;
    if (typeof a.name !== "string" || a.name.length === 0) return bad("addon name is required");
    if (!isIntIn(a.pricePaisa, 0, 100_000_000)) return bad("addon pricePaisa is invalid");
    if (!isIntIn(a.qty ?? 1, 1, 99)) return bad("addon qty is invalid");
    if (a.id !== undefined && a.id !== null && !isUuid(a.id)) return bad("addon id is invalid");
    addons.push({
      id: (a.id as string | null) ?? null,
      name: a.name,
      pricePaisa: a.pricePaisa as number,
      qty: (a.qty as number | undefined) ?? 1,
    });
  }
  return {
    itemId: (l.itemId as string | null) ?? null,
    dealId: (l.dealId as string | null) ?? null,
    categoryId: (l.categoryId as string | null) ?? null,
    variantId: (l.variantId as string | null) ?? null,
    name: l.name,
    variantName: typeof l.variantName === "string" ? l.variantName : null,
    basePricePaisa: l.basePricePaisa as number,
    variantDeltaPaisa: (l.variantDeltaPaisa as number | undefined) ?? 0,
    addons,
    qty: l.qty as number,
    byWeight,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    lineDiscountPaisa: (l.lineDiscountPaisa as number | undefined) ?? 0,
  };`,
    `  const l = raw as Record<string, unknown>;
  // Desktop punch never-block: a queued line is corrected to
  // the nearest landable snapshot instead of refusing the op —
  // the sale was rung and money may already have moved.
  void at;
  const name =
    typeof l.name === "string" && l.name.trim().length > 0
      ? l.name.slice(0, 160)
      : "Item";
  const byWeight = l.byWeight === true;
  let qty: number;
  if (byWeight) {
    const gramsRaw = typeof l.qty === "number" ? kgToGrams(l.qty) : null;
    const grams = Math.min(
      WEIGHT_MAX_GRAMS,
      Math.max(WEIGHT_MIN_GRAMS, gramsRaw ?? WEIGHT_MIN_GRAMS),
    );
    qty = grams / 1000;
  } else {
    const q = typeof l.qty === "number" && Number.isFinite(l.qty) ? l.qty : 1;
    qty = Math.round(Math.min(999, Math.max(1, q)) * 1000) / 1000;
  }
  const basePricePaisa = isIntIn(l.basePricePaisa, 0, 100_000_000)
    ? (l.basePricePaisa as number)
    : 0;
  const variantDeltaPaisa = isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)
    ? ((l.variantDeltaPaisa as number | undefined) ?? 0)
    : 0;
  const lineDiscountPaisa = isIntIn(l.lineDiscountPaisa ?? 0, 0, 100_000_000)
    ? ((l.lineDiscountPaisa as number | undefined) ?? 0)
    : 0;
  const uuidOrNull = (v: unknown) => (isUuid(v) ? (v as string) : null);
  const taxRaw = l.taxRatePercent;
  const tax =
    (typeof taxRaw === "string" || typeof taxRaw === "number") &&
    Number.isFinite(Number(taxRaw))
      ? taxRaw
      : 0;
  const addons: OfflineLineSnapshot["addons"] = [];
  const rawAddons = Array.isArray(l.addons) ? l.addons : [];
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) continue;
    const a = rawAddon as Record<string, unknown>;
    addons.push({
      id: uuidOrNull(a.id),
      name: typeof a.name === "string" && a.name.length > 0 ? a.name : "Addon",
      pricePaisa: isIntIn(a.pricePaisa, 0, 100_000_000) ? (a.pricePaisa as number) : 0,
      qty: isIntIn(a.qty ?? 1, 1, 99) ? ((a.qty as number | undefined) ?? 1) : 1,
    });
  }
  return {
    itemId: uuidOrNull(l.itemId),
    dealId: uuidOrNull(l.dealId),
    categoryId: uuidOrNull(l.categoryId),
    variantId: uuidOrNull(l.variantId),
    name,
    variantName: typeof l.variantName === "string" ? l.variantName : null,
    basePricePaisa,
    variantDeltaPaisa,
    addons,
    qty,
    byWeight,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    lineDiscountPaisa,
  };`,
    1,
  ],
  // parseOfflineOp: branch/session ids corrected at landing
  [
    offlineFile,
    `  if (!isUuid(o.clientRef)) return bad("clientRef must be a UUID");
  if (!isUuid(o.branchId)) return bad("branchId is required");
  if (!isUuid(o.tillSessionId)) return bad("tillSessionId is required");`,
    `  if (!isUuid(o.clientRef)) return bad("clientRef must be a UUID");
  // Desktop punch never-block: branch/session ids are
  // corrected at landing (fallback branch, ensured session).`,
    1,
  ],
  // type: corrected
  [
    offlineFile,
    `  if (
    o.type !== "dine_in" &&
    o.type !== "takeaway" &&
    o.type !== "service" &&
    o.type !== "drive_thru" &&
    o.type !== "delivery"
  ) {
    return bad("type is invalid");
  }`,
    `  const opType =
    o.type === "dine_in" ||
    o.type === "takeaway" ||
    o.type === "service" ||
    o.type === "drive_thru" ||
    o.type === "delivery"
      ? (o.type as string)
      : "takeaway";`,
    1,
  ],
  // delivery fields: corrected
  [
    offlineFile,
    `  if (o.type === "delivery" && payOrderId === null && payClientRef === null) {
    if (typeof o.deliveryAddress !== "string" || o.deliveryAddress.trim().length === 0 || o.deliveryAddress.length > 1000) {
      return bad("A delivery sale needs its delivery address");
    }
    deliveryAddress = (o.deliveryAddress as string).trim();
    // Delivery phone (schema 148, owner order Nov 17, 2026): the
    // typed number rides the op like the address — trim only, never
    // validated as a mobile; an empty typed phone is no phone.
    if (o.deliveryPhone !== undefined && o.deliveryPhone !== null) {
      if (typeof o.deliveryPhone !== "string") return bad("deliveryPhone must be a string");
      const phone = (o.deliveryPhone as string).trim();
      if (phone.length > 30) return bad("deliveryPhone must be at most 30 characters");
      deliveryPhone = phone.length > 0 ? phone : null;
    }
    if (o.deliveryFeePaisa !== undefined && o.deliveryFeePaisa !== null) {
      if (!isIntIn(o.deliveryFeePaisa, 0, 100_000_000)) return bad("deliveryFeePaisa is invalid");
      deliveryFeePaisa = o.deliveryFeePaisa as number;
    }
    if (o.deliveryZoneId !== undefined && o.deliveryZoneId !== null) {
      if (!isUuid(o.deliveryZoneId)) return bad("deliveryZoneId is invalid");
      deliveryZoneId = o.deliveryZoneId as string;
    }
    if (o.riderUserId !== undefined && o.riderUserId !== null) {
      if (!isUuid(o.riderUserId)) return bad("riderUserId is invalid");
      riderUserId = o.riderUserId as string;
    }
  }`,
    `  if (o.type === "delivery" && payOrderId === null && payClientRef === null) {
    if (typeof o.deliveryAddress === "string" && o.deliveryAddress.trim().length > 0) {
      deliveryAddress = o.deliveryAddress.trim().slice(0, 1000);
    }
    if (typeof o.deliveryPhone === "string") {
      const phone = o.deliveryPhone.trim().slice(0, 30);
      deliveryPhone = phone.length > 0 ? phone : null;
    }
    if (isIntIn(o.deliveryFeePaisa, 0, 100_000_000)) {
      deliveryFeePaisa = o.deliveryFeePaisa as number;
    }
    if (isUuid(o.deliveryZoneId)) {
      deliveryZoneId = o.deliveryZoneId as string;
    }
    if (isUuid(o.riderUserId)) {
      riderUserId = o.riderUserId as string;
    }
  }`,
    1,
  ],
  // loyalty fields + discount combos: corrected
  [
    offlineFile,
    `  let loyaltyRedeemPoints: number | null = null;
  if (o.loyaltyRedeemPoints !== undefined && o.loyaltyRedeemPoints !== null) {
    if (!Number.isInteger(o.loyaltyRedeemPoints) || (o.loyaltyRedeemPoints as number) <= 0) {
      return bad("loyaltyRedeemPoints is invalid");
    }
    loyaltyRedeemPoints = o.loyaltyRedeemPoints as number;
  }
  let loyaltyPointValuePaisa: number | null = null;
  if (o.loyaltyPointValuePaisa !== undefined && o.loyaltyPointValuePaisa !== null) {
    if (!Number.isInteger(o.loyaltyPointValuePaisa) || (o.loyaltyPointValuePaisa as number) < 0) {
      return bad("loyaltyPointValuePaisa is invalid");
    }
    loyaltyPointValuePaisa = o.loyaltyPointValuePaisa as number;
  }
  if (couponCode && ((o.discount ?? null) !== null || o.discountRuleId)) {
    return bad("Give only one discount: discountRuleId, discount, couponCode or loyaltyRedeemPoints");
  }
  if (loyaltyRedeemPoints !== null && ((o.discount ?? null) !== null || o.discountRuleId)) {
    return bad("Give only one discount: discountRuleId, discount, couponCode or loyaltyRedeemPoints");
  }
  if (couponCode && o.finalStatus === "paid") {
    return bad("Coupon sales cannot be paid offline — the total comes from the server's coupon record. Save the sale as an open order and pay it when the connection returns.");
  }`,
    `  let loyaltyRedeemPoints: number | null = null;
  if (
    Number.isInteger(o.loyaltyRedeemPoints) &&
    (o.loyaltyRedeemPoints as number) > 0
  ) {
    loyaltyRedeemPoints = o.loyaltyRedeemPoints as number;
  }
  let loyaltyPointValuePaisa: number | null = null;
  if (
    Number.isInteger(o.loyaltyPointValuePaisa) &&
    (o.loyaltyPointValuePaisa as number) >= 0
  ) {
    loyaltyPointValuePaisa = o.loyaltyPointValuePaisa as number;
  }
  // Desktop punch never-block: two discounts on one op keep
  // the rule/manual one; a paid coupon sale lands at server
  // figures (the promo resolves at sync).
  let couponCodeFinal = couponCode;
  if (
    (couponCodeFinal || loyaltyRedeemPoints !== null) &&
    ((o.discount ?? null) !== null || o.discountRuleId)
  ) {
    couponCodeFinal = null;
    loyaltyRedeemPoints = null;
  }`,
    1,
  ],
  // finalStatus + soldAt + table/customer: corrected
  [
    offlineFile,
    `  if (o.finalStatus !== "open" && o.finalStatus !== "held" && o.finalStatus !== "paid") {
    return bad("finalStatus is invalid");
  }
  const soldAt = typeof o.soldAt === "string" ? new Date(o.soldAt) : null;
  if (!soldAt || Number.isNaN(soldAt.getTime())) return bad("soldAt must be an ISO timestamp");
  if (soldAt.getTime() > Date.now() + 5 * 60_000) return bad("soldAt is in the future");
  if (o.tableId !== undefined && o.tableId !== null && !isUuid(o.tableId)) return bad("tableId is invalid");
  if (o.customerId !== undefined && o.customerId !== null && !isUuid(o.customerId)) {
    return bad("customerId is invalid");
  }
  const intOrNull = (raw: unknown, field: string) => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 1_000_000_000) {
      return bad(\`\${field} is invalid\`);
    }
    return raw;
  };
  const orderNumber = intOrNull(o.orderNumber, "orderNumber");
  if (isFailure(orderNumber)) return orderNumber;
  const publicOrderId = intOrNull(o.publicOrderId, "publicOrderId");
  if (isFailure(publicOrderId)) return publicOrderId;`,
    `  let finalStatus: string =
    o.finalStatus === "held" || o.finalStatus === "paid" ? o.finalStatus : "open";
  const soldAtParsed = typeof o.soldAt === "string" ? new Date(o.soldAt) : null;
  const soldAt =
    soldAtParsed &&
    !Number.isNaN(soldAtParsed.getTime()) &&
    soldAtParsed.getTime() <= Date.now() + 5 * 60_000
      ? soldAtParsed
      : new Date();
  const intOrNull = (raw: unknown) => {
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0 || raw > 1_000_000_000) {
      return null;
    }
    return raw;
  };
  const orderNumber = intOrNull(o.orderNumber);
  const publicOrderId = intOrNull(o.publicOrderId);`,
    1,
  ],
  // lines: truncate + skip unparseable
  [
    offlineFile,
    `  if (!Array.isArray(o.lines) || o.lines.length > 100) {
    return bad("lines must be an array (max 100)");
  }
  if (o.lines.length === 0 && payOrderId === null && payClientRef === null) {
    return bad("lines must be a non-empty array (max 100)");
  }
  const lines: OfflineLineSnapshot[] = [];
  for (let i = 0; i < o.lines.length; i++) {
    const line = parseLine(o.lines[i], i);
    if (isFailure(line)) return line;
    lines.push(line);
  }`,
    `  if (!Array.isArray(o.lines)) {
    return bad("lines must be an array (max 100)");
  }
  if (o.lines.length === 0 && payOrderId === null && payClientRef === null) {
    return bad("lines must be a non-empty array (max 100)");
  }
  const lines: OfflineLineSnapshot[] = [];
  for (let i = 0; i < Math.min(o.lines.length, 100); i++) {
    const line = parseLine(o.lines[i], i);
    if (isFailure(line)) continue;
    lines.push(line);
  }
  if (lines.length === 0 && payOrderId === null && payClientRef === null) {
    return bad("lines must be a non-empty array (max 100)");
  }`,
    1,
  ],
  // soldTotals: zero-filled
  [
    offlineFile,
    `  const totals = o.soldTotals as Record<string, unknown> | undefined;
  if (!totals || typeof totals !== "object") return bad("soldTotals is required");
  for (const k of ["subtotalPaisa", "discountTotalPaisa", "serviceTotalPaisa", "taxTotalPaisa", "grandTotalPaisa"]) {
    if (!isIntIn(totals[k], 0, 1_000_000_000)) return bad(\`soldTotals.\${k} is invalid\`);
  }`,
    `  const totalsRaw = o.soldTotals as Record<string, unknown> | undefined;
  const totals: Record<string, unknown> =
    totalsRaw && typeof totalsRaw === "object" ? totalsRaw : {};
  const soldInt = (k: string) =>
    isIntIn(totals[k], 0, 1_000_000_000) ? (totals[k] as number) : 0;`,
    1,
  ],
  // round-off fields: dropped when invalid
  [
    offlineFile,
    `  if (o.roundOffPaisa !== undefined && !isIntIn(o.roundOffPaisa, -MANUAL_ROUND_OFF_MAX_PAISA, MANUAL_ROUND_OFF_MAX_PAISA)) {
    return bad("roundOffPaisa is invalid");
  }
  if (
    o.roundOffMode !== undefined &&
    o.roundOffMode !== "off" &&
    o.roundOffMode !== "auto" &&
    o.roundOffMode !== "manual"
  ) {
    return bad("roundOffMode is invalid");
  }`,
    `  // Desktop punch never-block: an invalid round-off is
  // dropped (the landing re-derives it), never a refusal.`,
    1,
  ],
  // service charges: skip bad entries
  [
    offlineFile,
    `  const charges: OfflineServiceCharge[] = [];
  const rawCharges = o.serviceCharges ?? [];
  if (!Array.isArray(rawCharges)) return bad("serviceCharges must be an array");
  for (const rc of rawCharges) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) return bad("serviceCharges entries must be objects");
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || (c.chargeType !== "percent" && c.chargeType !== "fixed")) {
      return bad("serviceCharges entry is invalid");
    }`,
    `  const charges: OfflineServiceCharge[] = [];
  const rawCharges = Array.isArray(o.serviceCharges) ? o.serviceCharges : [];
  for (const rc of rawCharges) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) continue;
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || (c.chargeType !== "percent" && c.chargeType !== "fixed")) {
      continue;
    }`,
    1,
  ],
  // payments: corrected; a paid op with none lands open
  [
    offlineFile,
    `  let payments: OfflinePayment[] | null = null;
  if (o.finalStatus === "paid") {
    if (!Array.isArray(o.payments) || o.payments.length === 0) {
      return bad("A paid offline sale must carry its payments", "PAYMENTS_MISSING");
    }
    payments = [];
    for (const rp of o.payments) {
      if (!rp || typeof rp !== "object" || Array.isArray(rp)) return bad("payments entries must be objects");
      const p = rp as Record<string, unknown>;
      if (!isIntIn(p.amountPaisa, 1, 1_000_000_000) || !isIntIn(p.tenderedPaisa, 1, 1_000_000_000)) {
        return bad("payment amounts are invalid");
      }
      if (p.paymentMethodId !== undefined && p.paymentMethodId !== null && !isUuid(p.paymentMethodId)) {
        return bad("paymentMethodId is invalid");
      }
      payments.push({
        paymentMethodId: (p.paymentMethodId as string | null) ?? null,
        name: typeof p.name === "string" && p.name ? p.name : "Unknown method",
        type: typeof p.type === "string" && p.type ? p.type : "other",
        amountPaisa: p.amountPaisa,
        tenderedPaisa: p.tenderedPaisa,
      });
    }
  }`,
    `  let payments: OfflinePayment[] | null = null;
  if (finalStatus === "paid") {
    payments = [];
    for (const rp of Array.isArray(o.payments) ? o.payments : []) {
      if (!rp || typeof rp !== "object" || Array.isArray(rp)) continue;
      const p = rp as Record<string, unknown>;
      const amount = isIntIn(p.amountPaisa, 1, 1_000_000_000) ? (p.amountPaisa as number) : 0;
      if (amount <= 0) continue;
      const tendered = isIntIn(p.tenderedPaisa, 1, 1_000_000_000)
        ? Math.max(p.tenderedPaisa as number, amount)
        : amount;
      payments.push({
        paymentMethodId: isUuid(p.paymentMethodId) ? (p.paymentMethodId as string) : null,
        name: typeof p.name === "string" && p.name ? p.name : "Unknown method",
        type: typeof p.type === "string" && p.type ? p.type : "other",
        amountPaisa: amount,
        tenderedPaisa: tendered,
      });
    }
    if (payments.length === 0) {
      // No usable payment rode the op — the sale lands open
      // and the cashier settles it at the till.
      finalStatus = "open";
      payments = null;
    }
  }`,
    1,
  ],
  // discount shape: dropped when invalid
  [
    offlineFile,
    `  const discount = (o.discount ?? null) as OfflineSaleOp["discount"];
  if (discount !== null) {
    if (typeof discount !== "object" || Array.isArray(discount)) return bad("discount is invalid");
    if (discount.kind !== "rule" && discount.kind !== "manual") return bad("discount.kind is invalid");
  }`,
    `  let discount = (o.discount ?? null) as OfflineSaleOp["discount"];
  if (
    discount !== null &&
    (typeof discount !== "object" ||
      Array.isArray(discount) ||
      (discount.kind !== "rule" && discount.kind !== "manual"))
  ) {
    discount = null;
  }`,
    1,
  ],
  // campaigns: skip bad entries
  [
    offlineFile,
    `  const campaigns: OfflineCampaignSnapshot[] = [];
  if (o.campaigns !== undefined && o.campaigns !== null) {
    if (!Array.isArray(o.campaigns) || o.campaigns.length > 50) {
      return bad("campaigns must be an array (max 50)");
    }
    for (const rc of o.campaigns) {
      if (!rc || typeof rc !== "object" || Array.isArray(rc)) return bad("campaigns entries must be objects");
      const c = rc as Record<string, unknown>;
      if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 160) {
        return bad("campaign name is invalid");
      }
      if (c.kind !== "percent" && c.kind !== "fixed") return bad("campaign kind is invalid");
      if (c.targetType !== "all" && c.targetType !== "categories" && c.targetType !== "items") {
        return bad("campaign targetType is invalid");
      }
      if (c.id !== undefined && c.id !== null && !isUuid(c.id)) return bad("campaign id is invalid");
      const targetIds: string[] = [];
      if (c.targetIds !== undefined && c.targetIds !== null) {
        if (!Array.isArray(c.targetIds) || c.targetIds.length > 500) return bad("campaign targetIds is invalid");
        for (const t of c.targetIds) {
          if (!isUuid(t)) return bad("campaign targetIds entries must be ids");
          targetIds.push(t);
        }
      }
      if (c.kind === "percent") {
        const v = Number(c.valuePercent);
        if (!Number.isFinite(v) || v <= 0 || v > 100) return bad("campaign valuePercent is invalid");
      } else if (!isIntIn(c.valuePaisa, 1, 100_000_000)) {
        return bad("campaign valuePaisa is invalid");
      }`,
    `  const campaigns: OfflineCampaignSnapshot[] = [];
  if (Array.isArray(o.campaigns)) {
    for (const rc of o.campaigns.slice(0, 50)) {
      if (!rc || typeof rc !== "object" || Array.isArray(rc)) continue;
      const c = rc as Record<string, unknown>;
      if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 160) {
        continue;
      }
      if (c.kind !== "percent" && c.kind !== "fixed") continue;
      if (c.targetType !== "all" && c.targetType !== "categories" && c.targetType !== "items") {
        continue;
      }
      const targetIds: string[] = [];
      if (Array.isArray(c.targetIds)) {
        for (const t of c.targetIds.slice(0, 500)) {
          if (isUuid(t)) targetIds.push(t as string);
        }
      }
      if (c.kind === "percent") {
        const v = Number(c.valuePercent);
        if (!Number.isFinite(v) || v <= 0 || v > 100) continue;
      } else if (!isIntIn(c.valuePaisa, 1, 100_000_000)) {
        continue;
      }`,
    1,
  ],
  [
    offlineFile,
    `      campaigns.push({
        id: (c.id as string | null) ?? null,`,
    `      campaigns.push({
        id: isUuid(c.id) ? (c.id as string) : null,`,
    1,
  ],
  // percent overrides: dropped when invalid
  [
    offlineFile,
    `  const percentOverride = (raw: unknown, field: string) => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 100) {
      return bad(\`\${field} must be a percent between 0 and 100\`);
    }
    return raw;
  };
  const servicePercentOverride = percentOverride(o.servicePercentOverride, "servicePercentOverride");
  if (isFailure(servicePercentOverride)) return servicePercentOverride;
  const taxPercentOverride = percentOverride(o.taxPercentOverride, "taxPercentOverride");
  if (isFailure(taxPercentOverride)) return taxPercentOverride;`,
    `  const percentOverride = (raw: unknown) => {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 100) {
      return null;
    }
    return raw;
  };
  const servicePercentOverride = percentOverride(o.servicePercentOverride);
  const taxPercentOverride = percentOverride(o.taxPercentOverride);`,
    1,
  ],
  // return object: corrected fields
  [
    offlineFile,
    `    soldAt: soldAt.toISOString(),
    branchId: o.branchId,
    tillSessionId: o.tillSessionId,
    type: o.type,
    tableId: (o.tableId as string | null) ?? null,
    customerId: (o.customerId as string | null) ?? null,`,
    `    soldAt: soldAt.toISOString(),
    branchId: typeof o.branchId === "string" ? o.branchId : "",
    tillSessionId: typeof o.tillSessionId === "string" ? o.tillSessionId : "",
    type: opType as OfflineSaleOp["type"],
    tableId: isUuid(o.tableId) ? (o.tableId as string) : null,
    customerId: isUuid(o.customerId) ? (o.customerId as string) : null,`,
    1,
  ],
  [
    offlineFile,
    `    finalStatus: o.finalStatus,`,
    `    finalStatus: finalStatus as OfflineSaleOp["finalStatus"],`,
    1,
  ],
  [
    offlineFile,
    `    couponCode,
    loyaltyRedeemPoints,`,
    `    couponCode: couponCodeFinal,
    loyaltyRedeemPoints,`,
    1,
  ],
  [
    offlineFile,
    `    soldTotals: {
      subtotalPaisa: totals.subtotalPaisa as number,
      discountTotalPaisa: totals.discountTotalPaisa as number,
      serviceTotalPaisa: totals.serviceTotalPaisa as number,
      taxTotalPaisa: totals.taxTotalPaisa as number,
      grandTotalPaisa: totals.grandTotalPaisa as number,
    },`,
    `    soldTotals: {
      subtotalPaisa: soldInt("subtotalPaisa"),
      discountTotalPaisa: soldInt("discountTotalPaisa"),
      serviceTotalPaisa: soldInt("serviceTotalPaisa"),
      taxTotalPaisa: soldInt("taxTotalPaisa"),
      grandTotalPaisa: soldInt("grandTotalPaisa"),
    },`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/offline.ts — the landing never refuses a sale.
// ---------------------------------------------------------------------------
EDITS.push(
  // branch + rung session: corrected, never refused
  // (Dec 1 re-pin 759675e7: upstream session-independent
  // landing rewrote this region — resolveOrCreateSyncSession
  // + dayStart/saleDay. The desktop keeps its audited
  // never-block ensure instead; anchors re-based.)
  [
    offlineFile,
    `  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [op.branchId],
  );
  if (branch.rowCount === 0) {
    return fail(400, { error: "Branch not found", code: "BRANCH_NOT_FOUND", retryable: false });
  }
  // The sale's own business day (schema 120) — read once for
  // this drain; session placement below resolves by it.
  const dayStart = await getBusinessDayStart(client);
  const saleDay = businessDayOf(new Date(op.soldAt), dayStart);
  let rehomeTo: string | null = null;
  const till = await client.query("SELECT * FROM till_sessions WHERE id = $1", [op.tillSessionId]);
  let tillRow = till.rows[0];`,
    `  // Desktop punch never-block: the branch is corrected to an
  // active branch; the rung session is used when usable and
  // ensured otherwise (below) — SESSION_NOT_FOUND /
  // NOT_YOUR_SESSION never hold an op.
  const branchId = await desktopBranchId(client, op.branchId);
  if (!branchId) {
    return fail(400, { error: "Branch not found", code: "BRANCH_NOT_FOUND", retryable: false });
  }
  op.branchId = branchId;
  let tillRow: Record<string, unknown> | undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(op.tillSessionId)) {
    const till = await client.query("SELECT * FROM till_sessions WHERE id = $1", [op.tillSessionId]);
    tillRow = till.rows[0];
  }
  // The sale's own business day (schema 120) — read once for
  // this drain; session placement below resolves by it.
  const dayStart = await getBusinessDayStart(client);
  const saleDay = businessDayOf(new Date(op.soldAt), dayStart);
  let rehomeTo: string | null = null;`,
    1,
  ],
  // session placement: ensure instead of STALE_SESSION / closed refusal
  [
    offlineFile,
    `  if (!tillRow) {
    // Session-independent landing (Dec 1, 2026): the named
    // session is not on the server (never landed, or gone) —
    // resolve-or-create the sync user's drawer for the sale's
    // own day instead of refusing the sale outright.
    const resolved = await resolveOrCreateSyncSession(client, session, op.branchId, saleDay, op.soldAt);
    if (!resolved) {
      return fail(500, {
        error: "The till session for this sale could not be resolved — the sale stays queued and will retry.",
        code: "INTERNAL",
        retryable: true,
      });
    }
    tillRow = resolved;
    rehomeTo = String(resolved.id);
  }
  if (tillRow.branch_id !== op.branchId) {
    return fail(400, { error: "Till session belongs to a different branch", code: "BAD_OP", retryable: false });
  }
  if (tillRow.opened_by !== session.userId) {
    return fail(403, { error: "This till session belongs to another cashier", code: "NOT_YOUR_SESSION", retryable: false });
  }

  // --- Session placement (Oct 23, 2026): a queued sale belongs to
  // the cashier and the branch, not to the drawer session it was
  // rung under. If that session has since closed, the sale re-homes
  // to the same cashier's currently-open session on this branch
  // (lib/offline-session) instead of stranding in the outbox
  // forever — the Rs 7,079 lesson. The move is resolved ONCE, here,
  // and both paths below (a fresh sale, and the pay leg of a sale
  // that already landed) honour it. The audit row is written at
  // the point the re-homed sale actually lands (below), inside
  // the same transaction.
  //
  // Session-independent landing (owner order, Dec 1, 2026): the
  // two session-state refusals that used to stand here —
  // SESSION_CLOSED when no drawer was open, STALE_SESSION when
  // the named drawer was from another day — are gone. Where no
  // suitable drawer exists, resolveOrCreateSyncSession adopts or
  // creates the sync user's drawer for the SALE's own business
  // day, so desktop data lands on the target whether or not a
  // session/shift dance happened there. Only a create that
  // cannot resolve at all keeps the op queued (retryable).
  if (tillRow.status !== "open") {
    const open = await client.query<{ id: string; opened_at: string }>(
      \`SELECT id, opened_at FROM till_sessions
        WHERE branch_id = $1 AND opened_by = $2 AND status = 'open'
        ORDER BY opened_at DESC LIMIT 1\`,
      [op.branchId, session.userId],
    );
    const decision = decideOfflineSession({
      opSessionOpenedBy: tillRow.opened_by,
      opSessionStatus: tillRow.status,
      openSessionForUser: open.rows[0] ?? null,
    });
    if (
      decision.kind === "rehome" &&
      businessDayOf(new Date(open.rows[0].opened_at), dayStart) === saleDay
    ) {
      rehomeTo = decision.toSessionId;
    } else {
      // No live drawer for the sale's own day (none open at all,
      // or only a stale previous-day drawer — re-homing there
      // would fold this sale into the wrong day's Z-report):
      // resolve-or-create one for the sale's own day instead of
      // refusing (Dec 1, 2026).
      const resolved = await resolveOrCreateSyncSession(client, session, op.branchId, saleDay, op.soldAt);
      if (!resolved) {
        return fail(500, {
          error: "The till session for this sale could not be resolved — the sale stays queued and will retry.",
          code: "INTERNAL",
          retryable: true,
        });
      }
      rehomeTo = String(resolved.id);
    }
  } else {
    // 2-day endurance: a sale rung under a session from a PREVIOUS
    // trading day never lands on it — that would fold the new
    // day's money into the old day's Z-report. Re-home to the
    // cashier's open session for the SALE's own day — and when
    // none exists, create it server-side (Dec 1, 2026) instead
    // of refusing STALE_SESSION: the stale drawer on the target
    // must not strand the sale. A sale's day is its soldAt day,
    // so a day-1 sale drained late still lands on its day-1
    // session. Day keys are BUSINESS days (schema 120).
    const sessionDay = businessDayOf(new Date(tillRow.opened_at), dayStart);
    if (sessionDay !== saleDay) {
      const resolved = await resolveOrCreateSyncSession(client, session, op.branchId, saleDay, op.soldAt);
      if (!resolved) {
        return fail(500, {
          error: "The till session for this sale could not be resolved — the sale stays queued and will retry.",
          code: "INTERNAL",
          retryable: true,
        });
      }
      rehomeTo = String(resolved.id);
    }
  }`,
    `  // Desktop punch never-block: the rung session is used only
  // when it is this cashier's, open, and on the sale's own
  // business day; otherwise the sale re-homes to an ensured
  // open session (auto-opened when none exists) instead of
  // stranding with STALE_SESSION / SESSION_CLOSED.
  const usable =
    !!tillRow &&
    tillRow.branch_id === op.branchId &&
    tillRow.opened_by === session.userId &&
    tillRow.status === "open" &&
    businessDayOf(new Date(tillRow.opened_at as string), dayStart) ===
      businessDayOf(new Date(op.soldAt), dayStart);
  if (!usable) {
    const ensured = await ensureDesktopTillSession(client, session, {
      branchId: op.branchId,
      preferredSessionId: op.tillSessionId,
      openerUserId: session.userId,
    });
    if (!tillRow || tillRow.id !== ensured.sessionId) rehomeTo = ensured.sessionId;
    if (!tillRow) {
      tillRow = {
        id: ensured.sessionId,
        status: "open",
        opened_by: session.userId,
        branch_id: op.branchId,
        opened_at: new Date().toISOString(),
      };
    }
  }`,
    1,
  ],
);

EDITS.push(
  // existing-order pay leg: partial payments do not mark paidNow
  [
    offlineFile,
    `      if (isFailure(paid)) return paid;
      paidNow = true;`,
    `      if (isFailure(paid)) return paid;
      paidNow = !paid.partial;`,
    1,
  ],
  // promo failure: land without the promotion
  [
    offlineFile,
    `    const resolved = await resolveOfflinePromo(client, op, afterLinesPaisa);
    if (isFailure(resolved)) return resolved;
    promo = resolved;`,
    `    const resolved = await resolveOfflinePromo(client, op, afterLinesPaisa);
    if (isFailure(resolved)) {
      // Desktop punch never-block: the sale lands without the
      // promotion instead of being held.
      desktopLog("offline promo could not be honoured — landing without it", {
        clientRef: op.clientRef,
        code: (resolved.payload?.code as string | undefined) ?? null,
      });
    } else {
      promo = resolved;
    }`,
    1,
  ],
  // discount cannot be reproduced: land without it
  [
    offlineFile,
    `  const bill = computeBill(snapshotBillInput(op, promo ? promo.selection : undefined));
  if (bill.discount.status === "rejected") {
    return fail(422, {
      error: \`Sold discount cannot be reproduced: \${bill.discount.message}\`,
      code: "TOTALS_INCONSISTENT",
      retryable: false,
    });
  }`,
    `  let bill = computeBill(snapshotBillInput(op, promo ? promo.selection : undefined));
  if (bill.discount.status === "rejected") {
    desktopLog("offline discount cannot be reproduced — landing without it", {
      clientRef: op.clientRef,
      message: bill.discount.message,
    });
    promo = null;
    bill = computeBill(snapshotBillInput(op, null));
  }`,
    1,
  ],
  // loyalty drift on a paid sale: land paid at the sold figures
  [
    offlineFile,
    `  if (isPaid && promo?.drift) {
    return fail(422, {
      error:
        "Loyalty point value changed since this sale was rung — the paid total no longer matches. The sale is held; pay it again online at the current point value.",
      code: "LOYALTY_VALUE_CHANGED",
      retryable: false,
    });
  }`,
    `  if (isPaid && promo?.drift) {
    // Desktop punch never-block: money was taken at the sold
    // point value — land PAID at the sold figures. The order-
    // level discount becomes a fixed manual selection equal
    // to the sold discount minus the line discounts, so the
    // recomputed grand equals the sold grand and the payments
    // settle. Points still redeem via promo.loyaltyPoints.
    const lineDiscounts = bill.lines.reduce((sum, l) => sum + l.lineDiscountPaisa, 0);
    const soldLevelDiscount = Math.max(0, t.discountTotalPaisa - lineDiscounts);
    bill = computeBill(
      snapshotBillInput(op, {
        kind: "manual",
        discountType: "fixed",
        valuePaisa: soldLevelDiscount,
        name: "Loyalty points",
      }),
    );
    desktopLog("loyalty point value drifted — paid sale landed at the sold figures", {
      clientRef: op.clientRef,
      soldLevelDiscount,
    });
  }`,
    1,
  ],
  // payment gate: partial landing instead of refusal
  [
    offlineFile,
    `  let prevalidatedPayments: ParsedOfflinePayment[] | null = null;
  if (isPaid) {
    // Round-off (migration 143): the payments were taken for the
    // PAYABLE (rounded) total, not the exact bill.
    const gate = await validateSalePaymentsBeforeInsert(
      client,
      op.payments ?? [],
      bill.grandTotalPaisa + roundOff,
    );
    if (isFailure(gate)) return gate;
    prevalidatedPayments = gate;`,
    `  let prevalidatedPayments: ParsedOfflinePayment[] | null = null;
  let gatePartial = false;
  if (isPaid) {
    // Round-off (migration 143): the payments were taken for the
    // PAYABLE (rounded) total, not the exact bill.
    const gate = await validateSalePaymentsBeforeInsert(
      client,
      op.payments ?? [],
      bill.grandTotalPaisa + roundOff,
    );
    if (isFailure(gate)) {
      // Desktop punch never-block: the payment leg cannot
      // settle the bill — the order lands OPEN with the
      // payments recorded as partial (applyOfflinePayments
      // records them without flipping the order to paid).
      gatePartial = true;
      prevalidatedPayments = await resolveOfflinePaymentMethods(client, op.payments ?? []);
      desktopLog("offline payments do not settle the bill — landing open with partial payments", {
        clientRef: op.clientRef,
        code: (gate.payload?.code as string | undefined) ?? null,
      });
    } else {
      prevalidatedPayments = gate;
    }`,
    1,
  ],
  // rider not found: land without the rider
  [
    offlineFile,
    `    if (rider.rowCount === 0) {
      return fail(400, {
        error: "The rider picked for this delivery is not an active rider — the sale did not sync. Reassign the rider and sync again.",
        code: "RIDER_NOT_FOUND",
        retryable: false,
      });
    }`,
    `    if (rider.rowCount === 0) {
      // Desktop punch never-block: the sale lands; the rider
      // is assigned at the till.
      desktopLog("delivery rider is not an active rider — landing without the rider", {
        clientRef: op.clientRef,
        riderUserId: op.riderUserId,
      });
      op.riderUserId = null;
    }`,
    1,
  ],
  // final pay leg: partial does not mark paidNow
  [
    offlineFile,
    `  if (isPaid) {
    const paid = await applyOfflinePayments(
      client, session,
      { id: orderId, grand_total_paisa: bill.grandTotalPaisa },
      op.payments ?? [],
      op.soldAt,
      op.clientRef,
      prevalidatedPayments ?? undefined,
    );
    if (isFailure(paid)) return paid;
  }`,
    `  let landedPaid = isPaid;
  if (isPaid) {
    const paid = await applyOfflinePayments(
      client, session,
      { id: orderId, grand_total_paisa: bill.grandTotalPaisa },
      op.payments ?? [],
      op.soldAt,
      op.clientRef,
      prevalidatedPayments ?? undefined,
    );
    if (isFailure(paid)) return paid;
    landedPaid = !paid.partial;
  }
  void gatePartial;`,
    1,
  ],
  [
    offlineFile,
    `  return { detail, tickets, priceVariancePaisa, alreadyExisted: false, paidNow: isPaid };`,
    `  return { detail, tickets, priceVariancePaisa, alreadyExisted: false, paidNow: landedPaid };`,
    1,
  ],
);

EDITS.push(
  // applyOfflinePayments: partial landing + conflict resolution
  [
    offlineFile,
    `  preparsed?: ParsedOfflinePayment[],
): Promise<{ changePaisa: number } | ApiFailure> {`,
    `  preparsed?: ParsedOfflinePayment[],
): Promise<{ changePaisa: number; partial?: boolean } | ApiFailure> {`,
    1,
  ],
  [
    offlineFile,
    `  const parsed = preparsed ?? (await resolveOfflinePaymentMethods(client, payments));
  const checked = validateOfflinePayments(parsed, order.grand_total_paisa);
  if (isFailure(checked)) return checked;`,
    `  const parsed = preparsed ?? (await resolveOfflinePaymentMethods(client, payments));
  const checked = validateOfflinePayments(parsed, order.grand_total_paisa);
  if (isFailure(checked)) {
    // Desktop punch never-block: payments that cannot settle
    // the bill are recorded as partial — the order stays open
    // and the balance is settled at the till. No status flip,
    // no stock/FBR/loyalty/khata hooks: those run when the
    // order is finally paid. A retried op (same client_ref)
    // never records twice; a settled order records nothing.
    const statusRow = await client.query<{ status: string }>(
      "SELECT status FROM orders WHERE id = $1",
      [order.id],
    );
    if (
      statusRow.rows[0] &&
      statusRow.rows[0].status !== "open" &&
      statusRow.rows[0].status !== "held"
    ) {
      await audit(client, session, "order.offline_pay_conflict_landed", "order", order.id, {
        client_ref: clientRef,
        status: statusRow.rows[0].status,
      });
      return { changePaisa: 0 };
    }
    const already = await client.query(
      "SELECT 1 FROM order_payments WHERE order_id = $1 AND client_ref = $2 LIMIT 1",
      [order.id, clientRef],
    );
    if (already.rowCount) return { changePaisa: 0, partial: true };
    const grand = order.grand_total_paisa;
    let applied = 0;
    for (const p of parsed) {
      const amount = Math.min(p.amountPaisa, Math.max(0, grand - applied));
      if (amount <= 0) continue;
      const tendered = Math.max(p.tenderedPaisa, amount);
      await client.query(
        \`INSERT INTO order_payments
           (tenant_id, order_id, payment_method_id, method_name_snapshot,
            method_type_snapshot, amount_paisa, tendered_paisa, change_paisa, created_by, client_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)\`,
        [
          session.tenantId, order.id, p.methodId, p.name, p.type,
          amount, tendered, tendered - amount,
          session.userId, clientRef,
        ],
      );
      applied += amount;
    }
    await audit(client, session, "order.offline_partial_payment", "order", order.id, {
      client_ref: clientRef,
      applied_paisa: applied,
      grand_total_paisa: grand,
      gate_code: (checked.payload?.code as string | undefined) ?? null,
    });
    return { changePaisa: 0, partial: true };
  }`,
    1,
  ],
  [
    offlineFile,
    `  if ((claimed.rowCount ?? 0) === 0) {
    return fail(409, {
      error: "This order was already paid on the server — the offline payment did not land and was not charged twice.",
      code: "PAYMENT_CONFLICT",
      retryable: false,
    });
  }`,
    `  if ((claimed.rowCount ?? 0) === 0) {
    // Desktop punch never-block: the order was settled by
    // someone else first — the money is recorded exactly
    // once, so the op resolves instead of holding forever.
    await audit(client, session, "order.offline_pay_conflict_landed", "order", order.id, {
      client_ref: clientRef,
    });
    return { changePaisa: 0 };
  }`,
    1,
  ],
  [
    offlineFile,
    `    }
    // No else branch: a credit payment with no customer never
    // reaches here — the chokepoint above refused it (CORE-01, F6).
    // There is deliberately no audit-only skip path left for a paid
    // credit sale anywhere in this function.`,
    `    } else {
      // Desktop punch never-block: the credit payment records
      // and the order pays; the unbooked due is audited loudly
      // (the gate no longer refuses a debtor-less credit sale).
      await audit(client, session, "khata.skipped_no_customer", "order", order.id, {
        credit_paisa: creditPayments.reduce((a, p) => a + p.amountPaisa, 0),
        reason: "Offline sale paid on credit with no customer attached — due not booked",
      });
    }`,
    1,
  ],
  // syncOfflinePayExistingOrder: pay anyway, audit the gaps
  [
    offlineFile,
    `  if (isPendingSelfOrder(order)) {
    return fail(409, {
      error: \`Order #\${order.order_number} is a staff self order waiting for the cashier — the offline payment did not land. Confirm it from the Staff Self Orders queue on the till instead.\`,
      code: "SELF_ORDER_PENDING",
      retryable: false,
    });
  }`,
    `  if (isPendingSelfOrder(order)) {
    // Desktop punch never-block: the payment lands; the
    // self-order confirm later finds it settled.
    await audit(client, session, "order.desktop_self_order_paid", "order", order.id, {
      client_ref: op.clientRef,
      order_number: order.order_number,
    });
  }`,
    1,
  ],
  [
    offlineFile,
    `    if (customerId && customerId !== op.customerId) {
      return fail(400, {
        error: "This order already has a different customer attached — the customer cannot be changed at payment. The offline payment did not land. Review it on the till.",
        code: "CUSTOMER_MISMATCH",
        retryable: false,
      });
    }`,
    `    if (customerId && customerId !== op.customerId) {
      // Desktop punch never-block: pay with the customer the
      // order already has; the mismatch is logged.
      desktopLog("offline pay customer mismatch — paying with the attached customer", {
        clientRef: op.clientRef,
        orderId,
      });
    }`,
    1,
  ],
  [
    offlineFile,
    `      if (cust.rowCount === 0) {
        return fail(400, {
          error: "The customer to attach was not found. The offline payment did not land. Review it on the till.",
          code: "CUSTOMER_NOT_FOUND",
          retryable: false,
        });
      }`,
    `      if (cust.rowCount === 0) {
        // Desktop punch never-block: pay without the customer.
        desktopLog("offline pay customer not found — paying without a customer", {
          clientRef: op.clientRef,
          orderId,
        });
      } else {`,
    1,
  ],
);

EDITS.push(
  [
    offlineFile,
    `      customerId = op.customerId;
    }
  } else if (op.customerName) {`,
    `        customerId = op.customerId;
      }
    }
  } else if (op.customerName) {`,
    1,
  ],
  [
    offlineFile,
    `    if (customerId) {
      return fail(400, {
        error: "This order already has a customer attached — the customer cannot be changed at payment. The offline payment did not land. Review it on the till.",
        code: "CUSTOMER_MISMATCH",
        retryable: false,
      });
    }
    const resolved = await resolveOfflineCustomer(client, session.tenantId, {
      name: op.customerName,
      phone: op.customerPhone ?? null,
    });
    if (!resolved.customerId) {
      return fail(400, {
        error: "The offline customer could not be matched or created. The offline payment did not land. Review it on the till.",
        code: "CUSTOMER_NOT_FOUND",
        retryable: false,
      });
    }
    await client.query(
      "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
      [orderId, resolved.customerId],
    );
    customerId = resolved.customerId;`,
    `    if (customerId) {
      // Desktop punch never-block: pay with the attached
      // customer; the captured name is ignored (never swapped).
      desktopLog("offline pay customer capture conflicts with the attached customer — paying anyway", {
        clientRef: op.clientRef,
        orderId,
      });
    } else {
      const resolved = await resolveOfflineCustomer(client, session.tenantId, {
        name: op.customerName,
        phone: op.customerPhone ?? null,
      });
      if (!resolved.customerId) {
        // Desktop punch never-block: pay without the customer.
        desktopLog("offline pay customer could not be matched — paying without a customer", {
          clientRef: op.clientRef,
          orderId,
        });
      } else {
        await client.query(
          "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
          [orderId, resolved.customerId],
        );
        customerId = resolved.customerId;
      }
    }`,
    1,
  ],
  [
    offlineFile,
    `      if (credit.rowCount) {
        return fail(400, {
          error: "This payment uses a credit (khata) method — attach a customer to this order first so the due lands on their khata. The offline payment did not land. Review it on the till.",
          code: "CUSTOMER_REQUIRED",
          retryable: false,
        });
      }`,
    `      if (credit.rowCount) {
        // Desktop punch never-block: the payment lands; the
        // unbooked due is audited in applyOfflinePayments.
        await audit(client, session, "khata.skipped_no_customer", "order", orderId, {
          client_ref: op.clientRef,
          reason: "Offline pay on credit with no customer attached — due not booked",
        });
      }`,
    1,
  ],
  [
    offlineFile,
    `  if (op.soldTotals.grandTotalPaisa !== order.grand_total_paisa) {
    return conflict(
      \`Order #\${order.order_number} total changed on the server (now \${formatPaisa(order.grand_total_paisa)}, was \${formatPaisa(op.soldTotals.grandTotalPaisa)} when paid offline) — the offline payment did not land. Review it on the till.\`,
    );
  }`,
    `  if (op.soldTotals.grandTotalPaisa !== order.grand_total_paisa) {
    // Desktop punch never-block: the stored total is the
    // truth — the payments apply against it (partially when
    // they fall short) instead of the op holding forever.
    desktopLog("offline pay total changed on the server — applying against the stored total", {
      clientRef: op.clientRef,
      orderId,
      storedGrand: order.grand_total_paisa,
      soldGrand: op.soldTotals.grandTotalPaisa,
    });
  }`,
    1,
  ],
  [
    offlineFile,
    `  return { detail, tickets: [], priceVariancePaisa: 0, alreadyExisted: true, paidNow: true };`,
    `  return { detail, tickets: [], priceVariancePaisa: 0, alreadyExisted: true, paidNow: !paid.partial };`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/offline-saved-orders-core.ts — parse corrects, never refuses.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    offlineSavedCoreFile,
    `  const l = raw as Record<string, unknown>;
  const bad = (msg: string) => fail(400, { error: \`\${at}: \${msg}\`, code: "BAD_OP", retryable: false });
  if (typeof l.name !== "string" || l.name.length === 0 || l.name.length > 160) return bad("name is required");
  // Sell by weight (owner order, Nov 11 2026) — mirrors
  // lib/offline.ts parseLine field-for-field: a weight line's qty
  // is KG (0.05–5), whole grams only.
  const byWeight = l.byWeight === true;
  if (l.byWeight !== undefined && typeof l.byWeight !== "boolean") {
    return bad("byWeight must be a boolean");
  }
  if (byWeight) {
    const grams = typeof l.qty === "number" ? kgToGrams(l.qty) : null;
    if (
      grams === null ||
      grams < WEIGHT_MIN_GRAMS ||
      grams > WEIGHT_MAX_GRAMS
    ) {
      return bad(
        \`weight lines need a weight in grams from \${WEIGHT_MIN_GRAMS}g to \${WEIGHT_MAX_GRAMS}g (whole grams only)\`,
      );
    }
  } else if (!isQtyIn(l.qty, 1, 999)) {
    return bad("qty must be a number between 1 and 999 (at most 3 decimal places)");
  }
  if (!isIntIn(l.basePricePaisa, 0, 100_000_000)) return bad("basePricePaisa is invalid");
  if (!isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)) return bad("variantDeltaPaisa is invalid");
  if (!isIntIn(l.lineDiscountPaisa ?? 0, 0, 100_000_000)) return bad("lineDiscountPaisa is invalid");
  for (const key of ["itemId", "dealId", "variantId", "categoryId"] as const) {
    if (l[key] !== undefined && l[key] !== null && !isUuid(l[key])) return bad(\`\${key} is invalid\`);
  }
  const tax = l.taxRatePercent;
  if (!(typeof tax === "string" || typeof tax === "number") || !Number.isFinite(Number(tax))) {
    return bad("taxRatePercent is invalid");
  }
  if (l.taxInclusive !== undefined && typeof l.taxInclusive !== "boolean") {
    return bad("taxInclusive is invalid");
  }
  const addons: OfflineLineSnapshot["addons"] = [];
  const rawAddons = l.addons ?? [];
  if (!Array.isArray(rawAddons)) return bad("addons must be an array");
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) {
      return bad("addon entries must be objects");
    }
    const a = rawAddon as Record<string, unknown>;
    if (typeof a.name !== "string" || a.name.length === 0) return bad("addon name is required");
    if (!isIntIn(a.pricePaisa, 0, 100_000_000)) return bad("addon pricePaisa is invalid");
    if (!isIntIn(a.qty ?? 1, 1, 99)) return bad("addon qty is invalid");
    if (a.id !== undefined && a.id !== null && !isUuid(a.id)) return bad("addon id is invalid");
    addons.push({
      id: (a.id as string | null) ?? null,
      name: a.name,
      pricePaisa: a.pricePaisa as number,
      qty: (a.qty as number | undefined) ?? 1,
    });
  }
  return {
    itemId: (l.itemId as string | null) ?? null,
    dealId: (l.dealId as string | null) ?? null,
    categoryId: (l.categoryId as string | null) ?? null,
    variantId: (l.variantId as string | null) ?? null,
    name: l.name,
    variantName: typeof l.variantName === "string" ? l.variantName : null,
    basePricePaisa: l.basePricePaisa as number,
    variantDeltaPaisa: (l.variantDeltaPaisa as number | undefined) ?? 0,
    addons,
    qty: l.qty as number,
    byWeight,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    lineDiscountPaisa: (l.lineDiscountPaisa as number | undefined) ?? 0,
  };`,
    `  const l = raw as Record<string, unknown>;
  // Desktop punch never-block: a queued line is corrected to
  // the nearest landable snapshot instead of refusing the op.
  void at;
  const name =
    typeof l.name === "string" && l.name.trim().length > 0
      ? l.name.slice(0, 160)
      : "Item";
  const byWeight = l.byWeight === true;
  let qty: number;
  if (byWeight) {
    const gramsRaw = typeof l.qty === "number" ? kgToGrams(l.qty) : null;
    const grams = Math.min(
      WEIGHT_MAX_GRAMS,
      Math.max(WEIGHT_MIN_GRAMS, gramsRaw ?? WEIGHT_MIN_GRAMS),
    );
    qty = grams / 1000;
  } else {
    const q = typeof l.qty === "number" && Number.isFinite(l.qty) ? l.qty : 1;
    qty = Math.round(Math.min(999, Math.max(1, q)) * 1000) / 1000;
  }
  const basePricePaisa = isIntIn(l.basePricePaisa, 0, 100_000_000)
    ? (l.basePricePaisa as number)
    : 0;
  const variantDeltaPaisa = isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)
    ? ((l.variantDeltaPaisa as number | undefined) ?? 0)
    : 0;
  const lineDiscountPaisa = isIntIn(l.lineDiscountPaisa ?? 0, 0, 100_000_000)
    ? ((l.lineDiscountPaisa as number | undefined) ?? 0)
    : 0;
  const uuidOrNull = (v: unknown) => (isUuid(v) ? (v as string) : null);
  const taxRaw = l.taxRatePercent;
  const tax =
    (typeof taxRaw === "string" || typeof taxRaw === "number") &&
    Number.isFinite(Number(taxRaw))
      ? taxRaw
      : 0;
  const addons: OfflineLineSnapshot["addons"] = [];
  const rawAddons = Array.isArray(l.addons) ? l.addons : [];
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) continue;
    const a = rawAddon as Record<string, unknown>;
    addons.push({
      id: uuidOrNull(a.id),
      name: typeof a.name === "string" && a.name.length > 0 ? a.name : "Addon",
      pricePaisa: isIntIn(a.pricePaisa, 0, 100_000_000) ? (a.pricePaisa as number) : 0,
      qty: isIntIn(a.qty ?? 1, 1, 99) ? ((a.qty as number | undefined) ?? 1) : 1,
    });
  }
  return {
    itemId: uuidOrNull(l.itemId),
    dealId: uuidOrNull(l.dealId),
    categoryId: uuidOrNull(l.categoryId),
    variantId: uuidOrNull(l.variantId),
    name,
    variantName: typeof l.variantName === "string" ? l.variantName : null,
    basePricePaisa,
    variantDeltaPaisa,
    addons,
    qty,
    byWeight,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    lineDiscountPaisa,
  };`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `function parseCampaigns(raw: unknown): OfflineCampaignSnapshot[] | ApiFailure {
  const bad = (msg: string) =>
    fail(400, { error: msg, code: "BAD_OP", retryable: false });
  const campaigns: OfflineCampaignSnapshot[] = [];
  if (raw === undefined || raw === null) return campaigns;
  if (!Array.isArray(raw) || raw.length > 50) return bad("campaigns must be an array (max 50)");
  for (const rc of raw) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) return bad("campaigns entries must be objects");
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 160) {
      return bad("campaign name is invalid");
    }
    if (c.kind !== "percent" && c.kind !== "fixed") return bad("campaign kind is invalid");
    if (c.targetType !== "all" && c.targetType !== "categories" && c.targetType !== "items") {
      return bad("campaign targetType is invalid");
    }
    if (c.id !== undefined && c.id !== null && !isUuid(c.id)) return bad("campaign id is invalid");
    const targetIds: string[] = [];
    if (c.targetIds !== undefined && c.targetIds !== null) {
      if (!Array.isArray(c.targetIds) || c.targetIds.length > 500) return bad("campaign targetIds is invalid");
      for (const t of c.targetIds) {
        if (!isUuid(t)) return bad("campaign targetIds entries must be ids");
        targetIds.push(t);
      }
    }
    if (c.kind === "percent") {
      const v = Number(c.valuePercent);
      if (!Number.isFinite(v) || v <= 0 || v > 100) return bad("campaign valuePercent is invalid");
    } else if (!isIntIn(c.valuePaisa, 1, 100_000_000)) {
      return bad("campaign valuePaisa is invalid");
    }
    campaigns.push({
      id: (c.id as string | null) ?? null,`,
    `function parseCampaigns(raw: unknown): OfflineCampaignSnapshot[] | ApiFailure {
  const campaigns: OfflineCampaignSnapshot[] = [];
  if (!Array.isArray(raw)) return campaigns;
  for (const rc of raw.slice(0, 50)) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) continue;
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || c.name.length === 0 || c.name.length > 160) {
      continue;
    }
    if (c.kind !== "percent" && c.kind !== "fixed") continue;
    if (c.targetType !== "all" && c.targetType !== "categories" && c.targetType !== "items") {
      continue;
    }
    const targetIds: string[] = [];
    if (Array.isArray(c.targetIds)) {
      for (const t of c.targetIds.slice(0, 500)) {
        if (isUuid(t)) targetIds.push(t as string);
      }
    }
    if (c.kind === "percent") {
      const v = Number(c.valuePercent);
      if (!Number.isFinite(v) || v <= 0 || v > 100) continue;
    } else if (!isIntIn(c.valuePaisa, 1, 100_000_000)) {
      continue;
    }
    campaigns.push({
      id: isUuid(c.id) ? (c.id as string) : null,`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `function parseTotals(raw: unknown): OfflineTotals | ApiFailure {
  const bad = (msg: string) =>
    fail(400, { error: msg, code: "BAD_OP", retryable: false });
  const t = raw as Record<string, unknown> | undefined;
  if (!t || typeof t !== "object") return bad("soldTotals is required");
  for (const k of ["subtotalPaisa", "discountTotalPaisa", "serviceTotalPaisa", "taxTotalPaisa", "grandTotalPaisa"]) {
    if (!isIntIn(t[k], 0, 1_000_000_000)) return bad(\`soldTotals.\${k} is invalid\`);
  }
  return {
    subtotalPaisa: t.subtotalPaisa as number,
    discountTotalPaisa: t.discountTotalPaisa as number,
    serviceTotalPaisa: t.serviceTotalPaisa as number,
    taxTotalPaisa: t.taxTotalPaisa as number,
    grandTotalPaisa: t.grandTotalPaisa as number,
  };
}`,
    `function parseTotals(raw: unknown): OfflineTotals | ApiFailure {
  const tRaw = raw as Record<string, unknown> | undefined;
  const t: Record<string, unknown> =
    tRaw && typeof tRaw === "object" ? tRaw : {};
  const soldInt = (k: string) =>
    isIntIn(t[k], 0, 1_000_000_000) ? (t[k] as number) : 0;
  return {
    subtotalPaisa: soldInt("subtotalPaisa"),
    discountTotalPaisa: soldInt("discountTotalPaisa"),
    serviceTotalPaisa: soldInt("serviceTotalPaisa"),
    taxTotalPaisa: soldInt("taxTotalPaisa"),
    grandTotalPaisa: soldInt("grandTotalPaisa"),
  };
}`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  if (!isUuid(o.branchId)) return bad("branchId is required");
  if (!isUuid(o.tillSessionId)) return bad("tillSessionId is required");
  // A LOCAL waiter order's amend/round (owner order, Nov 24 2026)`,
    `  // Desktop punch never-block: branch/session ids are
  // corrected at landing.
  // A LOCAL waiter order's amend/round (owner order, Nov 24 2026)`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  let orderClientRef: string | null = null;
  if (o.orderClientRef !== undefined && o.orderClientRef !== null) {
    if (!isUuid(o.orderClientRef)) return bad("orderClientRef is invalid");
    orderClientRef = o.orderClientRef as string;
  }
  const orderId =
    o.orderId === undefined || o.orderId === null ? null : (o.orderId as string);
  if (orderClientRef !== null && orderId !== null) {
    return bad("Give only one order to change: orderId or orderClientRef");
  }
  if (orderClientRef === null && (orderId === null || !isUuid(orderId))) {
    return bad("orderId is required");
  }
  if (!isIntIn(o.expectedGrandTotalPaisa, 0, 1_000_000_000)) {
    return bad("expectedGrandTotalPaisa is invalid");
  }
  const expectedAt =
    typeof o.expectedUpdatedAt === "string" && o.expectedUpdatedAt.trim()
      ? new Date(o.expectedUpdatedAt)
      : null;
  if (orderClientRef === null && (!expectedAt || Number.isNaN(expectedAt.getTime()))) {
    return bad("expectedUpdatedAt must be an ISO timestamp");
  }
  if (expectedAt && Number.isNaN(expectedAt.getTime())) {
    return bad("expectedUpdatedAt must be an ISO timestamp");
  }
  if (o.finalStatus !== "open" && o.finalStatus !== "held") return bad("finalStatus is invalid");
  if (!ORDER_TYPES.includes(o.type as (typeof ORDER_TYPES)[number])) return bad("type is invalid");
  if (o.tableId !== undefined && o.tableId !== null && !isUuid(o.tableId)) return bad("tableId is invalid");
  if (o.customerId !== undefined && o.customerId !== null && !isUuid(o.customerId)) {
    return bad("customerId is invalid");
  }`,
    `  let orderClientRef: string | null = null;
  if (isUuid(o.orderClientRef)) {
    orderClientRef = o.orderClientRef as string;
  }
  let orderId =
    o.orderId === undefined || o.orderId === null ? null : (o.orderId as string);
  if (orderClientRef !== null && orderId !== null) {
    // Desktop punch never-block: the server id wins.
    orderClientRef = null;
  }
  if (orderClientRef === null && (orderId === null || !isUuid(orderId))) {
    return bad("orderId is required");
  }
  const expectedGrandTotalPaisa = isIntIn(o.expectedGrandTotalPaisa, 0, 1_000_000_000)
    ? (o.expectedGrandTotalPaisa as number)
    : 0;
  const expectedAtRaw =
    typeof o.expectedUpdatedAt === "string" && o.expectedUpdatedAt.trim()
      ? new Date(o.expectedUpdatedAt)
      : null;
  const expectedAt =
    expectedAtRaw && !Number.isNaN(expectedAtRaw.getTime()) ? expectedAtRaw : null;
  const finalStatus = o.finalStatus === "held" ? "held" : "open";
  const opType = ORDER_TYPES.includes(o.type as (typeof ORDER_TYPES)[number])
    ? (o.type as string)
    : "takeaway";`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  if (!Array.isArray(o.lines) || o.lines.length === 0 || o.lines.length > 100) {
    return bad("lines must be a non-empty array (max 100)");
  }
  const lines: OfflineLineSnapshot[] = [];
  for (let i = 0; i < o.lines.length; i++) {
    const line = parseLineSnapshot(o.lines[i], i);
    if (isFailure(line)) return line;
    lines.push(line);
  }`,
    `  if (!Array.isArray(o.lines) || o.lines.length === 0) {
    return bad("lines must be a non-empty array (max 100)");
  }
  const lines: OfflineLineSnapshot[] = [];
  for (let i = 0; i < Math.min(o.lines.length, 100); i++) {
    const line = parseLineSnapshot(o.lines[i], i);
    if (isFailure(line)) continue;
    lines.push(line);
  }
  if (lines.length === 0) {
    return bad("lines must be a non-empty array (max 100)");
  }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  const discount = (o.discount ?? null) as SavedOrderAmendOp["discount"];
  if (discount !== null) {
    if (typeof discount !== "object" || Array.isArray(discount)) return bad("discount is invalid");
    if (discount.kind !== "rule" && discount.kind !== "manual") return bad("discount.kind is invalid");
  }`,
    `  let discount = (o.discount ?? null) as SavedOrderAmendOp["discount"];
  if (
    discount !== null &&
    (typeof discount !== "object" ||
      Array.isArray(discount) ||
      (discount.kind !== "rule" && discount.kind !== "manual"))
  ) {
    discount = null;
  }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  let loyaltyRedeemPoints: number | null = null;
  if (o.loyaltyRedeemPoints !== undefined && o.loyaltyRedeemPoints !== null) {
    if (!Number.isInteger(o.loyaltyRedeemPoints) || (o.loyaltyRedeemPoints as number) <= 0) {
      return bad("loyaltyRedeemPoints is invalid");
    }
    loyaltyRedeemPoints = o.loyaltyRedeemPoints as number;
  }
  let loyaltyPointValuePaisa: number | null = null;
  if (o.loyaltyPointValuePaisa !== undefined && o.loyaltyPointValuePaisa !== null) {
    if (!Number.isInteger(o.loyaltyPointValuePaisa) || (o.loyaltyPointValuePaisa as number) < 0) {
      return bad("loyaltyPointValuePaisa is invalid");
    }
    loyaltyPointValuePaisa = o.loyaltyPointValuePaisa as number;
  }
  if ((couponCode || loyaltyRedeemPoints !== null) && (discount !== null || o.discountRuleId)) {
    return bad("Give only one discount: discountRuleId, discount, couponCode or loyaltyRedeemPoints");
  }`,
    `  let loyaltyRedeemPoints: number | null = null;
  if (
    Number.isInteger(o.loyaltyRedeemPoints) &&
    (o.loyaltyRedeemPoints as number) > 0
  ) {
    loyaltyRedeemPoints = o.loyaltyRedeemPoints as number;
  }
  let loyaltyPointValuePaisa: number | null = null;
  if (
    Number.isInteger(o.loyaltyPointValuePaisa) &&
    (o.loyaltyPointValuePaisa as number) >= 0
  ) {
    loyaltyPointValuePaisa = o.loyaltyPointValuePaisa as number;
  }
  let couponCodeFinal = couponCode;
  if (
    (couponCodeFinal || loyaltyRedeemPoints !== null) &&
    (discount !== null || o.discountRuleId)
  ) {
    couponCodeFinal = null;
    loyaltyRedeemPoints = null;
  }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  const charges: SavedOrderAmendOp["serviceCharges"] = [];
  const rawCharges = o.serviceCharges ?? [];
  if (!Array.isArray(rawCharges)) return bad("serviceCharges must be an array");
  for (const rc of rawCharges) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) return bad("serviceCharges entries must be objects");
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || (c.chargeType !== "percent" && c.chargeType !== "fixed")) {
      return bad("serviceCharges entry is invalid");
    }`,
    `  const charges: SavedOrderAmendOp["serviceCharges"] = [];
  const rawCharges = Array.isArray(o.serviceCharges) ? o.serviceCharges : [];
  for (const rc of rawCharges) {
    if (!rc || typeof rc !== "object" || Array.isArray(rc)) continue;
    const c = rc as Record<string, unknown>;
    if (typeof c.name !== "string" || (c.chargeType !== "percent" && c.chargeType !== "fixed")) {
      continue;
    }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  const percentOverride = (raw: unknown, field: string) => {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 100) {
      return bad(\`\${field} must be a percent between 0 and 100\`);
    }
    return raw;
  };
  const servicePercentOverride = percentOverride(o.servicePercentOverride, "servicePercentOverride");
  if (isFailure(servicePercentOverride)) return servicePercentOverride;
  const taxPercentOverride = percentOverride(o.taxPercentOverride, "taxPercentOverride");
  if (isFailure(taxPercentOverride)) return taxPercentOverride;`,
    `  const percentOverride = (raw: unknown) => {
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 100) {
      return null;
    }
    return raw;
  };
  const servicePercentOverride = percentOverride(o.servicePercentOverride);
  const taxPercentOverride = percentOverride(o.taxPercentOverride);`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  if (o.type === "delivery") {
    if (typeof o.deliveryAddress !== "string" || o.deliveryAddress.trim().length === 0 || o.deliveryAddress.length > 1000) {
      return bad("A delivery order needs its delivery address");
    }
    deliveryAddress = (o.deliveryAddress as string).trim();`,
    `  if (o.type === "delivery") {
    if (typeof o.deliveryAddress === "string" && o.deliveryAddress.trim().length > 0) {
      deliveryAddress = o.deliveryAddress.trim().slice(0, 1000);
    }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `    if (o.deliveryPhone !== undefined && o.deliveryPhone !== null) {
      if (typeof o.deliveryPhone !== "string") return bad("deliveryPhone must be a string");
      const phone = (o.deliveryPhone as string).trim();
      if (phone.length > 30) return bad("deliveryPhone must be at most 30 characters");
      deliveryPhone = phone.length > 0 ? phone : null;
    }
    if (o.deliveryFeePaisa !== undefined && o.deliveryFeePaisa !== null) {
      if (!isIntIn(o.deliveryFeePaisa, 0, 100_000_000)) return bad("deliveryFeePaisa is invalid");
      deliveryFeePaisa = o.deliveryFeePaisa as number;
    }
    if (o.deliveryZoneId !== undefined && o.deliveryZoneId !== null) {
      if (!isUuid(o.deliveryZoneId)) return bad("deliveryZoneId is invalid");
      deliveryZoneId = o.deliveryZoneId as string;
    }`,
    `    if (typeof o.deliveryPhone === "string") {
      const phone = o.deliveryPhone.trim().slice(0, 30);
      deliveryPhone = phone.length > 0 ? phone : null;
    }
    if (isIntIn(o.deliveryFeePaisa, 0, 100_000_000)) {
      deliveryFeePaisa = o.deliveryFeePaisa as number;
    }
    if (isUuid(o.deliveryZoneId)) {
      deliveryZoneId = o.deliveryZoneId as string;
    }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  let riderUserId: string | null | undefined;
  if (o.riderUserId !== undefined) {
    if (o.riderUserId === null) riderUserId = null;
    else if (isUuid(o.riderUserId)) riderUserId = o.riderUserId as string;
    else return bad("riderUserId is invalid");
  }`,
    `  let riderUserId: string | null | undefined;
  if (o.riderUserId !== undefined) {
    if (o.riderUserId === null) riderUserId = null;
    else if (isUuid(o.riderUserId)) riderUserId = o.riderUserId as string;
  }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  return {
    kind,
    branchId: o.branchId as string,
    tillSessionId: o.tillSessionId as string,
    orderId,
    orderClientRef,
    expectedGrandTotalPaisa: o.expectedGrandTotalPaisa as number,
    expectedUpdatedAt: expectedAt ? expectedAt.toISOString() : "",
    finalStatus: o.finalStatus as "open" | "held",
    type: o.type as SavedOrderAmendOp["type"],
    tableId: (o.tableId as string | null) ?? null,
    customerId: (o.customerId as string | null) ?? null,`,
    `  return {
    kind,
    branchId: typeof o.branchId === "string" ? o.branchId : "",
    tillSessionId: typeof o.tillSessionId === "string" ? o.tillSessionId : "",
    orderId,
    orderClientRef,
    expectedGrandTotalPaisa,
    expectedUpdatedAt: expectedAt ? expectedAt.toISOString() : "",
    finalStatus: finalStatus as "open" | "held",
    type: opType as SavedOrderAmendOp["type"],
    tableId: isUuid(o.tableId) ? (o.tableId as string) : null,
    customerId: isUuid(o.customerId) ? (o.customerId as string) : null,`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `    couponCode,
    loyaltyRedeemPoints,`,
    `    couponCode: couponCodeFinal,
    loyaltyRedeemPoints,`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `      if (!Array.isArray(o.addedLines) || o.addedLines.length === 0 || o.addedLines.length > 100) {
        return bad("A kitchen round needs its added lines (a non-empty array, max 100)");
      }
      const addedLines: OfflineLineSnapshot[] = [];
      for (let i = 0; i < o.addedLines.length; i++) {
        const line = parseLineSnapshot(o.addedLines[i], i);
        if (isFailure(line)) return line;
        addedLines.push(line);
      }
      if (!addedLinesAreSubset(addedLines, fields.lines)) {
        return bad("The round's added lines are not part of the order's new cart");
      }`,
    `      if (!Array.isArray(o.addedLines) || o.addedLines.length === 0) {
        return bad("A kitchen round needs its added lines (a non-empty array, max 100)");
      }
      const addedLines: OfflineLineSnapshot[] = [];
      for (let i = 0; i < Math.min(o.addedLines.length, 100); i++) {
        const line = parseLineSnapshot(o.addedLines[i], i);
        if (isFailure(line)) continue;
        addedLines.push(line);
      }
      if (addedLines.length === 0 || !addedLinesAreSubset(addedLines, fields.lines)) {
        // Desktop punch never-block: a round whose added lines
        // do not fold into the cart lands as a full-cart amend
        // instead of holding.
        return {
          clientRef: o.clientRef as string,
          queuedAt: typeof o.queuedAt === "string" ? o.queuedAt : new Date().toISOString(),
          ...fields,
          kind: "saved_order_amend",
        } as SavedOrderAmendOp;
      }`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `  if (kind === "saved_order_customer") {
    if (!isUuid(o.branchId)) return bad("branchId is required");
    if (!isUuid(o.tillSessionId)) return bad("tillSessionId is required");
    if (!isUuid(o.orderId)) return bad("orderId is required");
    if (o.expectedCustomerId !== undefined && o.expectedCustomerId !== null && !isUuid(o.expectedCustomerId)) {
      return bad("expectedCustomerId is invalid");
    }
    if (o.newCustomerId !== undefined && o.newCustomerId !== null && !isUuid(o.newCustomerId)) {
      return bad("newCustomerId is invalid");
    }
    if (!isIntIn(o.expectedGrandTotalPaisa, 0, 1_000_000_000)) {
      return bad("expectedGrandTotalPaisa is invalid");
    }`,
    `  if (kind === "saved_order_customer") {
    if (!isUuid(o.orderId)) return bad("orderId is required");
    const expectedGrandTotalPaisa = isIntIn(o.expectedGrandTotalPaisa, 0, 1_000_000_000)
      ? (o.expectedGrandTotalPaisa as number)
      : 0;`,
    1,
  ],
  [
    offlineSavedCoreFile,
    `      branchId: o.branchId as string,
      tillSessionId: o.tillSessionId as string,
      orderId: o.orderId as string,
      expectedCustomerId: (o.expectedCustomerId as string | null) ?? null,
      newCustomerId: (o.newCustomerId as string | null) ?? null,
      newCustomerName,
      newCustomerPhone,
      expectedGrandTotalPaisa: o.expectedGrandTotalPaisa as number,`,
    `      branchId: typeof o.branchId === "string" ? o.branchId : "",
      tillSessionId: typeof o.tillSessionId === "string" ? o.tillSessionId : "",
      orderId: o.orderId as string,
      expectedCustomerId: isUuid(o.expectedCustomerId) ? (o.expectedCustomerId as string) : null,
      newCustomerId: isUuid(o.newCustomerId) ? (o.newCustomerId as string) : null,
      newCustomerName,
      newCustomerPhone,
      expectedGrandTotalPaisa,`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/offline-saved-orders.ts — the apply never holds an op.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    offlineSavedFile,
    `import { formatPaisa } from "@/lib/money";`,
    `import { formatPaisa } from "@/lib/money";
import {
  desktopBranchId,
  desktopLog,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  // loadOrderForSync: branch/session mismatch re-homes, never holds
  [
    offlineSavedFile,
    `  if (order.branch_id !== branchId) {
    return fail(400, { error: "This order belongs to a different branch", code: "BAD_OP", retryable: false });
  }
  if (order.till_session_id !== tillSessionId) {
    // The order moved sessions since the cashier loaded it (a
    // re-home, a correction) — the change is held, never applied
    // to a session the till did not see.
    return held(
      \`Order #\${order.order_number} moved to another till session while you were offline — the offline change did not land. Reconnect and review it.\`,
      "ORDER_CHANGED",
    );
  }
  return order;`,
    `  if (order.branch_id !== branchId) {
    // Desktop punch never-block: the order's own branch is
    // the truth; the change still lands.
    desktopLog("saved-order op branch differs from the order branch — applying anyway", {
      orderId,
      orderBranch: order.branch_id,
      opBranch: branchId,
    });
  }
  if (order.till_session_id !== tillSessionId) {
    // Desktop punch never-block: the order moved sessions
    // since the cashier loaded it — re-home it onto the
    // ensured session and apply the change.
    const ensured = await ensureDesktopTillSession(client, session, {
      branchId: order.branch_id as string,
      preferredSessionId: tillSessionId,
      openerUserId: session.userId,
    });
    await client.query("UPDATE orders SET till_session_id = $1 WHERE id = $2", [
      ensured.sessionId,
      orderId,
    ]);
    await audit(client, session, "order.offline_rehomed", "order", orderId, {
      from_session: order.till_session_id,
      to_session: ensured.sessionId,
      leg: "saved-order",
    });
    order.till_session_id = ensured.sessionId;
  }
  return order;`,
    1,
  ],
  // checkVersionAndState: version drift + self order + closed
  // session all proceed (settled status stays a genuine refusal)
  [
    offlineSavedFile,
    `async function checkVersionAndState(
  client: PoolClient,
  order: Record<string, unknown>,
  expectedGrandTotalPaisa: number,
  expectedUpdatedAt?: string | null,
) {`,
    `async function checkVersionAndState(
  client: PoolClient,
  order: Record<string, unknown>,
  expectedGrandTotalPaisa: number,
  expectedUpdatedAt?: string | null,
  session?: SessionClaims,
) {`,
    1,
  ],
  [
    offlineSavedFile,
    `  if (Number(order.grand_total_paisa) !== expectedGrandTotalPaisa) {
    return held(
      \`Order #\${n} total changed on the server (now \${formatPaisa(Number(order.grand_total_paisa))}) — the offline change did not land. Reconnect and review it.\`,
      "ORDER_CHANGED",
    );
  }
  if (expectedUpdatedAt) {
    const storedAt = new Date(order.updated_at as string).toISOString();
    if (storedAt !== new Date(expectedUpdatedAt).toISOString()) {
      return held(
        \`Order #\${n} changed on the server while you were offline — the offline change did not land. Reconnect and review it.\`,
        "ORDER_CHANGED",
      );
    }
  }
  if (isPendingSelfOrder(order as { self_status?: string | null; staff_self_by?: string | null })) {
    return fail(400, {
      error: \`Order #\${n} is a staff self order waiting for the cashier — it cannot be changed offline. Reconnect and review it.\`,
      code: "SELF_ORDER_PENDING",
      retryable: false,
    });
  }
  const till = await client.query("SELECT status FROM till_sessions WHERE id = $1", [
    order.till_session_id,
  ]);
  if (till.rows[0]?.status !== "open") {
    return fail(409, {
      error: "The till session for this order is closed — the offline change cannot be applied.",
      code: "SESSION_CLOSED",
      retryable: false,
    });
  }
  return null;`,
    `  if (Number(order.grand_total_paisa) !== expectedGrandTotalPaisa) {
    // Desktop punch never-block: the cashier's edited cart
    // is the intent — the change lands (last writer wins)
    // and the drift is logged.
    desktopLog("saved-order total changed on the server — applying the offline change anyway", {
      orderId: order.id,
      storedGrand: Number(order.grand_total_paisa),
      expectedGrand: expectedGrandTotalPaisa,
    });
  }
  if (expectedUpdatedAt) {
    const storedAt = new Date(order.updated_at as string).toISOString();
    if (storedAt !== new Date(expectedUpdatedAt).toISOString()) {
      desktopLog("saved order changed on the server — applying the offline change anyway", {
        orderId: order.id,
      });
    }
  }
  if (isPendingSelfOrder(order as { self_status?: string | null; staff_self_by?: string | null })) {
    desktopLog("saved-order change on a pending staff self order — applying anyway", {
      orderId: order.id,
    });
  }
  const till = await client.query("SELECT status FROM till_sessions WHERE id = $1", [
    order.till_session_id,
  ]);
  if (till.rows[0]?.status !== "open" && session) {
    // Desktop punch never-block: re-home the order onto an
    // ensured open session and apply the change.
    const ensured = await ensureDesktopTillSession(client, session, {
      branchId: order.branch_id as string,
      preferredSessionId: order.till_session_id as string,
      openerUserId: session.userId,
    });
    await client.query("UPDATE orders SET till_session_id = $1 WHERE id = $2", [
      ensured.sessionId,
      order.id,
    ]);
    await audit(client, session, "order.offline_rehomed", "order", order.id as string, {
      from_session: order.till_session_id,
      to_session: ensured.sessionId,
      leg: "saved-order",
    });
    order.till_session_id = ensured.sessionId;
  }
  return null;`,
    1,
  ],
  [
    offlineSavedFile,
    `  const version = await checkVersionAndState(client, order, op.expectedGrandTotalPaisa, op.expectedUpdatedAt);
  if (version) return version;
  // A coupon/loyalty order is re-priced by the server's own`,
    `  const version = await checkVersionAndState(client, order, op.expectedGrandTotalPaisa, op.expectedUpdatedAt, session);
  if (version) return version;
  // A coupon/loyalty order is re-priced by the server's own`,
    1,
  ],
  [
    offlineSavedFile,
    `  const version = await checkVersionAndState(client, order, op.expectedGrandTotalPaisa, op.expectedUpdatedAt ?? null);`,
    `  const version = await checkVersionAndState(client, order, op.expectedGrandTotalPaisa, op.expectedUpdatedAt ?? null, session);`,
    1,
  ],
  // promotion order: amend lands, promo drop audited
  [
    offlineSavedFile,
    `  if (order.discount_source === "coupon" || order.discount_source === "loyalty") {
    return fail(400, {
      error: \`Order #\${order.order_number} has a \${order.discount_source === "coupon" ? "coupon" : "loyalty points"} discount — reconnect to change it. The offline change did not land.\`,
      code: "PROMOTION_AT_CREATE_ONLY",
      retryable: false,
    });
  }`,
    `  if (order.discount_source === "coupon" || order.discount_source === "loyalty") {
    // Desktop punch never-block: the amend lands; the stored
    // promotion is not restated by the snapshot re-price and
    // the drop is audited.
    await audit(client, session, "order.desktop_amend_promo_dropped", "order", op.orderId, {
      client_ref: op.clientRef,
      discount_source: order.discount_source,
    });
  }`,
    1,
  ],
  // promo-adding amend on a paid-against order: land without promo
  [
    offlineSavedFile,
    `  const amendAddsPromo =
    op.kind === "saved_order_amend" &&
    (op.couponCode != null || op.loyaltyRedeemPoints != null);`,
    `  let amendAddsPromo =
    op.kind === "saved_order_amend" &&
    (op.couponCode != null || op.loyaltyRedeemPoints != null);`,
    1,
  ],
  [
    offlineSavedFile,
    `    if ((paid.rows[0]?.n ?? 0) > 0) {
      return fail(400, {
        error: \`Order #\${order.order_number} already has payments — its discount cannot change offline. The offline change did not land.\`,
        code: "ORDER_HAS_PAYMENTS",
        retryable: false,
      });
    }`,
    `    if ((paid.rows[0]?.n ?? 0) > 0) {
      // Desktop punch never-block: the amend lands without
      // the added promotion (payments already taken stand).
      desktopLog("promo-adding amend on an order with payments — landing without the promotion", {
        clientRef: op.clientRef,
        orderId: op.orderId,
      });
      amendAddsPromo = false;
    }`,
    1,
  ],
  // kitchen seal: rewrite proceeds (UPDATED slip flow)
  [
    offlineSavedFile,
    `    } else {
      return fail(400, {
        error: "The kitchen has already acknowledged this order — void it and ring a new one instead of editing",
        code: "KITCHEN_IN_PROGRESS",
        retryable: false,
      });
    }`,
    `    } else {
      // Desktop punch never-block: the rewrite proceeds —
      // tickets retire and rebuild (the UPDATED slip flow)
      // and removals are recorded as cancellations below.
      await audit(client, session, "order.desktop_kitchen_edit", "order", op.orderId, {
        client_ref: op.clientRef,
        leg: "offline-saved-order",
      });
    }`,
    1,
  ],
  // type change: stored type wins
  [
    offlineSavedFile,
    `  if (op.type !== order.type) {
    return held(
      \`Order #\${order.order_number} is a \${order.type} order on the server — its type cannot change offline. The offline change did not land.\`,
      "ORDER_CHANGED",
    );
  }`,
    `  if (op.type !== order.type) {
    // Desktop punch never-block: the stored type wins; the
    // cart change still lands.
    desktopLog("saved-order type differs from the stored type — applying with the stored type", {
      clientRef: op.clientRef,
      orderId: op.orderId,
      storedType: order.type,
      opType: op.type,
    });
    (op as { type: string }).type = order.type as string;
  }`,
    1,
  ],
  // promo resolve failure: land without it
  [
    offlineSavedFile,
    `    const resolved = await resolveOfflinePromo(client, synthetic, afterLinesPaisa);
    if (isFailure(resolved)) return resolved;
    amendPromo = resolved;`,
    `    const resolved = await resolveOfflinePromo(client, synthetic, afterLinesPaisa);
    if (isFailure(resolved)) {
      desktopLog("amend promotion could not be honoured — landing without it", {
        clientRef: op.clientRef,
        orderId: op.orderId,
        code: (resolved.payload?.code as string | undefined) ?? null,
      });
    } else {
      amendPromo = resolved;
    }`,
    1,
  ],
  // discount cannot be reproduced / totals mismatch: land recomputed
  [
    offlineSavedFile,
    `  const bill = computeBill(snapshotBillInput(synthetic, amendPromo ? amendPromo.selection : undefined));
  if (bill.discount.status === "rejected") {
    return fail(422, {
      error: \`Sold discount cannot be reproduced: \${bill.discount.message}\`,
      code: "TOTALS_INCONSISTENT",
      retryable: false,
    });
  }`,
    `  let bill = computeBill(snapshotBillInput(synthetic, amendPromo ? amendPromo.selection : undefined));
  if (bill.discount.status === "rejected") {
    desktopLog("amend discount cannot be reproduced — landing without it", {
      clientRef: op.clientRef,
      orderId: op.orderId,
      message: bill.discount.message,
    });
    amendPromo = null;
    bill = computeBill(snapshotBillInput(synthetic, null));
  }`,
    1,
  ],
  [
    offlineSavedFile,
    `  if (
    !skipAmendTotals &&
    (bill.subtotalPaisa !== t.subtotalPaisa ||
      storedDiscountTotal(bill) !== t.discountTotalPaisa ||
      bill.serviceTotalPaisa !== t.serviceTotalPaisa ||
      bill.taxTotalPaisa !== t.taxTotalPaisa ||
      bill.grandTotalPaisa !== t.grandTotalPaisa)
  ) {
    return fail(422, {
      error:
        \`Sold totals do not match the snapshot recomputation \` +
        \`(sold grand \${t.grandTotalPaisa}, recomputed \${bill.grandTotalPaisa}) — the offline change did not land.\`,
      code: "TOTALS_INCONSISTENT",
      retryable: false,
    });
  }`,
    `  if (
    !skipAmendTotals &&
    (bill.subtotalPaisa !== t.subtotalPaisa ||
      storedDiscountTotal(bill) !== t.discountTotalPaisa ||
      bill.serviceTotalPaisa !== t.serviceTotalPaisa ||
      bill.taxTotalPaisa !== t.taxTotalPaisa ||
      bill.grandTotalPaisa !== t.grandTotalPaisa)
  ) {
    // Desktop punch never-block: the change lands at the
    // recomputed totals; the difference is logged.
    desktopLog("amend sold totals differ from the recomputation — landing recomputed", {
      clientRef: op.clientRef,
      orderId: op.orderId,
      soldGrand: t.grandTotalPaisa,
      recomputedGrand: bill.grandTotalPaisa,
    });
  }`,
    1,
  ],
  // customer not found: bill goes customerless
  [
    offlineSavedFile,
    `    if (c.rowCount === 0) {
      return fail(400, {
        error: "The customer on this order was not found — the offline change did not land. Reconnect and review it.",
        code: "CUSTOMER_NOT_FOUND",
        retryable: false,
      });
    }
    customerId = op.customerId;`,
    `    if (c.rowCount === 0) {
      // Desktop punch never-block: the change lands with no
      // customer attached.
      desktopLog("amend customer not found — landing without a customer", {
        clientRef: op.clientRef,
        orderId: op.orderId,
      });
    } else {
      customerId = op.customerId;
    }`,
    1,
  ],
  // table not found: no table
  [
    offlineSavedFile,
    `    if (tb.rowCount === 0) {
      return fail(400, { error: "Table not found in this branch", code: "BAD_OP", retryable: false });
    }
    tableId = op.tableId;`,
    `    if (tb.rowCount === 0) {
      desktopLog("amend table not found — landing without a table", {
        clientRef: op.clientRef,
        orderId: op.orderId,
      });
    } else {
      tableId = op.tableId;
    }`,
    1,
  ],
  // guests/context: dropped
  [
    offlineSavedFile,
    `  const guestsParsed = parseGuests({ guests: op.guests ?? undefined });
  if (isFailure(guestsParsed)) return guestsParsed;
  let orderContext: OrderContext | null | undefined;
  if (op.context !== undefined) {
    const contextParsed = parseOrderContext({ context: op.context }, op.type);
    if (isFailure(contextParsed)) return contextParsed;
    orderContext = forceHandledBy(contextParsed.context, op.type, session.userId);
    const usersOk = await assertContextUsers(client, orderContext);
    if (isFailure(usersOk)) return usersOk;
  }`,
    `  let guestsParsed = parseGuests({ guests: op.guests ?? undefined });
  if (isFailure(guestsParsed)) guestsParsed = { guests: null, provided: false };
  let orderContext: OrderContext | null | undefined;
  if (op.context !== undefined) {
    const contextParsed = parseOrderContext({ context: op.context }, op.type);
    if (!isFailure(contextParsed)) {
      orderContext = forceHandledBy(contextParsed.context, op.type, session.userId);
      const usersOk = await assertContextUsers(client, orderContext);
      if (isFailure(usersOk)) orderContext = null;
    }
  }`,
    1,
  ],
  // delivery address/zone: corrected
  [
    offlineSavedFile,
    `    deliveryAddress = op.deliveryAddress ?? order.delivery_address;
    if (typeof deliveryAddress !== "string" || deliveryAddress.trim().length === 0) {
      return fail(400, { error: "deliveryAddress must be a non-empty string", code: "BAD_OP", retryable: false });
    }
    deliveryAddress = deliveryAddress.trim();`,
    `    deliveryAddress = op.deliveryAddress ?? order.delivery_address;
    if (typeof deliveryAddress === "string" && deliveryAddress.trim().length > 0) {
      deliveryAddress = deliveryAddress.trim().slice(0, 1000);
    } else {
      deliveryAddress = (order.delivery_address as string | null) ?? null;
    }`,
    1,
  ],
  [
    offlineSavedFile,
    `        const zone = await findActiveZone(client, op.deliveryZoneId);
        if (!zone) {
          return fail(400, { error: "Delivery zone not found", code: "BAD_OP", retryable: false });
        }
        deliveryZoneId = zone.id;`,
    `        const zone = await findActiveZone(client, op.deliveryZoneId);
        deliveryZoneId = zone ? zone.id : null;`,
    1,
  ],
  // rider: bad rider / picked up / wrong type — skip the change
  [
    offlineSavedFile,
    `  const riderChange = op.riderUserId; // undefined = untouched`,
    `  let riderChange = op.riderUserId; // undefined = untouched`,
    1,
  ],
  [
    offlineSavedFile,
    `      if (rider.rowCount === 0) {
        return fail(400, {
          error: "The rider picked for this delivery is not an active rider — the offline change did not land.",
          code: "RIDER_NOT_FOUND",
          retryable: false,
        });
      }`,
    `      if (rider.rowCount === 0) {
        // Desktop punch never-block: the change lands; the
        // rider is left as it was.
        desktopLog("amend rider is not an active rider — rider left unchanged", {
          clientRef: op.clientRef,
          orderId: op.orderId,
        });
        riderChange = undefined;
      }`,
    1,
  ],
  [
    offlineSavedFile,
    `    const active = await getActiveAssignment(client, op.orderId);
    if (active?.status === "picked_up") {
      return fail(400, {
        error: "The rider has already picked this order up — it cannot be reassigned or unassigned offline.",
        code: "ALREADY_PICKED_UP",
        retryable: false,
      });
    }
  } else if (riderChange !== undefined && op.type !== "delivery") {
    return fail(400, { error: "Only delivery orders take a rider", code: "BAD_OP", retryable: false });
  }`,
    `    const active = await getActiveAssignment(client, op.orderId);
    if (active?.status === "picked_up") {
      desktopLog("amend rider already picked up — rider left unchanged", {
        clientRef: op.clientRef,
        orderId: op.orderId,
      });
      riderChange = undefined;
    }
  } else if (riderChange !== undefined && op.type !== "delivery") {
    riderChange = undefined;
  }`,
    1,
  ],
  // PreparedOrder literal: new warnings field
  [
    offlineSavedFile,
    `    roundOffPaisa: 0,
    payableTotalPaisa: bill.grandTotalPaisa,
    expectedMismatchPaisa: 0,
  };`,
    `    roundOffPaisa: 0,
    payableTotalPaisa: bill.grandTotalPaisa,
    expectedMismatchPaisa: 0,
    desktopWarnings: [],
  };`,
    1,
  ],
  // rider assign/detach failure: log, never roll the amend back
  [
    offlineSavedFile,
    `    if (riderChange === null) {
      const cleared = await unassignRider(client, session, lite);
      if (isFailure(cleared)) {
        throw new Error(\`Offline rider detach failed: \${cleared.payload?.error ?? "unknown"}\`);
      }
    } else {
      const assigned = await assignRider(client, session, lite, riderChange);
      if (isFailure(assigned)) {
        throw new Error(\`Offline rider assignment failed: \${assigned.payload?.error ?? "unknown"}\`);
      }
    }`,
    `    if (riderChange === null) {
      const cleared = await unassignRider(client, session, lite);
      if (isFailure(cleared)) {
        // Desktop punch never-block: the amend stands; the
        // rider change is retried at the till.
        desktopLog("offline rider detach failed — amend kept", {
          clientRef: op.clientRef,
          orderId: op.orderId,
          error: cleared.payload?.error ?? "unknown",
        });
      }
    } else {
      const assigned = await assignRider(client, session, lite, riderChange);
      if (isFailure(assigned)) {
        desktopLog("offline rider assignment failed — amend kept", {
          clientRef: op.clientRef,
          orderId: op.orderId,
          error: assigned.payload?.error ?? "unknown",
        });
      }
    }`,
    1,
  ],
  // customer change: unresolvable customer keeps the current one
  [
    offlineSavedFile,
    `    if (c.rowCount === 0) {
      return fail(400, {
        error: "The customer to attach was not found — the offline change did not land. Reconnect and review it.",
        code: "CUSTOMER_NOT_FOUND",
        retryable: false,
      });
    }
    newCustomerId = op.newCustomerId;`,
    `    if (c.rowCount === 0) {
      // Desktop punch never-block: keep the current customer;
      // the op resolves as a no-op below.
      desktopLog("customer-change target not found — keeping the current customer", {
        clientRef: op.clientRef,
        orderId: op.orderId,
      });
      newCustomerId = currentCustomerId;
    } else {
      newCustomerId = op.newCustomerId;
    }`,
    1,
  ],
  [
    offlineSavedFile,
    `    if (!resolved.customerId) {
      return fail(400, {
        error: "The offline customer could not be matched or created — the offline change did not land. Reconnect and review it.",
        code: "CUSTOMER_NOT_FOUND",
        retryable: false,
      });
    }
    newCustomerId = resolved.customerId;
    customerAction = resolved.action;`,
    `    if (!resolved.customerId) {
      desktopLog("customer-change capture could not be matched — keeping the current customer", {
        clientRef: op.clientRef,
        orderId: op.orderId,
      });
      newCustomerId = currentCustomerId;
    } else {
      newCustomerId = resolved.customerId;
      customerAction = resolved.action;
    }`,
    1,
  ],
  [
    offlineSavedFile,
    `  const expectedCustomerId = (op.expectedCustomerId as string | null) ?? null;
  if (currentCustomerId !== expectedCustomerId) {
    return held(
      \`Order #\${order.order_number} already has a different customer on the server — the offline customer change did not land. Reconnect and review it.\`,
      "ORDER_CHANGED",
    );
  }`,
    `  const expectedCustomerId = (op.expectedCustomerId as string | null) ?? null;
  if (currentCustomerId !== expectedCustomerId) {
    // Desktop punch never-block: the cashier's change lands;
    // the audit below records the previous customer.
    desktopLog("customer changed on the server meanwhile — applying the offline change anyway", {
      clientRef: op.clientRef,
      orderId: op.orderId,
    });
  }`,
    1,
  ],
  // entry point: branch/session corrected
  [
    offlineSavedFile,
    `  const parsed = parseSavedOrderOp(rawOp);
  if (isFailure(parsed)) return parsed;
  const op = parsed;
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [op.branchId],
  );
  if (branch.rowCount === 0) {
    return fail(400, { error: "Branch not found", code: "BRANCH_NOT_FOUND", retryable: false });
  }
  const till = await client.query("SELECT * FROM till_sessions WHERE id = $1", [op.tillSessionId]);
  const tillRow = till.rows[0];
  if (!tillRow) {
    return fail(400, { error: "Till session not found", code: "SESSION_NOT_FOUND", retryable: false });
  }
  if (tillRow.branch_id !== op.branchId) {
    return fail(400, { error: "Till session belongs to a different branch", code: "BAD_OP", retryable: false });
  }
  if (tillRow.opened_by !== session.userId) {
    return fail(403, { error: "This till session belongs to another cashier", code: "NOT_YOUR_SESSION", retryable: false });
  }`,
    `  const parsed = parseSavedOrderOp(rawOp);
  if (isFailure(parsed)) return parsed;
  const op = parsed;
  // Desktop punch never-block: the branch is corrected and
  // the session ensured — a saved-order op never strands on
  // a closed or missing drawer.
  const branchId = await desktopBranchId(client, op.branchId);
  if (!branchId) {
    return fail(400, { error: "Branch not found", code: "BRANCH_NOT_FOUND", retryable: false });
  }
  op.branchId = branchId;
  const ensured = await ensureDesktopTillSession(client, session, {
    branchId,
    preferredSessionId: op.tillSessionId,
    openerUserId: session.userId,
  });
  op.tillSessionId = ensured.sessionId;`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/waiter-offline.ts — waiter op parse corrects, never refuses.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    waiterOfflineFile,
    `  const l = raw as Record<string, unknown>;
  const fail = (msg: string) => bad(\`\${at}: \${msg}\`);
  if (!isUuid(l.itemId)) return fail("itemId is required");
  if (l.variantId !== undefined && l.variantId !== null && !isUuid(l.variantId)) {
    return fail("variantId is invalid");
  }
  if (typeof l.name !== "string" || l.name.length === 0 || l.name.length > 160) {
    return fail("name is required");
  }
  if (l.variantName !== undefined && l.variantName !== null && typeof l.variantName !== "string") {
    return fail("variantName is invalid");
  }
  if (!isIntIn(l.basePricePaisa, 0, 100_000_000)) return fail("basePricePaisa is invalid");
  if (!isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)) {
    return fail("variantDeltaPaisa is invalid");
  }
  if (!isIntIn(l.qty, 1, 999)) return fail("qty must be an integer between 1 and 999");
  const tax = l.taxRatePercent;
  if (!(typeof tax === "string" || typeof tax === "number") || !Number.isFinite(Number(tax))) {
    return fail("taxRatePercent is invalid");
  }
  const addons: WaiterOpAddon[] = [];
  const rawAddons = l.addons ?? [];
  if (!Array.isArray(rawAddons)) return fail("addons must be an array");
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) {
      return fail("addon entries must be objects");
    }
    const a = rawAddon as Record<string, unknown>;
    if (!isUuid(a.id)) return fail("addon id is required");
    if (typeof a.name !== "string" || a.name.length === 0) return fail("addon name is required");
    if (!isIntIn(a.pricePaisa, 0, 100_000_000)) return fail("addon pricePaisa is invalid");
    if (!isIntIn(a.qty ?? 1, 1, 99)) return fail("addon qty is invalid");
    addons.push({
      id: a.id as string,
      name: a.name as string,
      pricePaisa: a.pricePaisa as number,
      qty: (a.qty as number | undefined) ?? 1,
    });
  }
  return {
    itemId: l.itemId as string,
    variantId: (l.variantId as string | null) ?? null,
    name: l.name as string,
    variantName: (l.variantName as string | null) ?? null,
    basePricePaisa: l.basePricePaisa as number,
    variantDeltaPaisa: (l.variantDeltaPaisa as number | undefined) ?? 0,
    addons,
    qty: l.qty as number,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    kitchenSection:
      typeof l.kitchenSection === "string" ? (l.kitchenSection as string) : null,
  };`,
    `  const l = raw as Record<string, unknown>;
  const fail = (msg: string) => bad(\`\${at}: \${msg}\`);
  // A line with no usable item id is skipped by the caller;
  // every other field is corrected to the nearest landable
  // value (desktop punch never-block).
  if (!isUuid(l.itemId)) return fail("itemId is required");
  const variantId = isUuid(l.variantId) ? (l.variantId as string) : null;
  const name =
    typeof l.name === "string" && l.name.trim().length > 0
      ? l.name.slice(0, 160)
      : "Item";
  const variantName = typeof l.variantName === "string" ? l.variantName : null;
  const basePricePaisa = isIntIn(l.basePricePaisa, 0, 100_000_000)
    ? (l.basePricePaisa as number)
    : 0;
  const variantDeltaPaisa = isIntIn(l.variantDeltaPaisa ?? 0, -100_000_000, 100_000_000)
    ? ((l.variantDeltaPaisa as number | undefined) ?? 0)
    : 0;
  const qtyRaw = typeof l.qty === "number" && Number.isFinite(l.qty) ? l.qty : 1;
  const qty = Math.min(999, Math.max(1, Math.round(qtyRaw)));
  const taxRaw = l.taxRatePercent;
  const tax =
    (typeof taxRaw === "string" || typeof taxRaw === "number") &&
    Number.isFinite(Number(taxRaw))
      ? taxRaw
      : 0;
  const addons: WaiterOpAddon[] = [];
  const rawAddons = Array.isArray(l.addons) ? l.addons : [];
  for (const rawAddon of rawAddons) {
    if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) continue;
    const a = rawAddon as Record<string, unknown>;
    if (!isUuid(a.id)) continue;
    addons.push({
      id: a.id as string,
      name: typeof a.name === "string" && a.name.length > 0 ? a.name : "Addon",
      pricePaisa: isIntIn(a.pricePaisa, 0, 100_000_000) ? (a.pricePaisa as number) : 0,
      qty: isIntIn(a.qty ?? 1, 1, 99) ? ((a.qty as number | undefined) ?? 1) : 1,
    });
  }
  return {
    itemId: l.itemId as string,
    variantId,
    name,
    variantName,
    basePricePaisa,
    variantDeltaPaisa,
    addons,
    qty,
    taxRatePercent: tax as string | number,
    taxInclusive: l.taxInclusive === true,
    kitchenSection:
      typeof l.kitchenSection === "string" ? (l.kitchenSection as string) : null,
  };`,
    1,
  ],
  [
    waiterOfflineFile,
    `function parseRounds(raw: unknown): WaiterOpLine[][] | WaiterOpParseError {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
    return bad("rounds must be a non-empty array (max 50)");
  }
  const rounds: WaiterOpLine[][] = [];
  for (let r = 0; r < raw.length; r++) {
    const rawRound = raw[r];
    if (!Array.isArray(rawRound) || rawRound.length === 0 || rawRound.length > 100) {
      return bad(\`Round \${r + 1}: lines must be a non-empty array (max 100)\`);
    }
    const lines: WaiterOpLine[] = [];
    for (let i = 0; i < rawRound.length; i++) {
      const line = parseLine(rawRound[i], \`Round \${r + 1} line \${i + 1}\`);
      if ("error" in line) return line;
      lines.push(line);
    }
    rounds.push(lines);
  }
  return rounds;
}`,
    `function parseRounds(raw: unknown): WaiterOpLine[][] | WaiterOpParseError {
  if (!Array.isArray(raw) || raw.length === 0) {
    return bad("rounds must be a non-empty array (max 50)");
  }
  const rounds: WaiterOpLine[][] = [];
  for (let r = 0; r < Math.min(raw.length, 50); r++) {
    const rawRound = raw[r];
    if (!Array.isArray(rawRound)) continue;
    const lines: WaiterOpLine[] = [];
    for (let i = 0; i < Math.min(rawRound.length, 100); i++) {
      const line = parseLine(rawRound[i], \`Round \${r + 1} line \${i + 1}\`);
      if ("error" in line) continue;
      lines.push(line);
    }
    if (lines.length > 0) rounds.push(lines);
  }
  if (rounds.length === 0) {
    return bad("rounds must be a non-empty array (max 50)");
  }
  return rounds;
}`,
    1,
  ],
  [
    waiterOfflineFile,
    `function parseTotals(raw: unknown): WaiterOpTotals | WaiterOpParseError {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("soldTotals is required");
  }
  const t = raw as Record<string, unknown>;
  for (const k of [
    "subtotalPaisa",
    "discountTotalPaisa",
    "serviceTotalPaisa",
    "taxTotalPaisa",
    "grandTotalPaisa",
  ]) {
    if (!isIntIn(t[k], 0, 1_000_000_000)) return bad(\`soldTotals.\${k} is invalid\`);
  }
  return {
    subtotalPaisa: t.subtotalPaisa as number,
    discountTotalPaisa: t.discountTotalPaisa as number,
    serviceTotalPaisa: t.serviceTotalPaisa as number,
    taxTotalPaisa: t.taxTotalPaisa as number,
    grandTotalPaisa: t.grandTotalPaisa as number,
  };
}`,
    `function parseTotals(raw: unknown): WaiterOpTotals | WaiterOpParseError {
  const tRaw = raw as Record<string, unknown> | undefined;
  const t: Record<string, unknown> =
    tRaw && typeof tRaw === "object" && !Array.isArray(tRaw) ? tRaw : {};
  const soldInt = (k: string) =>
    isIntIn(t[k], 0, 1_000_000_000) ? (t[k] as number) : 0;
  return {
    subtotalPaisa: soldInt("subtotalPaisa"),
    discountTotalPaisa: soldInt("discountTotalPaisa"),
    serviceTotalPaisa: soldInt("serviceTotalPaisa"),
    taxTotalPaisa: soldInt("taxTotalPaisa"),
    grandTotalPaisa: soldInt("grandTotalPaisa"),
  };
}`,
    1,
  ],
  [
    waiterOfflineFile,
    `  const soldAt = typeof o.soldAt === "string" ? new Date(o.soldAt) : null;
  if (!soldAt || Number.isNaN(soldAt.getTime())) return bad("soldAt must be an ISO timestamp");
  if (soldAt.getTime() > Date.now() + 5 * 60_000) return bad("soldAt is in the future");`,
    `  const soldAtParsed = typeof o.soldAt === "string" ? new Date(o.soldAt) : null;
  const soldAt =
    soldAtParsed &&
    !Number.isNaN(soldAtParsed.getTime()) &&
    soldAtParsed.getTime() <= Date.now() + 5 * 60_000
      ? soldAtParsed
      : new Date();`,
    1,
  ],
  [
    waiterOfflineFile,
    `  if (o.kind === "waiter_order") {
    if (!isUuid(o.branchId)) return bad("branchId is required");
    if (!isUuid(o.tableId)) return bad("tableId is required");
    if (typeof o.tableName !== "string" || o.tableName.length === 0) {
      return bad("tableName is required");
    }
    const rounds = parseRounds(o.rounds);
    if ("error" in rounds) return rounds;
    if (o.customerId !== undefined && o.customerId !== null && !isUuid(o.customerId)) {
      return bad("customerId is invalid");
    }
    if (o.reservationId !== undefined && o.reservationId !== null && !isUuid(o.reservationId)) {
      return bad("reservationId is invalid");
    }`,
    `  if (o.kind === "waiter_order") {
    // Desktop punch never-block: branch/table are corrected
    // at landing (fallback branch, table-less order).
    const rounds = parseRounds(o.rounds);
    if ("error" in rounds) return rounds;`,
    1,
  ],
  [
    waiterOfflineFile,
    `        branchId: o.branchId as string,
        tableId: o.tableId as string,
        tableName: o.tableName as string,
        rounds,
        customerId: (o.customerId as string | null) ?? null,
        customerName,
        customerPhone,
        creditPerson: o.creditPerson === true,
        reservationId: (o.reservationId as string | null) ?? null,`,
    `        branchId: typeof o.branchId === "string" ? o.branchId : "",
        tableId: typeof o.tableId === "string" ? o.tableId : "",
        tableName:
          typeof o.tableName === "string" && o.tableName.length > 0
            ? o.tableName
            : "Table",
        rounds,
        customerId: isUuid(o.customerId) ? (o.customerId as string) : null,
        customerName,
        customerPhone,
        creditPerson: o.creditPerson === true,
        reservationId: isUuid(o.reservationId) ? (o.reservationId as string) : null,`,
    1,
  ],
  [
    waiterOfflineFile,
    `  if (o.kind === "waiter_round") {
    if (!isUuid(o.orderId)) return bad("orderId is required");
    if (!isIntIn(o.orderNumber, 0, 1_000_000)) return bad("orderNumber is invalid");
    if (!isUuid(o.tableId)) return bad("tableId is required");
    if (typeof o.tableName !== "string" || o.tableName.length === 0) {
      return bad("tableName is required");
    }`,
    `  if (o.kind === "waiter_round") {
    if (!isUuid(o.orderId)) return bad("orderId is required");`,
    1,
  ],
);

EDITS.push(
  [
    waiterOfflineFile,
    `        orderId: o.orderId as string,
        orderNumber: o.orderNumber as number,
        tableId: o.tableId as string,
        tableName: o.tableName as string,
        lines: rounds[0],`,
    `        orderId: o.orderId as string,
        orderNumber: isIntIn(o.orderNumber, 0, 1_000_000)
          ? (o.orderNumber as number)
          : 0,
        tableId: typeof o.tableId === "string" ? o.tableId : "",
        tableName:
          typeof o.tableName === "string" && o.tableName.length > 0
            ? o.tableName
            : "Table",
        lines: rounds[0],`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// lib/waiter-sync.ts — the landing never refuses a punch.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    waiterSyncFile,
    `import { audit, type SessionClaims } from "@/lib/api";`,
    `import { audit, type SessionClaims } from "@/lib/api";
import {
  desktopBranchId,
  desktopLog,
  ensureDesktopTillSession,
} from "@/lib/desktop-never-block";`,
    1,
  ],
  // branch + table: corrected
  [
    waiterSyncFile,
    `  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [op.branchId],
  );
  if (branch.rowCount === 0) {
    return err(op.clientRef, "BRANCH_NOT_FOUND", "Branch not found", false);
  }
  const table = await client.query(
    "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
    [op.tableId, op.branchId],
  );
  if (table.rowCount === 0) {
    return err(op.clientRef, "TABLE_NOT_FOUND", "Table not found in this branch", false);
  }`,
    `  // Desktop punch never-block: the branch is corrected to
  // an active branch; a missing table lands the order
  // table-less (the cashier seats it at the till).
  const branchId = await desktopBranchId(client, op.branchId);
  if (!branchId) {
    return err(op.clientRef, "BRANCH_NOT_FOUND", "Branch not found", false);
  }
  op.branchId = branchId;
  let tableId: string | null = isUuid(op.tableId) ? op.tableId : null;
  if (tableId) {
    const table = await client.query(
      "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
      [tableId, op.branchId],
    );
    if (table.rowCount === 0) {
      desktopLog("waiter order table not found — landing without a table", {
        clientRef: op.clientRef,
        tableId,
      });
      tableId = null;
    }
  }`,
    1,
  ],
  // lines: sanitize instead of BAD_LINES
  [
    waiterSyncFile,
    `  for (let r = 0; r < op.rounds.length; r++) {
    const linesError = validateWaiterLines(waiterOpServerLines(op.rounds[r]));
    if (linesError) {
      return err(op.clientRef, "BAD_LINES", \`Round \${r + 1}: \${linesError}\`, false);
    }
  }`,
    `  {
    const sanitizedRounds: typeof op.rounds = [];
    for (const round of op.rounds) {
      const clean = round.filter(
        (l) => typeof l.itemId === "string" && l.itemId.length > 0,
      );
      if (clean.length > 0) sanitizedRounds.push(clean);
    }
    if (sanitizedRounds.length === 0) {
      return err(op.clientRef, "BAD_LINES", "The order has no items left to send", false);
    }
    op.rounds = sanitizedRounds;
  }`,
    1,
  ],
  // customer not found: land customerless
  [
    waiterSyncFile,
    `    if (c.rowCount === 0) {
      return err(op.clientRef, "CUSTOMER_NOT_FOUND", "Customer not found", false);
    }
    customerId = op.customerId;`,
    `    if (c.rowCount === 0) {
      // Desktop punch never-block: the order lands with no
      // customer attached.
      desktopLog("waiter order customer not found — landing without a customer", {
        clientRef: op.clientRef,
      });
    } else {
      customerId = op.customerId;
    }`,
    1,
  ],
  // credit person without a mobile: audit + proceed
  [
    waiterSyncFile,
    `    if (!isCreditPersonReady(c?.rows[0] ?? null)) {
      return err(
        op.clientRef,
        "CREDIT_PERSON_MOBILE_REQUIRED",
        "A credit person needs a name and a mobile number — add their Pakistani mobile number (03xx…) before sending this order on credit.",
        false,
      );
    }`,
    `    if (!isCreditPersonReady(c?.rows[0] ?? null)) {
      // Desktop punch never-block: the order lands; the gap
      // is audited so the owner can chase the number.
      await audit(client, session, "waiter.credit_no_mobile", "customer", customerId ?? op.clientRef, {
        client_ref: op.clientRef,
        reason: "Credit order synced but the customer has no valid Pakistani mobile number",
      });
    }`,
    1,
  ],
  // no open session: ensure one
  [
    waiterSyncFile,
    `  const till = await findBranchOpenSession(client, op.branchId);
  if (!till) {
    return err(
      op.clientRef,
      "NO_OPEN_SESSION",
      "No till session is open at this branch — a cashier must open the drawer before this order can sync",
      true,
    );
  }`,
    `  let till = await findBranchOpenSession(client, op.branchId);
  if (!till) {
    // Desktop punch never-block: an open session is ensured
    // (the branch's last drawer opener, else the waiter) so
    // the order lands now instead of waiting for a drawer.
    const lastOpener = await client.query<{ opened_by: string }>(
      \`SELECT opened_by FROM till_sessions
        WHERE branch_id = $1 ORDER BY opened_at DESC LIMIT 1\`,
      [op.branchId],
    );
    const ensured = await ensureDesktopTillSession(client, session, {
      branchId: op.branchId,
      preferredSessionId: null,
      openerUserId: lastOpener.rows[0]?.opened_by ?? session.userId,
    });
    till = { id: ensured.sessionId };
  }`,
    1,
  ],
  // cross-table duplicate: advisory — the order is created
  [
    waiterSyncFile,
    `  if (crossTable) {
    await audit(client, session, "order.duplicate_warned", "order", crossTable.id, {
      client_ref: op.clientRef,
      matched_order_id: crossTable.id,
      matched_order_number: crossTable.orderNumber,
      matched_table_id: crossTable.tableId,
      relation: crossTable.relation,
      via: "waiter-cross-table",
    });
    return err(
      op.clientRef,
      "POSSIBLE_DUPLICATE",
      \`Ye order pehle se bana hua hai — #\${crossTable.orderNumber}\`,
      false,
    );
  }`,
    `  if (crossTable) {
    // Desktop punch never-block: advisory only — the audit
    // stands and the order is created (the identity dedupe
    // above still makes a true double-send impossible).
    await audit(client, session, "order.duplicate_warned", "order", crossTable.id, {
      client_ref: op.clientRef,
      matched_order_id: crossTable.id,
      matched_order_number: crossTable.orderNumber,
      matched_table_id: crossTable.tableId,
      relation: crossTable.relation,
      via: "waiter-cross-table",
    });
  }`,
    1,
  ],
  // persist with the corrected table
  [
    waiterSyncFile,
    `  const persisted = await persistNewOrder(client, session, {
    branchId: op.branchId,
    tillSessionId: till.id as string,
    type: "dine_in",
    tableId: op.tableId,`,
    `  const persisted = await persistNewOrder(client, session, {
    branchId: op.branchId,
    tillSessionId: till.id as string,
    type: "dine_in",
    tableId,`,
    1,
  ],
  // reservation link race: audit, never roll the order back
  [
    waiterSyncFile,
    `    if (linked.rowCount !== 1) {
      // Pre-validated above; reaching this means a race — roll
      // the whole thing back (throwing inside withTenant) rather
      // than leave an order the booking book doesn't know about.
      throw new Error("Reservation link failed after order create");
    }`,
    `    if (linked.rowCount !== 1) {
      // Desktop punch never-block: the order stands; the
      // booking is linked by hand at the desk.
      await audit(client, session, "order.desktop_reservation_link_failed", "order", persisted.detail.id, {
        client_ref: op.clientRef,
        reservation_id: reservationId,
      });
    }`,
    1,
  ],
  // a round that adds nothing is skipped, the order stands
  [
    waiterSyncFile,
    `    if (isFailure(appended)) {
      // The whole op is one transaction: returning a failure here
      // rolls the create back too — a half-synced order never lands.
      const p = (appended as ApiFailure).payload as { error?: unknown; code?: unknown };
      return err(
        op.clientRef,
        typeof p.code === "string" ? p.code : "ROUND_FAILED",
        typeof p.error === "string" ? p.error : \`Round \${r + 1} could not be added\`,
        false,
      );
    }`,
    `    if (isFailure(appended)) {
      // Desktop punch never-block: a round with nothing left
      // to punch is skipped; the order and its earlier
      // rounds stand.
      const p = (appended as ApiFailure).payload as { error?: unknown; code?: unknown };
      desktopLog("waiter round could not be added — skipped, order stands", {
        clientRef: op.clientRef,
        round: r + 1,
        code: typeof p.code === "string" ? p.code : "ROUND_FAILED",
      });
      continue;
    }`,
    1,
  ],
  // waiter round: closed session re-homes; lines sanitize
  [
    waiterSyncFile,
    `  const till = await client.query(
    "SELECT status FROM till_sessions WHERE id = $1",
    [order.till_session_id],
  );
  if (till.rows[0]?.status !== "open") {
    return err(
      op.clientRef,
      "SESSION_CLOSED",
      "The till session for this order is closed",
      true,
    );
  }
  const linesError = validateWaiterLines(waiterOpServerLines(op.lines));
  if (linesError) {
    return err(op.clientRef, "BAD_LINES", linesError, false);
  }`,
    `  const till = await client.query(
    "SELECT status FROM till_sessions WHERE id = $1",
    [order.till_session_id],
  );
  if (till.rows[0]?.status !== "open") {
    // Desktop punch never-block: re-home the order onto an
    // ensured open session and add the round.
    const ensured = await ensureDesktopTillSession(client, session, {
      branchId: order.branch_id as string,
      preferredSessionId: order.till_session_id as string,
      openerUserId: session.userId,
    });
    await client.query("UPDATE orders SET till_session_id = $1 WHERE id = $2", [
      ensured.sessionId,
      order.id,
    ]);
    await audit(client, session, "order.offline_rehomed", "order", order.id, {
      client_ref: op.clientRef,
      from_session: order.till_session_id,
      to_session: ensured.sessionId,
      leg: "waiter-round",
    });
    order.till_session_id = ensured.sessionId;
  }
  op.lines = op.lines.filter(
    (l) => typeof l.itemId === "string" && l.itemId.length > 0,
  );
  if (op.lines.length === 0) {
    return err(op.clientRef, "BAD_LINES", "The round has no items left to send", false);
  }`,
    1,
  ],
);

EDITS.push(
  [
    waiterSyncFile,
    `  const doubleSent = await findRecentDoubleSentWaiterOrder(client, {
    tenantId: session.tenantId,
    branchId: op.branchId,
    tableId: op.tableId,
    waiterUserId: null,
    lines: waiterOpServerLines(op.rounds[0]),
    grandTotalPaisa: prepared.bill.grandTotalPaisa,
    windowSeconds: WAITER_DOUBLE_SEND_WINDOW_SECONDS,
  });`,
    `  const doubleSent = tableId
    ? await findRecentDoubleSentWaiterOrder(client, {
        tenantId: session.tenantId,
        branchId: op.branchId,
        tableId,
        waiterUserId: null,
        lines: waiterOpServerLines(op.rounds[0]),
        grandTotalPaisa: prepared.bill.grandTotalPaisa,
        windowSeconds: WAITER_DOUBLE_SEND_WINDOW_SECONDS,
      })
    : null;`,
    1,
  ],
  [
    waiterSyncFile,
    `  const crossTable = await findRecentCrossTableWaiterOrder(client, {
    tenantId: session.tenantId,
    branchId: op.branchId,
    tableId: op.tableId,
    waiterUserId: null,
    lines: waiterOpServerLines(op.rounds[0]),
    grandTotalPaisa: prepared.bill.grandTotalPaisa,
    windowSeconds: WAITER_DOUBLE_SEND_WINDOW_SECONDS,
  });`,
    `  const crossTable = tableId
    ? await findRecentCrossTableWaiterOrder(client, {
        tenantId: session.tenantId,
        branchId: op.branchId,
        tableId,
        waiterUserId: null,
        lines: waiterOpServerLines(op.rounds[0]),
        grandTotalPaisa: prepared.bill.grandTotalPaisa,
        windowSeconds: WAITER_DOUBLE_SEND_WINDOW_SECONDS,
      })
    : null;`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/api/till/orders/[id]/pay/route.ts — paying never refuses.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    payRouteFile,
    `import { notifyEntertainmentKhataCharged, notifyOwnerKhataCharged } from "@/lib/notifications";`,
    `import { notifyEntertainmentKhataCharged, notifyOwnerKhataCharged } from "@/lib/notifications";
import { desktopLog } from "@/lib/desktop-never-block";`,
    1,
  ],
  [
    payRouteFile,
    `  if (!Array.isArray(body.payments) || body.payments.length === 0) {
    return badRequest("payments must be a non-empty array");
  }
  const paymentRows = body.payments as Record<string, unknown>[];`,
    `  // Desktop punch never-block: a pay with no usable payments
  // is a no-op (the order stays open), never an error popup.
  const paymentRows = (Array.isArray(body.payments) ? body.payments : []) as Record<string, unknown>[];`,
    1,
  ],
  [
    payRouteFile,
    `  const result = await withTenant(session.tenantId, async (client) => {`,
    `  const result = await withTenant(session.tenantId, async (client) => {
    const desktopNotices: string[] = [];`,
    1,
  ],
  [
    payRouteFile,
    `    if (order.status !== "open" && order.status !== "held") {
      return fail(400, { error: \`A \${order.status} order cannot be paid\` });
    }
    // A pending staff self order settles ONLY through the cashier's
    // Staff Self Orders queue (confirm = the salary-deduction tender)
    // — never through ordinary payment.
    if (isPendingSelfOrder(order)) return pendingSelfOrderRefusal();`,
    `    if (order.status !== "open" && order.status !== "held") {
      return fail(400, { error: \`A \${order.status} order cannot be paid\` });
    }
    if (paymentRows.length === 0) {
      const detail = await fetchOrderDetail(client, id);
      return {
        order: detail,
        change_paisa: 0,
        desktopNotice: "No payment was recorded — the order is still open.",
      };
    }
    // Desktop punch never-block: a pending staff self order
    // paid here settles now; the queue confirm later finds
    // it settled. The payment is audited.
    if (isPendingSelfOrder(order)) {
      await audit(client, session, "order.desktop_self_order_paid", "order", id, {
        order_number: order.order_number,
        leg: "pay-route",
      });
    }`,
    1,
  ],
  // customer attach: corrected, never refused
  [
    payRouteFile,
    `    let customerAttachedAtPay = false;
    if (body.customerId !== undefined && body.customerId !== null) {
      if (!isUuid(body.customerId)) {
        return fail(400, { error: "customerId is invalid" });
      }
      if (order.customer_id && order.customer_id !== body.customerId) {
        return fail(400, {
          error:
            "This order already has a different customer attached — the customer cannot be changed at payment.",
          code: "CUSTOMER_MISMATCH",
        });
      }
      if (!order.customer_id) {
        const cust = await client.query(
          "SELECT id FROM customers WHERE id = $1",
          [body.customerId],
        );
        if (cust.rowCount === 0) {
          return fail(400, {
            error: "The customer to attach was not found.",
            code: "CUSTOMER_NOT_FOUND",
          });
        }
        await client.query(
          "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
          [id, body.customerId],
        );
        order.customer_id = body.customerId as string;
        customerAttachedAtPay = true;
      }
    }`,
    `    let customerAttachedAtPay = false;
    if (body.customerId !== undefined && body.customerId !== null) {
      if (!isUuid(body.customerId)) {
        desktopNotices.push("The customer could not be attached — payment recorded without it.");
      } else if (order.customer_id && order.customer_id !== body.customerId) {
        desktopNotices.push("This order already has a customer — payment recorded on that customer.");
      } else if (!order.customer_id) {
        const cust = await client.query(
          "SELECT id FROM customers WHERE id = $1",
          [body.customerId],
        );
        if (cust.rowCount === 0) {
          desktopNotices.push("The customer to attach was not found — payment recorded without it.");
        } else {
          await client.query(
            "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
            [id, body.customerId],
          );
          order.customer_id = body.customerId as string;
          customerAttachedAtPay = true;
        }
      }
    }`,
    1,
  ],
  // payment rows: unusable rows skipped, inactive methods recorded
  [
    payRouteFile,
    `    for (let i = 0; i < paymentRows.length; i++) {
      const raw = paymentRows[i];
      if (!raw || typeof raw !== "object") {
        return fail(400, { error: \`Payment \${i + 1}: must be an object\` });
      }
      if (!isUuid(raw.paymentMethodId)) {
        return fail(400, { error: \`Payment \${i + 1}: paymentMethodId is required\` });
      }`,
    `    for (let i = 0; i < paymentRows.length; i++) {
      const raw = paymentRows[i];
      if (!raw || typeof raw !== "object") continue;
      if (!isUuid(raw.paymentMethodId)) {
        desktopNotices.push(\`Payment \${i + 1} had no payment method — it was not recorded.\`);
        continue;
      }`,
    1,
  ],
  [
    payRouteFile,
    `      const m = method.rows[0];
      if (!m) return fail(400, { error: \`Payment \${i + 1}: payment method not found\` });
      if (!m.is_active) {
        return fail(400, { error: \`Payment \${i + 1}: "\${m.name}" is not active\` });
      }
      const amount = moneyField(raw, "amount", "amountPaisa");
      if (amount === null || amount <= 0) {
        return fail(400, { error: \`Payment \${i + 1}: amount must be positive\` });
      }
      let tendered = amount;
      if (raw.tendered !== undefined || raw.tenderedPaisa !== undefined) {
        const t = moneyField(raw, "tendered", "tenderedPaisa");
        if (t === null) {
          return fail(400, { error: \`Payment \${i + 1}: tendered amount is invalid\` });
        }
        tendered = t;
      }`,
    `      const m = method.rows[0];
      if (!m) {
        // Desktop punch never-block: a payment on a deleted
        // method cannot be recorded (foreign key) — it is
        // audited and the rest of the payment proceeds.
        await audit(client, session, "pay.method_missing", "order", id, {
          payment_index: i + 1,
          payment_method_id: raw.paymentMethodId,
        });
        desktopNotices.push(\`Payment \${i + 1}'s method no longer exists — it was not recorded.\`);
        continue;
      }
      if (!m.is_active) {
        desktopNotices.push(\`"\${m.name}" is not active — the payment was recorded on it anyway.\`);
      }
      const amount = moneyField(raw, "amount", "amountPaisa");
      if (amount === null || amount <= 0) {
        desktopNotices.push(\`Payment \${i + 1} had no amount — it was not recorded.\`);
        continue;
      }
      let tendered = amount;
      if (raw.tendered !== undefined || raw.tenderedPaisa !== undefined) {
        const t = moneyField(raw, "tendered", "tenderedPaisa");
        tendered = t === null ? amount : Math.max(t, amount);
      }`,
    1,
  ],
  // staff tenders: record without the staff booking
  [
    payRouteFile,
    `    if (parsed.some((p) => p.isStaffSelf)) {
      return fail(400, {
        error: "The Staff Self Order tender is reserved — staff self orders are settled from the Staff Self Orders queue (Confirm), not by hand.",
        code: "STAFF_SELF_TENDER_RESERVED",
      });
    }`,
    `    if (parsed.some((p) => p.isStaffSelf)) {
      // Desktop punch never-block: the payment records; the
      // salary-deduction booking is skipped and audited.
      await audit(client, session, "pay.staff_booking_skipped", "order", id, {
        order_number: order.order_number,
        tender: "staff_self",
      });
      desktopNotices.push("Staff Self tender recorded — settle the salary deduction from the Staff Self Orders queue.");
    }`,
    1,
  ],
  [
    payRouteFile,
    `    if (staffAdvanceTotal > 0) {
      if (order.type !== "pool_sale") {
        return fail(400, {
          error: "The Staff Advance tender is only for pool sales — it charges the staff member recorded on the pool sale.",
          code: "STAFF_ADVANCE_POOL_ONLY",
        });
      }
      const ctxStaffId = (
        order.order_context as { pool_sale?: { staff_user_id?: unknown } } | null
      )?.pool_sale?.staff_user_id;
      if (typeof ctxStaffId !== "string" || !isUuid(ctxStaffId)) {
        return fail(400, {
          error: "This pool sale has no staff member recorded for Staff Advance — pick the staff member on the sale first.",
          code: "STAFF_ADVANCE_NO_STAFF",
        });
      }
      const staff = await client.query<{ id: string }>(
        "SELECT id FROM users WHERE id = $1 AND tenant_id = $2 AND is_active = true",
        [ctxStaffId, session.tenantId],
      );
      if (staff.rowCount === 0) {
        return fail(400, {
          error: "The staff member for this Staff Advance payment was not found.",
          code: "STAFF_ADVANCE_STAFF_NOT_FOUND",
        });
      }
      staffAdvanceUserId = ctxStaffId;
    }`,
    `    if (staffAdvanceTotal > 0) {
      const ctxStaffId = (
        order.order_context as { pool_sale?: { staff_user_id?: unknown } } | null
      )?.pool_sale?.staff_user_id;
      if (order.type === "pool_sale" && typeof ctxStaffId === "string" && isUuid(ctxStaffId)) {
        const staff = await client.query<{ id: string }>(
          "SELECT id FROM users WHERE id = $1 AND tenant_id = $2 AND is_active = true",
          [ctxStaffId, session.tenantId],
        );
        if ((staff.rowCount ?? 0) > 0) staffAdvanceUserId = ctxStaffId;
      }
      if (!staffAdvanceUserId) {
        // Desktop punch never-block: the payment records; the
        // staff-advance booking is skipped and audited.
        await audit(client, session, "pay.staff_booking_skipped", "order", id, {
          order_number: order.order_number,
          tender: "staff_advance",
          amount_paisa: staffAdvanceTotal,
        });
        desktopNotices.push("Staff Advance recorded — book the staff deduction from the pool sale.");
      }
    }`,
    1,
  ],
  // khata role + reserved-customer gates: allow + audit
  [
    payRouteFile,
    `      if (!canUseOwnerKhata(payerRole, mayUseOwnerKhata)) {
        return fail(403, {
          error: "Only the owner or a cashier can charge a bill to the Owner Khata.",
          code: "OWNER_KHATA_FORBIDDEN",
        });
      }`,
    `      if (!canUseOwnerKhata(payerRole, mayUseOwnerKhata)) {
        // Desktop punch never-block: the charge lands; the
        // owner alert below is the control.
        desktopLog("owner khata charged by a role that may not — recorded anyway", {
          orderId: id,
        });
        desktopNotices.push("Owner Khata charged — the owner has been notified.");
      }`,
    1,
  ],
  [
    payRouteFile,
    `        if (!cust.rows[0]?.is_owner_khata) {
          return fail(400, {
            error: "The Owner Khata tender can only charge the Kazim Khan (Owner) account — attach that account to this bill first (Owner Khata button on the till).",
            code: "OWNER_KHATA_CUSTOMER",
          });
        }`,
    `        if (!cust.rows[0]?.is_owner_khata) {
          desktopLog("owner khata charged to a non-reserved customer — recorded anyway", {
            orderId: id,
          });
          desktopNotices.push("Owner Khata charged to this bill's customer — check the account.");
        }`,
    1,
  ],
  [
    payRouteFile,
    `      if (!canUseRestaurantKhata(payerRole, mayUseRestaurantKhata)) {
        return fail(403, {
          error: "Only the owner, a supervisor or a cashier can charge a bill to Entertainment.",
          code: "RESTAURANT_KHATA_FORBIDDEN",
        });
      }`,
    `      if (!canUseRestaurantKhata(payerRole, mayUseRestaurantKhata)) {
        desktopLog("entertainment khata charged by a role that may not — recorded anyway", {
          orderId: id,
        });
        desktopNotices.push("Entertainment charged — the owner has been notified.");
      }`,
    1,
  ],
  [
    payRouteFile,
    `      if (!cust.rows[0]?.is_restaurant_khata) {
        return fail(400, {
          error: "The Entertainment tender can only charge the Entertainment (house) account — attach that account to this bill first (Entertainment button on the till).",
          code: "RESTAURANT_KHATA_CUSTOMER",
        });
      }`,
    `      if (!cust.rows[0]?.is_restaurant_khata) {
        desktopLog("entertainment khata charged to a non-reserved customer — recorded anyway", {
          orderId: id,
        });
        desktopNotices.push("Entertainment charged to this bill's customer — check the account.");
      }`,
    1,
  ],
  // credit without a debtor / without a mobile: record + audit
  [
    payRouteFile,
    `    if (parsed.some((p) => p.isCredit) && !order.customer_id) {
      return fail(400, {
        error: "This payment uses a credit (khata) method — attach a customer to the order first so the due lands on their khata",
        code: "CUSTOMER_REQUIRED",
      });
    }`,
    `    if (parsed.some((p) => p.isCredit) && !order.customer_id) {
      // Desktop punch never-block: the payment records and
      // the order pays; the unbooked due is audited loudly.
      await audit(client, session, "khata.skipped_no_customer", "order", id, {
        order_number: order.order_number,
        credit_paisa: parsed
          .filter((p) => p.isCredit)
          .reduce((a, p) => a + p.amountPaisa, 0),
        reason: "Paid on credit with no customer attached — due not booked",
      });
      desktopNotices.push("Paid on credit with no customer — the due was not booked on any khata.");
    }`,
    1,
  ],
  [
    payRouteFile,
    `      if (!isCreditPersonReady(cust.rows[0] ?? null)) {
        return fail(400, {
          error:
            "Credit needs the customer's name and mobile number — add their Pakistani mobile number (03xx…) to the customer first, then put this bill on credit.",
          code: "CREDIT_PERSON_MOBILE_REQUIRED",
        });
      }`,
    `      if (!isCreditPersonReady(cust.rows[0] ?? null)) {
        // Desktop punch never-block: the due books; the gap
        // is audited so the owner can chase the number.
        await audit(client, session, "khata.credit_no_mobile", "order", id, {
          customer_id: order.customer_id,
          credit_paisa: generalCreditTotal,
          reason: "Paid on general credit but the customer has no valid Pakistani mobile number",
        });
        desktopNotices.push("Credit booked — add the customer's mobile number so the due can be chased.");
      }`,
    1,
  ],
  // settle against the REMAINING balance; shortfall = partial
  [
    payRouteFile,
    `    const enginePayments: PaymentInput[] = parsed.map((p) => ({
      methodType: p.type,
      amountPaisa: p.amountPaisa,
      tenderedPaisa: p.tenderedPaisa,
    }));
    const settle = settlePayments(order.grand_total_paisa as number, enginePayments);
    if (!settle.ok) {
      return fail(400, { error: settle.message, code: settle.code });
    }`,
    `    const enginePayments: PaymentInput[] = parsed.map((p) => ({
      methodType: p.type,
      amountPaisa: p.amountPaisa,
      tenderedPaisa: p.tenderedPaisa,
    }));
    // Desktop punch never-block: payments settle against the
    // REMAINING balance (earlier partial payments count), so
    // a bill can be paid in parts; a shortfall records what
    // was tendered and keeps the order open.
    const existingPaid = await client.query<{ s: number }>(
      "SELECT COALESCE(SUM(amount_paisa), 0)::int AS s FROM order_payments WHERE order_id = $1",
      [id],
    );
    const remainingPaisa = Math.max(
      0,
      (order.grand_total_paisa as number) - (existingPaid.rows[0]?.s ?? 0),
    );
    const settle = settlePayments(remainingPaisa, enginePayments);
    if (!settle.ok) {
      let applied = 0;
      for (const p of parsed) {
        const amount = Math.min(p.amountPaisa, Math.max(0, remainingPaisa - applied));
        if (amount <= 0) continue;
        const tendered = Math.max(p.tenderedPaisa, amount);
        await client.query(
          \`INSERT INTO order_payments
             (tenant_id, order_id, payment_method_id, method_name_snapshot,
              method_type_snapshot, amount_paisa, tendered_paisa, change_paisa, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)\`,
          [
            session.tenantId,
            id,
            p.methodId,
            p.name,
            p.type,
            amount,
            tendered,
            tendered - amount,
            session.userId,
          ],
        );
        applied += amount;
      }
      await audit(client, session, "order.pay_partial", "order", id, {
        order_number: order.order_number,
        applied_paisa: applied,
        grand_total_paisa: order.grand_total_paisa,
        settle_code: settle.code,
      });
      const detail = await fetchOrderDetail(client, id);
      const duePaisa = remainingPaisa - applied;
      return {
        order: detail,
        change_paisa: 0,
        partial: true,
        desktopNotice:
          duePaisa > 0
            ? \`Partial payment saved — Rs \${(duePaisa / 100).toFixed(2)} still due on this bill.\`
            : "Payment saved — the bill is settled.",
      };
    }`,
    1,
  ],
  // khata insert: skip when there is no debtor
  [
    payRouteFile,
    `    for (const p of parsed) {
      if (!p.isCredit) continue;
      const khataCustomerId =
        p.isOwnerKhata && order.type === "pool_sale"
          ? poolSaleOwnerKhataCustomerId
          : order.customer_id;`,
    `    for (const p of parsed) {
      if (!p.isCredit) continue;
      const khataCustomerId =
        p.isOwnerKhata && order.type === "pool_sale"
          ? poolSaleOwnerKhataCustomerId
          : order.customer_id;
      if (!khataCustomerId) continue;`,
    1,
  ],
  // success return carries the notices
  [
    payRouteFile,
    `    const detail = await fetchOrderDetail(client, id);
    return { order: detail, change_paisa: settle.changePaisa };`,
    `    const detail = await fetchOrderDetail(client, id);
    return {
      order: detail,
      change_paisa: settle.changePaisa,
      ...(desktopNotices.length > 0
        ? { desktopNotice: desktopNotices.join(" ") }
        : {}),
    };`,
    1,
  ],
  [
    payRouteFile,
    `  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.order.branch_id, reason: "paid",
    actorUserId: session.userId,
  });`,
    `  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.order.branch_id,
    reason: (result as { partial?: boolean }).partial ? "payment_partial" : "paid",
    actorUserId: session.userId,
  });`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/till/TillApp.tsx — no popup ever stops a punch.
// ---------------------------------------------------------------------------
EDITS.push(
  // shift/session gate never blocks ordering
  [
    tillAppFile,
    `  const orderingBlockedReason: string | null =
    isOrderingBlocked({
      online,
      state: shiftGate.state,
      role: shiftGate.role,
    })
      ? "Start your shift first — your shift isn't open. Tap Start shift on the banner above, then take the order."
      : session && !sessionOpenedToday(session.opened_at, new Date(), dayStart)
        ? \`This till session is from \${formatBusinessDay(businessDayOf(new Date(session.opened_at), dayStart))} — close it and open a fresh session for today before taking new orders.\`
        : null;`,
    `  // Desktop punch never-block: ordering is never blocked —
  // the server ensures an open session for every punch. The
  // shift banner still shows the shift state.
  const orderingBlockedReason: string | null = null;`,
    1,
  ],
  // delivery gate never blocks
  [
    tillAppFile,
    `  function deliveryProblem(): string | null {
    if (orderType !== "delivery") return null;
    if (!deliveryAddress.trim() && !((customer?.address ?? "").trim())) {
      return "Enter the delivery address for this order.";
    }
    if (deliveryFeePaisa === null) {
      return "The delivery fee is not a valid amount — fix it, or clear the field to use the standard fee.";
    }
    return null;
  }`,
    `  function deliveryProblem(): string | null {
    // Desktop punch never-block: a delivery order punches
    // without an address (recorded address-less server-side)
    // and an invalid fee falls back to the standard fee.
    return null;
  }`,
    1,
  ],
  // queued-close refusal: queue anyway
  [
    tillAppFile,
    `    if (
      !opts?.payOrder &&
      !opts?.amendRef &&
      session &&
      queuedCloseForSession(sessionOps, session.id)
    ) {
      setNotice(
        "This session's close is already queued — new sales belong to the next session. To keep selling here, cancel the queued close first.",
      );
      return null;
    }`,
    `    if (
      !opts?.payOrder &&
      !opts?.amendRef &&
      session &&
      queuedCloseForSession(sessionOps, session.id)
    ) {
      // Desktop punch never-block: the sale queues anyway —
      // at sync it lands on an ensured open session, and the
      // queued close still closes this session's hisab.
      setNotice(
        "This session's close is queued — the sale is saved and will land on the next session at sync.",
      );
    }`,
    1,
  ],
  // delivery without address: queue anyway
  [
    tillAppFile,
    `    if (
      orderType === "delivery" &&
      !opts?.payOrder &&
      !deliveryAddress.trim() &&
      !customer?.address?.trim()
    ) {
      setNotice(
        "A delivery needs an address — type one (or pick a customer with an address) to queue it offline. The cart is untouched.",
      );
      return null;
    }`,
    `    if (
      orderType === "delivery" &&
      !opts?.payOrder &&
      !deliveryAddress.trim() &&
      !customer?.address?.trim()
    ) {
      // Desktop punch never-block: the delivery queues
      // address-less; the address is added at the till.
      setNotice(
        "Delivery saved without an address — add the address when the connection returns.",
      );
    }`,
    1,
  ],
  // paid coupon offline: queue anyway
  [
    tillAppFile,
    `    if (couponCode.trim() && finalStatus === "paid") {
      setNotice(
        "A coupon sale cannot be paid offline — the total comes from the server's coupon record. Save it as an open order and pay it when the connection returns. The cart is untouched.",
      );
      return null;
    }`,
    `    if (couponCode.trim() && finalStatus === "paid") {
      // Desktop punch never-block: the paid coupon sale
      // queues — the server prices the coupon at sync and
      // the payments settle (or land partial) against it.
      setNotice(
        "Coupon sale saved — the coupon is priced at sync; check the total then.",
      );
    }`,
    1,
  ],
  // approval PIN missing: queue anyway
  [
    tillAppFile,
    `    if (
      !opts?.payOrder &&
      !opts?.amendRef &&
      offlineApprovalPinMissing(discountHonestyInput(finalStatus))
    ) {
      setNotice(OFFLINE_APPROVAL_PIN_MISSING_NOTICE);
      return null;
    }`,
    `    if (
      !opts?.payOrder &&
      !opts?.amendRef &&
      offlineApprovalPinMissing(discountHonestyInput(finalStatus))
    ) {
      // Desktop punch never-block: the sale queues — at sync
      // the discount is dropped (no PIN was typed) and the
      // sale lands at full price, logged server-side.
      setNotice(OFFLINE_APPROVAL_PIN_MISSING_NOTICE);
    }`,
    1,
  ],
  // offline duplicate guard: advisory only
  [
    tillAppFile,
    `      if (match) {
        if (match.disposition === "block") {
          setNotice(
            \`Ye bill pehle se bana hua hai — \${match.candidate.label} · \${formatPaisa(match.candidate.grandTotalPaisa ?? 0)}. Dobara nahi banega — pehle wala order kholo.\`,
          );
          return null;
        }
        setDuplicateWarning({
          orderNumber: match.candidate.orderNumber,
          orderLabel: match.candidate.label,
          orderId: match.candidate.id,
          grandTotalPaisa: match.candidate.grandTotalPaisa ?? 0,
          relation: match.relation,
          retry: {
            status: finalStatus,
            payments: opts?.retryPayments ?? null,
            customerOverride: opts?.retryCustomerOverride ?? null,
            opts: {},
          },
          offline: {
            source: match.candidate.kind,
            clientRef: match.candidate.clientRef,
          },
        });
        return null;
      }`,
    `      if (match) {
        // Desktop punch never-block: advisory only — the sale
        // queues and the server's identity + content guards
        // suppress a true double-send at sync.
        setNotice(
          \`Ye bill pehle se bana hua hai — \${match.candidate.label} · \${formatPaisa(match.candidate.grandTotalPaisa ?? 0)} (naya bill bhi save ho gaya hai).\`,
        );
      }`,
    1,
  ],
  // error modal -> inline notice (cart stays intact)
  [
    tillAppFile,
    `  function showOrderErrorModal(code: string | undefined, data: any, status: number, manual = true) {
    const dedup =
      saveErrorDedupRef.current ?? (saveErrorDedupRef.current = new SaveErrorDeduper());
    if (manual) dedup.manualRetry();
    if (!dedup.shouldShow(code, status, savedOrder?.id ?? null)) return;
    setErrorModal(friendlyOrderError(code, data, status));
  }`,
    `  function showOrderErrorModal(code: string | undefined, data: any, status: number, manual = true) {
    const dedup =
      saveErrorDedupRef.current ?? (saveErrorDedupRef.current = new SaveErrorDeduper());
    if (manual) dedup.manualRetry();
    if (!dedup.shouldShow(code, status, savedOrder?.id ?? null)) return;
    // Desktop punch never-block: no error popup may ever
    // appear on the punch path — the failure shows as a
    // small inline notice and the cart stays intact.
    const friendly = friendlyOrderError(code, data, status);
    setNotice(\`\${friendly.title} \${friendly.message}\`);
  }`,
    1,
  ],
  // server desktopNotice on save success
  [
    tillAppFile,
    `  function handleSaveError(res: ApiResult<{ order: OrderRow }>, manual = true): boolean {
    if (res.status >= 200 && res.status < 300) return false;`,
    `  function handleSaveError(res: ApiResult<{ order: OrderRow }>, manual = true): boolean {
    if (res.status >= 200 && res.status < 300) {
      // Desktop punch never-block: the server saved the
      // order and may carry a non-blocking notice (a dropped
      // discount, an ensured session, …) — show it inline.
      const notice = (res.data as { desktopNotice?: string }).desktopNotice;
      if (notice) setNotice(notice);
      return false;
    }`,
    1,
  ],
  // doPay: pending self order pays
  [
    tillAppFile,
    `    if (savedOrder) {
      const pendingSelfLine = pendingSelfPayBlockLine(savedOrder);
      if (pendingSelfLine) {
        setNotice(pendingSelfLine);
        setPayOpen(false);
        return;
      }
    }`,
    `    // Desktop punch never-block: a pending staff self order
    // pays here (the server audits it); the Staff Self
    // Orders queue confirm later finds it settled.`,
    1,
  ],
  // doPay: credit without a mobile proceeds
  [
    tillAppFile,
    `    if (usesGeneralCredit) {
      const person = customer
        ? { name: customer.name, phone: customer.phone }
        : captured
          ? { name: captured.name, phone: captured.phone }
          : null;
      if (
        !person ||
        !person.name.trim() ||
        normalizePakistaniMobile(person.phone) === null
      ) {
        reportPayError(
          "Credit needs the customer's mobile number — add their Pakistani mobile number (03xx…) to the customer first.",
        );
        return;
      }
    }`,
    `    if (usesGeneralCredit) {
      const person = customer
        ? { name: customer.name, phone: customer.phone }
        : captured
          ? { name: captured.name, phone: captured.phone }
          : null;
      if (
        !person ||
        !person.name.trim() ||
        normalizePakistaniMobile(person.phone) === null
      ) {
        // Desktop punch never-block: the credit payment
        // proceeds — the server books the due and audits
        // the missing mobile.
        setNotice(
          "Credit booked — add the customer's mobile number so the due can be chased.",
        );
      }
    }`,
    1,
  ],
  // doPay offline: system tender queues
  [
    tillAppFile,
    `      const tenderRefusal = systemTenderOfflineNotice(payments);
      if (tenderRefusal) {
        setNotice(tenderRefusal);
        setPayOpen(false);
        return;
      }`,
    `      const tenderRefusal = systemTenderOfflineNotice(payments);
      if (tenderRefusal) {
        // Desktop punch never-block: the payment queues —
        // at sync it records (partial if it cannot settle)
        // and the staff booking is audited.
        setNotice(tenderRefusal);
      }`,
    1,
  ],
  // doPay offline: changed panel queues amend + pay
  [
    tillAppFile,
    `        if (!panelMatchesSavedOrder(savedOrder) && !panelMatchesQueuedAmend()) {
          setNotice(
            "This order was changed — reconnect to save the changes first, then pay. It stays open.",
          );
          setPayOpen(false);
          return;
        }`,
    `        if (!panelMatchesSavedOrder(savedOrder) && !panelMatchesQueuedAmend()) {
          // Desktop punch never-block: queue the panel's
          // changes as an amend first (the outbox drains it
          // before the pay), then queue the pay below — the
          // server applies the payment against the amended
          // total (partial if it falls short).
          await queueSavedOrderAmend("open", { silent: true });
        }`,
    1,
  ],
  // doPay: partial payment response keeps the panel
  [
    tillAppFile,
    `      if (res.status !== 200) {
        // Offline-paid (Nov 19 2026): the server says this order
        // is already paid — the cashier gets the plain line with
        // the amount, never the raw refusal.
        if (res.status === 400 && res.data.error === "This order is already paid") {
          reportPayError(alreadyPaidLine(offlinePaidMarkFromOrderRow(order)));
          return;
        }
        reportPayError(res.data.error ?? \`Payment failed (\${res.status})\`);
        return;
      }`,
    `      if (res.status !== 200) {
        // Offline-paid (Nov 19 2026): the server says this order
        // is already paid — the cashier gets the plain line with
        // the amount, never the raw refusal.
        if (res.status === 400 && res.data.error === "This order is already paid") {
          reportPayError(alreadyPaidLine(offlinePaidMarkFromOrderRow(order)));
          return;
        }
        reportPayError(res.data.error ?? \`Payment failed (\${res.status})\`);
        return;
      }
      // Desktop punch never-block: a partial payment keeps
      // the order open — the panel stays so the balance can
      // be settled; no receipt presents for an open bill.
      const payData = res.data as {
        partial?: boolean;
        desktopNotice?: string;
      };
      if (payData.partial) {
        setNotice(
          payData.desktopNotice ??
            "Partial payment saved — the order is still open.",
        );
        setPayOpen(false);
        return;
      }
      if (payData.desktopNotice) setNotice(payData.desktopNotice);`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// app/waiter/WaiterApp.tsx — no popup ever stops a send.
// ---------------------------------------------------------------------------
EDITS.push(
  // credit person without a mobile: send proceeds
  [
    waiterAppFile,
    `    if (newCustomerIsCredit && !waiterCustomerCreditReady(customer)) {
      setError("Credit person needs a name and a mobile number — add them first.");
      return;
    }`,
    `    if (newCustomerIsCredit && !waiterCustomerCreditReady(customer)) {
      // Desktop punch never-block: the order sends — the
      // server books the due and audits the missing mobile.
      setNotice("Credit order sent — add the customer's mobile number so the due can be chased.");
    }`,
    1,
  ],
  // local shift/session block: never blocks
  [
    waiterAppFile,
    `    const localBlockNotice = async (): Promise<string | null> => {
      const snap = readWaiterSnapshot();
      const learnedAtMs = snap?.shiftSessionAt
        ? Date.parse(snap.shiftSessionAt)
        : null;
      let clockInQueued = false;
      try {
        clockInQueued = !!queuedClockIn(
          await sessionOutbox.all(),
          snap?.myUserId ?? undefined,
        );
      } catch {
        clockInQueued = false;
      }
      return localShiftSessionBlockNotice({
        shiftOpen: snap?.shiftOpen ?? null,
        tillSessionOpen: snap?.tillSessionOpenByBranch?.[branchId] ?? null,
        learnedAtMs:
          learnedAtMs !== null && Number.isFinite(learnedAtMs)
            ? learnedAtMs
            : null,
        isRound: !!activeOrder,
        clockInQueued,
      });
    };`,
    `    // Desktop punch never-block: a send is never blocked
    // locally — the server ensures an open session for
    // every order, online or at sync.
    const localBlockNotice = async (): Promise<string | null> => null;`,
    1,
  ],
  // same-order guard: advisory only
  [
    waiterAppFile,
    `      if (sameOrder) {
        setSameOrderWarning({
          orderNumber: sameOrder.orderNumber,
          tableName: sameOrder.tableName,
          grandTotalPaisa: sameOrder.grandTotalPaisa,
          sentAtMs: sameOrder.sentAtMs,
        });
        setBusy(false);
        sendRoundInFlightRef.current = false;
        return;
      }`,
    `      if (sameOrder) {
        // Desktop punch never-block: advisory only — the
        // send proceeds and the server's identity + content
        // guards suppress a true double-send.
        setNotice(
          \`Ye order pehle bheja gaya tha — #\${sameOrder.orderNumber ?? ""} · \${sameOrder.tableName} · \${formatPaisa(sameOrder.grandTotalPaisa)} (dobara bhej diya hai).\`,
        );
      }`,
    1,
  ],
  // offline duplicate guard: advisory only
  [
    waiterAppFile,
    `          if (dupMatch) {
            if (dupMatch.disposition === "block") {
              // The first order is kept: the draft dies with it
              // (the success path's rule — restoring it would
              // re-send the same lines) and the waiter finds the
              // first order in My Orders (QUEUED chip).
              setNotice(
                \`Ye order pehle se bheja hua hai — \${dupMatch.candidate.tableName ?? "us table"} · \${formatPaisa(dupMatch.candidate.grandTotalPaisa ?? 0)}. Dobara nahi gaya.\`,
              );
              setCart([]);
              cartDrafts.delete(table.id);
              waiterDraftClientRefs.delete(table.id);
              setTable(null);
              setActiveOrder(null);
              setNewCustomerName("");
              setNewCustomerPhone("");
              void loadTables(branchId).catch(() => {});
              return;
            }
            // Cross-table: the existing dialog asks the waiter —
            // bring the first order here or confirm a new one.
            // Cart + draft stay intact, exactly like the server's
            // 409 path.
            setCrossTableWarning({
              orderId: dupMatch.candidate.id,
              orderNumber: dupMatch.candidate.orderNumber ?? 0,
              tableName: dupMatch.candidate.tableName,
              grandTotalPaisa: dupMatch.candidate.grandTotalPaisa ?? 0,
            });
            return;
          }`,
    `          if (dupMatch) {
            // Desktop punch never-block: advisory only — the
            // order queues and the server's identity + content
            // guards suppress a true double-send at sync.
            setNotice(
              \`Ye order pehle se bheja hua hai — \${dupMatch.candidate.tableName ?? "us table"} · \${formatPaisa(dupMatch.candidate.grandTotalPaisa ?? 0)} (naya order bhi bhej diya hai).\`,
            );
          }`,
    1,
  ],
  // server cross-table 409: notice, never a dialog
  [
    waiterAppFile,
    `      const crossTable = asCrossTableDuplicate(e);
      if (crossTable) {
        setCrossTableWarning(crossTable);
        return;
      }`,
    `      const crossTable = asCrossTableDuplicate(e);
      if (crossTable) {
        // Desktop punch never-block: the server no longer
        // refuses a possible duplicate — this branch is a
        // backstop only: a plain notice, cart intact.
        setNotice(
          \`Ye order pehle se bana hua hai — #\${crossTable.orderNumber}. Dobara bhejne ke liye Send phir dabayein.\`,
        );
        return;
      }`,
    1,
  ],
  // NO_OPEN_SESSION: queue like a network failure
  [
    waiterAppFile,
    `      if (isNoOpenSessionError(e)) {
        setSendBlock({ tableId: table.id, message: NO_OPEN_SESSION_NOTICE });
        return;
      }`,
    `      // Desktop punch never-block: NO_OPEN_SESSION queues
      // like a network failure below — the server ensures
      // an open session at sync.`,
    1,
  ],
  [
    waiterAppFile,
    `      // The send never reached the server: QUEUE it instead of
      // failing the order. The same sendRef rides the queued op,
      // so a send that did land after all replays as a duplicate.
      if (isNetworkFailure(e)) {`,
    `      // The send never reached the server: QUEUE it instead of
      // failing the order. The same sendRef rides the queued op,
      // so a send that did land after all replays as a duplicate.
      if (isNetworkFailure(e) || isNoOpenSessionError(e)) {`,
    1,
  ],
  // server desktopNotice on round + create success
  [
    waiterAppFile,
    `        setActiveOrder(data.order);
        setNotice(\`✓ Round sent to the kitchen — order #\${data.order.order_number} · \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\`);`,
    `        setActiveOrder(data.order);
        setNotice(\`✓ Round sent to the kitchen — order #\${data.order.order_number} · \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\${(data as { desktopNotice?: string }).desktopNotice ? \` — \${(data as { desktopNotice?: string }).desktopNotice}\` : ""}\`);`,
    1,
  ],
  [
    waiterAppFile,
    `        setActiveOrder(data.order);
        setNotice(\`✓ Order #\${data.order.order_number} sent to the kitchen — \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\`);`,
    `        setActiveOrder(data.order);
        setNotice(\`✓ Order #\${data.order.order_number} sent to the kitchen — \${table.name} · \${formatPaisa(data.order.grand_total_paisa)}\${(data as { desktopNotice?: string }).desktopNotice ? \` — \${(data as { desktopNotice?: string }).desktopNotice}\` : ""}\`);`,
    1,
  ],
);

// ---------------------------------------------------------------------------
// Type-safety fixes for the softenings above.
// ---------------------------------------------------------------------------
EDITS.push(
  [
    offlineFile,
    `    const parsed = parseOrderContext({ context: o.context }, o.type);`,
    `    const parsed = parseOrderContext({ context: o.context }, opType);`,
    1,
  ],
  [
    offlineFile,
    `  // --- Pay an existing server order (owner order, Oct 28 2026): the`,
    `  const tillRowFinal = tillRow as { status: string; id: string };

  // --- Pay an existing server order (owner order, Oct 28 2026): the`,
    1,
  ],
  [
    offlineFile,
    `    return syncOfflinePayExistingOrder(client, session, { ...op, payOrderId: resolvedId }, tillRow, rehomeTo);`,
    `    return syncOfflinePayExistingOrder(client, session, { ...op, payOrderId: resolvedId }, tillRowFinal, rehomeTo);`,
    1,
  ],
  [
    offlineFile,
    `    return syncOfflinePayExistingOrder(client, session, op, tillRow, rehomeTo);`,
    `    return syncOfflinePayExistingOrder(client, session, op, tillRowFinal, rehomeTo);`,
    1,
  ],
  [
    offlineFile,
    `      // The create committed earlier but the pay leg never landed (or
      // the response was lost mid-drain): finish the sale now.
      if (tillRow.status !== "open" && !rehomeTo) {`,
    `      // The create committed earlier but the pay leg never landed (or
      // the response was lost mid-drain): finish the sale now.
      if (tillRowFinal.status !== "open" && !rehomeTo) {`,
    1,
  ],
  [
    offlineFile,
    `  if (tillRow.status !== "open") {
    if (!rehomeTo) {
      return fail(409, {
        error: "The till session is closed — queued sales for it cannot sync",`,
    `  if (tillRowFinal.status !== "open") {
    if (!rehomeTo) {
      return fail(409, {
        error: "The till session is closed — queued sales for it cannot sync",`,
    1,
  ],
  [
    offlineFile,
    `      from_session: tillRow.id,`,
    `      from_session: tillRowFinal.id,`,
    1,
  ],
  [
    offlineFile,
    `    roundOffPaisa: roundOff,
    payableTotalPaisa: bill.grandTotalPaisa + roundOff,
    expectedMismatchPaisa: 0,
  };`,
    `    roundOffPaisa: roundOff,
    payableTotalPaisa: bill.grandTotalPaisa + roundOff,
    expectedMismatchPaisa: 0,
    desktopWarnings: [],
  };`,
    1,
  ],
  [
    waiterSyncFile,
    `    if (op.customerPhone) {
      const applied = await applyOpPhoneToCustomer(
        client,
        customerId,
        op.customerPhone,
      );`,
    `    if (op.customerPhone && customerId) {
      const applied = await applyOpPhoneToCustomer(
        client,
        customerId,
        op.customerPhone,
      );`,
    1,
  ],
);

// ---- applier (mirrors patch-mismatch-never-block) ----
let till;
try {
  till = read(tillFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${tillFile}: ${e.message}`);
  process.exit(1);
}

if (till.includes("desktop-never-block")) {
  console.log("Punch never-block already present — patch skipped.");
  process.exit(0);
}

const byFile = new Map();
for (const [file, find, , expected] of EDITS) {
  if (!byFile.has(file)) byFile.set(file, read(file));
  const src = byFile.get(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [file, find, replace] of EDITS) {
  byFile.set(file, byFile.get(file).split(find).join(replace));
}
for (const [file, src] of byFile) writeFileSync(file, src);
if (!existsSync(helperFile) || read(helperFile) !== HELPER_CONTENT) {
  writeFileSync(helperFile, HELPER_CONTENT);
}
console.log(
  "Punch never-block applied (sessions auto-open/re-home; discounts drop or carry as fixed; lines skip/clamp; duplicate advisory; pay partial; offline landings never refuse; no punch popup anywhere).",
);

