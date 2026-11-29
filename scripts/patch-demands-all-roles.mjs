// Desktop-only demands visibility patch (owner, Nov 29 2026:
// "purchaser, owner ya manager, ya cashier jb b system on kry
// to demand show ho jay" — when purchaser / owner / manager /
// cashier logs in or opens the system, pending demands must
// show).
//
// The demand book itself already loads on open (with realtime +
// 30 s poll from patch-demand-autodeliver) and the purchaser
// lands on it at login. What was missing in the desktop build:
//   1. The CASHIER could not reach the Demands screen at all
//      (AppShell NAV_ROLES had no cashier) and the KKR seed
//      stored cashier inventory.demands_read=false.
//   2. The registry default for inventory.demands_read lacked
//      manager + cashier, so a tenant without stored rows would
//      refuse them too.
// This patch fixes the code side (nav + registry default); the
// stored-row side is db-init/903_desktop_demands_read_roles.sql
// (one-time flip for existing installs) + the seed row fix in
// db-init/seed-first-run.sql (fresh installs). Read-only widening:
// decide/adjust/receive permissions are untouched — the cashier
// SEES demands, he does not decide them. Applied ONLY to
// desktop builds; live is never patched.
//
// Usage: node scripts/patch-demands-all-roles.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const keysFile = join(posRepo, "apps", "app", "lib", "role-permission-keys.ts");
const shellFile = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");

const KEYS_ANCHOR = `    key: "inventory.demands_read",
    group: "inventory",
    label: "View demand book",
    hint: "Read the demands list — the buying queue.",
    defaultRoles: ["owner", "supervisor", "purchaser", "accountant"],`;

const KEYS_NEW = `    key: "inventory.demands_read",
    group: "inventory",
    label: "View demand book",
    hint: "Read the demands list — the buying queue.",
    // Desktop app (owner, Nov 29): purchaser, owner, manager and
    // cashier all see demands when they open the system.
    defaultRoles: ["owner", "supervisor", "manager", "purchaser", "cashier", "accountant"],`;

const SHELL_ANCHOR = `  "/demands": ["owner", "supervisor", "purchaser", "accountant", "manager"],`;

const SHELL_NEW = `  // Desktop app (owner, Nov 29): the cashier also sees demands
  // when he opens the system (read-only — decide/adjust/receive
  // keep their own permission gates).
  "/demands": ["owner", "supervisor", "purchaser", "accountant", "manager", "cashier"],`;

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

const files = [
  { path: keysFile, label: "role-permission-keys", anchor: KEYS_ANCHOR, replacement: KEYS_NEW, marker: "purchaser, owner, manager and" },
  { path: shellFile, label: "AppShell", anchor: SHELL_ANCHOR, replacement: SHELL_NEW, marker: "the cashier also sees demands" },
];

// Validate every anchor BEFORE writing anything.
const loaded = [];
for (const f of files) {
  const src = read(f.path);
  if (src === null) {
    console.error(`Cannot read ${f.label} (${f.path})`);
    process.exit(1);
  }
  const done = src.includes(f.marker);
  if (!done && count(src, f.anchor) !== 1) {
    console.error(
      `${f.label}: anchor not found exactly once — upstream changed; failing loudly.`,
    );
    process.exit(1);
  }
  loaded.push({ ...f, src, done });
}

for (const f of loaded) {
  if (f.done) {
    console.log(`${f.label} already patched — skipped.`);
    continue;
  }
  writeFileSync(f.path, f.src.replace(f.anchor, f.replacement));
  console.log(`${f.label}: demands visible to owner/supervisor/manager/purchaser/cashier.`);
}

console.log("Demands all-roles patch done.");
