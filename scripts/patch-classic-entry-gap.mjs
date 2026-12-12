// Desktop-only Classic counter dead-space fix (owner, Nov 29
// 2026 ~18:56 PKT, screenshot): EMPTY SPACE below the entry row
// (Code + item search + Qty + Price) before the bill grid
// header (Sr# / Code / Item / ...). The grid must start RIGHT
// below the entry row — no dead gap (and the grid gains rows).
//
// The dead band was three stacked spacers:
//   1. A fixed-height "Added: <name> x <qty>" confirmation line
//      (h-4 + mt-0.5) that reserved space even when empty.
//   2. The entry section's bottom padding (py-1).
//   3. The left column's gap-2 between entry section and grid.
// Fix: the Added confirmation becomes an absolute overlay chip
// (zero layout height, still shows for its 2.5s, no layout
// shift), the section drops its bottom padding, and the column
// gap goes to 0 — the grid header sits directly under the
// entry inputs with only the section's border line between.
//
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-classic-entry-gap.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was not
// found exactly once (upstream changed — fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const file = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");

const MARKER = "desktop-added-note pointer-events-none absolute";

// --- 1. Left column: no gap between entry row and grid. ---------------------

const COL_ANCHOR = `        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          {/* The left column MUST carry min-h-0 (Nov 17, 2026): it`;

const COL_NEW = `        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-0">
          {/* The left column MUST carry min-h-0 (Nov 17, 2026): it`;

// --- 2. Entry section: no bottom padding. -----------------------------------

const SECTION_ANCHOR = `      <section className="relative shrink-0 border-b border-line px-4 py-1">`;

const SECTION_NEW = `      <section className="relative shrink-0 border-b border-line px-4 pb-0 pt-1">`;

// --- 3. Added confirmation: fixed-height line -> absolute overlay. ----------

const NOTE_ANCHOR = `        {/* Desktop (owner, Nov 29 2026): the "Added: <name> ×
            <qty>" confirmation — a FIXED-height line, so it
            never shifts the layout when it appears or clears. */}
        <div
          className="desktop-added-note mt-0.5 h-4 text-xs font-semibold text-(--desi-good-text)"
          aria-live="polite"
        >
          {pendingCodeItem
            ? \`Pending: \${pendingCodeItem.name} — set the quantity, Enter adds it\`
            : addedNote ?? ""}
        </div>`;

const NOTE_NEW = `        {/* Desktop (owner, Nov 29 2026): the "Added: <name> ×
            <qty>" confirmation — an absolute overlay chip, so
            it takes NO layout height (the grid starts right
            below the entry row, no dead band) and never shifts
            the layout when it appears or clears. Owner Dec 12
            2026 ~22:35: the "Pending: <item>" line is REMOVED —
            Code->Qty flow unchanged, only the visible line goes;
            the chip now shows the Added confirmation only. */}
        {addedNote && (
          <div
            className="desktop-added-note pointer-events-none absolute bottom-0.5 right-4 z-20 rounded-md border border-line bg-panel px-2 py-0.5 text-xs font-semibold text-(--desi-good-text) shadow"
            aria-live="polite"
          >
            {addedNote}
          </div>
        )}`;

// --- driver -----------------------------------------------------------------

function read(f) {
  try {
    return readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const src = read(file);
if (src === null) {
  console.error(`Cannot read ClassicTillView.tsx (${file})`);
  process.exit(1);
}

if (src.includes(MARKER)) {
  console.log("ClassicTillView already patched — skipped.");
  console.log("Classic entry-gap patch done.");
  process.exit(0);
}

for (const [label, anchor] of [
  ["left column", COL_ANCHOR],
  ["entry section", SECTION_ANCHOR],
  ["added note", NOTE_ANCHOR],
]) {
  if (count(src, anchor) !== 1) {
    console.error(
      `ClassicTillView: ${label} anchor not found exactly once — upstream changed; failing loudly.`,
    );
    process.exit(1);
  }
}

let out = src;
out = out.replace(COL_ANCHOR, COL_NEW);
out = out.replace(SECTION_ANCHOR, SECTION_NEW);
out = out.replace(NOTE_ANCHOR, NOTE_NEW);

// Post-conditions: the dead band is gone; the grid + entry row
// themselves are untouched.
if (!out.includes(MARKER)) {
  console.error("ClassicTillView: overlay note missing after patch — failing loudly.");
  process.exit(1);
}
if (out.includes("desktop-added-note mt-0.5 h-4")) {
  console.error("ClassicTillView: fixed-height note still present — failing loudly.");
  process.exit(1);
}
if (!out.includes('aria-label="Current bill"') || !out.includes('id="classic-entry-code"')) {
  console.error("ClassicTillView: entry row or grid lost — failing loudly.");
  process.exit(1);
}

writeFileSync(file, out);
console.log(
  "ClassicTillView: dead space below the entry row removed (grid starts right below it).",
);
console.log("Classic entry-gap patch done.");
