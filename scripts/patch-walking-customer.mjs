// Desktop-only default customer name (owner, Nov 29 2026):
// "customer name by default walking customer likha rahy" — a
// new bill starts with the customer name "Walking Customer"
// already written, in Classic and Cards alike (the customer
// field lives in TillApp, shared by both views).
//
// How: TillApp's `captured` (the typed-in new customer) starts
// pre-filled with { name: "Walking Customer", phone: "" } and
// clearCart (every fresh bill) resets to the same. Saving or
// paying an untouched bill therefore records "Walking Customer"
// exactly as if typed (the existing find-or-create resolves it
// to one customer record). Fully editable: the chip's ✕ clears
// it (as today) and the search field returns for a real
// name/phone; attaching a saved customer or a staff pick still
// clears the capture, so customer search + credit-person flows
// are untouched. A resumed order keeps its own customer (the
// resume path still clears the capture).
//
// Server half (audit FINDING-2, Nov 29): POST /api/customers
// deduped by phone only, so the phone-less "Walking Customer"
// capture inserted a NEW customer row on every paid walk-in
// bill. A name-only create now resolves to the existing
// same-name, no-phone customer (answered in the create shape,
// 201, so convertCapturedCustomer attaches it unchanged);
// the phone-given path is untouched.
//
// Desktop builds only — the live web POS is never patched.
//
// Usage: node scripts/patch-walking-customer.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const tillFile = join(posRepo, "apps", "app", "app", "till", "TillApp.tsx");
const customersRouteFile = join(posRepo, "apps", "app", "app", "api", "customers", "route.ts");

const DEFAULT = `{ name: "Walking Customer", phone: "" }`;

const EDITS = [
  // First mount: the till opens on a fresh bill.
  [
    `  const [captured, setCaptured] = useState<{ name: string; phone: string } | null>(null);`,
    `  // Desktop (owner, Nov 29 2026): a new bill's customer name
  // reads "Walking Customer" by default (editable — the chip's
  // ✕ clears it and the search field returns).
  const [captured, setCaptured] = useState<{ name: string; phone: string } | null>(${DEFAULT});`,
  ],
  // Every fresh bill (clearCart — New Order, post-pay, park…).
  [
    `    setCustomer(null);
    setCaptured(null);
    // A fresh bill carries no note either.
    setOrderNote("");
    // A fresh bill is never armed: drop any staff pick / self mode.`,
    `    setCustomer(null);
    // Desktop (owner, Nov 29 2026): fresh bills default to
    // "Walking Customer" (see the captured state above).
    setCaptured(${DEFAULT});
    // A fresh bill carries no note either.
    setOrderNote("");
    // A fresh bill is never armed: drop any staff pick / self mode.`,
  ],
  // The captured chip's subtitle: the default is a walk-in, not
  // a brand-new customer being added to the list.
  [
    `<span className="min-w-0 flex-1 truncate text-[11px] text-muted" title="New customer — saved with this sale; added to the customer list on sync.">
                          New customer — saved with this sale; added to the customer list on sync.
                        </span>`,
    `<span className="min-w-0 flex-1 truncate text-[11px] text-muted" title={captured.name === "Walking Customer" && !captured.phone ? "Walk-in customer" : "New customer — saved with this sale; added to the customer list on sync."}>
                          {captured.name === "Walking Customer" && !captured.phone ? "Walk-in customer" : "New customer — saved with this sale; added to the customer list on sync."}
                        </span>`,
  ],
  [
    `<span className="mt-0.5 block text-xs text-muted">
                          New customer — saved with this sale; added to the customer list on sync.
                        </span>`,
    `<span className="mt-0.5 block text-xs text-muted">
                          {captured.name === "Walking Customer" && !captured.phone ? "Walk-in customer" : "New customer — saved with this sale; added to the customer list on sync."}
                        </span>`,
  ],
];

// Server half (audit FINDING-2, Nov 29): POST /api/customers —
// a name-only create (no phone) resolves to the existing
// same-name, no-phone customer instead of inserting a
// duplicate row on every paid walk-in bill. Answered in the
// create shape (201 { customer }) so the till's
// convertCapturedCustomer attaches it unchanged; the
// phone-given 409 path above is untouched.
const ROUTE_EDITS = [
  [
    `    if (normalized) {
      const existing = await client.query(
        \`SELECT \${CUSTOMER_COLUMNS} FROM customers c
        WHERE c.phone_normalized = $1 AND c.merged_into_id IS NULL\`,
        [normalized],
      );
      if (existing.rows[0]) {
        return { conflict: existing.rows[0] } as const;
      }
    }`,
    `    if (normalized) {
      const existing = await client.query(
        \`SELECT \${CUSTOMER_COLUMNS} FROM customers c
        WHERE c.phone_normalized = $1 AND c.merged_into_id IS NULL\`,
        [normalized],
      );
      if (existing.rows[0]) {
        return { conflict: existing.rows[0] } as const;
      }
    }
    // Desktop (owner, Nov 29 2026): a name-only create (no
    // phone) resolves to the existing same-name, no-phone
    // customer instead of inserting a duplicate row. The
    // desktop till defaults every fresh bill's customer name
    // to "Walking Customer" (no phone) and creates it at pay
    // time — without this, every paid walk-in bill added
    // another "Walking Customer" row. The existing record
    // answers in the create shape (201), so the till attaches
    // it exactly like a fresh create. The phone-given path
    // above is unchanged.
    if (!normalized) {
      const existing = await client.query(
        \`SELECT \${CUSTOMER_COLUMNS} FROM customers c
        WHERE lower(btrim(c.name)) = lower(btrim($1))
          AND c.phone_normalized IS NULL AND c.merged_into_id IS NULL
        ORDER BY c.created_at LIMIT 1\`,
        [name],
      );
      if (existing.rows[0]) {
        return { customer: existing.rows[0] } as const;
      }
    }`,
  ],
];

let src;
let routeSrc;
try {
  src = readFileSync(tillFile, "utf8").replace(/\r\n/g, "\n");
  routeSrc = readFileSync(customersRouteFile, "utf8").replace(/\r\n/g, "\n");
} catch (e) {
  console.error(`PATCH FAILED: cannot read a target file: ${e.message}`);
  process.exit(1);
}

if (routeSrc.includes("lower(btrim(c.name))")) {
  console.log("Walking Customer default + name-only dedupe already present — skipped.");
  process.exit(0);
}

for (const [find] of EDITS) {
  const count = src.split(find).length - 1;
  if (count !== 1) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected 1x): ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [find] of ROUTE_EDITS) {
  const count = routeSrc.split(find).length - 1;
  if (count !== 1) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected 1x) in customers route: ${find.slice(0, 90)}...`,
    );
    process.exit(1);
  }
}
for (const [find, replace] of EDITS) {
  src = src.split(find).join(replace);
}
for (const [find, replace] of ROUTE_EDITS) {
  routeSrc = routeSrc.split(find).join(replace);
}
writeFileSync(tillFile, src);
writeFileSync(customersRouteFile, routeSrc);
console.log("Walking Customer default + name-only dedupe patch applied.");
