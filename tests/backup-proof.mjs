// Item 20 proof: Backup + Import against the standalone server
// on kkr_backup_test (desktop first-run state). Ground truth via
// psql as superuser; API via fetch (redirect: manual).
import { execFileSync } from "node:child_process";

const BASE = "http://127.0.0.1:3201";
let pass = 0, fail = 0;
const check = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.log("FAIL", name, extra); }
};

function psql(sql) {
  return execFileSync(
    "psql",
    ["-h", "127.0.0.1", "-p", "55434", "-U", "postgres", "-d", "kkr_backup_test", "-At", "-c", sql],
    { env: { ...process.env, PGPASSWORD: "synctestpw123" }, encoding: "utf8" },
  ).trim();
}
function snapshot() {
  const [orders, items, payments, grand, paid] = psql(
    "SELECT (SELECT count(*) FROM orders) || '|' || (SELECT count(*) FROM order_items) || '|' || (SELECT count(*) FROM order_payments) || '|' || (SELECT COALESCE(sum(grand_total_paisa),0) FROM orders) || '|' || (SELECT COALESCE(sum(amount_paisa),0) FROM order_payments);",
  ).split("|").map(Number);
  return { orders, items, payments, grand, paid };
}
async function login(email, password) {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    redirect: "manual",
  });
  const cookie = res.headers.get("set-cookie") || "";
  return { status: res.status, cookie: cookie.split(";")[0] };
}
async function call(cookie, path, body) {
  const res = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const owner = await login("owner@kkr.local", "KkrOwner123!");
check("owner login", owner.status === 200, "status=" + owner.status);

const before = snapshot();
console.log("before:", JSON.stringify(before));
check("seed has orders", before.orders > 0);

// 1) Month backup for 2026-11
let r = await call(owner.cookie, "/api/desktop/backup", { action: "create", scope: "month", month: "2026-11" });
check("month backup created", r.status === 200 && !!r.data.file, JSON.stringify(r.data).slice(0, 200));
const monthFile = r.data.file;
check("month backup counts orders", r.data.counts?.orders === before.orders, JSON.stringify(r.data.counts));

// 2) Delete that month's orders via Data Reset
r = await call(owner.cookie, "/api/desktop/data-reset", {
  action: "reset",
  categories: ["orders"],
  range: { kind: "range", from: "2026-11-01", to: "2026-11-30" },
});
check("reset month orders", r.status === 200, JSON.stringify(r.data).slice(0, 200));
let now = snapshot();
check("orders gone after reset", now.orders === 0 && now.items === 0 && now.payments === 0, JSON.stringify(now));

// 3) Restore without confirm -> 400, nothing changes
r = await call(owner.cookie, "/api/desktop/backup", { action: "restore", file: monthFile });
check("restore without confirm refused", r.status === 400, "status=" + r.status);
now = snapshot();
check("still empty after refused restore", now.orders === 0);

// 4) Import the month backup -> exact counts + paisa sums back
r = await call(owner.cookie, "/api/desktop/backup", { action: "restore", file: monthFile, confirm: true });
check("month import ok", r.status === 200, JSON.stringify(r.data).slice(0, 300));
check("auto safety backup taken", typeof r.data.autoBackup === "string" && r.data.autoBackup.includes("before-restore"), JSON.stringify(r.data).slice(0, 200));
now = snapshot();
check("counts+sums EXACT after import",
  now.orders === before.orders && now.items === before.items && now.payments === before.payments && now.grand === before.grand && now.paid === before.paid,
  JSON.stringify(now));

// 5) Import again -> ON CONFLICT DO NOTHING (0 new rows)
r = await call(owner.cookie, "/api/desktop/backup", { action: "restore", file: monthFile, confirm: true });
check("re-import ok", r.status === 200, JSON.stringify(r.data).slice(0, 200));
check("re-import inserts 0", r.data.inserted === 0, "inserted=" + r.data.inserted);
now = snapshot();
check("counts unchanged after re-import", now.orders === before.orders && now.grand === before.grand);

// 6) Full backup -> wipe everything -> restore -> exact
r = await call(owner.cookie, "/api/desktop/backup", { action: "create", scope: "full" });
check("full backup created", r.status === 200 && !!r.data.file, JSON.stringify(r.data).slice(0, 200));
const fullFile = r.data.file;
r = await call(owner.cookie, "/api/desktop/data-reset", {
  action: "reset",
  categories: ["all"],
  range: { kind: "total" },
});
check("total reset ok", r.status === 200, JSON.stringify(r.data).slice(0, 200));
now = snapshot();
check("wiped", now.orders === 0 && now.items === 0, JSON.stringify(now));
r = await call(owner.cookie, "/api/desktop/backup", { action: "restore", file: fullFile, confirm: true });
check("full restore ok", r.status === 200, JSON.stringify(r.data).slice(0, 300));
now = snapshot();
check("counts+sums EXACT after full restore",
  now.orders === before.orders && now.items === before.items && now.payments === before.payments && now.grand === before.grand && now.paid === before.paid,
  JSON.stringify(now));

// 7) List backups
r = await call(owner.cookie, "/api/desktop/backup");
const files = (r.data.backups || []).map((b) => b.file);
check("list shows month + full + safety backups",
  files.includes(monthFile) && files.includes(fullFile) && files.some((f) => f.includes("before-restore")),
  files.join(",").slice(0, 300));

// 8) Cashier gets 403 on create + restore + list
const cashier = await login("abdulhannan@kkrrestaurant.com", "CashierTest123!");
check("cashier login", cashier.status === 200, "status=" + cashier.status);
r = await call(cashier.cookie, "/api/desktop/backup", { action: "create", scope: "full" });
check("cashier create 403", r.status === 403, "status=" + r.status);
r = await call(cashier.cookie, "/api/desktop/backup", { action: "restore", file: fullFile, confirm: true });
check("cashier restore 403", r.status === 403, "status=" + r.status);
r = await call(cashier.cookie, "/api/desktop/backup");
check("cashier list 403", r.status === 403, "status=" + r.status);
now = snapshot();
check("data intact after cashier attempts", now.orders === before.orders && now.grand === before.grand);

// 9) Log rows exist (full restore time-travels the log table to
// backup time, so backup_full itself is replaced by restore_full)
const logCount = Number(psql("SELECT count(*) FROM data_reset_log WHERE range_kind LIKE 'backup%' OR range_kind LIKE 'restore%';"));
check("backup/restore logged", logCount >= 4, "logCount=" + logCount);

// 10) Bad filename refused
r = await call(owner.cookie, "/api/desktop/backup", { action: "restore", file: "../../etc/passwd", confirm: true });
check("path traversal refused", r.status === 400, "status=" + r.status);

console.log(`\nPROOF RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
