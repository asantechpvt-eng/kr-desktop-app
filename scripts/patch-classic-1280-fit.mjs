// Desktop-only 1280x720 fit (owner, Nov 29 2026 ~22:49 PKT, his
// till PC photo): the cashier Classic screen was sized for
// 1366px and the till monitor is 1280x720 — fonts read big, the
// screen felt congested, the BILL side cart scrolled, the
// header's right-edge values (Opening float / Expected cash)
// were cut off, the bottom function-bar buttons ran off the
// right edge, and the Recent strip was too big. Owner add-on
// (~22:53): the WHOLE software's fonts look big on this screen —
// one consistent type scale for every page.
//
// Two layers:
//  1. GLOBAL (globals.css append): on desktop-class small
//     screens (1024-1400px wide) the root font-size steps
//     16px -> 14px, so every rem-based font, spacing and height
//     across ALL pages scales together (87.5%) — one type
//     scale, same proportions, nothing dropped. Phones and
//     portrait tablets (<1024px) and big monitors (>1400px)
//     are untouched; print is untouched (screen only). The
//     owner's 10px container-radius standard is restated so
//     corners stay 10px at the smaller root (buttons/fields
//     keep their desktop 5px !important rule).
//  2. CLASSIC px-anchored fixes (root scaling cannot move
//     literal px): the bill grid's fixed columns + min-width
//     (936px overflowed the ~880px left column at 1280, hiding
//     the Total column behind a horizontal scroll) narrow to
//     fit with the Item column still flexible and names still
//     wrapping (never truncated); the Recent strip chips go
//     one step smaller; the function bar tightens (padding,
//     gap, hint margin) and its Asan-companion left clearance
//     becomes px-anchored so it survives the root step-down;
//     the BILL rail's big paddings tighten so the totals fit
//     the 720px height without scrolling at rest (Pay stays
//     pinned either way — round 22's internal scroll remains
//     the safety net for expanded states like the percent
//     editor).
//
// Applied ONLY to desktop builds; live is never patched.
//
// Usage: node scripts/patch-classic-1280-fit.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = an anchor was
// not found the expected number of times (upstream changed —
// fail loudly).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const classicFile = join(posRepo, "apps", "app", "app", "till", "ClassicTillView.tsx");
const cssFile = join(posRepo, "apps", "app", "app", "globals.css");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const CSS_MARKER = "/* desktop: 1280x720 fit — compact type scale (owner, Nov 29 2026) */";
const CSS = `
${CSS_MARKER}
@media screen and (min-width: 1024px) and (max-width: 1400px) {
  html {
    font-size: 14px;
  }
  :root {
    --radius-lg: 0.7143rem;
    --radius-xl: 0.7143rem;
    --radius-2xl: 0.7143rem;
    --radius-3xl: 0.7143rem;
    --radius-4xl: 0.7143rem;
  }
}
`;

// [find, replace, expectedCount] — all in ClassicTillView.tsx.
const EDITS = [
  // Bill grid: px columns narrow to fit the 1280 left column
  // (Item stays flexible + wraps; price/qty inputs are 88px).
  [
    "grid-cols-[40px_56px_minmax(180px,1fr)_112px_96px_104px_104px_124px_32px]",
    "grid-cols-[36px_52px_minmax(160px,1fr)_96px_96px_88px_88px_104px_28px]",
    1,
  ],
  ["min-w-[936px]", "min-w-[840px]", 2],
  // Recent strip: one step smaller (section + chips + buttons).
  [
    'className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5"',
    'className="flex shrink-0 items-center gap-1.5 border-b border-line px-2.5 py-1"',
    1,
  ],
  [
    "tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-(--desi-accent) bg-(--desi-accent-soft) px-2 py-1 text-xs font-bold text-(--desi-accent-text)",
    "tnum min-h-7 shrink-0 whitespace-nowrap rounded-lg border border-(--desi-accent) bg-(--desi-accent-soft) px-1.5 py-0.5 text-[11px] font-bold text-(--desi-accent-text)",
    1,
  ],
  [
    "tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border px-2 py-1 text-xs font-semibold text-ink transition disabled:opacity-40",
    "tnum min-h-7 shrink-0 whitespace-nowrap rounded-lg border px-1.5 py-0.5 text-[11px] font-semibold text-ink transition disabled:opacity-40",
    1,
  ],
  [
    "tnum min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-line bg-panel px-2 py-1 text-xs font-semibold text-ink transition hover:bg-raised",
    "tnum min-h-7 shrink-0 whitespace-nowrap rounded-lg border border-line bg-panel px-1.5 py-0.5 text-[11px] font-semibold text-ink transition hover:bg-raised",
    1,
  ],
  [
    "min-h-8 shrink-0 whitespace-nowrap rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-ink transition hover:bg-raised",
    "min-h-7 shrink-0 whitespace-nowrap rounded-lg border border-line px-2 py-0.5 text-[11px] font-semibold text-ink transition hover:bg-raised",
    2,
  ],
  // Function bar: tighter so every button fits one row at
  // 1280; the Asan clearance goes px-anchored (pl-20 would
  // shrink to 70px at the 14px root and graze the companion).
  [
    'className="flex shrink-0 flex-nowrap items-center [justify-content:safe_center] gap-1 overflow-x-auto border-t border-line3 bg-panel py-1.5 pl-20 pr-3"',
    'className="flex shrink-0 flex-nowrap items-center [justify-content:safe_center] gap-0.5 overflow-x-auto border-t border-line3 bg-panel py-1 pl-[76px] pr-2"',
    1,
  ],
  [
    '"shrink-0 whitespace-nowrap rounded-lg border border-line3 bg-panel px-2 py-1 text-xs font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"',
    '"shrink-0 whitespace-nowrap rounded-lg border border-line3 bg-panel px-1.5 py-1 text-[11px] font-semibold text-ink2 transition hover:bg-raised hover:text-ink active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"',
    1,
  ],
  // Shortcut-key hints sit closer to their labels (all Classic
  // hint spans — function bar, Recent strip, footer bar, rail,
  // Portion header Alt+H).
  ["ml-1 text-[10px] font-semibold opacity-60", "ml-0.5 text-[10px] font-semibold opacity-60", 21],
  // BILL rail: big paddings tighten so the totals fit the
  // 720px height at rest without scrolling.
  [
    'className="min-h-0 overflow-y-auto space-y-1 rounded-[5px] border border-line3 bg-panel px-4 py-3 shadow-md"',
    'className="min-h-0 overflow-y-auto space-y-0.5 rounded-[5px] border border-line3 bg-panel px-3 py-2 shadow-md"',
    1,
  ],
  [
    'className="flex h-9 min-w-0 flex-1 items-baseline justify-between rounded-lg px-1 transition hover:bg-raised disabled:opacity-50"',
    'className="flex h-8 min-w-0 flex-1 items-baseline justify-between rounded-lg px-1 transition hover:bg-raised disabled:opacity-50"',
    1,
  ],
  [
    'className="h-9 w-[112px] shrink-0 rounded-lg border border-line3 bg-panel px-3 text-right text-base font-medium text-ink outline-none placeholder:text-faint focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring) disabled:opacity-50"',
    'className="h-8 w-[112px] shrink-0 rounded-lg border border-line3 bg-panel px-2 text-right text-sm font-medium text-ink outline-none placeholder:text-faint focus:border-(--desi-accent) focus:ring-2 focus:ring-(--desi-accent-ring) disabled:opacity-50"',
    1,
  ],
  [
    'className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm text-faint transition hover:text-ink disabled:opacity-50"',
    'className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm text-faint transition hover:text-ink disabled:opacity-50"',
    1,
  ],
  [
    'className="mt-1.5 rounded-[5px] border border-line3 bg-inset/40 px-3.5 py-3"',
    'className="mt-1.5 rounded-[5px] border border-line3 bg-inset/40 px-3 py-2"',
    1,
  ],
  [
    'className="min-h-10 shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/[0.07] px-2.5 py-1.5 text-xs font-semibold text-(--desi-good-text) transition hover:bg-emerald-500/[0.12] active:scale-95"',
    'className="min-h-8 shrink-0 rounded-lg border border-emerald-500/40 bg-emerald-500/[0.07] px-2 py-1 text-xs font-semibold text-(--desi-good-text) transition hover:bg-emerald-500/[0.12] active:scale-95"',
    1,
  ],
  ['? "text-lg font-extrabold"', '? "text-base font-extrabold"', 1],
];

let classic;
try {
  classic = read(classicFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${classicFile}: ${e.message}`);
  process.exit(1);
}

if (classic.includes("min-w-[840px]")) {
  console.log("1280 fit already present — patch skipped.");
  process.exit(0);
}

// Validate every anchor BEFORE writing anything.
for (const [find, , expected] of EDITS) {
  const count = classic.split(find).length - 1;
  if (count !== expected) {
    console.error(
      `PATCH FAILED: anchor found ${count}x (expected ${expected}x) in ${classicFile}: ${find.slice(0, 80)}...`,
    );
    process.exit(1);
  }
}
for (const [find, replace] of EDITS) {
  classic = classic.split(find).join(replace);
}

// Post-conditions: the fit is in; entry row, grid, Pay intact.
if (!classic.includes("min-w-[840px]") || classic.includes("min-w-[936px]")) {
  console.error("ClassicTillView: grid width fix missing after patch — failing loudly.");
  process.exit(1);
}
if (!classic.includes('id="classic-entry-code"') || !classic.includes('aria-label="Current bill"')) {
  console.error("ClassicTillView: entry row or grid lost — failing loudly.");
  process.exit(1);
}
if (!classic.includes("onPayClassic") || !classic.includes('data-strip-chip')) {
  console.error("ClassicTillView: Pay or Recent strip lost — failing loudly.");
  process.exit(1);
}
writeFileSync(classicFile, classic);

// CSS (append once).
let css;
try {
  css = read(cssFile);
} catch (e) {
  console.error(`PATCH FAILED: cannot read ${cssFile}: ${e.message}`);
  process.exit(1);
}
if (!css.includes(CSS_MARKER)) {
  writeFileSync(cssFile, css.replace(/\s*$/, "\n") + CSS);
}
console.log("1280 fit applied (compact type scale + Classic grid/strip/bar/rail fit).");
