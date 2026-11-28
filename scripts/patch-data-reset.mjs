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
//      + a data_reset_log row). Owner role only.
//   2. GET/POST /api/desktop/month-closing — month list with
//      summaries (stored for closed months, live-computed for
//      open ones) + close a past month. Owner role only.
//   3. Settings cards DesktopDataResetCard +
//      DesktopMonthClosingCard (render nothing in a normal
//      browser — window.__TAURI__ exists only in the shell —
//      and nothing for non-owner roles).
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

export const dynamic = "force-dynamic";

// Desktop-only Data Reset (KKR Desktop POS shell; owner, Nov 29).
// POST { action: "preview" | "reset", categories: [...],
//        range: { kind: "day" | "range" | "total", from?, to? } }
//
// Safety contract:
//   * Owner role only (API + UI).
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
  | { action: "preview" | "reset"; categories: CategoryKey[]; range: ResetRange }
  | { error: string } {
  const action = body.action;
  if (action !== "preview" && action !== "reset") {
    return { error: "action must be preview or reset" };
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
    return { action, categories, range: { kind, from, to: from } };
  }
  if (kind === "range") {
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to)) {
      return { error: "Pick both dates" };
    }
    if (from > to) return { error: "From date is after To date" };
    return { action, categories, range: { kind, from, to } };
  }
  return { action, categories, range: { kind, from: null, to: null } };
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
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const { action, categories, range } = parsed;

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

export const dynamic = "force-dynamic";

// Desktop-only Month Closing (KKR Desktop POS shell; owner,
// Nov 29): reports per month + a month lock that Data Reset
// must respect. GET lists every month that has data (newest
// first) with its summary — closed months show the summary
// frozen at close time, open months show live numbers. POST
// { month: "YYYY-MM" } closes a past month. Owner role only.
// Injected at build time by scripts/patch-data-reset.mjs
// (kr-desktop-app repo). Live never carries this route.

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
  const denied = await requireRole(session, ["owner"]);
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
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const month = typeof body.month === "string" ? body.month : "";
  if (!MONTH_RE.test(month)) return badRequest("month must be YYYY-MM");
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
// Settings — choose WHAT to wipe (orders / stock movements /
// demands / attendance / expenses & session money / all) and
// WHICH dates (one day / date range / everything), preview the
// exact row counts, then confirm. A full pg_dump backup is
// taken before anything is deleted; closed months are never
// touched. Master data (recipes, menu, items, users, settings)
// is never deleted. Owner role only; renders nothing in a
// normal browser. Injected at build time by
// scripts/patch-data-reset.mjs (kr-desktop-app repo).

import { useEffect, useState } from "react";

const CATEGORIES: { key: string; label: string }[] = [
  { key: "orders", label: "Orders (with items, payments, KOTs)" },
  { key: "stock", label: "Stock movements" },
  { key: "demands", label: "Demands" },
  { key: "attendance", label: "Attendance" },
  { key: "money", label: "Expenses & session money" },
];

const TABLE_LABELS: Record<string, string> = {
  orders: "Orders",
  order_items: "Order items",
  order_payments: "Payments",
  order_counters: "Order counters",
  token_counters: "Token counters",
  stock_movements: "Stock movements",
  pool_transactions: "Pool transactions",
  stock_demands: "Demands",
  attendance_records: "Attendance records",
  attendance_punches: "Attendance punches",
  till_expenses: "Till expenses",
  till_receipts: "Till receipts",
  expenses: "Expenses",
  expense_recurring_drafts: "Expense drafts",
  khata_entries: "Khata entries",
  rider_payments: "Rider payments",
  rider_settlements: "Rider settlements",
  till_sessions: "Till sessions",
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
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [result, setResult] = useState<ResetResult | null>(null);

  useEffect(() => {
    setIsDesktop(
      Boolean((window as unknown as { __TAURI__?: unknown }).__TAURI__),
    );
  }, []);

  if (!isDesktop || role !== "owner") return null;

  const allSelected = selected.length === CATEGORIES.length;
  const toggle = (key: string) => {
    setPreview(null);
    setResult(null);
    setConfirmChecked(false);
    setSelected((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };
  const toggleAll = () => {
    setPreview(null);
    setResult(null);
    setConfirmChecked(false);
    setSelected(allSelected ? [] : CATEGORIES.map((c) => c.key));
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
      }
    } catch {
      setMsg("Could not reach the till server. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const countRows = (counts: Record<string, number>) =>
    Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([table, n]) => (
        <li key={table} className="flex justify-between gap-4">
          <span>{TABLE_LABELS[table] || table}</span>
          <span className="font-semibold text-ink">{n.toLocaleString("en-PK")}</span>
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
        Wipe transactional history by category and date. A full backup is
        taken first — if the backup fails, nothing is deleted. Recipes,
        menu, items, users and settings are never touched, and closed
        months are always protected.
      </p>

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
            className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-ink"
          >
            <input
              type="checkbox"
              checked={selected.includes(c.key)}
              onChange={() => toggle(c.key)}
              className="h-4 w-4"
            />
            {c.label}
          </label>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-4">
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

      <div className="mt-4 flex flex-wrap gap-2">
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
            This will delete {preview.totalRows.toLocaleString("en-PK")} rows:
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
          <button
            type="button"
            onClick={() => void call("reset")}
            disabled={busy || !confirmChecked}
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
            {countRows(result.deleted)}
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

const MONTH_CARD = `"use client";

// Desktop app only (KKR Desktop POS shell): Month Closing card
// in Settings — every month that has data, newest first, with
// its summary (orders, sales, payments by method, expenses,
// stock, khata opening/closing). Closing a month freezes its
// summary and protects it from Data Reset. Owner role only;
// renders nothing in a normal browser. Injected at build time
// by scripts/patch-data-reset.mjs (kr-desktop-app repo).

import { useCallback, useEffect, useState } from "react";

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
    if (desktop && role === "owner") void load();
  }, [load, role]);

  if (!isDesktop || role !== "owner") return null;

  const close = async (month: string) => {
    if (busy) return;
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/desktop/month-closing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month }),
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
                      <button
                        type="button"
                        onClick={() => void close(m.month)}
                        disabled={busy}
                        className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-red-500 disabled:opacity-50"
                      >
                        Confirm close
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirming("")}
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

const SETTINGS_IMPORT_ANCHOR = `import DesktopSyncCard from "./DesktopSyncCard";`;
const SETTINGS_IMPORT_NEW = `import DesktopSyncCard from "./DesktopSyncCard";
import DesktopDataResetCard from "./DesktopDataResetCard";
import DesktopMonthClosingCard from "./DesktopMonthClosingCard";`;
const SETTINGS_USE_ANCHOR = `      <DesktopSyncCard />`;
const SETTINGS_USE_NEW = `      <DesktopSyncCard />
      <DesktopDataResetCard role={role} />
      <DesktopMonthClosingCard role={role} />`;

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

const settingsDone = settings.includes("DesktopDataResetCard");
const resetRouteDone = fileDone(resetRouteFile, "desktop.data_reset");
const monthRouteDone = fileDone(monthRouteFile, "desktop.month_close");
const resetCardDone = fileDone(resetCardFile, "desktop-data-reset");
const monthCardDone = fileDone(monthCardFile, "desktop-month-closing");

if (settingsDone && resetRouteDone && monthRouteDone && resetCardDone && monthCardDone) {
  console.log("Data reset + month closing patches already present — skipped.");
  process.exit(0);
}
for (const [file, done, label] of [
  [resetRouteFile, resetRouteDone, "data-reset route"],
  [monthRouteFile, monthRouteDone, "month-closing route"],
  [resetCardFile, resetCardDone, "data reset card"],
  [monthCardFile, monthCardDone, "month closing card"],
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
}

if (!settingsDone) {
  settings = settings.replace(SETTINGS_IMPORT_ANCHOR, SETTINGS_IMPORT_NEW);
  settings = settings.replace(SETTINGS_USE_ANCHOR, SETTINGS_USE_NEW);
  writeFileSync(settingsFile, settings);
  console.log("Data reset + month closing cards wired into Settings page.");
}
if (!resetRouteDone) {
  mkdirSync(dirname(resetRouteFile), { recursive: true });
  writeFileSync(resetRouteFile, RESET_ROUTE);
  console.log("Data reset API route written.");
}
if (!monthRouteDone) {
  mkdirSync(dirname(monthRouteFile), { recursive: true });
  writeFileSync(monthRouteFile, MONTH_ROUTE);
  console.log("Month closing API route written.");
}
if (!resetCardDone) {
  writeFileSync(resetCardFile, RESET_CARD);
  console.log("DesktopDataResetCard.tsx written.");
}
if (!monthCardDone) {
  writeFileSync(monthCardFile, MONTH_CARD);
  console.log("DesktopMonthClosingCard.tsx written.");
}
console.log("Data reset + month closing patches done.");
