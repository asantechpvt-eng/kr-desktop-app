// Desktop-only: till popup LIGHT-mode coloring (owner order,
// Dec 12 2026 ~22:31 PKT, photo): "Light mode m ye colring to thk
// kro" — the Close till session success panel was bright green
// text on a grey-green panel, unreadable in light mode.
//
// ROOT CAUSE: the close-result panel is `bg-emerald-950/60` (a
// DARK tint written for the dark theme) while globals.css restates
// pale status text (text-emerald-300 -> #16a34a etc.) assuming a
// LIGHT tint background. In light mode the panel stayed medium
// grey-green and the restated text sat on it at ~1.4:1 contrast.
//
// FIX (same approach as the rider-settle light fix, POS 63395ef9):
// light-only scoped restatements appended to globals.css. The
// dark-tint panel becomes a pale mint tint in light mode with
// deep status text (≥6.4:1). Sweep of the till popups (close
// session, pay, void, expense/receive, credit record-payment,
// advances, discount, cancellations) found the same class of gap
// in pale text tones that were never restated for light mode:
// text-emerald-100 (+/80,/90), text-violet-100/200, text-red-100,
// text-emerald-200/90, text-amber-200/70,/80 — all restated here.
// Everything else in those popups is already token-driven
// (bg-panel/border-line/text-ink) or already restated; modal
// backdrops (bg-black/*) are correct in both modes. DARK MODE IS
// UNCHANGED: every rule is scoped html[data-theme="light"].
//
// Usage: node scripts/patch-light-mode-colors.mjs <pos-repo-dir>
// Exit 0 = patched or already present. Exit 1 = anchor drifted.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const posRepo = process.argv[2] || "pos-repo";
const cssFile = join(posRepo, "apps", "app", "app", "globals.css");

const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const MARKER = "/* Desktop patch-light-mode-colors (Dec 12 2026)";

const BLOCK = `
${MARKER} — owner: "Light mode m ye
   colring to thk kro" (Close till session success panel unreadable
   in light mode). The panel's bg-emerald-950/60 is a dark-theme
   tint; under the light theme it rendered medium grey-green with
   the restated status text at ~1.4:1. In light mode it becomes a
   pale mint tint with deep status text (≥6.4:1). The pale text
   tones below were never restated for light mode (same gap class
   as the Oct 28 amber-100 fix) — restated to their deep tones.
   Dark mode is untouched: every rule is light-scoped. */
html[data-theme="light"] .bg-emerald-950\\/60 {
  background-color: #dcfce7;
}
html[data-theme="light"] .bg-emerald-950\\/60 .text-emerald-300,
html[data-theme="light"] .bg-emerald-950\\/60 .text-emerald-200\\/90 {
  color: #166534;
}
html[data-theme="light"] .bg-emerald-950\\/60 .text-amber-300 {
  color: #92400e;
}
html[data-theme="light"] .bg-emerald-950\\/60 .text-red-300 {
  color: #991b1b;
}
html[data-theme="light"] .text-emerald-100 {
  color: #166534;
}
html[data-theme="light"] .text-emerald-100\\/90 {
  color: rgb(22 101 52 / 0.9);
}
html[data-theme="light"] .text-emerald-100\\/80 {
  color: rgb(22 101 52 / 0.8);
}
html[data-theme="light"] .text-emerald-200\\/90 {
  color: rgb(21 128 61 / 0.9);
}
html[data-theme="light"] .text-violet-100,
html[data-theme="light"] .text-violet-200 {
  color: #6d28d9;
}
html[data-theme="light"] .text-red-100 {
  color: #b91c1c;
}
html[data-theme="light"] .text-amber-200\\/80,
html[data-theme="light"] .text-amber-200\\/70 {
  color: rgb(180 83 9 / 0.9);
}
`;

const src = read(cssFile);

if (src.includes(MARKER)) {
  console.log("Light-mode color restatements already present — patch skipped.");
  process.exit(0);
}

// Anchor: the existing light pale-status restatements must be there
// (this block extends them); refuse on a drifted globals.css.
if (!src.includes('html[data-theme="light"] .text-emerald-300')) {
  console.error(
    "patch-light-mode-colors: light status restatements anchor drifted.",
  );
  process.exit(1);
}

writeFileSync(cssFile, src.replace(/\n*$/, "\n") + BLOCK);
console.log(
  "globals.css: light-mode close-panel + pale status text restatements appended.",
);
console.log("Light-mode colors patch applied.");
