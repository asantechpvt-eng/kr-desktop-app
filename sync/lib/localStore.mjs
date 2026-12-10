// Local store — the desktop's mirror of the local Postgres tables the
// sync engine is allowed to touch. Implemented as a JSON file so the
// engine runs with Node built-ins only (no pg driver); in production the
// SAME shape is applied to local Postgres via psql (see applyToPostgresSql
// below — SQL is generated, never hand-edited per item).
//
// CLOUD WINS for master data. Tables/columns touched on PULL:
//   menu_items: id (key), category_id, name, name_ur, description,
//     price_paisa, is_available, sort_order, updated_at — UPSERT by id.
//     Rows deleted on the cloud are NOT deleted locally (a sale may still
//     reference them); they are marked is_available=false instead.
//   item_variants: id (key), item_id, name, price_paisa,
//     price_delta_paisa, sort_order — UPSERT by id, scoped to item.
//   sync_stock_snapshot (sync-only table, NOT the ledger): ingredient_id,
//     branch_id, quantity, stock_value_paisa, low_stock, synced_at —
//     REPLACE per branch. The append-only inventory ledger is NEVER
//     written by pull; stock adjustments are cloud-owned, local stock
//     moves only when the local POS sells/pays (its own code path).
// NEVER touched by pull: orders, order_items, order_payments,
// till_sessions, till_expenses, till_receipts — a sale punched offline
// keeps its sold price even if the cloud price moved (till wins).
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Resolve a bundled Postgres tool (see bridge.mjs pgTool): the
// desktop shell passes DESKTOP_PG_BIN; the bundled bin dir is not
// on the Windows PATH, so a bare "psql" spawn fails there.
function pgTool(name) {
  const dir = process.env.DESKTOP_PG_BIN;
  if (!dir) return name;
  return path.join(dir, process.platform === "win32" ? `${name}.exe` : name);
}

export async function readLocalStore(storePath) {
  try {
    const raw = JSON.parse(await readFile(storePath, "utf8"));
    return { items: [], variants: [], stockSnapshot: [], orders: [], ...raw };
  } catch {
    return { items: [], variants: [], stockSnapshot: [], orders: [] };
  }
}

export async function writeLocalStore(storePath, store) {
  await mkdir(path.dirname(storePath), { recursive: true });
  await writeFile(storePath, JSON.stringify(store) + "\n", "utf8"); // compact: rewritten often, pretty-print only costs disk/AV time
}

// Apply cloud master data. Returns { itemsUpserted, variantsUpserted, stockRows, priceChanges: [{id,name,oldPaisa,newPaisa}] }.
// `orders` in the store are deliberately untouched — sold prices never move.
export function applyMasterData(store, { items = [], stock = [] }, branchId, opts = {}) {
  const priceChanges = [];
  let itemsUpserted = 0;
  let variantsUpserted = 0;
  const itemById = new Map(store.items.map((i) => [i.id, i]));
  for (const ci of opts.menu === false ? [] : items) {
    const local = itemById.get(ci.id);
    const row = {
      id: ci.id,
      category_id: ci.category_id ?? local?.category_id ?? null,
      name: ci.name,
      name_ur: ci.name_ur ?? local?.name_ur ?? null,
      description: ci.description ?? local?.description ?? null,
      price_paisa: ci.price_paisa,
      is_available: ci.is_available ?? true,
      sort_order: ci.sort_order ?? local?.sort_order ?? 0,
      updated_at: ci.updated_at ?? new Date().toISOString(),
    };
    if (local && local.price_paisa !== row.price_paisa) {
      priceChanges.push({ id: ci.id, name: ci.name, oldPaisa: local.price_paisa, newPaisa: row.price_paisa });
    }
    if (local) Object.assign(local, row); else store.items.push(row);
    itemsUpserted++;
    for (const v of ci.variants || []) {
      const vi = store.variants.findIndex((x) => x.id === v.id);
      const vrow = { id: v.id, item_id: ci.id, name: v.name, price_paisa: v.price_paisa, price_delta_paisa: v.price_delta_paisa ?? 0, sort_order: v.sort_order ?? 0 };
      if (vi >= 0) Object.assign(store.variants[vi], vrow); else store.variants.push(vrow);
      variantsUpserted++;
    }
  }
  // Stock snapshot: replace this branch's rows wholesale (reference only).
  // Skipped entirely when the caller proved the payload unchanged —
  // replacing with [] here would wipe the mirror.
  if (opts.stock === false) {
    return { itemsUpserted, variantsUpserted, stockRows: 0, priceChanges };
  }
  store.stockSnapshot = store.stockSnapshot.filter((s) => s.branch_id !== branchId);
  for (const s of stock) {
    store.stockSnapshot.push({
      ingredient_id: s.ingredient_id ?? s.id,
      branch_id: branchId,
      quantity: s.quantity ?? s.stock_qty ?? null,
      stock_value_paisa: s.stock_value_paisa ?? null,
      low_stock: !!s.low_stock,
      synced_at: new Date().toISOString(),
    });
  }
  return { itemsUpserted, variantsUpserted, stockRows: stock.length, priceChanges };
}

// SQL the production path runs through `psql` against local Postgres
// (same upsert semantics as applyMasterData above). Returned, not executed,
// so tests can assert on it without a database.
export function applyToPostgresSql({ items = [], stock = [] }, branchId, opts = {}) {
  const esc = (v) => (v === null || v === undefined ? "NULL" : `'${String(v).replace(/'/g, "''")}'`);
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const lines = ["BEGIN;"];
  // Dec 11 2026 (screen hangs): unchanged rows must not be
  // rewritten every cycle. The IS DISTINCT FROM guards mean a
  // pull that changes one price writes one row — no updated_at
  // churn, no dead tuples for autovacuum, no menu row locks
  // held against the POS for rows that did not change. The
  // engine additionally skips whole legs whose payload hash is
  // unchanged (see engine.pull).
  for (const ci of opts.menu === false ? [] : items) {
    lines.push(
      `INSERT INTO menu_items (tenant_id, id, category_id, name, name_ur, description, price_paisa, is_available, sort_order, updated_at) ` +
      `VALUES (current_setting('app.tenant_id')::uuid, ${esc(ci.id)}, ${esc(ci.category_id ?? null)}, ${esc(ci.name)}, ${esc(ci.name_ur ?? null)}, ${esc(ci.description ?? null)}, ${num(ci.price_paisa)}, ${ci.is_available ?? true}, ${num(ci.sort_order)}, now()) ` +
      `ON CONFLICT (id) DO UPDATE SET category_id=EXCLUDED.category_id, name=EXCLUDED.name, name_ur=EXCLUDED.name_ur, description=EXCLUDED.description, price_paisa=EXCLUDED.price_paisa, is_available=EXCLUDED.is_available, sort_order=EXCLUDED.sort_order, updated_at=now() ` +
      `WHERE (menu_items.category_id, menu_items.name, menu_items.name_ur, menu_items.description, menu_items.price_paisa, menu_items.is_available, menu_items.sort_order) ` +
      `IS DISTINCT FROM (EXCLUDED.category_id, EXCLUDED.name, EXCLUDED.name_ur, EXCLUDED.description, EXCLUDED.price_paisa, EXCLUDED.is_available, EXCLUDED.sort_order);`,
    );
    for (const v of ci.variants || []) {
      // A cloud variant can carry a DIFFERENT id than the local row
      // for the same (item, name) — the desktop DB was copied from
      // live while the target may have been seeded separately
      // (proven against staging, Nov 28, 2026: duplicate key on
      // item_variants_tenant_id_item_id_name_key). So: first let the
      // cloud price win on the local row matched by natural key
      // (keeping the local id — local order_items may reference it),
      // then insert only when no natural-key row exists, with the
      // id-conflict update covering the same-id case.
      lines.push(
        `UPDATE item_variants SET price_paisa=${num(v.price_paisa)}, price_delta_paisa=${num(v.price_delta_paisa)}, sort_order=${num(v.sort_order)} ` +
        `WHERE tenant_id = current_setting('app.tenant_id')::uuid AND item_id=${esc(ci.id)} AND name=${esc(v.name)} AND id <> ${esc(v.id)} ` +
        `AND (price_paisa, price_delta_paisa, sort_order) IS DISTINCT FROM (${num(v.price_paisa)}, ${num(v.price_delta_paisa)}, ${num(v.sort_order)});`,
      );
      lines.push(
        `INSERT INTO item_variants (tenant_id, id, item_id, name, price_paisa, price_delta_paisa, sort_order) ` +
        `SELECT current_setting('app.tenant_id')::uuid, ${esc(v.id)}, ${esc(ci.id)}, ${esc(v.name)}, ${num(v.price_paisa)}, ${num(v.price_delta_paisa)}, ${num(v.sort_order)} ` +
        `WHERE NOT EXISTS (SELECT 1 FROM item_variants WHERE tenant_id = current_setting('app.tenant_id')::uuid AND item_id=${esc(ci.id)} AND name=${esc(v.name)} AND id <> ${esc(v.id)}) ` +
        `ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, price_paisa=EXCLUDED.price_paisa, price_delta_paisa=EXCLUDED.price_delta_paisa, sort_order=EXCLUDED.sort_order ` +
        `WHERE (item_variants.name, item_variants.price_paisa, item_variants.price_delta_paisa, item_variants.sort_order) ` +
        `IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.price_paisa, EXCLUDED.price_delta_paisa, EXCLUDED.sort_order);`,
      );
    }
  }
  if (opts.stock !== false) {
    lines.push(`DELETE FROM sync_stock_snapshot WHERE branch_id = ${esc(branchId)};`);
  }
  for (const s of opts.stock === false ? [] : stock) {
    lines.push(
      `INSERT INTO sync_stock_snapshot (ingredient_id, branch_id, quantity, stock_value_paisa, low_stock, synced_at) ` +
      `VALUES (${esc(s.ingredient_id ?? s.id)}, ${esc(branchId)}, ${s.quantity ?? s.stock_qty ?? "NULL"}, ${s.stock_value_paisa ?? "NULL"}, ${s.low_stock ? "TRUE" : "FALSE"}, now());`,
    );
  }
  lines.push("COMMIT;");
  return lines.join("\n");
}

// Execute the pull upserts against the REAL local Postgres via `psql`
// (Phase 3 — no longer asserted-by-construction only). Runs the SAME SQL
// applyToPostgresSql() generates, with app.tenant_id SET first so both
// the INSERT values and any RLS policy see the tenant. ON_ERROR_STOP=1:
// any failure aborts the run loudly — the caller writes nothing.
// The temp SQL file is removed afterwards; the DB password is passed via
// PGPASSWORD env only, never on the command line or in the SQL.
export async function applyPostgresPull(cfg, { items = [], stock = [] }, opts = {}) {
  const db = cfg.localDb;
  if (!db.password) throw new Error("applyPostgresPull: no local DB password (KKR_LOCAL_DB_PASSWORD)");
  const tenantId = cfg.localTenantId || "11111111-1111-1111-1111-111111111111";
  // sync_stock_snapshot is a sync-owned reference table (NOT part of
  // the POS schema — no POS migration creates it). Create it
  // idempotently so a fresh desktop database accepts the pull; no
  // FKs, because branch_id carries the TARGET branch id.
  const snapshotDdl =
    "CREATE TABLE IF NOT EXISTS sync_stock_snapshot (" +
    "ingredient_id uuid, branch_id uuid, quantity numeric, " +
    "stock_value_paisa bigint, low_stock boolean, synced_at timestamptz);\n";
  const sql = `SET app.tenant_id = '${tenantId}';\n` + snapshotDdl + applyToPostgresSql({ items, stock }, cfg.branchId, opts);
  const dir = await mkdtemp(path.join(os.tmpdir(), "kkr-pg-pull-"));
  const sqlFile = path.join(dir, "pull.sql");
  await writeFile(sqlFile, sql, "utf8");
  try {
    await execFileAsync(pgTool("psql"), [
      "-h", db.host, "-p", String(db.port),
      "-U", db.user, "-d", db.database,
      "-v", "ON_ERROR_STOP=1", "-q", "-f", sqlFile,
    ], {
      env: {
        ...process.env,
        PGPASSWORD: db.password,
        PGOPTIONS: "-c statement_timeout=30000 -c lock_timeout=5000",
      },
      timeout: 120_000,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { applied: true, itemsUpserted: items.length, stockRows: stock.length };
}
