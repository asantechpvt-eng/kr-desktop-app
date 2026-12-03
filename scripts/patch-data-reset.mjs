// Desktop-only Data Reset + Month Closing (owner, Nov 29):
// "ak setting ham ny add krni h data reset krny ki or us m
// options hon kn kn sa data reset krna per day k hisb sy b or
// totall b or category k hisb sy b... or month closing ka hisb b
// ho... phr report b us his hisb sy bny per month k hisb sy".
//
// Adds to the desktop build ONLY (live is never patched):
//   1. POST /api/desktop/data-reset  — preview (dry-run counts)
//      + reset (pg_dump backup FIRST — if the backup fails the
//      reset does not run — then one FK-safe delete transaction
//      + a data_reset_log row). Roles: DATA_RESET_ROLES (owner
//      order, Nov 30 2026 — manager + cashier must also have
//      the order-reset option). A reset additionally needs the
//      typed RESET confirmation + the acting user's OWN PIN
//      (retail pattern); preview needs neither.
//   2. GET/POST /api/desktop/month-closing — month list with
//      summaries (stored for closed months, live-computed for
//      open ones) + close a past month. Roles:
//      MONTH_CLOSING_ROLES (owner order, Nov 30 2026 ~04:48 —
//      "month closing manager k pas b ho cashier k pas b ho" —
//      the manager AND the cashier must also have Month
//      Closing). Closing a month additionally needs the
//      acting user's OWN PIN (mirrors Data Reset: the list is
//      read-only, the close is the write).
//   3. GET/POST /api/desktop/backup — Backup + Import (owner,
//      Nov 29 2026): full pg_dump backups + per-month SQL
//      exports of the transactional rows, a backup list, and
//      restore/import with an automatic safety backup of the
//      current state first. Same DATA_RESET_ROLES gate as the
//      reset (whoever can reset can undo it); a restore also
//      needs the acting user's OWN PIN. Creating a backup is
//      non-destructive and needs no PIN.
//   4. Settings cards DesktopDataResetCard (clarity pass:
//      steps, one-liners, never-deleted safety line, "Orders
//      history only" preset) + DesktopBackupCard +
//      DesktopMonthClosingCard (render nothing in a normal
//      browser — window.__TAURI__ exists only in the shell).
//      The reset + backup cards show for DATA_RESET_ROLES;
//      the month-closing card shows for MONTH_CLOSING_ROLES.
//   5. lib/desktop-data-reset-roles.ts — the shared
//      DATA_RESET_ROLES + MONTH_CLOSING_ROLES constants every
//      gate above uses, so card visibility, preview, reset,
//      backup list, restore, month list and month close can
//      never disagree (retail pattern).
//   6. /data-reset page + sidebar entry (owner order, Nov 30
//      2026): the cashier cannot open full Settings, so the
//      reset + backup + month-closing cards also live on
//      their own page — the /printers pattern. Owner +
//      manager reach the same cards in Settings as before.
//   7. Stock Zero (owner order, Dec 3 2026: "stock 0 krny ka
//      setting reset mn option ho manager k pas owner k pas"):
//      POST /api/desktop/stock-zero (preview + zero) + a
//      DesktopStockZeroCard on Settings and the /data-reset
//      page. Sets EVERY current stock quantity to 0 — the
//      ingredient ledger (Store + every section slice) and
//      every pool balance — by posting one 'adjustment'
//      movement per nonzero slice and one ADJUST pool
//      transaction per nonzero balance, so history and orders
//      stay and every stock screen reads 0. OWNER + MANAGER
//      only (STOCK_ZERO_ROLES — narrower than Data Reset by
//      the owner's word); typed ZERO + own PIN; pg_dump
//      backup first; logged in data_reset_log
//      (categories ['stock_zero']) + audit_log.
//
// Closed-month lock: a day/range reset overlapping a closed
// month is REFUSED; an "Everything" reset wipes everything
// EXCEPT closed months (their data is protected) and says so in
// the preview + result. Master data (recipes, menu, items,
// users, settings, pools structure, customers, tables) is never
// touched by any category. Tables: db-init migration 902.
//
// Must run AFTER scripts/patch-sync-settings.mjs (anchors on
// its DesktopSyncCard lines in settings/page.tsx).
//
// Usage: node scripts/patch-data-reset.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was
// not found exactly once (upstream changed — fail loudly).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const settingsFile = join(posRepo, "apps", "app", "app", "settings", "page.tsx");
const resetRouteFile = join(posRepo, "apps", "app", "app", "api", "desktop", "data-reset", "route.ts");
const monthRouteFile = join(posRepo, "apps", "app", "app", "api", "desktop", "month-closing", "route.ts");
const resetCardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopDataResetCard.tsx");
const monthCardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopMonthClosingCard.tsx");
const backupRouteFile = join(posRepo, "apps", "app", "app", "api", "desktop", "backup", "route.ts");
const backupCardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopBackupCard.tsx");
const rolesLibFile = join(posRepo, "apps", "app", "lib", "desktop-data-reset-roles.ts");
const dataResetPageFile = join(posRepo, "apps", "app", "app", "data-reset", "page.tsx");
const appShellFile = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");
const stockZeroRouteFile = join(posRepo, "apps", "app", "app", "api", "desktop", "stock-zero", "route.ts");
const stockZeroCardFile = join(posRepo, "apps", "app", "app", "settings", "DesktopStockZeroCard.tsx");

const ROLES_LIB = `// Desktop Data Reset roles (owner order, Nov 30 2026: "manager
// k pas or cashier k pas dono pas order reset ka option hona
// chahye" — the manager AND the cashier must also have the
// order-reset option).
//
// ONE shared list for every Data Reset surface — Settings card
// visibility, POST /api/desktop/data-reset (preview + reset),
// GET /api/desktop/backup (list), POST /api/desktop/backup
// (create + restore), and the /data-reset page — so the gates
// can never disagree (the retail pattern).
//
// Month Closing (owner order, Nov 30 2026 ~04:48: "month
// closing manager k pas b ho cashier k pas b ho") has its own
// MONTH_CLOSING_ROLES list below — currently the same four
// roles, kept as a separate constant so the two capabilities
// can diverge later without touching every gate.
//
// "manager" is the KKR manager's actual DB role (Maroof Saab);
// "supervisor" is kept alongside it (the retail manager's DB
// role name) so a supervisor-role user is never locked out.
// The typed RESET confirmation + the acting user's OWN PIN
// (verifyOwnPin) are separate, per-action checks in the routes.
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo). Live never carries this file.

export const DATA_RESET_ROLES = [
  "owner",
  "supervisor",
  "manager",
  "cashier",
] as const;

export const MONTH_CLOSING_ROLES = [
  "owner",
  "supervisor",
  "manager",
  "cashier",
] as const;

// Stock Zero (owner order, Dec 3 2026: "stock 0 krny ka setting
// reset mn option ho manager k pas owner k pas" — the option to
// set stock to zero, with the manager and the owner). OWNER +
// MANAGER only — deliberately narrower than DATA_RESET_ROLES:
// the supervisor and the cashier never see or use it.
export const STOCK_ZERO_ROLES = ["owner", "manager"] as const;
`;

const DATA_RESET_PAGE = `import { redirect } from "next/navigation";
import { requireAdminSession } from "@/lib/guard";
import { sessionRole } from "@/lib/api";
import { DATA_RESET_ROLES } from "@/lib/desktop-data-reset-roles";
import DesktopDataResetCard from "../settings/DesktopDataResetCard";
import DesktopBackupCard from "../settings/DesktopBackupCard";
import DesktopMonthClosingCard from "../settings/DesktopMonthClosingCard";
import DesktopStockZeroCard from "../settings/DesktopStockZeroCard";

export const dynamic = "force-dynamic";

// Desktop-only Data Reset page (owner order, Nov 30 2026): the
// cashier cannot open full Settings, so the Data Reset +
// Backup cards also live here — the /printers pattern (a
// narrow page for a narrow capability, no full Settings
// access). Owner + manager reach the same cards in Settings.
// The cards render nothing outside the desktop shell, and the
// APIs enforce the same role gate. Month Closing joins this
// page too (owner order, Nov 30 2026 ~04:48 — the manager AND
// the cashier must also have Month Closing, and the cashier
// reaches it here; its API enforces MONTH_CLOSING_ROLES).
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo). Live never carries this page.

export default async function DataResetPage() {
  const session = await requireAdminSession();
  const role = await sessionRole(session);
  if (!role || !(DATA_RESET_ROLES as readonly string[]).includes(role)) {
    redirect("/");
  }
  return (
    <main className="w-full space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">
          Data Reset
        </h1>
        <p className="mt-1 text-sm text-muted">
          Delete old history safely — a full backup is always taken first.
        </p>
      </div>
      <DesktopDataResetCard role={role} />
      <DesktopBackupCard role={role} />
      <DesktopMonthClosingCard role={role} />
      <DesktopStockZeroCard role={role} />
    </main>
  );
}
`;

const RESET_ROUTE = `import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { verifyOwnPin } from "@/lib/pin";
import { DATA_RESET_ROLES } from "@/lib/desktop-data-reset-roles";

export const dynamic = "force-dynamic";

// Desktop-only Data Reset (KKR Desktop POS shell; owner, Nov 29).
// POST { action: "preview" | "reset", categories: [...],
//        range: { kind: "day" | "range" | "total", from?, to? },
//        confirm?: "RESET", pin?: string }
//
// Safety contract:
//   * DATA_RESET_ROLES only (owner + supervisor + manager +
//     cashier — owner order, Nov 30 2026), API + UI.
//   * A reset additionally needs the typed RESET confirmation
//     and the acting user's OWN PIN (verifyOwnPin — no other
//     person's PIN verifies). Preview is read-only: no PIN.
//   * A pg_dump backup is taken BEFORE any delete; if the backup
//     fails the reset does NOT run. Last 7 backups are kept in
//     DESKTOP_BACKUP_DIR (shell-provided app-data folder).
//   * Deletes run in ONE transaction, FK-safe order, and are
//     recorded in data_reset_log (+ audit_log).
//   * Closed months are never touched: a day/range reset that
//     overlaps one is refused; an "Everything" reset skips them
//     and reports them as protected.
//   * Master data (recipes, menu, items, users, settings, pool
//     structure, customers, tables, branches) is never deleted
//     by any category — only transactional history goes.
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo). Live never carries this route.

const execFileAsync = promisify(execFile);
const TZ = "Asia/Karachi";
const BACKUP_PREFIX = "kkr-desktop-reset-";
const KEEP_BACKUPS = 7;
const DATE_RE = /^\\d{4}-\\d{2}-\\d{2}$/;

type CategoryKey = "orders" | "stock" | "demands" | "attendance" | "money";
const ALL_CATEGORIES: CategoryKey[] = [
  "orders",
  "stock",
  "demands",
  "attendance",
  "money",
];

type RangeKind = "day" | "range" | "total";
interface ResetRange {
  kind: RangeKind;
  from: string | null;
  to: string | null;
}

interface TableSpec {
  table: string;
  dateExpr: string;
}
const KARACHI = (col: string) => "(" + col + " AT TIME ZONE '" + TZ + "')::date";

// Transactional tables per category, with the date each row is
// booked to (trading_day / work_date / expense_date where the
// table has one, else the Karachi calendar date of created_at).
// Order children (items, payments, KOTs, voids, ...) cascade
// from orders; demand lines cascade from stock_demands.
const CATEGORY_TABLES: Record<CategoryKey, TableSpec[]> = {
  orders: [
    { table: "orders", dateExpr: "trading_day" },
    { table: "order_counters", dateExpr: "trading_day" },
    { table: "token_counters", dateExpr: "trading_day" },
  ],
  stock: [
    { table: "stock_movements", dateExpr: KARACHI("created_at") },
    { table: "pool_transactions", dateExpr: KARACHI("created_at") },
  ],
  demands: [{ table: "stock_demands", dateExpr: KARACHI("created_at") }],
  attendance: [
    { table: "attendance_records", dateExpr: "work_date" },
    { table: "attendance_punches", dateExpr: "work_date" },
  ],
  money: [
    { table: "till_expenses", dateExpr: KARACHI("created_at") },
    { table: "till_receipts", dateExpr: KARACHI("created_at") },
    { table: "expenses", dateExpr: "expense_date" },
    { table: "khata_entries", dateExpr: KARACHI("created_at") },
    { table: "rider_payments", dateExpr: "trading_day" },
    { table: "rider_settlements", dateExpr: "trading_day" },
    { table: "till_sessions", dateExpr: KARACHI("opened_at") },
  ],
};

// A till session may only be deleted once nothing references it
// (orders / khata / rider payments / expenses are NO ACTION
// FKs). Sessions still referenced by out-of-range rows stay.
const SESSION_GUARD =
  "NOT EXISTS (SELECT 1 FROM orders o WHERE o.till_session_id = till_sessions.id) AND " +
  "NOT EXISTS (SELECT 1 FROM khata_entries k WHERE k.till_session_id = till_sessions.id) AND " +
  "NOT EXISTS (SELECT 1 FROM rider_payments r WHERE r.till_session_id = till_sessions.id) AND " +
  "NOT EXISTS (SELECT 1 FROM expenses e WHERE e.till_session_id = till_sessions.id)";

function datePredicate(
  expr: string,
  range: ResetRange,
  closedMonths: string[],
): { sql: string; params: unknown[] } {
  if (range.kind === "day") {
    return { sql: expr + " = $1::date", params: [range.from] };
  }
  if (range.kind === "range") {
    return {
      sql: expr + " >= $1::date AND " + expr + " <= $2::date",
      params: [range.from, range.to],
    };
  }
  if (closedMonths.length > 0) {
    return {
      sql: "to_char(" + expr + ", 'YYYY-MM') <> ALL($1::text[])",
      params: [closedMonths],
    };
  }
  return { sql: "TRUE", params: [] };
}

function monthBounds(month: string): { start: string; end: string } {
  const parts = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(parts[0], parts[1], 0)).getUTCDate();
  return {
    start: month + "-01",
    end: month + "-" + String(lastDay).padStart(2, "0"),
  };
}

function overlappingClosedMonth(
  range: ResetRange,
  closedMonths: string[],
): string | null {
  if (range.kind === "total" || !range.from || !range.to) return null;
  for (const month of closedMonths) {
    const b = monthBounds(month);
    if (range.from <= b.end && range.to >= b.start) return month;
  }
  return null;
}

function parseBody(body: Record<string, unknown>):
  | {
      action: "preview" | "reset";
      categories: CategoryKey[];
      range: ResetRange;
      pin: string | null;
    }
  | { error: string } {
  const action = body.action;
  if (action !== "preview" && action !== "reset") {
    return { error: "action must be preview or reset" };
  }
  // A reset needs the typed RESET confirmation + a PIN (shape
  // only here — the PIN itself is verified against the acting
  // user's own pin_hash in the handler). Preview needs neither.
  let pin: string | null = null;
  if (action === "reset") {
    if (body.confirm !== "RESET") {
      return { error: "Type RESET to confirm the data reset" };
    }
    if (typeof body.pin !== "string" || !/^\\d{4,6}$/.test(body.pin)) {
      return { error: "Enter your PIN to confirm the data reset" };
    }
    pin = body.pin;
  }
  const rawCats = body.categories;
  if (!Array.isArray(rawCats) || rawCats.length === 0) {
    return { error: "Choose at least one category" };
  }
  const categories: CategoryKey[] = [];
  for (const c of rawCats) {
    if (c === "all") {
      for (const k of ALL_CATEGORIES) {
        if (!categories.includes(k)) categories.push(k);
      }
    } else if (
      typeof c === "string" &&
      (ALL_CATEGORIES as string[]).includes(c)
    ) {
      if (!categories.includes(c as CategoryKey)) {
        categories.push(c as CategoryKey);
      }
    } else {
      return { error: "Unknown category: " + String(c) };
    }
  }
  const rawRange = body.range as Record<string, unknown> | undefined;
  if (!rawRange || typeof rawRange !== "object") {
    return { error: "range is required" };
  }
  const kind = rawRange.kind;
  if (kind !== "day" && kind !== "range" && kind !== "total") {
    return { error: "range.kind must be day, range or total" };
  }
  const from = typeof rawRange.from === "string" ? rawRange.from : null;
  const to = typeof rawRange.to === "string" ? rawRange.to : null;
  if (kind === "day") {
    if (!from || !DATE_RE.test(from)) {
      return { error: "Pick the day to reset" };
    }
    return { action, categories, range: { kind, from, to: from }, pin };
  }
  if (kind === "range") {
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) {
      return { error: "Pick both dates" };
    }
    if (from > to) return { error: "From date is after To date" };
    return { action, categories, range: { kind, from, to }, pin };
  }
  return { action, categories, range: { kind, from: null, to: null }, pin };
}

function resolvePgDump(): string {
  const exe = process.platform === "win32" ? "pg_dump.exe" : "pg_dump";
  const candidates: string[] = [];
  if (process.env.DESKTOP_PG_BIN) {
    candidates.push(path.join(process.env.DESKTOP_PG_BIN, exe));
  }
  // Standalone layout: cwd = resources/pos-server/apps/app, the
  // bundled Postgres sits at resources/postgres/bin.
  candidates.push(
    path.join(process.cwd(), "..", "..", "..", "postgres", "bin", exe),
  );
  candidates.push(exe);
  for (const c of candidates) {
    if (c === exe || existsSync(c)) return c;
  }
  return exe;
}

async function runBackup(): Promise<string> {
  const dir =
    process.env.DESKTOP_BACKUP_DIR || path.join(process.cwd(), "backups");
  await mkdir(dir, { recursive: true });
  // Millisecond stamp: two resets in the same second must not
  // overwrite each other's backup (the second backup is taken
  // AFTER the first delete — overwriting would lose the
  // pre-delete state).
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
  const file = path.join(dir, BACKUP_PREFIX + stamp + ".dump");
  const rawUrl = process.env.DATABASE_URL || process.env.DATABASE_URL_APP;
  if (!rawUrl) throw new Error("database URL is not configured");
  const url = new URL(rawUrl);
  await execFileAsync(
    resolvePgDump(),
    [
      "-h",
      url.hostname,
      "-p",
      url.port || "5432",
      "-U",
      decodeURIComponent(url.username),
      "-d",
      url.pathname.replace(/^\\//, ""),
      "-F",
      "c",
      "-f",
      file,
    ],
    {
      env: {
        ...process.env,
        PGPASSWORD: decodeURIComponent(url.password),
      },
      timeout: 180_000,
    },
  );
  const st = await stat(file);
  if (!st.size) throw new Error("backup file came out empty");
  // Keep the last KEEP_BACKUPS reset backups.
  const files = (await readdir(dir))
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith(".dump"))
    .sort();
  const excess = files.slice(0, Math.max(0, files.length - KEEP_BACKUPS));
  for (const f of excess) {
    await rm(path.join(dir, f), { force: true });
  }
  return path.basename(file);
}

type Client = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
};

async function closedMonthsOf(client: Client): Promise<string[]> {
  const res = await client.query(
    "SELECT month FROM month_closings ORDER BY month",
  );
  return res.rows.map((r) => String(r.month));
}

async function countTable(
  client: Client,
  spec: TableSpec,
  range: ResetRange,
  closedMonths: string[],
): Promise<number> {
  const p = datePredicate(spec.dateExpr, range, closedMonths);
  let sql = "SELECT count(*)::int AS n FROM " + spec.table + " WHERE " + p.sql;
  if (spec.table === "till_sessions") sql += " AND " + SESSION_GUARD;
  const res = await client.query(sql, p.params);
  return Number(res.rows[0]?.n ?? 0);
}

async function previewCounts(
  client: Client,
  categories: CategoryKey[],
  range: ResetRange,
  closedMonths: string[],
): Promise<{ counts: Record<string, number>; totalRows: number }> {
  const counts: Record<string, number> = {};
  for (const cat of categories) {
    for (const spec of CATEGORY_TABLES[cat]) {
      counts[spec.table] = await countTable(client, spec, range, closedMonths);
    }
  }
  if (categories.includes("orders")) {
    // Children cascade from orders — show their size too so the
    // owner sees the full blast radius before confirming.
    const p = datePredicate("o.trading_day", range, closedMonths);
    for (const child of ["order_items", "order_payments"]) {
      const res = await client.query(
        "SELECT count(*)::int AS n FROM " +
          child +
          " c JOIN orders o ON o.id = c.order_id WHERE " +
          p.sql,
        p.params,
      );
      counts[child] = Number(res.rows[0]?.n ?? 0);
    }
  }
  const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
  return { counts, totalRows };
}

async function deleteTable(
  client: Client,
  spec: TableSpec,
  range: ResetRange,
  closedMonths: string[],
  counts: Record<string, number>,
): Promise<void> {
  const p = datePredicate(spec.dateExpr, range, closedMonths);
  let sql = "DELETE FROM " + spec.table + " WHERE " + p.sql;
  if (spec.table === "till_sessions") sql += " AND " + SESSION_GUARD;
  const res = await client.query(sql, p.params);
  counts[spec.table] = res.rowCount ?? 0;
}

async function runDeletes(
  client: Client,
  categories: CategoryKey[],
  range: ResetRange,
  closedMonths: string[],
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const spec = (cat: CategoryKey, table: string): TableSpec =>
    CATEGORY_TABLES[cat].find((s) => s.table === table) as TableSpec;

  if (categories.includes("money")) {
    // Correction chains (till_expenses.corrects_id -> itself) are
    // NO ACTION: clear pointers at rows about to be deleted so
    // the delete cannot trip on its own corrections.
    for (const t of ["till_expenses", "till_receipts"]) {
      const s = spec("money", t);
      const p = datePredicate(s.dateExpr, range, closedMonths);
      await client.query(
        "UPDATE " +
          t +
          " SET corrects_id = NULL WHERE corrects_id IN (SELECT id FROM " +
          t +
          " WHERE " +
          p.sql +
          ")",
        p.params,
      );
    }
    // Recurring-expense drafts point at expenses (NO ACTION).
    const ep = datePredicate("expense_date", range, closedMonths);
    const drafts = await client.query(
      "DELETE FROM expense_recurring_drafts WHERE expense_id IN (SELECT id FROM expenses WHERE " +
        ep.sql +
        ")",
      ep.params,
    );
    counts["expense_recurring_drafts"] = drafts.rowCount ?? 0;
    await deleteTable(client, spec("money", "till_expenses"), range, closedMonths, counts);
    await deleteTable(client, spec("money", "till_receipts"), range, closedMonths, counts);
    await deleteTable(client, spec("money", "khata_entries"), range, closedMonths, counts);
    await deleteTable(client, spec("money", "rider_payments"), range, closedMonths, counts);
    await deleteTable(client, spec("money", "rider_settlements"), range, closedMonths, counts);
    await deleteTable(client, spec("money", "expenses"), range, closedMonths, counts);
  }
  if (categories.includes("orders")) {
    await deleteTable(client, spec("orders", "orders"), range, closedMonths, counts);
    await deleteTable(client, spec("orders", "order_counters"), range, closedMonths, counts);
    await deleteTable(client, spec("orders", "token_counters"), range, closedMonths, counts);
  }
  if (categories.includes("stock")) {
    await deleteTable(client, spec("stock", "stock_movements"), range, closedMonths, counts);
    await deleteTable(client, spec("stock", "pool_transactions"), range, closedMonths, counts);
  }
  if (categories.includes("demands")) {
    await deleteTable(client, spec("demands", "stock_demands"), range, closedMonths, counts);
  }
  if (categories.includes("attendance")) {
    await deleteTable(client, spec("attendance", "attendance_records"), range, closedMonths, counts);
    await deleteTable(client, spec("attendance", "attendance_punches"), range, closedMonths, counts);
  }
  if (categories.includes("money")) {
    // Sessions last, and only once nothing references them.
    await deleteTable(client, spec("money", "till_sessions"), range, closedMonths, counts);
  }
  return counts;
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, [...DATA_RESET_ROLES]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { action, categories, range, pin } = parsed;

  // A reset needs the acting user's OWN PIN (owner order,
  // Nov 30 2026 — retail pattern). Checked before anything
  // else runs; a wrong PIN changes nothing.
  if (action === "reset") {
    const approver = await withTenant(session.tenantId, (client) =>
      verifyOwnPin(client, session.userId, pin as string),
    );
    if (!approver) {
      return NextResponse.json({ error: "Incorrect PIN" }, { status: 401 });
    }
  }

  const closedMonths = await withTenant(session.tenantId, (client) =>
    closedMonthsOf(client as unknown as Client),
  );
  const overlap = overlappingClosedMonth(range, closedMonths);
  if (overlap) {
    return NextResponse.json(
      {
        error:
          "Month " +
          overlap +
          " is closed — its data cannot be reset. Pick dates outside closed months.",
        code: "MONTH_CLOSED",
        month: overlap,
      },
      { status: 409 },
    );
  }

  if (action === "preview") {
    const out = await withTenant(session.tenantId, (client) =>
      previewCounts(
        client as unknown as Client,
        categories,
        range,
        closedMonths,
      ),
    );
    return NextResponse.json({
      ok: true,
      counts: out.counts,
      totalRows: out.totalRows,
      protectedMonths: range.kind === "total" ? closedMonths : [],
    });
  }

  // Reset: backup FIRST. If the backup fails, nothing is deleted.
  let backupFile: string;
  try {
    backupFile = await runBackup();
  } catch (e) {
    return NextResponse.json(
      {
        error:
          "Backup failed, so the reset was NOT run: " +
          (e instanceof Error ? e.message : String(e)),
        code: "BACKUP_FAILED",
      },
      { status: 500 },
    );
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const c = client as unknown as Client;
    const deleted = await runDeletes(c, categories, range, closedMonths);
    const nameRes = await c.query(
      "SELECT full_name FROM users WHERE id = $1",
      [session.userId],
    );
    const actorName =
      nameRes.rows[0]?.full_name != null
        ? String(nameRes.rows[0].full_name)
        : null;
    await c.query(
      "INSERT INTO data_reset_log (tenant_id, actor_user_id, actor_name, categories, range_kind, range_from, range_to, deleted_counts, backup_file, protected_months) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [
        session.tenantId,
        session.userId,
        actorName,
        categories,
        range.kind,
        range.from,
        range.to,
        JSON.stringify(deleted),
        backupFile,
        range.kind === "total" ? closedMonths : [],
      ],
    );
    await audit(client, session, "desktop.data_reset", "tenant", session.tenantId, {
      categories,
      range,
      deleted,
      backupFile,
      protectedMonths: range.kind === "total" ? closedMonths : [],
    });
    return deleted;
  });

  return NextResponse.json({
    ok: true,
    deleted: result,
    backupFile,
    protectedMonths: range.kind === "total" ? closedMonths : [],
  });
}
`;

const STOCK_ZERO_ROUTE = `import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { verifyOwnPin } from "@/lib/pin";
import { checkLowStockAfterChange } from "@/lib/low-stock-notify";
import { STOCK_ZERO_ROLES } from "@/lib/desktop-data-reset-roles";

export const dynamic = "force-dynamic";

// Desktop-only Stock Zero (owner order, Dec 3 2026: "stock 0
// krny ka setting reset mn option ho manager k pas owner k
// pas"). POST { action: "preview" | "zero", confirm?: "ZERO",
// pin?: string }
//
// Sets EVERY current stock quantity to 0 — the ingredient
// ledger (the Store slice AND every section slice) and every
// pool balance — WITHOUT deleting history: one 'adjustment'
// movement per nonzero ledger slice and one ADJUST pool
// transaction per nonzero balance, all in one transaction.
// Current stock is SUM(qty_delta) per branch + ingredient +
// section (008), so after the adjustments every stock screen
// (till, sections, reports) reads 0; pool_balances are set to
// 0 with their audit rows, so the pool <-> ingredient pair
// still agrees (both sides land on 0). Order/sales data is
// never touched.
//
// Safety contract (mirrors Data Reset):
//   * STOCK_ZERO_ROLES only (owner + manager — narrower than
//     Data Reset by the owner's word), API + UI.
//   * "zero" needs the typed ZERO confirmation and the acting
//     user's OWN PIN (verifyOwnPin). Preview needs neither.
//   * A pg_dump backup is taken BEFORE anything is written;
//     if the backup fails, nothing runs. Last 7 kept.
//   * Recorded in data_reset_log (categories ['stock_zero'])
//     + audit_log. The zeroing is verified inside the same
//     transaction — if any balance survives, everything rolls
//     back.
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo). Live never carries this route.

const execFileAsync = promisify(execFile);
const BACKUP_PREFIX = "kkr-desktop-stockzero-";
const KEEP_BACKUPS = 7;
const ZERO_NOTE = "Stock Zero — all stock set to 0 (Data Reset)";

function resolvePgDump(): string {
  const exe = process.platform === "win32" ? "pg_dump.exe" : "pg_dump";
  const candidates: string[] = [];
  if (process.env.DESKTOP_PG_BIN) {
    candidates.push(path.join(process.env.DESKTOP_PG_BIN, exe));
  }
  candidates.push(
    path.join(process.cwd(), "..", "..", "..", "postgres", "bin", exe),
  );
  candidates.push(exe);
  for (const c of candidates) {
    if (c === exe || existsSync(c)) return c;
  }
  return exe;
}

async function runBackup(): Promise<string> {
  const dir =
    process.env.DESKTOP_BACKUP_DIR || path.join(process.cwd(), "backups");
  await mkdir(dir, { recursive: true });
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
  const file = path.join(dir, BACKUP_PREFIX + stamp + ".dump");
  const rawUrl = process.env.DATABASE_URL || process.env.DATABASE_URL_APP;
  if (!rawUrl) throw new Error("database URL is not configured");
  const url = new URL(rawUrl);
  await execFileAsync(
    resolvePgDump(),
    [
      "-h",
      url.hostname,
      "-p",
      url.port || "5432",
      "-U",
      decodeURIComponent(url.username),
      "-d",
      url.pathname.replace(/^\\//, ""),
      "-F",
      "c",
      "-f",
      file,
    ],
    {
      env: {
        ...process.env,
        PGPASSWORD: decodeURIComponent(url.password),
      },
      timeout: 180_000,
    },
  );
  const st = await stat(file);
  if (!st.size) throw new Error("backup file came out empty");
  const files = (await readdir(dir))
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith(".dump"))
    .sort();
  const excess = files.slice(0, Math.max(0, files.length - KEEP_BACKUPS));
  for (const f of excess) {
    await rm(path.join(dir, f), { force: true });
  }
  return path.basename(file);
}

type Client = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
};

// One nonzero ledger slice: a (branch, ingredient, section)
// balance. The Store is the section_id IS NULL slice.
const SLICE_SQL =
  "SELECT branch_id, ingredient_id, section_id, SUM(qty_delta) AS bal " +
  "FROM stock_movements GROUP BY branch_id, ingredient_id, section_id " +
  "HAVING SUM(qty_delta) <> 0";

interface StockPreview {
  ingredientSlices: number;
  ingredients: number;
  ingredientTotals: { unit: string; total: string }[];
  poolItems: number;
  pools: number;
  poolTotals: { unit: string; total: string }[];
}

async function previewStock(client: Client): Promise<StockPreview> {
  const slices = await client.query(
    "SELECT count(*)::int AS slices, " +
      "count(DISTINCT ingredient_id)::int AS ingredients FROM (" +
      SLICE_SQL +
      ") s",
  );
  const ingTotals = await client.query(
    "SELECT CASE WHEN i.unit IN ('g','kg') THEN 'g' " +
      "WHEN i.unit IN ('ml','l') THEN 'ml' ELSE 'pcs' END AS unit, " +
      "SUM(s.bal)::text AS total FROM (" +
      SLICE_SQL +
      ") s JOIN ingredients i ON i.id = s.ingredient_id GROUP BY 1 ORDER BY 1",
  );
  const pools = await client.query(
    "SELECT count(*)::int AS items, count(DISTINCT pool_id)::int AS pools " +
      "FROM pool_balances WHERE quantity <> 0",
  );
  const poolTotals = await client.query(
    "SELECT p.unit AS unit, SUM(b.quantity)::text AS total " +
      "FROM pool_balances b JOIN stock_pools p ON p.id = b.pool_id " +
      "WHERE b.quantity <> 0 GROUP BY 1 ORDER BY 1",
  );
  return {
    ingredientSlices: Number(slices.rows[0]?.slices ?? 0),
    ingredients: Number(slices.rows[0]?.ingredients ?? 0),
    ingredientTotals: ingTotals.rows.map((r) => ({
      unit: String(r.unit ?? ""),
      total: String(r.total ?? "0"),
    })),
    poolItems: Number(pools.rows[0]?.items ?? 0),
    pools: Number(pools.rows[0]?.pools ?? 0),
    poolTotals: poolTotals.rows.map((r) => ({
      unit: String(r.unit ?? ""),
      total: String(r.total ?? "0"),
    })),
  };
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, [...STOCK_ZERO_ROLES]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const action = body.action;
  if (action !== "preview" && action !== "zero") {
    return badRequest("action must be preview or zero");
  }
  let pin: string | null = null;
  if (action === "zero") {
    if (body.confirm !== "ZERO") {
      return badRequest("Type ZERO to confirm");
    }
    if (typeof body.pin !== "string" || !/^\\d{4,6}$/.test(body.pin)) {
      return badRequest("Enter your PIN to confirm");
    }
    pin = body.pin;
  }

  // "zero" needs the acting user's OWN PIN (mirrors Data
  // Reset). Checked before anything else runs.
  if (action === "zero") {
    const approver = await withTenant(session.tenantId, (client) =>
      verifyOwnPin(client, session.userId, pin as string),
    );
    if (!approver) {
      return NextResponse.json({ error: "Incorrect PIN" }, { status: 401 });
    }
  }

  if (action === "preview") {
    const preview = await withTenant(session.tenantId, (client) =>
      previewStock(client as unknown as Client),
    );
    return NextResponse.json({ ok: true, ...preview });
  }

  // Zero: backup FIRST. If the backup fails, nothing is written.
  let backupFile: string;
  try {
    backupFile = await runBackup();
  } catch (e) {
    return NextResponse.json(
      {
        error:
          "Backup failed, so Stock Zero was NOT run: " +
          (e instanceof Error ? e.message : String(e)),
        code: "BACKUP_FAILED",
      },
      { status: 500 },
    );
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const c = client as unknown as Client;
    const before = await previewStock(c);
    const idsRes = await c.query(
      "SELECT DISTINCT ingredient_id FROM (" + SLICE_SQL + ") s",
    );
    const ingredientIds = idsRes.rows.map((r) => String(r.ingredient_id));

    // Ingredient ledger: one 'adjustment' movement per nonzero
    // slice, valued at the ingredient's standing milli rate —
    // the same single rounding recordManualMovement makes
    // (movementValueMilliPaisa: sign * round(|qty| * milli /
    // 1000)). Computed in SQL so the numeric sums stay exact.
    const mov = await c.query(
      "INSERT INTO stock_movements " +
        "(tenant_id, branch_id, ingredient_id, kind, qty_delta, " +
        "unit_cost_paisa, value_paisa, note, created_by, section_id) " +
        "SELECT $1, s.branch_id, s.ingredient_id, 'adjustment', -s.bal, " +
        "i.cost_per_unit_paisa, " +
        "(CASE WHEN s.bal > 0 THEN -1 ELSE 1 END) * " +
        "ROUND(ABS(s.bal) * i.cost_rate_milli_paisa / 1000)::int, " +
        "$2, $3, s.section_id " +
        "FROM (" + SLICE_SQL + ") s " +
        "JOIN ingredients i ON i.id = s.ingredient_id",
      [session.tenantId, ZERO_NOTE, session.userId],
    );
    // Pools: one ADJUST audit row per nonzero balance (stock
    // leaves to ADJUST, or comes back from STORE when the
    // balance was negative), then the balance itself to 0 —
    // avg_rate kept, exactly like applyDeduct.
    const poolTx = await c.query(
      "INSERT INTO pool_transactions " +
        "(tenant_id, pool_id, item_id, type, quantity, rate, total_value, " +
        "from_location, to_location, by_user, notes) " +
        "SELECT tenant_id, pool_id, item_id, 'ADJUST', ABS(quantity), " +
        "avg_rate, ROUND(ABS(quantity) * avg_rate, 2), " +
        "CASE WHEN quantity > 0 THEN 'POOL' ELSE 'STORE' END, " +
        "CASE WHEN quantity > 0 THEN 'ADJUST' ELSE 'POOL' END, " +
        "$1, $2 FROM pool_balances WHERE quantity <> 0",
      [session.userId, ZERO_NOTE],
    );
    await c.query(
      "UPDATE pool_balances SET quantity = 0, total_value = 0, " +
        "updated_at = now() WHERE quantity <> 0",
    );

    // Verify inside the same transaction: nothing may survive.
    const leftSlices = await c.query(
      "SELECT count(*)::int AS n FROM (" + SLICE_SQL + ") s",
    );
    const leftPools = await c.query(
      "SELECT count(*)::int AS n FROM pool_balances WHERE quantity <> 0",
    );
    if (
      Number(leftSlices.rows[0]?.n ?? 0) !== 0 ||
      Number(leftPools.rows[0]?.n ?? 0) !== 0
    ) {
      throw new Error("Stock Zero verification failed — rolled back");
    }

    // Keep the low-stock alerts honest after the change (the
    // same hook every manual movement runs; savepoint-guarded
    // inside, it can never fail the write).
    if (ingredientIds.length > 0) {
      await checkLowStockAfterChange(client, session.tenantId, ingredientIds);
    }

    const nameRes = await c.query(
      "SELECT full_name FROM users WHERE id = $1",
      [session.userId],
    );
    const actorName =
      nameRes.rows[0]?.full_name != null
        ? String(nameRes.rows[0].full_name)
        : null;
    const zeroed = {
      ingredient_slices_zeroed: before.ingredientSlices,
      ingredients_zeroed: before.ingredients,
      stock_movements_written: mov.rowCount ?? 0,
      pool_items_zeroed: before.poolItems,
      pools_zeroed: before.pools,
      pool_transactions_written: poolTx.rowCount ?? 0,
    };
    await c.query(
      "INSERT INTO data_reset_log (tenant_id, actor_user_id, actor_name, categories, range_kind, range_from, range_to, deleted_counts, backup_file, protected_months) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [
        session.tenantId,
        session.userId,
        actorName,
        ["stock_zero"],
        "total",
        null,
        null,
        JSON.stringify(zeroed),
        backupFile,
        [],
      ],
    );
    await audit(client, session, "desktop.stock_zero", "tenant", session.tenantId, {
      ...zeroed,
      backupFile,
    });
    return zeroed;
  });

  return NextResponse.json({ ok: true, zeroed: result, backupFile });
}
`;

const MONTH_ROUTE = `import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { verifyOwnPin } from "@/lib/pin";
import { MONTH_CLOSING_ROLES } from "@/lib/desktop-data-reset-roles";

export const dynamic = "force-dynamic";

// Desktop-only Month Closing (KKR Desktop POS shell; owner,
// Nov 29): reports per month + a month lock that Data Reset
// must respect. GET lists every month that has data (newest
// first) with its summary — closed months show the summary
// frozen at close time, open months show live numbers. POST
// { month: "YYYY-MM", pin } closes a past month.
// MONTH_CLOSING_ROLES only (owner + supervisor + manager +
// cashier — owner order, Nov 30 2026 ~04:48); closing a month
// additionally needs the acting user's OWN PIN (verifyOwnPin
// — no other person's PIN verifies), mirroring Data Reset
// (the list is read-only and needs no PIN). Injected at build
// time by scripts/patch-data-reset.mjs (kr-desktop-app repo).
// Live never carries this route.

const TZ = "Asia/Karachi";
const MONTH_RE = /^\\d{4}-\\d{2}$/;

type Client = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
};

function monthRange(month: string): { start: string; end: string } {
  const parts = month.split("-").map(Number);
  const end = new Date(Date.UTC(parts[0], parts[1], 1))
    .toISOString()
    .slice(0, 10);
  return { start: month + "-01", end };
}

function currentKarachiMonth(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ }).slice(0, 7);
}

const KARACHI_DATE = (col: string) => "(" + col + " AT TIME ZONE '" + TZ + "')::date";
const KHATA_SIGNED =
  "CASE WHEN kind = 'due' THEN amount_paisa ELSE -amount_paisa END";

async function computeMonthSummary(
  client: Client,
  month: string,
): Promise<Record<string, unknown>> {
  const { start, end } = monthRange(month);
  const one = async (
    sql: string,
    params: unknown[],
  ): Promise<Record<string, unknown>> => {
    const res = await client.query(sql, params);
    return res.rows[0] ?? {};
  };

  const orders = await one(
    "SELECT count(*)::int AS orders_count, " +
      "count(*) FILTER (WHERE status = 'paid')::int AS paid_orders_count, " +
      "count(*) FILTER (WHERE status = 'voided')::int AS voided_orders_count, " +
      "COALESCE(sum(grand_total_paisa) FILTER (WHERE status = 'paid'), 0)::int AS sales_total_paisa " +
      "FROM orders WHERE trading_day >= $1::date AND trading_day < $2::date",
    [start, end],
  );

  const payRes = await client.query(
    "SELECT p.method_name_snapshot AS method, " +
      "COALESCE(sum(p.amount_paisa), 0)::int AS amount_paisa, " +
      "count(*)::int AS payments " +
      "FROM order_payments p JOIN orders o ON o.id = p.order_id " +
      "WHERE o.trading_day >= $1::date AND o.trading_day < $2::date " +
      "GROUP BY 1 ORDER BY 2 DESC",
    [start, end],
  );
  const paymentsByMethod = payRes.rows.map((r) => ({
    method: String(r.method ?? ""),
    amount_paisa: Number(r.amount_paisa ?? 0),
    payments: Number(r.payments ?? 0),
  }));

  const expenses = await one(
    "SELECT count(*)::int AS expenses_count, " +
      "COALESCE(sum(amount_paisa), 0)::int AS expenses_total_paisa " +
      "FROM expenses WHERE expense_date >= $1::date AND expense_date < $2::date " +
      "AND status = 'active'",
    [start, end],
  );

  const tillExpenses = await one(
    "SELECT count(*)::int AS till_expenses_count, " +
      "COALESCE(sum(amount_paisa), 0)::int AS till_expenses_total_paisa " +
      "FROM till_expenses WHERE " +
      KARACHI_DATE("created_at") +
      " >= $1::date AND " +
      KARACHI_DATE("created_at") +
      " < $2::date AND status <> 'corrected'",
    [start, end],
  );

  const tillReceipts = await one(
    "SELECT count(*)::int AS till_receipts_count, " +
      "COALESCE(sum(amount_paisa), 0)::int AS till_receipts_total_paisa " +
      "FROM till_receipts WHERE " +
      KARACHI_DATE("created_at") +
      " >= $1::date AND " +
      KARACHI_DATE("created_at") +
      " < $2::date AND status <> 'corrected'",
    [start, end],
  );

  const movements = await one(
    "SELECT count(*)::int AS stock_movements_count FROM stock_movements WHERE " +
      KARACHI_DATE("created_at") +
      " >= $1::date AND " +
      KARACHI_DATE("created_at") +
      " < $2::date",
    [start, end],
  );

  const poolRes = await client.query(
    "SELECT pt.pool_id, sp.name AS pool_name, sp.unit AS pool_unit, " +
      "COALESCE(sum(pt.quantity) FILTER (WHERE pt.type = 'ADD'), 0) AS added, " +
      "COALESCE(sum(pt.quantity) FILTER (WHERE pt.type = 'ISSUE'), 0) AS issued, " +
      "COALESCE(sum(pt.quantity) FILTER (WHERE pt.type = 'WASTAGE'), 0) AS wastage, " +
      "count(*)::int AS transactions " +
      "FROM pool_transactions pt LEFT JOIN stock_pools sp ON sp.id = pt.pool_id " +
      "WHERE " +
      KARACHI_DATE("pt.created_at") +
      " >= $1::date AND " +
      KARACHI_DATE("pt.created_at") +
      " < $2::date GROUP BY 1, 2, 3 ORDER BY 2",
    [start, end],
  );
  const pools = poolRes.rows.map((r) => {
    const added = Number(r.added ?? 0);
    const issued = Number(r.issued ?? 0);
    const wastage = Number(r.wastage ?? 0);
    return {
      pool_id: String(r.pool_id ?? ""),
      pool_name: String(r.pool_name ?? ""),
      pool_unit: String(r.pool_unit ?? ""),
      added,
      issued,
      wastage,
      net: added - issued - wastage,
      transactions: Number(r.transactions ?? 0),
    };
  });

  const khataOpening = await one(
    "SELECT COALESCE(sum(" +
      KHATA_SIGNED +
      "), 0)::int AS balance FROM khata_entries WHERE " +
      KARACHI_DATE("created_at") +
      " < $1::date",
    [start],
  );
  const khataMonth = await one(
    "SELECT COALESCE(sum(" +
      KHATA_SIGNED +
      "), 0)::int AS net, count(*)::int AS entries FROM khata_entries WHERE " +
      KARACHI_DATE("created_at") +
      " >= $1::date AND " +
      KARACHI_DATE("created_at") +
      " < $2::date",
    [start, end],
  );
  const opening = Number(khataOpening.balance ?? 0);
  const net = Number(khataMonth.net ?? 0);

  const sessions = await one(
    "SELECT count(*)::int AS sessions_count FROM till_sessions WHERE " +
      KARACHI_DATE("opened_at") +
      " >= $1::date AND " +
      KARACHI_DATE("opened_at") +
      " < $2::date",
    [start, end],
  );

  return {
    month,
    orders_count: Number(orders.orders_count ?? 0),
    paid_orders_count: Number(orders.paid_orders_count ?? 0),
    voided_orders_count: Number(orders.voided_orders_count ?? 0),
    sales_total_paisa: Number(orders.sales_total_paisa ?? 0),
    payments_by_method: paymentsByMethod,
    expenses_count: Number(expenses.expenses_count ?? 0),
    expenses_total_paisa: Number(expenses.expenses_total_paisa ?? 0),
    till_expenses_count: Number(tillExpenses.till_expenses_count ?? 0),
    till_expenses_total_paisa: Number(tillExpenses.till_expenses_total_paisa ?? 0),
    till_receipts_count: Number(tillReceipts.till_receipts_count ?? 0),
    till_receipts_total_paisa: Number(tillReceipts.till_receipts_total_paisa ?? 0),
    stock_movements_count: Number(movements.stock_movements_count ?? 0),
    pools,
    khata_opening_paisa: opening,
    khata_net_paisa: net,
    khata_closing_paisa: opening + net,
    khata_entries_count: Number(khataMonth.entries ?? 0),
    sessions_count: Number(sessions.sessions_count ?? 0),
    computed_at: new Date().toISOString(),
  };
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, [...MONTH_CLOSING_ROLES]);
  if (denied) return denied;

  const out = await withTenant(session.tenantId, async (client) => {
    const c = client as unknown as Client;
    const monthsRes = await c.query(
      "SELECT DISTINCT to_char(trading_day, 'YYYY-MM') AS month FROM orders " +
        "UNION SELECT DISTINCT to_char(expense_date, 'YYYY-MM') FROM expenses " +
        "UNION SELECT month FROM month_closings ORDER BY 1 DESC",
    );
    const closedRes = await c.query(
      "SELECT mc.month, mc.closed_at, mc.summary, u.full_name AS closed_by_name " +
        "FROM month_closings mc LEFT JOIN users u ON u.id = mc.closed_by",
    );
    const closed = new Map<string, Record<string, unknown>>();
    for (const r of closedRes.rows) closed.set(String(r.month), r);
    const months: Record<string, unknown>[] = [];
    for (const r of monthsRes.rows) {
      const month = String(r.month);
      const hit = closed.get(month);
      if (hit) {
        months.push({
          month,
          closed: true,
          closed_at: hit.closed_at,
          closed_by_name: hit.closed_by_name ?? null,
          summary: hit.summary,
        });
      } else {
        months.push({
          month,
          closed: false,
          closed_at: null,
          closed_by_name: null,
          summary: await computeMonthSummary(c, month),
        });
      }
    }
    return { months, currentMonth: currentKarachiMonth() };
  });
  return NextResponse.json({ ok: true, ...out });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, [...MONTH_CLOSING_ROLES]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const month = typeof body.month === "string" ? body.month : "";
  if (!MONTH_RE.test(month)) return badRequest("month must be YYYY-MM");
  if (typeof body.pin !== "string" || !/^\\d{4,6}$/.test(body.pin)) {
    return badRequest("Enter your PIN to close the month");
  }

  // Closing a month needs the acting user's OWN PIN (owner
  // order, Nov 30 2026 — mirrors Data Reset). Checked before
  // anything else runs; a wrong PIN changes nothing.
  const approver = await withTenant(session.tenantId, (client) =>
    verifyOwnPin(client, session.userId, body.pin as string),
  );
  if (!approver) {
    return NextResponse.json({ error: "Incorrect PIN" }, { status: 401 });
  }

  if (month >= currentKarachiMonth()) {
    return badRequest("The current month cannot be closed yet");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const c = client as unknown as Client;
    const existing = await c.query(
      "SELECT id FROM month_closings WHERE month = $1",
      [month],
    );
    if (existing.rows.length > 0) {
      return { status: 409, payload: { error: "Month " + month + " is already closed", code: "ALREADY_CLOSED" } } as const;
    }
    const summary = await computeMonthSummary(c, month);
    const ins = await c.query(
      "INSERT INTO month_closings (tenant_id, month, closed_by, summary) VALUES ($1, $2, $3, $4) RETURNING id, closed_at",
      [session.tenantId, month, session.userId, JSON.stringify(summary)],
    );
    await audit(client, session, "desktop.month_close", "month_closing", String(ins.rows[0]?.id ?? ""), {
      month,
      orders_count: summary.orders_count,
      sales_total_paisa: summary.sales_total_paisa,
    });
    return {
      status: 201,
      payload: { ok: true, month, closed_at: ins.rows[0]?.closed_at ?? null, summary },
    } as const;
  });
  return NextResponse.json(result.payload, { status: result.status });
}
`;

const RESET_CARD = `"use client";

// Desktop app only (KKR Desktop POS shell): Data Reset card in
// Settings — choose WHAT to delete (orders / stock movements /
// demands / attendance / expenses & session money / all) and
// WHICH dates (one day / date range / everything), preview the
// exact row counts, then confirm. A full pg_dump backup is
// taken before anything is deleted; closed months are never
// touched. Master data (recipes, menu, items, users, settings)
// is never deleted. DATA_RESET_ROLES only (owner order,
// Nov 30 2026 — manager + cashier too); renders nothing in a
// normal browser. A reset needs the typed RESET confirmation
// + the acting user's own PIN. Injected at build time by
// scripts/patch-data-reset.mjs (kr-desktop-app repo).
//
// Clarity pass (owner, Nov 29 2026 — "data reset ka option sy
// smj ni arahi"): numbered steps, one plain line per category,
// a visible never-deleted safety line, a one-tap preset for
// "orders history only — start fresh from #1", and plain-count
// preview lines. Same safety behaviour as before.

import { useEffect, useState } from "react";
import { DATA_RESET_ROLES } from "@/lib/desktop-data-reset-roles";

const CATEGORIES: { key: string; label: string; hint: string }[] = [
  {
    key: "orders",
    label: "Orders",
    hint: "All bills with their items, payments and KOTs",
  },
  {
    key: "stock",
    label: "Stock movements",
    hint: "Stock in/out history (the stock you have now stays)",
  },
  {
    key: "demands",
    label: "Demands",
    hint: "Section demands sent to the cashier",
  },
  {
    key: "attendance",
    label: "Attendance",
    hint: "Staff attendance records",
  },
  {
    key: "money",
    label: "Expenses & session money",
    hint: "Expenses, till money in/out, khata and rider payments",
  },
];

const TABLE_LABELS: Record<string, string> = {
  orders: "orders",
  order_items: "order items",
  order_payments: "payments",
  order_counters: "order counters",
  token_counters: "token counters",
  stock_movements: "stock movements",
  pool_transactions: "pool transactions",
  stock_demands: "demands",
  attendance_records: "attendance records",
  attendance_punches: "attendance punches",
  till_expenses: "till expenses",
  till_receipts: "till receipts",
  expenses: "expenses",
  expense_recurring_drafts: "expense drafts",
  khata_entries: "khata entries",
  rider_payments: "rider payments",
  rider_settlements: "rider settlements",
  till_sessions: "till sessions",
};

interface PreviewResult {
  counts: Record<string, number>;
  totalRows: number;
  protectedMonths: string[];
}

interface ResetResult {
  deleted: Record<string, number>;
  backupFile: string;
  protectedMonths: string[];
}

export default function DesktopDataResetCard({
  role,
}: {
  role: string | null;
}) {
  const [isDesktop, setIsDesktop] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [rangeKind, setRangeKind] = useState<"day" | "range" | "total">("day");
  const [day, setDay] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [result, setResult] = useState<ResetResult | null>(null);

  useEffect(() => {
    setIsDesktop(
      Boolean((window as unknown as { __TAURI__?: unknown }).__TAURI__),
    );
  }, []);

  if (
    !isDesktop ||
    role === null ||
    !(DATA_RESET_ROLES as readonly string[]).includes(role)
  ) {
    return null;
  }

  const allSelected = selected.length === CATEGORIES.length;
  const clearPreview = () => {
    setPreview(null);
    setResult(null);
    setConfirmChecked(false);
    setConfirmText("");
    setPin("");
  };
  const toggle = (key: string) => {
    clearPreview();
    setSelected((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };
  const toggleAll = () => {
    clearPreview();
    setSelected(allSelected ? [] : CATEGORIES.map((c) => c.key));
  };
  // One-tap preset (owner, Nov 29 2026): delete only the orders
  // history, all time — the next bill starts from #1.
  const ordersOnlyPreset = () => {
    clearPreview();
    setSelected(["orders"]);
    setRangeKind("total");
  };

  const payload = (action: string) => ({
    action,
    categories: selected,
    range:
      rangeKind === "day"
        ? { kind: "day", from: day }
        : rangeKind === "range"
          ? { kind: "range", from, to }
          : { kind: "total" },
    ...(action === "reset" ? { confirm: confirmText, pin } : {}),
  });

  const call = async (action: "preview" | "reset") => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/desktop/data-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload(action)),
      });
      const data = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!res.ok) {
        setMsg(String(data.error || "Something went wrong. Please try again."));
        return;
      }
      if (action === "preview") {
        setPreview(data as unknown as PreviewResult);
        setResult(null);
      } else {
        setResult(data as unknown as ResetResult);
        setPreview(null);
        setConfirmChecked(false);
        setConfirmText("");
      }
    } catch {
      setMsg("Could not reach the till server. Please try again.");
    } finally {
      setBusy(false);
      if (action === "reset") setPin("");
    }
  };

  const countRows = (counts: Record<string, number>) =>
    Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([table, n]) => (
        <li key={table} className="flex justify-between gap-4">
          <span>
            {n.toLocaleString("en-PK")} {TABLE_LABELS[table] || table} will
            be deleted
          </span>
        </li>
      ));

  return (
    <section
      id="desktop-data-reset"
      className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl"
    >
      <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-ink">
        Data Reset
      </h2>
      <p className="mb-3 text-sm text-muted">
        Delete old history in 4 easy steps:{" "}
        <span className="font-semibold text-ink">1)</span> Tick what to
        delete <span className="font-semibold text-ink">2)</span> Pick the
        period <span className="font-semibold text-ink">3)</span> Press
        Preview <span className="font-semibold text-ink">4)</span> Confirm —
        a backup is taken first.
      </p>
      <p className="mb-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-400">
        Menu items, stock, recipes and users are NEVER deleted.
      </p>

      <button
        type="button"
        onClick={ordersOnlyPreset}
        className="mb-4 w-full rounded-lg border border-line px-4 py-2.5 text-sm font-bold text-ink transition hover:bg-raised"
      >
        Orders history only — start fresh from #1
      </button>

      <p className="mb-2 text-sm font-bold text-ink">1) Tick what to delete</p>
      <div className="space-y-1.5">
        <label className="flex cursor-pointer items-center gap-2 text-sm font-bold text-ink">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={toggleAll}
            className="h-4 w-4"
          />
          All of the above
        </label>
        {CATEGORIES.map((c) => (
          <label
            key={c.key}
            className="flex cursor-pointer items-start gap-2 text-sm font-semibold text-ink"
          >
            <input
              type="checkbox"
              checked={selected.includes(c.key)}
              onChange={() => toggle(c.key)}
              className="mt-0.5 h-4 w-4"
            />
            <span>
              {c.label}
              <span className="block text-xs font-medium text-muted">
                {c.hint}
              </span>
            </span>
          </label>
        ))}
      </div>

      <p className="mb-2 mt-4 text-sm font-bold text-ink">2) Pick the period</p>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
          <input
            type="radio"
            name="desktop-reset-range"
            checked={rangeKind === "day"}
            onChange={() => setRangeKind("day")}
            className="h-4 w-4"
          />
          One day
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
          <input
            type="radio"
            name="desktop-reset-range"
            checked={rangeKind === "range"}
            onChange={() => setRangeKind("range")}
            className="h-4 w-4"
          />
          Date range
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
          <input
            type="radio"
            name="desktop-reset-range"
            checked={rangeKind === "total"}
            onChange={() => setRangeKind("total")}
            className="h-4 w-4"
          />
          Everything
        </label>
      </div>

      {rangeKind === "day" && (
        <input
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
          aria-label="Day to reset"
          className="mt-3 rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
        />
      )}
      {rangeKind === "range" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="From date"
            className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
          />
          <span className="text-sm text-muted">to</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            aria-label="To date"
            className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
          />
        </div>
      )}

      <p className="mb-2 mt-4 text-sm font-bold text-ink">3) Press Preview</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void call("preview")}
          disabled={busy || selected.length === 0}
          className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
        >
          Preview
        </button>
      </div>

      {preview && (
        <div className="mt-4 rounded-lg border border-line bg-panel p-4">
          <p className="mb-2 text-sm font-bold text-ink">
            4) Confirm — these will be deleted:
          </p>
          <ul className="space-y-1 text-sm text-muted">
            {countRows(preview.counts)}
          </ul>
          {preview.protectedMonths.length > 0 && (
            <p className="mt-2 text-sm font-semibold text-amber-400">
              Closed months protected — their data will NOT be deleted:{" "}
              {preview.protectedMonths.join(", ")}
            </p>
          )}
          <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm font-semibold text-ink">
            <input
              type="checkbox"
              checked={confirmChecked}
              onChange={(e) => setConfirmChecked(e.target.checked)}
              className="mt-0.5 h-4 w-4"
            />
            I understand this permanently deletes the selected data. A full
            backup is taken first.
          </label>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">
                Type RESET to confirm
              </span>
              <input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="RESET"
                autoComplete="off"
                aria-label="Type RESET to confirm"
                className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold text-ink">
                Your PIN
              </span>
              <input
                type="password"
                inputMode="numeric"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="PIN"
                autoComplete="off"
                aria-label="Your PIN"
                className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
              />
            </label>
          </div>
          <button
            type="button"
            onClick={() => void call("reset")}
            disabled={
              busy ||
              !confirmChecked ||
              confirmText !== "RESET" ||
              !/^\\d{4,6}$/.test(pin)
            }
            className="mt-3 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
          >
            Delete permanently
          </button>
        </div>
      )}

      {result && (
        <div className="mt-4 rounded-lg border border-line bg-panel p-4">
          <p className="mb-2 text-sm font-bold text-emerald-400">
            Reset done. Backup saved: {result.backupFile}
          </p>
          <ul className="space-y-1 text-sm text-muted">
            {Object.entries(result.deleted)
              .filter(([, n]) => n > 0)
              .map(([table, n]) => (
                <li key={table} className="flex justify-between gap-4">
                  <span>
                    {n.toLocaleString("en-PK")} {TABLE_LABELS[table] || table}{" "}
                    deleted
                  </span>
                </li>
              ))}
          </ul>
          {result.protectedMonths.length > 0 && (
            <p className="mt-2 text-sm font-semibold text-amber-400">
              Closed months were protected and kept:{" "}
              {result.protectedMonths.join(", ")}
            </p>
          )}
        </div>
      )}

      {msg && <p className="mt-3 text-sm font-medium text-red-400">{msg}</p>}
    </section>
  );
}
`;

const STOCK_ZERO_CARD = `"use client";

// Desktop app only (KKR Desktop POS shell): Stock Zero card in
// Settings + on the /data-reset page (owner order, Dec 3 2026:
// "stock 0 krny ka setting reset mn option ho manager k pas
// owner k pas"). Sets ALL current stock quantities to 0 —
// every ingredient (store + sections) and every pool — while
// history and orders stay. Preview first, then type ZERO +
// own PIN; a full backup is taken before anything changes.
// STOCK_ZERO_ROLES only (owner + manager); renders nothing in
// a normal browser. Injected at build time by
// scripts/patch-data-reset.mjs (kr-desktop-app repo).

import { useEffect, useState } from "react";
import { STOCK_ZERO_ROLES } from "@/lib/desktop-data-reset-roles";

interface StockPreview {
  ingredientSlices: number;
  ingredients: number;
  ingredientTotals: { unit: string; total: string }[];
  poolItems: number;
  pools: number;
  poolTotals: { unit: string; total: string }[];
}

interface ZeroResult {
  zeroed: {
    ingredient_slices_zeroed: number;
    ingredients_zeroed: number;
    pool_items_zeroed: number;
    pools_zeroed: number;
  };
  backupFile: string;
}

function qty(total: string): string {
  const n = Number(total);
  if (!Number.isFinite(n)) return total;
  return n.toLocaleString("en-PK", { maximumFractionDigits: 3 });
}

export default function DesktopStockZeroCard({
  role,
}: {
  role: string | null;
}) {
  const [isDesktop, setIsDesktop] = useState(false);
  const [preview, setPreview] = useState<StockPreview | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [result, setResult] = useState<ZeroResult | null>(null);

  useEffect(() => {
    setIsDesktop(
      Boolean((window as unknown as { __TAURI__?: unknown }).__TAURI__),
    );
  }, []);

  if (
    !isDesktop ||
    role === null ||
    !(STOCK_ZERO_ROLES as readonly string[]).includes(role)
  ) {
    return null;
  }

  const call = async (action: "preview" | "zero") => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/desktop/stock-zero", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "zero"
            ? { action, confirm: confirmText, pin }
            : { action },
        ),
      });
      const data = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!res.ok) {
        setMsg(String(data.error || "Something went wrong. Please try again."));
        return;
      }
      if (action === "preview") {
        setPreview(data as unknown as StockPreview);
        setResult(null);
      } else {
        setResult(data as unknown as ZeroResult);
        setPreview(null);
        setConfirmChecked(false);
        setConfirmText("");
      }
    } catch {
      setMsg("Could not reach the till server. Please try again.");
    } finally {
      setBusy(false);
      if (action === "zero") setPin("");
    }
  };

  const alreadyZero =
    preview !== null &&
    preview.ingredientSlices === 0 &&
    preview.poolItems === 0;

  return (
    <section
      id="desktop-stock-zero"
      className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl"
    >
      <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-ink">
        Stock Zero
      </h2>
      <p className="mb-3 text-sm text-muted">
        Set ALL stock to 0 — every ingredient (store and sections) and every
        pool. Orders and history stay; only the current quantities become 0.
        A full backup is taken first.
      </p>

      <button
        type="button"
        onClick={() => void call("preview")}
        disabled={busy}
        className="rounded-lg border border-line px-5 py-2.5 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
      >
        Preview
      </button>

      {preview && (
        <div className="mt-4 rounded-lg border border-line bg-panel p-4">
          {alreadyZero ? (
            <p className="text-sm font-bold text-emerald-400">
              All stock is already 0.
            </p>
          ) : (
            <>
              <p className="mb-2 text-sm font-bold text-ink">
                Confirm — this stock will become 0:
              </p>
              <ul className="space-y-1 text-sm text-muted">
                <li>
                  {preview.ingredients.toLocaleString("en-PK")} ingredients (
                  {preview.ingredientSlices.toLocaleString("en-PK")} store /
                  section balances)
                </li>
                {preview.ingredientTotals.map((t) => (
                  <li key={"ing-" + t.unit}>
                    Total now: {qty(t.total)} {t.unit}
                  </li>
                ))}
                <li>
                  {preview.poolItems.toLocaleString("en-PK")} pool items in{" "}
                  {preview.pools.toLocaleString("en-PK")} pools
                </li>
                {preview.poolTotals.map((t) => (
                  <li key={"pool-" + t.unit}>
                    Pool total now: {qty(t.total)} {t.unit}
                  </li>
                ))}
              </ul>
              <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={(e) => setConfirmChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4"
                />
                I understand all current stock quantities will become 0. A
                full backup is taken first.
              </label>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <label className="block">
                  <span className="mb-1 block text-sm font-semibold text-ink">
                    Type ZERO to confirm
                  </span>
                  <input
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder="ZERO"
                    autoComplete="off"
                    aria-label="Type ZERO to confirm"
                    className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-sm font-semibold text-ink">
                    Your PIN
                  </span>
                  <input
                    type="password"
                    inputMode="numeric"
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    placeholder="PIN"
                    autoComplete="off"
                    aria-label="Your PIN"
                    className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={() => void call("zero")}
                disabled={
                  busy ||
                  !confirmChecked ||
                  confirmText !== "ZERO" ||
                  !/^\\d{4,6}$/.test(pin)
                }
                className="mt-3 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
              >
                Set Stock to 0
              </button>
            </>
          )}
        </div>
      )}

      {result && (
        <div className="mt-4 rounded-lg border border-line bg-panel p-4">
          <p className="mb-2 text-sm font-bold text-emerald-400">
            Done — all stock is now 0. Backup saved: {result.backupFile}
          </p>
          <ul className="space-y-1 text-sm text-muted">
            <li>
              {result.zeroed.ingredients_zeroed.toLocaleString("en-PK")}{" "}
              ingredients set to 0
            </li>
            <li>
              {result.zeroed.pool_items_zeroed.toLocaleString("en-PK")} pool
              items set to 0
            </li>
          </ul>
        </div>
      )}

      {msg && <p className="mt-3 text-sm font-medium text-red-400">{msg}</p>}
    </section>
  );
}
`;

const MONTH_CARD = `"use client";

// Desktop app only (KKR Desktop POS shell): Month Closing card
// in Settings — every month that has data, newest first, with
// its summary (orders, sales, payments by method, expenses,
// stock, khata opening/closing). Closing a month freezes its
// summary and protects it from Data Reset. MONTH_CLOSING_ROLES
// only (owner order, Nov 30 2026 ~04:48 — manager + cashier
// too); closing a month needs the acting user's own PIN.
// Renders nothing in a normal browser. Injected at build time
// by scripts/patch-data-reset.mjs (kr-desktop-app repo).

import { useCallback, useEffect, useState } from "react";
import { MONTH_CLOSING_ROLES } from "@/lib/desktop-data-reset-roles";

interface MonthSummary {
  orders_count?: number;
  paid_orders_count?: number;
  sales_total_paisa?: number;
  expenses_total_paisa?: number;
  till_expenses_total_paisa?: number;
  khata_opening_paisa?: number;
  khata_closing_paisa?: number;
  stock_movements_count?: number;
  payments_by_method?: { method: string; amount_paisa: number }[];
}

interface MonthEntry {
  month: string;
  closed: boolean;
  closed_at: string | null;
  closed_by_name: string | null;
  summary: MonthSummary;
}

function rs(paisa: number | undefined): string {
  return "Rs " + ((paisa ?? 0) / 100).toLocaleString("en-PK");
}

function monthLabel(month: string): string {
  const d = new Date(month + "-01T00:00:00Z");
  return d.toLocaleDateString("en-PK", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function DesktopMonthClosingCard({
  role,
}: {
  role: string | null;
}) {
  const [isDesktop, setIsDesktop] = useState(false);
  const [months, setMonths] = useState<MonthEntry[] | null>(null);
  const [currentMonth, setCurrentMonth] = useState("");
  const [confirming, setConfirming] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/desktop/month-closing");
      const data = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!res.ok) {
        setMsg(String(data.error || "Could not load months."));
        return;
      }
      setMonths((data.months as MonthEntry[]) || []);
      setCurrentMonth(String(data.currentMonth || ""));
    } catch {
      setMsg("Could not reach the till server. Please try again.");
    }
  }, []);

  useEffect(() => {
    const desktop = Boolean(
      (window as unknown as { __TAURI__?: unknown }).__TAURI__,
    );
    setIsDesktop(desktop);
    if (
      desktop &&
      role !== null &&
      (MONTH_CLOSING_ROLES as readonly string[]).includes(role)
    ) {
      void load();
    }
  }, [load, role]);

  if (
    !isDesktop ||
    role === null ||
    !(MONTH_CLOSING_ROLES as readonly string[]).includes(role)
  ) {
    return null;
  }

  const close = async (month: string) => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/desktop/month-closing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month, pin }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!res.ok) {
        setMsg(String(data.error || "Could not close the month."));
        return;
      }
      setConfirming("");
      await load();
    } catch {
      setMsg("Could not reach the till server. Please try again.");
    } finally {
      setBusy(false);
      setPin("");
    }
  };

  return (
    <section
      id="desktop-month-closing"
      className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl"
    >
      <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-ink">
        Month Closing
      </h2>
      <p className="mb-3 text-sm text-muted">
        Reports per month. Closing a month freezes its summary and protects
        it from Data Reset.
      </p>

      {months === null && !msg && (
        <p className="text-sm text-muted">Loading…</p>
      )}
      {months !== null && months.length === 0 && (
        <p className="text-sm text-muted">No months with data yet.</p>
      )}

      <div className="space-y-3">
        {(months || []).map((m) => {
          const s = m.summary || {};
          const isCurrent = m.month === currentMonth;
          return (
            <div
              key={m.month}
              className="rounded-lg border border-line bg-panel p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-ink">
                  {monthLabel(m.month)}
                </span>
                <span
                  className={
                    "rounded px-2 py-0.5 text-xs font-bold " +
                    (m.closed
                      ? "bg-emerald-500/15 text-emerald-400"
                      : "bg-amber-500/15 text-amber-400")
                  }
                >
                  {m.closed ? "Closed" : "Open"}
                </span>
                {m.closed && m.closed_by_name && (
                  <span className="text-xs text-faint">
                    by {m.closed_by_name}
                  </span>
                )}
                <span className="ml-auto">
                  {m.closed ? null : isCurrent ? (
                    <span className="text-xs font-semibold text-faint">
                      Current month
                    </span>
                  ) : confirming === m.month ? (
                    <span className="flex items-center gap-2">
                      <input
                        type="password"
                        inputMode="numeric"
                        value={pin}
                        onChange={(e) => setPin(e.target.value)}
                        placeholder="Your PIN"
                        autoComplete="off"
                        aria-label="Your PIN"
                        className="w-24 rounded-lg border border-line bg-panel px-2 py-1.5 text-xs font-semibold text-ink outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void close(m.month)}
                        disabled={busy || !/^\\d{4,6}$/.test(pin)}
                        className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-red-500 disabled:opacity-50"
                      >
                        Confirm close
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirming("");
                          setPin("");
                        }}
                        disabled={busy}
                        className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirming(m.month)}
                      disabled={busy}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised disabled:opacity-50"
                    >
                      Close month
                    </button>
                  )}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-muted sm:grid-cols-3">
                <span>
                  Orders:{" "}
                  <span className="font-semibold text-ink">
                    {(s.orders_count ?? 0).toLocaleString("en-PK")}
                  </span>
                </span>
                <span>
                  Sales:{" "}
                  <span className="font-semibold text-ink">
                    {rs(s.sales_total_paisa)}
                  </span>
                </span>
                <span>
                  Expenses:{" "}
                  <span className="font-semibold text-ink">
                    {rs(s.expenses_total_paisa)}
                  </span>
                </span>
                <span>
                  Till expenses:{" "}
                  <span className="font-semibold text-ink">
                    {rs(s.till_expenses_total_paisa)}
                  </span>
                </span>
                <span>
                  Khata opening:{" "}
                  <span className="font-semibold text-ink">
                    {rs(s.khata_opening_paisa)}
                  </span>
                </span>
                <span>
                  Khata closing:{" "}
                  <span className="font-semibold text-ink">
                    {rs(s.khata_closing_paisa)}
                  </span>
                </span>
              </div>
              {s.payments_by_method && s.payments_by_method.length > 0 && (
                <p className="mt-2 text-xs text-faint">
                  Payments:{" "}
                  {s.payments_by_method
                    .map((p) => p.method + " " + rs(p.amount_paisa))
                    .join(" · ")}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {msg && <p className="mt-3 text-sm font-medium text-red-400">{msg}</p>}
    </section>
  );
}
`;

const BACKUP_ROUTE = `import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { verifyOwnPin } from "@/lib/pin";
import { DATA_RESET_ROLES } from "@/lib/desktop-data-reset-roles";

export const dynamic = "force-dynamic";

// Desktop-only Backup + Import (KKR Desktop POS shell; owner,
// Nov 29 2026): "backup bananay ka b option or wohi backup
// import ka b... per month ka b backup or all time ka b backup
// banany ka option ho".
//
// GET  -> list backup files in DESKTOP_BACKUP_DIR.
// POST { action: "create", scope: "full" }
// POST { action: "create", scope: "month", month: "YYYY-MM" }
// POST { action: "restore", file: "<name>", confirm: true,
//        pin: string }
//
// Safety contract:
//   * DATA_RESET_ROLES only (owner + supervisor + manager +
//     cashier — owner order, Nov 30 2026: whoever can reset
//     can also undo it), API + UI.
//   * A restore additionally needs the acting user's OWN PIN
//     (verifyOwnPin). Creating a backup needs no PIN.
//   * Before ANY restore, the CURRENT state is backed up first
//     (full pg_dump, kkr-backup-before-restore-*); if that
//     backup fails the restore does NOT run.
//   * Full backup = pg_dump custom format; full restore =
//     pg_restore --clean --if-exists --single-transaction (a
//     failure rolls the whole restore back).
//   * Month backup = that month's transactional rows (the Data
//     Reset categories + their order/demand children) as
//     INSERT ... ON CONFLICT DO NOTHING SQL; import re-inserts
//     them (rows already present are kept). Master data is
//     never in a month backup and never touched by an import.
//   * Every create/restore is logged (data_reset_log + audit).
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo). Live never carries this route.

const execFileAsync = promisify(execFile);
const TZ = "Asia/Karachi";
const FULL_PREFIX = "kkr-backup-full-";
const MONTH_PREFIX = "kkr-backup-month-";
const BEFORE_PREFIX = "kkr-backup-before-restore-";
const RESET_PREFIX = "kkr-desktop-reset-";
const MONTH_RE = /^\\d{4}-\\d{2}$/;
const FILE_RE =
  /^(kkr-backup-full-|kkr-backup-month-\\d{4}-\\d{2}-|kkr-backup-before-restore-|kkr-desktop-reset-)[A-Za-z0-9._-]+\\.(dump|sql)$/;

type Client = {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
};

const KARACHI = (col: string) => "(" + col + " AT TIME ZONE '" + TZ + "')::date";
const IN_MONTH = (expr: string) =>
  expr + " >= $1::date AND " + expr + " < $2::date";
const ORDERS_IN_MONTH =
  "SELECT id FROM orders WHERE " + IN_MONTH("trading_day");
const DEMANDS_IN_MONTH =
  "SELECT id FROM stock_demands WHERE " + IN_MONTH(KARACHI("created_at"));
const EXPENSES_IN_MONTH =
  "SELECT id FROM expenses WHERE " + IN_MONTH("expense_date");

// One month's transactional rows, parents first so an import
// never trips a foreign key. The same categories Data Reset
// knows, plus every order/demand child that cascades with them
// (a restored order is never hollow). Master data (menu,
// recipes, users, customers, tables, pool structure) is never
// exported — it is never deleted either.
interface MonthSpec {
  table: string;
  where: string;
  orderBy?: string;
}
const MONTH_TABLES: MonthSpec[] = [
  {
    table: "till_sessions",
    where:
      IN_MONTH(KARACHI("opened_at")) +
      " OR id IN (SELECT till_session_id FROM orders WHERE " +
      IN_MONTH("trading_day") +
      " AND till_session_id IS NOT NULL)" +
      " OR id IN (SELECT till_session_id FROM khata_entries WHERE " +
      IN_MONTH(KARACHI("created_at")) +
      " AND till_session_id IS NOT NULL)" +
      " OR id IN (SELECT till_session_id FROM rider_payments WHERE " +
      IN_MONTH("trading_day") +
      " AND till_session_id IS NOT NULL)" +
      " OR id IN (SELECT till_session_id FROM expenses WHERE " +
      IN_MONTH("expense_date") +
      " AND till_session_id IS NOT NULL)" +
      " OR id IN (SELECT till_session_id FROM item_cancellations WHERE order_id IN (" +
      ORDERS_IN_MONTH +
      ") AND till_session_id IS NOT NULL)",
  },
  {
    table: "expenses",
    where:
      IN_MONTH("expense_date") +
      " OR id IN (SELECT expense_id FROM till_expenses WHERE " +
      IN_MONTH(KARACHI("created_at")) +
      " AND expense_id IS NOT NULL)",
  },
  {
    table: "expense_recurring_drafts",
    where: "expense_id IN (" + EXPENSES_IN_MONTH + ")",
  },
  {
    table: "till_expenses",
    where: IN_MONTH(KARACHI("created_at")),
    orderBy: "created_at, id",
  },
  {
    table: "till_receipts",
    where: IN_MONTH(KARACHI("created_at")),
    orderBy: "created_at, id",
  },
  { table: "orders", where: IN_MONTH("trading_day") },
  { table: "order_voids", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "order_items", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "order_payments", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "kot_tickets", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  {
    table: "kot_ticket_items",
    where:
      "ticket_id IN (SELECT id FROM kot_tickets WHERE order_id IN (" +
      ORDERS_IN_MONTH +
      "))",
  },
  { table: "order_item_refunds", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "order_other_cogs", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "order_void_requests", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "item_cancellations", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "campaign_redemptions", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "coupon_redemptions", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "delivery_assignments", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "rider_refund_adjustments", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "slip_prints", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "staff_self_order_settlements", where: "order_id IN (" + ORDERS_IN_MONTH + ")" },
  { table: "reusable_dishes", where: "source_order_id IN (" + ORDERS_IN_MONTH + ")" },
  {
    table: "stock_demands",
    where: IN_MONTH(KARACHI("created_at")),
    orderBy: "created_at, id",
  },
  { table: "stock_demand_lines", where: "demand_id IN (" + DEMANDS_IN_MONTH + ")" },
  { table: "stock_movements", where: IN_MONTH(KARACHI("created_at")) },
  { table: "pool_transactions", where: IN_MONTH(KARACHI("created_at")) },
  { table: "khata_entries", where: IN_MONTH(KARACHI("created_at")) },
  { table: "rider_payments", where: IN_MONTH("trading_day") },
  { table: "rider_settlements", where: IN_MONTH("trading_day") },
  { table: "attendance_records", where: IN_MONTH("work_date") },
  { table: "attendance_punches", where: IN_MONTH("work_date") },
  { table: "order_counters", where: IN_MONTH("trading_day") },
  { table: "token_counters", where: IN_MONTH("trading_day") },
];

function monthBounds(month: string): { start: string; end: string } {
  const parts = month.split("-").map(Number);
  const end = new Date(Date.UTC(parts[0], parts[1], 1))
    .toISOString()
    .slice(0, 10);
  return { start: month + "-01", end };
}

function stamp(): string {
  return new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
}

function backupDir(): string {
  return process.env.DESKTOP_BACKUP_DIR || path.join(process.cwd(), "backups");
}

function resolvePgBin(name: string): string {
  const exe = process.platform === "win32" ? name + ".exe" : name;
  const candidates: string[] = [];
  if (process.env.DESKTOP_PG_BIN) {
    candidates.push(path.join(process.env.DESKTOP_PG_BIN, exe));
  }
  candidates.push(
    path.join(process.cwd(), "..", "..", "..", "postgres", "bin", exe),
  );
  candidates.push(exe);
  for (const c of candidates) {
    if (c === exe || existsSync(c)) return c;
  }
  return exe;
}

function dbConn(): { host: string; port: string; user: string; db: string; password: string } {
  const rawUrl = process.env.DATABASE_URL || process.env.DATABASE_URL_APP;
  if (!rawUrl) throw new Error("database URL is not configured");
  const url = new URL(rawUrl);
  return {
    host: url.hostname,
    port: url.port || "5432",
    user: decodeURIComponent(url.username),
    db: url.pathname.replace(/^\\//, ""),
    password: decodeURIComponent(url.password),
  };
}

async function pruneBackups(prefix: string, keep: number): Promise<void> {
  const dir = backupDir();
  const files = (await readdir(dir))
    .filter((f) => f.startsWith(prefix))
    .sort();
  const excess = files.slice(0, Math.max(0, files.length - keep));
  for (const f of excess) {
    await rm(path.join(dir, f), { force: true });
  }
}

async function runPgDump(prefix: string): Promise<string> {
  const dir = backupDir();
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, prefix + stamp() + ".dump");
  const c = dbConn();
  await execFileAsync(
    resolvePgBin("pg_dump"),
    ["-h", c.host, "-p", c.port, "-U", c.user, "-d", c.db, "-F", "c", "-f", file],
    {
      env: { ...process.env, PGPASSWORD: c.password },
      timeout: 300_000,
    },
  );
  const st = await stat(file);
  if (!st.size) throw new Error("backup file came out empty");
  return path.basename(file);
}

interface ColumnInfo {
  name: string;
  udt: string;
}

async function tableColumns(client: Client, table: string): Promise<ColumnInfo[]> {
  const res = await client.query(
    "SELECT column_name, udt_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position",
    [table],
  );
  return res.rows.map((r) => ({
    name: String(r.column_name),
    udt: String(r.udt_name),
  }));
}

function sqlLiteral(v: unknown, udt: string): string {
  if (v === null || v === undefined) return "NULL";
  // A jsonb/json column always serializes as JSON — its value
  // may itself be a JSON array, which must NOT become a
  // Postgres ARRAY[...] literal.
  if (udt === "jsonb" || udt === "json") {
    return "'" + JSON.stringify(v).replace(/'/g, "''") + "'::jsonb";
  }
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return String(v);
  if (v instanceof Date) return "'" + v.toISOString() + "'";
  if (Array.isArray(v)) {
    const base = udt.startsWith("_") ? udt.slice(1) : udt;
    if (v.length === 0) return "ARRAY[]::" + base + "[]";
    return (
      "ARRAY[" +
      v.map((x) => sqlLiteral(x, base)).join(", ") +
      "]::" +
      base +
      "[]"
    );
  }
  if (typeof v === "object") {
    return "'" + JSON.stringify(v).replace(/'/g, "''") + "'::jsonb";
  }
  return "'" + String(v).replace(/'/g, "''") + "'";
}

async function exportMonth(
  client: Client,
  tenantId: string,
  month: string,
): Promise<{ file: string; counts: Record<string, number> }> {
  const { start, end } = monthBounds(month);
  const lines: string[] = [];
  const counts: Record<string, number> = {};
  // Demand source links: a demand whose source demand is not in
  // this backup keeps the demand but drops the link (the source
  // lives in another month's backup / the live data).
  let demandIds: Set<string> | null = null;
  for (const spec of MONTH_TABLES) {
    const cols = await tableColumns(client, spec.table);
    const colList = cols.map((c) => '"' + c.name + '"').join(", ");
    const sql =
      "SELECT " +
      colList +
      " FROM " +
      spec.table +
      " WHERE " +
      spec.where +
      (spec.orderBy ? " ORDER BY " + spec.orderBy : "");
    const res = await client.query(sql, [start, end]);
    counts[spec.table] = res.rows.length;
    if (spec.table === "stock_demands") {
      demandIds = new Set(res.rows.map((r) => String(r.id)));
    }
    for (const row of res.rows) {
      const vals = cols.map((c) => {
        let v = row[c.name];
        if (
          spec.table === "stock_demands" &&
          c.name === "source_demand_id" &&
          v != null &&
          demandIds &&
          !demandIds.has(String(v))
        ) {
          v = null;
        }
        return sqlLiteral(v, c.udt);
      });
      lines.push(
        "INSERT INTO " +
          spec.table +
          " (" +
          colList +
          ") VALUES (" +
          vals.join(", ") +
          ") ON CONFLICT DO NOTHING;",
      );
    }
  }
  const dir = backupDir();
  await mkdir(dir, { recursive: true });
  const name = MONTH_PREFIX + month + "-" + stamp() + ".sql";
  const header =
    "-- KKR Desktop POS month backup\\n" +
    "-- kind: kkr-month-backup\\n" +
    "-- month: " +
    month +
    "\\n" +
    "-- tenant: " +
    tenantId +
    "\\n" +
    "-- created: " +
    new Date().toISOString() +
    "\\n" +
    "-- tables: " +
    Object.entries(counts)
      .map(([t, n]) => t + "=" + n)
      .join(", ") +
    "\\n";
  await writeFile(path.join(dir, name), header + lines.join("\\n") + "\\n");
  return { file: name, counts };
}

interface BackupEntry {
  file: string;
  scope: string;
  month: string | null;
  sizeBytes: number;
  createdAt: string;
}

async function listBackups(): Promise<BackupEntry[]> {
  const dir = backupDir();
  await mkdir(dir, { recursive: true });
  const names = (await readdir(dir)).filter((f) => FILE_RE.test(f));
  const out: BackupEntry[] = [];
  for (const f of names) {
    const st = await stat(path.join(dir, f));
    let scope = "full";
    let month: string | null = null;
    if (f.startsWith(MONTH_PREFIX)) {
      scope = "month";
      month = f.slice(MONTH_PREFIX.length, MONTH_PREFIX.length + 7);
    } else if (f.startsWith(BEFORE_PREFIX)) {
      scope = "before-restore";
    } else if (f.startsWith(RESET_PREFIX)) {
      scope = "reset";
    }
    out.push({
      file: f,
      scope,
      month,
      sizeBytes: st.size,
      createdAt: st.mtime.toISOString(),
    });
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return out;
}

function safeBackupPath(file: string): string | null {
  if (!FILE_RE.test(file) || path.basename(file) !== file) return null;
  const dir = backupDir();
  const full = path.join(dir, file);
  if (!full.startsWith(dir)) return null;
  return full;
}

async function logBackup(
  client: Client,
  session: { tenantId: string; userId: string },
  entry: {
    kind: string;
    month: string | null;
    file: string;
    counts: Record<string, number>;
    autoBackup: string | null;
  },
): Promise<void> {
  // Best-effort: restoring a pre-902 dump removes this table.
  try {
    const nameRes = await client.query(
      "SELECT full_name FROM users WHERE id = $1",
      [session.userId],
    );
    const actorName =
      nameRes.rows[0]?.full_name != null
        ? String(nameRes.rows[0].full_name)
        : null;
    const b = entry.month ? monthBounds(entry.month) : null;
    await client.query(
      "INSERT INTO data_reset_log (tenant_id, actor_user_id, actor_name, categories, range_kind, range_from, range_to, deleted_counts, backup_file, protected_months) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
      [
        session.tenantId,
        session.userId,
        actorName,
        [entry.kind.startsWith("restore") ? "restore" : "backup"],
        entry.kind,
        b ? b.start : null,
        b ? b.end : null,
        JSON.stringify({ file: entry.file, counts: entry.counts }),
        entry.autoBackup || entry.file,
        [],
      ],
    );
  } catch {
    // The backup/restore itself already succeeded.
  }
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, [...DATA_RESET_ROLES]);
  if (denied) return denied;
  const backups = await listBackups();
  return NextResponse.json({ ok: true, backups });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, [...DATA_RESET_ROLES]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const action = body.action;

  if (action === "create") {
    const scope = body.scope;
    if (scope === "full") {
      let file: string;
      try {
        file = await runPgDump(FULL_PREFIX);
        await pruneBackups(FULL_PREFIX, 7);
      } catch (e) {
        return NextResponse.json(
          {
            error:
              "Backup failed: " + (e instanceof Error ? e.message : String(e)),
            code: "BACKUP_FAILED",
          },
          { status: 500 },
        );
      }
      await withTenant(session.tenantId, async (client) => {
        const c = client as unknown as Client;
        await logBackup(c, session, {
          kind: "backup_full",
          month: null,
          file,
          counts: {},
          autoBackup: null,
        });
        await audit(client, session, "desktop.backup_create", "tenant", session.tenantId, {
          scope: "full",
          file,
        });
      });
      return NextResponse.json({ ok: true, file, scope: "full" });
    }
    if (scope === "month") {
      const month = typeof body.month === "string" ? body.month : "";
      if (!MONTH_RE.test(month)) return badRequest("Pick a month (YYYY-MM)");
      const out = await withTenant(session.tenantId, async (client) => {
        const c = client as unknown as Client;
        const exp = await exportMonth(c, session.tenantId, month);
        await pruneBackups(MONTH_PREFIX, 12);
        await logBackup(c, session, {
          kind: "backup_month",
          month,
          file: exp.file,
          counts: exp.counts,
          autoBackup: null,
        });
        await audit(client, session, "desktop.backup_create", "tenant", session.tenantId, {
          scope: "month",
          month,
          file: exp.file,
          counts: exp.counts,
        });
        return exp;
      });
      return NextResponse.json({ ok: true, file: out.file, scope: "month", month, counts: out.counts });
    }
    return badRequest("scope must be full or month");
  }

  if (action === "restore") {
    const file = typeof body.file === "string" ? body.file : "";
    if (body.confirm !== true) {
      return badRequest("Restore needs confirm: true — nothing was changed.");
    }
    // A restore needs the acting user's OWN PIN (owner order,
    // Nov 30 2026 — retail pattern). Checked before the
    // safety backup; a wrong PIN changes nothing.
    const pin = body.pin;
    if (typeof pin !== "string" || !/^\\d{4,6}$/.test(pin)) {
      return badRequest("Enter your PIN to restore the data");
    }
    const approver = await withTenant(session.tenantId, (client) =>
      verifyOwnPin(client, session.userId, pin),
    );
    if (!approver) {
      return NextResponse.json({ error: "Incorrect PIN" }, { status: 401 });
    }
    const full = safeBackupPath(file);
    if (!full || !existsSync(full)) {
      return badRequest("That backup file was not found.");
    }
    const isMonth = file.startsWith(MONTH_PREFIX);
    // Safety: back up the CURRENT state first. If it fails, the
    // restore does NOT run.
    let autoBackup: string;
    try {
      autoBackup = await runPgDump(BEFORE_PREFIX);
      await pruneBackups(BEFORE_PREFIX, 7);
    } catch (e) {
      return NextResponse.json(
        {
          error:
            "Safety backup failed, so the restore was NOT run: " +
            (e instanceof Error ? e.message : String(e)),
          code: "BACKUP_FAILED",
        },
        { status: 500 },
      );
    }
    const c = dbConn();
    let inserted = 0;
    try {
      if (isMonth) {
        const { stdout } = await execFileAsync(
          resolvePgBin("psql"),
          [
            "-w",
            "-h",
            c.host,
            "-p",
            c.port,
            "-U",
            c.user,
            "-d",
            c.db,
            "-v",
            "ON_ERROR_STOP=1",
            "-1",
            "-f",
            full,
          ],
          {
            env: { ...process.env, PGPASSWORD: c.password },
            timeout: 300_000,
            maxBuffer: 64 * 1024 * 1024,
          },
        );
        for (const m of stdout.matchAll(/INSERT 0 (\\d+)/g)) {
          inserted += Number(m[1]);
        }
      } else {
        await execFileAsync(
          resolvePgBin("pg_restore"),
          [
            "--clean",
            "--if-exists",
            "--single-transaction",
            "--no-owner",
            "-h",
            c.host,
            "-p",
            c.port,
            "-U",
            c.user,
            "-d",
            c.db,
            full,
          ],
          {
            env: { ...process.env, PGPASSWORD: c.password },
            timeout: 300_000,
          },
        );
      }
    } catch (e) {
      const err = e as { stderr?: string; message?: string };
      return NextResponse.json(
        {
          error:
            "Restore failed — your data was not changed (safety backup kept: " +
            autoBackup +
            "): " +
            String(err.stderr || err.message || e).slice(0, 400),
          code: "RESTORE_FAILED",
          autoBackup,
        },
        { status: 500 },
      );
    }
    const month = isMonth
      ? file.slice(MONTH_PREFIX.length, MONTH_PREFIX.length + 7)
      : null;
    await withTenant(session.tenantId, async (client) => {
      const cc = client as unknown as Client;
      await logBackup(cc, session, {
        kind: isMonth ? "restore_month" : "restore_full",
        month,
        file,
        counts: isMonth ? { inserted } : {},
        autoBackup,
      });
      await audit(client, session, "desktop.backup_restore", "tenant", session.tenantId, {
        scope: isMonth ? "month" : "full",
        month,
        file,
        autoBackup,
        inserted: isMonth ? inserted : undefined,
      });
    });
    return NextResponse.json({
      ok: true,
      file,
      scope: isMonth ? "month" : "full",
      month,
      inserted: isMonth ? inserted : undefined,
      autoBackup,
    });
  }

  return badRequest("action must be create or restore");
}
`;

const BACKUP_CARD = `"use client";

// Desktop app only (KKR Desktop POS shell): Backup + Import
// card in Settings (owner, Nov 29 2026) — make a backup (all
// time, or one month), see every backup with its date + size,
// and import/restore any of them. Before any restore the app
// automatically backs up the current data first.
// DATA_RESET_ROLES only (owner order, Nov 30 2026 — whoever
// can reset can also undo it); a restore needs the acting
// user's own PIN. Renders nothing in a normal browser.
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo).

import { useCallback, useEffect, useState } from "react";
import { DATA_RESET_ROLES } from "@/lib/desktop-data-reset-roles";

interface BackupEntry {
  file: string;
  scope: string;
  month: string | null;
  sizeBytes: number;
  createdAt: string;
}

function scopeLabel(b: BackupEntry): string {
  if (b.scope === "month") return "One month" + (b.month ? " (" + b.month + ")" : "");
  if (b.scope === "before-restore") return "Safety backup (before a restore)";
  if (b.scope === "reset") return "Safety backup (before a reset)";
  return "All time (full)";
}

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

export default function DesktopBackupCard({ role }: { role: string | null }) {
  const [isDesktop, setIsDesktop] = useState(false);
  const [scope, setScope] = useState<"full" | "month">("full");
  const [month, setMonth] = useState("");
  const [backups, setBackups] = useState<BackupEntry[] | null>(null);
  const [confirming, setConfirming] = useState("");
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [restorePin, setRestorePin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [okMsg, setOkMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/desktop/backup");
      const data = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!res.ok) {
        setMsg(String(data.error || "Could not load backups."));
        return;
      }
      setBackups((data.backups as BackupEntry[]) || []);
    } catch {
      setMsg("Could not reach the till server. Please try again.");
    }
  }, []);

  useEffect(() => {
    const desktop = Boolean(
      (window as unknown as { __TAURI__?: unknown }).__TAURI__,
    );
    setIsDesktop(desktop);
    if (
      desktop &&
      role !== null &&
      (DATA_RESET_ROLES as readonly string[]).includes(role)
    ) {
      void load();
    }
  }, [load, role]);

  if (
    !isDesktop ||
    role === null ||
    !(DATA_RESET_ROLES as readonly string[]).includes(role)
  ) {
    return null;
  }

  const post = async (payload: Record<string, unknown>) => {
    const res = await fetch("/api/desktop/backup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!res.ok) {
      throw new Error(String(data.error || "Something went wrong. Please try again."));
    }
    return data;
  };

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    setOkMsg("");
    try {
      const data = await post(
        scope === "full"
          ? { action: "create", scope: "full" }
          : { action: "create", scope: "month", month },
      );
      setOkMsg("Backup made: " + String(data.file || ""));
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not make the backup.");
    } finally {
      setBusy(false);
    }
  };

  const restore = async (file: string) => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    setOkMsg("");
    try {
      const data = await post({
        action: "restore",
        file,
        confirm: true,
        pin: restorePin,
      });
      const inserted =
        typeof data.inserted === "number"
          ? " " + data.inserted.toLocaleString("en-PK") + " rows brought back."
          : "";
      setOkMsg(
        "Restored from " +
          file +
          "." +
          inserted +
          " (Safety backup of the previous data: " +
          String(data.autoBackup || "") +
          ")",
      );
      setConfirming("");
      setConfirmChecked(false);
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not restore the backup.");
    } finally {
      setBusy(false);
      setRestorePin("");
    }
  };

  return (
    <section
      id="desktop-backup"
      className="panel-sheen rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl"
    >
      <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-ink">
        Backup
      </h2>
      <p className="mb-3 text-sm text-muted">
        Make a safety copy of your data, and bring it back any time. Before
        any restore, the app first backs up the current data automatically.
      </p>

      <p className="mb-2 text-sm font-bold text-ink">Make a backup</p>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
          <input
            type="radio"
            name="desktop-backup-scope"
            checked={scope === "full"}
            onChange={() => setScope("full")}
            className="h-4 w-4"
          />
          All time (full)
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink">
          <input
            type="radio"
            name="desktop-backup-scope"
            checked={scope === "month"}
            onChange={() => setScope("month")}
            className="h-4 w-4"
          />
          One month
        </label>
        {scope === "month" && (
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            aria-label="Month to back up"
            className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
          />
        )}
      </div>
      <button
        type="button"
        onClick={() => void create()}
        disabled={busy || (scope === "month" && !month)}
        className="mt-3 rounded-lg bg-(--desi-accent) px-5 py-2.5 text-sm font-semibold text-(--desi-on-accent) transition hover:bg-(--desi-accent-hover) disabled:opacity-50"
      >
        Make backup
      </button>

      <p className="mb-2 mt-5 text-sm font-bold text-ink">Your backups</p>
      {backups === null && !msg && (
        <p className="text-sm text-muted">Loading…</p>
      )}
      {backups !== null && backups.length === 0 && (
        <p className="text-sm text-muted">No backups yet. Make one above.</p>
      )}
      <div className="space-y-2">
        {(backups || []).map((b) => (
          <div
            key={b.file}
            className="rounded-lg border border-line bg-panel p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-ink">{scopeLabel(b)}</span>
              <span className="text-xs text-faint">
                {new Date(b.createdAt).toLocaleString("en-PK")} ·{" "}
                {sizeLabel(b.sizeBytes)}
              </span>
              <span className="ml-auto">
                {confirming === b.file ? null : (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirming(b.file);
                      setConfirmChecked(false);
                    }}
                    disabled={busy}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold text-ink transition hover:bg-raised disabled:opacity-50"
                  >
                    {b.scope === "month" ? "Import" : "Restore"}
                  </button>
                )}
              </span>
            </div>
            <p className="mt-1 break-all text-xs text-faint">{b.file}</p>
            {confirming === b.file && (
              <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                <p className="text-sm font-semibold text-amber-400">
                  {b.scope === "month"
                    ? "This brings back that month's orders, payments, stock movements, demands, attendance and expenses. Rows already here are kept — nothing is deleted. Menu, stock and recipes are not touched."
                    : "This replaces ALL current data with this backup (data and structure from backup time). Your current data is backed up first automatically, so you can come back."}
                </p>
                <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(e) => setConfirmChecked(e.target.checked)}
                    className="mt-0.5 h-4 w-4"
                  />
                  I understand. Back up my current data first, then{" "}
                  {b.scope === "month" ? "import" : "restore"} this backup.
                </label>
                <label className="mt-3 block">
                  <span className="mb-1 block text-sm font-semibold text-ink">
                    Your PIN
                  </span>
                  <input
                    type="password"
                    inputMode="numeric"
                    value={restorePin}
                    onChange={(e) => setRestorePin(e.target.value)}
                    placeholder="PIN"
                    autoComplete="off"
                    aria-label="Your PIN"
                    className="rounded-lg border border-line bg-panel px-3 py-2.5 text-sm font-semibold text-ink outline-none"
                  />
                </label>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void restore(b.file)}
                    disabled={
                      busy ||
                      !confirmChecked ||
                      !/^\\d{4,6}$/.test(restorePin)
                    }
                    className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
                  >
                    {b.scope === "month" ? "Import now" : "Restore now"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming("")}
                    disabled={busy}
                    className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink transition hover:bg-raised disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {okMsg && (
        <p className="mt-3 text-sm font-medium text-emerald-400">{okMsg}</p>
      )}
      {msg && <p className="mt-3 text-sm font-medium text-red-400">{msg}</p>}
    </section>
  );
}
`;

const SETTINGS_IMPORT_ANCHOR = `import DesktopSyncCard from "./DesktopSyncCard";`;
const SETTINGS_IMPORT_NEW = `import DesktopSyncCard from "./DesktopSyncCard";
import DesktopDataResetCard from "./DesktopDataResetCard";
import DesktopBackupCard from "./DesktopBackupCard";
import DesktopMonthClosingCard from "./DesktopMonthClosingCard";
import DesktopStockZeroCard from "./DesktopStockZeroCard";`;
const SETTINGS_USE_ANCHOR = `      <DesktopSyncCard />`;
const SETTINGS_USE_NEW = `      <DesktopSyncCard />
      <DesktopDataResetCard role={role} />
      <DesktopBackupCard role={role} />
      <DesktopMonthClosingCard role={role} />
      <DesktopStockZeroCard role={role} />`;
// Incremental wiring for a tree patched by the earlier version
// of this script (backup card added Nov 29 2026).
const BACKUP_IMPORT_ANCHOR = `import DesktopMonthClosingCard from "./DesktopMonthClosingCard";`;
const BACKUP_IMPORT_NEW = `import DesktopBackupCard from "./DesktopBackupCard";
import DesktopMonthClosingCard from "./DesktopMonthClosingCard";`;
const BACKUP_USE_ANCHOR = `      <DesktopMonthClosingCard role={role} />`;
const BACKUP_USE_NEW = `      <DesktopBackupCard role={role} />
      <DesktopMonthClosingCard role={role} />`;
// Incremental wiring for a tree patched by the earlier version
// of this script (stock zero card added Dec 3 2026).
const STOCKZERO_IMPORT_ANCHOR = `import DesktopMonthClosingCard from "./DesktopMonthClosingCard";`;
const STOCKZERO_IMPORT_NEW = `import DesktopMonthClosingCard from "./DesktopMonthClosingCard";
import DesktopStockZeroCard from "./DesktopStockZeroCard";`;
const STOCKZERO_USE_ANCHOR = `      <DesktopMonthClosingCard role={role} />`;
const STOCKZERO_USE_NEW = `      <DesktopMonthClosingCard role={role} />
      <DesktopStockZeroCard role={role} />`;

function read(file) {
  try {
    // Normalize CRLF -> LF first (Windows runner / build PC clone
    // with autocrlf on — the v0.1.22 lesson).
    return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  } catch (e) {
    console.error(`PATCH FAILED: cannot read ${file}: ${e.message}`);
    process.exit(1);
  }
}

function count(src, anchor) {
  return src.split(anchor).length - 1;
}

function fileDone(file, marker) {
  return existsSync(file) && read(file).includes(marker);
}

let settings = read(settingsFile);
let appShell = read(appShellFile);

const settingsDone = settings.includes("DesktopDataResetCard");
const backupSettingsDone = settings.includes("DesktopBackupCard");
const settingsStockZeroDone = settings.includes("DesktopStockZeroCard");
const resetRouteDone = fileDone(resetRouteFile, "desktop.data_reset");
const monthRouteDone = fileDone(monthRouteFile, "desktop.month_close");
const resetCardDone = fileDone(resetCardFile, "desktop-data-reset");
// Clarity pass (owner, Nov 29 2026): the reset card was rewritten
// (steps + preset). An older card from this script is ours —
// overwrite it with the clear version.
const resetCardCurrent = fileDone(resetCardFile, "Orders history only");
const monthCardDone = fileDone(monthCardFile, "desktop-month-closing");
const backupRouteDone = fileDone(backupRouteFile, "desktop.backup_create");
const backupCardDone = fileDone(backupCardFile, "desktop-backup");
// Stock Zero (owner order, Dec 3 2026): owner + manager only.
// Files from the older version of this script are ours —
// overwrite them with the stock-zero versions when the
// currency markers are missing.
const stockZeroRouteDone = fileDone(stockZeroRouteFile, "desktop.stock_zero");
const stockZeroCardDone = fileDone(stockZeroCardFile, "desktop-stock-zero");
// Roles widening (owner order, Nov 30 2026): manager + cashier
// get Data Reset too, behind type-RESET + own PIN. Files from
// the older version of this script are ours — overwrite them
// with the widened versions when the currency markers are
// missing.
// Month Closing widening (owner order, Nov 30 2026 ~04:48):
// manager + cashier get Month Closing too, behind own PIN on
// the close. Same overwrite-when-stale pattern: the widened
// month route/card/lib/page carry MONTH_CLOSING_ROLES (the
// page: the DesktopMonthClosingCard import) as the currency
// marker.
const rolesLibDone = fileDone(rolesLibFile, "DATA_RESET_ROLES");
const rolesLibCurrent = fileDone(rolesLibFile, "MONTH_CLOSING_ROLES");
const rolesLibStockZeroCurrent = fileDone(rolesLibFile, "STOCK_ZERO_ROLES");
const dataResetPageDone = fileDone(dataResetPageFile, "DataResetPage");
const dataResetPageCurrent = fileDone(
  dataResetPageFile,
  "DesktopMonthClosingCard",
);
const dataResetPageStockZeroCurrent = fileDone(
  dataResetPageFile,
  "DesktopStockZeroCard",
);
const resetRouteCurrent = fileDone(resetRouteFile, "verifyOwnPin");
const backupRouteCurrent = fileDone(backupRouteFile, "verifyOwnPin");
const resetCardRolesCurrent = fileDone(resetCardFile, "Type RESET to confirm");
const backupCardCurrent = fileDone(backupCardFile, "restorePin");
const monthRouteCurrent = fileDone(monthRouteFile, "MONTH_CLOSING_ROLES");
const monthCardCurrent = fileDone(monthCardFile, "MONTH_CLOSING_ROLES");
const appShellDone = appShell.includes('"/data-reset"');

if (
  settingsDone &&
  backupSettingsDone &&
  settingsStockZeroDone &&
  resetRouteDone &&
  resetRouteCurrent &&
  monthRouteDone &&
  monthRouteCurrent &&
  resetCardDone &&
  resetCardCurrent &&
  resetCardRolesCurrent &&
  monthCardDone &&
  monthCardCurrent &&
  backupRouteDone &&
  backupRouteCurrent &&
  backupCardDone &&
  backupCardCurrent &&
  stockZeroRouteDone &&
  stockZeroCardDone &&
  rolesLibDone &&
  rolesLibCurrent &&
  rolesLibStockZeroCurrent &&
  dataResetPageDone &&
  dataResetPageCurrent &&
  dataResetPageStockZeroCurrent &&
  appShellDone
) {
  console.log("Data reset + month closing + backup + stock zero patches already present — skipped.");
  process.exit(0);
}
for (const [file, done, label] of [
  [resetRouteFile, resetRouteDone, "data-reset route"],
  [monthRouteFile, monthRouteDone, "month-closing route"],
  [resetCardFile, resetCardDone, "data reset card"],
  [monthCardFile, monthCardDone, "month closing card"],
  [backupRouteFile, backupRouteDone, "backup route"],
  [backupCardFile, backupCardDone, "backup card"],
  [stockZeroRouteFile, stockZeroRouteDone, "stock zero route"],
  [stockZeroCardFile, stockZeroCardDone, "stock zero card"],
  [rolesLibFile, rolesLibDone, "data reset roles lib"],
  [dataResetPageFile, dataResetPageDone, "data reset page"],
]) {
  if (existsSync(file) && !done) {
    console.error(
      `PATCH FAILED: ${file} exists but is not ours (${label}). Upstream changed — review manually.`,
    );
    process.exit(1);
  }
}

// Validate every anchor before writing anything.
if (!settingsDone) {
  for (const [name, anchor] of [
    ["Settings import anchor", SETTINGS_IMPORT_ANCHOR],
    ["Settings usage anchor", SETTINGS_USE_ANCHOR],
  ]) {
    const n = count(settings, anchor);
    if (n !== 1) {
      console.error(
        `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Did patch-sync-settings.mjs run first? Upstream changed — review manually.`,
      );
      process.exit(1);
    }
  }
} else if (!backupSettingsDone) {
  for (const [name, anchor] of [
    ["Backup import anchor", BACKUP_IMPORT_ANCHOR],
    ["Backup usage anchor", BACKUP_USE_ANCHOR],
  ]) {
    const n = count(settings, anchor);
    if (n !== 1) {
      console.error(
        `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Upstream changed — review manually.`,
      );
      process.exit(1);
    }
  }
}
if (settingsDone && !settingsStockZeroDone) {
  for (const [name, anchor] of [
    ["Stock zero import anchor", STOCKZERO_IMPORT_ANCHOR],
    ["Stock zero usage anchor", STOCKZERO_USE_ANCHOR],
  ]) {
    const n = count(settings, anchor);
    if (n !== 1) {
      console.error(
        `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Upstream changed — review manually.`,
      );
      process.exit(1);
    }
  }
}

// Sidebar entry for the /data-reset page (owner order,
// Nov 30 2026): the cashier cannot open full Settings, so
// Data Reset gets its own nav entry — the /printers pattern.
// Anchored on the Printers nav line + its NAV_ROLES line.
const NAV_ITEM_ANCHOR = `  { href: "/printers", label: "Printers", icon: IconSettings },`;
const NAV_ITEM_NEW = `  { href: "/printers", label: "Printers", icon: IconSettings },
  // Desktop-only Data Reset (owner order, Nov 30 2026): the
  // cashier cannot open full Settings, so the reset + backup
  // cards also live on their own page — the /printers
  // pattern. The page + APIs gate DATA_RESET_ROLES.
  { href: "/data-reset", label: "Data Reset", icon: IconSettings },`;
const NAV_ROLES_ANCHOR = `  "/printers": ["owner", "supervisor", "manager", "cashier"],`;
const NAV_ROLES_NEW = `  "/printers": ["owner", "supervisor", "manager", "cashier"],
  "/data-reset": ["owner", "supervisor", "manager", "cashier"],`;
if (!appShellDone) {
  for (const [name, anchor] of [
    ["AppShell nav item anchor", NAV_ITEM_ANCHOR],
    ["AppShell nav roles anchor", NAV_ROLES_ANCHOR],
  ]) {
    const n = count(appShell, anchor);
    if (n !== 1) {
      console.error(
        `PATCH FAILED: expected exactly 1 match of the ${name}, found ${n}. Upstream changed — review manually.`,
      );
      process.exit(1);
    }
  }
}

if (!settingsDone) {
  settings = settings.replace(SETTINGS_IMPORT_ANCHOR, SETTINGS_IMPORT_NEW);
  settings = settings.replace(SETTINGS_USE_ANCHOR, SETTINGS_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("Data reset + backup + month closing cards wired into Settings page.");
} else if (!backupSettingsDone) {
  settings = settings.replace(BACKUP_IMPORT_ANCHOR, BACKUP_IMPORT_NEW);
  settings = settings.replace(BACKUP_USE_ANCHOR, BACKUP_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("Backup card wired into Settings page.");
}
if (settingsDone && !settingsStockZeroDone) {
  settings = settings.replace(STOCKZERO_IMPORT_ANCHOR, STOCKZERO_IMPORT_NEW);
  settings = settings.replace(STOCKZERO_USE_ANCHOR, STOCKZERO_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("Stock zero card wired into Settings page.");
}
if (!rolesLibDone || !rolesLibCurrent || !rolesLibStockZeroCurrent) {
  mkdirSync(dirname(rolesLibFile), { recursive: true });
  writeFileSync(rolesLibFile, ROLES_LIB);
  console.log("Data reset roles lib written.");
}
if (!resetRouteDone || !resetRouteCurrent) {
  mkdirSync(dirname(resetRouteFile), { recursive: true });
  writeFileSync(resetRouteFile, RESET_ROUTE);
  console.log("Data reset API route written.");
}
if (!monthRouteDone || !monthRouteCurrent) {
  mkdirSync(dirname(monthRouteFile), { recursive: true });
  writeFileSync(monthRouteFile, MONTH_ROUTE);
  console.log("Month closing API route written.");
}
if (!backupRouteDone || !backupRouteCurrent) {
  mkdirSync(dirname(backupRouteFile), { recursive: true });
  writeFileSync(backupRouteFile, BACKUP_ROUTE);
  console.log("Backup API route written.");
}
if (!resetCardDone || !resetCardCurrent || !resetCardRolesCurrent) {
  writeFileSync(resetCardFile, RESET_CARD);
  console.log("DesktopDataResetCard.tsx written.");
}
if (!monthCardDone || !monthCardCurrent) {
  writeFileSync(monthCardFile, MONTH_CARD);
  console.log("DesktopMonthClosingCard.tsx written.");
}
if (!backupCardDone || !backupCardCurrent) {
  writeFileSync(backupCardFile, BACKUP_CARD);
  console.log("DesktopBackupCard.tsx written.");
}
if (!stockZeroRouteDone) {
  mkdirSync(dirname(stockZeroRouteFile), { recursive: true });
  writeFileSync(stockZeroRouteFile, STOCK_ZERO_ROUTE);
  console.log("Stock zero API route written.");
}
if (!stockZeroCardDone) {
  writeFileSync(stockZeroCardFile, STOCK_ZERO_CARD);
  console.log("DesktopStockZeroCard.tsx written.");
}
if (!dataResetPageDone || !dataResetPageCurrent || !dataResetPageStockZeroCurrent) {
  mkdirSync(dirname(dataResetPageFile), { recursive: true });
  writeFileSync(dataResetPageFile, DATA_RESET_PAGE);
  console.log("Data reset page written.");
}
if (!appShellDone) {
  appShell = appShell.replace(NAV_ITEM_ANCHOR, NAV_ITEM_NEW);
  appShell = appShell.replace(NAV_ROLES_ANCHOR, NAV_ROLES_NEW);
  writeFileSync(appShellFile, appShell);
  console.log("Data Reset sidebar entry wired into AppShell.");
}
console.log("Data reset + month closing + backup + stock zero patches done.");
