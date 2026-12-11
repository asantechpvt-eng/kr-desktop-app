// Desktop-only design round 2 (owner, Nov 28: "professional look
// nikalni hai" + "classic or card view rkho list view hta do"):
//  - Bill lines: zebra shading + stronger selected-line highlight.
//    Strengthened Nov 29 (owner: rows looked flat/white, current
//    line must have its own colour), then toned DOWN the same
//    day (owner: "over sy lgny lg gy hn" — overdone): zebra =
//    accent tint at 5% (barely-there, still readable on the
//    white light panel — the old bg-inset/30 was invisible);
//    selected = accent tint at 16% + slim 3px accent bar,
//    clearly distinct from the zebra rows in both themes.
//  - Header numbers (Order #, Opening float, Expected cash) bigger.
//  - Totals rail split into "Bill" and "Payment" sections.
//  - F9 (KOT) + F6 (Pay) buttons accent-highlighted.
//  - List view REMOVED: switchers offer Classic + Cards only; a
//    stored "list" preference falls back to Cards.
//  - Nov 29 batch (owner testing 2.27.13): Recent strip OPEN
//    chips get a prominent filled colour (paid chips stay
//    plain), and an OPEN chip shows its table as a badge when
//    the order has one.
// Desktop builds only — the live web POS is never patched.
//
// Usage: node scripts/patch-design-round2.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const classicFile = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");
const desiFile = join(posRepo, "apps", "app", "app", "till", "DesiTill.tsx");
const cssFile = join(posRepo, "apps", "app", "app", "globals.css");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const CSS_MARKER = "/* desktop: design round 2 (owner, Nov 28) */";
const CSS = `
${CSS_MARKER}
.desktop-row-alt {
  background-color: color-mix(in srgb, var(--desi-accent) 5%, transparent);
}
.desktop-row-alt:hover {
  background-color: var(--color-raised);
}
.desktop-row-selected {
  background-color: color-mix(in srgb, var(--desi-accent) 16%, transparent);
  box-shadow: inset 3px 0 0 var(--desi-accent);
}
.desktop-fkey-hot {
  background: var(--desi-accent) !important;
  color: var(--desi-on-accent, #fff) !important;
  border-color: transparent !important;
}
.desktop-chip-open {
  background-color: var(--desi-held-bg);
  border-color: var(--desi-info-border);
  color: var(--desi-info-text);
}
.desktop-chip-open:hover {
  background-color: var(--desi-info-hover);
}
`;

const LIST_BUTTON = "              <button\n                onClick={() => setViewMode(\"list\")}\n                aria-pressed={viewMode === \"list\"}\n                className={`flex h-9 max-[1100px]:h-10 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--desi-accent-ring) ${\n                  viewMode === \"list\"\n                    ? \"bg-(--desi-accent) text-(--desi-on-accent)\"\n                    : \"text-muted hover:bg-raised\"\n                }`}\n              >\n                <svg\n                  aria-hidden=\"true\"\n                  viewBox=\"0 0 24 24\"\n                  fill=\"none\"\n                  stroke=\"currentColor\"\n                  strokeWidth={2}\n                  strokeLinecap=\"round\"\n                  className=\"h-4 w-4\"\n                >\n                  <path d=\"M9 6h11M9 12h11M9 18h11\" />\n                  <circle cx=\"4.5\" cy=\"6\" r=\"1.3\" fill=\"currentColor\" stroke=\"none\" />\n                  <circle cx=\"4.5\" cy=\"12\" r=\"1.3\" fill=\"currentColor\" stroke=\"none\" />\n                  <circle cx=\"4.5\" cy=\"18\" r=\"1.3\" fill=\"currentColor\" stroke=\"none\" />\n                </svg>\n                List\n              </button>";

// [file, find, replace, expectedCount]
const EDITS = [
  // Zebra shading + stronger selected highlight on bill lines.
  [
    classicFile,
    `selected ? "bg-(--desi-sel-bg)" : "hover:bg-raised"`,
    `selected
            ? "bg-(--desi-sel-bg) desktop-row-selected"
            : index % 2 === 1
              ? "desktop-row-alt"
              : "hover:bg-raised"`,
    1,
  ],
  // Header numbers bigger (Order #, Opening float, Expected cash).
  [
    classicFile,
    `<span className="text-muted">Order #</span>
              <span className="tnum font-bold text-ink">`,
    `<span className="text-muted">Order #</span>
              <span className="tnum text-base font-bold text-ink">`,
    1,
  ],
  [
    classicFile,
    `<span className="text-muted">Opening float</span>
            <span className="tnum font-bold text-ink">`,
    `<span className="text-muted">Opening float</span>
            <span className="tnum text-base font-bold text-ink">`,
    1,
  ],
  [
    classicFile,
    `className="tnum font-semibold text-ink"`,
    `className="tnum text-base font-semibold text-ink"`,
    1,
  ],
  // Rail "Bill" section label at the top of the totals block.
  [
    classicFile,
    `<div className="min-h-0 overflow-y-auto space-y-0.5 rounded-2xl border border-line bg-panel p-1.5 shadow-md">`,
    `<div className="min-h-0 overflow-y-auto space-y-0.5 rounded-2xl border border-line bg-panel p-1.5 shadow-md">
        <p className="px-0 pt-0.5 text-[11px] font-bold uppercase tracking-wide text-faint">Bill</p>`,
    1,
  ],
  // Rail "Payment" section label inside the Tendered block.
  [
    classicFile,
    `{classicTender === "cash" && !isCreditOrder && !selfMode && (
          <div className="border-t border-line pt-1.5">`,
    `{classicTender === "cash" && !isCreditOrder && !selfMode && (
          <div className="border-t border-line pt-1.5">
            <p className="px-1 pb-1 text-[11px] font-bold uppercase tracking-wide text-faint">Payment</p>`,
    1,
  ],
  // F9 KOT buttons accent-highlighted (grid footer + function bar).
  [
    classicFile,
    `title={\`Send to kitchen (\${shortcuts.kot})\`}
                className="flex min-h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-line bg-panel px-2.5 py-1 text-xs font-semibold text-ink transition hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40"`,
    `title={\`Send to kitchen (\${shortcuts.kot})\`}
                className="desktop-fkey-hot flex min-h-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-line bg-panel px-2.5 py-1 text-xs font-semibold text-ink transition hover:bg-raised disabled:cursor-not-allowed disabled:opacity-40"`,
    1,
  ],
  [
    classicFile,
    `className={barBtn}
            disabled={kotDisabled || cartLines.length === 0}
            onClick={onKot}
            title={\`Send to kitchen (\${shortcuts.kot})\`}`,
    `className={barBtn + " desktop-fkey-hot"}
            disabled={kotDisabled || cartLines.length === 0}
            onClick={onKot}
            title={\`Send to kitchen (\${shortcuts.kot})\`}`,
    1,
  ],
  // F6 Pay button accent-highlighted (function bar).
  [
    classicFile,
    `className={barBtn}
            disabled={payPopupDisabled || selfMode}
            onClick={() => openClassicPayPopup()}
            title="Pay — opens the pay popup"`,
    `className={barBtn + " desktop-fkey-hot"}
            disabled={payPopupDisabled || selfMode}
            onClick={() => openClassicPayPopup()}
            title="Pay — opens the pay popup"`,
    1,
  ],
  // List view removed from the Classic switcher.
  [classicFile, `["list", "List"],\n`, ``, 1],
  // List view removed from the DesiTill switcher. (The stored-"list"
  // fallback edit that used to sit here is GONE — owner order, Dec 12
  // 2026, default-Classic (POS 32ff8206): the mount effect no longer
  // downgrades anything, it applies parseClassicView() directly, and
  // a stored "list" is an explicit cashier choice, respected as List.
  // Re-adding a list→Cards fallback here would overturn that newer
  // decision. The button removal above still applies.)
  [desiFile, LIST_BUTTON + "\n", ``, 1],
  // Nov 29 batch: OPEN chips get the prominent filled colour
  // (.desktop-chip-open in the CSS above); PAID chips unchanged.
  [
    classicFile,
    `                      : "border-(--desi-info-border) bg-panel hover:bg-(--desi-info-hover)"`,
    `                      : "desktop-chip-open"`,
    1,
  ],
  // Nov 29 batch: an OPEN chip shows its table as a badge when
  // the order has one (place already resolves to the table
  // name; the badge makes it unmistakable). Held/paid chips
  // keep the plain place text.
  [
    classicFile,
    `                  #{chip.order.order_number} · {chip.place} ·{" "}
                  {formatPaisa(chip.order.grand_total_paisa)} ·{" "}
                  {chip.status === "held" ? "HELD" : "OPEN"}`,
    `                  #{chip.order.order_number} ·{" "}
                  {chip.status === "open" &&
                  chip.order.table_id &&
                  tableNameById.get(chip.order.table_id) ? (
                    <span className="rounded bg-(--desi-accent-soft) px-1 font-bold text-(--desi-accent-text)">
                      {tableNameById.get(chip.order.table_id)}
                    </span>
                  ) : (
                    chip.place
                  )}{" "}
                  · {formatPaisa(chip.order.grand_total_paisa)} ·{" "}
                  {chip.status === "held" ? "HELD" : "OPEN"}`,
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

if (classic.includes("desktop-row-selected")) {
  console.log("Design round 2 already present — patch skipped.");
  process.exit(0);
}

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

let css = read(cssFile);
if (!css.includes(CSS_MARKER)) {
  writeFileSync(cssFile, css.replace(/\s*$/, "\n") + CSS);
}
console.log("Design round 2 applied (zebra, header numbers, Bill/Payment, F6/F9, List removed).");
