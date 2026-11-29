// Desktop-only Classic-view polish (owner, Nov 28):
//  - Classic fills the window (wrapper padding cut) — professional
//    desktop look, no floating web-page wrapper feel.
//  - Typing fields bigger (grid columns widened, qty/grams inputs
//    taller + larger font, every Classic input/select min-height).
//  - Net Total bigger + bordered (Candela-style).
//  - Log out button + font smaller.
//  - Header Refresh button (item 41, owner Nov 29 2026): the
//    AppShell "Refresh and sync" button is repurposed as a
//    stuck-screen safety net — it reloads the page
//    (window.location.reload()), restyled 5px/line3 to match.
//    (Nov 28 it was hidden; this is the owner's reversal.)
// The live web POS is never patched.
//
// Usage: node scripts/patch-desktop-ui.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted
// (upstream changed — fail loudly, never ship a half-patch).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const classicFile = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");
const desiFile = join(posRepo, "apps", "app", "app", "till", "DesiTill.tsx");
const cssFile = join(posRepo, "apps", "app", "app", "globals.css");
const shellFile = join(posRepo, "apps", "app", "app", "components", "AppShell.tsx");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const CSS_MARKER = "/* desktop: Classic professional look (owner, Nov 28) */";
const CSS = `
${CSS_MARKER}
button[aria-label="Log out"] {
  min-height: 2rem !important;
  padding-top: 0.375rem !important;
  padding-bottom: 0.375rem !important;
  font-size: 0.75rem !important;
  gap: 0.5rem !important;
}
button[aria-label="Log out"] svg {
  width: 1rem !important;
  height: 1rem !important;
}
/* Header Refresh (item 41, owner Nov 29 2026): stuck-screen
   safety net — 5px radius + line3 border to match the
   desktop chrome. */
button[aria-label="Refresh"] {
  border-radius: 5px !important;
  border-color: var(--color-line3) !important;
}
.desktop-classic-root input,
.desktop-classic-root select {
  min-height: 2.25rem;
}
/* Bill-grid cell inputs (QTY / Rate / grams) stay compact so
   12+ rows fit one screen (owner, Nov 29 2026) — the blanket
   36px floor above is for the entry/rail fields. */
.desktop-classic-root input.desktop-cell-input {
  min-height: 1.75rem;
}
.desktop-net-total {
  border: 1.5px solid var(--color-line3);
  border-radius: 5px;
  padding: 0.625rem 1rem;
  margin-top: 0.25rem;
}
.desktop-net-total * {
  font-size: 1.6rem !important;
  font-weight: 800 !important;
}
`;

// [file, find, replace, expectedCount]
const EDITS = [
  [
    classicFile,
    'className="flex min-h-0 flex-auto h-full flex-col gap-0.5"',
    'className="desktop-classic-root flex min-h-0 flex-auto h-full flex-col gap-0.5"',
    1,
  ],
  [
    classicFile,
    "grid-cols-[36px_minmax(0,1fr)_96px_84px_92px_96px_110px_28px]",
    "grid-cols-[40px_minmax(0,1fr)_112px_96px_104px_104px_124px_32px]",
    1,
  ],
  [
    classicFile,
    "tnum h-8 w-[76px] rounded-lg border border-line bg-raised px-2 text-right text-sm font-semibold",
    "tnum h-10 w-[88px] rounded-lg border border-line bg-raised px-2 text-right text-base font-semibold",
    2,
  ],
  [
    classicFile,
    '<TotalsRow label="Total" value={formatPaisa(grandTotal)} bold />',
    '<div className="desktop-net-total"><TotalsRow label="Total" value={formatPaisa(grandTotal)} bold /></div>',
    1,
  ],
  // Cashier menu: no "Refresh & Sync" on desktop (local data —
  // nothing to sync). The pick handler stays, unreachable.
  [
    classicFile,
    `  {
    id: "refresh",
    label: "Refresh & Sync",
    hint: "Sync the offline queue and re-read the server",
  },
`,
    "",
    1,
  ],
  [
    desiFile,
    "flex min-h-0 flex-auto h-full flex-col px-4 py-1 sm:px-5",
    "flex min-h-0 flex-auto h-full flex-col px-1.5 py-1 sm:px-2",
    1,
  ],
  // Header Refresh (item 41, owner Nov 29 2026): the AppShell
  // "Refresh and sync" button becomes a stuck-screen safety
  // net — it reloads the page. handleRefresh itself stays
  // (the Classic menu event path still uses it).
  [
    shellFile,
    `                  <button
                    type="button"
                    aria-label="Refresh and sync"
                    title="Refresh and sync"
                    onClick={() => void handleRefresh()}`,
    `                  {/* Desktop (owner, Nov 29 2026): the header
                      Refresh button reloads the screen — a
                      stuck-screen safety net. (Live web keeps
                      handleRefresh's drain-and-report here.) */}
                  <button
                    type="button"
                    aria-label="Refresh"
                    title="Refresh"
                    onClick={() => window.location.reload()}`,
    1,
  ],
];

let classic;
try {
  classic = read(classicFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${classicFile}: ${e.message}`);
  process.exit(1);
}

if (classic.includes("desktop-classic-root")) {
  console.log("Desktop UI patch already present — skipped.");
  process.exit(0);
}

// Validate every anchor BEFORE writing anything.
const byFile = new Map();
for (const [file, find, replace, expected] of EDITS) {
  if (!byFile.has(file)) byFile.set(file, read(file));
  const src = byFile.get(file);
  const count = src.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${file}: ${find.slice(0, 80)}...`,
    );
    process.exit(1);
  }
}
for (const [file, find, replace] of EDITS) {
  byFile.set(file, byFile.get(file).split(find).join(replace));
}
for (const [file, src] of byFile) writeFileSync(file, src);

// CSS (append once).
let css = read(cssFile);
if (!css.includes(CSS_MARKER)) {
  writeFileSync(cssFile, css.replace(/\s*$/, "\n") + CSS);
}
console.log("Desktop UI patch applied (Classic fields, Net Total, Log out, header Refresh, wrapper).");
