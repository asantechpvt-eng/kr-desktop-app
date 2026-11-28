// Desktop-only DATE parser patch (owner report Nov 28, 2026:
// "recent orders m paid orders ni nzr arahy" on the desktop app).
//
// ROOT CAUSE (proven locally): node-postgres parses DATE columns
// (OID 1082) into JS Date objects at LOCAL midnight. The desktop
// shell runs the POS server with TZ=Asia/Karachi, so a trading_day
// of 2026-11-28 serializes to JSON as "2026-11-27T19:00:00.000Z" —
// one day EARLY. Every client-side day comparison
// (o.trading_day.slice(0, 10) === today in lib/desi-postpay's
// shapeRecentRows) then drops today's orders from Recent Orders
// (only paid-today rows survived, via the paid_at fallback). On
// the VPS the containers run UTC, so local midnight == UTC
// midnight and live never showed the bug.
//
// Fix: return DATE columns as their raw "YYYY-MM-DD" string. The
// codebase already types these fields as string and compares the
// first 10 chars; this makes the runtime value match. Timestamp
// columns (created_at, paid_at) are untouched.
//
// Usage: node scripts/patch-date-parser.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const dbFile = join(posRepo, "packages", "db", "src", "index.ts");

const MARKER = "setTypeParser(1082";

const IMPORT_ANCHOR = `import { Pool, type PoolClient } from "pg";`;
const IMPORT_NEW = `import { Pool, types, type PoolClient } from "pg";

// Desktop app (KKR Desktop POS, Nov 28 2026): DATE columns come
// back as "YYYY-MM-DD" strings, never Date objects. pg's default
// DATE parser builds a Date at LOCAL midnight; under
// TZ=Asia/Karachi that serializes to the previous UTC day
// ("2026-11-27T19:00:00.000Z"), silently breaking every
// trading-day comparison on the client (Recent Orders dropped
// today's orders). Live runs UTC containers and never saw it.
types.setTypeParser(1082, (value: string) => value);`;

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

const db = read(dbFile);
if (db === null) {
  console.error("Cannot read packages/db/src/index.ts");
  process.exit(1);
}

if (db.includes(MARKER)) {
  console.log("packages/db already patched — skipped.");
} else {
  if (count(db, IMPORT_ANCHOR) !== 1) {
    console.error("packages/db import anchor not found exactly once — upstream changed; failing loudly.");
    process.exit(1);
  }
  writeFileSync(dbFile, db.replace(IMPORT_ANCHOR, IMPORT_NEW));
  console.log("packages/db: DATE columns now return YYYY-MM-DD strings.");
}

console.log("Date parser patch done.");
