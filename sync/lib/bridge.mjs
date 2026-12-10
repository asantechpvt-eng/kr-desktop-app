// Bridge — turns LOCAL Postgres orders into sync outbox ops.
//
// Why this exists (Nov 28, 2026): in the desktop app the POS server
// runs on the till PC itself, so every order is saved ONLINE (to the
// local Postgres) and the web outbox (local/outbox.json) is never
// filled. The sync engine alone would therefore sync nothing. The
// bridge reads the local orders that have not reached the chosen
// server yet and appends `offline_sale` ops (the exact shape
// POS lib/offline.ts accepts) to the outbox file, so the existing
// engine push drains them unchanged.
//
// Purpose (owner, Nov 28): ALL restaurant work happens OFFLINE on
// the till PC. The chosen subdomain exists ONLY for (1) the AsanAI
// agent to answer record questions and (2) backup. The restaurant
// never depends on it — the bridge + engine run in the background
// and a failure here never blocks the till.
//
// Rules honoured (POS contract at pinned ref 12e19a06):
//   - clientRef is the idempotency key: the order's own client_ref
//     when it is a valid UUID, else a STABLE UUID derived from the
//     order id (sha256, version/variant bits set) — the same order
//     always derives the same ref, so a re-push is a server-side
//     duplicate, never a second sale.
//   - A sale's till session must exist ON THE TARGET, belong to the
//     target branch, and be opened by the sync login user
//     (syncOfflineSale: NOT_YOUR_SESSION otherwise). So each local
//     session first lands via a `session_open` op (userId = the sync
//     user), and sale ops carry tillSessionId "local:<local id>"
//     until the engine's Phase-0 drain rewrites it from the
//     session_open verdict (mirrors the web till's drain).
//   - Sold totals are reproduced from stored snapshots: lines carry
//     price snapshots AS SOLD (unit_price_paisa minus addons), the
//     bill-level discount remainder rides as a manual fixed
//     discount, service charges ride as fixed amounts from
//     service_breakdown. The server recomputes and must match to
//     the paisa (TOTALS_INCONSISTENT otherwise).
//   - finalStatus is open | held | paid ONLY (parseOfflineOp).
//     Voided orders therefore never push (see limitations).
//
// Limitations (documented, never silent — every skip is counted in
// the run notes):
//   - Orders voided before first push are skipped (no voided
//     finalStatus exists). Orders voided AFTER push are skipped too:
//     the session-op `order_void` needs the voider's userId bound,
//     and local orders carry no voided_by — phase 2.
//   - Orders AMENDED after push (lines changed, still unpaid) are
//     skipped: saved_order_amend needs the server order's expected
//     total + updated_at, which the bridge does not track — phase 2.
//     (Paid-after-push IS handled: the same clientRef re-sends as
//     paid and the server's pay leg settles the landed order.)
//   - Orders with a coupon or loyalty redemption are skipped: their
//     totals are server-priced and cannot be reconstructed.
//   - Orders with round_off_paisa != 0 are skipped: parseOfflineOp
//     validates roundOffPaisa but does not copy it into the parsed
//     op (upstream quirk at 12e19a06), so the server recomputation
//     would compare against roundOff = 0 and refuse the sale.
//   - Delivery rider is NOT carried (the server validates the rider
//     on the target; local rider ids may not exist there). The
//     delivery order itself, address, phone and fee all sync.
//   - Session money ops (expenses, receipts, clock ops) are phase
//     2. Session CLOSE is bridged (owner, Nov 30 2026: data must
//     reach the target whether or not a session is open there):
//     a locally-closed session closes on the target too, freeing
//     the slot so the next day's session_open creates that day's
//     own session instead of being ADOPTED into a still-open
//     previous-day session (whose sales would then be refused
//     STALE_SESSION). The engine drains per local session
//     (open -> sales -> close) and treats STALE_SESSION /
//     SESSION_CLOSED sale verdicts as retryable, so a blocked
//     close delays — never loses — later sales.
//   - A local session spanning multiple trading days: later-day
//     sales wait (retryable) until the session closes locally and
//     its close syncs; they then re-home onto the open session.
//     Cashiers who close/open daily — the normal till flow —
//     never hit this.
//
// Tracking file (paths.syncTracking): {
//   orders:   { [localOrderId]: { clientRef, serverOrderId,
//               serverOrderNumber, pushedStatus, pushedUpdatedAt,
//               linesHash } },
//   sessions: { [localSessionId]: { clientRef, localSessionId,
//               serverSessionId, serverSessionDay, closeClientRef,
//               closeLanded, adoptedCloseFor, adoptedCloseLanded } },
//   meta:     { orderWatermark: { updatedAt, id },
//               pendingOrderIds: [localOrderId] }
// }
// recordResults() folds engine verdicts into it after every push.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { readOutbox, writeOutbox } from "./outboxStore.mjs";

const execFileAsync = promisify(execFile);

// Resolve a bundled Postgres tool: on the desktop the shell passes
// DESKTOP_PG_BIN (resources/postgres/bin) — the bundled bin dir is
// NOT on the Windows PATH, so a bare "psql" spawn fails ENOENT
// there (the sync-error root cause on the owner's PC, Nov 29
// 2026). Dev/VM runs (no env) keep the bare name.
function pgTool(name) {
  const dir = process.env.DESKTOP_PG_BIN;
  if (!dir) return name;
  return path.join(dir, process.platform === "win32" ? `${name}.exe` : name);
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === "string" && UUID_RE.test(v);

// Deterministic UUID from a seed string (sha256 -> first 16 bytes,
// RFC 4122 version 5 + variant bits). Same seed -> same UUID,
// forever — that stability is what makes re-pushes idempotent.
export function stableUuid(seed) {
  const h = createHash("sha256").update(String(seed)).digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x50; // version 5
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10xx
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---------------------------------------------------------------------------
// psql read helpers (same pattern as localStore.applyPostgresPull:
// password via PGPASSWORD env only, never on the command line).
// ---------------------------------------------------------------------------

async function psqlJson(cfg, sql) {
  const db = cfg.localDb;
  if (!db.password) {
    throw new Error("bridge: no local DB password (KKR_LOCAL_DB_PASSWORD)");
  }
  const { stdout } = await execFileAsync(
    pgTool("psql"),
    [
      "-h", db.host, "-p", String(db.port),
      "-U", db.user, "-d", db.database,
      "-v", "ON_ERROR_STOP=1", "-tA", "-c", sql,
    ],
    {
      // Bounded DB work (owner, Dec 1 2026: sync must never
      // stall the till): each statement is capped and lock
      // waits are short — a slow read fails the cycle loudly
      // instead of holding the database hostage.
      env: {
        ...process.env,
        PGPASSWORD: db.password,
        PGOPTIONS: "-c statement_timeout=30000 -c lock_timeout=5000",
      },
      timeout: 90_000,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const text = stdout.trim();
  if (!text) return null;
  return JSON.parse(text);
}

const agg = (inner) =>
  `SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (${inner}) t`;

// ---------------------------------------------------------------------------
// Tracking file
// ---------------------------------------------------------------------------

export async function readTracking(trackingPath) {
  try {
    const raw = JSON.parse(await readFile(trackingPath, "utf8"));
    return {
      orders: raw.orders ?? {},
      sessions: raw.sessions ?? {},
      meta: raw.meta ?? {},
    };
  } catch {
    return { orders: {}, sessions: {}, meta: {} };
  }
}

export async function writeTracking(trackingPath, tracking) {
  await mkdir(path.dirname(trackingPath), { recursive: true });
  await writeFile(trackingPath, JSON.stringify(tracking) + "\n", "utf8"); // compact: grows with every order ever; pretty-print doubles the rewrite cost
}

// Fold one push run's verdicts into the tracking file. Only
// created/duplicate verdicts count as landed (silence is never
// success — the engine's Guarantee #1). One exception: a
// session_close refused SESSION_ALREADY_CLOSED means the target
// session is already closed (the close's whole purpose) — record
// it as landed so the bridge never re-offers the close forever.
// Returns counts.
export async function recordResults(cfg, results) {
  const trackingPath = cfg.paths.syncTracking;
  const tracking = await readTracking(trackingPath);
  const byRef = new Map();
  for (const [orderId, t] of Object.entries(tracking.orders)) {
    byRef.set(t.clientRef, { kind: "order", id: orderId, entry: t });
  }
  for (const [sessionId, t] of Object.entries(tracking.sessions)) {
    byRef.set(t.clientRef, { kind: "session", id: sessionId, entry: t });
    if (t.closeClientRef) {
      byRef.set(t.closeClientRef, { kind: "session-close", id: sessionId, entry: t });
    }
    if (t.adoptedCloseFor) {
      byRef.set(stableUuid(`session-close-adopted:${t.adoptedCloseFor}`), {
        kind: "session-close-adopted",
        id: sessionId,
        entry: t,
      });
    }
  }
  let ordersRecorded = 0;
  let sessionsRecorded = 0;
  let closesRecorded = 0;
  for (const r of results || []) {
    if (!r) continue;
    const hit = byRef.get(r.clientRef);
    if (!hit) continue;
    if (hit.kind === "session-close") {
      if (
        r.status === "created" ||
        r.status === "duplicate" ||
        (r.status === "error" && r.code === "SESSION_ALREADY_CLOSED")
      ) {
        hit.entry.closeLanded = true;
        closesRecorded++;
      }
      continue;
    }
    if (hit.kind === "session-close-adopted") {
      if (
        r.status === "created" ||
        r.status === "duplicate" ||
        (r.status === "error" && r.code === "SESSION_ALREADY_CLOSED")
      ) {
        hit.entry.adoptedCloseLanded = true;
        closesRecorded++;
      }
      continue;
    }
    if (r.status !== "created" && r.status !== "duplicate") continue;
    if (hit.kind === "order") {
      if (r.orderId) hit.entry.serverOrderId = r.orderId;
      if (r.orderNumber != null) hit.entry.serverOrderNumber = r.orderNumber;
      ordersRecorded++;
    } else {
      if (r.sessionId) hit.entry.serverSessionId = r.sessionId;
      // The verdict's trading day tells the bridge whether this
      // session landed as its OWN day's session or was adopted
      // into a still-open previous-day one (adoption returns the
      // adopted session's day) — see the re-offer guard in
      // buildOpsFromRows.
      if (r.sessionTradingDay && r.sessionTradingDay !== hit.entry.serverSessionDay) {
        hit.entry.serverSessionDay = r.sessionTradingDay;
        // New landed day: the bridge must re-check it against the
        // local session's day once (adopted-session detection).
        hit.entry.dayChecked = false;
      }
      sessionsRecorded++;
    }
  }
  // No verdict folded in -> no rewrite of a file that grows
  // with every order ever (Dec 11 2026 cost audit).
  if (ordersRecorded + sessionsRecorded + closesRecorded > 0) {
    await writeTracking(trackingPath, tracking);
  }
  return { ordersRecorded, sessionsRecorded, closesRecorded };
}

// ---------------------------------------------------------------------------
// Branch mapping: local branch id -> target branch id. The server
// checks the branch exists ON THE TARGET, so ops must carry target
// ids. Match by name (case-insensitive); a single active target
// branch maps every local branch (the KKR one-branch reality).
// ---------------------------------------------------------------------------

export function mapBranches(localBranches, targetBranches) {
  const active = (targetBranches || []).filter((b) => b.is_active !== false);
  const map = new Map();
  for (const lb of localBranches || []) {
    const byName = active.find(
      (tb) => String(tb.name || "").trim().toLowerCase() === String(lb.name || "").trim().toLowerCase(),
    );
    if (byName) map.set(lb.id, byName.id);
    else if (active.length === 1) map.set(lb.id, active[0].id);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Pure op building from DB rows (unit-testable without Postgres).
// rows = { orders, itemsByOrder, paymentsByOrder, sessionsById,
//          customersById, reasonsById, rounding, promotionsStacking }
// ctx  = { branchMap: Map, syncUserId, tracking, nowIso }
// Returns { ops, skipped: {reason: count}, notes, trackingPatch }
// where trackingPatch holds the NEW tracking entries for the ops
// built (persisted by the caller only after the ops are queued).
// ---------------------------------------------------------------------------

function linesHashOf(items) {
  const canon = items
    .map((i) =>
      [
        i.item_id ?? "", i.deal_id ?? "", i.variant_id ?? "",
        i.name_snapshot ?? "", String(i.qty), i.unit_price_paisa,
        i.line_discount_paisa, JSON.stringify(i.addons ?? []),
      ].join("|"),
    )
    .join(";");
  return createHash("sha256").update(canon).digest("hex").slice(0, 16);
}

function toIso(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Business day (yyyy-mm-dd) of an instant, mirroring POS
// lib/session-day.ts tradingDayOf: the Asia/Karachi date of
// (instant - dayStart). PKT is UTC+5 year-round (no DST), so a
// fixed millisecond offset is exact. dayStart is the tenant's
// business_day_start ("HH:MM", default "00:00" — the midnight
// rule). Used only to tell whether a landed session is its own
// day's session or an adopted previous-day one.
export function businessDayOf(iso, dayStart = "00:00") {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(dayStart ?? "00:00").trim());
  const mins = m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  return new Date(t - mins * 60_000 + 5 * 3_600_000).toISOString().slice(0, 10);
}

function buildLine(item) {
  const addonsRaw = Array.isArray(item.addons) ? item.addons : [];
  const addons = addonsRaw.map((a) => ({
    id: isUuid(a?.id) ? a.id : null,
    name: String(a?.name ?? "Addon"),
    pricePaisa: Number(a?.pricePaisa ?? a?.price_paisa ?? 0) || 0,
    qty: Number(a?.qty ?? 1) || 1,
  }));
  const addonsTotal = addons.reduce((s, a) => s + a.pricePaisa * a.qty, 0);
  const unit = Number(item.unit_price_paisa) || 0;
  const qty = Number(item.qty);
  // byWeight: the menu flag when joined; a fractional qty without
  // the flag still needs it (parseLine rejects qty < 1 otherwise).
  const byWeight = item.sell_by_weight === true || (Number.isFinite(qty) && qty < 1);
  return {
    itemId: isUuid(item.item_id) ? item.item_id : null,
    dealId: isUuid(item.deal_id) ? item.deal_id : null,
    categoryId: isUuid(item.category_id) ? item.category_id : null,
    variantId: isUuid(item.variant_id) ? item.variant_id : null,
    name: String(item.name_snapshot ?? "Item").slice(0, 160),
    variantName: item.variant_name_snapshot ?? null,
    basePricePaisa: unit - addonsTotal,
    variantDeltaPaisa: 0,
    addons,
    qty,
    ...(byWeight ? { byWeight: true } : {}),
    taxRatePercent: item.tax_rate_percent ?? "0",
    taxInclusive: item.prices_include_tax === true,
    lineDiscountPaisa: Number(item.line_discount_paisa) || 0,
  };
}

export function buildOpsFromRows(rows, ctx) {
  const { branchMap, syncUserId, tracking, nowIso } = ctx;
  const ops = [];
  const skipped = {};
  const skippedIds = {};
  const notes = [];
  const trackingPatch = { orders: {}, sessions: {} };
  const skip = (reason, orderId) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
    if (orderId) {
      notes.push(`bridge: skipped order ${orderId} (${reason})`);
      (skippedIds[reason] ??= []).push(orderId);
    }
  };

  const sessionsNeeded = new Map(); // localSessionId -> session row
  // Paid-order tombstones left by tracking prune (see
  // pruneTracking): clientRefs of orders that landed paid and
  // whose full tracking entry was dropped. Checked below so a
  // pruned order can never be re-queued — as open or anything.
  const paidTombstones = new Set(tracking.meta?.paidClientRefs ?? []);

  for (const order of rows.orders) {
    const items = (rows.itemsByOrder.get(order.id) ?? []).filter(
      (i) => i.is_voided !== true,
    );
    const tracked = tracking.orders[order.id];
    const status = order.status;

    // Voided: never pushes (no voided finalStatus). Counted once
    // per run while it stays unpushed; after push it stays skipped
    // the same way (phase 2 — order_void needs the voider bound).
    if (status === "voided") {
      skip(tracked ? "voided_after_push" : "voided_before_push", order.id);
      continue;
    }
    if (status !== "open" && status !== "held" && status !== "paid") {
      skip(`status_${status}`, order.id);
      continue;
    }
    // Resurrection guard (owner, Dec 11 2026: a PAID order came
    // back in open orders). Once an order is tracked paid, the
    // bridge NEVER queues another op for it — not an open/held
    // op if the local status regressed or churned, and not a
    // repeat paid op. Same for pruned orders via tombstone.
    if (tracked?.pushedStatus === "paid") {
      if (status !== "paid") skip("paid_regressed", order.id);
      continue;
    }
    const candidateRef =
      tracked?.clientRef ??
      (isUuid(order.client_ref) ? order.client_ref : stableUuid(`order:${order.id}`));
    if (paidTombstones.has(candidateRef)) {
      if (status !== "paid") skip("paid_regressed", order.id);
      continue;
    }
    // Unchanged since push -> nothing to do. Compare as TIMES, not
    // strings: Postgres renders timestamptz with "+00:00" while JS
    // writes "Z" — a lexicographic compare would misorder them.
    const updatedMs = Date.parse(order.updated_at ?? "");
    const pushedMs = Date.parse(tracked?.pushedUpdatedAt ?? "");
    if (
      tracked &&
      tracked.pushedStatus === status &&
      Number.isFinite(updatedMs) &&
      Number.isFinite(pushedMs) &&
      updatedMs <= pushedMs
    ) {
      continue;
    }
    // Changed after push but not a payment -> amend (phase 2).
    if (tracked && tracked.pushedStatus === status) {
      const hash = linesHashOf(items);
      if (tracked.linesHash && tracked.linesHash !== hash) {
        skip("amended_after_push", order.id);
        continue;
      }
      // Same lines, same status, newer updated_at (e.g. a note
      // edit): nothing money-bearing to re-send.
      continue;
    }
    if (order.coupon_id) { skip("coupon_order", order.id); continue; }
    if ((Number(order.loyalty_points_redeemed) || 0) > 0) {
      skip("loyalty_order", order.id);
      continue;
    }
    if ((Number(order.round_off_paisa) || 0) !== 0) {
      skip("round_off_order", order.id);
      continue;
    }
    if (items.length === 0) { skip("no_lines", order.id); continue; }
    if (items.length > 100) { skip("too_many_lines", order.id); continue; }

    const targetBranchId = branchMap.get(order.branch_id);
    if (!targetBranchId) { skip("branch_unmapped", order.id); continue; }
    if (!order.till_session_id) { skip("no_session", order.id); continue; }
    const session = rows.sessionsById.get(order.till_session_id);
    if (!session) { skip("session_missing", order.id); continue; }
    sessionsNeeded.set(session.id, session);

    if (
      order.type === "delivery" &&
      !(typeof order.delivery_address === "string" && order.delivery_address.trim())
    ) {
      skip("delivery_no_address", order.id);
      continue;
    }

    const clientRef =
      tracked?.clientRef ??
      (isUuid(order.client_ref) ? order.client_ref : stableUuid(`order:${order.id}`));

    const lines = items.map(buildLine);
    const lineDiscountSum = lines.reduce((s, l) => s + l.lineDiscountPaisa, 0);
    const discountRemainder =
      (Number(order.discount_total_paisa) || 0) - lineDiscountSum;
    const discount =
      discountRemainder > 0
        ? {
            kind: "manual",
            discountType: "fixed",
            valuePaisa: discountRemainder,
            name: order.discount_name || "Discount",
          }
        : null;
    const reasonName = order.discount_reason_id
      ? (rows.reasonsById.get(order.discount_reason_id)?.name ?? null)
      : null;

    let serviceCharges = [];
    const breakdown = Array.isArray(order.service_breakdown)
      ? order.service_breakdown
      : [];
    for (const c of breakdown) {
      if (c && typeof c.name === "string" && Number.isFinite(Number(c.amount_paisa))) {
        serviceCharges.push({
          name: c.name,
          chargeType: "fixed",
          valuePaisa: Number(c.amount_paisa),
        });
      }
    }
    if (serviceCharges.length === 0 && (Number(order.service_total_paisa) || 0) > 0) {
      serviceCharges = [
        {
          name: "Service Charge",
          chargeType: "fixed",
          valuePaisa: Number(order.service_total_paisa),
        },
      ];
    }

    let payments = null;
    if (status === "paid") {
      payments = (rows.paymentsByOrder.get(order.id) ?? [])
        .filter((p) => (Number(p.amount_paisa) || 0) >= 1)
        .map((p) => ({
          paymentMethodId: isUuid(p.payment_method_id) ? p.payment_method_id : null,
          name: p.method_name_snapshot || "Cash",
          type: p.method_type_snapshot || "other",
          amountPaisa: Number(p.amount_paisa),
          tenderedPaisa:
            Number(p.tendered_paisa) >= 1 ? Number(p.tendered_paisa) : Number(p.amount_paisa),
        }));
      if (payments.length === 0) { skip("paid_no_payments", order.id); continue; }
    }

    const customer = order.customer_id
      ? rows.customersById.get(order.customer_id)
      : null;

    const op = {
      clientRef,
      draftIdentity: true,
      kind: "offline_sale",
      queuedAt: nowIso,
      soldAt: toIso(order.created_at) ?? nowIso,
      branchId: targetBranchId,
      tillSessionId: `local:${order.till_session_id}`,
      type: order.type,
      tableId: isUuid(order.table_id) ? order.table_id : null,
      customerId: isUuid(order.customer_id) ? order.customer_id : null,
      customerName: customer?.name ?? null,
      customerPhone: customer?.phone ?? null,
      guests: Number.isInteger(order.guests) ? order.guests : null,
      context:
        order.order_context && typeof order.order_context === "object"
          ? order.order_context
          : null,
      finalStatus: status,
      lines,
      promotionsStacking: rows.promotionsStacking === "combine" ? "combine" : "highest",
      discount,
      discountRuleId: null,
      discountReasonId: null,
      discountReasonName: reasonName,
      approvalPin: null,
      serviceCharges,
      servicePercentOverride:
        order.service_percent_override == null
          ? null
          : Number(order.service_percent_override),
      taxPercentOverride:
        order.tax_percent_override == null
          ? null
          : Number(order.tax_percent_override),
      rounding: ["none", "nearest_rupee", "nearest_5", "nearest_10"].includes(
        rows.rounding,
      )
        ? rows.rounding
        : "none",
      roundOffPaisa: 0,
      roundOffMode: "off",
      soldTotals: {
        subtotalPaisa: Number(order.subtotal_paisa) || 0,
        discountTotalPaisa: Number(order.discount_total_paisa) || 0,
        serviceTotalPaisa: Number(order.service_total_paisa) || 0,
        taxTotalPaisa: Number(order.tax_total_paisa) || 0,
        grandTotalPaisa: Number(order.grand_total_paisa) || 0,
      },
      payments,
      ...(order.type === "delivery"
        ? {
            deliveryAddress: String(order.delivery_address).trim(),
            deliveryPhone: order.delivery_phone ?? null,
            deliveryFeePaisa: Number(order.delivery_fee_paisa) || 0,
            deliveryZoneId: isUuid(order.delivery_zone_id)
              ? order.delivery_zone_id
              : null,
            // riderUserId deliberately omitted — the server validates
            // the rider ON THE TARGET; a local rider id may not
            // exist there and would refuse the whole sale.
          }
        : {}),
    };
    ops.push(op);
    trackingPatch.orders[order.id] = {
      clientRef,
      serverOrderId: tracked?.serverOrderId ?? null,
      serverOrderNumber: tracked?.serverOrderNumber ?? null,
      pushedStatus: status,
      pushedUpdatedAt: String(order.updated_at ?? ""),
      linesHash: linesHashOf(items),
    };
  }

  // session_open ops first (the engine drains each local session
  // as open -> sales -> close and rewrites the sale ops' local:
  // session ids from the open verdicts). Candidates: sessions
  // with orders built this run PLUS tracked sessions whose landed
  // session is an adopted wrong-day one — their already-queued
  // sales still name the adopted session, so the re-offer must
  // fire even when no new order is built (proven on staging,
  // Nov 30 2026: without it the queued sale names the closed
  // adopted session forever).
  const openCandidates = new Map(sessionsNeeded);
  for (const [id, t] of Object.entries(tracking.sessions)) {
    if (!t?.serverSessionId || !t?.serverSessionDay) continue;
    const s = rows.sessionsById.get(id);
    if (!s) continue;
    const localDay = businessDayOf(s.opened_at, rows.businessDayStart);
    if (localDay && localDay !== t.serverSessionDay) {
      openCandidates.set(id, s);
    } else if (localDay && !t.dayChecked) {
      // Landed on its own day — settled. Stamp it so the fetch
      // plan stops refetching this session every cycle.
      trackingPatch.sessions[id] = {
        ...(trackingPatch.sessions[id] ?? {}),
        dayChecked: true,
      };
    }
  }
  const sessionOps = [];
  const adoptedCloseOps = [];
  for (const session of openCandidates.values()) {
    const trackedSession = tracking.sessions[session.id];
    // Already landed — UNLESS the landed session is an ADOPTED
    // previous-day session (applySessionOpen returns the still-
    // open earlier session when one exists). Sales naming it
    // would be refused STALE_SESSION, so re-offer the open: once
    // the earlier session's close has landed, the re-offer
    // creates this day's own session (adoption never stamps the
    // op's client_ref on the adopted row, so the server dedup
    // pre-check does not swallow the re-offer).
    const landedDay = trackedSession?.serverSessionDay ?? null;
    const localDay = businessDayOf(session.opened_at, rows.businessDayStart);
    if (
      trackedSession?.serverSessionId &&
      (!landedDay || !localDay || landedDay === localDay)
    ) {
      continue;
    }
    const clientRef =
      trackedSession?.clientRef ??
      (isUuid(session.client_ref)
        ? session.client_ref
        : stableUuid(`session:${session.id}`));
    const targetBranchId = branchMap.get(session.branch_id);
    if (!targetBranchId) {
      skip("session_branch_unmapped", session.id);
      continue;
    }
    // Wrong-day ADOPTED session (owner, Dec 1 2026): the target
    // adopted this local session into a still-open previous-day
    // session owned by the sync user. Re-offering the open alone
    // loops forever — the server adopts the same open session
    // again and every sale naming it is refused STALE_SESSION.
    // Close the adopted session FIRST (the engine drains these
    // closes before any open), then the re-offer below creates
    // this day's own session and the held sales land. The close
    // carries blind count 0 + an explanatory handover note: the
    // adopted session is a target-side drawer whose cash count
    // the bridge cannot know; the server computes its expected
    // from the landed sales and the variance shows on its
    // Z-report for the owner to see.
    const adoptedId =
      trackedSession?.serverSessionId &&
      landedDay &&
      localDay &&
      landedDay !== localDay &&
      !trackedSession?.adoptedCloseLanded &&
      trackedSession?.adoptedCloseFor !== trackedSession.serverSessionId
        ? trackedSession.serverSessionId
        : null;
    if (adoptedId) {
      adoptedCloseOps.push({
        clientRef: stableUuid(`session-close-adopted:${adoptedId}`),
        kind: "session_close",
        queuedAt: nowIso,
        branchId: targetBranchId,
        sessionId: adoptedId,
        blindCountPaisa: 0,
        tillExpenseIds: [],
        tillExpenseClientRefs: [],
        tillReceiptIds: [],
        tillReceiptClientRefs: [],
        newExpense: null,
        newReceipt: null,
        handoverNote:
          "Auto-closed by desktop sync: previous-day session was blocking sync",
        varianceNote: null,
      });
      notes.push(
        `bridge: closing adopted previous-day session ${adoptedId} so local session ${session.id} can land on its own day`,
      );
    }
    sessionOps.push({
      clientRef,
      kind: "session_open",
      queuedAt: nowIso,
      branchId: targetBranchId,
      userId: syncUserId,
      openingFloatPaisa: Number(session.opening_float_paisa) || 0,
      openedAt: toIso(session.opened_at) ?? nowIso,
      localSessionId: `local:${session.id}`,
    });
    trackingPatch.sessions[session.id] = {
      clientRef,
      localSessionId: `local:${session.id}`,
      // Cleared on a day-mismatch re-offer: the adopted id must
      // not rewrite this session's sales until the fresh open
      // verdict lands (held sales are safe; mis-attributed sales
      // are not).
      serverSessionId: null,
      dayChecked: false,
      ...(adoptedId ? { adoptedCloseFor: adoptedId } : {}),
    };
  }

  // session_close ops (owner, Nov 30 2026: data must reach the
  // target whether or not a session is open there). Every
  // locally-closed session that landed — or is landing this run —
  // closes on the target too, freeing the slot so the NEXT day's
  // session_open creates that day's own session instead of being
  // adopted into a still-open previous-day session (whose sales
  // the server then refuses STALE_SESSION). The blind count rides
  // from the local close (expected cash when no count was taken);
  // the server computes its own expected from the landed sales.
  const closeOps = [];
  const closeCandidates = new Map();
  for (const s of sessionsNeeded.values()) closeCandidates.set(s.id, s);
  for (const [id, t] of Object.entries(tracking.sessions)) {
    if (!t?.serverSessionId) continue;
    const s = rows.sessionsById.get(id);
    if (s) closeCandidates.set(id, s);
  }
  for (const session of closeCandidates.values()) {
    if (session.status !== "closed") continue;
    const trackedSession = tracking.sessions[session.id];
    if (trackedSession?.closeLanded) continue;
    const targetBranchId = branchMap.get(session.branch_id);
    if (!targetBranchId) {
      skip("session_branch_unmapped", session.id);
      continue;
    }
    const closeClientRef =
      trackedSession?.closeClientRef ?? stableUuid(`session-close:${session.id}`);
    closeOps.push({
      clientRef: closeClientRef,
      kind: "session_close",
      queuedAt: nowIso,
      branchId: targetBranchId,
      sessionId: `local:${session.id}`,
      blindCountPaisa:
        session.blind_count_paisa != null
          ? Number(session.blind_count_paisa) || 0
          : Number(session.expected_paisa) || 0,
      tillExpenseIds: [],
      tillExpenseClientRefs: [],
      tillReceiptIds: [],
      tillReceiptClientRefs: [],
      newExpense: null,
      newReceipt: null,
      handoverNote:
        typeof session.handover_note === "string" && session.handover_note.trim()
          ? session.handover_note.trim().slice(0, 500)
          : null,
      varianceNote: null,
    });
    trackingPatch.sessions[session.id] = {
      ...(trackingPatch.sessions[session.id] ?? {}),
      closeClientRef,
    };
  }

  return {
    ops: [...adoptedCloseOps, ...sessionOps, ...ops, ...closeOps],
    skipped,
    skippedIds,
    notes,
    trackingPatch,
  };
}

// ---------------------------------------------------------------------------
// DB fetch + outbox append (the runSync entry point).
// ctx = { targetBranches, syncUserId }
// Returns { queued, skipped, notes, branchMap } — branchMap lets the
// engine pick the pull branch.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Incremental fetch plan (owner, Dec 1 2026: the 5-minute cycle must
// be light — full-table JSON scans every cycle saturated the till
// PC, blanking the cashier screen and timing out tablets).
// A cycle fetches only:
//   - orders newer than the (updated_at, id) watermark in
//     tracking.meta, PLUS transient-skipped orders kept pending,
//     PLUS tracked open/held orders (pay-later candidates — a
//     payment must be seen even if updated_at did not move);
//   - items/payments only for those candidate orders;
//   - sessions by id (candidates' sessions + tracked sessions
//     still needing a close or a wrong-day re-offer);
//   - customers/reasons by id, only those the candidates name.
// First run (no watermark yet) reads everything once, then the
// watermark makes every later cycle proportional to NEW work.
// ---------------------------------------------------------------------------

// Tracking prune (Dec 11 2026 cost audit): the tracking file
// held every order/session ever (1.7 MB at 5,000 orders,
// rewritten several times per cycle, ~10 MB after a year).
// Entries that can never be consulted again are dropped:
//   - orders: paid + landed (serverOrderId known) + pushed
//     over 45 days ago. Pay-later/amend only ever concern
//     open/held orders; the watermark stops old orders being
//     refetched as candidates; and even if one were rebuilt,
//     its clientRef is deterministic (the order's own
//     client_ref or stableUuid(order id)), so the server
//     dedupes it — exactly-once is preserved.
//   - sessions: close landed + day checked + trading day over
//     45 days ago.
// Anything still referenced by a queued outbox op is kept
// unconditionally (a queued sale naming local:<session> needs
// the session mapping to land; a queued op's order entry
// keeps its clientRef stable for verdict folding).
export const TRACKING_KEEP_DAYS = 45;
export function pruneTracking(tracking, { nowMs = Date.now(), keepClientRefs = new Set(), keepLocalSessionIds = new Set() } = {}) {
  const cutoff = nowMs - TRACKING_KEEP_DAYS * 86_400_000;
  let ordersPruned = 0;
  let sessionsPruned = 0;
  for (const [id, t] of Object.entries(tracking.orders ?? {})) {
    if (!t || t.pushedStatus !== "paid" || !t.serverOrderId) continue;
    if (keepClientRefs.has(t.clientRef)) continue;
    const pushedMs = Date.parse(t.pushedUpdatedAt ?? "");
    if (Number.isFinite(pushedMs) && pushedMs < cutoff) {
      // Tombstone the clientRef (36 bytes vs the full entry):
      // if this order ever resurfaces as a candidate (updated_at
      // churn months later), buildOpsFromRows sees the
      // tombstone and never re-queues it in ANY status — the
      // prune can never resurrect a paid order as open.
      tracking.meta = tracking.meta ?? {};
      const refs = new Set(tracking.meta.paidClientRefs ?? []);
      if (t.clientRef) refs.add(t.clientRef);
      tracking.meta.paidClientRefs = [...refs];
      delete tracking.orders[id];
      ordersPruned++;
    }
  }
  for (const [id, t] of Object.entries(tracking.sessions ?? {})) {
    if (!t || !t.closeLanded || !t.dayChecked) continue;
    if (keepLocalSessionIds.has(`local:${id}`) || keepLocalSessionIds.has(id)) continue;
    const dayMs = Date.parse(t.serverSessionDay ?? "");
    if (Number.isFinite(dayMs) && dayMs < cutoff) {
      delete tracking.sessions[id];
      sessionsPruned++;
    }
  }
  return { ordersPruned, sessionsPruned };
}

export const TRANSIENT_SKIP_REASONS = new Set([
  "branch_unmapped",
  "session_missing",
  "no_session",
  "delivery_no_address",
  "paid_no_payments",
]);

export function bridgeFetchPlan(tracking) {
  const meta = tracking?.meta ?? {};
  const wm = meta.orderWatermark;
  const watermark =
    wm && isUuid(wm.id) && Number.isFinite(Date.parse(wm.updatedAt ?? ""))
      ? { updatedAt: String(wm.updatedAt), id: wm.id }
      : null;
  const pendingOrderIds = [
    ...new Set((meta.pendingOrderIds ?? []).filter(isUuid)),
  ];
  const recheckOrderIds = Object.entries(tracking?.orders ?? {})
    .filter(([, t]) => t && (t.pushedStatus === "open" || t.pushedStatus === "held"))
    .map(([id]) => id)
    .filter(isUuid);
  // Sessions still needing attention: close not landed yet, or
  // a landed day not yet checked against the local day
  // (adopted-session detection). The old condition
  // (!closeLanded || serverSessionDay) kept EVERY landed
  // session in every cycle's fetch forever — measured
  // 180/180 closed+landed sessions refetched per cycle at
  // 6 months of history, growing without bound (Dec 11 2026).
  // buildOpsFromRows stamps dayChecked once the row is seen
  // and the day matches; recordResults clears it on a new day.
  const sessionIds = Object.entries(tracking?.sessions ?? {})
    .filter(([, t]) => t && (!t.closeLanded || (t.serverSessionDay && !t.dayChecked)))
    .map(([id]) => id)
    .filter(isUuid);
  return { watermark, pendingOrderIds, recheckOrderIds, sessionIds };
}

function uuidArraySql(ids) {
  const clean = [...new Set((ids ?? []).filter(isUuid))];
  if (clean.length === 0) return null;
  return `ARRAY[${clean.map((id) => `'${id}'`).join(",")}]::uuid[]`;
}

// (updated_at, id) tuple compare for watermark advancement.
function watermarkAfter(a, b) {
  if (!a) return b;
  if (!b) return a;
  const am = Date.parse(a.updatedAt ?? "");
  const bm = Date.parse(b.updatedAt ?? "");
  if (bm > am) return b;
  if (bm === am && String(b.id) > String(a.id)) return b;
  return a;
}

// Candidates per cycle cap (Dec 11 2026): a first run or a
// long offline gap must not turn one cycle into a full-history
// JSON haul (orders+items+payments for thousands of orders in
// one psql result, then a giant outbox). Oldest first; the
// watermark advances only over what was fetched, so the rest
// lands over the following cycles — bounded work per cycle,
// nothing lost.
export const BRIDGE_CANDIDATE_CAP = 500;

export async function runBridge(cfg, ctx) {
  const tracking = await readTracking(cfg.paths.syncTracking);
  const trackingBefore = JSON.stringify(tracking);
  const plan = bridgeFetchPlan(tracking);
  const whereParts = [];
  if (plan.watermark) {
    whereParts.push(
      `(updated_at, id) > ('${plan.watermark.updatedAt}'::timestamptz, '${plan.watermark.id}'::uuid)`,
    );
  }
  const recheckArr = uuidArraySql([...plan.pendingOrderIds, ...plan.recheckOrderIds]);
  if (recheckArr) whereParts.push(`id = ANY(${recheckArr})`);
  const candidateWhere = whereParts.length ? `WHERE ${whereParts.join(" OR ")}` : "";

  // TWO psql spawns per cycle, not nine (Dec 11 2026): each
  // spawn is a process start + connect + auth on the till PC.
  // Spawn 1: settings + branches + light candidate list.
  // Spawn 2: the candidate detail rows. Every subquery is the
  // exact SELECT the old per-table spawns ran, wrapped in
  // json_build_object.
  const head = (await psqlJson(
    cfg,
    `SELECT json_build_object(
       'settings', (${agg("SELECT rounding_rule, promotions_stacking, business_day_start FROM tenant_settings LIMIT 1")}),
       'branches', (${agg("SELECT id, name FROM branches ORDER BY name")}),
       'light', (${agg(
         `SELECT id, till_session_id, customer_id, discount_reason_id, updated_at
            FROM orders ${candidateWhere}
           ORDER BY updated_at ASC, id ASC
           LIMIT ${BRIDGE_CANDIDATE_CAP}`,
       )})
     )`,
  )) ?? {};
  const settingsRows = head.settings ?? [];
  const branchMap = mapBranches(head.branches ?? [], ctx.targetBranches);
  const lightRows = head.light ?? [];
  const candidateIds = lightRows.map((r) => r.id).filter(isUuid);
  const candidateArr = uuidArraySql(candidateIds);
  const sessionIdSet = new Set(plan.sessionIds);
  for (const r of lightRows) {
    if (isUuid(r.till_session_id)) sessionIdSet.add(r.till_session_id);
  }
  const sessionArr = uuidArraySql([...sessionIdSet]);
  const customerArr = uuidArraySql(lightRows.map((r) => r.customer_id));
  const reasonArr = uuidArraySql(lightRows.map((r) => r.discount_reason_id));
  const part = (arr, inner) => (arr ? `(${agg(inner)})` : `'[]'::json`);
  const detail = (await psqlJson(
    cfg,
    `SELECT json_build_object(
       'orders', ${part(candidateArr,
         `SELECT id, client_ref, branch_id, till_session_id, type, status,
                 table_id, customer_id, guests, order_context,
                 created_at, updated_at, subtotal_paisa,
                 discount_total_paisa, service_total_paisa,
                 tax_total_paisa, grand_total_paisa, round_off_paisa,
                 service_breakdown, service_percent_override,
                 tax_percent_override, delivery_address, delivery_phone,
                 delivery_fee_paisa, delivery_zone_id, discount_name,
                 discount_reason_id, coupon_id, loyalty_points_redeemed
            FROM orders
           WHERE id = ANY(${candidateArr})
           ORDER BY created_at ASC`)},
       'items', ${part(candidateArr,
         `SELECT oi.order_id, oi.item_id, oi.deal_id, oi.variant_id,
                 oi.name_snapshot, oi.variant_name_snapshot, oi.qty,
                 oi.unit_price_paisa, oi.line_discount_paisa,
                 oi.tax_rate_percent, oi.addons, oi.is_voided,
                 mi.category_id AS category_id,
                 mi.sell_by_weight AS sell_by_weight,
                 tp.prices_include_tax AS prices_include_tax
            FROM order_items oi
            LEFT JOIN menu_items mi ON mi.id = oi.item_id
            LEFT JOIN tax_profiles tp ON tp.id = mi.tax_profile_id
           WHERE oi.order_id = ANY(${candidateArr})
           ORDER BY oi.order_id, oi.sort_order, oi.created_at`)},
       'payments', ${part(candidateArr,
         `SELECT order_id, payment_method_id, method_name_snapshot,
                 method_type_snapshot, amount_paisa, tendered_paisa
            FROM order_payments
           WHERE order_id = ANY(${candidateArr})
           ORDER BY order_id, created_at`)},
       'sessions', ${part(sessionArr,
         `SELECT id, branch_id, opening_float_paisa, opened_at, status,
                 client_ref, blind_count_paisa, expected_paisa,
                 closed_at, handover_note
            FROM till_sessions
           WHERE id = ANY(${sessionArr})`)},
       'customers', ${part(customerArr,
         `SELECT id, name, phone FROM customers WHERE id = ANY(${customerArr})`)},
       'reasons', ${part(reasonArr,
         `SELECT id, name FROM discount_reasons WHERE id = ANY(${reasonArr})`)}
     )`,
  )) ?? {};
  const orderRows = detail.orders ?? [];
  const itemRows = detail.items ?? [];
  const paymentRows = detail.payments ?? [];
  const sessionRows = detail.sessions ?? [];
  const customerRows = detail.customers ?? [];
  const reasonRows = detail.reasons ?? [];

  const groupBy = (list, key) => {
    const m = new Map();
    for (const r of list || []) {
      const k = r[key];
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return m;
  };
  const byId = (list) => new Map((list || []).map((r) => [r.id, r]));

  const built = buildOpsFromRows(
    {
      orders: orderRows,
      itemsByOrder: groupBy(itemRows, "order_id"),
      paymentsByOrder: groupBy(paymentRows, "order_id"),
      sessionsById: byId(sessionRows),
      customersById: byId(customerRows),
      reasonsById: byId(reasonRows),
      rounding: settingsRows?.[0]?.rounding_rule ?? "none",
      promotionsStacking: settingsRows?.[0]?.promotions_stacking ?? "highest",
      businessDayStart: settingsRows?.[0]?.business_day_start ?? "00:00",
    },
    {
      branchMap,
      syncUserId: ctx.syncUserId,
      tracking,
      nowIso: new Date().toISOString(),
    },
  );

  // Append to the outbox. Dedup key = clientRef + kind + finalStatus:
  // an identical op queued by an earlier run that never drained must
  // not queue twice, but a pay-after-push follow-up (same clientRef,
  // finalStatus paid) MUST queue alongside the still-queued open op
  // — the server drains them in order (create, then pay leg).
  const outbox = await readOutbox(cfg.paths.outbox);
  const opKey = (op) => `${op?.clientRef}|${op?.kind}|${op?.finalStatus ?? ""}`;
  const queuedKeys = new Set(outbox.ops.map((q) => opKey(q.op)));
  let queued = 0;
  for (const op of built.ops) {
    if (queuedKeys.has(opKey(op))) continue;
    outbox.ops.push({ op, attempts: 0, lastError: null, failed: false });
    queuedKeys.add(opKey(op));
    queued++;
  }
  if (queued > 0) await writeOutbox(cfg.paths.outbox, outbox);

  // Persist tracking entries for everything we built (even ops
  // already queued): pushedStatus/pushedUpdatedAt advance only when
  // the op is (re)queued — recordResults fills server ids later.
  // An op that hard-fails stays failed in the outbox, visible; its
  // tracking entry keeps the clientRef stable for any manual retry.
  for (const [id, entry] of Object.entries(built.trackingPatch.orders)) {
    tracking.orders[id] = { ...tracking.orders[id], ...entry };
  }
  for (const [id, entry] of Object.entries(built.trackingPatch.sessions)) {
    tracking.sessions[id] = { ...tracking.sessions[id], ...entry };
  }
  // Advance the incremental watermark over everything this cycle
  // looked at, and keep transient-skipped orders pending so a
  // later cycle retries them even though their updated_at is now
  // behind the watermark. Immutable skips (voided/coupon/…) drop
  // out — they can never build an op. Pending orders the
  // candidate cap kept out of this cycle stay pending too.
  let watermark = plan.watermark;
  for (const r of lightRows) {
    if (isUuid(r.id) && r.updated_at) {
      watermark = watermarkAfter(watermark, {
        updatedAt: String(r.updated_at),
        id: r.id,
      });
    }
  }
  const fetchedIds = new Set(candidateIds);
  const pendingOrderIds = [
    ...new Set([
      ...plan.pendingOrderIds.filter((id) => !fetchedIds.has(id)),
      ...Object.entries(built.skippedIds ?? {})
        .filter(([reason]) => TRANSIENT_SKIP_REASONS.has(reason))
        .flatMap(([, ids]) => ids)
        .filter(isUuid),
    ]),
  ];
  tracking.meta = {
    ...(tracking.meta ?? {}),
    ...(watermark ? { orderWatermark: watermark } : {}),
    pendingOrderIds,
  };
  // Drop tracking entries that can never be consulted again,
  // keeping anything a queued op still references.
  const keepClientRefs = new Set(outbox.ops.map((q) => q.op?.clientRef));
  const keepLocalSessionIds = new Set(
    outbox.ops.flatMap((q) => [q.op?.tillSessionId, q.op?.sessionId, q.op?.localSessionId]).filter(Boolean),
  );
  const pruned = pruneTracking(tracking, { keepClientRefs, keepLocalSessionIds });
  // Rewrite only when something actually changed — an idle
  // cycle must not churn a multi-MB file (Dec 11 2026).
  if (JSON.stringify(tracking) !== trackingBefore) {
    await writeTracking(cfg.paths.syncTracking, tracking);
  }

  return {
    queued,
    skipped: built.skipped,
    notes: built.notes,
    branchMap,
    pruned,
    fetched: {
      candidates: candidateIds.length,
      orders: orderRows.length,
      items: itemRows.length,
      payments: paymentRows.length,
      sessions: sessionRows.length,
      customers: customerRows.length,
    },
  };
}
